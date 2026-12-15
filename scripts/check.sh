#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

echo "--- shell scripts ---"
for script in deploy/scripts/*.sh scripts/*.sh; do
  [ -f "$script" ] || continue
  bash -n "$script"
done

exec npm run check:repo -- "$@"
