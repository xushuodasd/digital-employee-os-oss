import type { ApiXunxingConversation, ApiXunxingRunStatus } from '../../apps/shell/src/api/client';

const runStatuses = new Set<ApiXunxingRunStatus>([
  'queued',
  'running',
  'succeeded',
  'failed',
  'canceled',
]);

// Match fixed user-facing messages from the dialog worker and store. An
// unrecognized error is omitted, even if it appears in latestRun.error.
const platformErrors = new Set([
  '工作区存储不可用，任务已失败。',
  '任务状态无法保存，任务已失败。',
  '运行超过最长执行时间，任务已失败。',
  '运行授权已失效，任务已停止。',
  '运行租约已失效，任务已停止。',
  '执行已中断，结果可能未知，请重试',
  '个人应用项目规则无法读取或已变更，任务已停止。',
  '模型在达到调用上限前未给出最终答复。',
  '模型输出达到单轮上限，分步重试后仍未完成 Linux 程序构建，本次无法预览。',
  '七曜AI引擎没有完成 Linux 程序检查，无法预览。',
  '模型服务调用失败，任务已失败。',
  '官方模型调用失败，任务已失败。',
  '模型服务调用超时，任务已失败。',
  '官方模型返回了无效响应，任务已失败。',
  '模型服务暂时不可用，任务已失败。',
  '模型服务请求过于频繁，任务已失败。',
  '账户余额不足，无法调用官方模型，任务已失败。',
  '租户模型预算已用尽，任务已失败。',
  '任务执行失败。',
]);

const programTools = new Set([
  'read_program_file',
  'write_program_file',
  'append_program_file',
  'check_program',
]);
const toolSummaryLimit = 12;

export function ledgerBuildDiagnostic(
  conversation: ApiXunxingConversation | undefined,
  runId: string,
): string {
  const run = conversation?.latestRun?.id === runId ? conversation.latestRun : undefined;
  const status = run && runStatuses.has(run.status) ? run.status : 'unknown';
  const error = run?.error && platformErrors.has(run.error) ? run.error : 'no recognized message';
  const tools = (conversation?.messages ?? [])
    .filter(({ role, runId: receiptRunId }) => role === 'tool' && receiptRunId === runId)
    .map(({ tool }) => tool ?? '')
    .filter((tool) => programTools.has(tool));
  const recentTools = tools.slice(-toolSummaryLimit).join(', ') || 'none';
  return `Status: ${status}. Platform error: ${error}. Recorded program tools (showing up to ${toolSummaryLimit} of ${tools.length}): ${recentTools}`;
}
