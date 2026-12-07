/** @jest-environment jsdom */
// Explicit device acceptance: render the actual editor log from its live result.
import { readFileSync, writeFileSync } from 'node:fs'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { LogComponent } from '../src/renderer/components/_organisms/console/log'

const evidence = process.env.GEN2_OPERATIONS_RENDER
;(evidence ? test : test.skip)(
  'real activation diagnostic is readable and marked as an error in the editor log',
  async () => {
    const data = JSON.parse(readFileSync(evidence!, 'utf8')) as {
      logs: Array<{ message: string; level: 'info' | 'warning' | 'error' }>
    }
    const logs = data.logs.filter((l) => l.level === 'error')
    expect(logs.length).toBeGreaterThan(0)
    const element = document.createElement('div')
    document.body.appendChild(element)
    const root = createRoot(element)
    try {
      await act(async () =>
        root.render(
          <>
            {logs.map((l, i) => (
              <LogComponent key={i} level={l.level} message={l.message} tstamp='Retest' />
            ))}
          </>,
        ),
      )
      const error = Array.from(element.querySelectorAll('p')).find((p) =>
        p.textContent?.includes('PLC program activation was not confirmed'),
      )
      expect(error).toBeDefined()
      expect(error!.textContent).toContain('Target program:')
      expect(error!.textContent).toContain('expected:')
      expect(error!.textContent).toContain('No automatic retry was started')
      expect(error!.className).toContain('text-red-500')
      writeFileSync(evidence! + '.rendered.html', element.outerHTML)
    } finally {
      await act(async () => root.unmount())
      element.remove()
    }
  },
)
