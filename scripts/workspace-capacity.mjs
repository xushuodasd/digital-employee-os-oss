#!/usr/bin/env node
// Local capacity measurement for the Linux workspace runtime.
//
// Drives the control plane and node-agent of one local instance through the
// 1/2/4/8 concurrency ladder and records cold start, cgroup memory, CPU, swap,
// OOM counters, disk/inode use, terminal round-trip latency and a mixed
// terminal + upload + agent-task scenario.
//
// Usage:
//   node scripts/workspace-capacity.mjs \
//     --api http://127.0.0.1:17381 \
//     --node http://127.0.0.1:17383 \
//     --instance ws-capacity-1 \
//     --levels 1,2,4,8 --rounds 3 \
//     --out "%LOCALAPPDATA%/DeosFormalRuntime/ws-capacity-1/capacity"
//
// The node internal token is optional. Without it the node /v1/metrics and
// /v1/node samples are skipped and cgroup values are read from the node
// container over docker exec.
//
// This is a local fixture driver, not a production benchmark. The owner
// password and the generated capacity users are local test data only.

import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { promisify } from 'node:util';
import WebSocket from 'ws';

const execFileAsync = promisify(execFile);

const ORG_DEFAULT = '00000000-0000-0000-0000-000000000001';
const OWNER_EMAIL_DEFAULT = 'demo@deos.local';
const OWNER_PASSWORD_DEFAULT = 'demo1234';
const CAPACITY_PASSWORD_DEFAULT = 'capacity-local-1234';

function parseArgs(argv) {
  const opts = {
    api: process.env.DEOS_CAPACITY_API || 'http://127.0.0.1:17381',
    node: process.env.DEOS_CAPACITY_NODE || 'http://127.0.0.1:17383',
    nodeToken: process.env.DEOS_NODE_TOKEN || '',
    instance: process.env.DEOS_CAPACITY_INSTANCE || 'ws-capacity-1',
    levels: process.env.DEOS_CAPACITY_LEVELS || '1,2,4,8',
    rounds: Number(process.env.DEOS_CAPACITY_ROUNDS || 3),
    out: process.env.DEOS_CAPACITY_OUT || '',
    orgId: process.env.DEOS_CAPACITY_ORG || ORG_DEFAULT,
    ownerEmail: process.env.DEOS_CAPACITY_EMAIL || OWNER_EMAIL_DEFAULT,
    ownerPassword: process.env.DEOS_CAPACITY_PASSWORD || OWNER_PASSWORD_DEFAULT,
    capacityPassword: process.env.DEOS_CAPACITY_USER_PASSWORD || CAPACITY_PASSWORD_DEFAULT,
    userPrefix: process.env.DEOS_CAPACITY_USER_PREFIX || 'capacity-',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      i += 1;
      if (i >= argv.length) throw new Error(`missing value for ${arg}`);
      return argv[i];
    };
    switch (arg) {
      case '--api':
        opts.api = next();
        break;
      case '--node':
        opts.node = next();
        break;
      case '--node-token':
        opts.nodeToken = next();
        break;
      case '--instance':
        opts.instance = next();
        break;
      case '--levels':
        opts.levels = next();
        break;
      case '--rounds':
        opts.rounds = Number(next());
        break;
      case '--out':
        opts.out = next();
        break;
      case '--org':
        opts.orgId = next();
        break;
      case '--email':
        opts.ownerEmail = next();
        break;
      case '--password':
        opts.ownerPassword = next();
        break;
      case '--user-password':
        opts.capacityPassword = next();
        break;
      case '--user-prefix':
        opts.userPrefix = next();
        break;
      case '-h':
      case '--help':
        console.log('see the header of scripts/workspace-capacity.mjs');
        process.exit(0);
        break;
      default:
        throw new Error(`unknown argument: ${arg}`);
    }
  }
  opts.levels = opts.levels
    .split(',')
    .map((v) => Number(v.trim()))
    .filter((v) => Number.isInteger(v) && v > 0);
  if (!opts.levels.length) throw new Error('levels must contain positive integers');
  if (!Number.isInteger(opts.rounds) || opts.rounds < 1)
    throw new Error('rounds must be a positive integer');
  if (!opts.out) {
    const root = process.env.LOCALAPPDATA || process.env.HOME || '.';
    opts.out = path.join(root, 'DeosFormalRuntime', opts.instance, 'capacity');
  }
  return opts;
}

