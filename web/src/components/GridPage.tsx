/**
 * GridPage — desktop multichat grid view (Phase 03 / PLAN-004).
 *
 * Mounted at `#/grid` and `#/grid/:tabId`. Top: tab bar. Body: CSS grid of
 * `<ChatSurface density="cell">` for the active tab's sessions.
 *
 * Data ownership:
 *  - Tab list fetched here via `chat-tabs-api.listTabs`.
 *  - Per-cell messages: ONE batch fetch (`batchMessages`) on tab activation,
 *    seeded into each `<ChatSurface>` (which then takes over via its WS sub).
 *  - WS subscription: each cell subscribes for its own sessionId via the
 *    self-owned data path on `<ChatSurface>` (see useChatSurface).
 *
 * Active cell:
 *  - Tracked in component state + `sessionStorage` (NOT URL — too noisy per
 *    Phase 03 CONTEXT.md).
 *  - Document-level paste/drop are scoped via `data-chat-surface-cell-id` so
 *    typing in cell A's input keeps paste routed to A, not the active cell.
 */
import { useEffect, useState, useCallback, useMemo, useRef } from 'react'
import { useWebSocketContext } from '../hooks/useWebSocket'
import { ChatSurface } from './ChatSurface'
import { TerminalSurface } from './TerminalSurface'
import { useClientConfig } from '../hooks/useClientConfig'
import {
  type TabWithSessions,
  type SessionRef,
  type TabLayout,
  MAX_CELLS_PER_TAB,
  DEFAULT_TAB_ID,
  listTabs,
  createTab,
  patchTab,
  deleteTab,
  reorderTabs as reorderTabsApi,
  addSessionToTab,
  removeSessionFromTab,
  batchMessages,
  getGridState,
  patchGridState,
} from '../lib/chat-tabs-api'
import { SessionPicker } from './SessionPicker'
import { MobileAccordion } from './MobileAccordion'
import type { ChatMessage } from '../hooks/useChat'
import type { CodeSession } from '../hooks/useSessions'
import { useSessions } from '../hooks/useSessions'
import { repoSessionList } from '../lib/session-list'
import { SharedTreeBadge } from './SharedTreeBadge'

const ACTIVE_CELL_KEY = (tabId: string) => `grid:lastActiveCell:${tabId}`

interface Props {
  token: string
  tabId?: string
}

