/** MSESS-09: nesting and renaming in the sidebar, and the nested Connections rows. */
import { describe, test, expect, beforeEach, afterEach, mock } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'

if (!(globalThis as any).document) GlobalRegistrator.register()
;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true

const React = await import('react')
const { act } = React
const { createRoot } = await import('react-dom/client')
const { Sidebar } = await import('../src/components/Sidebar')
const { MobileSessionControls } = await import('../src/components/MobileSessionControls')
const { RepoSessionList } = await import('../src/components/RepoSessionList')

const REPO = {
  repo_key: 'github://acme/app', github_owner: 'acme', github_repo: 'app', project_dir: 'C:/gh/app',
  status: 'online', active: true, last_activity: null, created_at: '',
}
const primary: any = { id: 'primary-1', name: 'app', session_handle: null, ...REPO }
const extra: any = { id: 'extra-01', name: 'app #2', session_handle: 'h2', ...REPO }

let root: any
let host: HTMLDivElement
beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host) })
afterEach(async () => { await act(async () => root.unmount()); host.remove() })

const render = (el: any) => act(async () => { root.render(el) })
const row = (label: string) => host.querySelector<HTMLElement>(`[role="button"][aria-label="${label}"]`)!
const field = () => document.querySelector<HTMLInputElement>('input[aria-label^="Name for"]')
const press = (el: Element, key: string) =>
  act(async () => { el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })) })
const click = (el: Element) => act(async () => { (el as HTMLElement).click() })
const type = (value: string) => act(async () => {
  const el = field()!
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
})

const sidebar = (sessions: any[], onRenameSession: any, onSelectSession: any = () => {}) => React.createElement(Sidebar, {
  sessions, activeSessionId: null, onSelectSession, onDeleteSession: async () => {}, onShowConnect() {}, onShowApiKey() {},
  onNavigate() {}, onRefresh() {}, connected: true, user: {} as any, signOut() {}, onRenameSession,
})

describe('sidebar', () => {
  test('nests the sessions of one repo; a repo with one session keeps its plain row', async () => {
    await render(sidebar([extra, primary], undefined))
    const group = host.querySelector('[role="group"][aria-label="Sessions of acme/app"]')!
    expect([...group.querySelectorAll('[role="button"]')].map((r) => r.getAttribute('aria-label'))).toEqual(['app', 'app #2'])
    await render(sidebar([primary], undefined))
    expect(host.querySelector('[role="group"]')).toBeNull()
    expect(row('acme/app')).not.toBeNull()
  })

  test('F2 renames in place: Enter saves once and does not open the session', async () => {
    const rename = mock(async () => ({ ok: true }))
    const select = mock(() => {})
    await render(sidebar([primary, extra], rename, select))
    await press(row('app #2'), 'F2')
    expect(field()!.value).toBe('app #2')
    await type('  Hotfix ')
    await press(field()!, 'Enter')
    expect(rename.mock.calls).toEqual([['extra-01', 'Hotfix']] as any)
    expect(field()).toBeNull()
    expect(select).not.toHaveBeenCalled()
  })

  test('Escape, an empty name and an unchanged name save nothing', async () => {
    const rename = mock(async () => ({ ok: true }))
    await render(sidebar([primary, extra], rename))
    for (const [value, key] of [['Other', 'Escape'], ['  ', 'Enter'], ['app #2', 'Enter']]) {
      await press(row('app #2'), 'F2')
      await type(value!)
      await press(field()!, key!)
      expect(field()).toBeNull()
    }
    expect(rename).not.toHaveBeenCalled()
  })

  test('a failed rename from the details menu is reported', async () => {
    await render(sidebar([primary, extra], async () => ({ ok: false })))
    await click(host.querySelector('[aria-label="Session details for app #2"]')!)
    await click(document.querySelector('[aria-label="Rename app #2"]')!)
    await type('Hotfix')
    await press(field()!, 'Enter')
    expect(host.querySelector('[role="status"]')!.textContent).toContain('Rename failed')
  })
})

test('mobile controls: tapping outside the menu saves the name being typed', async () => {
  const rename = mock(async () => ({ ok: true }))
  await render(React.createElement(MobileSessionControls, {
    session: extra, onCancel() {}, onDeleteSession: async () => {}, onRenameSession: rename,
  } as any))
  await click(host.querySelector('[aria-label="Session controls for app #2"]')!)
  await click(document.querySelector('[aria-label="Rename app #2"]')!)
  await type('Hotfix')
  await act(async () => { document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })) })
  expect(rename.mock.calls).toEqual([['extra-01', 'Hotfix']] as any)
  expect(document.querySelector('[data-mobile-session-menu][role="dialog"]')).toBeNull()
})

test('Connections rows: only additional sessions get start and disconnect controls', async () => {
  const launch = mock(() => {})
  const disconnect = mock(() => {})
  const offline = { ...extra, id: 'extra-02', name: 'app #3', status: 'offline', active: false }
  const el = (online: boolean) => React.createElement(RepoSessionList, {
    repoName: 'acme/app', sessions: [primary, extra, offline], online, onLaunch: launch, onDisconnect: disconnect,
  })
  await render(el(true))
  expect([...host.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))).toEqual(['Disconnect app #2', 'Start app #3'])
  expect([...host.querySelectorAll('a')].map((a) => a.getAttribute('href'))[1]).toBe('#/?session=extra-01')
  await click(host.querySelector('[aria-label="Disconnect app #2"]')!)
  await click(host.querySelector('[aria-label="Start app #3"]')!)
  expect(disconnect.mock.calls).toEqual([[extra]] as any)
  expect(launch.mock.calls).toEqual([[offline]] as any)
  await render(el(false))
  expect(host.querySelector<HTMLButtonElement>('[aria-label="Start app #3"]')!.disabled).toBe(true)
})
