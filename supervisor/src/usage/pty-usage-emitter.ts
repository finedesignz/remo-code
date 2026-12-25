/**
 * pty-usage-emitter.ts — PTYCAP Phase 1 (SC-1 / SC-2 / SC-3).
 *
 * Owns the per-session lifecycle of tailing an interactive PTY session's
 * on-disk Claude transcript JSONL and emitting `usage_event` frames tagged
 * `runner_type: 'pty-interactive'` as each assistant record lands — so the
 * hub's usage ledger sees PTY spend WHILE it happens, not only after the
 * session ends (today it never sees PTY spend at all).
 *
 * RECORD/OBSERVE ONLY. This module never blocks, gates, delays, or writes to
 * the PTY. All filesystem access stays supervisor-side — the hub never reads a
 * homedir-derived transcript path (Pitfall 1); the tag crosses the host
 * boundary only via the existing `/ws/agent` `usage_event` frame.
 *
 * Phase 1 is scoped to `cliKind: 'claude'` only (P1-D-E) — a codex-backed PTY
 * session starts no timer, no watcher, and emits nothing (a true no-op; Codex
 * rollout-JSONL usage parity is an unverified fast-follow, see docs/usage-cost.md).
 *
 * WHICH TRANSCRIPT (MSESS-06). Several sessions can share one directory, and so one transcript folder. The CLI's own
 * process registry (`claude-session-registry.ts`) says which conversation each process is in, so each emitter follows
 * ITS process, including across `/clear` and `/resume`. Guessing from newly created files remains only for a CLI too
 * old to write the registry. Either way a transcript is tailed by at most ONE emitter at a time (`claims`): the daily
 * token ceiling sums every session of the user, so a file read twice would be charged twice.
 */
import { existsSync, readdirSync, realpathSync, statSync } from 'fs'
import { basename, dirname, join, resolve } from 'path'
import { tailJsonl, type JsonlTail } from './pty-transcript-tail'
import { resolveSessionDir, realPathContained, claudeProjectsBase, slugForProjectDir } from '../commands/session-read'
import {
  hasClaudeRegistry,
  listOtherConversationIds,
  listClaudeProcesses,
  readClaudeProcess,
  type ClaudeProcessEntry,
} from './claude-session-registry'

/** Locate-poll cadence while waiting for the freshly-spawned CLI's JSONL to appear. */
const LOCATE_POLL_MS = 1000
/** Give up locating the transcript file after this long since spawn — no fallback
 *  to an arbitrary older file; a wrong attribution is worse than a missing one. */
const LOCATE_TIMEOUT_MS = 60_000
/** A candidate file must have mtimeMs >= spawnedAt - this slack to qualify as
 *  "the file this session's CLI just touched" (P1-D-B capture-once locator). */
const LOCATE_MTIME_SLACK_MS = 2000
/** How long to wait for the process the PTY host reported before matching by directory instead: on Windows that pid can
 *  be a `claude.cmd` shim, whose child is the process that registers. */
const PID_MATCH_GRACE_MS = 5000
/** How long a registry-writing host gets to register this CLI before the file fallback. */
const REGISTRY_FALLBACK_MS = 15_000
/** After a conversation switch, keep reading the old transcript this long so its last records still count. */
const RETIRE_TAIL_MS = 2000
/** Bound the dedupe map (keyed by message.id, fallback record uuid) so a very
 *  long-running session can't leak memory. FIFO eviction of the oldest key. */
const SEEN_UUID_CAP = 5000

export interface TranscriptUsageRecord {
  inputTokens: number
  outputTokens: number
  cacheCreationInputTokens: number
  cacheReadInputTokens: number
  model: string | null
}

/**
 * Extract the four token buckets from a Claude transcript JSONL record.
 * Returns null unless `record` is an object with `type === 'assistant'` and an
 * object at `message.usage` — every other shape (tool/user records, malformed
 * lines already caught by the tailer's own parse guard) yields null, never a
 * thrown error (ASVS V5 — a malformed/adversarial record must never crash the
 * tailer or the emitter).
 */
