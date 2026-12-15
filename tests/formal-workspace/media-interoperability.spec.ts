import { readFile } from 'node:fs/promises';
import { expect, test, type Locator, type Page } from '@playwright/test';
import type { ApiOfficialAppUserState } from '../../apps/shell/src/api/client';
import { installFromMarket, openFromLaunchpad, signInWebOS } from './webos-fixture';

test.skip(
  !process.env.DEOS_FORMAL_SCHEDULED_INSTANCE && !process.env.DEOS_FORMAL_INSTANCE,
  'Use an isolated formal workspace stack.',
);
test.use({ actionTimeout: 15_000 });

async function installSyntheticCapture(page: Page) {
  await page.addInitScript(() => {
    let calls = 0;
    Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', {
      configurable: true,
      value: async function syntheticDisplayMedia() {
        if (++calls === 2)
          throw new DOMException('Fixture denied screen sharing', 'NotAllowedError');
        const canvas = document.createElement('canvas');
        canvas.width = 160;
        canvas.height = 90;
        const context = canvas.getContext('2d');
        if (!context) throw new Error('Cannot draw the synthetic capture canvas');
        const stream = canvas.captureStream(30);
        let color = '#e53545';
        let frame = 0;
        const changeColor = (event: Event) => {
          if (event instanceof CustomEvent && typeof event.detail === 'string')
            color = event.detail;
        };
        window.addEventListener('formal-media-color', changeColor);
        const draw = () => {
          context.fillStyle = color;
          context.fillRect(0, 0, canvas.width, canvas.height);
          context.fillStyle = '#ffffff';
          context.fillRect(frame++ % 100, 4, 2, 2);
        };
        draw();
        const tick = window.setInterval(() => {
          if (stream.getVideoTracks().every((track) => track.readyState === 'ended')) {
            window.clearInterval(tick);
            window.removeEventListener('formal-media-color', changeColor);
          } else {
            draw();
          }
        }, 32);
        return stream;
      },
    });
  });
}

async function colorCapture(page: Page, color: string) {
  await page.evaluate((next) => {
    window.dispatchEvent(new CustomEvent('formal-media-color', { detail: next }));
  }, color);
}

async function download(page: Page, button: Locator) {
  const pending = page.waitForEvent('download');
  await button.click();
  const result = await pending;
  return { name: result.suggestedFilename(), bytes: await readFile(await result.path()) };
}

async function readVideo(page: Page, bytes: Buffer, type: string, times: number[]) {
  return page.evaluate(
    async ({ buffer, mimeType, sampleTimes }) => {
      const video = document.createElement('video');
      video.muted = true;
      video.preload = 'auto';
      const url = URL.createObjectURL(new Blob([Uint8Array.from(buffer)], { type: mimeType }));
      const waitFor = (name: string) =>
        new Promise<void>((resolve, reject) => {
          function cleanup() {
            window.clearTimeout(timer);
            video.removeEventListener(name, complete);
            video.removeEventListener('error', failed);
          }
          function complete() {
            cleanup();
            resolve();
          }
          function failed() {
            cleanup();
            reject(new Error(`Could not decode ${mimeType} (${video.error?.code ?? 'timeout'})`));
          }
          const timer = window.setTimeout(failed, 7_000);
          video.addEventListener(name, complete, { once: true });
          video.addEventListener('error', failed, { once: true });
        });

      try {
        const loaded = waitFor('loadeddata');
        video.src = url;
        await loaded;
        const { duration, videoWidth: width, videoHeight: height } = video;
        if (!Number.isFinite(duration)) throw new Error(`${mimeType} has no finite media duration`);
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext('2d');
        if (!context) throw new Error('Cannot read decoded video frames');
        const pixels = [];
        for (const time of sampleTimes) {
          const seeked = waitFor('seeked');
          video.currentTime = time;
          await seeked;
          context.drawImage(video, 0, 0);
          pixels.push(
            Array.from(context.getImageData(width / 2, height / 2, 1, 1).data.slice(0, 3)),
          );
        }
        return { duration, width, height, pixels };
      } finally {
        video.removeAttribute('src');
        video.load();
        URL.revokeObjectURL(url);
      }
    },
    { buffer: [...bytes], mimeType: type, sampleTimes: times },
  );
}

function expectRedThenGreen(pixels: number[][]) {
  expect(pixels).toHaveLength(2);
  expect(pixels[0]?.[0]).toBeGreaterThan(170);
  expect(pixels[0]?.[1]).toBeLessThan(100);
  expect(pixels[1]?.[1]).toBeGreaterThan(170);
  expect(pixels[1]?.[0]).toBeLessThan(100);
}

function waitForSavedState(page: Page, appId: string) {
  return page.waitForResponse(
    (response) =>
      response.request().method() === 'PUT' &&
      new URL(response.url()).pathname.endsWith(`/apps/${appId}/user-state`),
  );
}

