/** @jest-environment node */
// Explicit opt-in acceptance runner. Default Jest runs never contact hardware.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

import { checkedDeviceTarget, checkedFixturePath } from '../../../../scripts/eurosonic/test-paths'
import type { PLCProjectData } from '../../../types/PLC/open-plc'
import type { PlcDebugExecute, PlcDebugResult } from '../../../types/plc-operations/debugger'
import { loadVerifiedDebugSource } from '../../services/plc-operations/debug-source'
import { PlcDebugger } from '../../services/plc-operations/debugger'
import { IecDebugState, ModbusTcpClient } from '../modbus/modbus-client'
import { CompilerModule } from './compiler-module'

jest.mock('electron', () => ({
  app: { getPath: () => jest.requireActual<typeof import('node:os')>('node:os').tmpdir() },
  dialog: {},
}))

const mode = process.env.GEN2_DEBUG_PROOF_MODE
const project = process.env.GEN2_DEBUG_PROOF_PROJECT || ''
const board = 'Eurosonic_Gen2_8KW'
const alternate = process.env.GEN2_DEBUG_PROOF_VARIANT === 'alternate'
const countName = alternate ? 'Total' : 'Count'
const mirrorName = alternate ? 'Echo' : 'Mirror'
const fixture = (): PLCProjectData => ({
  dataTypes: [],
  pous: [
    {
      type: 'program',
      data: {
        name: 'main',
        language: 'st',
        documentation: 'Isolated debugger fixture: no IO, files or RETAIN.',
        variables: [countName, mirrorName].map((name) => ({
          name,
          class: 'local',
          type: { definition: 'base-type', value: 'udint' },
          location: '',
          documentation: '',
          debug: true,
        })),
        body: {
          language: 'st',
          value: `${countName} := ${countName} + ${alternate ? 3 : 1};\n${mirrorName} := ${countName};`,
        },
      },
    },
  ],
  configuration: {
    resource: {
      globalVariables: [],
      tasks: [{ name: 'task0', triggering: 'Cyclic', interval: 'T#20ms', priority: 1 }],
      instances: [{ name: 'instance0', task: 'task0', program: 'main' }],
    },
  },
})
const request = (data: PLCProjectData): PlcDebugExecute => ({
  projectPath: project,
  board,
  host: process.env.GEN2_DEBUG_PROOF_HOST || 'localhost',
  sessionId: null,
  command: { operation: 'connect', variables: [], statementId: 0 },
  confirmExecution: false,
  data,
})
const checkProject = (existing = false) => checkedFixturePath(project, process.env.GEN2_TEST_ROOT, existing)

