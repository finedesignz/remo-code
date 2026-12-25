/**
 * Receipts: what automation did for this account, newest first (Milestone GOV).
 * `ReceiptList` and `ReceiptFilter` are hook-light views; `ReceiptsFeed` wires them to the hub.
 * Refreshes when the hub announces a change and when the tab comes back; it never polls.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { useWebSocketContext } from '../hooks/useWebSocket'
import {
  describeReceipt,
  downloadReceipts,
  fetchReceipts,
  mergeFirstPage,
  overlaps,
  RECEIPT_KINDS,
  RECEIPT_WINDOWS,
  shortRepo,
  type Receipt,
  type ReceiptKind,
  type ReceiptPage,
  type Tone,
} from '../lib/receipts'
import { formatRelativeAgo } from '../lib/format'
import { EmptyState } from './ui/EmptyState'
import { LoadingState } from './ui/LoadingState'
import { Tooltip } from './ui/Tooltip'

const DOT: Record<Tone, string> = {
  good: 'bg-emerald-400',
  busy: 'bg-blue-400',
  warn: 'bg-amber-400',
  bad: 'bg-red-400',
  idle: 'bg-[var(--text-muted)]',
}

/** Keeps a tooltip inside the page when its control sits at the right edge. */
const TIP_RIGHT = '[&>[role=tooltip]]:left-auto [&>[role=tooltip]]:right-0 [&>[role=tooltip]]:translate-x-0'

/** Hub events that can add or change a receipt. */
const REFRESH_ON = new Set(['automation_switch_changed', 'scheduled_run_started', 'scheduled_run_finished', 'corch_queue'])
const REFRESH_DELAY_MS = 1000

