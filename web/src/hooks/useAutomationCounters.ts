import { useCallback, useEffect, useRef, useState } from 'react'
import { hubFetch, HubFetchError } from '../lib/api'

// The lifetime automation counters (hub/src/api/automation.ts, GET /lifetime and POST /lifetime/reset).
// One read on mount, after each authenticated reconnect, after a reset, and when the hub says a turn finished
// or the stop switch changed (both move these counts). No timers.

export type CounterKind = 'task' | 'session' | 'heal' | 'triage' | 'task_qc' | 'corch' | 'other'

export interface LifetimeCounter {
  counter_key: string
  kind: CounterKind
  name: string | null
  used: number
  last_inject_at: string
}

export interface LifetimeCounters {
  cap: number
  total: number
  counters: LifetimeCounter[]
}

export function counterErrorMessage(e: unknown): string {
  if (e instanceof HubFetchError && e.status === 401 && e.body?.error === 're_auth_required') {
    return 'Resetting needs a sign-in from the last 15 minutes. Sign out, sign back in, then reset.'
  }
  return e instanceof Error && e.message ? e.message : 'Request failed'
}

type Subscribe = (handler: (msg: any) => void) => () => void

export const movesCounters = (msg: any): boolean =>
  msg?.type === 'automation_switch_changed' || (msg?.type === 'session_status' && msg.status === 'online')

export function useAutomationCounters(token: string, connectionId: number, subscribe: Subscribe) {
  const [data, setData] = useState<LifetimeCounters | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const latest = useRef(0)

  const load = useCallback(async () => {
    const seq = ++latest.current
    try {
      const d = await hubFetch<LifetimeCounters>(token, '/api/automation/lifetime')
      if (seq !== latest.current) return // a newer read is in flight or done
      setData(d)
      setLoadError(null)
    } catch (e) {
      if (seq !== latest.current) return
      setData(null)
      setLoadError(e instanceof Error ? e.message : 'Failed to load')
    }
  }, [token])

  useEffect(() => {
    void load()
  }, [load, connectionId])

  useEffect(() => subscribe((msg) => void (movesCounters(msg) && load())), [subscribe, load])

  const reset = useCallback(
    async (counterKey: string) => {
      setBusy(true)
      setActionError(null)
      setNote(null)
      try {
        await hubFetch(token, '/api/automation/lifetime/reset', { method: 'POST', json: { counter_key: counterKey } })
        setNote('Count reset.')
      } catch (e) {
        setActionError(counterErrorMessage(e))
      }
      await load()
      setBusy(false)
    },
    [token, load],
  )

  return { data, loadError, actionError, note, busy, reset }
}
