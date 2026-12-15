"""Check a release workspace against the candidate control plane and embedded node-agent."""

from contextlib import ExitStack
import json
from pathlib import Path
import re
import secrets
import subprocess
import time
from uuid import UUID


DIND = "docker:29-dind@sha256:fbbc96e0af32cdc190aff92ba97a1281a115351a723afe21af78879cc55126b0"


def workspace_error(view, sensitive):
    detail = str(view.get("lastError") or "")
    for value in sensitive:
        if value:
            detail = detail.replace(value, "[redacted]")
    detail = re.sub(r"\x1b\[[0-?]*[ -/]*[@-~]", "", detail)
    return " ".join("".join(char if char.isprintable() else " " for char in detail).split())[:480]


def check_workspace_lifecycle(api, nerdctl, sensitive=()):
    workspace = json.loads(api("POST", "/workspaces"))
    path = "/workspaces/" + str(UUID(workspace["id"]))

    def transition(action, expected):
        current = json.loads(api("POST", path + "/" + action))
        deadline = time.monotonic() + 45
        while current.get("observedState") != expected:
            if current.get("observedState") == "error" or time.monotonic() >= deadline:
                detail = workspace_error(current, sensitive)
                raise ValueError(f"Workspace {action} did not reach {expected}: {current.get('observedState')}. {detail}")
            time.sleep(.5)
            current = json.loads(api("GET", path))
        return current

    started = transition("start", "ready")
    keys = ("id", "workloadId", "volumeId")
    identity = tuple(str(UUID(started[key])) for key in keys)
    if identity[0] != workspace["id"]:
        raise ValueError("Workspace identity changed on first start.")
    runtime = "deos-" + identity[1]
    file = "candidate-" + secrets.token_hex(8) + ".txt"
    marker = secrets.token_hex(32)
    nerdctl("exec", runtime, "sh", "-ec", 'printf %s "$1" > "$2"', "write", marker, "/workspace/" + file)
    stopped = transition("stop", "stopped")
    if runtime in nerdctl("ps", "--format", "{{.Names}}").splitlines():
        raise ValueError("Workspace reported stopped while its container remained running.")
    if api("GET", path + "/content?path=" + file) != marker:
        raise ValueError("Stopped workspace volume did not contain the in-container write.")
    restarted = transition("start", "ready")
    for view in (stopped, restarted):
        if tuple(view.get(key) for key in keys) != identity:
            raise ValueError("Workspace, workload or volume identity changed across stop/start.")
    if nerdctl("exec", runtime, "cat", "/workspace/" + file) != marker:
        raise ValueError("Restarted workspace did not mount the original volume contents.")
    transition("stop", "stopped")
    return identity


def rehearse_workspace(docker, compose, scratch, project, env, workspace_id, containerd_archive):
    node = project + "-node"
    tag = project + ":workspace"
    env["NODE_AGENT_TOKEN"] = secrets.token_hex(32)
    with ExitStack() as cleanup:
        # Export the immutable, SHA-checked image under a tag private to this
        # rehearsal. The nested containerd has no other workspace images.
        docker("tag", workspace_id, tag)
        cleanup.callback(docker, "image", "rm", tag)
        archive = scratch / "workspace.tar"
        docker("image", "save", "--platform", "linux/amd64", "--output", str(archive), tag)
        control = compose("ps", "--quiet", "control-plane", capture=True).strip()
        runtime = scratch / "runtime"
        docker("cp", control + ":/usr/local/lib/deos/workspace-runtime", str(runtime))
        # Run only a private containerd on this node. No host sockets, binds,
        # published ports or runtime state from previous jobs are involved.
        docker("create", "--pull", "never", "--name", node, "--network", project + "_backend",
               "--privileged", "--cgroupns=private", "--env", "NODE_AGENT_TOKEN",
               "--env", "NODE_ID=" + node, "--env", "NODE_RUNTIME_BACKEND=nerdctl",
               "--env", "NODE_CGROUP_MODE=off", "--env", "NODE_CONTAINER_BIN=/runtime/nerdctl",
               "--env", "NODE_VOLUME_ROOT=/var/lib/deos/workspaces",
               "--env", "NODE_AGENT_STATE_DIR=/var/lib/deos/state",
               "--entrypoint", "/usr/local/bin/dind", DIND, "sh", "/start-node.sh")
        cleanup.callback(docker, "rm", "--force", "--volumes", node)
        docker("cp", str(runtime), node + ":/runtime")
        docker("cp", str(archive), node + ":/workspace.tar")
        docker("cp", str(containerd_archive.resolve()), node + ":/containerd.tar.gz")
        docker("cp", str(Path(__file__).with_name("rehearse-workspace-node.sh")), node + ":/start-node.sh")
        docker("start", node)
        # Wait inside the node; errors show which runtime component failed.
        try:
            docker("exec", node, "sh", "-ec",
                   'for i in $(seq 1 90); do [ ! -f /run/node-ready ] || exit 0; sleep 1; done; exit 1')
        except subprocess.SubprocessError:
            docker("logs", "--tail", "60", node)
            raise
        env.update(NODE_AGENT_URL="http://" + node + ":8083", WORKSPACE_NODE_ID=node, WORKSPACE_IMAGE=tag)
        compose("up", "-d", "--no-deps", "--no-build", "--pull", "never", "--wait", "control-plane")
        env["BOOTSTRAP_PASSWORD"] = secrets.token_hex(24)
        email = "workspace-owner@example.test"
        compose("run", "--rm", "--no-deps", "-T", "--env", "BOOTSTRAP_PASSWORD", "migrate",
                "bootstrap", "--org-name", "Workspace rehearsal", "--org-slug", "workspace-rehearsal", "--email", email)

        def request(method, route, token=None, payload=None):
            # Pass credentials through stdin rather than the CLI or its exception text.
            config = []
            if token:
                config.append("header = " + json.dumps("Authorization: Bearer " + token))
            if payload:
                config.extend(['header = "Content-Type: application/json"',
                               "data-binary = " + json.dumps(json.dumps(payload))])
            return compose("exec", "-T", "control-plane", "curl", "--silent", "--show-error", "--fail",
                           "--noproxy", "*", "--max-time", "60", "--request", method, "--config", "-",
                           "http://web" + route, stdin="\n".join(config) + "\n", capture=True)

        ready = compose("exec", "-T", "control-plane", "curl", "-fsS", "--max-time", "5",
                        env["NODE_AGENT_URL"] + "/readyz", capture=True)
        if json.loads(ready).get("backend") != "nerdctl":
            raise ValueError("Candidate node-agent did not report the nerdctl backend.")
        login = json.loads(request("POST", "/v1/auth/login", payload={"email": email, "password": env["BOOTSTRAP_PASSWORD"]}))
        base = "/v1/orgs/" + str(UUID(login["user"]["orgId"]))
        workspace, workload, volume = check_workspace_lifecycle(
            lambda method, route: request(method, base + route, token=login["token"]),
            lambda *args: docker("exec", node, "/runtime/nerdctl", *args, capture=True),
            [login["token"], *(value for key, value in env.items() if key.endswith(("_TOKEN", "_SECRET", "_PASSWORD")))],
        )
        print(f"Real nerdctl workspace passed: workspace={workspace} workload={workload} volume={volume}.")