function ReceiptRow({ r }: { r: Receipt }) {
  const t = describeReceipt(r)
  const at = new Date(r.at)
  return (
    <li className="flex items-start gap-3 py-3 border-b border-[var(--border-color)]/40 last:border-0" data-kind={r.kind}>
      <span aria-hidden="true" className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${DOT[t.tone]}`} />
      <div className="min-w-0 flex-1">
        <div className="text-sm text-[var(--text-primary)] break-words">{t.title}</div>
        <div className="mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-[var(--text-muted)]">
          <span className="text-[var(--text-secondary)]">{t.state}</span>
          {r.repo && <span className="break-all">{shortRepo(r.repo)}</span>}
          {r.session_name && <span className="break-all">{r.session_name}</span>}
          {r.url && (
            <a href={r.url} target="_blank" rel="noopener noreferrer" className="text-blue-400 hover:text-blue-300 underline break-all">
              {r.url.replace(/^https?:\/\/(github\.com\/)?/, '')}
            </a>
          )}
        </div>
        {r.detail && <div className="mt-1 text-xs text-[var(--text-secondary)] break-words">{r.detail}</div>}
      </div>
      <Tooltip label={at.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'long' })} className={`shrink-0 ${TIP_RIGHT}`}>
        <time dateTime={r.at} tabIndex={0} className="text-xs text-[var(--text-muted)] tabular-nums">
          {formatRelativeAgo(at)}
        </time>
      </Tooltip>
    </li>
  )
}

export function ReceiptList({ receipts, filtered, days }: { receipts: Receipt[]; filtered: boolean; days: number }) {
  if (receipts.length === 0) {
    return (
      <EmptyState
        title={filtered ? 'Nothing matches this filter' : `No automation in the last ${days} days`}
        description={filtered ? undefined : 'Turns, fixes, limits and stops will show up here as they happen.'}
      />
    )
  }
  return <ul aria-label="Receipts">{receipts.map((r) => <ReceiptRow key={r.id} r={r} />)}</ul>
}

export interface ReceiptFilterProps {
  kinds: ReceiptKind[]
  days: number
  counts: ReceiptPage['counts']
  onKinds: (k: ReceiptKind[]) => void
  onDays: (d: number) => void
}

const OPTION = 'flex min-h-[44px] sm:min-h-[32px] items-center gap-2 text-sm text-[var(--text-primary)] cursor-pointer'

export function ReceiptFilterPanel({ kinds, days, counts, onKinds, onDays }: ReceiptFilterProps) {
  return (
    <div className="space-y-3">
      <fieldset>
        <legend className="flex w-full items-center text-xs font-medium text-[var(--text-secondary)]">Type</legend>
        {RECEIPT_KINDS.map((k) => (
          <label key={k.key} className={OPTION}>
            <input
              type="checkbox"
              className="h-4 w-4 accent-blue-500"
              checked={kinds.includes(k.key)}
              onChange={(e) => onKinds(e.target.checked ? [...kinds, k.key] : kinds.filter((x) => x !== k.key))}
            />
            <span className="flex-1">{k.label}</span>
            {counts && <span className="text-xs text-[var(--text-muted)] tabular-nums">{counts[k.key]}</span>}
          </label>
        ))}
        {kinds.length > 0 && (
          <button type="button" onClick={() => onKinds([])} className="min-h-[44px] sm:min-h-0 text-xs text-blue-400 hover:text-blue-300">
            Clear
          </button>
        )}
      </fieldset>
      <fieldset>
        <legend className="text-xs font-medium text-[var(--text-secondary)]">Period</legend>
        {RECEIPT_WINDOWS.map((d) => (
          <label key={d} className={OPTION}>
            <input type="radio" name="receipts-days" className="h-4 w-4 accent-blue-500" checked={days === d} onChange={() => onDays(d)} />
            Last {d} days
          </label>
        ))}
      </fieldset>
    </div>
  )
}

function ReceiptFilter(props: ReceiptFilterProps) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      setOpen(false)
      box.current?.querySelector('button')?.focus()
    }
    document.addEventListener('pointerdown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])
  const n = props.kinds.length
  const label = n > 0 ? `Filter (${n} of ${RECEIPT_KINDS.length} types)` : 'Filter'
  return (
    <div ref={box} className="relative">
      <Tooltip label={label} className={open ? '[&>[role=tooltip]]:hidden' : TIP_RIGHT}>
        <button
          type="button"
          aria-label={label}
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          className={`inline-flex h-11 w-11 items-center justify-center rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 ${
            n > 0 ? 'text-blue-400 bg-blue-600/10' : 'text-[var(--text-muted)] hover:text-blue-400'
          }`}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true">
            <path d="M22 3H2l8 9.46V19l4 2v-8.54L22 3z" />
          </svg>
        </button>
      </Tooltip>
      {open && (
        <div
          role="dialog"
          aria-label="Filter receipts"
          className="absolute right-0 top-full z-40 mt-1 w-64 rounded-xl border border-[var(--border-color)] bg-[var(--bg-secondary)] p-4 shadow-md"
        >
          <ReceiptFilterPanel {...props} />
        </div>
      )}
    </div>
  )
}

function ReceiptExport({ token, kinds, days }: { token: string; kinds: ReceiptKind[]; days: number }) {
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null)
  useEffect(() => setNote(null), [kinds, days])
  const run = async () => {
    setBusy(true)
    setNote(null)
    try {
      const { truncated } = await downloadReceipts(token, { kinds, days })
      if (truncated) setNote({ text: 'The file holds only the newest 10,000 rows. Export one type at a time to reach further back.', bad: false })
    } catch (e: any) {
      setNote({ text: `Couldn't export: ${e?.message ?? 'request failed'}`, bad: true })
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      {note && (
        <span role={note.bad ? 'alert' : 'status'} className={`min-w-0 self-center break-words text-xs ${note.bad ? 'text-red-400' : 'text-[var(--text-muted)]'}`}>
          {note.text}
        </span>
      )}
      <Tooltip label="Download as CSV" className={TIP_RIGHT}>
        <button
          type="button"
          aria-label="Download as CSV"
          aria-busy={busy}
          disabled={busy}
          onClick={() => void run()}
          className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-[var(--text-muted)] hover:text-blue-400 disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-blue-500"
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3" />
          </svg>
        </button>
      </Tooltip>
    </>
  )
}

