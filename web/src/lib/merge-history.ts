import type { ChatMessage } from '../hooks/useChat'

/**
 * Combine a fetched history with what is already on screen.
 *
 * A fetch can finish after live events have arrived, so replacing the list would drop them.
 * Messages only on screen are kept, placed by time. For a message in both, a finished copy
 * beats a streaming one; between two streaming copies the longer one wins; otherwise the
 * fetched copy does.
 */
export function mergeHistory(shown: ChatMessage[], fetched: ChatMessage[], sessionId: string): ChatMessage[] {
  const live = new Map(shown.filter(m => !m.session_id || m.session_id === sessionId).map(m => [m.id, m]))
  const out = fetched.map(m => {
    const mine = live.get(m.id)
    live.delete(m.id)
    if (!mine || m.status !== 'streaming') return m
    return mine.status !== 'streaming' || mine.content.length > m.content.length ? mine : m
  })
  for (const m of live.values()) {
    const at = Date.parse(m.created_at)
    let i = out.length
    while (i > 0 && Date.parse(out[i - 1].created_at) > at) i--
    out.splice(i, 0, m)
  }
  return out
}
