// PTYCAP-09 cause attribution (D-07). Read-only, bounded, never throws.
import { ATTRIBUTION_WINDOW_MS, TOP_N } from './flags.ts'
import { defaultDb, topSpendersByTask, type Db } from './dal.ts'

const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/
const QUERY_TIMEOUT_MS = 2000

export interface AttributionInput {
  userId: string
  sessionId?: string | null
  counterKey?: string | null
  now?: Date
}

export interface Attribution {
  task_id: string | null
  session_id: string | null
  top_spender_task_id: string | null
  share_pct: number | null
  candidates: string[]
  cause: 'attributed' | 'unattributed'
}

export interface AttributeDeps {
  db?: Db
  timeoutMs?: number
}

function unattributed(sessionId: string | null): Attribution {
  return { task_id: null, session_id: sessionId, top_spender_task_id: null, share_pct: null, candidates: [], cause: 'unattributed' }
}

export async function attribute(input: AttributionInput, deps: AttributeDeps = {}): Promise<Attribution> {
  const sessionId = input.sessionId ?? null
  try {
    // (a) exact: the dispatcher named the task.
    const m = typeof input.counterKey === 'string' ? /^task:(.+)$/.exec(input.counterKey) : null
    if (m && SAFE_ID.test(m[1]!)) {
      const id = m[1]!
      return { task_id: id, session_id: sessionId, top_spender_task_id: id, share_pct: null, candidates: [id], cause: 'attributed' }
    }
    // (b) token_usage share over the trailing window.
    const db = deps.db ?? (await defaultDb())
    const since = new Date((input.now ?? new Date()).getTime() - ATTRIBUTION_WINDOW_MS)
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<never>((_, rej) => {
      timer = setTimeout(() => rej(new Error('cap_qc_attribution_timeout')), deps.timeoutMs ?? QUERY_TIMEOUT_MS)
    })
    let rows
    try {
      rows = await Promise.race([topSpendersByTask(db, input.userId, since, TOP_N), timeout])
    } finally {
      if (timer) clearTimeout(timer)
    }
    const usable = rows.filter((r) => SAFE_ID.test(r.task_id))
    if (usable.length === 0) return unattributed(sessionId)
    const top = usable[0]!
    const share = top.total > 0 ? Math.round((top.tokens / top.total) * 1000) / 10 : null
    return {
      task_id: null,
      session_id: sessionId,
      top_spender_task_id: top.task_id,
      share_pct: share,
      candidates: usable.map((r) => r.task_id),
      cause: 'attributed',
    }
  } catch (err: any) {
    console.error(`[cap-qc] attribution failed: ${err?.message ?? err}`)
    return unattributed(sessionId)
  }
}
