import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, type ApiApp, type ApiOfficialAppUserState } from '../../api/client';
import { useSessionStore } from '../../session/sessionStore';
import App from './App';
import { SAMPLE_OBJ, decodeScene } from './scene';

const app: ApiApp = {
  id: 'official-product-3d',
  name: '3D 产品动画',
  entry: 'builtin',
  version: '1.0.0',
  type: 'native',
  category: 'office',
  permissions: [],
  distribution: 'builtin',
  installed: true,
  plan: 'free',
  priceCents: 0,
  trialDays: 0,
  ratingAvg: 0,
  ratingCount: 0,
  updateAvailable: false,
};

const originalGetContext = HTMLCanvasElement.prototype.getContext;

let record: ApiOfficialAppUserState;

function signIn() {
  useSessionStore.setState({
    status: 'signedIn',
    token: 'designer',
    user: {
      id: 'designer',
      orgId: 'studio',
      email: 'designer@example.test',
      displayName: 'Designer',
      roles: ['member'],
    },
    apps: [app],
  });
}

function upload(input: HTMLElement, fileName: string, text: string) {
  const file = new File([text], fileName, { type: 'text/plain' });
  Object.defineProperty(file, 'text', { value: async () => text });
  Object.defineProperty(input, 'files', { configurable: true, value: [file] });
  fireEvent.change(input);
}

beforeEach(() => {
  record = { revision: 0, data: {} };
  // DOM tests deliberately run without WebGL so the accessible fallback is
  // exercised; a real WebGL context is deliberately out of scope here.
  Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
    configurable: true,
    value: () => null,
  });
  vi.spyOn(api, 'getOfficialAppState').mockImplementation(async () => structuredClone(record));
  vi.spyOn(api, 'saveOfficialAppState').mockImplementation(async (_token, _org, _app, input) => {
    record = { revision: input.revision + 1, data: structuredClone(input.data) };
    return structuredClone(record);
  });
  signIn();
});

afterEach(() => {
  Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
    configurable: true,
    value: originalGetContext,
  });
  vi.restoreAllMocks();
  act(() => useSessionStore.setState({ status: 'signedOut', token: null, user: null, apps: [] }));
});

describe('3D 产品动画', () => {
  it('loads the sample, edits explosion and keyframes, then persists and reopens', async () => {
    const first = render(<App />);
    expect(await screen.findByLabelText('作品名称')).toHaveValue('曜石桌面音响 · 拆解演示');
    expect(screen.getByText('内建样例 · 曜石桌面音响')).toBeInTheDocument();
    expect(screen.getByText('7 组')).toBeInTheDocument();
    const webglFallback = await screen.findByRole('alert');
    expect(webglFallback).toHaveTextContent('无法启动 3D 舞台');
    expect(webglFallback).toHaveTextContent('没有提供 WebGL');
    expect(screen.getByRole('button', { name: '导出静帧' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '导出动画' })).toBeDisabled();

    fireEvent.change(screen.getByLabelText('爆炸程度'), { target: { value: '60' } });
    expect(screen.getByText('60%')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('关键帧时间'), { target: { value: '2.5' } });
    fireEvent.click(screen.getByRole('button', { name: '添加关键帧' }));
    expect(screen.getByText('已记录 5 / 12 个关键帧')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '保存场景' }));
    expect(await screen.findByText('场景已保存')).toBeInTheDocument();

    const saved = vi.mocked(api.saveOfficialAppState).mock.calls.at(-1)![3].data;
    const scene = decodeScene(saved);
    expect(scene.explode).toBeCloseTo(0.6, 5);
    expect(scene.keyframes).toHaveLength(5);
    expect(scene.keyframes.some((frame) => frame.time === 2.5)).toBe(true);
    expect(scene.modelSource).toBe(SAMPLE_OBJ);

    first.unmount();
    render(<App />);
    expect(await screen.findByLabelText('作品名称')).toHaveValue('曜石桌面音响 · 拆解演示');
    expect(await screen.findByText('已记录 5 / 12 个关键帧')).toBeInTheDocument();
  });

  it('keeps one primary explosion range grouped for the compact stage layout', async () => {
    render(<App />);
    await screen.findByLabelText('作品名称');

    const explosion = screen.getByLabelText('爆炸程度');
    expect(screen.getAllByLabelText('爆炸程度')).toHaveLength(1);

    const primary = explosion.closest('.pd-primary-explode');
    expect(primary).not.toBeNull();
    expect(primary).toHaveTextContent('爆炸与镜头');
    expect(primary?.querySelector('output')).toHaveTextContent('0%');

    expect(screen.getByLabelText('水平环绕').closest('.pd-camera-settings')).not.toBeNull();

    fireEvent.change(explosion, { target: { value: '72' } });
    expect(primary?.querySelector('output')).toHaveTextContent('72%');
  });

  it('offers one accessible fit action in the stage controls', async () => {
    render(<App />);
    await screen.findByLabelText('作品名称');

    const fit = await screen.findByRole('button', { name: '适应画面' });
    expect(fit).toBeDisabled();
    expect(fit).toHaveAttribute('title', '3D 舞台尚未就绪');
    expect(screen.getAllByLabelText('爆炸程度')).toHaveLength(1);
  });

  it('keeps the draft when a save fails, then retries the same scene', async () => {
    render(<App />);
    const title = await screen.findByLabelText('作品名称');
    fireEvent.change(title, { target: { value: '客户改稿 · 曜石音响' } });

    vi.mocked(api.saveOfficialAppState).mockRejectedValueOnce(new Error('offline'));
    fireEvent.click(screen.getByRole('button', { name: '保存场景' }));
    expect(await screen.findByText('保存失败，请重试。')).toBeInTheDocument();
    expect(screen.getByLabelText('作品名称')).toHaveValue('客户改稿 · 曜石音响');
    expect(screen.getByRole('button', { name: '保存场景' })).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: '保存场景' }));
    expect(await screen.findByText('场景已保存')).toBeInTheDocument();
    expect(record.data.title).toBe('客户改稿 · 曜石音响');
    expect(vi.mocked(api.saveOfficialAppState)).toHaveBeenCalledTimes(2);
  });

  it('rejects invalid OBJ with line feedback and then accepts a valid file', async () => {
    render(<App />);
    await screen.findByLabelText('作品名称');
    const input = screen.getByLabelText('导入 OBJ 模型');

    upload(input, 'broken.obj', 'o 坏件\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 9\n');
    expect(await screen.findByText(/第 5 行：面顶点索引 9 超出/)).toBeInTheDocument();
    expect(screen.getByText('内建样例 · 曜石桌面音响')).toBeInTheDocument();
    expect(screen.getByText('7 组')).toBeInTheDocument();

    const valid = 'o 测试支架\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n';
    upload(input, 'stand.obj', valid);
    expect(await screen.findByText('已导入 1 个分组、1 个三角形。')).toBeInTheDocument();
    expect(screen.getByText('1 组')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '保存场景' }));
    expect(await screen.findByText('场景已保存')).toBeInTheDocument();
    expect(record.data.modelName).toBe('stand.obj');
    expect(record.data.modelSource).toBe(valid);
  });
});
