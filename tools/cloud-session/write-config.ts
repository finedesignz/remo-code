// Write supervisor.json for a Claude Code cloud session from env vars.
// Called by tools/cloud-session/setup.sh. See docs/cloud-session-supervisor.md.
import { mkdirSync, writeFileSync, chmodSync } from 'node:fs'
import { dirname } from 'node:path'
import { getConfigPath } from '../../supervisor/src/config'

/** Minimum slot capacity for a CORCH account-slot container: resident session + one CORCH worker. */
export const SLOT_MIN_CONCURRENT = 2

export function buildCloudConfig(env: NodeJS.ProcessEnv): Record<string, unknown> {
  const apiKey = (env.REMO_API_KEY ?? '').trim()
  if (!apiKey) throw new Error('REMO_API_KEY is not set')
  const roots = (env.REMO_ROOTS ?? '/home/user').split(':').map((r) => r.trim()).filter(Boolean)
  const parsed = Number.parseInt(env.REMO_MAX_CONCURRENT ?? '', 10)
  let maxConcurrent = Number.isFinite(parsed) && parsed > 0 ? parsed : 2
  // CORCH slot containers (Dockerfile.slot / tools/slot-image/entrypoint.sh set
  // REMO_ACCOUNT_SLOT) host a resident interactive session at /data/work that
  // occupies one supervisor slot. With a cap of 1 every CORCH worker
  // session.start is refused with concurrency_cap, so a slot always gets room
  // for the resident session plus at least one CORCH worker.
  if ((env.REMO_ACCOUNT_SLOT ?? '').trim() && maxConcurrent < SLOT_MIN_CONCURRENT) {
    maxConcurrent = SLOT_MIN_CONCURRENT
  }
  return {
    hub_url: (env.REMO_HUB_URL ?? '').trim() || 'https://app.remo-code.com',
    api_key: apiKey,
    roots,
    max_concurrent: maxConcurrent,
    allow_dangerous_skip_permissions: env.REMO_ALLOW_DANGEROUS === '1',
    require_git_repo: false,
    // Headless container: no tray, no autostart, no hotkey.
    autostart: false,
    // Same operator override prod runs with (CLAUDE.md: REMO_PTY_INTERACTIVE):
    // the human surface is the genuine interactive `claude` TUI on this host's
    // own Claude login — no API key.
    default_human_backend: 'claude',
    claude_interactive_confirmed: true,
  }
}

if (import.meta.main) {
  const path = getConfigPath()
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify(buildCloudConfig(process.env), null, 2) + '\n', { mode: 0o600 })
  chmodSync(path, 0o600)
  console.log(`[remo-cloud] wrote ${path}`)
}
