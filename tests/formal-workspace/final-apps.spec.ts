import { readFile } from 'node:fs/promises';
import { expect, test, type Locator, type Page } from '@playwright/test';
import type { ApiOfficialAppUserState } from '../../apps/shell/src/api/client';
import type { GameState } from '../../apps/shell/src/official-apps/three-kingdoms/three-kingdoms';
import type { GameSave } from '../../apps/shell/src/official-apps/tower-rpg/tower';
import { installFromMarket, openFromLaunchpad, signInWebOS } from './webos-fixture';

test.skip(
  !process.env.DEOS_FORMAL_SCHEDULED_INSTANCE && !process.env.DEOS_FORMAL_INSTANCE,
  'Use an isolated formal workspace stack.',
);
test.use({
  actionTimeout: 15_000,
  launchOptions: {
    executablePath: process.env.DEOS_FORMAL_WORKSPACE_CHROMIUM_EXECUTABLE,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  },
});
test.beforeEach(async ({ page }) => {
  await signInWebOS(page);
});

async function saveThroughWebOS(page: Page, appId: string, action: () => Promise<void>) {
  const [response] = await Promise.all([
    page.waitForResponse(
      (reply) =>
        reply.request().method() === 'PUT' &&
        new URL(reply.url()).pathname.endsWith(`/apps/${appId}/user-state`),
    ),
    action(),
  ]);
  expect(response.ok()).toBe(true);
  const state = (await response.json()) as ApiOfficialAppUserState;
  expect(state.revision).toBeGreaterThan(0);
  return state.data;
}

async function download(page: Page, button: Locator) {
  const pending = page.waitForEvent('download');
  await button.click();
  return readFile(await (await pending).path());
}

test('renders the local product model and reopens the saved explosion angle', async ({ page }) => {
  const app = await installFromMarket(page, '3D 产品动画');
  await expect(app.getByText('内建样例 · 曜石桌面音响')).toBeVisible();
  const exportStill = app.getByRole('button', { name: '导出静帧' });
  await expect(exportStill).toBeEnabled();
  const stage = app.getByLabel('产品 3D 预览');
  expect(
    await stage.evaluate((canvas: HTMLCanvasElement) => {
      const gl = canvas.getContext('webgl');
      return gl?.getParameter(gl.VERSION) as string | undefined;
    }),
  ).toMatch(/^WebGL/);
  const explosion = app.getByRole('slider', { name: '爆炸程度' });
  await expect(explosion).not.toHaveValue('100');
  await explosion.press('End');
  await expect(explosion).toHaveValue('100');
  const saved = await saveThroughWebOS(page, 'official-product-3d', () =>
    app.getByRole('button', { name: '保存场景' }).click(),
  );
  expect(saved).toMatchObject({ explode: 1 });

  const png = await download(page, exportStill);
  expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  const image = await page.evaluate(async (encoded) => {
    const png = new Image();
    png.src = `data:image/png;base64,${encoded}`;
    await png.decode();
    const canvas = document.createElement('canvas');
    canvas.width = 96;
    canvas.height = 64;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Cannot inspect the exported PNG');
    context.drawImage(png, 0, 0, canvas.width, canvas.height);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    const palette = new Set<number>();
    for (let i = 0; i < pixels.length; i += 4) {
      palette.add(pixels[i]! * 65536 + pixels[i + 1]! * 256 + pixels[i + 2]!);
    }
    return { width: png.naturalWidth, height: png.naturalHeight, colors: palette.size };
  }, png.toString('base64'));
  expect(image.width).toBeGreaterThanOrEqual(220);
  expect(image.height).toBeGreaterThanOrEqual(200);
  expect(image.colors).toBeGreaterThan(8);

  await page.reload();
  await openFromLaunchpad(page, /^3D 产品动画 /);
  await expect(explosion).toHaveValue('100');
  await expect(exportStill).toBeEnabled();
});

