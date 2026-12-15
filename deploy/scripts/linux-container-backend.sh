#!/usr/bin/env bash
# M5.4 acceptance: node-agent manages OCI containers through the nerdctl backend.
#
# Starts node-agent with NODE_RUNTIME_BACKEND=nerdctl, launches N agentd
# containers, then validates cold start, RSS, crash restart, OOM isolation and
# node-agent restart recovery (containers recreated from persisted desired state).
#
# Prerequisites: Linux + nerdctl + containerd, images built, node-agent binary.
#   AGENTD_IMAGE=deos/agentd:m53 OOM_IMAGE=deos/alloc:m53 \
#   NODE_AGENT_BIN=/tmp/deos-m53/node-agent bash deploy/scripts/linux-container-backend.sh
set -euo pipefail

NODE_AGENT_BIN="${NODE_AGENT_BIN:-./node-agent}"
AGENTD_IMAGE="${AGENTD_IMAGE:-deos/agentd:m53}"
OOM_IMAGE="${OOM_IMAGE:-deos/alloc:m53}"
WORKLOADS="${WORKLOADS:-40}"
BASE_PORT="${BASE_PORT:-19600}"
API_PORT="${API_PORT:-18085}"
TOKEN="${TOKEN:-m54-internal-token}"
COLD_START_GOAL_MS="${COLD_START_GOAL_MS:-800}"
RSS_GOAL_BYTES="${RSS_GOAL_BYTES:-41943040}"
REPORT_FILE="${REPORT_FILE:-/tmp/deos-m54-container-backend-report.json}"
RUN_DIR="${RUN_DIR:-/tmp/deos-m54-backend}"
STATE_DIR="${RUN_DIR}/state"
LOG="${RUN_DIR}/node-agent.log"
BASE="http://127.0.0.1:${API_PORT}"
AGENT_PID=""
TMP_TSV="${RUN_DIR}/workloads.tsv"
TRACKED_IDS=""

log() { printf '\n[%s] %s\n' "$(date +%H:%M:%S)" "$*"; }
fail() { printf '\nFAIL: %s\n' "$*" >&2; exit 1; }

api() { curl -sS --max-time 15 -H "X-Deos-Internal-Token: ${TOKEN}" "$@"; }
jget() { python3 -c "import sys,json; d=json.load(sys.stdin); print(eval(sys.argv[1], {'d': d}))" "$1"; }

stop_agent() {
  if [ -n "${AGENT_PID}" ] && kill -0 "${AGENT_PID}" 2>/dev/null; then
    kill -TERM "${AGENT_PID}" 2>/dev/null || true
    for _ in $(seq 1 900); do
      kill -0 "${AGENT_PID}" 2>/dev/null || break
      sleep 0.1
    done
    kill -KILL "${AGENT_PID}" 2>/dev/null || true
    wait "${AGENT_PID}" 2>/dev/null || true
  fi
  AGENT_PID=""
}

cleanup() {
  stop_agent
  if [ -n "${TRACKED_IDS}" ]; then
    for id in ${TRACKED_IDS}; do
      nerdctl rm -f "deos-${id}" >/dev/null 2>&1 || true
    done
  fi
  rm -rf "${RUN_DIR}"
}
trap cleanup EXIT

command -v nerdctl >/dev/null || fail "nerdctl is required"
command -v curl >/dev/null || fail "curl is required"
command -v python3 >/dev/null || fail "python3 is required"
[ -x "${NODE_AGENT_BIN}" ] || fail "NODE_AGENT_BIN not executable: ${NODE_AGENT_BIN}"
nerdctl inspect "${AGENTD_IMAGE}" >/dev/null 2>&1 || fail "missing image ${AGENTD_IMAGE}"
nerdctl inspect "${OOM_IMAGE}" >/dev/null 2>&1 || fail "missing image ${OOM_IMAGE}"
AVAILABLE_KB=$(awk '/MemAvailable/ {print $2}' /proc/meminfo)
REQUIRED_KB=$(( WORKLOADS * 25 * 1024 + 300 * 1024 ))
[ "${AVAILABLE_KB}" -ge "${REQUIRED_KB}" ] || fail "not enough memory: ${AVAILABLE_KB}KB < ${REQUIRED_KB}KB"

