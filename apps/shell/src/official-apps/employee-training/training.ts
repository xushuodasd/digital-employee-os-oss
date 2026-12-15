import { newId } from '../../shell/id';
import { bounded, record } from '../text-evidence/source';

export const MAX_SCENARIOS = 4;
export const MAX_STEPS = 8;
export const MAX_HISTORY = 6;
export const MAX_NAME = 80;
export const MAX_INPUT = 1000;
export const MAX_OUTPUT = 800;
export const MAX_FINAL = 1600;
export const MAX_PATH = 160;
export const MAX_QUERY = 120;
export const MAX_TRACE_CALLS = 8;
export const MAX_TRACE_JSON = 24_000;
export const MAX_REPORT_ISSUES = 12;
const MAX_ISSUE = 220;

const tools = ['read_file', 'find_files'] as const;
const statuses = ['ok', 'not_found', 'error'] as const;

export type ToolName = (typeof tools)[number];
export type ToolStatus = (typeof statuses)[number];

export const toolLabels: Record<ToolName, string> = {
  read_file: '读取文件',
  find_files: '检索文件',
};

export const statusLabels: Record<ToolStatus, string> = {
  ok: '成功',
  not_found: '未找到',
  error: '工具错误',
};

export type ExpectedStep = {
  id: string;
  tool: ToolName;
  path: string;
  query: string;
  status: ToolStatus;
  output: string;
};

export type Scenario = {
  id: string;
  name: string;
  input: string;
  expectedOutput: string;
  steps: ExpectedStep[];
};

export type RunReport = {
  id: string;
  ranAt: string;
  scenarioId: string;
  scenarioName: string;
  traceName: string;
  outcome: 'passed' | 'failed';
  matchedSteps: number;
  totalSteps: number;
  finalOutputMatches: boolean;
  issues: string[];
};

export type TrainingState = {
  version: 1;
  scenarios: Scenario[];
  history: RunReport[];
};

export type TraceArguments = { path: string; query?: string };

export type TraceCall = {
  tool: ToolName;
  arguments: TraceArguments;
  status: ToolStatus;
  output: string;
};

export type Trace = {
  version: 1;
  name: string;
  calls: TraceCall[];
  finalOutput: string;
};

export type ArgumentDiff = {
  field: 'path' | 'query';
  expected: string;
  actual: string;
};

export type StepResult = {
  index: number;
  expected: ExpectedStep | null;
  actual: TraceCall | null;
  toolMatches: boolean;
  argumentDiffs: ArgumentDiff[];
  statusMatches: boolean;
  outputMatches: boolean;
  ok: boolean;
};

export type ReplayResult = {
  outcome: 'passed' | 'failed';
  steps: StepResult[];
  matchedSteps: number;
  totalSteps: number;
  finalOutputMatches: boolean;
  expectedOutput: string;
  actualOutput: string;
  issues: string[];
};

export type DiffLine = { kind: 'same' | 'removed' | 'added'; text: string };

export type TraceParse = { ok: true; trace: Trace } | { ok: false; error: string };

const sampleTrace: Trace = {
  version: 1,
  name: '本地夹具 · 报销制度检索',
  calls: [
    {
      tool: 'find_files',
      arguments: { path: 'docs', query: '报销' },
      status: 'ok',
      output: 'docs/reimbursement.md\ndocs/travel.md',
    },
    {
      tool: 'read_file',
      arguments: { path: 'docs/reimbursement.md' },
      status: 'ok',
      output: '报销时限：差旅结束后 10 个工作日内提交。\n提交方式：在财务工作台填写报销单。',
    },
  ],
  finalOutput: '差旅报销需在结束后 10 个工作日内，通过财务工作台提交报销单。',
};

