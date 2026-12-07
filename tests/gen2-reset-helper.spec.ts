import { execFileSync } from 'node:child_process'

import { resetGen2ForTest } from './gen2-reset-helper'

jest.mock('node:child_process', () => ({ execFileSync: jest.fn() }))
const execute = jest.mocked(execFileSync)
beforeEach(() => execute.mockReset())

test('uses hardware reset, explicitly runs the core and never programs memory', () => {
  execute.mockReturnValue('Core run\nCore is running\n')
  expect(resetGen2ForTest('programmer', 'serial')).toContain('Core is running')
  expect(execute).toHaveBeenCalledTimes(1)
  expect(execute).toHaveBeenCalledWith(
    'programmer',
    ['-c', 'port=SWD', 'sn=serial', 'mode=UR', 'reset=HWrst', 'freq=1000', '-run', '-score'],
    { timeout: 30000, encoding: 'utf8' },
  )
})

test.each(['', 'Core is halted', 'Device ID: 0x450'])('rejects unconfirmed core state: %s', (output) => {
  execute.mockReturnValue(output)
  expect(() => resetGen2ForTest('programmer', 'serial')).toThrow('running core')
  expect(execute).toHaveBeenCalledTimes(1)
})

test('propagates a failed reset without silently repeating it', () => {
  execute.mockImplementation(() => { throw new Error('No STM32 target found') })
  expect(() => resetGen2ForTest('programmer', 'serial')).toThrow('No STM32 target')
  expect(execute).toHaveBeenCalledTimes(1)
})