rm -rf "${RUN_DIR}"
mkdir -p "${STATE_DIR}"

start_agent() {
  env INTERNAL_API_TOKEN="${TOKEN}" \
    NODE_AGENT_HTTP_ADDR="127.0.0.1:${API_PORT}" \
    NODE_AGENT_STATE_DIR="${STATE_DIR}" \
    NODE_RUNTIME_BACKEND=nerdctl \
    NODE_CONTAINER_BIN=nerdctl \
    NODE_CONTAINER_POLL_INTERVAL=300ms \
    NODE_CPU_MILLIS=4000 \
    NODE_MEMORY_MB=8192 \
    NODE_MAX_WORKLOADS="${WORKLOADS}" \
    NODE_DEFAULT_MEMORY_LIMIT_MB=40 \
    NODE_HEALTH_INTERVAL=500ms \
    NODE_MEMORY_SAMPLE_INTERVAL=1s \
    NODE_STARTUP_TIMEOUT=10s \
    NODE_STOP_TIMEOUT=3s \
    NODE_RESTART_BACKOFF=100ms \
    NODE_ID=m54-node \
    "${NODE_AGENT_BIN}" >>"${LOG}" 2>&1 &
  AGENT_PID=$!
  for _ in $(seq 1 900); do
    if curl -sf --max-time 2 "${BASE}/healthz" >/dev/null 2>&1; then return 0; fi
    sleep 0.1
  done
  tail -40 "${LOG}" >&2 || true
  fail "node-agent did not become healthy"
}

create_agentd() {
  local index="$1" port="$2"
  local dir="${RUN_DIR}/w${index}"
  mkdir -p "${dir}/cache"
  cat >"${dir}/agentd.json" <<JSON
{
  "tenantId": "org-${index}",
  "employeeSet": "default",
  "httpAddr": "127.0.0.1:${port}",
  "cacheDir": "/tmp/cache",
  "tenantToken": {"value": "tenant-token", "expiresAt": "2027-01-01T00:00:00Z"},
  "employees": [{"id": "bid-analyst", "name": "分析师", "skills": ["bid-summary"]}],
  "skills": [{"id": "bid-summary", "name": "摘要", "prompt": "prompt"}]
}
JSON
  chmod 644 "${dir}/agentd.json"
  curl -sS --max-time 30 -X POST "${BASE}/v1/workloads" \
    -H "X-Deos-Internal-Token: ${TOKEN}" -H 'content-type: application/json' \
    -d "{\"orgId\":\"org-${index}\",\"appId\":\"copilot\",\"command\":[\"-config\",\"/etc/deos/agentd.json\"],\"memoryLimitMb\":40,\"cpuQuotaMillis\":100,\"restartPolicy\":\"on-failure\",\"maxRestarts\":2,\"healthCheck\":{\"type\":\"http\",\"url\":\"http://127.0.0.1:${port}/readyz\",\"intervalSeconds\":1,\"timeoutSeconds\":1,\"failureThreshold\":3},\"container\":{\"image\":\"${AGENTD_IMAGE}\",\"network\":\"host\",\"readOnlyRootfs\":true,\"tmpfs\":[\"/tmp:rw,size=8m,mode=1777\"],\"mounts\":[{\"source\":\"${dir}/agentd.json\",\"target\":\"/etc/deos/agentd.json\",\"readOnly\":true}]}}"
}

log "starting node-agent (backend=nerdctl, workloads=${WORKLOADS})"
start_agent
NODE_INFO=$(api "${BASE}/v1/node")
BACKEND=$(printf '%s' "${NODE_INFO}" | jget "d['backend']")
[ "${BACKEND}" = "nerdctl" ] || fail "node-agent backend=${BACKEND}, want nerdctl"
log "node ready: backend=${BACKEND}"