const driftedTrace: Trace = {
  version: 1,
  name: '本地夹具 · 目录改名后',
  calls: [
    {
      tool: 'find_files',
      arguments: { path: 'archive', query: '报销' },
      status: 'not_found',
      output: '未找到匹配文件。',
    },
    {
      tool: 'read_file',
      arguments: { path: 'docs/reimbursement.md' },
      status: 'not_found',
      output: '文件不存在。',
    },
  ],
  finalOutput: '未找到报销制度，需人工确认目录。',
};

export const builtInTraces: readonly Trace[] = [sampleTrace, driftedTrace];

export function sampleScenario(): Scenario {
  return {
    id: 'sample-reimbursement',
    name: '示例 · 报销制度检索',
    input: '在本地夹具中查找报销制度，确认提交时限和提交方式。',
    expectedOutput: sampleTrace.finalOutput,
    steps: sampleTrace.calls.map((call, index) => ({
      id: `sample-step-${index + 1}`,
      tool: call.tool,
      path: call.arguments.path,
      query: call.arguments.query ?? '',
      status: call.status,
      output: call.output,
    })),
  };
}

export function newStep(tool: ToolName = 'read_file'): ExpectedStep {
  return { id: newId(), tool, path: '', query: '', status: 'ok', output: '' };
}

export function newScenario(index: number): Scenario {
  return {
    id: newId(),
    name: `训练场景 ${index}`,
    input: '',
    expectedOutput: '',
    steps: [newStep()],
  };
}

export function normalizeText(value: string) {
  return value
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+$/gm, '')
    .trim();
}

export function expectedArguments(step: ExpectedStep): TraceArguments {
  return step.tool === 'find_files' ? { path: step.path, query: step.query } : { path: step.path };
}

export function formatArguments(args: TraceArguments) {
  return args.query === undefined ? `path=${args.path}` : `path=${args.path}, query=${args.query}`;
}

function argumentValue(step: ExpectedStep, call: TraceCall, field: ArgumentDiff['field']) {
  const value =
    field === 'path'
      ? { expected: step.path, actual: call.arguments.path }
      : {
          expected: step.tool === 'find_files' ? step.query : '',
          actual: call.tool === 'find_files' ? (call.arguments.query ?? '') : '',
        };
  return { expected: value.expected, actual: value.actual };
}

function compareStep(
  index: number,
  expected: ExpectedStep | null,
  actual: TraceCall | null,
): StepResult {
  const toolMatches = expected !== null && actual !== null && expected.tool === actual.tool;
  const argumentDiffs: ArgumentDiff[] = [];
  if (expected && actual) {
    const fields: ArgumentDiff['field'][] = ['path'];
    if (expected.tool === 'find_files' || actual.tool === 'find_files') fields.push('query');
    for (const field of fields) {
      const pair = argumentValue(expected, actual, field);
      if (pair.expected.trim() !== pair.actual.trim()) {
        argumentDiffs.push({ field, expected: pair.expected, actual: pair.actual });
      }
    }
  }
  const statusMatches = expected !== null && actual !== null && expected.status === actual.status;
  const outputMatches =
    expected !== null &&
    actual !== null &&
    normalizeText(expected.output) === normalizeText(actual.output);
  return {
    index,
    expected,
    actual,
    toolMatches,
    argumentDiffs,
    statusMatches,
    outputMatches,
    ok:
      expected !== null &&
      actual !== null &&
      toolMatches &&
      argumentDiffs.length === 0 &&
      statusMatches &&
      outputMatches,
  };
}

function clipValue(value: string) {
  return value.length > 40 ? value.slice(0, 39) + '…' : value;
}

function issueText(value: string) {
  return value.length > MAX_ISSUE ? value.slice(0, MAX_ISSUE - 1) + '…' : value;
}