test('exports a paper with its in-text citation linked to the bibliography', async ({ page }) => {
  const app = await installFromMarket(page, '一站式论文写作平台');
  const title = '社区资源的协作治理';
  const body = '社区可通过共同制定规则来管理共享资源。';
  await app.getByLabel('论文题目').fill(title);
  await app.getByLabel('作者', { exact: true }).fill('林岚');
  await app.getByRole('button', { name: '添加章节' }).click();
  await app.getByLabel('章节标题').fill('研究背景');
  await app.getByLabel('章节正文').fill(body);
  await app.getByRole('button', { name: '录入文献' }).click();
  await app.getByLabel('引用标记').fill('ostrom1990');
  await app.getByLabel('文献作者').fill('Elinor Ostrom');
  await app.getByLabel('年份').fill('1990');
  await app.getByLabel('文献标题').fill('Governing the Commons');
  await app.getByLabel('期刊或出版方').fill('Cambridge University Press');
  await app.getByRole('button', { name: '确认添加文献' }).click();
  await app.getByRole('button', { name: '插入引用 ostrom1990' }).click();
  await expect(app.getByLabel('章节正文')).toHaveValue(`${body}[@ostrom1990]`);
  await saveThroughWebOS(page, 'official-research-writing', () =>
    app.getByRole('button', { name: '保存论文' }).click(),
  );
  const html = await download(page, app.getByRole('button', { name: '导出论文 HTML' }));
  const paper = await page.evaluate((source) => {
    const document = new DOMParser().parseFromString(source, 'text/html');
    return {
      title: document.title,
      headings: [...document.querySelectorAll('h2')].map((heading) => heading.textContent),
      text: document.body.textContent,
      citation: document.querySelector('sup.cite a')?.getAttribute('href'),
      bibliography: document.querySelector('#ref-1')?.textContent,
    };
  }, html.toString('utf8'));
  expect(paper.title).toBe(title);
  expect(paper.headings).toEqual(expect.arrayContaining(['研究背景', '参考文献']));
  expect(paper.text).toContain(body);
  expect(paper.citation).toBe('#ref-1');
  expect(paper.bibliography).toContain('Elinor Ostrom');
  expect(paper.bibliography).toContain('Governing the Commons');
  await page.reload();
  await openFromLaunchpad(page, /^一站式论文写作平台 /);
  await expect(app.getByLabel('论文题目')).toHaveValue(title);
  await expect(app.getByLabel('章节正文')).toHaveValue(`${body}[@ostrom1990]`);
});

test('commits a vassal’s court decision and reopens the same seeded campaign', async ({ page }) => {
  const app = await installFromMarket(page, '重生之我在三国当皇帝');
  const started = (await saveThroughWebOS(page, 'official-three-kingdoms', () =>
    app.getByRole('button', { name: '以宗室藩王开局' }).click(),
  )) as GameState;
  expect(started).toMatchObject({ roleId: 'vassal', turn: 1 });
  expect(started.pending).not.toBeNull();

  const court = app.getByRole('article');
  const option = court.locator('button.tk-choice:enabled').first();
  const label = await option.locator('strong').innerText();
  const advanced = (await saveThroughWebOS(page, 'official-three-kingdoms', () =>
    option.click(),
  )) as GameState;
  expect(advanced).toMatchObject({ seed: started.seed, turn: 2 });
  expect(advanced.history.map(({ text }) => text).join('\n')).toContain(`「${label}」`);
  const upcoming = await court.getByRole('heading', { level: 2 }).innerText();

  await page.reload();
  await openFromLaunchpad(page, /^重生之我在三国当皇帝 /);
  await expect(app.getByText('第 2 / 10 季')).toBeVisible();
  await expect(court.getByRole('heading', { level: 2 })).toHaveText(upcoming);
  await expect(
    app.getByText(`种子 ${started.seed.toString(16).toUpperCase().padStart(8, '0')}`, {
      exact: false,
    }),
  ).toBeVisible();
});

test('uses a keyboard step to collect the original tower’s first gem and restores the run', async ({
  page,
}) => {
  const app = await installFromMarket(page, '魔塔题材游戏');
  const started = (await saveThroughWebOS(page, 'official-tower-rpg', () =>
    app.getByRole('button', { name: /开始爬塔/ }).click(),
  )) as GameSave;
  expect(started).toMatchObject({ floor: 0, runs: 1, steps: 0, atk: 8 });
  const board = app.getByRole('group', { name: /^第 1 层棋盘/ });
  const moved = (await saveThroughWebOS(page, 'official-tower-rpg', () =>
    board.press('ArrowRight'),
  )) as GameSave;
  expect(moved).toMatchObject({ floor: 0, runs: 1, steps: 1, x: started.x + 1, atk: 11 });
  await expect(app.getByText('攻击宝石发出微光，攻击 +3。', { exact: true })).toBeVisible();
  await page.reload();
  await openFromLaunchpad(page, /^魔塔题材游戏 /);
  await expect(board).toBeVisible();
  await expect(app.getByRole('group', { name: '攻击 11' })).toBeVisible();
});

