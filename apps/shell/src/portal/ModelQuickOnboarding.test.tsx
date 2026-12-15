import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, api } from '../api/client';
import type { ModelConfiguration, ModelOperations, ModelRouteHealth } from '../api/modelOperations';
import { ModelOperationsConsole } from './ModelOperationsConsole';

const empty: ModelOperations = { revision: 3, channels: [], models: [], health: [] };

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function renderConsole(data = empty) {
  const consolePage = render(
    <ModelOperationsConsole
      token="operator-session"
      resource={{ status: 'ready', data }}
      reload={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: '模型映射' }));
  fireEvent.click(screen.getByText('兼容设置', { selector: 'summary' }));
  fireEvent.click(screen.getByRole('button', { name: '旧版快速接入' }));
  return consolePage;
}

function installOperationsMock({ credentialFailures = 0 }: { credentialFailures?: number } = {}) {
  let failures = credentialFailures;
  let configured = false;
  let snapshot: ModelOperations = clone(empty);

  const save = vi
    .spyOn(api, 'saveModelOperations')
    .mockImplementation(async (_token: string, body: ModelConfiguration) => {
      const health: ModelRouteHealth[] = body.models.flatMap((model) =>
        model.routes.map(
          (route) =>
            snapshot.health?.find((entry) => entry.routeId === route.id) ?? {
              routeId: route.id,
              state: 'untested' as const,
            },
        ),
      );
      snapshot = {
        ...body,
        revision: snapshot.revision + 1,
        channels: body.channels.map((channel) => ({
          ...channel,
          credentials: channel.credentials.map((credential) => ({
            ...credential,
            configured,
          })),
        })),
        health,
      };
      return clone(snapshot);
    });

  const saveCredential = vi
    .spyOn(api, 'saveModelCredential')
    .mockImplementation(async (_token: string, id: string) => {
      if (failures > 0) {
        failures -= 1;
        throw new ApiError(503, 'CREDENTIAL_STORAGE_FAILED', 'unavailable');
      }
      configured = true;
      snapshot = {
        ...snapshot,
        revision: snapshot.revision + 1,
        channels: snapshot.channels.map((channel) => ({
          ...channel,
          credentials: channel.credentials.map((credential) =>
            credential.id === id ? { ...credential, configured: true } : credential,
          ),
        })),
      };
    });

  const load = vi.spyOn(api, 'modelOperations').mockImplementation(async () => clone(snapshot));

  const test = vi
    .spyOn(api, 'testModelRoute')
    .mockImplementation(async (_token: string, routeId: string, capability) => {
      const health: ModelRouteHealth[] = snapshot.models.flatMap((model) =>
        model.routes.map((route) => ({
          routeId: route.id,
          state: route.id === routeId ? 'closed' : 'untested',
          verifiedCapabilities: route.id === routeId ? [capability] : [],
        })),
      );
      snapshot = { ...snapshot, health };
      return { routeId, capability, status: 'verified' as const };
    });

  const discover = vi.spyOn(api, 'discoverModelCredential').mockResolvedValue({
    items: [{ id: 'vendor-chat-alpha' }, { id: 'vendor-chat-beta' }],
  });
  return { save, saveCredential, load, test, discover, snapshot: () => clone(snapshot) };
}

afterEach(() => {
  vi.restoreAllMocks();
});

async function connect() {
  const url = screen.getByLabelText('API 基础地址（Base URL）') as HTMLInputElement;
  if (
    !url.value &&
    (screen.getByLabelText('供应商') as HTMLSelectElement).value === 'openai_compatible'
  ) {
    fireEvent.change(url, { target: { value: 'https://compatible.example.test/v1' } });
  }
  fireEvent.change(screen.getByLabelText('API Key'), { target: { value: 'synthetic-key' } });
  fireEvent.click(screen.getByRole('button', { name: /连接供应商/ }));
}

async function selectModel(id: string) {
  fireEvent.change(await screen.findByLabelText('搜索模型'), { target: { value: id } });
  fireEvent.click(await screen.findByRole('option', { name: new RegExp(id) }));
  await screen.findByLabelText('输入价格（点 / 1M Token）');
}

function setPrices(input = '12.345') {
  fireEvent.change(screen.getByLabelText('输入价格（点 / 1M Token）'), {
    target: { value: input },
  });
  fireEvent.change(screen.getByLabelText('输出价格（点 / 1M Token）'), {
    target: { value: '0.001' },
  });
}

