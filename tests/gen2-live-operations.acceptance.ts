/** @jest-environment node */
// Explicit device acceptance only. The TestLab worker owns backup/restoration.
import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

import { checkedDeviceTarget, checkedFixturePath } from '../scripts/eurosonic/test-paths'
import { CompilerModule } from '../src/main/modules/compiler/compiler-module'
import * as activation from '../src/main/modules/compiler/eurosonic-activation'
import { ModbusTcpClient } from '../src/main/modules/modbus/modbus-client'
import { loadVerifiedDebugSource } from '../src/main/services/plc-operations/debug-source'
import { PlcDebugger } from '../src/main/services/plc-operations/debugger'
import type { PLCProjectData } from '../src/types/PLC/open-plc'
import type { PlcDebugExecute, PlcDebugResult } from '../src/types/plc-operations/debugger'
import { resetGen2ForTest } from './gen2-reset-helper'

jest.mock('electron', () => ({
  app: { getPath: () => jest.requireActual<typeof import('node:os')>('node:os').tmpdir() },
  dialog: {},
}))

const mode = process.env.GEN2_OPERATIONS_MODE
const enabled = mode === 'activation' || mode === 'reconnect'

;(enabled ? test : test.skip)(
  'real activation or reconnect through production OpenPLC services',
  async () => {
    const target = checkedDeviceTarget(process.env.GEN2_DEBUG_PROOF_HOST, process.env.GEN2_DEBUG_PROOF_UID)
    const root = process.env.GEN2_TEST_ROOT
    const project = checkedFixturePath(process.env.GEN2_DEBUG_PROOF_PROJECT, root, true)
    const output = checkedFixturePath(process.env.GEN2_OPERATIONS_EVIDENCE, root)
    const second = mode === 'reconnect' ? checkedFixturePath(process.env.GEN2_OPERATIONS_SECOND, root, true) : ''
    const identity = (await fetch(`http://${target.host}/api/identity`).then((r) => r.json())) as { uid: string }
    expect(identity.uid).toBe(target.uid)
    const data = JSON.parse(await readFile(join(project, 'project-data.json'), 'utf8')) as PLCProjectData
    const manifest = JSON.parse(await readFile(join(project, 'fixture-manifest.json'), 'utf8')) as {
      image: string
      md5: string
      count: { path: string }
      mirror: { path: string }
    }
    const events: unknown[] = []
    const failures: string[] = []
    const logs: Array<{ message: string; level: string }> = []
    await writeFile(output, '{}', { flag: 'wx' })
    const compiler = new CompilerModule()
    compiler.halsFilePath = resolve('resources/sources/boards/hals.json')
    const upload = async (directory: string) =>
      compiler.handleUploadProgram({
        projectPath: directory,
        boardTarget: 'Eurosonic_Gen2_8KW',
        arduinoPlatform: '',
        compilationPath: join(directory, 'build', 'Eurosonic_Gen2_8KW'),
        runtimeIpAddress: target.host,
        handleOutputData: (message, level) => {
          logs.push({ message: message.toString(), level: level || 'info' })
        },
      })
    const diagnostics = async () =>
      fetch(`http://${target.host}/api/plcdiagnostics`).then((r) => r.json()) as Promise<{ mode: number }>
    const waitMode = async (expected: number, required = true) => {
      const deadline = Date.now() + 10000
      let actual = -1
      while (Date.now() < deadline) {
        actual = (await diagnostics()).mode
        events.push({ step: 'mode-observation', expected, actual, time: Date.now() })
        if (actual === expected) return true
        await new Promise((r) => setTimeout(r, 100))
      }
      if (required) expect(actual).toBe(expected)
      return false
    }
    const req = (directory: string, model: PLCProjectData): PlcDebugExecute => ({
      projectPath: directory,
      board: 'Eurosonic_Gen2_8KW',
      host: target.host,
      sessionId: null,
      command: { operation: 'connect', variables: [], statementId: 0 },
      confirmExecution: false,
      data: model,
    })
    try {
      expect(await upload(project)).toEqual({ success: true })
      await activation.verifyEurosonicActivation(target.host, manifest.md5)
      await waitMode(8)
      events.push({ step: 'production-upload-and-activation', md5: manifest.md5 })
      if (mode === 'activation') {
        await activation.requestEurosonicControl(target.host, 'plcstop', 4000)
        await waitMode(16)
        // A stopped program may still expose its MD5; that is not activation.
        await expect(activation.verifyEurosonicActivation(target.host, manifest.md5, 1500)).rejects.toThrow('SafeOp (16)')
        await waitMode(16)
        events.push({ step: 'stopped-program-activation-rejected' })
        await activation.requestEurosonicControl(target.host, 'plcstart', 4000)
        await activation.verifyEurosonicActivation(target.host, manifest.md5)
        if (!(await waitMode(8, false))) failures.push('PLC bleibt nach Stop/Start mindestens 10 Sekunden im SafeOp statt Op.')
        // Actual reset-only CLI command, never -d/-w/erase or option-byte changes.
        const programmer = process.env.GEN2_OPERATIONS_PROGRAMMER!,
          serial = process.env.GEN2_OPERATIONS_STLINK!
        if (!programmer || !serial) throw Error('Verified reset-only recovery configuration required')
        const reset = resetGen2ForTest(programmer, serial)
        events.push({ step: 'reset-only', log: reset })
        await activation.verifyEurosonicActivation(target.host, manifest.md5, 30000)
        await waitMode(8)
        // Controlled stale expected identity: the real target still replies. Only
        // the comparison input is injected, not the transport, diagnostic or UI.
        const verify = activation.verifyEurosonicActivation
        const mismatch = manifest.md5[0] === '0' ? '1' + manifest.md5.slice(1) : '0' + manifest.md5.slice(1)
        const spy = jest
          .spyOn(activation, 'verifyEurosonicActivation')
          .mockImplementation((host) => verify(host, mismatch, 1500))
        try {
          await expect(upload(project)).rejects.toThrow('PLC program activation was not confirmed')
        } finally {
          spy.mockRestore()
        }
        expect(
          logs.some(
            (l) =>
              l.level === 'error' && l.message.includes('Target program:') && l.message.includes('No automatic retry'),
          ),
        ).toBe(true)
        await verify(target.host, manifest.md5)
        await waitMode(8)
        events.push({ step: 'controlled-stale-expected-identity', expected: mismatch, actual: manifest.md5 })
      } else {
        let client: ModbusTcpClient | undefined
        const service = new PlcDebugger(
          loadVerifiedDebugSource,
          (host) => (client = new ModbusTcpClient({ host, port: 502, timeout: 3000 })),
        )
        let request = req(project, data)
        request.command.variables = [manifest.count.path, manifest.mirror.path]
        const action = async (operation: PlcDebugExecute['command']['operation']) => {
          const r = await service.execute({ ...request, command: { ...request.command, operation } })
          events.push({ step: operation, result: r })
          request.sessionId = r.sessionId
          return r
        }
        const good = (r: PlcDebugResult) => {
          expect(r.success).toBe(true)
          expect(r.sourceMatch).toBe('verified')
          return r
        }
        const number = (r: PlcDebugResult, p: string) => Number(r.values!.find((v) => v.path === p)!.value)
        try {
          const first = good(await action('connect'))
          await new Promise((r) => setTimeout(r, 200))
          expect(number(good(await action('observe')), manifest.count.path)).toBeGreaterThan(
            number(first, manifest.count.path),
          )
          const oldSession = request.sessionId
          client!.disconnect() // Real TCP socket closure; no mocked read response.
          const lost = await action('observe')
          expect(lost.success).toBe(false)
          expect(lost.sessionId).toBeNull()
          expect(lost.values).toBeUndefined()
          expect(lost.error).toContain('Not connected')
          const reconnected = good(await action('connect'))
          expect(reconnected.sessionId).not.toBe(oldSession)
          const secondData = JSON.parse(await readFile(join(second, 'project-data.json'), 'utf8')) as PLCProjectData
          const secondManifest = JSON.parse(
            await readFile(join(second, 'fixture-manifest.json'), 'utf8'),
          ) as typeof manifest
          expect(secondManifest.md5).not.toBe(manifest.md5)
          expect(secondManifest.count.path).not.toBe(manifest.count.path)
          expect(await upload(second)).toEqual({ success: true })
          const changed = await action('observe')
          expect(changed.success).toBe(false)
          expect(changed.error).toContain('does not match local debug build')
          expect(changed.values).toBeUndefined()
          expect(changed.sessionId).toBeNull()
          request = req(second, secondData)
          request.command.variables = [secondManifest.count.path, secondManifest.mirror.path]
          const now = good(await action('connect'))
          expect(now.catalog!.variables.map((v) => v.path)).not.toContain(manifest.count.path)
          await new Promise((r) => setTimeout(r, 200))
          const later = good(await action('observe'))
          const delta = number(later, secondManifest.count.path) - number(now, secondManifest.count.path)
          expect(delta).toBeGreaterThan(0)
          expect(delta % 3).toBe(0)
          const closed = await action('disconnect')
          expect(closed.sessionId).toBeNull()
          expect(closed.values).toBeUndefined()
          expect(closed.operation).toContain('disconnect')
        } finally {
          service.close()
        }
      }
      expect(failures).toEqual([])
    } finally {
      await writeFile(output, JSON.stringify({ mode, events, logs, failures }, null, 2))
    }
  },
  180000,
)