function replayIssues(steps: StepResult[], finalOutputMatches: boolean) {
  const issues: string[] = [];
  for (const step of steps) {
    const position = step.index + 1;
    if (!step.expected && step.actual) {
      issues.push(
        issueText(
          `第 ${position} 步：夹具多出 ${toolLabels[step.actual.tool]} 调用（${clipValue(
            formatArguments(step.actual.arguments),
          )}）。`,
        ),
      );
      continue;
    }
    if (step.expected && !step.actual) {
      issues.push(
        issueText(
          `第 ${position} 步：夹具缺少期望的 ${toolLabels[step.expected.tool]} 调用（${clipValue(
            formatArguments(expectedArguments(step.expected)),
          )}）。`,
        ),
      );
      continue;
    }
    if (!step.expected || !step.actual) continue;
    if (!step.toolMatches) {
      issues.push(
        issueText(
          `第 ${position} 步：工具期望 ${toolLabels[step.expected.tool]}，实际 ${toolLabels[step.actual.tool]}。`,
        ),
      );
    }
    for (const diff of step.argumentDiffs) {
      issues.push(
        issueText(
          `第 ${position} 步：参数 ${diff.field} 期望「${clipValue(diff.expected)}」，实际「${clipValue(
            diff.actual,
          )}」。`,
        ),
      );
    }
    if (!step.statusMatches) {
      issues.push(
        issueText(
          `第 ${position} 步：状态期望「${statusLabels[step.expected.status]}」，实际「${
            statusLabels[step.actual.status]
          }」。`,
        ),
      );
    }
    if (!step.outputMatches) {
      issues.push(issueText(`第 ${position} 步：输出与期望不一致。`));
    }
  }
  if (!finalOutputMatches) issues.push(issueText('最终输出与期望不一致。'));
  return issues;
}

export function replay(scenario: Scenario, trace: Trace): ReplayResult {
  const totalSteps = Math.max(scenario.steps.length, trace.calls.length);
  const steps: StepResult[] = [];
  for (let index = 0; index < totalSteps; index += 1) {
    steps.push(compareStep(index, scenario.steps[index] ?? null, trace.calls[index] ?? null));
  }
  const matchedSteps = steps.filter((step) => step.ok).length;
  const finalOutputMatches =
    normalizeText(scenario.expectedOutput) === normalizeText(trace.finalOutput);
  return {
    outcome: matchedSteps === totalSteps && finalOutputMatches ? 'passed' : 'failed',
    steps,
    matchedSteps,
    totalSteps,
    finalOutputMatches,
    expectedOutput: scenario.expectedOutput,
    actualOutput: trace.finalOutput,
    issues: replayIssues(steps, finalOutputMatches),
  };
}

export function createReport(scenario: Scenario, trace: Trace, result: ReplayResult): RunReport {
  return {
    id: newId(),
    ranAt: new Date().toISOString(),
    scenarioId: scenario.id,
    scenarioName: scenario.name.trim().slice(0, MAX_NAME) || '未命名场景',
    traceName: trace.name.trim().slice(0, MAX_NAME) || '本地夹具',
    outcome: result.outcome,
    matchedSteps: result.matchedSteps,
    totalSteps: result.totalSteps,
    finalOutputMatches: result.finalOutputMatches,
    issues: result.issues.slice(0, MAX_REPORT_ISSUES).map((issue) => issue.slice(0, MAX_ISSUE)),
  };
}

export function adoptTrace(scenario: Scenario, trace: Trace): Scenario {
  return {
    ...scenario,
    expectedOutput: trace.finalOutput,
    steps: trace.calls.map((call, index) => ({
      id: scenario.steps[index]?.id ?? newId(),
      tool: call.tool,
      path: call.arguments.path,
      query: call.arguments.query ?? '',
      status: call.status,
      output: call.output,
    })),
  };
}

