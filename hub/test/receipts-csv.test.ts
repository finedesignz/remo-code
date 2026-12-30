/** The audit export quotes every cell and never hands a spreadsheet a formula (GOV-01). */
import { describe, expect, test } from 'bun:test'
import { receiptsCsv } from '../src/api/receipts.ts'
import type { Receipt } from '../src/db/receipts-dal.ts'

const row = (detail: string | null): Receipt => ({
  id: 'run:1', kind: 'auto_dev', at: '2026-12-25T00:00:00.000000Z', subject: 'dev', status: 'merged', detail,
  repo: null, url: null, session_id: 's', session_name: 'app', task_id: null, task_name: null,
})
const detailCell = (detail: string | null) => receiptsCsv([row(detail)]).split('\r\n')[1]!.split(',"merged",')[1]!.split(',"",')[0]

describe('receiptsCsv', () => {
  test('quotes commas and quotes, and keeps each row on one line', () => {
    expect(receiptsCsv([row('a,"b"\nc')])).toContain('"a,""b"" c"')
  })

  test('nothing after a line break or a semicolon starts a formula', () => {
    expect(detailCell('Done.\n=40+2;')).toBe('"Done. =40+2;"')
    expect(detailCell('Done;=40+2; @x')).toBe(`"Done;'=40+2; '@x"`)
    expect(detailCell('  =1+1')!.startsWith(`"'`)).toBe(true)
    // A quote after ';' would open a new cell whose content is the formula.
    expect(detailCell('done;"=1+1')).toBe(`"done;'""=1+1"`)
    expect(detailCell('\n=1+1')!.startsWith(`"'`)).toBe(true)
  })

  test('defuses cells a spreadsheet would run', () => {
    for (const bad of ['=HYPERLINK("x")', '+1', '-1', '@cmd', '\tx', '\rx']) {
      expect(detailCell(bad)!.startsWith(`"'`)).toBe(true)
    }
    expect(detailCell('fine = here')).toBe('"fine = here"')
    expect(detailCell(null)).toBe('""')
  })

  test('an empty export is the header line', () => {
    expect(receiptsCsv([])).toBe('at,kind,subject,status,detail,repo,url,session_name,task_name,id\r\n')
  })
})
