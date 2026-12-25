/**
 * P2 usage ledger — data-access for token_usage + token_usage_daily.
 *
 * recordTokenUsage() inserts one ledger row per assistant turn and upserts the
 * per-(user, day, model) rollup in a single statement set. P2 RECORDS only —
 * nothing here touches the cost cap (that's P3).
 *
 * Aggregation helpers back GET /api/usage/cost (today / 7d / total + per-session
 * + per-repo). All queries are scoped by user_id.
 */
import { sql } from './postgres.ts'
import { usageAttributionLostSince } from '../usage/attribution-loss.ts'

export interface TokenUsageInput {
  userId: string
  sessionId: string | null
  model: string | null
  inputTokens: number
  outputTokens: number
  cacheCreationInputTokens: number
  cacheReadInputTokens: number
  costUsd: number
  costSource: 'sdk' | 'estimated'
  /** PTYCAP Phase 1 — which runner produced this row. Optional for back-compat
   *  with every pre-existing caller; defaults to 'stream-json'. token_usage_daily
   *  is deliberately NOT split by runner_type — it stays a combined-bucket cache
   *  for the cost cap; the per-runner split lives in the precise ledger table. */
  runnerType?: 'stream-json' | 'pty-interactive' | 'cloud'
  /** PTYCAP-05: per-turn id shared with the turn's assistant message (nullable, additive). */
  turnId?: string | null
}

/**
 * PTYCAP-04-05: single-slot listener invoked (fire-and-forget) after the ledger commit.
 * Registered at boot by observability/token-cap-alarm.ts; absent in every unit test, so
 * recordTokenUsage issues exactly its two statements and nothing else (F-7).
 */
type TokenUsageListener = (u: TokenUsageInput) => void | Promise<unknown>
let tokenUsageListener: TokenUsageListener | null = null
export function setTokenUsageListener(fn: TokenUsageListener | null): void {
  tokenUsageListener = fn
}

/**
 * Insert a ledger row + upsert the daily rollup. The daily `day` is derived
 * from now() in UTC (the rollup is a coarse cache; the precise per-window
 * aggregates use token_usage.created_at directly).
 */
export async function recordTokenUsage(u: TokenUsageInput): Promise<{ id: string }> {
  const model = u.model ?? null
  const dailyModel = model ?? '' // PK column is NOT NULL; '' = unknown bucket
  const runnerType = u.runnerType ?? 'stream-json'
  const rows = await sql<{ id: string }[]>`
    INSERT INTO token_usage (
      user_id, session_id, model,
      input_tokens, output_tokens,
      cache_creation_input_tokens, cache_read_input_tokens,
      cost_usd, cost_source, runner_type, turn_id
    ) VALUES (
      ${u.userId}, ${u.sessionId}, ${model},
      ${u.inputTokens}, ${u.outputTokens},
      ${u.cacheCreationInputTokens}, ${u.cacheReadInputTokens},
      ${u.costUsd}, ${u.costSource}, ${runnerType}, ${u.turnId ?? null}
    )
    RETURNING id
  `
  await sql`
    INSERT INTO token_usage_daily (
      user_id, day, model,
      input_tokens, output_tokens,
      cache_creation_input_tokens, cache_read_input_tokens,
      cost_usd, updated_at
    ) VALUES (
      ${u.userId}, (now() AT TIME ZONE 'UTC')::date, ${dailyModel},
      ${u.inputTokens}, ${u.outputTokens},
      ${u.cacheCreationInputTokens}, ${u.cacheReadInputTokens},
      ${u.costUsd}, now()
    )
    ON CONFLICT (user_id, day, model) DO UPDATE SET
      input_tokens                = token_usage_daily.input_tokens + EXCLUDED.input_tokens,
      output_tokens               = token_usage_daily.output_tokens + EXCLUDED.output_tokens,
      cache_creation_input_tokens = token_usage_daily.cache_creation_input_tokens + EXCLUDED.cache_creation_input_tokens,
      cache_read_input_tokens     = token_usage_daily.cache_read_input_tokens + EXCLUDED.cache_read_input_tokens,
      cost_usd                    = token_usage_daily.cost_usd + EXCLUDED.cost_usd,
      updated_at                  = now()
  `
  const listener = tokenUsageListener
  if (listener) {
    // Never awaited, never allowed to change the ledger result: swallow both a
    // synchronous throw and a rejected promise.
    try {
      Promise.resolve(listener(u)).catch(() => {})
    } catch {
      /* swallowed */
    }
  }
  return rows[0]!
}

