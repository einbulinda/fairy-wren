# Database backups

Every night at **06:30 Nairobi time**, after the night's trading and before the 09:00 business-day start, the server dumps the database and checks that the dump can be read back. It keeps:

| Folder | What | Kept |
|---|---|---|
| `~/backups/fairywren/daily/` | one dump per night | last 14 |
| `~/backups/fairywren/monthly/` | first dump of each month | last 12 |

- **Log:** `~/backups/fairywren/backup.log`
- **Last good run:** `~/backups/fairywren/last-success`

The schedule is installed by the API deploy (`install-cron.sh`), so a push to `main` sets it up. Running it again only replaces its own crontab line.

## One-time server setup

1. Install the PostgreSQL client tools. Their major version must match the database server or be newer:
   ```bash
   psql "$DATABASE_URL" -Atc "show server_version"   # e.g. 16.4
   sudo apt install postgresql-client-16
   ```
2. Push to `main`, or run `bash scripts/backup/install-cron.sh` in `/var/www/fairywren-api`.
3. Take the first backup now, then prove it restores:
   ```bash
   cd /var/www/fairywren-api
   npm run backup
   npm run backup:restore-test
   ```

## Off-server copy (strongly recommended)

A backup kept only on the server is lost with the server. To fix that:

1. Install [rclone](https://rclone.org/install/).
2. Configure a remote with `rclone config`. DigitalOcean Spaces, S3, Backblaze B2 and Google Drive all work.
3. Add the remote to the API's `.env`:
   ```
   BACKUP_RCLONE_REMOTE=spaces:fairywren-backups
   ```

Each night's dump is then copied to `<remote>/daily/`. The first dump of each month also goes to `<remote>/monthly/`. Use the storage provider's own lifecycle rules to expire old copies there.

## Settings (`.env`)

| Key | Default |
|---|---|
| `BACKUP_DIR` | `~/backups/fairywren` |
| `BACKUP_KEEP_DAILY` | `14` |
| `BACKUP_KEEP_MONTHLY` | `12` |
| `BACKUP_RCLONE_REMOTE` | (none: no off-server copy) |

## Restoring

Restoring overwrites data, so stop the API first.

```bash
pm2 stop fairywren-api
pg_restore --clean --if-exists --no-owner --no-privileges \
  --dbname="$DATABASE_URL" ~/backups/fairywren/daily/<file>.dump
pm2 start fairywren-api
```

Before you do, `npm run backup:restore-test -- <file>` loads the dump into a throwaway database. If the app's database user may not create databases, run it as root on the database server; it then uses the `postgres` admin account for the throwaway copy. It shows the row counts and the newest bill, so you can see what you are about to restore.
