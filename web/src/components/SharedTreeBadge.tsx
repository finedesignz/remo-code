import { Tooltip } from './ui/Tooltip'

/** MSESS-08: marks a session whose working tree other live sessions also use. */
export function SharedTreeBadge({ count }: { count?: number }) {
  if (!count || count <= 0) return null
  const label = `Shares working tree with ${count} other${count === 1 ? '' : 's'}`
  return (
    <Tooltip label={label} align="end" className="shrink-0">
      <span role="img" aria-label={label} className="inline-flex items-center gap-0.5 text-[10px] font-semibold tabular-nums text-amber-400">
        <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" aria-hidden="true">
          <path d="M4.5 10.5v-7h3l1 1.5h6v5.5z" />
          <path d="M2 6v7h9.5" />
        </svg>
        {count}
      </span>
    </Tooltip>
  )
}
