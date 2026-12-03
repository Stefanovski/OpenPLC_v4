import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { checkedDeviceTarget, checkedFixturePath } from './test-paths'

describe('isolated opt-in test paths', () => {
  let base: string
  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'plc-test-paths-'))
  })
  afterEach(() => {
    rmSync(base, { recursive: true, force: true })
  })

  test('allows a new child and an existing fixture inside the owned root', () => {
    const project = join(base, 'fixture')
    expect(checkedFixturePath(project, base)).toBe(project)
    mkdirSync(project)
    expect(checkedFixturePath(project, base, true)).toBe(project)
  })
  test('rejects missing, relative, root and sibling paths', () => {
    for (const project of [undefined, 'relative', base, `${base}-sibling`, join(base, '..', 'outside')])
      expect(() => checkedFixturePath(project, base)).toThrow()
    expect(() => checkedFixturePath(join(base, 'fixture'), undefined)).toThrow()
  })
  test('rejects a junction/symlink escaping the selected root', () => {
    const root = join(base, 'root'),
      outside = join(base, 'outside'),
      link = join(root, 'link')
    mkdirSync(root)
    mkdirSync(outside)
    symlinkSync(outside, link, process.platform === 'win32' ? 'junction' : 'dir')
    expect(() => checkedFixturePath(join(link, 'fixture'), root)).toThrow('inside GEN2_TEST_ROOT')
    expect(() => checkedFixturePath(link, root, true)).toThrow('inside GEN2_TEST_ROOT')
  })
})

test('requires an explicit device and expected identity before network access', () => {
  const uid = '0123456789abcdef01234567'
  expect(checkedDeviceTarget('generator.test', uid)).toEqual({ host: 'generator.test', uid })
  for (const host of [undefined, '', 'http://generator.test', 'user@generator.test', 'generator.test/path', 'host:502'])
    expect(() => checkedDeviceTarget(host, uid)).toThrow()
  expect(() => checkedDeviceTarget('generator.test', undefined)).toThrow()
  expect(() => checkedDeviceTarget('generator.test', 'wrong')).toThrow()
})
