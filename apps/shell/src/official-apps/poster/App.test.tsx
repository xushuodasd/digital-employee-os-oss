import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type ApiApp, type ApiOfficialAppUserState } from '../../api/client';
import { useSessionStore } from '../../session/sessionStore';
import { saveBlobDownload } from '../../shell/documentPreview';
import { MAX_PHOTO_FILE_BYTES } from './photo';
import { rasterizePoster } from './posterRaster';
import App from './App';

vi.mock('../../shell/documentPreview', () => ({ saveBlobDownload: vi.fn() }));
vi.mock('./posterRaster', () => ({
  rasterizePoster: vi.fn(
    async () =>
      new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], {
        type: 'image/png',
      }),
  ),
}));

const appId = 'official-poster';
const app: ApiApp = {
  id: appId,
  name: 'AI 海报设计',
  entry: 'builtin',
  version: '1.0.0',
  type: 'native',
  category: 'design',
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

function signIn(id: string) {
  useSessionStore.setState({
    status: 'signedIn',
    token: `token-${id}`,
    user: {
      id,
      orgId: 'studio',
      email: `${id}@example.test`,
      displayName: id,
      roles: ['member'],
    },
    apps: [app],
  });
}

function posterServer() {
  const records = new Map<string, ApiOfficialAppUserState>();
  let offline = false;
  const requests = vi.fn(async (url: string, options: RequestInit) => {
    const request = new Request(new URL(url, 'https://os.example.test'), options);
    const { pathname } = new URL(request.url);
    if (pathname !== `/v1/orgs/studio/apps/${appId}/user-state`) {
      return Response.json({}, { status: 404 });
    }
    const token = request.headers.get('Authorization') ?? '';
    const stored = records.get(token) ?? { revision: 0, data: {} };
    if (request.method === 'GET') return Response.json(stored);
    const input: ApiOfficialAppUserState = await request.json();
    if (offline) return Response.json({}, { status: 503 });
    const revision = stored.revision;
    if (input.revision !== revision) {
      return Response.json({ code: 'APP_STATE_CONFLICT', message: 'stale' }, { status: 409 });
    }
    const accepted = { revision: revision + 1, data: input.data };
    records.set(token, accepted);
    return Response.json(accepted);
  });
  vi.stubGlobal('fetch', requests);
  return {
    records,
    disconnect: () => (offline = true),
    reconnect: () => (offline = false),
  };
}

function blobBytes(blob: Blob): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result && typeof reader.result !== 'string') {
        resolve(new Uint8Array(reader.result));
      } else {
        reject(new Error('无法读取 PNG 数据。'));
      }
    };
    reader.onerror = () => reject(reader.error ?? new Error('无法读取 PNG 数据。'));
    reader.readAsArrayBuffer(blob);
  });
}

function fileOf(name: string, type: string, size: number) {
  const file = new File(['x'], name, { type });
  Object.defineProperty(file, 'size', { configurable: true, value: size });
  return file;
}

function upload(file: File) {
  const input = screen.getByLabelText('添加照片') as HTMLInputElement;
  Object.defineProperty(input, 'files', { configurable: true, value: [file] });
  fireEvent.change(input);
}

function previewSource() {
  const image = screen.getByRole('img', { name: '海报预览' });
  const src = image.getAttribute('src') ?? '';
  const marker = 'data:image/svg+xml;charset=utf-8,';
  return src.startsWith(marker) ? decodeURIComponent(src.slice(marker.length)) : '';
}

beforeEach(() => signIn('writer'));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  act(() => useSessionStore.setState({ status: 'signedOut', token: null, user: null, apps: [] }));
});

