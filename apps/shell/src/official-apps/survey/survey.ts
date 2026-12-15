import { newId } from '../../shell/id';

export const SURVEY_VERSION = 1 as const;
export const MAX_QUESTIONS = 24;
export const MAX_OPTIONS = 10;
export const MAX_RESPONSES = 120;
export const MAX_TITLE = 120;
export const MAX_INTRO = 600;
export const MAX_QUESTION_TITLE = 200;
export const MAX_OPTION_LABEL = 80;
export const MAX_TEXT_ANSWER = 3000;
export const MAX_ID = 64;
export const RATING_MIN = 1;
export const RATING_MAX = 5;

export const questionTypes = ['text', 'single', 'multiple', 'rating'] as const;
export type QuestionType = (typeof questionTypes)[number];

export const questionTypeLabel: Record<QuestionType, string> = {
  text: '文本题',
  single: '单选题',
  multiple: '多选题',
  rating: '评分题',
};

export type SurveyOption = { id: string; label: string };

export type SurveyQuestion = {
  id: string;
  type: QuestionType;
  title: string;
  required: boolean;
  options: SurveyOption[];
};

export type TextAnswer = { kind: 'text'; value: string };
export type SingleAnswer = { kind: 'single'; optionId: string; label: string };
export type AnswerChoice = { optionId: string; label: string };
export type MultipleAnswer = { kind: 'multiple'; choices: AnswerChoice[] };
export type RatingAnswer = { kind: 'rating'; value: number };
export type SurveyAnswer = TextAnswer | SingleAnswer | MultipleAnswer | RatingAnswer;

export type SurveyResponse = {
  id: string;
  submittedAt: string;
  answers: Record<string, SurveyAnswer>;
};

export type Survey = {
  version: typeof SURVEY_VERSION;
  title: string;
  intro: string;
  questions: SurveyQuestion[];
  responses: SurveyResponse[];
  /** Marks content that started from the built-in sample so the UI can disclose it. */
  sample: boolean;
};

export function blankSurvey(): Survey {
  return {
    version: SURVEY_VERSION,
    title: '新建问卷',
    intro: '',
    questions: [],
    responses: [],
    sample: false,
  };
}

export function newOption(label = ''): SurveyOption {
  return { id: newId(), label };
}

export function newQuestion(type: QuestionType): SurveyQuestion {
  return {
    id: newId(),
    type,
    title: '',
    required: false,
    options:
      type === 'single' || type === 'multiple' ? [newOption('选项 1'), newOption('选项 2')] : [],
  };
}

const deviceOptions: SurveyOption[] = [
  { id: 'sample-device-laptop', label: '笔记本电脑' },
  { id: 'sample-device-desktop', label: '台式机' },
  { id: 'sample-device-tablet', label: '平板电脑' },
];

const topicOptions: SurveyOption[] = [
  { id: 'sample-topic-dashboard', label: '数据看板' },
  { id: 'sample-topic-automation', label: '流程自动化' },
  { id: 'sample-topic-knowledge', label: '知识库搭建' },
  { id: 'sample-topic-onsite', label: '现场答疑' },
];

