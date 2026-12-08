/**
 * A stop followed by a Start inside 30s must not be refused as a "stale reconnect".
 *
 * `recentlyDisconnectedForProjectDir` refuses an agent whose project_dir matches a
 * session soft-deleted within the window (a stale process that survived the delete).
 * A session_runs row opened AFTER that delete (and still open, same dir) is a
 * hub-initiated launch and must exempt the connect. The in-memory `sql` below
 * evaluates exactly the predicate the real query states.
 */
import { describe, test, expect, beforeEach, mock } from 'bun:test'

process.env.JWT_SECRET = process.env.JWT_SECRET || 'x'.repeat(32)
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://localhost:5432/placeholder'

const model = {
  sessions: [] as Array<{ id: string; user_id: string; project_dir: string; deleted_at: number | null }>,
  runs: [] as Array<{ user_id: string; repo_path: string; started_at: number; ended_at: number | null }>,
  lastText: '',
}
const NOW = 1_000_000

mock.module('../src/db/postgres.ts', () => ({
  sql: async (strings: TemplateStringsArray, ...v: any[]) => {
    const text = strings.join('?')
    model.lastText = text
    const [userId, projectDir, withinSeconds] = v
    const exempting = /not exists/i.test(text)
    return model.sessions
      .filter((s) => s.user_id === userId && s.project_dir === projectDir && s.deleted_at !== null)
      .filter((s) => s.deleted_at! > NOW - Number(withinSeconds) * 1000)
      .filter(
        (s) =>
          !exempting ||
          !model.runs.some(
            (r) =>
              r.user_id === s.user_id && r.ended_at === null && r.started_at > s.deleted_at! &&
              r.repo_path.replace(/\\/g, '/') === projectDir,
          ),
      )
      .map((s) => ({ id: s.id, deleted_at: s.deleted_at }))
  },
}))

const { recentlyDisconnectedForProjectDir } = await import('../src/db/dal.ts')

beforeEach(() => {
  model.sessions.length = 0
  model.runs.length = 0
})

describe('recentlyDisconnectedForProjectDir', () => {
  const dir = 'C:/Users/artic/GitHub'

  test('stale agent after a delete, no newer launch: refused', async () => {
    model.sessions.push({ id: 's1', user_id: 'u1', project_dir: dir, deleted_at: NOW - 5_000 })
    expect(await recentlyDisconnectedForProjectDir('u1', dir, 30)).toMatchObject({ id: 's1' })
  })

  test('stop then Start: a run opened after the delete exempts the connect', async () => {
    model.sessions.push({ id: 's1', user_id: 'u1', project_dir: dir, deleted_at: NOW - 5_000 })
    model.runs.push({ user_id: 'u1', repo_path: 'C:\\Users\\artic\\GitHub', started_at: NOW - 1_000, ended_at: null })
    expect(await recentlyDisconnectedForProjectDir('u1', dir, 30)).toBeNull()
  })

  test('a run that started BEFORE the delete does not exempt', async () => {
    model.sessions.push({ id: 's1', user_id: 'u1', project_dir: dir, deleted_at: NOW - 5_000 })
    model.runs.push({ user_id: 'u1', repo_path: 'C:\\Users\\artic\\GitHub', started_at: NOW - 9_000, ended_at: null })
    expect(await recentlyDisconnectedForProjectDir('u1', dir, 30)).toMatchObject({ id: 's1' })
  })

  test('outside the window: not refused', async () => {
    model.sessions.push({ id: 's1', user_id: 'u1', project_dir: dir, deleted_at: NOW - 60_000 })
    expect(await recentlyDisconnectedForProjectDir('u1', dir, 30)).toBeNull()
  })
})
