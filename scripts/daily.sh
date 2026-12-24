#!/bin/sh
# Daily job scan: discover, read LinkedIn postings, score, digest, submit approved jobs (and auto-approved ones
# when auto_apply.enabled). Run by cron (see schedule-cron.sh), or by hand. macOS / Linux counterpart of daily.ps1.
root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root" || exit 1
# cron starts with a minimal PATH: add the usual places for uv, node and claude.
PATH="$HOME/.local/bin:$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
export PATH

mkdir -p data/logs
log="data/logs/job-scan-$(date +%Y-%m-%d).log"
echo "=== $(date +%Y-%m-%dT%H:%M:%S) start ===" >> "$log"
# Tool permissions come from .claude/settings.json (allowlist). Anything else is denied in headless mode.
claude -p "/cpilot:scan now --apply" >> "$log" 2>&1
status=$?
echo "=== $(date +%Y-%m-%dT%H:%M:%S) exit $status ===" >> "$log"
exit $status
