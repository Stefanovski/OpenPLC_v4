/** @jest-environment node */
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { gvlFixture } from '../scripts/eurosonic/fixtures/gvl'
import { CompilerModule } from '../src/main/modules/compiler/compiler-module'
import { PlcBuildService } from '../src/main/services/plc-operations/build'

jest.mock('electron', () => ({
  app: { getPath: () => jest.requireActual<typeof import('node:os')>('node:os').tmpdir() },
  dialog: {},
}))

const available =
  process.platform === 'win32' &&
  [
    'C:/sysgcc/arm-eabi/bin/arm-none-eabi-gcc.exe',
    'C:/sysgcc/cmake/bin/cmake.exe',
    'resources/bin/win32/x64/iec2c.exe',
    'resources/bin/win32/x64/xml2st.exe',
  ].every(existsSync)

;(available ? describe : describe.skip)('Editor build in a long retest workspace', () => {
  let directory: string
  let longRoot: string
  let localRoot: string
  let previousLocal: string | undefined
  beforeEach(async () => {
    previousLocal = process.env.LOCALAPPDATA
    directory = await mkdtemp(join(tmpdir(), 'editor-path-'))
    longRoot = join(directory, 'x'.repeat(150 - directory.length - 1))
    localRoot = join(directory, 'local')
    await mkdir(longRoot, { recursive: true })
    await writeFile(join(directory, 'sentinel.txt'), 'preserve existing input')
    process.env.LOCALAPPDATA = localRoot
  })
  afterEach(async () => {
    if (previousLocal === undefined) delete process.env.LOCALAPPDATA
    else process.env.LOCALAPPDATA = previousLocal
    expect(await readFile(join(directory, 'sentinel.txt'), 'utf8')).toBe('preserve existing input')
    await rm(directory, { recursive: true, force: true })
  })

  test.each(['iec', 'cpp', 'invalid'] as const)(
    'real %s build handles a 150-character workspace root',
    async (kind) => {
      expect(longRoot.length).toBe(150)
      const data = gvlFixture()
      if (kind === 'cpp') {
        data.pous.unshift({
          type: 'function-block',
          data: {
            name: 'NativeCounter',
            language: 'cpp',
            documentation: '',
            variables: [],
            body: { language: 'cpp', value: 'void setup() {}\nvoid loop() { GVL_State.Count += 1; }' },
          },
        })
        data.pous[1].data.variables.push({
          name: 'Native',
          class: 'local',
          location: '',
          documentation: '',
          type: { definition: 'derived', value: 'NativeCounter' },
        })
        const body = data.pous[1].data.body
        if (body.language !== 'st') throw new Error('Expected ST fixture')
        body.value += '\nNative();'
      } else if (kind === 'invalid') {
        data.pous[0].data.body = { language: 'st', value: 'GVL_State.Count := ;' }
      }
      const original = structuredClone(data)
      const compiler = new CompilerModule()
      compiler.binaryDirectoryPath = resolve('resources/bin/win32/x64')
      compiler.sourceDirectoryPath = resolve('resources/sources')
      compiler.halsFilePath = resolve('resources/sources/boards/hals.json')
      compiler.iec2cBinaryPath = resolve('resources/bin/win32/x64/iec2c')
      compiler.xml2stBinaryPath = resolve('resources/bin/win32/x64/xml2st')
      const upload = jest.spyOn(compiler, 'handleUploadProgram').mockImplementation(() => {
        throw new Error('Offline regression: upload forbidden')
      })
      const compile = jest.spyOn(compiler, 'compileProgram')
      try {
        const service = new PlcBuildService(compiler, longRoot)
        const result = await service.compile({ board: 'Eurosonic_Gen2_8KW', data })
        if (kind !== 'invalid') {
          if (!result.success) throw new Error(result.diagnostics)
          expect(result.diagnostics).toContain('PLC binary validated:')
          expect(result.repairable).toBe(false)
        } else {
          expect(result.success).toBe(false)
          expect(result.repairable).toBe(true)
          expect(result.diagnostics).toContain('Generated source excerpt (program.st)')
        }
        const usedDirectory = compile.mock.calls[0][0][0] as string
        expect(usedDirectory.startsWith(localRoot)).toBe(true)
        expect(existsSync(usedDirectory)).toBe(false)
        expect(await readdir(longRoot)).toEqual([])
        expect(await readdir(join(localRoot, 'Temp/OpenPLC/build'))).toEqual([])
        expect(service.active()).toBe(false)
        expect(data).toEqual(original)
        expect(upload).not.toHaveBeenCalled()
      } finally {
        compile.mockRestore()
        upload.mockRestore()
      }
    },
    180000,
  )
})
