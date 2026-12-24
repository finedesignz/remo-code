/**
 * The automation stop switch in Settings > Usage (Milestone GOV; API: hub/src/api/automation.ts).
 *
 * Stopping refuses every new automated prompt and launch in that scope. Running automated turns continue unless
 * the person ticks the box to stop those too. It never ends a session, and it never affects prompts a person types. `AutomationSwitchView` is data-only so it can be rendered
 * in tests; `AutomationSwitchCard` wires it to the hub.
 */
import { useState, type ReactNode } from 'react'
import { Button, Card, InfoTip } from './ui'
import { Modal } from './ui/Modal'
import { Tooltip } from './ui/Tooltip'
import { useWebSocketContext } from '../hooks/useWebSocket'
import { useAutomationSwitch, type EngagedRow, type SwitchState, type SwitchTarget } from '../hooks/useAutomationSwitch'
import { formatRelativeAgo } from '../lib/format'

export interface SwitchRow {
  key: string
  label: string
  status: 'running' | 'stopped' | 'unknown'
  detail: string | null
  /** null = nothing this person can change from here. */
  target: SwitchTarget | null
}

function engagedDetail(row: EngagedRow): string | null {
  const since = row.engaged_at ? formatRelativeAgo(new Date(row.engaged_at)) : null
  return [since, row.reason].filter(Boolean).join(', ') || null
}

/** Which rows to show. An unreadable state keeps the stop control: engaging is idempotent and must stay reachable. */
export function switchRows(state: SwitchState | null, isAdmin: boolean): SwitchRow[] {
  const rows: SwitchRow[] = []
  if (state?.env) {
    rows.push({ key: 'env', label: 'Whole hub', status: 'stopped', detail: 'Set by REMO_AUTOMATION_KILL_SWITCH on the server', target: null })
  }
  if (isAdmin || state?.global) {
    rows.push({
      key: 'global',
      label: 'All accounts',
      status: !state ? 'unknown' : state.global ? 'stopped' : 'running',
      detail: state?.global ? (isAdmin ? engagedDetail(state.global) : 'Stopped by an admin') : null,
      target: isAdmin ? { scope: 'global' } : null,
    })
  }
  rows.push({
    key: 'user',
    label: 'My account',
    status: !state ? 'unknown' : state.user ? 'stopped' : 'running',
    detail: state?.user ? engagedDetail(state.user) : null,
    target: { scope: 'user' },
  })
  for (const s of state?.sessions ?? []) {
    if (s.session_deleted) continue
    rows.push({
      key: `session:${s.session_id}`,
      label: s.session_name || `Session ${s.session_id.slice(0, 8)}`,
      status: 'stopped',
      detail: engagedDetail(s),
      target: { scope: 'session', sessionId: s.session_id },
    })
  }
  return rows
}

const STATUS = {
  running: { name: 'Automation running', dot: 'bg-emerald-400' },
  stopped: { name: 'Automation stopped', dot: 'bg-red-400' },
  unknown: { name: 'State unknown', dot: 'bg-[var(--text-muted)]' },
} as const

