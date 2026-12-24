/**
 * Telegram `/halt`: stop automation for the sender's own account (Milestone GOV).
 *
 * Engages the user scope of the automation kill switch, the same row the API and the web
 * control write. It is an emergency stop, so one command does it and nothing asks first.
 *
 * There is deliberately NO resume here. A release needs a sign-in from the last 15 minutes
 * (requireRecentAuth) and a Telegram message carries no such proof, so anyone holding the
 * phone could otherwise undo a stop. Global scope stays with the admin-only routes.
 */
import { engageKillSwitch, isAutomationHalted } from '../dispatch/automation-controls.ts'
import type { TelegramUserRow } from '../db/dal.ts'

const RESUME_HINT = 'To resume: web app, Settings > Usage > Automation. Telegram can only stop it.'

export type HaltOutcome = 'cmd_halt_ok' | 'cmd_halt_already' | 'cmd_halt_failed'

export async function handleHalt(opts: {
  user: TelegramUserRow
  /** `/halt now`: also interrupt automated turns that are already running. */
  now?: boolean
  engageImpl?: typeof engageKillSwitch
}): Promise<{ reply: string; outcome: HaltOutcome }> {
  const engage = opts.engageImpl ?? engageKillSwitch
  const userId = opts.user.id
  let alreadyEngaged: boolean
  try {
    ;({ alreadyEngaged } = await engage({
      scope: 'user',
      userId,
      reason: 'Telegram /halt',
      engagedBy: userId,
    }))
  } catch (err: any) {
    console.error(`[telegram-halt] engage failed user=${userId}: ${err?.message ?? err}`)
    return {
      reply: '⚠ Automation was NOT stopped: the hub could not save the change. Send /halt again.',
      outcome: 'cmd_halt_failed',
    }
  }
  console.log(`[telegram-halt] audit actor=${userId} action=kill_switch_engage target=user already=${alreadyEngaged}`)
  const running = opts.now
    ? await stopRunning(userId)
    : 'Turns already running keep going, including any merge or deploy they lead to. /halt now stops those too.'
  if (alreadyEngaged) {
    return {
      reply: ['⛔ Automation was already stopped for your account.', running, RESUME_HINT].join('\n'),
      outcome: 'cmd_halt_already',
    }
  }
  await announce(userId)
  return {
    reply: [
      '⛔ Automation is stopped for your account. No new automated turns will start.',
      running,
      'Messages you send still work.',
      RESUME_HINT,
    ].join('\n'),
    outcome: 'cmd_halt_ok',
  }
}

/** Interrupt the account's running automated turns and say exactly how that went. */
async function stopRunning(userId: string): Promise<string> {
  try {
    const { stopRunningAutomation } = await import('../dispatch/stop-running.ts')
    const { stopped, failed } = await stopRunningAutomation({ scope: 'user', userId })
    const turns = (n: number) => `${n} running automated turn${n === 1 ? '' : 's'}`
    const lines = [stopped > 0 ? `Stopped ${turns(stopped)}.` : 'No running automated turn was stopped.']
    if (failed > 0) lines.push(`⚠ Could not reach ${turns(failed)}: the session is offline.`)
    return lines.join(' ')
  } catch (err: any) {
    console.error(`[telegram-halt] stop running failed user=${userId}: ${err?.message ?? err}`)
    return '⚠ Running turns were NOT stopped. Send /halt now again.'
  }
}

/** Tell open browsers to re-read the switch. Best-effort: never changes the reply. */
async function announce(userId: string): Promise<void> {
  try {
    const { broadcastToUser } = await import('../ws/registry.ts')
    broadcastToUser(userId, { type: 'automation_switch_changed', scope: 'user' })
  } catch (err: any) {
    console.warn(`[telegram-halt] change broadcast failed: ${err?.message ?? err}`)
  }
}

const HALTED_BY: Record<string, string> = {
  env: 'for everyone, by a server setting',
  global: 'for all accounts',
  user: 'for your account',
  session: 'for your default session',
}

/** The automation line of `/status`. An unreadable switch is reported as unknown, never as running. */
export async function automationStatusLine(
  userId: string,
  sessionId: string | null,
  haltedImpl: typeof isAutomationHalted = isAutomationHalted,
): Promise<string> {
  const h = await haltedImpl({ userId, sessionId: sessionId ?? undefined })
  if (!h.halted) return '🟢 Automation: running'
  const by = HALTED_BY[h.scope]
  return by ? `⛔ Automation: stopped ${by}` : '⚠ Automation: state unknown, so nothing starts on its own'
}
