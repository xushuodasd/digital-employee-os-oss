#!/usr/bin/env bash
# M5.3 container-level density acceptance for agentd on a Linux node.
#
# Runs N OCI containers with nerdctl, hard memory/CPU/pids limits and host
# networking. Measures cold start and per-container RSS (agentd self-report),
# then checks OOM isolation and crash/restart. Node restart recovery is covered
# by deploy/scripts/linux-density.sh for the node-agent desired-state layer.
#
# Prerequisites: Linux, nerdctl working (rootless or root), image built, python3.
#   AGENTD_IMAGE=deos/agentd:m53 bash deploy/scripts/linux-container-density.sh
set -euo pipefail

AGENTD_IMAGE="${AGENTD_IMAGE:-deos/agentd:m53}"
OOM_IMAGE="${OOM_IMAGE:-deos/alloc:m53}"
WORKLOADS="${WORKLOADS:-40}"
BASE_PORT="${BASE_PORT:-19200}"
MEMORY_MB="${MEMORY_MB:-40}"
CPU_QUOTA="${CPU_QUOTA:-0.1}"
PIDS_LIMIT="${PIDS_LIMIT:-128}"
COLD_START_GOAL_MS="${COLD_START_GOAL_MS:-800}"
RSS_GOAL_BYTES="${RSS_GOAL_BYTES:-41943040}"
REPORT_FILE="${REPORT_FILE:-/tmp/deos-m53-container-report.json}"
RUN_DIR="${RUN_DIR:-/tmp/deos-container-density}"
TMP_TSV="${RUN_DIR}/containers.tsv"
CLEAN_CONTAINERS=""

log() { printf '\n[%s] %s\n' "$(date +%H:%M:%S)" "$*"; }
fail() { printf '\nFAIL: %s\n' "$*" >&2; exit 1; }

jget() {
  python3 -c "import sys,json; d=json.load(sys.stdin); print(eval(sys.argv[1], {'d': d}))" "$1"
}

cleanup() {
  if [ -n "${CLEAN_CONTAINERS}" ]; then
    # shellcheck disable=SC2086
    nerdctl rm -f ${CLEAN_CONTAINERS} >/dev/null 2>&1 || true
  fi
  rm -rf "${RUN_DIR}"
}
trap cleanup EXIT

command -v nerdctl >/dev/null || fail "nerdctl is required"
command -v curl >/dev/null || fail "curl is required"
command -v python3 >/dev/null || fail "python3 is required"
nerdctl inspect "${AGENTD_IMAGE}" >/dev/null 2>&1 || fail "image not found: ${AGENTD_IMAGE}"
nerdctl inspect "${OOM_IMAGE}" >/dev/null 2>&1 || fail "OOM probe image not found: ${OOM_IMAGE} (build deploy/images/alloc-probe.Dockerfile)"
AVAILABLE_KB=$(awk '/MemAvailable/ {print $2}' /proc/meminfo)
REQUIRED_KB=$(( WORKLOADS * 25 * 1024 + 300 * 1024 ))
if [ "${AVAILABLE_KB}" -lt "${REQUIRED_KB}" ]; then
  fail "not enough memory: available ${AVAILABLE_KB}KB, need ~${REQUIRED_KB}KB for ${WORKLOADS} containers; stop co-tenant workloads or use a dedicated node"
fi

rm -rf "${RUN_DIR}"
mkdir -p "${RUN_DIR}"
log "starting ${WORKLOADS} agentd containers (image=${AGENTD_IMAGE}, memory=${MEMORY_MB}m, cpu=${CPU_QUOTA}, ports ${BASE_PORT}-$((BASE_PORT + WORKLOADS)))"

