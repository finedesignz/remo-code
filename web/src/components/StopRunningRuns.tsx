/**
 * The second, confirmed step after the stop switch (STOP-01): interrupt automated runs that are already
 * in progress. Shown inside the Automation card only while something is stopped and a covered run is
 * still going. API: hub/src/api/automation-running.ts. No timers: it re-reads when the switch is re-read
 * and when a session finishes a turn.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from './ui'
import { Modal } from './ui/Modal'
import { Tooltip } from './ui/Tooltip'
import { hubFetch } from '../lib/api'
import type { SwitchState } from '../hooks/useAutomationSwitch'

export interface RunningRun {
  session_id: string
  session_name: string | null
  task_name: string | null
  /** null = it can be stopped. */
  left: 'in_use' | 'terminal' | 'offline' | null
  /** false = interrupted, but not written down as stopped. */
  recorded?: boolean
}

const WHY = { in_use: 'you are using this session', terminal: 'terminal session', offline: 'not connected' } as const

export const runName = (r: RunningRun): string =>
  r.task_name ?? r.session_name ?? `Session ${r.session_id.slice(0, 8)}`
const runs = (n: number): string => `${n} ${n === 1 ? 'run' : 'runs'}`
const leftText = (left: RunningRun[]): string =>
  `Left running: ${left.map((r) => `${runName(r)} (${WHY[r.left ?? 'offline']})`).join(', ')}.`

// Lucide circle-stop.
const CircleStopIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="12" cy="12" r="10" />
    <rect x="9" y="9" width="6" height="6" rx="1" />
  </svg>
)

export const stoppedText = (stopped: RunningRun[]): string => {
  if (stopped.length === 0) return 'Nothing was stopped.'
  const unrecorded = stopped.filter((r) => r.recorded === false).length
  return unrecorded === 0
    ? `Stopped ${runs(stopped.length)}. Activity lists each one.`
    : `Stopped ${runs(stopped.length)}, but ${runs(unrecorded)} could not be recorded. Check the task's run history.`
}

export const anythingStopped = (s: SwitchState | null): boolean =>
  !!s && (s.env || !!s.global || !!s.user || s.sessions.length > 0)

export function StopRunningView({ running, note, error, busy, onStop }: {
  running: RunningRun[]
  note: string | null
  error: string | null
  busy: boolean
  onStop: () => void
}) {
  const can = running.filter((r) => !r.left)
  const left = running.filter((r) => r.left)
  if (running.length === 0 && !note && !error) return null
  return (
    <div className="border-t border-[var(--border-color)]/40 pt-2 space-y-1">
      {running.length > 0 && (
        <div className="flex items-center gap-3">
          <p className="min-w-0 flex-1 break-words text-sm text-[var(--text-primary)]">
            {runs(running.length)} still in progress
            <span className="block text-xs text-[var(--text-muted)]">
              {can.length > 0 ? can.map(runName).join(', ') : leftText(left)}
            </span>
          </p>
          {can.length > 0 && (
            <Tooltip label={`Stop ${runs(can.length)}`} className="shrink-0 [&>[role=tooltip]]:left-auto [&>[role=tooltip]]:right-0 [&>[role=tooltip]]:translate-x-0">
              <button
                type="button"
                aria-label={`Stop ${runs(can.length)}`}
                disabled={busy}
                onClick={onStop}
                className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-red-400 transition-colors hover:bg-red-500/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:opacity-40"
              >
                <CircleStopIcon />
              </button>
            </Tooltip>
          )}
        </div>
      )}
      {note && <p role="status" className="break-words text-xs text-[var(--text-muted)]">{note}</p>}
      {error && <p role="alert" className="text-xs text-red-400">{error}</p>}
    </div>
  )
}

export function StopRunningDialog({ running }: { running: RunningRun[] }) {
  const can = running.filter((r) => !r.left)
  const left = running.filter((r) => r.left)
  return (
    <div className="space-y-2 text-sm text-[var(--text-secondary)]">
      <p>The current turn is interrupted and can't be picked up again. Work already done stays, and the session stays open.</p>
      <ul className="list-disc pl-5 break-words text-[var(--text-primary)]">
        {can.map((r) => <li key={r.session_id}>{runName(r)}</li>)}
      </ul>
      {left.length > 0 && <p className="break-words text-xs text-[var(--text-muted)]">{leftText(left)}</p>}
    </div>
  )
}

export function StopRunningRuns({ token, state, subscribe }: {
  token: string
  state: SwitchState | null
  subscribe: (handler: (msg: any) => void) => () => void
}) {
  const [running, setRunning] = useState<RunningRun[]>([])
  const [note, setNote] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const latest = useRef(0)
  const active = anythingStopped(state)

  const load = useCallback(async (): Promise<RunningRun[] | null> => {
    const seq = ++latest.current
    if (!active) {
      setRunning([])
      setNote(null)
      setError(null)
      setConfirming(false)
      return null
    }
    try {
      const res = await hubFetch<{ runs: RunningRun[] }>(token, '/api/automation/running')
      if (seq !== latest.current) return null
      const rows = res.runs ?? []
      setRunning(rows)
      setError(null)
      // A dialog with nothing left to stop is closed for good, so it can't come back by itself.
      if (!rows.some((r) => !r.left)) setConfirming(false)
      return rows
    } catch (e) {
      if (seq !== latest.current) return null
      setRunning([])
      setConfirming(false)
      setError(`Couldn't check for runs in progress: ${e instanceof Error ? e.message : 'request failed'}`)
      return null
    }
  }, [token, active])

  // `state` is a new object after every switch read, which covers switch changes and reconnects.
  useEffect(() => {
    void load()
  }, [load, state])

  useEffect(
    () =>
      subscribe((msg) => {
        if (active && msg?.type === 'session_status' && msg.status === 'online') void load()
      }),
    [subscribe, load, active],
  )

  // Fresh read before asking, so the dialog names what is running now.
  const ask = async () => {
    setNote(null)
    const rows = await load()
    if (!rows) return
    if (rows.some((r) => !r.left)) setConfirming(true)
    else setNote('Nothing can be stopped right now.')
  }

  const stop = async () => {
    setConfirming(false)
    setBusy(true)
    try {
      const res = await hubFetch<{ stopped: RunningRun[]; left: RunningRun[] }>(token, '/api/automation/running/stop', {
        method: 'POST',
        json: {},
      })
      setNote(stoppedText(res.stopped))
      await load()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Request failed')
    }
    setBusy(false)
  }

  const can = running.filter((r) => !r.left)
  return (
    <>
      <StopRunningView running={running} note={note} error={error} busy={busy} onStop={() => void ask()} />
      <Modal
        open={confirming && can.length > 0}
        onClose={() => setConfirming(false)}
        size="sm"
        title={`Stop ${runs(can.length)} in progress?`}
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setConfirming(false)}>Cancel</Button>
            <Button variant="danger" size="sm" onClick={() => void stop()}>Stop {runs(can.length)}</Button>
          </>
        }
      >
        <StopRunningDialog running={running} />
      </Modal>
    </>
  )
}
