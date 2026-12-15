import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, api } from '../api/client';
import type { ModelChannel, ModelOperations } from '../api/modelOperations';
import { retailPrice, toPriceDraft, wholesalePrice } from './modelOperationForm';
import { ModelOperationsConsole } from './ModelOperationsConsole';
import { PilotOperations } from './PilotOperations';

const configuration: ModelOperations = {
  revision: 7,
  channels: [
    {
      id: 'qwen-primary',
      name: '百炼主渠道',
      protocol: 'qwen',
      endpoints: [{ id: 'beijing', url: 'https://qwen.example.com' }],
      credentials: [{ id: 'key-a', label: '主凭据', endpointId: 'beijing', configured: true }],
    },
  ],
  models: [
    {
      id: 'qiyao-chat',
      displayName: '七曜对话',
      enabled: false,
      maxOutputTokens: 2_048,
      capabilities: ['chat'],
      prices: [{ capability: 'chat', unit: 'input_tokens_1k', pointsMicros: 500_000 }],
      routes: [
        {
          id: 'route-a',
          channelId: 'qwen-primary',
          endpointId: 'beijing',
          credentialId: 'key-a',
          upstreamModel: 'qwen-test',
          capabilities: ['chat'],
          maxInFlight: 8,
          prices: [
            {
              capability: 'chat',
              unit: 'input_tokens_1k',
              currency: 'USD',
              costMicros: 1_230_000,
            },
            {
              capability: 'chat',
              unit: 'input_tokens_1k',
              currency: 'USD',
              costMicros: 9_900_000,
              effectiveAt: '2100-01-01T00:00:00Z',
            },
          ],
        },
      ],
    },
  ],
  health: [
    {
      routeId: 'route-a',
      state: 'closed',
      successRate: 0.999,
      remainingCapacity: 7,
      firstTokenMs: 320,
    },
  ],
};

const videoConfiguration: ModelOperations = {
  ...configuration,
  channels: configuration.channels.map((channel) => ({ ...channel, protocol: 'minimax' })),
  models: configuration.models.map((model) => ({
    ...model,
    displayName: '团队视频',
    maxOutputTokens: 0,
    capabilities: ['video_generation'],
    prices: [{ capability: 'video_generation', unit: 'video_768p_second', pointsMicros: 10 }],
    routes: model.routes.map((route) => ({
      ...route,
      upstreamModel: 'MiniMax-H3',
      capabilities: ['video_generation'],
      prices: [],
    })),
  })),
};

