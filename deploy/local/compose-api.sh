#!/bin/bash
set -euo pipefail
umask 077

state=/local-state/runtime
test -s "$state/config/runtime.env"
mkdir -p /app
ln -sfn "$state/config" /app/config
ln -sfn "$state/bin" /app/bin

# The adopted file supplies the existing database role, signing keys, and model store.
source /app/config/runtime.env
if [[ -n "${DEOS_LOCAL_WORKSPACE_WEB_ORIGIN:-}" ]]; then
    export WORKSPACE_WEB_ORIGIN="$DEOS_LOCAL_WORKSPACE_WEB_ORIGIN"
fi
unset DEOS_LOCAL_WANYOU_STATIC_TOKEN_NOT_SET
if [[ -s /app/config/model-operator-id ]]; then
    IFS= read -r model_operator </app/config/model-operator-id
    [[ "$model_operator" =~ ^[0-9a-f-]{36}$ ]]
    export DEOS_MODEL_OPERATOR_USER_IDS="$model_operator"
fi

# Workspace AI access is opt-in. The key stays in the shared api-state volume;
# losing that volume makes previously sealed keys undecryptable, so recreate the
# keys instead of restoring an old master key. Never print the key.
if [[ ${DEOS_LOCAL_WORKSPACE_AI:-0} == 1 ]]; then
    : "${DEOS_LOCAL_AI_PROXY_HOST:?DEOS_LOCAL_AI_PROXY_HOST is required when DEOS_LOCAL_WORKSPACE_AI=1}"
    export AI_PROXY_ADDR="$DEOS_LOCAL_AI_PROXY_HOST:18983"
    export AI_PROXY_URL="http://$DEOS_LOCAL_AI_PROXY_HOST:18983/ai/v1"
    ai_egress="$DEOS_LOCAL_AI_PROXY_HOST/32:tcp:18983"
    case ",${WORKSPACE_EGRESS_ALLOWLIST:-}," in
        *",$ai_egress,"*) ;;
        ',,') export WORKSPACE_EGRESS_ALLOWLIST="$ai_egress" ;;
        *) export WORKSPACE_EGRESS_ALLOWLIST="${WORKSPACE_EGRESS_ALLOWLIST},$ai_egress" ;;
    esac
    master_key_file="$state/workspace-ai-master.key"
    if [[ ! -s "$master_key_file" ]]; then
        (umask 077; head -c 32 /dev/urandom | base64 -w0 > "$master_key_file"; echo >> "$master_key_file")
    fi
    IFS= read -r WORKSPACE_AI_KEY_MASTER_KEY < "$master_key_file" || true
    export WORKSPACE_AI_KEY_MASTER_KEY
fi

api_host=deos-local-dev-api-df03518
db_host=deos-local-dev-db-persistent-df03518
api_ip=$(getent ahostsv4 "$api_host" | awk 'NR == 1 {print $1}')
# This interface is present only on the platform network, not the WanYou link.
export HTTP_ADDR="$api_ip:18981"
export AI_GATEWAY_ADDR=127.0.0.1:18982
export AI_GATEWAY_URL=http://127.0.0.1:18982

for ((attempt=0; attempt < 90; attempt++)); do
    if (echo >/dev/tcp/"$db_host"/5432) 2>/dev/null &&
       curl -fsS --max-time 2 "$NODE_AGENT_URL/readyz" >/dev/null; then
        break
    fi
    if [[ $attempt == 89 ]]; then
        echo 'Waiting for the local PostgreSQL and node-agent timed out.' >&2
        exit 1
    fi
    sleep 1
done

pids=()
stop_children() {
    if [[ ${#pids[@]} -gt 0 ]]; then
        kill -TERM "${pids[@]}" 2>/dev/null || true
        wait "${pids[@]}" 2>/dev/null || true
    fi
}
trap stop_children EXIT
trap 'exit 0' TERM INT

/app/bin/control-plane &
pids+=("$!")
# The adopted gateway binary includes the restricted local WanYou transport.
/app/bin/ai-gateway &
pids+=("$!")
wait -n "${pids[@]}"
