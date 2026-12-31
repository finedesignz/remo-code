#!/usr/bin/env node
// Stop: nudge once per turn when the final message claims "done" with no verification evidence,
// or claims something does not exist / cannot be done with no search ledger (operating rule 1e).
// Warn-only: uses additionalContext, and stays silent when stop_hook_active is true (no loops).
import { readInput, warn, log } from './lib.mjs';
const inp = readInput();
if (inp.stop_hook_active) process.exit(0);
const msg = String(inp.last_assistant_message || '');
if (!msg) process.exit(0);
const notes = [];
const claimsDone = /\b(done|completed?|shipped|merged|deployed|fixed|finished|all set|ready)\b/i.test(msg);
const evidence = /(exit code|exit 0|\bpass(ed)?\b|\bPASS\b|verified|green|curl|screenshot|sha256|read back|smoke|tests? (pass|green)|\bCI\b|health)/i.test(msg);
if (claimsDone && !evidence)
  notes.push('the message says the work is done but shows no verification evidence (command + result, test/CI result, live check). Verify, or say what was not verified.');
const absence = /(does ?n['o]t exist|doesn['’]t exist|not supported|unsupported|no (linux|windows|mac|arm|x86)[\w-]* (build|binary|release)|is ?n['o]t connected|isn['’]t connected|not connected|can(no|['’])t (do|be|reach|access|connect)|no such (tool|option|api|endpoint|flag)|not available|isn['’]t available|still broken)/i.test(msg);
const ledger = /(searched|search ledger|queries?:|scopes?:|not found in|checked:|list\/describe|describe[d]? the (live )?tool)/i.test(msg);
if (absence && !ledger)
  notes.push('the message claims something does not exist, is not supported or cannot be done, with no search ledger. Rule 1e: list the queries and scopes (GitHub-wide, registries, web, vendor docs, MCP Factory; live list/describe for a tool) or say "not found in <scopes>".');
log('stop-nudge.jsonl', { ts: new Date().toISOString(), session: inp.session_id, done_no_evidence: notes.length > 0 && claimsDone && !evidence, absence_no_ledger: absence && !ledger });
if (notes.length) warn('Stop', `stop check: ${notes.join(' Also: ')}`);
process.exit(0);
