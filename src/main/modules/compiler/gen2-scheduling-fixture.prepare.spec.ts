/** @jest-environment node */
// Host-only preparation. No live execution and no network API calls.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

import { checkedFixturePath } from '../../../../scripts/eurosonic/test-paths'
import type { PLCProjectData, PLCVariable } from '../../../types/PLC/open-plc'
import { CompilerModule } from './compiler-module'

jest.mock('electron', () => ({
  app: { getPath: () => jest.requireActual<typeof import('node:os')>('node:os').tmpdir() },
  dialog: {},
}))

const directory = process.env.GEN2_SCHEDULING_PREPARE_DIR
const scalar = (name: string, value: 'uint'): PLCVariable => ({
  name,
  class: 'local',
  type: { definition: 'base-type', value },
  location: '',
  documentation: '',
})
const fixture = (): PLCProjectData => ({
  dataTypes: [],
  pous: [
    ...(['main', 'slow'] as const).map((name, index) => ({
      type: 'program' as const,
      data: {
        name,
        language: 'st' as const,
        documentation: 'Normal periodic counter. Only virtual customer words, no physical IO or RETAIN.',
        variables: [scalar('Ticks', 'uint'), { ...scalar('Report', 'uint'), location: `%QW${1707 + index}` }],
        body: { language: 'st' as const, value: 'Ticks := Ticks + UINT#1;\nReport := Ticks;' },
      },
    })),
  ],
  configuration: {
    resource: {
      globalVariables: [],
      tasks: [
        { name: 'task_fast', triggering: 'Cyclic', interval: 'T#20ms', priority: 0 },
        { name: 'task_slow', triggering: 'Cyclic', interval: 'T#50ms', priority: 1 },
      ],
      instances: [
        { name: 'instance0', task: 'task_fast', program: 'main' },
        { name: 'instance1', task: 'task_slow', program: 'slow' },
      ],
    },
  },
})

