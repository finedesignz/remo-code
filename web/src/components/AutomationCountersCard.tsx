/**
 * The lifetime automation counters in Settings > Usage (Milestone GOV; API: hub/src/api/automation.ts).
 *
 * Every automated prompt spends one from its counter, and a counter at the limit refuses further work until the
 * owner resets it. Highest counts come first. `AutomationCountersView` is data-only so it can be rendered in
 * tests; `AutomationCountersCard` wires it to the hub. Nothing is shown until something has been counted.
 */
import { useState } from 'react'
import { Button, Card, InfoTip } from './ui'
import { Modal } from './ui/Modal'
import { Tooltip } from './ui/Tooltip'
import { useWebSocketContext } from '../hooks/useWebSocket'
import { useAutomationCounters, type CounterKind, type LifetimeCounter, type LifetimeCounters } from '../hooks/useAutomationCounters'
import { formatRelativeAgo } from '../lib/format'

export const VISIBLE_COUNTERS = 5
/** The share of the limit at which the hub sends its one warning (LIFETIME_WARN_FRACTION). */
const WARN_FRACTION = 0.8

const KIND_LABEL: Record<CounterKind, string> = {
  task: 'Scheduled task',
  session: 'Session',
  heal: 'Self-repair',
  triage: 'Deploy triage',
  task_qc: 'Task checks',
  corch: 'Work item',
  other: 'Automation',
}

export function counterLabel(c: LifetimeCounter): { title: string; kind: string | null } {
  const kind = KIND_LABEL[c.kind] ?? KIND_LABEL.other
  if (c.name) return { title: c.name, kind }
  if (c.kind === 'task_qc') return { title: kind, kind: null }
  // Nothing readable (a deleted task, or a deploy app id): the tail of the key tells two rows apart.
  return { title: `${kind} ${c.counter_key.slice(c.counter_key.indexOf(':') + 1).slice(0, 8)}`, kind: null }
}

export function counterStatus(used: number, cap: number): 'spent' | 'near' | 'ok' {
  if (used >= cap) return 'spent'
  return used >= Math.ceil(WARN_FRACTION * cap) ? 'near' : 'ok'
}

const STATUS = {
  ok: { name: 'Under the limit', dot: 'bg-emerald-400' },
  near: { name: 'Close to the limit', dot: 'bg-amber-400' },
  spent: { name: 'Limit reached, work is refused', dot: 'bg-red-400' },
} as const

