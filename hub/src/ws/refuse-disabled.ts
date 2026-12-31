import type { ServerWebSocket } from 'bun'
import { isAccountDisabled } from '../db/accounts-dal'

/**
 * Closes a socket whose account is disabled, or whose account cannot be checked: it is already registered, so
 * an unanswered check must not leave it open. Call after registering, so a disable either sees the socket or is
 * seen here. True when the caller must stop.
 */
export async function closedForDisabledAccount(ws: ServerWebSocket<any>, userId: string): Promise<boolean> {
  try {
    if (!(await isAccountDisabled(userId))) return false
  } catch {
    ws.close(1011, 'account_check_failed')
    return true
  }
  ws.close(4003, 'account_disabled')
  return true
}
