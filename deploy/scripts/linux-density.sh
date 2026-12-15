#!/usr/bin/env bash
# M5.3 Linux 4C8G density acceptance for the native process backend.
#
# Runs on a Linux node with cgroup v2. It starts node-agent with cgroup enforce,
# launches N agentd workloads, then validates cold start, per-workload RSS,
# crash restart, cgroup OOM isolation and node-agent restart recovery.
#
# Usage (as root or a user allowed to create cgroups):
#   sudo NODE_AGENT_BIN=/tmp/deos-m53/node-agent \
#        AGENTD_BIN=/tmp/deos-m53/agentd \
#        ALLOC_BIN=/tmp/deos-m53/alloc \
#        bash deploy/scripts/linux-density.sh
set -euo pipefail

NODE_AGENT_BIN="${NODE_AGENT_BIN:-./node-agent}"
AGENTD_BIN="${AGENTD_BIN:-./agentd}"
ALLOC_BIN="${ALLOC_BIN:-}"
WORKLOADS="${WORKLOADS:-40}"
BASE_PORT="${BASE_PORT:-19000}"
API_PORT="${API_PORT:-18083}"
TOKEN="${TOKEN:-density-internal-token}"
NODE_CPU_MILLIS="${NODE_CPU_MILLIS:-4000}"
NODE_MEMORY_MB="${NODE_MEMORY_MB:-8192}"
WORKLOAD_CPU_MILLIS="${WORKLOAD_CPU_MILLIS:-100}"
WORKLOAD_MEMORY_MB="${WORKLOAD_MEMORY_MB:-40}"
CGROUP_MODE="${CGROUP_MODE:-enforce}"
CGROUP_ROOT="${CGROUP_ROOT:-/sys/fs/cgroup}"
COLD_START_GOAL_MS="${COLD_START_GOAL_MS:-800}"
RSS_GOAL_BYTES="${RSS_GOAL_BYTES:-41943040}"
REPORT_FILE="${REPORT_FILE:-/tmp/deos-m53-density-report.json}"
RUN_DIR="${RUN_DIR:-/tmp/deos-m53-density}"
BASE="http://127.0.0.1:${API_PORT}"
STATE_DIR="${RUN_DIR}/state"
LOG="${RUN_DIR}/node-agent.log"
AGENT_PID=""
TMP_TSV="${RUN_DIR}/workloads.tsv"

log() { printf '\n[%s] %s\n' "$(date +%H:%M:%S)" "$*"; }
fail() { printf '\nFAIL: %s\n' "$*" >&2; exit 1; }

api() {
  curl -sS --max-time 10 -H "X-Deos-Internal-Token: ${TOKEN}" "$@"
}

jget() {
  python3 -c "import sys,json; d=json.load(sys.stdin); print(eval(sys.argv[1], {'d': d}))" "$1"
}

cleanup() {
  if [ -n "${AGENT_PID}" ] && kill -0 "${AGENT_PID}" 2>/dev/null; then
    kill -TERM "${AGENT_PID}" 2>/dev/null || true
    for _ in $(seq 1 100); do
      kill -0 "${AGENT_PID}" 2>/dev/null || break
      sleep 0.05
    done
    kill -KILL "${AGENT_PID}" 2>/dev/null || true
    wait "${AGENT_PID}" 2>/dev/null || true
  fi
  rm -rf "${RUN_DIR}"
  rmdir "${CGROUP_ROOT}/deos-workloads" 2>/dev/null || true
}
trap cleanup EXIT

command -v curl >/dev/null || fail "curl is required"
command -v python3 >/dev/null || fail "python3 is required"
[ -x "${NODE_AGENT_BIN}" ] || fail "NODE_AGENT_BIN not executable: ${NODE_AGENT_BIN}"
[ -x "${AGENTD_BIN}" ] || fail "AGENTD_BIN not executable: ${AGENTD_BIN}"
if [ "${CGROUP_MODE}" = "enforce" ]; then
  [ "$(id -u)" = "0" ] || fail "cgroup enforce mode requires root (run with sudo)"
  [ -f "${CGROUP_ROOT}/cgroup.controllers" ] || fail "cgroup v2 not mounted at ${CGROUP_ROOT}"
fi

