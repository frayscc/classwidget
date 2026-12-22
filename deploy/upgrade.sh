#!/bin/sh
set -eu
cd "$(dirname "$0")"
umask 077
database="${1:-classwidget}"
# The operator stages reviewed candidate pins in .env, and preserves the old .env offline.
docker compose config --quiet
live_database="$(docker compose exec -T server printenv CW_DB_NAME)"
[ "$live_database" = "$database" ] || { echo "Backup target differs from the running database" >&2; exit 2; }
if [ "${CW_UPGRADE_USE_LOCAL_IMAGES:-0}" = 1 ]; then
    echo "Using locally loaded candidate images"
else
    docker compose --profile tools pull admin caddy
fi
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
backup_dir="${CW_BACKUP_DIR:-./backups}"
mkdir -p "$backup_dir"
docker compose ps --format json > "$backup_dir/containers-before-$stamp.json"
docker compose stop caddy server
archive="$(./backup.sh "$database" "$backup_dir")"
printf 'Pre-upgrade backup %s\n' "$archive"
if ! docker compose --profile tools run --rm --no-deps admin; then
    echo "Migration failed. Application remains stopped; inspect the migration and preserved backup." >&2
    exit 1
fi
docker compose up -d --no-deps --wait --wait-timeout 100 server
docker compose up -d --no-deps --wait --wait-timeout 100 caddy
printf 'Candidate containers ready. Verify campus HTTPS, teacher login and a device receipt.\n'
