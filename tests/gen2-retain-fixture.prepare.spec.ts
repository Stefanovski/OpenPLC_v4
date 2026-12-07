/** @jest-environment node */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { checkedFixturePath } from '../scripts/eurosonic/test-paths'
import type { PLCProjectData } from '../src/types/PLC/open-plc'
import { CompilerModule } from '../src/main/modules/compiler/compiler-module'
import { lowerGlobalVariableLists } from '../src/utils/PLC/global-variable-lists'
import { addCppLocalVariables } from '../src/utils/cpp/addCppLocalVariables'
import { generateEurosonicCppST, validateEurosonicCpp } from '../src/utils/cpp/eurosonic'

jest.mock('electron', () => ({
  app: { getPath: () => jest.requireActual<typeof import('node:os')>('node:os').tmpdir() },
  dialog: {},
}))
const root = process.env.GEN2_RETAIN_PREPARE_DIR
const sha = (data: Buffer) => createHash('sha256').update(new Uint8Array(data)).digest('hex')
;(root ? test : test.skip)(
  'prepare bounded FRAM helper and RETAIN comparison through editor compiler; no device access',
  async () => {
    const project = checkedFixturePath(root, process.env.GEN2_TEST_ROOT)
    const addresses = JSON.parse(await readFile(process.env.GEN2_RETAIN_SYMBOLS!, 'utf8')) as {
      read: number
      write: number
      binSha256: string
    }
    for (const address of [addresses.read, addresses.write])
      expect(address % 2 === 1 && address >= 0x08040001 && address < 0x08100000).toBe(true)
    expect(addresses.binSha256).toMatch(/^[a-f0-9]{64}$/)
    await mkdir(project)
    const bridge = await readFile('tests/gen2-retain-bridge.h', 'utf8')
    const gcc = resolve('.tooling/msys64/ucrt64/bin/gcc.exe')
    const options = {
      timeout: 60000,
      encoding: 'utf8' as const,
      env: { ...process.env, PATH: `${dirname(gcc)};${process.env.PATH}` },
    }
    execFileSync(
      resolve('.tooling/msys64/ucrt64/bin/g++.exe'),
      ['-std=c++17', 'tests/gen2-retain-bridge-test.cpp', '-o', join(project, 'bridge-test.exe')],
      options,
    )
    const bridgeProof = execFileSync(join(project, 'bridge-test.exe'), [], options)
    await writeFile(join(project, 'bridge-test.log'), bridgeProof)
    const manifests = []
    for (const kind of ['helper', 'retain'] as const) {
      const folder = join(project, kind)
      await mkdir(folder)
      const names =
        kind === 'helper'
          ? [
              'Seq',
              'Op',
              'Offset',
              'Length',
              'Guard',
              ...Array.from({ length: 16 }, (_, i) => `D${i}`),
              'Status',
              'Done',
            ]
          : ['Saved', 'Volatile', 'Tick']
      const body = `${bridge}\nvoid setup() {}\nvoid loop() {
      static uint32_t previous=0;
      uint32_t sequence=GVL_Test.Seq; if (!sequence || sequence==previous) return; previous=sequence;
      uint32_t words[16]={${Array.from({ length: 16 }, (_, i) => `GVL_Test.D${i}`).join(',')}};
      uint32_t status=retain_transfer(GVL_Test.Op,GVL_Test.Offset,GVL_Test.Length,GVL_Test.Guard,
        (uint8_t*)words,(RetainTransfer)${addresses.read}U,(RetainTransfer)${addresses.write}U);
      ${Array.from({ length: 16 }, (_, i) => `GVL_Test.D${i}=words[${i}];`).join('\n')}
      GVL_Test.Status=status; GVL_Test.Done=sequence;
    }`
      const data: PLCProjectData = {
        dataTypes: [],
        globalVariableLists: [
          {
            name: 'GVL_Test',
            documentation: 'Isolated PLC-04 values; no located IO.',
            variables: names.map((name) => ({
              name,
              type: { definition: 'base-type' as const, value: 'udint' as const },
              location: '',
              documentation: '',
              initialValue: name === 'Saved' ? '42' : name === 'Volatile' ? '7' : '0',
              ...(kind === 'retain' && name === 'Saved' ? { retain: true as const } : {}),
            })),
          },
        ],
        pous: [
          ...(kind === 'helper'
            ? [
                {
                  type: 'function-block' as const,
                  data: {
                    name: 'RetainBridge',
                    language: 'cpp' as const,
                    documentation: 'Only bounded RETAIN FRAM range; current verified M7 driver.',
                    variables: [],
                    body: { language: 'cpp' as const, value: body },
                  },
                },
              ]
            : []),
          {
            type: 'program',
            data: {
              name: 'main',
              language: 'st',
              documentation: 'No physical IO.',
              variables:
                kind === 'helper'
                  ? [
                      {
                        name: 'Native',
                        class: 'local',
                        type: { definition: 'derived', value: 'RetainBridge' },
                        location: '',
                        documentation: '',
                      },
                    ]
                  : [],
              body: { language: 'st', value: kind === 'helper' ? 'Native();' : 'GVL_Test.Tick := GVL_Test.Tick + 1;' },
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
      }
      await writeFile(join(folder, 'project-data.json'), JSON.stringify(data, null, 2))
      const lowered = lowerGlobalVariableLists(data)
      const originals = lowered.pous
        .filter((p) => p.data.body.language === 'cpp')
        .map((p) => {
          const code = p.data.body.language === 'cpp' ? p.data.body.value : ''
          const validation = validateEurosonicCpp({ name: p.data.name, code, variables: p.data.variables }, p.type)
          if (!validation.valid) throw Error(validation.error)
          return { name: p.data.name, code, variables: p.data.variables }
        })
      const compiled = addCppLocalVariables(lowered)
      for (const p of compiled.pous)
        if (p.data.body.language === 'cpp')
          p.data.body = {
            language: 'st',
            value: generateEurosonicCppST(p.data.name, p.data.variables, p.data.body.value),
          }
      const input = { ...compiled, originalCppPous: originals }
      const compiler = new CompilerModule()
      Object.assign(compiler, {
        binaryDirectoryPath: resolve('resources/bin/win32/x64'),
        sourceDirectoryPath: resolve('resources/sources'),
        halsFilePath: resolve('resources/sources/boards/hals.json'),
        iec2cBinaryPath: resolve('resources/bin/win32/x64/iec2c'),
        xml2stBinaryPath: resolve('resources/bin/win32/x64/xml2st'),
      })
      const upload = jest.spyOn(compiler, 'handleUploadProgram').mockImplementation(() => {
        throw Error('No upload during preparation')
      })
      const log: string[] = []
      let success = false
      try {
        await compiler.compileProgram(
          [folder, 'Eurosonic_Gen2_8KW', null, true, input, null, null],
          {
            start() {},
            close() {},
            postMessage(v: { message?: string | Buffer; compilationSucceeded?: boolean }) {
              if (v.message) log.push(v.message.toString())
              if (v.compilationSucceeded) success = true
            },
          },
          { makeRuntimeApiRequest: () => Promise.reject(Error('No hardware')) },
        )
      } finally {
        await writeFile(join(folder, 'compile.log'), log.join('\n'))
        expect(upload).not.toHaveBeenCalled()
        upload.mockRestore()
      }
      if (!success) throw Error(log.join('\n'))
      const src = join(folder, 'build/Eurosonic_Gen2_8KW/src')
      expect((await readFile(join(src, 'LOCATED_VARIABLES.h'), 'utf8')).trim()).toBe('')
      const debug = await readFile(join(src, 'debug.c'), 'utf8')
      const table = debug.match(/debug_vars\[\]\s*=\s*\{([\s\S]*?)\n\};/)![1]
      const entries = [...table.matchAll(/\{\s*&\(([^\n]+?)\)\s*,\s*(\w+_ENUM)\s*\}/g)]
      const variables: Record<string, number> = {}
      for (const name of names) {
        const index = entries.findIndex((e) => e[1].toUpperCase().endsWith('GVL_TEST_' + name.toUpperCase()))
        expect(index).toBeGreaterThanOrEqual(0)
        expect(entries[index][2]).toBe('UDINT_ENUM')
        variables[name] = index
      }
      // Compile actual Config0 initialization and generated descriptors on the host.
      // Resource has no retained locals; only the declared GVL may be retained.
      await writeFile(
        join(src, 'retain_probe.c'),
        `#include <assert.h>\n#include <stdio.h>\n#include "Config0.c"\n#include "POUS.h"\n#undef ARDUINO\n#include "debug.c"\nMAIN RES0__INSTANCE0;\nvoid RES0_init__(void){}\nvoid RES0_run__(unsigned long tick){}\nunsigned long __tick=0; TIME __CURRENT_TIME={0}; uint8_t set_hardware_pwm(uint8_t a,float b,float c){assert(0);return 0;}\nint main(void){config_init__();unsigned n=0,total=0;for(;n<4096;++n){plc_retain_variable_t v={0};int r=plc_storage_variable(n,&v);if(!r)break;assert(r==1);total+=v.size;}assert(n<4096&&total==${kind === 'helper' ? 0 : 4});printf("retainedBytes=%u\\n",total);return 0;}\n`,
      )
      execFileSync(
        gcc,
        [
          '-std=gnu11',
          '-DARDUINO',
          '-ffunction-sections',
          '-Wl,--gc-sections',
          '-Ilib',
          '-I.',
          '-I../runtime',
          'retain_probe.c',
          '-o',
          'retain_probe.exe',
        ],
        { ...options, cwd: src },
      )
      const retainProof = execFileSync(join(src, 'retain_probe.exe'), [], options)
      const image = join(folder, 'build/Eurosonic_Gen2_8KW/build/output/OPEN_PLC.bin'),
        binary = await readFile(image)
      manifests.push({
        kind,
        image,
        sha256: sha(binary),
        md5: binary.subarray(65, 97).toString('ascii'),
        variables,
        retainProof,
        noLocatedIO: true,
        firmware: addresses,
      })
    }
    await writeFile(join(project, 'manifest.json'), JSON.stringify(manifests, null, 2))
  },
  300000,
)
