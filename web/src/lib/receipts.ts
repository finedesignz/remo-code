/** Receipts feed: types, the fetch, and the words for each receipt (GET /api/receipts). */
import { hubFetch } from './api'

export const RECEIPT_KINDS = [
  { key: 'turn', label: 'Automated turns' },
  { key: 'auto_dev', label: 'Auto-dev runs' },
  { key: 'heal', label: 'Self-heal' },
  { key: 'site_work', label: 'Client-site work' },
  { key: 'task_check', label: 'Task checks' },
  { key: 'limit', label: 'Limits' },
  { key: 'switch', label: 'Stops and resumes' },
] as const
export type ReceiptKind = (typeof RECEIPT_KINDS)[number]['key']

export interface Receipt {
  id: string
  kind: ReceiptKind
  at: string
  subject: string | null
  status: string | null
  detail: string | null
  repo: string | null
  url: string | null
  session_id: string | null
  session_name: string | null
  task_id: string | null
  task_name: string | null
}

export interface ReceiptPage {
  receipts: Receipt[]
  next_cursor: string | null
  counts?: Record<ReceiptKind, number>
}

export const RECEIPT_WINDOWS = [7, 30, 90, 365] as const

export function fetchReceipts(
  token: string | null,
  o: { kinds: ReceiptKind[]; days: number; before?: string | null },
): Promise<ReceiptPage> {
  const qs = new URLSearchParams({ days: String(o.days) })
  if (o.kinds.length > 0) qs.set('kinds', o.kinds.join(','))
  if (o.before) qs.set('before', o.before)
  return hubFetch<ReceiptPage>(token, `/api/receipts?${qs}`)
}

/** The CSV audit export for the types and period on screen. */
export async function downloadReceipts(
  token: string | null,
  o: { kinds: ReceiptKind[]; days: number },
): Promise<{ truncated: boolean }> {
  const qs = new URLSearchParams({ days: String(o.days) })
  if (o.kinds.length > 0) qs.set('kinds', o.kinds.join(','))
  const res = await hubFetch<Response>(token, `/api/receipts/export?${qs}`, { raw: true })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const href = URL.createObjectURL(await res.blob())
  const a = document.createElement('a')
  a.href = href
  a.download = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'remo-receipts.csv'
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(href), 10_000)
  return { truncated: res.headers.get('x-receipts-truncated') === 'true' }
}

/** A refreshed first page over what is already loaded: new rows on top, changed rows updated, older pages kept. */
export function mergeFirstPage(loaded: Receipt[], fresh: Receipt[]): Receipt[] {
  const ids = new Set(fresh.map((r) => r.id))
  return [...fresh, ...loaded.filter((r) => !ids.has(r.id))].sort(
    (a, b) => (a.at === b.at ? (a.id < b.id ? 1 : -1) : a.at < b.at ? 1 : -1),
  )
}

export const overlaps = (loaded: Receipt[], fresh: Receipt[]): boolean => {
  const ids = new Set(loaded.map((r) => r.id))
  return fresh.some((r) => ids.has(r.id))
}

export type Tone = 'good' | 'busy' | 'warn' | 'bad' | 'idle'
export interface ReceiptText {
  title: string
  state: string
  tone: Tone
}

