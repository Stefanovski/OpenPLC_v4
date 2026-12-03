import { defaultDeviceConfiguration } from '@root/renderer/store/slices/device/data'
import { type PLCPou, PLCPouSchema, type PLCProject } from '@root/types/PLC/open-plc'
import { getExtensionFromLanguage } from '@root/utils/PLC/pou-file-extensions'
import { parseTextualPouFromString } from '@root/utils/PLC/pou-text-parser'
import { serializePouToText } from '@root/utils/PLC/pou-text-serializer'
import { existsSync, mkdirSync, promises as fs } from 'fs'
import { tmpdir } from 'os'
import { basename, dirname, join, resolve } from 'path'

import { gvlFixture } from '../../../../scripts/eurosonic/fixtures/gvl'
import { readProjectFiles } from './utils/read-project'

// Only the application utility facade and translated labels are replaced.
// All reads/writes, project schemas, migration and POU parsing stay real.
jest.mock('@root/main/utils', () => ({
  fileOrDirectoryExists: (path: string) => existsSync(path),
  createDirectory: (path: string) => mkdirSync(path, { recursive: true }),
}))
jest.mock('../../../utils/i18n', () => ({ i18n: { t: (key: string) => key } }))

let root: string
const project = (pous: PLCPou[] = []): PLCProject => ({
  meta: { name: 'GEN2 read compatibility', type: 'plc-project' },
  data: {
    dataTypes: [],
    pous,
    configuration: { resource: { globalVariables: [], tasks: [], instances: [] } },
  },
})
const source = (language: 'st' | 'il', value: number) =>
  `PROGRAM main\nVAR\n Counter : INT;\nEND_VAR\n${language === 'st' ? `Counter := ${value};` : `LD ${value}\nST Counter`}\nEND_PROGRAM\n`
const pou = (language: 'st' | 'il', value: number) =>
  parseTextualPouFromString(source(language, value), language, 'program')
const loadBodies = async () => {
  const result = await readProjectFiles(root)
  expect(result.success).toBe(true)
  expect(result.data?.pous).toHaveLength(1)
  return result.data!.pous.map((entry) => entry.data.body.value)
}

beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), 'openplc-read-compat-'))
  await fs.mkdir(join(root, 'devices'))
  await fs.mkdir(join(root, 'pous/programs'), { recursive: true })
  await fs.writeFile(join(root, 'devices/configuration.json'), JSON.stringify(defaultDeviceConfiguration))
  await fs.writeFile(join(root, 'devices/pin-mapping.json'), '[]')
  await fs.writeFile(join(root, 'project.json'), JSON.stringify(project()))
})

afterEach(async () => {
  jest.restoreAllMocks()
  // Only remove this test's resolved mkdtemp child, never a project/user path.
  expect(await fs.realpath(dirname(resolve(root)))).toBe(await fs.realpath(tmpdir()))
  expect(basename(root).startsWith('openplc-read-compat-')).toBe(true)
  await fs.rm(root, { recursive: true, force: true })
})

type Language = 'st' | 'il' | 'cpp' | 'python' | 'ld' | 'fbd'
function fixture(type: PLCPou['type'], language: Language, value: number, name = 'main'): PLCPou {
  const body =
    language === 'ld'
      ? {
          name,
          rungs: [
            {
              id: 'rung',
              comment: `version ${value}`,
              defaultBounds: [800, 200],
              reactFlowViewport: [0, 0, 1],
              nodes: [],
              edges: [],
            },
          ],
        }
      : language === 'fbd'
        ? { name, rung: { comment: `version ${value}`, nodes: [], edges: [] } }
        : language === 'cpp'
          ? `void setup() {}\nvoid loop() { Counter = ${value}; }`
          : language === 'python'
            ? `Counter = ${value}`
            : language === 'il'
              ? `LD ${value}\nST Counter`
              : `Counter := ${value};`
  return PLCPouSchema.parse({
    type,
    data: {
      ...pou('st', value).data,
      name,
      language,
      documentation: `version ${value}`,
      ...(type === 'function' ? { returnType: 'INT' } : {}),
      body: { language, value: body },
    },
  })
}
const externalPath = (entry: PLCPou, subdirectory = '') =>
  join(root, 'pous', `${entry.type}s`, subdirectory, entry.data.name + getExtensionFromLanguage(entry.data.language))
async function writeExternal(entry: PLCPou, subdirectory = '') {
  const file = externalPath(entry, subdirectory)
  await fs.mkdir(dirname(file), { recursive: true })
  await fs.writeFile(file, serializePouToText(entry))
  return file
}
async function snapshot(directory = root): Promise<Record<string, string>> {
  const result: Record<string, string> = {}
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    const file = join(directory, entry.name)
    if (entry.isDirectory()) Object.assign(result, await snapshot(file))
    else result[file] = (await fs.readFile(file)).toString('hex')
  }
  return result
}

