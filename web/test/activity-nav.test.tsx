/** The Activity page (receipts) is reachable from the primary nav (md up) and the profile menu (phones). */
import { expect, mock, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'

if (!(globalThis as any).document) GlobalRegistrator.register()
;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true

mock.module('../src/lib/api', () => ({ hubFetch: () => new Promise(() => {}), hubUrl: '', hasSessionCookie: () => true }))

const { act, createElement } = await import('react')
const { createRoot } = await import('react-dom/client')
const { renderToStaticMarkup } = await import('react-dom/server')
const { AppShell } = await import('../src/components/ui/AppShell')
const { HeaderRight } = await import('../src/components/ui/HeaderRight')
const { activeTopRoute, buildTopNav } = await import('../src/lib/ui/nav')

test('#/activity is its own top route, with or without a tab', () => {
  expect(activeTopRoute('#/activity')).toBe('activity')
  expect(activeTopRoute('#/activity?tab=runs')).toBe('activity')
  expect(buildTopNav('activity').filter((i) => i.active).map((i) => i.href)).toEqual(['#/activity'])
})

test('desktop nav links to Activity', () => {
  const html = renderToStaticMarkup(createElement(AppShell, { nav: buildTopNav('home'), children: 'x' }))
  expect(html).toMatch(/<a href="#\/activity"[^>]*aria-label="Activity"/)
})

test('the profile menu opens Activity on phones', async () => {
  const visited: string[] = []
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  await act(async () => {
    root.render(createElement(HeaderRight, {
      token: '', user: { id: 'u', email: 'a@b.test', role: 'user' }, signOut: () => {},
      onNavigate: (h: string) => visited.push(h), subscribe: () => () => {},
    }))
  })
  await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="Open profile menu"]')!.click() })
  const item = [...host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) => b.textContent === 'Activity')!
  expect(item.className).toContain('md:hidden')
  await act(async () => { item.click() })
  expect(visited).toEqual(['#/activity'])
  await act(async () => { root.unmount() })
})
