/** GOV-05: the account's own caps on automated work. Empty = not set; they only lower the hub's limits. */
import { useCallback, useEffect, useState } from 'react'
import { hubFetch } from '../lib/api'
import { Card, Field, StatusPill } from './ui'
import { formatTokens } from './SpendHistory'

export interface AccountCapsView {
  daily_tokens: number | null
  lifetime_injects: number | null
  today_tokens: number
  hub: { daily_tokens: number | null; lifetime_injects: number }
}

/** '' clears the cap; anything else must be a whole number above 0. undefined = not valid. */
export function parseCap(text: string): number | null | undefined {
  const t = text.trim()
  if (!t) return null
  if (!/^\d[\d,]*$/.test(t)) return undefined // no "5M", "1e6" or stray signs: they must not save as something else
  const n = Number(t.replace(/,/g, ''))
  return Number.isSafeInteger(n) && n > 0 ? n : undefined
}

export function capError(e: any): string {
  const body = e?.body
  if (body?.error === 're_auth_required') return 'Sign in again to raise or remove a cap.'
  if (body?.error === 'above_hub_cap') {
    const field = body.field === 'daily_tokens' ? 'Tokens per day: ' : body.field === 'lifetime_injects' ? 'Automated turns per task: ' : ''
    return `${field}${field ? 'the' : 'The'} most you can set is ${Number(body.max).toLocaleString()}.`
  }
  return e?.message || 'Save failed'
}

const INPUT =
  'w-full px-3 py-2 min-h-[44px] sm:min-h-[36px] bg-[var(--bg-tertiary)] rounded-lg text-base sm:text-sm text-[var(--text-primary)] font-mono focus:outline-none focus:ring-2 focus:ring-blue-500/50'

export function AccountCapsCard({ token }: { token: string }) {
  const [view, setView] = useState<AccountCapsView | null>(null)
  const [tokens, setTokens] = useState('')
  const [injects, setInjects] = useState('')
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const show = useCallback((v: AccountCapsView) => {
    setView(v)
    setTokens(v.daily_tokens == null ? '' : String(v.daily_tokens))
    setInjects(v.lifetime_injects == null ? '' : String(v.lifetime_injects))
  }, [])

  useEffect(() => {
    let cancelled = false
    hubFetch<AccountCapsView>(token, '/api/automation/caps')
      .then((v) => { if (!cancelled) show(v) })
      .catch((e) => { if (!cancelled) setError(`Couldn't load your caps: ${e?.message ?? 'request failed'}`) })
    return () => { cancelled = true }
  }, [token, show])

  const save = async () => {
    if (!view) return
    const daily_tokens = parseCap(tokens)
    const lifetime_injects = parseCap(injects)
    setSaved(false)
    if (daily_tokens === undefined || lifetime_injects === undefined) {
      setError('Enter a whole number above 0, or leave it empty.')
      return
    }
    if (daily_tokens === view.daily_tokens && lifetime_injects === view.lifetime_injects) {
      setError(null)
      return
    }
    try {
      const next = await hubFetch<AccountCapsView>(token, '/api/automation/caps', { method: 'PUT', json: { daily_tokens, lifetime_injects } })
      // Keep what the user has typed since: only a field still holding what was sent takes the saved value.
      setView(next)
      setTokens((now) => (now === tokens ? (next.daily_tokens == null ? '' : String(next.daily_tokens)) : now))
      setInjects((now) => (now === injects ? (next.lifetime_injects == null ? '' : String(next.lifetime_injects)) : now))
      setError(null)
      setSaved(true)
    } catch (e) {
      setError(capError(e))
    }
  }

  return (
    <Card className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-[var(--text-primary)]">Your automation caps</h3>
        {saved && <StatusPill status="success" size="sm" label="Saved" />}
      </div>
      <p className="text-xs text-[var(--text-muted)]">
        When a cap is reached, new automated work is refused. Running sessions and your own typing carry on.
      </p>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 md:gap-6">
        <Field
          label="Tokens per day"
          helper={view ? `${formatTokens(view.today_tokens)} used today. ${view.hub.daily_tokens ? `Hub limit ${formatTokens(view.hub.daily_tokens)}.` : 'The hub sets no limit.'}` : ' '}
        >
          <input type="text" inputMode="numeric" placeholder="No cap" aria-label="Tokens per day" className={INPUT}
            value={tokens} disabled={!view} onChange={(e) => setTokens(e.target.value)} onBlur={() => void save()} />
        </Field>
        <Field
          label="Automated turns per task"
          helper={view ? `Counted over the task's lifetime. Hub limit ${view.hub.lifetime_injects.toLocaleString()}.` : ' '}
        >
          <input type="text" inputMode="numeric" placeholder="No cap" aria-label="Automated turns per task" className={INPUT}
            value={injects} disabled={!view} onChange={(e) => setInjects(e.target.value)} onBlur={() => void save()} />
        </Field>
      </div>
      {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
    </Card>
  )
}