test('installs the recorder and editor, plays the downloaded WebM, and exports an accurate trimmed MP4', async ({
  page,
  browser,
}, info) => {
  await installSyntheticCapture(page);
  await signInWebOS(page);
  expect(await page.evaluate(() => navigator.mediaDevices.getDisplayMedia.name)).toBe(
    'syntheticDisplayMedia',
  );

  const recorder = await installFromMarket(page, '画板录屏');
  const recordingName = '本地互通验收';
  await recorder.getByLabel('录像名称').fill(recordingName);
  await recorder.getByRole('radio', { name: /^WebM(?:\s|$)/ }).check();
  const savingSettings = waitForSavedState(page, 'official-screen-recorder');
  await recorder.getByRole('button', { name: '保存设置' }).click();
  const savedSettings = await savingSettings;
  expect(savedSettings.ok()).toBe(true);
  const settings = (await savedSettings.json()) as ApiOfficialAppUserState;
  expect(settings.data).toMatchObject({ name: recordingName, format: 'webm', audio: false });

  await recorder.getByRole('button', { name: '开始录制' }).click();
  const timer = recorder.getByRole('timer', { name: '录制时长' });
  await expect(timer).toHaveText('00:01');
  await recorder.getByRole('button', { name: '暂停', exact: true }).click();
  const pausedTime = await timer.textContent();
  await colorCapture(page, '#152cf7');
  await new Promise((resolve) => setTimeout(resolve, 1_400));
  await expect(timer).toHaveText(pausedTime ?? '00:01');
  await colorCapture(page, '#09e737');
  await recorder.getByRole('button', { name: '继续', exact: true }).click();
  await expect(timer).toHaveText('00:02');
  await recorder.getByRole('button', { name: '停止并生成' }).click();

  const preview = recorder.getByLabel('录像预览');
  await expect(preview).toBeVisible();
  await preview.evaluate((video: HTMLVideoElement) => video.play());
  await expect
    .poll(() => preview.evaluate((video: HTMLVideoElement) => video.currentTime))
    .toBeGreaterThan(0);
  await preview.evaluate((video: HTMLVideoElement) => video.pause());

  const result = recorder.getByRole('region', { name: '最近一次录像' });
  const downloadRecording = result.getByRole('button', { name: '下载录像' });
  const webm = await download(page, downloadRecording);
  expect(webm.name).toBe(`${recordingName}.webm`);
  expect(webm.bytes.subarray(0, 4).toString('hex')).toBe('1a45dfa3');
  const source = await readVideo(page, webm.bytes, 'video/webm', [0.28, 1.62]);
  expect(source).toMatchObject({ width: 160, height: 90 });
  expect(source.duration).toBeGreaterThan(1.75);
  expect(source.duration).toBeLessThan(3);
  expectRedThenGreen(source.pixels);

  await recorder.getByRole('button', { name: '重新录制' }).click();
  await expect(recorder.getByRole('alert')).toContainText('未获得屏幕共享权限');
  await expect(downloadRecording).toBeEnabled();
  expect((await download(page, downloadRecording)).bytes).toEqual(webm.bytes);

  const editorPage = await page.context().newPage();
  await editorPage.goto('/console/os');
  const editor = await installFromMarket(editorPage, '视频剪辑');
  const file = { name: webm.name, mimeType: 'video/webm', buffer: webm.bytes };
  await editor.getByLabel('导入视频片段').setInputFiles(file);
  await editor.getByRole('button', { name: `将 ${webm.name} 加入时间线` }).click();
  await editor.getByLabel('入点（秒）').fill('0.35');
  await editor.getByLabel('出点（秒）').fill('1.75');
  await editor.getByLabel('剪辑标题').fill(recordingName);
  const savingProject = waitForSavedState(editorPage, 'official-video-editor');
  await editor.getByRole('button', { name: '保存剪辑' }).click();
  const savedProject = await savingProject;
  expect(savedProject.ok()).toBe(true);
  const project = (await savedProject.json()) as ApiOfficialAppUserState;
  expect(project.data).toMatchObject({
    title: recordingName,
    clips: [{ name: webm.name, width: 160, height: 90 }],
    segments: [{ startMs: 350, endMs: 1750 }],
  });

  await editorPage.reload();
  await openFromLaunchpad(editorPage, /^视频剪辑 /);
  await expect(editor.getByLabel('剪辑标题')).toHaveValue(recordingName);
  const exportVideo = editor.getByRole('button', { name: '导出视频' });
  await expect(exportVideo).toBeDisabled();
  await editor.getByLabel('重新关联源文件').setInputFiles(file);
  await expect(exportVideo).toBeEnabled();

  const mp4 = await download(editorPage, exportVideo);
  expect(mp4.name).toBe(`${recordingName}-剪辑.mp4`);
  expect(mp4.bytes.subarray(4, 8).toString()).toBe('ftyp');
  const trimmed = await readVideo(editorPage, mp4.bytes, 'video/mp4', [0.2, 1.15]);
  expect(trimmed).toMatchObject({ width: 160, height: 90 });
  expect(trimmed.duration).toBeGreaterThan(1.25);
  expect(trimmed.duration).toBeLessThan(1.65);
  expectRedThenGreen(trimmed.pixels);
  await info.attach('native-media-metadata.json', {
    body: JSON.stringify({ chrome: browser.version(), webm: source, mp4: trimmed }, null, 2),
    contentType: 'application/json',
  });
});
