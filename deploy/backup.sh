#!/bin/sh
set -eu
cd "$(dirname "$0")"
umask 077
database="${1:-classwidget}"
case "$database" in ''|*[!a-zA-Z0-9_]*) echo "Invalid database name" >&2; exit 1 ;; esac
directory="${2:-./backups}"
mkdir -p "$directory"
prefix="$directory/$database-$(date -u +%Y%m%dT%H%M%SZ)-$$"
partial="$prefix.partial"
archive="$prefix.dump"
trap 'rm -f "$partial"' EXIT HUP INT TERM
docker compose exec -T db pg_dump -U campus_dba -d "$database" --format=custom --no-owner --no-privileges > "$partial"
test -s "$partial"
docker compose exec -T db pg_restore --list < "$partial" > /dev/null
mv "$partial" "$archive"
(cd "$directory"; sha256sum "$(basename "$archive")" > "$(basename "$archive").sha256")
printf '%s\n' "$archive"
