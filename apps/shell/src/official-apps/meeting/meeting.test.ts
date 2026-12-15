import { describe, expect, it } from 'vitest';
import {
  MAX_TRANSCRIPT_CHARS,
  decodeMeeting,
  emptyMeeting,
  meetingDateLabel,
  parseTranscript,
  reviewMeeting,
  sampleTranscript,
  suggestNote,
  transcriptIssue,
  type MeetingNote,
} from './meeting';
import { meetingDocument, meetingFileName } from './meetingDocument';

function record(note: MeetingNote) {
  return note as unknown as Record<string, unknown>;
}

function noteFromSample(): MeetingNote {
  const suggestion = suggestNote(sampleTranscript);
  return {
    version: 1,
    title: '十二月版本上线会',
    date: '2026-12-02',
    transcript: sampleTranscript,
    topics: suggestion.topics,
    decisions: suggestion.decisions,
    actions: suggestion.actions,
  };
}

describe('parseTranscript', () => {
  it('reads timestamps, speakers and plain lines while preserving original line numbers', () => {
    const lines = parseTranscript(
      [
        '[00:01:05] 林岚：今天过一下上线准备。',
        '00:02:10 周启: 移动端先开放试点。',
        '（00:03:00）陈禾：客服材料还没定。',
        '',
        '决定：12月10日灰度上线。',
      ].join('\n'),
    );

    expect(lines).toEqual([
      {
        line: 1,
        time: '00:01:05',
        speaker: '林岚',
        text: '今天过一下上线准备。',
      },
      {
        line: 2,
        time: '00:02:10',
        speaker: '周启',
        text: '移动端先开放试点。',
      },
      {
        line: 3,
        time: '00:03:00',
        speaker: '陈禾',
        text: '客服材料还没定。',
      },
      {
        line: 5,
        time: '',
        speaker: '',
        text: '决定：12月10日灰度上线。',
      },
    ]);
  });

  it('attaches an SRT-style timestamp line to the following text line', () => {
    const lines = parseTranscript('00:00:02 --> 00:00:05\n周启：先确认试点名单。');
    expect(lines).toEqual([
      {
        line: 2,
        time: '00:00:02',
        speaker: '周启',
        text: '先确认试点名单。',
      },
    ]);
  });
});

describe('suggestNote', () => {
  const result = suggestNote(sampleTranscript);

  it('finds topics, decisions and actions with their source lines', () => {
    expect(result.truncated).toBe(false);
    expect(result.topics.map((item) => [item.title, item.line])).toEqual([
      ['上线范围与时间', 2],
      ['风险与回退', 8],
    ]);
    expect(result.decisions.map((item) => [item.text, item.line])).toEqual([
      ['移动端先开放给试点客户，桌面端放到下一批', 3],
      ['12月10日上午十点开始灰度，先覆盖两个试点客户', 4],
      ['12月9日仍未通过回归测试，就顺延到12月12日', 10],
    ]);
    expect(result.actions.map((item) => [item.title, item.owner, item.due, item.line])).toEqual([
      ['完成客服培训材料', '陈禾', '12月8日', 6],
      ['灰度名单和回滚预案，12月9日前提交', '周启', '12月9日', 7],
      ['在12月10日跟进试点客户的反馈', '周启', '12月10日', 11],
    ]);
  });

  it('ignores questions and already completed work', () => {
    const suggestion = suggestNote(
      [
        '周启：如果回归测试不通过，是否顺延？',
        '陈禾：上周已完成培训材料。',
        '林岚：好，散会。',
      ].join('\n'),
    );
    expect(suggestion.decisions).toEqual([]);
    expect(suggestion.actions).toEqual([]);
  });

  it('keeps a clear, local description of a transcript with no markers', () => {
    const suggestion = suggestNote('普通讨论记录，没有可识别的条目。');
    expect(suggestion.topics).toEqual([]);
    expect(suggestion.decisions).toEqual([]);
    expect(suggestion.actions).toEqual([]);
    expect(suggestion.truncated).toBe(false);
  });
});

