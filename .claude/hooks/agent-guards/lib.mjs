// Shared helpers for the agent-guards hooks. Warn-only by design (operating rule 12d: a guard never hard-denies).
import { readFileSync, mkdirSync, appendFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

export function readInput() {
  try {
    const v = JSON.parse(readFileSync(0, 'utf8') || '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch { return {}; }
}
export function stateDir() {
  const d = process.env.AGENT_GUARDS_STATE || join(homedir(), '.claude', 'state', 'agent-guards');
  mkdirSync(d, { recursive: true });
  return d;
}
export function warn(event, text) {
  // additionalContext reaches Claude without blocking (PreToolUse / PostToolUse / Stop).
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: `WARNING (not blocked): ${text}` } }));
}
export function log(name, obj) {
  try { appendFileSync(join(stateDir(), name), JSON.stringify(obj) + '\n'); } catch { /* never fail the tool call */ }
}
export function readJson(p, dflt) { try { return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : dflt; } catch { return dflt; } }
export function writeJson(p, v) { try { writeFileSync(p, JSON.stringify(v)); } catch { /* ignore */ } }
