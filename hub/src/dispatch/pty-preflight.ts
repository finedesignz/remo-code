/**
 * PTYCAP Phase 2 — PTY pre-flight gate (`.planning/phases/PTYCAP-02-pty-preflight-gate/`).
 *
 * Goal (verbatim from `.planning/ROADMAP.md`): "No programmatic turn reaches the
 * PTY without passing the full gate chain."
 *
 * Phase 1 (PR #395) taught the hub to RECORD what an interactive PTY turn spends.
 * This module CHECKS that spend against the daily ceilings before a new turn is
 * submitted to the PTY. Call site: `hub/src/ws/client.ts`'s `term.input` relay,
 * which runs it on every frame that can SUBMIT a prompt (Enter in any encoding —
 * see `classifyPtyInput`), never on plain keystrokes, navigation, interrupt or
 * cancel keys, or attachments.
 *
 * ONE SOURCE OF TRUTH: `ptyPreflightDispatchConfig.gates` is the literal array
 * `hub/test/token-cap-coverage.test.ts` scans AND the array that actually runs
 * (`PTY_AUTOMATION_TURN_GATES` is a reference to it, not a copy), so the
 * coverage scan cannot be satisfied by a decorative literal.
 *   - Automation chain (SC-1): threshold → daily token cap → daily cost cap →
 *     per-session inject-rate ceiling. The automation branch is gated by the
 *     governed-automation flag (governed-pty.ts, default OFF = refuse before any
 *     DB gate) and, when ON, runs: flag, then the KILL-SWITCH governor first
 *     (QC M3), then this spend chain, then the remaining governors from
 *     governed-pty.ts, then ONE atomic lifetime reservation
 *     (PTYCAP Phase 4: lifetime count and trailing-hour rate checked together
 *     under the per-key advisory lock), so an admitted automation turn is always
 *     counted in the durable ledger. The reservation needs a server-supplied
 *     counter key and a PER-TURN token (the Phase 5 producer supplies both);
 *     the constant per-session token below must never be used for a reserve (the
 *     second turn would be an idempotent no-op and count once per session ever).
 *     When the preflight timeout fires and the reserve commits LATER, the turn is
 *     refused, so checkPtyTurnPreflight releases that reservation by turn token
 *     once the loser settles (QC M5). The governors are never members of a chain constant, and the
 *     human chain never runs one and never reserves.
 *   - Human chain: the same spend ceilings MINUS the inject-rate ceiling (SC-3:
 *     a human is never rate-limited like a loop), and exempt from the
 *     programmatic-credit halt inside `dailyCostCapGate` (via the server-set
 *     `humanInteractive` request flag) — never from the cost or token caps.
 *
 * FAIL CLOSED: a thrown gate or a check that does not settle within the
 * preflight timeout (5s) is a rejection, never a pass.
 */
import type { DispatchGate, DispatchRequest } from './pipeline.ts'
import { thresholdGate, dailyTokenCapGate, dailyCostCapGate, sessionInjectRateGate } from './gates.ts'
import { sharedTreeGate } from '../sessions/shared-tree.ts'
import { log } from '../observability/logger'
import { governedAutomationEnabled, activeGovernors, automationBlockedReason } from './governed-pty.ts'
import { reserveInject, releaseInject } from './automation-controls.ts'

export const ptyPreflightDispatchConfig: { gates: DispatchGate[] } = {
  gates: [sharedTreeGate, thresholdGate, dailyTokenCapGate, dailyCostCapGate, sessionInjectRateGate],
}

/** The automation chain — the SAME array object the coverage scan reads. */
export const PTY_AUTOMATION_TURN_GATES: DispatchGate[] = ptyPreflightDispatchConfig.gates

/** The human chain: every spend ceiling, without the two automation-only gates (inject rate, shared tree). */
export const PTY_HUMAN_TURN_GATES: DispatchGate[] = PTY_AUTOMATION_TURN_GATES.filter(
  (g) => g !== sessionInjectRateGate && g !== sharedTreeGate,
)

export type PtyPreflightActor = 'human' | 'automation'