export function ReceiptsFeed({ token }: { token: string }) {
  const { subscribe, connectionId } = useWebSocketContext()
  const [kinds, setKinds] = useState<ReceiptKind[]>([])
  const [days, setDays] = useState(30)
  const [rows, setRows] = useState<Receipt[] | null>(null)
  const [cursor, setCursor] = useState<string | null>(null)
  const [counts, setCounts] = useState<ReceiptPage['counts']>()
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const rowsRef = useRef<Receipt[] | null>(null)
  rowsRef.current = rows
  // Bumped whenever the list starts over, so an answer for the old list is dropped.
  const generation = useRef(0)
  // First-page requests can answer out of order; only a newer one than the last applied counts.
  const asked = useRef(0)
  const applied = useRef(0)
  const end = useRef<HTMLDivElement>(null)

  const loadFirst = useCallback(
    async (reset: boolean) => {
      const gen = reset ? ++generation.current : generation.current
      const seq = ++asked.current
      try {
        const page = await fetchReceipts(token, { kinds, days })
        if (gen !== generation.current || seq < applied.current) return
        applied.current = seq
        const loaded = rowsRef.current
        // More than a page of new rows leaves a gap below the fresh page, so start over from it.
        if (reset || !loaded || (page.next_cursor && !overlaps(loaded, page.receipts))) {
          generation.current++
          setRows(page.receipts)
          setCursor(page.next_cursor)
        } else {
          setRows(mergeFirstPage(loaded, page.receipts))
        }
        setCounts(page.counts)
        setError(null)
      } catch (e: any) {
        if (gen === generation.current) setError(e?.message ?? 'Failed to load receipts')
      }
    },
    [token, kinds, days],
  )

  useEffect(() => {
    setRows(null)
    setCursor(null)
    void loadFirst(true)
  }, [loadFirst])

  // Live: hub events, a reconnect and a returning tab all re-read the first page, at most once a second.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null
    const refresh = () => {
      timer ??= setTimeout(() => {
        timer = null
        void loadFirst(false)
      }, REFRESH_DELAY_MS)
    }
    const off = subscribe((m: any) => {
      if (REFRESH_ON.has(m?.type)) refresh()
    })
    const onVisible = () => {
      if (document.visibilityState === 'visible') refresh()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      off()
      if (timer) clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [subscribe, loadFirst, connectionId])

  const loadMore = useCallback(async () => {
    if (!cursor || busy) return
    const gen = generation.current
    setBusy(true)
    try {
      const page = await fetchReceipts(token, { kinds, days, before: cursor })
      if (gen !== generation.current) return
      setRows((prev) => mergeFirstPage(prev ?? [], page.receipts))
      setCursor(page.next_cursor)
      setError(null)
    } catch (e: any) {
      if (gen === generation.current) setError(e?.message ?? 'Failed to load older receipts')
    } finally {
      setBusy(false)
    }
  }, [token, kinds, days, cursor, busy])

  useEffect(() => {
    const el = end.current
    if (!el || !cursor || busy || error) return
    const io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && void loadMore(), { rootMargin: '400px' })
    io.observe(el)
    return () => io.disconnect()
  }, [cursor, busy, error, loadMore])

  return (
    <section aria-label="Automation receipts" className="relative">
      <div className="flex justify-end gap-1">
        <ReceiptExport token={token} kinds={kinds} days={days} />
        <ReceiptFilter kinds={kinds} days={days} counts={counts} onKinds={setKinds} onDays={setDays} />
      </div>
      {error && (
        <div role="alert" className="flex flex-wrap items-center gap-2 py-3 text-sm text-red-400">
          <span className="min-w-0 break-words">Couldn't load receipts: {error}</span>
          <button
            type="button"
            className="min-h-[44px] px-2 text-blue-400 hover:text-blue-300"
            onClick={() => (rows && cursor ? void loadMore() : void loadFirst(!rows))}
          >
            Retry
          </button>
        </div>
      )}
      {rows ? <ReceiptList receipts={rows} filtered={kinds.length > 0} days={days} /> : !error && <LoadingState variant="skeleton" rows={6} />}
      <div ref={end}>{busy && <LoadingState variant="inline" label="Loading older receipts" />}</div>
    </section>
  )
}
