#!/bin/sh
set -eu

mkdir -p /etc/nerdctl /etc/cni/net.d /opt/cni/bin
chmod +x /runtime/nerdctl /runtime/node-agent /runtime/cni/*
cp /runtime/cni/* /opt/cni/bin/
# Keep the daemon and shim on the same API version, as in the formal Linux
# workspace rehearsal. The pinned DinD image supplies runc.
echo '2d20037947cbb0def12b8ac0c572b212284c1832bf3c921df1e58975515d1d08  /containerd.tar.gz' | sha256sum -c -
tar -xzf /containerd.tar.gz -C /usr/local bin/containerd bin/containerd-shim-runc-v2 bin/ctr
cat >/etc/nerdctl/nerdctl.toml <<'TOML'
address = "/run/containerd/containerd.sock"
namespace = "deos-rehearsal"
snapshotter = "native"
TOML
# nerdctl uses the transfer service when loading an image. Register the same
# unpack platform and snapshotter the nested node uses when creating workloads.
cat >/run/deos-containerd.toml <<'TOML'
version = 3
[[plugins."io.containerd.transfer.v1.local".unpack_config]]
platform = "linux/amd64"
snapshotter = "native"
TOML
containerd --config /run/deos-containerd.toml &
containerd_pid=$!
for i in $(seq 1 45); do
    kill -0 "$containerd_pid"
    if ctr version >/dev/null 2>&1; then break; fi
    sleep 1
done
/runtime/nerdctl load --platform linux/amd64 -i /workspace.tar
/runtime/node-agent &
agent=$!
for i in $(seq 1 15); do
    kill -0 "$agent"
    if wget -qO /dev/null http://127.0.0.1:8083/readyz; then
        touch /run/node-ready
        wait "$agent"
        exit
    fi
    sleep 1
done
exit 1