export function diffLines(expected: string, actual: string): DiffLine[] {
  const left = normalizeText(expected).split('\n');
  const right = normalizeText(actual).split('\n');
  const table: number[][] = Array.from({ length: left.length + 1 }, () =>
    Array<number>(right.length + 1).fill(0),
  );
  for (let row = left.length - 1; row >= 0; row -= 1) {
    for (let column = right.length - 1; column >= 0; column -= 1) {
      table[row]![column] =
        left[row] === right[column]
          ? table[row + 1]![column + 1]! + 1
          : Math.max(table[row + 1]![column]!, table[row]![column + 1]!);
    }
  }
  const lines: DiffLine[] = [];
  let row = 0;
  let column = 0;
  while (row < left.length && column < right.length) {
    if (left[row] === right[column]) {
      lines.push({ kind: 'same', text: left[row]! });
      row += 1;
      column += 1;
    } else if (table[row + 1]![column]! >= table[row]![column + 1]!) {
      lines.push({ kind: 'removed', text: left[row]! });
      row += 1;
    } else {
      lines.push({ kind: 'added', text: right[column]! });
      column += 1;
    }
  }
  while (row < left.length) {
    lines.push({ kind: 'removed', text: left[row]! });
    row += 1;
  }
  while (column < right.length) {
    lines.push({ kind: 'added', text: right[column]! });
    column += 1;
  }
  return lines;
}

function isId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(value);
}

function filled(value: unknown, limit: number): value is string {
  return bounded(value, limit) && value.trim().length > 0;
}

function isTool(value: unknown): value is ToolName {
  return typeof value === 'string' && (tools as readonly string[]).includes(value);
}

function isStatus(value: unknown): value is ToolStatus {
  return typeof value === 'string' && (statuses as readonly string[]).includes(value);
}

function isExpectedStep(value: unknown): value is ExpectedStep {
  if (
    !record(value) ||
    !isId(value.id) ||
    !isTool(value.tool) ||
    !isStatus(value.status) ||
    !filled(value.path, MAX_PATH) ||
    !bounded(value.output, MAX_OUTPUT)
  ) {
    return false;
  }
  return value.tool === 'read_file' ? value.query === '' : filled(value.query, MAX_QUERY);
}

function isScenario(value: unknown): value is Scenario {
  if (
    !record(value) ||
    !isId(value.id) ||
    !filled(value.name, MAX_NAME) ||
    !filled(value.input, MAX_INPUT) ||
    !filled(value.expectedOutput, MAX_FINAL) ||
    !Array.isArray(value.steps) ||
    value.steps.length > MAX_STEPS ||
    !value.steps.every(isExpectedStep)
  ) {
    return false;
  }
  return new Set(value.steps.map((step: ExpectedStep) => step.id)).size === value.steps.length;
}

function isoTimestamp(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 40 &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() === value
  );
}

function isCount(value: unknown, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= max;
}

function isReport(value: unknown): value is RunReport {
  if (
    !record(value) ||
    !isId(value.id) ||
    !isoTimestamp(value.ranAt) ||
    !isId(value.scenarioId) ||
    !filled(value.scenarioName, MAX_NAME) ||
    !filled(value.traceName, MAX_NAME) ||
    (value.outcome !== 'passed' && value.outcome !== 'failed') ||
    !isCount(value.matchedSteps, MAX_TRACE_CALLS) ||
    !isCount(value.totalSteps, MAX_TRACE_CALLS) ||
    typeof value.finalOutputMatches !== 'boolean' ||
    !Array.isArray(value.issues) ||
    value.issues.length > MAX_REPORT_ISSUES ||
    !value.issues.every((issue) => bounded(issue, MAX_ISSUE) && issue.trim().length > 0)
  ) {
    return false;
  }
  if (value.matchedSteps > value.totalSteps) return false;
  const passed = value.matchedSteps === value.totalSteps && value.finalOutputMatches;
  return (value.outcome === 'passed') === passed;
}

function normalizeScenario(scenario: Scenario): Scenario {
  return {
    id: scenario.id,
    name: scenario.name,
    input: scenario.input,
    expectedOutput: scenario.expectedOutput,
    steps: scenario.steps.map(({ id, tool, path, query, status, output }) => ({
      id,
      tool,
      path,
      query,
      status,
      output,
    })),
  };
}

