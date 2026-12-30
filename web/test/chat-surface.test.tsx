/** ChatSurface: history survives races and failures, and the options hosts pass in work. */
import { beforeEach, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'

if (!(globalThis as any).document) GlobalRegistrator.register()
;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true

const { act, createElement } = await import('react')
const { createRoot } = await import('react-dom/client')
const { useChatSurface } = await import('../src/hooks/useChatSurface')
const { useChat } = await import('../src/hooks/useChat')
const { ChatSurface } = await import('../src/components/ChatSurface')
const { mergeHistory } = await import('../src/lib/merge-history')

const msg = (n: number, o: any = {}) => ({
  id: `m${n}`, session_id: 's1', role: 'assistant', content: `text${n}`, status: 'complete', created_at: `2026-12-24T10:00:0${n}Z`, ...o,
})
let requests: Array<{ url: string; ok: (d: any) => Promise<void>; status: (n: number) => Promise<void> }> = []
let handlers: Array<(m: any) => void> = []
let sent: any[] = []
const subscribe = (h: any) => { handlers.push(h); return () => { handlers = handlers.filter((x) => x !== h) } }
const send = (m: any) => { sent.push(m) }
const emit = (m: any) => act(async () => handlers.forEach((h) => h(m)))
const live = (m: any) => emit({ type: 'message', session_id: m.session_id, message: m })

beforeEach(() => {
  requests = []; handlers = []; sent = []
  localStorage.clear()
  ;(globalThis as any).fetch = (url: string) => {
    if (!url.includes('/api/messages/')) return Promise.resolve({ ok: true, json: async () => ({ commands: [] }) })
    return new Promise((res) => requests.push({
      url,
      ok: (d) => act(async () => res({ ok: true, status: 200, json: async () => d })),
      status: (n) => act(async () => res({ ok: false, status: n, json: async () => ({}) })),
    }))
  }
})

async function mount(render: (props: any) => any, first: any) {
  const el = document.body.appendChild(document.createElement('div'))
  const root = createRoot(el)
  const Host = (p: any) => render(p)
  const set = (p: any) => act(async () => root.render(createElement(Host, p)))
  await set(first)
  return { el, set, unmount: () => act(async () => { root.unmount(); el.remove() }) }
}

async function mountHook(hook: 'cell' | 'full', onHistoryError?: (e: Error) => void) {
  let out: any
  const v = await mount((p) => {
    out = hook === 'cell'
      ? useChatSurface({ token: 't', subscribe, send, onHistoryError, ...p })
      : useChat('t', p.sessionId, subscribe, send, p.connectionId)
    return null
  }, { sessionId: 's1', connectionId: 1 })
  return { ...v, get: () => out, ids: () => out.messages.map((m: any) => m.id).join() }
}

test('mergeHistory: order, streaming copies and other sessions', () => {
  const ids = (m: any[]) => m.map((x) => x.id).join()
  expect(ids(mergeHistory([msg(2), msg(4)], [msg(1), msg(3)], 's1'))).toBe('m1,m2,m3,m4')
  expect(ids(mergeHistory([msg(9, { session_id: 's2' })], [msg(1)], 's1'))).toBe('m1')
  const partial = msg(1, { status: 'streaming', content: 'ab' })
  const longer = msg(1, { status: 'streaming', content: 'abcd' })
  const done = msg(1, { content: 'x' })
  expect(mergeHistory([longer], [partial], 's1')[0].content).toBe('abcd')
  expect(mergeHistory([partial], [longer], 's1')[0].content).toBe('abcd')
  // Text missed while disconnected: the copy with a hole loses, even when longer.
  expect(mergeHistory([msg(1, { status: 'streaming', content: 'ABCFGHIJ' })], [msg(1, { status: 'streaming', content: 'ABCDEFG' })], 's1')[0].content).toBe('ABCDEFG')
  expect(mergeHistory([longer], [done], 's1')[0].content).toBe('x')
  expect(mergeHistory([done], [longer], 's1')[0].content).toBe('x')
})

for (const hook of ['cell', 'full'] as const) {
  test(`${hook}: a message that arrives while history loads is kept`, async () => {
    const h = await mountHook(hook)
    await live(msg(5))
    await requests[0].ok([msg(1), msg(2)])
    expect(h.ids()).toBe('m1,m2,m5')
    await h.unmount()
  })
  test(`${hook}: a failed refetch keeps what is on screen`, async () => {
    const h = await mountHook(hook)
    await requests[0].ok([msg(1)])
    await h.set({ sessionId: 's1', connectionId: 2 })
    expect(requests).toHaveLength(2)
    await requests[1].status(500)
    expect(h.ids()).toBe('m1')
    await h.unmount()
  })
}

test('cell: switching session clears the old one, and its late answer is ignored', async () => {
  const h = await mountHook('cell')
  await live(msg(1))
  await h.set({ sessionId: 's2', connectionId: 1 })
  expect(h.ids()).toBe('')
  expect(h.get().loading).toBe(true)
  await requests[0].ok([msg(1), msg(2)])
  expect(h.ids()).toBe('')
  await requests[1].ok([msg(3, { session_id: 's2' })])
  expect(h.ids()).toBe('m3')
  await h.unmount()
})

test('cell: the first connection does not fetch twice; a reconnect fetches again', async () => {
  const h = await mountHook('cell')
  await h.set({ sessionId: 's1', connectionId: 0 })
  requests = []
  await h.set({ sessionId: 's1', connectionId: 1 })
  expect(requests).toHaveLength(0)
  await h.set({ sessionId: 's1', connectionId: 2 })
  expect(requests).toHaveLength(1)
  await h.unmount()
})

const surface = (p: any = {}) =>
  mount((q) => createElement(ChatSurface, { sessionId: 's1', density: 'cell', token: 't', subscribe, send, connectionId: 1, ...q } as any), p)
const box = (el: Element) => el.querySelector('textarea')!
const type = (el: Element, v: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box(el), v)
  box(el).dispatchEvent(new Event('input', { bubbles: true }))
})
const button = (el: Element, name: string) => [...el.querySelectorAll('button')].find((b) => b.textContent!.trim() === name)!
const click = (b: Element) => act(async () => { (b as HTMLElement).click() })
const enter = (el: Element) => act(async () => { box(el).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
const messagesSent = () => sent.filter((m) => m.type === 'send_message').map((m) => m.content)

test('a failed history load is reported, not shown as an empty chat, and can be retried', async () => {
  const errors: string[] = []
  const v = await surface({ onHistoryError: (e: Error) => errors.push(e.message) })
  await requests[0].status(500)
  expect(errors).toEqual(['Loading messages failed (500)'])
  expect(v.el.querySelector('[role=alert]')!.textContent).toContain('Couldn’t load messages')
  expect(v.el.textContent).not.toContain('No messages yet')
  await click(button(v.el, 'Retry'))
  expect(v.el.textContent).toContain('Loading messages')
  expect(v.el.textContent).not.toContain('No messages yet')
  expect(document.activeElement).toBe(box(v.el))
  await requests[1].ok([])
  expect(v.el.querySelector('[role=alert]')).toBeNull()
  expect(v.el.textContent).toContain('No messages yet')
  await v.unmount()
})

test('empty state, suggestions, label and placeholder come from the host', async () => {
  const v = await surface({ emptyState: 'Ask away', suggestions: ['First idea'], composerLabel: 'Question', placeholder: 'Type here' })
  await requests[0].ok([])
  expect(v.el.textContent).toContain('Ask away')
  expect(box(v.el).getAttribute('aria-label')).toBe('Question')
  expect(box(v.el).placeholder).toBe('Type here')
  await click(button(v.el, 'First idea'))
  expect(box(v.el).value).toBe('First idea')
  expect(messagesSent()).toEqual([])
  await v.unmount()
})

test('maxLength counts and blocks both Send and Enter; nothing typed is cut', async () => {
  const v = await surface({ maxLength: 5 })
  await requests[0].ok([])
  await type(v.el, 'abcdef')
  expect(box(v.el).value).toBe('abcdef')
  expect(v.el.textContent).toContain('6 / 5')
  expect(button(v.el, 'Send').disabled).toBe(true)
  await enter(v.el)
  expect(messagesSent()).toEqual([])
  await type(v.el, 'abcde')
  await enter(v.el)
  expect(messagesSent()).toEqual(['abcde'])
  expect(box(v.el).value).toBe('')
  await v.unmount()
})

test('sendDisabled blocks sending but not typing; offlineText replaces the default', async () => {
  const v = await surface({ sendDisabled: true, wsConnected: false, online: false, offlineText: 'No network' })
  await requests[0].ok([])
  await type(v.el, 'hi')
  await enter(v.el)
  expect(button(v.el, 'Send').disabled).toBe(true)
  expect(messagesSent()).toEqual([])
  expect(box(v.el).value).toBe('hi')
  expect(v.el.textContent).toContain('No network')
  await v.unmount()
})

test('the list is a labelled log, and a status line announces requests and finished replies', async () => {
  const v = await surface()
  await requests[0].ok([])
  expect(v.el.querySelector('[role=log]')!.getAttribute('aria-label')).toBe('Conversation')
  const status = () => v.el.querySelector('[role=status]')!.textContent
  expect(status()).toBe('')
  await emit({ type: 'status', session_id: 's1', state: 'thinking' })
  await emit({ type: 'permission_request', session_id: 's1', request_id: 'r1', tool_name: 'Bash', tool_input: {} })
  expect(status()).toBe('Claude needs your permission.')
  const first = v.el.querySelector('[role=status]')!.firstElementChild
  await emit({ type: 'permission_request', session_id: 's1', request_id: 'r2', tool_name: 'Bash', tool_input: {} })
  expect(v.el.querySelector('[role=status]')!.firstElementChild).not.toBe(first)
  await emit({ type: 'user_question', session_id: 's1', request_id: 'q1', question: 'q' })
  expect(status()).toBe('Claude asked a question.')
  await emit({ type: 'permission_request', session_id: 's1', request_id: 'r3', tool_name: 'Bash', tool_input: {} })
  expect(status()).toBe('Claude needs your permission.')
  await emit({ type: 'status', session_id: 's1', state: 'idle' })
  expect(status()).toBe('Reply finished.')
  await v.unmount()
})

test('pressing Enter twice while an attachment is being read sends once', async () => {
  const v = await surface()
  await requests[0].ok([])
  const input = v.el.querySelector('input[type=file]')!
  Object.defineProperty(input, 'files', { value: [new File(['body'], 'a.txt', { type: 'text/plain' })], configurable: true })
  await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) })
  await type(v.el, 'see file')
  await act(async () => {
    for (let i = 0; i < 2; i++) box(v.el).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await new Promise((r) => setTimeout(r, 50))
  })
  expect(messagesSent()).toEqual(['[Attached file: a.txt]\nbody\n\nsee file'])
  await v.unmount()
})

