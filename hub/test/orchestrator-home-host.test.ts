/**
 * The orchestrator is pinned to its HOME host (the owner's PC) and never lands on a
 * CORCH slot supervisor (advertises `account_slot`) by default.
 *
 * Uses `mock.module` (process-global in Bun): run this file in isolation, as the
 * QC gate does (`bun test test/orchestrator-home-host.test.ts`).
 */
import { describe, test, expect, beforeEach, mock } from 'bun:test'

process.env.JWT_SECRET = process.env.JWT_SECRET || 'x'.repeat(32)
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://localhost:5432/placeholder'

const WIN_ROOT = 'C:\\Users\\artic\\GitHub'
const db = {
  sessions: [] as any[],
  runs: [] as any[],
  preferredSupervisorId: null as string | null,
  seq: 0,
}
const state = {
  sends: [] as any[],
  // Order matters: slot first == "pinged last" ordering from last_seen_at DESC.
  supervisors: [] as any[],
  online: new Set<string>(),
  slots: {} as Record<string, string>,
}

function setHosts() {
  state.supervisors = [
    { id: 'sup-slot', hostname: 'corch-linux', roots: ['/data/work'] },
    { id: 'sup-pc', hostname: 'TitaniumTower', roots: [WIN_ROOT] },
  ]
  state.online = new Set(['sup-slot', 'sup-pc'])
  state.slots = { 'sup-slot': 'acct-a' }
}

mock.module('../src/db/orchestrator-dal.ts', () => ({
  getOrchestratorState: async () => ({
    orchestrator_enabled: true,
    orchestrator_name: 'Orchestrator',
    orchestrator_custom_instructions: null,
    orchestrator_disabled_explicitly: false,
  }),
  findOpenOrchestratorSession: async () => db.sessions.find((s) => s.is_orchestrator && !s.deleted_at) ?? null,
}))
mock.module('../src/ws/supervisor-registry.ts', () => ({
  getSupervisor: (id: string) => {
    const s = state.supervisors.find((x) => x.id === id)
    return state.online.has(id) && s ? { roots: s.roots, hostname: s.hostname, accountSlot: state.slots[id] ?? null } : undefined
  },
  isSupervisorOnline: (id: string) => state.online.has(id),
  sendToSupervisor: (id: string, msg: any) => state.sends.push({ id, msg }),
  updateSupervisorState: async () => {},
}))
mock.module('../src/db/supervisor-dal.ts', () => ({
  listSupervisorsForUser: async () => state.supervisors,
  releaseSupervisorSlotIfClosed: async () => {},
}))
mock.module('../src/ws/idle-teardown.ts', () => ({ markOrchestratorSession: () => {} }))

async function run(strings: TemplateStringsArray, values: any[]): Promise<any> {
  const t = strings.join(' ').toLowerCase()
  if (t.includes('preferred_supervisor_id')) return [{ preferred_supervisor_id: db.preferredSupervisorId }]
  if (t.includes('from sessions') && t.includes('is_orchestrator = true')) {
    const row = db.sessions.find((s) => s.is_orchestrator && !s.deleted_at)
    return row ? [row] : []
  }
  if (t.includes('insert into sessions')) {
    const row = {
      id: `sess-${++db.seq}`, project_dir: values[2], status: 'offline', hostname: values[6], is_orchestrator: true, deleted_at: null,
    }
    db.sessions.push(row)
    return [row]
  }
  if (t.includes('from session_runs') && t.includes('session_id =')) return []
  if (t.includes('from supervisors') && t.includes('for update')) {
    return [{ concurrency_budget: 5, concurrency_override: null }]
  }
  if (t.includes('count(*)') && t.includes('from session_runs')) return [{ running: '0' }]
  if (t.includes('insert into session_runs')) {
    const row = { id: `run-${++db.seq}`, supervisor_id: values[2], repo_path: values[3] }
    db.runs.push(row)
    return [{ id: row.id }]
  }
  return []
}
const tagged = () => (s: TemplateStringsArray, ...v: any[]) => run(s, v)
const sqlMock: any = tagged()
sqlMock.begin = async (cb: (tx: any) => Promise<any>) => cb(tagged())
mock.module('../src/db/postgres.ts', () => ({ sql: sqlMock }))

const { launchOrchestrator, maybeAutoLaunchOrchestrator, __resetAutoLaunchDebounceForTests } =
  await import('../src/orchestrator/auto-launch.ts')