log "creating ${WORKLOADS} agentd containers"
: >"${TMP_TSV}"
CREATE_START=$(date +%s%3N)
for i in $(seq 1 "${WORKLOADS}"); do
  if [ $((i % 5)) -eq 0 ]; then
    AVAILABLE_NOW=$(awk '/MemAvailable/ {print $2}' /proc/meminfo)
    [ "${AVAILABLE_NOW}" -ge 409600 ] || fail "available memory below 400MB at workload ${i}"
  fi
  body=$(create_agentd "${i}" "$((BASE_PORT + i))")
  id=$(printf '%s' "${body}" | jget "d['spec']['id']" 2>/dev/null) || { printf '%s\n' "${body}" >&2; fail "create ${i}"; }
  pid=$(printf '%s' "${body}" | jget "d.get('pid', 0)" 2>/dev/null) || pid=0
  TRACKED_IDS="${TRACKED_IDS} ${id}"
  printf 'org-%s\t%s\t%s\n' "${i}" "${id}" "${pid}" >>"${TMP_TSV}"
done
CREATE_MS=$(( $(date +%s%3N) - CREATE_START ))
log "create requests accepted in ${CREATE_MS}ms; waiting for readiness"

DEADLINE=$(( $(date +%s) + 120 ))
while :; do
  list=$(api "${BASE}/v1/workloads")
  ready=$(printf '%s' "${list}" | jget "sum(1 for item in d['items'] if item['ready'] and item['status']=='running')")
  total=$(printf '%s' "${list}" | jget "len(d['items'])")
  if [ "${ready}" = "${WORKLOADS}" ] && [ "${total}" = "${WORKLOADS}" ]; then break; fi
  if [ "$(date +%s)" -ge "${DEADLINE}" ]; then
    printf '%s' "${list}" | python3 -c 'import sys,json; d=json.load(sys.stdin); [print(i["spec"]["id"], i["status"], i["ready"], i.get("lastError")) for i in d["items"] if not (i["ready"] and i["status"]=="running")]' >&2 || true
    fail "only ${ready}/${WORKLOADS} containers ready"
  fi
  sleep 0.2
done
log "all ${WORKLOADS} containers ready"

printf '%s' "${list}" >"${RUN_DIR}/ready-list.json"
python3 - "${RUN_DIR}/ready-list.json" >"${RUN_DIR}/metrics.tsv" <<'PY'
import json, sys
data = json.load(open(sys.argv[1]))
for item in sorted(data["items"], key=lambda entry: int(entry["spec"]["orgId"].split("-")[1])):
    print("%s\t%.3f\t%d" % (item["spec"]["orgId"], item["coldStartMs"], item["rssBytes"]))
PY
read -r P50 P95 MAX_COLD MAX_RSS AVG_RSS < <(python3 - "${RUN_DIR}/metrics.tsv" <<'PY'
import math, sys
rows = [line.split("\t") for line in open(sys.argv[1]) if line.strip()]
colds = sorted(float(row[1]) for row in rows)
rss = [int(row[2]) for row in rows]
def pct(values, ratio):
    return values[max(0, min(len(values) - 1, math.ceil(ratio * len(values)) - 1))]
print("%.3f %.3f %.3f %d %d" % (pct(colds, 0.5), pct(colds, 0.95), colds[-1], max(rss), int(sum(rss) / len(rss))))
PY
)
log "container cold start p50=${P50}ms p95=${P95}ms max=${MAX_COLD}ms"
log "container rss max=${MAX_RSS} avg=${AVG_RSS} bytes"

python3 - "${P95}" "${COLD_START_GOAL_MS}" <<'PY' || fail "cold start p95 ${P95}ms exceeds ${COLD_START_GOAL_MS}ms"
import sys
sys.exit(0 if float(sys.argv[1]) <= float(sys.argv[2]) else 1)
PY
[ "${MAX_RSS}" -le "${RSS_GOAL_BYTES}" ] || fail "container rss ${MAX_RSS} exceeds ${RSS_GOAL_BYTES}"
READY_COUNT="${WORKLOADS}"

log "freeing one slot and testing container crash restart"
FREE_ID=$(awk -F'\t' '$1=="org-2" {print $2}' "${TMP_TSV}")
api -X POST "${BASE}/v1/workloads/${FREE_ID}/stop?orgId=org-2" >/dev/null
api -X DELETE "${BASE}/v1/workloads/${FREE_ID}?orgId=org-2" >/dev/null

