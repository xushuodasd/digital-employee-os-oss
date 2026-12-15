#!/usr/bin/env bash
# Scan base images used by deploy/compose.
# External upstream images are report-only (updates are outside this repo);
# self-built *-hardened images must be clean and fail the script on findings.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

TRIVY="$ROOT/.tools/security/trivy"
if [ ! -x "$TRIVY" ]; then
  bash scripts/install-security-tools.sh
fi
export TRIVY_CACHE_DIR="${TRIVY_CACHE_DIR:-$ROOT/.tools/trivy-cache}"
export TRIVY_DB_REPOSITORY="${TRIVY_DB_REPOSITORY:-ghcr.io/aquasecurity/trivy-db:2}"

shopt -s nullglob
tarballs=(artifacts/images/postgres-*.tar artifacts/images/redis-*.tar)
if [ ${#tarballs[@]} -eq 0 ]; then
  echo "no base image tarballs found under artifacts/images/"
  echo "example: nerdctl pull postgres:16-alpine && nerdctl save -o artifacts/images/postgres-16-alpine.tar postgres:16-alpine"
  exit 0
fi

mkdir -p artifacts
failed=0
for tarball in "${tarballs[@]}"; do
  name="$(basename "$tarball" .tar)"
  report="artifacts/trivy-base-${name}.json"
  exit_code=0
  case "$name" in
    *hardened*) exit_code=1 ;;
  esac
  echo "--- trivy base image: $name (exit-code $exit_code) ---"
  set +e
  "$TRIVY" image --input "$tarball" --scanners vuln \
    --severity HIGH,CRITICAL --ignore-unfixed \
    --skip-check-update --format json --output "$report" \
    --exit-code "$exit_code" --timeout 5m
  status=$?
  set -e
  if [ "$status" -ne 0 ]; then
    failed=1
    echo "$name: blocked (HIGH/CRITICAL findings)"
  fi
  node -e "
    const r = require('./$report');
    let count = 0;
    const ids = new Set();
    for (const res of r.Results || []) {
      for (const v of res.Vulnerabilities || []) {
        count++;
        ids.add(v.VulnerabilityID);
      }
    }
    console.log('$name: ' + count + ' HIGH/CRITICAL findings (' + ids.size + ' unique CVEs) -> $report');
  "
done

if [ "$failed" -ne 0 ]; then
  echo "base image scan failed: hardened images must have 0 HIGH/CRITICAL findings"
  exit 1
fi

echo "base image scan complete (external report-only, hardened blocking)"
