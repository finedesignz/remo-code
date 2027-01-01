/**
 * Hub → supervisor read RPC (milestone ASK, Phase 1).
 *
 * Issues an allowlisted `run_command` on a supervisor and awaits its
 * `run_finished` frame, correlating by a synthetic run id. The supervisor's
 * run-event fan-in (`hub/src/ws/agent.ts`) calls `handleExtRunEvent` alongside the
 * scheduler + TEAB handlers; each ignores run ids it does not own.
 *
 * READ-ONLY by construction: the only commands routed here are
 * `session_transcript_tail` / `session_memory`, both of which the supervisor
 * implements as pure reads of the CLI's own project dir (see
 * supervisor/src/commands/session-read.ts — the path-traversal chokepoint lives
 * THERE, on the host, not here).
 */
import { randomUUID } from 'crypto'
import { getSupervisor } from '../ws/supervisor-registry.ts'

/**
 * Commands this seam may issue. Anything else is refused (fail closed).
 *
 * Milestone WORK adds three NON-read commands (`work_diff_scope` = read, `work_build`
 * and `work_publish` = writes). They ride this same correlated-RPC seam because it is
 * the only hub→supervisor command transport, but they are issued ONLY by
 * hub/src/work/{verify,publish}.ts, never by an /api/ext route and never by an agent.
 * `work_publish` in particular is reachable only after `runHubQc().ok` AND
 * `site.auto_publish` (see hub/src/work/publish.ts).
 */
export const EXT_READ_COMMANDS = [
  'session_transcript_tail',
  'session_memory',
  'work_push_branch',
  'work_diff_scope',
  'work_build',
  'work_publish',
  // CORCH-09: issued ONLY by hub/src/corch/workspace.ts, each after haltBeforeMachineSend.
  'corch.worktree_ensure',
  'corch.worktree_remove',
  'corch.pr_lookup',
  // MSESS-07: issued ONLY by hub/src/sessions/worktree.ts, for a signed-in person.
  'session.worktree_ensure',
  'session.worktree_remove',
] as const
export type ExtReadCommand = (typeof EXT_READ_COMMANDS)[number]

export interface ExtCommandResult {
  exit_code: number
  snippet?: string
  error?: string
}

interface Pending {
  supervisorId: string
  userId: string
  resolve: (r: ExtCommandResult) => void
  timer: ReturnType<typeof setTimeout>
}

const pending = new Map<string, Pending>()

/** Test hook. */
export function _resetExtPending(): void {
  for (const p of pending.values()) clearTimeout(p.timer)
  pending.clear()
}

export const DEFAULT_TIMEOUT_MS = 15_000

/**
 * Run an allowlisted READ command on a supervisor. Never throws: every failure
 * (offline supervisor, unknown command, timeout) comes back as a non-zero
 * `exit_code` + `error`.
 */
export async function runSupervisorReadCommand(
  supervisorId: string,
  userId: string,
  command: ExtReadCommand,
  args: string[],
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<ExtCommandResult> {
  if (!(EXT_READ_COMMANDS as readonly string[]).includes(command)) {
    return { exit_code: 1, error: 'command_not_allowed' }
  }
  const entry = getSupervisor(supervisorId)
  // Ids reach here from stored task payloads: never send to another account's computer.
  if (!entry || (entry.userId && entry.userId !== userId)) return { exit_code: 1, error: 'supervisor_offline' }

  const runId = `extread_${randomUUID()}`
  return await new Promise<ExtCommandResult>((resolve) => {
    const timer = setTimeout(() => {
      pending.delete(runId)
      resolve({ exit_code: 1, error: 'supervisor_timeout' })
    }, timeoutMs)
    pending.set(runId, { supervisorId, userId, resolve, timer })
    try {
      entry.ws.send(JSON.stringify({ type: 'run_command', run_id: runId, command, args }))
    } catch (err: any) {
      clearTimeout(timer)
      pending.delete(runId)
      resolve({ exit_code: 1, error: `supervisor_send_failed: ${err?.message ?? err}` })
    }
  })
}

/**
 * Fan-in from the supervisor run-event branch. Ignores run ids we don't own (the
 * scheduler + TEAB handlers do the same), so calling all three is safe.
 */
export function handleExtRunEvent(supervisorId: string, userId: string, msg: any): void {
  if (msg?.type !== 'run_finished') return
  const p = pending.get(msg.run_id)
  if (!p) return
  if (p.supervisorId !== supervisorId || p.userId !== userId) return
  clearTimeout(p.timer)
  pending.delete(msg.run_id)
  p.resolve({
    exit_code: typeof msg.exit_code === 'number' ? msg.exit_code : 1,
    snippet: msg.snippet,
    error: msg.error,
  })
}

/** Parse a supervisor snippet as JSON. Returns null on any failure. */
export function parseSnippet<T>(res: ExtCommandResult): T | null {
  if (res.exit_code !== 0 || !res.snippet) return null
  try {
    return JSON.parse(res.snippet) as T
  } catch {
    return null
  }
}
