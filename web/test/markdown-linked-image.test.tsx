import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import ReactMarkdown from 'react-markdown'
import { markdownComponents } from '../src/lib/markdown'

const html = (md: string) => renderToStaticMarkup(<ReactMarkdown components={markdownComponents}>{md}</ReactMarkdown>)

test('a linked image is one link to the link target', () => {
  const out = html('[![CI](https://x/badge.svg)](https://ci/run)')
  expect(out.match(/<a /g)).toHaveLength(1)
  expect(out).toContain('href="https://ci/run"')
  expect(out).not.toContain('<img')
})

test('a bare image is a link, not a request', () => {
  const out = html('![chart](https://x/c.png)')
  expect(out).toContain('href="https://x/c.png"')
  expect(out).not.toContain('<img')
})
