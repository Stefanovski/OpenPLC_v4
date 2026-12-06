/** @jest-environment node */
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'

import { gvlFixture } from '../scripts/eurosonic/fixtures/gvl'
import { CompilerModule } from '../src/main/modules/compiler/compiler-module'
import { PlcBuildService } from '../src/main/services/plc-operations/build'

jest.mock('electron', () => ({
  app: { getPath: () => jest.requireActual<typeof import('node:os')>('node:os').tmpdir() },
  dialog: {},
}))

const execute = promisify(execFile)
const nm = 'C:/sysgcc/arm-eabi/bin/arm-none-eabi-nm.exe'
const available =
  process.platform === 'win32' &&
  [
    nm,
    'C:/sysgcc/arm-eabi/bin/arm-none-eabi-gcc.exe',
    'C:/sysgcc/cmake/bin/cmake.exe',
    'resources/bin/win32/x64/iec2c.exe',
    'resources/bin/win32/x64/xml2st.exe',
  ].every(existsSync)

async function checkLinkedMath(build: string) {
  const elf = join(build, 'output/OpenPLC')
  expect((await readFile(elf)).subarray(0, 4)).toEqual(Buffer.from([0x7f, 0x45, 0x4c, 0x46]))
  expect((await readFile(join(build, 'output/OPEN_PLC.bin'))).length).toBeGreaterThan(0)
  const { stdout: symbols } = await execute(nm, ['--defined-only', elf])
  expect(symbols).toMatch(/\bT fmod\r?$/m)
  const { stdout: unresolved } = await execute(nm, ['--undefined-only', elf])
  expect(unresolved.trim()).toBe('')
  expect(await readFile(join(build, 'OpenPLC.map'), 'utf8')).toMatch(/libm\.a/)
}

;(available ? describe : describe.skip)('GEN2 math library through real offline build paths', () => {
  let directory: string
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'plc-math-link-'))
  })
  afterEach(async () => {
    await rm(directory, { recursive: true, force: true })
  })

  test('editor REAL_TO_INT produces a validated ARM binary with resolved fmod', async () => {
    const data = gvlFixture()
    data.globalVariableLists = []
    data.pous[0].data.variables = [
      {
        name: 'InputValue',
        class: 'local',
        location: '',
        documentation: '',
        type: { definition: 'base-type', value: 'real' },
        initialValue: '1.75',
      },
      {
        name: 'OutputValue',
        class: 'local',
        location: '',
        documentation: '',
        type: { definition: 'base-type', value: 'int' },
      },
    ]
    data.pous[0].data.body = { language: 'st', value: 'OutputValue := REAL_TO_INT(InputValue);' }
    const original = structuredClone(data)
    const compiler = new CompilerModule()
    compiler.binaryDirectoryPath = resolve('resources/bin/win32/x64')
    compiler.sourceDirectoryPath = resolve('resources/sources')
    compiler.halsFilePath = resolve('resources/sources/boards/hals.json')
    compiler.iec2cBinaryPath = resolve('resources/bin/win32/x64/iec2c')
    compiler.xml2stBinaryPath = resolve('resources/bin/win32/x64/xml2st')
    const upload = jest.spyOn(compiler, 'handleUploadProgram').mockImplementation(() => {
      throw new Error('Offline link regression: upload forbidden')
    })
    const build = compiler.compileProgram.bind(compiler)
    const captured = join(directory, 'captured')
    compiler.compileProgram = async (...args: Parameters<CompilerModule['compileProgram']>) => {
      try {
        return await build(...args)
      } finally {
        await cp(join(args[0][0] as string, 'build'), captured, { recursive: true })
      }
    }
    try {
      const service = new PlcBuildService(compiler, join(directory, 'scratch'))
      const result = await service.compile({ board: 'Eurosonic_Gen2_8KW', data })
      if (!result.success) throw new Error(result.diagnostics)
      expect(result.diagnostics).toContain('PLC binary validated:')
      await checkLinkedMath(join(captured, 'Eurosonic_Gen2_8KW/build'))
      expect(data).toEqual(original)
      expect(await readdir(join(directory, 'scratch'))).toEqual([])
    } finally {
      expect(upload).not.toHaveBeenCalled()
      upload.mockRestore()
    }
  }, 180000)

  test.each([
    ['real_to_int_fixture.st', false],
    ['real_to_int_fixture.st', true],
    ['iec_semantics_fixture.st', false],
    ['iec_semantics_fixture.st', true],
  ] as const)(
    'direct ST %s (statement debug=%s) resolves math and emits ELF/BIN',
    async (fixture, statementDebug) => {
      const temp = join(directory, 'temporary-builds')
      await mkdir(temp)
      const { stdout } = await execute(
        'powershell.exe',
        [
          '-NoProfile',
          '-File',
          resolve('resources/sources/eurosonic/runtime/tests/build_storage_fixture.ps1'),
          '-Fixture',
          resolve('resources/sources/eurosonic/runtime/tests', fixture),
          ...(statementDebug ? ['-StatementDebug'] : []),
        ],
        { env: { ...process.env, TEMP: temp, TMP: temp }, timeout: 150000, maxBuffer: 8 * 1024 * 1024 },
      )
      expect(stdout).toContain('Fixture retained:')
      const stages = await readdir(temp)
      const stage = join(temp, stages.find((name) => name.startsWith('gen2-plc-fixture-'))!)
      await checkLinkedMath(join(stage, 'build'))
    },
    180000,
  )
})