export function GridPage({ token, tabId: tabIdFromUrl }: Props) {
  // REVIEW BL-01: shared WS from context.
  const { connected, connectionId, send, subscribe } = useWebSocketContext()

  // PTY cutover (mirrors ChatLayout): when the client-config flag (or the
  // dev/opt-in localStorage override) is set, each grid cell renders the
  // raw-terminal TerminalSurface — the SAME surface single view uses — instead
  // of the stream-json ChatSurface. ChatSurface stays the fallback when off.
  const clientConfig = useClientConfig()
  const localPtyOverride = (() => {
    try { return localStorage.getItem('remo:pty-interactive') === '1' } catch { return false }
  })()
  const ptyInteractive = clientConfig.pty_interactive || localPtyOverride

  const [tabs, setTabs] = useState<TabWithSessions[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  // Transient inline notice for grid move actions (e.g. target tab full).
  const [moveNotice, setMoveNotice] = useState<string | null>(null)
  useEffect(() => {
    if (!moveNotice) return
    const t = setTimeout(() => setMoveNotice(null), 3000)
    return () => clearTimeout(t)
  }, [moveNotice])
  const [activeTabId, setActiveTabId] = useState<string | undefined>(tabIdFromUrl)
  const [pickerOpen, setPickerOpen] = useState(false)
  // Layout for the VIRTUAL Default tab (can't persist to a chat_tabs row).
  const [defaultLayout, setDefaultLayout] = useState<TabLayout>('auto-fit')
  const [seedByTab, setSeedByTab] = useState<Record<string, Record<string, ChatMessage[]>>>({})
  const [activeCellId, setActiveCellIdState] = useState<string | null>(null)
  // Per-session unread counter — incremented when a 'message' event arrives
  // for a cell that is NOT currently the active cell. Reset when the cell
  // becomes active. Surfaced as a soft badge on the cell header and counted
  // for a polite aria-live announcer (count only, never message body).
  const [unreadBySession, setUnreadBySession] = useState<Record<string, number>>({})
  // Persisted grid state from the DB (active tab + focused cell), loaded once.
  // Used as the source of truth for restoring focus on reload/device switch;
  // sessionStorage remains a synchronous fallback.
  const gridStateRef = useRef<{ active_tab_id: string | null; active_session_id: string | null } | null>(null)
  const [gridStateLoaded, setGridStateLoaded] = useState(false)

  // Persist active cell per tab to sessionStorage (fast local cache) AND to the
  // DB grid-state (cross-reload/device durability — Phase 13). The DB write is
  // fire-and-forget; sessionStorage is the synchronous fallback.
  const setActiveCellId = useCallback((id: string | null) => {
    setActiveCellIdState(id)
    if (id) {
      // Activating a cell clears its unread count.
      setUnreadBySession(prev => {
        if (!prev[id]) return prev
        const next = { ...prev }
        delete next[id]
        return next
      })
    }
    if (!activeTabId) return
    try {
      if (id) sessionStorage.setItem(ACTIVE_CELL_KEY(activeTabId), id)
      else sessionStorage.removeItem(ACTIVE_CELL_KEY(activeTabId))
    } catch {}
    // Persist focused cell to the DB so it survives reload / device switch.
    patchGridState(token, { active_session_id: id }).catch(() => {})
  }, [activeTabId, token])

  // Initial load
  useEffect(() => {
    let cancelled = false
    setLoading(true)
    listTabs(token)
      .then((list) => {
        if (cancelled) return
        setTabs(list)
        setLoading(false)
      })
      .catch((e) => {
        if (cancelled) return
        setError(e?.message ?? 'Failed to load tabs')
        setLoading(false)
      })
    // Load persisted grid state in parallel (best-effort). Stored in a ref so
    // the URL/tab-restore + active-cell-restore effects can consult it once.
    getGridState(token)
      .then((gs) => { if (!cancelled) { gridStateRef.current = gs; setGridStateLoaded(true) } })
      .catch(() => { if (!cancelled) { gridStateRef.current = { active_tab_id: null, active_session_id: null }; setGridStateLoaded(true) } })
    return () => { cancelled = true }
  }, [token])

  // Sync activeTabId ← URL. Replace (not push) to keep history clean. The
  // virtual Default tab (DEFAULT_TAB_ID) is always a valid target even with no
  // user tabs. Restore priority: URL → persisted grid-state → Default.
  useEffect(() => {
    if (loading || !gridStateLoaded) return
    const isValid = (id?: string | null) =>
      !!id && (id === DEFAULT_TAB_ID || tabs.some(t => t.id === id))
    if (isValid(tabIdFromUrl)) {
      setActiveTabId(tabIdFromUrl)
      return
    }
    // No (valid) tab in URL: prefer the persisted active tab, else Default.
    const persisted = gridStateRef.current?.active_tab_id
    const target = isValid(persisted) ? persisted! : DEFAULT_TAB_ID
    setActiveTabId(target)
    window.location.replace(`#/grid/${target}`)
  }, [tabs, tabIdFromUrl, loading, gridStateLoaded])

  // Active-cell-scoped paste/drop. ChatSurface already handles paste on its
  // textarea + drop on its root. The remaining case: focus is OUTSIDE all
  // cells (e.g. tab chip, page background) — route to the active cell by
  // synthesizing a paste/drop into its root.
  useEffect(() => {
    if (!activeCellId) return
    const handlePaste = (e: ClipboardEvent) => {
      const target = document.activeElement as HTMLElement | null
      // If focus is inside ANY cell (its own textarea), let the cell handle it.
      if (target?.closest?.('[data-chat-surface-cell-id]')) return
      // Only act if there are actual files (images) on the clipboard.
      const items = e.clipboardData?.items
      if (!items) return
      const hasFile = Array.from(items).some(it => it.kind === 'file')
      if (!hasFile) return
      const activeRoot = document.querySelector(`[data-chat-surface-cell-id="${activeCellId}"]`)
      if (!activeRoot) return
      // Bubble a synthetic paste into the active cell's textarea.
      const ta = activeRoot.querySelector('textarea') as HTMLTextAreaElement | null
      if (!ta) return
      e.preventDefault()
      ta.focus()
      // Manually dispatch a new ClipboardEvent on the textarea so its onPaste fires.
      try {
        const dt = new DataTransfer()
        for (const it of items) {
          if (it.kind === 'file') {
            const f = it.getAsFile()
            if (f) dt.items.add(f)
          }
        }
        const synthetic = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })
        ta.dispatchEvent(synthetic)
      } catch {}
    }
    document.addEventListener('paste', handlePaste)
    return () => document.removeEventListener('paste', handlePaste)
  }, [activeCellId])

  // Track unread messages for visible non-active cells. We only count
  // server-emitted `message` events (the final persisted assistant message
  // or a user echo) — never every text_delta, which would be too noisy.
  // The active cell's counter is held at zero so the user's own focused
  // cell never shows an "unread" badge.
  const activeCellRef = useRef(activeCellId)
  useEffect(() => { activeCellRef.current = activeCellId }, [activeCellId])
  const visibleIdsRef = useRef<Set<string>>(new Set())
  useEffect(() => {
    visibleIdsRef.current = new Set()
  }, [activeTabId])
  useEffect(() => {
    const unsub = subscribe((msg: any) => {
      if (msg?.type !== 'message') return
      const sid = msg.session_id as string | undefined
      if (!sid) return
      if (!visibleIdsRef.current.has(sid)) return
      if (sid === activeCellRef.current) return
      // Skip user's own outgoing message echoes — only count assistant replies.
      if (msg.message?.role && msg.message.role !== 'assistant') return
      setUnreadBySession(prev => ({ ...prev, [sid]: (prev[sid] ?? 0) + 1 }))
    })
    return unsub
  }, [subscribe])

  // Restore active cell for the current tab. On the FIRST restore after load,
  // prefer the DB-persisted focused cell (Phase 13 — survives reload/device).
  // On subsequent tab switches use the per-tab sessionStorage cache so we don't
  // wrongly apply tab A's persisted cell to tab B.
  const cellRestoredRef = useRef(false)
  useEffect(() => {
    if (!activeTabId) {
      setActiveCellIdState(null)
      return
    }
    if (!cellRestoredRef.current) {
      cellRestoredRef.current = true
      const persisted = gridStateRef.current?.active_session_id ?? null
      if (persisted) {
        setActiveCellIdState(persisted)
        return
      }
    }
    try {
      const saved = sessionStorage.getItem(ACTIVE_CELL_KEY(activeTabId))
      setActiveCellIdState(saved)
    } catch {
      setActiveCellIdState(null)
    }
  }, [activeTabId])

  // Persist the active tab to the DB whenever it changes (fire-and-forget).
  useEffect(() => {
    if (loading || !activeTabId) return
    patchGridState(token, { active_tab_id: activeTabId }).catch(() => {})
  }, [activeTabId, loading, token])

  // Look up the user's sessions: identifies the orchestrator (pinned to cell 0)
  // AND drives the VIRTUAL Default tab's membership (all active sessions — same
  // source List View uses). Live-updates via the shared WS `session_list`.
  const { sessions: allSessions } = useSessions(token, subscribe, connectionId)
  // Cloud sessions have no PTY — they always render the chat surface.
  const cloudSessionIds = useMemo(
    () => new Map(allSessions.filter(s => s.cloud_session_id).map(s => [s.id, s.cloud_session_id as string])),
    [allSessions],
  )
  const treeSharers = useMemo(() => new Map(allSessions.map(s => [s.id, s.shares_tree_with])), [allSessions])
  // Tab membership rows carry the name from when the tab was loaded.
  const liveSessions = useMemo(() => new Map(allSessions.map(s => [s.id, s])), [allSessions])
  const orchestratorId = useMemo(
    () => allSessions.find((s) => s.is_orchestrator)?.id ?? null,
    [allSessions],
  )

  // Virtual Default tab (Phase 13). Membership = all currently-active sessions,
  // computed (never persisted as chat_tab_sessions rows). Always present, first,
  // and not user-editable (no rename/delete/reorder/picker).
  const defaultTab = useMemo<TabWithSessions>(() => {
    // Collapse worktrees by repo_key + connected-first sort (shared selector) so
    // a repo's worktree dirs never appear as their own cells. Filter to active
    // (supervisor-hosted) sessions — Default-tab membership.
    const active = repoSessionList(allSessions.filter((s) => s.active))
    const sessions: SessionRef[] = active.map((s, i) => ({
      session_id: s.id,
      position: i,
      name: s.name,
      project_dir: s.project_dir,
      status: s.status,
    }))
    return {
      id: DEFAULT_TAB_ID,
      user_id: '',
      name: 'Default',
      layout: 'auto-fit',
      position: -1,
      created_at: '',
      updated_at: '',
      sessions,
    }
  }, [allSessions])

  // Tabs as rendered: virtual Default always first, then user tabs by position.
  const displayTabs = useMemo<TabWithSessions[]>(() => {
    const userTabs = [...tabs].sort((a, b) => a.position - b.position)
    return [defaultTab, ...userTabs]
  }, [defaultTab, tabs])

  const activeTab = useMemo(
    () => displayTabs.find(t => t.id === activeTabId) ?? null,
    [displayTabs, activeTabId],
  )
  const isDefaultTab = activeTabId === DEFAULT_TAB_ID

  // Visible session ids (capped at 12 per Phase 03 lock). Orchestrator (when
  // present) always pins to cell 0.
  const visibleSessions = useMemo(() => {
    if (!activeTab) return []
    const sorted = [...activeTab.sessions].sort((a, b) => a.position - b.position)
    if (orchestratorId) {
      const idx = sorted.findIndex((s) => s.session_id === orchestratorId)
      if (idx > 0) {
        const [orch] = sorted.splice(idx, 1)
        sorted.unshift(orch)
      }
    }
    return sorted.slice(0, MAX_CELLS_PER_TAB)
      .map((s) => ({ ...s, name: liveSessions.get(s.session_id)?.name ?? s.name }))
  }, [activeTab, orchestratorId, liveSessions])

  const overflowCount = (activeTab?.sessions.length ?? 0) - visibleSessions.length

  // Keep ref in sync with currently rendered cells so the message subscriber
  // can scope unread counting to visible-but-inactive cells only.
  useEffect(() => {
    visibleIdsRef.current = new Set(visibleSessions.map(s => s.session_id))
  }, [visibleSessions])

  // Polite announcer text — count only, never message body, per a11y rule.
  const totalUnread = useMemo(
    () => Object.values(unreadBySession).reduce((a, b) => a + b, 0),
    [unreadBySession],
  )

  // Default active cell = first visible cell.
  useEffect(() => {
    if (!activeTab) return
    if (!activeCellId || !visibleSessions.some(s => s.session_id === activeCellId)) {
      const first = visibleSessions[0]?.session_id ?? null
      setActiveCellId(first)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTabId, visibleSessions.length])

  // One batch fetch on tab activation. Seed all cells from a single round-trip.
  useEffect(() => {
    if (!activeTabId || visibleSessions.length === 0) return
    if (seedByTab[activeTabId]) return // already hydrated
    const ids = visibleSessions.map(s => s.session_id)
    let cancelled = false
    batchMessages(token, ids, 30)
      .then((grouped) => {
        if (cancelled) return
        setSeedByTab(prev => ({ ...prev, [activeTabId]: grouped }))
      })
      .catch(() => {
        if (cancelled) return
        // On failure each cell falls back to its own /api/messages/:id fetch.
        setSeedByTab(prev => ({ ...prev, [activeTabId]: {} }))
      })
    return () => { cancelled = true }
  }, [activeTabId, visibleSessions, token, seedByTab])

  // ── Tab CRUD ────────────────────────────────────────────────────────────────

  const onCreateTab = useCallback(async (name: string) => {
    const t = await createTab(token, { name })
    setTabs(prev => [...prev, { ...t, sessions: [] }])
    setActiveTabId(t.id)
    window.location.hash = `#/grid/${t.id}`
  }, [token])

  const onRenameTab = useCallback(async (id: string, name: string) => {
    const prevTabs = tabs
    setTabs(prev => prev.map(t => t.id === id ? { ...t, name } : t))
    try {
      await patchTab(token, id, { name })
    } catch (e) {
      setTabs(prevTabs)
      throw e
    }
  }, [token, tabs])

  const onDeleteTab = useCallback(async (id: string) => {
    const target = tabs.find(t => t.id === id)
    const cellCount = target?.sessions.length ?? 0
    const isLast = tabs.length === 1
    const msg = [
      `Delete tab “${target?.name ?? id}”?`,
      cellCount > 0 ? `Removes ${cellCount} session binding${cellCount === 1 ? '' : 's'} from this tab.` : null,
      isLast ? 'This is your last tab — a fresh empty tab will be created.' : null,
    ].filter(Boolean).join('\n\n')
    if (!confirm(msg)) return
    await deleteTab(token, id)
    setTabs(prev => prev.filter(t => t.id !== id))
    if (activeTabId === id) {
      const rest = tabs.filter(t => t.id !== id)
      const next = rest[0]?.id
      if (next) {
        window.location.replace(`#/grid/${next}`)
      } else {
        // Last-tab protection: never leave the user in route limbo. Create a
        // fresh empty tab immediately and route to it.
        try {
          const fresh = await createTab(token, { name: 'New tab' })
          setTabs([{ ...fresh, sessions: [] }])
          setActiveTabId(fresh.id)
          window.location.replace(`#/grid/${fresh.id}`)
        } catch {
          window.location.replace('#/grid')
        }
      }
    }
  }, [token, tabs, activeTabId])

  const onReorderTab = useCallback(async (id: string, dir: -1 | 1) => {
    const sorted = [...tabs].sort((a, b) => a.position - b.position)
    const idx = sorted.findIndex(t => t.id === id)
    if (idx < 0) return
    const swapWith = idx + dir
    if (swapWith < 0 || swapWith >= sorted.length) return
    const reordered = [...sorted]
    const [moved] = reordered.splice(idx, 1)
    reordered.splice(swapWith, 0, moved)
    const orderedIds = reordered.map(t => t.id)
    // Optimistic
    setTabs(prev => {
      const map = new Map(prev.map(t => [t.id, t]))
      return orderedIds
        .map((tid, i) => {
          const t = map.get(tid)
          return t ? { ...t, position: i } : null
        })
        .filter((t): t is TabWithSessions => t != null)
    })
    try {
      await reorderTabsApi(token, orderedIds)
    } catch {
      // Refetch on failure.
      const fresh = await listTabs(token)
      setTabs(fresh)
    }
  }, [token, tabs])

  // Membership: refresh tabs after picker submit so positions are accurate.
  const onMembershipChange = useCallback(async () => {
    const fresh = await listTabs(token)
    setTabs(fresh)
    // Invalidate seed for the active tab so the next render re-hydrates.
    if (activeTabId) {
      setSeedByTab(prev => {
        const next = { ...prev }
        delete next[activeTabId]
        return next
      })
    }
  }, [token, activeTabId])

  const onRemoveFromTab = useCallback(async (sessionId: string) => {
    // The virtual Default tab has no DB memberships to remove.
    if (!activeTabId || activeTabId === DEFAULT_TAB_ID) return
    await removeSessionFromTab(token, activeTabId, sessionId)
    await onMembershipChange()
  }, [activeTabId, token, onMembershipChange])

  // Move/assign a session to another (user) tab. From a user tab: remove from
  // source + add to target (a true move). From the virtual Default tab: only
  // add to target (Default membership is computed — nothing to remove).
  const onMoveSession = useCallback(async (sessionId: string, targetTabId: string) => {
    if (targetTabId === DEFAULT_TAB_ID || targetTabId === activeTabId) return
    // Capacity guard: refuse the move if the target user-tab is already full.
    // (A session already in the target counts; if it's somehow there, the add
    // is a no-op and the source-remove below still completes the move.)
    const targetTab = tabs.find(t => t.id === targetTabId)
    const alreadyInTarget = targetTab?.sessions.some(s => s.session_id === sessionId) ?? false
    if (targetTab && !alreadyInTarget && targetTab.sessions.length >= MAX_CELLS_PER_TAB) {
      setMoveNotice(`Tab is full (${MAX_CELLS_PER_TAB} max)`)
      return
    }
    const fromUserTab = !!activeTabId && activeTabId !== DEFAULT_TAB_ID
    await addSessionToTab(token, targetTabId, sessionId)
    if (fromUserTab) {
      try {
        await removeSessionFromTab(token, activeTabId!, sessionId)
      } catch (e: any) {
        // Source-remove failed: roll back the target add so the session isn't
        // left in two tabs.
        try { await removeSessionFromTab(token, targetTabId, sessionId) } catch {}
        setMoveNotice('Move failed — please retry')
        await onMembershipChange()
        return
      }
    }
    await onMembershipChange()
  }, [activeTabId, token, tabs, onMembershipChange])

  // ── Empty + loading ────────────────────────────────────────────────────────

  if (loading) {
    return (
      <div className="flex items-center justify-center h-full bg-[var(--bg-primary)]">
        <div className="text-[var(--text-muted)] text-sm">Loading grid…</div>
      </div>
    )
  }

  if (error) {
    return (
      <div className="flex items-center justify-center h-full bg-[var(--bg-primary)]">
        <div className="text-red-400 text-sm">{error}</div>
      </div>
    )
  }

  return (
    <div className="flex flex-col h-full bg-[var(--bg-primary)] min-h-0">
      {/* Polite SR-only announcer — count of unread messages in inactive
          cells. Never the message body. Throttled to a short summary so
          screen readers aren't spammed during high-frequency streams. */}
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="sr-only"
      >
        {totalUnread > 0 ? `${totalUnread} unread message${totalUnread === 1 ? '' : 's'} across cells` : ''}
      </div>
      <GridTabBar
        tabs={displayTabs}
        activeTabId={activeTabId}
        onSelect={(id) => { window.location.hash = `#/grid/${id}` }}
        onCreate={onCreateTab}
        onRename={onRenameTab}
        onDelete={onDeleteTab}
        onReorder={onReorderTab}
        wsConnected={connected}
      />

      {activeTab && visibleSessions.length === 0 && (
        isDefaultTab ? (
          <EmptyState
            title="No active sessions"
            body="Launch a session from the supervisor — active sessions appear here automatically."
          />
        ) : (
          <EmptyState
            title="This tab has no sessions yet"
            body="Add sessions from the picker below."
            action={
              <button
                onClick={() => setPickerOpen(true)}
                className="mt-3 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-[var(--text-on-accent)] text-sm font-medium transition-colors"
              >
                + Add sessions
              </button>
            }
          />
        )
      )}

      {activeTab && visibleSessions.length > 0 && (
        <>
          {/* Desktop: tab toolbar + CSS grid */}
          <div
            id="grid-tab-panel"
            role="tabpanel"
            aria-labelledby={activeTabId}
            className="hidden md:flex flex-col flex-1 min-h-0"
          >
            <div className="px-4 pt-3 flex items-center gap-2 shrink-0">
              {!isDefaultTab && (
                <button
                  onClick={() => setPickerOpen(true)}
                  className="px-3 py-1.5 rounded-lg bg-[var(--bg-secondary)]/60 hover:bg-[var(--bg-tertiary)]/50 text-[var(--text-secondary)] text-xs transition-colors"
                >
                  + Add sessions
                </button>
              )}
              <LayoutPicker
                value={isDefaultTab ? defaultLayout : activeTab.layout}
                onChange={async (next) => {
                  if (isDefaultTab) { setDefaultLayout(next); return }
                  if (next === activeTab.layout) return
                  const prevTabs = tabs
                  setTabs(prev => prev.map(t => t.id === activeTab.id ? { ...t, layout: next } : t))
                  try { await patchTab(token, activeTab.id, { layout: next }) }
                  catch { setTabs(prevTabs) }
                }}
              />
              {isDefaultTab && (
                <span className="text-[11px] text-[var(--text-muted)]" role="note">
                  Auto: all active sessions
                </span>
              )}
              {overflowCount > 0 && (
                <span className="text-[11px] text-amber-400" role="status">
                  {MAX_CELLS_PER_TAB}-cell cap reached — {overflowCount} more hidden
                </span>
              )}
              {moveNotice && (
                <span className="text-[11px] text-amber-400" role="alert">
                  {moveNotice}
                </span>
              )}
            </div>
            <div
              role="grid"
              aria-label={`Session grid (${visibleSessions.length} of ${activeTab.sessions.length})`}
              className="flex-1 min-h-0 grid gap-3 p-4 auto-rows-fr"
              style={{
                gridTemplateColumns: (() => {
                  const lay = isDefaultTab ? defaultLayout : activeTab.layout
                  return lay === '3x3' ? 'repeat(3, 1fr)' :
                    lay === '4x3' ? 'repeat(4, 1fr)' :
                    'repeat(auto-fit, minmax(320px, 1fr))'
                })(),
              }}
            >
              {visibleSessions.map(s => (
                <GridCell
                  key={s.session_id}
                  sessionRef={s}
                  isActive={s.session_id === activeCellId}
                  onActivate={() => setActiveCellId(s.session_id)}
                  onRemove={() => onRemoveFromTab(s.session_id)}
                  canRemove={!isDefaultTab}
                  moveTargets={tabs
                    .filter(t => t.id !== activeTabId)
                    .sort((a, b) => a.position - b.position)
                    .map(t => ({ id: t.id, name: t.name }))}
                  onMove={(targetId) => onMoveSession(s.session_id, targetId)}
                  subscribe={subscribe}
                  send={send}
                  connectionId={connectionId}
                  token={token}
                  wsConnected={connected}
                  seedMessages={seedByTab[activeTabId!]?.[s.session_id]}
                  unreadCount={unreadBySession[s.session_id] ?? 0}
                  sharesTreeWith={treeSharers.get(s.session_id)}
                  ptyInteractive={ptyInteractive && !cloudSessionIds.has(s.session_id)}
                />
              ))}
            </div>
          </div>

          {/* Mobile: accordion (one ChatSurface mounted at a time). CSS-only swap. */}
          <div className="md:hidden flex-1 min-h-0">
            <MobileAccordion
              sessions={visibleSessions.map<CodeSession>(s => ({
                id: s.session_id,
                name: s.name,
                project_dir: s.project_dir,
                status: s.status,
                last_activity: null,
                created_at: '',
                session_handle: liveSessions.get(s.session_id)?.session_handle,
                name_is_custom: liveSessions.get(s.session_id)?.name_is_custom,
                cloud_session_id: cloudSessionIds.get(s.session_id) ?? null,
                shares_tree_with: treeSharers.get(s.session_id),
              }))}
              subscribe={subscribe}
              send={send}
              connectionId={connectionId}
              token={token}
              wsConnected={connected}
              tabId={activeTabId}
              ptyInteractive={ptyInteractive}
            />
          </div>
        </>
      )}

      {pickerOpen && activeTab && (
        <SessionPicker
          token={token}
          tab={activeTab}
          onClose={() => setPickerOpen(false)}
          onAdded={async () => { await onMembershipChange() }}
        />
      )}
    </div>
  )
}