export function extractUsage(record: unknown): TranscriptUsageRecord | null {
  if (!record || typeof record !== 'object') return null
  const r = record as any
  if (r.type !== 'assistant') return null
  const usage = r.message?.usage
  if (!usage || typeof usage !== 'object') return null
  return {
    inputTokens: Number(usage.input_tokens ?? 0),
    outputTokens: Number(usage.output_tokens ?? 0),
    cacheCreationInputTokens: Number(usage.cache_creation_input_tokens ?? 0),
    cacheReadInputTokens: Number(usage.cache_read_input_tokens ?? 0),
    model: typeof r.message?.model === 'string' ? r.message.model : null,
  }
}

/**
 * A pre-spawn snapshot of `.jsonl` basenames in a project's Claude session dir,
 * paired with whether the snapshot itself can be trusted.
 *
 * `reliable: true` means the directory existed and was readable at snapshot
 * time — `names` is a complete, trustworthy list of everything that pre-dated
 * this session's spawn, so anything absent from it is genuinely new.
 *
 * `reliable: false` means the directory was absent or unreadable at snapshot
 * time — `names` is (necessarily) empty, but that emptiness proves NOTHING:
 * it is indistinguishable from "nothing pre-existed" and "we simply couldn't
 * see what was there." Treating an empty-because-unreadable snapshot the same
 * as an empty-because-genuinely-fresh snapshot is exactly the bug this type
 * exists to prevent — a caller must never fall back to "accept any fresh
 * file" when `reliable` is false.
 */
export interface TranscriptSnapshot {
  reliable: boolean
  names: ReadonlySet<string>
}

/** Why `resolveTranscriptPath` declined to pin a file this call. */
export type LocateSkipReason = 'unreliable' | 'ambiguous'

/**
 * Capture-once locator (P1-D-B): find the ONE `.jsonl` in `dir` that THIS
 * session's freshly-spawned CLI touched — the entry that (a) is absent from
 * `snapshot.names` (a genuinely new file, when `snapshot` is supplied) and
 * (b) has `mtimeMs >= sinceMs - LOCATE_MTIME_SLACK_MS`. Unreadable entries —
 * including the directory itself not existing yet — are skipped, never thrown.
 *
 * Fails closed on ambiguity, not just on absence. Two failure modes are
 * both treated as "cannot safely pin," never as "pick something anyway":
 *
 * 1. **Unreliable snapshot** — `snapshot.reliable === false`. The exclusion
 *    set cannot be trusted (see `TranscriptSnapshot`), so no candidate is
 *    ever accepted, however clean the mtime match looks. Callers should
 *    normally intercept this earlier (`PtyUsageEmitter.start` short-circuits
 *    on it) — checked again here so this function alone never mis-attributes
 *    even if called directly with an unreliable snapshot.
 * 2. **Multiple viable candidates** — more than one qualifying (new-enough,
 *    unexcluded) file exists at resolve time. Previously this picked the
 *    lowest-mtime one deterministically; that is exactly the kind of guess
 *    between two candidates that causes mis-attribution when two sessions
 *    spawn into the same project dir close together. Now: refuse, pin
 *    nothing, and let the caller log it loudly. A later poll tick, once
 *    only one candidate remains new-and-unexcluded, can still resolve it.
 *
 * `snapshot` omitted preserves the old mtime-only behavior (no exclusion,
 * still ambiguity-safe) for callers/tests that don't need pre-existing-file
 * exclusion. `sharing` describes the other emitters waiting on the same dir:
 * files they already tail are never candidates, and the remaining ones go out in
 * order, oldest file to the longest-waiting emitter. That can credit a sibling's
 * file to the wrong session of the same user, but never drops or doubles it.
 * `onSkip` is an optional side-channel so callers can log why a
 * tick found nothing to pin, without changing the `string | null` return.
 */
