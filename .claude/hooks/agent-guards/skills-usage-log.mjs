#!/usr/bin/env node
// PreToolUse on the MCP Factory skills tool: log get/find/asset/bootstrap calls (JSONL) to measure
// which skills are used and which should fire but don't. Never prints, never blocks.
import { readInput, log } from './lib.mjs';
const inp = readInput();
const ti = inp.tool_input || {};
const a = ti.args || {};
log('skills-usage.jsonl', { ts: new Date().toISOString(), session: inp.session_id, cwd: inp.cwd, tool: inp.tool_name, action: ti.action || null, skill: a.skill || a.name || null, query: a.query || null });
process.exit(0);
