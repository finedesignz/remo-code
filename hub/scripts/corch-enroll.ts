#!/usr/bin/env bun
/**
 * corch-enroll — operator CLI to enroll a repo for CORCH WITHOUT the browser (POST /api/corch/projects is
 * otherwise the only path, and it is cookie-auth ONLY: an API key never reaches /api/corch/*, see
 * hub/src/corch/routes.ts and hub/src/auth/middleware.ts). Same pattern as hub/scripts/rotate-api-key.ts:
 * run inside the hub container with DATABASE_URL set.
 *
 * It goes through the exact same store + validation code the route uses (hub/src/corch/store.ts
 * `createProject`, the same `canonicalIdent` repo-ident check, and `provisionProject` for CORCH-08), so the
 * resulting row is indistinguishable from one enrolled through the UI.
 *
 * Distinct from hub/scripts/corch-provision-existing.ts, which only (re)provisions rows that are ALREADY
 * enrolled: this script creates the corch_projects row in the first place.
 *
 * Usage:
 *   bun run hub/scripts/corch-enroll.ts --user <email> --repo <owner/name> \
 *     [--priority <int>] [--daily-token-budget <int>] [--disabled] [--accept-external]
 *
 * Pass --accept-external to enable external work on a new or existing enrollment.
 *
 * Exit codes: 0 enrolled (or already enrolled), 1 enrollment failed, 2 missing DATABASE_URL.
 */

function arg(name: string): string | null {
  const i = process.argv.indexOf(`--${name}`)
  if (i === -1) return null
  const v = process.argv[i + 1]
  return v && !v.startsWith('--') ? v : null
}
/**
 * Like `arg`, but distinguishes "flag absent" from "flag present with no/invalid value" — a flag followed by
 * nothing or by another `--flag` must be a hard error, never a silent fall-through to the default (that would
 * persist an un-requested 2,000,000-token daily budget on `--daily-token-budget` with a missing value).
 */
function requiredArg(name: string): { present: false } | { present: true; value: string | null } {
  const i = process.argv.indexOf(`--${name}`)
  if (i === -1) return { present: false }
  const v = process.argv[i + 1]
  return { present: true, value: v && !v.startsWith('--') ? v : null }
}
function flag(name: string): boolean {
  return process.argv.includes(`--${name}`)
}

const TAG = '[corch-enroll]'

function usage(): never {
  console.error(
    `${TAG} usage:\n` +
      `  bun run hub/scripts/corch-enroll.ts --user <email> --repo <owner/name> ` +
      `[--priority <int>] [--daily-token-budget <int>] [--disabled] [--accept-external]`,
  )
  process.exit(2)
}

async function main(): Promise<number> {
  const email = arg('user')
  const repo = arg('repo')
  if (!email || !repo) usage()

  if (!process.env.DATABASE_URL) {
    console.error(`${TAG} DATABASE_URL is required (refusing to fall back to the localhost default)`)
    return 2
  }

  const dal = await import('../src/db/dal.ts')
  const { corchStore } = await import('../src/corch/store.ts')
  const { provisionProject } = await import('../src/corch/aaf-provision.ts')
  const { corchEnabled } = await import('../src/corch/flag.ts')
  const { sql } = await import('../src/db/postgres.ts')

  try {
    const user = await dal.getUserByEmail(email.toLowerCase().trim())
    if (!user) {
      console.error(`${TAG} no user with that email`)
      return 1
    }
    const userId: string = user.id

    // Same canonicalIdent() rule the route enforces (hub/src/corch/routes.ts): lowercase, github://owner/repo
    // only (no path:// idents), so a row enrolled here is never distinguishable from one enrolled in the UI.
    const raw = `github://${repo}`.trim().toLowerCase()
    const REPO_IDENT_RE = /^github:\/\/[a-z0-9._-]+\/[a-z0-9._-]+$/
    if (!REPO_IDENT_RE.test(raw)) {
      console.error(`${TAG} --repo must look like owner/name (got ${JSON.stringify(repo)})`)
      return 1
    }

    const priorityReq = requiredArg('priority')
    if (priorityReq.present && priorityReq.value === null) {
      console.error(`${TAG} --priority needs a value`)
      return 1
    }
    const priority = priorityReq.present ? Number(priorityReq.value) : 0
    if (!Number.isInteger(priority)) {
      console.error(`${TAG} --priority must be an integer`)
      return 1
    }
    const budgetReq = requiredArg('daily-token-budget')
    if (budgetReq.present && budgetReq.value === null) {
      console.error(`${TAG} --daily-token-budget needs a value`)
      return 1
    }
    const dailyTokenBudget = budgetReq.present ? Number(budgetReq.value) : 2_000_000
    if (!Number.isInteger(dailyTokenBudget) || dailyTokenBudget <= 0) {
      console.error(`${TAG} --daily-token-budget must be a positive integer`)
      return 1
    }
    const enabled = !flag('disabled')
    const acceptExternal = flag('accept-external')

    const r = await corchStore.createProject({
      userId,
      repoIdent: raw,
      priority,
      dailyTokenBudget,
      enabled,
      acceptExternal,
    })

    let enrolledProject = r.project
    if (!r.created && acceptExternal) {
      const updated = await corchStore.updateProject(userId, enrolledProject.id, { acceptExternal })
      if (!updated) {
        console.error(`${TAG} project no longer exists; retry enrollment`)
        return 1
      }
      enrolledProject = updated.project
    }

    // CORCH-08: same as the route — provisioning never throws and never blocks enrollment; any failure (or
    // the flag/env being off) leaves the project aaf_unprovisioned (not dispatchable). Use
    // hub/scripts/corch-provision-existing.ts to retry provisioning later.
    const project = await provisionProject(corchStore, enrolledProject).catch(() => enrolledProject)

    console.log(
      `${TAG} ${r.created ? 'enrolled' : 'already enrolled'} ${project.repo_ident} for ${email} ` +
        `(project_id=${project.id}, aaf_provision_status=${project.aaf_provision_status})`,
    )
    if (!corchEnabled()) {
      console.log(`${TAG} NOTE: REMO_CORCH_ENABLED is OFF — the row is stored but nothing dispatches yet.`)
    }
    return 0
  } finally {
    await sql.end({ timeout: 5 })
  }
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error(`${TAG} FAILED:`, err?.message ?? err)
    process.exit(1)
  })
