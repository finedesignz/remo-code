/** AIOS-02: where POST /api/transcribe sends audio, and which key goes with it. */
import { describe, test, expect, beforeEach, afterEach } from 'bun:test'
import { transcribe } from '../src/api/transcribe'

const VARS = ['OPENAI_API_KEY', 'OPENAI_TRANSCRIBE_MODEL', 'TRANSCRIBE_BASE_URL', 'TRANSCRIBE_API_KEY', 'TRANSCRIBE_MODEL']
const saved: Record<string, string | undefined> = {}
const realFetch = globalThis.fetch
const realError = console.error
let logs: string[] = []
let calls: Array<{ url: string; init: any }> = []

beforeEach(() => {
  for (const v of VARS) { saved[v] = process.env[v]; delete process.env[v] }
  calls = []
  logs = []
  console.error = (...args) => { logs.push(args.join(' ')) }
  globalThis.fetch = (async (url: any, init: any) => { calls.push({ url: String(url), init }); return Response.json({ text: ' hi ' }) }) as any
})
afterEach(() => {
  globalThis.fetch = realFetch
  console.error = realError
  for (const v of VARS) { if (saved[v] === undefined) delete process.env[v]; else process.env[v] = saved[v] }
})

const post = async () => {
  const body = new FormData()
  body.append('audio', new File(['x'], 'a.webm'))
  const res = await transcribe.request('/', { method: 'POST', body })
  return { status: res.status, body: await res.json() as any }
}
const sent = () => ({ url: calls[0].url, auth: calls[0].init.headers.Authorization, model: calls[0].init.body.get('model') })

describe('default', () => {
  test('goes to OpenAI with the OpenAI key', async () => {
    process.env.OPENAI_API_KEY = 'sk-openai'
    expect(await post()).toEqual({ status: 200, body: { text: 'hi' } })
    expect(sent()).toEqual({ url: 'https://api.openai.com/v1/audio/transcriptions', auth: 'Bearer sk-openai', model: 'whisper-1' })
  })

  test('ignores the other service key and model while no base URL is set', async () => {
    Object.assign(process.env, { OPENAI_API_KEY: 'sk-openai', TRANSCRIBE_API_KEY: 'other', TRANSCRIBE_MODEL: 'm2', TRANSCRIBE_BASE_URL: '  ' })
    await post()
    expect(sent()).toEqual({ url: 'https://api.openai.com/v1/audio/transcriptions', auth: 'Bearer sk-openai', model: 'whisper-1' })
  })

  test('uses the OpenAI model setting', async () => {
    Object.assign(process.env, { OPENAI_API_KEY: 'sk-openai', OPENAI_TRANSCRIBE_MODEL: 'openai-model' })
    await post()
    expect(sent().model).toBe('openai-model')
  })

  test.each(['invalid', 'missing', 'empty', 'oversized'])('preserves %s audio errors', async (kind) => {
    process.env.OPENAI_API_KEY = 'sk-openai'
    const form = new FormData()
    if (kind === 'empty') form.append('audio', new File([], 'a.webm'))
    const size = 25 * 1024 * 1024 + 1
    if (kind === 'oversized') form.append('audio', new File([new Uint8Array(size)], 'a.webm'))
    const res = await transcribe.request('/', { method: 'POST', body: kind === 'invalid' ? 'not multipart' : form })
    expect(res.status).toBe(kind === 'oversized' ? 413 : 400)
    expect(await res.json()).toEqual({ error: kind === 'invalid' ? 'Invalid multipart body' : kind === 'missing' ? 'Missing "audio" file field' : kind === 'empty' ? 'Empty audio file' : `Audio exceeds 25MB limit (got ${size} bytes)` })
    expect(calls).toEqual([])
  })

  test('preserves timeout errors', async () => {
    process.env.OPENAI_API_KEY = 'sk-openai'
    globalThis.fetch = (async () => { throw new DOMException('timed out', 'AbortError') }) as any
    expect(await post()).toEqual({ status: 504, body: { error: 'Transcription timed out' } })
  })

  test('is 503 without a key', async () => {
    const r = await post()
    expect(r.status).toBe(503)
    expect(r.body.error).toContain('OPENAI_API_KEY')
    expect(calls).toEqual([])
  })
})

