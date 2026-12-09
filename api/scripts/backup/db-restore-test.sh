#!/usr/bin/env bash
#
# Prove a backup restores: load a dump into a throwaway database, count the
# rows that matter, then drop it. Never touches the live database.
#
#   bash scripts/backup/db-restore-test.sh              (newest daily dump)
#   bash scripts/backup/db-restore-test.sh <file.dump>
#
# Needs either a database user allowed to CREATE DATABASE, or root on the
# database server (then the postgres admin account makes the scratch copy).
# Run it after setting up backups, then monthly.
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

# The scratch database is made by the app's own user when it may create
# databases. Otherwise, when run as root against a database on this machine,
# the postgres admin account does it (local peer login), so the app user
# needs no extra rights. The dump is fed on stdin: postgres can't read /root.
LOCAL=false
case "$PGHOST" in localhost|127.0.0.1|::1|"") LOCAL=true ;; esac
CAN_CREATE=$(psql -d "$LIVE_DB" -Atc "SELECT rolcreatedb OR rolsuper FROM pg_roles WHERE rolname = current_user" 2>/dev/null || echo f)
if [ "$CAN_CREATE" = "t" ]; then
  admin() { "$@"; }
elif [ "$(id -u)" = "0" ] && $LOCAL && id postgres >/dev/null 2>&1; then
  echo "App user may not create databases; using the postgres admin account for the scratch copy."
  admin() { runuser -u postgres -- env -u PGHOST -u PGPORT -u PGUSER -u PGPASSWORD -u PGSSLMODE "$@"; }
else
  echo "This database user may not create databases. Run as root on the database server, or as a user with CREATEDB." >&2
  exit 1
fi

cleanup() { admin dropdb --if-exists "$SCRATCH" 2>/dev/null || true; }
trap cleanup EXIT

echo "Restoring $(basename "$DUMP") into scratch database $SCRATCH..."
cleanup
admin createdb "$SCRATCH"
# --exit-on-error is off on purpose: extensions or roles missing on this
# server are reported, the data itself is what we check below.
admin pg_restore --no-owner --no-privileges --dbname="$SCRATCH" < "$DUMP" 2> >(grep -v "^$" | tail -n 5 >&2) || true

echo
echo "Rows in the restored copy (live database in brackets):"
for t in bills payments journal_entries products profiles; do
  r=$(admin psql -d "$SCRATCH" -Atc "SELECT count(*) FROM $t" 2>/dev/null || echo "missing")
  l=$(psql -d "$LIVE_DB" -Atc "SELECT count(*) FROM $t" 2>/dev/null || echo "?")
  printf '  %-16s %10s  (%s)\n' "$t" "$r" "$l"
done
LAST=$(admin psql -d "$SCRATCH" -Atc "SELECT max(created_at) FROM bills" 2>/dev/null || echo "?")
echo "  newest bill in backup: $LAST"
echo
echo "Restore test finished; scratch database dropped."
