/** TENANT-04: the accounts screen over /api/admin/users. */
import { describe, test, expect, beforeEach, afterEach, afterAll, mock } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'

if (!(globalThis as any).document) GlobalRegistrator.register()
;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true

class HubFetchError extends Error {
  constructor(public status: number, public body: any) { super('hub fetch error') }
}

const calls: string[] = []
let users: any[] = []
let refuse: string | null = null
mock.module('../src/lib/api', () => ({
  HubFetchError,
  hubFetch: async (_t: string, path: string, opts: any = {}) => {
    const method = opts.method ?? 'GET'
    calls.push(`${method} ${path}${opts.json?.email ? ` ${opts.json.email}` : ''}`)
    if (method === 'GET') return { users: users.map((u) => ({ ...u })) }
    if (refuse) throw new HubFetchError(409, { error: refuse })
    return {}
  },
}))

const { AccountsCard } = await import('../src/pages/settings/AccountsCard')
const { ProfileTab } = await import('../src/pages/settings/ProfileTab')
const React = await import('react')
const { act } = React
const { createRoot } = await import('react-dom/client')

afterAll(() => { mock.restore() })

let root: any
let host: HTMLDivElement
beforeEach(() => {
  calls.length = 0
  refuse = null
  users = [
    { id: 'me', email: 'op@example.com', role: 'admin', created_at: '2026-01-01T00:00:00Z', disabled_at: null },
    { id: 'u2', email: 'two@example.com', role: 'user', created_at: '2026-02-01T00:00:00Z', disabled_at: null },
    { id: 'u3', email: 'off@example.com', role: 'user', created_at: '2026-03-01T00:00:00Z', disabled_at: '2026-04-01T00:00:00Z' },
  ]
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => { root.unmount() })
  host.remove()
})

const render = (el: any) => act(async () => { root.render(el) })
const byLabel = (label: string) => host.querySelector(`[aria-label="${label}"]`) as HTMLButtonElement | null
const click = (el: Element) => act(async () => { (el as HTMLElement).click() })
const button = (text: string) => Array.from(host.querySelectorAll('[role="dialog"] button')).find((b) => b.textContent === text)!

describe('AccountsCard', () => {
  test('lists accounts and offers no way to disable your own', async () => {
    await render(<AccountsCard token="t" ownId="me" />)
    expect(host.textContent).toContain('two@example.com')
    expect(byLabel('Disable op@example.com')).toBeNull()
    expect(byLabel('Enable off@example.com')).not.toBeNull()
  })

  test('disabling asks first; cancel sends nothing', async () => {
    await render(<AccountsCard token="t" ownId="me" />)
    await click(byLabel('Disable two@example.com')!)
    expect(host.textContent).toContain('API keys are revoked')
    await click(button('Cancel'))
    expect(calls).toEqual(['GET /api/admin/users'])
    await click(byLabel('Disable two@example.com')!)
    await click(button('Disable'))
    expect(calls).toContain('POST /api/admin/users/u2/disable')
  })

  test('enables without asking', async () => {
    await render(<AccountsCard token="t" ownId="me" />)
    await click(byLabel('Enable off@example.com')!)
    expect(calls).toContain('POST /api/admin/users/u3/enable')
  })

  test('adds by email and says why the hub refused', async () => {
    await render(<AccountsCard token="t" ownId="me" />)
    const input = host.querySelector('input') as HTMLInputElement
    const type = (v: string) => act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, v)
      input.dispatchEvent(new window.Event('input', { bubbles: true }) as any)
    })
    const submit = () => act(async () => {
      host.querySelector('form')!.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }) as any)
    })
    refuse = 'account_exists'
    await type('  new@example.com ')
    await submit()
    expect(host.querySelector('[role="alert"]')!.textContent).toContain('already exists')
    expect(input.value).toContain('new@example.com')
    refuse = null
    await submit()
    expect(calls).toContain('POST /api/admin/users new@example.com')
    expect(input.value).toBe('')
  })

  test('a stale sign-in is explained', async () => {
    refuse = 're_auth_required'
    await render(<AccountsCard token="t" ownId="me" />)
    await click(byLabel('Enable off@example.com')!)
    expect(host.querySelector('[role="alert"]')!.textContent).toContain('sign in again')
    // A failed change still re-reads, so a half-stored one shows.
    expect(calls.filter((c) => c === 'GET /api/admin/users')).toHaveLength(2)
  })
})

describe('ProfileTab', () => {
  const profile = (role: string) => ({ id: 'me', email: 'op@example.com', display_name: null, role, session_count: 0 })

  test('shows accounts to an admin only', async () => {
    await render(<ProfileTab token="t" profile={profile('user')} onUpdateProfile={async () => {}} />)
    expect(calls).not.toContain('GET /api/admin/users')
    await render(<ProfileTab token="t" profile={profile('admin')} onUpdateProfile={async () => {}} />)
    expect(calls).toContain('GET /api/admin/users')
  })
})