describe('with TRANSCRIBE_BASE_URL', () => {
  beforeEach(() => { process.env.OPENAI_API_KEY = 'sk-openai' })

  test('sends audio there with its own key and model, and refuses redirects', async () => {
    Object.assign(process.env, { TRANSCRIBE_BASE_URL: 'https://speech.example.test/v1/', TRANSCRIBE_API_KEY: 'other', TRANSCRIBE_MODEL: 'm2' })
    expect((await post()).status).toBe(200)
    expect(sent()).toEqual({ url: 'https://speech.example.test/v1/audio/transcriptions', auth: 'Bearer other', model: 'm2' })
    expect(calls[0].init.redirect).toBe('error')
  })

  test.each(['localhost', '127.0.0.1', '[::1]'])('allows direct loopback http on %s', async (hostname) => {
    Object.assign(process.env, { TRANSCRIBE_BASE_URL: `http://${hostname}:9000/v1`, TRANSCRIBE_API_KEY: 'other' })
    expect((await post()).status).toBe(200)
    expect(calls[0].init.proxy).toBe(false)
  })

  test.each([undefined, '   '])('defaults its model independently of OpenAI (%s)', async (model) => {
    Object.assign(process.env, { TRANSCRIBE_BASE_URL: 'https://speech.example.test/v1', TRANSCRIBE_API_KEY: 'other', OPENAI_TRANSCRIBE_MODEL: 'openai-only' })
    if (model !== undefined) process.env.TRANSCRIBE_MODEL = model
    await post()
    expect(sent().model).toBe('whisper-1')
  })

  test.each(['upstream', 'throw'])('keeps %s errors generic and redacts server logs', async (kind) => {
    const base = 'https://speech.example.test/v1'
    const key = 'test-transcription-key'
    Object.assign(process.env, { TRANSCRIBE_BASE_URL: base, TRANSCRIBE_API_KEY: key })
    globalThis.fetch = (async () => {
      const detail = `${base} ${key} ${key}`
      if (kind === 'throw') throw new Error(detail)
      return new Response(detail, { status: 401 })
    }) as any
    const result = await post()
    expect(result).toEqual({ status: 502, body: { error: kind === 'throw' ? 'Transcription failed' : 'Transcription failed (401)' } })
    expect(JSON.stringify(result.body)).not.toContain(base)
    expect(JSON.stringify(result.body)).not.toContain(key)
    expect(logs.join(' ')).toContain('speech.example.test')
    expect(logs.join(' ')).toContain('[REDACTED]')
    expect(logs.join(' ')).not.toContain(key)
  })

  test.each([
    ['no key of its own', 'https://speech.example.test/v1', undefined],
    ['plain http elsewhere', 'http://speech.example.test/v1', 'other'],
    ['a look-alike local name', 'http://localhost.example.test/v1', 'other'],
    ['credentials in the URL', 'https://u:p@speech.example.test/v1', 'other'],
    ['a query string', 'https://speech.example.test/v1?k=1', 'other'],
    ['a fragment', 'https://speech.example.test/v1#part', 'other'],
    ['an empty query', 'https://speech.example.test/v1?', 'other'],
    ['an empty fragment', 'https://speech.example.test/v1#', 'other'],
    ['not a URL', 'speech.example.test', 'other'],
  ])('sends nothing with %s', async (_name, base, key) => {
    process.env.TRANSCRIBE_BASE_URL = base
    if (key) process.env.TRANSCRIBE_API_KEY = key
    const r = await post()
    expect(r.status).toBe(503)
    expect(r.body.error).toContain('settings are incomplete')
    expect(JSON.stringify(r.body)).not.toContain(base)
    if (key) expect(JSON.stringify(r.body)).not.toContain(key)
    expect(calls).toEqual([])
  })
})