describe('供应商模型接入', () => {
  it('creates a native H3 video mapping with per-second prices without running a probe', async () => {
    const mocks = installOperationsMock();
    renderConsole();
    fireEvent.click(screen.getByRole('button', { name: '使用 MiniMax-H3 官方模板' }));
    expect(screen.getByLabelText('供应商')).toHaveValue('minimax');
    expect(screen.getByLabelText('API 基础地址（Base URL）')).toHaveValue('https://api.minimax.io');
    await connect();
    fireEvent.click(await screen.findByRole('button', { name: 'MiniMax-H3 视频模板' }));
    expect(screen.getByLabelText('调用 ID')).toHaveValue('minimax-h3');
    expect(screen.getByRole('checkbox', { name: '视频生成' })).toBeChecked();
    expect(screen.queryByRole('checkbox', { name: '聊天' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('输入价格（点 / 1M Token）')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('768P 价格（点 / 秒）'), { target: { value: '0.35' } });
    fireEvent.change(screen.getByLabelText('2K 价格（点 / 秒）'), { target: { value: '0.9' } });
    fireEvent.click(screen.getByRole('button', { name: '保存映射草稿' }));
    await screen.findByText('映射草稿已保存。');
    expect(mocks.snapshot().models).toMatchObject([
      {
        id: 'minimax-h3',
        enabled: false,
        maxOutputTokens: 0,
        capabilities: ['video_generation'],
        prices: [
          { capability: 'video_generation', unit: 'video_768p_second', pointsMicros: 350_000 },
          { capability: 'video_generation', unit: 'video_2k_second', pointsMicros: 900_000 },
        ],
        routes: [{ upstreamModel: 'MiniMax-H3', capabilities: ['video_generation'] }],
      },
    ]);
    expect(mocks.discover).not.toHaveBeenCalled();
    expect(mocks.test).not.toHaveBeenCalled();
  });

  it('prefills the official MiniMax connection and saves the exact M3 recommendation as an editable draft', async () => {
    const mocks = installOperationsMock();
    mocks.discover.mockResolvedValue({
      items: [
        { id: 'MiniMax-M3.1-Flash' },
        { id: 'other/MiniMax-M3' },
        { id: 'MiniMax-H3' },
        { id: 'MiniMax-M3' },
      ],
    });
    renderConsole();

    fireEvent.click(screen.getByRole('button', { name: '使用 MiniMax-M3 官方模板' }));
    expect(screen.getByLabelText('供应商')).toHaveValue('openai_compatible');
    expect(screen.getByLabelText('API 基础地址（Base URL）')).toHaveValue(
      'https://api.minimax.io/v1',
    );
    await connect();
    fireEvent.click(await screen.findByRole('button', { name: 'MiniMax-M3 模板' }));
    expect(screen.getByLabelText('调用 ID')).toHaveValue('minimax-m3');
    expect(screen.getByLabelText('显示名称（可选）')).toHaveValue('MiniMax-M3');
    expect(screen.getByRole('checkbox', { name: '工具调用' })).toBeChecked();
    const imageUnderstanding = screen.getByRole('checkbox', { name: '图片理解' });
    expect(imageUnderstanding).toBeChecked();
    expect(screen.queryByRole('checkbox', { name: '视频理解' })).not.toBeInTheDocument();
    fireEvent.click(imageUnderstanding);
    fireEvent.change(screen.getByLabelText('调用 ID'), { target: { value: 'team-m3' } });
    setPrices();
    fireEvent.click(screen.getByRole('button', { name: '保存映射草稿' }));

    await screen.findByText('映射草稿已保存。');
    expect(mocks.snapshot().models).toMatchObject([
      {
        id: 'team-m3',
        displayName: 'MiniMax-M3',
        enabled: false,
        contextTokens: 1_000_000,
        maxOutputTokens: 131_072,
        capabilities: ['chat', 'tools'],
        prices: expect.arrayContaining([
          { capability: 'chat', unit: 'input_tokens_1k', pointsMicros: 12345 },
        ]),
        routes: [{ upstreamModel: 'MiniMax-M3', capabilities: ['chat', 'tools'] }],
      },
    ]);
    expect(mocks.test).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'MiniMax-M3 team-m3' }));
    const output = await screen.findByLabelText('输出上限（Token，0 使用默认值）');
    const context = screen.getByLabelText('上下文窗口（Token，可选）');
    expect(output).toHaveValue(131_072);
    expect(context).toHaveValue(1_000_000);
    expect(screen.getByRole('button', { name: '发布模型' })).toBeDisabled();
    fireEvent.change(output, { target: { value: '65536' } });
    fireEvent.change(context, { target: { value: '900000' } });
    fireEvent.click(screen.getByRole('button', { name: '保存草稿' }));
    await waitFor(() =>
      expect(mocks.snapshot().models[0]).toMatchObject({
        id: 'team-m3',
        maxOutputTokens: 65_536,
        contextTokens: 900_000,
        routes: [{ upstreamModel: 'MiniMax-M3' }],
      }),
    );
  });

  it.each([
    ['https://api.minimax.io/v1', 'MiniMax-M3.1-Flash'],
    ['https://api.minimax.io/v1', 'other/MiniMax-M3'],
    ['https://api.minimax.io/v1', 'minimax-m3'],
    ['https://api.minimax.io.example.test/v1', 'MiniMax-M3'],
  ])('offers only generic mapping for %s and %s', async (url, id) => {
    const mocks = installOperationsMock();
    mocks.discover.mockResolvedValue({ items: [{ id }] });
    renderConsole();
    fireEvent.change(screen.getByLabelText('API 基础地址（Base URL）'), { target: { value: url } });
    await connect();

    await screen.findByRole('option', { name: id });
    expect(screen.queryByRole('button', { name: 'MiniMax-M3 模板' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '创建模型映射' }));
    fireEvent.click(screen.getByRole('option', { name: id }));
    fireEvent.change(screen.getByLabelText('市场模型模板'), { target: { value: 'minimax-m3' } });
    expect(screen.queryByRole('checkbox', { name: '工具调用' })).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: '图片理解' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '保存映射草稿' }));
    await screen.findByText('映射草稿已保存。');
    expect(mocks.snapshot().models[0]).toMatchObject({
      capabilities: ['chat'],
      maxOutputTokens: 2048,
      routes: [{ upstreamModel: id }],
    });
    expect(mocks.snapshot().models[0]).not.toHaveProperty('contextTokens');
  });

  it('keeps the official H3 video model out of legacy chat drafts while accepting other manual IDs', async () => {
    const mocks = installOperationsMock();
    mocks.discover.mockResolvedValue({ items: [{ id: 'MiniMax-H3' }, { id: 'MiniMax-M3' }] });
    renderConsole();
    fireEvent.change(screen.getByLabelText('API 基础地址（Base URL）'), {
      target: { value: 'https://api.minimax.io/v1' },
    });
    await connect();

    await screen.findByRole('option', { name: 'MiniMax-M3' });
    expect(screen.queryByRole('option', { name: 'MiniMax-H3' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '手动输入模型 ID' }));
    const upstream = screen.getByLabelText('上游模型 ID');
    fireEvent.change(upstream, { target: { value: 'MiniMax-H3' } });
    fireEvent.click(screen.getByRole('button', { name: '使用此模型' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('MiniMax-H3');
    expect(mocks.snapshot().models).toHaveLength(0);

    fireEvent.change(upstream, { target: { value: 'Unlisted-Chat' } });
    fireEvent.click(screen.getByRole('button', { name: '使用此模型' }));
    await screen.findByRole('heading', { name: '定价与测试' });
    expect(mocks.snapshot().models[0]?.routes[0]?.upstreamModel).toBe('Unlisted-Chat');
  });

  it('prefills the official DeepSeek connection and saves the canonical Flash template as an untested draft', async () => {
    const mocks = installOperationsMock();
    mocks.discover.mockResolvedValue({ items: [{ id: 'deepseek-flash' }] });
    renderConsole();

    fireEvent.click(screen.getByRole('button', { name: '使用 DeepSeek V4.1 Flash 官方模板' }));
    expect(screen.getByLabelText('供应商')).toHaveValue('deepseek');
    expect(screen.getByLabelText('API 基础地址（Base URL）')).toHaveValue(
      'https://api.deepseek.com',
    );
    expect(mocks.save).not.toHaveBeenCalled();
    await connect();
    fireEvent.click(await screen.findByRole('button', { name: 'DeepSeek V4.1 Flash 模板' }));
    expect(screen.getByLabelText('市场模型模板')).toHaveValue('deepseek-flash');
    expect(screen.getByLabelText('调用 ID')).toHaveValue('deepseek-flash');
    expect(screen.getByLabelText('显示名称（可选）')).toHaveValue('DeepSeek V4.1 Flash');
    expect(screen.getByRole('checkbox', { name: '聊天' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: '深度推理' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: '工具调用' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: '图片理解' })).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: '保存映射草稿' }));

    await screen.findByText('映射草稿已保存。');
    expect(mocks.save.mock.calls[1]?.[1].models).toMatchObject([
      {
        id: 'deepseek-flash',
        displayName: 'DeepSeek V4.1 Flash',
        enabled: false,
        contextTokens: 1_048_576,
        maxOutputTokens: 393_216,
        capabilities: ['chat', 'reasoning', 'tools', 'image_understanding'],
        prices: [],
        routes: [
          {
            upstreamModel: 'deepseek-flash',
            capabilities: ['chat', 'reasoning', 'tools', 'image_understanding'],
          },
        ],
      },
    ]);
    const saved = mocks.snapshot().models[0]!;
    expect(mocks.snapshot().health).toMatchObject([
      { routeId: saved.routes[0]!.id, state: 'untested' },
    ]);
    expect(mocks.test).not.toHaveBeenCalled();
  });

  it.each(['deepseek-v4-flash', 'deepseek-v4-flash-vision-exp'])(
    'prefills the canonical Flash mapping for the official native alias %s without rewriting the upstream ID',
    async (alias) => {
      const mocks = installOperationsMock();
      mocks.discover.mockResolvedValue({ items: [{ id: alias }] });
      renderConsole();

      fireEvent.click(screen.getByRole('button', { name: '使用 DeepSeek V4.1 Flash 官方模板' }));
      await connect();
      fireEvent.click(await screen.findByRole('button', { name: 'DeepSeek V4.1 Flash 模板' }));
      expect(screen.getByLabelText('市场模型模板')).toHaveValue('deepseek-flash');
      expect(screen.getByLabelText('调用 ID')).toHaveValue('deepseek-flash');
      expect(screen.getByLabelText('显示名称（可选）')).toHaveValue('DeepSeek V4.1 Flash');
      expect(screen.getByRole('checkbox', { name: '深度推理' })).toBeChecked();
      fireEvent.click(screen.getByRole('button', { name: '保存映射草稿' }));

      await screen.findByText('映射草稿已保存。');
      expect(mocks.snapshot().models[0]).toMatchObject({
        id: 'deepseek-flash',
        displayName: 'DeepSeek V4.1 Flash',
        enabled: false,
        contextTokens: 1_048_576,
        maxOutputTokens: 393_216,
        capabilities: ['chat', 'reasoning', 'tools', 'image_understanding'],
        routes: [
          {
            upstreamModel: alias,
            capabilities: ['chat', 'reasoning', 'tools', 'image_understanding'],
          },
        ],
      });
      expect(mocks.test).not.toHaveBeenCalled();
    },
  );

  it('prefers the canonical native Flash ID when the catalog also exposes a temporary alias', async () => {
    const mocks = installOperationsMock();
    mocks.discover.mockResolvedValue({
      items: [{ id: 'deepseek-v4-flash' }, { id: 'deepseek-flash' }],
    });
    renderConsole();

    fireEvent.click(screen.getByRole('button', { name: '使用 DeepSeek V4.1 Flash 官方模板' }));
    await connect();
    fireEvent.click(await screen.findByRole('button', { name: 'DeepSeek V4.1 Flash 模板' }));
    fireEvent.click(screen.getByRole('button', { name: '保存映射草稿' }));

    await screen.findByText('映射草稿已保存。');
    expect(mocks.snapshot().models[0]?.routes[0]?.upstreamModel).toBe('deepseek-flash');
    expect(mocks.test).not.toHaveBeenCalled();
  });

  it('keeps a native Flash variant on the generic chat-only mapping path', async () => {
    const mocks = installOperationsMock();
    mocks.discover.mockResolvedValue({ items: [{ id: 'deepseek-v4-flash-economy' }] });
    renderConsole();

    fireEvent.click(screen.getByRole('button', { name: '使用 DeepSeek V4.1 Flash 官方模板' }));
    await connect();
    await screen.findByRole('option', { name: 'deepseek-v4-flash-economy' });
    expect(
      screen.queryByRole('button', { name: 'DeepSeek V4.1 Flash 模板' }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('option', { name: 'deepseek-v4-flash-economy' }));
    expect(screen.getByLabelText('市场模型模板')).toHaveValue('');
    expect(screen.getByLabelText('调用 ID')).toHaveValue('');
    expect(screen.queryByRole('checkbox', { name: '深度推理' })).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: '工具调用' })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('调用 ID'), { target: { value: 'native-variant' } });
    fireEvent.click(screen.getByRole('button', { name: '保存映射草稿' }));

    await screen.findByText('映射草稿已保存。');
    expect(mocks.snapshot().models[0]).toMatchObject({
      id: 'native-variant',
      maxOutputTokens: 2048,
      capabilities: ['chat'],
      routes: [{ upstreamModel: 'deepseek-v4-flash-economy', capabilities: ['chat'] }],
    });
    expect(mocks.snapshot().models[0]).not.toHaveProperty('contextTokens');
    expect(mocks.test).not.toHaveBeenCalled();
  });

  it('does not infer a native Flash alias on a third-party compatible route', async () => {
    const mocks = installOperationsMock();
    mocks.discover.mockResolvedValue({ items: [{ id: 'deepseek-v4-flash' }] });
    renderConsole();
    await connect();
    await screen.findByRole('option', { name: 'deepseek-v4-flash' });
    expect(
      screen.queryByRole('button', { name: 'DeepSeek V4.1 Flash 模板' }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '创建模型映射' }));
    fireEvent.click(screen.getByRole('option', { name: 'deepseek-v4-flash' }));
    expect(screen.getByLabelText('市场模型模板')).toHaveValue('');
    expect(screen.queryByRole('checkbox', { name: '深度推理' })).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: '工具调用' })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('调用 ID'), { target: { value: 'gateway-alias' } });
    fireEvent.click(screen.getByRole('button', { name: '保存映射草稿' }));

    await screen.findByText('映射草稿已保存。');
    expect(mocks.snapshot().models[0]).toMatchObject({
      id: 'gateway-alias',
      maxOutputTokens: 2048,
      capabilities: ['chat'],
      routes: [{ upstreamModel: 'deepseek-v4-flash', capabilities: ['chat'] }],
    });
    expect(mocks.snapshot().models[0]).not.toHaveProperty('contextTokens');
    expect(mocks.test).not.toHaveBeenCalled();
  });

  it('saves 32 aliases in one revision with exact upstream bindings and independent route IDs', async () => {
    const mocks = installOperationsMock();
    const upstream = 'deepseek/deepseek-v4.1-flash';
    mocks.discover.mockResolvedValue({
      items: [{ id: 'deepseek/deepseek-v4.1-flash-economy' }, { id: upstream }],
    });
    renderConsole();
    await connect();
    fireEvent.click(await screen.findByRole('button', { name: 'DeepSeek V4.1 Flash 模板' }));
    expect(screen.getByLabelText('调用 ID')).toHaveValue('deepseek-flash');
    expect(screen.getByLabelText('显示名称（可选）')).toHaveValue('DeepSeek V4.1 Flash');
    expect(screen.queryByRole('checkbox', { name: '深度推理' })).not.toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: '工具调用' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: '图片理解' })).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: '批量粘贴' }));
    const entries = screen.getByLabelText('调用 ID 和显示名称');
    fireEvent.change(entries, { target: { value: 'glm5.3\nGLM5.3' } });
    fireEvent.click(screen.getByRole('button', { name: '保存映射草稿' }));
    expect(screen.getByRole('alert')).toHaveTextContent('调用 ID「GLM5.3」在本次映射中重复');
    expect(mocks.save).toHaveBeenCalledTimes(1);

    const labels = Array.from({ length: 32 }, (_, index) => `alias-${index} | 模型 ${index}`);
    fireEvent.change(entries, { target: { value: labels.join('\n') } });
    setPrices();
    fireEvent.click(screen.getByRole('button', { name: '保存映射草稿' }));
    await screen.findByText(/已创建 32 个映射/);
    expect(mocks.save).toHaveBeenCalledTimes(2);
    const request = mocks.save.mock.calls[1]![1];
    expect(request.revision).toBe(5);
    expect(request.models).toHaveLength(32);
    expect(new Set(request.models.map((model) => model.routes[0]?.id)).size).toBe(32);
    expect(request.models).toEqual(
      labels.map((_, index) =>
        expect.objectContaining({
          id: `alias-${index}`,
          displayName: `模型 ${index}`,
          enabled: false,
          prices: [
            { capability: 'chat', unit: 'input_tokens_1k', pointsMicros: 12345 },
            { capability: 'chat', unit: 'output_tokens_1k', pointsMicros: 1 },
            { capability: 'tools', unit: 'input_tokens_1k', pointsMicros: 12345 },
            { capability: 'tools', unit: 'output_tokens_1k', pointsMicros: 1 },
            { capability: 'image_understanding', unit: 'input_tokens_1k', pointsMicros: 12345 },
            { capability: 'image_understanding', unit: 'output_tokens_1k', pointsMicros: 1 },
          ],
          routes: [
            expect.objectContaining({
              upstreamModel: upstream,
              capabilities: ['chat', 'tools', 'image_understanding'],
              channelId: request.channels[0]!.id,
              endpointId: request.channels[0]!.endpoints[0]!.id,
              credentialId: request.channels[0]!.credentials[0]!.id,
            }),
          ],
        }),
      ),
    );
    expect(mocks.test).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '模型 31 alias-31' }));
    expect(await screen.findByLabelText(/显示名称|展示名称/)).toHaveValue('模型 31');
  });

  it('keeps general mapping available when the compatible catalog only offers variants', async () => {
    const mocks = installOperationsMock();
    mocks.discover.mockResolvedValue({
      items: [{ id: 'deepseek/deepseek-v4.1-flash-economy' }, { id: 'deepseek/deepseek-v4-pro' }],
    });
    renderConsole();
    await connect();
    const search = await screen.findByLabelText('搜索模型');
    expect(screen.queryByRole('button', { name: 'DeepSeek V4.1 Flash 模板' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '创建模型映射' }));
    fireEvent.change(search, { target: { value: 'economy' } });
    fireEvent.click(await screen.findByRole('option', { name: /flash-economy/ }));
    expect(await screen.findByLabelText('调用 ID')).toBeInTheDocument();
    expect(mocks.save).toHaveBeenCalledTimes(1);
    expect(mocks.test).not.toHaveBeenCalled();
  });

  it('reuses a stored connection after reopening and opens the configured official model instead of duplicating it', async () => {
    const mocks = installOperationsMock();
    const first = renderConsole();
    await connect();
    await selectModel('vendor-chat-alpha');
    first.unmount();
    const saved = mocks.snapshot();
    renderConsole(saved);
    expect(screen.queryByLabelText('API Key')).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole('option', { name: /vendor-chat-alpha/ }));
    expect(await screen.findByLabelText(/显示名称|展示名称/)).toHaveValue(
      saved.models[0]!.displayName,
    );
    expect(mocks.discover).toHaveBeenCalledTimes(2);
    expect(mocks.saveCredential).toHaveBeenCalledTimes(1);
    expect(mocks.save).toHaveBeenCalledTimes(2);
  });

  it('switches credentials during discovery, refreshes only the current catalog, and selects a cross-vendor ID by keyboard', async () => {
    const mocks = installOperationsMock();
    const data: ModelOperations = {
      ...empty,
      channels: ['a', 'b'].map((id) => ({
        id,
        name: id,
        protocol: 'openai_compatible',
        endpoints: [{ id, url: 'https://' + id + '.example.test/v1' }],
        credentials: [{ id, endpointId: id, label: id, configured: true }],
      })),
    };
    let resolveA!: (data: { items: { id: string }[] }) => void;
    mocks.discover
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveA = resolve;
          }),
      )
      .mockResolvedValueOnce({
        items: [{ id: 'anthropic/claude-example' }, { id: 'qwen/qwen-example' }],
      })
      .mockResolvedValueOnce({
        items: [{ id: 'google/gemini-current:free' }, { id: 'openai/gpt-test' }],
      });
    renderConsole(data);
    await waitFor(() => expect(mocks.discover).toHaveBeenCalledWith('operator-session', 'a'));
    fireEvent.change(screen.getByRole('combobox', { name: '供应商连接' }), {
      target: { value: 'b' },
    });
    await screen.findByRole('option', { name: /anthropic\/claude-example/ });
    resolveA({ items: [{ id: 'stale-a' }] });
    fireEvent.click(screen.getByRole('button', { name: '刷新模型' }));
    const input = await screen.findByRole('combobox', { name: '搜索模型' });
    await screen.findByRole('option', { name: /google\/gemini-current:free/ });
    expect(screen.queryByText('stale-a')).not.toBeInTheDocument();
    expect(screen.queryByText('qwen/qwen-example')).not.toBeInTheDocument();
    expect(mocks.discover.mock.calls.map((call) => call[1])).toEqual(['a', 'b', 'b']);
    fireEvent.change(input, { target: { value: 'GEMINI' } });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter' });
    await screen.findByLabelText('输入价格（点 / 1M Token）');
    expect(mocks.save.mock.calls[0]![1].models[0]?.routes[0]).toMatchObject({
      upstreamModel: 'google/gemini-current:free',
      credentialId: 'b',
    });
    expect(mocks.saveCredential).not.toHaveBeenCalled();
    expect(mocks.test).not.toHaveBeenCalled();
  });

  it('allows repairing a rejected channel before saving the credential', async () => {
    const mocks = installOperationsMock();
    mocks.save.mockRejectedValueOnce(new ApiError(400, 'INVALID_REQUEST', 'invalid endpoint'));
    renderConsole();
    await connect();
    await waitFor(() => expect(screen.getByLabelText('API 基础地址（Base URL）')).toBeEnabled());
    expect(mocks.saveCredential).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('API 基础地址（Base URL）'), {
      target: { value: 'https://corrected.example.test' },
    });
    await connect();
    await screen.findByLabelText('搜索模型');
    expect(mocks.save.mock.calls[1]![1].channels[0]!.endpoints[0]!.url).toBe(
      'https://corrected.example.test',
    );
  });

  it('connects and fetches the model list before writing a disabled model, then prices, tests and publishes', async () => {
    const mocks = installOperationsMock();
    renderConsole();
    expect(screen.getByLabelText('供应商')).toHaveValue('openai_compatible');
    expect(screen.getByLabelText('API 基础地址（Base URL）')).toHaveValue('');
    expect(screen.queryByLabelText('输入价格（点 / 1M Token）')).not.toBeInTheDocument();
    await connect();
    await screen.findByLabelText('搜索模型');
    expect(mocks.save.mock.calls[0]?.[1]).toMatchObject({
      revision: 3,
      channels: [{ protocol: 'openai_compatible' }],
      models: [],
    });
    const channel = mocks.save.mock.calls[0]![1].channels[0]!;
    const credential = channel.credentials[0]!;
    expect(mocks.saveCredential).toHaveBeenCalledWith(
      'operator-session',
      credential.id,
      4,
      'synthetic-key',
    );
    expect(mocks.discover).toHaveBeenCalledWith('operator-session', credential.id);
    expect(mocks.saveCredential.mock.invocationCallOrder[0]!).toBeLessThan(
      mocks.discover.mock.invocationCallOrder[0]!,
    );
    expect(screen.queryByLabelText('API Key')).not.toBeInTheDocument();
    await selectModel('vendor-chat-beta');
    expect(mocks.save.mock.calls[1]?.[1]).toMatchObject({
      revision: 5,
      models: [
        {
          enabled: false,
          routes: [
            {
              channelId: channel.id,
              endpointId: credential.endpointId,
              credentialId: credential.id,
              upstreamModel: 'vendor-chat-beta',
            },
          ],
        },
      ],
    });
    expect(screen.queryByRole('button', { name: '发布模型' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('展示名称')).toHaveValue('vendor-chat-beta');
    fireEvent.change(screen.getByLabelText('展示名称'), { target: { value: '团队模型' } });
    setPrices();
    fireEvent.click(screen.getByRole('button', { name: '保存定价并测试链路' }));
    const publish = await screen.findByRole('button', { name: '发布模型' });
    const priced = mocks.save.mock.calls[2]![1];
    expect(priced.models[0]?.displayName).toBe('团队模型');
    expect(priced).toMatchObject({
      revision: 6,
      models: [
        {
          enabled: false,
          prices: [
            { unit: 'input_tokens_1k', pointsMicros: 12345 },
            { unit: 'output_tokens_1k', pointsMicros: 1 },
          ],
        },
      ],
    });
    expect(mocks.save.mock.invocationCallOrder[2]!).toBeLessThan(
      mocks.test.mock.invocationCallOrder[0]!,
    );
    expect(mocks.save).toHaveBeenCalledTimes(3);
    fireEvent.click(publish);
    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(4));
    expect(mocks.save.mock.calls[3]![1]).toMatchObject({
      revision: 7,
      models: [{ ...priced.models[0], enabled: true }],
    });
    expect(JSON.stringify(mocks.save.mock.calls)).not.toContain('synthetic-key');
    expect(JSON.stringify(window.localStorage)).not.toContain('synthetic-key');
  });

  it('preserves the saved channel and retries only the credential after a failed key write', async () => {
    const mocks = installOperationsMock({ credentialFailures: 1 });
    renderConsole();
    await connect();
    await waitFor(() => expect(mocks.saveCredential).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByLabelText('API Key')).toBeEnabled());
    expect(screen.getByLabelText('API Key')).toHaveValue('');
    expect(mocks.discover).not.toHaveBeenCalled();
    await connect();
    await screen.findByLabelText('搜索模型');
    expect(mocks.saveCredential.mock.calls[1]).toEqual(mocks.saveCredential.mock.calls[0]);
    expect(mocks.save).toHaveBeenCalledTimes(1);
  });

  it.each(['unsupported', 'failed', 'empty'])(
    'supports manual selection on a %s list without storing the key twice',
    async (kind) => {
      const mocks = installOperationsMock();
      if (kind === 'empty') mocks.discover.mockResolvedValueOnce({ items: [] });
      else
        mocks.discover.mockRejectedValueOnce(
          new ApiError(
            kind === 'unsupported' ? 422 : 502,
            kind === 'unsupported' ? 'MODEL_DISCOVERY_UNSUPPORTED' : 'MODEL_DISCOVERY_FAILED',
            'unavailable',
          ),
        );
      renderConsole();
      await connect();
      const model = await screen.findByLabelText('上游模型 ID');
      fireEvent.change(model, { target: { value: 'account-manual-model' } });
      fireEvent.click(screen.getByRole('button', { name: /使用此模型/ }));
      await screen.findByLabelText('输入价格（点 / 1M Token）');
      expect(mocks.save.mock.calls[1]![1].models[0]).toMatchObject({
        enabled: false,
        routes: [{ upstreamModel: 'account-manual-model' }],
      });
      expect(mocks.saveCredential).toHaveBeenCalledTimes(1);
    },
  );

  it('reuses saved prices after a failed probe and rejects unconfirmed probe results', async () => {
    const mocks = installOperationsMock();
    renderConsole();
    await connect();
    await selectModel('vendor-chat-alpha');
    setPrices();
    const probe = screen.getByRole('button', { name: '保存定价并测试链路' });
    mocks.save.mockRejectedValueOnce(new Error('Save failed'));
    fireEvent.click(probe);
    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(3));
    expect(mocks.test).not.toHaveBeenCalled();
    await waitFor(() => expect(probe).toBeEnabled());
    mocks.test.mockRejectedValueOnce(new Error('Provider failed'));
    fireEvent.click(probe);
    await waitFor(() => expect(mocks.test).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(probe).toBeEnabled());
    expect(screen.queryByRole('button', { name: '发布模型' })).not.toBeInTheDocument();
    mocks.test.mockResolvedValueOnce({ routeId: 'other', status: 'verified', capability: 'chat' });
    fireEvent.click(probe);
    await waitFor(() => expect(mocks.test).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(probe).toBeEnabled());
    expect(screen.queryByRole('button', { name: '发布模型' })).not.toBeInTheDocument();
    fireEvent.click(probe);
    await screen.findByRole('button', { name: '发布模型' });
    expect(mocks.save).toHaveBeenCalledTimes(4);
  });

  it('uses the GLM default and validates explicit OpenAI and Qwen connection settings', async () => {
    const mocks = installOperationsMock();
    renderConsole();
    fireEvent.change(screen.getByLabelText('供应商'), { target: { value: 'glm' } });
    expect(screen.getByLabelText('API 基础地址（Base URL）')).toHaveValue(
      'https://open.bigmodel.cn',
    );
    fireEvent.change(screen.getByLabelText('供应商'), { target: { value: 'openai' } });
    expect(screen.getByLabelText('API 基础地址（Base URL）')).toHaveValue('');
    await connect();
    expect(mocks.save).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('供应商'), { target: { value: 'qwen' } });
    expect(screen.getByLabelText('API 基础地址（Base URL）')).toHaveValue('');
    expect(screen.getByLabelText('工作空间（可选）')).toBeVisible();
    fireEvent.change(screen.getByLabelText('API 基础地址（Base URL）'), {
      target: { value: 'https://example.test' },
    });
    fireEvent.change(screen.getByLabelText('地域（可选）'), { target: { value: 'invalid/value' } });
    await connect();
    expect(mocks.save).not.toHaveBeenCalled();
  });
});