rm -rf "${RUN_DIR}"
mkdir -p "${STATE_DIR}"
log "starting node-agent (workloads=${WORKLOADS}, cgroup=${CGROUP_MODE}, base_port=${BASE_PORT})"
env INTERNAL_API_TOKEN="${TOKEN}" \
  NODE_AGENT_HTTP_ADDR="127.0.0.1:${API_PORT}" \
  NODE_AGENT_STATE_DIR="${STATE_DIR}" \
  NODE_RUNTIME_BACKEND=exec \
  NODE_ALLOW_HOST_EXEC=true \
  NODE_CPU_MILLIS="${NODE_CPU_MILLIS}" \
  NODE_MEMORY_MB="${NODE_MEMORY_MB}" \
  NODE_MAX_WORKLOADS="${WORKLOADS}" \
  NODE_DEFAULT_MEMORY_LIMIT_MB="${WORKLOAD_MEMORY_MB}" \
  NODE_CGROUP_MODE="${CGROUP_MODE}" \
  NODE_CGROUP_ROOT="${CGROUP_ROOT}" \
  NODE_WORKLOAD_CPU_MILLIS="${WORKLOAD_CPU_MILLIS}" \
  NODE_HEALTH_INTERVAL=200ms \
  NODE_MEMORY_SAMPLE_INTERVAL=500ms \
  NODE_STARTUP_TIMEOUT=5s \
  NODE_STOP_TIMEOUT=2s \
  NODE_RESTART_BACKOFF=100ms \
  NODE_ID=density-node \
  "${NODE_AGENT_BIN}" >>"${LOG}" 2>&1 &
AGENT_PID=$!

wait_agent_health() {
  for _ in $(seq 1 200); do
    if curl -sf --max-time 2 "${BASE}/healthz" >/dev/null 2>&1; then return 0; fi
    sleep 0.05
  done
  tail -40 "${LOG}" >&2 || true
  fail "node-agent did not become healthy"
}
wait_agent_health

NODE_INFO=$(api "${BASE}/v1/node")
CGROUP_ACTIVE=$(printf '%s' "${NODE_INFO}" | jget "d['cgroupActive']")
log "node ready: cgroupActive=${CGROUP_ACTIVE}"
if [ "${CGROUP_MODE}" = "enforce" ] && [ "${CGROUP_ACTIVE}" != "True" ]; then
  fail "cgroup enforce requested but node-agent reports inactive"
fi

create_agentd() {
  local index="$1" port="$2" policy="$3" restarts="$4"
  local dir="${RUN_DIR}/w${index}"
  mkdir -p "${dir}/cache"
  cat >"${dir}/agentd.json" <<JSON
{
  "tenantId": "org-${index}",
  "employeeSet": "default",
  "httpAddr": "127.0.0.1:${port}",
  "cacheDir": "${dir}/cache",
  "tenantToken": {"value": "tenant-token", "expiresAt": "2027-01-01T00:00:00Z"},
  "employees": [{"id": "bid-analyst", "name": "分析师", "skills": ["bid-summary"]}],
  "skills": [{"id": "bid-summary", "name": "摘要", "prompt": "prompt"}]
}
JSON
  curl -sS --max-time 20 -X POST "${BASE}/v1/workloads" \
    -H "X-Deos-Internal-Token: ${TOKEN}" -H 'content-type: application/json' \
    -d "{\"orgId\":\"org-${index}\",\"appId\":\"copilot\",\"command\":[\"${AGENTD_BIN}\",\"-config\",\"${dir}/agentd.json\"],\"memoryLimitMb\":${WORKLOAD_MEMORY_MB},\"cpuQuotaMillis\":${WORKLOAD_CPU_MILLIS},\"restartPolicy\":\"${policy}\",\"maxRestarts\":${restarts},\"healthCheck\":{\"type\":\"http\",\"url\":\"http://127.0.0.1:${port}/readyz\",\"intervalSeconds\":1,\"timeoutSeconds\":1,\"failureThreshold\":3}}"
}

log "creating ${WORKLOADS} agentd workloads"
: >"${TMP_TSV}"
CREATE_START=$(date +%s%3N)
for i in $(seq 1 "${WORKLOADS}"); do
  body=$(create_agentd "${i}" "$((BASE_PORT + i))" on-failure 2)
  id=$(printf '%s' "${body}" | jget "d['spec']['id']" 2>/dev/null) || { printf '%s\n' "${body}" >&2; fail "create workload ${i}"; }
  pid=$(printf '%s' "${body}" | jget "d['pid']" 2>/dev/null) || fail "create workload ${i} without pid"
  printf 'org-%s\t%s\t%s\n' "${i}" "${id}" "${pid}" >>"${TMP_TSV}"
