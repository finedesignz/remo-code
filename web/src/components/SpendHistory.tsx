/** Spend ledger over time (GOV-03): tokens and estimated cost per day, newest first. */
import { useCallback, useEffect, useRef, useState } from 'react'
import { hubFetch } from '../lib/api'
import { EmptyState } from './ui/EmptyState'
import { LoadingState } from './ui/LoadingState'

export interface SpendDay {
  day: string
  tokens: number
  cost_usd: number
}

export const SPEND_WINDOWS = [30, 90, 365] as const

const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 })
export const formatTokens = (n: number) => compact.format(n)
export const formatUsd = (n: number) => `$${n.toFixed(2)}`
/** `YYYY-MM-DD` is already a local day; reading it as UTC keeps it from shifting. */
const formatDay = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' })

export function SpendTable({ days }: { days: SpendDay[] }) {
  const max = Math.max(1, ...days.map((d) => d.tokens))
  const tokens = days.reduce((s, d) => s + d.tokens, 0)
  const cost = days.reduce((s, d) => s + d.cost_usd, 0)
  return (
    <div className="space-y-4">
      <dl className="flex flex-wrap gap-x-10 gap-y-3">
        {[
          ['Tokens', formatTokens(tokens)],
          ['Estimated cost', formatUsd(cost)],
        ].map(([label, value]) => (
          <div key={label}>
            <dt className="text-xs text-[var(--text-muted)]">{label}</dt>
            <dd className="text-2xl font-semibold text-[var(--text-primary)]">{value}</dd>
          </div>
        ))}
      </dl>
      <table className="w-full text-sm">
        <caption className="sr-only">Tokens and estimated cost per day</caption>
        <thead className="text-xs text-[var(--text-muted)]">
          <tr>
            <th scope="col" className="py-2 pr-3 text-left font-medium">Day</th>
            <th scope="col" className="py-2 text-left font-medium">Tokens</th>
            <th scope="col" className="py-2 pl-3 text-right font-medium">Cost</th>
          </tr>
        </thead>
        <tbody>
          {days.map((d) => (
            <tr key={d.day} className="border-t border-[var(--border-color)]/40">
              <th scope="row" className="py-2 pr-3 text-left font-normal whitespace-nowrap text-[var(--text-secondary)]">{formatDay(d.day)}</th>
              <td className="py-2 w-full">
                <div className="flex items-center gap-2">
                  <div className="h-2 min-w-0 flex-1" aria-hidden="true">
                    <div className="h-2 rounded-r bg-blue-500" style={{ width: `${(d.tokens / max) * 100}%` }} />
                  </div>
                  <span className="w-14 shrink-0 text-right tabular-nums text-[var(--text-primary)]">{formatTokens(d.tokens)}</span>
                </div>
              </td>
              <td className="py-2 pl-3 text-right tabular-nums whitespace-nowrap text-[var(--text-primary)]">{formatUsd(d.cost_usd)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-xs text-[var(--text-muted)]">Days without usage aren't listed. Cost is a list-price estimate.</p>
    </div>
  )
}

export function SpendHistory({ token }: { token: string }) {
  const [window, setWindow] = useState<number>(30)
  const [data, setData] = useState<SpendDay[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  // Every load, retries included, supersedes the one before it: a late answer for another period is dropped.
  const latest = useRef(0)
  const load = useCallback(async () => {
    const mine = ++latest.current
    setError(null)
    try {
      const res = await hubFetch<{ days: SpendDay[] }>(token, `/api/usage/history?days=${window}`)
      if (mine === latest.current) setData(res.days)
    } catch (e: any) {
      if (mine === latest.current) setError(e?.message ?? 'request failed')
    }
  }, [token, window])

  useEffect(() => {
    setData(null)
    void load()
    return () => {
      latest.current++
    }
  }, [load])

  return (
    <section aria-label="Spend history" className="max-w-3xl space-y-4">
      <fieldset className="flex flex-wrap gap-x-5">
        <legend className="sr-only">Period</legend>
        {SPEND_WINDOWS.map((d) => (
          <label key={d} className="flex min-h-[44px] sm:min-h-[32px] items-center gap-2 text-sm text-[var(--text-primary)] cursor-pointer">
            <input type="radio" name="spend-days" className="h-4 w-4 accent-blue-500" checked={window === d} onChange={() => setWindow(d)} />
            {d === 365 ? '1 year' : `${d} days`}
          </label>
        ))}
      </fieldset>
      {error ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-red-400">
          <span className="min-w-0 break-words">Couldn't load spend: {error}</span>
          <button type="button" className="min-h-[44px] px-2 text-blue-400 hover:text-blue-300" onClick={() => void load()}>
            Retry
          </button>
        </div>
      ) : !data ? (
        <LoadingState variant="skeleton" rows={6} />
      ) : data.length === 0 ? (
        <EmptyState title={`No usage in the last ${window} days`} description="Each day with a turn will show up here." />
      ) : (
        <SpendTable days={data} />
      )}
    </section>
  )
}
