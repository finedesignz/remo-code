// hub/src/corch/required-checks.ts
//
// CORCH (AAF automerge prerequisite): AgentAutofix derives the set of required CI checks for a PR from the
// repository's rulesets / branch protection. A default-branch ruleset WITHOUT a `required_status_checks` rule
// makes AAF refuse every automerge ("required CI checks are unconfirmed ... configure required checks or branch
// rules"), so a corch worker PR on such a repo is reviewed but never merged. Provisioning therefore asserts,
// BEFORE asking AAF to adopt the repo, that the default branch's effective rules include at least one
// `required_status_checks` rule naming at least one context. Anything else (no rule, zero contexts, malformed
// parameters, no GitHub App installation for the owner, GitHub unreachable) FAILS CLOSED: the project stays
// aaf_unprovisioned, which the dispatcher never dispatches.
//
// Read-only: the GitHub calls are the same GETs the proof adapter already issues (repo + rules/branches).
// Whether a named context actually REPORTS on corch/* PR heads cannot be proven before a PR exists; the
// owner must name a check that runs on PRs (e.g. one published by the AAF GitHub App).

import type { EffectiveRule } from '../orchestrator/proof-types.ts'

export type RequiredChecksOutcome =
  | { ok: true; contexts: string[] }
  | { ok: false; reason: RequiredChecksFailure }

export type RequiredChecksFailure =
  | 'github_installation_missing'
  | 'github_unreachable'
  | 'required_status_checks_missing'
  | 'malformed_required_status_checks'

export interface RequiredChecksGithub {
  getRepo(owner: string, repo: string): Promise<{ defaultBranch: string }>
  getEffectiveBranchRules(owner: string, repo: string, branch: string): Promise<EffectiveRule[]>
}

export interface RequiredChecksDeps {
  /** The hub GitHub App installation id that can read `owner`'s repos for this user, or null. */
  installationFor(userId: string, owner: string): Promise<number | null>
  github(installationId: number): RequiredChecksGithub
}

/** Human-readable explanation for logs (never includes tokens or response bodies). */
export function describeRequiredChecksFailure(reason: RequiredChecksFailure, slug: string): string {
  switch (reason) {
    case 'required_status_checks_missing':
      return (
        `${slug}: the default-branch ruleset has no required_status_checks rule with at least one context. ` +
        'AgentAutofix derives required checks from it and refuses to automerge without them. Add a ' +
        'required_status_checks rule naming a check that reports on PR heads, then re-provision.'
      )
    case 'malformed_required_status_checks':
      return `${slug}: a required_status_checks rule on the default branch has unreadable parameters`
    case 'github_installation_missing':
      return `${slug}: no hub GitHub App installation for this owner, so the branch rules cannot be verified`
    case 'github_unreachable':
      return `${slug}: the default-branch rules could not be read from GitHub`
  }
}

/**
 * Required contexts across every `required_status_checks` rule; null when any such rule is malformed.
 * Pure: exported for tests.
 */
export function requiredContextsFromRules(rules: EffectiveRule[]): string[] | null {
  const out = new Set<string>()
  for (const rule of rules) {
    if (rule.type !== 'required_status_checks') continue
    const list = (rule.parameters as Record<string, unknown> | null)?.required_status_checks
    if (!Array.isArray(list)) return null
    for (const entry of list) {
      const ctx = (entry as { context?: unknown } | null)?.context
      if (typeof ctx !== 'string') return null
      if (ctx.trim() !== '') out.add(ctx)
    }
  }
  return [...out]
}

export async function checkRequiredStatusChecks(
  slug: string,
  userId: string,
  deps: RequiredChecksDeps,
): Promise<RequiredChecksOutcome> {
  const [owner, repo] = slug.split('/')
  if (!owner || !repo) return { ok: false, reason: 'github_unreachable' }
  let installationId: number | null
  try {
    installationId = await deps.installationFor(userId, owner)
  } catch {
    return { ok: false, reason: 'github_installation_missing' }
  }
  if (installationId === null) return { ok: false, reason: 'github_installation_missing' }
  let rules: EffectiveRule[]
  try {
    const gh = deps.github(installationId)
    const { defaultBranch } = await gh.getRepo(owner, repo)
    rules = await gh.getEffectiveBranchRules(owner, repo, defaultBranch)
  } catch {
    return { ok: false, reason: 'github_unreachable' }
  }
  const contexts = requiredContextsFromRules(rules)
  if (contexts === null) return { ok: false, reason: 'malformed_required_status_checks' }
  if (contexts.length === 0) return { ok: false, reason: 'required_status_checks_missing' }
  return { ok: true, contexts }
}

/** Production wiring: the user's hub GitHub App installations (github_installations) + the read-only proof adapter. */
export const REAL_REQUIRED_CHECKS_DEPS: RequiredChecksDeps = {
  async installationFor(userId, owner) {
    const { listInstallations } = await import('../db/supervisor-dal.ts')
    const rows = (await listInstallations(userId)) as unknown as Array<{ id: number | string; account_login: string }>
    const hit = rows.find((r) => String(r.account_login ?? '').toLowerCase() === owner.toLowerCase())
    if (!hit) return null
    const id = Number(hit.id)
    return Number.isSafeInteger(id) && id > 0 ? id : null
  },
  github(installationId) {
    let real: RequiredChecksGithub | null = null
    const load = async (): Promise<RequiredChecksGithub> => {
      if (!real) {
        const { makeProofGithub } = await import('../orchestrator/proof-github.ts')
        real = makeProofGithub({ installationId })
      }
      return real
    }
    return {
      getRepo: async (o, r) => (await load()).getRepo(o, r),
      getEffectiveBranchRules: async (o, r, b) => (await load()).getEffectiveBranchRules(o, r, b),
    }
  },
}