describe('resumable embedded POU migration', () => {
  test.each(
    (['program', 'function', 'function-block'] as const).flatMap((type) =>
      (['st', 'il', 'cpp', 'python', 'ld', 'fbd'] as const).map((language) => [type, language] as const),
    ),
  )('preserves current external %s in %s over stale embedded code on every open', async (type, language) => {
    const current = fixture(type, language, 42)
    const file = await writeExternal(current)
    const bytes = await fs.readFile(file)
    await fs.writeFile(join(root, 'project.json'), JSON.stringify(project([fixture(type, language, 17)])))
    for (let attempt = 0; attempt < 3; attempt++) {
      const loaded = await readProjectFiles(root)
      expect(loaded.success).toBe(true)
      expect(loaded.data?.pous).toHaveLength(1)
      expect(loaded.data?.pous[0].type).toBe(type)
      expect(loaded.data?.pous[0].data.body).toEqual(current.data.body)
      expect(loaded.data?.pous[0].data.documentation).toBe(current.data.documentation)
      expect(await fs.readFile(file)).toEqual(bytes)
    }
    const before = await snapshot()
    await readProjectFiles(root)
    expect(await snapshot()).toEqual(before)
  })

  test.each(['st', 'il', 'cpp', 'ld', 'fbd'] as const)(
    'still migrates purely embedded %s projects without losing code',
    async (language) => {
      const original = fixture('program', language, 17)
      await fs.writeFile(join(root, 'project.json'), JSON.stringify(project([original])))
      for (let attempt = 0; attempt < 3; attempt++) {
        const loaded = await readProjectFiles(root)
        expect(loaded.success).toBe(true)
        expect(loaded.data?.pous).toHaveLength(1)
        expect(loaded.data?.pous[0].data.body).toEqual(original.data.body)
      }
      expect(await fs.readFile(externalPath(original), 'utf8')).toBe(serializePouToText(original))
    },
  )

  test.each(['nested', 'language-change', 'case-change', 'legacy-json'] as const)(
    'finds current external code with %s',
    async (mode) => {
      const current = fixture(
        'program',
        mode === 'language-change' ? 'cpp' : 'st',
        42,
        mode === 'case-change' ? 'MAIN' : 'main',
      )
      let file: string
      if (mode === 'legacy-json') {
        file = join(root, 'pous/programs/main.json')
        await fs.writeFile(file, JSON.stringify(current))
      } else file = await writeExternal(current, mode === 'nested' ? 'group/subgroup' : '')
      const bytes = await fs.readFile(file)
      await fs.writeFile(join(root, 'project.json'), JSON.stringify(project([fixture('program', 'st', 17)])))
      for (let attempt = 0; attempt < 2; attempt++) {
        const loaded = await readProjectFiles(root)
        expect(loaded.success).toBe(true)
        expect(loaded.data?.pous).toHaveLength(1)
        expect(loaded.data?.pous[0].data.body).toEqual(current.data.body)
        expect(await fs.readFile(file)).toEqual(bytes)
      }
      if (mode !== 'case-change') expect(existsSync(join(root, 'pous/programs/main.st'))).toBe(false)
    },
  )

  test('migrates only missing POUs and preserves GVLs, RETAIN, IO, types and task assignments', async () => {
    const data = gvlFixture()
    const metadata = project([fixture('program', 'st', 17), fixture('function-block', 'cpp', 7, 'Missing')])
    metadata.data = { ...data, pous: metadata.data.pous }
    const current = fixture('program', 'st', 42)
    const file = await writeExternal(current)
    const bytes = await fs.readFile(file)
    await fs.writeFile(join(root, 'project.json'), JSON.stringify(metadata))
    const first = await readProjectFiles(root)
    const second = await readProjectFiles(root)
    expect(first.success).toBe(true)
    // Directory traversal order is not PLC execution order; compare every
    // complete POU by name while checking task/instance assignments below.
    const byName = (entries: PLCPou[] = []) => Object.fromEntries(entries.map((entry) => [entry.data.name, entry]))
    expect(byName(second.data?.pous)).toEqual(byName(first.data?.pous))
    expect(first.data?.pous).toHaveLength(2)
    expect(first.data?.pous.find((p) => p.data.name === 'main')?.data.body).toEqual(current.data.body)
    expect(first.data?.pous.find((p) => p.data.name === 'Missing')?.data.body).toEqual(metadata.data.pous[1].data.body)
    expect(first.data?.project.data).toEqual({ ...metadata.data, pous: [] })
    expect(await fs.readFile(file)).toEqual(bytes)
  })

  test('does not replace an incomplete external declaration with the old embedded code', async () => {
    const text = 'PROGRAM main\nVAR\n NewValue :\nEND_VAR\nCounter := 42;\nEND_PROGRAM'
    await fs.writeFile(join(root, 'pous/programs/main.st'), text)
    await fs.writeFile(join(root, 'project.json'), JSON.stringify(project([pou('st', 17)])))
    const first = await readProjectFiles(root)
    const second = await readProjectFiles(root)
    expect(first.success).toBe(true)
    expect(first.data?.pous[0].data.variablesText).toContain('NewValue :')
    expect(first.data?.pous[0].data.body.value).toBe('Counter := 42;')
    expect(second.data?.pous).toEqual(first.data?.pous)
    expect(await fs.readFile(join(root, 'pous/programs/main.st'), 'utf8')).toBe(text)
  })

  test('keeps unreadable external JSON and embedded backup intact and reports failure', async () => {
    await fs.writeFile(join(root, 'pous/programs/main.json'), '{ broken')
    await fs.writeFile(join(root, 'project.json'), JSON.stringify(project([pou('st', 17)])))
    const before = await snapshot()
    expect(await readProjectFiles(root)).toMatchObject({ success: false, error: { title: 'POU migration failed' } })
    expect(await snapshot()).toEqual(before)
  })

  test('retries safely after metadata publication fails, including read-only project metadata', async () => {
    const current = fixture('program', 'st', 42)
    const file = await writeExternal(current)
    const original = JSON.stringify(project([pou('st', 17)]))
    await fs.writeFile(join(root, 'project.json'), original)
    const rename = jest.spyOn(fs, 'rename').mockRejectedValueOnce(new Error('metadata is read-only'))
    expect(await loadBodies()).toEqual([current.data.body.value])
    expect(await fs.readFile(join(root, 'project.json'), 'utf8')).toBe(original)
    expect((await fs.readdir(root)).some((name) => name.startsWith('.project-migration-'))).toBe(false)
    rename.mockRestore()
    expect(await loadBodies()).toEqual([current.data.body.value])
    expect(await loadBodies()).toEqual([current.data.body.value])
    expect(await fs.readFile(file, 'utf8')).toBe(serializePouToText(current))
  })

  test('retains the embedded backup when creating a missing file fails and succeeds on retry', async () => {
    const original = JSON.stringify(project([pou('st', 17)]))
    await fs.writeFile(join(root, 'project.json'), original)
    const open = jest.spyOn(fs, 'open').mockRejectedValueOnce(new Error('access denied'))
    expect((await readProjectFiles(root)).success).toBe(false)
    expect(await fs.readFile(join(root, 'project.json'), 'utf8')).toBe(original)
    open.mockRestore()
    expect(await loadBodies()).toEqual(['Counter := 17;'])
    expect(await loadBodies()).toEqual(['Counter := 17;'])
  })

  test('removes only its own partially written POU on write failure and keeps the backup for retry', async () => {
    const original = JSON.stringify(project([pou('st', 17)]))
    await fs.writeFile(join(root, 'project.json'), original)
    const realOpen = fs.open.bind(fs)
    const open = jest.spyOn(fs, 'open').mockImplementationOnce(async (...args) => {
      const handle = await realOpen(...args)
      const write = handle.writeFile.bind(handle)
      jest.spyOn(handle, 'writeFile').mockImplementationOnce(async () => {
        await write('partial content')
        throw new Error('disk full')
      })
      return handle
    })
    expect((await readProjectFiles(root)).success).toBe(false)
    expect(existsSync(join(root, 'pous/programs/main.st'))).toBe(false)
    expect(await fs.readFile(join(root, 'project.json'), 'utf8')).toBe(original)
    open.mockRestore()
    expect(await loadBodies()).toEqual(['Counter := 17;'])
    expect(await loadBodies()).toEqual(['Counter := 17;'])
  })

  test('does not overwrite a current file that appears after directory enumeration', async () => {
    const current = source('st', 42)
    await fs.writeFile(join(root, 'project.json'), JSON.stringify(project([pou('st', 17)])))
    const realOpen = fs.open.bind(fs)
    jest.spyOn(fs, 'open').mockImplementationOnce(async (...args) => {
      await fs.writeFile(join(root, 'pous/programs/main.st'), current)
      return realOpen(...args)
    })
    expect(await loadBodies()).toEqual(['Counter := 42;'])
    expect(await loadBodies()).toEqual(['Counter := 42;'])
    expect(await fs.readFile(join(root, 'pous/programs/main.st'), 'utf8')).toBe(current)
  })

  test('recovers a partial multi-POU migration without replacing a subsequently edited external file', async () => {
    const entries = [fixture('program', 'st', 17), fixture('function-block', 'cpp', 7, 'Missing')]
    const original = JSON.stringify(project(entries))
    await fs.writeFile(join(root, 'project.json'), original)
    const realOpen = fs.open.bind(fs)
    const open = jest.spyOn(fs, 'open').mockImplementation(async (...args) => {
      if (String(args[0]).endsWith('Missing.cpp')) throw new Error('disk full')
      return realOpen(...args)
    })
    expect((await readProjectFiles(root)).success).toBe(false)
    expect(await fs.readFile(join(root, 'project.json'), 'utf8')).toBe(original)
    expect(await fs.readFile(externalPath(entries[0]), 'utf8')).toBe(serializePouToText(entries[0]))
    open.mockRestore()
    await writeExternal(fixture('program', 'st', 42))
    for (let attempt = 0; attempt < 2; attempt++) {
      const loaded = await readProjectFiles(root)
      expect(loaded.success).toBe(true)
      expect(loaded.data?.pous).toHaveLength(2)
      expect(loaded.data?.pous.find((p) => p.data.name === 'main')?.data.body.value).toBe('Counter := 42;')
      expect(loaded.data?.pous.find((p) => p.data.name === 'Missing')?.data.body).toEqual(entries[1].data.body)
    }
  })

  test('does not truncate project.json when writing its staged replacement fails', async () => {
    const current = fixture('program', 'st', 42)
    await writeExternal(current)
    const original = JSON.stringify(project([pou('st', 17)]))
    await fs.writeFile(join(root, 'project.json'), original)
    const writeFile = fs.writeFile.bind(fs)
    const write = jest.spyOn(fs, 'writeFile').mockImplementationOnce(async (path) => {
      await writeFile(path, 'partial metadata')
      throw new Error('disk full')
    })
    expect(await loadBodies()).toEqual([current.data.body.value])
    expect(await fs.readFile(join(root, 'project.json'), 'utf8')).toBe(original)
    expect((await fs.readdir(root)).some((name) => name.startsWith('.project-migration-'))).toBe(false)
    write.mockRestore()
    expect(await loadBodies()).toEqual([current.data.body.value])
  })
})