;(mode === 'prepare' ? test : test.skip)(
  'prepare source-verified no-IO no-RETAIN debug fixture without device access',
  async () => {
    checkProject()
    await mkdir(project, { recursive: false })
    const data = fixture()
    await writeFile(join(project, 'project-data.json'), JSON.stringify(data, null, 2), { flag: 'wx' })
    const compiler = new CompilerModule()
    compiler.binaryDirectoryPath = resolve('resources/bin/win32/x64')
    compiler.sourceDirectoryPath = resolve('resources/sources')
    compiler.halsFilePath = resolve('resources/sources/boards/hals.json')
    compiler.iec2cBinaryPath = resolve('resources/bin/win32/x64/iec2c')
    compiler.xml2stBinaryPath = resolve('resources/bin/win32/x64/xml2st')
    const upload = jest.spyOn(compiler, 'handleUploadProgram').mockImplementation(() => {
      throw Error('Fixture preparation cannot upload')
    })
    const log: string[] = []
    let success = false
    try {
      await compiler.compileProgram(
        [project, board, null, true, data, null, null, true],
        {
          start() {},
          close() {},
          postMessage(v: { message?: string | Buffer; compilationSucceeded?: boolean }) {
            if (v.message) log.push(v.message.toString())
            if (v.compilationSucceeded) success = true
          },
        },
        { makeRuntimeApiRequest: () => Promise.reject(Error('No hardware during preparation')) },
      )
    } finally {
      await writeFile(join(project, 'compile.log'), log.join('\n'))
      expect(upload).not.toHaveBeenCalled()
      upload.mockRestore()
    }
    if (!success) throw Error(log.join('\n'))
    const src = join(project, 'build', board, 'src')
    expect((await readFile(join(src, 'LOCATED_VARIABLES.h'), 'utf8')).trim()).toBe('')
    const verified = await loadVerifiedDebugSource(request(data))
    const count = verified.metadata.variables.find((v) => v.path.endsWith('.' + countName.toUpperCase()))!
    const mirror = verified.metadata.variables.find((v) => v.path.endsWith('.' + mirrorName.toUpperCase()))!
    expect(count).toBeDefined()
    expect(mirror).toBeDefined()
    const statements = verified.metadata.statements.filter(
      (s) => verified.metadata.pous.find((p) => p.id === s.pou_id)?.name.toLowerCase() === 'main',
    )
    expect(statements.length).toBeGreaterThanOrEqual(2)
    // Execute the generated non-RETAIN descriptor after real POU initialization.
    const gcc = resolve('.tooling/msys64/ucrt64/bin/gcc.exe')
    await writeFile(join(src, 'c_blocks.h'), '')
    await writeFile(
      join(src, 'retain_probe.c'),
      `#include <assert.h>\n#include <stdio.h>\n#include "POUS.h"\n#include "POUS.c"\n#undef ARDUINO\n#include "debug.c"\nTIME __CURRENT_TIME={0};\nunsigned long __tick=0;\nMAIN RES0__INSTANCE0;\nuint8_t set_hardware_pwm(uint8_t a,float b,float c){assert(0);return 0;}\nint main(void){MAIN_init__(&RES0__INSTANCE0,0);unsigned n=0,total=0;for(;n<4096;++n){plc_retain_variable_t v={0};int r=plc_storage_variable(n,&v);if(!r)break;assert(r==1);total+=v.size;}assert(n<4096&&total==0);printf("descriptors=%u retainedBytes=%u\\n",n,total);return 0;}\n`,
    )
    const options = {
      cwd: src,
      timeout: 60000,
      encoding: 'utf8' as const,
      env: { ...process.env, PATH: `${dirname(gcc)};${process.env.PATH}` },
    }
    execFileSync(
      gcc,
      [
        '-std=gnu11',
        '-DPLC_DEBUG_HOST_TEST',
        '-DPLC_DEBUG_HOST_VARIABLE_ADAPTER',
        '-DARDUINO',
        '-ffunction-sections',
        '-Wl,--gc-sections',
        '-Ilib',
        '-I.',
        '-I../runtime',
        'retain_probe.c',
        '../runtime/plc_debug_runtime.c',
        '-o',
        'retain_probe.exe',
      ],
      options,
    )
    const retainProof = execFileSync(join(src, 'retain_probe.exe'), [], options)
    expect(retainProof).toContain('retainedBytes=0')
    const image = join(project, 'build', board, 'build/output/OPEN_PLC.bin'),
      binary = await readFile(image)
    expect(binary.subarray(65, 97).toString('ascii')).toBe(verified.md5)
    await writeFile(
      join(project, 'fixture-manifest.json'),
      JSON.stringify(
        {
          image,
          bytes: binary.length,
          sha256: createHash('sha256').update(new Uint8Array(binary)).digest('hex'),
          md5: verified.md5,
          sourceIdentity: verified.identity,
          count,
          mirror,
          statements,
          retainProof,
          noLocatedIO: true,
        },
        null,
        2,
      ),
      { flag: 'wx' },
    )
  },
  180000,
)
;(mode === 'mismatch' || mode === 'fixture' ? test : test.skip)(
  'real source-verified debugger acceptance; explicitly authorized target only',
  async () => {
    checkProject(true)
    const target = checkedDeviceTarget(process.env.GEN2_DEBUG_PROOF_HOST, process.env.GEN2_DEBUG_PROOF_UID)
    const evidence = process.env.GEN2_DEBUG_PROOF_EVIDENCE
    checkedFixturePath(evidence, process.env.GEN2_TEST_ROOT)
    // Reserve evidence before any device access: never overwrite previous results.
    await writeFile(evidence!, '[]', { flag: 'wx' })
    const identity = (await fetch(`http://${target.host}/api/identity`, { signal: AbortSignal.timeout(3000) }).then(
      (r) => r.json(),
    )) as { uid: string }
    expect(identity.uid).toBe(target.uid)
    const data = JSON.parse(await readFile(join(project, 'project-data.json'), 'utf8')) as PLCProjectData
    const manifest = JSON.parse(await readFile(join(project, 'fixture-manifest.json'), 'utf8')) as {
      md5: string
      count: { path: string }
      mirror: { path: string }
      statements: Array<{ id: number; line: number }>
    }
    const events: Array<unknown> = []
    let client: ModbusTcpClient | undefined
    const service = new PlcDebugger(loadVerifiedDebugSource, (host) => {
      client = new ModbusTcpClient({ host, port: 502, timeout: 3000 })
      for (const name of [
        'getMd5Hash',
        'getIecDebugCapabilities',
        'getIecDebugStatus',
        'readIecDebugVariable',
        'getIecDebugCallStack',
        'setIecDebugBreakpoint',
        'clearIecDebugBreakpoint',
        'continueIecDebug',
        'stepIntoIecDebug',
      ] as const) {
        const original = client[name].bind(client) as (...args: unknown[]) => Promise<unknown>
        Object.assign(client, {
          [name]: async (...args: unknown[]) => {
            events.push({ utc: new Date().toISOString(), method: name, args })
            return original(...args)
          },
        })
      }
      return client
    })
    const base = request(data)
    base.command.variables = [manifest.count.path, manifest.mirror.path]
    const action = async (operation: PlcDebugExecute['command']['operation'], statementId = 0) => {
      const r = await service.execute({
        ...base,
        command: { ...base.command, operation, statementId },
        confirmExecution: !['connect', 'observe', 'disconnect'].includes(operation),
      })
      events.push({ utc: new Date().toISOString(), operation, result: r })
      if (r.sessionId) base.sessionId = r.sessionId
      return r
    }
    const good = (r: PlcDebugResult) => {
      if (!r.success) throw Error(r.error)
      return r
    }
    const value = (r: PlcDebugResult, path: string) => Number(r.values!.find((v) => v.path === path)!.value)
    const until = async (probe: () => Promise<PlcDebugResult>, accept: (r: PlcDebugResult) => boolean) => {
      const end = Date.now() + 5000
      while (Date.now() < end) {
        const r = good(await probe())
        if (accept(r)) return r
        await new Promise((r) => setTimeout(r, 50))
      }
      throw Error('Debugger condition not reached in 5s')
    }
    let breakpoint: number | undefined
    try {
      const connected = await action('connect')
      if (mode === 'mismatch') {
        expect(connected.success).toBe(false)
        expect(connected.error).toContain('PLC program does not match local debug build')
        expect(
          events.filter((e) => (e as { method?: string }).method).map((e) => (e as { method: string }).method),
        ).toEqual(['getMd5Hash'])
        return
      }
      good(connected)
      breakpoint = [...manifest.statements].sort((a, b) => a.line - b.line)[0].id
      good(await action('set-breakpoint', breakpoint))
      const halted = await until(
        () => action('observe'),
        (r) => r.status?.state === 1 && r.status.statementId === breakpoint,
      )
      const count = value(halted, manifest.count.path),
        mirror = value(halted, manifest.mirror.path)
      for (let i = 0; i < 3; i++) {
        await new Promise((r) => setTimeout(r, 100))
        const r = good(await action('observe'))
        expect(r.status).toEqual(halted.status)
        expect(r.values).toEqual(halted.values)
      }
      good(await action('step-into'))
      const stepped = await until(
        () => action('observe'),
        (r) => r.status?.state === 1 && r.status.statementId !== breakpoint,
      )
      expect(value(stepped, manifest.count.path)).toBe(count + 1)
      expect(value(stepped, manifest.mirror.path)).toBe(mirror)
      good(await action('clear-breakpoint', breakpoint))
      breakpoint = undefined
      good(await action('continue'))
      await until(
        () => action('observe'),
        (r) => r.status?.state === 0 && value(r, manifest.count.path) > count + 2,
      )
      good(await action('disconnect'))
    } finally {
      // On any failure, remove only our breakpoint and resume only our installed fixture.
      if (mode === 'fixture' && client?.isConnected()) {
        try {
          if ((await client.getMd5Hash()) === manifest.md5) {
            if (breakpoint !== undefined) await client.clearIecDebugBreakpoint(breakpoint)
            if ((await client.getIecDebugStatus()).state === IecDebugState.HALTED) await client.continueIecDebug()
          }
        } catch (error) {
          events.push({ cleanupError: String(error) })
        }
      }
      service.close()
      await writeFile(evidence!, JSON.stringify(events, null, 2))
    }
  },
  60000,
)
