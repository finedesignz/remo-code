#!/usr/bin/env node
// PostToolUse (all tools): count tool calls per session and add a checkpoint note every N calls,
// plus a transcript-size note. Replaces the status-line context trigger, which is unproven in cloud.
// Warn-only. N = AGENT_GUARDS_CHECKPOINT_EVERY (default 150); size note at AGENT_GUARDS_TRANSCRIPT_MB (default 4).
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { readInput, warn, stateDir, readJson, writeJson } from './lib.mjs';
const inp = readInput();
const every = Number(process.env.AGENT_GUARDS_CHECKPOINT_EVERY || 150);
const mbLimit = Number(process.env.AGENT_GUARDS_TRANSCRIPT_MB || 4);
const sid = String(inp.session_id || 'unknown').replace(/[^\w-]/g, '').slice(0, 80) || 'unknown';
const p = join(stateDir(), `ctx-${sid}.json`);
const st = readJson(p, { calls: 0, sizeWarned: false });
st.calls += 1;
let mb = 0;
try { if (inp.transcript_path) mb = statSync(inp.transcript_path).size / 1048576; } catch { /* no transcript */ }
const notes = [];
if (every > 0 && st.calls % every === 0)
  notes.push(`${st.calls} tool calls this session.`);
if (mb >= mbLimit && !st.sizeWarned) { notes.push(`transcript is ${mb.toFixed(1)} MB.`); st.sizeWarned = true; }
writeJson(p, st);
if (notes.length) warn('PostToolUse', `context checkpoint: ${notes.join(' ')} If context is past ~40%, write the resume point to .planning/STATE.md, then /compact with a focus hint or continue in a fresh session; use subagents for exploration.`);
process.exit(0);
