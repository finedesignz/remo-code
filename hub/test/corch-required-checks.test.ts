// CORCH: provisioning asserts the default-branch ruleset names required status checks (AAF derives its
// required set from them and refuses automerge without any). Fakes only; no network, no DB.
import { describe, test, expect, beforeEach, afterAll } from 'bun:test'
import { checkRequiredStatusChecks, requiredContextsFromRules, type RequiredChecksDeps } from '../src/corch/required-checks.ts'
import { provisionProject } from '../src/corch/aaf-provision.ts'

const rsc = (...contexts: string[]) => ({
  type: 'required_status_checks',
  rulesetId: 1,
  rulesetSourceType: 'Repository',
  parameters: { required_status_checks: contexts.map((context) => ({ context })) },
})
const plain = (type: string) => ({ type, rulesetId: 1, rulesetSourceType: 'Repository', parameters: null })

function deps(rules: any[] | (() => never), installation: number | null = 7): RequiredChecksDeps & { branches: string[] } {
  const branches: string[] = []
  return {
    branches,
    async installationFor() {
      return installation
    },
    github() {
      return {
        async getRepo() {
          return { defaultBranch: 'main' }
        },
        async getEffectiveBranchRules(_o, _r, b) {
          branches.push(b)
          if (typeof rules === 'function') return rules()
          return rules as any
        },
      }
    },
  }
}

describe('requiredContextsFromRules', () => {
  test('collects contexts; malformed parameters => null', () => {
    expect(requiredContextsFromRules([plain('pull_request') as any, rsc('ci', 'coord-integrity') as any])).toEqual(['ci', 'coord-integrity'])
    expect(requiredContextsFromRules([plain('pull_request') as any])).toEqual([])
    expect(requiredContextsFromRules([{ ...rsc('ci'), parameters: { required_status_checks: 'x' } } as any])).toBeNull()
  })
})

describe('checkRequiredStatusChecks', () => {
  test('the corch-throwaway shape (pull_request, non_fast_forward, deletion; no status checks) is refused', async () => {
    const d = deps([plain('pull_request'), plain('non_fast_forward'), plain('deletion')])
    expect(await checkRequiredStatusChecks('acme/site', 'u1', d)).toEqual({ ok: false, reason: 'required_status_checks_missing' })
    expect(d.branches).toEqual(['main'])
  })

  test('a required_status_checks rule with zero contexts is refused', async () => {
    expect(await checkRequiredStatusChecks('acme/site', 'u1', deps([plain('pull_request'), rsc()]))).toEqual({
      ok: false,
      reason: 'required_status_checks_missing',
    })
  })

  test('a rule naming a context passes', async () => {
    expect(await checkRequiredStatusChecks('acme/site', 'u1', deps([plain('pull_request'), rsc('coord-integrity')]))).toEqual({
      ok: true,
      contexts: ['coord-integrity'],
    })
  })

  test('no installation or GitHub failure fails closed', async () => {
    expect(await checkRequiredStatusChecks('acme/site', 'u1', deps([rsc('ci')], null))).toEqual({
      ok: false,
      reason: 'github_installation_missing',
    })
    const boom = () => {
      throw new Error('503')
    }
    expect(await checkRequiredStatusChecks('acme/site', 'u1', deps(boom as any))).toEqual({ ok: false, reason: 'github_unreachable' })
  })
})

describe('provisionProject with the required-checks assertion', () => {
  const ENV_KEYS = ['REMO_CORCH_AAF_URL', 'REMO_CORCH_AAF_TOKEN', 'REMO_CORCH_AAF_INSTALLATION_ID'] as const
  const saved: Record<string, string | undefined> = {}
  for (const k of ENV_KEYS) saved[k] = process.env[k]
  afterAll(() => {
    for (const k of ENV_KEYS) saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k])
  })
  beforeEach(() => {
    process.env.REMO_CORCH_AAF_URL = 'https://aaf.example.test'
    process.env.REMO_CORCH_AAF_TOKEN = 'example-token'
    process.env.REMO_CORCH_AAF_INSTALLATION_ID = '4242'
  })
  const row = () => ({ id: 'p1', user_id: 'u1', repo_ident: 'github://acme/site', aaf_provision_status: 'aaf_unprovisioned', aaf_project_id: null })
  const store = (r: any) => ({
    async setProvisionResult(_id: string, x: { status: string; aafProjectId: string | null }) {
      r.aaf_provision_status = x.status
      r.aaf_project_id = x.aafProjectId
      return r
    },
  })

  test('missing required checks => AAF is never called and the project stays aaf_unprovisioned', async () => {
    let calls = 0
    const r = row()
    const out = await provisionProject(store(r) as any, r as any, {
      fetch: async () => {
        calls++
        return new Response('{}', { status: 200 })
      },
      requiredChecks: deps([plain('pull_request'), plain('non_fast_forward'), plain('deletion')]),
    })
    expect(calls).toBe(0)
    expect(out.aaf_provision_status).toBe('aaf_unprovisioned')
  })

  test('required checks present => provisioned', async () => {
    const r = row()
    const out = await provisionProject(store(r) as any, r as any, {
      fetch: async () =>
        new Response(JSON.stringify({ projects: [{ repo_slug: 'acme/site', project_id: 'aaf-1' }] }), { status: 200 }),
      requiredChecks: deps([plain('pull_request'), rsc('coord-integrity')]),
    })
    expect(out.aaf_provision_status).toBe('provisioned')
    expect(out.aaf_project_id).toBe('aaf-1')
  })
})
