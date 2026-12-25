import { describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { boundedArray } from '../src/lib/zod-bounded'

describe('boundedArray', () => {
  test('rejects an oversized array with one issue, without validating items', () => {
    let validated = 0
    const item = z.string().refine(() => (validated++, true))
    const r = boundedArray(item, 2).safeParse(Array(100_000).fill(1))
    expect(r.success).toBe(false)
    expect(r.error!.issues.map((i) => i.code)).toEqual(['too_big'])
    expect(validated).toBe(0)
  })

  test('still validates items and the minimum inside the limit', () => {
    expect(boundedArray(z.string(), 2).parse(['a'])).toEqual(['a'])
    expect(boundedArray(z.string(), 2).safeParse([1]).success).toBe(false)
    expect(boundedArray(z.string(), 2, 1).safeParse([]).success).toBe(false)
  })
})

// The chain that follows each `z.array(...)`, e.g. ".min(1).max(5)".
function chainsAfterArray(src: string): string[] {
  const chains: string[] = []
  const skipParens = (i: number) => {
    for (let depth = 0; i < src.length; i++) {
      if (src[i] === '(') depth++
      else if (src[i] === ')' && --depth === 0) return i + 1
    }
    return i
  }
  for (const m of src.matchAll(/\bz\s*\.\s*array\s*\(/g)) {
    let i = skipParens(m.index! + m[0].length - 1)
    let chain = ''
    for (let next; (next = /^\s*\.\s*(\w+)\s*(?=\()/.exec(src.slice(i))); ) {
      chain += `.${next[1]}`
      i = skipParens(i + next[0].length)
    }
    chains.push(chain)
  }
  return chains
}

test('no hub schema caps a plain z.array', () => {
  const root = join(import.meta.dir, '../src')
  // _openapi.ts only describes the API; zod-bounded.ts is the helper itself.
  const skip = ['api/_openapi.ts', 'lib/zod-bounded.ts']
  const offenders = (readdirSync(root, { recursive: true }) as string[])
    .map((f) => f.replaceAll('\\', '/'))
    .filter((f) => f.endsWith('.ts') && !skip.includes(f))
    .filter((f) => chainsAfterArray(readFileSync(join(root, f), 'utf8')).some((c) => /\.(max|length)\b/.test(c)))
  expect(offenders).toEqual([])
})
