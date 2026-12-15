import { expect, test, type Page } from '@playwright/test';
import type {
  ApiEmployee,
  ApiEmployeeInput,
  ApiEmployeeRun,
} from '../../apps/shell/src/api/client';
import { demoUser, mockControlPlane, seedSession } from './api-mock';

const DESKTOP_KEY = `deos.desktop.v2:${encodeURIComponent(demoUser.orgId)}:${encodeURIComponent(demoUser.id)}`;

const EMPLOYEE_NAME = '标讯巡检员';
const EMPLOYEE_INSTRUCTION = '检索最近的 AI、政务云标讯，按匹配度给出 3 条重点机会。';
const RUN_INPUT = '只看华东区域的标讯。';
const RUN_OUTPUT = '已完成本次巡检：3 条高匹配标讯，建议优先跟进政务云 AI 中台项目。';

async function seedDesktopPreferences(
  page: Page,
  preferences: { welcomeSeen?: boolean },
): Promise<void> {
  await page.addInitScript(
    ({ key, value }) => {
      window.localStorage.setItem(key, JSON.stringify({ version: 1, ...value }));
    },
    { key: DESKTOP_KEY, value: preferences },
  );
}

type EmployeeBodies = {
  create?: ApiEmployeeInput;
  run?: { input: string };
};

/**
 * Drives the employee endpoints with an in-test state so the spec controls the
 * empty state, the created employee and its runs. Registered after
 * `mockControlPlane`, whose later route takes precedence.
 */
async function mockEmployeeState(page: Page): Promise<EmployeeBodies> {
  const employees: ApiEmployee[] = [];
  const runs: ApiEmployeeRun[] = [];
  const bodies: EmployeeBodies = {};
  let sequence = 1;
  const now = () => new Date().toISOString();
  const decorate = (employee: ApiEmployee): ApiEmployee => {
    const employeeRuns = runs.filter((run) => run.employeeId === employee.id);
    const succeeded = employeeRuns.filter((run) => run.status === 'succeeded').length;
    return {
      ...employee,
      todayRuns: employeeRuns.length,
      todaySucceeded: succeeded,
      successRate: employeeRuns.length > 0 ? (succeeded / employeeRuns.length) * 100 : 0,
      todayCostMicros: employeeRuns.reduce((total, run) => total + run.costMicros, 0),
      lastRunStatus: employeeRuns[0]?.status,
    };
  };
  const summarize = () => {
    const succeeded = runs.filter((run) => run.status === 'succeeded').length;
    return {
      todayRuns: runs.length,
      todaySucceeded: succeeded,
      successRate: runs.length > 0 ? (succeeded / runs.length) * 100 : 0,
      todayCostMicros: runs.reduce((total, run) => total + run.costMicros, 0),
      activeEmployees: employees.filter((employee) => employee.enabled).length,
      totalEmployees: employees.length,
    };
  };

  await page.route(/\/v1\/orgs\/[^/]+\/employees/, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const method = request.method();
    const segments = path.split('/').slice(5);

    if (segments.length === 0) {
      if (method === 'GET') {
        await route.fulfill({ json: { items: employees.map(decorate) } });
        return;
      }
      if (method === 'POST') {
        const body = request.postDataJSON() as ApiEmployeeInput;
        bodies.create = body;
        const timestamp = now();
        const employee: ApiEmployee = {
          ...body,
          id: `employee-test-${sequence++}`,
          orgId: demoUser.orgId,
          ownerId: demoUser.id,
          createdAt: timestamp,
          updatedAt: timestamp,
          todayRuns: 0,
          todaySucceeded: 0,
          successRate: 0,
          todayCostMicros: 0,
        };
        employees.push(employee);
        await route.fulfill({ status: 201, json: decorate(employee) });
        return;
      }
    }

    if (segments.length === 1 && segments[0] === 'summary' && method === 'GET') {
      await route.fulfill({ json: summarize() });
      return;
    }

    if (segments.length === 2 && segments[1] === 'run' && method === 'POST') {
      const employee = employees.find((item) => item.id === segments[0]);
      if (!employee) {
        await route.fulfill({ status: 404, json: { code: 'EMPLOYEE_NOT_FOUND' } });
        return;
      }
      const body = request.postDataJSON() as { input?: string };
      bodies.run = { input: body.input ?? '' };
      const timestamp = now();
      const run: ApiEmployeeRun = {
        id: `employee-run-test-${sequence++}`,
        employeeId: employee.id,
        employeeName: employee.name,
        trigger: 'manual',
        status: 'succeeded',
        input: (body.input ?? '').trim() || employee.instruction,
        output: RUN_OUTPUT,
        promptTokens: 180,
        completionTokens: 90,
        costMicros: 720,
        steps: [
          {
            at: timestamp,
            kind: 'tool',
            tool: 'bids.search',
            status: 'executed',
            detail: '返回 3 条结果',
          },
        ],
        traceId: 'e2e-employee-run-new',
        requestedBy: demoUser.id,
        startedAt: timestamp,
        finishedAt: timestamp,
        createdAt: timestamp,
      };
      runs.unshift(run);
      employee.lastRunAt = timestamp;
      await route.fulfill({ status: 202, json: run });
      return;
    }

    if (segments.length === 2 && segments[1] === 'runs' && method === 'GET') {
      await route.fulfill({
        json: { items: runs.filter((run) => run.employeeId === segments[0]) },
      });
      return;
    }

    if (segments.length === 1 && method === 'PUT') {
      const index = employees.findIndex((employee) => employee.id === segments[0]);
      if (index >= 0) {
        const body = request.postDataJSON() as ApiEmployeeInput;
        employees[index] = { ...employees[index]!, ...body, updatedAt: now() };
        await route.fulfill({ json: decorate(employees[index]!) });
        return;
      }
    }

    if (segments.length === 1 && method === 'DELETE') {
      const index = employees.findIndex((employee) => employee.id === segments[0]);
      if (index >= 0) {
        employees.splice(index, 1);
      }
      await route.fulfill({ status: 204, body: '' });
      return;
    }

    await route.fulfill({
      status: 404,
      json: { code: 'NOT_FOUND', message: `unmocked ${method} ${path}` },
    });
  });

  await page.route(/\/v1\/orgs\/[^/]+\/employee-runs\/[^/]+$/, async (route) => {
    const runId = new URL(route.request().url()).pathname.split('/').at(-1);
    const run = runs.find((item) => item.id === runId);
    if (!run) {
      await route.fulfill({ status: 404, json: { code: 'EMPLOYEE_RUN_NOT_FOUND' } });
      return;
    }
    await route.fulfill({ json: run });
  });

  return bodies;
}

