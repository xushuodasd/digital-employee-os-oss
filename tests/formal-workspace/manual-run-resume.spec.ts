import { expect, test, type Locator } from '@playwright/test';
import type {
  ApiBillingLedgerEntry,
  ApiBillingWallet,
  ApiCloudAgentPlan,
  ApiCloudAgentPlanInput,
  ApiCloudAgentRun,
  ApiWorkspace,
  ApiWorkspaceFiles,
  LoginResult,
} from '../../apps/shell/src/api/client';
import {
  installOrReuseFromMarket,
  openFromLaunchpad,
  openPlanLookup,
  preparePlanLookup,
  signInWebOS,
} from './webos-fixture';

const instance = process.env.DEOS_FORMAL_SCHEDULED_INSTANCE ?? process.env.DEOS_FORMAL_INSTANCE;
const manualInstance = /^qiyao-scheduled-manual-[a-z0-9-]{1,20}$/;

type Surface = 'policy' | 'xunxing';

const surfaces: Record<Surface, { appId: string; name: string; launchpad: RegExp }> = {
  policy: {
    appId: 'official-policy-intelligence',
    name: '政策、情报员工',
    launchpad: /^政策、情报员工 /,
  },
  xunxing: { appId: 'system-xunxing', name: '七曜巡星', launchpad: /^七曜巡星 / },
};

// The first case keeps the original official-briefing regression. The two
// mixed cases prove the durable hand-off survives switching to the other
// surface after the same-tab reload, in both directions.
const transitions = [
  { title: '政策 → 政策', start: 'policy' as const, recover: 'policy' as const },
  { title: '政策 → 巡星', start: 'policy' as const, recover: 'xunxing' as const },
  { title: '巡星 → 政策', start: 'xunxing' as const, recover: 'policy' as const },
];