describe('GEN2 project reopen compatibility', () => {
  it('PLC-HOST-36 prefers textual ST/IL over a parallel legacy JSON POU without changing stored files', async () => {
    for (const language of ['st', 'il'] as const) {
      const textPath = join(root, `pous/programs/main.${language}`)
      const jsonPath = join(root, 'pous/programs/main.json')
      const old = JSON.stringify(pou(language, 17))
      const current = source(language, 42)
      const metadata = await fs.readFile(join(root, 'project.json'), 'utf8')
      await fs.writeFile(jsonPath, old)
      await fs.writeFile(textPath, current)
      const expected = [pou(language, 42).data.body.value]
      expect(await loadBodies()).toEqual(expected)
      expect(await loadBodies()).toEqual(expected)
      expect(await fs.readFile(textPath, 'utf8')).toBe(current)
      expect(await fs.readFile(jsonPath, 'utf8')).toBe(old)
      expect(await fs.readFile(join(root, 'project.json'), 'utf8')).toBe(metadata)
      await fs.unlink(textPath)
      await fs.unlink(jsonPath)
    }
  })

  it('PLC-HOST-37 reopens an interrupted embedded-POU migration with the same already-written program', async () => {
    const textPath = join(root, 'pous/programs/main.st')
    // Control: a purely embedded legacy program migrates without changing code.
    await fs.writeFile(join(root, 'project.json'), JSON.stringify(project([pou('st', 17)])))
    const controlFirst = await loadBodies()
    const controlSecond = await loadBodies()
    expect(controlFirst).toEqual([pou('st', 17).data.body.value])
    expect(controlSecond).toEqual(controlFirst)
    expect(await fs.readFile(textPath, 'utf8')).toContain('Counter := 17;')

    // Interrupted migration: external file is already newer, metadata not yet
    // cleared. No save/edit occurs between the two independent project reads.
    const current = source('st', 42)
    await fs.writeFile(textPath, current)
    await fs.writeFile(join(root, 'project.json'), JSON.stringify(project([pou('st', 17)])))
    const first = await loadBodies()
    const second = await loadBodies()
    const stored = await fs.readFile(textPath, 'utf8')
    console.log(JSON.stringify({ case: 'PLC-HOST-37', first, second, storedUnchanged: stored === current }))
    expect(stored).toBe(current)
    expect(first).toEqual(second)
    expect(first).toEqual([pou('st', 42).data.body.value])
  })
})
