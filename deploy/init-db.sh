#!/bin/sh
set -eu
app_password="$(cat /run/secrets/app_db_password)"
[ "${#app_password}" -ge 24 ] || { echo "Application database secret too short" >&2; exit 1; }
case "$CW_DB_NAME" in
  ''|*[!a-zA-Z0-9_]*) echo "Invalid database name" >&2; exit 1 ;;
esac
# psql identifier/literal quoting avoids interpreting secret characters as SQL syntax.
export CW_INIT_PASSWORD="$app_password"
psql --set=ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres -v dbname="$CW_DB_NAME" <<'SQL'
\getenv app_password CW_INIT_PASSWORD
CREATE ROLE classwidget_app LOGIN PASSWORD :'app_password' NOSUPERUSER NOCREATEDB NOCREATEROLE;
CREATE DATABASE :"dbname" OWNER classwidget_app;
REVOKE ALL ON DATABASE :"dbname" FROM PUBLIC;
SQL
unset CW_INIT_PASSWORD app_password
