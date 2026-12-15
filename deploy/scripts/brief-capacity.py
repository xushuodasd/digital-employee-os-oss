#!/usr/bin/env python3
"""Measure concurrently completed brief containers on one runner."""

import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from math import ceil
import json
import os
import subprocess
from threading import Barrier
from time import monotonic, sleep
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen
from uuid import uuid4


@dataclass
class Run:
    duration: float
    stages: list[str]
    start: float | None = None
    end: float | None = None
    error: str | None = None


def run_brief(args, token, ready):
    ready.wait()
    began = monotonic()
    run = Run(0, [])
    request = Request(
        args.url.rstrip("/") + "/internal/v1/daily-briefs/run",
        data=json.dumps({"runId": str(uuid4()), "topic": args.topic}).encode(),
        headers={"X-Deos-Brief-Token": token, "Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urlopen(request, timeout=args.timeout) as response:
            for line in response:
                event = json.loads(line)
                stage = event["stage"]
                run.stages.append(stage)
                if stage == "fetching" and run.start is None:
                    run.start = monotonic()
                if stage in ("done", "failed"):
                    run.end = monotonic()
                    if stage == "failed":
                        run.error = "worker_failed"
                    elif not (event.get("title") and args.source_marker in event.get("markdown", "")):
                        run.error = "missing_result_or_source"
        if not run.error and run.stages != ["fetching", "composing", "done"]:
            run.error = "missing_or_invalid_progress"
    except HTTPError as exc:
        run.error = f"http_{exc.code}"
    except (TimeoutError, URLError, OSError, ValueError, KeyError) as exc:
        run.error = type(exc).__name__
    run.duration = monotonic() - began
    return run


def read_cgroup(node, cgroup_path):
    if not node:
        return {}
    output = subprocess.check_output(
        [
            "docker", "exec", node, "sh", "-ec",
            'for key in cpu.max memory.max memory.swap.max memory.current memory.peak '
            'memory.events cpu.stat; do printf "%s=" "$key"; '
            'tr "\\n" ";" < "$1/$key"; printf "\\n"; done',
            "--", cgroup_path,
        ],
        text=True,
        timeout=15,
    )
    return dict(line.partition("=")[::2] for line in output.splitlines())


def stats(snapshot, key):
    return {
        name: int(value)
        for name, value in (entry.split() for entry in snapshot.get(key, "").split(";") if entry)
    }


def diff(before, after, key, counter):
    first = stats(before, key)
    last = stats(after, key)
    return last.get(counter, 0) - first.get(counter, 0)


def peak_overlap(runs):
    edges = []
    for run in runs:
        if run.start is not None and run.end is not None:
            edges.extend(((run.start, 1), (run.end, -1)))
    peak = current = 0
    for _, change in sorted(edges):
        current += change
        peak = max(peak, current)
    return peak


def measure(args, token, width):
    all_runs = []
    overlaps = []
    before = read_cgroup(args.node_container, args.cgroup_path)
    with ThreadPoolExecutor(max_workers=width) as pool:
        for index in range(args.rounds):
            if index:
                sleep(args.pause)
            ready = Barrier(width)
            futures = [pool.submit(run_brief, args, token, ready) for _ in range(width)]
            runs = [future.result() for future in futures]
            all_runs.extend(runs)
            overlaps.append(peak_overlap(runs))
    after = read_cgroup(args.node_container, args.cgroup_path)
    durations = sorted(run.duration for run in all_runs)
    failures = Counter(run.error for run in all_runs if run.error)
    p95 = durations[ceil(len(durations) * 0.95) - 1]
    killed = diff(before, after, "memory.events", "oom_kill")
    return {
        "requestedConcurrency": width,
        "minimumObservedOverlap": min(overlaps),
        "runs": len(all_runs),
        "successes": len(all_runs) - sum(failures.values()),
        "failures": dict(failures),
        "p95Seconds": round(p95, 3),
        "maxSeconds": round(max(durations), 3),
        "aggregatePeakToDateMiB": round(int(after["memory.peak"].rstrip(";")) / 2**20, 1)
        if after else None,
        "oomKills": killed if after else None,
        "cpuThrottlePeriods": diff(before, after, "cpu.stat", "nr_throttled") if after else None,
        "passed": not failures and killed == 0 and p95 <= args.max_p95 and min(overlaps) == width,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url", required=True)
    parser.add_argument("--topic", default="每日简报")
    parser.add_argument("--source-marker", default="https://")
    parser.add_argument("--levels", type=int, nargs="+", default=[1, 4, 6, 8, 10, 12])
    parser.add_argument("--rounds", type=int, default=3)
    parser.add_argument("--timeout", type=float, default=45)
    parser.add_argument("--max-p95", type=float, default=20)
    parser.add_argument("--pause", type=float, default=0.5)
    parser.add_argument("--node-container", help="Outer Docker container with cgroup v2 limits")
    parser.add_argument("--cgroup-path", default="/sys/fs/cgroup")
    args = parser.parse_args()
    if min(args.levels) < 1 or args.rounds < 1:
        parser.error("levels and rounds must be positive")
    token = os.environ.get("DEOS_BRIEF_RUNNER_TOKEN")
    if not token:
        parser.error("set DEOS_BRIEF_RUNNER_TOKEN")
    initial = read_cgroup(args.node_container, args.cgroup_path)
    if initial:
        cpu, period = (int(value) for value in initial["cpu.max"].rstrip(";").split())
        limits = {
            "cpuCores": cpu / period,
            "memoryBytes": int(initial["memory.max"].rstrip(";")),
            "swapBytes": int(initial["memory.swap.max"].rstrip(";")),
        }
        print(json.dumps({"cgroupLimits": limits}), flush=True)
    rows = []
    for width in args.levels:
        result = measure(args, token, width)
        rows.append(result)
        print(json.dumps(result, ensure_ascii=False), flush=True)
    passed = [row["requestedConcurrency"] for row in rows if row["passed"]]
    print(json.dumps({"highestPassingLevel": max(passed, default=0)}), flush=True)
    return 0 if passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
