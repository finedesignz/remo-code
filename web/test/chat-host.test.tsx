/** AIOS-01: <ChatSurface> loads commands and transcribes through its host adapter. */
import { describe, test, expect, beforeEach, afterEach, mock } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'

if (!(globalThis as any).document) GlobalRegistrator.register()
;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true

const React = await import('react')
const { act } = React
const { createRoot } = await import('react-dom/client')
const { ChatSurface } = await import('../src/components/ChatSurface')
const { hubChatHost, ChatHostError } = await import('../src/lib/chat-host')

const realFetch = globalThis.fetch
let calls: Array<{ url: string; init: any }> = []
let reply: () => Response
beforeEach(() => {
  calls = []
  reply = () => Response.json({ commands: [] })
  globalThis.fetch = (async (url: any, init: any) => { calls.push({ url: String(url), init }); return reply() }) as any
})
afterEach(() => {
  globalThis.fetch = realFetch
  document.cookie = 'csrf_token=; max-age=0'
  localStorage.clear()
})

describe('hub host (the default)', () => {
  test('lists commands from the hub with the user token', async () => {
    reply = () => Response.json({ commands: [{ kind: 'command', name: 'review', description: null, source: 'x' }] })
    const items = await hubChatHost('tok').listCommands()
    expect(items.map((i) => i.name)).toEqual(['review'])
    expect(calls[0].url).toEndWith('/api/commands')
    expect(calls[0].init.headers).toEqual({ Authorization: 'Bearer tok' })
    expect(calls[0].init.credentials).toBe('include')
  })

  test('posts audio with the token and CSRF header', async () => {
    document.cookie = 'csrf_token=abc%20d'
    reply = () => Response.json({ text: 'hello' })
    expect(await hubChatHost('tok').transcribe(new Blob(['x']), 'recording.webm')).toBe('hello')
    expect(calls[0].url).toEndWith('/api/transcribe')
    expect(calls[0].init.method).toBe('POST')
    expect(calls[0].init.headers).toEqual({ Authorization: 'Bearer tok', 'X-CSRF-Token': 'abc d' })
    expect(calls[0].init.body.get('audio')).toBeTruthy()
  })

  test("shows the hub's own error message", async () => {
    reply = () => Response.json({ error: 'No key' }, { status: 503 })
    await expect(hubChatHost('tok').transcribe(new Blob(['x']), 'a.webm')).rejects.toThrow('No key')
    reply = () => new Response('nope', { status: 502 })
    await expect(hubChatHost('tok').transcribe(new Blob(['x']), 'a.webm')).rejects.toThrow('Transcription failed (502)')
  })

  test('calls nothing without a token', async () => {
    const h = hubChatHost(undefined)
    expect(await h.listCommands()).toEqual([])
    await expect(h.transcribe(new Blob(['x']), 'a.webm')).rejects.toBeInstanceOf(ChatHostError)
    expect(calls).toEqual([])
  })
})