test('records and plays a synthetic tone, then restores the saved speaking self-assessment', async ({
  page,
}) => {
  await page.evaluate(() => {
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      configurable: true,
      value: async function syntheticGetUserMedia() {
        const audio = new AudioContext();
        const oscillator = audio.createOscillator();
        oscillator.frequency.value = 440;
        const gain = audio.createGain();
        gain.gain.value = 0.2;
        const destination = audio.createMediaStreamDestination();
        oscillator.connect(gain).connect(destination);
        await audio.resume();
        oscillator.start();
        const cleanup = window.setInterval(() => {
          if (destination.stream.getAudioTracks().every((track) => track.readyState === 'ended')) {
            window.clearInterval(cleanup);
            oscillator.stop();
            void audio.close();
          }
        }, 50);
        return destination.stream;
      },
    });
  });
  expect(await page.evaluate(() => navigator.mediaDevices.getUserMedia.name)).toBe(
    'syntheticGetUserMedia',
  );
  const app = await installFromMarket(page, '天天口语');
  await app.getByRole('button', { name: /自我介绍/ }).click();
  await app.getByRole('button', { name: '开始录音' }).click();
  await expect(app.getByLabel('已用时间 0:01')).toBeVisible();
  await app.getByRole('button', { name: '停止录音并回听' }).click();
  const player = app.getByLabel('练习录音回放');
  await expect(player).toBeVisible();
  await player.evaluate((audio: HTMLAudioElement) => audio.play());
  await expect
    .poll(() => player.evaluate((audio: HTMLAudioElement) => audio.currentTime))
    .toBeGreaterThan(0);
  const waveform = await player.evaluate(async (audio: HTMLAudioElement) => {
    const context = new AudioContext();
    try {
      const blob = await fetch(audio.currentSrc).then((response) => response.arrayBuffer());
      const audioBuffer = await context.decodeAudioData(blob);
      return {
        duration: audioBuffer.duration,
        hasSignal: audioBuffer.getChannelData(0).some((sample) => Math.abs(sample) > 0.02),
      };
    } finally {
      await context.close();
    }
  });
  expect(waveform.duration).toBeGreaterThan(0.75);
  expect(waveform.hasSignal).toBe(true);
  const transcript = 'I am practising a short and clear introduction.';
  const feedback = '下次减慢语速。';
  await app.getByLabel('你的口述文本（英文）').fill(transcript);
  await app.getByLabel('流利度 4 分').check();
  await app.getByLabel('清晰度 3 分').check();
  await app.getByLabel('自我观察（选填）').fill(feedback);
  const saved = await saveThroughWebOS(page, 'official-spoken-english', () =>
    app.getByRole('button', { name: '保存本次练习' }).click(),
  );
  expect(saved).toMatchObject({
    records: [
      {
        transcript,
        audio: { captured: true, average: expect.any(Number) },
        selfAssessment: { fluency: 4, clarity: 3, note: feedback },
      },
    ],
  });
  await page.reload();
  await openFromLaunchpad(page, /^天天口语 /);
  const history = app.getByRole('complementary', { name: '练习记录' });
  await expect(history.getByText(/手动文本 · 自评 4\/3/)).toBeVisible();
  await history.getByText('查看文本与反馈').click();
  await expect(history.getByText(transcript)).toBeVisible();
  await expect(history.getByText(`自评：${feedback}`)).toBeVisible();
});

test('uploads a local pet PNG, displays the 3D standee and floating portal, and reopens both', async ({
  page,
}) => {
  const app = await installFromMarket(page, '桌宠模拟器');
  const encoded = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 72;
    canvas.height = 88;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Cannot draw the test pet PNG');
    context.fillStyle = '#eb8734';
    context.fillRect(8, 12, 56, 64);
    context.fillStyle = '#2f2443';
    context.fillRect(18, 34, 8, 8);
    context.fillRect(45, 34, 8, 8);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  const picture = Buffer.from(encoded!, 'base64');
  await app.getByLabel('选择宠物图片').setInputFiles({
    name: '本地样例桌宠.png',
    mimeType: 'image/png',
    buffer: picture,
  });
  await expect(app.getByText(/已导入「本地样例桌宠\.png」/)).toBeVisible();
  const name = '得福';
  const message = '今天也要休息。';
  await app.getByLabel('宠物名字').fill(name);
  await app.getByLabel('想说的话').fill(message);
  const standee = app.locator('.desktop-pet-stage');
  await app.getByRole('button', { name: '3D 立牌' }).click();
  await expect(standee).toHaveAttribute('data-view', '3d');
  const dimensions = await app
    .getByRole('img', { name: `${name}的桌宠形象` })
    .evaluate(async (image: HTMLImageElement) => {
      await image.decode();
      return [image.naturalWidth, image.naturalHeight];
    });
  expect(dimensions).toEqual([72, 88]);
  await app.getByRole('checkbox', { name: /显示悬浮桌宠/ }).check();
  const floating = page.getByRole('region', { name: '桌面悬浮桌宠' });
  await expect(floating).toBeVisible();
  expect(
    await floating.evaluate((node) => node.parentElement?.parentElement === document.body),
  ).toBe(true);
  await floating.getByRole('button', { name: '轻抚悬浮桌宠' }).click();
  await expect(floating.getByText(message)).toBeVisible();
  const saved = await saveThroughWebOS(page, 'official-desktop-pet', () =>
    app.getByRole('button', { name: '保存配置' }).click(),
  );
  expect(saved).toMatchObject({
    name,
    message,
    view: '3d',
    overlay: true,
    asset: { width: 72, height: 88, source: { name: '本地样例桌宠.png', type: 'image/png' } },
  });
  await page.reload();
  await openFromLaunchpad(page, /^桌宠模拟器 /);
  await expect(app.getByLabel('宠物名字')).toHaveValue(name);
  await expect(standee).toHaveAttribute('data-view', '3d');
  await expect(floating.getByRole('img', { name: `${name}的悬浮形象` })).toBeVisible();
});