export interface UsageTotals {
  input_tokens: number
  output_tokens: number
  cache_creation_input_tokens: number
  cache_read_input_tokens: number
  cost_usd: number
}

function rowToTotals(r: any): UsageTotals {
  return {
    input_tokens: Number(r?.input_tokens ?? 0),
    output_tokens: Number(r?.output_tokens ?? 0),
    cache_creation_input_tokens: Number(r?.cache_creation_input_tokens ?? 0),
    cache_read_input_tokens: Number(r?.cache_read_input_tokens ?? 0),
    cost_usd: Number(r?.cost_usd ?? 0),
  }
}

/**
 * today / 7d / total token+cost windows for a user, in the user's IANA tz.
 * Reads token_usage directly (precise; the daily rollup is only a cache).
 */
export async function sumUserTokenWindows(userId: string, timezone: string): Promise<{
  today: UsageTotals
  seven_day: UsageTotals
  month_to_date: UsageTotals
  total: UsageTotals
}> {
  const tz = timezone || 'UTC'
  const rows = await sql<any[]>`
    SELECT
      COALESCE(SUM(input_tokens) FILTER (WHERE created_at >= date_trunc('day', now() AT TIME ZONE ${tz}) AT TIME ZONE ${tz}), 0) AS today_input,
      COALESCE(SUM(output_tokens) FILTER (WHERE created_at >= date_trunc('day', now() AT TIME ZONE ${tz}) AT TIME ZONE ${tz}), 0) AS today_output,
      COALESCE(SUM(cache_creation_input_tokens) FILTER (WHERE created_at >= date_trunc('day', now() AT TIME ZONE ${tz}) AT TIME ZONE ${tz}), 0) AS today_cc,
      COALESCE(SUM(cache_read_input_tokens) FILTER (WHERE created_at >= date_trunc('day', now() AT TIME ZONE ${tz}) AT TIME ZONE ${tz}), 0) AS today_cr,
      COALESCE(SUM(cost_usd) FILTER (WHERE created_at >= date_trunc('day', now() AT TIME ZONE ${tz}) AT TIME ZONE ${tz}), 0) AS today_cost,

      COALESCE(SUM(input_tokens) FILTER (WHERE created_at >= now() - interval '7 days'), 0) AS week_input,
      COALESCE(SUM(output_tokens) FILTER (WHERE created_at >= now() - interval '7 days'), 0) AS week_output,
      COALESCE(SUM(cache_creation_input_tokens) FILTER (WHERE created_at >= now() - interval '7 days'), 0) AS week_cc,
      COALESCE(SUM(cache_read_input_tokens) FILTER (WHERE created_at >= now() - interval '7 days'), 0) AS week_cr,
      COALESCE(SUM(cost_usd) FILTER (WHERE created_at >= now() - interval '7 days'), 0) AS week_cost,

      COALESCE(SUM(input_tokens) FILTER (WHERE created_at >= date_trunc('month', now() AT TIME ZONE ${tz}) AT TIME ZONE ${tz}), 0) AS month_input,
      COALESCE(SUM(output_tokens) FILTER (WHERE created_at >= date_trunc('month', now() AT TIME ZONE ${tz}) AT TIME ZONE ${tz}), 0) AS month_output,
      COALESCE(SUM(cache_creation_input_tokens) FILTER (WHERE created_at >= date_trunc('month', now() AT TIME ZONE ${tz}) AT TIME ZONE ${tz}), 0) AS month_cc,
      COALESCE(SUM(cache_read_input_tokens) FILTER (WHERE created_at >= date_trunc('month', now() AT TIME ZONE ${tz}) AT TIME ZONE ${tz}), 0) AS month_cr,
      COALESCE(SUM(cost_usd) FILTER (WHERE created_at >= date_trunc('month', now() AT TIME ZONE ${tz}) AT TIME ZONE ${tz}), 0) AS month_cost,

      COALESCE(SUM(input_tokens), 0) AS total_input,
      COALESCE(SUM(output_tokens), 0) AS total_output,
      COALESCE(SUM(cache_creation_input_tokens), 0) AS total_cc,
      COALESCE(SUM(cache_read_input_tokens), 0) AS total_cr,
      COALESCE(SUM(cost_usd), 0) AS total_cost
    FROM token_usage
    WHERE user_id = ${userId}
  `
  const r = rows[0] ?? {}
  return {
    today: rowToTotals({
      input_tokens: r.today_input, output_tokens: r.today_output,
      cache_creation_input_tokens: r.today_cc, cache_read_input_tokens: r.today_cr,
      cost_usd: r.today_cost,
    }),
    seven_day: rowToTotals({
      input_tokens: r.week_input, output_tokens: r.week_output,
      cache_creation_input_tokens: r.week_cc, cache_read_input_tokens: r.week_cr,
      cost_usd: r.week_cost,
    }),
    month_to_date: rowToTotals({
      input_tokens: r.month_input, output_tokens: r.month_output,
      cache_creation_input_tokens: r.month_cc, cache_read_input_tokens: r.month_cr,
      cost_usd: r.month_cost,
    }),
    total: rowToTotals({
      input_tokens: r.total_input, output_tokens: r.total_output,
      cache_creation_input_tokens: r.total_cc, cache_read_input_tokens: r.total_cr,
      cost_usd: r.total_cost,
    }),
  }
}