// ── Tab bar ──────────────────────────────────────────────────────────────────

interface GridTabBarProps {
  tabs: TabWithSessions[]
  activeTabId?: string
  onSelect: (id: string) => void
  onCreate: (name: string) => Promise<void>
  onRename: (id: string, name: string) => Promise<void>
  onDelete: (id: string) => Promise<void>
  onReorder: (id: string, dir: -1 | 1) => Promise<void>
  wsConnected: boolean
}

function GridTabBar({ tabs, activeTabId, onSelect, onCreate, onRename, onDelete, onReorder, wsConnected }: GridTabBarProps) {
  const [creating, setCreating] = useState(false)
  const [newName, setNewName] = useState('')
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameValue, setRenameValue] = useState('')

  const sorted = useMemo(
    () => [...tabs].sort((a, b) => a.position - b.position),
    [tabs],
  )

  const submitCreate = async () => {
    const trimmed = newName.trim()
    if (!trimmed) { setCreating(false); return }
    await onCreate(trimmed)
    setNewName('')
    setCreating(false)
  }

  const startRename = (id: string, current: string) => {
    setRenamingId(id)
    setRenameValue(current)
  }

  const commitRename = async () => {
    const id = renamingId
    if (!id) return
    const trimmed = renameValue.trim()
    if (trimmed) {
      try { await onRename(id, trimmed) } catch {}
    }
    setRenamingId(null)
  }

  const focusTabAt = (i: number) => {
    if (i < 0 || i >= sorted.length) return
    const id = sorted[i].id
    onSelect(id)
    // Move DOM focus to the chip so screen readers announce the new tab.
    requestAnimationFrame(() => {
      const el = document.querySelector<HTMLElement>(`[data-grid-tab-id="${id}"]`)
      el?.focus()
    })
  }

  const onTabKeyDown = (e: React.KeyboardEvent<HTMLDivElement>, i: number) => {
    if (renamingId) return
    if (e.key === 'ArrowRight') { e.preventDefault(); focusTabAt(i + 1 < sorted.length ? i + 1 : 0) }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); focusTabAt(i - 1 >= 0 ? i - 1 : sorted.length - 1) }
    else if (e.key === 'Home') { e.preventDefault(); focusTabAt(0) }
    else if (e.key === 'End') { e.preventDefault(); focusTabAt(sorted.length - 1) }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(sorted[i].id) }
    else if (e.key === 'F2' && sorted[i].id !== DEFAULT_TAB_ID) { e.preventDefault(); startRename(sorted[i].id, sorted[i].name) }
  }

  return (
    <div
      role="tablist"
      aria-label="Grid tabs"
      className="flex items-center gap-2 px-4 py-3 border-b border-[var(--border-color)]/60 bg-[var(--bg-secondary)]/40 backdrop-blur-sm shrink-0 overflow-x-auto scroll-smooth [scroll-snap-type:x_proximity]"
    >
      <span className="text-xs text-[var(--text-muted)] mr-1 shrink-0" aria-live="polite">
        {wsConnected ? '● Live' : <span className="text-amber-400">○ Reconnecting</span>}
      </span>
      {sorted.map((t, i) => {
        const isActive = t.id === activeTabId
        const isRenaming = renamingId === t.id
        // Virtual Default tab: not renamable / deletable / reorderable.
        const isVirtual = t.id === DEFAULT_TAB_ID
        return (
          <div
            key={t.id}
            data-grid-tab-id={t.id}
            role="tab"
            aria-selected={isActive}
            aria-controls="grid-tab-panel"
            tabIndex={isActive ? 0 : -1}
            onKeyDown={(e) => onTabKeyDown(e, i)}
            className={`group flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs shrink-0 cursor-pointer transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/50 [scroll-snap-align:start] ${
              isActive
                ? 'bg-blue-600/20 ring-1 ring-blue-500/30 text-[var(--text-primary)]'
                : 'bg-[var(--bg-secondary)]/60 text-[var(--text-secondary)] hover:bg-[var(--bg-tertiary)]/40'
            }`}
            onClick={() => !isRenaming && onSelect(t.id)}
            onDoubleClick={(e) => { e.stopPropagation(); if (!isVirtual) startRename(t.id, t.name) }}
            title={isVirtual ? 'Default — auto-populated with all active sessions' : 'Double-click or F2 to rename'}
          >
            {isRenaming ? (
              <input
                autoFocus
                value={renameValue}
                onChange={e => setRenameValue(e.target.value)}
                onBlur={commitRename}
                onKeyDown={e => {
                  if (e.key === 'Enter') { e.preventDefault(); commitRename() }
                  if (e.key === 'Escape') { e.preventDefault(); setRenamingId(null) }
                }}
                onClick={e => e.stopPropagation()}
                className="bg-[var(--bg-input)] border border-[var(--border-color)] rounded px-1.5 py-0.5 text-xs w-32 text-[var(--text-primary)] focus:outline-none focus:ring-1 focus:ring-blue-500"
              />
            ) : (
              <>
                <span className="font-medium">{t.name}</span>
                <span className="text-[10px] text-[var(--text-muted)]">{t.sessions.length}</span>
                {!isVirtual && (
                  <span className="opacity-0 group-hover:opacity-100 flex items-center gap-0.5 ml-1 transition-opacity">
                    <button
                      onClick={e => { e.stopPropagation(); onReorder(t.id, -1) }}
                      disabled={i <= 1}
                      className="px-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] disabled:opacity-30"
                      title="Move left"
                    >‹</button>
                    <button
                      onClick={e => { e.stopPropagation(); onReorder(t.id, 1) }}
                      disabled={i === sorted.length - 1}
                      className="px-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] disabled:opacity-30"
                      title="Move right"
                    >›</button>
                    <button
                      onClick={e => { e.stopPropagation(); onDelete(t.id) }}
                      className="px-1 text-red-400 hover:text-red-300"
                      title="Delete tab"
                    >×</button>
                  </span>
                )}
              </>
            )}
          </div>
        )
      })}
      {creating ? (
        <input
          autoFocus
          value={newName}
          onChange={e => setNewName(e.target.value)}
          onBlur={submitCreate}
          onKeyDown={e => {
            if (e.key === 'Enter') { e.preventDefault(); submitCreate() }
            if (e.key === 'Escape') { e.preventDefault(); setCreating(false); setNewName('') }
          }}
          placeholder="New tab name…"
          className="bg-[var(--bg-input)] border border-[var(--border-color)] rounded-lg px-3 py-1.5 text-xs w-40 text-[var(--text-primary)] focus:outline-none focus:ring-1 focus:ring-blue-500"
        />
      ) : (
        <button
          onClick={() => setCreating(true)}
          className="px-3 py-1.5 rounded-lg bg-[var(--bg-secondary)]/60 hover:bg-[var(--bg-tertiary)]/50 text-[var(--text-secondary)] text-xs shrink-0 transition-colors"
          title="Create new tab"
        >
          + New
        </button>
      )}
    </div>
  )
}