done
CREATE_MS=$(( $(date +%s%3N) - CREATE_START ))
log "all create requests accepted in ${CREATE_MS}ms; waiting for readiness"

READY_DEADLINE=$(( $(date +%s) + 60 ))
while :; do
  list=$(api "${BASE}/v1/workloads")
  ready=$(printf '%s' "${list}" | jget "sum(1 for item in d['items'] if item['ready'] and item['status']=='running')")
  total=$(printf '%s' "${list}" | jget "len(d['items'])")
  if [ "${ready}" = "${WORKLOADS}" ] && [ "${total}" = "${WORKLOADS}" ]; then break; fi
  if [ "$(date +%s)" -ge "${READY_DEADLINE}" ]; then
    printf '%s' "${list}" | python3 -c 'import sys,json; d=json.load(sys.stdin); [print(i["spec"]["id"], i["status"], i["ready"], i.get("lastError")) for i in d["items"] if not (i["ready"] and i["status"]=="running")]' >&2 || true
    fail "only ${ready}/${WORKLOADS} workloads became ready"
  fi
  sleep 0.1
done
log "all ${WORKLOADS} workloads ready"

printf '%s' "${list}" >"${RUN_DIR}/ready-list.json"
python3 - "${RUN_DIR}/ready-list.json" >"${RUN_DIR}/metrics.tsv" <<'PY'
import json, sys
data = json.load(open(sys.argv[1]))
for item in sorted(data["items"], key=lambda entry: int(entry["spec"]["orgId"].split("-")[1])):
    print("%s\t%s\t%.3f\t%d\t%s" % (
        item["spec"]["orgId"], item["spec"]["id"], item["coldStartMs"], item["rssBytes"], item["pid"]))
PY

read -r P50 P95 MAX_COLD MAX_RSS AVG_RSS < <(python3 - "${RUN_DIR}/metrics.tsv" <<'PY'
import sys
rows = [line.split("\t") for line in open(sys.argv[1]) if line.strip()]
colds = sorted(float(row[2]) for row in rows)
rss = [int(row[3]) for row in rows]
def pct(values, ratio):
    index = max(0, min(len(values) - 1, int(__import__("math").ceil(ratio * len(values))) - 1))
    return values[index]
print("%.3f %.3f %.3f %d %d" % (
    pct(colds, 0.50), pct(colds, 0.95), colds[-1], max(rss), int(sum(rss) / len(rss))))
PY
)
log "cold start p50=${P50}ms p95=${P95}ms max=${MAX_COLD}ms"
log "workload rss max=${MAX_RSS} avg=${AVG_RSS} bytes"

if ! python3 - "${P95}" "${COLD_START_GOAL_MS}" <<'PY'
import sys
sys.exit(0 if float(sys.argv[1]) <= float(sys.argv[2]) else 1)
PY
then
  fail "cold start p95 ${P95}ms exceeds ${COLD_START_GOAL_MS}ms"
fi
if [ "${MAX_RSS}" -gt "${RSS_GOAL_BYTES}" ]; then
  fail "workload rss ${MAX_RSS} exceeds ${RSS_GOAL_BYTES}"
fi

READY_COUNT="${WORKLOADS}"

log "crash-restart test: killing workload 1"
CRASH_ID=$(awk -F'\t' '$1=="org-1" {print $2}' "${TMP_TSV}")
CRASH_PID=$(awk -F'\t' '$1=="org-1" {print $3}' "${TMP_TSV}")
CRASH_START=$(date +%s%3N)
kill -9 "${CRASH_PID}"
for _ in $(seq 1 200); do
  body=$(api "${BASE}/v1/workloads/${CRASH_ID}?orgId=org-1")
  status=$(printf '%s' "${body}" | jget "d['status']")
  ready=$(printf '%s' "${body}" | jget "d['ready']")
  pid=$(printf '%s' "${body}" | jget "d.get('pid', 0)")
  if [ "${status}" = "running" ] && [ "${ready}" = "True" ] && [ "${pid}" != "${CRASH_PID}" ]; then break; fi
  sleep 0.05
done
CRASH_RESTART_MS=$(( $(date +%s%3N) - CRASH_START ))
[ "${status}" = "running" ] && [ "${ready}" = "True" ] || { printf '%s\n' "${body}" >&2; fail "crashed workload did not restart"; }
log "workload restarted in ${CRASH_RESTART_MS}ms with pid ${pid}"