: >"${TMP_TSV}"
for i in $(seq 1 "${WORKLOADS}"); do
  AVAILABLE_NOW_KB=$(awk '/MemAvailable/ {print $2}' /proc/meminfo)
  if [ "${AVAILABLE_NOW_KB}" -lt 409600 ]; then
    fail "available memory dropped below 400MB while starting container ${i}; aborting to protect co-tenants"
  fi
  name="deos-density-${i}"
  port=$((BASE_PORT + i))
  CLEAN_CONTAINERS="${CLEAN_CONTAINERS} ${name}"
  dir="${RUN_DIR}/w${i}"
  mkdir -p "${dir}"
  cat >"${dir}/agentd.json" <<JSON
{
  "tenantId": "org-${i}",
  "employeeSet": "default",
  "httpAddr": "127.0.0.1:${port}",
  "cacheDir": "/tmp/cache",
  "tenantToken": {"value": "tenant-token", "expiresAt": "2027-01-01T00:00:00Z"},
  "employees": [{"id": "bid-analyst", "name": "分析师", "skills": ["bid-summary"]}],
  "skills": [{"id": "bid-summary", "name": "摘要", "prompt": "prompt"}]
}
JSON
  chmod 644 "${dir}/agentd.json"
  start_ms=$(date +%s%3N)
  nerdctl rm -f "${name}" >/dev/null 2>&1 || true
  if ! nerdctl run -d --name "${name}" \
    --memory "${MEMORY_MB}m" --memory-swap "${MEMORY_MB}m" --cpus "${CPU_QUOTA}" \
    --pids-limit "${PIDS_LIMIT}" --network host --read-only --tmpfs /tmp:rw,size=8m,mode=1777 \
    -v "${dir}/agentd.json:/etc/deos/agentd.json:ro" \
    "${AGENTD_IMAGE}" >/dev/null; then
    nerdctl logs "${name}" 2>&1 | tail -20 >&2 || true
    fail "failed to start container ${name}"
  fi
  ( for _ in $(seq 1 400); do
      if curl -sf --max-time 1 "http://127.0.0.1:${port}/readyz" >/dev/null 2>&1; then
        printf '%s\n' "$(( $(date +%s%3N) - start_ms ))"
        exit 0
      fi
      sleep 0.05
    done
    exit 1
  ) >"${dir}/cold-ms" &
  printf '%s\t%s\t%s\t%s\t%s\n' "${name}" "${port}" "${start_ms}" "$!" "${dir}" >>"${TMP_TSV}"
done

log "collecting readiness and RSS"
COLD_MISSING=0
while IFS=$'\t' read -r name port start_ms worker dir; do
  wait "${worker}" 2>/dev/null || true
  if [ ! -s "${dir}/cold-ms" ]; then
    nerdctl logs "${name}" 2>&1 | tail -20 >&2 || true
    COLD_MISSING=$((COLD_MISSING + 1))
    continue
  fi
  cold=$(cat "${dir}/cold-ms")
  info=$(curl -sS --max-time 5 "http://127.0.0.1:${port}/v1/info") || { COLD_MISSING=$((COLD_MISSING + 1)); continue; }
  rss=$(printf '%s' "${info}" | jget "d['rssBytes']") || { COLD_MISSING=$((COLD_MISSING + 1)); continue; }
  printf '%s\t%s\t%s\n' "${name}" "${cold}" "${rss}" >"${dir}/metrics.tsv"
done <"${TMP_TSV}"
[ "${COLD_MISSING}" = "0" ] || fail "${COLD_MISSING} containers did not become ready"

cat "${RUN_DIR}"/w*/metrics.tsv >"${RUN_DIR}/metrics.tsv"
read -r P50 P95 MAX_COLD MAX_RSS AVG_RSS < <(python3 - "${RUN_DIR}/metrics.tsv" <<'PY'
import math, sys
rows = [line.rstrip("\n").split("\t") for line in open(sys.argv[1]) if line.strip()]
colds = sorted(float(row[1]) for row in rows)
rss = [int(row[2]) for row in rows]
def pct(values, ratio):
    return values[max(0, min(len(values) - 1, math.ceil(ratio * len(values)) - 1))]
print("%.3f %.3f %.3f %d %d" % (pct(colds, 0.5), pct(colds, 0.95), colds[-1], max(rss), int(sum(rss) / len(rss))))
PY
)
log "cold start p50=${P50}ms p95=${P95}ms max=${MAX_COLD}ms"
log "container rss max=${MAX_RSS} avg=${AVG_RSS} bytes"

if ! python3 - "${P95}" "${COLD_START_GOAL_MS}" <<'PY'
import sys
sys.exit(0 if float(sys.argv[1]) <= float(sys.argv[2]) else 1)
PY
then
  fail "cold start p95 ${P95}ms exceeds ${COLD_START_GOAL_MS}ms"
fi
[ "${MAX_RSS}" -le "${RSS_GOAL_BYTES}" ] || fail "container rss ${MAX_RSS} exceeds ${RSS_GOAL_BYTES}"

log "oom probe: 64MB allocator with an 8MB limit should be OOM-killed without affecting peers"
OOM_NAME="deos-density-oom"
CLEAN_CONTAINERS="${CLEAN_CONTAINERS} ${OOM_NAME}"
nerdctl rm -f "${OOM_NAME}" >/dev/null 2>&1 || true
nerdctl run -d --name "${OOM_NAME}" --memory 8m --memory-swap 8m --cpus "${CPU_QUOTA}" \
  --pids-limit 64 --network none "${OOM_IMAGE}" -mb 64 -sleep 30s >/dev/null || true