export function resolveTranscriptPath(
  dir: string,
  sinceMs: number,
  snapshot?: TranscriptSnapshot,
  onSkip?: (reason: LocateSkipReason, candidateCount?: number) => void,
  sharing: { isClaimed: (path: string) => boolean; position: number; waiting: number } = {
    isClaimed: () => false,
    position: 0,
    waiting: 1,
  },
): string | null {
  if (snapshot && !snapshot.reliable) {
    onSkip?.('unreliable')
    return null
  }
  let names: string[]
  try {
    names = readdirSync(dir).filter((n) => n.endsWith('.jsonl'))
  } catch {
    return null
  }
  const excludeNames = snapshot?.names
  const threshold = sinceMs - LOCATE_MTIME_SLACK_MS
  const candidates: { path: string; mtime: number }[] = []
  for (const n of names) {
    if (excludeNames?.has(n)) continue // pre-existed the spawn — never a valid candidate
    const full = join(dir, n)
    if (sharing.isClaimed(full)) continue
    let mtime: number
    try {
      const st = statSync(full)
      if (!st.isFile()) continue
      mtime = st.mtimeMs
    } catch {
      continue
    }
    if (mtime < threshold) continue
    candidates.push({ path: full, mtime })
  }
  if (candidates.length === 0) return null
  if (candidates.length > sharing.waiting) {
    onSkip?.('ambiguous', candidates.length)
    return null
  }
  candidates.sort((a, b) => a.mtime - b.mtime)
  return candidates[sharing.position]?.path ?? null
}

/**
 * Snapshot the `.jsonl` basenames already present in `projectDir`'s Claude
 * session dir. The CALLER MUST invoke this BEFORE spawning the CLI process, so
 * the snapshot cannot possibly include the about-to-be-created file for THIS
 * session. Fed back in as `resolveTranscriptPath`'s `snapshot` (via
 * `PtyUsageEmitterOpts.preExistingNames`).
 *
 * Returns `reliable: true` with an EMPTY name set when the session dir simply
 * doesn't exist yet (ENOENT) — this project's very first PTY session, where
 * there is nothing ambiguous to exclude: no directory means no pre-existing
 * transcripts, full stop. This case must stay reliable, or first-session PTY
 * token usage is silently never recorded (undercounting the daily token cap's
 * own inputs — see `start()`'s fail-closed check below).
 *
 * Returns `reliable: false` — never a silently-empty-but-trusted set — only
 * when the directory truly can't be proven to have been fully enumerated: an
 * unresolvable/invalid project dir, or a genuine `readdirSync` failure that
 * ISN'T "the dir doesn't exist" (e.g. a permissions error, or a non-ENOENT
 * race). Those are "we don't know what was there," not "nothing was there."
 */
export function snapshotPreExistingTranscripts(projectDir: string): TranscriptSnapshot {
  const dirResult = resolveSessionDir(projectDir)
  if (!dirResult.ok) return { reliable: false, names: new Set() }
  try {
    return { reliable: true, names: new Set(readdirSync(dirResult.dir).filter((n) => n.endsWith('.jsonl'))) }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code
    if (code === 'ENOENT') return { reliable: true, names: new Set() }
    return { reliable: false, names: new Set() }
  }
}

export interface PtyUsageEventFrame {
  type: 'usage_event'
  session_id: string
  model: string | null
  input_tokens: number
  output_tokens: number
  cache_creation_input_tokens: number
  cache_read_input_tokens: number
  cost_usd: number
  cost_source: 'estimated'
  ts: string
  runner_type: 'pty-interactive'
}

