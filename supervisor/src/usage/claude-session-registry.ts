/**
 * claude-session-registry.ts - MSESS-06: which conversation is a running `claude` process in?
 *
 * Every interactive Claude CLI keeps `<config dir>/sessions/<pid>.json` for as long as it runs, naming its current
 * conversation: `{ pid, sessionId, cwd, startedAt, kind, entrypoint, sessionSince? }`. It is written at startup, before
 * the first prompt creates a transcript, and rewritten when `/clear` or `/resume` moves the process to another
 * conversation (checked against 2.1.358). It is therefore the only on-disk record that tells two sessions in ONE
 * directory apart: their transcripts sit side by side with nothing in the folder saying which process wrote which.
 *
 * READ-ONLY, supervisor-local, and never sent to the hub. The format is the CLI's own and undocumented, so every field
 * is validated and anything unexpected reads as "no entry".
 */
import { readFileSync, readdirSync } from 'fs'
import { join } from 'path'
import { isSessionHandle } from '../session-handle'

export interface ClaudeProcessEntry {
  pid: number
  /** The conversation the process is in NOW; its transcript is `<sessionId>.jsonl`. */
  sessionId: string
  cwd: string
  startedAt: number
  /** When the process moved to `sessionId`; absent until its first `/clear` or `/resume`. */
  sessionSince?: number
}

function parseEntry(raw: string, pid: number): ClaudeProcessEntry | null {
  let r: any
  try {
    r = JSON.parse(raw)
  } catch {
    return null // caught mid-write; the next poll reads it whole
  }
  if (!r || r.pid !== pid || typeof r.cwd !== 'string' || !Number.isFinite(r.startedAt)) return null
  // `sessionId` becomes a file name.
  if (!isSessionHandle(r.sessionId)) return null
  // A headless run in the same directory registers too, and reports its own usage over stream-json.
  if (r.kind !== undefined && r.kind !== 'interactive') return null
  if (r.entrypoint !== undefined && r.entrypoint !== 'cli') return null
  return {
    pid,
    sessionId: r.sessionId,
    cwd: r.cwd,
    startedAt: r.startedAt,
    ...(Number.isFinite(r.sessionSince) ? { sessionSince: r.sessionSince } : {}),
  }
}

/** The entry of one process, or null when it has none (not started, exited, or an older CLI). */
export function readClaudeProcess(registryDir: string, pid: number): ClaudeProcessEntry | null {
  try {
    return parseEntry(readFileSync(join(registryDir, `${pid}.json`), 'utf8'), pid)
  } catch {
    return null
  }
}

/** Every interactive CLI registered on this host, oldest first. */
export function listClaudeProcesses(registryDir: string): ClaudeProcessEntry[] {
  let names: string[]
  try {
    names = readdirSync(registryDir)
  } catch {
    return []
  }
  return names
    .map((n) => /^(\d+)\.json$/.exec(n))
    .map((m) => (m ? readClaudeProcess(registryDir, Number(m[1])) : null))
    .filter((e): e is ClaudeProcessEntry => e !== null)
    .sort((a, b) => a.startedAt - b.startedAt)
}

/**
 * The conversations any registered process other than `ownPid` is in, including entries
 * rejected above (headless runs report their own usage). Their transcripts are not ours.
 */
export function listOtherConversationIds(registryDir: string, ownPid?: number): Set<string> {
  const ids = new Set<string>()
  try {
    for (const n of readdirSync(registryDir)) {
      const m = /^(\d+)\.json$/.exec(n)
      if (!m || Number(m[1]) === ownPid) continue
      try {
        const id = JSON.parse(readFileSync(join(registryDir, n), 'utf8'))?.sessionId
        if (typeof id === 'string') ids.add(id)
      } catch {
        /* caught mid-write or unreadable: nothing to exclude */
      }
    }
  } catch {
    /* no registry */
  }
  return ids
}

/** True when some CLI on this host writes the registry, so a missing entry means "not yet" rather than "never". */
export function hasClaudeRegistry(registryDir: string): boolean {
  try {
    return readdirSync(registryDir).some((n) => /^\d+\.json$/.test(n))
  } catch {
    return false
  }
}
