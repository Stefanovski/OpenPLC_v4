import { execFileSync } from 'node:child_process'

/** Reset through the normal boot path, without programming flash or options. */
export function resetGen2ForTest(programmer: string, serial: string): string {
  if (!programmer || !serial) throw new Error('Verified reset-only configuration required')
  // HWRSTPULSE alone occasionally leaves this dual-core target inaccessible.
  // Hold hardware reset while attaching, then explicitly release the M7 core.
  const log = execFileSync(
    programmer,
    ['-c', 'port=SWD', 'sn=' + serial, 'mode=UR', 'reset=HWrst', 'freq=1000', '-run', '-score'],
    { timeout: 30000, encoding: 'utf8' },
  )
  if (!log.includes('Core is running')) throw new Error('Reset did not confirm a running core.\n' + log)
  return log
}