export interface PtyUsageEmitterOpts {
  sessionId: string
  projectDir: string
  cliKind: 'claude' | 'codex'
  emit: (frame: PtyUsageEventFrame) => void
  onLog?: (level: 'info' | 'warn', msg: string) => void
  /** Test seam — defaults to Date.now. */
  now?: () => number
  /** Test seam — defaults to claudeProjectsBase. */
  projectsBase?: () => string
  /** Pre-spawn snapshot from `snapshotPreExistingTranscripts()` — see that
   *  function's doc. Omitted falls back to mtime-only qualification (no
   *  exclusion, but still ambiguity-safe). A snapshot with `reliable: false`
   *  (a genuine read failure — NOT a first-session absent dir, which is
   *  `reliable: true` with an empty set) rules out locating by new file; only
   *  the CLI's process registry can then identify this session's transcript. */
  preExistingNames?: TranscriptSnapshot
  /** The CLI process the PTY host spawned, once it has reported one. */
  cliPid?: () => number | undefined
  /** Test seam — defaults to `sessions/` beside the projects base. */
  registryDir?: string
}

/** One key per directory, however it is spelled. */
function dirKey(dir: string): string {
  let real = resolve(dir)
  try {
    real = realpathSync(real)
  } catch {
    /* not on this disk (tests) or gone: compare the lexical path */
  }
  return process.platform === 'win32' ? real.toLowerCase() : real
}

/** Transcript path -> the emitter tailing it. */
const claims = new Map<string, PtyUsageEmitter>()
/** CLI pid -> the emitter following it. */
const followedPids = new Map<number, PtyUsageEmitter>()
/** Emitters that do not know their transcript yet, longest-waiting first. */
const waiting = new Set<PtyUsageEmitter>()

interface OpenTail {
  path: string
  tail: JsonlTail
}

/**
 * Per-PTY-session lifecycle owner. Constructed and torn down alongside the
 * interactive PTY runner in `session-bridge.ts` `ensurePtyRunner()` (P1-D-A —
 * NOT `claude-pty-bridge.ts`, which is a pure raw-byte relay with no hub socket
 * and no RunnerEvent/agent-protocol imports).
 */
export class PtyUsageEmitter {
  private timer: ReturnType<typeof setInterval> | null = null
  private current: OpenTail | null = null
  private retiring = new Map<OpenTail, ReturnType<typeof setTimeout>>()
  private stopped = false
  private opts!: PtyUsageEmitterOpts
  private dir = ''
  private key = ''
  private registryDir = ''
  private startedAt = 0
  /** The process being followed, once identified. */
  private pid: number | null = null
  /** The conversation that process is in, and from when its records are this session's to count. */
  private conversation: { id: string; since: number; refused?: boolean } | null = null
  private locateRefused = false
  private logged = new Set<string>()
  /** Insertion-ordered dedupe map: key (message.id, fallback uuid) -> the
   *  per-bucket maxima already counted for that assistant message. */
  private seen = new Map<string, { input: number; output: number; cacheCreation: number; cacheRead: number }>()
  private skippedLines = 0

  start(opts: PtyUsageEmitterOpts): void {
    if (opts.cliKind !== 'claude') {
      opts.onLog?.('info', `pty-usage: accounting is claude-only for this phase — no-op for cliKind=${opts.cliKind}`)
      return
    }
    const dirResult = resolveSessionDir(opts.projectDir)
    if (!dirResult.ok) {
      opts.onLog?.('warn', `pty-usage: cannot resolve session dir (${dirResult.error})`)
      return
    }
    this.opts = opts
    this.dir = dirResult.dir
    this.key = dirKey(opts.projectDir)
    this.registryDir = opts.registryDir ?? join(dirname((opts.projectsBase ?? claudeProjectsBase)()), 'sessions')
    this.startedAt = this.now()
    waiting.add(this)
    this.timer = setInterval(() => this.poll(), LOCATE_POLL_MS)
    this.poll() // don't make the common case wait a full poll interval
  }

  private now(): number {
    return (this.opts.now ?? Date.now)()
  }

  /** The poll runs every second for the life of the session: say each thing once. */
  private logOnce(level: 'info' | 'warn', key: string, msg: string): void {
    if (this.logged.has(key)) return
    this.logged.add(key)
    this.opts.onLog?.(level, `pty-usage: ${msg}`)
  }

