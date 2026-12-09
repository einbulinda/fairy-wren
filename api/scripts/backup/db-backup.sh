#!/usr/bin/env bash
#
# Nightly database backup for the Fairy Wren API.
#
#   bash scripts/backup/db-backup.sh            (or: npm run backup)
#
# Takes a pg_dump of the database in DATABASE_URL (read from the API's .env),
# checks the dump can be read back, and keeps:
#   daily/    the last BACKUP_KEEP_DAILY nightly dumps (default 14)
#   monthly/  the first dump of each month, BACKUP_KEEP_MONTHLY of them (default 12)
#
# Optional off-server copy: set BACKUP_RCLONE_REMOTE (e.g. "spaces:fairywren-backups")
# in .env and install rclone; each new dump is then copied there too. A backup
# kept only on the same server is lost with the server.
#
# Settings (environment or .env): BACKUP_DIR (default ~/backups/fairywren),
# BACKUP_KEEP_DAILY, BACKUP_KEEP_MONTHLY, BACKUP_RCLONE_REMOTE.
# Exit code is non-zero on any failure; the last success is written to
# $BACKUP_DIR/last-success.
set -euo pipefail
umask 077   # dumps hold customer and staff data: owner-only

API_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ENV_FILE="${ENV_FILE:-$API_DIR/.env}"

log() { printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"; }
fail() { log "ERROR: $*" >&2; exit 1; }

# Read one KEY=value from .env without executing the file
env_value() {
  [ -f "$ENV_FILE" ] || return 0
  grep -E "^[[:space:]]*(export[[:space:]]+)?$1=" "$ENV_FILE" | tail -n 1 \
    | sed -E "s/^[[:space:]]*(export[[:space:]]+)?$1=//; s/^['\"]//; s/['\"][[:space:]]*\$//" || true
}

DATABASE_URL="${DATABASE_URL:-$(env_value DATABASE_URL)}"
BACKUP_DIR="${BACKUP_DIR:-$(env_value BACKUP_DIR)}"
BACKUP_DIR="${BACKUP_DIR:-$HOME/backups/fairywren}"
KEEP_DAILY="${BACKUP_KEEP_DAILY:-$(env_value BACKUP_KEEP_DAILY)}"; KEEP_DAILY="${KEEP_DAILY:-14}"
KEEP_MONTHLY="${BACKUP_KEEP_MONTHLY:-$(env_value BACKUP_KEEP_MONTHLY)}"; KEEP_MONTHLY="${KEEP_MONTHLY:-12}"
RCLONE_REMOTE="${BACKUP_RCLONE_REMOTE:-$(env_value BACKUP_RCLONE_REMOTE)}"

[ -n "$DATABASE_URL" ] || fail "DATABASE_URL not set (looked in $ENV_FILE)"
command -v pg_dump >/dev/null || fail "pg_dump not found: install postgresql-client (same major version as the server)"
command -v pg_restore >/dev/null || fail "pg_restore not found: install postgresql-client"
command -v node >/dev/null || fail "node not found"

# Connection details go to libpq through PG* variables, so the password
# never appears on a command line (visible to other users in `ps`).
eval "$(DATABASE_URL="$DATABASE_URL" node -e '
  const u = new URL(process.env.DATABASE_URL);
  const q = (v) => "\x27" + String(v).replace(/\x27/g, "\x27\\\x27\x27") + "\x27";
  const out = {
    PGHOST: u.hostname, PGPORT: u.port || "5432",
    PGUSER: decodeURIComponent(u.username), PGPASSWORD: decodeURIComponent(u.password),
    PGDATABASE: decodeURIComponent(u.pathname.replace(/^\//, "")),
  };
  const ssl = u.searchParams.get("sslmode");
  if (ssl) out.PGSSLMODE = ssl;
  for (const [k, v] of Object.entries(out)) if (v) console.log(`export ${k}=${q(v)}`);
')"

mkdir -p "$BACKUP_DIR/daily" "$BACKUP_DIR/monthly"

# One run at a time
if command -v flock >/dev/null; then
  exec 9>"$BACKUP_DIR/.lock"
  flock -n 9 || fail "another backup is still running"
fi

STAMP="$(date '+%Y-%m-%d_%H%M')"
NAME="fairywren_${PGDATABASE}_${STAMP}.dump"
TMP="$BACKUP_DIR/daily/.${NAME}.partial"
DEST="$BACKUP_DIR/daily/$NAME"
trap 'rm -f "$TMP"' EXIT

log "Backing up database '$PGDATABASE' on $PGHOST to $DEST"
START=$(date +%s)
# Custom format: compressed, and restores selectively with pg_restore.
pg_dump --format=custom --compress=6 --no-owner --no-privileges --file="$TMP"

# A dump that pg_restore cannot list is not a backup
TABLES=$(pg_restore --list "$TMP" | grep -c " TABLE DATA " || true)
[ "$TABLES" -gt 0 ] || fail "dump has no table data; keeping the previous backups"
mv "$TMP" "$DEST"
SIZE=$(du -h "$DEST" | cut -f1)
log "Done in $(( $(date +%s) - START ))s: $SIZE, $TABLES tables"

# First backup of the month is also kept as the monthly copy
MONTH="$(date '+%Y-%m')"
if ! ls "$BACKUP_DIR/monthly/" 2>/dev/null | grep -q "_${MONTH}-"; then
  cp "$DEST" "$BACKUP_DIR/monthly/$NAME"
  log "Kept as the monthly backup for $MONTH"
fi

# Retention: newest first, delete beyond the limits
prune() {
  local dir="$1" keep="$2"
  ls -1t "$dir"/fairywren_*.dump 2>/dev/null | tail -n +"$((keep + 1))" | while read -r old; do
    rm -f -- "$old" && log "Removed old backup $(basename "$old")"
  done
}
prune "$BACKUP_DIR/daily" "$KEEP_DAILY"
prune "$BACKUP_DIR/monthly" "$KEEP_MONTHLY"

# Off-server copy
if [ -n "$RCLONE_REMOTE" ]; then
  command -v rclone >/dev/null || fail "BACKUP_RCLONE_REMOTE is set but rclone is not installed"
  rclone copy "$DEST" "$RCLONE_REMOTE/daily/" && log "Copied to $RCLONE_REMOTE/daily/"
  [ -f "$BACKUP_DIR/monthly/$NAME" ] && rclone copy "$DEST" "$RCLONE_REMOTE/monthly/" && log "Copied to $RCLONE_REMOTE/monthly/"
else
  log "WARNING: no off-server copy (set BACKUP_RCLONE_REMOTE): these backups die with the server"
fi

printf '%s %s %s\n' "$(date '+%Y-%m-%dT%H:%M:%S%z')" "$NAME" "$SIZE" > "$BACKUP_DIR/last-success"