export type PtyPreflightResult = { ok: true } | { ok: false; reason: string }

let timeoutMs = 5_000
/** Test-only — shorten the fail-closed timeout. */
export function _setPtyPreflightTimeoutForTests(ms: number): void { timeoutMs = ms }
export function _resetPtyPreflightTimeoutForTests(): void { timeoutMs = 5_000 }

/**
 * Escape sequences KNOWN not to submit a prompt. Anything else that starts with
 * ESC is treated as a possible submit — e.g. the kitty/CSI-u encoding of Enter
 * (`ESC[13u`, `ESC[57414u`), which the Claude CLI's key parser honours whether
 * or not kitty mode was ever enabled, and which contains no CR/LF byte.
 * Deliberately NOT listed: `ESC O M` (keypad Enter in application mode).
 */
const SAFE_ESCAPES: RegExp[] = [
  /^\x1b\[[A-DHFZIO]/, //           arrows, Home/End, Shift-Tab, focus in/out
  /^\x1b\[1;\d{1,2}[A-DHF]/, //     modified arrows / Home / End
  /^\x1b\[[1-6](?:;\d{1,2})?~/, //  Insert/Delete/Home/End/PgUp/PgDn (+ mods)
  /^\x1b\[20[01]~/, //              bracketed-paste start/end markers
  /^\x1bO[A-DHF]/, //               application-mode arrows / Home / End
]

/** ESC, or an ESC[ / ESC O prefix still waiting for its final byte. */
const INCOMPLETE_ESCAPE = /^\x1b(?:\[[\x30-\x3f]*[\x20-\x2f]*|O)?$/
const COMPLETE_CSI = /^\x1b\[[\x30-\x3f]*[\x20-\x2f]*[\x40-\x7e]/
const COMPLETE_SS3 = /^\x1bO[\s\S]/
/** Longer open sequences are truncated; any completion of one is still unsafe. */
const MAX_TAIL = 64

/**
 * ESC + one of these is not "Alt+printable" — it's a recognized control
 * sequence with submit-adjacent semantics, excluded from the catch-all so it
 * falls through to `submit = true` (fail closed) instead of being classified
 * as harmless Alt+key input: OSC `]`, DCS `P`, SOS `X`, PM `^`, APC `_` (C1
 * "string" controls — open a sequence that can carry arbitrary payload,
 * terminated by BEL/ST, not by anything the CSI/SS3 matchers recognise), and
 * `E` (7-bit NEL — a real "next line" control some parsers treat as a
 * terminator, distinct from an ordinary Alt+E keystroke).
 */
const UNSAFE_ESC_INTRODUCERS = new Set(['\x5d', '\x50', '\x58', '\x5e', '\x5f', 'E']) // ] P X ^ _ E
/**
 * Unicode line/paragraph separators that some line-splitting routines treat
 * as a terminator on their own, with no ESC prefix at all: NEL (U+0085, also
 * the 7-bit form `ESC E`), LINE SEPARATOR (U+2028), PARAGRAPH SEPARATOR
 * (U+2029).
 */
const LINE_TERMINATOR_CODEPOINTS = new Set(['\u0085', ' ', ' '])

export type PtyInputClass = {
  /** The frame can submit a prompt (start model work) — run the preflight. */
  submit: boolean
  /** An escape left OPEN at the end of the frame (lone ESC, `ESC[13`, `ESC O`, …)
   *  that the PTY may complete with the NEXT frame. */
  tail: string
}

/**
 * Classify a base64 `term.input` payload. `pendingTail` is the `tail` of the
 * last frame forwarded to this session's PTY: the CLI buffers an incomplete
 * escape across writes, so `ESC` + `[13u` sent as two frames is one Enter.
 *
 * `submit` is true when the frame (joined with `pendingTail`) contains CR/LF,
 * a Unicode line/paragraph separator (NEL/LS/PS — see `LINE_TERMINATOR_CODEPOINTS`),
 * an escape sequence not on `SAFE_ESCAPES` (including a C1 "string" control
 * introducer or 7-bit NEL — see `UNSAFE_ESC_INTRODUCERS`), a C1 CSI/SS3 code
 * point, or is not valid base64 / UTF-8 (e.g. a raw 0x9b byte) — fail closed.
 * Plain typing, Ctrl-C (0x03), Backspace, Tab, a lone Esc, Esc-Esc,
 * arrows/Home/End/PgUp/PgDn and Alt+printable never submit, so a user over
 * the cap can still type, navigate, interrupt and cancel.
 */
export function classifyPtyInput(bytesB64: string, pendingTail = ''): PtyInputClass {
  let text: string
  try {
    const bin = atob(bytesB64)
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    // FATAL decode: the supervisor writes the RAW bytes to the PTY, so a lone
    // C1 byte (0x9b CSI, 0x8f SS3) must not be laundered into U+FFFD here.
    // Anything that is not valid UTF-8 is a possible submit.
    text = pendingTail + new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return { submit: true, tail: '' }
  }
  let submit = false
  let i = 0
  while (i < text.length) {
    const c = text[i]
    if (
      c === '\r' || c === '\n' || c === '\u009b' || c === '\u008f' ||
      LINE_TERMINATOR_CODEPOINTS.has(c)
    ) { submit = true; i++; continue }
    if (c !== '\x1b') { i++; continue }
    const rest = text.slice(i)
    // An escape still OPEN at the end of the frame: the PTY may complete it
    // with the next frame, so it is carried as the tail and the next frame is
    // judged joined with it. A lone Esc is safe on its own; an open CSI/SS3
    // prefix is not (its completion is unknown).
    if (INCOMPLETE_ESCAPE.test(rest)) {
      if (rest !== '\x1b') submit = true
      return { submit, tail: rest.slice(0, MAX_TAIL) }
    }
    const next = text[i + 1]
    if (next === '\x1b') { i++; continue } // Esc-Esc: the first is a lone Esc
    const safe = SAFE_ESCAPES.map((re) => rest.match(re)).find((m) => m)
    if (safe) { i += safe[0].length; continue }
    // Alt+printable (ESC + a printable char that opens no CSI/SS3 sequence,
    // and isn't itself a control sequence — see UNSAFE_ESC_INTRODUCERS).
    if (
      next !== '[' && next !== 'O' && next >= ' ' && next !== '\x7f' &&
      !UNSAFE_ESC_INTRODUCERS.has(next)
    ) { i += 2; continue }
    submit = true
    const seq = rest.match(COMPLETE_CSI) ?? rest.match(COMPLETE_SS3)
    i += seq ? seq[0].length : 2
  }
  return { submit, tail: '' }
}

/** Convenience: does this frame, on its own, possibly submit a prompt? */
export function isPtySubmit(bytesB64: string): boolean {
  return classifyPtyInput(bytesB64).submit
}

interface PtyPreflightInput {
  userId: string
  sessionId: string
  actor: PtyPreflightActor
  /** Server-supplied by the automation producer (hub/src/orchestrator/); never client-asserted. */
  counterKey?: string
  /** Server-supplied PER-TURN token for the lifetime reservation; never client-asserted. */
  turnToken?: string
}

async function runChain(input: PtyPreflightInput): Promise<PtyPreflightResult> {
  const human = input.actor === 'human'
  // Governed automation (PTYCAP Phase 3): flag FIRST, before any DB-backed gate,
  // so OFF admits nothing to a PTY and costs nothing.
  if (!human && !governedAutomationEnabled()) {
    return { ok: false, reason: automationBlockedReason(input.actor) }
  }
  const req: DispatchRequest = {
    userId: input.userId,
    sessionId: input.sessionId,
    token: !human && input.turnToken ? input.turnToken : `pty-preflight:${input.sessionId}`,
    prompt: '',
    ...(human ? { humanInteractive: true as const } : {}),
    ...(!human && input.counterKey ? { counterKey: input.counterKey } : {}),
  }
  // QC M3: the kill switch is the FIRST thing an automation turn meets after the flag -
  // before threshold / token / cost / rate. A halted turn must be refused with the halt
  // reason, never masked by (or charged to) a spend gate, and an engaged switch must not
  // cost any spend-gate query. The other governors keep their place after the spend gates.
  // Deliberately no try/catch: a throw reaches checkPtyTurnPreflight's catch
  // (pty_preflight_error) and a hang its timeout (pty_preflight_timeout) - both fail closed.
  const governors = human ? [] : activeGovernors()
  if (!human) {
    const kill = governors.find((g) => g.name === 'kill_switch')
    if (kill) {
      const result = await kill.check(req)
      if (!result.ok) return { ok: false, reason: automationBlockedReason(input.actor, result.reason) }
    }
  }
  for (const gate of human ? PTY_HUMAN_TURN_GATES : PTY_AUTOMATION_TURN_GATES) {
    const result = await gate.check(req)
    if (!result.ok) return { ok: false, reason: result.reason }
  }
  if (!human) {
    // The remaining governors run AFTER the spend gates, automation only (the kill
    // governor already ran first, above).
    for (const governor of governors) {
      if (governor.name === 'kill_switch') continue
      const result = await governor.check(req)
      if (!result.ok) return { ok: false, reason: automationBlockedReason(input.actor, result.reason) }
    }
    // The door COUNTS the turn: one atomic reservation (lifetime + trailing-hour
    // rate under the advisory lock) after every governor passed. No try/catch for
    // the same reason: a throw is pty_preflight_error, a hang pty_preflight_timeout.
    if (!input.turnToken) return { ok: false, reason: automationBlockedReason(input.actor, 'pty_turn_token_missing') }
    if (!input.counterKey) return { ok: false, reason: automationBlockedReason(input.actor, 'lifetime_counter_key_missing') }
    const reserved = await reserveInject({
      userId: input.userId,
      sessionId: input.sessionId,
      token: input.turnToken,
      counterKey: input.counterKey,
      actor: input.actor,
      enforceRate: true,
    })
    if (!reserved.ok) return { ok: false, reason: automationBlockedReason(input.actor, reserved.reason) }
  }
  return { ok: true }
}

/**
 * Evaluate the pre-flight chain for one PTY turn. The actor MUST be
 * server-inferred by the caller, never client-asserted. First blocking gate
 * wins. Never throws: errors and timeouts resolve to a rejection.
 *
 * QC M5: when the timeout wins the race, the chain is still running and the atomic
 * reservation may COMMIT afterwards - a turn that was refused but still consumed a
 * lifetime slot (and its rate slot) for good. The race loser is therefore observed:
 * if its reservation lands after the refusal, it is released by turn token. The
 * release is idempotent (append-only `released_at` stamp) and never throws.
 */
export async function checkPtyTurnPreflight(input: PtyPreflightInput): Promise<PtyPreflightResult> {
  let timer: ReturnType<typeof setTimeout> | undefined
  let timedOut = false
  const timeout = new Promise<PtyPreflightResult>((resolve) => {
    timer = setTimeout(() => {
      timedOut = true
      resolve({ ok: false, reason: 'pty_preflight_timeout' })
    }, timeoutMs)
  })
  const chain = runChain(input).catch((err): PtyPreflightResult => {
    log.error('pty_preflight.error', {
      session_id: input.sessionId,
      error: err instanceof Error ? err.message : String(err),
    })
    return { ok: false, reason: 'pty_preflight_error' }
  })
  try {
    return await Promise.race([chain, timeout])
  } finally {
    if (timer) clearTimeout(timer)
    if (input.actor !== 'human') {
      // Wait for the loser to SETTLE (a release stamped before a still-in-flight reserve
      // commits would be a no-op), then give the slot back by turn token. Releasing is
      // idempotent, so a chain that never reserved (refused earlier) is harmless.
      void chain.then(async () => {
        if (!timedOut || !input.counterKey || !input.turnToken) return
        await releaseInject({ counterKey: input.counterKey, token: input.turnToken })
        log.warn('pty_preflight.timeout_reserve_released', { session_id: input.sessionId, token: input.turnToken })
      })
    }
  }
}
