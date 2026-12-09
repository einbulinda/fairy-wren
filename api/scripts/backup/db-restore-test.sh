#!/usr/bin/env bash
#
# Prove a backup restores: load a dump into a throwaway database, count the
# rows that matter, then drop it. Never touches the live database.
#
#   bash scripts/backup/db-restore-test.sh              (newest daily dump)
#   bash scripts/backup/db-restore-test.sh <file.dump>
#
# Needs a database user allowed to CREATE DATABASE (the app user usually is
# on a self-managed server). Run it after setting up backups, then monthly.
set -euo pipefail

API_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ENV_FILE="${ENV_FILE:-$API_DIR/.env}"
env_value() {
  [ -f "$ENV_FILE" ] || return 0
  grep -E "^[[:space:]]*(export[[:space:]]+)?$1=" "$ENV_FILE" | tail -n 1 \
    | sed -E "s/^[[:space:]]*(export[[:space:]]+)?$1=//; s/^['\"]//; s/['\"][[:space:]]*\$//" || true
}
DATABASE_URL="${DATABASE_URL:-$(env_value DATABASE_URL)}"
BACKUP_DIR="${BACKUP_DIR:-$(env_value BACKUP_DIR)}"; BACKUP_DIR="${BACKUP_DIR:-$HOME/backups/fairywren}"
[ -n "$DATABASE_URL" ] || { echo "DATABASE_URL not set" >&2; exit 1; }

DUMP="${1:-$(ls -1t "$BACKUP_DIR"/daily/fairywren_*.dump 2>/dev/null | head -n 1)}"
[ -n "$DUMP" ] && [ -f "$DUMP" ] || { echo "No dump found in $BACKUP_DIR/daily" >&2; exit 1; }

eval "$(DATABASE_URL="$DATABASE_URL" node -e '
  const u = new URL(process.env.DATABASE_URL);
  const q = (v) => "\x27" + String(v).replace(/\x27/g, "\x27\\\x27\x27") + "\x27";
  const out = { PGHOST: u.hostname, PGPORT: u.port || "5432", PGUSER: decodeURIComponent(u.username),
    PGPASSWORD: decodeURIComponent(u.password), LIVE_DB: decodeURIComponent(u.pathname.replace(/^\//, "")) };
  const ssl = u.searchParams.get("sslmode"); if (ssl) out.PGSSLMODE = ssl;
  for (const [k, v] of Object.entries(out)) if (v) console.log(`export ${k}=${q(v)}`);
')"

SCRATCH="fairywren_restore_test"
[ "$SCRATCH" != "$LIVE_DB" ] || { echo "Refusing: scratch name equals the live database" >&2; exit 1; }
cleanup() { dropdb --if-exists "$SCRATCH" --maintenance-db="$LIVE_DB" 2>/dev/null || true; }
trap cleanup EXIT

echo "Restoring $(basename "$DUMP") into scratch database $SCRATCH..."
cleanup
createdb "$SCRATCH" --maintenance-db="$LIVE_DB"
# --exit-on-error is off on purpose: extensions or roles missing on this
# server are reported, the data itself is what we check below.
pg_restore --no-owner --no-privileges --dbname="$SCRATCH" "$DUMP" 2> >(grep -v "^$" | tail -n 5 >&2) || true

echo
echo "Rows in the restored copy (live database in brackets):"
for t in bills payments journal_entries products profiles; do
  r=$(psql -d "$SCRATCH" -Atc "SELECT count(*) FROM $t" 2>/dev/null || echo "missing")
  l=$(psql -d "$LIVE_DB" -Atc "SELECT count(*) FROM $t" 2>/dev/null || echo "?")
  printf '  %-16s %10s  (%s)\n' "$t" "$r" "$l"
done
LAST=$(psql -d "$SCRATCH" -Atc "SELECT max(created_at) FROM bills" 2>/dev/null || echo "?")
echo "  newest bill in backup: $LAST"
echo
echo "Restore test finished; scratch database dropped."
