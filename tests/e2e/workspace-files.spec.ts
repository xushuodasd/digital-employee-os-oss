import { expect, test, type Page } from '@playwright/test';
import { demoUser, mockControlPlane, seedSession } from './api-mock';

const workspacesPath = `/v1/orgs/${demoUser.orgId}/workspaces`;
const personalId = 'file-personal';
const teamId = 'file-team';

function workspace(id: string, kind: 'personal' | 'team') {
  return {
    id,
    orgId: demoUser.orgId,
    kind,
    desiredState: 'stopped',
    observedState: 'stopped',
    generation: 1,
  };
}

async function mockWorkspaceFiles(page: Page) {
  const files = new Map([
    ['tasks/task-demo/output.txt', '这就是七曜任务的产物。'],
    ['资料/notes.txt', '初稿'],
  ]);
  const directories = new Set(['资料', 'tasks', 'tasks/task-demo']);
  const requests: string[] = [];
  const uploads: { method: string; condition: string | undefined }[] = [];
  await page.route(`**${workspacesPath}`, (route) => {
    const method = route.request().method();
    requests.push(method);
    return route.fulfill(
      method === 'POST'
        ? { json: workspace(personalId, 'personal') }
        : { json: { items: [workspace(personalId, 'personal'), workspace(teamId, 'team')] } },
    );
  });
  await page.route(`**${workspacesPath}/**`, (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const [workspaceId, ...operationParts] = url.pathname
      .slice(workspacesPath.length + 1)
      .split('/');
    const operation = operationParts.join('/');
    const path = url.searchParams.get('path') ?? '';
    const method = request.method();
    requests.push(`${workspaceId} ${method} ${operation}`);
    if (!request.headers()['authorization']?.startsWith('Bearer '))
      return route.fulfill({ status: 401 });
    if (workspaceId === teamId && operation === 'files') {
      return route.fulfill({
        json: { items: [{ name: 'team.txt', path: 'team.txt', size: 7, isDir: false }] },
      });
    }
    if (workspaceId !== personalId) return route.fulfill({ status: 404 });
    if (operation === 'files' && method === 'GET') {
      const parent = (entry: string) => entry.split('/').slice(0, -1).join('/');
      const entries = [...directories, ...files.keys()]
        .filter((entry) => parent(entry) === path)
        .map((entry) => ({
          name: entry.split('/').at(-1),
          path: entry,
          size: Buffer.byteLength(files.get(entry) ?? ''),
          isDir: directories.has(entry),
        }));
      return route.fulfill({
        json: { items: entries, usage: { bytes: 48, byteLimit: 268435456 } },
      });
    }
    if (operation === 'files/mkdir' && method === 'POST') {
      const body = request.postDataJSON() as { path: string };
      directories.add(body.path);
      return route.fulfill({ status: 204 });
    }
    if (operation === 'files/rename' && method === 'POST') {
      const body = request.postDataJSON() as { from: string; to: string };
      const content = files.get(body.from);
      if (content === undefined) return route.fulfill({ status: 404 });
      files.delete(body.from);
      files.set(body.to, content);
      return route.fulfill({ status: 204 });
    }
    if (operation === 'files' && method === 'DELETE') {
      files.delete(path);
      return route.fulfill({ status: 204 });
    }
    if (operation === 'content' && method === 'GET') {
      const body = files.get(path);
      return body === undefined
        ? route.fulfill({ status: 404, json: { code: 'FILE_NOT_FOUND' } })
        : route.fulfill({ contentType: 'application/octet-stream', body });
    }
    if (operation === 'content' && (method === 'POST' || method === 'PUT')) {
      if (request.headers()['content-type'] !== 'application/octet-stream')
        return route.fulfill({ status: 400 });
      const condition = request.headers()['if-none-match'];
      uploads.push({ method, condition });
      if ((method === 'POST' || condition === '*') && (files.has(path) || directories.has(path))) {
        return route.fulfill({ status: 412, json: { code: 'FILE_EXISTS' } });
      }
      files.set(path, request.postDataBuffer()?.toString('utf8') ?? '');
      return route.fulfill({ status: 204 });
    }
    return route.fulfill({ status: 404 });
  });
  return { files, requests, uploads };
}

async function openFiles(page: Page) {
  await page
    .getByRole('navigation', { name: '桌面快捷方式' })
    .getByRole('button', { name: '打开文件' })
    .dblclick();
  return page.getByRole('dialog', { name: '文件', exact: true });
}

