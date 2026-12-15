import { csvText, readCsv, requiredColumns } from '../official-apps/tabular-import/csv';

export const notices = [
  [
    '北风工坊',
    '12 月 10 日，主办方。12 月 18 日 19:00 线上，免费，面向全日制在校生，含专科。12 月 17 日 18:00 截止。',
  ],
  [
    '云杉共学',
    '12 月 11 日，主办方。12 月 20 日 14:00 线上，免费，限全日制本科生和研究生。12 月 18 日 18:00 截止。',
  ],
  [
    '星桥实验课',
    '12 月 12 日，主办方。12 月 19 日 15:00 线上，面向所有在校生，含专科。12 月 18 日 12:00 截止。费用另行通知。',
  ],
  [
    '白桦代码夜',
    '12 月 13 日，主办方。12 月 22 日 19:30 线上，免费，面向在校生，含专科。12 月 16 日 21:00 截止。',
  ],
  [
    '北风工坊 · 主办方更正',
    '12 月 15 日。12 月 18 日场次调整为仅现场参加，取消线上入口，其他不变。',
  ],
  ['北风工坊 · 同学转载', '12 月 16 日 17:00，转载了 12 月 10 日的原文，仍写线上参加。'],
] as const;

export function briefExample(updated: boolean) {
  const sources = notices.slice(0, updated ? 6 : 4);
  const prompt = [
    '现在是 2026 年 12 月 16 日 20:00，均为北京时间。我在呼和浩特读全日制专科，只能线上参加免费活动。请按主办方最新通知筛选 12 月 17 至 23 日举行、现在还可报名的 AI 实践活动，转载不能覆盖更正。',
    '只根据以下虚构材料。群消息草稿只列明确合格的项目、活动和截止时间及编号。另列待核实和排除原因及编号。不编造链接、不联网、不外发。',
    ...sources.map(([name, body], i) => '[0' + (i + 1) + '] ' + name + '。' + body),
  ].join('\n');
  const eligible = [
    { name: '白桦代码夜', time: '12 月 22 日 19:30', deadline: '12 月 16 日 21:00', ref: '[04]' },
  ];
  if (!updated)
    eligible.push({
      name: '北风工坊',
      time: '12 月 18 日 19:00',
      deadline: '12 月 17 日 18:00',
      ref: '[01]',
    });
  const draft = [
    'AI 实践活动｜截至 2026 年 12 月 16 日 20:00（北京时间）',
    '以下活动免费、线上举行，全日制专科在校生可报名。',
    ...eligible.map(
      (item) => item.name + ' · ' + item.time + '，报名截止 ' + item.deadline + ' ' + item.ref,
    ),
  ].join('\n');
  return { sources, prompt, eligible, draft };
}

export const sampleRows = [
  ['活动', '报名人数', '到场人数'],
  ['白桦代码夜', 120, 96],
  ['北风工坊', 80, 52],
  ['云杉共学', 64, 56],
  ['星桥实验课', 56, 36],
] as const;

export const sampleCsv = csvText(sampleRows);
export const analysisPrompt =
  '只根据以下虚构的往期活动 CSV，统计总报名人次、到场人次、整体到场率，比较各活动的到场率并解释分母。分别找出到场率最低和未到场人次最多的场次，列出核对建议，不推断缺席原因。不要联网或外发。\n' +
  sampleCsv.trim();
export const appPrompt =
  '请制作一个「活动报名册」，能新建、修改和删除报名记录，姓名和活动必填，用复选框标记是否已签到。';

function count(raw: string, line: number) {
  const text = raw.trim();
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(Number(text)))
    throw new Error('第 ' + line + ' 行人数应为非负整数。');
  return Number(text);
}
export function rate(present: number, enrolled: number) {
  return enrolled ? ((100 * present) / enrolled).toFixed(1) + '%' : '未报名';
}

