import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, api } from '../api/client';
import type { ModelOperations } from '../api/modelOperations';
import { ModelSuppliersPage } from './ModelSuppliersPage';

const base: ModelOperations = {
  revision: 7,
  channels: [
    {
      id: 'upstream',
      name: '测试网关',
      protocol: 'openai_compatible',
      endpoints: [{ id: 'test-endpoint', url: 'https://gateway.example.invalid/v1' }],
      credentials: [
        { id: 'test-key', label: '主密钥', endpointId: 'test-endpoint', configured: true },
      ],
    },
  ],
  models: [],
};

const reference: ModelOperations['models'][number] = {
  id: 'mapped-draft',
  displayName: '草稿映射',
  enabled: false,
  maxOutputTokens: 2048,
  capabilities: ['chat'],
  prices: [],
  routes: [
    {
      id: 'draft-route',
      channelId: 'upstream',
      endpointId: 'test-endpoint',
      credentialId: 'test-key',
      upstreamModel: 'actual/chat',
      capabilities: ['chat'],
      maxInFlight: 1,
      prices: [],
      disabled: true,
    },
  ],
};

function renderSuppliers(
  initial: ModelOperations,
  firstChannel: string | null = 'upstream',
  onOpenMapping = vi.fn(),
) {
  function Harness() {
    const [configuration, setConfiguration] = useState(initial);
    const [channelId, setChannelId] = useState(firstChannel);
    return (
      <ModelSuppliersPage
        token="test-operator"
        configuration={configuration}
        channelId={channelId}
        onSelectChannel={setChannelId}
        onChange={setConfiguration}
        onOpenMapping={onOpenMapping}
        onBusyChange={() => undefined}
      />
    );
  }
  return render(<Harness />);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('供应商接入', () => {
  it('suggests native H3 and saves its upstream price in the actual duration unit', async () => {
    const native: ModelOperations = {
      ...base,
      channels: [{ ...base.channels[0]!, protocol: 'minimax' }],
    };
    const discover = vi.spyOn(api, 'discoverModelCredential').mockResolvedValue({ items: [] });
    const save = vi
      .spyOn(api, 'saveModelOperations')
      .mockImplementation(async (_token, snapshot) => ({
        ...snapshot,
        revision: snapshot.revision + 1,
      }));
    renderSuppliers(native);
    fireEvent.click(screen.getByRole('button', { name: '接入模型' }));
    fireEvent.click(await screen.findByRole('option', { name: 'MiniMax-H3' }));
    fireEvent.change(screen.getByLabelText('768P 成本 / 秒'), { target: { value: '0.15' } });
    expect(screen.queryByLabelText('输入成本 / 1M Token')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '接入模型' }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0]?.[1].channels[0]?.upstreamModels).toMatchObject([
      {
        upstreamModel: 'MiniMax-H3',
        prices: [
          {
            capability: 'video_generation',
            unit: 'video_768p_second',
            currency: 'CNY',
            costMicros: 150_000,
          },
        ],
      },
    ]);
    expect(discover).not.toHaveBeenCalled();
  });

  it('shows an address instead of repeating the supplier name and restores list focus', () => {
    const supplier = base.channels[0]!;
    renderSuppliers(
      {
        ...base,
        channels: [
          supplier,
          { ...supplier, id: 'same-name', name: 'OpenAI 兼容网关' },
          { id: 'no-address', name: 'OpenAI', protocol: 'openai', endpoints: [], credentials: [] },
        ],
      },
      null,
    );
    const [custom, sameName, noAddress] = screen.getAllByRole('listitem');
    expect(within(custom!).getByText('OpenAI 兼容网关')).toBeVisible();
    expect(within(sameName!).getByText('https://gateway.example.invalid/v1')).toBeVisible();
    expect(within(sameName!).getAllByText('OpenAI 兼容网关')).toHaveLength(1);
    expect(within(noAddress!).getAllByText('OpenAI')).toHaveLength(1);

    fireEvent.click(within(custom!).getByRole('button', { name: '管理 测试网关' }));
    fireEvent.click(screen.getByRole('button', { name: '返回供应商' }));
    expect(screen.getByRole('heading', { name: '供应商' })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: '添加供应商' }));
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(screen.getByRole('heading', { name: '供应商' })).toHaveFocus();
  });

  it('confirms removal and preserves the unrelated supplier and mappings', async () => {
    const other = {
      ...base.channels[0]!,
      id: 'other',
      name: '保留供应商',
      endpoints: [{ id: 'other-endpoint', url: 'https://backup.example.invalid' }],
      credentials: [{ id: 'other-key', label: '备用', endpointId: 'other-endpoint' }],
    };
    const unrelated = {
      ...reference,
      routes: [
        {
          ...reference.routes[0]!,
          channelId: other.id,
          endpointId: 'other-endpoint',
          credentialId: 'other-key',
        },
      ],
    };
    const save = vi.spyOn(api, 'saveModelOperations').mockImplementation(async (_token, body) => ({
      ...body,
      revision: body.revision + 1,
    }));
    renderSuppliers({ ...base, channels: [...base.channels, other], models: [unrelated] });
    const remove = screen.getByRole('button', { name: '删除供应商' });
    fireEvent.click(remove);
    const confirmation = screen.getByRole('region', { name: '删除「测试网关」？' });
    expect(within(confirmation).getByRole('button', { name: '取消' })).toHaveFocus();
    expect(save).not.toHaveBeenCalled();

    fireEvent.click(within(confirmation).getByRole('button', { name: '取消' }));
    expect(confirmation).not.toBeInTheDocument();
    expect(remove).toHaveFocus();
    expect(save).not.toHaveBeenCalled();

    fireEvent.click(remove);
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }));
    expect(await screen.findByRole('status')).toHaveTextContent('已删除供应商「测试网关」。');
    expect(screen.getByRole('heading', { name: '供应商' })).toHaveFocus();
    expect(screen.getByRole('button', { name: '管理 保留供应商' })).toBeVisible();
    expect(screen.queryByText('测试网关', { exact: true })).not.toBeInTheDocument();
    expect(save).toHaveBeenCalledExactlyOnceWith('test-operator', {
      revision: 7,
      channels: [other],
      models: [unrelated],
    });
  });

  it('blocks deletion when even a disabled draft route uses the supplier', () => {
    const save = vi.spyOn(api, 'saveModelOperations');
    renderSuppliers({ ...base, models: [reference] });
    fireEvent.click(screen.getByRole('button', { name: '删除供应商' }));
    const confirmation = screen.getByRole('region', { name: '无法删除「测试网关」' });
    expect(within(confirmation).getByText('草稿映射')).toBeVisible();
    expect(within(confirmation).getByText('mapped-draft')).toBeVisible();
    expect(within(confirmation).queryByRole('button', { name: '确认删除' })).toBeNull();
    expect(save).not.toHaveBeenCalled();
  });

  it('confirms removal of an unused stored key and its unused address while retaining model bindings', async () => {
    const supplier = base.channels[0]!;
    const legacyEndpoint = { id: 'retired-endpoint', url: 'https://retired.example.invalid' };
    const legacyKey = {
      id: 'retired-key',
      label: '旧密钥',
      endpointId: legacyEndpoint.id,
      configured: true,
    };
    const registeredKey = {
      id: 'catalog-key',
      label: '目录密钥',
      endpointId: 'test-endpoint',
      configured: true,
    };
    const upstreamModels = [
      {
        id: 'catalog-source',
        endpointId: 'test-endpoint',
        credentialId: 'catalog-key',
        upstreamModel: 'registered/chat',
        prices: [],
      },
    ];
    const save = vi.spyOn(api, 'saveModelOperations').mockImplementation(async (_token, body) => ({
      ...body,
      revision: body.revision + 1,
    }));
    const confirm = vi
      .spyOn(window, 'confirm')
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true);
    renderSuppliers({
      ...base,
      channels: [
        {
          ...supplier,
          endpoints: [...supplier.endpoints, legacyEndpoint],
          credentials: [...supplier.credentials, legacyKey, registeredKey],
          upstreamModels,
        },
      ],
      models: [reference],
    });
    fireEvent.click(screen.getByRole('button', { name: '编辑连接' }));
    expect(screen.getByRole('button', { name: '移除凭据 1' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '移除凭据 3' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '移除地址 2' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '移除凭据 2' }));
    expect(screen.getByRole('button', { name: '移除地址 2' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: '移除地址 2' }));
    fireEvent.click(screen.getByRole('button', { name: '保存供应商' }));
    expect(confirm).toHaveBeenCalledWith(
      expect.stringMatching(/旧密钥[\s\S]*retired\.example\.invalid/),
    );
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '保存供应商' }));
    expect(await screen.findByText('供应商设置已保存。')).toBeVisible();
    expect(save).toHaveBeenCalledExactlyOnceWith('test-operator', {
      revision: 7,
      channels: [
        {
          ...supplier,
          credentials: [
            { id: 'test-key', label: '主密钥', endpointId: 'test-endpoint' },
            { id: 'catalog-key', label: '目录密钥', endpointId: 'test-endpoint' },
          ],
          upstreamModels,
        },
      ],
      models: [reference],
    });
    expect(screen.queryByLabelText('旧密钥 的新 API Key')).not.toBeInTheDocument();
  });

  it('preserves the supplier on a delete conflict and permits retry after refresh', async () => {
    const save = vi
      .spyOn(api, 'saveModelOperations')
      .mockRejectedValueOnce(new ApiError(409, 'CONFIGURATION_CHANGED', 'stale configuration'))
      .mockImplementation(async (_token, body) => ({ ...body, revision: body.revision + 1 }));
    vi.spyOn(api, 'modelOperations').mockResolvedValue({ ...base, revision: 8 });
    renderSuppliers(base);
    fireEvent.click(screen.getByRole('button', { name: '删除供应商' }));
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('请刷新配置后重试');
    expect(screen.getByRole('heading', { name: '测试网关' })).toBeVisible();
    expect(screen.getByRole('button', { name: '确认删除' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '刷新配置' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '确认删除' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }));
    expect(await screen.findByRole('status')).toHaveTextContent('已删除供应商');
    expect(save.mock.calls.map(([, body]) => body.revision)).toEqual([7, 8]);
  });

  it('loads the catalog, persists upstream costs separately, and passes the saved source to mapping', async () => {
    const discover = vi
      .spyOn(api, 'discoverModelCredential')
      .mockResolvedValue({ items: [{ id: 'actual/a' }, { id: 'actual/b' }] });
    const save = vi.spyOn(api, 'saveModelOperations').mockImplementation(async (_token, body) => ({
      ...body,
      revision: body.revision + 1,
      channels: body.channels.map((channel) => ({
        ...channel,
        credentials: channel.credentials.map((key) => ({ ...key, configured: true })),
      })),
    }));
    const onOpenMapping = vi.fn();
    renderSuppliers(base, 'upstream', onOpenMapping);
    expect(screen.getByText('https://gateway.example.invalid/v1')).toBeVisible();
    expect(screen.queryByLabelText('主密钥 的新 API Key')).not.toBeInTheDocument();
    expect(discover).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '接入模型' }));
    fireEvent.change(await screen.findByRole('combobox', { name: '搜索模型' }), {
      target: { value: 'actual/b' },
    });
    fireEvent.click(await screen.findByRole('option', { name: 'actual/b' }));
    fireEvent.change(screen.getByLabelText('输入成本 / 1M Token'), { target: { value: '12.345' } });
    fireEvent.change(screen.getByLabelText('输出成本 / 1M Token'), { target: { value: '0' } });
    fireEvent.change(screen.getByLabelText('币种'), { target: { value: 'USD' } });
    fireEvent.click(screen.getByRole('button', { name: '接入模型' }));

    await screen.findByText('模型已接入。');
    expect(discover).toHaveBeenCalledOnce();
    expect(discover).toHaveBeenCalledWith('test-operator', 'test-key');
    expect(save).toHaveBeenCalledOnce();
    const body = save.mock.calls[0]![1];
    expect(body.models).toEqual([]);
    expect(body.channels[0]!.credentials[0]).not.toHaveProperty('configured');
    const source = body.channels[0]!.upstreamModels![0]!;
    expect(source).toEqual({
      id: expect.any(String),
      credentialId: 'test-key',
      endpointId: 'test-endpoint',
      upstreamModel: 'actual/b',
      maxInFlight: 16,
      prices: [
        { capability: 'chat', unit: 'input_tokens_1k', currency: 'USD', costMicros: 12345 },
        { capability: 'chat', unit: 'output_tokens_1k', currency: 'USD', costMicros: 0 },
      ],
    });
    const connected = screen.getByRole('table', { name: '已接入模型' });
    expect(within(connected).getByText('12.345 USD')).toBeInTheDocument();
    fireEvent.click(within(connected).getByRole('button', { name: '创建映射' }));
    expect(onOpenMapping).toHaveBeenCalledWith('upstream', source);
    fireEvent.click(within(connected).getByRole('button', { name: '编辑' }));
    expect(screen.getByLabelText('输入成本 / 1M Token')).toHaveValue('12.345');
    expect(screen.getByLabelText('输出成本 / 1M Token')).toHaveValue('0');
    expect(screen.getByRole('spinbutton', { name: '共享并发上限' })).toHaveValue(16);
    fireEvent.change(screen.getByRole('spinbutton', { name: '共享并发上限' }), {
      target: { value: '42' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存上游模型' }));
    await screen.findByText('上游模型已保存。');
    const updated = save.mock.calls[1]![1].channels[0]!.upstreamModels![0]!;
    expect(updated).toEqual({ ...source, maxInFlight: 42 });
    expect(within(connected).getByRole('cell', { name: '42' })).toBeInTheDocument();
  });

  it('shows the real default concurrency for a previously registered source', async () => {
    const discover = vi
      .spyOn(api, 'discoverModelCredential')
      .mockResolvedValue({ items: [{ id: 'actual/a' }] });
    renderSuppliers({
      ...base,
      channels: [
        {
          ...base.channels[0]!,
          upstreamModels: [
            {
              id: 'old-source',
              endpointId: 'test-endpoint',
              credentialId: 'test-key',
              upstreamModel: 'actual/a',
              prices: [],
            },
          ],
        },
      ],
    });
    const table = screen.getByRole('table', { name: '已接入模型' });
    expect(within(table).getByRole('cell', { name: '16 默认' })).toBeInTheDocument();
    expect(within(table).getAllByRole('cell', { name: '未设置' })).toHaveLength(2);
    expect(screen.queryByRole('combobox', { name: '搜索模型' })).toBeNull();
    expect(discover).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '接入模型' }));
    expect(await screen.findByRole('option', { name: /actual\/a/ })).toBeInTheDocument();
    expect(discover).toHaveBeenCalledOnce();
  });

  it('allows manual entry when the supplier does not provide a model catalog', async () => {
    vi.spyOn(api, 'discoverModelCredential').mockRejectedValue(
      new ApiError(400, 'MODEL_DISCOVERY_UNSUPPORTED', 'Unavailable'),
    );
    renderSuppliers(base);
    fireEvent.click(screen.getByRole('button', { name: '接入模型' }));
    expect(await screen.findByText('供应商未开放模型目录。')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '手动输入模型 ID' }));
    fireEvent.change(screen.getByLabelText('上游模型 ID'), { target: { value: 'manual/model' } });
    fireEvent.click(screen.getByRole('button', { name: '使用此模型' }));
    expect(screen.getByRole('heading', { name: '接入上游模型' })).toHaveFocus();
    expect(screen.getByText('manual/model')).toBeVisible();
  });

  it.each([
    ['MODEL_DISCOVERY_AUTH', /检查 API Key 和目录访问权限/],
    ['MODEL_DISCOVERY_RATE_LIMITED', /请稍后重试或检查供应商额度/],
    ['MODEL_DISCOVERY_TIMEOUT', /目录响应超时/],
    ['MODEL_DISCOVERY_FAILED', /检查接入地址或手动输入模型 ID/],
  ])('renders a sanitized catalogue diagnosis for %s', async (code, message) => {
    vi.spyOn(api, 'discoverModelCredential').mockRejectedValue(
      new ApiError(502, code, 'raw provider body'),
    );
    renderSuppliers(base);
    fireEvent.click(screen.getByRole('button', { name: '接入模型' }));
    expect(await screen.findByText(message)).toBeVisible();
    expect(screen.queryByText('raw provider body')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '手动输入模型 ID' })).toBeEnabled();
  });

  it('keeps existing advanced prices when updating a basic cost without expanding advanced prices', async () => {
    const savedAdvanced = {
      capability: 'image_generation',
      unit: 'image',
      currency: 'CNY',
      costMicros: 2500,
    } as const;
    const save = vi.spyOn(api, 'saveModelOperations').mockImplementation(async (_token, body) => ({
      ...body,
      revision: body.revision + 1,
    }));
    renderSuppliers({
      ...base,
      channels: [
        {
          ...base.channels[0]!,
          upstreamModels: [
            {
              id: 'priced-source',
              endpointId: 'test-endpoint',
              credentialId: 'test-key',
              upstreamModel: 'priced/model',
              prices: [savedAdvanced],
            },
          ],
        },
      ],
    });
    fireEvent.click(screen.getByRole('button', { name: '编辑' }));
    expect(screen.getByRole('button', { name: '高级成本' })).toBeVisible();
    fireEvent.change(screen.getByLabelText('输入成本 / 1M Token'), { target: { value: '10' } });
    fireEvent.click(screen.getByRole('button', { name: '保存上游模型' }));
    await screen.findByText('上游模型已保存。');
    expect(save.mock.calls[0]![1].channels[0]!.upstreamModels![0]!.prices).toEqual([
      savedAdvanced,
      { capability: 'chat', unit: 'input_tokens_1k', currency: 'CNY', costMicros: 10000 },
    ]);
  });

  it('retains supplier identity and retries just the credentials after a partial create', async () => {
    let saved = { revision: 7, channels: [], models: [] } as ModelOperations;
    const save = vi.spyOn(api, 'saveModelOperations').mockImplementation(async (_token, body) => {
      saved = { ...body, revision: body.revision + 1 };
      return saved;
    });
    vi.spyOn(api, 'modelOperations').mockImplementation(async () => saved);
    const rotate = vi
      .spyOn(api, 'saveModelCredential')
      .mockRejectedValueOnce(new ApiError(502, 'KEY_STORE_UNAVAILABLE', 'Key store unavailable'))
      .mockImplementation(async () => {
        saved = {
          ...saved,
          revision: saved.revision + 1,
          channels: saved.channels.map((channel) => ({
            ...channel,
            credentials: channel.credentials.map((key) => ({ ...key, configured: true })),
          })),
        };
      });
    const discover = vi.spyOn(api, 'discoverModelCredential').mockResolvedValue({ items: [] });
    renderSuppliers(saved, '');
    fireEvent.change(screen.getByLabelText('API 基础地址（HTTPS）'), {
      target: { value: 'https://gateway.example.invalid' },
    });
    fireEvent.change(screen.getByLabelText('API Key', { exact: true }), {
      target: { value: 'synthetic-test-key' },
    });
    fireEvent.click(screen.getByRole('button', { name: '添加供应商' }));

    await screen.findByText(/API Key 未保存/);
    expect(screen.getByLabelText('API Key', { exact: true })).toHaveValue('');
    fireEvent.change(screen.getByLabelText('API Key', { exact: true }), {
      target: { value: 'synthetic-retry-key' },
    });
    fireEvent.click(screen.getByRole('button', { name: '重试保存 Key' }));

    fireEvent.click(await screen.findByRole('button', { name: '接入模型' }));
    await screen.findByText('供应商未返回可用模型。');
    expect(save).toHaveBeenCalledOnce();
    expect(rotate).toHaveBeenCalledTimes(2);
    expect(rotate.mock.calls[0]![1]).toBe(rotate.mock.calls[1]![1]);
    expect(discover).toHaveBeenCalledWith('test-operator', rotate.mock.calls[1]![1]);
  });

  it('keeps legacy routes visible with no key and never writes their costs while registering', async () => {
    const original: ModelOperations = {
      ...base,
      channels: [
        {
          ...base.channels[0]!,
          credentials: [{ ...base.channels[0]!.credentials[0]!, configured: false }],
        },
      ],
      models: [
        {
          id: 'legacy',
          displayName: '旧模型',
          enabled: false,
          maxOutputTokens: 2048,
          capabilities: ['chat'],
          prices: [],
          routes: [
            {
              id: 'legacy-route',
              channelId: 'upstream',
              endpointId: 'test-endpoint',
              credentialId: 'test-key',
              upstreamModel: 'legacy/chat',
              capabilities: ['chat'],
              maxInFlight: 1,
              prices: [
                { capability: 'chat', unit: 'input_tokens_1k', currency: 'USD', costMicros: 17 },
              ],
            },
          ],
        },
      ],
    };
    const discover = vi.spyOn(api, 'discoverModelCredential').mockResolvedValue({ items: [] });
    const save = vi.spyOn(api, 'saveModelOperations').mockImplementation(async (_token, body) => ({
      ...body,
      revision: body.revision + 1,
    }));
    renderSuppliers(original);
    expect(screen.getByText(/添加可用的 API Key/)).toBeInTheDocument();
    fireEvent.click(screen.getByText('旧映射使用的上游模型（1）'));
    fireEvent.click(screen.getByRole('button', { name: '接入并设置成本' }));
    fireEvent.change(screen.getByLabelText('输入成本 / 1M Token'), { target: { value: '6.25' } });
    fireEvent.click(screen.getByRole('button', { name: '接入模型' }));
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0]![1].models).toEqual(original.models);
    expect(discover).not.toHaveBeenCalled();
  });
});
