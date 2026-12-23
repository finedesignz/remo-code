import { describe, expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { SharedTreeBadge } from '../src/components/SharedTreeBadge'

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
