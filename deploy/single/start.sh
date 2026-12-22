#!/bin/sh
set -eu
umask 077
cd /app/server
: "${CW_PROXY:?Set the NPM container name}"
: "${CW_SCHOOL_NAME:?Set the school name}"
if [ -e /app/data/postgres ] || [ -e /app/data/keys ]; then
  echo "Existing PostgreSQL directory found. Supply a separate, empty ClassWidget data directory." >&2
  exit 1
fi
if [ "$(id -u)" = 0 ]; then
  mkdir -p /app/data
  # Bind mounts start out root-owned. Never traverse or chown user files.
  if [ "$(stat -c %u /app/data)" = 0 ]; then
    chmod 700 /app/data
    chown node:node /app/data
  fi
  exec setpriv --reuid=node --regid=node --clear-groups --no-new-privs node dist/main.js
fi
exec node dist/main.js
