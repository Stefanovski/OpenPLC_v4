import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { nodesBuilder as fbd } from '@root/renderer/components/_atoms/graphical-editor/fbd'
import { nodesBuilder as ld } from '@root/renderer/components/_atoms/graphical-editor/ladder'
import { updateDiagramElementsPosition } from '@root/renderer/components/_molecules/graphical-editor/ladder/rung/ladder-utils/elements/diagram'
import { zodFBDFlowSchema } from '@root/renderer/store/slices/fbd/types'
import { type RungLadderState, zodLadderFlowSchema } from '@root/renderer/store/slices/ladder/types'
import type { PLCPou, PLCProjectData, PLCVariable } from '@root/types/PLC/open-plc'
import { XmlGenerator } from '@root/utils/PLC/xml-generator'
import type { Edge, Node } from '@xyflow/react'

jest.mock('@root/renderer/store', () => ({ useOpenPLCStore: jest.fn() }))
jest.mock('@root/renderer/hooks', () => ({}))

const repo = resolve('.')
const xml2st = join(repo, 'resources/bin/win32/x64/xml2st.exe')
const matiec = join(repo, 'resources/bin/win32/x64/iec2c.exe')
const gcc = join(repo, '.tooling/msys64/ucrt64/bin/gcc.exe')
const nativeTest = [xml2st, matiec, gcc].every(existsSync) ? it : it.skip
const scalar = (name: string, value = 'bool', cls: PLCVariable['class'] = 'local'): PLCVariable => ({
  name,
  class: cls,
  type: { definition: 'base-type', value } as PLCVariable['type'],
  location: '',
  documentation: '',
})
const wire = (source: string, target: string, sourceHandle: string, targetHandle: string): Edge => ({
  id: `${source}-${target}-${targetHandle}`,
  source,
  target,
  sourceHandle,
  targetHandle,
})
const pos = { posX: 0, posY: 0, handleX: 0, handleY: 50 }
function rung(id: string, nodes: Node[], edges: Edge[]): RungLadderState {
  return {
    id,
    comment: '',
    defaultBounds: [1000, 200],
    reactFlowViewport: [1000, 200],
    selectedNodes: [],
    nodes,
    edges,
  }
}
function series(
  id: string,
  contacts: [string, 'default' | 'negated' | 'risingEdge' | 'fallingEdge'][],
  output: string,
  coilType: 'default' | 'negated' | 'set' | 'reset' = 'default',
): RungLadderState {
  const left = ld.powerRail({ ...pos, id: `left-rail-${id}`, connector: 'right' })
  const right = ld.powerRail({ ...pos, id: `right-rail-${id}`, connector: 'left' })
  const nodes: Node[] = [left]
  const edges: Edge[] = []
  let previous: Node = left
  for (const [index, [name, variant]] of contacts.entries()) {
    const contact = ld.contact({ ...pos, id: `${id}-contact-${index}`, variant })
    contact.data.variable = { name }
    edges.push(wire(previous.id, contact.id, previous === left ? 'left-rail' : 'output', 'input'))
    nodes.push(contact)
    previous = contact
  }
  const coil = ld.coil({ ...pos, id: `${id}-coil`, variant: coilType })
  coil.data.variable = { name: output }
  edges.push(wire(previous.id, coil.id, 'output', 'input'), wire(coil.id, right.id, 'output', 'right-rail'))
  nodes.push(coil, right)
  const result = rung(id, nodes, edges)
  return { ...result, ...updateDiagramElementsPosition(result, [1000, 200]) }
}
function project(main: PLCPou, extra: PLCPou[] = []): PLCProjectData {
  return {
    dataTypes: [],
    pous: [...extra, main],
    configuration: {
      resource: {
        globalVariables: [],
        tasks: [{ name: 'task0', triggering: 'Cyclic', interval: 'T#10ms', priority: 0 }],
        instances: [{ name: 'instance0', program: 'main', task: 'task0' }],
      },
    },
  }
}
function ldProject(variables: string[], rungs: RungLadderState[]): PLCProjectData {
  return project({
    type: 'program',
    data: {
      name: 'main',
      language: 'ld',
      documentation: '',
      variables: variables.map((v) => scalar(v)),
      body: { language: 'ld', value: zodLadderFlowSchema.parse({ name: 'main', rungs }) },
    },
  })
}
function execute(label: string, data: PLCProjectData, driver: string) {
  mkdirSync(join(repo, '.tooling'), { recursive: true })
  const stage = mkdtempSync(join(repo, `.tooling/graphical-${label}-`))
  cpSync(join(repo, 'resources/sources/MatIEC/lib'), join(stage, 'lib'), { recursive: true })
  writeFileSync(join(stage, 'project-data.json'), JSON.stringify(data, null, 2))
  const xml = XmlGenerator(data)
  expect(xml.ok).toBe(true)
  writeFileSync(join(stage, 'plc.xml'), xml.data!)
  const run = (exe: string, args: string[]) =>
    execFileSync(exe, args, {
      cwd: stage,
      timeout: 60000,
      encoding: 'utf8',
      env: { ...process.env, PATH: `${resolve(gcc, '..')};${process.env.PATH}` },
    })
  run(xml2st, ['--generate-st', join(stage, 'plc.xml')])
  run(matiec, ['-f', '-p', '-i', '-l', '-Ilib', 'program.st'])
  writeFileSync(join(stage, 'c_blocks.h'), '')
  writeFileSync(
    join(stage, 'host.c'),
    `#include <assert.h>\n#include <stdio.h>\n#include "POUS.h"\n#include "POUS.c"
TIME __CURRENT_TIME = {0};
uint8_t set_hardware_pwm(uint8_t channel, float frequency, float duty) { assert(!"unexpected IO"); return 0; }
int main(void) { MAIN p = {0}; MAIN_init__(&p, 0); ${driver} return 0; }`,
  )
  run(gcc, [
    '-std=gnu11',
    '-DARDUINO',
    '-O2',
    '-ffunction-sections',
    '-Wl,--gc-sections',
    '-Ilib',
    '-I.',
    'host.c',
    '-o',
    'test.exe',
  ])
  console.log(`Evidence ${label}: ${stage}\n${run(join(stage, 'test.exe'), [])}`)
}

