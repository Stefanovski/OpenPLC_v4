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

const directory = process.env.GEN2_OVERRUN_PREPARE_DIR
const legacy = process.env.GEN2_OVERRUN_VARIANT === 'legacy'
const scalar = (name: string, value: 'udint' | 'dint'): PLCVariable => ({
  name,
  class: 'local',
  type: { definition: 'base-type', value },
  location: '',
  documentation: '',
})
const fixture = (): PLCProjectData => ({
  dataTypes: [],
  pous: [
    {
      type: 'program',
      data: {
        name: 'main',
        language: 'st',
        documentation: 'Finite no-IO/no-RETAIN overrun fixture; live execution separately authorized.',
        variables: [scalar('ScanCount', 'udint'), scalar('WorkCounter', 'udint'), scalar('LoopIndex', 'dint')],
        body: {
          language: 'st',
          value: `ScanCount := ScanCount + 1;
IF ScanCount = 50 THEN
    FOR LoopIndex := 1 TO 100000000 DO
        WorkCounter := WorkCounter + 1;
    END_FOR;
END_IF;`,
        },
      },
    },
    {
      type: 'program',
      data: {
        name: 'heartbeat',
        language: 'st',
        documentation: 'Independent harmless local counter, no IO/RETAIN.',
        variables: [scalar('Ticks', 'udint')],
        body: { language: 'st', value: 'Ticks := Ticks + 1;' },
      },
    },
  ],
  configuration: {
    resource: {
      globalVariables: [],
      tasks: [
        { name: 'task_overrun', triggering: 'Cyclic', interval: 'T#20ms', priority: 1 },
        { name: 'task_heartbeat', triggering: 'Cyclic', interval: 'T#50ms', priority: 0 },
      ],
      instances: [
        { name: 'instance0', task: 'task_overrun', program: 'main' },
        { name: 'instance1', task: 'task_heartbeat', program: 'heartbeat' },
      ],
    },
  },
})

;(directory ? test : test.skip)(
  'prepare verified two-task overrun fixture through actual editor build, host only',
  async () => {
    const project = checkedFixturePath(directory, process.env.GEN2_TEST_ROOT)
    await mkdir(project, { recursive: false })
    const data = fixture()
    if (legacy) {
      data.pous = data.pous.slice(0, 1)
      data.configuration.resource.tasks = data.configuration.resource.tasks.slice(0, 1)
      data.configuration.resource.instances = data.configuration.resource.instances.slice(0, 1)
    }
    const original = structuredClone(data),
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
    expect((await readFile(join(src, 'LOCATED_VARIABLES.h'), 'utf8')).trim()).toBe('')
    await expect(readFile(join(src, 'program.debug.json'))).rejects.toMatchObject({ code: 'ENOENT' })
    const resource = await readFile(join(src, 'Res0.c'), 'utf8')
    if (legacy) {
      expect(resource).not.toContain('EUROSONIC_TASKS_GENERATED')
      expect(binary.readUInt32LE(0x900)).toBe(0)
    } else {
      expect(resource).toContain('EUROSONIC_TASKS_GENERATED')
      expect(binary.readUInt32LE(0x900)).toBe(0x534b5450)
      expect(binary.readUInt32LE(0x904)).toBe(1)
      expect(binary.readUInt32LE(0x908)).toBe(144)
      expect(binary.readUInt32LE(0x90c)).toBe(2)
    }
    const tasks = (legacy ? [] : [0, 1]).map((index) => {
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
    expect(tasks).toEqual(
      legacy
        ? []
        : [
            { name: 'TASK_OVERRUN', intervalMs: 20, priority: 1 },
            { name: 'TASK_HEARTBEAT', intervalMs: 50, priority: 0 },
          ],
    )
    for (const offset of legacy ? [] : [0x988, 0x98c]) {
      const address = binary.readUInt32LE(offset)
      expect(address & 1).toBe(1)
      expect(address).toBeGreaterThanOrEqual(0x081c0401)
      expect(address).toBeLessThan(0x081c0000 + binary.length)
    }
    const objdump = process.env.GEN2_ARM_OBJDUMP || 'C:/sysgcc/arm-eabi/bin/arm-none-eabi-objdump.exe'
    const disassembly = execFileSync(objdump, ['-d', join(build, 'build/output/OpenPLC')], { encoding: 'utf8' })
    await writeFile(join(project, 'arm-disassembly.txt'), disassembly, { flag: 'wx' })
    expect(disassembly).toContain('<MAIN_body__>')
    if (legacy) expect(disassembly).not.toContain('<run_task>')
    else expect(disassembly).toContain('<run_task>')
    const probe = join(project, 'native-probe')
    await cp(src, probe, { recursive: true })
    await writeFile(join(probe, 'c_blocks.h'), '')
    await writeFile(
      join(probe, 'probe.c'),
      `#include <assert.h>\n#include <stdio.h>\n#include "POUS.h"\n#include "POUS.c"\n#undef ARDUINO\n#include "debug.c"
${legacy ? 'TIME __CURRENT_TIME={0};' : 'TIME native_time={0}; TIME *plc_task_time(void){return &native_time;}'}
unsigned long __tick=0; MAIN RES0__INSTANCE0; ${legacy ? '' : 'HEARTBEAT RES0__INSTANCE1;'}
uint8_t set_hardware_pwm(uint8_t a,float b,float c){assert(0);return 0;}
int main(void){ MAIN_init__(&RES0__INSTANCE0,0);${legacy ? '' : 'HEARTBEAT_init__(&RES0__INSTANCE1,0);'}
unsigned n=0,total=0;for(;n<4096;++n){plc_retain_variable_t v={0};int r=plc_storage_variable(n,&v);if(!r)break;assert(r==1);total+=v.size;}assert(n<4096&&total==0);
for(unsigned i=1;i<50;++i){MAIN_body__(&RES0__INSTANCE0);assert(RES0__INSTANCE0.SCANCOUNT.value==i&&RES0__INSTANCE0.WORKCOUNTER.value==0);}
MAIN_body__(&RES0__INSTANCE0);assert(RES0__INSTANCE0.WORKCOUNTER.value==100000000);MAIN_body__(&RES0__INSTANCE0);assert(RES0__INSTANCE0.WORKCOUNTER.value==100000000);
${legacy ? '' : 'for(unsigned i=1;i<=5;++i){HEARTBEAT_body__(&RES0__INSTANCE1);assert(RES0__INSTANCE1.TICKS.value==i);}'}
printf("descriptors=%u retainedBytes=%u; bounded loop100000000 once; independent heartbeat verified\\n",n,total);return 0;}`,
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
          taskAbi: legacy
            ? null
            : { address: '0x081C0900', magic: '0x534B5450', version: 1, size: 144, count: 2, tasks },
          taskName: legacy ? 'openplc' : 'TASK_OVERRUN',
          periodMs: 20,
          expectedBudgetMs: 500,
          expectedFaultReason: 2,
          triggerScan: 50,
          finiteLoopIterations: 100000000,
          noLocatedIO: true,
          statementDebug: false,
          retainProof,
          installationAuthorized: false,
          limits:
            'Host preparation only. Physical task preemption/watchdog recovery require separately frozen and authorized live execution.',
        },
        null,
        2,
      ),
      { flag: 'wx' },
    )
  },
  180000,
)
