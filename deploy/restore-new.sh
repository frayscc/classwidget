#!/bin/sh
set -eu
if [ "$#" -ne 2 ]; then echo "Usage: restore-new.sh /absolute/backup.dump classwidget_restore_LABEL" >&2; exit 2; fi
archive="$(realpath "$1")"
target="$2"
case "$target" in classwidget_restore_?*) ;; *) echo "Use a new classwidget_restore_ database" >&2; exit 2 ;; esac
case "$target" in *[!a-zA-Z0-9_]*) echo "Invalid database name" >&2; exit 2 ;; esac
[ "${#target}" -lt 63 ] || exit 2
(cd "$(dirname "$archive")"; sha256sum --check --status "$(basename "$archive").sha256")
cd "$(dirname "$0")"
docker compose exec -T db pg_restore --list < "$archive" > /dev/null
# createdb fails if the name already exists. Never restore into the running database.
docker compose exec -T db createdb -U campus_dba -O classwidget_app "$target"
docker compose exec -T db pg_restore -U campus_dba --role=classwidget_app --single-transaction \
  --exit-on-error --no-owner --no-privileges -d "$target" < "$archive"
docker compose exec -T db psql -U campus_dba -d "$target" -v ON_ERROR_STOP=1 \
  -c 'SELECT count(*) AS migrations FROM schema_migration; SELECT count(*) AS campuses FROM school;'
printf 'Restored database %s. Current application database selection is unchanged.\n' "$target"