function normalizeReport(report: RunReport): RunReport {
  return {
    id: report.id,
    ranAt: report.ranAt,
    scenarioId: report.scenarioId,
    scenarioName: report.scenarioName,
    traceName: report.traceName,
    outcome: report.outcome,
    matchedSteps: report.matchedSteps,
    totalSteps: report.totalSteps,
    finalOutputMatches: report.finalOutputMatches,
    issues: report.issues,
  };
}

function decodeScenarios(value: unknown): Scenario[] | null {
  if (!Array.isArray(value) || value.length > MAX_SCENARIOS || !value.every(isScenario)) {
    return null;
  }
  const scenarios = value as Scenario[];
  if (new Set(scenarios.map((scenario) => scenario.id)).size !== scenarios.length) return null;
  return scenarios.map(normalizeScenario);
}

function decodeReports(value: unknown): RunReport[] | null {
  if (!Array.isArray(value) || value.length > MAX_HISTORY || !value.every(isReport)) {
    return null;
  }
  const reports = value as RunReport[];
  if (new Set(reports.map((report) => report.id)).size !== reports.length) return null;
  return reports.map(normalizeReport);
}

export function decodeTraining(data: Record<string, unknown>): TrainingState {
  if (!Object.keys(data).length) return { version: 1, scenarios: [], history: [] };
  const { version, scenarios, history } = data;
  if (version !== 1) throw new Error('无法读取此版本的训练场数据，请重新加载。');
  const decodedScenarios = decodeScenarios(scenarios);
  const decodedHistory = decodeReports(history);
  if (!decodedScenarios || !decodedHistory) {
    throw new Error('无法读取已保存的训练场数据，请检查场景或运行记录。');
  }
  return { version: 1, scenarios: decodedScenarios, history: decodedHistory };
}

export type ScenarioReview = { errors: Record<string, string>; valid: boolean };

export function reviewScenario(scenario: Scenario): ScenarioReview {
  const errors: Record<string, string> = {};
  if (!scenario.name.trim()) errors.name = '请填写场景名称。';
  else if (scenario.name.length > MAX_NAME) errors.name = `场景名称不能超过 ${MAX_NAME} 个字符。`;
  if (!scenario.input.trim()) errors.input = '请填写任务输入。';
  else if (scenario.input.length > MAX_INPUT)
    errors.input = `任务输入不能超过 ${MAX_INPUT} 个字符。`;
  if (!scenario.expectedOutput.trim()) errors.output = '请填写期望最终输出。';
  else if (scenario.expectedOutput.length > MAX_FINAL)
    errors.output = `期望最终输出不能超过 ${MAX_FINAL} 个字符。`;
  if (scenario.steps.length > MAX_STEPS) errors.steps = `最多保留 ${MAX_STEPS} 个期望步骤。`;
  if (new Set(scenario.steps.map((step) => step.id)).size !== scenario.steps.length) {
    errors.steps = '步骤标识重复，请删除后重新添加。';
  }
  for (const [index, step] of scenario.steps.entries()) {
    const prefix = `第 ${index + 1} 步`;
    if (!step.path.trim()) errors[step.id + ':path'] = `${prefix}需要参数 path。`;
    else if (step.path.length > MAX_PATH)
      errors[step.id + ':path'] = `${prefix}参数 path 不能超过 ${MAX_PATH} 个字符。`;
    if (step.tool === 'find_files') {
      if (!step.query.trim())
        errors[step.id + ':query'] = `${prefix}的 find_files 需要参数 query。`;
      else if (step.query.length > MAX_QUERY)
        errors[step.id + ':query'] = `${prefix}参数 query 不能超过 ${MAX_QUERY} 个字符。`;
    } else if (step.query) {
      errors[step.id + ':query'] = `${prefix}的 read_file 只接受 path 参数。`;
    }
    if (step.output.length > MAX_OUTPUT)
      errors[step.id + ':output'] = `${prefix}期望输出不能超过 ${MAX_OUTPUT} 个字符。`;
  }
  return { errors, valid: Object.keys(errors).length === 0 };
}