const opts = parseArgs(process.argv.slice(2));
const API = opts.api.replace(/\/+$/, '');
const NODE = opts.node.replace(/\/+$/, '');
const NODE_CONTAINER = `deos-formal-node-${opts.instance}`;
const INSTANCE_CONTAINERS = ['web', 'api', 'node', 'db'].map(
  (kind) => `deos-formal-${kind}-${opts.instance}`,
);
const NERDCTL = '/opt/nerdctl/nerdctl';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function log(message) {
  const stamp = new Date().toISOString().slice(11, 19);
  console.log(`[${stamp}] ${message}`);
}

async function http(
  pathname,
  { method = 'GET', token, body, headers = {}, timeoutMs = 30000 } = {},
) {
  const requestHeaders = { ...headers };
  if (body !== undefined) requestHeaders['content-type'] = 'application/json';
  if (token) requestHeaders.authorization = `Bearer ${token}`;
  const response = await fetch(`${API}${pathname}`, {
    method,
    headers: requestHeaders,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  if (!response.ok) {
    const detail =
      typeof data === 'string' ? data.slice(0, 300) : JSON.stringify(data || {}).slice(0, 300);
    throw new Error(`${method} ${pathname} -> ${response.status} ${detail}`);
  }
  return data;
}

function docker(args, { input, timeout = 60000 } = {}) {
  return execFileSync('docker', args, {
    encoding: 'utf8',
    input,
    timeout,
    maxBuffer: 64 << 20,
    windowsHide: true,
  });
}

function nerdctl(args, options) {
  return docker(['exec', NODE_CONTAINER, NERDCTL, ...args], options);
}

async function nerdctlAsync(args, timeout = 15000) {
  const { stdout } = await execFileAsync('docker', ['exec', NODE_CONTAINER, NERDCTL, ...args], {
    encoding: 'utf8',
    timeout,
    maxBuffer: 64 << 20,
    windowsHide: true,
  });
  return stdout;
}

function parseBytes(value) {
  const match = String(value)
    .trim()
    .match(/^([\d.]+)\s*([KMGTP]?i?B)$/i);
  if (!match) return null;
  const number = Number(match[1]);
  const unit = match[2].toLowerCase();
  const factors = {
    b: 1,
    kib: 1024,
    mib: 1024 ** 2,
    gib: 1024 ** 3,
    tib: 1024 ** 4,
    kb: 1000,
    mb: 1000 ** 2,
    gb: 1000 ** 3,
    tb: 1000 ** 4,
  };
  return Math.round(number * (factors[unit] || 1));
}

function percentile(samples, p) {
  const values = samples.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!values.length) return null;
  const rank = Math.ceil((p / 100) * values.length);
  return values[Math.min(values.length - 1, Math.max(0, rank - 1))];
}

function stats(samples) {
  const values = samples.filter((v) => Number.isFinite(v));
  if (!values.length) return { count: 0, p50: null, p95: null, max: null, mean: null };
  const sum = values.reduce((acc, v) => acc + v, 0);
  return {
    count: values.length,
    p50: percentile(values, 50),
    p95: percentile(values, 95),
    max: Math.max(...values),
    mean: Math.round((sum / values.length) * 10) / 10,
  };
}

// ---- host and node facts -------------------------------------------------

function hostFacts() {
  const info = JSON.parse(docker(['info', '--format', '{{json .}}']));
  return {
    cpus: info.NCPU,
    memoryBytes: info.MemTotal,
    operatingSystem: info.OperatingSystem,
    kernel: info.KernelVersion,
    serverVersion: info.ServerVersion,
    defaultRuntime: info.DefaultRuntime,
  };
}

async function nodeFacts() {
  if (!opts.nodeToken) return { skipped: 'no DEOS_NODE_TOKEN / --node-token' };
  const headers = { 'X-Deos-Internal-Token': opts.nodeToken };
  const facts = await fetch(`${NODE}/v1/node`, { headers }).then((r) => r.json());
  const metrics = await fetch(`${NODE}/v1/metrics`, { headers }).then((r) => r.json());
  return { info: facts, metrics };
}

function instanceStats() {
  const names = INSTANCE_CONTAINERS.filter((name) => {
    try {
      docker(['inspect', '--format', '{{.State.Status}}', name]);
      return true;
    } catch {
      return false;
    }
  });
  if (!names.length) return [];
  const raw = docker(['stats', '--no-stream', '--format', '{{json .}}', ...names]);
  return raw
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const item = JSON.parse(line);
      const [used, limit] = String(item.MemUsage)
        .split('/')
        .map((part) => parseBytes(part));
      return {
        name: item.Name,
        cpuPercent: Number(String(item.CPUPerc).replace('%', '')) || 0,
        memoryBytes: used,
        memoryLimitBytes: limit,
        pids: Number(item.PIDs) || 0,
        netIO: item.NetIO,
        blockIO: item.BlockIO,
      };
    });
}