OOM_EXIT=""
for _ in $(seq 1 200); do
  OOM_EXIT=$(nerdctl inspect "${OOM_NAME}" --format '{{.State.ExitCode}}' 2>/dev/null || true)
  if [ "${OOM_EXIT}" != "0" ] && [ -n "${OOM_EXIT}" ]; then break; fi
  sleep 0.05
done
[ "${OOM_EXIT}" = "137" ] || { nerdctl logs "${OOM_NAME}" 2>&1 | tail -10 >&2 || true; fail "oom probe exit=${OOM_EXIT}, want 137"; }
PEERS_OK=0
for port in $(seq $((BASE_PORT + 1)) $((BASE_PORT + WORKLOADS))); do
  if curl -sf --max-time 2 "http://127.0.0.1:${port}/readyz" >/dev/null 2>&1; then PEERS_OK=$((PEERS_OK + 1)); fi
done
[ "${PEERS_OK}" = "${WORKLOADS}" ] || fail "oom affected peers: only ${PEERS_OK}/${WORKLOADS} ready"
log "oom isolated; ${PEERS_OK} peers ready"

log "crash/restart probe: killing and restarting container 1"
CRASH_NAME="deos-density-1"
CRASH_PORT=$((BASE_PORT + 1))
RESTART_START=$(date +%s%3N)
nerdctl kill "${CRASH_NAME}" >/dev/null
nerdctl start "${CRASH_NAME}" >/dev/null
for _ in $(seq 1 400); do
  if curl -sf --max-time 1 "http://127.0.0.1:${CRASH_PORT}/readyz" >/dev/null 2>&1; then break; fi
  sleep 0.05
done
RESTART_MS=$(( $(date +%s%3N) - RESTART_START ))
curl -sf --max-time 2 "http://127.0.0.1:${CRASH_PORT}/readyz" >/dev/null || fail "restarted container not ready"
log "container restarted and ready in ${RESTART_MS}ms"

{
  printf 'workloads=%s\n' "${WORKLOADS}"
  printf 'cold_p50_ms=%s\n' "${P50}"
  printf 'cold_p95_ms=%s\n' "${P95}"
  printf 'cold_max_ms=%s\n' "${MAX_COLD}"
  printf 'rss_max_bytes=%s\n' "${MAX_RSS}"
  printf 'rss_avg_bytes=%s\n' "${AVG_RSS}"
  printf 'oom_isolated=true\n'
  printf 'oom_tested=true\n'
  printf 'crash_restart_ms=%s\n' "${RESTART_MS}"
  printf 'cold_goal_ms=%s\n' "${COLD_START_GOAL_MS}"
  printf 'rss_goal_bytes=%s\n' "${RSS_GOAL_BYTES}"
} >"${RUN_DIR}/report.env"

python3 - "${RUN_DIR}/report.env" "${REPORT_FILE}" "${AGENTD_IMAGE}" <<'PY'
import json, sys
values = {}
for line in open(sys.argv[1]):
    key, value = line.strip().split("=", 1)
    if value.lower() in ("true", "false"):
        values[key] = value.lower() == "true"
    else:
        values[key] = float(value) if "." in value else int(value)
passed = (
    values["cold_p95_ms"] <= values["cold_goal_ms"]
    and values["rss_max_bytes"] <= values["rss_goal_bytes"]
    and values["oom_isolated"]
    and values["crash_restart_ms"] > 0
)
report = {
    "backend": "oci-container+nerdctl",
    "image": sys.argv[3],
    "workloads": values["workloads"],
    "coldStartMs": {"p50": values["cold_p50_ms"], "p95": values["cold_p95_ms"], "max": values["cold_max_ms"]},
    "rssBytes": {"max": values["rss_max_bytes"], "avg": values["rss_avg_bytes"]},
    "oomIsolated": values["oom_isolated"],
    "oomTested": values["oom_tested"],
    "crashRestartMs": values["crash_restart_ms"],
    "pass": passed,
}
with open(sys.argv[2], "w") as handle:
    json.dump(report, handle, indent=2)
    handle.write("\n")
print(json.dumps(report, indent=2))
if not passed:
    sys.exit(1)
PY

log "container density PASS; report written to ${REPORT_FILE}"