function caller(baseURL: string, token?: string) {
  return (path: string, method = 'GET', body?: unknown) =>
    fetch(new URL(path, baseURL), {
      method,
      headers: {
        ...(token && { Authorization: `Bearer ${token}` }),
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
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

for (const transition of transitions) {
  test(`a ${transition.title} manual run whose response is lost resumes in the same tab without a duplicate`, async ({
    page,
    baseURL,
  }) => {
    test.skip(
      !instance || !manualInstance.test(instance),
      'Use the isolated qiyao-scheduled-manual-* mocked stack.',
    );
    test.setTimeout(230_000);
    expect(instance).toMatch(manualInstance);
    if (!baseURL) throw new Error('Missing formal WebOS URL.');
    const nodeURL = process.env.DEOS_WORKSPACE_E2E_NODE_URL;
    if (!nodeURL) throw new Error('Missing formal node URL.');
    for (const origin of [baseURL, nodeURL]) {
      const url = new URL(origin);
      expect(url.protocol, 'the mocked stack must be plain loopback HTTP').toBe('http:');
      expect(url.hostname, 'the mocked stack must use the exact 127.0.0.1 host').toBe('127.0.0.1');
    }

    // Deliberately unrelated to the fixture feed, so the worker writes the
    // deterministic no-news receipt without a vendor call, mail, or charge.
    // Per-case randomness keeps the synthetic topic and derived artifact path
    // from colliding with runs left by an earlier case in the shared workspace.
    const topic = `量子航海观测日志 ${transition.start}-${transition.recover} ${Date.now()} ${Math.random()
      .toString(36)
      .slice(2, 8)}`;

    const owner = await signIn(baseURL, 'demo@deos.local', 'demo1234');
    const org = `/v1/orgs/${owner.user.orgId}`;
    const prepared = await owner.call(`${org}/workspaces`, 'POST', { kind: 'personal' });
    expect([200, 201]).toContain(prepared.status);
    const workspace = (await prepared.json()) as ApiWorkspace;
    const workspacePath = `${org}/workspaces/${workspace.id}`;
    const planPath = `${workspacePath}/agent/plans/daily-brief`;
    const runsPath = `${workspacePath}/agent/runs`;
    const stopped = { desiredState: 'stopped', observedState: 'stopped' };

    const getRuns = async () =>
      (
        await read<{ items: ApiCloudAgentRun[] }>(
          await owner.call(`${runsPath}?skill=daily-brief`),
          'runs',
        )
      ).items;
    const getWorkspace = async () =>
      read<ApiWorkspace>(await owner.call(workspacePath), 'personal workspace');
    const getWallet = async () =>
      read<ApiBillingWallet>(await owner.call(`${org}/billing/wallet`), 'wallet');
    const getCharges = async () =>
      (
        await read<{ items: ApiBillingLedgerEntry[] }>(
          await owner.call(`${org}/billing/ledger`),
          'ledger',
        )
      ).items.filter((entry) => entry.model === 'formal-brief' && entry.entryType === 'charge');
    const listAgentRunFiles = async () => {
      const response = await owner.call(`${workspacePath}/files?path=agent-runs`);
      if (response.status === 404) return [];
      return (await read<ApiWorkspaceFiles>(response, 'agent run files')).items;
    };

    // Actual 0.48 owner-authenticated, workspace-scoped daily-brief plan. The
    // disabled state keeps the scheduled queue quiet; the blank recipient turns
    // delivery off, and the synthetic topic cannot match the mocked RSS feed.
    const planInput: ApiCloudAgentPlanInput = {
      enabled: false,
      time: '08:00',
      timezone: 'UTC',
      weekdays: [],
      spec: { topic, recipient: '' },
    };
    const { plan } = await read<{ plan: ApiCloudAgentPlan }>(
      await owner.call(planPath, 'PUT', planInput),
      'save the owner-scoped daily-brief plan',
    );
    expect(plan).toMatchObject({
      orgId: owner.user.orgId,
      ownerId: owner.user.id,
      workspaceId: workspace.id,
      skill: 'daily-brief',
      enabled: false,
      spec: { topic },
    });
    expect(plan.spec.recipient ?? '', 'blank recipient disables mail').toBe('');

    expect(await getWorkspace()).toMatchObject(stopped);
    const lookupTitle =
      transition.start === 'xunxing' || transition.recover === 'xunxing'
        ? await preparePlanLookup(baseURL, owner.token, workspacePath)
        : '';
    const previousRuns = await getRuns();
    const filesBefore = await listAgentRunFiles();
    const chargesBefore = await getCharges();
    const chargeIdsBefore = new Set(chargesBefore.map(({ id }) => id));
    const balanceBefore = (await getWallet()).balanceMicros;

    type RunRequest = {
      skill?: string;
      expectedPlan?: { enabled?: boolean; spec?: { topic?: string; recipient?: string } };
    };
    let accepted: { status: number; run: ApiCloudAgentRun; key: string } | undefined;
    // Keep the credential-bearing header in memory only; record booleans so a
    // failed assertion cannot print the owner bearer token.
    let firstAuthorization: string | undefined;
    const postAuthEvidence: { bearer: boolean; sameSession: boolean }[] = [];
    const postKeys: string[] = [];
    let firstRequest: RunRequest | undefined;
    let resolveLost!: () => void;
    const responseLost = new Promise<void>((resolve) => {
      resolveLost = resolve;
    });
    let interceptNextPost = true;
    let resolveFailed!: () => void;
    const transportFailed = new Promise<void>((resolve) => {
      resolveFailed = resolve;
    });
    page.on('requestfailed', (request) => {
      if (request.method() === 'POST' && request.url().endsWith(`${workspacePath}/agent/runs`)) {
        resolveFailed();
      }
    });

    await page.route(
      (url) => url.pathname.endsWith(`${workspacePath}/agent/runs`) && url.search === '',
      async (route) => {
        const request = route.request();
        if (request.method() !== 'POST') {
          await route.continue();
          return;
        }
        const authorization = request.headers()['authorization'] ?? '';
        if (firstAuthorization === undefined) firstAuthorization = authorization;
        postAuthEvidence.push({
          bearer: /^Bearer \S+$/.test(authorization),
          sameSession: authorization === firstAuthorization,
        });
        postKeys.push(request.headers()['idempotency-key'] ?? '');
        if (!interceptNextPost) {
          await route.continue();
          return;
        }
        interceptNextPost = false;
        try {
          firstRequest = request.postDataJSON() as RunRequest;
          // Forward the owner's real POST and record the backend receipt. The
          // run recorded below is therefore real, never a fulfilled fake.
          const response = await route.fetch();
          accepted = {
            status: response.status(),
            run: (await response.json()) as ApiCloudAgentRun,
            key: postKeys[0] ?? '',
          };
        } finally {
          // The backend already accepted the request; the browser still sees a
          // lost transport, which is what the resume path must recover from.
          await route.abort('failed').catch(() => undefined);
          resolveLost();
        }
      },
    );

    try {
      // The API sign-in above only yields a token for this test's fetch calls;
      // the browser needs its own session before the installed app is opened.
      await signInWebOS(page);

      let started: Locator;
      if (transition.start === 'policy') {
        started = await installOrReuseFromMarket(page, surfaces.policy.name);
        await expect(started.getByLabel('关注主题')).toHaveValue(topic);
        await started.getByRole('button', { name: '立即生成', exact: true }).click();
      } else {
        // 七曜巡星 is an always-present personal system app, so it is opened
        // directly from the launchpad instead of the market installer.
        await openFromLaunchpad(page, surfaces.xunxing.launchpad);
        started = page.getByRole('dialog', { name: surfaces.xunxing.name, exact: true });
        const plans = started.getByRole('region', { name: '计划与运行', exact: true });
        await openPlanLookup(started, lookupTitle);
        await expect(
          plans
            .getByRole('list', { name: '已保存的巡星计划', exact: true })
            .getByRole('listitem')
            .filter({ hasText: `主题：${topic}` }),
          'the generic plans view shows the exact saved plan',
        ).toHaveCount(1);
        await plans.getByRole('button', { name: '立即运行每日简报', exact: true }).click();
      }
      await responseLost;
      await transportFailed;

      const receipt = accepted;
      if (!receipt) {
        throw new Error('The routed manual run POST did not produce an accepted receipt.');
      }
      expect(receipt.status, 'the real backend accepted the manual run').toBe(202);
      expect(receipt.run.status, 'the original receipt reports the queued run').toBe('queued');
      expect(receipt.key).not.toBe('');
      expect(
        postAuthEvidence[0]?.bearer,
        'the intercepted POST carries the owner browser session',
      ).toBe(true);
      expect(postKeys[0]).toBe(receipt.key);
      expect(firstRequest).toMatchObject({ skill: 'daily-brief' });
      // API 0.48 always sends the one-shot plan guard: the paused,
      // blank-recipient owner snapshot saved above. It is required, not optional.
      expect(
        firstRequest?.expectedPlan,
        'the interrupted POST carries the 0.48 plan guard',
      ).toMatchObject({ enabled: false, spec: { topic } });
      expect(firstRequest?.expectedPlan?.spec?.recipient ?? '').toBe('');
      expect(receipt.run).toMatchObject({
        skill: 'daily-brief',
        trigger: 'manual',
        orgId: owner.user.orgId,
        ownerId: owner.user.id,
        workspaceId: workspace.id,
        spec: { topic },
      });
      expect(receipt.run.spec.recipient ?? '').toBe('');
      expect(receipt.run.clientKey).toBe(receipt.key);

      // The accepted run is already the durable backend row, while the browser
      // deliberately lost its response.
      expect((await getRuns()).find(({ id }) => id === receipt.run.id)).toMatchObject({
        id: receipt.run.id,
        clientKey: receipt.key,
        trigger: 'manual',
      });

      // Wait until the interrupted action has persisted its key in the real
      // sessionStorage for this tab, independent of which surface started it.
      await expect
        .poll(
          () =>
            page.evaluate((key) => {
              for (let index = 0; index < sessionStorage.length; index += 1) {
                const storageKey = sessionStorage.key(index);
                if (storageKey && (sessionStorage.getItem(storageKey) ?? '').includes(key)) {
                  return true;
                }
              }
              return false;
            }, receipt.key),
          { timeout: 20_000 },
        )
        .toBe(true);

      // Let the real worker finish the accepted run so the same-tab reopen
      // observes the durable succeeded state it must adopt from server history.
      await expect
        .poll(async () => (await getRuns()).find(({ id }) => id === receipt.run.id)?.status, {
          timeout: 90_000,
        })
        .toBe('succeeded');

      // The desktop layout is persisted in localStorage and restored on reload.
      // Close the starting surface and wait for the debounced save so the
      // reload cannot reopen it and consume the intent before the recovery
      // surface gets the chance to adopt the same key.
      await started.getByRole('button', { name: '关闭', exact: true }).click();
      await expect(started).toBeHidden();
      await expect
        .poll(
          () =>
            page.evaluate((appId) => {
              for (let index = 0; index < localStorage.length; index += 1) {
                const key = localStorage.key(index);
                if (!key) continue;
                try {
                  const parsed = JSON.parse(localStorage.getItem(key) ?? '') as {
                    version?: number;
                    windows?: { appId?: string }[];
                  };
                  if (
                    parsed?.version === 1 &&
                    Array.isArray(parsed.windows) &&
                    parsed.windows.some((win) => win.appId === appId)
                  ) {
                    return false;
                  }
                } catch {
                  // Ignore unrelated localStorage entries.
                }
              }
              return true;
            }, surfaces[transition.start].appId),
          { timeout: 10_000 },
        )
        .toBe(true);

      // Record only the post-reload run-history requests. Recovery must read
      // (GET) the scoped history and must never re-POST the accepted run.
      const recoveryRequests: { method: string }[] = [];
      page.on('request', (request) => {
        const raw = request.url();
        if (!raw.startsWith('http:')) return;
        if (new URL(raw).pathname.endsWith(`${workspacePath}/agent/runs`)) {
          recoveryRequests.push({ method: request.method() });
        }
      });

      // Reload the same tab (not a new context), then reopen the other surface.
      await page.reload();
      await expect(page.locator('.dock-launchpad')).toBeVisible();

      let reopened: Locator;
      if (transition.recover === 'policy') {
        // The official app may not have been installed by a 巡星-origin case;
        // the installer is a safe no-op when it already is.
        reopened = await installOrReuseFromMarket(page, surfaces.policy.name);
      } else {
        await openFromLaunchpad(page, surfaces.xunxing.launchpad);
        reopened = page.getByRole('dialog', { name: surfaces.xunxing.name, exact: true });
      }
      await expect(reopened).toBeVisible();

      if (transition.recover === 'policy') {
        await expect(
          reopened.getByText('已恢复上次手动运行的状态：已完成。', { exact: true }),
          'the same-tab reopen adopts the accepted run from server history',
        ).toBeVisible();
        await expect(
          reopened.getByRole('button', { name: '恢复上次运行' }),
          'a recovered receipt never offers a duplicate resume POST',
        ).toHaveCount(0);

        const latest = reopened.getByRole('region', { name: '最近运行结果', exact: true });
        await expect(latest).toHaveAttribute('data-status', 'succeeded');
        await expect(latest).toContainText(topic);
        await expect(latest).toContainText('已完成');
        await expect(latest).toContainText('手动触发');
        await expect(latest.getByRole('button', { name: '查看最近简报' })).toHaveAttribute(
          'data-policy-run-id',
          receipt.run.id,
        );
      } else {
        await openPlanLookup(reopened, lookupTitle);
        const plans = reopened.getByRole('region', { name: '计划与运行', exact: true });
        await expect(
          plans.getByText('已恢复上次手动运行的状态（每日简报：已完成）。', { exact: true }),
          'the generic plans surface adopts the accepted run from server history',
        ).toBeVisible();
        await expect(
          plans.getByRole('button', { name: '恢复上次运行每日简报' }),
          'a recovered receipt never offers a duplicate resume POST',
        ).toHaveCount(0);

        // The generic DOM shows the completed status and artifact path but not
        // the run UUID or client key; those are confirmed below through the
        // owner-scoped API rather than by adding hidden identifiers to the UI.
        const adoptedRun = plans
          .getByRole('list', { name: '最近的巡星运行', exact: true })
          .getByRole('listitem')
          .filter({ hasText: `agent-runs/${receipt.run.id}.md` });
        await expect(adoptedRun).toHaveCount(1);
        await expect(adoptedRun.getByText('已完成', { exact: true })).toBeVisible();
        await expect(adoptedRun.getByText('手动触发', { exact: true })).toBeVisible();

        // The owner scope contains exactly the one plan this case saved, and
        // the visible plans list shows only that plan's exact synthetic topic.
        const savedPlans = await read<{ items: ApiCloudAgentPlan[] }>(
          await owner.call(`${workspacePath}/agent/plans`),
          'owner-scoped plans',
        );
        const scopedPlans = savedPlans.items.filter(
          (item) =>
            item.skill === 'daily-brief' &&
            item.orgId === owner.user.orgId &&
            item.workspaceId === workspace.id &&
            item.ownerId === owner.user.id,
        );
        expect(scopedPlans, 'the owner scope has exactly one daily-brief plan').toHaveLength(1);
        expect(scopedPlans[0]).toMatchObject({ spec: { topic } });
        await expect(
          plans
            .getByRole('list', { name: '已保存的巡星计划', exact: true })
            .getByRole('listitem')
            .filter({ hasText: `主题：${topic}` }),
        ).toHaveCount(1);
      }

      let recovered: ApiCloudAgentRun | undefined;
      await expect
        .poll(
          async () => {
            recovered = (await getRuns()).find(({ id }) => id === receipt.run.id);
            return recovered?.status;
          },
          { timeout: 90_000 },
        )
        .toBe('succeeded');
      const restored = recovered;
      if (!restored) throw new Error('The accepted manual run disappeared from real history.');
      expect(restored.id, 'resume recovered the original run id').toBe(receipt.run.id);
      expect(restored.clientKey, 'resume recovered the original idempotency key').toBe(receipt.key);
      expect(restored.orgId).toBe(owner.user.orgId);
      expect(restored.ownerId).toBe(owner.user.id);

      // The reopen adopts the receipt and must not resend it: exactly the one
      // interrupted POST was made, with the accepted idempotency key.
      expect(postKeys, 'the same-tab recovery created no additional POST').toEqual([receipt.key]);
      expect(
        postAuthEvidence.every(({ bearer, sameSession }) => bearer && sameSession),
        'the only POST carries the owner bearer session',
      ).toBe(true);
      expect(
        recoveryRequests.filter(({ method }) => method === 'GET').length,
        'the recovery reads the scoped run history',
      ).toBeGreaterThan(0);
      expect(
        recoveryRequests.filter(({ method }) => method !== 'GET'),
        'the recovery only reads history and never re-POSTs a run',
      ).toEqual([]);

      const finalRuns = await getRuns();
      const created = finalRuns.filter(
        (run) => !previousRuns.some((previous) => previous.id === run.id),
      );
      expect(created, 'exactly one manual run was created by the interrupted action').toHaveLength(
        1,
      );
      expect(created[0]).toMatchObject({
        id: receipt.run.id,
        clientKey: receipt.key,
        trigger: 'manual',
        status: 'succeeded',
        orgId: owner.user.orgId,
        ownerId: owner.user.id,
        workspaceId: workspace.id,
        skill: 'daily-brief',
        spec: { topic },
      });
      expect(
        finalRuns.filter(
          (run) =>
            run.id === receipt.run.id &&
            run.orgId === owner.user.orgId &&
            run.workspaceId === workspace.id &&
            run.ownerId === owner.user.id &&
            run.trigger === 'manual',
        ),
        'the run list contains exactly one scope-filtered manual run',
      ).toHaveLength(1);

      const filesAfter = await listAgentRunFiles();
      const newFiles = filesAfter.filter(
        (file) => !filesBefore.some((previous) => previous.name === file.name),
      );
      expect(newFiles, 'exactly one durable artifact').toHaveLength(1);
      expect(newFiles[0]).toMatchObject({ name: `${receipt.run.id}.md`, isDir: false });

      const result = restored.result as { path?: string } | undefined;
      expect(result?.path).toBe(`agent-runs/${receipt.run.id}.md`);
      const artifactPath = `${workspacePath}/content?path=${encodeURIComponent(result?.path ?? '')}`;
      const artifact = await owner.call(artifactPath);
      expect(artifact.status, 'read the recovered artifact').toBe(200);
      const markdown = Buffer.from(await artifact.arrayBuffer()).toString('utf8');
      expect(markdown).toContain(topic);
      expect(markdown).toContain('已检查新闻源，未发现与当前主题匹配的新闻。');
      expect(markdown).not.toContain('巡星验收通讯');

      const newCharges = (await getCharges()).filter((charge) => !chargeIdsBefore.has(charge.id));
      expect(newCharges, 'the no-news run and its resume create no charge').toHaveLength(0);
      expect(await getWallet()).toMatchObject({
        balanceMicros: balanceBefore,
        reservedMicros: 0,
      });
      expect(await getWorkspace()).toMatchObject(stopped);
    } finally {
      await owner.call(planPath, 'PUT', { ...planInput, enabled: false }).catch(() => undefined);
    }
  });
}
