#!/bin/bash
set -euo pipefail

# The API sources the adopted runtime configuration; the worker must read the
# same file so the workspace profile it reconciles matches the image and network
# policy the API provisions. Apply the control plane's defaults when the adopted
# file leaves a value empty (config.Load uses the same fallbacks).
source /local-state/runtime/config/runtime.env
: "${WORKSPACE_IMAGE:=deos/linux-workspace:local}"
: "${WORKSPACE_NETWORK_MODE:=isolated}"
: "${WORKSPACE_EGRESS_ALLOWLIST:=}"
export WORKSPACE_IMAGE WORKSPACE_NETWORK_MODE WORKSPACE_EGRESS_ALLOWLIST

# Match the API's opt-in AI proxy so workspace reconciliation injects the same
# base URL and key. The API creates the master key first (this service waits for
# it); never print the key.
if [[ ${DEOS_LOCAL_WORKSPACE_AI:-0} == 1 ]]; then
    : "${DEOS_LOCAL_AI_PROXY_HOST:?DEOS_LOCAL_AI_PROXY_HOST is required when DEOS_LOCAL_WORKSPACE_AI=1}"
    export AI_PROXY_URL="http://$DEOS_LOCAL_AI_PROXY_HOST:18983/ai/v1"
    if [[ -n "${AI_DEFAULT_MODEL:-}" ]]; then
        export AI_DEFAULT_MODEL
    fi
    ai_egress="$DEOS_LOCAL_AI_PROXY_HOST/32:tcp:18983"
    case ",${WORKSPACE_EGRESS_ALLOWLIST:-}," in
        *",$ai_egress,"*) ;;
        ',,') export WORKSPACE_EGRESS_ALLOWLIST="$ai_egress" ;;
        *) export WORKSPACE_EGRESS_ALLOWLIST="${WORKSPACE_EGRESS_ALLOWLIST},$ai_egress" ;;
    esac
    master_key_file=/local-state/runtime/workspace-ai-master.key
    if [[ ! -s "$master_key_file" ]]; then
        echo 'The API has not created the workspace AI master key yet.' >&2
        exit 1
    fi
    IFS= read -r WORKSPACE_AI_KEY_MASTER_KEY < "$master_key_file" || true
    export WORKSPACE_AI_KEY_MASTER_KEY
fi

IFS= read -r SCHEDULER_DATABASE_URL </run/deos-dialog/scheduler-url
IFS= read -r INTERNAL_API_TOKEN </run/deos-dialog/internal-token
test -n "$SCHEDULER_DATABASE_URL" && test -n "$INTERNAL_API_TOKEN"
export SCHEDULER_DATABASE_URL INTERNAL_API_TOKEN
export DEOS_CLOUD_AGENT_MODE=dialog
export NODE_AGENT_URL=http://deos-local-dev-node-df03518:8083
export AI_GATEWAY_URL=http://127.0.0.1:18982
export QIYAO_PILOT_ENFORCE=false

worker=/local-state/runtime/bin/cloud-agent-worker
if [[ ${1:-} == healthcheck ]]; then
    exec "$worker" healthcheck
fi

for ((attempt=0; attempt < 90; attempt++)); do
    if curl -fsS --max-time 2 "$AI_GATEWAY_URL/readyz" >/dev/null &&
       curl -fsS --max-time 2 "$NODE_AGENT_URL/readyz" >/dev/null; then
        exec "$worker"
    fi
    sleep 1
done
echo 'Waiting for the local official gateway and node-agent timed out.' >&2
exit 1
