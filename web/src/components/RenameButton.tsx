import { Tooltip } from './ui/Tooltip'

export function RenameButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Tooltip label="Rename" className="shrink-0">
      <button
        type="button"
        onClick={onClick}
        aria-label={`Rename ${label}`}
        className="inline-flex items-center justify-center min-w-[44px] min-h-[44px] -my-2 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-tertiary)]/60 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z" />
          <path d="m15 5 4 4" />
        </svg>
      </button>
    </Tooltip>
  )
}
