/** @jest-environment node */
// Explicit device regression. The caller verifies the target and fixture,
// owns the bench lock, and restores the original PLC in a finally block.
import { writeFile } from 'node:fs/promises'

import { requestEurosonicControl, verifyEurosonicActivation } from '../src/main/modules/compiler/eurosonic-activation'
import { ModbusTcpClient } from '../src/main/modules/modbus/modbus-client'

const enabled = process.env.GEN2_ACTIVATION_STATE_PROOF === 'yes'
;(enabled ? test : test.skip)(
  'matching PLC identity in SafeOp is rejected without automatically starting it',
  async () => {
    const host = process.env.GEN2_STOPSTART_HOST!
    const identity = process.env.GEN2_STOPSTART_MD5!
    const output = process.env.GEN2_STOPSTART_OUTPUT!
    if (!host || !/^[a-f0-9]{32}$/.test(identity) || !output) throw new Error('Verified fixture configuration required')
    const events: unknown[] = []
    const mode = async () => {
      const response = await fetch(`http://${host}/api/plcdiagnostics`, { signal: AbortSignal.timeout(2000) })
      if (!response.ok) throw new Error(`Diagnostics HTTP ${response.status}`)
      const value = (await response.json()) as { mode: number }
      events.push({ time: Date.now(), mode: value.mode })
      return value.mode
    }
    try {
      await verifyEurosonicActivation(host, identity)
      await requestEurosonicControl(host, 'plcstop', 4000)
      expect(await mode()).toBe(16)
      const client = new ModbusTcpClient({ host, port: 502, timeout: 2000 })
      try {
        await client.connect()
        expect((await client.getMd5Hash()).toLowerCase()).toBe(identity)
        events.push({ stoppedIdentityStillMatches: true })
      } finally {
        client.disconnect()
      }
      const start = Date.now()
      await expect(verifyEurosonicActivation(host, identity, 1500)).rejects.toThrow('SafeOp (16)')
      events.push({ rejectedStoppedIdentity: true, elapsedMs: Date.now() - start })
      expect(await mode()).toBe(16)
      await requestEurosonicControl(host, 'plcstart', 4000)
      await verifyEurosonicActivation(host, identity)
      expect(await mode()).toBe(8)
      events.push({ explicitStartConfirmed: true })
    } finally {
      await writeFile(output, JSON.stringify(events, null, 2))
    }
  },
  60000,
)