function nodeDisk() {
  try {
    const out = docker([
      'exec',
      NODE_CONTAINER,
      'sh',
      '-c',
      'df -P /var/lib/deos | tail -1; df -i /var/lib/deos | tail -1; du -sb /var/lib/deos/workspaces 2>/dev/null | cut -f1',
    ]);
    const lines = out.trim().split('\n');
    const bytes = lines[0].trim().split(/\s+/);
    const inodes = lines[1].trim().split(/\s+/);
    return {
      filesystem: bytes[0],
      diskTotalBytes: Number(bytes[1]) * 1024,
      diskUsedBytes: Number(bytes[2]) * 1024,
      diskAvailableBytes: Number(bytes[3]) * 1024,
      inodeTotal: Number(inodes[1]),
      inodeUsed: Number(inodes[2]),
      inodeAvailable: Number(inodes[3]),
      workspaceDirectoryBytes: Number(lines[2]) || 0,
    };
  } catch (error) {
    return { error: String(error.message || error) };
  }
}

function runningContainers() {
  try {
    return nerdctl(['ps', '--format', '{{.Names}}'])
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

function parseCgroupOutput(out) {
  const [memoryCurrent, memoryPeak, eventsBlock, cpuLine, throttleBlock, swapLine] =
    out.split('__SEP__');
  const events = {};
  for (const line of eventsBlock.trim().split('\n')) {
    const [key, value] = line.trim().split(/\s+/);
    if (key) events[key] = Number(value) || 0;
  }
  const cpuMatch = cpuLine.match(/usage_usec\s+(\d+)/);
  const throttledMatch = throttleBlock.match(/nr_throttled\s+(\d+)/);
  const throttledUsecMatch = throttleBlock.match(/throttled_usec\s+(\d+)/);
  return {
    memoryCurrentBytes: Number(memoryCurrent.trim()),
    memoryPeakBytes: Number(memoryPeak.trim()),
    oom: events.oom || 0,
    oomKill: events.oom_kill || 0,
    cpuUsageUsec: cpuMatch ? Number(cpuMatch[1]) : null,
    throttledPeriods: throttledMatch ? Number(throttledMatch[1]) : 0,
    throttledUsec: throttledUsecMatch ? Number(throttledUsecMatch[1]) : 0,
    swapBytes: Number(String(swapLine || '0').trim()) || 0,
  };
}

const cgroupScript = [
  'cat /sys/fs/cgroup/memory.current',
  'echo __SEP__',
  'cat /sys/fs/cgroup/memory.peak',
  'echo __SEP__',
  'cat /sys/fs/cgroup/memory.events',
  'echo __SEP__',
  'grep "^usage_usec" /sys/fs/cgroup/cpu.stat',
  'echo __SEP__',
  'grep -E "^(nr_throttled|throttled_usec) " /sys/fs/cgroup/cpu.stat | tr "\\n" " "',
  'echo __SEP__',
  'cat /sys/fs/cgroup/memory.swap.current 2>/dev/null || echo 0',
].join('; ');

async function workspaceContainerSampleAsync(containerName) {
  try {
    return parseCgroupOutput(
      await nerdctlAsync(['exec', containerName, 'sh', '-c', cgroupScript], 15000),
    );
  } catch (error) {
    return { error: String(error.message || error).split('\n')[0] };
  }
}

async function sampleOnce(workspaces) {
  return Promise.all(
    workspaces.map(async (workspace) => {
      const container = `deos-${workspace.workloadId || workspace.id}`;
      const sampledAt = Date.now();
      const sample = await workspaceContainerSampleAsync(container);
      return { workspaceId: workspace.id, container, sampledAt, ...sample };
    }),
  );
}

async function sampleWorkspaces(workspaces) {
  const first = await sampleOnce(workspaces);
  await sleep(2000);
  const second = await sampleOnce(workspaces);
  return first.map((item, index) => {
    const later = second[index];
    const elapsedMs = later.sampledAt - item.sampledAt;
    let cpuPercent = null;
    if (item.cpuUsageUsec != null && later.cpuUsageUsec != null && elapsedMs > 0) {
      cpuPercent =
        Math.round(((later.cpuUsageUsec - item.cpuUsageUsec) / (elapsedMs * 1000)) * 1000) / 10;
    }
    return {
      workspaceId: item.workspaceId,
      container: item.container,
      elapsedMs,
      memoryCurrentBytes: item.memoryCurrentBytes,
      memoryPeakBytes: later.memoryPeakBytes ?? item.memoryPeakBytes,
      oom: later.oom ?? item.oom,
      oomKill: later.oomKill ?? item.oomKill,
      throttledPeriods: Math.max(0, (later.throttledPeriods || 0) - (item.throttledPeriods || 0)),
      throttledUsec: Math.max(0, (later.throttledUsec || 0) - (item.throttledUsec || 0)),
      swapBytes: later.swapBytes ?? item.swapBytes,
      cpuPercent,
      error: item.error || later.error || null,
    };
  });
}

function aggregateSamples(samples) {
  const live = samples.filter((s) => !s.error && Number.isFinite(s.memoryCurrentBytes));
  const sum = (key) => live.reduce((acc, s) => acc + (Number(s[key]) || 0), 0);
  return {
    workspaces: samples.length,
    sampled: live.length,
    memoryCurrentBytes: sum('memoryCurrentBytes'),
    memoryPeakBytes: sum('memoryPeakBytes'),
    cpuPercent: Math.round(sum('cpuPercent') * 10) / 10,
    swapBytes: sum('swapBytes'),
    oomKill: sum('oomKill'),
    throttledPeriods: sum('throttledPeriods'),
    throttledUsec: sum('throttledUsec'),
    perWorkspace: samples,
  };
}

// ---- workspace lifecycle -------------------------------------------------

async function login(email, password) {
  const response = await fetch(`${API}/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`login failed for ${email}: ${response.status}`);
  const data = await response.json();
  if (!data.token) throw new Error(`login for ${email} returned no token`);
  return data.token;
}

async function ensureCapacityUsers(count) {
  const ownerToken = await login(opts.ownerEmail, opts.ownerPassword);
  const listed = await http(`/v1/orgs/${opts.orgId}/members`, { token: ownerToken });
  const members = listed.items || [];
  const users = [];
  for (let index = 1; index <= count; index += 1) {
    const email = `${opts.userPrefix}${index}@capacity.local`;
    let member = members.find((item) => String(item.email).toLowerCase() === email);
    if (!member) {
      try {
        member = await http(`/v1/orgs/${opts.orgId}/members`, {
          method: 'POST',
          token: ownerToken,
          body: {
            email,
            displayName: `Capacity ${index}`,
            password: opts.capacityPassword,
            department: 'capacity',
            dataScope: 'all',
            roles: [{ roleId: 'member' }],
          },
        });
        log(`created member ${email}`);
      } catch (error) {
        // A previous run may have created the user; fall back to the list.
        const again = await http(`/v1/orgs/${opts.orgId}/members`, { token: ownerToken });
        member = (again.items || []).find((item) => String(item.email).toLowerCase() === email);
        if (!member) throw error;
      }
    }
    const token = await login(email, opts.capacityPassword);
    const workspace = await http(`/v1/orgs/${opts.orgId}/workspaces`, {
      method: 'POST',
      token,
      body: { kind: 'personal' },
    });
    users.push({
      index,
      email,
      token,
      workspaceId: workspace.id,
      userId: member.id || member.userId,
    });
  }
  return { ownerToken, users };
}

async function getWorkspace(token, workspaceId) {
  return http(`/v1/orgs/${opts.orgId}/workspaces/${workspaceId}`, { token });
}

async function waitForState(token, workspaceId, wanted, timeoutMs = 90000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await getWorkspace(token, workspaceId);
    if (last.observedState === wanted) return last;
    if (wanted === 'ready' && last.observedState === 'error') return last;
    await sleep(150);
  }
  return last;
}

async function startWorkspace(token, workspaceId) {
  const started = Date.now();
  await http(`/v1/orgs/${opts.orgId}/workspaces/${workspaceId}/start`, { method: 'POST', token });
  const workspace = await waitForState(token, workspaceId, 'ready');
  return {
    workspaceId,
    latencyMs: Date.now() - started,
    state: workspace?.observedState || 'unknown',
    workloadId: workspace?.workloadId || workspaceId,
    generation: workspace?.generation,
    lastError: workspace?.lastError || '',
  };
}

async function stopWorkspace(token, workspaceId) {
  const started = Date.now();
  await http(`/v1/orgs/${opts.orgId}/workspaces/${workspaceId}/stop`, { method: 'POST', token });
  const workspace = await waitForState(token, workspaceId, 'stopped');
  return {
    workspaceId,
    latencyMs: Date.now() - started,
    state: workspace?.observedState || 'unknown',
  };
}

// ---- terminal ------------------------------------------------------------

class Terminal {
  constructor(workspace) {
    this.workspace = workspace;
    this.socket = null;
    this.buffer = '';
    this.bytes = 0;
    this.frames = 0;
  }

  async open() {
    const session = await http(
      `/v1/orgs/${opts.orgId}/workspaces/${this.workspace.workspaceId}/terminal-sessions`,
      { method: 'POST', token: this.workspace.token },
    );
    this.session = session;
    const url = `${API.replace(/^http/, 'ws')}${session.websocketPath}`;
    const socket = new WebSocket(url, ['deos.terminal.v1', session.token]);
    this.socket = socket;
    socket.on('message', (data, isBinary) => {
      if (!isBinary) return;
      const text = data.toString('utf8');
      this.buffer += text;
      this.bytes += data.length;
      this.frames += 1;
      if (this.buffer.length > 4 << 20) this.buffer = this.buffer.slice(-1 << 20);
    });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('terminal open timeout')), 15000);
      socket.once('open', () => {
        clearTimeout(timer);
        resolve();
      });
      socket.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
    });
    socket.send(JSON.stringify({ type: 'resize', cols: 120, rows: 30 }));
    await sleep(400);
  }

  resetBuffer() {
    this.buffer = '';
    this.bytes = 0;
    this.frames = 0;
  }

  async waitForMarker(marker, minCount = 2, timeoutMs = 8000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (this.buffer.split(marker).length - 1 >= minCount) return true;
      await sleep(10);
    }
    return false;
  }

  async roundTrip(index) {
    const marker = `RT-${this.workspace.index}-${index}-${Math.random().toString(36).slice(2, 8)}`;
    this.resetBuffer();
    const begun = Date.now();
    this.socket.send(Buffer.from(`printf '${marker}\\n'\n`));
    const ok = await this.waitForMarker(marker, 2, 8000);
    if (!ok) throw new Error(`terminal round trip timeout on workspace ${this.workspace.index}`);
    return Date.now() - begun;
  }

  async runLoad(seconds) {
    const marker = `LOAD-${this.workspace.index}-${Math.random().toString(36).slice(2, 8)}`;
    this.resetBuffer();
    const loops = Math.max(40, Math.round(seconds * 100));
    // Split the marker across quoted fragments so the terminal echo of the
    // typed command cannot satisfy the completion wait.
    const command = `i=0; while [ $i -lt ${loops} ]; do printf 'capacity-output-%05d-0123456789abcdef0123456789abcdef0123456789abcdef\\n' $i; printf 'second-line-%05d-0123456789abcdef0123456789abcdef\\n' $i; printf 'third-line-%05d-0123456789abcdef0123456789abcdef\\n' $i; printf 'fourth-line-%05d-0123456789abcdef0123456789abcdef\\n' $i; i=$((i+1)); usleep 10000; done; printf 'LOAD-%s\\n' '${marker.slice(5)}'\n`;
    const begun = Date.now();
    this.socket.send(Buffer.from(command));
    const ok = await this.waitForMarker(marker, 1, seconds * 1000 + 15000);
    return {
      seconds: Math.round(((Date.now() - begun) / 1000) * 100) / 100,
      bytes: this.bytes,
      frames: this.frames,
      completed: ok,
    };
  }

  close() {
    try {
      this.socket?.close();
    } catch {
      /* best effort */
    }
  }
}

// ---- mixed workload ------------------------------------------------------

async function uploadFile(workspace, round, index, sizeBytes) {
  const body = Buffer.alloc(sizeBytes, 0x61);
  const began = Date.now();
  const response = await fetch(
    `${API}/v1/orgs/${opts.orgId}/workspaces/${workspace.workspaceId}/content?path=${encodeURIComponent(`capacity-r${round}-${index}.bin`)}`,
    {
      method: 'PUT',
      headers: {
        authorization: `Bearer ${workspace.token}`,
        'content-type': 'application/octet-stream',
      },
      body,
      signal: AbortSignal.timeout(60000),
    },
  );
  const ok = response.status === 204;
  await response.arrayBuffer();
  return {
    workspaceId: workspace.workspaceId,
    latencyMs: Date.now() - began,
    ok,
    status: response.status,
    bytes: sizeBytes,
  };
}

async function submitTask(token, workspace, round, index) {
  const began = Date.now();
  const response = await fetch(`${API}/v1/orgs/${opts.orgId}/agent/tasks`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      'Idempotency-Key': `capacity-${round}-${index}-${Date.now()}`,
    },
    body: JSON.stringify({ title: `capacity ${round}/${index}`, input: 'capacity probe' }),
    signal: AbortSignal.timeout(15000),
  });
  const created = Date.now() - began;
  if (!response.ok) {
    await response.arrayBuffer();
    return {
      workspaceId: workspace.workspaceId,
      ok: false,
      status: response.status,
      createMs: created,
    };
  }
  const payload = await response.json();
  const taskId = payload.task?.id;
  const observed = {
    workspaceId: workspace.workspaceId,
    ok: true,
    status: response.status,
    createMs: created,
    taskId,
  };
  if (!taskId) return observed;
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const task = await http(`/v1/orgs/${opts.orgId}/agent/tasks/${taskId}`, { token }).catch(
      () => null,
    );
    const status = task?.task?.status || task?.status;
    if (status && ['succeeded', 'failed', 'cancelled'].includes(status)) {
      observed.finalStatus = status;
      observed.totalMs = Date.now() - began;
      return observed;
    }
    await sleep(500);
  }
  observed.finalStatus = 'pending';
  return observed;
}

// ---- one ladder round ----------------------------------------------------

async function runRound(level, round, users, ownerToken) {
  const active = users.slice(0, level);
  const record = { level, round, active: level };

  // All ladders start from stopped workspaces so cold start is comparable.
  log(`level ${level} round ${round}: stop ${users.length} workspaces`);
  const stopStarted = Date.now();
  await Promise.all(
    users.map((user) => stopWorkspace(user.token, user.workspaceId).catch(() => null)),
  );
  record.quiesceMs = Date.now() - stopStarted;
  let containers = runningContainers();
  record.quiesce = {
    runningWorkspaceContainers: containers.length,
    instance: instanceStats(),
    disk: nodeDisk(),
  };

  log(`level ${level} round ${round}: cold start ${level}`);
  const starts = await Promise.all(
    active.map((user) => startWorkspace(user.token, user.workspaceId)),
  );
  record.coldStart = {
    latenciesMs: starts.map((s) => s.latencyMs),
    stats: stats(starts.map((s) => s.latencyMs)),
    failures: starts.filter((s) => s.state !== 'ready').length,
    states: starts.map((s) => ({ workspaceId: s.workspaceId, state: s.state, error: s.lastError })),
  };
  const ready = active
    .filter((_, index) => starts[index].state === 'ready')
    .map((user, index) => ({
      ...user,
      workloadId: starts[index].workloadId,
    }));

  await sleep(1500);
  log(`level ${level} round ${round}: sample idle running`);
  record.running = {
    sample: aggregateSamples(await sampleWorkspaces(ready)),
    instance: instanceStats(),
    disk: nodeDisk(),
    containers: runningContainers().length,
  };

  const terminals = ready.map((workspace) => new Terminal(workspace));
  let terminalFailures = 0;
  try {
    await Promise.all(
      terminals.map(async (terminal) => {
        try {
          await terminal.open();
        } catch {
          terminalFailures += 1;
        }
      }),
    );
    const openTerminals = terminals.filter((terminal) => terminal.socket);
    const roundTrips = await Promise.all(
      openTerminals.map(async (terminal) => {
        const samples = [];
        for (let index = 0; index < 20; index += 1) {
          try {
            samples.push(await terminal.roundTrip(index));
          } catch {
            terminalFailures += 1;
            break;
          }
        }
        return samples;
      }),
    );
    const allSamples = roundTrips.flat();
    record.terminal = {
      sessions: openTerminals.length,
      roundTripMs: stats(allSamples),
      samples: allSamples,
      failures: terminalFailures,
    };

    log(`level ${level} round ${round}: mixed terminal I/O + uploads + tasks`);
    const loadingTerminals = openTerminals.slice(
      0,
      Math.max(1, Math.ceil(openTerminals.length / 2)),
    );
    const loadPromises = loadingTerminals.map((terminal) => terminal.runLoad(6));
    const uploads = Promise.all(
      ready.map((workspace, index) =>
        uploadFile(workspace, round, index, 512 * 1024).catch((error) => ({
          workspaceId: workspace.workspaceId,
          ok: false,
          status: 0,
          error: String(error.message || error),
        })),
      ),
    );
    const tasks = Promise.all(
      ready.map((workspace, index) =>
        submitTask(ownerToken, workspace, round, index).catch((error) => ({
          workspaceId: workspace.workspaceId,
          ok: false,
          status: 0,
          error: String(error.message || error),
        })),
      ),
    );
    const midway = aggregateSamples(await sampleWorkspaces(ready));
    const [loadResults, uploadResults, taskResults] = await Promise.all([
      Promise.all(loadPromises),
      uploads,
      tasks,
    ]);
    record.mixed = {
      terminalLoad: {
        terminals: loadResults.length,
        outputBytes: loadResults.reduce((acc, item) => acc + item.bytes, 0),
        outputBytesPerSecond: Math.round(
          loadResults.reduce((acc, item) => acc + item.bytes, 0) /
            Math.max(
              1,
              loadResults.reduce((acc, item) => acc + item.seconds, 0),
            ),
        ),
        completed: loadResults.filter((item) => item.completed).length,
      },
      uploads: {
        count: uploadResults.length,
        failures: uploadResults.filter((item) => !item.ok).length,
        latencyMs: stats(uploadResults.filter((item) => item.ok).map((item) => item.latencyMs)),
      },
      tasks: {
        count: taskResults.length,
        failures: taskResults.filter((item) => !item.ok).length,
        createMs: stats(taskResults.filter((item) => item.ok).map((item) => item.createMs)),
        finalStatuses: taskResults.map(
          (item) => item.finalStatus || (item.ok ? 'pending' : `http_${item.status}`),
        ),
        completed: taskResults.filter((item) => item.finalStatus === 'succeeded').length,
      },
      sample: midway,
      instance: instanceStats(),
    };

    const finalSample = aggregateSamples(await sampleWorkspaces(ready));
    record.final = {
      sample: finalSample,
      disk: nodeDisk(),
      instance: instanceStats(),
      oomKillTotal: finalSample.oomKill,
    };
  } finally {
    for (const terminal of terminals) terminal.close();
  }

  log(`level ${level} round ${round}: stop ${level}`);
  const stopBegin = Date.now();
  const stops = await Promise.all(
    active.map((user) => stopWorkspace(user.token, user.workspaceId).catch(() => null)),
  );
  record.stop = {
    latencyMs: Date.now() - stopBegin,
    failures: stops.filter((item) => !item || item.state !== 'stopped').length,
    perWorkspace: stops,
  };
  record.recovery = {
    // From a quiesced workspace to a ready terminal is the practical recovery.
    coldStartP50Ms: record.coldStart.stats.p50,
    coldStartP95Ms: record.coldStart.stats.p95,
    stopMs: record.stop.latencyMs,
  };
  return record;
}

function summarize(ladder) {
  const byLevel = new Map();
  for (const round of ladder) {
    if (!byLevel.has(round.level)) byLevel.set(round.level, []);
    byLevel.get(round.level).push(round);
  }
  const summary = [];
  for (const [level, rounds] of [...byLevel.entries()].sort((a, b) => a[0] - b[0])) {
    const cold = rounds.flatMap((round) => round.coldStart.latenciesMs);
    const roundTrips = rounds.flatMap((round) => round.terminal.samples || []);
    const peaks = rounds.map((round) => round.final?.sample?.memoryPeakBytes || 0);
    const oomKills = rounds.reduce((acc, round) => acc + (round.final?.oomKillTotal || 0), 0);
    const startAttempts = rounds.reduce((acc, round) => acc + round.active, 0);
    const startFailures = rounds.reduce((acc, round) => acc + round.coldStart.failures, 0);
    const terminalAttempts = rounds.reduce((acc, round) => acc + round.terminal.sessions, 0);
    const terminalFailures = rounds.reduce((acc, round) => acc + round.terminal.failures, 0);
    const uploads = rounds.flatMap((round) => [round.mixed.uploads]);
    const tasks = rounds.flatMap((round) => [round.mixed.tasks]);
    summary.push({
      level,
      rounds: rounds.length,
      coldStartMs: stats(cold),
      coldStartFailureRate: startAttempts ? startFailures / startAttempts : null,
      terminalRoundTripMs: stats(roundTrips),
      terminalFailureRate: terminalAttempts ? terminalFailures / terminalAttempts : null,
      peakMemoryBytesAcrossWorkspaces: peaks.length ? Math.max(...peaks) : 0,
      oomKills,
      uploadFailures: uploads.reduce((acc, item) => acc + item.failures, 0),
      uploadCount: uploads.reduce((acc, item) => acc + item.count, 0),
      taskFailures: tasks.reduce((acc, item) => acc + item.failures, 0),
      taskCount: tasks.reduce((acc, item) => acc + item.count, 0),
      taskCompleted: tasks.reduce((acc, item) => acc + item.completed, 0),
      stopMs: stats(rounds.map((round) => round.stop.latencyMs)),
    });
  }
  return summary;
}

// ---- main ----------------------------------------------------------------

async function main() {
  const startedAt = new Date();
  log(
    `api ${API}, node ${NODE}, instance ${opts.instance}, levels ${opts.levels.join('/')}, rounds ${opts.rounds}`,
  );
  const host = hostFacts();
  log(
    `host: ${host.cpus} cpus, ${(host.memoryBytes / 1024 ** 3).toFixed(2)} GiB, ${host.operatingSystem}`,
  );
  const node = await nodeFacts().catch((error) => ({ error: String(error.message || error) }));

  const maxLevel = Math.max(...opts.levels);
  const { ownerToken, users } = await ensureCapacityUsers(maxLevel);
  log(`prepared ${users.length} capacity users and personal workspaces`);

  const ladder = [];
  for (const level of opts.levels) {
    for (let round = 1; round <= opts.rounds; round += 1) {
      ladder.push(await runRound(level, round, users, ownerToken));
    }
  }

  const summary = summarize(ladder);
  const report = {
    schema: 'deos.workspace.capacity/v1',
    generatedAt: new Date().toISOString(),
    startedAt: startedAt.toISOString(),
    durationSeconds: Math.round((Date.now() - startedAt.getTime()) / 1000),
    environment: {
      api: API,
      node: NODE,
      instance: opts.instance,
      host,
      nodeFacts: node,
      notes: [
        'Local Docker Desktop; values describe this host, not a 2C2G target host.',
        'Another local instance may share the Docker Desktop CPU and memory budget; treat absolute numbers as an upper bound.',
        'Workspace profile is the code default: 128 MiB memory, 100m CPU, 64 pids, soft byte/inode quota.',
      ],
    },
    users: users.map((user) => ({
      index: user.index,
      email: user.email,
      workspaceId: user.workspaceId,
    })),
    levels: opts.levels,
    rounds: opts.rounds,
    ladder,
    summary,
  };

  mkdirSync(opts.out, { recursive: true });
  const file = path.join(
    opts.out,
    `capacity-${startedAt.toISOString().replace(/[:.]/g, '-')}.json`,
  );
  writeFileSync(file, JSON.stringify(report, null, 2));

  console.log(
    '\nlevel  cold-start p50/p95 (ms)  terminal RT p95  peak mem (MiB)  OOM  start fail  stop (ms)',
  );
  for (const row of summary) {
    console.log(
      [
        String(row.level).padEnd(6),
        `${row.coldStartMs.p50 ?? '-'} / ${row.coldStartMs.p95 ?? '-'}`.padEnd(24),
        `${row.terminalRoundTripMs.p95 ?? '-'}`.padEnd(16),
        `${((row.peakMemoryBytesAcrossWorkspaces || 0) / 1024 ** 2).toFixed(1)}`.padEnd(15),
        String(row.oomKills).padEnd(4),
        `${row.coldStartFailureRate == null ? '-' : (row.coldStartFailureRate * 100).toFixed(1) + '%'}`.padEnd(
          11,
        ),
        `${row.stopMs.p50 ?? '-'}`,
      ].join(' '),
    );
  }
  console.log(`\nraw report: ${file}`);
}

main().catch((error) => {
  console.error(`capacity run failed: ${error.stack || error.message || error}`);
  process.exitCode = 1;
});