describe('transcript validation', () => {
  it('reports empty and oversized transcripts', () => {
    expect(transcriptIssue('   ')).toBe('请粘贴或导入会议文字稿。');
    expect(transcriptIssue('a'.repeat(MAX_TRANSCRIPT_CHARS + 1))).toBe(
      `文字稿不能超过 ${MAX_TRANSCRIPT_CHARS} 字。`,
    );
  });
});

describe('decodeMeeting', () => {
  it('round-trips a reviewed note and an empty state', () => {
    const note = noteFromSample();
    expect(decodeMeeting(record(note))).toEqual(note);
    expect(decodeMeeting({})).toEqual(emptyMeeting());
  });

  it('rejects unknown versions, duplicate ids and stale source lines', () => {
    const note = noteFromSample();
    expect(() => decodeMeeting({ ...record(note), version: 2 })).toThrow(
      '无法读取已保存的会议纪要',
    );
    expect(() =>
      decodeMeeting({
        ...record(note),
        decisions: [note.decisions[0]!, { ...note.decisions[1]!, id: note.decisions[0]!.id }],
      }),
    ).toThrow('无法读取已保存的会议纪要');
    expect(() =>
      decodeMeeting({
        ...record(note),
        topics: [{ ...note.topics[0]!, line: 999 }],
      }),
    ).toThrow('无法读取已保存的会议纪要');
  });
});

describe('reviewMeeting', () => {
  it('requires a title but accepts a working draft with a transcript and no items', () => {
    const note = noteFromSample();
    const withoutItems: MeetingNote = {
      ...note,
      topics: [],
      decisions: [],
      actions: [],
    };
    expect(reviewMeeting(withoutItems).valid).toBe(true);

    const untitled = reviewMeeting(emptyMeeting());
    expect(untitled.valid).toBe(false);
    expect(untitled.errors.title).toBe('请输入会议标题。');
    expect(untitled.errors.note).toContain('请导入文字稿');
  });

  it('accepts manual items without a transcript and rejects blank action fields', () => {
    const manual: MeetingNote = {
      version: 1,
      title: '手动纪要',
      date: '',
      transcript: '',
      topics: [{ id: 'topic-manual', title: '手动议题', line: 0 }],
      decisions: [],
      actions: [],
    };
    expect(reviewMeeting(manual).valid).toBe(true);

    const blankAction = reviewMeeting({
      ...noteFromSample(),
      actions: [{ id: 'action-blank', title: '  ', owner: '', due: '', line: 0 }],
    });
    expect(blankAction.valid).toBe(false);
    expect(blankAction.errors['action:action-blank:title']).toBe('请填写行动项内容。');
  });

  it('keeps the reviewed transcript and trimmed fields in the note it validates', () => {
    const result = reviewMeeting({
      ...noteFromSample(),
      title: '  上线会  ',
      topics: [{ id: 'topic-one', title: '  范围  ', line: 2 }],
      decisions: [],
      actions: [],
    });
    expect(result.valid).toBe(true);
    expect(result.note.title).toBe('上线会');
    expect(result.note.topics[0]?.title).toBe('范围');
  });
});

describe('meetingDocument', () => {
  it('exports a self-contained note with escaped content and source citations', () => {
    const note: MeetingNote = {
      version: 1,
      title: '上线 <确认>',
      date: '2026-12-02',
      transcript: sampleTranscript,
      topics: [{ id: 'topic-one', title: '范围 <与时间>', line: 2 }],
      decisions: [{ id: 'decision-one', text: '12月10日灰度 <先试点>', line: 4 }],
      actions: [
        {
          id: 'action-one',
          title: '完成客服培训材料',
          owner: '陈禾',
          due: '12月8日',
          line: 6,
        },
      ],
    };

    const html = meetingDocument(note, parseTranscript(note.transcript));
    expect(html).toContain('上线 &lt;确认&gt;');
    expect(html).toContain('范围 &lt;与时间&gt;');
    expect(html).toContain('12月10日灰度 &lt;先试点&gt;');
    expect(html).toContain('第 4 行');
    expect(html).toContain('第 6 行');
    expect(html).not.toContain('<script>');
    expect(html).toContain('2026年12月2日');
    expect(meetingDateLabel('2026-12-02')).toBe('2026年12月2日');
    expect(meetingFileName('上线/确认')).toBe('会议纪要-上线_确认.html');
  });
});