function renderManagement(data = configuration, openMappings = true) {
  render(
    <ModelOperationsConsole
      token="operator-session"
      resource={{ status: 'ready', data }}
      reload={vi.fn()}
    />,
  );
  if (openMappings) fireEvent.click(screen.getByRole('button', { name: '模型映射' }));
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('官方模型后台', () => {
  it('waits at the instructed interval and verifies only the original video route and revision', async () => {
    vi.useFakeTimers();
    try {
      const running = {
        routeId: 'route-a',
        capability: 'video_generation',
        status: 'running',
        retryAfterSeconds: 5,
      } as const;
      const test = vi
        .spyOn(api, 'testModelRoute')
        .mockResolvedValueOnce(running)
        .mockResolvedValueOnce({ ...running, status: 'verified' });
      renderManagement(videoConfiguration);
      fireEvent.click(screen.getByRole('button', { name: /团队视频/ }));
      const button = screen.getByRole('button', { name: '测试视频生成' });
      fireEvent.click(button);
      fireEvent.click(button);
      await act(async () => vi.advanceTimersByTimeAsync(4999));
      expect(test).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('button', { name: '发布模型' })).toBeDisabled();
      await act(async () => vi.advanceTimersByTimeAsync(1));
      expect(test.mock.calls).toEqual([
        [
          'operator-session',
          'route-a',
          'video_generation',
          {
            expectedRevision: 7,
            signal: expect.any(AbortSignal),
          },
        ],
        [
          'operator-session',
          'route-a',
          'video_generation',
          {
            expectedRevision: 7,
            signal: test.mock.calls[0]?.[3]?.signal,
          },
        ],
      ]);
      expect(screen.getByText('视频生成测试通过。')).toBeVisible();
      expect(screen.getByRole('button', { name: '发布模型' })).toBeEnabled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not resume on a newer configuration or continue after stopping a wait', async () => {
    vi.useFakeTimers();
    try {
      const pending = {
        routeId: 'route-a',
        capability: 'video_generation',
        status: 'running',
        retryAfterSeconds: 5,
      } as const;
      const test = vi
        .spyOn(api, 'testModelRoute')
        .mockResolvedValueOnce(pending)
        .mockRejectedValueOnce(new ApiError(409, 'CONFIGURATION_CHANGED', 'changed'))
        .mockResolvedValueOnce(pending);
      renderManagement(videoConfiguration);
      fireEvent.click(screen.getByRole('button', { name: /团队视频/ }));
      fireEvent.click(screen.getByRole('button', { name: '测试视频生成' }));
      await act(async () => vi.advanceTimersByTimeAsync(15_000));
      expect(test).toHaveBeenCalledTimes(2);
      expect(screen.getByRole('alert')).toHaveTextContent('配置版本已变化');
      expect(screen.getByRole('button', { name: '发布模型' })).toBeDisabled();
      fireEvent.click(screen.getByRole('button', { name: '测试视频生成' }));
      await act(async () => vi.advanceTimersByTimeAsync(0));
      fireEvent.click(screen.getByRole('button', { name: '停止等待视频测试' }));
      await act(async () => vi.advanceTimersByTimeAsync(15_000));
      expect(test).toHaveBeenCalledTimes(3);
      expect(test.mock.calls[2]?.[3]?.signal?.aborted).toBe(true);
      expect(screen.getByRole('button', { name: '发布模型' })).toBeDisabled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('round-trips stored token prices in points per million through the gateway limit', () => {
    const saved = configuration.models[0]!.prices[0]!;
    const draft = toPriceDraft(saved);
    expect(draft.amount).toBe('500');
    expect(retailPrice(draft)).toEqual(saved);
    expect(retailPrice({ ...draft, amount: '0.001' }).pointsMicros).toBe(1);
    expect(retailPrice({ ...draft, amount: '1000000000' }).pointsMicros).toBe(1_000_000_000_000);
    expect(() => retailPrice({ ...draft, amount: '0.0001' })).toThrow('单价最多保留三位小数。');
    expect(() => retailPrice({ ...draft, amount: '1000000000.001' })).toThrow(
      '单价超出可保存范围。',
    );
  });

  it('converts upstream token prices while keeping the exchange rate and other units exact', () => {
    const saved = {
      ...configuration.models[0]!.routes[0]!.prices[0]!,
      costMicros: 12_345,
      cnyRateMicros: 7_123_456,
    };
    const draft = toPriceDraft(saved);
    expect(draft).toMatchObject({ amount: '12.345', cnyRate: '7.123456' });
    expect(wholesalePrice(draft)).toEqual(saved);
    expect(wholesalePrice({ ...draft, cnyRate: '1000' }).cnyRateMicros).toBe(1_000_000_000);
    expect(() => wholesalePrice({ ...draft, cnyRate: '1000.000001' })).toThrow(
      '汇率超出可保存范围。',
    );

    const perPage = { ...saved, capability: 'file_parse' as const, unit: 'page' as const };
    const pageDraft = toPriceDraft(perPage);
    expect(pageDraft.amount).toBe('0.012345');
    expect(wholesalePrice(pageDraft)).toEqual(perPage);
  });

  it('searches official models by route and re-focuses the row after closing the detail', () => {
    renderManagement();
    const input = screen.getByRole('searchbox', { name: '搜索官方模型' });
    const row = () => screen.getByRole('button', { name: /七曜对话.*百炼主渠道.*未发布/ });
    expect(row()).toBeVisible();
    expect(screen.queryByRole('button', { name: '保存草稿' })).not.toBeInTheDocument();
    fireEvent.change(input, { target: { value: 'nothing' } });
    expect(screen.getByRole('status')).toHaveTextContent('没有匹配的模型');
    fireEvent.change(input, { target: { value: 'QWEN-TEST' } });
    fireEvent.click(row());
    expect(screen.getByRole('heading', { name: '七曜对话' })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: '返回模型列表' }));
    expect(row()).toHaveFocus();
    expect(screen.getByRole('searchbox', { name: '搜索官方模型' })).toHaveValue('QWEN-TEST');
  });

  it.each(['另一个映射', '供应商接入', '返回模型列表', '刷新配置', '新建映射'])(
    'keeps unsaved edits when canceling %s and discards them when confirmed',
    async (destination) => {
      const other = { ...configuration.models[0]!, id: 'other', displayName: '另一个映射' };
      const snapshot = { ...configuration, models: [...configuration.models, other] };
      vi.spyOn(api, 'modelOperations').mockResolvedValue(snapshot);
      const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
      renderManagement(snapshot);
      const otherRow = screen.getByRole('button', { name: /另一个映射.*百炼主渠道/ });
      fireEvent.click(screen.getByRole('button', { name: /七曜对话.*百炼主渠道/ }));
      fireEvent.change(screen.getByLabelText('显示名称'), { target: { value: '未保存的编辑' } });

      const action =
        destination === '另一个映射' ? otherRow : screen.getByRole('button', { name: destination });
      fireEvent.click(action);
      expect(screen.getByLabelText('显示名称')).toHaveValue('未保存的编辑');
      expect(confirm).toHaveBeenCalledTimes(1);

      confirm.mockReturnValue(true);
      fireEvent.click(action);
      if (destination === '刷新配置') {
        expect(await screen.findByText('已刷新配置。')).toBeVisible();
      } else {
        if (destination === '供应商接入') {
          fireEvent.click(screen.getByRole('button', { name: '模型映射' }));
        }
        const row = screen.getByText('七曜对话', { selector: 'strong' }).closest('button')!;
        fireEvent.click(row);
      }
      expect(screen.getByLabelText('显示名称')).toHaveValue('七曜对话');
      expect(confirm).toHaveBeenCalledTimes(2);
    },
  );

  it('warns on page unload only while official mapping edits differ from the saved model', () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    renderManagement();
    fireEvent.click(screen.getByRole('button', { name: /七曜对话.*百炼主渠道/ }));
    const display = screen.getByLabelText('显示名称');
    const unload = () => fireEvent(window, new Event('beforeunload', { cancelable: true }));
    expect(unload()).toBe(true);
    fireEvent.change(display, { target: { value: '未保存的编辑' } });
    expect(unload()).toBe(false);
    fireEvent.change(display, { target: { value: '七曜对话' } });
    expect(unload()).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '返回模型列表' }));
    expect(confirm).not.toHaveBeenCalled();
  });

  it('offers one add action from the empty directory and keeps manual editing available', () => {
    renderManagement({ ...configuration, models: [] });
    expect(screen.getByRole('heading', { name: '还没有映射' })).toBeVisible();
    expect(screen.queryByRole('button', { name: '保存草稿' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '新建映射' }));
    expect(screen.getByRole('region', { name: '选择上游模型' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '返回映射列表' }));
    fireEvent.click(screen.getByText('兼容设置', { selector: 'summary' }));
    fireEvent.click(screen.getByRole('button', { name: '手动配置' }));
    expect(screen.getByRole('button', { name: '保存草稿' })).toBeVisible();
  });

  it('clears a credential secret immediately and reloads the reported key state', async () => {
    const rotate = vi.spyOn(api, 'saveModelCredential').mockResolvedValue(undefined);
    const load = vi
      .spyOn(api, 'modelOperations')
      .mockResolvedValue({ ...configuration, revision: 8 });
    vi.spyOn(api, 'discoverModelCredential').mockResolvedValue({ items: [] });
    renderManagement(configuration, false);
    fireEvent.click(screen.getByRole('button', { name: /百炼主渠道/ }));
    fireEvent.click(screen.getByRole('button', { name: '编辑连接' }));
    fireEvent.change(await screen.findByLabelText('主凭据 的新 API Key'), {
      target: { value: 'mock-secret-only' },
    });
    fireEvent.click(screen.getByRole('button', { name: '替换 API Key' }));

    expect(rotate).toHaveBeenCalledWith('operator-session', 'key-a', 7, 'mock-secret-only');
    expect(screen.getByLabelText('主凭据 的新 API Key')).toHaveValue('');
    expect(await screen.findByText('API Key 已存储。')).toBeVisible();
    expect(load).toHaveBeenCalledWith('operator-session');
  });

  it('explains how to preserve availability when replacing the last verified Key', async () => {
    vi.spyOn(api, 'saveModelCredential').mockRejectedValue(
      new ApiError(409, 'CREDENTIAL_ROTATION_NEEDS_BACKUP', 'rotation blocked'),
    );
    vi.spyOn(api, 'modelOperations').mockResolvedValue(configuration);
    vi.spyOn(api, 'discoverModelCredential').mockResolvedValue({ items: [] });
    renderManagement(configuration, false);
    fireEvent.click(screen.getByRole('button', { name: /百炼主渠道/ }));
    fireEvent.click(screen.getByRole('button', { name: '编辑连接' }));
    const secret = await screen.findByLabelText('主凭据 的新 API Key');
    fireEvent.change(secret, { target: { value: 'mock-secret-only' } });
    fireEvent.click(screen.getByRole('button', { name: '替换 API Key' }));

    expect(await screen.findByText(/先为受影响模型添加并测试备用链路/)).toBeVisible();
    expect(secret).toHaveValue('');
    expect(secret).toBeEnabled();
  });

  it('saves an incomplete draft and opens its exact supplier to enter a Key', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const incomplete = {
      ...configuration,
      models: configuration.models.map((model) => ({ ...model, prices: [] })),
      channels: configuration.channels.map((channel) => ({
        ...channel,
        credentials: channel.credentials.map((credential) => ({
          ...credential,
          configured: false,
        })),
      })),
    };
    const save = vi.spyOn(api, 'saveModelOperations').mockImplementation(async (_token, body) => ({
      ...incomplete,
      revision: 8,
      models: body.models,
    }));
    const testRoute = vi.spyOn(api, 'testModelRoute');
    renderManagement(incomplete);

    fireEvent.click(screen.getByRole('button', { name: /七曜对话.*百炼主渠道/ }));
    expect(screen.getByText('发布前，请录入供应商 API Key。')).toBeVisible();
    expect(screen.getByRole('button', { name: '发布模型' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('显示名称'), { target: { value: '可保存的草稿' } });
    expect(screen.getByRole('button', { name: '前往录入 API Key' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '保存草稿' }));
    expect(await screen.findByText('草稿已保存。')).toBeVisible();
    expect(save.mock.calls[0]?.[1].models[0]).toMatchObject({
      displayName: '可保存的草稿',
      enabled: false,
      prices: [],
    });
    expect(testRoute).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '前往录入 API Key' }));
    expect(confirm).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: '百炼主渠道' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '编辑连接' }));
    expect(screen.getByLabelText('主凭据 的新 API Key')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '返回模型映射' }));
    expect(screen.getByRole('heading', { name: '可保存的草稿' })).toBeVisible();
  });

  it('saves both per-million prices, runs an explicit test, then publishes the saved draft', async () => {
    const testRoute = vi
      .spyOn(api, 'testModelRoute')
      .mockResolvedValue({ routeId: 'route-a', capability: 'chat', status: 'verified' });
    const save = vi.spyOn(api, 'saveModelOperations').mockImplementation(async (_token, body) => ({
      ...configuration,
      revision: body.revision + 1,
      models: body.models,
    }));
    renderManagement();

    fireEvent.click(screen.getByRole('button', { name: /七曜对话.*百炼主渠道/ }));
    expect(screen.getByRole('button', { name: '发布模型' })).toBeDisabled();
    expect(screen.getByLabelText('输入价格（点 / 1M Token）')).toHaveValue('500');
    fireEvent.change(screen.getByLabelText('输出价格（点 / 1M Token）'), {
      target: { value: '0.001' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存草稿' }));
    expect(await screen.findByText('草稿已保存。')).toBeVisible();
    expect(testRoute).not.toHaveBeenCalled();
    expect(save.mock.calls[0]?.[1].models[0]).toMatchObject({
      enabled: false,
      prices: [
        { capability: 'chat', unit: 'input_tokens_1k', pointsMicros: 500_000 },
        { capability: 'chat', unit: 'output_tokens_1k', pointsMicros: 1 },
      ],
    });

    fireEvent.click(screen.getByRole('button', { name: '测试聊天' }));
    expect(testRoute).toHaveBeenCalledWith('operator-session', 'route-a', 'chat');
    expect(await screen.findByText('聊天测试通过。')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '发布模型' }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(save).toHaveBeenLastCalledWith('operator-session', {
      revision: 8,
      channels: [
        {
          id: 'qwen-primary',
          name: '百炼主渠道',
          protocol: 'qwen',
          endpoints: [{ id: 'beijing', url: 'https://qwen.example.com' }],
          credentials: [{ id: 'key-a', label: '主凭据', endpointId: 'beijing' }],
        },
      ],
      models: [
        expect.objectContaining({
          enabled: true,
          prices: save.mock.calls[0]?.[1].models[0]?.prices,
        }),
      ],
    });
    expect(await screen.findByText('官方模型已发布。')).toBeVisible();
  });

  it('keeps a published default model active when saving an ordinary edit', async () => {
    const published: ModelOperations = {
      ...configuration,
      models: configuration.models.map((model) => ({
        ...model,
        enabled: true,
        default: true,
        prices: [
          ...model.prices,
          { capability: 'chat', unit: 'output_tokens_1k', pointsMicros: 0 },
        ],
      })),
    };
    const save = vi.spyOn(api, 'saveModelOperations').mockImplementation(async (_token, body) => ({
      ...published,
      revision: 8,
      models: body.models,
    }));
    renderManagement(published);
    fireEvent.click(screen.getByRole('button', { name: /七曜对话.*百炼主渠道/ }));
    fireEvent.change(screen.getByLabelText('显示名称'), { target: { value: '已发布的编辑' } });
    fireEvent.click(screen.getByRole('button', { name: '保存修改' }));
    expect(await screen.findByText('模型修改已保存。')).toBeVisible();
    expect(save.mock.calls[0]?.[1].models[0]).toMatchObject({
      enabled: true,
      default: true,
      displayName: '已发布的编辑',
    });
  });

  it('does not save an enabled model after removing the chat output rate', () => {
    const model = configuration.models[0]!;
    const save = vi.spyOn(api, 'saveModelOperations').mockResolvedValue(undefined);
    renderManagement({
      ...configuration,
      models: [
        {
          ...model,
          enabled: true,
          prices: [
            ...model.prices,
            { capability: 'chat', unit: 'output_tokens_1k', pointsMicros: 0 },
          ],
        },
      ],
    });
    fireEvent.click(screen.getByRole('button', { name: /七曜对话.*百炼主渠道/ }));
    const output = screen.getByLabelText('输出价格（点 / 1M Token）');
    fireEvent.change(output, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: '保存修改' }));

    expect(save).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('请设置生效的聊天输入和输出费率');
    expect(output).toHaveFocus();
  });

  it('creates an independent mapping from the exact saved route before the supplier Key is entered', async () => {
    const incomplete = {
      ...configuration,
      channels: configuration.channels.map((channel) => ({
        ...channel,
        credentials: channel.credentials.map((credential) => ({
          ...credential,
          configured: false,
        })),
      })),
    };
    const save = vi.spyOn(api, 'saveModelOperations').mockImplementation(async (_token, body) => ({
      ...incomplete,
      revision: body.revision + 1,
      models: body.models,
    }));
    const testRoute = vi.spyOn(api, 'testModelRoute');
    renderManagement(incomplete);

    fireEvent.click(screen.getByRole('button', { name: /七曜对话.*百炼主渠道/ }));
    fireEvent.click(screen.getByRole('button', { name: '创建模型映射' }));
    const mapping = screen.getByRole('region', { name: '创建模型映射' });
    expect(mapping).toHaveTextContent('qwen-test');
    expect(mapping).toHaveTextContent('百炼主渠道');
    fireEvent.click(screen.getByRole('button', { name: '返回映射列表' }));
    const original = screen.getByRole('button', { name: /七曜对话.*百炼主渠道/ });
    expect(original).toHaveFocus();

    fireEvent.click(original);
    fireEvent.click(screen.getByRole('button', { name: '创建模型映射' }));
    fireEvent.change(screen.getByLabelText('调用 ID'), { target: { value: 'team-chat' } });
    fireEvent.change(screen.getByLabelText('显示名称（可选）'), { target: { value: '团队聊天' } });
    fireEvent.click(screen.getByRole('button', { name: '保存映射草稿' }));
    expect(await screen.findByText('映射草稿已保存。')).toBeVisible();
    expect(save.mock.calls[0]?.[1].models[0]).toEqual(configuration.models[0]);
    expect(save.mock.calls[0]?.[1].models[1]).toMatchObject({
      id: 'team-chat',
      displayName: '团队聊天',
      enabled: false,
      routes: [
        expect.objectContaining({
          channelId: 'qwen-primary',
          endpointId: 'beijing',
          credentialId: 'key-a',
          upstreamModel: 'qwen-test',
        }),
      ],
    });
    expect(testRoute).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /团队聊天.*team-chat/ }));
    expect(screen.getByRole('heading', { name: '团队聊天' })).toBeVisible();
    expect(screen.getByText('调用 ID team-chat')).toBeVisible();
  });

  it('applies a market template to a new mapping without advertising unsupported source capabilities', async () => {
    const channel = configuration.channels[0]!;
    const withRegistry: ModelOperations = {
      ...configuration,
      models: [{ ...configuration.models[0]!, id: 'glm-5.3', displayName: 'GLM-5.3' }],
      channels: [
        {
          ...channel,
          protocol: 'openai_compatible',
          upstreamModels: [
            {
              id: 'flash',
              upstreamModel: 'deepseek/deepseek-flash',
              endpointId: channel.endpoints[0]!.id,
              credentialId: channel.credentials[0]!.id,
              prices: [],
            },
          ],
        },
      ],
    };
    const save = vi.spyOn(api, 'saveModelOperations').mockImplementation(async (_token, body) => ({
      ...withRegistry,
      revision: body.revision + 1,
      models: body.models,
    }));
    renderManagement(withRegistry);
    fireEvent.click(screen.getByRole('button', { name: '新建映射' }));
    fireEvent.click(screen.getByRole('button', { name: '继续' }));
    const template = screen.getByRole('combobox', { name: '市场模型模板' });
    expect(screen.getByRole('checkbox', { name: '图片理解' })).not.toBeChecked();
    fireEvent.click(screen.getByRole('checkbox', { name: '图片理解' }));
    fireEvent.click(screen.getByRole('checkbox', { name: '图片理解' }));
    expect(screen.getByRole('checkbox', { name: '图片理解' })).toBeVisible();
    fireEvent.change(template, { target: { value: 'glm-5.3' } });
    expect(screen.getByLabelText('显示名称（可选）')).toHaveValue('GLM-5.3');
    expect(screen.getByLabelText('调用 ID')).toHaveValue('glm-5.3-2');
    expect(screen.getByRole('checkbox', { name: '工具调用' })).toBeChecked();
    expect(screen.queryByRole('checkbox', { name: '深度推理' })).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: '图片理解' })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('输入价格（点 / 1M Token）'), {
      target: { value: '1.25' },
    });
    fireEvent.change(screen.getByLabelText('输出价格（点 / 1M Token）'), {
      target: { value: '2.5' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存映射草稿' }));
    expect(await screen.findByText('映射草稿已保存。')).toBeVisible();
    expect(save.mock.calls[0]?.[1].models[1]).toMatchObject({
      id: 'glm-5.3-2',
      displayName: 'GLM-5.3',
      enabled: false,
      capabilities: ['chat', 'tools'],
      prices: [
        { capability: 'chat', unit: 'input_tokens_1k', pointsMicros: 1250 },
        { capability: 'chat', unit: 'output_tokens_1k', pointsMicros: 2500 },
        { capability: 'tools', unit: 'input_tokens_1k', pointsMicros: 1250 },
        { capability: 'tools', unit: 'output_tokens_1k', pointsMicros: 2500 },
      ],
      routes: [
        expect.objectContaining({
          upstreamSourceId: 'flash',
          upstreamModel: 'deepseek/deepseek-flash',
          capabilities: ['chat', 'tools'],
        }),
      ],
    });
  });

  it('suggests an unused ID as templates change while preserving a manual ID and bulk entries', () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const [saved] = configuration.models;
    renderManagement({
      ...configuration,
      models: [
        saved!,
        { ...saved!, id: 'GLM-5.3', displayName: 'GLM-5.3' },
        { ...saved!, id: 'glm-5.3-2', displayName: 'GLM-5.3 的另一条映射' },
      ],
    });

    fireEvent.click(screen.getByRole('button', { name: /七曜对话.*百炼主渠道/ }));
    fireEvent.click(screen.getByRole('button', { name: '创建模型映射' }));
    const template = screen.getByRole('combobox', { name: '市场模型模板' });
    const callId = screen.getByLabelText('调用 ID', { exact: true });
    fireEvent.change(template, { target: { value: 'glm-5.3' } });
    expect(callId).toHaveValue('glm-5.3-3');
    expect(screen.getByRole('button', { name: '保存映射草稿' })).toBeEnabled();
    fireEvent.change(template, { target: { value: 'deepseek-flash' } });
    expect(callId).toHaveValue('deepseek-flash');
    expect(screen.getByLabelText('显示名称（可选）')).toHaveValue('DeepSeek V4.1 Flash');
    fireEvent.change(callId, { target: { value: 'team-chat' } });
    fireEvent.change(template, { target: { value: 'glm-5.3' } });
    expect(callId).toHaveValue('team-chat');

    fireEvent.click(screen.getByRole('button', { name: '批量粘贴' }));
    const aliases = screen.getByRole('textbox', { name: '调用 ID 和显示名称' });
    fireEvent.change(aliases, { target: { value: 'team-bulk | 团队批量' } });
    fireEvent.change(template, { target: { value: 'deepseek-flash' } });
    expect(aliases).toHaveValue('team-bulk | 团队批量');
    fireEvent.click(screen.getByRole('button', { name: '单个添加' }));
    const restoredId = screen.getByLabelText('调用 ID', { exact: true });
    expect(restoredId).toHaveValue('team-chat');
    fireEvent.change(restoredId, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: '保存映射草稿' }));
    expect(screen.getByRole('alert')).toHaveTextContent('请填写调用 ID。');

    fireEvent.click(screen.getByRole('button', { name: '模型映射' }));
    expect(confirm).toHaveBeenCalledOnce();
    expect(screen.getByRole('heading', { name: '映射列表' })).toBeVisible();
    expect(screen.queryByRole('heading', { name: '创建模型映射' })).not.toBeInTheDocument();
  });

  it('tests each draft capability using a usable saved connection and keeps missing or future prices visible', async () => {
    const model = configuration.models[0]!;
    const route = model.routes[0]!;
    const capabilities = ['chat', 'tools', 'image_understanding'] as const;
    const data: ModelOperations = {
      ...configuration,
      models: [
        {
          ...model,
          capabilities: [...capabilities],
          prices: [
            ...model.prices,
            { capability: 'chat', unit: 'output_tokens_1k', pointsMicros: 0 },
            {
              capability: 'tools',
              unit: 'call',
              pointsMicros: 10,
              effectiveAt: '2100-01-01T00:00:00Z',
            },
          ],
          routes: [
            { ...route, id: 'disabled', capabilities: [...capabilities], disabled: true },
            { ...route, capabilities: ['chat'] },
            {
              ...route,
              id: 'fallback',
              capabilities: ['tools', 'image_understanding'],
              prices: [],
            },
          ],
        },
      ],
      health: [
        { routeId: 'route-a', state: 'closed', verifiedCapabilities: ['chat'] },
        { routeId: 'fallback', state: 'untested', remainingCapacity: 0 },
      ],
    };
    const test = vi
      .spyOn(api, 'testModelRoute')
      .mockRejectedValueOnce(new ApiError(502, 'ROUTE_TEST_TOOL_CALL_MISSING', 'upstream failure'))
      .mockResolvedValueOnce({ routeId: 'fallback', capability: 'tools', status: 'verified' })
      .mockResolvedValueOnce({
        routeId: 'fallback',
        capability: 'image_understanding',
        status: 'verified',
      });
    renderManagement(data);
    fireEvent.click(screen.getByRole('button', { name: /七曜对话.*百炼主渠道/ }));
    const checklist = within(screen.getByRole('region', { name: '发布检查' }));
    expect(checklist.getByText(/最多向供应商发送两次请求/)).toBeVisible();
    expect(checklist.getAllByText('待补费率')).toHaveLength(2);
    expect(checklist.getByText('已通过')).toBeVisible();
    const testTool = () => checklist.getByRole('button', { name: '测试工具调用' });
    fireEvent.click(testTool());
    expect(checklist.getByText('测试中')).toBeVisible();
    expect(await checklist.findByRole('alert')).toHaveTextContent('上游未返回工具调用');
    expect(test).toHaveBeenLastCalledWith('operator-session', 'fallback', 'tools');
    fireEvent.click(testTool());
    await waitFor(() => expect(checklist.getAllByText('已通过')).toHaveLength(2));
    fireEvent.click(checklist.getByRole('button', { name: '测试图片理解' }));
    await waitFor(() => expect(checklist.getAllByText('已通过')).toHaveLength(3));
    expect(screen.getByRole('button', { name: '发布模型' })).toBeDisabled();

    fireEvent.click(checklist.getAllByRole('button', { name: '编辑费率' })[0]!);
    expect(screen.getByLabelText('工具调用输入价格（点 / 1M Token）')).toHaveFocus();
    fireEvent.click(checklist.getByRole('button', { name: '编辑供应商连接' }));
    expect(screen.getByText('编辑供应商连接', { selector: 'summary' })).toHaveFocus();
  });

  it('explains a saved two-channel mapping and its current verification evidence without saving', () => {
    const model = configuration.models[0]!;
    const secondaryChannel: ModelChannel = {
      id: 'qwen-secondary',
      name: '百炼备用',
      protocol: 'openai_compatible',
      endpoints: [{ id: 'backup', url: 'https://backup.example.com/v1' }],
      credentials: [{ id: 'key-b', label: '备用凭据', endpointId: 'backup', configured: true }],
    };
    const data: ModelOperations = {
      ...configuration,
      channels: [...configuration.channels, secondaryChannel],
      models: [
        {
          ...model,
          enabled: true,
          capabilities: ['chat', 'tools'],
          prices: [
            ...model.prices,
            { capability: 'chat', unit: 'output_tokens_1k', pointsMicros: 0 },
            { capability: 'tools', unit: 'call', pointsMicros: 10 },
          ],
          routes: [
            { ...model.routes[0]!, capabilities: ['chat', 'tools'] },
            {
              id: 'route-b',
              channelId: 'qwen-secondary',
              endpointId: 'backup',
              credentialId: 'key-b',
              upstreamModel: 'qwen-turbo-backup',
              capabilities: ['chat'],
              maxInFlight: 4,
              prices: [],
            },
          ],
        },
      ],
      health: [
        { routeId: 'route-a', state: 'closed', verifiedCapabilities: ['chat', 'tools'] },
        { routeId: 'route-b', state: 'untested' },
      ],
    };
    const save = vi.spyOn(api, 'saveModelOperations');
    renderManagement(data);
    fireEvent.click(screen.getByRole('button', { name: /七曜对话.*百炼主渠道/ }));

    const summary = within(screen.getByRole('region', { name: '生效链路与能力说明' }));
    expect(summary.getByText('qwen-test')).toBeVisible();
    expect(summary.getByText('qwen-turbo-backup')).toBeVisible();
    expect(summary.getByText('百炼备用')).toBeVisible();
    expect(summary.getByText('OpenAI 兼容网关')).toBeVisible();
    expect(summary.getByText('https://backup.example.com/v1')).toBeVisible();
    expect(summary.getByText('备用凭据')).toBeVisible();
    const sources = summary.getByRole('list', { name: '模型能力来源' });
    const chatSource = within(sources).getByText('聊天', { selector: 'strong' }).closest('li')!;
    expect(chatSource).toHaveAttribute('data-availability', 'verified');
    expect(chatSource).toHaveTextContent('已验证：连接 1');
    expect(chatSource).toHaveTextContent('待验证：连接 2');
    expect(summary.queryByRole('textbox')).not.toBeInTheDocument();
    expect(summary.queryByRole('button')).not.toBeInTheDocument();
    expect(save).not.toHaveBeenCalled();
  });

  it('stages chat-only publication without saving and preserves chat prices, route identity and verification', async () => {
    const model = configuration.models[0]!;
    const route = model.routes[0]!;
    const chatPrices = [
      ...model.prices,
      { capability: 'chat', unit: 'output_tokens_1k', pointsMicros: 0 } as const,
    ];
    const data: ModelOperations = {
      ...configuration,
      models: [
        {
          ...model,
          capabilities: ['chat', 'tools', 'image_understanding'],
          prices: [...chatPrices, { capability: 'tools', unit: 'call', pointsMicros: 8 }],
          routes: [
            { ...route, capabilities: ['chat', 'tools'] },
            { ...route, id: 'image-only', capabilities: ['image_understanding'], prices: [] },
          ],
        },
      ],
      health: [{ routeId: route.id, state: 'closed', verifiedCapabilities: ['chat'] }],
    };
    const save = vi.spyOn(api, 'saveModelOperations').mockImplementation(async (_token, body) => ({
      ...data,
      revision: body.revision + 1,
      models: body.models,
    }));
    const test = vi.spyOn(api, 'testModelRoute');
    renderManagement(data);
    fireEvent.click(screen.getByRole('button', { name: /七曜对话.*百炼主渠道/ }));
    fireEvent.click(screen.getByRole('button', { name: '只开放聊天' }));
    expect(screen.getByText(/将从草稿移除其他能力及其费率/)).toBeVisible();
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '将草稿改为仅聊天' }));
    expect(screen.getByRole('button', { name: '发布模型' })).toBeDisabled();
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '保存草稿' }));
    expect(await screen.findByText('草稿已保存。')).toBeVisible();
    expect(save.mock.calls[0]?.[1].models[0]).toMatchObject({
      enabled: false,
      capabilities: ['chat'],
      prices: chatPrices,
      routes: [{ ...route, capabilities: ['chat'] }],
    });
    expect(screen.getByRole('button', { name: '发布模型' })).toBeEnabled();
    expect(test).not.toHaveBeenCalled();
  });

  it('applies a template to an existing draft while preserving its saved identity, routes and prices', async () => {
    const original = configuration.models[0]!;
    const save = vi.spyOn(api, 'saveModelOperations').mockImplementation(async (_token, body) => ({
      ...configuration,
      revision: body.revision + 1,
      models: body.models,
    }));
    renderManagement();
    fireEvent.click(screen.getByRole('button', { name: /七曜对话.*百炼主渠道/ }));
    fireEvent.change(screen.getByRole('combobox', { name: '市场模型模板' }), {
      target: { value: 'glm-5.3' },
    });
    expect(screen.getByLabelText('显示名称')).toHaveValue('GLM-5.3');
    expect(screen.getByLabelText('输入价格（点 / 1M Token）')).toHaveValue('500');
    fireEvent.click(screen.getByText('编辑供应商连接', { selector: 'summary' }));
    expect(screen.queryByLabelText(/最大并发/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '保存草稿' }));
    expect(await screen.findByText('草稿已保存。')).toBeVisible();
    expect(save.mock.calls[0]?.[1].models[0]).toEqual({ ...original, displayName: 'GLM-5.3' });
  });

  it.each([
    {
      url: 'https://api.minimax.io/v1',
      context: 1_000_000,
      capabilities: ['chat', 'tools', 'image_understanding'],
    },
    { url: 'https://api.minimax.io.example.test/v1', context: null, capabilities: ['chat'] },
  ])(
    'applies M3 suggestions according to the bound endpoint $url',
    async ({ url, context, capabilities }) => {
      const original = configuration.models[0]!;
      const route = { ...original.routes[0]!, upstreamModel: 'MiniMax-M3' };
      const data: ModelOperations = {
        ...configuration,
        channels: [
          {
            ...configuration.channels[0]!,
            protocol: 'openai_compatible',
            endpoints: [
              {
                id: 'unselected',
                url: context ? 'https://other.example.test/v1' : 'https://api.minimax.io/v1',
              },
              { id: route.endpointId, url },
            ],
          },
        ],
        models: [{ ...original, routes: [route] }],
      };
      const save = vi
        .spyOn(api, 'saveModelOperations')
        .mockImplementation(async (_token, body) => ({
          ...data,
          revision: body.revision + 1,
          models: body.models,
        }));
      renderManagement(data);
      fireEvent.click(screen.getByRole('button', { name: /七曜对话.*百炼主渠道/ }));
      fireEvent.change(screen.getByLabelText('市场模型模板'), { target: { value: 'minimax-m3' } });

      expect(screen.getByLabelText('上下文窗口（Token，可选）')).toHaveValue(context);
      expect(screen.getByLabelText('输出上限（Token，0 使用默认值）')).toHaveValue(2_048);
      expect(screen.getByRole('button', { name: '发布模型' })).toBeDisabled();
      fireEvent.click(screen.getByRole('button', { name: '保存草稿' }));
      await screen.findByText('草稿已保存。');
      expect(save.mock.calls[0]?.[1].models[0]).toMatchObject({
        id: original.id,
        enabled: false,
        prices: original.prices,
        capabilities,
        routes: [{ ...route, capabilities }],
      });
    },
  );

  it('keeps registered H3 available to select and shows the video interface requirement instead of a chat form', () => {
    const channel = configuration.channels[0]!;
    const endpointId = channel.endpoints[0]!.id;
    renderManagement({
      ...configuration,
      channels: [
        {
          ...channel,
          protocol: 'openai_compatible',
          endpoints: [{ id: endpointId, url: 'https://api.minimax.io/v1' }],
          upstreamModels: [
            {
              id: 'minimax-video',
              upstreamModel: 'MiniMax-H3',
              endpointId,
              credentialId: channel.credentials[0]!.id,
              prices: [],
            },
          ],
        },
      ],
    });
    fireEvent.click(screen.getByRole('button', { name: '新建映射' }));
    expect(screen.getByRole('option', { name: /MiniMax-H3/ })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '继续' }));
    expect(screen.getByText(/MiniMax-H3 使用视频生成接口/)).toBeVisible();
    expect(screen.queryByRole('button', { name: '保存映射草稿' })).not.toBeInTheDocument();
  });

  it('keeps active schedules, special units and zero-point rates when editing a published model', async () => {
    const model = configuration.models[0]!;
    const prices: typeof model.prices = [
      ...model.prices,
      { capability: 'chat', unit: 'output_tokens_1k', pointsMicros: 0 },
      {
        capability: 'chat',
        unit: 'input_tokens_1k',
        pointsMicros: 700_000,
        effectiveAt: '2001-01-01T00:00:00Z',
      },
      { capability: 'tools', unit: 'call', pointsMicros: 10 },
      { capability: 'image_understanding', unit: 'image', pointsMicros: 30 },
      {
        capability: 'image_understanding',
        unit: 'input_tokens_1k',
        pointsMicros: 123,
        effectiveAt: '2100-01-01T00:00:00Z',
      },
    ];
    const data: ModelOperations = {
      ...configuration,
      models: [
        { ...model, enabled: true, prices, capabilities: ['chat', 'tools', 'image_understanding'] },
      ],
    };
    const save = vi.spyOn(api, 'saveModelOperations').mockImplementation(async (_token, body) => ({
      ...data,
      revision: body.revision + 1,
      models: body.models,
    }));
    renderManagement(data);
    fireEvent.click(screen.getByRole('button', { name: /七曜对话.*百炼主渠道/ }));
    const pricing = within(screen.getByRole('region', { name: '客户定价' }));
    const chatInput = pricing.getByRole('textbox', { name: '输入价格（点 / 1M Token）' });
    expect(chatInput).toHaveValue('700');
    expect(chatInput).toHaveAttribute('readonly');
    expect(pricing.getByLabelText('图片理解输出价格（点 / 1M Token）')).toHaveValue('');
    fireEvent.change(pricing.getByLabelText('工具调用输出价格（点 / 1M Token）'), {
      target: { value: '0' },
    });
    fireEvent.click(pricing.getByRole('button', { name: '管理图片理解费率' }));
    expect(pricing.getByLabelText('筛选能力')).toHaveValue('image_understanding');
    expect(pricing.getByLabelText('筛选能力')).toHaveFocus();
    expect(pricing.queryByLabelText('输入价格（点 / 1M Token）')).not.toBeInTheDocument();
    expect(pricing.getAllByLabelText('计量单位')[0]).toHaveValue('image');
    expect(pricing.getAllByLabelText('生效时间')[1]).toHaveValue('2100-01-01T00:00:00Z');
    fireEvent.click(pricing.getByRole('button', { name: '返回常用定价' }));
    expect(pricing.getByLabelText('工具调用输出价格（点 / 1M Token）')).toHaveValue('0');
    fireEvent.click(screen.getByRole('button', { name: '保存修改' }));
    expect(await screen.findByText('模型修改已保存。')).toBeVisible();
    expect(save.mock.calls[0]?.[1].models[0]?.prices).toEqual([
      ...prices,
      { capability: 'tools', unit: 'output_tokens_1k', pointsMicros: 0 },
    ]);
  });

  it('reveals incomplete advanced rates from common mode and identifies duplicate prices before saving', async () => {
    const model = configuration.models[0]!;
    const prices: typeof model.prices = [
      ...model.prices,
      { capability: 'image_understanding', unit: 'image', pointsMicros: 30 },
    ];
    const data: ModelOperations = {
      ...configuration,
      models: [{ ...model, prices, capabilities: ['chat', 'image_understanding'] }],
    };
    const save = vi.spyOn(api, 'saveModelOperations').mockImplementation(async (_token, body) => ({
      ...data,
      revision: body.revision + 1,
      models: body.models,
    }));
    renderManagement(data);
    fireEvent.click(screen.getByRole('button', { name: /七曜对话.*百炼主渠道/ }));
    const pricing = within(screen.getByRole('region', { name: '客户定价' }));
    fireEvent.click(pricing.getByRole('button', { name: '管理图片理解费率' }));
    fireEvent.click(pricing.getByRole('button', { name: '添加费率' }));
    expect(pricing.getAllByLabelText('计量单位')[1]).toHaveValue('input_tokens_1k');
    fireEvent.click(pricing.getByRole('button', { name: '返回常用定价' }));
    expect(pricing.getByText('1 项待填写')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '保存草稿' }));
    expect(pricing.getByRole('alert')).toHaveTextContent('图片理解：请填写待填写的费率');
    expect(pricing.getByLabelText('筛选能力')).toHaveFocus();
    expect(save).not.toHaveBeenCalled();
    fireEvent.change(pricing.getAllByLabelText('计量单位')[1]!, { target: { value: 'image' } });
    fireEvent.change(pricing.getAllByLabelText('单位点数')[1]!, { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: '保存草稿' }));
    expect(pricing.getByRole('alert')).toHaveTextContent('图片理解：每张图片的即时费率重复');
    expect(save).not.toHaveBeenCalled();
    fireEvent.change(pricing.getAllByLabelText('生效时间')[1]!, {
      target: { value: '2100-01-01T00:00:00Z' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存草稿' }));
    expect(await screen.findByText('草稿已保存。')).toBeVisible();
    expect(save.mock.calls[0]?.[1].models[0]?.prices).toEqual([
      ...prices,
      {
        capability: 'image_understanding',
        unit: 'image',
        pointsMicros: 0,
        effectiveAt: '2100-01-01T00:00:00Z',
      },
    ]);
  });

  it('shows supplier health, including an unused supplier, and hides the connection metrics until opened', async () => {
    const withUnusedSupplier = {
      ...configuration,
      models: [{ ...configuration.models[0]!, enabled: true }],
      health: [{ ...configuration.health![0]!, runtimeObserved: true, firstTokenObserved: true }],
      channels: [
        ...configuration.channels,
        {
          ...configuration.channels[0]!,
          id: 'unused',
          name: '新供应商',
        },
      ],
    };
    vi.spyOn(api, 'modelOperations').mockResolvedValue(withUnusedSupplier);
    renderManagement(withUnusedSupplier);
    fireEvent.click(screen.getByRole('button', { name: '运行状态' }));
    expect(await screen.findByText('运行正常')).toBeVisible();
    expect(screen.getByText('待观测')).toBeVisible();
    expect(screen.getByText('99.9%')).not.toBeVisible();
    fireEvent.click(screen.getByText('百炼主渠道', { selector: 'summary strong' }));
    expect(screen.getByText('99.9%')).toBeVisible();
    expect(screen.getByText('320 ms')).toBeVisible();
    expect(screen.getByText('7')).toBeVisible();
    expect(screen.queryByText('生效上游费率')).not.toBeInTheDocument();
  });

  it('shows verified drafts and unobserved enabled routes without reporting seeded metrics', async () => {
    const model = configuration.models[0]!;
    const route = model.routes[0]!;
    const data: ModelOperations = {
      ...configuration,
      models: [
        model,
        { ...model, id: 'published', enabled: true, routes: [{ ...route, id: 'published-route' }] },
      ],
      health: [route.id, 'published-route'].map((routeId) => ({
        routeId,
        state: 'closed',
        successRate: 1,
        firstTokenMs: 0,
        remainingCapacity: 8,
        verifiedCapabilities: ['chat'],
      })),
    };
    vi.spyOn(api, 'modelOperations').mockResolvedValue(data);
    renderManagement(data);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '运行状态' }));
    });
    fireEvent.click(screen.getByText('百炼主渠道', { selector: 'summary strong' }));
    expect(screen.getByText('草稿未发布')).toBeVisible();
    expect(screen.getByText('尚无线上调用观测')).toBeVisible();
    expect(screen.getAllByText('已验证能力：聊天')).toHaveLength(2);
    expect(screen.queryByText('运行正常')).not.toBeInTheDocument();
    expect(screen.queryByText('100%')).not.toBeInTheDocument();
    expect(screen.queryByText('0 ms')).not.toBeInTheDocument();
  });

  it('keeps legacy creation options in the collapsed compatibility section', () => {
    renderManagement();
    const summary = screen.getByText('兼容设置', { selector: 'summary' });
    expect(screen.getByText('手动配置', { selector: 'button' })).not.toBeVisible();
    fireEvent.click(summary);
    fireEvent.click(screen.getByRole('button', { name: '旧版快速接入' }));
    expect(screen.queryByRole('button', { name: '手动配置' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '返回模型列表' }));
    fireEvent.click(screen.getByText('兼容设置', { selector: 'summary' }));
    fireEvent.click(screen.getByRole('button', { name: '手动配置' }));
    expect(screen.getByRole('heading', { name: '手动配置模型' })).toBeVisible();
  });

  it('starts on supplier access and creates an independent retail-priced mapping from a selected upstream registry entry', async () => {
    const channel = configuration.channels[0]!;
    const withRegistry: ModelOperations = {
      ...configuration,
      channels: [
        {
          ...channel,
          upstreamModels: [
            {
              id: 'registered-upstream',
              upstreamModel: 'qwen-test',
              endpointId: 'beijing',
              credentialId: 'key-a',
              prices: [configuration.models[0]!.routes[0]!.prices[0]!],
            },
          ],
        },
      ],
    };
    const save = vi.spyOn(api, 'saveModelOperations').mockImplementation(async (_token, body) => ({
      ...withRegistry,
      revision: body.revision + 1,
      models: body.models,
    }));
    renderManagement(withRegistry, false);
    expect(screen.getByRole('button', { name: '供应商接入' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(screen.queryByText('兼容设置', { selector: 'summary' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '模型映射' }));
    fireEvent.click(screen.getByRole('button', { name: '新建映射' }));
    expect(screen.getByRole('combobox', { name: '上游模型' })).toHaveTextContent('qwen-test');
    expect(screen.getByRole('option', { name: /qwen-test.*主凭据$/ })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '继续' }));
    fireEvent.change(screen.getByLabelText('调用 ID'), { target: { value: 'registered-alias' } });
    fireEvent.change(screen.getByLabelText('输入价格（点 / 1M Token）'), {
      target: { value: '12.5' },
    });
    fireEvent.change(screen.getByLabelText('输出价格（点 / 1M Token）'), {
      target: { value: '24' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存映射草稿' }));
    expect(await screen.findByText('映射草稿已保存。')).toBeVisible();
    const body = save.mock.calls[0]?.[1];
    expect(body?.channels[0]?.upstreamModels).toEqual(withRegistry.channels[0]?.upstreamModels);
    expect(body?.models[1]).toMatchObject({
      id: 'registered-alias',
      prices: [
        { unit: 'input_tokens_1k', pointsMicros: 12_500 },
        { unit: 'output_tokens_1k', pointsMicros: 24_000 },
      ],
      routes: [{ upstreamSourceId: 'registered-upstream', upstreamModel: 'qwen-test', prices: [] }],
    });
    fireEvent.click(screen.getByRole('button', { name: /registered-alias registered-alias/ }));
    fireEvent.click(screen.getByText('编辑供应商连接', { selector: 'summary' }));
    expect(screen.queryByLabelText('上游模型 ID')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '前往供应商接入编辑上游价格' })).toBeVisible();
  });

  it('distinguishes identical upstream models by address and key in the picker and mapping form', () => {
    const channel = configuration.channels[0]!;
    renderManagement({
      ...configuration,
      channels: [
        {
          ...channel,
          endpoints: [
            {
              id: 'primary',
              url: 'https://test-user:test-password@qwen.example.com/v1?tag=test-query#test-fragment',
            },
            { id: 'backup', url: 'https://qwen.example.com/backup/v1' },
          ],
          credentials: [
            { id: 'main-a', label: '团队密钥', endpointId: 'primary', configured: true },
            { id: 'main-b', label: '团队密钥', endpointId: 'primary', configured: true },
            { id: 'backup-a', label: '备用密钥', endpointId: 'backup', configured: true },
          ],
          upstreamModels: [
            {
              id: 'src-a',
              upstreamModel: 'qwen-test',
              endpointId: 'primary',
              credentialId: 'main-a',
              prices: [],
            },
            {
              id: 'src-b',
              upstreamModel: 'qwen-test',
              endpointId: 'primary',
              credentialId: 'main-b',
              prices: [],
            },
            {
              id: 'src-backup',
              upstreamModel: 'qwen-test',
              endpointId: 'backup',
              credentialId: 'backup-a',
              prices: [],
            },
          ],
        },
      ],
    });
    fireEvent.click(screen.getByRole('button', { name: '新建映射' }));

    const picker = screen.getByRole<HTMLSelectElement>('combobox', { name: '上游模型' });
    expect(
      within(picker).getByRole('option', {
        name: /qwen-test.*qwen\.example\.com\/v1.*团队密钥.*main-a/,
      }),
    ).toBeVisible();
    expect(
      within(picker).getByRole('option', {
        name: /qwen-test.*qwen\.example\.com\/backup\/v1.*备用密钥.*backup-a/,
      }),
    ).toBeVisible();
    expect(picker).not.toHaveTextContent(/test-user|test-password|test-query|test-fragment/);
    const selected = within(picker).getByRole<HTMLOptionElement>('option', {
      name: /qwen-test.*qwen\.example\.com\/v1.*团队密钥.*main-b/,
    });
    fireEvent.change(picker, { target: { value: selected.value } });
    fireEvent.click(screen.getByRole('button', { name: '继续' }));
    const form = screen.getByRole('region', { name: '创建模型映射' });
    expect(form).toHaveTextContent('https://qwen.example.com/v1');
    expect(form).toHaveTextContent(/团队密钥.*main-b/);
    expect(form).not.toHaveTextContent('main-a');
    expect(form).not.toHaveTextContent(/test-user|test-password|test-query|test-fragment/);
  });

  it('distinguishes identical upstream choices across suppliers with the same display name', () => {
    const channel = configuration.channels[0]!;
    renderManagement({
      ...configuration,
      channels: [
        { id: channel.id, credentialId: 'key-a' },
        { id: 'qwen-secondary', credentialId: 'key-b' },
      ].map(({ id, credentialId }) => ({
        ...channel,
        id,
        credentials: [
          { id: credentialId, label: 'API Key', endpointId: 'beijing', configured: true },
        ],
        upstreamModels: [
          {
            id: 'qwen',
            upstreamModel: 'qwen-test',
            endpointId: 'beijing',
            credentialId,
            prices: [],
          },
        ],
      })),
    });
    fireEvent.click(screen.getByRole('button', { name: '新建映射' }));

    const picker = screen.getByRole<HTMLSelectElement>('combobox', { name: '上游模型' });
    expect(
      within(picker).getByRole('option', { name: /百炼主渠道.*qwen-test.*API Key.*key-a/ }),
    ).toBeVisible();
    const option = within(picker).getByRole<HTMLOptionElement>('option', {
      name: /百炼主渠道.*qwen-test.*API Key.*key-b/,
    });
    fireEvent.change(picker, { target: { value: option.value } });
    fireEvent.click(screen.getByRole('button', { name: '继续' }));
    const form = screen.getByRole('region', { name: '创建模型映射' });
    expect(form).toHaveTextContent('API Key (key-b)');
    expect(form).not.toHaveTextContent('key-a');
  });

  it('keeps a literal key label distinct from another choice with an appended identifier', () => {
    const channel = configuration.channels[0]!;
    const credentials = [
      { id: 'key-a', label: '团队密钥' },
      { id: 'key-b', label: '团队密钥' },
      { id: 'key-c', label: '团队密钥 (key-a)' },
    ];
    renderManagement({
      ...configuration,
      channels: [
        {
          ...channel,
          credentials: credentials.map((credential) => ({
            ...credential,
            endpointId: 'beijing',
            configured: true,
          })),
          upstreamModels: credentials.map(({ id }) => ({
            id: `source-${id}`,
            upstreamModel: 'qwen-test',
            endpointId: 'beijing',
            credentialId: id,
            prices: [],
          })),
        },
      ],
    });
    fireEvent.click(screen.getByRole('button', { name: '新建映射' }));

    const picker = screen.getByRole('combobox', { name: '上游模型' });
    const options = within(picker).getAllByRole<HTMLOptionElement>('option');
    expect(new Set(options.map(({ text }) => text)).size).toBe(3);
    const option = within(picker).getByRole<HTMLOptionElement>('option', {
      name: /团队密钥 \(key-a\) \(key-c\)$/,
    });
    fireEvent.change(picker, { target: { value: option.value } });
    fireEvent.click(screen.getByRole('button', { name: '继续' }));
    expect(screen.getByRole('region', { name: '创建模型映射' })).toHaveTextContent(
      '团队密钥 (key-a) (key-c)',
    );
  });

  it('keeps a new mapping alias when canceling the return to the directory', () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const channel = configuration.channels[0]!;
    renderManagement({
      ...configuration,
      channels: [
        {
          ...channel,
          upstreamModels: [
            {
              id: 'src',
              upstreamModel: 'qwen-test',
              endpointId: 'beijing',
              credentialId: 'key-a',
              prices: [],
            },
          ],
        },
      ],
    });
    fireEvent.click(screen.getByRole('button', { name: '新建映射' }));
    fireEvent.click(screen.getByRole('button', { name: '继续' }));
    fireEvent.change(screen.getByLabelText('调用 ID'), { target: { value: 'new-alias' } });
    const back = screen.getByRole('button', { name: '返回映射列表' });
    fireEvent.click(back);
    expect(screen.getByLabelText('调用 ID')).toHaveValue('new-alias');

    confirm.mockReturnValue(true);
    fireEvent.click(back);
    expect(screen.queryByLabelText('调用 ID')).not.toBeInTheDocument();
  });
});

