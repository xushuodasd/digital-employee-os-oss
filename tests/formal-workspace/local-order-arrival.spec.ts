import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, expect, test } from '@playwright/test';
import type {
  ApiBillingLedgerEntry,
  ApiBillingWallet,
  ApiCloudAgentPlan,
  ApiCloudAgentRun,
  ApiWorkspace,
  ApiWorkspaceFiles,
  LoginResult,
} from '../../apps/shell/src/api/client';
// The pilot has no runtime side effects when imported: main() is guarded by an
// isMain check. Its exports are the source of truth for the fixture bytes,
// plan source path, and receipt location.
import {
  SYNTHETIC_ORDER_CSV,
  pilotSourcePath,
  receiptPath,
} from '../../scripts/local-order-report.mjs';
import { openFromLaunchpad, openPlanLookup, preparePlanLookup, signInWebOS } from './webos-fixture';

// The proof runs in two independent phases. The first phase is API/local only:
// watch for the late atomic CSV, accept exactly one run, replay the receipt,
// and reject a tampered fixture. No browser process or context is created until
// all of that has completed. The second phase samples the established local
// fixture counters and the authenticated, org-scoped billing ledger around the
// run to show that the deterministic CSV summary made zero model calls and
// charged nothing, then opens real Chrome once at 1440px as the owner to read
// the plan details from a prior 七曜巡星 lookup. Only the instance-prefixed named containers are
// inspected; tokens, environment values, and arbitrary files are never logged.
const instance = process.env.DEOS_FORMAL_SCHEDULED_INSTANCE;
const PILOT_SCRIPT = fileURLToPath(
  new URL('../../scripts/local-order-report.mjs', import.meta.url),
);
const BROWSER_VIEWPORT = { width: 1440, height: 900 } as const;

test.use({ actionTimeout: 15_000 });

type FixtureCounts = Record<string, number>;

// The formal fixture exposes its loopback invocation counters from the named
// node container. This is the same helper shape used by the scheduled retry
// and no-news proofs; nothing but the counter document is read.
function localDocker() {
  const command = (args: string[]) =>
    execFileSync('docker.exe', args, { encoding: 'utf8', timeout: 45_000 }).trim();
  const endpoint =
    process.env.DOCKER_HOST && !process.env.DOCKER_CONTEXT
      ? process.env.DOCKER_HOST
      : command([
          'context',
          'inspect',
          '--format',
          '{{ (index .Endpoints "docker").Host }}',
          '--',
          command(['context', 'show']),
        ]);
  expect(endpoint).toMatch(/^npipe:\/\/\/\/\.\/pipe\/[\w.-]+$/);
  return (...args: string[]) => command(['--host', endpoint, ...args]);
}