export type TrainingReview = {
  fieldErrors: Record<string, string>;
  issues: string[];
  valid: boolean;
};

export function reviewTraining(state: TrainingState): TrainingReview {
  const fieldErrors: Record<string, string> = {};
  const issues: string[] = [];
  if (state.scenarios.length > MAX_SCENARIOS) {
    issues.push(`最多保留 ${MAX_SCENARIOS} 个训练场景。`);
  }
  if (state.history.length > MAX_HISTORY) {
    issues.push(`最多保留 ${MAX_HISTORY} 条运行记录。`);
  }
  if (new Set(state.scenarios.map((scenario) => scenario.id)).size !== state.scenarios.length) {
    issues.push('场景标识重复，请重新载入页面后再编辑。');
  }
  for (const scenario of state.scenarios) {
    const review = reviewScenario(scenario);
    const label = scenario.name.trim() || '未命名场景';
    for (const [field, message] of Object.entries(review.errors)) {
      fieldErrors[scenario.id + ':' + field] = message;
      issues.push(`「${label}」${message}`);
    }
  }
  return { fieldErrors, issues, valid: issues.length === 0 };
}

function traceCallIssue(value: unknown, index: number): string | null {
  if (!record(value)) return `第 ${index + 1} 个调用必须是 JSON 对象。`;
  if (!isTool(value.tool)) {
    return `第 ${index + 1} 个调用只能使用 read_file 或 find_files。`;
  }
  if (!isStatus(value.status)) {
    return `第 ${index + 1} 个调用的 status 必须是 ok、not_found 或 error。`;
  }
  if (!record(value.arguments)) {
    return `第 ${index + 1} 个调用缺少 arguments 对象。`;
  }
  const args = value.arguments;
  if (!filled(args.path, MAX_PATH)) {
    return `第 ${index + 1} 个调用需要 1 至 ${MAX_PATH} 个字符的 arguments.path。`;
  }
  if (value.tool === 'find_files') {
    if (!filled(args.query, MAX_QUERY)) {
      return `第 ${index + 1} 个 find_files 调用需要 1 至 ${MAX_QUERY} 个字符的 arguments.query。`;
    }
  } else if (args.query !== undefined && args.query !== '') {
    return `第 ${index + 1} 个 read_file 调用只接受 path 参数。`;
  }
  if (!bounded(value.output, MAX_OUTPUT)) {
    return `第 ${index + 1} 个调用的 output 不能超过 ${MAX_OUTPUT} 个字符。`;
  }
  return null;
}

function normalizeTraceCall(value: unknown): TraceCall {
  const call = value as Record<string, unknown>;
  const args = call.arguments as Record<string, unknown>;
  const tool = call.tool as ToolName;
  return {
    tool,
    arguments:
      tool === 'find_files'
        ? { path: args.path as string, query: args.query as string }
        : { path: args.path as string },
    status: call.status as ToolStatus,
    output: call.output as string,
  };
}

export function decodeTrace(value: unknown): Trace {
  if (!record(value)) throw new Error('夹具必须是 JSON 对象。');
  const { version, name, calls, finalOutput } = value;
  if (version !== 1) throw new Error('夹具版本必须为 1。');
  if (!filled(name, MAX_NAME)) throw new Error(`夹具名称须为 1 至 ${MAX_NAME} 个字符。`);
  if (!Array.isArray(calls)) throw new Error('夹具 calls 必须是数组。');
  if (calls.length > MAX_TRACE_CALLS) {
    throw new Error(`夹具最多包含 ${MAX_TRACE_CALLS} 个工具调用。`);
  }
  for (const [index, call] of calls.entries()) {
    const issue = traceCallIssue(call, index);
    if (issue) throw new Error(issue);
  }
  if (!filled(finalOutput, MAX_FINAL)) {
    throw new Error(`夹具最终输出须为 1 至 ${MAX_FINAL} 个字符。`);
  }
  return {
    version: 1,
    name,
    calls: calls.map(normalizeTraceCall),
    finalOutput,
  };
}

