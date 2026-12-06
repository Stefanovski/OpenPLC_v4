/** @jest-environment node */
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'

import { parseIecDebugVariables, renderIecDebugVariableAdapter } from '../src/main/modules/compiler/iec-debug'

const execute = promisify(execFile)
const gcc = resolve('.tooling/msys64/ucrt64/bin/gcc.exe')

;(process.platform === 'win32' && existsSync(gcc) ? test : test.skip)(
  'typed debugger reads/writes native fields and rejects forcing without corrupting neighbors',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'plc-native-adapter-'))
    const src = join(root, 'src')
    const env = { ...process.env, PATH: dirname(gcc) + ';' + process.env.PATH }
    await mkdir(src)
    try {
      await cp(resolve('resources/sources/MatIEC/lib'), join(src, 'lib'), { recursive: true })
      await cp(resolve('tests/native_struct_debug.st'), join(src, 'program.st'))
      await mkdir(join(root, 'examples/Baremetal'), { recursive: true })
      await writeFile(join(root, 'examples/Baremetal/defines.h'), '')
      await writeFile(join(src, 'c_blocks.h'), '')
      await execute(resolve('resources/bin/win32/x64/iec2c.exe'), ['-f', '-p', '-i', '-l', '-Ilib', 'program.st'], {
        cwd: src,
        env,
      })
      await execute(
        resolve('resources/bin/win32/x64/xml2st.exe'),
        ['--generate-debug', join(src, 'program.st'), join(src, 'VARIABLES.csv')],
        { cwd: src, env },
      )
      const debug = await readFile(join(src, 'debug.c'), 'utf8')
      const variables = parseIecDebugVariables(await readFile(join(src, 'VARIABLES.csv'), 'utf8'), debug)
      const raw = variables.find((v) => v.name.endsWith('.ROOT.INNER.VALUE'))!
      const scalar = variables.find((v) => v.name.endsWith('.SCALAR'))!
      expect(raw).toBeDefined()
      expect(scalar).toBeDefined()
      await writeFile(join(src, 'adapter.c'), renderIecDebugVariableAdapter(variables))
      await writeFile(
        join(src, 'driver.c'),
        `
#include <assert.h>
#include <string.h>
#include "POUS.h"
#include "POUS.c"
TIME __CURRENT_TIME;
BOOL __DEBUG;
MAIN RES0__INSTANCE0;
uint8_t set_hardware_pwm(uint8_t pin, float frequency, float duty) { assert(0); return 0; }
#include "debug.c"
#include "adapter.c"
int main(void) {
  MAIN_init__(&RES0__INSTANCE0, 0);
  RES0__INSTANCE0.ROOT.value.INNER.VALUE = 123;
  RES0__INSTANCE0.ROOT.value.BEFORE = 0x11223344;
  RES0__INSTANCE0.ROOT.value.AFTER = 0x55667788;
  MAIN original = RES0__INSTANCE0;
  DINT value = 0; uint16_t size = 0; uint8_t forced = 99;
  assert(plc_debug_variable_read(${raw.id}U, PLC_DEBUG_VARIABLE_DINT, &value, sizeof(value), &size, &forced) == PLC_DEBUG_RESULT_OK);
  assert(value == 123 && size == sizeof(DINT) && forced == 0);
  value = 456;
  assert(plc_debug_variable_force(${raw.id}U, PLC_DEBUG_VARIABLE_DINT, &value, sizeof(value)) == PLC_DEBUG_RESULT_UNSUPPORTED);
  assert(plc_debug_variable_unforce(${raw.id}U) == PLC_DEBUG_RESULT_UNSUPPORTED);
  assert(!memcmp(&original, &RES0__INSTANCE0, sizeof original));
  assert(plc_debug_variable_write(${raw.id}U, PLC_DEBUG_VARIABLE_DINT, &value, sizeof(value)) == PLC_DEBUG_RESULT_OK);
  original.ROOT.value.INNER.VALUE = value;
  assert(!memcmp(&original, &RES0__INSTANCE0, sizeof original));
  assert(plc_debug_variable_force(${scalar.id}U, PLC_DEBUG_VARIABLE_DINT, &value, sizeof(value)) == PLC_DEBUG_RESULT_OK);
  assert(RES0__INSTANCE0.SCALAR.value == value && (RES0__INSTANCE0.SCALAR.flags & __IEC_FORCE_FLAG));
  assert(plc_debug_variable_unforce(${scalar.id}U) == PLC_DEBUG_RESULT_OK);
  return 0;
}
`,
      )
      await execute(
        gcc,
        [
          '-std=gnu11',
          '-DARDUINO',
          '-O2',
          '-Ilib',
          '-I.',
          '-I' + resolve('resources/sources/eurosonic/runtime'),
          'driver.c',
          '-o',
          'check.exe',
        ],
        { cwd: src, env },
      )
      await execute(join(src, 'check.exe'), [], { cwd: src, env })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  },
  90000,
)
