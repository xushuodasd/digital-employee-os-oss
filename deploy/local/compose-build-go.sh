#!/bin/sh
set -eu

umask 022
overlay=$(mktemp -d)
trap 'rm -f "$overlay/official_native.go" "$overlay/overlay.json"; rmdir "$overlay"' EXIT
python3 -B /local/compose-wanyou-overlay.py "$overlay"
cd /source
export CGO_ENABLED=0 GOTOOLCHAIN=local
go build -o /build/control-plane ./apps/control-plane/cmd/server
go build -overlay "$overlay/overlay.json" -o /build/ai-gateway ./apps/ai-gateway/cmd/server
go build -o /build/cloud-agent-worker ./apps/control-plane/cmd/cloud-agent-worker
go build -o /build/migrate ./apps/control-plane/cmd/migrate