/**
 * P3a — today's accumulated token cost (USD) for a user, in the user's IANA tz.
 *
 * Backs the daily cost cap (`isOverCostCap` in dispatch/gates.ts). Reads
 * `token_usage` directly — the SAME tz-day boundary that `sumUserTokenWindows`
 * (GET /api/usage/cost "today") uses, so the cap and the cost UI agree.
 *
 * Why token_usage and NOT the token_usage_daily rollup: the rollup's `day`
 * column is bucketed in UTC (recordTokenUsage writes `(now() AT TIME ZONE
 * 'UTC')::date`), so it cannot answer a per-user-tz "today" correctly near a
 * UTC boundary. token_usage carries the precise `created_at`, so it is the
 * correct source for a tz-aware window. The index on token_usage(user_id,
 * created_at) keeps this cheap.
 *
 * token_usage is the SINGLE source: every turn that emits a usage_event over
 * /ws/agent (interactive, telegram, webhook, AND scheduled runs) is recorded
 * here, so this sum already includes scheduled-run cost. The cap therefore must
 * NOT also add scheduled_task_runs.cost_usd — that would double-count.
 */
export async function getTodayTokenCostUsd(userId: string, timezone: string): Promise<number> {
  const tz = timezone || 'UTC'
  const rows = await sql<{ sum: string | null }[]>`
    SELECT COALESCE(SUM(cost_usd), 0)::text AS sum
    FROM token_usage
    WHERE user_id = ${userId}
      AND created_at >= date_trunc('day', now() AT TIME ZONE ${tz}) AT TIME ZONE ${tz}
  `
  return Number(rows[0]?.sum ?? 0)
}

/**
 * BSA-04 — today's accumulated TOKEN total for a user, in the user's IANA tz.
 *
 * The token-count twin of {@link getTodayTokenCostUsd}: backs the non-bypassable
 * `dailyTokenCapGate` (dispatch/gates.ts) so the orchestrator has a real ceiling
 * that means something on a flat-rate Max subscription (where the dollar cost cap
 * is meaningless — issue #6). Counts ALL FOUR token buckets billed against the
 * subscription: `input_tokens + output_tokens + cache_creation_input_tokens +
 * cache_read_input_tokens`.
 *
 * History: PR #335 EXCLUDED the cache buckets on the theory that cache-read is
 * "free". It is not free against a subscription RATE LIMIT. The 2026-07-09→11
 * incident proved it: a wedged orchestrator tick loop injected a macro every 60s
 * for 2 days (2,192 turns), each re-reading a ~1M-token context — 2.83 BILLION
 * cache_read_input_tokens — while the I/O-only cap never came close to tripping,
 * and the owner's Claude subscription was torched. Cache-read counts.
 *
 * Same tz-day boundary as the cost cap + GET /api/usage/cost "today". token_usage
 * is the single source (every usage_event over /ws/agent — interactive, telegram,
 * webhook, scheduled), so no double-count.
 */