// ── Cell ─────────────────────────────────────────────────────────────────────

interface GridCellProps {
  sessionRef: { session_id: string; name: string; status: string; project_dir: string | null }
  isActive: boolean
  onActivate: () => void
  onRemove: () => void
  canRemove?: boolean
  moveTargets?: Array<{ id: string; name: string }>
  onMove?: (targetTabId: string) => void
  subscribe: (handler: (msg: any) => void) => () => void
  send: (msg: object) => void
  connectionId: number
  token: string
  wsConnected: boolean
  seedMessages?: ChatMessage[]
  unreadCount?: number
  sharesTreeWith?: number
  /** When true, render the raw-terminal TerminalSurface (same as single view) instead of ChatSurface. */
  ptyInteractive?: boolean
}

function GridCell({ sessionRef, isActive, onActivate, onRemove, canRemove = true, moveTargets = [], onMove, subscribe, send, connectionId, token, wsConnected, seedMessages, unreadCount = 0, sharesTreeWith, ptyInteractive = false }: GridCellProps) {
  const isOnline = sessionRef.status === 'online' || sessionRef.status === 'thinking'
  return (
    <div
      role="gridcell"
      aria-label={`Session ${sessionRef.name}`}
      aria-selected={isActive}
      data-chat-surface-cell-id={sessionRef.session_id}
      className={`flex flex-col min-h-0 rounded-xl bg-[var(--bg-secondary)]/60 overflow-hidden transition-shadow ${
        isActive ? 'ring-1 ring-blue-500/30' : ''
      }`}
      onMouseDown={onActivate}
    >
      <div className="flex items-center gap-2 px-3 py-2 border-b border-[var(--border-color)] shrink-0">
        <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${
          sessionRef.status === 'thinking' ? 'bg-amber-400 animate-pulse' :
          isOnline ? 'bg-emerald-400' :
          'bg-[var(--text-muted)]'
        }`} />
        <span className="text-xs font-medium text-[var(--text-primary)] truncate flex-1" title={sessionRef.project_dir ?? sessionRef.name}>
          {sessionRef.name}
        </span>
        <SharedTreeBadge count={sharesTreeWith} />
        {unreadCount > 0 && !isActive && (
          <span
            className="inline-flex items-center justify-center min-w-[18px] h-[18px] px-1.5 rounded-full bg-blue-500/20 ring-1 ring-blue-400/40 text-[10px] font-semibold text-blue-300 tabular-nums"
            aria-label={`${unreadCount} unread ${unreadCount === 1 ? 'message' : 'messages'}`}
            title={`${unreadCount} unread`}
          >
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
        {/* TODO: scheduled-task queue badge — wire up once useSessionQueueState ships (PLAN-004 T7). */}
        {/* TODO: ↗ open-in-single-chat — needs single-chat route to accept a sessionId param
            before re-enabling (was navigating to `#/` and losing context). */}
        {moveTargets.length > 0 && onMove && (
          <MoveToTabMenu sessionName={sessionRef.name} targets={moveTargets} onMove={onMove} />
        )}
        {canRemove && (
          <button
            type="button"
            onClick={onRemove}
            aria-label={`Remove ${sessionRef.name} from tab`}
            className="text-[10px] text-red-400 hover:text-red-300 px-1"
            title="Remove from tab"
          >×</button>
        )}
      </div>
      <div className="flex-1 min-h-0 overflow-hidden">
        {ptyInteractive ? (
          // PTY-interactive: same raw-terminal surface single view uses. xterm
          // owns its own scrollback inside the bounded min-h-0 host; the cell
          // never lets the page scroll the terminal away.
          <TerminalSurface
            sessionId={sessionRef.session_id}
            subscribe={subscribe}
            send={send}
            className="h-full p-1"
          />
        ) : (
          <ChatSurface
            density="cell"
            sessionId={sessionRef.session_id}
            subscribe={subscribe}
            send={send}
            connectionId={connectionId}
            token={token}
            wsConnected={wsConnected}
            seedMessages={seedMessages}
            onActivate={onActivate}
          />
        )}
      </div>
    </div>
  )
}

