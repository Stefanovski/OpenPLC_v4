/** @jest-environment node */
import { existsSync } from 'node:fs'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { gvlFixture } from '../../../../scripts/eurosonic/fixtures/gvl'
import { PlcBuildService } from '../../services/plc-operations/build'
import { CompilerModule } from './compiler-module'

jest.mock('electron', () => ({
  app: { getPath: () => jest.requireActual<typeof import('node:os')>('node:os').tmpdir() },
  dialog: {},
}))

const available =
  process.platform === 'win32' &&
  existsSync('C:/sysgcc/arm-eabi/bin/arm-none-eabi-gcc.exe') &&
  existsSync('C:/sysgcc/cmake/bin/cmake.exe') &&
  existsSync(resolve('resources/bin/win32/x64/iec2c.exe')) &&
  existsSync(resolve('resources/bin/win32/x64/xml2st.exe'))

;(available ? describe : describe.skip)('Eurosonic full offline compiler pipeline', () => {
  let directory: string
  let service: PlcBuildService
  let upload: jest.SpyInstance

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'plc-real-build-'))
    await writeFile(join(directory, 'source-sentinel.txt'), 'original project must remain unchanged')
    const compiler = new CompilerModule()
    compiler.binaryDirectoryPath = resolve('resources/bin/win32/x64')
    compiler.sourceDirectoryPath = resolve('resources/sources')
    compiler.halsFilePath = resolve('resources/sources/boards/hals.json')
    compiler.iec2cBinaryPath = resolve('resources/bin/win32/x64/iec2c')
    compiler.xml2stBinaryPath = resolve('resources/bin/win32/x64/xml2st')
    upload = jest.spyOn(compiler, 'handleUploadProgram').mockImplementation(() => {
      throw new Error('Device uploads are forbidden in this offline compiler test')
    })
    service = new PlcBuildService(compiler, join(directory, 'scratch'))
  })

  afterEach(async () => {
    expect(upload).not.toHaveBeenCalled()
    expect(await readFile(join(directory, 'source-sentinel.txt'), 'utf8')).toBe(
      'original project must remain unchanged',
    )
    expect(await readdir(join(directory, 'scratch'))).toEqual([])
    upload.mockRestore()
    await rm(directory, { recursive: true, force: true })
  })

  test.each([false, true])(
    'compiles the real GVL project through the editor build service (C++=%s)',
    async (cpp) => {
      const data = gvlFixture()
      if (cpp) {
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
          type: { definition: 'derived', value: 'NativeCounter' },
          location: '',
          documentation: '',
        })
        const body = data.pous[1].data.body
        if (body.language !== 'st') throw new Error('Expected ST fixture')
        body.value += '\nNative();'
      }
      const original = structuredClone(data)
      const result = await service.compile({ board: 'Eurosonic_Gen2_8KW', data })
      if (!result.success) throw new Error(result.diagnostics)
      expect(result.diagnostics).toContain('PLC binary validated:')
      expect(result.diagnostics).toContain('BUILD FINISHED SUCCESSFULLY.')
      expect(result.repairable).toBe(false)
      expect(service.active()).toBe(false)
      expect(data).toEqual(original)
    },
    180000,
  )

  test('reports a real IEC syntax failure without claiming successful compilation', async () => {
    const data = gvlFixture()
    const body = data.pous[0].data.body
    if (body.language !== 'st') throw new Error('Expected ST fixture')
    body.value = 'GVL_State.Count := ;'
    const result = await service.compile({ board: 'Eurosonic_Gen2_8KW', data })
    expect(result.success).toBe(false)
    expect(result.repairable).toBe(true)
    expect(result.diagnostics).toContain('program.st:')
    expect(result.diagnostics).not.toContain('BUILD FINISHED SUCCESSFULLY.')
    expect(service.active()).toBe(false)
  }, 180000)
})
