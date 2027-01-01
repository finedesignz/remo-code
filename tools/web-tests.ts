#!/usr/bin/env bun
/**
 * CI gate for the web SPA's tests (`bun run tools/web-tests.ts`).
 *
 * Each file runs in its own `bun test` process: `mock.module()` and the DOM
 * globals are process-wide, so a single run of web/ fails depending on file order.
 */
import { Glob } from 'bun'

const files = [...new Glob('web/{src,test}/**/*.test.{ts,tsx}').scanSync('.')].sort()
if (files.length === 0) {
  console.error('[web-tests] no test files found; run from the repo root')
  process.exit(2)
}

const failed: string[] = []
for (const file of files) {
  const run = Bun.spawnSync([process.execPath, 'test', `./${file}`], { stdout: 'inherit', stderr: 'inherit' })
  if (run.exitCode !== 0) failed.push(file)
}

if (failed.length) {
  console.error(`\n[web-tests] ${failed.length} of ${files.length} files failed:\n  ${failed.join('\n  ')}`)
  process.exit(1)
}
console.log(`\n[web-tests] OK: ${files.length} files`)
