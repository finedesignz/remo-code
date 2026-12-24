/** ReceiptsFeed under racing requests: no row is lost, and an older answer never replaces a newer one. */
import { expect, mock, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'

if (!(globalThis as any).document) GlobalRegistrator.register()
;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true

let reachEnd = () => {}
;(globalThis as any).IntersectionObserver = class {
  constructor(cb: any) {
    reachEnd = () => cb([{ isIntersecting: true }])
  }
  observe() {}
  disconnect() {}
}
let emit: (m: any) => void = () => {}
const subscribe = (fn: any) => {
  emit = fn
  return () => {}
}
mock.module('../src/hooks/useWebSocket', () => ({ useWebSocketContext: () => ({ subscribe, connectionId: 1 }) }))
const pending: Array<{ url: string; res: (v: any) => void }> = []
mock.module('../src/lib/api', () => ({ hubFetch: (_t: any, url: string) => new Promise((res) => pending.push({ url, res })) }))

const { act, createElement } = await import('react')
const { createRoot } = await import('react-dom/client')
const { ReceiptsFeed } = await import('../src/components/ReceiptsFeed')

const stamp = (n: number) => `2026-12-24T10:00:00.${String(n).padStart(6, '0')}Z`
const row = (n: number) => ({ id: `run:${String(n).padStart(6, '0')}`, kind: 'auto_dev', at: stamp(n), subject: `row${n}`, status: 'x' })
/** The hub's answer to `url` when rows 1..top exist. */
const page = (url: string, top: number) => {
  const before = new URL(url, 'http://x').searchParams.get('before')?.split('~')[0]
  const all = Array.from({ length: top }, (_, i) => row(top - i)).filter((r) => !before || r.at < before)
  const receipts = all.slice(0, 50)
  const last = receipts.at(-1)
  return { receipts, next_cursor: all.length > 50 && last ? `${last.at}~${last.id}` : null }
}
const answer = (p: { url: string; res: (v: any) => void }, top: number) => act(async () => p.res(page(p.url, top)))
const refresh = () =>
  act(async () => {
    emit({ type: 'automation_switch_changed' })
    await new Promise((r) => setTimeout(r, 1100))
  })

async function mount() {
  pending.length = 0
  const el = document.body.appendChild(document.createElement('div'))
  const root = createRoot(el)
  await act(async () => root.render(createElement(ReceiptsFeed, { token: 't' })))
  return {
    shown: () => [...el.querySelectorAll('li')].map((li) => Number(/row(\d+)/.exec(li.textContent!)![1])),
    unmount: () => act(async () => root.unmount()),
  }
}

test('an older page that lands after the list started over does not hide rows', async () => {
  const ui = await mount()
  await answer(pending.shift()!, 120)
  await act(async () => reachEnd())
  const older = pending.shift()!
  await refresh() // 60 new rows arrived: no overlap with what is loaded
  await answer(pending.shift()!, 180)
  await answer(older, 120)
  for (let i = 0; i < 10; i++) {
    await act(async () => reachEnd())
    const p = pending.shift()
    if (!p) break
    await answer(p, 180)
  }
  expect(ui.shown()).toEqual(Array.from({ length: 180 }, (_, i) => 180 - i))
  await ui.unmount()
})

test('a slow first answer does not replace a newer one', async () => {
  const ui = await mount()
  const slow = pending.shift()!
  await refresh()
  await answer(pending.shift()!, 4)
  await answer(slow, 3)
  expect(ui.shown()).toEqual([4, 3, 2, 1])
  await ui.unmount()
})
