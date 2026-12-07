import { ModbusTcpClient } from '../modbus/modbus-client'
import { validateEurosonicPlcBinary } from './eurosonic-plc-binary'

export function getEurosonicProgramMd5(binary: Buffer): string {
  const validation = validateEurosonicPlcBinary(binary)
  if (!validation.valid) throw new Error(validation.reason)
  // Firmware header: byte 64 is the debug flag, followed by the program MD5.
  // This is the project identity, not the payload checksum at bytes 48..63.
  const md5 = binary.subarray(65, 97)
  // Validate the original bytes before ASCII decoding, which clears bit 7
  // and would otherwise turn corrupt bytes such as 0xe1 into valid 'a'.
  for (const byte of md5) {
    if (!((byte >= 0x30 && byte <= 0x39) || (byte >= 0x41 && byte <= 0x46) || (byte >= 0x61 && byte <= 0x66))) {
      throw new Error('PLC binary has no valid program MD5.')
    }
  }
  return md5.toString('ascii').toLowerCase()
}

export async function requestEurosonicControl(host: string, command: 'plcstop' | 'plcstart', timeoutMs: number) {
  const response = await fetch(`http://${host}/api/${command}`, { signal: AbortSignal.timeout(timeoutMs) })
  // Older firmware has an incorrect Content-Length on plcstop. Only consume
  // the status; waiting for that response body would incorrectly time out.
  await response.body?.cancel()
  if (!response.ok) throw new Error(`/${command} failed (HTTP ${response.status}).`)
}

const faultReasons = [
  'Stack overflow',
  'Cycle deadline exceeded',
  'CPU fault',
  'Hardware watchdog reset',
  'Memory allocation failed',
]

export async function readEurosonicDiagnostic(host: string): Promise<string | undefined> {
  try {
    const response = await fetch(new URL('/api/plcdiagnostics', `http://${host}`), {
      signal: AbortSignal.timeout(1000),
      redirect: 'error',
    })
    if (!response.ok) return
    const result: unknown = await response.json()
    if (!result || typeof result !== 'object') return
    const { mode, fault } = result as Record<string, unknown>
    if (!Number.isInteger(mode) || !fault || typeof fault !== 'object') return
    const { reason: code, task, limitMs, pc, build, pending } = fault as Record<string, unknown>
    if (typeof code !== 'number' || !Number.isInteger(code)) return
    const reason = faultReasons[code - 1]
    if (!reason) return

    const details: string[] = []
    if (typeof task === 'string' && /^[a-zA-Z0-9_-]{1,23}$/.test(task)) details.push(`task ${task}`)
    if (code === 2 && typeof limitMs === 'number' && Number.isInteger(limitMs) && limitMs > 0)
      details.push(`cycle limit ${limitMs} ms`)
    if (typeof pc === 'string' && /^[a-f0-9]{8}$/.test(pc) && pc !== '00000000') details.push(`PC 0x${pc}`)
    if (typeof build === 'string' && /^[a-f0-9]{32}$/.test(build) && !/^0+$/.test(build))
      details.push(`PLC build ${build}`)
    if (pending === true) details.push('saved in RTC, LittleFS archive pending')
    const state = mode === 0x10 ? 'Generator in SafeOp. ' : ''
    return `${state}Last generator fault: ${reason}${details.length ? ` (${details.join(', ')})` : ''}.`
  } catch {
    // A controller with earlier firmware can respond without a diagnostics API.
    return undefined
  }
}

export async function verifyEurosonicActivation(host: string, expectedMd5: string, timeoutMs = 20000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  const requireOp = async () => {
    const remaining = deadline - Date.now()
    if (remaining <= 0) throw new Error('Activation deadline exceeded while checking Op mode.')
    const response = await fetch(new URL('/api/plcdiagnostics', `http://${host}`), {
      signal: AbortSignal.timeout(Math.min(1000, remaining)),
      redirect: 'error',
      cache: 'no-store',
    })
    if (!response.ok) {
      await response.body?.cancel()
      throw new Error(`Operating mode unavailable (HTTP ${response.status}).`)
    }
    const value: unknown = await response.json()
    const mode = value && typeof value === 'object' ? (value as Record<string, unknown>).mode : undefined
    if (typeof mode !== 'number' || !Number.isInteger(mode)) throw new Error('Operating mode unavailable: malformed diagnostics.')
    if (mode !== 0x08)
      throw new Error(`Target mode: ${mode === 0x10 ? 'SafeOp' : 'non-Op'} (${mode}); expected Op (8).`)
    if (Date.now() >= deadline) throw new Error('Activation deadline exceeded while checking Op mode.')
  }
  let detail = 'Target did not respond.'
  while (Date.now() < deadline) {
    const client = new ModbusTcpClient({ host, port: 502, timeout: Math.min(1000, deadline - Date.now()) })
    try {
      // A matching MD5 can remain readable after STOP. Check Op first so a
      // pending restart cannot accept the previous image, and again after the
      // identity read so a transition back to SafeOp does not report success.
      await requireOp()
      await client.connect()
      const actualMd5 = (await client.getMd5Hash()).toLowerCase()
      if (actualMd5 === expectedMd5.toLowerCase()) {
        await requireOp()
        return
      }
      detail = `Target program: ${actualMd5}; expected: ${expectedMd5}.`
    } catch (error) {
      detail = error instanceof Error ? error.message : String(error)
    } finally {
      client.disconnect()
    }
    const remaining = deadline - Date.now()
    if (remaining <= 0) break
    await new Promise((resolve) => setTimeout(resolve, Math.min(500, remaining)))
  }
  throw new Error(
    `PLC program activation was not confirmed. The transfer completed, but the target did not confirm both the program identity and Op mode. ${detail} Check generator firmware and PLC task/stack diagnostics. No automatic retry was started.`,
  )
}