test('cell: a reconnect fills gaps but does not prepend history older than the seed', async () => {
  let out: any
  const v = await mount((p) => {
    out = useChatSurface({ sessionId: 's1', token: 't', subscribe, send, seedMessages: [msg(3), msg(4)] as any, ...p })
    return null
  }, { connectionId: 1 })
  await v.set({ connectionId: 2 })
  await requests[0].ok([1, 2, 3, 4, 5].map((n) => msg(n)))
  expect(out.messages.map((m: any) => m.id).join()).toBe('m3,m4,m5')
  await v.unmount()
})

test('cell: a message missed while down is recovered even if a newer one arrives first', async () => {
  const h = await mountHook('cell')
  await requests[0].ok([])
  await h.set({ sessionId: 's1', connectionId: 2 })
  await live(msg(2))
  await requests[1].ok([msg(1)])
  expect(h.ids()).toBe('m1,m2')
  await h.unmount()
})

test('typing while an attachment is read keeps only the new text', async () => {
  const v = await surface()
  await requests[0].ok([])
  const input = v.el.querySelector('input[type=file]')!
  Object.defineProperty(input, 'files', { value: [new File(['body'], 'a.txt', { type: 'text/plain' })], configurable: true })
  await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) })
  await type(v.el, 'delete the table')
  await act(async () => {
    box(v.el).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  // Locked for the person; text added by code (dictation) is kept.
  expect(box(v.el).readOnly).toBe(true)
  await type(v.el, 'delete the table please')
  await act(async () => { await new Promise((r) => setTimeout(r, 50)) })
  expect(messagesSent()).toEqual(['[Attached file: a.txt]\nbody\n\ndelete the table'])
  expect(box(v.el).value).toBe('please')
  expect(box(v.el).readOnly).toBe(false)
  await v.unmount()
})

