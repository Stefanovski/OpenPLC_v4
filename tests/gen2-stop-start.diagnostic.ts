/** Explicit diagnostic matrix, never discovered by the normal host suite.
 * Caller owns the bench lock, verifies the fixture and restores the device.
 */
import { writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { CompilerModule } from '../src/main/modules/compiler/compiler-module'
import { requestEurosonicControl, verifyEurosonicActivation } from '../src/main/modules/compiler/eurosonic-activation'
import { resetGen2ForTest } from './gen2-reset-helper'

const enabled = process.env.GEN2_STOPSTART_DIAG === 'yes'
;(enabled ? test : test.skip)('bounded stop/start matrix through production OpenPLC services', async () => {
  const host = process.env.GEN2_STOPSTART_HOST!
  const expected = process.env.GEN2_STOPSTART_MD5!
  const output = process.env.GEN2_STOPSTART_OUTPUT!
  const delay = Number(process.env.GEN2_STOPSTART_DELAY || '0')
  const count = Number(process.env.GEN2_STOPSTART_COUNT || '30')
  const project = process.env.GEN2_STOPSTART_UPLOAD_PROJECT
  const memoryLog = process.env.GEN2_STOPSTART_MEMORY_LOG === 'yes'
  if (!host || !/^[a-f0-9]{32}$/.test(expected) || !output || count > 100 || count < 1 || delay < 0)
    throw new Error('Explicit bounded diagnostic configuration required')
  const events: unknown[] = []
  const originalFetch = global.fetch
  if (process.env.GEN2_TRACE_FETCH === 'yes') {
    global.fetch = async (...args) => {
      try { return await originalFetch(...args) } catch (error) {
        const detail = error as Error & { cause?: { code?: string; message?: string } }
        const input = args[0]
        events.push({ time: Date.now(), fetchFailure: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
          message: detail.message, cause: { code: detail.cause?.code, message: detail.cause?.message } })
        throw error
      }
    }
  }
  const record = async (value: object) => {
    events.push({ time: Date.now(), ...value })
    if (!memoryLog) await writeFile(output, JSON.stringify(events, null, 2))
  }
  const mode = async (expectedMode: number) => {
    const deadline = Date.now() + 10000
    while (Date.now() < deadline) {
      const response = await fetch(`http://${host}/api/plcdiagnostics`, { signal: AbortSignal.timeout(2000) })
      if (!response.ok) throw new Error(`Diagnostic HTTP ${response.status}`)
      const state = await response.json() as { mode: number }
      await record({ diagnostics: state })
      if (state.mode === expectedMode) return true
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    return false
  }
  try { for (let cycle = 0; cycle < count; cycle++) {
    if (project) {
      const compiler = new CompilerModule()
      compiler.halsFilePath = resolve('resources/sources/boards/hals.json')
      await compiler.handleUploadProgram({ projectPath: project, boardTarget: 'Eurosonic_Gen2_8KW', arduinoPlatform: '',
        compilationPath: join(project, 'build', 'Eurosonic_Gen2_8KW'), runtimeIpAddress: host,
        handleOutputData: (message, level) => { events.push({ time: Date.now(), uploadLog: message.toString(), level }) },
      })
      await record({ cycle, uploadCompleted: true })
      expect(await mode(8)).toBe(true)
    }
    await requestEurosonicControl(host, 'plcstop', 4000)
    await record({ cycle, command: 'stop' })
    expect(await mode(16)).toBe(true)
    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay))
    await requestEurosonicControl(host, 'plcstart', 4000)
    await record({ cycle, command: 'start' })
    await verifyEurosonicActivation(host, expected, 10000)
    await record({ cycle, identityConfirmedByProduction: true })
    const reached = await mode(8)
    await record({ cycle, reachedOp: reached })
    expect(reached).toBe(true)
    if (process.env.GEN2_STOPSTART_RESET === 'yes') {
      const programmer = process.env.GEN2_OPERATIONS_PROGRAMMER
      const serial = process.env.GEN2_OPERATIONS_STLINK
      if (!programmer || !serial) throw new Error('Verified reset-only configuration required')
      const reset = resetGen2ForTest(programmer, serial)
      await record({ cycle, reset })
      await verifyEurosonicActivation(host, expected, 30000)
      await record({ cycle, resetActivationConfirmed: true })
    }
    await new Promise((resolve) => setTimeout(resolve, 500))
  } } finally { global.fetch = originalFetch; await writeFile(output, JSON.stringify(events, null, 2)) }
}, 180000)