describe('<ChatSurface> host integration', () => {
  let root: any
  let el: HTMLDivElement
  let realRecorder: any
  let realDevices: PropertyDescriptor | undefined
  beforeEach(() => {
    el = document.createElement('div'); document.body.appendChild(el); root = createRoot(el)
    realRecorder = (globalThis as any).MediaRecorder
    realDevices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices')
    ;(globalThis as any).MediaRecorder = class {
      static isTypeSupported = () => true
      state = 'inactive'
      mimeType = 'audio/webm'
      ondataavailable: any
      onstop: any
      start() { this.state = 'recording' }
      stop() { this.state = 'inactive'; this.ondataavailable?.({ data: new Blob(['x']) }); void this.onstop?.() }
    }
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => ({ getTracks: () => [] }) } })
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    el.remove()
    ;(globalThis as any).MediaRecorder = realRecorder
    if (realDevices) Object.defineProperty(navigator, 'mediaDevices', realDevices)
    else delete (navigator as any).mediaDevices
  })

  const idle = { status: 'idle', thinkingText: '', streamingText: '', toolCalls: [], pendingPermission: null, pendingQuestion: null, agentLogs: [] }
  const surface = (host?: any, token = 'tok') => React.createElement(ChatSurface, {
    sessionId: 's1', density: 'full', token, ...(host ? { host } : {}), messages: [], loading: false, activity: idle as any,
    onSend() {}, onPermissionRespond() {}, onQuestionRespond() {},
  })
  const button = (label: string) => el.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
  const record = async () => {
    await act(async () => { button('Record voice message').click() })
    await act(async () => { button('Stop recording').click() })
  }

  test('uses hub commands and transcription with no host prop, without parent-owned history', async () => {
    localStorage.setItem('remo:draft:s1', '/')
    reply = () => Response.json({ commands: [{ kind: 'command', name: 'hub-command', description: null, source: 'hub' }] })
    await act(async () => { root.render(surface()) })
    expect(el.textContent).toContain('hub-command')
    expect(calls.map(c => c.url)).toEqual(['/api/commands'])
    expect(calls[0].init.headers).toEqual({ Authorization: 'Bearer tok' })
    document.cookie = 'csrf_token=abc%20d'
    reply = () => Response.json({ text: 'hub transcript' })
    await record()
    expect(calls.map(c => c.url)).toEqual(['/api/commands', '/api/transcribe'])
    expect(calls[1].init.headers).toEqual({ Authorization: 'Bearer tok', 'X-CSRF-Token': 'abc d' })
    expect(calls[1].init.credentials).toBe('include')
    expect(el.querySelector('textarea')!.value).toBe('/ hub transcript')
  })

  test('preserves the unauthenticated default-host error without a request', async () => {
    await act(async () => { root.render(surface(undefined, '')) })
    await record()
    expect(el.textContent).toContain('Not authenticated')
    expect(button('Record voice message')).toBeTruthy()
    expect(calls).toEqual([])
  })

  const commands = (...names: string[]) => names.map(name => ({ kind: 'command' as const, name, description: null, source: 'host' }))

  test('the default host keeps its list when a reload for a new token fails, and on sign-out', async () => {
    localStorage.setItem('remo:draft:s1', '/')
    reply = () => Response.json({ commands: commands('kept-command') })
    await act(async () => { root.render(surface()) })
    reply = () => new Response('not json', { status: 200 })
    await act(async () => { root.render(surface(undefined, 'tok2')) })
    expect(el.textContent).toContain('kept-command')
    await act(async () => { root.render(surface(undefined, '')) })
    expect(el.textContent).toContain('kept-command')
    expect(calls.length).toBe(2)
  })
  const key = async (key: string) => {
    await act(async () => { el.querySelector('textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })) })
  }

  test.each(['reject', 'throw'])('clears old commands when the new host fails (%s)', async (mode) => {
    localStorage.setItem('remo:draft:s1', '/')
    await act(async () => { root.render(surface({ listCommands: async () => commands('old-command') })) })
    expect(el.textContent).toContain('old-command')
    const listCommands = () => {
      if (mode === 'throw') throw new Error('unavailable')
      return Promise.reject(new Error('unavailable'))
    }
    await act(async () => { root.render(surface({ listCommands })) })
    expect(el.textContent).not.toContain('old-command')
    expect(el.querySelector('textarea')).toBeTruthy()
    expect(calls).toEqual([])
  })

  test('resets selection for a shorter replacement list and ignores a stale result', async () => {
    localStorage.setItem('remo:draft:s1', '/')
    await act(async () => { root.render(surface({ listCommands: async () => commands('one', 'two', 'three') })) })
    await key('ArrowDown')
    await key('ArrowDown')
    let resolve!: (items: ReturnType<typeof commands>) => void
    const pending = new Promise<ReturnType<typeof commands>>(r => { resolve = r })
    await act(async () => { root.render(surface({ listCommands: () => pending })) })
    expect(el.textContent).not.toContain('three')
    await act(async () => { root.render(surface({ listCommands: async () => commands('replacement') })) })
    await act(async () => { resolve(commands('stale-command')) })
    expect(el.textContent).not.toContain('stale-command')
    await key('Enter')
    expect(el.querySelector('textarea')!.value).toBe('/replacement ')
    expect(calls).toEqual([])
  })

  test("offers the host's commands and inserts its transcript, with no request of its own", async () => {
    localStorage.setItem('remo:draft:s1', '/')
    const host = {
      listCommands: mock(async () => [{ kind: 'command' as const, name: 'ship-it', description: null, source: 'host' }]),
      transcribe: mock(async (_audio: Blob, _name: string) => ' spoken words '),
    }
    await act(async () => { root.render(surface(host, '')) })
    await act(async () => { root.render(surface(host, '')) })
    expect(host.listCommands).toHaveBeenCalledTimes(1)
    expect(el.textContent).toContain('ship-it')

    await record()
    expect(host.transcribe.mock.calls[0][1]).toBe('recording.webm')
    expect(el.querySelector('textarea')!.value).toBe('/ spoken words')
    expect(calls).toEqual([])
  })

  test("shows the host's error message, and a generic one for anything else", async () => {
    const listCommands = async () => []
    await act(async () => { root.render(surface({ listCommands, transcribe: async () => { throw new ChatHostError('Quota used up') } })) })
    await record()
    expect(el.textContent).toContain('Quota used up')

    await act(async () => { root.render(surface({ listCommands, transcribe: async () => { throw new TypeError('Failed to fetch') } })) })
    await record()
    expect(el.textContent).toContain('Network error during transcription')
  })
})