export function analyze(text: string) {
  const table = readCsv(text);
  const [title, signups, attendance] = requiredColumns(table, [...sampleRows[0]]);
  if (title === undefined || signups === undefined || attendance === undefined)
    throw new Error('缺少活动或人数列。');
  const seen = new Set<string>();
  let total = 0;
  let arrived = 0;
  const rows = table.rows
    .map(({ cells, line }) => {
      const name = cells[title]?.replace(/[\r\n\t\u2028\u2029]+/g, ' ').trim();
      if (!name) throw new Error('第 ' + line + ' 行缺少活动名称。');
      if (seen.has(name)) throw new Error('第 ' + line + ' 行活动重复，请先合并同一活动。');
      seen.add(name);
      const enrolled = count(cells[signups] ?? '', line);
      const present = count(cells[attendance] ?? '', line);
      if (present > enrolled) throw new Error('第 ' + line + ' 行到场人数超过报名人数。');
      total += enrolled;
      arrived += present;
      if (!Number.isSafeInteger(total)) throw new Error('报名总人数过大，请拆分数据。');
      return {
        name,
        enrolled,
        present,
        missed: enrolled - present,
        ratio: enrolled ? present / enrolled : -1,
      };
    })
    .sort((a, b) => b.ratio - a.ratio);
  const best = rows[0];
  if (!best) throw new Error('至少需要一行活动数据。');
  const ties = rows.filter((r) => r.ratio === best.ratio).length;
  const top = ties > 1 ? best.name + '等 ' + ties + ' 场并列第一' : best.name + '到场率最高';
  const insight = total
    ? top +
      '（' +
      rate(best.present, best.enrolled) +
      '）。共 ' +
      (total - arrived) +
      ' 人次报名后未到场。'
    : '所有活动均无报名，无法计算到场率。';
  // A zero denominator must never win a rate comparison.
  const eligible = rows.filter((row) => row.enrolled > 0);
  const lowest = eligible.at(-1);
  const missed = total - arrived;
  const largestGap = Math.max(...rows.map((row) => row.missed));
  const signals: { label: string; value: string; activity: string; count: number }[] = [];
  if (lowest && missed > 0) {
    const low = eligible.filter((row) => row.ratio === lowest.ratio);
    const high = rows.filter((row) => row.missed === largestGap);
    signals.push(
      {
        label: '到场率最低',
        value: rate(lowest.present, lowest.enrolled),
        activity: low[0]!.name,
        count: low.length,
      },
      {
        label: '未到场最多',
        value: largestGap + ' 人次',
        activity: high[0]!.name,
        count: high.length,
      },
    );
  }
  const target = signals[1];
  const priority =
    target?.count === 1 && target.activity.length <= 8
      ? '「' + target.activity + '」'
      : '未到场人次最多的活动';
  const suggestions = !total
    ? ['核对报名统计范围，再计算到场率。']
    : !missed
      ? ['保留本次签到流程，继续核对下一场活动的到场记录。']
      : ['先核对' + priority + '是否漏记签到，', '再评估是否需要开场前提醒。'];
  // Re-importing the supplied example should keep the sample disclosure in a shared report.
  const sample =
    rows.length === sampleRows.length - 1 &&
    rows.every((row) =>
      sampleRows.some(
        ([event, registrations, present]) =>
          event === row.name && registrations === row.enrolled && present === row.present,
      ),
    );
  return { rows, total, arrived, missed, insight, signals, suggestions, sample };
}

export type AnalysisReport = ReturnType<typeof analyze>;

export function comparisonLabel(signal: AnalysisReport['signals'][number]) {
  return signal.label + (signal.count > 1 ? ' · ' + signal.count + ' 场并列' : '');
}

export function summary(data: AnalysisReport) {
  return [
    '活动到场复盘' + (data.sample ? '（示例数据）' : ''),
    `${data.rows.length} 场活动共报名 ${data.total} 人次，到场 ${data.arrived} 人次，未到场 ${data.missed} 人次。`,
    data.total
      ? '整体到场率 ' + rate(data.arrived, data.total) + '（总到场 ÷ 总报名）。'
      : data.insight,
    ...data.signals.map(
      (signal) =>
        `${comparisonLabel(signal)}｜${signal.activity}${signal.count > 1 ? '等' : ''} · ${signal.value}`,
    ),
    '建议' + data.suggestions.join(''),
  ].join('\n');
}
