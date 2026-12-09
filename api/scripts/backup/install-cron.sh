#!/usr/bin/env bash
#
# Schedule the nightly backup for the current user. Safe to run again: it
# replaces its own crontab line and leaves every other line alone. The deploy
# workflow runs it on every API deploy.
#
# Runs at 06:30 Nairobi time: after the night's trading, before the 09:00
# business-day start. Output goes to ~/backups/fairywren/backup.log.
set -euo pipefail

API_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SCRIPT="$API_DIR/scripts/backup/db-backup.sh"
LOG_DIR="${BACKUP_DIR:-$HOME/backups/fairywren}"
MARK="# fairywren-db-backup"

command -v crontab >/dev/null || { echo "crontab not available; backups not scheduled" >&2; exit 1; }
mkdir -p "$LOG_DIR"

# 06:30 in Nairobi is 03:30 UTC all year (Kenya has no daylight saving);
# cron runs in the server's timezone, so convert 03:30 UTC to it.
read -r MIN HOUR < <(date -d "03:30 UTC" +"%M %H")
MIN=$((10#$MIN)); HOUR=$((10#$HOUR))

# Cron starts with a bare PATH; keep this shell's so node (often under nvm)
# and pg_dump are found at night.
LINE="$MIN $HOUR * * * PATH='$PATH' bash $SCRIPT >> $LOG_DIR/backup.log 2>&1 $MARK"
# Read the whole crontab before writing it back
OTHERS="$(crontab -l 2>/dev/null | grep -v "$MARK" || true)"
{ [ -n "$OTHERS" ] && printf '%s\n' "$OTHERS"; echo "$LINE"; } | crontab -

echo "Nightly backup scheduled: $LINE"
command -v pg_dump >/dev/null || echo "WARNING: pg_dump is not installed; install postgresql-client before tonight" >&2