  private poll(): void {
    if (this.stopped) return
    const entry = this.pid !== null ? readClaudeProcess(this.registryDir, this.pid) : this.identifyProcess()
    if (entry) this.follow(entry)
    // A file pinned this way is given up as soon as this session's own process registers.
    else if (this.pid === null && !this.current && !this.locateRefused) this.locateByNewFile()
  }

  /** Find this session's own CLI among the registered processes. */
  private identifyProcess(): ClaudeProcessEntry | null {
    const spawned = this.opts.cliPid?.()
    const own = spawned !== undefined ? readClaudeProcess(this.registryDir, spawned) : null
    if (own) return this.adopt(own)
    if (this.now() < this.startedAt + PID_MATCH_GRACE_MS) return null

    // Siblings whose process is known by pid take care of themselves; the rest are matched in start order.
    const siblings = [...waiting].filter((w) => w.key === this.key)
    const byPid = new Set<number>()
    const unmatched = siblings.filter((w) => {
      const pid = w.opts.cliPid?.()
      if (pid === undefined || !readClaudeProcess(this.registryDir, pid)) return true
      byPid.add(pid)
      return false
    })
    const since = Math.min(...unmatched.map((w) => w.startedAt)) - LOCATE_MTIME_SLACK_MS
    const candidates = listClaudeProcesses(this.registryDir).filter(
      (e) => e.startedAt >= since && !byPid.has(e.pid) && !followedPids.has(e.pid) && dirKey(e.cwd) === this.key,
    )
    if (candidates.length > unmatched.length) {
      this.logOnce('warn', 'ambiguous-process', `${candidates.length} new Claude processes in this directory for ${unmatched.length} session(s) here; not guessing between them`)
      return null
    }
    const found = candidates[unmatched.indexOf(this)]
    return found ? this.adopt(found) : null
  }

  private adopt(entry: ClaudeProcessEntry): ClaudeProcessEntry {
    this.pid = entry.pid
    followedPids.set(entry.pid, this)
    waiting.delete(this)
    return entry
  }

  /** Tail the conversation `entry` is in, moving on when the process does (`/clear`, `/resume`). */
  private follow(entry: ClaudeProcessEntry): void {
    if (this.conversation?.id !== entry.sessionId) {
      // A conversation joined later can carry history that was counted when it was written.
      const since = this.conversation ? (entry.sessionSince ?? this.now() - LOCATE_POLL_MS) : this.startedAt
      this.conversation = { id: entry.sessionId, since }
      this.retireCurrent()
    }
    if (this.current || this.conversation.refused) return
    // The CLI names the folder after the RESOLVED cwd, which differs from projectDir's when a symlink is involved.
    const path = [this.dir, join(dirname(this.dir), slugForProjectDir(entry.cwd))]
      .map((d) => join(d, `${entry.sessionId}.jsonl`))
      .find((p) => existsSync(p))
    if (!path) return // no prompt sent yet
    const holder = claims.get(path)
    if (holder && holder !== this) {
      // Two terminals in one conversation: the other one counts it. Take over from here if it leaves.
      this.conversation.since = this.now()
      this.logOnce('info', `shared:${path}`, 'another session is already counting this conversation')
      return
    }
    if (!this.pinAndTail(path, this.conversation.since)) this.conversation.refused = true
  }