const svg = { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' } as const
// Lucide rotate-ccw, chevron-down and chevron-up.
const ResetIcon = () => (<svg {...svg} aria-hidden="true"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" /><path d="M3 3v5h5" /></svg>)
const ChevronIcon = ({ up }: { up: boolean }) => (<svg {...svg} aria-hidden="true"><path d={up ? 'm18 15-6-6-6 6' : 'm6 9 6 6 6-6'} /></svg>)

const ICON_BUTTON = 'inline-flex h-11 w-11 items-center justify-center rounded-lg text-[var(--text-muted)] transition-colors hover:text-blue-400 hover:bg-blue-600/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:opacity-40'
const TIP = 'shrink-0 [&>[role=tooltip]]:left-auto [&>[role=tooltip]]:right-0 [&>[role=tooltip]]:translate-x-0'

export interface AutomationCountersViewProps {
  data: LifetimeCounters | null
  loadError: string | null
  actionError: string | null
  note?: string | null
  busy: boolean
  expanded: boolean
  onToggle: () => void
  onReset: (counter: LifetimeCounter) => void
}

export function AutomationCountersView({ data, loadError, actionError, note, busy, expanded, onToggle, onReset }: AutomationCountersViewProps) {
  const counters = data?.counters ?? []
  const error = actionError ?? (loadError ? `Couldn't read the run limits: ${loadError}` : null)
  // A reset of the only counter empties the list; the card stays to say it happened.
  if (counters.length === 0 && !error && !note) return null
  const shown = expanded ? counters : counters.slice(0, VISIBLE_COUNTERS)
  const toggle = expanded ? 'Show fewer' : `Show all ${counters.length}`
  const unlisted = data ? data.total - counters.length : 0
  return (
    <Card className="space-y-1">
      <div className="flex items-center gap-1">
        <h3 className="text-sm font-semibold text-[var(--text-primary)]">Automation run limits</h3>
        <InfoTip content="Each automated prompt counts once against its task or repository. At the limit, further automated work there is refused until you reset the count." />
      </div>
      <ul aria-label="Automation run limits" className="divide-y divide-[var(--border-color)]/40">
        {shown.map((c) => {
          const status = counterStatus(c.used, data!.cap)
          const st = STATUS[status]
          const { title, kind } = counterLabel(c)
          const last = `last run ${formatRelativeAgo(new Date(c.last_inject_at))}`
          return (
            <li key={c.counter_key} data-status={status} className="flex items-center gap-3 min-h-11">
              <Tooltip label={st.name} className="[&>[role=tooltip]]:left-0 [&>[role=tooltip]]:translate-x-0">
                <span role="img" aria-label={st.name} className={`inline-block h-2 w-2 rounded-full shrink-0 ${st.dot}`} />
              </Tooltip>
              {/* The count sits under the name on a phone, so the name keeps the width. */}
              <span className="min-w-0 flex-1 flex flex-col py-1.5 sm:flex-row sm:items-center sm:gap-3">
                <span className="min-w-0 sm:flex-1">
                  <span className="block break-words line-clamp-2 text-sm text-[var(--text-primary)]">{title}</span>
                  <span className="block break-words text-xs text-[var(--text-muted)]">{kind ? `${kind}, ${last}` : last}</span>
                </span>
                <span className="shrink-0 text-sm font-mono tabular-nums text-[var(--text-primary)]">
                  {c.used.toLocaleString('en-US')}
                  <span className="text-[var(--text-muted)]"> / {data!.cap.toLocaleString('en-US')}</span>
                </span>
              </span>
              <Tooltip label="Reset count" className={TIP}>
                <button type="button" aria-label={`Reset count: ${title}`} disabled={busy} onClick={() => onReset(c)} className={ICON_BUTTON}>
                  <ResetIcon />
                </button>
              </Tooltip>
            </li>
          )
        })}
      </ul>
      {counters.length > VISIBLE_COUNTERS && (
        <div className="flex justify-end">
          <Tooltip label={toggle} className={TIP}>
            <button type="button" aria-label={toggle} aria-expanded={expanded} onClick={onToggle} className={ICON_BUTTON}>
              <ChevronIcon up={expanded} />
            </button>
          </Tooltip>
        </div>
      )}
      {expanded && unlisted > 0 && (
        <p className="text-xs text-[var(--text-muted)]">{unlisted} lower counts are not listed.</p>
      )}
      {note && !error && <p role="status" className="text-xs text-[var(--text-muted)]">{note}</p>}
      {error && <p role="alert" className="text-xs text-red-400">{error}</p>}
    </Card>
  )
}

export function AutomationCountersCard({ token, subscribe }: { token: string; subscribe: (handler: (msg: any) => void) => () => void }) {
  const { connectionId } = useWebSocketContext()
  const { data, loadError, actionError, note, busy, reset } = useAutomationCounters(token, connectionId, subscribe)
  const [expanded, setExpanded] = useState(false)
  const [confirm, setConfirm] = useState<LifetimeCounter | null>(null)

  return (
    <>
      <AutomationCountersView
        data={data}
        loadError={loadError}
        actionError={actionError}
        note={note}
        busy={busy}
        expanded={expanded}
        onToggle={() => setExpanded((v) => !v)}
        onReset={setConfirm}
      />
      <Modal
        open={confirm !== null}
        onClose={() => setConfirm(null)}
        size="sm"
        title="Reset this run count?"
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setConfirm(null)}>Cancel</Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() => {
                if (confirm) void reset(confirm.counter_key)
                setConfirm(null)
              }}
            >
              Reset count
            </Button>
          </>
        }
      >
        <p className="text-sm text-[var(--text-secondary)] break-words">
          {confirm ? counterLabel(confirm).title : ''} starts again from zero and can run automatically up to the limit.
          Resetting needs a sign-in from the last 15 minutes.
        </p>
      </Modal>
    </>
  )
}
