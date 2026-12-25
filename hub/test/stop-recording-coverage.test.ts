// STOP-01: every run store that records a failed send must record an owner's stop on its own, so a
// stop is never reported as a delivery failure (callbacks, alerts, retries).
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Glob } from 'bun'

/** Stores whose markFailed does nothing, so there is nothing to mis-report. */
const NO_OP = ['orchestrator/inject.ts', 'feedback/dispatcher.ts']

describe('stop recording coverage', () => {
  const src = join(import.meta.dir, '..', 'src')
  const files = [...new Glob('**/*.ts').scanSync(src)]
    .map((f) => f.replaceAll('\\', '/'))
    .filter((f) => f !== 'dispatch/pipeline.ts' && !NO_OP.includes(f))
  const count = (text: string, re: RegExp) => (text.match(re) ?? []).length
  const stores = files
    .map((file) => ({ file, text: readFileSync(join(src, file), 'utf8') }))
    .filter(({ text }) => /(async markFailed\(|markFailed: async)/.test(text))

  test('the scan sees the stores it guards', () => {
    expect(stores.length).toBeGreaterThanOrEqual(10)
  })

  for (const { file, text } of stores) {
    test(`${file} has a markStopped for each markFailed`, () => {
      expect(count(text, /(async markStopped\(|markStopped: async)/g)).toBe(
        count(text, /(async markFailed\(|markFailed: async)/g),
      )
    })
  }
})