test('manages real workspace file API paths and confirms replacements without starting a container', async ({
  page,
}) => {
  await mockControlPlane(page);
  await seedSession(page);
  const { files, requests } = await mockWorkspaceFiles(page);
  await page.goto('/console/os');
  const window = await openFiles(page);
  await expect(window.getByRole('button', { name: '资料', exact: true })).toBeVisible();
  await expect(window.getByText('工作区用量 48 B / 256.0 MiB')).toBeVisible();

  await window.getByRole('button', { name: '新建文件夹' }).click();
  const mkdir = page.getByRole('dialog', { name: '新建文件夹' });
  await mkdir.getByLabel('名称').fill('新目录');
  await mkdir.getByRole('button', { name: '新建文件夹' }).click();
  await expect(window.getByRole('button', { name: '新目录', exact: true })).toBeVisible();

  await window.getByRole('button', { name: '资料', exact: true }).dblclick();
  const breadcrumb = window.getByRole('navigation', { name: '目录路径' });
  await expect(breadcrumb.getByRole('button', { name: '资料' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await window.getByRole('button', { name: 'notes.txt' }).click({ button: 'right' });
  const menu = page.getByRole('menu', { name: 'notes.txt菜单' });
  await expect(menu.getByRole('menuitem', { name: '预览' })).toBeFocused();
  await menu.getByRole('menuitem', { name: '重命名' }).click();
  const rename = page.getByRole('dialog', { name: '重命名', exact: true });
  await rename.getByLabel('名称').fill('计划.txt');
  await rename.getByRole('button', { name: '重命名' }).click();
  await expect(window.getByRole('button', { name: '计划.txt' })).toBeVisible();

  const upload = window.locator('input[type=file]');
  await upload.setInputFiles({
    name: '计划.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('覆盖后'),
  });
  const replace = page.getByRole('dialog', { name: '覆盖文件' });
  await expect(replace).toBeVisible();
  expect(files.get('资料/计划.txt')).toBe('初稿');
  await replace.getByRole('button', { name: '覆盖文件' }).click();
  await expect(replace).toBeHidden();
  expect(files.get('资料/计划.txt')).toBe('覆盖后');
  const file = window.getByRole('button', { name: '计划.txt' });
  await file.press('Enter');
  await expect(
    window.getByRole('region', { name: '预览 计划.txt' }).getByText('覆盖后'),
  ).toBeVisible();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    window.getByRole('button', { name: '下载', exact: true }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('计划.txt');

  await file.press('Shift+F10');
  await page.getByRole('menuitem', { name: '删除' }).click();
  const del = page.getByRole('dialog', { name: '删除', exact: true });
  await expect(del.getByText('永久删除「计划.txt」？')).toBeVisible();
  await del.getByRole('button', { name: '删除' }).click();
  await expect(window.getByText('此文件夹为空。')).toBeVisible();
  await breadcrumb.getByRole('button', { name: '工作区' }).click();
  await expect(window.getByRole('button', { name: '新目录', exact: true })).toBeVisible();

  expect(requests).toContain('file-personal GET files');
  expect(requests.filter((request) => request === 'POST')).toHaveLength(1);
  expect(requests.some((request) => request.includes(' start'))).toBe(false);
});

test('asks before replacing a file created after the directory was loaded', async ({ page }) => {
  await mockControlPlane(page);
  await seedSession(page);
  const { files, uploads } = await mockWorkspaceFiles(page);
  await page.goto('/console/os');
  const window = await openFiles(page);
  await window.getByRole('button', { name: '资料', exact: true }).dblclick();
  await expect(window.getByRole('button', { name: 'notes.txt' })).toBeVisible();
  files.set('资料/并发.txt', '另一个用户的文件');

  await window.locator('input[type=file]').setInputFiles({
    name: '并发.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('我的版本'),
  });
  await expect.poll(() => uploads).toEqual([{ method: 'POST', condition: '*' }]);
  const confirmation = page.getByRole('dialog', { name: '覆盖文件' });
  await expect(confirmation).toBeVisible();
  expect(files.get('资料/并发.txt')).toBe('另一个用户的文件');
  await confirmation.getByRole('button', { name: '覆盖文件' }).click();
  await expect(confirmation).toBeHidden();
  expect(uploads).toEqual([
    { method: 'POST', condition: '*' },
    { method: 'PUT', condition: undefined },
  ]);
  expect(files.get('资料/并发.txt')).toBe('我的版本');
});
