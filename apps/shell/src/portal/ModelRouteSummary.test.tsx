import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { ModelChannel, OfficialModel } from '../api/modelOperations';
import { ModelRouteSummary } from './ModelRouteSummary';

const channels: ModelChannel[] = [
  {
    id: 'qwen-primary',
    name: '百炼主渠道',
    protocol: 'qwen',
    endpoints: [
      {
        id: 'beijing',
        url: 'https://test-user:test-password@qwen.example.com/v1?token=test-query#test-fragment',
      },
    ],
    credentials: [{ id: 'key-a', label: '主凭据', endpointId: 'beijing', configured: true }],
  },
  {
    id: 'compat-backup',
    name: '兼容备用',
    protocol: 'openai_compatible',
    endpoints: [{ id: 'backup', url: 'https://backup.example.com/v1' }],
    credentials: [{ id: 'key-b', label: '备用凭据', endpointId: 'backup', configured: true }],
  },
];

const model: OfficialModel = {
  id: 'qiyao-chat',
  displayName: '七曜对话',
  enabled: false,
  maxOutputTokens: 2_048,
  capabilities: ['chat', 'tools'],
  prices: [],
  routes: [
    {
      id: 'route-primary',
      channelId: 'qwen-primary',
      endpointId: 'beijing',
      credentialId: 'key-a',
      upstreamModel: 'qwen-plus-2025',
      capabilities: ['chat', 'tools'],
      maxInFlight: 8,
      prices: [],
    },
    {
      id: 'route-backup',
      channelId: 'compat-backup',
      endpointId: 'backup',
      credentialId: 'key-b',
      upstreamModel: 'qwen-turbo-backup',
      capabilities: ['chat'],
      maxInFlight: 4,
      prices: [],
    },
  ],
};

function routeItem(order: number): HTMLElement {
  const item = screen.getByText(`连接 ${order}`, { selector: 'strong' }).closest('li');
  if (!item) throw new Error(`连接 ${order} was not rendered`);
  return item as HTMLElement;
}

function capabilityItem(list: HTMLElement, name: string): HTMLElement {
  const item = within(list).getByText(name).closest('li');
  if (!item) throw new Error(`${name} was not rendered`);
  return item as HTMLElement;
}

function sourceItem(name: string): HTMLElement {
  const list = screen.getByRole('list', { name: '模型能力来源' });
  const item = within(list).getByText(name, { selector: 'strong' }).closest('li');
  if (!item) throw new Error(`${name} source was not rendered`);
  return item as HTMLElement;
}

describe('生效链路与能力说明', () => {
  it('explains a two-channel saved mapping with source-specific evidence and safe labels', () => {
    render(
      <ModelRouteSummary
        model={model}
        channels={channels}
        health={[
          { routeId: 'route-primary', state: 'closed', verifiedCapabilities: ['chat'] },
          { routeId: 'route-backup', state: 'untested' },
        ]}
      />,
    );
    const summary = screen.getByRole('region', { name: '生效链路与能力说明' });
    expect(summary).toHaveTextContent('动态选择可用链路');
    expect(summary).toHaveTextContent('配置顺序不代表优先级');

    const primary = routeItem(1);
    expect(primary).toHaveTextContent('qwen-plus-2025');
    expect(primary).toHaveTextContent('百炼主渠道');
    expect(primary).toHaveTextContent('通义千问 DashScope');
    expect(primary).toHaveTextContent('https://qwen.example.com/v1');
    expect(primary).toHaveTextContent('主凭据');
    expect(primary).not.toHaveTextContent(/test-user|test-password|test-query|test-fragment/);
    const primaryCapabilities = within(primary).getByRole('list', { name: '连接 1 的能力' });
    const primaryChat = capabilityItem(primaryCapabilities, '聊天');
    expect(primaryChat).toHaveAttribute('data-evidence', 'verified');
    expect(primaryChat).toHaveTextContent('已验证');
    const primaryTools = capabilityItem(primaryCapabilities, '工具调用');
    expect(primaryTools).toHaveAttribute('data-evidence', 'unverified');
    expect(primaryTools).toHaveTextContent('待验证');

    const backup = routeItem(2);
    expect(backup).toHaveTextContent('qwen-turbo-backup');
    expect(backup).toHaveTextContent('兼容备用');
    expect(backup).toHaveTextContent('OpenAI 兼容网关');
    expect(backup).toHaveTextContent('备用凭据');
    const backupChat = capabilityItem(
      within(backup).getByRole('list', { name: '连接 2 的能力' }),
      '聊天',
    );
    expect(backupChat).toHaveAttribute('data-evidence', 'unverified');
    expect(backupChat).toHaveTextContent('待验证');

    const chatSource = sourceItem('聊天');
    expect(chatSource).toHaveAttribute('data-availability', 'verified');
    expect(chatSource).toHaveTextContent('已验证：连接 1');
    expect(chatSource).toHaveTextContent('待验证：连接 2');

    const toolsSource = sourceItem('工具调用');
    expect(toolsSource).toHaveAttribute('data-availability', 'unverified');
    expect(toolsSource).toHaveTextContent('连接 1 · 百炼主渠道');
  });

  it('does not count verification recorded on a stopped connection', () => {
    const staleModel: OfficialModel = {
      ...model,
      routes: [
        { ...model.routes[0]!, id: 'stopped-route', disabled: true, capabilities: ['chat'] },
        { ...model.routes[1]!, id: 'backup-route', capabilities: ['chat'] },
      ],
    };
    render(
      <ModelRouteSummary
        model={staleModel}
        channels={channels}
        health={[
          { routeId: 'stopped-route', state: 'untested', verifiedCapabilities: ['chat'] },
          { routeId: 'backup-route', state: 'closed' },
        ]}
      />,
    );

    const stopped = routeItem(1);
    expect(stopped).toHaveTextContent('连接已停用');
    const stoppedChat = capabilityItem(
      within(stopped).getByRole('list', { name: '连接 1 的能力' }),
      '聊天',
    );
    expect(stoppedChat).toHaveAttribute('data-evidence', 'unavailable');
    expect(stoppedChat).toHaveTextContent('当前不可用');
    expect(within(stopped).queryByText('已验证')).not.toBeInTheDocument();
    expect(stopped).toHaveTextContent('未计入可用能力');

    const backupChat = capabilityItem(
      within(routeItem(2)).getByRole('list', { name: '连接 2 的能力' }),
      '聊天',
    );
    expect(backupChat).toHaveAttribute('data-evidence', 'unverified');

    const chatSource = sourceItem('聊天');
    expect(chatSource).toHaveAttribute('data-availability', 'unverified');
    expect(chatSource).toHaveTextContent('待验证：连接 2');
    expect(chatSource).not.toHaveTextContent('已验证：连接 1');

    const toolsSource = sourceItem('工具调用');
    expect(toolsSource).toHaveAttribute('data-availability', 'unavailable');
    expect(toolsSource).toHaveTextContent('无可用连接');
  });

  it('marks an unpublished saved mapping as not yet customer-visible', () => {
    render(<ModelRouteSummary model={model} channels={channels} health={[]} />);
    expect(screen.getByText('模型尚未发布，以下能力尚未对客户开放。')).toBeVisible();
  });
});