RUNNING_AFTER_CRASH=$(api "${BASE}/v1/workloads" | jget "sum(1 for item in d['items'] if item['status']=='running')")
[ "${RUNNING_AFTER_CRASH}" = "${WORKLOADS}" ] || fail "expected ${WORKLOADS} running after restart, got ${RUNNING_AFTER_CRASH}"

OOM_TESTED="false"
OOM_ISOLATED="false"
if [ -n "${ALLOC_BIN}" ] && [ -x "${ALLOC_BIN}" ]; then
  log "cgroup OOM test: freeing one slot and starting a 64MB allocator with a 16MB limit"
  FREE_ID=$(awk -F'\t' '$1=="org-2" {print $2}' "${TMP_TSV}")
  api -X POST "${BASE}/v1/workloads/${FREE_ID}/stop?orgId=org-2" >/dev/null
  api -X DELETE "${BASE}/v1/workloads/${FREE_ID}?orgId=org-2" >/dev/null
  oom_body=$(curl -sS --max-time 20 -X POST "${BASE}/v1/workloads" \
    -H "X-Deos-Internal-Token: ${TOKEN}" -H 'content-type: application/json' \
    -d "{\"orgId\":\"org-oom\",\"appId\":\"probe\",\"command\":[\"${ALLOC_BIN}\",\"-mb\",\"64\",\"-sleep\",\"30s\"],\"memoryLimitMb\":16,\"cpuQuotaMillis\":${WORKLOAD_CPU_MILLIS},\"restartPolicy\":\"never\"}")
  OOM_ID=$(printf '%s' "${oom_body}" | jget "d['spec']['id']" 2>/dev/null) || { printf '%s\n' "${oom_body}" >&2; fail "create oom workload"; }
  for _ in $(seq 1 300); do
    oom_status=$(api "${BASE}/v1/workloads/${OOM_ID}?orgId=org-oom" | jget "d['status']")
    if [ "${oom_status}" = "oom" ]; then break; fi
    sleep 0.05
  done
  [ "${oom_status}" = "oom" ] || fail "oom workload status=${oom_status}"
  OOM_TESTED="true"
  oom_running=$(api "${BASE}/v1/workloads" | jget "sum(1 for item in d['items'] if item['status']=='running')")
  if [ "${oom_running}" = "$((WORKLOADS - 1))" ]; then OOM_ISOLATED="true"; fi
  [ "${OOM_ISOLATED}" = "true" ] || fail "oom affected peers: running=${oom_running}"
  log "oom isolated; ${oom_running} peers still running"
else
  log "ALLOC_BIN not set; skipping cgroup OOM test"
fi

RUNNING_BEFORE_RESTART=$(api "${BASE}/v1/workloads" | jget "sum(1 for item in d['items'] if item['status']=='running')")
log "node-agent restart recovery: expecting ${RUNNING_BEFORE_RESTART} running workloads to recover"
kill -TERM "${AGENT_PID}"
for _ in $(seq 1 200); do kill -0 "${AGENT_PID}" 2>/dev/null || break; sleep 0.05; done
wait "${AGENT_PID}" 2>/dev/null || true
AGENT_PID=""
RECOVERY_START=$(date +%s%3N)
env INTERNAL_API_TOKEN="${TOKEN}" \
  NODE_AGENT_HTTP_ADDR="127.0.0.1:${API_PORT}" \
  NODE_AGENT_STATE_DIR="${STATE_DIR}" \
  NODE_RUNTIME_BACKEND=exec \
  NODE_ALLOW_HOST_EXEC=true \
  NODE_CPU_MILLIS="${NODE_CPU_MILLIS}" \
  NODE_MEMORY_MB="${NODE_MEMORY_MB}" \
  NODE_MAX_WORKLOADS="${WORKLOADS}" \
  NODE_DEFAULT_MEMORY_LIMIT_MB="${WORKLOAD_MEMORY_MB}" \
  NODE_CGROUP_MODE="${CGROUP_MODE}" \
  NODE_CGROUP_ROOT="${CGROUP_ROOT}" \
  NODE_WORKLOAD_CPU_MILLIS="${WORKLOAD_CPU_MILLIS}" \
  NODE_HEALTH_INTERVAL=200ms \
  NODE_MEMORY_SAMPLE_INTERVAL=500ms \
  NODE_STARTUP_TIMEOUT=5s \
  NODE_STOP_TIMEOUT=2s \
  NODE_RESTART_BACKOFF=100ms \
  NODE_ID=density-node \
  "${NODE_AGENT_BIN}" >>"${LOG}" 2>&1 &
