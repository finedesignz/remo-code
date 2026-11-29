import { describe, expect, test, afterEach } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  isCapQcEnabled, capQcDailyRuns, dedupeWindowMs, escalationThrottleMs, windowBucket,
  ENABLED_ENV, DAILY_RUNS_ENV, DEDUPE_WINDOW_ENV, ESCALATION_THROTTLE_ENV,
} from '../src/cap-qc/flags.ts'

const KEYS = [ENABLED_ENV, DAILY_RUNS_ENV, DEDUPE_WINDOW_ENV, ESCALATION_THROTTLE_ENV]
afterEach(() => { for (const k of KEYS) delete process.env[k] })

describe('cap-qc flags', () => {
  test('enabled matrix', () => {
    expect(isCapQcEnabled()).toBe(false)
    for (const v of ['0', 'garbage', '', 'off']) { process.env[ENABLED_ENV] = v; expect(isCapQcEnabled()).toBe(false) }
    for (const v of ['1', 'true', 'yes', 'on', 'TRUE']) { process.env[ENABLED_ENV] = v; expect(isCapQcEnabled()).toBe(true) }
  })
  test('daily runs fails closed', () => {
    expect(capQcDailyRuns()).toBe(3)
    process.env[DAILY_RUNS_ENV] = '5'; expect(capQcDailyRuns()).toBe(5)
    for (const v of ['0', '-1', 'abc', 'Infinity', '2.5']) { process.env[DAILY_RUNS_ENV] = v; expect(capQcDailyRuns()).toBe(0) }
  })
  test('dedupe/throttle invalid => defaults, never 0', () => {
    for (const v of ['0', '-5', 'abc', 'Infinity']) {
      process.env[DEDUPE_WINDOW_ENV] = v; process.env[ESCALATION_THROTTLE_ENV] = v
      expect(dedupeWindowMs()).toBe(86_400_000)
      expect(escalationThrottleMs()).toBe(3_600_000)
    }
    process.env[DEDUPE_WINDOW_ENV] = '1000'; expect(dedupeWindowMs()).toBe(1000)
  })
  test('windowBucket', () => {
    expect(windowBucket(2500, 1000)).toBe('2')
  })
})

describe('cap-qc schema.sql', () => {
  const sql = readFileSync(join(import.meta.dir, '../src/db/schema.sql'), 'utf8')
  const idx = sql.indexOf('-- PTYCAP-09')
  const tail = sql.slice(idx)
  test('three idempotent tables appended', () => {
    expect(idx).toBeGreaterThan(0)
    for (const t of ['cap_hit_events', 'cap_qc_claims', 'cap_qc_escalations'])
      expect(tail).toContain(`CREATE TABLE IF NOT EXISTS ${t}`)
  })
  test('no UPDATE/DELETE, no partial dedupe index', () => {
    expect(/\bUPDATE\s|\bDELETE\s/i.test(tail.replace(/ON DELETE/g, ''))).toBe(false)
    expect(sql).not.toContain('idx_cap_hit_dedupe')
  })
  test('schema-sql-lint passes', () => {
    const r = Bun.spawnSync(['bun', 'run', 'tools/schema-sql-lint.ts'], { cwd: join(import.meta.dir, '../..') })
    expect(r.exitCode).toBe(0)
  })
})
