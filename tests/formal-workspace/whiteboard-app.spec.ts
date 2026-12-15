import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test, type Locator, type Page } from '@playwright/test';
import type { ApiCollaborationRoom, LoginResult } from '../../apps/shell/src/api/client';
import {
  installFromMarket,
  installOrReuseFromMarket,
  openFromLaunchpad,
  signInWebOS,
} from './webos-fixture';

test.skip(!process.env.DEOS_FORMAL_SCHEDULED_INSTANCE, 'Use the isolated formal launcher.');
test.use({ actionTimeout: 15_000 });

function waitForResponse(page: Page, path: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE') {
  return page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === path && response.request().method() === method,
  );
}

async function openBoard(page: Page) {
  await openFromLaunchpad(page, /^共享白板 /);
  return page.getByRole('dialog', { name: '共享白板', exact: true });
}

// Convert board coordinates through the live SVG transform, including any aspect-ratio padding.
function boardPoint(canvas: Locator, xFraction: number, yFraction: number) {
  return canvas.evaluate(
    (element, { xFraction, yFraction }) => {
      if (!(element instanceof SVGSVGElement)) throw new Error('Expected an SVG canvas.');
      const transform = element.getScreenCTM();
      if (!transform) throw new Error('Whiteboard has no screen transform.');
      const { x, y, width, height } = element.viewBox.baseVal;
      const point = new DOMPoint(x + width * xFraction, y + height * yFraction);
      const screen = point.matrixTransform(transform);
      return { x: screen.x, y: screen.y };
    },
    { xFraction, yFraction },
  );
}

