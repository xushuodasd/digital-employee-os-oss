import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ApiEmployee } from '../api/client';
import EmployeeEditor from './EmployeeEditor';

const modelOptions = [
  { id: 'deos-fast', label: 'deos-fast' },
  { id: 'deos-deep', label: 'deos-deep' },
];

function employee(overrides: Partial<ApiEmployee> = {}): ApiEmployee {
  return {
    id: 'employee-1',
    orgId: 'org-1',
    name: '标讯监控员',
    roleTitle: '监控专员',
    description: '每日关注新标讯',
    model: 'deos-fast',
    systemPrompt: '你是标讯监控员',
    instruction: '检索新标讯并汇总',
    tools: ['bids.search'],
    schedule: '0 9 * * *',
    timezone: 'Asia/Shanghai',
    enabled: false,
    ownerId: 'user-1',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    todayRuns: 0,
    todaySucceeded: 0,
    successRate: 0,
    todayCostMicros: 0,
    ...overrides,
  };
}

type EditorProps = Parameters<typeof EmployeeEditor>[0];

function editorElement(overrides: Partial<EditorProps> = {}) {
  return (
    <EmployeeEditor
      employee={null}
      modelOptions={modelOptions}
      saving={false}
      error={null}
      onSubmit={vi.fn()}
      onCancel={vi.fn()}
      {...overrides}
    />
  );
}

function renderEditor(overrides: Partial<EditorProps> = {}) {
  const onSubmit = vi.fn();
  const onCancel = vi.fn();
  const view = render(editorElement({ ...overrides, onSubmit, onCancel }));
  return { onSubmit, onCancel, ...view };
}