test('creates, runs and reviews a digital employee', async ({ page }) => {
  await mockControlPlane(page);
  const bodies = await mockEmployeeState(page);
  await seedSession(page);
  await seedDesktopPreferences(page, { welcomeSeen: true });
  await page.goto('/console/os');

  await page.locator('.dock-launchpad').click({ force: true });
  const launchpad = page.getByRole('region', { name: '启动台' });
  await launchpad.getByRole('button', { name: /^数字员工 / }).click();

  const app = page.getByRole('dialog', { name: '数字员工' });
  await expect(app).toBeVisible();

  await app.getByRole('button', { name: '创建第一个数字员工' }).click();
  await app.getByLabel('名称').fill(EMPLOYEE_NAME);
  await app.getByLabel('模型').fill('deos-fast');
  await app.getByLabel('任务指令').fill(EMPLOYEE_INSTRUCTION);
  await app.getByRole('button', { name: '保存', exact: true }).click();

  const card = app.getByRole('article', { name: EMPLOYEE_NAME });
  await expect(card).toBeVisible();
  expect(bodies.create).toMatchObject({
    name: EMPLOYEE_NAME,
    roleTitle: '',
    description: '',
    model: 'deos-fast',
    systemPrompt: '',
    instruction: EMPLOYEE_INSTRUCTION,
    tools: [],
    schedule: '',
    timezone: 'Asia/Shanghai',
    enabled: true,
  });

  await card.getByRole('button', { name: '立即运行' }).click();
  await card.getByLabel('本次输入').fill(RUN_INPUT);
  await card.getByRole('button', { name: '开始运行' }).click();
  await expect(app.getByText('已提交运行，状态会自动刷新。')).toBeVisible();
  expect(bodies.run).toEqual({ input: RUN_INPUT });

  await card.getByRole('button', { name: '运行记录' }).click();
  const runsView = app.getByRole('region', { name: '运行记录' });
  await expect(runsView).toBeVisible();
  const runCard = runsView.getByRole('article').first();
  await expect(runCard.getByText('成功', { exact: true })).toBeVisible();
  await runCard.getByRole('button', { name: '详情' }).click();
  await expect(runCard.getByText(RUN_OUTPUT)).toBeVisible();
});
