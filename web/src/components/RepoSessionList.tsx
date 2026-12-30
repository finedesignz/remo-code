import type { CodeSession } from '../hooks/useSessions'
import { isSessionOnline, siblingLabel } from '../lib/session-list'
import { SessionActionButton } from './SessionActionButton'
import { SharedTreeBadge } from './SharedTreeBadge'
import { Tooltip } from './ui/Tooltip'

/**
 * The sessions of one repo, nested under its Connections row (MSESS-09). The repo row
 * itself starts and stops the primary session, so only additional sessions get controls.
 */
export function RepoSessionList({ repoName, sessions, online, onLaunch, onDisconnect }: {
  repoName: string
  sessions: CodeSession[]
  /** The machine's supervisor is connected. */
  online: boolean
  onLaunch: (session: CodeSession) => void
  onDisconnect: (session: CodeSession) => void
}) {
  if (sessions.length === 0) return null
  return (
    <ul aria-label={`Sessions of ${repoName}`} className="pb-1 pl-12 pr-3">
      {sessions.map((s) => {
        const label = siblingLabel(s)
        const running = isSessionOnline(s)
        const state = s.status === 'thinking' ? 'Working' : running ? 'Online' : 'Offline'
        return (
          <li key={s.id} className="flex items-center gap-2 min-h-[44px] min-w-0">
            <Tooltip label={state} className="shrink-0">
              <span role="img" aria-label={state} className={`w-2 h-2 rounded-full ${
                s.status === 'thinking' ? 'bg-amber-400' : running ? 'bg-emerald-400' : 'bg-gray-500'
              }`} />
            </Tooltip>
            <a
              href={`#/?session=${encodeURIComponent(s.id)}`}
              className="flex min-w-0 flex-1 items-center self-stretch rounded text-sm text-[var(--text-secondary)] hover:text-[var(--text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
            >
              <span className="truncate">{label}</span>
            </a>
            <SharedTreeBadge count={s.shares_tree_with} />
            {s.session_handle && (running
              ? <SessionActionButton kind="disconnect" label={`Disconnect ${label}`} onClick={() => onDisconnect(s)} />
              : <SessionActionButton kind="play" label={`Start ${label}`} disabled={!online} onClick={() => onLaunch(s)} />)}
          </li>
        )
      })}
    </ul>
  )
}