describe('EmployeeEditor', () => {
  it('submits a new employee with defaults', () => {
    const { onSubmit } = renderEditor();

    fireEvent.change(screen.getByLabelText('名称'), { target: { value: '日报助手' } });
    fireEvent.change(screen.getByLabelText('任务指令'), { target: { value: '汇总今日日报' } });
    fireEvent.click(screen.getByRole('button', { name: '工作日 9:00' }));
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    expect(onSubmit).toHaveBeenCalledWith({
      name: '日报助手',
      roleTitle: '',
      description: '',
      model: 'deos-fast',
      systemPrompt: '',
      instruction: '汇总今日日报',
      tools: [],
      schedule: '0 9 * * 1-5',
      timezone: 'Asia/Shanghai',
      enabled: true,
    });
  });

  it('prefills an existing employee and saves the updated body', () => {
    const { onSubmit } = renderEditor({ employee: employee() });

    expect(screen.getByLabelText('名称')).toHaveValue('标讯监控员');
    expect(screen.getByLabelText('岗位')).toHaveValue('监控专员');
    expect(screen.getByLabelText('描述')).toHaveValue('每日关注新标讯');
    expect(screen.getByLabelText('模型')).toHaveValue('deos-fast');
    expect(screen.getByLabelText('系统提示词')).toHaveValue('你是标讯监控员');
    expect(screen.getByLabelText('任务指令')).toHaveValue('检索新标讯并汇总');
    expect(screen.getByLabelText('班次')).toHaveValue('0 9 * * *');
    expect(screen.getByLabelText('时区')).toHaveValue('Asia/Shanghai');
    expect(screen.getByLabelText('启用')).not.toBeChecked();
    expect(screen.getByLabelText('检索标讯')).toBeChecked();
    expect(screen.getByLabelText('查看审批')).not.toBeChecked();

    fireEvent.click(screen.getByLabelText('查看审批'));
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    expect(onSubmit).toHaveBeenCalledWith({
      name: '标讯监控员',
      roleTitle: '监控专员',
      description: '每日关注新标讯',
      model: 'deos-fast',
      systemPrompt: '你是标讯监控员',
      instruction: '检索新标讯并汇总',
      tools: ['bids.search', 'approvals.list'],
      schedule: '0 9 * * *',
      timezone: 'Asia/Shanghai',
      enabled: false,
    });
  });

  it('previews the draft while typing', () => {
    renderEditor();
    const preview = document.querySelector('.employee-editor-preview') as HTMLElement;
    expect(within(preview).getByText('未命名员工')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('名称'), { target: { value: '日报助手' } });
    fireEvent.change(screen.getByLabelText('岗位'), { target: { value: '日报整理' } });
    fireEvent.click(screen.getByLabelText('查看审批'));

    expect(within(preview).getByText('日报助手')).toBeInTheDocument();
    expect(within(preview).getByText('日报整理')).toBeInTheDocument();
    expect(within(preview).getByText('查看审批')).toBeInTheDocument();
  });

  it('blocks an invalid draft without submitting', () => {
    const { onSubmit } = renderEditor();

    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    expect(screen.getByRole('alert')).toHaveTextContent('请填写名称');
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('shows the saving state and the server error', () => {
    renderEditor({ saving: true, error: '名称已被占用，请更换后重试。' });

    expect(screen.getByRole('button', { name: '正在保存…' })).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent('名称已被占用，请更换后重试。');
  });

  it('cancels without submitting', () => {
    const { onSubmit, onCancel } = renderEditor();

    fireEvent.click(screen.getByRole('button', { name: '取消' }));

    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('rebuilds the form when the selected employee changes', () => {
    const { onSubmit, onCancel, rerender } = renderEditor({ employee: employee() });
    const other = employee({
      id: 'employee-2',
      name: '合同审阅员',
      roleTitle: '法务',
      description: '审阅合同风险',
      model: 'deos-deep',
      systemPrompt: '你是合同审阅员',
      instruction: '审阅合同条款',
      tools: ['approvals.list'],
      schedule: '0 9 * * 1-5',
      enabled: true,
    });

    rerender(editorElement({ employee: other, onSubmit, onCancel }));

    expect(screen.getByLabelText('名称')).toHaveValue('合同审阅员');
    expect(screen.getByLabelText('岗位')).toHaveValue('法务');
    expect(screen.getByLabelText('描述')).toHaveValue('审阅合同风险');
    expect(screen.getByLabelText('模型')).toHaveValue('deos-deep');
    expect(screen.getByLabelText('系统提示词')).toHaveValue('你是合同审阅员');
    expect(screen.getByLabelText('任务指令')).toHaveValue('审阅合同条款');
    expect(screen.getByLabelText('班次')).toHaveValue('0 9 * * 1-5');
    expect(screen.getByLabelText('检索标讯')).not.toBeChecked();
    expect(screen.getByLabelText('查看审批')).toBeChecked();
    expect(screen.getByLabelText('启用')).toBeChecked();

    fireEvent.change(screen.getByLabelText('名称'), { target: { value: '审阅员（改）' } });
    rerender(
      editorElement({
        employee: { ...other, name: '服务端刷新名称' },
        onSubmit,
        onCancel,
      }),
    );

    expect(screen.getByLabelText('名称')).toHaveValue('审阅员（改）');
    expect(screen.getByLabelText('岗位')).toHaveValue('法务');
  });

  it('seeds the model when the catalog arrives after mount', () => {
    const { onSubmit, onCancel, rerender } = renderEditor({ modelOptions: [] });

    expect(screen.getByLabelText('模型')).toHaveValue('');

    rerender(editorElement({ modelOptions, onSubmit, onCancel }));
    expect(screen.getByLabelText('模型')).toHaveValue('deos-fast');

    fireEvent.change(screen.getByLabelText('模型'), { target: { value: 'custom-model' } });
    rerender(
      editorElement({
        modelOptions: [{ id: 'deos-fast', label: 'deos-fast' }],
        onSubmit,
        onCancel,
      }),
    );

    expect(screen.getByLabelText('模型')).toHaveValue('custom-model');
  });
});