export async function getTodayTokenTotal(userId: string, timezone: string): Promise<number> {
  const tz = timezone || 'UTC'
  const rows = await sql<{ sum: string | null }[]>`
    SELECT COALESCE(SUM(
      input_tokens + output_tokens
      + cache_creation_input_tokens + cache_read_input_tokens
    ), 0)::text AS sum
    FROM token_usage
    WHERE user_id = ${userId}
      AND created_at >= date_trunc('day', now() AT TIME ZONE ${tz}) AT TIME ZONE ${tz}
  `
  return Number(rows[0]?.sum ?? 0)
}

/**
 * PTYCAP-05 (F2-3) - one session's token total since `since`, all FOUR buckets, plus
 * whether the session row still exists. token_usage.session_id is ON DELETE SET NULL,
 * so a deleted session silently loses attribution (tokens read 0): callers MUST treat
 * `sessionExists === false` (or `attributionLost`, set when a usage_event for this session
 * failed to persist inside the window) as attribution lost and fail closed.
 */
export async function sumSessionTokensSince(
  sessionId: string,
  since: Date | string,
): Promise<{ tokens: number; sessionExists: boolean; attributionLost?: true }> {
  const rows = await sql<{ sum: string | null; session_exists: boolean }[]>`
    SELECT COALESCE(SUM(
      input_tokens + output_tokens
      + cache_creation_input_tokens + cache_read_input_tokens
    ), 0)::text AS sum,
    EXISTS (SELECT 1 FROM sessions WHERE id = ${sessionId}) AS session_exists
    FROM token_usage
    WHERE session_id = ${sessionId} AND created_at >= ${since}
  `
  const out: { tokens: number; sessionExists: boolean; attributionLost?: true } = {
    tokens: Number(rows[0]?.sum ?? 0),
    sessionExists: rows[0]?.session_exists === true,
  }
  // QC round 1 (codex #4): a usage_event that failed to persist leaves the sum UNDER-counted while
  // the session row still exists - the caller must treat that exactly like a deleted session.
  if (usageAttributionLostSince(sessionId, since)) out.attributionLost = true
  // QC round 2/3 (codex #4): the in-process mark above is forgotten on restart and evicted past 1000
  // sessions, so attribution is ALSO derived from the database. PER-TURN correlation (repair round):
  // every completed assistant message in [since, now - grace) must have a token_usage row carrying
  // the SAME (session_id, turn_id). An aggregate count could be masked by an extra row from another
  // turn; a per-turn anti-join cannot. A message with no turn_id (older supervisor, un-correlatable)
  // has no matching row by construction and fails closed. The grace window keeps a usage_event that
  // is merely in flight right behind its assistant_message from reading as a loss. The grace keys on the
  // COMPLETION time (messages.completed_at, set by finalizeMessage), not created_at: created_at is the
  // streaming placeholder insert, so a turn that streams >120s would otherwise be judged lost in the gap
  // between its finalize and its usage_event (QC repair re-check, false-positive fail-closed).
  const gap = await sql<{ unmatched_turns: string | null }[]>`
    SELECT COUNT(*)::text AS unmatched_turns
    FROM messages m
    WHERE m.session_id = ${sessionId} AND m.role = 'assistant' AND m.status = 'complete'
      AND m.created_at >= ${since} AND COALESCE(m.completed_at, m.created_at) < now() - interval '120 seconds'
      AND NOT EXISTS (
        SELECT 1 FROM token_usage tu
        WHERE tu.session_id = m.session_id AND m.turn_id IS NOT NULL AND tu.turn_id = m.turn_id
      )
  `
  if (Number(gap[0]?.unmatched_turns ?? 0) > 0) out.attributionLost = true
  return out
}

/**
 * PTYCAP Phase 1, criterion 2 — today's token total SPLIT by runner_type
 * ('stream-json' vs 'pty-interactive'), same tz-day boundary and 4-bucket sum as
 * {@link getTodayTokenTotal}. Observability only: this does NOT feed the cap gate
 * (`getTodayTokenTotal` already sums both buckets combined, unchanged) — it's the
 * early-warning signal a human/dashboard reads to see interactive spend growing
 * separately from programmatic spend.
 */
