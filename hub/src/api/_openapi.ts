// OpenAPI spec + Scalar UI mount.
//
// Phase 1 of docs standardization: only a single sample route is wired into the
// OpenAPI surface here (the read-only `/api/profile/cost-today` endpoint, re-
// declared with Zod schemas) so that `/openapi.json` and `/docs` come online
// without forcing a wholesale refactor of every plain-Hono router.
//
// Future routes get migrated by being defined on `openapi` here (or in their
// own module that exports an `OpenAPIHono` subrouter), then **removed** from
// their plain-Hono twin so we don't double-mount.

import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import { Scalar } from "@scalar/hono-api-reference";
import { authMiddleware } from "../auth/middleware.ts";
import { getTodayTokenCostUsd } from "../db/token-usage-dal.ts";
import { sql } from "../db/postgres.ts";
import { RECEIPT_KINDS, RECEIPTS_MAX_DAYS } from "../db/receipts-dal.ts";
import { RECEIPTS_EXPORT_MAX_ROWS } from "./receipts.ts";
import { getUserLicenseFields, getPendingPrompts, dismissLocalSession } from "../db/dal.ts";
import { TASK_TEMPLATES } from "../scheduler/task-templates.ts";

export const openapi = new OpenAPIHono();

// Sample documented route: GET /api/profile/cost-today
// This is intentionally a duplicate registration of the plain-Hono route in
// `./profile.ts`. The plain route still serves traffic; this declaration only
// contributes to the OpenAPI spec. When a route is fully migrated, delete the
// plain twin.
const costTodayRoute = createRoute({
  method: "get",
  path: "/api/profile/cost-today",
  tags: ["profile"],
  summary: "Today's spend + daily cost cap",
  description:
    "Returns the authenticated user's real accumulated token spend so far today (the same figure the daily cost cap enforces — interactive, Telegram, webhook and scheduled-run turns), their configured daily cap, and percent consumed. Used by the cost-cap UI banner.",
  security: [{ bearerAuth: [] }],
  responses: {
    200: {
      description: "Cost snapshot for the current calendar day in the user's timezone",
      content: {
        "application/json": {
          schema: z.object({
            cost_usd: z.number(),
            cap_usd: z.number(),
            percent: z.number(),
            timezone: z.string(),
          }),
        },
      },
    },
    401: {
      description: "Missing or invalid JWT",
      content: {
        "application/json": {
          schema: z.object({ error: z.string() }),
        },
      },
    },
  },
});

openapi.use("/api/profile/*", authMiddleware);
openapi.openapi(costTodayRoute, async (c) => {
  const userId = c.get("userId") as string;
  const rows = await sql<{ cap: string | null; timezone: string | null }[]>`
    SELECT daily_cost_cap_usd::text AS cap, timezone FROM users WHERE id = ${userId} LIMIT 1
  `;
  const cap = Number(rows[0]?.cap ?? 10);
  const tz = rows[0]?.timezone || "UTC";
  const spent = await getTodayTokenCostUsd(userId, tz);
  const percent = cap > 0 ? Math.min(100, (spent / cap) * 100) : 0;
  return c.json(
    {
      cost_usd: Number(spent.toFixed(4)),
      cap_usd: Number(cap.toFixed(4)),
      percent: Number(percent.toFixed(2)),
      timezone: tz,
    },
    200,
  );
});

// GET /api/profile/license — license status snapshot for the authenticated user.
// NOT license-gated (this IS the license-status endpoint — circular dep otherwise).
// Auth-gated only. Reads users row via Plan D's getUserLicenseFields DAL helper.
const licenseStatusRoute = createRoute({
  method: "get",
  path: "/api/profile/license",
  tags: ["profile"],
  summary: "License status for the authenticated user",
  description:
    "Returns the user's current license status (mirrored from Titanium Licensing), license id, and the timestamp of the last sync. Used by the web UI's license badge. Auth-gated; NOT license-gated — needed even when the license is expired so the user can see why.",
  security: [{ bearerAuth: [] }],
  responses: {
    200: {
      description: "License snapshot",
      content: {
        "application/json": {
          schema: z.object({
            status: z.enum([
              "active",
              "expired",
              "suspended",
              "banned",
              "none",
              "unknown",
            ]),
            license_id: z.string().nullable(),
            checked_at: z.string().nullable(),
          }),
        },
      },
    },
    401: {
      description: "Missing or invalid session",
      content: {
        "application/json": { schema: z.object({ error: z.string() }) },
      },
    },
  },
});

type LicenseStatus =
  | "active"
  | "expired"
  | "suspended"
  | "banned"
  | "none"
  | "unknown";

function normalizeLicenseStatus(raw: string | null | undefined): LicenseStatus {
  if (!raw) return "none";
  const s = String(raw).toLowerCase();
  if (s === "active" || s === "valid") return "active";
  if (s === "expired") return "expired";
  if (s === "suspended") return "suspended";
  if (s === "banned") return "banned";
  if (s === "none") return "none";
  return "unknown";
}

openapi.openapi(licenseStatusRoute, async (c) => {
  const userId = c.get("userId") as string;
  const row = await getUserLicenseFields(userId);
  if (!row) {
    return c.json(
      { status: "none" as const, license_id: null, checked_at: null },
      200,
    );
  }
  return c.json(
    {
      status: normalizeLicenseStatus(row.license_status),
      license_id: row.license_id ?? null,
      checked_at: row.license_checked_at
        ? row.license_checked_at.toISOString()
        : null,
    },
    200,
  );
});

// ── Phase 08 plan 004 — sessions: pending-prompts + dismiss-local ────────────

const PendingPromptSchema = z.object({
  hostname: z.string(),
  project_dir: z.string(),
  is_git_repo: z.boolean(),
  first_seen_at: z.string(),
  last_seen_at: z.string(),
});

const pendingPromptsRoute = createRoute({
  method: "get",
  path: "/api/sessions/pending-prompts",
  tags: ["Sessions"],
  summary: "List local folders awaiting GitHub classification",
  description:
    "Returns folders the user's agent/supervisor has reported as not-yet-on-GitHub (or not a git repo at all) and that the user has NOT dismissed. Drives the 'Needs attention' section of the sidebar. See Phase 08 ARCHITECTURE §6.",
  security: [{ bearerAuth: [] }],
  responses: {
    200: {
      description: "Pending local repos for the authenticated user",
      content: {
        "application/json": {
          schema: z.object({ pending: z.array(PendingPromptSchema) }),
        },
      },
    },
    401: {
      description: "Missing or invalid JWT",
      content: { "application/json": { schema: z.object({ error: z.string() }) } },
    },
  },
});

