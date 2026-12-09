#!/bin/sh
# Schedule the daily scan with cron (macOS / Linux). Windows uses register-task.ps1.
#   sh scripts/schedule-cron.sh install [HH:MM]   default 12:30 local time
#   sh scripts/schedule-cron.sh remove
#   sh scripts/schedule-cron.sh status
# Only the line tagged "# couchpilot-daily" is ever added or removed; the rest of your crontab is left alone.
set -e
root="$(cd "$(dirname "$0")/.." && pwd)"
tag="# couchpilot-daily"

current() { crontab -l 2>/dev/null | grep -v "$tag" || true; }

case "${1:-status}" in
  install)
    at="${2:-12:30}"
    hour="${at%%:*}"; minute="${at##*:}"
    case "$hour$minute" in *[!0-9]*|"") echo "Time must be HH:MM, got '$at'" >&2; exit 2 ;; esac
    hour=$(expr "$hour" + 0); minute=$(expr "$minute" + 0)
    { current; echo "$minute $hour * * * /bin/sh \"$root/scripts/daily.sh\" $tag"; } | crontab -
    echo "Scheduled daily at $at. Logs: $root/data/logs/"
    ;;
  remove)
    current | crontab -
    echo "Daily scan removed."
    ;;
  status)
    line="$(crontab -l 2>/dev/null | grep "$tag" || true)"
    if [ -n "$line" ]; then echo "Scheduled: $line"; else echo "not scheduled"; fi
    ;;
  *)
    echo "usage: $0 install [HH:MM] | remove | status" >&2; exit 2 ;;
esac