test('shares an exported room board, preserves a stale draft and revokes the open board', async ({
  browser,
  baseURL,
  page,
}) => {
  const signingIn = waitForResponse(page, '/v1/auth/login', 'POST');
  await signInWebOS(page);
  const ownerLogin = await signingIn;
  expect(ownerLogin.status()).toBe(200);
  const { user: owner } = (await ownerLogin.json()) as LoginResult;
  const roomsPath = `/v1/orgs/${owner.orgId}/collaboration-rooms`;

  const roomName = `白板本地验收 ${randomUUID().slice(0, 8)}`;
  const roomApp = await installOrReuseFromMarket(page, '人机协作室');
  await roomApp.getByLabel('房间名称').fill(roomName);
  const creating = waitForResponse(page, roomsPath, 'POST');
  await roomApp.getByRole('button', { name: '创建房间' }).click();
  const created = await creating;
  expect(created.status()).toBe(201);
  const { room } = (await created.json()) as { room: ApiCollaborationRoom };
  expect(room.ownerId).toBe(owner.id);
  const roomPath = `${roomsPath}/${room.id}`;
  const whiteboardPath = `${roomPath}/whiteboard`;

  const ownerPage = await page.context().newPage();
  await ownerPage.goto('/console/os');
  const ownerApp = await installFromMarket(ownerPage, '共享白板');
  const ownerBoard = ownerApp.getByRole('region', { name: `${roomName} 白板` });
  const roomButton = (app: Locator) => app.getByRole('button', { name: roomName, exact: true });
  const tools = ownerBoard.getByRole('group', { name: '绘图工具' });
  const canvas = ownerBoard.getByRole('application', { name: /^白板画布/ });
  const boardTitle = '交付流程 <共享>';
  const note = '核对资料';
  const node = '组长确认';
  await roomButton(ownerApp).click();
  await ownerBoard.getByRole('textbox', { name: '白板标题' }).fill(boardTitle);

  await test.step('draw, drag, connect, save and export from the installed whiteboard', async () => {
    await tools.getByRole('button', { name: '便签', exact: true }).click();
    const notePoint = await boardPoint(canvas, 0.25, 0.35);
    await ownerPage.mouse.click(notePoint.x, notePoint.y);
    await ownerBoard.getByLabel('便签文字').fill(note);
    const noteLabel = canvas.getByText(note, { exact: true });
    await expect(noteLabel).toBeVisible();
    const originalBox = await noteLabel.boundingBox();
    if (!originalBox) throw new Error('The note has no visible bounds.');

    await tools.getByRole('button', { name: '选择', exact: true }).click();
    const dragX = originalBox.x + originalBox.width / 2;
    const dragY = originalBox.y + originalBox.height / 2;
    await ownerPage.mouse.move(dragX, dragY);
    await ownerPage.mouse.down();
    await ownerPage.mouse.move(dragX + 64, dragY + 32, { steps: 5 });
    await ownerPage.mouse.up();
    await expect
      .poll(async () => (await noteLabel.boundingBox())?.x ?? 0)
      .toBeGreaterThan(originalBox.x + 40);

    await tools.getByRole('button', { name: '节点', exact: true }).click();
    const nodePoint = await boardPoint(canvas, 0.72, 0.55);
    await ownerPage.mouse.click(nodePoint.x, nodePoint.y);
    await ownerBoard.getByLabel('节点名称').fill(node);
    await tools.getByRole('button', { name: '连线', exact: true }).click();
    await noteLabel.click();
    await canvas.getByText(node, { exact: true }).click();
    await expect(canvas.locator('line[marker-end]')).toHaveCount(1);

    const saving = waitForResponse(ownerPage, whiteboardPath, 'PUT');
    await ownerBoard.getByRole('button', { name: '保存到房间' }).click();
    const saved = await saving;
    expect(saved.status()).toBe(200);
    expect(await saved.json()).toMatchObject({ revision: 1, data: { title: boardTitle } });
    await expect(ownerBoard.getByText('修订 1 · 已同步')).toBeVisible();

    const downloading = ownerPage.waitForEvent('download');
    await ownerBoard.getByRole('button', { name: '导出 SVG' }).click();
    const download = await downloading;
    expect(download.suggestedFilename()).toMatch(/\.svg$/);
    const svg = await readFile(await download.path(), 'utf8');
    const exported = await ownerPage.evaluate((markup) => {
      const doc = new DOMParser().parseFromString(markup, 'image/svg+xml');
      return {
        root: doc.documentElement.localName,
        title: doc.querySelector('title')?.textContent,
        labels: Array.from(doc.querySelectorAll('text'), (label) => label.textContent),
        connections: doc.querySelectorAll('line[marker-end]').length,
      };
    }, svg);
    expect(exported).toEqual({
      root: 'svg',
      title: boardTitle,
      labels: expect.arrayContaining([note, node]),
      connections: 1,
    });
  });

  const peerContext = await browser.newContext({ baseURL, viewport: { width: 1440, height: 900 } });
  try {
    const peerPage = await peerContext.newPage();
    await peerPage.goto('/console/os');
    await peerPage.getByLabel('邮箱').fill('viewer@deos.local');
    await peerPage.getByLabel('密码').fill('viewer1234');
    const peerSigningIn = waitForResponse(peerPage, '/v1/auth/login', 'POST');
    await peerPage.getByRole('button', { name: '登录', exact: true }).click();
    const peerLogin = await peerSigningIn;
    expect(peerLogin.status()).toBe(200);
    const { user: peer } = (await peerLogin.json()) as LoginResult;
    expect(peer.orgId).toBe(owner.orgId);
    expect(peer.id).not.toBe(owner.id);
    await expect(peerPage.locator('.dock-launchpad')).toBeVisible();
    const listing = waitForResponse(peerPage, roomsPath, 'GET');
    const peerApp = await openBoard(peerPage);
    const initialRooms = await listing;
    expect(initialRooms.status()).toBe(200);
    expect((await initialRooms.json()).rooms).not.toContainEqual(
      expect.objectContaining({ id: room.id }),
    );
    await expect(roomButton(peerApp)).toHaveCount(0);

    const peerBoard = peerApp.getByRole('region', { name: `${roomName} 白板` });
    const peerTitle = peerBoard.getByRole('textbox', { name: '白板标题' });
    const removePeer = roomApp.getByRole('button', { name: `移除 ${peer.displayName}` });
    await test.step('a newly admitted peer reads the persisted drawing in a separate context', async () => {
      await roomApp.getByRole('button', { name: '添加成员' }).click();
      const directory = roomApp.getByLabel('组织成员');
      await expect(directory.getByRole('option', { name: peer.displayName })).toHaveCount(1);
      await directory.selectOption(peer.id);
      const adding = waitForResponse(page, `${roomPath}/members/${peer.id}`, 'PUT');
      await roomApp.getByRole('button', { name: '确认添加' }).click();
      expect((await adding).status()).toBe(204);
      await expect(removePeer).toBeVisible();

      await peerApp.getByRole('button', { name: '刷新房间列表' }).click();
      await roomButton(peerApp).click();
      await expect(peerTitle).toHaveValue(boardTitle);
      const peerCanvas = peerBoard.getByRole('application', { name: /^白板画布/ });
      await expect(peerCanvas.getByText(note, { exact: true })).toBeVisible();
      await expect(peerCanvas.getByText(node, { exact: true })).toBeVisible();
      await expect(peerCanvas.locator('line[marker-end]')).toHaveCount(1);
      await expect(peerBoard.getByText('修订 1 · 已同步')).toBeVisible();
    });

    const peerPublished = '同事保存的共享修订';
    await test.step('a newer shared revision never replaces an unsaved local draft', async () => {
      const draft = '同事的本地修改';
      const published = '房主的共享修订';
      await peerTitle.fill(draft);
      await expect(peerBoard.locator('header [aria-live="polite"]')).toHaveText('有未保存的修改');
      await ownerBoard.getByRole('textbox', { name: '白板标题' }).fill(published);
      const updating = waitForResponse(ownerPage, whiteboardPath, 'PUT');
      await ownerBoard.getByRole('button', { name: '保存到房间' }).click();
      const updated = await updating;
      expect(updated.status()).toBe(200);
      expect(await updated.json()).toMatchObject({ revision: 2, data: { title: published } });
      await peerBoard.getByRole('button', { name: '立即同步共享白板' }).click();
      const conflict = peerBoard.getByRole('alert', { name: '其他成员已保存新版本' });
      await expect(conflict).toBeVisible();
      await expect(peerTitle).toHaveValue(draft);
      await expect(peerBoard.getByRole('button', { name: '保存到房间' })).toBeDisabled();
      await conflict.getByRole('button', { name: '对比共享版本' }).click();
      await expect(
        conflict.getByText(`标题：共享版本「${published}」→ 你的版本「${draft}」`),
      ).toBeVisible();
      await conflict.getByRole('button', { name: '放弃本地修改并载入共享版本' }).click();
      await expect(peerTitle).toHaveValue(published);
      await expect(peerBoard.getByText('修订 2 · 已同步')).toBeVisible();

      await peerTitle.fill(peerPublished);
      const peerSaving = waitForResponse(peerPage, whiteboardPath, 'PUT');
      await peerBoard.getByRole('button', { name: '保存到房间' }).click();
      const peerSaved = await peerSaving;
      expect(peerSaved.status()).toBe(200);
      expect(await peerSaved.json()).toMatchObject({ revision: 3, data: { title: peerPublished } });
      await ownerBoard.getByRole('button', { name: '立即同步共享白板' }).click();
      await expect(ownerBoard.getByRole('textbox', { name: '白板标题' })).toHaveValue(
        peerPublished,
      );
    });

    await test.step('membership removal clears a visible board and leaves no canvas or export', async () => {
      await peerTitle.fill('移出房间时尚未保存');
      const denied = peerPage.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === whiteboardPath &&
          response.request().method() === 'GET' &&
          response.status() === 404,
      );
      const removing = waitForResponse(page, `${roomPath}/members/${peer.id}`, 'DELETE');
      await removePeer.click();
      expect((await removing).status()).toBe(204);
      await peerPage.bringToFront();
      const revoked = await denied;
      expect(revoked.headers()['cache-control']).toContain('no-store');
      expect(await revoked.json()).toMatchObject({ code: 'COLLABORATION_ROOM_NOT_FOUND' });
      await expect(peerApp.getByRole('alert')).toContainText('白板内容已隐藏');
      await expect(peerBoard).toHaveCount(0);
      await expect(peerApp.getByRole('button', { name: '导出 SVG' })).toHaveCount(0);
      await expect(roomButton(peerApp)).toHaveCount(0);

      await peerPage.reload();
      const relisting = waitForResponse(peerPage, roomsPath, 'GET');
      await openBoard(peerPage);
      const remainingRooms = await relisting;
      expect(remainingRooms.status()).toBe(200);
      expect((await remainingRooms.json()).rooms).not.toContainEqual(
        expect.objectContaining({ id: room.id }),
      );
      await expect(roomButton(peerApp)).toHaveCount(0);
      await expect(ownerBoard.getByRole('textbox', { name: '白板标题' })).toHaveValue(
        peerPublished,
      );
    });
  } finally {
    await peerContext.close();
    await ownerPage.close();
  }
});