describe('graphical semantics through real editor XML, ST and native compiler', () => {
  nativeTest(
    'PLC-HOST-27 LD normal/negated contacts and coils plus one-scan edge contacts',
    () => {
      const data = ldProject(
        ['A', 'B', 'NormalOut', 'NegatedOut', 'RiseOut', 'FallOut'],
        [
          series(
            'r1',
            [
              ['A', 'default'],
              ['B', 'negated'],
            ],
            'NormalOut',
          ),
          series(
            'r2',
            [
              ['A', 'default'],
              ['B', 'negated'],
            ],
            'NegatedOut',
            'negated',
          ),
          series('r3', [['A', 'risingEdge']], 'RiseOut'),
          series('r4', [['A', 'fallingEdge']], 'FallOut'),
        ],
      )
      execute(
        'ld-contacts',
        data,
        `
      const int rows[][4]={{1,0,1,0},{1,1,0,0},{0,0,0,1},{0,1,0,0},{1,1,1,0},{1,0,0,0},{0,0,0,1},{1,0,1,0}};
      for(unsigned i=0;i<8;i++){p.A.value=rows[i][0];p.B.value=rows[i][1];MAIN_body__(&p);
        assert(p.NORMALOUT.value==(rows[i][0]&&!rows[i][1]));
        assert(p.NEGATEDOUT.value==!(rows[i][0]&&!rows[i][1]));
        assert(p.RISEOUT.value==rows[i][2]&&p.FALLOUT.value==rows[i][3]);
      } puts("8 LD contact/coil reference scans passed");`,
      )
    },
    120000,
  )

  nativeTest(
    'PLC-HOST-28 LD set/reset coils preserve state and honor rung execution order',
    () => {
      const data = ldProject(
        ['SetInput', 'ResetInput', 'ResetWins', 'SetWins'],
        [
          series('r1', [['SetInput', 'default']], 'ResetWins', 'set'),
          series('r2', [['ResetInput', 'default']], 'ResetWins', 'reset'),
          series('r3', [['ResetInput', 'default']], 'SetWins', 'reset'),
          series('r4', [['SetInput', 'default']], 'SetWins', 'set'),
        ],
      )
      execute(
        'ld-latches',
        data,
        `
      const int rows[][4]={{0,0,0,0},{1,0,1,1},{0,0,1,1},{0,1,0,0},{0,0,0,0},{1,1,0,1},{0,0,0,1},{1,0,1,1},{0,1,0,0}};
      for(unsigned i=0;i<9;i++){p.SETINPUT.value=rows[i][0];p.RESETINPUT.value=rows[i][1];MAIN_body__(&p);
        assert(p.RESETWINS.value==rows[i][2]&&p.SETWINS.value==rows[i][3]);
      } puts("9 LD set/reset and rung-order reference scans passed");`,
      )
    },
    120000,
  )

  nativeTest(
    'PLC-HOST-29 FBD chained instances execute once in data dependency order with fanout',
    () => {
      const variant = {
        name: 'Transform',
        type: 'function-block',
        variables: [
          { name: 'Input', class: 'input', type: { definition: 'base-type', value: 'DINT' } },
          { name: 'Gain', class: 'input', type: { definition: 'base-type', value: 'DINT' } },
          { name: 'Offset', class: 'input', type: { definition: 'base-type', value: 'DINT' } },
          { name: 'Result', class: 'output', type: { definition: 'base-type', value: 'DINT' } },
        ],
      }
      const first = fbd.block({ id: 'first', position: { x: 200, y: 40 }, variant })
      first.data.variable = { name: 'First' }
      const second = fbd.block({ id: 'second', position: { x: 500, y: 40 }, variant })
      second.data.variable = { name: 'Second' }
      const nodes: Node[] = [first, second]
      const edges: Edge[] = []
      const input = (id: string, name: string, target: Node, pin: string, y: number) => {
        const node = fbd.variable({ id, position: { x: target.position.x - 160, y }, variant: 'input-variable' })
        node.data.variable = { name }
        nodes.push(node)
        edges.push(wire(id, target.id, 'output-variable', pin))
      }
      input('input', 'Source', first, 'Input', 40)
      input('gain1', '2', first, 'Gain', 90)
      input('offset1', '3', first, 'Offset', 140)
      input('gain2', '-3', second, 'Gain', 190)
      input('offset2', '7', second, 'Offset', 240)
      edges.push(wire(first.id, second.id, 'Result', 'Input'))
      for (const [id, name, source, y] of [
        ['seen', 'Seen', first, 350],
        ['result', 'FinalValue', second, 400],
      ] as const) {
        const node = fbd.variable({ id, position: { x: 850, y }, variant: 'output-variable' })
        node.data.variable = { name }
        nodes.push(node)
        edges.push(wire(source.id, id, 'Result', 'input-variable'))
      }
      const data = project(
        {
          type: 'program',
          data: {
            name: 'main',
            language: 'fbd',
            documentation: '',
            variables: [
              ...['Source', 'Seen', 'FinalValue'].map((v) => scalar(v, 'dint')),
              ...['First', 'Second'].map((name) => ({
                ...scalar(name),
                type: { definition: 'derived', value: 'Transform' } as PLCVariable['type'],
              })),
            ],
            body: {
              language: 'fbd',
              value: zodFBDFlowSchema.parse({ name: 'main', rung: rung('r1', nodes.reverse(), edges.reverse()) }),
            },
          },
        },
        [
          {
            type: 'function-block',
            data: {
              name: 'Transform',
              language: 'st',
              documentation: '',
              variables: [
                scalar('Input', 'dint', 'input'),
                scalar('Gain', 'dint', 'input'),
                scalar('Offset', 'dint', 'input'),
                scalar('Result', 'dint', 'output'),
                scalar('Calls', 'dint'),
              ],
              body: { language: 'st', value: 'Result := Input * Gain + Offset; Calls := Calls + 1;' },
            },
          },
        ],
      )
      execute(
        'fbd-chain',
        data,
        `
      const int values[]={0,1,-1,100,-100,1234,-1234};
      for(unsigned i=0;i<7;i++){p.SOURCE.value=values[i];MAIN_body__(&p);
        assert(p.SEEN.value==2*values[i]+3&&p.FINALVALUE.value==-6*values[i]-2);
        assert(p.FIRST.CALLS.value==i+1&&p.SECOND.CALLS.value==i+1);
      } puts("7 FBD dependency/fanout/independent-instance reference scans passed");`,
      )
    },
    120000,
  )
})