;(directory ? test : test.skip)(
  'prepare normal two-task customer counters through actual editor build, host only',
  async () => {
    const project = checkedFixturePath(directory, process.env.GEN2_TEST_ROOT)
    await mkdir(project, { recursive: false })
    const data = fixture(),
      original = structuredClone(data),
      board = 'Eurosonic_Gen2_8KW'
    await writeFile(join(project, 'project-data.json'), JSON.stringify(data, null, 2), { flag: 'wx' })
    const compiler = new CompilerModule()
    compiler.binaryDirectoryPath = resolve('resources/bin/win32/x64')
    compiler.sourceDirectoryPath = resolve('resources/sources')
    compiler.halsFilePath = resolve('resources/sources/boards/hals.json')
    compiler.iec2cBinaryPath = resolve('resources/bin/win32/x64/iec2c')
    compiler.xml2stBinaryPath = resolve('resources/bin/win32/x64/xml2st')
    const upload = jest.spyOn(compiler, 'handleUploadProgram').mockImplementation(() => {
      throw Error('Host fixture cannot upload')
    })
    const logs: string[] = []
    let success = false
    try {
      await compiler.compileProgram(
        [project, board, null, true, data, null, null],
        {
          start() {},
          close() {},
          postMessage(v: { message?: string | Buffer; compilationSucceeded?: boolean }) {
            if (v.message) logs.push(v.message.toString())
            if (v.compilationSucceeded) success = true
          },
        },
        { makeRuntimeApiRequest: () => Promise.reject(Error('No hardware during preparation')) },
      )
    } finally {
      await writeFile(join(project, 'compile.log'), logs.join('\n'), { flag: 'wx' })
      expect(upload).not.toHaveBeenCalled()
      upload.mockRestore()
    }
    if (!success) throw Error(logs.join('\n'))
    expect(data).toEqual(original)
    const build = join(project, 'build', board),
      src = join(build, 'src')
    const image = join(build, 'build/output/OPEN_PLC.bin'),
      binary = await readFile(image)
    expect(binary.readUInt32LE(8)).toBe(0xcafebabe)
    expect(binary.readUInt32LE(12)).toBe(binary.length - 1024)
    const hash = (kind: string, value: Buffer) => createHash(kind).update(new Uint8Array(value)).digest('hex')
    expect(hash('md5', binary.subarray(1024))).toBe(binary.subarray(48, 64).toString('hex'))
    expect(binary.subarray(65, 97).toString('ascii')).toMatch(/^[a-f0-9]{32}$/)
    expect(binary.length % 32).toBe(0)
    const located = (await readFile(join(src, 'LOCATED_VARIABLES.h'), 'utf8')).trim().split(/\r?\n/)
    expect(located).toHaveLength(2)
    expect(located.slice().sort()).toEqual([
      '__LOCATED_VAR(UINT,__QW1707,Q,W,1707)',
      '__LOCATED_VAR(UINT,__QW1708,Q,W,1708)',
    ])
    await expect(readFile(join(src, 'program.debug.json'))).rejects.toMatchObject({ code: 'ENOENT' })
    const resource = await readFile(join(src, 'Res0.c'), 'utf8')
    expect(resource).toContain('EUROSONIC_TASKS_GENERATED')
    expect(binary.readUInt32LE(0x900)).toBe(0x534b5450)
    expect(binary.readUInt32LE(0x904)).toBe(1)
    expect(binary.readUInt32LE(0x908)).toBe(144)
    expect(binary.readUInt32LE(0x90c)).toBe(2)
    const tasks = [0, 1].map((index) => {
      const offset = 0x910 + index * 40
      return {
        name: binary
          .subarray(offset, offset + 32)
          .toString('ascii')
          .split('\0')[0],
        intervalMs: binary.readUInt32LE(offset + 32),
        priority: binary.readUInt32LE(offset + 36),
      }
    })
    expect(tasks).toEqual([
      { name: 'TASK_FAST', intervalMs: 20, priority: 0 },
      { name: 'TASK_SLOW', intervalMs: 50, priority: 1 },
    ])
    for (const offset of [0x988, 0x98c]) {
      const address = binary.readUInt32LE(offset)
      expect(address & 1).toBe(1)
      expect(address).toBeGreaterThanOrEqual(0x081c0401)
      expect(address).toBeLessThan(0x081c0000 + binary.length)
    }
    const objdump = process.env.GEN2_ARM_OBJDUMP || 'C:/sysgcc/arm-eabi/bin/arm-none-eabi-objdump.exe'
    const disassembly = execFileSync(objdump, ['-d', join(build, 'build/output/OpenPLC')], { encoding: 'utf8' })
    await writeFile(join(project, 'arm-disassembly.txt'), disassembly, { flag: 'wx' })
    expect(disassembly).toContain('<MAIN_body__>')
    expect(disassembly).toContain('<run_task>')
    const probe = join(project, 'native-probe')
    await cp(src, probe, { recursive: true })
    await writeFile(join(probe, 'c_blocks.h'), '')
    await writeFile(
      join(probe, 'probe.c'),
      `#include <assert.h>\n#include <stdio.h>\n#include "POUS.h"\n#include "POUS.c"\n#undef ARDUINO
#define __LOCATED_VAR(type,name,...) type storage##name; type *name = &storage##name;
#include "LOCATED_VARIABLES.h"
#include "debug.c"
TIME native_time={0}; TIME *plc_task_time(void){return &native_time;}
unsigned long __tick=0; MAIN RES0__INSTANCE0; SLOW RES0__INSTANCE1;
uint8_t set_hardware_pwm(uint8_t a,float b,float c){assert(0);return 0;}
int main(void){ MAIN_init__(&RES0__INSTANCE0,0);SLOW_init__(&RES0__INSTANCE1,0);
unsigned n=0,total=0;for(;n<4096;++n){plc_retain_variable_t v={0};int r=plc_storage_variable(n,&v);if(!r)break;assert(r==1);total+=v.size;}assert(n<4096&&total==0);
for(unsigned ms=0;ms<10000;ms+=10){if(ms%20==0)MAIN_body__(&RES0__INSTANCE0);if(ms%50==0)SLOW_body__(&RES0__INSTANCE1);}
assert(*__QW1707==500&&*__QW1708==200);assert(RES0__INSTANCE0.TICKS.value==500&&RES0__INSTANCE1.TICKS.value==200);
printf("descriptors=%u retainedBytes=%u; independent500/200 counters; only virtualQW1707/1708\\n",n,total);return 0;}`,
    )
    const gcc = resolve('.tooling/msys64/ucrt64/bin/gcc.exe')
    const options = {
      cwd: probe,
      encoding: 'utf8' as const,
      timeout: 60000,
      env: { ...process.env, PATH: `${dirname(gcc)};${process.env.PATH}` },
    }
    execFileSync(
      gcc,
      [
        '-std=gnu11',
        '-O0',
        '-DARDUINO',
        '-ffunction-sections',
        '-Wl,--gc-sections',
        '-Ilib',
        '-I.',
        '-I' + join(build, 'runtime'),
        'probe.c',
        '-o',
        'probe.exe',
      ],
      options,
    )
    const retainProof = execFileSync(join(probe, 'probe.exe'), [], options)
    expect(retainProof).toContain('retainedBytes=0')
    await writeFile(
      join(project, 'manifest.json'),
      JSON.stringify(
        {
          preparedUtc: new Date().toISOString(),
          hardwareAccess: false,
          image,
          bytes: binary.length,
          sha256: hash('sha256', binary),
          plcId: binary.subarray(65, 97).toString('ascii'),
          payloadMd5ForFaultBuild: binary.subarray(48, 64).toString('hex'),
          projectSourceSha256: hash('sha256', await readFile(join(project, 'project-data.json'))),
          stSha256: hash('sha256', await readFile(join(src, 'program.st'))),
          taskAbi: { address: '0x081C0900', magic: '0x534B5450', version: 1, size: 144, count: 2, tasks },
          virtualCustomerWords: [1707, 1708],
          expectedPeriodsMs: [20, 50],
          noPhysicalIO: true,
          noLocatedIO: false,
          statementDebug: false,
          retainProof,
          installationAuthorized: false,
          limits:
            'Host preparation only. Native manually dispatched500/200 scans are only fixture validation. Actual scheduling/rate requires separately frozen and authorized live execution; no hard real-time jitter claim.',
        },
        null,
        2,
      ),
      { flag: 'wx' },
    )
  },
  180000,
)
