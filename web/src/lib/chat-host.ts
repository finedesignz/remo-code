/**
 * Command loading and transcription for <ChatSurface>, supplied by its host app.
 *
 * Remo's own hub is the default. Another app passes its own `ChatHost` through
 * the surface's `host` prop. Keep that object stable (a module constant or
 * `useMemo`): the surface reloads the command list whenever it changes.
 *
 * History loading in the self-owned data path is not here yet: `useChatSurface`
 * still reads it from the hub.
 */
import type { SlashItem } from '../components/ChatSurface'
import { readCookie } from './api'

export interface ChatHost {
  /** Slash commands offered in the composer. Return `[]` to offer none. */
  listCommands(): Promise<SlashItem[]>
  /** Turns a recording into text. Throw `ChatHostError` to show the user a message. */
  transcribe(audio: Blob, filename: string): Promise<string>
}

/** An error whose message is fit to show the user. */
export class ChatHostError extends Error {}

/** Remo's hub, for a signed-in user's token. */
export function hubChatHost(token: string | undefined): ChatHost {
  const hubUrl = import.meta.env?.VITE_HUB_URL || ''
  return {
    async listCommands() {
      if (!token) return []
      const resp = await fetch(`${hubUrl}/api/commands`, {
        headers: { Authorization: `Bearer ${token}` },
        credentials: 'include',
      })
      if (!resp.ok) return []
      const data = await resp.json()
      return data.commands || []
    },

    async transcribe(audio, filename) {
      if (!token) throw new ChatHostError('Not authenticated')
      const fd = new FormData()
      fd.append('audio', audio, filename)
      const headers: Record<string, string> = { Authorization: `Bearer ${token}` }
      const csrf = readCookie('csrf_token')
      if (csrf) headers['X-CSRF-Token'] = csrf
      const resp = await fetch(`${hubUrl}/api/transcribe`, {
        method: 'POST',
        headers,
        body: fd,
        credentials: 'include',
      })
      const data = await resp.json().catch(() => ({} as any))
      if (!resp.ok) throw new ChatHostError(data?.error || `Transcription failed (${resp.status})`)
      return data.text || ''
    },
  }
}
