// hub/src/api/receipts.ts
// GET /api/receipts - read-only feed of what automation did for the caller (Milestone GOV).
// Query: kinds (comma list), days (default 30, cut to the audit retention), before (cursor), limit (1..200, default 50).
// The first page also carries `counts` per kind for the same window.

import { Hono } from 'hono'
import { z } from 'zod'
import {
  auditRetentionDays,
  countReceipts,
  listReceipts,
  RECEIPT_KINDS,
  RECEIPTS_MAX_DAYS,
  type Receipt,
  type ReceiptCursor,
} from '../db/receipts-dal.ts'

export const receiptsApi = new Hono<{ Variables: { userId: string } }>()

const CURSOR_RE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z)~([\w:-]{1,200})$/

function parseCursor(raw: string): ReceiptCursor | null {
  const m = CURSOR_RE.exec(raw)
  if (!m) return null
  const at = m[1]!
  // Round trip: Date.parse rolls 02-30 over to 03-02, which Postgres rejects. It also has no year 0.
  const ms = Date.parse(at)
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 19) !== at.slice(0, 19) || at.startsWith('0000')) return null
  return { at, id: m[2]! }
}

const Query = z.object({
  kinds: z
    .string()
    .transform((s) => s.split(','))
    .pipe(z.array(z.enum(RECEIPT_KINDS)))
    .optional(),
  days: z.coerce.number().int().min(1).max(RECEIPTS_MAX_DAYS).default(30)
    .transform((d) => Math.min(d, auditRetentionDays())),
  before: z
    .string()
    .transform((s, ctx) => {
      const c = parseCursor(s)
      if (!c) ctx.addIssue({ code: 'custom', message: 'invalid cursor' })
      return c ?? z.NEVER
    })
    .optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
})

/** Audit export (GOV-01): one CSV file, newest first. */
export const RECEIPTS_EXPORT_MAX_ROWS = 10_000

const ExportQuery = z.object({
  kinds: Query.shape.kinds,
  days: z.coerce.number().int().min(1).max(RECEIPTS_MAX_DAYS).default(90)
    .transform((d) => Math.min(d, auditRetentionDays())),
})

const CSV_COLUMNS = ['at', 'kind', 'subject', 'status', 'detail', 'repo', 'url', 'session_name', 'task_name', 'id'] as const

/** Quoted per RFC 4180. Agent and task text lands here, so a cell a spreadsheet would run as a formula is defused. */
function csvCell(value: string | null): string {
  const v = value ?? ''
  // Line breaks become spaces, and formulas after a ';' are defused too: a spreadsheet set to split on ';'
  // ignores the quoting and would start a new cell there.
  const flat = v.replace(/[\r\n\t]+/g, ' ')
  const risky = /^[\t\r\n]/.test(v) || /^\s*[=+\-@\uFF1D\uFF0B\uFF0D\uFF20]/.test(flat)
  const safe = (risky ? "'" : '') + flat.replace(/;(\s*)(?=["=+\-@\uFF1D\uFF0B\uFF0D\uFF20])/g, ";$1'")
  return `"${safe.replace(/"/g, '""')}"`
}

export function receiptsCsv(rows: Receipt[]): string {
  return [CSV_COLUMNS.join(','), ...rows.map((r) => CSV_COLUMNS.map((k) => csvCell(r[k])).join(','))].join('\r\n') + '\r\n'
}

receiptsApi.get('/export', async (c) => {
  const parsed = ExportQuery.safeParse(c.req.query())
  if (!parsed.success) return c.json({ error: 'invalid_query', detail: parsed.error.flatten() }, 400)
  const { kinds, days } = parsed.data
  const rows = await listReceipts({ userId: c.get('userId'), kinds, days, limit: RECEIPTS_EXPORT_MAX_ROWS + 1 })
  c.header('Content-Type', 'text/csv; charset=utf-8')
  c.header('Content-Disposition', `attachment; filename="remo-receipts-${new Date().toISOString().slice(0, 10)}.csv"`)
  c.header('Cache-Control', 'no-store')
  // The file holds the newest rows; say so when older ones did not fit.
  if (rows.length > RECEIPTS_EXPORT_MAX_ROWS) c.header('X-Receipts-Truncated', 'true')
  return c.body(receiptsCsv(rows.slice(0, RECEIPTS_EXPORT_MAX_ROWS)))
})

receiptsApi.get('/', async (c) => {
  const userId = c.get('userId')
  const parsed = Query.safeParse(c.req.query())
  if (!parsed.success) return c.json({ error: 'invalid_query', detail: parsed.error.flatten() }, 400)
  const { kinds, days, before, limit } = parsed.data
  const [rows, counts] = await Promise.all([
    listReceipts({ userId, kinds, days, before, limit: limit + 1 }),
    before ? null : countReceipts({ userId, days }),
  ])
  const receipts = rows.slice(0, limit)
  const last = receipts[receipts.length - 1]
  return c.json({
    receipts,
    next_cursor: rows.length > limit && last ? `${last.at}~${last.id}` : null,
    ...(counts ? { counts } : {}),
  })
})
