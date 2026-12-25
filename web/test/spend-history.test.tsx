/** The spend table: totals add up and each day is one row with a bar scaled to the largest day. */
import { expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { SpendTable } from '../src/components/SpendHistory'

test('totals, one row per day, bars scaled to the busiest day', () => {
  const html = renderToStaticMarkup(createElement(SpendTable, {
    days: [
      { day: '2026-12-25', tokens: 1_500_000, cost_usd: 1.25 },
      { day: '2026-12-24', tokens: 3_000_000, cost_usd: 2.5 },
    ],
  }))
  expect(html).toContain('4.5M')
  expect(html).toContain('$3.75')
  expect(html).toContain('Dec 25, 2026')
  expect(html).toContain('width:50%')
  expect(html).toContain('width:100%')
})