export function parseTrace(text: string): TraceParse {
  if (text.length > MAX_TRACE_JSON) {
    return { ok: false, error: `夹具内容超过 ${MAX_TRACE_JSON} 个字符，请精简后再导入。` };
  }
  let value: unknown;
  try {
    value = JSON.parse(text.replace(new RegExp('^' + String.fromCharCode(0xfeff)), ''));
  } catch {
    return { ok: false, error: '夹具不是有效的 JSON，请检查括号、逗号和引号。' };
  }
  try {
    return { ok: true, trace: decodeTrace(value) };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : '无法校验夹具内容。',
    };
  }
}

export function traceJson(trace: Trace) {
  return JSON.stringify(trace, null, 2);
}

export function reviewFileName(report: RunReport) {
  const stamp = report.ranAt.slice(0, 16).replace(/[:T]/g, '-');
  const name = report.scenarioName.replace(/[<>:"/\\|?*\p{Cc}]/gu, '_').slice(0, 60) || '训练场景';
  return `训练复核-${name}-${stamp}.md`;
}

function markdownBlock(value: string) {
  return value || '（空）';
}

export function reviewMarkdown(report: RunReport, result?: ReplayResult) {
  const lines = [
    '# 数字员工训练场 · 回放复核',
    '',
    `- 场景：${report.scenarioName}`,
    `- 夹具：${report.traceName}`,
    `- 回放时间：${report.ranAt}`,
    `- 结果：${report.outcome === 'passed' ? '通过' : '未通过'}（${report.matchedSteps}/${
      report.totalSteps
    } 步一致）`,
    `- 最终输出：${report.finalOutputMatches ? '一致' : '不一致'}`,
    '- 回放方式：浏览器本地确定性夹具，未调用任何外部模型或网络服务。',
    '',
  ];

  if (result) {
    lines.push('## 逐步比对', '');
    for (const step of result.steps) {
      const position = step.index + 1;
      lines.push(
        `### 第 ${position} 步 · ${step.ok ? '一致' : '有差异'}`,
        '',
        `- 工具：期望 ${step.expected ? toolLabels[step.expected.tool] : '无'}；实际 ${
          step.actual ? toolLabels[step.actual.tool] : '无'
        }`,
      );
      if (step.expected && step.actual) {
        lines.push(
          `- 参数：期望 ${formatArguments(expectedArguments(step.expected))}；实际 ${formatArguments(
            step.actual.arguments,
          )}`,
          `- 状态：期望 ${statusLabels[step.expected.status]}；实际 ${
            statusLabels[step.actual.status]
          }`,
          '',
          '期望输出：',
          '~~~text',
          markdownBlock(step.expected.output),
          '~~~',
          '',
          '实际输出：',
          '~~~text',
          markdownBlock(step.actual.output),
          '~~~',
          '',
        );
      } else {
        lines.push(step.expected ? '- 夹具缺少此调用。' : '- 夹具多出此调用。', '');
      }
    }
    lines.push(
      '## 最终输出',
      '',
      `比对：${result.finalOutputMatches ? '一致' : '不一致'}`,
      '',
      '期望：',
      '~~~text',
      markdownBlock(result.expectedOutput),
      '~~~',
      '',
      '实际：',
      '~~~text',
      markdownBlock(result.actualOutput),
      '~~~',
      '',
    );
  } else {
    lines.push('## 差异', '');
    for (const issue of report.issues) lines.push(`- ${issue}`);
    if (!report.issues.length) lines.push('- 无差异。');
    lines.push('', '完整逐步差异请在回放后导出。', '');
  }

  lines.push(
    '## 保存与复核',
    '',
    '可在数字员工训练场中编辑期望后重新回放，并保存新的运行记录。',
    '',
  );
  return lines.join('\n');
}
