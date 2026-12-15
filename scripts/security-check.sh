#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

if [ -x "$ROOT/.tools/go/bin/go" ]; then
  export PATH="$ROOT/.tools/go/bin:$PATH"
fi
export GOPROXY="${GOPROXY:-https://goproxy.cn,direct}"
export GOTOOLCHAIN=go1.27.5

mkdir -p artifacts

if find node_modules -type d -name '* 2' -print -quit 2>/dev/null | grep -q .; then
  echo "stray npm directories detected (parallel install leftover); run 'npm ci' before the security check" >&2
  exit 1
fi

echo "--- base image digests ---"
node scripts/check-pinned-images.mjs

echo "--- npm audit (high/critical) ---"
npm audit --audit-level=high

echo "--- secret scan ---"
node scripts/scan-secrets.mjs

echo "--- gitleaks ---"
bash scripts/install-security-tools.sh
if ! .tools/security/gitleaks detect --no-git --redact --no-banner --max-target-megabytes 2 \
  --config .gitleaks.toml --log-level error \
  --report-format json --report-path artifacts/gitleaks.json --exit-code 1; then
  echo "gitleaks findings (see artifacts/gitleaks.json):" >&2
  node -e "const r=require('./artifacts/gitleaks.json'); for (const x of r) console.error(x.RuleID+' '+x.File+':'+x.StartLine)"
  exit 1
fi

echo "--- gitleaks history ---"
if ! .tools/security/gitleaks git --redact --no-banner --max-target-megabytes 2 \
  --config .gitleaks.toml --log-level error \
  --report-format json --report-path artifacts/gitleaks-history.json --exit-code 1 .; then
  echo "gitleaks history findings (see artifacts/gitleaks-history.json):" >&2
  node -e "const r=require('./artifacts/gitleaks-history.json'); for (const x of r) console.error(x.RuleID+' '+x.File+':'+x.StartLine)"
  exit 1
fi

echo "--- trivy config ---"
if ! TRIVY_CACHE_DIR="${TRIVY_CACHE_DIR:-$ROOT/.tools/trivy-cache}" \
  .tools/security/trivy config --quiet --skip-check-update \
  --severity HIGH,CRITICAL --exit-code 1 \
  --ignorefile "$ROOT/.trivyignore.yaml" \
  --format json --output artifacts/trivy-config.json deploy/; then
  echo "trivy config findings (see artifacts/trivy-config.json):" >&2
  node -e "const r=require('./artifacts/trivy-config.json'); for (const result of r.Results||[]) { for (const m of result.Misconfigurations||[]) { const line=m.CauseMetadata?.StartLine; console.error(m.ID+' '+m.Severity+' '+result.Target+(line?':'+line:'')+' '+m.Title); } }" || true
  exit 1
fi

echo "--- govulncheck ---"
for module in control-plane ai-gateway; do
  (cd "apps/${module}" && go run golang.org/x/vuln/cmd/govulncheck@v1.10.0 ./...)
done

echo "--- gosec (high/high) ---"
(cd apps/control-plane && go run github.com/securego/gosec/v2/cmd/gosec@v2.30.0 -quiet -severity high -confidence high ./...)
(cd apps/ai-gateway && go run github.com/securego/gosec/v2/cmd/gosec@v2.30.0 -quiet -severity high -confidence high ./...)

echo "--- sbom ---"
for module in control-plane ai-gateway node-agent agentd; do
  (cd "apps/${module}" && GOWORK=off GOTOOLCHAIN=auto go mod download)
done
npm sbom --sbom-format=cyclonedx --sbom-type application >artifacts/npm-sbom.cdx.json
node scripts/generate-sbom.mjs artifacts/npm-sbom.cdx.json artifacts/sbom.cdx.json

echo "--- image binary scan ---"
bash scripts/scan-image-binary.sh

echo "security check passed"
