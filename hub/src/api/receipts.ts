// hub/src/api/receipts.ts
// GET /api/receipts - read-only feed of what automation did for the caller (Milestone GOV).
// Query: kinds (comma list), days (1..90, default 30), before (cursor), limit (1..200, default 50).
// The first page also carries `counts` per kind for the same window.

import { Hono } from 'hono'
import { z } from 'zod'
import {
  countReceipts,
  listReceipts,
  RECEIPT_KINDS,
  RECEIPTS_MAX_DAYS,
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
  days: z.coerce.number().int().min(1).max(RECEIPTS_MAX_DAYS).default(30),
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
