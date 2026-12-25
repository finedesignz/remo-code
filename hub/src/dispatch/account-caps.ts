// GOV-05: an account's own daily token cap. It refuses NEW automated work only: it is read by the
// gate that rides every machine dispatch list and by the scheduler's pre-gates, never on a human
// surface, and it never stops a session or a turn already running. Fails closed on a read error.
import { getAccountCaps } from '../db/account-caps-dal'
import { getTodayTokenTotal } from '../db/token-usage-dal'

export async function accountTokenCapCheck(userId: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  try {
    const caps = await getAccountCaps(userId)
    if (caps.daily_tokens == null) return { ok: true }
    const tokens = await getTodayTokenTotal(userId, caps.timezone)
    if (tokens >= caps.daily_tokens) return { ok: false, reason: `over_account_token_cap:${tokens}>=${caps.daily_tokens}` }
    return { ok: true }
  } catch (err: any) {
    console.error(`[account-caps] read failed (fail closed): ${err?.message ?? err}`)
    return { ok: false, reason: 'account_cap_error' }
  }
}