function caller(baseURL: string, token?: string) {
  return (pathname: string, method = 'GET', body?: unknown) =>
    fetch(new URL(pathname, baseURL), {
      method,
      headers: {
        ...(token && { Authorization: `Bearer ${token}` }),
        ...(body && { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
}

async function read<T>(response: Response, label: string) {
  expect(response.status, label).toBe(200);
  return (await response.json()) as T;
}

async function signIn(baseURL: string, email: string, password: string) {
  const { token, user } = await read<LoginResult>(
    await caller(baseURL)('/v1/auth/login', 'POST', { email, password }),
    `sign in as local fixture account ${email}`,
  );
  return { token, user, call: caller(baseURL, token) };
}

async function withTimeout<T>(
  work: Promise<T>,
  timeoutMs: number,
  label: string,
  output: () => string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${label} timed out after ${timeoutMs}ms\n${output()}`)),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

type Pilot = {
  child: ChildProcess;
  completed: Promise<number>;
  output: () => string;
  waitForStarted: () => Promise<void>;
};

function spawnPilot(args: string[], token: string): Pilot {
  const child = spawn(process.execPath, [PILOT_SCRIPT, ...args], {
    cwd: process.cwd(),
    // The pilot reads only this variable; it is never logged.
    env: { ...process.env, DEOS_LOCAL_ORDER_DEMO_TOKEN: token },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let stdout = '';
  let stderr = '';
  let resolveStarted: (() => void) | undefined;
  const started = new Promise<void>((resolve) => {
    resolveStarted = resolve;
  });
  const output = () => `stdout:\n${stdout}\nstderr:\n${stderr}`;
  const completed = new Promise<number>((resolve, reject) => {
    child.once('close', (code) => resolve(code ?? 1));
    child.once('error', reject);
  });
  child.stdout?.on('data', (chunk: Buffer) => {
    stdout += chunk.toString('utf8');
    // verifyWorkspace runs after the lock is acquired and immediately before
    // the watch loop, so this is the point where the spool is being polled.
    if (stdout.includes('verified workspace')) resolveStarted?.();
  });
  child.stderr?.on('data', (chunk: Buffer) => {
    stderr += chunk.toString('utf8');
  });

  return {
    child,
    completed,
    output,
    waitForStarted: () =>
      withTimeout(
        Promise.race([
          started,
          completed.then((code) => {
            throw new Error(`pilot exited ${code} before watching\n${output()}`);
          }),
        ]),
        30_000,
        'pilot start',
        output,
      ),
  };
}

test('a local synthetic order arrival writes one receipt-backed CSV report and rejects a tampered fixture', async ({
  baseURL,
}) => {
  test.skip(!instance, 'Set DEOS_FORMAL_SCHEDULED_INSTANCE for the dedicated fixture.');
  if (!instance) throw new Error('Missing DEOS_FORMAL_SCHEDULED_INSTANCE.');
  test.setTimeout(240_000);
  expect(instance).toMatch(/^qiyao-scheduled-[a-z0-9-]{1,20}$/);
  if (!baseURL) throw new Error('Missing formal WebOS URL.');
  // The node URL is optional here: Docker names the node container, and the
  // fixture counters are read through that container. When the launcher does
  // provide the node origin, its published loopback port is also checked.
  const nodeURL = process.env.DEOS_WORKSPACE_E2E_NODE_URL;

  const base = new URL(baseURL);
  expect(base.protocol, 'the pilot only accepts plain loopback HTTP').toBe('http:');
  const loopbackOrigin = ['127.0.0.1', 'localhost'].includes(base.hostname)
    ? `http://127.0.0.1:${base.port || '80'}`
    : '';
  expect(loopbackOrigin, 'the pilot only accepts literal loopback').toMatch(
    /^http:\/\/127\.0\.0\.1:\d{1,5}$/,
  );

  // Pin the named containers to this instance prefix before reading any of
  // their data. The evidence below names only these containers and the prefix.
  const docker = localDocker();
  const node = `deos-formal-node-${instance}`;
  const web = `deos-formal-web-${instance}`;
  for (const [container, origin] of [
    [node, nodeURL],
    [web, baseURL],
  ] as const) {
    expect(
      docker('inspect', '--format', '{{index .Config.Labels "deos.formal.instance"}}', container),
      `${container} is scoped to ${instance}`,
    ).toBe(instance);
    if (origin) {
      expect(
        docker('port', container),
        `${container} publishes the expected loopback port`,
      ).toContain(`127.0.0.1:${new URL(origin).port}`);
    }
  }

  // Established scheduled-worker check. The command reads only the worker pid
  // files inside the named node container; their contents are not logged.
  const checkWorkers = async () => {
    const workers = docker(
      'exec',
      node,
      'sh',
      '-ec',
      'for id in 1 2; do pid=$(cat /run/deos-formal/scheduled-worker-${id}.pid); test "$(readlink "/proc/${pid}/exe")" = /artifacts/cloud-agent-worker; echo "$pid"; done',
    ).split(/\s+/);
    expect(new Set(workers).size, 'two real scheduled workers run in the named node').toBe(2);
  };
  const fixtureCounts = async () =>
    JSON.parse(
      docker('exec', node, 'wget', '-qO-', 'http://deos-formal-fixture:8080/counts'),
    ) as FixtureCounts;

  await checkWorkers();
  const owner = await signIn(baseURL, 'demo@deos.local', 'demo1234');
  const org = `/v1/orgs/${owner.user.orgId}`;
  const prepared = await owner.call(`${org}/workspaces`, 'POST', { kind: 'personal' });
  expect([200, 201]).toContain(prepared.status);
  const workspace = (await prepared.json()) as ApiWorkspace;
  const workspacePath = `${org}/workspaces/${workspace.id}`;
  const planPath = `${workspacePath}/agent/plans/csv-summary`;
  const runsPath = `${workspacePath}/agent/runs`;
  const stopped = { desiredState: 'stopped', observedState: 'stopped' };
  const getWorkspace = async () =>
    read<ApiWorkspace>(await owner.call(workspacePath), 'personal workspace');
  const getRuns = async () =>
    (
      await read<{ items: ApiCloudAgentRun[] }>(
        await owner.call(`${runsPath}?skill=csv-summary&limit=100`),
        'csv-summary runs',
      )
    ).items;
  // The authenticated ledger endpoint is the existing org-scoped billing usage
  // query over the local PostgreSQL ledger.
  const getWallet = async () =>
    read<ApiBillingWallet>(await owner.call(`${org}/billing/wallet`), 'billing wallet');
  const getLedger = async () =>
    (
      await read<{ items: ApiBillingLedgerEntry[] }>(
        await owner.call(`${org}/billing/ledger?limit=100`),
        'billing ledger',
      )
    ).items;

  // Stop is idempotent, so a reused personal workspace is always idle before
  // the pilot starts. The cloud agent uses the volume and does not need a
  // running interactive container.
  const stop = await owner.call(`${workspacePath}/stop`, 'POST');
  expect(stop.status, 'stop the workspace').toBe(200);
  await expect
    .poll(
      async () => {
        const current = await getWorkspace();
        return `${current.desiredState}:${current.observedState}`;
      },
      { timeout: 30_000 },
    )
    .toBe('stopped:stopped');
  expect(await getWorkspace()).toMatchObject({
    ...stopped,
    kind: 'personal',
    orgId: owner.user.orgId,
  });

  const lookupTitle = await preparePlanLookup(baseURL, owner.token, workspacePath);
  const countsBefore = await fixtureCounts();
  for (const [name, value] of Object.entries(countsBefore)) {
    expect(typeof value, `fixture counter ${name} is numeric`).toBe('number');
  }
  const previousRunIds = new Set((await getRuns()).map(({ id }) => id));
  const newRuns = async () => (await getRuns()).filter(({ id }) => !previousRunIds.has(id));
  const ledgerIdsBefore = new Set((await getLedger()).map(({ id }) => id));
  const walletBefore = await getWallet();

  const eventId = randomUUID();
  const sourcePath = pilotSourcePath(eventId);
  const saved = await read<{ plan: ApiCloudAgentPlan }>(
    await owner.call(planPath, 'PUT', {
      enabled: false,
      time: '09:30',
      timezone: 'UTC',
      spec: { sourcePath },
    }),
    'save the disabled csv-summary plan',
  );
  expect(saved.plan).toMatchObject({
    skill: 'csv-summary',
    enabled: false,
    time: '09:30',
    timezone: 'UTC',
    orgId: owner.user.orgId,
    ownerId: owner.user.id,
    workspaceId: workspace.id,
    spec: { sourcePath },
  });
  expect(saved.plan.spec.topic ?? '', 'the plan topic stays blank').toBe('');
  expect(saved.plan.spec.recipient ?? '', 'the plan recipient stays blank').toBe('');

  // The spool is unique per event, so a retry cannot inherit a stale lock, and
  // the fixture, receipt, and logs remain under the Playwright output dir.
  const spool = test.info().outputPath('spool', eventId);
  await mkdir(spool, { recursive: true, mode: 0o700 });
  const eventFile = path.join(spool, `${eventId}.csv`);
  const commonArgs = [
    '--event-id',
    eventId,
    '--spool',
    spool,
    '--origin',
    loopbackOrigin,
    '--org',
    owner.user.orgId,
    '--workspace',
    workspace.id,
  ];
  const pilots: Pilot[] = [];

  try {
    const watch = spawnPilot([...commonArgs, '--watch'], owner.token);
    pilots.push(watch);
    await watch.waitForStarted();
    expect(watch.child.exitCode, 'the watch process is still running').toBeNull();

    // Publish exactly the built-in synthetic CSV atomically at this run's own
    // fixture path, after the pilot is watching and with no browser context.
    const temporaryFile = path.join(spool, `.${eventId}.${randomUUID()}.tmp`);
    await writeFile(temporaryFile, SYNTHETIC_ORDER_CSV, {
      encoding: 'utf8',
      mode: 0o600,
      flag: 'wx',
    });
    await rename(temporaryFile, eventFile);

    const watchCode = await withTimeout(watch.completed, 90_000, 'watch pilot', watch.output);
    expect(watchCode, watch.output()).toBe(0);
    expect(watch.output()).toContain('complete: accepted run');
    // Preserve the pilot log immediately, before any later phase can fail.
    await writeFile(test.info().outputPath('manual-local-order-watch.log'), watch.output(), 'utf8');

    const receiptFile = receiptPath(spool, eventId);
    const receiptBytes = await readFile(receiptFile, 'utf8');
    const receipt = JSON.parse(receiptBytes) as {
      schema: string;
      origin: string;
      orgId: string;
      workspaceId: string;
      eventId: string;
      sourcePath: string;
      sourceBytes: number;
      runId: string;
      runStatus: string;
      resultPath: string;
    };
    expect(receipt).toMatchObject({
      schema: 'deos.local-order-report.receipt/v1',
      origin: loopbackOrigin,
      orgId: owner.user.orgId,
      workspaceId: workspace.id,
      eventId,
      sourcePath,
      sourceBytes: Buffer.byteLength(SYNTHETIC_ORDER_CSV, 'utf8'),
      runStatus: 'succeeded',
    });

    const runs = await newRuns();
    expect(runs, 'exactly one new csv-summary run').toHaveLength(1);
    const [run] = runs;
    expect(run.id).toBe(receipt.runId);
    expect(run).toMatchObject({
      orgId: owner.user.orgId,
      ownerId: owner.user.id,
      workspaceId: workspace.id,
      skill: 'csv-summary',
      trigger: 'manual',
      status: 'succeeded',
      attempts: 1,
      clientKey: eventId,
      spec: { sourcePath },
    });
    expect(run.spec.topic ?? '', 'the run topic stays blank').toBe('');
    expect(run.spec.recipient ?? '', 'the run recipient stays blank').toBe('');
    expect(['', 'skipped'], 'the run skips external delivery with a blank recipient').toContain(
      run.deliveryStatus ?? '',
    );
    const runResult = run.result as { path?: string; deliveryStatus?: string } | undefined;
    expect(runResult?.path, 'the run result path is deterministic').toBe(`agent-runs/${run.id}.md`);
    expect(['', 'skipped'], 'the run result has no external delivery').toContain(
      runResult?.deliveryStatus ?? '',
    );
    expect(receipt.resultPath).toBe(`agent-runs/${run.id}.md`);

    const reportPath = `agent-runs/${run.id}.md`;
    const reportUrlPath = `${workspacePath}/content?path=${encodeURIComponent(reportPath)}`;
    const reportResponse = await owner.call(reportUrlPath);
    expect(reportResponse.status, 'read the durable report').toBe(200);
    const reportBytes = Buffer.from(await reportResponse.arrayBuffer());
    const markdown = reportBytes.toString('utf8');
    const artifactSha256 = createHash('sha256').update(reportBytes).digest('hex');
    expect(artifactSha256, 'owner artifact sha256').toMatch(/^[0-9a-f]{64}$/);
    expect(markdown).toContain('# CSV Summary');
    expect(markdown).toContain('- Rows: 3');
    expect(markdown).toContain('- Columns: 6');
    expect(markdown).toContain('| order_id | 3 |');

    // Aggregate every local side-effect counter and the scoped billing ledger.
    // The CSV summary is deterministic, so the run must not move any fixture
    // counter, add a ledger entry, or change the wallet.
    const assertNoSideEffects = async (label: string) => {
      const counts = await fixtureCounts();
      const ledger = await getLedger();
      const added = ledger.filter(({ id }) => !ledgerIdsBefore.has(id));
      const wallet = await getWallet();
      for (const [name, before] of Object.entries(countsBefore)) {
        expect(counts[name], `${label}: fixture counter ${name} unchanged`).toBe(before);
      }
      expect(added, `${label}: the scoped billing ledger has no new entries`).toEqual([]);
      expect(
        added.filter(({ entryType }) => entryType === 'charge'),
        `${label}: no charge for the deterministic CSV run`,
      ).toHaveLength(0);
      expect(
        added.filter(({ runId }) => runId === run.id),
        `${label}: no ledger entry names the CSV run`,
      ).toHaveLength(0);
      expect(
        added.filter(({ model }) => Boolean(model)),
        `${label}: no model usage for the deterministic CSV run`,
      ).toHaveLength(0);
      expect(wallet, `${label}: the wallet is unchanged`).toMatchObject({
        balanceMicros: walletBefore.balanceMicros,
        reservedMicros: walletBefore.reservedMicros,
        availableMicros: walletBefore.availableMicros,
      });
      return {
        counts,
        added,
        wallet,
        counterDeltas: Object.fromEntries(
          Object.entries(countsBefore).map(([name, before]) => [
            name,
            (counts[name] ?? Number.NaN) - before,
          ]),
        ),
      };
    };
    await assertNoSideEffects('after the watch run');

    const files = await read<ApiWorkspaceFiles>(
      await owner.call(`${workspacePath}/files?path=agent-runs`),
      'agent runs directory',
    );
    expect(
      files.items.filter((item) => !item.isDir && item.name === `${run.id}.md`),
      'exactly one report for the run',
    ).toHaveLength(1);
    expect(await getWorkspace(), 'the workspace stays stopped').toMatchObject(stopped);

    // Replay --once re-verifies the same receipt/run and must not enqueue a
    // second run or rewrite the no-clobber receipt.
    const replay = spawnPilot([...commonArgs, '--once'], owner.token);
    pilots.push(replay);
    const replayCode = await withTimeout(replay.completed, 30_000, 'receipt replay', replay.output);
    expect(replayCode, replay.output()).toBe(0);
    expect(replay.output()).toContain(`complete: receipt already present for run ${run.id}`);
    expect(await readFile(receiptFile, 'utf8')).toBe(receiptBytes);
    expect(
      (await newRuns()).map(({ id }) => id),
      'replay does not add a run',
    ).toEqual([run.id]);
    await writeFile(
      test.info().outputPath('manual-local-order-replay.log'),
      replay.output(),
      'utf8',
    );

    const replayedReport = await owner.call(reportUrlPath);
    expect(replayedReport.status, 're-read the durable report after replay').toBe(200);
    const replayedBytes = Buffer.from(await replayedReport.arrayBuffer());
    expect(
      createHash('sha256').update(replayedBytes).digest('hex'),
      'the replay leaves the owner artifact hash unchanged',
    ).toBe(artifactSha256);

    // A tampered raw fixture must fail before any network mutation. There must
    // be no new run and the accepted receipt must remain untouched.
    await writeFile(eventFile, `${SYNTHETIC_ORDER_CSV}tampered\n`, 'utf8');
    const tampered = spawnPilot([...commonArgs, '--once'], owner.token);
    pilots.push(tampered);
    const tamperedCode = await withTimeout(
      tampered.completed,
      30_000,
      'tampered fixture',
      tampered.output,
    );
    expect(tamperedCode, tampered.output()).toBe(1);
    expect(tampered.output()).toContain('event file is not the supported synthetic fixture');
    expect(await readFile(receiptFile, 'utf8')).toBe(receiptBytes);
    expect(
      (await newRuns()).map(({ id }) => id),
      'the tampered fixture does not add a run',
    ).toEqual([run.id]);
    expect(await getWorkspace(), 'the workspace stays stopped').toMatchObject(stopped);
    await writeFile(
      test.info().outputPath('manual-local-order-tampered.log'),
      tampered.output(),
      'utf8',
    );

    // Authenticated same-org peer and other-org accounts must not read the
    // owner's run or artifact. The API collapses personal-workspace ownership
    // to 404 for the peer and rejects the foreign org with 403.
    const peer = await signIn(baseURL, 'viewer@deos.local', 'viewer1234');
    const outsider = await signIn(baseURL, 'other@deos.local', 'other1234');
    expect(peer.user.orgId, 'the peer is in the owner organization').toBe(owner.user.orgId);
    expect(outsider.user.orgId, 'the outsider is in another organization').not.toBe(
      owner.user.orgId,
    );
    for (const [account, expectedStatus, label] of [
      [peer, 404, 'same-org peer'],
      [outsider, 403, 'other-org account'],
    ] as const) {
      for (const [targetPath, target] of [
        [`${runsPath}/${run.id}`, 'run'],
        [reportUrlPath, 'artifact'],
      ] as const) {
        const denied = await account.call(targetPath);
        expect(denied.status, `${label} cannot read the owner ${target}`).toBe(expectedStatus);
      }
    }

    // Only now, after the watch run, receipt replay, and tamper rejection,
    // launch the real browser. Doing it manually (rather than requesting the
    // Playwright browser/page fixture) guarantees that no browser process or
    // context existed during the API-only phase above.
    const chromeExecutable = process.env.DEOS_FORMAL_WORKSPACE_CHROMIUM_EXECUTABLE;
    const chrome = await chromium.launch(
      chromeExecutable ? { executablePath: chromeExecutable } : {},
    );
    let browserVersion = '';
    let browserEvidence: Record<string, unknown> = {};
    // Any agent mutation after the report is validated would be a failure.
    const agentMutations: string[] = [];
    try {
      browserVersion = chrome.version();
      const context = await chrome.newContext({ baseURL, viewport: BROWSER_VIEWPORT });
      context.setDefaultTimeout(15_000);
      try {
        const page = await context.newPage();
        page.on('request', (request) => {
          const method = request.method();
          if (method !== 'POST' && method !== 'PUT' && method !== 'PATCH' && method !== 'DELETE') {
            return;
          }
          const pathname = new URL(request.url()).pathname;
          if (pathname.startsWith('/v1/') && pathname.includes('/agent/')) {
            agentMutations.push(`${method} ${pathname}`);
          }
        });

        // Opening the app calls the product's own ensure-workspace endpoint.
        // It must reuse the exact workspace already under test (HTTP 200), not
        // create a second product workspace after the report was validated.
        const ensuring = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === `${org}/workspaces` &&
            response.request().method() === 'POST',
          { timeout: 60_000 },
        );
        await signInWebOS(page);
        await openFromLaunchpad(page, /^七曜巡星 /);
        const app = page.getByRole('dialog', { name: '七曜巡星', exact: true });
        await expect(app, 'the real owner session opens 七曜巡星').toBeVisible();
        const ensuredResponse = await ensuring;
        expect(
          ensuredResponse.status(),
          'opening the app reuses the existing personal workspace',
        ).toBe(200);
        const ensuredWorkspace = (await ensuredResponse.json()) as ApiWorkspace;
        expect(ensuredWorkspace.id, 'the browser uses the exact tested workspace').toBe(
          workspace.id,
        );

        await openPlanLookup(app, lookupTitle);
        const panel = app.getByRole('region', { name: '计划与运行' });
        await expect(panel, 'the plans and runs panel is visible').toBeVisible();

        const plans = panel.getByRole('list', { name: '已保存的巡星计划' });
        await expect(plans, 'the saved plans list is visible').toBeVisible();
        const planItem = plans.getByRole('listitem').filter({ hasText: 'CSV 汇总' });
        await expect(planItem, 'the saved CSV plan is visible').toHaveCount(1);
        await expect(planItem).toContainText('已暂停');
        await expect(planItem).toContainText(sourcePath);

        const runsList = panel.getByRole('list', { name: '最近的巡星运行' });
        await expect(runsList, 'the recent runs list is visible').toBeVisible();
        const runItem = runsList.getByRole('listitem').filter({ hasText: reportPath });
        await expect(runItem, 'the exact CSV run appears in 最近运行').toHaveCount(1);
        await expect(
          runItem.getByText('已完成', { exact: true }),
          'the product UI shows the exact CSV run as completed',
        ).toBeVisible();
        await expect(runItem).toContainText('CSV 汇总');
        await expect(runItem).toContainText('手动触发');
        await expect(runItem).toContainText('尝试 1 次');
        await expect(runItem, 'the product UI shows the exact report path').toContainText(
          reportPath,
        );
        await expect(runItem, 'no external delivery is shown').not.toContainText('投递：');
        await expect(runItem, 'the run is not failed').not.toContainText('失败');
        expect(
          agentMutations,
          'the owner browser only read plans and runs; it did not enqueue, cancel, or save anything',
        ).toEqual([]);

        // The plans panel exposes the run's artifact path but has no report-open
        // control, so the owner content read above remains the authoritative
        // artifact proof.
        test.info().annotations.push({
          type: 'local-order-report-ui',
          description:
            'The plans panel exposes the exact run artifact path without an open control; the owner content read remains authoritative.',
        });

        const screenshot = await page.screenshot({ fullPage: false });
        await test.info().attach(`local-order-plans-${BROWSER_VIEWPORT.width}.png`, {
          body: screenshot,
          contentType: 'image/png',
        });
        browserEvidence = {
          browser: `chromium/${browserVersion}`,
          viewport: BROWSER_VIEWPORT,
          workspaceReuseStatus: ensuredResponse.status(),
          workspaceId: ensuredWorkspace.id,
          runId: run.id,
          runStatus: '已完成',
          runPath: reportPath,
          artifactSha256,
          agentMutations,
        };
      } finally {
        await context.close();
      }
    } finally {
      await chrome.close();
    }

    const sideEffectsAfterBrowser = await assertNoSideEffects(
      'after replay, tamper, and the owner browser inspection',
    );
    expect(
      (await newRuns()).map(({ id }) => id),
      'the owner browser inspection adds no run',
    ).toEqual([run.id]);
    expect(
      await getWorkspace(),
      'the workspace stays stopped after the browser inspection',
    ).toMatchObject(stopped);

    const evidence =
      `event=${eventId} instance=${instance} node=${node} web=${web} run=${run.id} ` +
      `status=${run.status} attempts=${run.attempts} report=${reportPath} ` +
      `sha256=${artifactSha256} origin=${loopbackOrigin}`;
    const sideEffectEvidence =
      `fixtureDeltas=${JSON.stringify(sideEffectsAfterBrowser.counterDeltas)} ` +
      `newLedgerEntries=${sideEffectsAfterBrowser.added.length} ` +
      `balanceDelta=${sideEffectsAfterBrowser.wallet.balanceMicros - walletBefore.balanceMicros} ` +
      `reserved=${sideEffectsAfterBrowser.wallet.reservedMicros} ` +
      `recipient=${JSON.stringify(run.spec.recipient ?? '')} ` +
      `delivery=${JSON.stringify(run.deliveryStatus ?? '')}`;
    const browserText =
      `chrome=${browserVersion} viewport=${BROWSER_VIEWPORT.width}x${BROWSER_VIEWPORT.height} ` +
      `panel=计划与运行 runStatus=已完成 agentMutations=${agentMutations.length}`;
    test.info().annotations.push({
      type: 'local-order-arrival-evidence',
      description: evidence,
    });
    test.info().annotations.push({
      type: 'local-order-side-effect-evidence',
      description: sideEffectEvidence,
    });
    test.info().annotations.push({
      type: 'local-order-browser-evidence',
      description: browserText,
    });
    console.log(`Local order arrival evidence: ${evidence}`);
    console.log(`Local order zero-side-effect evidence: ${sideEffectEvidence}`);
    console.log(`Local order browser evidence: ${browserText}`);

    // Preserve the side-effect and browser evidence explicitly in the test
    // output directory as well as in the Playwright report. None of this
    // contains a token, environment value, or arbitrary host file.
    const sideEffectDocument = JSON.stringify(
      {
        instance,
        node,
        web,
        runId: run.id,
        runStatus: run.status,
        deliveryStatus: run.deliveryStatus ?? '',
        recipient: run.spec.recipient ?? '',
        fixtureCountsBefore: countsBefore,
        fixtureCountsAfter: sideEffectsAfterBrowser.counts,
        fixtureCounterDeltas: sideEffectsAfterBrowser.counterDeltas,
        newLedgerEntries: sideEffectsAfterBrowser.added,
        walletBefore,
        walletAfter: sideEffectsAfterBrowser.wallet,
      },
      null,
      2,
    );
    const browserDocument = JSON.stringify(browserEvidence, null, 2);
    await writeFile(
      test.info().outputPath('manual-local-order-side-effects.json'),
      sideEffectDocument,
      'utf8',
    );
    await writeFile(
      test.info().outputPath('manual-local-order-browser.json'),
      browserDocument,
      'utf8',
    );

    await test.info().attach('local-order-receipt.json', {
      body: receiptBytes,
      contentType: 'application/json',
    });
    await test.info().attach('local-order-run.json', {
      body: JSON.stringify(run, null, 2),
      contentType: 'application/json',
    });
    await test.info().attach('local-order-report.md', {
      body: markdown,
      contentType: 'text/markdown',
    });
    await test.info().attach('local-order-side-effects.json', {
      body: sideEffectDocument,
      contentType: 'application/json',
    });
    await test.info().attach('local-order-browser.json', {
      body: browserDocument,
      contentType: 'application/json',
    });
    await test.info().attach('local-order-pilot.log', {
      body: watch.output(),
      contentType: 'text/plain',
    });
    await test.info().attach('local-order-replay.log', {
      body: replay.output(),
      contentType: 'text/plain',
    });
    await test.info().attach('local-order-tampered.log', {
      body: tampered.output(),
      contentType: 'text/plain',
    });
  } finally {
    // The disabled plan is left in place because the API has no delete route;
    // each attempt re-points it at a fresh event source.
    for (const running of pilots) {
      if (running.child.exitCode === null && running.child.signalCode === null) {
        running.child.kill();
      }
    }
  }
});
