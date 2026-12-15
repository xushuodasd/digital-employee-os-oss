#!/bin/sh
set -eu

cache=/npm-cache
marker=node_modules/.qiyao-local-install
fingerprint=$(sha256sum package-lock.json | cut -d ' ' -f 1)
if [ ! -f node_modules/vite/bin/vite.js ] || [ ! -f "$marker" ] ||
   [ "$(cat "$marker")" != "$fingerprint" ]; then
    npm ci --no-audit --no-fund --cache "$cache"
    printf '%s\n' "$fingerprint" >"$marker"
fi

if [ "${1:-}" = install ]; then
    exit 0
fi

cd apps/shell
exec node ../../node_modules/vite/bin/vite.js --host 0.0.0.0 --strictPort
