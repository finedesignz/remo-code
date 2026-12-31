import { Hono } from 'hono'

export const transcribe = new Hono()

const MAX_AUDIO_SIZE = 25 * 1024 * 1024 // OpenAI Whisper limit
const OPENAI_URL = 'https://api.openai.com/v1/audio/transcriptions'
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

type Target =
  | { url: string; apiKey: string; model: string; redirect: 'follow' | 'error'; direct?: boolean }
  | { error: string; log?: string }

/**
 * Where audio is sent. `TRANSCRIBE_BASE_URL` points at another OpenAI-compatible
 * service, which gets its own key: the OpenAI key is never sent anywhere else.
 */
function transcribeTarget(): Target {
  const env = process.env
  const openaiModel = env.OPENAI_TRANSCRIBE_MODEL || 'whisper-1'
  const base = env.TRANSCRIBE_BASE_URL?.trim()

  if (!base) {
    if (!env.OPENAI_API_KEY) {
      return { error: 'Transcription unavailable: OPENAI_API_KEY is not configured on the server. Ask an admin to set it.' }
    }
    return { url: OPENAI_URL, apiKey: env.OPENAI_API_KEY, model: openaiModel, redirect: 'follow' }
  }

  const unavailable = (log: string): Target => ({
    error: 'Transcription unavailable: the server transcription settings are incomplete. Ask an admin to check them.',
    log,
  })
  let url: URL
  try {
    url = new URL(base)
  } catch {
    return unavailable('TRANSCRIBE_BASE_URL is not a URL')
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname))) {
    return unavailable('TRANSCRIBE_BASE_URL must use https')
  }
  if (url.username || url.password || base.includes('?') || base.includes('#')) {
    return unavailable('TRANSCRIBE_BASE_URL must not carry credentials, a query or a fragment')
  }
  const apiKey = env.TRANSCRIBE_API_KEY?.trim()
  if (!apiKey) return unavailable('TRANSCRIBE_API_KEY is required with TRANSCRIBE_BASE_URL')
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/audio/transcriptions`
  return { url: url.toString(), apiKey, model: env.TRANSCRIBE_MODEL?.trim() || 'whisper-1', redirect: 'error', direct: url.protocol === 'http:' }
}

transcribe.post('/', async (c) => {
  const target = transcribeTarget()
  if ('error' in target) {
    if (target.log) console.error('[transcribe]', target.log)
    return c.json({ error: target.error }, 503)
  }

  let form: FormData
  try {
    form = await c.req.formData()
  } catch {
    return c.json({ error: 'Invalid multipart body' }, 400)
  }

  const audio = form.get('audio') as unknown
  if (!(audio instanceof File) && !(audio instanceof Blob)) {
    return c.json({ error: 'Missing "audio" file field' }, 400)
  }
  if (audio.size === 0) {
    return c.json({ error: 'Empty audio file' }, 400)
  }
  if (audio.size > MAX_AUDIO_SIZE) {
    return c.json({ error: `Audio exceeds 25MB limit (got ${audio.size} bytes)` }, 413)
  }

  const filename = (audio as File).name || 'recording.webm'
  const upstream = new FormData()
  upstream.append('file', audio, filename)
  upstream.append('model', target.model)
  upstream.append('response_format', 'json')

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 30_000)
  const destination = new URL(target.url).host
  const redact = (detail: string) => detail.split(target.apiKey).join('[REDACTED]').slice(0, 200)
  try {
    const options = {
      method: 'POST',
      headers: { Authorization: `Bearer ${target.apiKey}` },
      body: upstream,
      redirect: target.redirect,
      signal: controller.signal,
      // Bun 1.4.5 supports false to bypass env proxies; bun-types omits that value.
      ...(target.direct ? { proxy: false as unknown as string } : {}),
    }
    const resp = await fetch(target.url, options)
    if (!resp.ok) {
      const detail = await resp.text().catch(() => '')
      console.error('[transcribe] upstream error', destination, resp.status, redact(detail))
      return c.json({ error: `Transcription failed (${resp.status})` }, 502)
    }
    const data = await resp.json() as { text?: string }
    return c.json({ text: (data.text || '').trim() })
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      return c.json({ error: 'Transcription timed out' }, 504)
    }
    console.error('[transcribe] error', destination, redact(String(err?.message ?? 'Unknown error')))
    return c.json({ error: 'Transcription failed' }, 502)
  } finally {
    clearTimeout(timeout)
  }
})