test('cell: a finished reply is not extended by deltas still queued', async () => {
  const h = await mountHook('cell')
  await requests[0].ok([msg(1, { status: 'streaming', content: 'A' })])
  await act(async () => {
    handlers.forEach((f) => f({ type: 'text_delta', session_id: 's1', message_id: 'm1', content: 'B' }))
    handlers.forEach((f) => f({ type: 'message', session_id: 's1', message: msg(1, { content: 'AB' }) }))
    await new Promise((r) => setTimeout(r, 50))
  })
  expect(h.get().messages[0].content).toBe('AB')
  await h.unmount()
})

test('Tab cannot complete a command over text that is being sent', async () => {
  const messages = (globalThis as any).fetch
  ;(globalThis as any).fetch = (url: string) => url.includes('/api/messages/') ? messages(url)
    : Promise.resolve({ ok: true, json: async () => ({ commands: [{ name: 'review', description: '', kind: 'command', source: 'user' }] }) })
  const v = await surface()
  await requests[0].ok([])
  const input = v.el.querySelector('input[type=file]')!
  Object.defineProperty(input, 'files', { value: [new File(['body'], 'a.txt', { type: 'text/plain' })], configurable: true })
  await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) })
  await type(v.el, '/rev')
  expect(v.el.textContent).toContain('/review')
  const send = [...v.el.querySelectorAll('button')].find((b) => /send/i.test(b.getAttribute('aria-label') ?? b.textContent ?? ''))!
  await act(async () => {
    send.click()
    await Promise.resolve()
    box(v.el).dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
  })
  await act(async () => { await new Promise((r) => setTimeout(r, 50)) })
  expect(messagesSent()).toEqual(['[Attached file: a.txt]\nbody\n\n/rev'])
  expect(box(v.el).value).toBe('')
  await v.unmount()
})
