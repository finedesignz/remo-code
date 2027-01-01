/** MSESS-09: the "+" dialog and the session it copies. */
import { describe, test, expect, beforeEach, afterEach } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'

if (!(globalThis as any).document) GlobalRegistrator.register()
;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true

const React = await import('react')
const { act } = React
const { createRoot } = await import('react-dom/client')
const { NewSessionModal, newSessionError } = await import('../src/components/NewSessionModal')
const { repoBaseSession, repoRowSessions, remoteIsRepo } = await import('../src/lib/session-list')
const { useSessions } = await import('../src/hooks/useSessions')

const REPO = { repo_key: 'github://acme/app', status: 'offline', last_activity: null, created_at: '', hostname: 'box' }
const primary: any = { id: 'p', name: 'app', session_handle: null, project_dir: 'C:/gh/app', ...REPO }
const extra: any = { id: 'x', name: 'app #2', session_handle: 'h', project_dir: 'C:/gh/app-fix', ...REPO }
const ref = { ident: 'github://acme/app', path: 'C:\\gh\\app', hostname: 'BOX' }

describe('repoBaseSession', () => {
  test('is the primary of that repo on that machine', () => {
    expect(repoBaseSession([extra, primary], ref)?.id).toBe('p')
    expect(repoBaseSession([extra], ref)).toBeNull()
    expect(repoBaseSession([{ ...primary, hostname: 'other' }], ref)).toBeNull()
  })
})

let root: any
let host: HTMLDivElement
beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host) })
afterEach(async () => { await act(async () => root.unmount()); host.remove() })

const click = (el: Element) => act(async () => { (el as HTMLElement).click() })
const button = (text: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === text)!
const radio = (value: string) => document.querySelector(`input[type="radio"][value="${value}"]`)!

describe('NewSessionModal', () => {
  const open = async (onCreate: (input: any) => Promise<string | null>) =>
    act(async () => { root.render(React.createElement(NewSessionModal, { repoName: 'acme/app', onClose() {}, onCreate })) })

  test('asks for a worktree by default and sends no acknowledgement', async () => {
    const sent: any[] = []
    await open(async (input) => { sent.push(input); return null })
    await click(button('Create and start'))
    expect(sent).toEqual([{ mode: 'worktree' }])
  })

  test('sharing the folder needs the box ticked, and a refusal stays on screen', async () => {
    const sent: any[] = []
    await open(async (input) => { sent.push(input); return 'No.' })
    await click(radio('same_dir'))
    expect(button('Create and start').disabled).toBe(true)
    await click(document.querySelector('input[type="checkbox"]')!)
    await click(button('Create and start'))
    expect(sent).toEqual([{ mode: 'same_dir', acknowledge_shared_tree: true }])
    expect(document.querySelector('[role="alert"]')!.textContent).toBe('No.')
  })

  test('refusals read as plain words', () => {
    expect(newSessionError('at_capacity', { scope: 'repo', cap: 4 })).toContain('limit of 4')
    expect(newSessionError('something_new')).toBe('Could not create the session.')
  })
})

describe('a folder with no GitHub repo', () => {
  const local = { repo_key: null, status: 'offline', last_activity: null, created_at: '', hostname: 'box' }
  const main: any = { id: 'p', name: 'tool', session_handle: null, project_dir: 'C:/x/tool', ...local }
  const tree: any = { id: 'w', name: 'tool #2', session_handle: 'h', project_dir: 'C:/x/tool-2', tree_base_dir: 'C:/x/tool', ...local }
  const row = { ident: 'path://C:\\x\\tool', path: 'C:\\x\\tool', hostname: 'box' }
  test('its row lists the worktree session made from it', () => {
    expect(repoRowSessions([tree, main], row).map((s) => s.id).sort()).toEqual(['p', 'w'])
    expect(repoBaseSession([tree, main], row)?.id).toBe('p')
  })
  test('another folder does not take that worktree', () => {
    expect(repoRowSessions([tree, main], { ...row, path: 'C:\\x\\other' })).toEqual([])
  })
})

describe('another clone of the same repo', () => {
  const base = { id: 'a', project_dir: 'D:\\a\\app', hostname: null, repo_key: 'github://o/app', session_handle: null, kind: 'repo' } as any
  const ref = { ident: 'github://o/app', path: 'D:\\b\\app', hostname: null }
  // The scanner marks a second clone non-canonical and the page hides it, so the rule must not
  // depend on which folders are listed.
  test('does not lend its session to this folder, listed or not', () => {
    expect(repoBaseSession([base], ref)).toBeNull()
  })
  test('the primary of this folder is used when another clone also has a session', () => {
    const here = { ...base, id: 'b', project_dir: 'd:/b/app/' }
    expect(repoBaseSession([base, here], ref)?.id).toBe('b')
  })
  test('a remote matches only its exact repo', () => {
    expect(remoteIsRepo('https://github.com/o/app-web.git', 'o/app')).toBe(false)
    expect(remoteIsRepo('git@github.com:o/app.git', 'o/app')).toBe(true)
    expect(remoteIsRepo('https://github.com/O/App/', 'o/app')).toBe(true)
  })
})

describe('a create with no answer', () => {
  const real = globalThis.fetch
  afterEach(() => { (globalThis as any).fetch = real })
  test('is retried with the same request_id, and a refusal ends that', async () => {
    const sent: string[] = []
    const answers: Array<() => Response> = [
      () => { throw new TypeError('connection lost') },
      () => Response.json({ error: 'at_capacity' }, { status: 429 }),
      () => Response.json({ session_id: 's' }),
    ]
    ;(globalThis as any).fetch = async (url: string, init: any) => {
      if (!String(url).includes('/additional')) return Response.json([])
      sent.push(JSON.parse(init.body).request_id)
      return answers.shift()!()
    }
    let api: any
    const Host = () => { api = useSessions('t'); return null }
    await act(async () => { root.render(React.createElement(Host)) })
    const results: any[] = []
    for (let i = 0; i < 3; i++) await act(async () => { results.push(await api.createRepoSession('p', { mode: 'worktree' })) })
    expect(results.map((r) => r.error ?? r.id)).toEqual(['no_answer', 'at_capacity', 's'])
    expect(sent[1]).toBe(sent[0])
    expect(sent[2]).not.toBe(sent[1])
  })
})
