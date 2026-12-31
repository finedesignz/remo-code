import { useState } from 'react'
import type { NewSessionInput } from '../hooks/useSessions'
import { Modal, Button } from './ui'

const FIELD = 'w-full min-h-[44px] rounded-lg bg-[var(--bg-tertiary)] border border-[var(--border-color)] px-3 text-base sm:text-sm text-[var(--text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500'

/** Plain words for the refusals of `POST /api/sessions/:id/additional` and its launch. */
export function newSessionError(code: string, info: { cap?: number; scope?: string } = {}, fallback = 'Could not create the session.'): string {
  switch (code) {
    case 'at_capacity': return info.scope === 'repo' ? `This repo is at its limit of ${info.cap ?? 'live'} sessions. Disconnect one first.`
      : 'Session limit reached. Disconnect a session first.'
    case 'supervisor_update_required':
    case 'session_handle_unsupported': return 'Update the supervisor on this machine to start more than one session per repo.'
    case 'supervisor_offline': return 'The machine this repo is on is offline.'
    case 'supervisor_timeout': return 'The machine did not answer in time.'
    case 'branch_conflict': return 'That folder is on another branch. Use a new worktree for this branch.'
    case 'branch_checked_out': return 'That branch is already checked out somewhere else. Pick another branch.'
    case 'worktree_path_exists': return 'A folder for that branch already exists. Pick another branch.'
    case 'worktree_outside_roots': return 'A worktree would fall outside the machine\'s root folders.'
    case 'invalid_branch':
    case 'invalid_input': return 'That branch name or session name is not valid.'
    case 'not_a_git_repo':
    case 'bare_repo':
    case 'repo_has_no_commits': return 'This folder cannot have a worktree.'
    case 'shared_tree_ack_required': return 'Confirm that the sessions may share the folder.'
    case 'supervisor_ambiguous': return 'More than one online machine has this folder. Disconnect one first.'
    case 'path_outside_roots': return 'This folder is outside the machine\'s root folders.'
    case 'branch_check_failed': return 'The machine could not check the current branch.'
    case 'folder_check_failed': return 'The machine could not check this folder.'
    case 'worktree_failed': return 'The machine could not create the worktree.'
    case 'already_online': return 'The session is already running.'
    case 'no_answer': return 'No answer from the hub. Try again in the next few minutes with the same choices; it will not make a second session.'
    default: return fallback
  }
}

/** MSESS-09: asks how the new session of a repo should work, then creates it. */
export function NewSessionModal({ repoName, onClose, onCreate }: {
  repoName: string
  onClose: () => void
  /** Creates and starts the session. Resolves to a message when the session was not created. */
  onCreate: (input: NewSessionInput) => Promise<string | null>
}) {
  const [mode, setMode] = useState<NewSessionInput['mode']>('worktree')
  const [branch, setBranch] = useState('')
  const [name, setName] = useState('')
  const [ack, setAck] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const sameDir = mode === 'same_dir'

  const submit = async () => {
    setBusy(true)
    setError(null)
    const message = await onCreate({
      mode,
      ...(!sameDir && branch.trim() ? { branch: branch.trim() } : {}),
      ...(name.trim() ? { name: name.trim() } : {}),
      ...(sameDir ? { acknowledge_shared_tree: ack } : {}),
    })
    // On success the parent unmounts this.
    if (message) { setError(message); setBusy(false) }
  }

  return (
    <Modal
      open
      onClose={() => { if (!busy) onClose() }}
      title={`New session in ${repoName}`}
      size="md"
      footer={
        <>
          <Button variant="ghost" size="md" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button variant="primary" size="md" disabled={busy || (sameDir && !ack)} onClick={() => void submit()}>
            {busy ? 'Creating…' : 'Create and start'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-sm text-[var(--text-secondary)]">
        <fieldset className="flex flex-col">
          <legend className="sr-only">Where the session works</legend>
          {([['worktree', 'Its own worktree (recommended)'], ['same_dir', 'The same folder']] as const).map(([value, label]) => (
            <label key={value} className="flex items-center gap-2 min-h-[44px] cursor-pointer">
              <input type="radio" name="new-session-mode" value={value} checked={mode === value} onChange={() => setMode(value)} className="accent-blue-600" />
              {label}
            </label>
          ))}
        </fieldset>
        {sameDir ? (
          <label className="flex items-start gap-2 min-h-[44px] cursor-pointer">
            <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} className="mt-1 accent-blue-600" />
            <span>Two sessions writing in one folder can overwrite each other's work. Share it anyway.</span>
          </label>
        ) : (
          <label className="flex flex-col gap-1">
            Branch (optional)
            <input value={branch} onChange={(e) => setBranch(e.target.value)} placeholder="A new branch is made if left empty" className={FIELD} />
          </label>
        )}
        <label className="flex flex-col gap-1">
          Name (optional)
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} className={FIELD} />
        </label>
        {error && <p role="alert" className="text-red-400">{error}</p>}
      </div>
    </Modal>
  )
}
