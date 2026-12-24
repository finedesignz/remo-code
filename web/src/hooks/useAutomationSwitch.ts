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

interface EngageResult {
  running?: { stopped: number; failed: number } | null
}

/** What an engage with `stop_running` did to the turns that were running. */
export function runningResult(r: EngageResult['running']): { ok: boolean; text: string } {
  if (!r) return { ok: false, text: 'Automation is stopped, but turns already running were not. Try again.' }
  const turns = (n: number) => `${n} running automated turn${n === 1 ? '' : 's'}`
  if (r.failed > 0) return { ok: false, text: `Stopped ${turns(r.stopped)}. Could not reach ${turns(r.failed)}: the session is offline.` }
  return { ok: true, text: r.stopped > 0 ? `Stopped ${turns(r.stopped)}.` : 'No automated turn was running.' }
}

type Subscribe = (handler: (msg: any) => void) => () => void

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
  const [notice, setNotice] = useState<string | null>(null)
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
        if (msg?.type === 'automation_switch_changed') void load()
      }),
    [subscribe, load],
  )

  const act = useCallback(
    async (action: 'engage' | 'release', target: SwitchTarget, stopRunning = false) => {
      setBusy(true)
      setActionError(null)
      setNotice(null)
      try {
        const res = await hubFetch<EngageResult>(token, `/api/automation/kill-switch/${action}`, {
          method: 'POST',
          json: { scope: target.scope, ...(target.sessionId ? { session_id: target.sessionId } : {}), ...(stopRunning ? { stop_running: true } : {}) },
        })
        if (stopRunning) {
          const r = runningResult(res?.running)
          if (r.ok) setNotice(r.text)
          else setActionError(r.text)
        }
      } catch (e) {
        setActionError(switchErrorMessage(e))
      }
      // Read back rather than trust the socket: the result must show even while it is reconnecting.
      await load()
      setBusy(false)
    },
    [token, load],
  )

  return { state, loadError, actionError, notice, busy, act }
}
