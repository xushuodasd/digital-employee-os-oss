#!/usr/bin/env node
// Cross-platform real-stack E2E launcher.
//
// Boots a disposable Postgres container, applies the control-plane migrations,
// starts the real control-plane, runs the Playwright suite in
// playwright.real-stack.config.ts, and always tears the server and container
// down. No host paths are mounted, so Git Bash path conversion cannot mangle
// Docker arguments.

import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import process from 'node:process';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const postgresImage =
  process.env.DEOS_TEST_POSTGRES_IMAGE ?? 'docker.m.daocloud.io/library/postgres:16-alpine';
const apiAddr = '127.0.0.1:8081';
const apiURL = `http://${apiAddr}`;
const suffix = randomBytes(6).toString('hex');
const container = `deos-e2e-${suffix}`;
const database = `deos_e2e_${suffix}`;
const databasePassword = randomBytes(16).toString('hex');
const jwtSecret = randomBytes(32).toString('hex');

let containerStarted = false;
let serverProcess = null;
let serverLog = '';
let cleanedUp = false;

function run(command, args, { env = process.env } = {}) {
  const result = spawnSync(command, args, {
    cwd: root,
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (result.error) {
    throw new Error(`unable to run ${command}: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const redacted = args.map((arg) =>
      arg.replace(/^POSTGRES_PASSWORD=.*/, 'POSTGRES_PASSWORD=***'),
    );
    const output = `${result.stderr || ''}${result.stdout || ''}`.trim();
    throw new Error(`${command} ${redacted.join(' ')} failed (exit ${result.status})\n${output}`);
  }
  return `${result.stdout || ''}`.trim();
}

function rememberServerOutput(chunk) {
  serverLog = `${serverLog}${chunk}`;
  if (serverLog.length > 20_000) {
    serverLog = serverLog.slice(-20_000);
  }
}

function stopServer() {
  const child = serverProcess;
  serverProcess = null;
  if (!child || child.exitCode !== null || child.killed) {
    return;
  }
  if (process.platform === 'win32') {
    // "go run" hosts the compiled server in a child process, so kill the tree.
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    return;
  }
  try {
    process.kill(-child.pid, 'SIGTERM');
  } catch {
    child.kill('SIGTERM');
  }
}

function cleanup() {
  if (cleanedUp) {
    return;
  }
  cleanedUp = true;
  stopServer();
  if (containerStarted) {
    spawnSync('docker', ['rm', '-f', container], { stdio: 'ignore' });
  }
}

async function waitForPostgres() {
  const deadline = Date.now() + 60_000;
  for (;;) {
    // Probe TCP: during initdb the entrypoint briefly serves a socket-only
    // temporary server, and a socket probe would report ready before the
    // published port has a listener.
    const probe = spawnSync(
      'docker',
      [
        'exec',
        container,
        'pg_isready',
        '-h',
        '127.0.0.1',
        '-p',
        '5432',
        '-U',
        'deos',
        '-d',
        database,
      ],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    );
    if (probe.status === 0) {
      return;
    }
    if (Date.now() > deadline) {
      throw new Error(`Postgres did not become ready: ${probe.stderr || probe.stdout || ''}`);
    }
    await sleep(500);
  }
}

async function waitForServer() {
  const deadline = Date.now() + 120_000;
  for (;;) {
    if (serverProcess && serverProcess.exitCode !== null) {
      throw new Error(
        `control-plane exited with ${serverProcess.exitCode}\n${serverLog.slice(-4000)}`,
      );
    }
    try {
      const response = await fetch(`${apiURL}/readyz`, { signal: AbortSignal.timeout(2000) });
      if (response.ok) {
        return;
      }
    } catch {
      // The server is still compiling or starting.
    }
    if (Date.now() > deadline) {
      throw new Error(`control-plane did not become ready\n${serverLog.slice(-4000)}`);
    }
    await sleep(300);
  }
}

function startServer(databaseURL) {
  const child = spawn('go', ['-C', 'apps/control-plane', 'run', './cmd/server'], {
    cwd: root,
    env: {
      ...process.env,
      DATABASE_URL: databaseURL,
      JWT_SECRET: jwtSecret,
      HTTP_ADDR: apiAddr,
      // Keep the in-process scheduler disabled; it needs the owner connection.
      SCHEDULER_DATABASE_URL: '',
      MIGRATION_DATABASE_URL: '',
      QIYAO_WORKER_URL: '',
      QIYAO_WORKER_TOKEN: '',
      AI_PROXY_ADDR: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
  });
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', rememberServerOutput);
  child.stderr.on('data', rememberServerOutput);
  return child;
}

function startPlaywright() {
  const command = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  const child = spawn(command, ['playwright', 'test', '--config=playwright.real-stack.config.ts'], {
    cwd: root,
    env: process.env,
    stdio: 'inherit',
    // Windows cannot spawn npx.cmd without a shell; the arguments are literal.
    shell: process.platform === 'win32',
  });
  return new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('exit', (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  });
}

async function main() {
  // Docker publishes an ephemeral loopback port, so parallel runs cannot clash.
  const containerID = run('docker', [
    'run',
    '--rm',
    '-d',
    '--name',
    container,
    '-e',
    'POSTGRES_USER=deos',
    '-e',
    `POSTGRES_PASSWORD=${databasePassword}`,
    '-e',
    `POSTGRES_DB=${database}`,
    '-p',
    '127.0.0.1::5432',
    postgresImage,
  ]);
  containerStarted = true;
  console.log(`[real-stack] Postgres ${containerID.slice(0, 12)} starting`);

  await waitForPostgres();
  const portLine = run('docker', ['port', container, '5432/tcp']).split(/\r?\n/)[0];
  const port = /:(\d+)\s*$/.exec(portLine)?.[1];
  if (!port) {
    throw new Error(`unable to resolve the published Postgres port: ${portLine}`);
  }

  const ownerURL = `postgres://deos:${databasePassword}@127.0.0.1:${port}/${database}?sslmode=disable`;
  const appURL = `postgres://deos_app:deos_app_dev@127.0.0.1:${port}/${database}?sslmode=disable`;

  console.log('[real-stack] applying migrations');
  run('go', ['-C', 'apps/control-plane', 'run', './cmd/migrate'], {
    env: { ...process.env, MIGRATION_DATABASE_URL: ownerURL, DATABASE_URL: '' },
  });

  console.log(`[real-stack] starting control-plane on ${apiAddr}`);
  serverProcess = startServer(appURL);
  await waitForServer();

  console.log('[real-stack] running Playwright');
  return startPlaywright();
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    cleanup();
    process.exit(signal === 'SIGINT' ? 130 : 143);
  });
}

let status = 1;
try {
  status = await main();
} catch (error) {
  console.error(`[real-stack] ${error instanceof Error ? error.message : String(error)}`);
  if (serverLog) {
    console.error('[real-stack] control-plane output:');
    console.error(serverLog.slice(-4000));
  }
} finally {
  cleanup();
}
process.exit(status);
