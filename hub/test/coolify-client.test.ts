import { expect, it } from 'bun:test'
import { coolifyConfigFromEnv } from '../src/lib/coolify-client.ts'

it('accepts raw and already-prefixed Coolify settings', () => {
  const baseUrl = 'https://example.test/proxy'
  const token = 'example-token'
  expect(coolifyConfigFromEnv({
    COOLIFY_TOKEN: token,
    COOLIFY_BASE_URL: baseUrl,
  })).toEqual({ token, baseUrl })
  expect(coolifyConfigFromEnv({
    COOLIFY_TOKEN: '  bearer   example-token  ',
    COOLIFY_BASE_URL: baseUrl + '/api/v1/ ',
  })).toEqual({ token, baseUrl })
})

it('rejects empty Coolify authorization values', () => {
  expect(coolifyConfigFromEnv({ COOLIFY_TOKEN: '   ' })).toBeNull()
  expect(coolifyConfigFromEnv({ COOLIFY_TOKEN: 'Bearer ' })).toBeNull()
})
