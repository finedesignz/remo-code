#!/usr/bin/env node
// PreToolUse on Agent|Task: check the spawn's model against the model-routing table
// (sys:operating-rules rule 8-ROUTING / 8a). Warns only; never denies (rule 12d).
import { readInput, warn, log } from './lib.mjs';
const inp = readInput();
if (!inp.tool_input) process.exit(0); // not an Agent spawn payload: stay silent
const ti = inp.tool_input;
const model = String(ti.model || '').toLowerCase();
const text = `${ti.description || ''} ${ti.prompt || ''}`;
const issues = [];
const escalation = /FABLE-ESCALATION-7C-LOOP/.test(text);
const reviewish = /\b(qc|quality check|verif\w*|review\w*|panel|lens|audit\w*|debug\w*|research\w*|evaluat\w*|refute)\b/i.test(text);
const planish = /\b(plan(ning)?|roadmap|orchestrat\w*|architect\w*|design)\b/i.test(text);
if (!model) issues.push('no `model` set on this spawn (rule 8a: always set it; omitting inherits the parent model).');
if (model.includes('fable')) issues.push('Fable is not a valid seat (2026-12-16); use the model-routing table (rule 8-ROUTING).');
if (model.includes('opus') && reviewish && !escalation && !planish)
  issues.push('Opus on a QC/verification/review/research spawn; rule 8a says Sonnet for those (Opus = orchestrator, planning, 7c-LOOP seat).');
if (model.includes('haiku') && !/\b(write|writing|draft|copy|content|blog|post|email|caption)\b/i.test(text))
  issues.push('Haiku outside content writing; rule 8a allows Haiku for content writing only.');
log('model-role.jsonl', { ts: new Date().toISOString(), session: inp.session_id, model: model || null, issues: issues.length });
if (issues.length) warn('PreToolUse', `model-role guard: ${issues.join(' ')}`);
process.exit(0);
