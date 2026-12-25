/** GOV-05 card: empty clears a cap, only whole numbers above 0 are sent, the hub's limit is named. */
import { expect, test } from 'bun:test'
import { capError, parseCap } from '../src/components/AccountCapsCard'

test('parseCap', () => {
  expect(parseCap('  ')).toBeNull()
  expect(parseCap('500000')).toBe(500000)
  for (const bad of ['0', '-1', '1.5', 'abc', '5M', '500k', '1e6', '3000000e', '-']) expect(parseCap(bad)).toBeUndefined()
  expect(parseCap('5,000,000')).toBe(5_000_000)
})

test('above the hub limit says the most allowed', () => {
  expect(capError({ body: { error: 'above_hub_cap', max: 1000 } })).toBe('The most you can set is 1,000.')
})