const words = (s: string | null): string => (s ?? '').replace(/_/g, ' ').replace(/:(?=\S)/g, ': ').trim()
export const shortRepo = (r: string): string =>
  r.startsWith('path://') ? (r.split(/[\\/]/).filter(Boolean).pop() ?? r) : r.replace(/^github:\/\//, '')

const HEAL_SOURCE: Record<string, string> = {
  coolify_deploy: 'a failed deploy',
  scheduled_task: 'a failed scheduled task',
  error_capture: 'a captured error',
  feedback: 'user feedback',
}
const CHECK: Record<string, string> = {
  FAILING: 'keeps failing',
  SKIP_FOREVER: 'is always skipped',
  NEVER_FIRED: 'has never run',
  MISCONFIGURED: 'is misconfigured',
  DEAD_SESSION: 'points at a dead session',
  OPTIMIZE: 'could run better',
  ENGINE: 'could not be checked',
}
const SITE_STATE: Record<string, string> = {
  not_permitted: 'finished, not published',
  not_published: 'finished, not published',
  qc_failed: 'failed the hub\'s checks, not published',
  live_probe_failed: 'published, but the live site check failed',
}
const LIMIT: Record<string, string> = {
  daily_token: 'Daily token limit reached',
  daily_cost: 'Daily cost limit reached',
  session_inject_rate: 'Hourly turn limit reached',
  lifetime_inject: 'Lifetime turn limit reached',
  programmatic_halt: 'Automation credit limit reached',
}
const SCOPE: Record<string, string> = { global: 'for all accounts', user: 'for your account', session: 'for one session' }

function turnTitle(r: Receipt): string {
  switch (r.subject) {
    case 'task':
      return `Automated turn for ${r.task_name ?? 'a deleted task'}`
    case 'triage':
      return 'Automated turn to triage a deploy'
    case 'heal':
      return 'Automated turn to fix a failure'
    case 'corch':
      return 'Automated turn from the work queue'
    case 'taskqc':
      return 'Scheduled-task check'
    default:
      return 'Automated turn'
  }
}

/** Tone of a raw outcome string from a ledger. Unknown outcomes are neutral, never "good". */
function outcomeTone(s: string): Tone {
  if (/fail|error|timeout|exhausted/i.test(s)) return 'bad'
  if (/refus|block|no_routable|no_session|halt|skip|cap|busy/i.test(s)) return 'warn'
  if (/progress|queued|starting|parked|pending|running|working/i.test(s)) return 'busy'
  if (/^(dispatched|merged|published|success|done|completed|pass)/i.test(s)) return 'good'
  return 'idle'
}

export function describeReceipt(r: Receipt): ReceiptText {
  const s = r.status ?? ''
  switch (r.kind) {
    case 'turn':
      return {
        title: turnTitle(r),
        // The ledger proves the turn was allowed and counted, not that it reached a session.
        state: s === 'allowed' ? 'allowed' : 'not sent',
        tone: 'idle',
      }
    case 'auto_dev':
      return { title: `Auto-dev: ${words(r.subject)}`, state: words(s) || 'logged', tone: outcomeTone(s) }
    case 'heal':
      return { title: `Self-heal for ${HEAL_SOURCE[r.subject ?? ''] ?? words(r.subject)}`, state: s.startsWith('dispatched') ? 'sent to a session' : words(s), tone: outcomeTone(s) }
    case 'site_work':
      return { title: `Site work on ${r.subject ?? 'a client site'}`, state: SITE_STATE[s] ?? words(s), tone: outcomeTone(s) }
    case 'task_check':
      return {
        title: `${r.task_name ?? 'A deleted task'} ${CHECK[r.subject ?? ''] ?? words(r.subject)}`,
        ...(s === 'auto_fixed'
          ? { state: 'fixed', tone: 'good' }
          : s === 'proposed'
            ? { state: 'needs a look', tone: 'warn' }
            : { state: words(s), tone: 'idle' }),
      }
    case 'limit':
      if (r.subject === 'lifetime') {
        const who = r.task_name ? ` for ${r.task_name}` : ''
        if (s === 'reset') return { title: `Lifetime turn counter reset${who}`, state: 'reset', tone: 'idle' }
        if (s === 'exhausted') return { title: `Lifetime turn counter used up${who}`, state: 'turns refused', tone: 'bad' }
        return { title: `Lifetime turn counter nearly used up${who}`, state: 'warning', tone: 'warn' }
      }
      if (r.subject === 'daily_token_alarm') return { title: `Daily tokens passed ${s} of the limit`, state: 'warning', tone: 'warn' }
      return { title: LIMIT[r.subject ?? ''] ?? words(r.subject), state: s === 'qc_enqueued' ? 'check started' : 'turns refused', tone: 'warn' }
    case 'switch': {
      if (s === 'run_stopped') {
        const who = r.task_name ?? r.session_name
        return { title: `Stopped a run in progress${who ? ` for ${who}` : ''}`, state: 'stopped', tone: 'bad' }
      }
      const stopped = s === 'stopped'
      return {
        title: `Automation ${stopped ? 'stopped' : 'resumed'} ${SCOPE[r.subject ?? ''] ?? ''}`.trim(),
        state: stopped ? 'stopped' : 'resumed',
        tone: stopped ? 'bad' : 'good',
      }
    }
  }
}