describe('AI 海报设计', () => {
  it('composes a product poster, persists its template settings, and exports a PNG', async () => {
    const backend = posterServer();
    const first = render(<App />);
    await screen.findByLabelText('海报主题');

    fireEvent.change(screen.getByLabelText('海报主题'), {
      target: { value: '秋日开放日' },
    });
    fireEvent.change(screen.getByLabelText('受众'), { target: { value: '合作伙伴' } });
    fireEvent.change(screen.getByLabelText('关键词'), { target: { value: '协作、设计' } });
    fireEvent.click(screen.getByRole('button', { name: /产品上新/ }));
    fireEvent.click(screen.getByRole('button', { name: '生成文案' }));

    expect(await screen.findByText('已按当前模板生成文案，可继续修改。')).toBeInTheDocument();
    const preview = screen.getByRole('img', { name: '海报预览' });
    expect(preview).toHaveAttribute('width', '1200');
    expect(preview).toHaveAttribute('height', '1500');
    expect(previewSource()).toContain('秋日开放日');
    expect(previewSource()).toContain('为合作伙伴而设计');
    expect(screen.getByText('1200 × 1500 px')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '保存设置' }));
    expect(await screen.findByText('设置已保存')).toBeInTheDocument();
    expect(backend.records.get('Bearer token-writer')).toMatchObject({
      revision: 1,
      data: {
        version: 1,
        template: 'product',
        headline: '秋日开放日',
        subhead: '为合作伙伴而设计',
        brief: { topic: '秋日开放日', tone: 'steady' },
      },
    });

    fireEvent.click(screen.getByRole('button', { name: '导出 PNG' }));
    await waitFor(() => expect(saveBlobDownload).toHaveBeenCalledTimes(1));
    const [blob, name] = vi.mocked(saveBlobDownload).mock.calls[0]!;
    expect(blob.type).toBe('image/png');
    expect(name).toBe('海报-秋日开放日.png');
    const bytes = await blobBytes(blob);
    expect(Array.from(bytes.slice(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);

    const [markup, width, height] = vi.mocked(rasterizePoster).mock.calls[0]!;
    expect(width).toBe(1200);
    expect(height).toBe(1500);
    expect(markup).toContain('为合作伙伴而设计');
    expect(markup).not.toContain('产品名称');

    first.unmount();
    render(<App />);
    expect(await screen.findByRole('img', { name: '海报预览' })).toHaveAttribute('width', '1200');
    expect(previewSource()).toContain('秋日开放日');
    expect(screen.getByRole('button', { name: /产品上新/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('shows the blank-export error beside the toolbar without downloading', async () => {
    posterServer();
    render(<App />);
    await screen.findByLabelText('海报主题');

    fireEvent.click(screen.getByRole('button', { name: '导出 PNG' }));

    const alert = await screen.findByRole('alert');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(alert).toHaveTextContent('请先填写主标题，再导出 PNG。');
    expect(alert.closest('.poster-toolbar')).not.toBeNull();
    expect(alert.previousElementSibling).toHaveClass('poster-actions');
    expect(saveBlobDownload).not.toHaveBeenCalled();
    expect(rasterizePoster).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /品牌发布/ }));
    expect(screen.getByRole('button', { name: /品牌发布/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('img', { name: '海报预览' })).toBeInTheDocument();
    expect(screen.queryByText('请先填写主标题，再导出 PNG。')).not.toBeInTheDocument();
    expect(saveBlobDownload).not.toHaveBeenCalled();
  });

  it('rejects oversized or unsupported photos without losing edits, then recovers a failed save', async () => {
    const backend = posterServer();
    render(<App />);
    await screen.findByLabelText('活动主题');

    fireEvent.change(screen.getByLabelText('活动主题'), {
      target: { value: '秋季发布' },
    });
    fireEvent.click(screen.getByRole('button', { name: /品牌发布/ }));
    expect(screen.getByLabelText('品牌主张')).toHaveValue('秋季发布');

    upload(fileOf('说明.txt', 'text/plain', 12));
    expect(await screen.findByText('仅支持 PNG、JPEG 或 WebP 图片。')).toBeInTheDocument();
    expect(screen.getByLabelText('品牌主张')).toHaveValue('秋季发布');
    expect(screen.getByRole('button', { name: /品牌发布/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    upload(fileOf('大图.png', 'image/png', MAX_PHOTO_FILE_BYTES + 1));
    expect(await screen.findByText('图片超过 12 MB，请压缩后再试。')).toBeInTheDocument();
    expect(screen.getByText(/尚未添加图片/)).toBeInTheDocument();
    expect(screen.getByLabelText('品牌主张')).toHaveValue('秋季发布');

    backend.disconnect();
    fireEvent.click(screen.getByRole('button', { name: '保存设置' }));
    expect(await screen.findByText('保存失败，请重试。')).toBeInTheDocument();
    expect(screen.getByLabelText('品牌主张')).toHaveValue('秋季发布');
    expect(screen.getByRole('button', { name: '保存设置' })).toBeEnabled();

    backend.reconnect();
    fireEvent.click(screen.getByRole('button', { name: '保存设置' }));
    expect(await screen.findByText('设置已保存')).toBeInTheDocument();
    expect(backend.records.get('Bearer token-writer')).toMatchObject({
      data: { version: 1, template: 'brand', headline: '秋季发布' },
    });
  });
});
