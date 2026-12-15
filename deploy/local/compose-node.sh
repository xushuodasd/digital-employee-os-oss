#!/bin/sh
set -eu

INTERNAL_API_TOKEN=$(cat /node-config/internal-token)
test -n "$INTERNAL_API_TOKEN"
export INTERNAL_API_TOKEN

# Advertise the single AI proxy destination to the control plane so program
# containers receive the AI environment and exactly this egress rule. Pin the
# node's egress MASQUERADE/NAT to the interface that reaches the proxy; without
# it the isolated program subnet would leave un-NATed on this multi-homed node.
if [ "${DEOS_LOCAL_WORKSPACE_AI:-0}" = 1 ]; then
    : "${DEOS_LOCAL_AI_PROXY_HOST:?DEOS_LOCAL_AI_PROXY_HOST is required when DEOS_LOCAL_WORKSPACE_AI=1}"
    ai_uplink=$(ip route get "$DEOS_LOCAL_AI_PROXY_HOST" 2>/dev/null |
        awk '{ for (i = 1; i <= NF; i++) if ($i == "dev") { print $(i + 1); exit } }')
    if [ -z "$ai_uplink" ]; then
        echo 'Could not resolve the interface that reaches the workspace AI proxy.' >&2
        exit 1
    fi
    export NODE_EGRESS_UPLINK="$ai_uplink"
    export PROGRAM_AI_EGRESS="$DEOS_LOCAL_AI_PROXY_HOST/32:18983"
fi

exec sh /artifacts/formal-node.sh
