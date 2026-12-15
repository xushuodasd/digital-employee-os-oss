import { describe, expect, it } from 'vitest';
import {
  adoptTrace,
  builtInTraces,
  createReport,
  decodeTraining,
  diffLines,
  newStep,
  parseTrace,
  replay,
  reviewFileName,
  reviewMarkdown,
  sampleScenario,
  traceJson,
  type TrainingState,
} from './training';

describe('数字员工训练场回放', () => {
  it('matches the sample scenario step by step against the deterministic local fixture', () => {
    const scenario = sampleScenario();
    const result = replay(scenario, builtInTraces[0]!);

    expect(result.outcome).toBe('passed');
    expect(result.matchedSteps).toBe(2);
    expect(result.totalSteps).toBe(2);
    expect(result.finalOutputMatches).toBe(true);
    expect(result.issues).toEqual([]);

    const report = createReport(scenario, builtInTraces[0]!, result);
    expect(report).toMatchObject({
      scenarioName: '示例 · 报销制度检索',
      traceName: '本地夹具 · 报销制度检索',
      outcome: 'passed',
      matchedSteps: 2,
      totalSteps: 2,
      finalOutputMatches: true,
      issues: [],
    });
    expect(reviewFileName(report)).toMatch(/^训练复核-示例 · 报销制度检索-.*\.md$/);

    const markdown = reviewMarkdown(report, result);
    expect(markdown).toContain('回放方式：浏览器本地确定性夹具，未调用任何外部模型或网络服务。');
    expect(markdown).toContain('### 第 1 步 · 一致');
    expect(markdown).toContain('### 第 2 步 · 一致');
    expect(markdown).toContain('比对：一致');
    expect(markdown).toContain('差旅报销需在结束后 10 个工作日内');
  });

  it('reports argument, status, output and final-output drift in the renamed-directory fixture', () => {
    const result = replay(sampleScenario(), builtInTraces[1]!);

    expect(result.outcome).toBe('failed');
    expect(result.matchedSteps).toBe(0);
    expect(result.totalSteps).toBe(2);
    expect(result.finalOutputMatches).toBe(false);
    expect(result.steps[0]).toMatchObject({
      toolMatches: true,
      statusMatches: false,
      outputMatches: false,
      ok: false,
      argumentDiffs: [{ field: 'path', expected: 'docs', actual: 'archive' }],
    });
    expect(result.steps[1]).toMatchObject({
      toolMatches: true,
      statusMatches: false,
      outputMatches: false,
      ok: false,
      argumentDiffs: [],
    });
    expect(result.issues).toEqual(
      expect.arrayContaining([
        expect.stringContaining('第 1 步：参数 path 期望「docs」，实际「archive」'),
        expect.stringContaining('第 1 步：状态期望「成功」，实际「未找到」'),
        expect.stringContaining('第 1 步：输出与期望不一致'),
        expect.stringContaining('最终输出与期望不一致'),
      ]),
    );

    expect(diffLines('第一行\n第二行', '第一行\n改后行')).toEqual([
      { kind: 'same', text: '第一行' },
      { kind: 'removed', text: '第二行' },
      { kind: 'added', text: '改后行' },
    ]);
  });

  it('adopts the actual fixture as the new expectation and passes on replay', () => {
    const adopted = adoptTrace(sampleScenario(), builtInTraces[1]!);
    expect(adopted.expectedOutput).toBe(builtInTraces[1]!.finalOutput);
    expect(adopted.steps.map((step) => step.path)).toEqual(['archive', 'docs/reimbursement.md']);

    const result = replay(adopted, builtInTraces[1]!);
    expect(result.outcome).toBe('passed');
    expect(result.matchedSteps).toBe(2);
  });

  it('imports only synthetic read/find fixtures and preserves clear validation feedback', () => {
    const valid = parseTrace(traceJson(builtInTraces[1]!));
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.trace.name).toBe('本地夹具 · 目录改名后');
      expect(valid.trace.calls).toHaveLength(2);
    }

    const externalTool = parseTrace(
      JSON.stringify({
        version: 1,
        name: '外部检索',
        calls: [
          {
            tool: 'web_search',
            arguments: { query: '制度' },
            status: 'ok',
            output: '外部结果',
          },
        ],
        finalOutput: '完成',
      }),
    );
    expect(externalTool.ok).toBe(false);
    if (!externalTool.ok) {
      expect(externalTool.error).toContain('只能使用 read_file 或 find_files');
    }

    const readWithQuery = parseTrace(
      JSON.stringify({
        version: 1,
        name: '多余参数',
        calls: [
          {
            tool: 'read_file',
            arguments: { path: 'docs/a.md', query: '不应出现' },
            status: 'ok',
            output: '',
          },
        ],
        finalOutput: '完成',
      }),
    );
    expect(readWithQuery.ok).toBe(false);
    if (!readWithQuery.ok) expect(readWithQuery.error).toContain('只接受 path 参数');

    const brokenJson = parseTrace('{ not json');
    expect(brokenJson.ok).toBe(false);
    if (!brokenJson.ok) expect(brokenJson.error).toContain('不是有效的 JSON');
  });

  it('validates the full persisted payload and rejects unknown versions or inconsistent reports', () => {
    const scenario = sampleScenario();
    const result = replay(scenario, builtInTraces[0]!);
    const report = createReport(scenario, builtInTraces[0]!, result);
    const state: TrainingState = { version: 1, scenarios: [scenario], history: [report] };

    expect(decodeTraining({})).toEqual({ version: 1, scenarios: [], history: [] });
    const decoded = decodeTraining(JSON.parse(JSON.stringify(state)));
    expect(decoded.version).toBe(1);
    expect(decoded.scenarios[0]?.name).toBe('示例 · 报销制度检索');
    expect(decoded.scenarios[0]?.steps[0]?.tool).toBe('find_files');
    expect(decoded.history[0]).toMatchObject({
      outcome: 'passed',
      matchedSteps: 2,
      totalSteps: 2,
    });

    expect(() => decodeTraining({ version: 2, scenarios: [], history: [] })).toThrow('版本');
    expect(() =>
      decodeTraining({
        version: 1,
        scenarios: [
          {
            ...scenario,
            steps: [...scenario.steps, ...Array.from({ length: 8 }, () => newStep())],
          },
        ],
        history: [],
      }),
    ).toThrow('无法读取');
    expect(() =>
      decodeTraining({
        version: 1,
        scenarios: [scenario],
        history: [{ ...report, outcome: 'passed', matchedSteps: 1 }],
      }),
    ).toThrow('无法读取');
  });
});
