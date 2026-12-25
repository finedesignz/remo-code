import { useCallback, useEffect, useRef, useState } from 'react'
import { hubFetch, HubFetchError } from '../lib/api'

// The automation kill switch (hub/src/api/automation.ts). One read on mount and one after each authenticated
// reconnect, then only the hub's `automation_switch_changed` event triggers another read. No timers.

export type SwitchScope = 'global' | 'user' | 'session'

export interface EngagedRow {
  scope?: SwitchScope
  session_id?: string | null
  engaged: boolean
  reason?: string | null
  engaged_at?: string
}

export interface SwitchState {
  env: boolean
  /** A non-admin gets only `{ engaged: true }`. */
  global: EngagedRow | null
  user: EngagedRow | null
  sessions: Array<EngagedRow & { session_id: string; session_name: string | null; session_deleted: boolean }>
}

export interface SwitchTarget {
  scope: SwitchScope
  sessionId?: string
}

type Subscribe = (handler: (msg: any) => void) => () => void

/** A failed stop must say so: a bare "Failed to fetch" reads like a display problem. */
export function actionFailedMessage(action: 'engage' | 'release', e: unknown): string {
  return action === 'engage' ? `Automation was not stopped: ${switchErrorMessage(e)}` : switchErrorMessage(e)
}

export function switchErrorMessage(e: unknown): string {
  if (e instanceof HubFetchError && e.status === 401 && e.body?.error === 're_auth_required') {
    return 'Resuming needs a sign-in from the last 15 minutes. Sign out, sign back in, then resume.'
  }
  return e instanceof Error && e.message ? e.message : 'Request failed'
}

export function useAutomationSwitch(token: string, subscribe: Subscribe, connectionId: number) {
  const [state, setState] = useState<SwitchState | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const latest = useRef(0)

  const load = useCallback(async () => {
    const seq = ++latest.current
    try {
      const s = await hubFetch<SwitchState>(token, '/api/automation/kill-switch')
      if (seq !== latest.current) return // a newer read is in flight or done
      setState(s)
      setLoadError(null)
    } catch (e) {
      if (seq !== latest.current) return
      // Never keep showing "Running" from an old read: an unknown state must look unknown.
      setState(null)
      setLoadError(e instanceof Error ? e.message : 'Failed to load')
    }
  }, [token])

  useEffect(() => {
    void load()
  }, [load, connectionId])

  useEffect(
    () =>
      subscribe((msg) => {
        if (msg?.type !== 'automation_switch_changed') return
        setActionError(null) // the switch moved, so an earlier refusal no longer describes it
        void load()
      }),
    [subscribe, load],
  )

  const act = useCallback(
    async (action: 'engage' | 'release', target: SwitchTarget) => {
      setBusy(true)
      setActionError(null)
      try {
        await hubFetch(token, `/api/automation/kill-switch/${action}`, {
          method: 'POST',
          json: { scope: target.scope, ...(target.sessionId ? { session_id: target.sessionId } : {}) },
        })
      } catch (e) {
        setActionError(actionFailedMessage(action, e))
      }
      // Read back rather than trust the socket: the result must show even while it is reconnecting.
      await load()
      setBusy(false)
    },
    [token, load],
  )

  return { state, loadError, actionError, busy, act }
}
