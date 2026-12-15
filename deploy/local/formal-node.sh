#!/bin/sh
set -eu

run_dir=/run/deos-formal
mkdir -p "$run_dir" /opt/containerd /opt/nerdctl /etc/nerdctl
tar -xzf /artifacts/containerd.tar.gz -C /opt/containerd
tar -xzf /artifacts/nerdctl.tar.gz -C /opt/nerdctl nerdctl
mkdir -p /opt/cni/bin /etc/cni/net.d
tar -xzf /artifacts/cni-plugins.tgz -C /opt/cni/bin
# Node-local network for interactive workspaces. It has no default route, so
# workspace containers cannot reach the internet or the platform; the node
# reaches registered ports through the bridge gateway address.
cat >/etc/cni/net.d/10-deos-workspaces.conflist <<'JSON'
{
  "cniVersion": "1.0.0",
  "name": "deos-workspaces",
  "plugins": [
    {
      "type": "bridge",
      "bridge": "deosws0",
      "isGateway": true,
      "ipMasq": false,
      "hairpinMode": true,
      "ipam": {
        "type": "host-local",
        "ranges": [[{"subnet": "10.88.0.0/16"}]],
        "routes": []
      }
    }
  ]
}
JSON
export PATH="/opt/containerd/bin:/opt/nerdctl:$PATH"

# Local guard for the shared workspace bridge: workspaces must not reach each
# other's containers or open new connections to node services. Node-to-container
# proxying still works because it originates from the host (OUTPUT) and replies
# are conntrack ESTABLISHED. Production needs per-workspace network policy.
(
  while ! ip link show deosws0 >/dev/null 2>&1; do sleep 2; done
  iptables -w 5 -C FORWARD -i deosws0 -o deosws0 -j DROP 2>/dev/null ||
    iptables -w 5 -I FORWARD -i deosws0 -o deosws0 -j DROP 2>/dev/null || true
  iptables -w 5 -C INPUT -i deosws0 -m conntrack --ctstate NEW -j DROP 2>/dev/null ||
    iptables -w 5 -I INPUT -i deosws0 -m conntrack --ctstate NEW -j DROP 2>/dev/null || true
) &

cat >/etc/nerdctl/nerdctl.toml <<'TOML'
address = "/run/deos-formal/containerd.sock"
namespace = "deos-formal"
snapshotter = "native"
data_root = "/var/lib/deos/nerdctl"
TOML

containerd --root /var/lib/deos/containerd --state "$run_dir/containerd" --address "$run_dir/containerd.sock" &
containerd_pid=$!
node_pid=''
worker_pids=''

shutdown() {
  trap - TERM INT
  for worker_pid in $worker_pids; do
    kill -TERM "$worker_pid" 2>/dev/null || true
  done
  for worker_pid in $worker_pids; do
    wait "$worker_pid" || true
  done
  if [ -n "$node_pid" ]; then
    kill -TERM "$node_pid" 2>/dev/null || true
    wait "$node_pid" || true
  fi
  kill -TERM "$containerd_pid" 2>/dev/null || true
  wait "$containerd_pid" || true
  exit 0
}
trap shutdown TERM INT

attempt=0
until ctr --address "$run_dir/containerd.sock" version >/dev/null 2>&1; do
  attempt=$((attempt + 1))
  if [ "$attempt" -ge 40 ] || ! kill -0 "$containerd_pid" 2>/dev/null; then
    echo 'Isolated containerd did not start' >&2
    exit 1
  fi
  sleep 1
done

nerdctl load -i /artifacts/workspace.tar
nerdctl image inspect "$WORKSPACE_IMAGE" >/dev/null
if [ -n "${DEOS_FORMAL_SCHEDULED_WORKERS:-}" ]; then
  nerdctl load -i /artifacts/runner.tar
  nerdctl image inspect "$DEOS_CLOUD_AGENT_IMAGE" >/dev/null
  for worker_id in $(seq "$DEOS_FORMAL_SCHEDULED_WORKERS"); do
    (
      until /artifacts/cloud-agent-worker healthcheck >/dev/null 2>&1; do sleep 1; done
      exec /artifacts/cloud-agent-worker
    ) &
    worker_pid=$!
    worker_pids="$worker_pids $worker_pid"
    printf '%s\n' "$worker_pid" >"$run_dir/scheduled-worker-$worker_id.pid"
  done
fi

# Restart the node-agent independently so containerd and its data stay in place.
while kill -0 "$containerd_pid" 2>/dev/null; do
  /artifacts/node-agent &
  node_pid=$!
  printf '%s\n' "$node_pid" >"$run_dir/node-agent.pid"
  wait "$node_pid" || true
  node_pid=''
  sleep 1
done
exit 1