  /**
   * For a CLI whose process we cannot identify (too old to register, or an entry we do not
   * understand): pin the one transcript created since the spawn. Never silently count nothing.
   */
  private locateByNewFile(): void {
    const registered = hasClaudeRegistry(this.registryDir)
    if (registered) {
      if (this.now() < this.startedAt + REGISTRY_FALLBACK_MS) return
      this.logOnce('warn', 'unregistered', "no usable process registry entry for this session's CLI; looking for its transcript by new file")
    }
    // Fail closed on an unreliable pre-spawn snapshot (round-2 QC fix): with no
    // trustworthy way to tell a genuinely-new transcript from a pre-existing
    // sibling's, record nothing rather than mis-pin someone else's spend.
    if (this.opts.preExistingNames && !this.opts.preExistingNames.reliable) {
      this.logOnce(
        'warn',
        'unreliable',
        'pre-spawn transcript snapshot unreliable (session dir unreadable at snapshot time) — refusing to locate a transcript by file for this session',
      )
      return
    }
    const now = this.now()
    if (now >= this.startedAt + LOCATE_TIMEOUT_MS) {
      this.logOnce('warn', 'timeout', `gave up locating transcript file after ${LOCATE_TIMEOUT_MS}ms`)
      return
    }
    const siblings = [...waiting].filter((w) => w.dir === this.dir && now < w.startedAt + LOCATE_TIMEOUT_MS)
    const others = registered ? listOtherConversationIds(this.registryDir, this.opts.cliPid?.()) : new Set<string>()
    const found = resolveTranscriptPath(
      this.dir,
      this.startedAt,
      this.opts.preExistingNames,
      (reason, count) => {
        if (reason !== 'ambiguous') return
        this.logOnce(
          'warn',
          'ambiguous-file',
          `${count} viable new transcript candidates at once — refusing to guess between them; will keep watching in case it resolves`,
        )
      },
      { isClaimed: (p) => claims.has(p) || others.has(basename(p, '.jsonl')), position: siblings.indexOf(this), waiting: siblings.length },
    )
    if (!found) return
    if (siblings.length > 1) {
      this.logOnce('warn', 'shared-dir', 'this Claude CLI does not register its process; tokens are counted once but may be credited to another session in this directory')
    }
    if (!this.pinAndTail(found, this.startedAt)) this.locateRefused = true
    waiting.delete(this)
  }

  /** Let the previous transcript's last records land, then release it. */
  private retireCurrent(): void {
    const old = this.current
    if (!old) return
    this.current = null
    this.retiring.set(old, setTimeout(() => this.closeTail(old), RETIRE_TAIL_MS))
  }

  private closeTail(t: OpenTail): void {
    const timer = this.retiring.get(t)
    if (timer) clearTimeout(timer)
    this.retiring.delete(t)
    try {
      t.tail.close()
    } catch {
      /* ignore */
    }
    if (claims.get(t.path) === this) claims.delete(t.path)
  }

