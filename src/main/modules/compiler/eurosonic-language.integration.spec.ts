/** @jest-environment node */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

import type { PLCProjectData, PLCVariable } from '../../../types/PLC/open-plc'
import { CompilerModule } from './compiler-module'

jest.mock('electron', () => ({
  app: { getPath: () => jest.requireActual<typeof import('node:os')>('node:os').tmpdir() },
  dialog: {},
}))

const gcc = resolve('.tooling/msys64/ucrt64/bin/gcc.exe')
const available =
  process.platform === 'win32' &&
  existsSync(gcc) &&
  existsSync('C:/sysgcc/arm-eabi/bin/arm-none-eabi-gcc.exe') &&
  existsSync(resolve('resources/bin/win32/x64/xml2st.exe'))
const scalar = (name: string, value: 'bool' | 'dint'): PLCVariable => ({
  name,
  class: 'local',
  type: { definition: 'base-type', value },
  location: '',
  documentation: '',
})
const bodies = {
  st: `IF ResetCmd THEN
  Count := 0;
ELSIF EnableCmd THEN
  Count := Count + 1;
END_IF;
Active := EnableCmd AND NOT ResetCmd;`,
  il: `LD ResetCmd
JMPC reset_count
LD EnableCmd
JMPC increment_count
JMP update_active
reset_count:
LD 0
ST Count
JMP update_active
increment_count:
LD Count
ADD 1
ST Count
update_active:
LD EnableCmd
ANDN ResetCmd
ST Active`,
}
const fixture = (language: 'st' | 'il'): PLCProjectData => ({
  dataTypes: [],
  pous: [
    {
      type: 'program',
      data: {
        name: 'main',
        language,
        documentation: '',
        variables: [
          scalar('EnableCmd', 'bool'),
          scalar('ResetCmd', 'bool'),
          scalar('Count', 'dint'),
          scalar('Active', 'bool'),
        ],
        body: { language, value: bodies[language] },
      },
    },
  ],
  configuration: {
    resource: {
      globalVariables: [],
      tasks: [{ name: 'task0', triggering: 'Cyclic', interval: 'T#10ms', priority: 1 }],
      instances: [{ name: 'instance0', task: 'task0', program: 'main' }],
    },
  },
})

;(available ? describe : describe.skip)('GEN2 ST/IL functional equivalence and target variants', () => {
  test.each([
    ['st', 'Eurosonic_Gen2_8KW'],
    ['il', 'Eurosonic_Gen2_8KW'],
    ['st', 'Agramkow_Gen2_3KW'],
    ['il', 'Agramkow_Gen2_3KW'],
  ] as const)(
    '%s compiles for %s and executes reset-priority logic for 260 cycles',
    async (language, board) => {
      const root = await mkdtemp(join(tmpdir(), 'gen2-language-'))
      const compiler = new CompilerModule()
      compiler.binaryDirectoryPath = resolve('resources/bin/win32/x64')
      compiler.sourceDirectoryPath = resolve('resources/sources')
      compiler.halsFilePath = resolve('resources/sources/boards/hals.json')
      compiler.iec2cBinaryPath = resolve('resources/bin/win32/x64/iec2c')
      compiler.xml2stBinaryPath = resolve('resources/bin/win32/x64/xml2st')
      const upload = jest.spyOn(compiler, 'handleUploadProgram').mockImplementation(() => {
        throw new Error('No uploads in host test')
      })
      const data = fixture(language),
        original = structuredClone(data)
      let success = false
      const logs: string[] = []
      try {
        await compiler.compileProgram(
          [root, board, null, true, data, null, null],
          {
            start() {},
            close() {},
            postMessage(value: { message?: string | Buffer; compilationSucceeded?: boolean }) {
              if (value.compilationSucceeded) success = true
              if (value.message) logs.push(value.message.toString())
            },
          },
          { makeRuntimeApiRequest: () => Promise.reject(new Error('No device access in host test')) },
        )
        if (!success) throw new Error(logs.join('\n'))
        expect(data).toEqual(original)
        const build = join(root, 'build', board),
          src = join(build, 'src')
        const binary = await readFile(join(build, 'build/output/OPEN_PLC.bin'))
        expect(binary.readUInt32LE(8)).toBe(0xcafebabe)
        expect(binary.readUInt32LE(12)).toBe(binary.length - 1024)
        expect(binary.subarray(48, 64).toString('hex')).toBe(
          createHash('md5')
            .update(new Uint8Array(binary.subarray(1024)))
            .digest('hex'),
        )
        expect(binary.subarray(65, 97).toString('utf8')).toMatch(/^[a-f0-9]{32}$/)
        expect(binary.length % 32).toBe(0)
        // Independent behavioral oracle; generated source is executed, not matched as text.
        await cp(resolve('resources/sources/MatIEC/lib'), join(src, 'lib'), { recursive: true })
        await writeFile(join(src, 'c_blocks.h'), '')
        await writeFile(
          join(src, 'host.c'),
          `#include <assert.h>
#include <stdio.h>
#include "POUS.h"
#include "POUS.c"
TIME __CURRENT_TIME = {0};
uint8_t set_hardware_pwm(uint8_t channel, float frequency, float duty) { assert(0); return 0; }
int main(void) {
  MAIN actual = {0}; MAIN_init__(&actual, 0);
  int expected = 0; unsigned seed = 0x1234;
  for (int i=0; i<260; ++i) {
    seed = seed * 1664525u + 1013904223u;
    int enable = i<4 ? (i&1) : ((seed>>16)&1);
    int reset = i<4 ? ((i>>1)&1) : ((seed>>23)&1);
    actual.ENABLECMD.value = enable; actual.RESETCMD.value = reset;
    if (reset) expected = 0; else if (enable) ++expected;
    MAIN_body__(&actual);
    assert(actual.COUNT.value == expected);
    assert(actual.ACTIVE.value == (enable && !reset));
  }
  puts("260 cycles: all input combinations and deterministic sequence passed");
  return 0;
}`,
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
            '-DARDUINO',
            '-ffunction-sections',
            '-Wl,--gc-sections',
            '-Ilib',
            '-I.',
            'host.c',
            '-o',
            'host.exe',
          ],
          options,
        )
        expect(execFileSync(join(src, 'host.exe'), [], options)).toContain(
          '260 cycles: all input combinations and deterministic sequence passed',
        )
        console.log(
          JSON.stringify({
            language,
            board,
            cycles: 260,
            imageBytes: binary.length,
            imageSha256: createHash('sha256').update(new Uint8Array(binary)).digest('hex'),
            plcId: binary.subarray(65, 97).toString('ascii'),
          }),
        )
      } finally {
        expect(upload).not.toHaveBeenCalled()
        upload.mockRestore()
        await rm(root, { recursive: true, force: true })
      }
    },
    180000,
  )
})