// ── Move-to-tab menu (Phase 13) ──────────────────────────────────────────────
// Per-cell affordance to move/assign a session into another user tab. From the
// virtual Default tab this is an "assign" (add only); from a user tab the
// parent handler also removes it from the source tab (a true move).

function MoveToTabMenu({ sessionName, targets, onMove }: {
  sessionName: string
  targets: Array<{ id: string; name: string }>
  onMove: (targetTabId: string) => void
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (!open) return
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', onDoc)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDoc)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])
  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); setOpen(v => !v) }}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Move ${sessionName} to another tab`}
        className="text-[10px] text-[var(--text-muted)] hover:text-[var(--text-primary)] px-1"
        title="Move to tab…"
      >⇄</button>
      {open && (
        <div
          role="menu"
          aria-label="Move to tab"
          className="absolute right-0 top-full mt-1 z-30 min-w-[140px] max-h-56 overflow-y-auto rounded-lg bg-[var(--bg-secondary)] ring-1 ring-[var(--border-color)] shadow-xl py-1"
        >
          {targets.map(t => (
            <button
              key={t.id}
              type="button"
              role="menuitem"
              onClick={(e) => { e.stopPropagation(); setOpen(false); onMove(t.id) }}
              className="w-full text-left px-3 py-1.5 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-tertiary)]/40 truncate"
            >
              {t.name}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

// ── Empty state ──────────────────────────────────────────────────────────────

// ── Layout-mode picker ───────────────────────────────────────────────────────

function LayoutPicker({ value, onChange }: { value: TabLayout; onChange: (next: TabLayout) => void | Promise<void> }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement | null>(null)
  const btnRef = useRef<HTMLButtonElement | null>(null)
  useEffect(() => {
    if (!open) return
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setOpen(false)
        btnRef.current?.focus()
      }
    }
    document.addEventListener('mousedown', onDoc)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDoc)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])
  const label: Record<TabLayout, string> = { '3x3': '3 × 3', '4x3': '4 × 3', 'auto-fit': 'Auto-fit' }
  const options: TabLayout[] = ['3x3', '4x3', 'auto-fit']
  return (
    <div ref={ref} className="relative">
      <button
        ref={btnRef}
        type="button"
        onClick={() => setOpen(v => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`Grid layout: ${label[value]}`}
        className="px-3 py-1.5 rounded-lg bg-[var(--bg-secondary)]/60 hover:bg-[var(--bg-tertiary)]/50 text-[var(--text-secondary)] text-xs transition-colors flex items-center gap-1.5"
        title="Grid layout"
      >
        <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
          <rect x="2" y="2" width="4.5" height="4.5" rx="0.8" />
          <rect x="9.5" y="2" width="4.5" height="4.5" rx="0.8" />
          <rect x="2" y="9.5" width="4.5" height="4.5" rx="0.8" />
          <rect x="9.5" y="9.5" width="4.5" height="4.5" rx="0.8" />
        </svg>
        {label[value]}
      </button>
      {open && (
        <div
          role="listbox"
          aria-label="Grid layout options"
          className="absolute left-0 top-full mt-1 z-20 min-w-[120px] rounded-lg bg-[var(--bg-secondary)] ring-1 ring-[var(--border-color)] shadow-xl py-1"
        >
          {options.map(opt => (
            <button
              key={opt}
              type="button"
              role="option"
              aria-selected={opt === value}
              onClick={() => { setOpen(false); onChange(opt) }}
              className={`w-full text-left px-3 py-1.5 text-xs transition-colors ${
                opt === value
                  ? 'bg-blue-600/20 text-[var(--text-primary)] ring-1 ring-blue-500/30'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-tertiary)]/40'
              }`}
            >
              {label[opt]}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function EmptyState({ title, body, action }: { title: string; body: string; action?: React.ReactNode }) {
  return (
    <div className="flex-1 flex items-center justify-center p-6">
      <div className="rounded-xl bg-[var(--bg-secondary)]/60 p-8 max-w-md text-center">
        <h3 className="text-sm font-semibold text-[var(--text-primary)] mb-2">{title}</h3>
        <p className="text-xs text-[var(--text-muted)]">{body}</p>
        {action}
      </div>
    </div>
  )
}
