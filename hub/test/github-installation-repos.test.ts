/**
 * GET /api/github/repos drops archived and disabled repos. It can only do so if
 * listInstallationRepos carries both flags through its field projection.
 */
import { afterEach, expect, test } from 'bun:test'
import { generateKeyPairSync } from 'crypto'
import { listInstallationRepos } from '../src/auth/github-app.ts'

const realFetch = globalThis.fetch
const ENV = ['GITHUB_APP_ID', 'GITHUB_APP_PRIVATE_KEY', 'GITHUB_APP_SLUG'] as const
const realEnv = ENV.map((k) => [k, process.env[k]] as const)

afterEach(() => {
  globalThis.fetch = realFetch
  for (const [k, v] of realEnv) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
})

test('listInstallationRepos keeps the archived and disabled flags', async () => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  process.env.GITHUB_APP_ID = '1'
  process.env.GITHUB_APP_SLUG = 'test-app'
  process.env.GITHUB_APP_PRIVATE_KEY = privateKey.export({ type: 'pkcs1', format: 'pem' }).toString()

  const repo = (name: string, flags: object) => ({ id: 1, name, full_name: `acme/${name}`, owner: { login: 'acme' }, ...flags })
  globalThis.fetch = (async (url: string) =>
    Response.json(
      url.endsWith('/access_tokens')
        ? { token: 'test-token' }
        : {
            repositories: [
              repo('live', { archived: false, disabled: false }),
              repo('old', { archived: true, disabled: false }),
              repo('blocked', { archived: false, disabled: true }),
            ],
          },
    )) as any

  const repos = await listInstallationRepos(987654)
  expect(repos.map((r) => [r.name, r.archived, r.disabled])).toEqual([
    ['live', false, false],
    ['old', true, false],
    ['blocked', false, true],
  ])
})
