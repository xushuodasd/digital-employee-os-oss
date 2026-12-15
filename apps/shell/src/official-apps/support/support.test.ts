import { describe, expect, it } from 'vitest';
import {
  createSampleSupport,
  decodeSupport,
  matchPolicy,
  policyQuery,
  validateSupportForSave,
} from './support';

describe('客服政策匹配', () => {
  it('matches an exact policy topic and cites the source line', () => {
    const support = createSampleSupport();
    const ticket = support.tickets.find(({ id }) => id === 'ticket-2048')!;
    const match = matchPolicy(policyQuery(ticket), support.knowledge);
    expect(match.status).toBe('matched');
    if (match.status !== 'matched') return;
    expect(match.topic).toBe('退货时效');
    expect(match.citations[0]).toMatchObject({
      title: '示例 · 退换与售后',
      line: 1,
      kind: 'rule',
      text: '签收后 7 天内可申请无理由退货。',
    });
    expect(match.citations.some(({ kind }) => kind === 'condition')).toBe(true);
  });

  it('returns no match for unrelated text', () => {
    const support = createSampleSupport();
    expect(
      matchPolicy({ subject: '想了解新品颜色', detail: '请问有哪些颜色可选？' }, support.knowledge),
    ).toEqual({ status: 'none' });
  });

  it('rejects a persisted ticket with an unknown status', () => {
    const support = createSampleSupport();
    const ticket = support.tickets[0]!;
    const malformed = {
      ...support,
      tickets: [{ ...ticket, status: 'waiting' }],
    };
    expect(() => decodeSupport(malformed as unknown as Record<string, unknown>)).toThrow(
      '无法读取已保存的客服工作区',
    );
  });

  it('round-trips the sample workspace through the save validator', () => {
    const normalized = validateSupportForSave(createSampleSupport());
    expect(normalized.tickets).toHaveLength(3);
    expect(normalized.knowledge).toHaveLength(2);
    expect(normalized.orders).toHaveLength(3);
  });
});
