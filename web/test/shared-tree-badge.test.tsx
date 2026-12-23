import { describe, expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { SharedTreeBadge } from '../src/components/SharedTreeBadge'
import { treeSharersByPath } from '../src/lib/session-list'

const html = (count?: number) => renderToStaticMarkup(createElement(SharedTreeBadge, { count }))

describe('SharedTreeBadge', () => {
  test('renders nothing unless another session shares the directory', () => {
    expect(html()).toBe('')
    expect(html(0)).toBe('')
  })
  test('says how many others share it', () => {
    expect(html(1)).toContain('aria-label="Shares working tree with 1 other"')
    expect(html(2)).toContain('aria-label="Shares working tree with 2 others"')
  })
})

describe('treeSharersByPath', () => {
  const row = (hostname: string | null, session_handle: string | null, shares_tree_with: number) =>
    ({ project_dir: 'C:/app', hostname, session_handle, shares_tree_with })

  test('ignores the same path on another machine', () => {
    expect(treeSharersByPath([row('laptop', null, 2)], 'pc').size).toBe(0)
    expect(treeSharersByPath([row('laptop', null, 2), row('PC', null, 0)], 'pc').get('C:/app')).toBe(0)
  })
  test("uses the primary session's count, whatever the order", () => {
    const rows = [row('pc', null, 1), row('pc', 'live', 1), row('pc', 'offline', 2)]
    expect(treeSharersByPath(rows, 'pc').get('C:/app')).toBe(1)
    expect(treeSharersByPath(rows.reverse(), 'pc').get('C:/app')).toBe(1)
  })
})
