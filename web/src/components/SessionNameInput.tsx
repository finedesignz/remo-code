import { useRef, useState } from 'react'

/** Inline rename field: Enter or leaving the field saves, Escape cancels, an empty name keeps the old one. */
export function SessionNameInput({ name, onSave, onDone, className = '' }: {
  name: string
  onSave: (name: string) => void
  onDone: () => void
  className?: string
}) {
  const [value, setValue] = useState(name)
  // Closing the field blurs it, which must not save a second time or undo an Escape.
  const finished = useRef(false)

  const finish = (save: boolean) => {
    if (finished.current) return
    finished.current = true
    const next = value.trim()
    if (save && next && next !== name) onSave(next)
    onDone()
  }

  return (
    <input
      autoFocus
      value={value}
      maxLength={100}
      aria-label={`Name for ${name}`}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => finish(true)}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        // The row underneath selects its session on Enter and Space.
        e.stopPropagation()
        if (e.nativeEvent.isComposing) return
        if (e.key === 'Enter') { e.preventDefault(); finish(true) }
        else if (e.key === 'Escape') { e.preventDefault(); finish(false) }
      }}
      className={`min-w-0 rounded border border-[var(--border-color)] bg-[var(--bg-input)] px-1.5 py-0.5 text-base md:text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-blue-500 ${className}`}
    />
  )
}