CRASH_BODY=$(curl -sS --max-time 30 -X POST "${BASE}/v1/workloads" \
  -H "X-Deos-Internal-Token: ${TOKEN}" -H 'content-type: application/json' \
  -d "{\"orgId\":\"org-crash\",\"appId\":\"probe\",\"command\":[\"-exit-after\",\"500ms\",\"-exit-code\",\"1\"],\"memoryLimitMb\":16,\"cpuQuotaMillis\":100,\"restartPolicy\":\"on-failure\",\"maxRestarts\":2,\"container\":{\"image\":\"${OOM_IMAGE}\",\"network\":\"none\",\"readOnlyRootfs\":true}}")
CRASH_ID=$(printf '%s' "${CRASH_BODY}" | jget "d['spec']['id']" 2>/dev/null) || { printf '%s\n' "${CRASH_BODY}" >&2; fail "create crash probe"; }
CRASH_PID=$(printf '%s' "${CRASH_BODY}" | jget "d.get('pid', 0)" 2>/dev/null) || CRASH_PID=0
TRACKED_IDS="${TRACKED_IDS} ${CRASH_ID}"
CRASH_RESTARTS=0
DEADLINE=$(( $(date +%s) + 30 ))
while :; do
  body=$(api "${BASE}/v1/workloads/${CRASH_ID}?orgId=org-crash")
  restarts=$(printf '%s' "${body}" | jget "d['restarts']")
  status=$(printf '%s' "${body}" | jget "d['status']")
  pid=$(printf '%s' "${body}" | jget "d.get('pid', 0)")
  [ "${restarts}" -gt "${CRASH_RESTARTS}" ] && CRASH_RESTARTS="${restarts}"
  if [ "${restarts}" -ge 1 ] && [ "${status}" = "running" ] && [ "${pid}" != "${CRASH_PID}" ]; then break; fi
  [ "$(date +%s)" -ge "${DEADLINE}" ] && { printf '%s\n' "${body}" >&2; fail "crash probe did not restart"; }
  sleep 0.1
done
[ "${CRASH_RESTARTS}" -ge 1 ] || fail "container crash did not restart"
log "container crash restarted ${CRASH_RESTARTS} time(s) with a new container"
api -X POST "${BASE}/v1/workloads/${CRASH_ID}/stop?orgId=org-crash" >/dev/null
api -X DELETE "${BASE}/v1/workloads/${CRASH_ID}?orgId=org-crash" >/dev/null

log "testing container OOM isolation"
OOM_BODY=$(curl -sS --max-time 30 -X POST "${BASE}/v1/workloads" \
  -H "X-Deos-Internal-Token: ${TOKEN}" -H 'content-type: application/json' \
  -d "{\"orgId\":\"org-oom\",\"appId\":\"probe\",\"command\":[\"-mb\",\"64\",\"-sleep\",\"30s\"],\"memoryLimitMb\":8,\"cpuQuotaMillis\":100,\"restartPolicy\":\"never\",\"container\":{\"image\":\"${OOM_IMAGE}\",\"network\":\"none\",\"readOnlyRootfs\":true}}")
OOM_ID=$(printf '%s' "${OOM_BODY}" | jget "d['spec']['id']" 2>/dev/null) || { printf '%s\n' "${OOM_BODY}" >&2; fail "create oom probe"; }
TRACKED_IDS="${TRACKED_IDS} ${OOM_ID}"
DEADLINE=$(( $(date +%s) + 30 ))
while :; do
  status=$(api "${BASE}/v1/workloads/${OOM_ID}?orgId=org-oom" | jget "d['status']")
  [ "${status}" = "oom" ] && break
  [ "$(date +%s)" -ge "${DEADLINE}" ] && fail "oom probe status=${status}"
  sleep 0.1
done
PEERS=$(api "${BASE}/v1/workloads" | jget "sum(1 for item in d['items'] if item['status']=='running' and item['spec']['orgId'].startswith('org-') and item['spec']['orgId'][4:].isdigit())")
[ "${PEERS}" = "$((WORKLOADS - 1))" ] || fail "oom affected peers: ${PEERS} running agentd"
OOM_ISOLATED=true
log "oom isolated; ${PEERS} agentd containers running"

