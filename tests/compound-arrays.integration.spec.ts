/** @jest-environment node */
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'

import { gvlFixture } from '../scripts/eurosonic/fixtures/gvl'
import { CompilerModule } from '../src/main/modules/compiler/compiler-module'
import { PlcBuildService } from '../src/main/services/plc-operations/build'
import { parseDataTypeEditorCode } from '../src/renderer/utils/data-type-code'
import type { PLCDataType } from '../src/types/PLC/open-plc'

jest.mock('electron', () => ({
  app: { getPath: () => jest.requireActual<typeof import('node:os')>('node:os').tmpdir() },
  dialog: {},
}))

const execute = promisify(execFile)
const available =
  process.platform === 'win32' &&
  [
    'C:/sysgcc/arm-eabi/bin/arm-none-eabi-gcc.exe',
    'C:/sysgcc/cmake/bin/cmake.exe',
    'resources/bin/win32/x64/iec2c.exe',
    'resources/bin/win32/x64/xml2st.exe',
  ].every(existsSync)

function parseType(name: string, derivation: PLCDataType['derivation'], code: string): PLCDataType {
  const parsed = parseDataTypeEditorCode(code, { name, derivation } as PLCDataType)
  if (!parsed.dataType || parsed.error) throw new Error(parsed.error || 'Missing parsed datatype')
  return parsed.dataType
}

;(available ? describe : describe.skip)('Compound arrays through production GEN2 build paths (offline)', () => {
  let directory: string
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'plc-compound-array-'))
  })
  afterEach(async () => {
    await rm(directory, { recursive: true, force: true })
  })

  test.each(['scalar-array', 'single-structure', 'structure-array', 'negative-structure-array'] as const)(
    'editor project %s produces a validated ARM binary',
    async (kind) => {
      const data = gvlFixture()
      data.globalVariableLists = []
      data.dataTypes = []
      const lower = kind === 'negative-structure-array' ? -1 : 0
      const upper = kind === 'negative-structure-array' ? 1 : 0
      if (kind !== 'scalar-array')
        data.dataTypes.push(
          parseType('SampleRecord', 'structure', 'TYPE\nSampleRecord : STRUCT\n Value : DINT;\nEND_STRUCT;\nEND_TYPE'),
        )
      if (kind !== 'single-structure')
        data.dataTypes.push(
          parseType(
            'SamplesType',
            'array',
            `TYPE\nSamplesType : ARRAY[${lower}..${upper}] OF ${kind === 'scalar-array' ? 'DINT' : 'SampleRecord'};\nEND_TYPE`,
          ),
        )
      data.pous[0].data.variables = [
        {
          name: 'Sample',
          class: 'local',
          location: '',
          documentation: '',
          type: { definition: 'user-data-type', value: kind === 'single-structure' ? 'SampleRecord' : 'SamplesType' },
        },
      ]
      data.pous[0].data.body = {
        language: 'st',
        value:
          kind === 'single-structure'
            ? 'Sample.Value := 7;'
            : `Sample[${lower}]${kind === 'scalar-array' ? '' : '.Value'} := 7;`,
      }
      const original = structuredClone(data)
      const compiler = new CompilerModule()
      compiler.binaryDirectoryPath = resolve('resources/bin/win32/x64')
      compiler.sourceDirectoryPath = resolve('resources/sources')
      compiler.halsFilePath = resolve('resources/sources/boards/hals.json')
      compiler.iec2cBinaryPath = resolve('resources/bin/win32/x64/iec2c')
      compiler.xml2stBinaryPath = resolve('resources/bin/win32/x64/xml2st')
      const upload = jest.spyOn(compiler, 'handleUploadProgram').mockImplementation(() => {
        throw new Error('Offline test: upload forbidden')
      })
      // Capture real generator output before the build service removes its temporary project.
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
        expect(data).toEqual(original)
        expect(await readdir(join(directory, 'scratch'))).toEqual([])
        if (kind.includes('structure-array')) {
          const src = join(captured, 'Eurosonic_Gen2_8KW', 'src')
          const header = await readFile(join(src, 'POUS.h'), 'utf8')
          expect(header.indexOf('} SAMPLERECORD;')).toBeGreaterThan(-1)
          expect(header.indexOf('} SAMPLERECORD;')).toBeLessThan(header.indexOf('__DECLARE_ARRAY_TYPE('))
          const csv = await readFile(join(src, 'VARIABLES.csv'), 'utf8')
          for (let index = 0; index <= upper - lower; index++)
            expect(csv).toContain(`SAMPLE.value.table[${index}].VALUE;DINT;DINT;`)
        }
      } finally {
        expect(upload).not.toHaveBeenCalled()
        upload.mockRestore()
      }
    },
    180000,
  )

  test.each(['0..0', '-1..1'])(
    'direct ST array [%s] of native structures produces ELF/BIN and valid CSV',
    async (bounds) => {
      const fixture = join(directory, 'program.st')
      await writeFile(
        fixture,
        `TYPE
SampleRecord : STRUCT
 Value : DINT;
 Enabled : BOOL;
END_STRUCT;
SamplesType : ARRAY[${bounds}] OF SampleRecord;
END_TYPE
PROGRAM main
VAR
 First, Second : SamplesType;
END_VAR
VAR RETAIN
 Copied : SampleRecord;
END_VAR
First[${bounds.split('..')[0]}].Value := 7;
Second[${bounds.split('..')[0]}].Enabled := TRUE;
Copied := First[${bounds.split('..')[0]}];
END_PROGRAM
CONFIGURATION Config0
RESOURCE Res0 ON PLC
TASK task0(INTERVAL := T#10ms, PRIORITY := 0);
PROGRAM instance0 WITH task0 : main;
END_RESOURCE
END_CONFIGURATION
`,
      )
      const temp = join(directory, 'temporary-builds')
      await mkdir(temp)
      const { stdout } = await execute(
        'powershell.exe',
        [
          '-NoProfile',
          '-File',
          resolve('resources/sources/eurosonic/runtime/tests/build_storage_fixture.ps1'),
          '-Fixture',
          fixture,
        ],
        { env: { ...process.env, TEMP: temp, TMP: temp }, timeout: 150000, maxBuffer: 8 * 1024 * 1024 },
      )
      expect(stdout).toContain('Fixture retained:')
      const stages = await readdir(temp)
      const stage = join(temp, stages.find((name) => name.startsWith('gen2-plc-fixture-'))!)
      expect((await readFile(join(stage, 'build/output/OPEN_PLC.bin'))).length).toBeGreaterThan(0)
      const csv = await readFile(join(stage, 'src/VARIABLES.csv'), 'utf8')
      const variables = csv.split('// Variables')[1].split('// Ticktime')[0].trim().split(/\r?\n/).filter(Boolean)
      expect(variables.every((line) => line.split(';').length === 8)).toBe(true)
      const count = bounds === '0..0' ? 1 : 3
      for (const name of ['FIRST', 'SECOND'])
        for (let index = 0; index < count; index++) {
          expect(csv).toContain(`${name}.value.table[${index}].VALUE;DINT;DINT;`)
          expect(csv).toContain(`${name}.value.table[${index}].ENABLED;BOOL;BOOL;`)
        }
    },
    180000,
  )
})