AGENT_PID=$!
wait_agent_health
RECOVERY_DEADLINE=$(( $(date +%s) + 60 ))
while :; do
  list=$(api "${BASE}/v1/workloads")
  recovered=$(printf '%s' "${list}" | jget "sum(1 for item in d['items'] if item['recovered'] and item['status']=='running' and item['ready'])")
  if [ "${recovered}" = "${RUNNING_BEFORE_RESTART}" ]; then break; fi
  if [ "$(date +%s)" -ge "${RECOVERY_DEADLINE}" ]; then
    printf '%s' "${list}" | python3 -c 'import sys,json; d=json.load(sys.stdin); [print(i["spec"]["id"], i["status"], i["ready"], i["desired"], i["recovered"]) for i in d["items"]]' >&2 || true
    fail "only ${recovered}/${RUNNING_BEFORE_RESTART} workloads recovered"
  fi
  sleep 0.1
done
RECOVERY_MS=$(( $(date +%s%3N) - RECOVERY_START ))
CGROUP_ACTIVE_AFTER=$(api "${BASE}/v1/node" | jget "d['cgroupActive']")
log "recovered ${recovered} workloads in ${RECOVERY_MS}ms (cgroupActive=${CGROUP_ACTIVE_AFTER})"

mkdir -p "$(dirname "${REPORT_FILE}")"
{
  printf 'workloads=%s\n' "${WORKLOADS}"
  printf 'ready_count=%s\n' "${READY_COUNT}"
  printf 'cold_p50_ms=%s\n' "${P50}"
  printf 'cold_p95_ms=%s\n' "${P95}"
  printf 'cold_max_ms=%s\n' "${MAX_COLD}"
  printf 'rss_max_bytes=%s\n' "${MAX_RSS}"
  printf 'rss_avg_bytes=%s\n' "${AVG_RSS}"
  printf 'crash_restart_ms=%s\n' "${CRASH_RESTART_MS}"
  printf 'oom_tested=%s\n' "${OOM_TESTED}"
  printf 'oom_isolated=%s\n' "${OOM_ISOLATED}"
  printf 'recovered=%s\n' "${recovered}"
  printf 'recovery_ms=%s\n' "${RECOVERY_MS}"
  printf 'cgroup_active=%s\n' "${CGROUP_ACTIVE_AFTER}"
  printf 'cold_goal_ms=%s\n' "${COLD_START_GOAL_MS}"
  printf 'rss_goal_bytes=%s\n' "${RSS_GOAL_BYTES}"
} >"${RUN_DIR}/report.env"

python3 - "${RUN_DIR}/report.env" "${REPORT_FILE}" <<'PY'
import json, sys

values = {}
for line in open(sys.argv[1]):
    key, value = line.strip().split("=", 1)
    if value.lower() in ("true", "false"):
        values[key] = value.lower() == "true"
    else:
        try:
            values[key] = int(value) if "." not in value else float(value)
        except ValueError:
            values[key] = value

passed = (
    values["ready_count"] == values["workloads"]
    and values["cold_p95_ms"] <= values["cold_goal_ms"]
    and values["rss_max_bytes"] <= values["rss_goal_bytes"]
    and values["oom_isolated"]
    and values["recovered"] > 0
    and values["cgroup_active"]
)
report = {
    "backend": "exec+cgroup-v2",
    "workloads": values["workloads"],
    "readyCount": values["ready_count"],
    "coldStartMs": {
        "p50": values["cold_p50_ms"],
        "p95": values["cold_p95_ms"],
        "max": values["cold_max_ms"],
    },
    "rssBytes": {"max": values["rss_max_bytes"], "avg": values["rss_avg_bytes"]},
    "crashRestartMs": values["crash_restart_ms"],
    "oomTested": values["oom_tested"],
    "oomIsolated": values["oom_isolated"],
    "recovered": values["recovered"],
    "recoveryMs": values["recovery_ms"],
    "cgroupActive": values["cgroup_active"],
    "pass": passed,
}
with open(sys.argv[2], "w") as handle:
    json.dump(report, handle, indent=2)
    handle.write("\n")
print(json.dumps(report, indent=2))
if not passed:
    sys.exit(1)
PY

log "density acceptance PASS; report written to ${REPORT_FILE}"