RUNNING_BEFORE=$(api "${BASE}/v1/workloads" | jget "sum(1 for item in d['items'] if item['status']=='running')")
log "restarting node-agent; expecting ${RUNNING_BEFORE} containers to recover"
stop_agent
RECOVERY_START=$(date +%s%3N)
start_agent
DEADLINE=$(( $(date +%s) + 180 ))
while :; do
  list=$(api "${BASE}/v1/workloads")
  recovered=$(printf '%s' "${list}" | jget "sum(1 for item in d['items'] if item['recovered'] and item['status']=='running' and item['ready'])")
  if [ "${recovered}" = "${RUNNING_BEFORE}" ]; then break; fi
  if [ "$(date +%s)" -ge "${DEADLINE}" ]; then
    printf '%s' "${list}" | python3 -c 'import sys,json; d=json.load(sys.stdin); [print(i["spec"]["orgId"], i["status"], i["ready"], i["desired"], i["recovered"]) for i in d["items"]]' >&2 || true
    fail "only ${recovered}/${RUNNING_BEFORE} containers recovered"
  fi
  sleep 0.2
done
RECOVERY_MS=$(( $(date +%s%3N) - RECOVERY_START ))
BACKEND_AFTER=$(api "${BASE}/v1/node" | jget "d['backend']")
log "recovered ${recovered} containers in ${RECOVERY_MS}ms (backend=${BACKEND_AFTER})"

{
  printf 'workloads=%s\n' "${WORKLOADS}"
  printf 'ready_count=%s\n' "${READY_COUNT}"
  printf 'cold_p50_ms=%s\n' "${P50}"
  printf 'cold_p95_ms=%s\n' "${P95}"
  printf 'cold_max_ms=%s\n' "${MAX_COLD}"
  printf 'rss_max_bytes=%s\n' "${MAX_RSS}"
  printf 'rss_avg_bytes=%s\n' "${AVG_RSS}"
  printf 'crash_restarts=%s\n' "${CRASH_RESTARTS}"
  printf 'oom_isolated=%s\n' "${OOM_ISOLATED}"
  printf 'recovered=%s\n' "${recovered}"
  printf 'recovery_ms=%s\n' "${RECOVERY_MS}"
  printf 'backend=%s\n' "${BACKEND_AFTER}"
  printf 'cold_goal_ms=%s\n' "${COLD_START_GOAL_MS}"
  printf 'rss_goal_bytes=%s\n' "${RSS_GOAL_BYTES}"
} >"${RUN_DIR}/report.env"

python3 - "${RUN_DIR}/report.env" "${REPORT_FILE}" <<'PY'
import json, sys
values = {}
for line in open(sys.argv[1]):
    key, value = line.strip().split("=", 1)
    if value in ("true", "false"):
        values[key] = value == "true"
    else:
        try:
            values[key] = int(value)
        except ValueError:
            try:
                values[key] = float(value)
            except ValueError:
                values[key] = value
passed = (
    values["backend"] == "nerdctl"
    and values["ready_count"] == values["workloads"]
    and values["cold_p95_ms"] <= values["cold_goal_ms"]
    and values["rss_max_bytes"] <= values["rss_goal_bytes"]
    and values["crash_restarts"] >= 1
    and values["oom_isolated"]
    and values["recovered"] > 0
)
report = {
    "backend": "node-agent+nerdctl",
    "workloads": values["workloads"],
    "readyCount": values["ready_count"],
    "coldStartMs": {"p50": values["cold_p50_ms"], "p95": values["cold_p95_ms"], "max": values["cold_max_ms"]},
    "rssBytes": {"max": values["rss_max_bytes"], "avg": values["rss_avg_bytes"]},
    "crashRestarts": values["crash_restarts"],
    "oomIsolated": values["oom_isolated"],
    "recovered": values["recovered"],
    "recoveryMs": values["recovery_ms"],
    "pass": passed,
}
with open(sys.argv[2], "w") as handle:
    json.dump(report, handle, indent=2)
    handle.write("\n")
print(json.dumps(report, indent=2))
if not passed:
    sys.exit(1)
PY

log "node-agent container backend acceptance PASS; report=${REPORT_FILE}"
