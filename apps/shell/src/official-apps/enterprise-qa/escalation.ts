export type HandoffReason = 'review' | 'unanswered';

export const handoffReasonText: Record<HandoffReason, string> = {
  review: '现有制度存在多个版本或适用范围，自动答复无法确认。',
  unanswered: '现有制度中没有找到直接依据。',
};

/**
 * Deliberately composes from the question and answer status only. The question
 * is sent as provided, so it may contain personal information the user typed;
 * callers must show a preview for review before sending. Saved source titles,
 * source bodies and citation lines never enter the message.
 */
export function composeHandoff(question: string, reason: HandoffReason) {
  return [
    '【知识问答转人工】',
    `问题：${question.trim()}`,
    `原因：${handoffReasonText[reason]}`,
    '请协助确认办理依据。本消息仅含问题与转人工原因，不含制度原文或文件正文。',
  ].join('\n');
}
