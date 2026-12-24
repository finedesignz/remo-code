/**
 * Opt-in second half of a kill-switch engage (Milestone GOV): interrupt the automated turns that are
 * already running. Call it AFTER the switch row is written, so nothing it frees can start again.
 *
 * It reaches turns this hub process sent through the dispatch pipeline. It does not reach a turn sent
 * before the last hub restart, a supervisor-side job (TEAB, run_command), or anything a person typed.
 */
import type { KillScope } from './automation-controls.ts'

export interface StopRunningResult {
  /** Automated turns told to stop. */
  stopped: number
  /** Automated turns that could not be told (no live connection to their session). */
  failed: number
}

export const STOP_RUNNING_REASON = 'automation_stopped'

export async function stopRunningAutomation(target: {
  scope: KillScope
  userId: string
  sessionId?: string | null
}): Promise<StopRunningResult> {
  const { cancelMachineTurns } = await import('./pipeline.ts')
  const { getChannel } = await import('../ws/registry.ts')
  const matches = (t: { userId: string; sessionId: string }): boolean => {
    if (target.scope === 'global') return true
    if (t.userId !== target.userId) return false
    return target.scope === 'user' || t.sessionId === target.sessionId
  }
  const out = await cancelMachineTurns(
    matches,
    (sessionId) => {
      const channel = getChannel(sessionId)
      if (!channel) throw new Error('session offline')
      channel.ws.send(JSON.stringify({ type: 'cancel', session_id: sessionId }))
    },
    STOP_RUNNING_REASON,
  )
  console.log(`[stop-running] actor=${target.userId} scope=${target.scope} stopped=${out.stopped} failed=${out.failed}`)
  return out
}