  /**
   * Claim `pinnedPath` and tail it, counting records written from `since` on.
   * Returns false when the path is refused.
   *
   * QC INFO (judged, not fixed): `realPathContained` runs once, here, before
   * `tailJsonl` starts its own repeated `open()`s on the SAME path string. A
   * classic TOCTOU would let an attacker swap a path component for a symlink
   * between this check and a later reopen. Not re-validated on reopen because
   * the threat model doesn't support it: both this check and every later
   * `tailJsonl` read happen supervisor-side, against the LOCAL filesystem, on
   * the SAME host as the process running this code — never hub-reachable, no
   * network boundary crosses it (see the file header). An attacker able to
   * plant a symlink inside this user's own `~/.claude/projects` between poll
   * ticks already has local write access to that user's home directory, which
   * is strictly more powerful than anything this check could deny them (they
   * could read the target file directly, no symlink needed). Re-validating on
   * every reopen would buy no real containment here — only ceremony. If this
   * module is ever exposed to a less-trusted actor (e.g. a shared-account
   * host), revisit and re-check `realPathContained` on each reopen.
   */
  private pinAndTail(pinnedPath: string, since: number): boolean {
    const opts = this.opts
    if (!realPathContained(pinnedPath, (opts.projectsBase ?? claudeProjectsBase)())) {
      opts.onLog?.('warn', 'pty-usage: path_escape — pinned transcript path escapes projects base')
      return false
    }
    // Back in a conversation left moments ago: `seen` keeps the overlap from counting twice.
    for (const t of [...this.retiring.keys()]) if (t.path === pinnedPath) this.closeTail(t)

    const onRecord = (record: unknown) => {
      try {
        const usage = extractUsage(record)
        if (!usage) return
        // History of a resumed conversation, already counted when it was written. An unstamped record is counted.
        if (Date.parse((record as any).timestamp) < since) return
        if (
          usage.inputTokens === 0 &&
          usage.outputTokens === 0 &&
          usage.cacheCreationInputTokens === 0 &&
          usage.cacheReadInputTokens === 0
        ) {
          return // no noise rows
        }
        // The CLI writes several `assistant` records per assistant message; they
        // share one `message.id` and carry CUMULATIVE usage. Dedupe on
        // message.id (fallback: the record uuid), keep per-bucket maxima and
        // emit only the positive per-bucket delta (G-1 / D-15). A key-less
        // record (neither id nor uuid) emits its full usage, as before.
        const rawId = (record as any)?.message?.id
        const msgId = typeof rawId === 'string' ? rawId.trim() : ''
        const rawUuid = (record as any)?.uuid
        const key = msgId !== '' ? msgId : typeof rawUuid === 'string' && rawUuid !== '' ? rawUuid : null
        let delta = {
          input: usage.inputTokens,
          output: usage.outputTokens,
          cacheCreation: usage.cacheCreationInputTokens,
          cacheRead: usage.cacheReadInputTokens,
        }
        if (key !== null) {
          const prev = this.seen.get(key) ?? { input: 0, output: 0, cacheCreation: 0, cacheRead: 0 }
          const cur = delta
          delta = {
            input: Math.max(0, cur.input - prev.input),
            output: Math.max(0, cur.output - prev.output),
            cacheCreation: Math.max(0, cur.cacheCreation - prev.cacheCreation),
            cacheRead: Math.max(0, cur.cacheRead - prev.cacheRead),
          }
          const isNew = !this.seen.has(key)
          this.seen.set(key, {
            input: Math.max(prev.input, cur.input),
            output: Math.max(prev.output, cur.output),
            cacheCreation: Math.max(prev.cacheCreation, cur.cacheCreation),
            cacheRead: Math.max(prev.cacheRead, cur.cacheRead),
          })
          if (isNew && this.seen.size > SEEN_UUID_CAP) {
            const oldest = this.seen.keys().next().value
            if (oldest !== undefined) this.seen.delete(oldest)
          }
          if (delta.input === 0 && delta.output === 0 && delta.cacheCreation === 0 && delta.cacheRead === 0) return
        }
        opts.emit({
          type: 'usage_event',
          session_id: opts.sessionId,
          model: usage.model,
          input_tokens: delta.input,
          output_tokens: delta.output,
          cache_creation_input_tokens: delta.cacheCreation,
          cache_read_input_tokens: delta.cacheRead,
          cost_usd: 0,
          cost_source: 'estimated',
          ts: new Date().toISOString(),
          runner_type: 'pty-interactive',
        })
      } catch {
        // A malformed/adversarial record must never crash the tailer (ASVS V5) —
        // spend visibility staying dark is worse than skipping one bad record.
      }
    }

    claims.set(pinnedPath, this)
    const tail = tailJsonl(pinnedPath, onRecord, {
      // From the top, because the first turn is usually on disk before the 1s
      // poll finds the file; tailing from EOF would drop it from the ledger and
      // the daily cap. `since` keeps out older history, `seen` any replay.
      fromStart: true,
      onParseError: () => {
        this.skippedLines++
      },
    })
    this.current = { path: pinnedPath, tail }
    return true
  }

  /** Idempotent; safe to call any number of times, including before `start()`. */
  stop(): void {
    if (this.stopped) return
    this.stopped = true
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    waiting.delete(this)
    if (this.pid !== null && followedPids.get(this.pid) === this) followedPids.delete(this.pid)
    for (const t of [this.current, ...this.retiring.keys()]) if (t) this.closeTail(t)
    this.current = null
  }
}
