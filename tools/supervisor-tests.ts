#!/usr/bin/env bun
/**
 * CI gate for the supervisor's tests (`bun run tools/supervisor-tests.ts`).
 *
 * Each file runs in its own `bun test` process with an empty home directory: some
 * tests write transcripts under ~/.claude and fail on a second run, and none may
 * read the config of the machine they run on. The two terminal-host tests need
 * node and `bun install --no-save` in supervisor/ (node-pty).
 */
import { Glob } from 'bun'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const files = [...new Glob('supervisor/test/**/*.test.ts').scanSync('.')].sort()
if (files.length === 0) {
  console.error('[supervisor-tests] no test files found; run from the repo root')
  process.exit(2)
}

const failed: string[] = []
for (const file of files) {
  const home = mkdtempSync(join(tmpdir(), 'remo-sup-home-'))
  const env: Record<string, string | undefined> = { ...process.env, HOME: home, USERPROFILE: home }
  delete env.XDG_DATA_HOME
  const run = Bun.spawnSync([process.execPath, 'test', `./${file}`], { env, stdout: 'inherit', stderr: 'inherit' })
  rmSync(home, { recursive: true, force: true })
  if (run.exitCode !== 0) failed.push(file)
}

if (failed.length) {
  console.error(`\n[supervisor-tests] ${failed.length} of ${files.length} files failed:\n  ${failed.join('\n  ')}`)
  process.exit(1)
}
console.log(`\n[supervisor-tests] OK: ${files.length} files`)
