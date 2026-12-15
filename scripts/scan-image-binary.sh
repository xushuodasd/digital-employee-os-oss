#!/usr/bin/env bash
# Build the deployable agentd Linux binary and scan it in binary mode.
# The final agentd image is FROM scratch and contains only this binary, so a
# binary scan covers all executable code in the image (no OS package layer).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

if [ -x "$ROOT/.tools/go/bin/go" ]; then
  export PATH="$ROOT/.tools/go/bin:$PATH"
fi
export GOWORK=off
export GOTOOLCHAIN="${GOTOOLCHAIN:-auto}"
export GOPROXY="${GOPROXY:-https://goproxy.cn,direct}"

OUT="${1:-$ROOT/artifacts/images/agentd-linux-amd64}"
mkdir -p "$(dirname "$OUT")" "$ROOT/artifacts"

echo "--- build agentd linux binary ---"
(
  cd apps/agentd
  CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags="-s -w" -o "$OUT" ./cmd/agentd
)
echo "built $OUT"

echo "--- govulncheck binary ---"
(
  cd apps/agentd
  go run golang.org/x/vuln/cmd/govulncheck@v1.10.0 -mode=binary "$OUT"
) | tee "$ROOT/artifacts/govulncheck-image.txt"

TRIVY_TAR="${TRIVY_IMAGE_TAR:-$ROOT/artifacts/images/agentd.tar}"
if [ -f "$TRIVY_TAR" ] && [ -x "$ROOT/.tools/security/trivy" ]; then
  echo "--- trivy image ---"
  TRIVY_CACHE_DIR="${TRIVY_CACHE_DIR:-$ROOT/.tools/trivy-cache}" \
    TRIVY_DB_REPOSITORY="${TRIVY_DB_REPOSITORY:-ghcr.io/aquasecurity/trivy-db:2}" \
    "$ROOT/.tools/security/trivy" image --input "$TRIVY_TAR" \
    --scanners vuln,secret --severity HIGH,CRITICAL --ignore-unfixed \
    --skip-check-update --exit-code 1 --timeout 5m
else
  echo "trivy image scan skipped (set TRIVY_IMAGE_TAR or build artifacts/images/agentd.tar)"
fi

echo "image binary scan passed"