const dismissLocalRoute = createRoute({
  method: "post",
  path: "/api/sessions/dismiss-local",
  tags: ["Sessions"],
  summary: "Dismiss a pending local folder",
  description:
    "Records a user dismissal for `(hostname, project_dir)` and removes the row from `pending_local_repos`. Idempotent — repeated calls return 200 without duplicating dismissals.",
  security: [{ bearerAuth: [] }],
  request: {
    body: {
      content: {
        "application/json": {
          schema: z.object({
            hostname: z.string().min(1).max(255),
            project_dir: z.string().min(1).max(4096),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: "Dismissed",
      content: {
        "application/json": { schema: z.object({ dismissed: z.literal(true) }) },
      },
    },
    400: {
      description: "Invalid body",
      content: { "application/json": { schema: z.object({ error: z.string() }) } },
    },
    401: {
      description: "Missing or invalid JWT",
      content: { "application/json": { schema: z.object({ error: z.string() }) } },
    },
  },
});

openapi.use("/api/sessions/*", authMiddleware);

function toIsoString(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

openapi.openapi(pendingPromptsRoute, async (c) => {
  const userId = c.get("userId") as string;
  const pending = await getPendingPrompts(userId);
  // postgres `timestamptz` round-trips as Date — coerce to ISO string for the
  // OpenAPI shape contract.
  const serialized = pending.map((p) => ({
    hostname: p.hostname,
    project_dir: p.project_dir,
    is_git_repo: p.is_git_repo,
    first_seen_at: toIsoString(p.first_seen_at),
    last_seen_at: toIsoString(p.last_seen_at),
  }));
  return c.json({ pending: serialized }, 200);
});

openapi.openapi(dismissLocalRoute, async (c) => {
  const userId = c.get("userId") as string;
  const body = c.req.valid("json");
  await dismissLocalSession(userId, body.hostname, body.project_dir);
  return c.json({ dismissed: true as const }, 200);
});

// ── Repo grouping (per-user, many-to-many) ──────────────────────────────────
// Spec-only registration. The plain-Hono router in `./repo-groups.ts` serves
// traffic (it owns param-route ordering); these `registerPath` calls only
// contribute to the OpenAPI spec, so there is NO double-mount.
{
  const Err = z.object({ error: z.string() });
  const RepoIdent = z
    .string()
    .openapi({ example: "github://acme/app", description: "github://owner/repo or path://<abs>" });
  const GroupMember = z.object({ repo_ident: RepoIdent, created_at: z.string() });
  const Group = z.object({
    id: z.string().uuid(),
    name: z.string(),
    sort_order: z.number().int(),
    created_at: z.string(),
    updated_at: z.string(),
  });
  const GroupWithMembers = Group.extend({ members: z.array(GroupMember) });
  const json = (schema: any) => ({ content: { "application/json": { schema } } });
  const reg = openapi.openAPIRegistry;
  const base = { tags: ["repo-groups"], security: [{ bearerAuth: [] as string[] }] };

  reg.registerPath({
    method: "get",
    path: "/api/repo-groups",
    summary: "List the user's repo groups with members",
    ...base,
    responses: {
      200: { description: "Groups", ...json(z.object({ groups: z.array(GroupWithMembers) })) },
      401: { description: "Missing or invalid JWT", ...json(Err) },
    },
  });
  reg.registerPath({
    method: "post",
    path: "/api/repo-groups",
    summary: "Create a repo group",
    ...base,
    request: { body: json(z.object({ name: z.string().min(1).max(64) })) },
    responses: {
      201: { description: "Created", ...json(Group) },
      400: { description: "Invalid body", ...json(Err) },
      401: { description: "Missing or invalid JWT", ...json(Err) },
      409: { description: "Group name already exists", ...json(Err) },
    },
  });
  reg.registerPath({
    method: "put",
    path: "/api/repo-groups/reorder",
    summary: "Bulk-reorder groups by id",
    ...base,
    request: { body: json(z.object({ ordered_ids: z.array(z.string().uuid()) })) },
    responses: {
      204: { description: "Reordered" },
      400: { description: "Invalid body", ...json(Err) },
      401: { description: "Missing or invalid JWT", ...json(Err) },
    },
  });
  reg.registerPath({
    method: "patch",
    path: "/api/repo-groups/{id}",
    summary: "Rename and/or reorder a group",
    ...base,
    request: {
      params: z.object({ id: z.string().uuid() }),
      body: json(z.object({ name: z.string().min(1).max(64).optional(), sort_order: z.number().int().optional() })),
    },
    responses: {
      200: { description: "Updated", ...json(Group) },
      400: { description: "Invalid body", ...json(Err) },
      401: { description: "Missing or invalid JWT", ...json(Err) },
      404: { description: "Not found", ...json(Err) },
      409: { description: "Group name already exists", ...json(Err) },
    },
  });
  reg.registerPath({
    method: "delete",
    path: "/api/repo-groups/{id}",
    summary: "Delete a group (members cascade)",
    ...base,
    request: { params: z.object({ id: z.string().uuid() }) },
    responses: {
      204: { description: "Deleted" },
      401: { description: "Missing or invalid JWT", ...json(Err) },
      404: { description: "Not found", ...json(Err) },
    },
  });
  reg.registerPath({
    method: "post",
    path: "/api/repo-groups/{id}/members",
    summary: "Add a repo to a group (idempotent)",
    ...base,
    request: {
      params: z.object({ id: z.string().uuid() }),
      body: json(z.object({ repo_ident: RepoIdent })),
    },
    responses: {
      204: { description: "Added" },
      400: { description: "Invalid body", ...json(Err) },
      401: { description: "Missing or invalid JWT", ...json(Err) },
      404: { description: "Not found", ...json(Err) },
    },
  });
  reg.registerPath({
    method: "put",
    path: "/api/repo-groups/{id}/members",
    summary: "Replace a group's full member set",
    ...base,
    request: {
      params: z.object({ id: z.string().uuid() }),
      body: json(z.object({ repo_idents: z.array(RepoIdent) })),
    },
    responses: {
      204: { description: "Replaced" },
      400: { description: "Invalid body", ...json(Err) },
      401: { description: "Missing or invalid JWT", ...json(Err) },
      404: { description: "Not found", ...json(Err) },
    },
  });
  reg.registerPath({
    method: "delete",
    path: "/api/repo-groups/{id}/members/{repo_ident}",
    summary: "Remove a repo from a group (repo_ident URL-encoded)",
    ...base,
    request: { params: z.object({ id: z.string().uuid(), repo_ident: z.string() }) },
    responses: {
      204: { description: "Removed" },
      401: { description: "Missing or invalid JWT", ...json(Err) },
      404: { description: "Not found", ...json(Err) },
    },
  });
  reg.registerPath({
    method: "get",
    path: "/api/repo-groups/collapse-state",
    summary: "Get per-user collapsed group-section ids",
    ...base,
    responses: {
      200: { description: "Collapse state", ...json(z.object({ collapsed_group_ids: z.array(z.string()) })) },
      401: { description: "Missing or invalid JWT", ...json(Err) },
    },
  });
  reg.registerPath({
    method: "patch",
    path: "/api/repo-groups/collapse-state",
    summary: "Replace per-user collapsed group-section ids",
    ...base,
    request: { body: json(z.object({ collapsed_group_ids: z.array(z.string()) })) },
    responses: {
      200: { description: "Collapse state", ...json(z.object({ collapsed_group_ids: z.array(z.string()) })) },
      400: { description: "Invalid body", ...json(Err) },
      401: { description: "Missing or invalid JWT", ...json(Err) },
    },
  });
}
// ── Automation controls (PTYCAP-04-05) ──────────────────────────────────────
// Spec-only registration. The plain-Hono router in `./automation.ts` serves
// traffic. Engage has NO step-up (emergency stop); release and lifetime reset
// require a login under 15 minutes old (re_auth_required).
{
  const Err = z.object({ error: z.string() });
  const json = (schema: any) => ({ content: { "application/json": { schema } } });
  const reg = openapi.openAPIRegistry;
  // Loosely typed like the zod-to-openapi registry calls elsewhere in this file: the strict
  // overload rejects the shared `base`/`json` helper shapes (pre-existing typing gap).
  const register = (r: any) => reg.registerPath(r);
  const base = { tags: ["automation"], security: [{ bearerAuth: [] as string[] }] };
  const Forbidden = z.object({ error: z.literal("forbidden"), reason: z.literal("admin_required") });
  const ReAuth = z.object({ error: z.literal("re_auth_required"), max_age_seconds: z.number().int() });
  const KillRow = z.object({
    id: z.string().uuid(),
    scope: z.enum(["global", "user", "session"]),
    user_id: z.string().nullable(),
    session_id: z.string().nullable(),
    engaged: z.boolean(),
    reason: z.string().nullable(),
    engaged_by: z.string(),
    engaged_at: z.string(),
  });
  const ScopeBody = z.object({
    scope: z.enum(["global", "user", "session"]).openapi({
      description: "global requires the admin role; user is always the caller; session must be owned by the caller",
    }),
    session_id: z.string().optional().openapi({ description: "Required for session scope" }),
    reason: z.string().max(500).optional(),
  });

  register({
    method: "get",
    path: "/api/automation/kill-switch",
    summary: "Read the automation kill-switch state visible to the caller",
    ...base,
    responses: {
      200: {
        description:
          "Env flag, the global row, the caller's user row and session rows. A non-admin sees the global row " +
          "reduced to {engaged: true} (no engaged_by, reason or id).",
        ...json(
          z.object({
            env: z.boolean(),
            global: z.union([KillRow, z.object({ engaged: z.literal(true) })]).nullable(),
            user: KillRow.nullable(),
            sessions: z.array(
              KillRow.extend({ session_name: z.string().nullable(), session_deleted: z.boolean() }),
            ),
          }),
        ),
      },
      401: { description: "Missing or invalid JWT", ...json(Err) },
    },
  });
  register({
    method: "post",
    path: "/api/automation/kill-switch/engage",
    summary: "Engage the kill switch (writes a row only; never stops a running session)",
    ...base,
    request: { body: json(ScopeBody) },
    responses: {
      200: {
        description: "Engaged (idempotent)",
        ...json(z.object({ engaged: z.literal(true), alreadyEngaged: z.boolean(), scope: z.string() })),
      },
      400: { description: "Invalid body", ...json(Err) },
      401: { description: "Missing or invalid JWT", ...json(Err) },
      403: { description: "Global scope requires the admin role", ...json(Forbidden) },
      404: { description: "Session not found or not owned by the caller", ...json(Err) },
    },
  });
  register({
    method: "post",
    path: "/api/automation/kill-switch/release",
    summary: "Release the kill switch (requires a login under 15 minutes old)",
    ...base,
    request: { body: json(ScopeBody) },
    responses: {
      200: { description: "Released flag", ...json(z.object({ released: z.boolean(), scope: z.string() })) },
      400: { description: "Invalid body", ...json(Err) },
      401: { description: "Missing or invalid JWT, or re_auth_required", ...json(z.union([Err, ReAuth])) },
      403: { description: "Global scope requires the admin role", ...json(Forbidden) },
      404: { description: "Session not found or not owned by the caller", ...json(Err) },
    },
  });
  register({
    method: "get",
    path: "/api/automation/lifetime",
    summary: "List the caller's lifetime automation counters that have a non-zero count",
    ...base,
    responses: {
      200: {
        description:
          "The cap, and up to 100 counters with the highest count first. used is what the lifetime gate counts since " +
          "the key's last reset. total also counts keys past the list limit.",
        ...json(
          z.object({
            cap: z.number(),
            total: z.number().int(),
            counters: z.array(
              z.object({
                counter_key: z.string(),
                kind: z.enum(["task", "session", "heal", "triage", "task_qc", "corch", "other"]),
                name: z.string().nullable(),
                used: z.number().int(),
                last_inject_at: z.string(),
              }),
            ),
          }),
        ),
      },
      401: { description: "Missing or invalid JWT", ...json(Err) },
    },
  });
  register({
    method: "post",
    path: "/api/automation/lifetime/reset",
    summary: "Append a lifetime-counter reset marker (requires a login under 15 minutes old)",
    ...base,
    request: { body: json(z.object({ counter_key: z.string().min(1).max(300) })) },
    responses: {
      200: { description: "Reset", ...json(z.object({ ok: z.literal(true), counter_key: z.string() })) },
      400: { description: "Invalid body", ...json(Err) },
      401: { description: "Missing or invalid JWT, or re_auth_required", ...json(z.union([Err, ReAuth])) },
      404: { description: "No ledger rows for this counter key and caller", ...json(Err) },
    },
  });
  const RunningRun = z.object({
    session_id: z.string(),
    session_name: z.string().nullable(),
    task_name: z.string().nullable(),
    left: z.enum(["in_use", "terminal", "offline"]).nullable().openapi({
      description: "Why the run is left running; null = it can be stopped",
    }),
    recorded: z.boolean().optional().openapi({
      description: "false = interrupted, but the run could not be written down as stopped",
    }),
  });
  register({
    method: "get",
    path: "/api/automation/running",
    summary: "The caller's automated runs in progress that the stop switch covers",
    ...base,
    responses: {
      200: { description: "Runs", ...json(z.object({ runs: z.array(RunningRun) })) },
      401: { description: "Missing or invalid JWT", ...json(Err) },
    },
  });
  register({
    method: "post",
    path: "/api/automation/running/stop",
    summary: "Interrupt those runs (own account only; a session a person is using is left running)",
    ...base,
    responses: {
      200: {
        description: "What was stopped and what was left running",
        ...json(z.object({ stopped: z.array(RunningRun), left: z.array(RunningRun) })),
      },
      401: { description: "Missing or invalid JWT", ...json(Err) },
    },
  });
}
// ── Throwaway-repo proof status (PTYCAP-05-04) ──────────────────────────────
// Spec-only registration. The plain-Hono router in `./orchestrator-proof.ts` serves traffic.
// Read-only and tenant-scoped; arm / disarm / enable are an operator script, never HTTP.
{
  const Err = z.object({ error: z.string() });
  const json = (schema: any) => ({ content: { "application/json": { schema } } });
  const register = (r: any) => openapi.openAPIRegistry.registerPath(r);
  const ProofRunView = z.object({
    id: z.string(),
    status: z.enum(["armed", "running", "succeeded", "nothing", "terminated", "disarmed"]),
    outcome: z.string().nullable(),
    outcome_detail: z.string().nullable(),
    repo_ident: z.string(),
    branch: z.string(),
    base_sha: z.string(),
    default_branch: z.string(),
    pr_url: z.string().nullable(),
    pr_number: z.number().int().nullable(),
    last_ci_state: z.string().nullable(),
    last_inject_outcome: z.string().nullable(),
    protection_shape: z.string(),
    ruleset_digest: z.string().openapi({ description: "First 12 characters of the frozen ruleset digest" }),
    budgets: z.object({
      max_injects: z.number().int(),
      max_tokens: z.number(),
      max_wall_ms: z.number(),
    }),
    usage: z.object({
      injects: z.number().int().nullable().openapi({ description: "Live injects since start; null when the count could not be read" }),
      tokens_hwm: z.number(),
    }),
    bypass_verification: z.enum(["verified", "unverified"]),
    armed_at: z.string(),
    started_at: z.string().nullable(),
    terminal_at: z.string().nullable(),
  });
  register({
    method: "get",
    path: "/api/orchestrator/proof",
    summary: "Read the caller's throwaway-repo proof run (latest plus up to 5 earlier runs)",
    tags: ["orchestrator"],
    security: [{ bearerAuth: [] }],
    responses: {
      200: {
        description: "Latest proof run (null when none) and earlier runs, newest first. Read-only; no credentials.",
        ...json(z.object({ run: ProofRunView.nullable(), history: z.array(ProofRunView).max(5) })),
      },
      401: { description: "Missing or invalid JWT", ...json(Err) },
      500: { description: "Internal error (no detail leaked)", ...json(Err) },
    },
  });
}
// ── Self-heal launch (PTYCAP-04-07) ─────────────────────────────────────────
// Spec-only registration; the plain-Hono router in `./sessions.ts` serves traffic. The route
// is a MACHINE surface: the kill switch is checked first and one lifetime reservation
// (counter key heal:<userId>:<repo>) is taken before any session.start is sent.
{
  const Err = z.object({ error: z.string() });
  const json = (schema: any) => ({ content: { "application/json": { schema } } });
  const reg = openapi.openAPIRegistry;
  const register = (r: any) => reg.registerPath(r);
  register({
    method: "post",
    path: "/api/sessions/heal",
    summary: "Launch a fresh session for the external self-heal service (machine surface)",
    tags: ["sessions"],
    security: [{ bearerAuth: [] }],
    request: {
      body: json(
        z.object({
          repo: z.string().min(1).max(500),
          branch: z.string().min(1).max(200),
          prompt: z.string().min(1).max(20000),
          model: z.string().max(120).optional(),
          exclude_supervisor_ids: z.array(z.string()).max(20).optional(),
        }),
      ),
    },
    responses: {
      202: {
        description: "Session start dispatched",
        ...json(
          z.object({
            session_id: z.string(),
            target_kind: z.enum(["supervisor", "local_agent"]),
            supervisor_id: z.string().optional(),
            url: z.string(),
          }),
        ),
      },
      400: { description: "Invalid body", ...json(Err) },
      401: { description: "Missing or invalid JWT", ...json(Err) },
      500: { description: "Run row could not be inserted", ...json(Err) },
      503: {
        description:
          "Not started. automation_halted: a kill-switch row (or the env break-glass) covers the caller. " +
          "lifetime_inject_exhausted: the heal:<userId>:<repo> lifetime budget is spent (owner reset needed). " +
          "quota_threshold_reached and no_target_available are the pre-existing refusals.",
        ...json(
          z.union([
            z.object({ error: z.literal("automation_halted"), reason: z.string() }),
            z.object({ error: z.literal("lifetime_inject_exhausted"), reason: z.string() }),
            z.object({
              error: z.literal("quota_threshold_reached"),
              reason: z.string(),
              utilization_pct: z.number().optional(),
              threshold_pct: z.number().optional(),
              resets_at: z.string().nullable().optional(),
            }),
            z.object({ error: z.literal("no_target_available"), reason: z.string().optional() }),
          ]),
        ),
      },
    },
  });
}
// ── Auto-dev orchestrator task config (Phase 31) ────────────────────────────
// Spec-only registration. The plain-Hono router in `./orchestrator-tasks.ts`
// serves traffic; these declarations only contribute to the OpenAPI spec.
{
  const Err = z.object({ error: z.string() });
  const json = (schema: any) => ({ content: { "application/json": { schema } } });
  const reg = openapi.openAPIRegistry;
  const base = { tags: ["orchestrator-tasks"], security: [{ bearerAuth: [] as string[] }] };
  const Stage = z.enum(["development", "beta", "production-maintenance"]);
  // Milestone TMAC: the macro task_type driving the autonomous routine prompt.
  const MacroType = z.enum(["dev", "maintenance", "security", "brainstorming"]);
  const ScheduleRule = z
    .object({
      interval: z.number().int(),
      unit: z.enum(["minutes", "hours", "days", "weeks", "months"]),
      start_at: z.string(),
    })
    .passthrough()
    .nullable();
  const OrchestratorTask = z.object({
    id: z.string(),
    user_id: z.string(),
    session_id: z.string().nullable(),
    name: z.string(),
    lifecycle_stage: Stage,
    macro_task_type: MacroType,
    enabled: z.boolean(),
    created_at: z.string(),
    updated_at: z.string(),
  });
  const OrchestratorRow = z.object({
    id: z.string(),
    task_id: z.string(),
    command: z.string(),
    enabled: z.boolean(),
    schedule_rule: ScheduleRule,
    frequency_label: z.string().nullable(),
    micro_prompt: z.string().nullable(),
    sort_order: z.number().int(),
    created_at: z.string(),
    updated_at: z.string(),
  });
  const TaskWithRows = z.object({
    task: OrchestratorTask.nullable(),
    rows: z.array(OrchestratorRow),
  });

  reg.registerPath({
    method: "get",
    path: "/api/orchestrator-tasks/{sessionId}",
    summary: "Get a session's orchestrator task + its rows (task null if none)",
    ...base,
    request: { params: z.object({ sessionId: z.string() }) },
    responses: {
      200: { description: "Task + rows", ...json(TaskWithRows) },
      401: { description: "Missing or invalid JWT", ...json(Err) },
      404: { description: "Session not found", ...json(Err) },
    },
  });
  reg.registerPath({
    method: "post",
    path: "/api/orchestrator-tasks/{sessionId}",
    summary: "Create the one orchestrator task for a session",
    ...base,
    request: {
      params: z.object({ sessionId: z.string() }),
      body: json(
        z.object({
          lifecycle_stage: Stage.optional(),
          name: z.string().optional(),
          macro_task_type: MacroType.optional(),
        }),
      ),
    },
    responses: {
      201: { description: "Created", ...json(TaskWithRows) },
      401: { description: "Missing or invalid JWT", ...json(Err) },
      404: { description: "Session not found", ...json(Err) },
      409: { description: "Session already has an orchestrator task", ...json(Err) },
    },
  });
  reg.registerPath({
    method: "patch",
    path: "/api/orchestrator-tasks/{taskId}",
    summary: "Update the task's lifecycle stage and/or macro task type",
    ...base,
    request: {
      params: z.object({ taskId: z.string() }),
      // EITHER field (or both); at least one required (route enforces via .refine).
      body: json(
        z.object({
          lifecycle_stage: Stage.optional(),
          macro_task_type: MacroType.optional(),
        }),
      ),
    },
    responses: {
      200: { description: "Updated", ...json(z.object({ task: OrchestratorTask })) },
      400: { description: "Invalid body", ...json(Err) },
      401: { description: "Missing or invalid JWT", ...json(Err) },
      404: { description: "Task not found", ...json(Err) },
    },
  });
  reg.registerPath({
    method: "post",
    path: "/api/orchestrator-tasks/{taskId}/apply-preset",
    summary: "Apply a lifecycle-stage frequency preset to the rows",
    ...base,
    request: {
      params: z.object({ taskId: z.string() }),
      body: json(z.object({ stage: Stage.optional(), overwrite: z.boolean().optional() })),
    },
    responses: {
      200: { description: "Preset applied", ...json(z.object({ result: z.any(), rows: z.array(OrchestratorRow) })) },
      401: { description: "Missing or invalid JWT", ...json(Err) },
      404: { description: "Task not found", ...json(Err) },
    },
  });
  reg.registerPath({
    method: "post",
    path: "/api/orchestrator-tasks/{taskId}/rows",
    summary: "Add a command row or a micro-prompt row",
    ...base,
    request: {
      params: z.object({ taskId: z.string() }),
      body: json(
        z.object({
          command: z.string().optional(),
          micro_prompt: z.string().optional(),
          enabled: z.boolean().optional(),
          frequency_label: z.string().optional(),
          schedule_rule: ScheduleRule.optional(),
          sort_order: z.number().int().optional(),
        }),
      ),
    },
    responses: {
      201: { description: "Created", ...json(z.object({ row: OrchestratorRow })) },
      400: { description: "Invalid body", ...json(Err) },
      401: { description: "Missing or invalid JWT", ...json(Err) },
      404: { description: "Task not found", ...json(Err) },
    },
  });
  reg.registerPath({
    method: "patch",
    path: "/api/orchestrator-tasks/rows/{rowId}",
    summary: "Update a row (enabled / frequency / schedule_rule / micro_prompt / sort_order)",
    ...base,
    request: {
      params: z.object({ rowId: z.string() }),
      body: json(
        z.object({
          enabled: z.boolean().optional(),
          frequency_label: z.string().nullable().optional(),
          micro_prompt: z.string().nullable().optional(),
          schedule_rule: ScheduleRule.optional(),
          sort_order: z.number().int().optional(),
        }),
      ),
    },
    responses: {
      200: { description: "Updated", ...json(z.object({ row: OrchestratorRow })) },
      400: { description: "Invalid body", ...json(Err) },
      401: { description: "Missing or invalid JWT", ...json(Err) },
      404: { description: "Row not found", ...json(Err) },
    },
  });
  reg.registerPath({
    method: "delete",
    path: "/api/orchestrator-tasks/rows/{rowId}",
    summary: "Delete a row",
    ...base,
    request: { params: z.object({ rowId: z.string() }) },
    responses: {
      200: { description: "Deleted", ...json(z.object({ ok: z.boolean() })) },
      401: { description: "Missing or invalid JWT", ...json(Err) },
      404: { description: "Row not found", ...json(Err) },
    },
  });
  reg.registerPath({
    method: "post",
    path: "/api/orchestrator-tasks/{taskId}/rows/reorder",
    summary: "Bulk-reorder a task's rows by id",
    ...base,
    request: {
      params: z.object({ taskId: z.string() }),
      body: json(z.object({ ordered_ids: z.array(z.string()) })),
    },
    responses: {
      200: { description: "Reordered", ...json(z.object({ rows: z.array(OrchestratorRow) })) },
      400: { description: "Invalid body", ...json(Err) },
      401: { description: "Missing or invalid JWT", ...json(Err) },
      404: { description: "Task not found", ...json(Err) },
    },
  });
}
// ── Scheduled tasks: GSD template catalog (read-only) ───────────────────────
// Documented twin of the plain-Hono `GET /api/tasks/templates` in `./tasks.ts`.
// The plain route serves traffic; this declaration only contributes to the
// spec. The static catalog lives in `hub/src/scheduler/task-templates.ts`.

const TaskTemplateSchema = z.object({
  id: z.enum(["gsd_run", "gsd_audit", "gsd_review", "gsd_plan"]),
  label: z.string(),
  description: z.string(),
  promptTemplate: z.string(),
  taskType: z.literal("dev"),
  defaultCron: z.string(),
  cadenceLabel: z.string(),
  requiredInputs: z.array(z.enum(["target_session", "cadence"])),
  guardrails: z.object({
    planFirst: z.boolean(),
    autoMerge: z.boolean(),
    inheritCostCap: z.literal(true),
  }),
  defaultPostRunActions: z.array(
    z.object({
      type: z.enum(["notify_telegram", "github_issue"]),
      on: z.enum(["success", "failure", "always"]),
      config: z.record(z.any()),
    }),
  ),
  category: z.literal("gsd"),
});

const taskTemplatesRoute = createRoute({
  method: "get",
  path: "/api/tasks/templates",
  tags: ["Tasks"],
  summary: "Predefined GSD scheduled-task templates",
  description:
    "Returns the static, read-only catalog of GSD task templates (Run dev, Audit, Review PRs, Plan). A template pre-fills a normal scheduled-task CREATE — it is sugar over the existing payload (no new table). Each carries an injected GSD slash prompt, default cadence, guardrails (non-bypassable cost cap, plan-first), and default post-run actions.",
  security: [{ bearerAuth: [] }],
  responses: {
    200: {
      description: "GSD template catalog",
      content: {
        "application/json": {
          schema: z.object({ templates: z.array(TaskTemplateSchema) }),
        },
      },
    },
    401: {
      description: "Missing or invalid session",
      content: { "application/json": { schema: z.object({ error: z.string() }) } },
    },
  },
});

openapi.use("/api/tasks/*", authMiddleware);
openapi.openapi(taskTemplatesRoute, (c) => {
  return c.json({ templates: TASK_TEMPLATES }, 200);
});

// ── Receipts (Milestone GOV) ─────────────────────────────────────────────────
// Spec-only registration; `./receipts.ts` serves traffic.
{
  const Err = { content: { "application/json": { schema: z.object({ error: z.string() }) } } };
  openapi.openAPIRegistry.registerPath({
    method: "get",
    path: "/api/receipts",
    tags: ["automation"],
    summary: "What automation did for the caller, newest first",
    description:
      "Read-only feed over the existing automation ledgers: automated turns, auto-dev runs, self-heal attempts, " +
      "client-site work, scheduled-task checks, limits reached, and automation stops and resumes. " +
      "A global stop never says who engaged it or why.",
    security: [{ bearerAuth: [] }],
    request: {
      query: z.object({
        kinds: z.string().optional().openapi({ description: `Comma list of: ${RECEIPT_KINDS.join(", ")} (default all)` }),
        days: z.coerce.number().int().min(1).max(RECEIPTS_MAX_DAYS).optional().openapi({ description: "Window in days (default 30), cut to the audit retention (365)" }),
        before: z.string().optional().openapi({ description: "`next_cursor` of the previous page" }),
        limit: z.coerce.number().int().min(1).max(200).optional().openapi({ description: "Page size (default 50)" }),
      }),
    },
    responses: {
      200: {
        description: "One page. `counts` (receipts per kind in the window) is on the first page only.",
        content: {
          "application/json": {
            schema: z.object({
              receipts: z.array(
                z.object({
                  id: z.string(),
                  kind: z.enum(RECEIPT_KINDS),
                  at: z.string(),
                  subject: z.string().nullable(),
                  status: z.string().nullable(),
                  detail: z.string().nullable(),
                  repo: z.string().nullable(),
                  url: z.string().nullable(),
                  session_id: z.string().nullable(),
                  session_name: z.string().nullable(),
                  task_id: z.string().nullable(),
                  task_name: z.string().nullable(),
                }),
              ),
              next_cursor: z.string().nullable(),
              counts: z.record(z.string(), z.number()).optional(),
            }),
          },
        },
      },
      400: { description: "Invalid query parameters", ...Err },
      401: { description: "Missing or invalid session", ...Err },
    },
  });
}

openapi.openAPIRegistry.registerPath({
  method: "get",
  path: "/api/receipts/export",
  tags: ["automation"],
  summary: "Download the caller's receipts as CSV",
  description:
    `The audit export: the same rows and tenant scope as GET /api/receipts, newest first, at most ${RECEIPTS_EXPORT_MAX_ROWS} rows. ` +
    "The X-Receipts-Truncated header is set when older rows did not fit.",
  security: [{ bearerAuth: [] }],
  request: {
    query: z.object({
      kinds: z.string().optional().openapi({ description: `Comma list of: ${RECEIPT_KINDS.join(", ")} (default all)` }),
      days: z.coerce.number().int().min(1).max(RECEIPTS_MAX_DAYS).optional().openapi({ description: "Window in days (default 90), cut to the audit retention (365)" }),
    }),
  },
  responses: {
    200: { description: "CSV file", content: { "text/csv": { schema: z.string() } } },
    400: { description: "Invalid query parameters", content: { "application/json": { schema: z.object({ error: z.string() }) } } },
    401: { description: "Missing or invalid session", content: { "application/json": { schema: z.object({ error: z.string() }) } } },
  },
});

openapi.openAPIRegistry.registerPath({
  method: "get",
  path: "/api/usage/history",
  tags: ["automation"],
  summary: "The caller's tokens and estimated cost per day",
  description:
    "The spend ledger over time, newest first, bucketed in the account's time zone. Days with no usage are absent. " +
    "cost_usd is a list-price estimate, not billed dollars.",
  security: [{ bearerAuth: [] }],
  request: {
    query: z.object({
      days: z.coerce.number().int().min(1).max(366).optional().openapi({ description: "Window in days (default 30)" }),
    }),
  },
  responses: {
    200: {
      description: "Days with usage",
      content: {
        "application/json": {
          schema: z.object({
            timezone: z.string(),
            cost_is_estimate: z.boolean(),
            days: z.array(z.object({ day: z.string(), tokens: z.number(), cost_usd: z.number() })),
          }),
        },
      },
    },
    400: { description: "Invalid query parameters", content: { "application/json": { schema: z.object({ error: z.string() }) } } },
    401: { description: "Missing or invalid session", content: { "application/json": { schema: z.object({ error: z.string() }) } } },
  },
});

const accountCap = z.number().int().positive().nullable();
const accountCapsView = z.object({
  daily_tokens: accountCap,
  lifetime_injects: accountCap,
  today_tokens: z.number(),
  hub: z.object({ daily_tokens: accountCap, lifetime_injects: z.number() }),
});
for (const method of ["get", "put"] as const) {
  openapi.openAPIRegistry.registerPath({
    method,
    path: "/api/automation/caps",
    tags: ["automation"],
    summary: method === "get" ? "The caller's own automation caps" : "Set the caller's own automation caps",
    description:
      "daily_tokens refuses new automated work once today's tokens reach it (over_account_token_cap); " +
      "lifetime_injects lowers the lifetime counter cap. null = not set. They only lower the hub's limits and never stop running work.",
    security: [{ bearerAuth: [] }],
    ...(method === "put"
      ? { request: { body: { content: { "application/json": { schema: z.object({ daily_tokens: accountCap, lifetime_injects: accountCap }) } } } } }
      : {}),
    responses: {
      200: { description: "Caps", content: { "application/json": { schema: accountCapsView } } },
      400: { description: "invalid_input or above_hub_cap", content: { "application/json": { schema: z.object({ error: z.string() }) } } },
      401: { description: "Missing or invalid session", content: { "application/json": { schema: z.object({ error: z.string() }) } } },
    },
  });
}

// ── Orchestrator run-log (OBSRV-01 / RUNLOG-01/02) ──────────────────────────
// Spec-only registration — the plain-Hono router in `./orchestrator.ts` serves
// traffic. This contributes to the OpenAPI spec without duplicating handler logic.
{
  const RunLogItem = z.object({
    id: z.string(),
    session_id: z.string(),
    repo_key: z.string().nullable(),
    command: z.string(),
    decision_rationale: z.string().nullable(),
    outcome: z.string().nullable(),
    gap_dimension: z.string().nullable(),
    pr_url: z.string().nullable(),
    reviewer_verdict: z.string().nullable(),
    deploy_verify_result: z.string().nullable(),
    created_at: z.string(),
  });
  const reg = openapi.openAPIRegistry;
  reg.registerPath({
    method: "get",
    path: "/api/orchestrator/run-log",
    tags: ["orchestrator"],
    summary: "Paginated run-log for the authenticated user",
    description:
      "Returns routine_run_log rows scoped to the authenticated user, newest first. " +
      "Pass `session_id` to narrow to a single session; omit for all sessions. " +
      "Read-only — zero impact on the dispatch path, gates, or caps.",
    security: [{ bearerAuth: [] }],
    request: {
      query: z.object({
        limit: z.coerce.number().int().min(1).max(200).default(50).optional()
          .openapi({ description: "Page size (1–200, default 50)" }),
        offset: z.coerce.number().int().min(0).default(0).optional()
          .openapi({ description: "Row offset for pagination (default 0)" }),
        session_id: z.string().optional()
          .openapi({ description: "Filter to a single session (must belong to the authenticated user)" }),
      }),
    },
    responses: {
      200: {
        description: "Paginated run-log entries",
        content: {
          "application/json": {
            schema: z.object({
              items: z.array(RunLogItem),
              limit: z.number(),
              offset: z.number(),
            }),
          },
        },
      },
      400: {
        description: "Invalid query parameters",
        content: { "application/json": { schema: z.object({ error: z.string() }) } },
      },
      401: {
        description: "Missing or invalid session",
        content: { "application/json": { schema: z.object({ error: z.string() }) } },
      },
    },
  });
}

// ── Feedback intake (Option A) — public end-user feedback webhook ───────────
// Spec-only registration. The plain-Hono router in `./feedback-webhook.ts`
// serves traffic (mounted public, BEFORE the JWT catch-all); this only
// contributes to the OpenAPI spec. No security scheme — the URL :token IS the
// credential.
{
  const json = (schema: any) => ({ content: { "application/json": { schema } } });
  const reg = openapi.openAPIRegistry;
  reg.registerPath({
    method: "post",
    path: "/api/feedback/{token}",
    tags: ["feedback"],
    summary: "Submit end-user feedback (screenshot + description) into the bound session",
    description:
      "Public, unauthenticated-by-design. The opaque `fb_` token in the URL IS the credential (SHA-256-hashed lookup against feedback_keys). Accepts a bug description, optional screenshot (base64 data-URI), page URL, and captured console errors, and dispatches them into the app's bound remo-code session via the shared cost-capped dispatch pipeline. Bounded by per-token + per-IP rate limits and the non-bypassable daily cost cap.",
    request: {
      params: z.object({ token: z.string().openapi({ example: "fb_AbC123..." }) }),
      body: json(
        z.object({
          comment: z.string().min(1).max(5000).openapi({ description: "Required bug/feedback description." }),
          screenshot: z.string().optional().openapi({ description: "Optional base64 data-URI image (image/png|jpeg|gif|webp), ≤~10MB." }),
          page_url: z.string().optional(),
          console_errors: z.string().max(20000).optional(),
        }),
      ),
    },
    responses: {
      202: { description: "Accepted + dispatched (fire-and-forget)", ...json(z.object({ ok: z.boolean(), status: z.string() })) },
      400: { description: "Missing/invalid comment or screenshot", ...json(z.object({ error: z.string() })) },
      403: { description: "Feedback key disabled", ...json(z.object({ error: z.string() })) },
      404: { description: "Unknown token", ...json(z.object({ error: z.string() })) },
      413: { description: "Payload too large (comment/screenshot/console_errors cap)", ...json(z.object({ error: z.string() })) },
      429: { description: "Rate limited (per-token or per-IP)", ...json(z.object({ error: z.string() })) },
    },
  });
}

// ── Cloud sessions (docs/cloud-sessions.md) ─────────────────────────────────
// Spec-only registration; `./cloud-hook.ts` and `./sessions.ts` (plain Hono) serve traffic.
{
  const Err = z.object({ error: z.string() });
  const json = (schema: any) => ({ content: { "application/json": { schema } } });
  const reg = openapi.openAPIRegistry;
  const tokens = z.number().int().nonnegative().optional();
  reg.registerPath({
    method: "post",
    path: "/api/cloud-hook/reply",
    tags: ["cloud-sessions"],
    security: [{ apiKeyAuth: [] }],
    summary: "Post a claude.ai cloud session's finished turn into its linked remo session",
    description:
      "Called by the remo Stop hook (tools/cloud-hook/remo-cloud-stop-hook.mjs) running INSIDE a claude.ai cloud session. Auth: api_key Bearer whose scopes EXPLICITLY include `cloud:hook` (a legacy NULL-scopes key is refused). An unknown cloud_session_id is auto-linked to a new remo session. The text is stored as an assistant message (data, never instructions); reported usage is recorded in token_usage (runner_type='cloud') and counts against the owner's daily cost + token caps.",
    request: {
      body: json(
        z.object({
          cloud_session_id: z.string().openapi({ example: "cse_01ABC..." }),
          text: z.string().min(1).max(200000),
          model: z.string().max(100).nullish(),
          usage: z
            .object({ input_tokens: tokens, output_tokens: tokens, cache_creation_input_tokens: tokens, cache_read_input_tokens: tokens })
            .nullish(),
        }),
      ),
    },
    responses: {
      202: {
        description: "Stored and broadcast",
        ...json(z.object({ ok: z.boolean(), session_id: z.string(), message_id: z.string(), linked: z.boolean() })),
      },
      400: { description: "Invalid JSON or body", ...json(Err) },
      401: { description: "Missing/unknown api key", ...json(Err) },
      403: { description: "Key lacks the explicit cloud:hook scope", ...json(z.object({ error: z.string(), required: z.string() })) },
      413: { description: "Body over 512KB", ...json(Err) },
      429: { description: "Rate limited", ...json(Err) },
    },
  });
  reg.registerPath({
    method: "post",
    path: "/api/sessions/cloud",
    tags: ["cloud-sessions"],
    security: [{ bearerAuth: [] }],
    summary: "Link a claude.ai cloud session to a remo session",
    description:
      "Accepts a bare `cse_…`/`session_…` id or a claude.ai/code URL. Idempotent: re-linking returns the existing session (200). Messages sent to the linked session are queued into the cloud session via a supervisor's `claude -p --cloud <id>`.",
    request: {
      body: json(z.object({ cloud_session_id: z.string().max(500), name: z.string().min(1).max(100).optional() })),
    },
    responses: {
      200: { description: "Already linked", ...json(z.object({ session_id: z.string(), name: z.string(), cloud_session_id: z.string(), created: z.boolean() })) },
      201: { description: "Linked (new session)", ...json(z.object({ session_id: z.string(), name: z.string(), cloud_session_id: z.string(), created: z.boolean() })) },
      400: { description: "Invalid input or cloud session id", ...json(Err) },
    },
  });
}

// ── /api/ext — external session-ask API (milestone ASK) ─────────────────────
// Spec-only registration; `./ext.ts` (plain Hono) serves traffic. Auth is an
// api_key Bearer (`apiKeyAuth`), NOT the cookie/JWT session. See docs/session-ask.md.
{
  const Err = z.object({ error: z.string(), detail: z.string().optional() });
  const json = (schema: any) => ({ content: { "application/json": { schema } } });
  const reg = openapi.openAPIRegistry;
  const base = { tags: ["ext"], security: [{ apiKeyAuth: [] as string[] }] };
  const SessionParam = z.object({
    id: z.string().openapi({
      param: { name: "id", in: "path" },
      description: "Session id, repo_ident (github://owner/repo | path://<abs>), or repo name",
      example: "github://finedesignz/remo-code",
    }),
  });
  const Ask = z.object({
    ask_id: z.string(),
    status: z.enum(["queued", "dispatched", "answered", "timeout", "skipped", "failed"]),
    answer: z.string().nullable(),
    confidence: z.string().nullable(),
    evidence: z.array(z.string()).nullable(),
    reason: z.string().nullable().openapi({
      description:
        "Why a non-answered ask ended that way — e.g. over_daily_cost_cap, over_daily_token_cap, over_ask_rate, automation_blocked_on_pty:external-ask (governedAutomationPtyGate -- an external actor is never eligible to drive a pty-interactive session), session_offline, ask_timeout.",
    }),
    raw_reply: z.string().nullable(),
    created_at: z.string(),
    answered_at: z.string().nullable(),
  });

  reg.registerPath({
    method: "get",
    path: "/api/ext/sessions",
    summary: "List the caller's sessions (FREE — zero tokens)",
    ...base,
    responses: {
      200: {
        description: "Sessions",
        ...json(
          z.object({
            sessions: z.array(
              z.object({
                id: z.string(),
                name: z.string(),
                repo_ident: z.string().nullable(),
                project_dir: z.string().nullable(),
                runner_type: z.string(),
                active: z.boolean(),
                last_activity: z.string().nullable(),
              }),
            ),
          }),
        ),
      },
      401: { description: "Missing/invalid api key", ...json(Err) },
      403: { description: "Key lacks the ext:read scope", ...json(Err) },
    },
  });

  reg.registerPath({
    method: "get",
    path: "/api/ext/sessions/{id}/transcript",
    summary: "Tail of the session's on-disk CLI transcript (FREE — zero tokens, no PTY write)",
    description:
      "Proxied to the supervisor host's allowlisted READ-ONLY `session_transcript_tail` command. Works for pty-interactive sessions too. Byte-capped.",
    ...base,
    request: {
      params: SessionParam,
      query: z.object({ tail: z.coerce.number().int().min(1).max(200).optional() }),
    },
    responses: {
      200: {
        description: "Transcript tail",
        ...json(
          z.object({
            session_id: z.string(),
            turns: z.array(z.object({ role: z.string(), text: z.string() })),
            truncated: z.boolean(),
          }),
        ),
      },
      401: { description: "Missing/invalid api key", ...json(Err) },
      404: { description: "No such session", ...json(Err) },
      409: { description: "Session has no project_dir", ...json(Err) },
      502: { description: "Supervisor could not read the transcript", ...json(Err) },
      503: { description: "No (or ambiguous) online supervisor for this user", ...json(Err) },
    },
  });

  reg.registerPath({
    method: "get",
    path: "/api/ext/sessions/{id}/memory",
    summary: "The session project's memory files (FREE — zero tokens, no PTY write)",
    ...base,
    request: { params: SessionParam },
    responses: {
      200: {
        description: "Memory files",
        ...json(
          z.object({
            session_id: z.string(),
            files: z.array(z.object({ name: z.string(), content: z.string() })),
            truncated: z.boolean(),
          }),
        ),
      },
      401: { description: "Missing/invalid api key", ...json(Err) },
      404: { description: "No such session", ...json(Err) },
      502: { description: "Supervisor could not read memory", ...json(Err) },
      503: { description: "No (or ambiguous) online supervisor", ...json(Err) },
    },
  });

  reg.registerPath({
    method: "get",
    path: "/api/ext/sessions/{id}/state",
    summary: "Cheap status roll-up for a session (FREE)",
    ...base,
    request: { params: SessionParam },
    responses: {
      200: {
        description: "State",
        ...json(
          z.object({
            session_id: z.string(),
            repo_ident: z.string().nullable(),
            runner_type: z.string(),
            active: z.boolean(),
            status: z.string(),
            last_activity: z.string().nullable(),
            last_assistant_message_at: z.string().nullable(),
            open_session_runs: z.number().int(),
          }),
        ),
      },
      401: { description: "Missing/invalid api key", ...json(Err) },
      404: { description: "No such session", ...json(Err) },
    },
  });

  reg.registerPath({
    method: "post",
    path: "/api/ext/sessions/{id}/ask",
    summary: "Ask the session a question (PAID — spends tokens)",
    description:
      "Dispatches a short-lived stream-json ask-session bound to the target's project_dir (the human's PTY is NEVER written to). Rides the non-bypassable daily cost cap + daily token cap + human-only-PTY guard + per-key ask-rate ceiling. `wait_ms` long-polls up to 120s; on expiry poll the ask endpoint.",
    ...base,
    request: {
      params: SessionParam,
      body: json(
        z.object({
          question: z.string().min(1).max(8000),
          context: z.string().max(8000).optional(),
          wait_ms: z.number().int().min(0).max(120000).default(0).optional(),
          include_transcript: z.boolean().optional(),
          include_memory: z.boolean().optional(),
        }),
      ),
    },
    responses: {
      202: { description: "Ask created (answer inline when the long-poll caught it)", ...json(Ask) },
      400: { description: "Invalid body", ...json(Err) },
      401: { description: "Missing/invalid api key", ...json(Err) },
      403: { description: "Key lacks the ext:ask scope", ...json(Err) },
      404: { description: "No such session", ...json(Err) },
      409: { description: "No stream-json ask session for this project_dir", ...json(Err) },
    },
  });

  // ext:launch (gsd-console Phase 8): start/stop an EXISTING session. Exact session id only
  // (no repo_ident / bare-name matching), no request body.
  const LaunchParam = z.object({
    id: z.string().openapi({
      param: { name: "id", in: "path" },
      description: "Exact session id owned by the key's user (no repo_ident or repo-name matching)",
    }),
  });
  const LaunchRefusal = z.object({
    error: z.enum([
      "already_online",
      "use_orchestrator_start",
      "supervisor_offline",
      "supervisor_ambiguous",
      "no_project_dir",
      "automation_halted",
      "session_handle_unsupported",
    ]),
    scope: z.string().optional().openapi({ description: "automation_halted only: global | user | session" }),
    detail: z.string().optional(),
  });
  const MissingScope = z.object({
    error: z.literal("insufficient_scope"),
    required: z.enum(["ext:read", "ext:launch"]),
  });

  reg.registerPath({
    method: "post",
    path: "/api/ext/sessions/{id}/launch",
    summary: "Start an existing offline session (requires ext:read + explicit ext:launch)",
    description:
      "Launches the session's runner on its supervisor through the shared machine-caller primitive: the automation kill switch is consulted first and again immediately before the send, the supervisor is pinned by the session's hostname, and the concurrency slot is reserved atomically. No body: no prompt, path, branch or CLI kind is accepted. The `ext:launch` scope is EXPLICIT-only (a legacy NULL-scope key never has it). Audited as `ext_launch` with actor `external-launch`.",
    ...base,
    request: { params: LaunchParam },
    responses: {
      202: {
        description: "Launch dispatched to the supervisor",
        ...json(z.object({ launching: z.literal(true), run_id: z.string() })),
      },
      401: { description: "Missing/invalid api key", ...json(Err) },
      403: { description: "Key lacks ext:read or an explicit ext:launch", ...json(MissingScope) },
      404: { description: "No such session for this key's user", ...json(Err) },
      409: { description: "Refused (already online, orchestrator, no supervisor, ambiguous supervisor, no project dir, automation halted, supervisor too old for an additional session)", ...json(LaunchRefusal) },
      429: {
        description: "Supervisor concurrency cap reached, or the /api/ext rate limit (30/min)",
        ...json(z.object({ error: z.string(), running: z.number().int().optional(), cap: z.number().int().optional() })),
      },
      500: { description: "Internal error", ...json(Err) },
      503: { description: "The session.start could not be sent to the supervisor", ...json(Err) },
    },
  });

  reg.registerPath({
    method: "post",
    path: "/api/ext/sessions/{id}/stop",
    summary: "Stop a session, keeping its row (requires ext:read + explicit ext:launch)",
    description:
      "The human Disconnect, shared: shutdown sent to the runner, open runs ended with the user-disconnect reason (so the orphan-resume path never restarts it), status offline, row kept. Idempotent. Never blocked by the automation kill switch. Audited as `ext_stop` with actor `external-launch`.",
    ...base,
    request: { params: LaunchParam },
    responses: {
      200: {
        description: "Stopped; `already_offline` is true when there was nothing to stop",
        ...json(z.object({ stopped: z.literal(true), already_offline: z.literal(true).optional() })),
      },
      401: { description: "Missing/invalid api key", ...json(Err) },
      403: { description: "Key lacks ext:read or an explicit ext:launch", ...json(MissingScope) },
      404: { description: "No such session for this key's user", ...json(Err) },
      409: { description: "Orchestrator session (use POST /api/orchestrator/start)", ...json(z.object({ error: z.literal("use_orchestrator_start") })) },
    },
  });

  reg.registerPath({
    method: "get",
    path: "/api/ext/sessions/{id}/ask/{ask_id}",
    summary: "Poll an ask (no new tokens)",
    ...base,
    request: {
      params: SessionParam.extend({
        ask_id: z.string().openapi({ param: { name: "ask_id", in: "path" } }),
      }),
    },
    responses: {
      200: { description: "Ask", ...json(Ask) },
      401: { description: "Missing/invalid api key", ...json(Err) },
      404: { description: "No such ask", ...json(Err) },
    },
  });

  // ── Milestone WORK: inbound-email → repo agent → QC → gated publish ────────
  const Work = z
    .object({
      work_id: z.string(),
      session_id: z.string().optional(),
      status: z.enum([
        "queued",
        "dispatched",
        "verifying",
        "completed",
        "qc_failed",
        "needs_human",
        "timeout",
        "skipped",
        "failed",
      ]),
      summary: z.string().nullable(),
      branch: z.string().nullable().openapi({
        description: "The branch the agent pushed. Its authority ends here — it does not deploy, publish or merge.",
      }),
      files_changed: z.array(z.string()).openapi({
        description: "HUB-OBSERVED — derived from the branch diff, not from the agent's claimed file list.",
      }),
      commit_shas: z.array(z.string()),
      hub_qc: z.unknown().nullable().openapi({
        description:
          "HUB-OBSERVED evidence: the diff-scope check (every file under work_sites.site_dir), the real build exit code, and the hub's own HTTPS probe. This — not the agent — gates the publish.",
      }),
      agent_self_check: z.unknown().nullable().openapi({
        description: "The agent's self-report. ADVISORY metadata only; never the basis of a publish decision.",
      }),
      deploy_status: z.string().nullable().openapi({
        description: "not_permitted | qc_failed | branch_moved_after_qc | merge_failed | deploy_failed | live_probe_failed | published",
      }),
      diff_url: z.string().nullable(),
      pr_url: z.string().nullable(),
      preview_url: z.string().nullable(),
      published: z.boolean().openapi({
        description:
          "TRUE only when the HUB ITSELF performed the deploy (site.auto_publish AND hub-verified diff-scope AND hub-verified build AND hub-verified 2xx probe). The agent cannot set it; finalizeWork also ANDs it with the site flag in SQL as a backstop.",
      }),
      live_url: z.string().nullable(),
      blocker: z.string().nullable().openapi({
        description: "e.g. suspected_injection, unparseable_reply, or why a human is needed.",
      }),
      reason: z.string().nullable().openapi({
        description:
          "Why a non-terminal-success work item ended that way — over_daily_cost_cap, over_daily_token_cap, over_work_rate, repo_not_allowlisted, automation_blocked_on_pty:external-work (governedAutomationPtyGate -- an external actor is never eligible to drive a pty-interactive session), session_offline, work_timeout.",
      }),
      auto_publish: z.boolean(),
      repo_ident: z.string(),
      site_key: z.string(),
    })
    .openapi("ExtWork");

  reg.registerPath({
    method: "post",
    path: "/api/ext/work",
    summary: "Inbound client request → repo agent → QC → GATED publish (PAID — writes code)",
    description:
      "Points an UNTRUSTED inbound client email at the repo's stream-json session. THE AGENT PROPOSES, THE HUB DISPOSES: the agent's authority ends at a pushed `work/<id>` branch (it has no deploy credentials and is not even told whether the site auto-publishes). The HUB then verifies the branch diff touches ONLY `work_sites.site_dir`, runs the build itself, probes the site over real HTTPS, and performs the merge + deploy itself — only when the site carries `auto_publish=true`. Entry containment (all default-OFF): the repo must be in `work_repo_allowlist` (403 otherwise — no dispatch, no spend); the site must exist in `work_sites`; `source.from` must match that site's `client_emails` (403 `unknown_sender`). Rides the non-bypassable daily cost + token caps, the human-only-PTY guard, and a per-user work-rate ceiling (REMO_WORK_MAX_PER_HOUR, default 4).",
    ...base,
    request: {
      body: json(
        z.object({
          repo: z.string().min(1),
          site: z.string().min(1),
          request_text: z.string().min(1).max(20000),
          source: z.object({
            kind: z.literal("email"),
            from: z.string().min(1).max(320),
            subject: z.string().max(2000).optional(),
            message_id: z.string().max(998).optional(),
          }),
          wait_ms: z.number().int().min(0).max(120000).default(0).optional(),
        }),
      ),
    },
    responses: {
      202: { description: "Work item created", ...json(Work) },
      400: { description: "Invalid body", ...json(Err) },
      401: { description: "Missing/invalid api key", ...json(Err) },
      403: {
        description:
          "Key lacks the ext:work scope, OR repo_not_allowlisted, OR unknown_site, OR unknown_sender — no dispatch, no spend.",
        ...json(Err),
      },
      404: { description: "No session for that repo", ...json(Err) },
      409: { description: "No stream-json session for this project_dir", ...json(Err) },
    },
  });

  reg.registerPath({
    method: "get",
    path: "/api/ext/work/{work_id}",
    summary: "Poll a work item (no new tokens)",
    ...base,
    request: {
      params: z.object({
        work_id: z.string().openapi({ param: { name: "work_id", in: "path" } }),
      }),
    },
    responses: {
      200: { description: "Work item", ...json(Work) },
      401: { description: "Missing/invalid api key", ...json(Err) },
      404: { description: "No such work item", ...json(Err) },
    },
  });
}

// ── /api/corch + /api/ext/corch — central orchestrator queue (milestone CORCH) ─────────────
// Spec-only registration; `../corch/routes.ts` serves traffic. Flag REMO_CORCH_ENABLED (default OFF):
// with it OFF these routes only store and list rows. See docs/corch.md.
{
  const Err = z.object({ error: z.string(), detail: z.string().optional() });
  const json = (schema: any) => ({ content: { "application/json": { schema } } });
  const reg = openapi.openAPIRegistry;
  const cookie = { tags: ["corch"], security: [{ bearerAuth: [] as string[] }] };
  const extBase = { tags: ["corch"], security: [{ apiKeyAuth: [] as string[] }] };
  const body = (schema: any) => ({ body: { content: { "application/json": { schema } } } });
  const Project = z
    .object({
      id: z.string(),
      repo_ident: z.string(),
      priority: z.number().int(),
      daily_token_budget: z.union([z.number(), z.string()]),
      enabled: z.boolean(),
      accept_external: z.boolean(),
    })
    .openapi("CorchProject");
  const Item = z
    .object({
      id: z.string(),
      project_id: z.string(),
      source: z.enum(["manual", "gsd_console", "aaf", "memlog"]),
      source_ref: z.string(),
      title: z.string(),
      status: z.enum(["queued", "running", "pr_open", "done", "blocked", "cancelled"]),
      wait_reason: z.string().nullable(),
      attempts: z.number().int(),
      branch: z.string(),
    })
    .openapi("CorchWorkItem");
  const common = { 401: { description: "Not authenticated", ...json(Err) } };
  const WorkFields = {
    title: z.string().min(1).max(500),
    body: z.string().max(20000).optional(),
    priority: z.number().int().optional(),
  };

  reg.registerPath({
    method: "post", path: "/api/corch/projects", summary: "Enroll a github:// repo with the central orchestrator", ...cookie,
    request: body(z.object({
      repo_ident: z.string(),
      priority: z.number().int().optional(),
      daily_token_budget: z.number().int().positive().optional(),
      enabled: z.boolean().optional(),
      accept_external: z.boolean().optional(),
    })),
    responses: {
      201: { description: "Created", ...json(z.object({ project: Project, created: z.literal(true) })) },
      200: { description: "Already enrolled", ...json(z.object({ project: Project, created: z.literal(false) })) },
      400: { description: "Invalid body or repo_ident (path_ident_not_supported for path://)", ...json(Err) },
      ...common,
    },
  });
  reg.registerPath({
    method: "get", path: "/api/corch/projects", summary: "List the caller's enrolled projects", ...cookie,
    responses: { 200: { description: "Projects", ...json(z.object({ projects: z.array(Project) })) }, ...common },
  });
  reg.registerPath({
    method: "patch", path: "/api/corch/projects/{id}", summary: "Update priority, budget, enabled or accept_external", ...cookie,
    request: {
      params: z.object({ id: z.string().openapi({ param: { name: "id", in: "path" } }) }),
      ...body(z.object({
        priority: z.number().int().optional(),
        daily_token_budget: z.number().int().positive().optional(),
        enabled: z.boolean().optional(),
        accept_external: z.boolean().optional(),
      })),
    },
    responses: {
      200: { description: "Updated", ...json(z.object({ project: Project })) },
      400: { description: "Invalid body", ...json(Err) },
      404: { description: "No such project for this user", ...json(Err) },
      ...common,
    },
  });
  reg.registerPath({
    method: "post", path: "/api/corch/work-items", summary: "Enqueue a manual work item (idempotent on source_ref)", ...cookie,
    request: body(z.object({ project_id: z.string().uuid(), ...WorkFields, source_ref: z.string().min(1).max(200).optional() })),
    responses: {
      201: { description: "Created", ...json(z.object({ item: Item, created: z.literal(true) })) },
      200: { description: "Already enqueued", ...json(z.object({ item: Item, created: z.literal(false) })) },
      400: { description: "Invalid body", ...json(Err) },
      404: { description: "No such project for this user", ...json(Err) },
      ...common,
    },
  });
  reg.registerPath({
    method: "get", path: "/api/corch/work-items", summary: "List the caller's work items (limit 200, newest first)", ...cookie,
    request: { query: z.object({ status: z.enum(["queued", "running", "pr_open", "done", "blocked", "cancelled"]).optional() }) },
    responses: {
      200: { description: "Items", ...json(z.object({ items: z.array(Item) })) },
      400: { description: "Invalid status", ...json(Err) },
      ...common,
    },
  });
  // CORCH-11: status view, pause/resume, item priority and cancel (cookie only).
  const idParam = z.object({ id: z.string().openapi({ param: { name: "id", in: "path" } }) });
  reg.registerPath({
    method: "get", path: "/api/corch/queue", summary: "Queue view: projects, items, live runs, quota accounts, pause flag", ...cookie,
    description:
      "Read model shared with the `corch_queue` WebSocket event and the Telegram `/queue` summary. Works with REMO_CORCH_ENABLED off (it only reads). Items omit `body`.",
    responses: {
      200: {
        description: "Snapshot",
        ...json(z.object({
          paused: z.boolean(),
          max_concurrent_runs: z.number().int(),
          counts: z.record(z.string(), z.number().int()),
          projects: z.array(z.object({ id: z.string(), repo_ident: z.string(), priority: z.number().int(), enabled: z.boolean(), aaf_provision_status: z.string() })),
          items: z.array(z.object({ id: z.string(), project_id: z.string(), repo_ident: z.string(), title: z.string(), source: z.string(), priority: z.number().int(), status: z.string(), wait_reason: z.string().nullable(), not_before: z.string().nullable(), attempts: z.number().int(), pr_url: z.string().nullable(), created_at: z.string() })),
          live_runs: z.array(z.object({ id: z.string(), work_item_id: z.string(), repo_ident: z.string(), status: z.string(), account_slot: z.string().nullable(), supervisor_id: z.string().nullable(), started_at: z.string(), heartbeat_at: z.string(), age_seconds: z.number().int() })),
          quota_accounts: z.array(z.object({ account_id: z.string(), slot: z.string().nullable(), eligible: z.boolean(), reason: z.string().nullable(), not_before: z.string().nullable(), five_h_pct: z.number().nullable(), seven_d_pct: z.number().nullable() })),
          generated_at: z.string(),
        })),
      },
      500: { description: "queue_unavailable", ...json(Err) },
      ...common,
    },
  });
  reg.registerPath({
    method: "patch", path: "/api/corch/settings", summary: "Pause or resume dispatch; set the concurrent-run cap", ...cookie,
    description:
      "`paused: true` stops NEW dispatch (live runs continue); it is distinct from the automation kill switch. `paused: false` triggers one evaluation (a no-op with the flag off).",
    request: body(z.object({ paused: z.boolean().optional(), max_concurrent_runs: z.number().int().min(1).max(32).optional() })),
    responses: {
      200: { description: "Updated", ...json(z.object({ settings: z.object({ corch_paused: z.boolean(), corch_max_concurrent_runs: z.number().int() }) })) },
      400: { description: "Invalid or empty body", ...json(Err) },
      ...common,
    },
  });
  reg.registerPath({
    method: "patch", path: "/api/corch/work-items/{id}", summary: "Change a work item's priority", ...cookie,
    request: { params: idParam, ...body(z.object({ priority: z.number().int() })) },
    responses: {
      200: { description: "Updated", ...json(z.object({ item: Item })) },
      400: { description: "Invalid body", ...json(Err) },
      404: { description: "No such item for this user", ...json(Err) },
      ...common,
    },
  });
  reg.registerPath({
    method: "post", path: "/api/corch/work-items/{id}/cancel", summary: "Cancel a queued work item (any other state is 409)", ...cookie,
    request: { params: idParam },
    responses: {
      200: { description: "Cancelled (terminal)", ...json(z.object({ item: Item })) },
      404: { description: "No such item for this user", ...json(Err) },
      409: { description: "not_cancellable: the item is not queued", ...json(Err) },
      ...common,
    },
  });
  reg.registerPath({
    method: "post", path: "/api/ext/corch/work-items", summary: "External enqueue of a work item (EXPLICIT ext:corch scope)", ...extBase,
    description:
      "Enqueues a work item for an enrolled project that has `accept_external=true` and `enabled=true`. The key needs the EXPLICIT `ext:corch` scope (a NULL-scopes key is refused). Idempotent on `(source, source_ref)`. Nothing runs unless REMO_CORCH_ENABLED is on.",
    request: body(z.object({
      repo_ident: z.string(),
      source: z.enum(["aaf", "memlog", "manual"]),
      source_ref: z.string().min(1).max(200),
      ...WorkFields,
    })),
    responses: {
      201: { description: "Created", ...json(z.object({ item: Item, created: z.literal(true) })) },
      200: { description: "Already enqueued", ...json(z.object({ item: Item, created: z.literal(false) })) },
      400: { description: "Invalid body", ...json(Err) },
      401: { description: "Missing/invalid api key", ...json(Err) },
      403: { description: "Key lacks the explicit ext:corch scope, OR project_not_accepting", ...json(Err) },
    },
  });
}

// ── /api/quota — CUG usage-snapshot ingest + eligibility read (milestone CORCH-02) ──────────
// Spec-only registration; `./quota.ts` serves traffic. Auth is route-local: Bearer api key with the EXPLICIT
// `quota:publish` (POST) / `quota:read` (GET) scope; cookies never authenticate. See docs/corch.md.
{
  const Err = z.object({ error: z.string() });
  const json = (schema: any) => ({ content: { "application/json": { schema } } });
  const reg = openapi.openAPIRegistry;
  const base = { tags: ["corch"], security: [{ apiKeyAuth: [] as string[] }] };
  const ScopeErr = z.object({ error: z.string(), required: z.string() });
  const pct = z.number().min(0).max(1000).nullable();
  const when = z.string().datetime({ offset: true }).nullable();
  const Account = z
    .object({
      account_id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
      slot: z.union([z.string().max(64), z.number().int()]).nullable(),
      five_h_pct: pct,
      seven_d_pct: pct,
      resets_5h: when,
      resets_7d: when,
      fetched_at: when,
      source: z.string().min(1).max(32),
      enabled: z.boolean(),
      blocked: z.boolean(),
      current: z.boolean(),
    })
    .strict()
    .openapi("QuotaSnapshotAccount");
  reg.registerPath({
    method: "post", path: "/api/quota/snapshot", summary: "Publish a CUG usage-snapshot v1 (EXPLICIT quota:publish scope)", ...base,
    description:
      "Upserts one row per `(key owner, account_id)` into `corch_quota_accounts`. The body is strict at both levels: `email`, `label` and any unknown key are a 400 and write nothing. Body cap 64 KiB (413), at most 32 accounts. The user is always the key owner. A successful POST triggers one dispatcher evaluation when REMO_CORCH_ENABLED is on (none when off).",
    request: {
      body: json(
        z
          .object({
            schema: z.literal(1),
            publisher: z.literal("cug"),
            generated_at: z.string().datetime({ offset: true }),
            poll_interval_secs: z.number().int().min(1).max(86400),
            accounts: z.array(Account).max(32),
          })
          .strict(),
      ),
    },
    responses: {
      200: { description: "Stored", ...json(z.object({ ok: z.literal(true), accepted: z.number().int() })) },
      400: { description: "invalid_snapshot (no value echoed)", ...json(Err) },
      401: { description: "Missing/unknown api key", ...json(Err) },
      403: { description: "Key lacks the explicit quota:publish scope", ...json(ScopeErr) },
      413: { description: "Body over 64 KiB", ...json(Err) },
      429: { description: "Rate limited", ...json(Err) },
    },
  });
  reg.registerPath({
    method: "get", path: "/api/quota/snapshot", summary: "Per-account quota eligibility for the key owner (EXPLICIT quota:read scope)", ...base,
    description:
      "Returns the owner's stored readings with the fail-closed eligibility verdict (`eligible`, `reason` = `quota:<reason>`, `not_before`) computed by the same rules the dispatcher uses. No email or label field exists.",
    responses: {
      200: {
        description: "Accounts",
        ...json(
          z.object({
            ceiling_pct: z.number(),
            accounts: z.array(
              z.object({
                account_id: z.string(),
                slot: z.string().nullable(),
                eligible: z.boolean(),
                reason: z.string().nullable(),
                not_before: z.string().nullable(),
                five_h_pct: z.number().nullable(),
                seven_d_pct: z.number().nullable(),
                resets_5h: z.string().nullable(),
                resets_7d: z.string().nullable(),
                fetched_at: z.string().nullable(),
                source: z.string(),
                received_at: z.string(),
                blocked_until: z.string().nullable(),
              }),
            ),
          }),
        ),
      },
      401: { description: "Missing/unknown api key", ...json(Err) },
      403: { description: "Key lacks the explicit quota:read scope", ...json(ScopeErr) },
      500: { description: "quota_ceiling_invalid", ...json(Err) },
      429: { description: "Rate limited", ...json(Err) },
    },
  });
  reg.registerPath({
    method: "post", path: "/api/corch-events/aaf", summary: "AgentAutofix PR-outcome event (timestamped HMAC; no cookie or api key)", ...base,
    description:
      "CORCH-08 receiver for events signed by AgentAutofix (`X-ZeroExposure-Timestamp`, `X-ZeroExposure-Signature: sha256=HMAC-SHA256(secret, ts + \".\" + rawBody)`, optional `X-ZeroExposure-Event-Id`). Raw body is read before any parse; the signature is compared in constant time; a timestamp more than 5 minutes off is rejected; every credential failure is the same 401. `pr.merged` marks the item done, `pr.closed` (unmerged) blocks it, `pr.failed` blocks it and sends one owner notification. An unknown or terminal item and a replayed `event_id` are 200 with no change. 503 until REMO_CORCH_AAF_EVENT_SECRET is set.",
    request: {
      body: json(
        z.object({
          event_id: z.string(),
          event: z.enum(["pr.merged", "pr.closed", "pr.failed"]),
          repo: z.string(),
          pr_number: z.number().int().optional(),
          head_ref: z.string(),
          merged_sha: z.string().optional(),
          occurred_at: z.string().optional(),
        }),
      ),
    },
    responses: {
      200: { description: "Handled", ...json(z.object({ ok: z.literal(true), status: z.enum(["applied", "duplicate", "ignored"]) })) },
      400: { description: "bad_request (no value echoed)", ...json(Err) },
      401: { description: "unauthorized (uniform: bad or missing signature, stale timestamp)", ...json(Err) },
      413: { description: "Body over 16 KiB", ...json(Err) },
      429: { description: "Rate limited", ...json(Err) },
      503: { description: "not_configured (secret unset; nothing recorded) or notification_pending (a pr.failed owner notification was not delivered; the transition is applied, retry the same event_id)", ...json(Err) },
    },
  });
}

// ── /api/chat — Bearer-key chat surface (scope chat:session) ────────────────
// Spec-only registration; `./chat.ts` serves traffic. See docs/auth.md "Chat via API key".
{
  const Err = z.object({ error: z.string(), reason: z.string().optional(), detail: z.string().optional() });
  const json = (schema: any) => ({ content: { "application/json": { schema } } });
  const reg = openapi.openAPIRegistry;
  const base = { tags: ["chat"], security: [{ apiKeyAuth: [] as string[] }] };
  const Id = z.object({ id: z.string().openapi({ param: { name: "id", in: "path" } }) });
  const common = {
    401: { description: "Missing/invalid api key", ...json(Err) },
    403: { description: "Key lacks the explicit chat:session scope", ...json(Err) },
    404: { description: "No such session for this user", ...json(Err) },
  };
  const Ok = z.object({ ok: z.boolean() });
  const body = (schema: any) => ({ body: { content: { "application/json": { schema } } } });

  reg.registerPath({
    method: "get", path: "/api/chat/sessions", summary: "List the owner's sessions (optionally by project_dir)", ...base,
    request: { query: z.object({ project_dir: z.string().optional() }) },
    responses: { 200: { description: "Sessions", ...json(z.object({ sessions: z.array(z.object({ id: z.string(), name: z.string(), status: z.string(), project_dir: z.string().nullable(), online: z.boolean() })) })) }, 401: common[401], 403: common[403] },
  });
  reg.registerPath({
    method: "get", path: "/api/chat/sessions/{id}/messages", summary: "Persisted history (web ChatMessage shape)", ...base,
    request: { params: Id, query: z.object({ limit: z.string().optional() }) },
    responses: { 200: { description: "Messages, oldest first", ...json(z.object({ messages: z.array(z.object({ id: z.string(), session_id: z.string(), role: z.string(), content: z.string(), status: z.string(), created_at: z.string() })) })) }, ...common },
  });
  reg.registerPath({
    method: "post", path: "/api/chat/sessions/{id}/messages", summary: "Send a user message into the live session", ...base,
    request: { params: Id, ...body(z.object({ content: z.string(), id: z.string().uuid().optional(), images: z.array(z.object({ media_type: z.string(), data: z.string() })).max(5).optional() })) },
    responses: { 202: { description: "Accepted", ...json(z.object({ id: z.string(), client_id: z.string() })) }, 400: { description: "Invalid input", ...json(Err) }, 413: { description: "Body too large", ...json(Err) }, 402: { description: "License inactive", ...json(Err) }, 409: { description: "Refused: session_offline | automation_blocked_on_pty:external-chat | scheduled_run_active | cloud_session_unsupported", ...json(Err) }, 429: { description: "Refused by threshold / daily cost cap / daily token cap", ...json(Err) }, ...common },
  });
  reg.registerPath({
    method: "post", path: "/api/chat/sessions/{id}/cancel", summary: "Cancel the in-flight turn", ...base,
    request: { params: Id }, responses: { 202: { description: "Forwarded", ...json(Ok) }, 409: { description: "session_offline", ...json(Err) }, ...common },
  });
  reg.registerPath({
    method: "post", path: "/api/chat/sessions/{id}/permission", summary: "Answer a permission_request", ...base,
    request: { params: Id, ...body(z.object({ request_id: z.string(), approved: z.boolean() })) },
    responses: { 202: { description: "Forwarded", ...json(Ok) }, 409: { description: "session_offline", ...json(Err) }, ...common },
  });
  reg.registerPath({
    method: "post", path: "/api/chat/sessions/{id}/question", summary: "Answer a user_question", ...base,
    request: { params: Id, ...body(z.object({ request_id: z.string(), answer: z.string() })) },
    responses: { 202: { description: "Forwarded", ...json(Ok) }, 409: { description: "session_offline", ...json(Err) }, ...common },
  });
  reg.registerPath({
    method: "get", path: "/api/chat/sessions/{id}/events", summary: "SSE stream of the session's ChatEvents (each data: line = the /ws/client JSON; 15s heartbeat comment; refetch /messages on reconnect)", ...base,
    request: { params: Id },
    responses: { 429: { description: "Too many concurrent streams for this key", ...json(Err) }, 200: { description: "text/event-stream", content: { "text/event-stream": { schema: z.string() } } }, ...common },
  });
}

// OpenAPI security scheme registration.
openapi.openAPIRegistry.registerComponent("securitySchemes", "apiKeyAuth", {
  type: "http",
  scheme: "bearer",
  description:
    "A remo-code api_key (`remokey_…`) from Settings → Credentials. Optional scopes: `ext:read` (free reads) and `ext:ask` (spends tokens); `settings:read` / `settings:write` (explicit-only) reach the Settings routes listed in docs/auth.md. A key with NULL scopes keeps legacy full access.",
});
openapi.openAPIRegistry.registerComponent("securitySchemes", "bearerAuth", {
  type: "http",
  scheme: "bearer",
  bearerFormat: "JWT",
});

// Spec at /openapi.json
openapi.doc("/openapi.json", {
  openapi: "3.1.0",
  info: {
    title: "remo-code hub",
    version: "0.1.0",
    description:
      "REST API for the remo-code hub. Routes are migrated to the OpenAPI surface incrementally; currently covers `/api/profile/cost-today` and `/api/profile/license`. The rest of the hub is plain Hono.",
  },
  servers: [
    { url: "https://app.remo-code.com", description: "Production" },
    { url: "http://localhost:3040", description: "Local dev" },
  ],
});

// Scalar UI at /docs
openapi.get("/docs", Scalar({ url: "/openapi.json", theme: "default" }));