beforeEach(() => {
  db.sessions.length = 0
  db.runs.length = 0
  db.preferredSupervisorId = null
  db.seq = 0
  state.sends.length = 0
  setHosts()
  __resetAutoLaunchDebounceForTests()
})

describe('orchestrator host selection', () => {
  test('slot + PC online, no row: PC chosen even though the slot pinged last', async () => {
    const r = await launchOrchestrator({ userId: 'u1', skipIfRunning: false })
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.supervisorId).toBe('sup-pc')
      expect(r.cwd).toBe(WIN_ROOT)
    }
    expect(state.sends[0].id).toBe('sup-pc')
  })

  test('only a slot online, no row, nothing preferred: no_online_supervisor', async () => {
    state.online = new Set(['sup-slot'])
    const r = await launchOrchestrator({ userId: 'u1' })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toBe('no_online_supervisor')
    expect(state.sends.length).toBe(0)
  })

  test('a slot is used when it is the explicitly requested supervisor', async () => {
    const r = await launchOrchestrator({ userId: 'u1', preferSupervisorId: 'sup-slot' })
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.supervisorId).toBe('sup-slot')
  })

  test('a slot is used when it is the users preferred_supervisor_id', async () => {
    db.preferredSupervisorId = 'sup-slot'
    const r = await launchOrchestrator({ userId: 'u1' })
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.supervisorId).toBe('sup-slot')
  })

  test('existing row pins host and cwd (row dir under a root, case/slash-insensitive)', async () => {
    db.sessions.push({
      id: 'sess-1', is_orchestrator: true, status: 'offline', deleted_at: null,
      hostname: 'titaniumtower', project_dir: 'c:/users/artic/GitHub/',
    })
    // Even an explicit request for the slot cannot pull an existing row off its home host.
    const r = await launchOrchestrator({ userId: 'u1', preferSupervisorId: 'sup-slot', skipIfRunning: false })
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.supervisorId).toBe('sup-pc')
      expect(r.cwd).toBe('c:/users/artic/GitHub/')
      expect(r.reused).toBe(true)
    }
    expect(state.sends[0].id).toBe('sup-pc')
    expect(state.sends[0].msg.repo_path).toBe('c:/users/artic/GitHub/')
  })

  test('home host offline: no_online_supervisor, never hops to the slot', async () => {
    db.sessions.push({
      id: 'sess-1', is_orchestrator: true, status: 'offline', deleted_at: null,
      hostname: 'TitaniumTower', project_dir: WIN_ROOT,
    })
    state.online = new Set(['sup-slot'])
    const r = await launchOrchestrator({ userId: 'u1', skipIfRunning: false })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toBe('no_online_supervisor')
    expect(state.sends.length).toBe(0)
  })

  test('same hostname but project_dir outside its roots is not the home host', async () => {
    db.sessions.push({
      id: 'sess-1', is_orchestrator: true, status: 'offline', deleted_at: null,
      hostname: 'TitaniumTower', project_dir: 'D:\\Elsewhere',
    })
    const r = await launchOrchestrator({ userId: 'u1', skipIfRunning: false })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toBe('no_online_supervisor')
  })
})

describe('maybeAutoLaunchOrchestrator and slot hellos', () => {
  test('hello from a slot supervisor does not auto-launch the orchestrator', async () => {
    const r = await maybeAutoLaunchOrchestrator({ userId: 'u1', supervisorId: 'sup-slot' })
    expect(r.launched).toBe(false)
    expect(r.reason).toBe('slot_supervisor')
    expect(state.sends.length).toBe(0)
    expect(db.sessions.length).toBe(0)
  })

  test('hello from the PC still auto-launches there', async () => {
    const r = await maybeAutoLaunchOrchestrator({ userId: 'u1', supervisorId: 'sup-pc' })
    expect(r.launched).toBe(true)
    expect(state.sends[0].id).toBe('sup-pc')
  })

  test('hello from a slot that is the preferred supervisor may launch', async () => {
    db.preferredSupervisorId = 'sup-slot'
    const r = await maybeAutoLaunchOrchestrator({ userId: 'u1', supervisorId: 'sup-slot' })
    expect(r.launched).toBe(true)
    expect(state.sends[0].id).toBe('sup-slot')
  })
})