export function sampleSurvey(): Survey {
  return {
    version: SURVEY_VERSION,
    title: '培训需求调研',
    intro: '用于收集培训主题与安排偏好。示例内容只保存在当前账号，可自由修改。',
    sample: true,
    questions: [
      {
        id: 'sample-question-need',
        type: 'text',
        title: '您最希望在培训中解决什么问题？',
        required: true,
        options: [],
      },
      {
        id: 'sample-question-device',
        type: 'single',
        title: '您通常使用哪种设备？',
        required: true,
        options: deviceOptions,
      },
      {
        id: 'sample-question-topics',
        type: 'multiple',
        title: '您希望安排哪些主题？',
        required: true,
        options: topicOptions,
      },
      {
        id: 'sample-question-rating',
        type: 'rating',
        title: '请为本次试听安排打分。',
        required: true,
        options: [],
      },
    ],
    responses: [
      {
        id: 'sample-response-1',
        submittedAt: '2026-11-26T02:20:00.000Z',
        answers: {
          'sample-question-need': { kind: 'text', value: '希望增加现场演练和案例讨论。' },
          'sample-question-device': {
            kind: 'single',
            optionId: 'sample-device-laptop',
            label: '笔记本电脑',
          },
          'sample-question-topics': {
            kind: 'multiple',
            choices: [
              { optionId: 'sample-topic-dashboard', label: '数据看板' },
              { optionId: 'sample-topic-automation', label: '流程自动化' },
            ],
          },
          'sample-question-rating': { kind: 'rating', value: 4 },
        },
      },
      {
        id: 'sample-response-2',
        submittedAt: '2026-11-27T07:05:00.000Z',
        answers: {
          'sample-question-need': { kind: 'text', value: '想了解数据看板如何接入现有表格。' },
          'sample-question-device': {
            kind: 'single',
            optionId: 'sample-device-desktop',
            label: '台式机',
          },
          'sample-question-topics': {
            kind: 'multiple',
            choices: [
              { optionId: 'sample-topic-knowledge', label: '知识库搭建' },
              { optionId: 'sample-topic-dashboard', label: '数据看板' },
            ],
          },
          'sample-question-rating': { kind: 'rating', value: 5 },
        },
      },
      {
        id: 'sample-response-3',
        submittedAt: '2026-11-28T09:40:00.000Z',
        answers: {
          'sample-question-need': { kind: 'text', value: '暂无，先听听大家的安排。' },
          'sample-question-device': {
            kind: 'single',
            optionId: 'sample-device-tablet',
            label: '平板电脑',
          },
          'sample-question-topics': {
            kind: 'multiple',
            choices: [{ optionId: 'sample-topic-automation', label: '流程自动化' }],
          },
          'sample-question-rating': { kind: 'rating', value: 3 },
        },
      },
    ],
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isText(value: unknown, max: number, optional = false): value is string {
  return typeof value === 'string' && value.length <= max && (optional || value.trim().length > 0);
}

function isId(value: unknown): value is string {
  return isText(value, MAX_ID);
}

function isInteger(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
}

function isQuestionType(value: unknown): value is QuestionType {
  return typeof value === 'string' && (questionTypes as readonly string[]).includes(value);
}

function isTimestamp(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 40 && !Number.isNaN(Date.parse(value));
}

function readOption(value: unknown): SurveyOption | null {
  if (!isRecord(value) || !isId(value.id) || !isText(value.label, MAX_OPTION_LABEL)) return null;
  return { id: value.id, label: value.label };
}

function readAnswer(question: SurveyQuestion, value: unknown): SurveyAnswer | null {
  if (!isRecord(value)) return null;
  switch (question.type) {
    case 'text':
      return value.kind === 'text' && isText(value.value, MAX_TEXT_ANSWER)
        ? { kind: 'text', value: value.value }
        : null;
    case 'single':
      return value.kind === 'single' &&
        isId(value.optionId) &&
        isText(value.label, MAX_OPTION_LABEL)
        ? { kind: 'single', optionId: value.optionId, label: value.label }
        : null;
    case 'multiple': {
      if (
        value.kind !== 'multiple' ||
        !Array.isArray(value.choices) ||
        value.choices.length < 1 ||
        value.choices.length > MAX_OPTIONS
      ) {
        return null;
      }
      const choices: AnswerChoice[] = [];
      const optionIds = new Set<string>();
      for (const raw of value.choices) {
        if (
          !isRecord(raw) ||
          !isId(raw.optionId) ||
          !isText(raw.label, MAX_OPTION_LABEL) ||
          optionIds.has(raw.optionId)
        ) {
          return null;
        }
        optionIds.add(raw.optionId);
        choices.push({ optionId: raw.optionId, label: raw.label });
      }
      return { kind: 'multiple', choices };
    }
    case 'rating':
      return value.kind === 'rating' && isInteger(value.value, RATING_MIN, RATING_MAX)
        ? { kind: 'rating', value: value.value }
        : null;
  }
}

/**
 * Validates a persisted survey payload. The builder runs its normalized draft
 * through this same decoder before every save.
 */
export function decodeSurvey(data: Record<string, unknown>): Survey {
  if (!Object.keys(data).length) return blankSurvey();
  const { version, title, intro, questions, responses, sample } = data;
  if (
    version !== SURVEY_VERSION ||
    !isText(title, MAX_TITLE) ||
    !isText(intro, MAX_INTRO, true) ||
    typeof sample !== 'boolean' ||
    !Array.isArray(questions) ||
    questions.length > MAX_QUESTIONS ||
    !Array.isArray(responses) ||
    responses.length > MAX_RESPONSES
  ) {
    throw new Error('无法读取此版本的问卷，请重新加载。');
  }

  const decodedQuestions: SurveyQuestion[] = [];
  const questionById = new Map<string, SurveyQuestion>();
  for (const raw of questions) {
    if (
      !isRecord(raw) ||
      !isId(raw.id) ||
      questionById.has(raw.id) ||
      !isQuestionType(raw.type) ||
      !isText(raw.title, MAX_QUESTION_TITLE) ||
      typeof raw.required !== 'boolean' ||
      !Array.isArray(raw.options) ||
      raw.options.length > MAX_OPTIONS
    ) {
      throw new Error('无法读取此版本的问卷，请重新加载。');
    }

    const options: SurveyOption[] = [];
    if (raw.type === 'text' || raw.type === 'rating') {
      if (raw.options.length !== 0) throw new Error('无法读取此版本的问卷，请重新加载。');
    } else {
      if (raw.options.length < 2) throw new Error('无法读取此版本的问卷，请重新加载。');
      const optionIds = new Set<string>();
      for (const rawOption of raw.options) {
        const option = readOption(rawOption);
        if (!option || optionIds.has(option.id)) {
          throw new Error('无法读取此版本的问卷，请重新加载。');
        }
        optionIds.add(option.id);
        options.push(option);
      }
    }

    const question: SurveyQuestion = {
      id: raw.id,
      type: raw.type,
      title: raw.title,
      required: raw.required,
      options,
    };
    decodedQuestions.push(question);
    questionById.set(question.id, question);
  }

  const decodedResponses: SurveyResponse[] = [];
  const responseIds = new Set<string>();
  for (const raw of responses) {
    if (
      !isRecord(raw) ||
      !isId(raw.id) ||
      responseIds.has(raw.id) ||
      !isTimestamp(raw.submittedAt) ||
      !isRecord(raw.answers)
    ) {
      throw new Error('无法读取此版本的问卷，请重新加载。');
    }
    responseIds.add(raw.id);
    const answers: Record<string, SurveyAnswer> = {};
    for (const [questionId, value] of Object.entries(raw.answers)) {
      const question = questionById.get(questionId);
      if (!question) throw new Error('无法读取此版本的问卷，请重新加载。');
      const answer = readAnswer(question, value);
      if (!answer) throw new Error('无法读取此版本的问卷，请重新加载。');
      answers[questionId] = answer;
    }
    decodedResponses.push({ id: raw.id, submittedAt: raw.submittedAt, answers });
  }

  return {
    version: SURVEY_VERSION,
    title,
    intro,
    questions: decodedQuestions,
    responses: decodedResponses,
    sample,
  };
}

/**
 * Normalizes the editor draft and reports anything that prevents a faithful
 * save. The normalized result is then decoded again before it is sent.
 */
export function reviewSurvey(draft: Survey): { survey: Survey; issues: string[] } {
  const issues: string[] = [];
  const title = draft.title.trim();
  if (!title) issues.push('请填写问卷标题。');
  if (draft.intro.length > MAX_INTRO) issues.push(`问卷说明不能超过 ${MAX_INTRO} 个字符。`);
  if (draft.questions.length > MAX_QUESTIONS) issues.push(`一份问卷最多 ${MAX_QUESTIONS} 道题。`);
  if (draft.responses.length > MAX_RESPONSES)
    issues.push(`一份问卷最多保存 ${MAX_RESPONSES} 份答卷。`);

  const questionIds = new Set<string>();
  const questions = draft.questions.map((question, index) => {
    const questionTitle = question.title.trim();
    if (!questionTitle) issues.push(`第 ${index + 1} 题缺少题干。`);
    if (questionIds.has(question.id)) issues.push(`第 ${index + 1} 题编号重复，请删除后重新添加。`);
    questionIds.add(question.id);

    let options = question.options;
    if (question.type === 'single' || question.type === 'multiple') {
      if (options.length < 2) issues.push(`第 ${index + 1} 题至少需要两个选项。`);
      const labels = new Set<string>();
      options = options.map((option, optionIndex) => {
        const label = option.label.trim();
        if (!label) issues.push(`第 ${index + 1} 题第 ${optionIndex + 1} 个选项缺少名称。`);
        if (label && labels.has(label)) {
          issues.push(`第 ${index + 1} 题存在重名选项「${label}」，请区分名称。`);
        }
        labels.add(label);
        return { ...option, label };
      });
    } else {
      options = [];
    }

    return { ...question, title: questionTitle, options };
  });

  return {
    survey: {
      version: SURVEY_VERSION,
      title,
      intro: draft.intro.trim(),
      questions,
      responses: draft.responses,
      sample: draft.sample,
    },
    issues,
  };
}

export type DistributionRow = {
  optionId: string;
  label: string;
  count: number;
  removed: boolean;
};

export type ChoiceDistribution = { rows: DistributionRow[]; answered: number };

function addChoice(rows: Map<string, DistributionRow>, optionId: string, label: string): void {
  const existing = rows.get(optionId);
  if (existing) {
    existing.count += 1;
    return;
  }
  rows.set(optionId, { optionId, label, count: 1, removed: true });
}

export function choiceDistribution(
  question: SurveyQuestion,
  responses: SurveyResponse[],
): ChoiceDistribution {
  const rows = new Map<string, DistributionRow>();
  for (const option of question.options) {
    rows.set(option.id, { optionId: option.id, label: option.label, count: 0, removed: false });
  }

  let answered = 0;
  for (const response of responses) {
    const answer = response.answers[question.id];
    if (answer?.kind === 'single' && question.type === 'single') {
      answered += 1;
      addChoice(rows, answer.optionId, answer.label);
    } else if (answer?.kind === 'multiple' && question.type === 'multiple') {
      answered += 1;
      for (const choice of answer.choices) addChoice(rows, choice.optionId, choice.label);
    }
  }

  return { rows: [...rows.values()], answered };
}

export type RatingSummary = {
  counts: Array<{ value: number; count: number }>;
  answered: number;
  average: number | null;
};

export function ratingSummary(
  question: SurveyQuestion,
  responses: SurveyResponse[],
): RatingSummary {
  const counts = Array.from({ length: RATING_MAX - RATING_MIN + 1 }, (_, index) => ({
    value: index + RATING_MIN,
    count: 0,
  }));
  let answered = 0;
  let total = 0;
  for (const response of responses) {
    const answer = response.answers[question.id];
    if (answer?.kind !== 'rating') continue;
    const row = counts[answer.value - RATING_MIN];
    if (!row) continue;
    row.count += 1;
    answered += 1;
    total += answer.value;
  }
  return { counts, answered, average: answered ? total / answered : null };
}

export type TextAnswerRow = { index: number; text: string };

export function textAnswers(
  question: SurveyQuestion,
  responses: SurveyResponse[],
): TextAnswerRow[] {
  const answers: TextAnswerRow[] = [];
  responses.forEach((response, index) => {
    const answer = response.answers[question.id];
    if (answer?.kind === 'text') answers.push({ index: index + 1, text: answer.value });
  });
  return answers;
}

function currentOptionLabel(question: SurveyQuestion, optionId: string): string | undefined {
  return question.options.find((option) => option.id === optionId)?.label;
}

export function answerText(question: SurveyQuestion, answer: SurveyAnswer | undefined): string {
  if (!answer) return '';
  switch (answer.kind) {
    case 'text':
      return answer.value;
    case 'single':
      return currentOptionLabel(question, answer.optionId) ?? answer.label;
    case 'multiple':
      return answer.choices
        .map((choice) => currentOptionLabel(question, choice.optionId) ?? choice.label)
        .join('；');
    case 'rating':
      return String(answer.value);
  }
}

function csvCell(value: string): string {
  const normalized = value.replace(/\r\n?/g, '\n');
  const guarded = /^[\s]*[=+\-@]/.test(normalized) ? `'${normalized}` : normalized;
  return '"' + guarded.replace(/"/g, '""') + '"';
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

export function formatMoment(timestamp: string): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return timestamp;
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

export function surveyFileName(title: string): string {
  const safe = title
    .trim()
    .replace(/[<>:"/\\|?*\p{Cc}]/gu, '_')
    .replace(/[. ]+$/g, '')
    .slice(0, 100);
  return `问卷-${safe || '未命名问卷'}.csv`;
}

/**
 * Produces a UTF-8 CSV. Every cell is quoted, embedded quotes are doubled and
 * values that a spreadsheet could evaluate as a formula are prefixed with an
 * apostrophe.
 */
export function surveyCsv(survey: Survey): string {
  const header = [
    '答卷编号',
    '提交时间',
    ...survey.questions.map((question, index) => question.title.trim() || `第 ${index + 1} 题`),
  ];
  const rows = survey.responses.map((response, index) => [
    String(index + 1),
    formatMoment(response.submittedAt),
    ...survey.questions.map((question) => answerText(question, response.answers[question.id])),
  ]);
  return '﻿' + [header, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