export async function getTodayTokenTotalByRunner(
  userId: string,
  timezone: string,
): Promise<{ streamJson: number; ptyInteractive: number }> {
  const tz = timezone || 'UTC'
  const rows = await sql<{ runner_type: string; sum: string | null }[]>`
    SELECT runner_type, COALESCE(SUM(
      input_tokens + output_tokens
      + cache_creation_input_tokens + cache_read_input_tokens
    ), 0)::text AS sum
    FROM token_usage
    WHERE user_id = ${userId}
      AND created_at >= date_trunc('day', now() AT TIME ZONE ${tz}) AT TIME ZONE ${tz}
    GROUP BY runner_type
  `
  let streamJson = 0
  let ptyInteractive = 0
  for (const r of rows) {
    if (r.runner_type === 'pty-interactive') ptyInteractive = Number(r.sum ?? 0)
    else streamJson += Number(r.sum ?? 0) // any other/legacy value buckets with stream-json
  }
  return { streamJson, ptyInteractive }
}

export interface UsageDay {
  day: string
  tokens: number
  cost_usd: number
}

/** Tokens (all four buckets) and estimated cost per local day, newest first. Days with no usage are absent. */
export async function usageByDay(userId: string, timezone: string, days: number): Promise<UsageDay[]> {
  const tz = timezone || 'UTC'
  const rows = await sql<{ day: string; tokens: string; cost_usd: string }[]>`
    SELECT to_char(date_trunc('day', created_at AT TIME ZONE ${tz}), 'YYYY-MM-DD') AS day,
           SUM(input_tokens + output_tokens + cache_creation_input_tokens + cache_read_input_tokens)::text AS tokens,
           SUM(cost_usd)::text AS cost_usd
      FROM token_usage
     WHERE user_id = ${userId}
       AND created_at >= (date_trunc('day', now() AT TIME ZONE ${tz}) - make_interval(days => ${days - 1})) AT TIME ZONE ${tz}
     GROUP BY 1
     ORDER BY 1 DESC
  `
  return rows.map((r) => ({ day: r.day, tokens: Number(r.tokens), cost_usd: Number(r.cost_usd) }))
}

export interface SessionUsageRow extends UsageTotals {
  session_id: string | null
  session_name: string | null
  project_dir: string | null
}

/** Per-session breakdown (last `limit` sessions by spend). */
export async function usageBySession(userId: string, limit = 50): Promise<SessionUsageRow[]> {
  const cap = Math.min(Math.max(limit, 1), 200)
  const rows = await sql<any[]>`
    SELECT
      tu.session_id,
      s.name AS session_name,
      s.project_dir,
      SUM(tu.input_tokens) AS input_tokens,
      SUM(tu.output_tokens) AS output_tokens,
      SUM(tu.cache_creation_input_tokens) AS cache_creation_input_tokens,
      SUM(tu.cache_read_input_tokens) AS cache_read_input_tokens,
      SUM(tu.cost_usd) AS cost_usd
    FROM token_usage tu
    LEFT JOIN sessions s ON s.id = tu.session_id
    WHERE tu.user_id = ${userId}
    GROUP BY tu.session_id, s.name, s.project_dir
    ORDER BY cost_usd DESC
    LIMIT ${cap}
  `
  return rows.map((r) => ({
    session_id: r.session_id ?? null,
    session_name: r.session_name ?? null,
    project_dir: r.project_dir ?? null,
    ...rowToTotals(r),
  }))
}

export interface RepoUsageRow extends UsageTotals {
  repo: string
}

/**
 * Per-repo breakdown. Repo key = github_owner/github_repo when present, else
 * the session's project_dir, else 'unknown'.
 */
export async function usageByRepo(userId: string, limit = 50): Promise<RepoUsageRow[]> {
  const cap = Math.min(Math.max(limit, 1), 200)
  const rows = await sql<any[]>`
    SELECT
      COALESCE(
        NULLIF(s.github_owner || '/' || s.github_repo, '/'),
        s.project_dir,
        'unknown'
      ) AS repo,
      SUM(tu.input_tokens) AS input_tokens,
      SUM(tu.output_tokens) AS output_tokens,
      SUM(tu.cache_creation_input_tokens) AS cache_creation_input_tokens,
      SUM(tu.cache_read_input_tokens) AS cache_read_input_tokens,
      SUM(tu.cost_usd) AS cost_usd
    FROM token_usage tu
    LEFT JOIN sessions s ON s.id = tu.session_id
    WHERE tu.user_id = ${userId}
    GROUP BY repo
    ORDER BY cost_usd DESC
    LIMIT ${cap}
  `
  return rows.map((r) => ({ repo: r.repo ?? 'unknown', ...rowToTotals(r) }))
}
