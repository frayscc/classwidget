#!/bin/sh
set -eu
: "${CW_HOST:?CW_HOST required}" "${CW_PROXY:?CW_PROXY required}"
# Resolve over the shared network. On a proxy address change, restart Studio.
CW_NPM_IP=$(getent ahostsv4 "$CW_PROXY" | awk '$2 == "STREAM" {print $1}' | sort -u)
if ! echo "$CW_NPM_IP" | awk -F. 'NR!=1 || NF!=4 {exit 1} {for(i=1;i<=4;i++) if ($i !~ /^[0-9]+$/ || $i>255) exit 1}'; then
    echo 'Expected one proxy IPv4 address. Check CW_PROXY and the shared Docker network.' >&2
    exit 1
fi
export CW_NPM_IP
exec caddy run --config /etc/caddy/classwidget.Caddyfile --adapter caddyfile
