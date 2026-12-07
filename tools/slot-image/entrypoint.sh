#!/bin/sh
# CORCH-10: per-slot supervisor entrypoint. Reads runtime env only; writes nothing secret into the image.
set -eu

need() { eval "v=\${$1:-}"; [ -n "$v" ] || { echo "[remo-slot] $1 is required" >&2; exit 64; }; }
need REMO_ACCOUNT_SLOT
need REMO_HUB_URL
need REMO_API_KEY
need CLAUDE_CODE_OAUTH_TOKEN
need GH_TOKEN

# supervisor.json (0600) from env, reusing the cloud-session writer.
bun /opt/remo/tools/cloud-session/write-config.ts >/dev/null

# Per-slot Claude settings.json permission allowlist (CORCH A8); never overwrite an operator-edited file.
SETTINGS="${REMO_SLOT_CLAUDE_CONFIG_DIR:-/data/claude}/settings.json"
if [ ! -f "$SETTINGS" ]; then
  mkdir -p "$(dirname "$SETTINGS")"
  cat >"$SETTINGS" <<'JSON'
{
  "permissions": {
    "allow": ["Read", "Edit", "Write", "Glob", "Grep", "Bash(git:*)", "Bash(bun:*)", "Bash(npm:*)", "Bash(gh:*)"],
    "deny": ["Bash(sudo:*)"]
  }
}
JSON
fi

# Git credentials from runtime env (required above; never persisted to a file).
GIT_HOST="${REMO_GIT_HOST:-github.com}"
git config --global "credential.https://${GIT_HOST}.helper" '!f() { test "$1" = get && echo username=x-access-token && echo "password=$GH_TOKEN"; }; f'

# Load the GitHub repos this slot's GH_TOKEN can reach into the first root, at <root>/<owner>/<name> (the same
# canonical path corch.worktree_ensure uses), so they show up in the hub repo list and can host sessions.
# Background: never delays or fails supervisor start. Missing repos are cloned; an existing path is never touched.
# The supervisor's periodic repo rescan reports new clones to the hub. REMO_SLOT_CLONE_REPOS=0 turns it off.
sync_github_repos() {
  root="${REMO_ROOTS:-/data/work}"; root="${root%%:*}"
  tmp="$root/.remo-clone-tmp"
  rm -rf "$tmp"; mkdir -p "$tmp" || return 0
  page=1; cloned=0
  while [ "$page" -le 20 ]; do
    list="$(gh api "user/repos?per_page=100&page=${page}&affiliation=owner,organization_member" \
      --jq '.[] | if .archived then "-" else .full_name end' 2>/dev/null)" || { echo "[remo-slot] GitHub repo list failed (page $page)" >&2; break; }
    [ -n "$list" ] || break   # an archived repo prints "-" (skipped below), so only a truly empty page ends paging
    for full in $list; do
      case "$full" in */*/*|*..*|.*|*/.*|-*|*[!A-Za-z0-9._/-]*) continue ;; */*) ;; *) continue ;; esac
      dest="$root/$full"
      [ -e "$dest" ] && continue
      rm -rf "$tmp/repo"
      if git clone --quiet --no-recurse-submodules "https://github.com/${full}.git" "$tmp/repo" >/dev/null 2>&1; then
        # -n -T: decline when the path appeared meanwhile (corch.worktree_ensure clones here too); never nest into it.
        mkdir -p "$(dirname "$dest")" && mv -n -T "$tmp/repo" "$dest" 2>/dev/null || true
        if [ -e "$tmp/repo" ]; then rm -rf "$tmp/repo"; else cloned=$((cloned + 1)); fi
      else
        echo "[remo-slot] clone failed: $full" >&2
      fi
    done
    page=$((page + 1))
  done
  rm -rf "$tmp"
  echo "[remo-slot] GitHub repo sync done: $cloned cloned" >&2
}
if [ "${REMO_SLOT_CLONE_REPOS:-1}" != "0" ] && [ "$GIT_HOST" = "github.com" ]; then
  sync_github_repos &
fi

exec bun src/index.ts run