const svg = { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' } as const
// Lucide octagon-x and play.
const StopIcon = () => (<svg {...svg} aria-hidden="true"><path d="M2.586 16.726A2 2 0 0 1 2 15.312V8.688a2 2 0 0 1 .586-1.414l4.688-4.688A2 2 0 0 1 8.688 2h6.624a2 2 0 0 1 1.414.586l4.688 4.688A2 2 0 0 1 22 8.688v6.624a2 2 0 0 1-.586 1.414l-4.688 4.688a2 2 0 0 1-1.414.586H8.688a2 2 0 0 1-1.414-.586z" /><path d="m15 9-6 6M9 9l6 6" /></svg>)
const PlayIcon = () => (<svg {...svg} aria-hidden="true"><path d="M6 3l14 9-14 9z" /></svg>)

function RowButton({ label, tone, busy, onClick, children }: { label: string; tone: 'stop' | 'resume'; busy: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <Tooltip label={label} className="shrink-0 [&>[role=tooltip]]:left-auto [&>[role=tooltip]]:right-0 [&>[role=tooltip]]:translate-x-0">
      <button
        type="button"
        aria-label={label}
        disabled={busy}
        onClick={onClick}
        className={`inline-flex h-11 w-11 items-center justify-center rounded-lg text-[var(--text-muted)] transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:opacity-40 ${tone === 'stop' ? 'hover:text-red-400 hover:bg-red-500/10' : 'hover:text-blue-400 hover:bg-blue-600/10'}`}
      >
        {children}
      </button>
    </Tooltip>
  )
}

export interface AutomationSwitchViewProps {
  state: SwitchState | null
  loadError: string | null
  actionError: string | null
  /** Result of stopping running turns. */
  notice?: string | null
  busy: boolean
  isAdmin: boolean
  onStop: (target: SwitchTarget) => void
  onResume: (target: SwitchTarget) => void
}

export function AutomationSwitchView({ state, loadError, actionError, notice, busy, isAdmin, onStop, onResume }: AutomationSwitchViewProps) {
  const rows = switchRows(state, isAdmin)
  return (
    <Card className="space-y-1">
      <div className="flex items-center gap-1">
        <h3 className="text-sm font-semibold text-[var(--text-primary)]">Automation</h3>
        <InfoTip content="Stopping refuses new scheduled, webhook and orchestrator work. Automated turns already running continue unless you choose to stop them too. Prompts you type are never blocked." />
      </div>
      <ul aria-label="Automation switches" className="divide-y divide-[var(--border-color)]/40">
        {rows.map((r) => {
          const st = STATUS[r.status]
          const { target } = r
          return (
            <li key={r.key} data-status={r.status} className="flex items-center gap-3 min-h-11">
              <Tooltip label={st.name} className="[&>[role=tooltip]]:left-0 [&>[role=tooltip]]:translate-x-0">
                <span role="img" aria-label={st.name} className={`inline-block h-2 w-2 rounded-full shrink-0 ${st.dot}`} />
              </Tooltip>
              <span className="min-w-0 flex-1 py-1.5">
                <span className="block truncate text-sm text-[var(--text-primary)]">{r.label}</span>
                {r.detail && <span className="block break-words text-xs text-[var(--text-muted)]">{r.detail}</span>}
              </span>
              {target && r.status !== 'stopped' && (
                <RowButton label={`Stop automation: ${r.label}`} tone="stop" busy={busy} onClick={() => onStop(target)}>
                  <StopIcon />
                </RowButton>
              )}
              {target && r.status === 'stopped' && (
                <RowButton label={`Resume automation: ${r.label}`} tone="resume" busy={busy} onClick={() => onResume(target)}>
                  <PlayIcon />
                </RowButton>
              )}
            </li>
          )
        })}
      </ul>
      {notice && <p role="status" className="text-xs text-[var(--text-secondary)]">{notice}</p>}
      {(actionError ?? loadError) && (
        <p role="alert" className="text-xs text-red-400">{actionError ?? `Couldn't read the current state: ${loadError}`}</p>
      )}
    </Card>
  )
}

export function AutomationSwitchCard({ token, isAdmin }: { token: string; isAdmin: boolean }) {
  const { subscribe, connectionId } = useWebSocketContext()
  const { state, loadError, actionError, notice, busy, act } = useAutomationSwitch(token, subscribe, connectionId)
  const [confirm, setConfirm] = useState<SwitchTarget | null>(null)
  const [stopRunning, setStopRunning] = useState(false)
  const everyone = confirm?.scope === 'global'

  return (
    <>
      <AutomationSwitchView
        state={state}
        loadError={loadError}
        actionError={actionError}
        notice={notice}
        busy={busy}
        isAdmin={isAdmin}
        onStop={(t) => {
          setStopRunning(false)
          setConfirm(t)
        }}
        onResume={(t) => void act('release', t)}
      />
      <Modal
        open={confirm !== null}
        onClose={() => setConfirm(null)}
        size="sm"
        title={everyone ? 'Stop automation for all accounts?' : 'Stop automation for your account?'}
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setConfirm(null)}>Cancel</Button>
            <Button
              variant="danger"
              size="sm"
              onClick={() => {
                if (confirm) void act('engage', confirm, stopRunning)
                setConfirm(null)
              }}
            >
              Stop automation
            </Button>
          </>
        }
      >
        <p className="text-sm text-[var(--text-secondary)]">
          New scheduled, webhook and orchestrator work is refused until you resume.
          Resuming needs a sign-in from the last 15 minutes.
        </p>
        <label className="mt-3 flex min-h-11 cursor-pointer items-center gap-2 text-sm text-[var(--text-primary)]">
          <input type="checkbox" className="h-4 w-4 accent-blue-500" checked={stopRunning} onChange={(e) => setStopRunning(e.target.checked)} />
          Also stop automated turns that are running now
        </label>
      </Modal>
    </>
  )
}