describe('七曜点数邀请', () => {
  it('applies the selected tier preset and submits a custom initial grant', async () => {
    const orgId = '5636867e-ac14-4370-8d7d-1510e5340a3e';
    const userId = '8faf9981-776e-4699-b4a2-5a6fb5df97c1';
    vi.spyOn(api, 'pilotInvites').mockResolvedValue({ items: [] });
    vi.spyOn(api, 'pilotCreditRequests').mockResolvedValue({ items: [] });
    const issue = vi.spyOn(api, 'issuePilotInvite').mockResolvedValue({
      id: 'invite-1',
      userId,
      tier: 'team',
      expiresAt: '2027-01-01T01:00:00Z',
      status: 'issued',
      grantPoints: 12_000,
      code: 'one-time-mock-invitation',
    });

    render(<PilotOperations orgId={orgId} token="operator-session" />);
    fireEvent.change(screen.getByLabelText('通行证'), { target: { value: 'team' } });
    expect(screen.getByLabelText('首笔点数')).toHaveValue('8000');
    fireEvent.change(screen.getByLabelText('首笔点数'), { target: { value: '12000' } });
    fireEvent.change(screen.getByLabelText('目标用户 ID'), { target: { value: userId } });
    fireEvent.click(screen.getByRole('button', { name: '签发邀请码' }));
    expect(issue).toHaveBeenCalledWith('operator-session', orgId, {
      userId,
      tier: 'team',
      grantPoints: 12_000,
    });
    expect(await screen.findByText('首笔点数 12,000 点')).toBeVisible();
  });
});
