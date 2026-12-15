import type { Table, TableField, TableRow } from './table';

const MAX_REFERENCE_NAME = 40;
const MAX_NUMBER_LENGTH = 24;
const NUMBER_PATTERN = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;

export type FormulaCellResult = { ok: true; value: number } | { ok: false; message: string };

export type TableEvaluation = {
  /** Formula field ID -> row ID -> its derived value or error. */
  formulas: Record<string, Record<string, FormulaCellResult>>;
  /** `${rowId}:${fieldId}` -> validation message for a non-numeric number cell. */
  invalidNumbers: Record<string, string>;
  /** Formula field ID -> formula-definition error that does not depend on a row. */
  structural: Record<string, string>;
};

export type FormulaNode =
  | { kind: 'number'; value: number }
  | { kind: 'reference'; name: string }
  | { kind: 'unary'; operator: '+' | '-'; operand: FormulaNode }
  | {
      kind: 'binary';
      operator: '+' | '-' | '*' | '/';
      left: FormulaNode;
      right: FormulaNode;
    };

export type ParsedFormula = { ok: true; node: FormulaNode } | { ok: false; message: string };

class FormulaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FormulaError';
  }
}

type Token =
  | { kind: 'number'; value: number }
  | { kind: 'reference'; name: string }
  | { kind: 'operator'; value: '+' | '-' | '*' | '/' }
  | { kind: 'open' }
  | { kind: 'close' }
  | { kind: 'eof' };

/**
 * A deliberately small arithmetic grammar: numbers, `{field}` references,
 * unary signs, the four arithmetic operators and parentheses. Anything else
 * (functions, comparison, cell ranges, property names) is rejected before
 * evaluation, so expressions are never passed to `eval` or `Function`.
 */
function tokenize(expression: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;

  while (index < expression.length) {
    const character = expression.charAt(index);
    if (/\s/.test(character)) {
      index += 1;
      continue;
    }

    if (character === '{') {
      const end = expression.indexOf('}', index + 1);
      if (end < 0) throw new FormulaError('字段引用缺少右花括号「}」。');
      const name = expression.slice(index + 1, end).trim();
      if (!name) throw new FormulaError('字段引用不能为空。');
      if (name.length > MAX_REFERENCE_NAME) throw new FormulaError('字段名称过长。');
      tokens.push({ kind: 'reference', name });
      index = end + 1;
      continue;
    }
    if (character === '}') throw new FormulaError('公式存在多余的右花括号「}」。');
    if (character === '(') {
      tokens.push({ kind: 'open' });
      index += 1;
      continue;
    }
    if (character === ')') {
      tokens.push({ kind: 'close' });
      index += 1;
      continue;
    }
    if (character === '+' || character === '-' || character === '*' || character === '/') {
      tokens.push({ kind: 'operator', value: character });
      index += 1;
      continue;
    }
    if (/[0-9.]/.test(character)) {
      const match = /^(?:\d+(?:\.\d*)?|\.\d+)/.exec(expression.slice(index));
      if (!match) throw new FormulaError('公式中的数字格式有误。');
      const raw = match[0];
      if (!raw) throw new FormulaError('公式中的数字格式有误。');
      if (raw.length > MAX_NUMBER_LENGTH) throw new FormulaError('公式中的数字过长。');
      const value = Number(raw);
      if (!Number.isFinite(value)) throw new FormulaError('公式中的数字超出范围。');
      tokens.push({ kind: 'number', value });
      index += raw.length;
      continue;
    }

    throw new FormulaError(
      `公式包含无法识别的字符「${character}」。仅支持数字、{字段}、+ - * / 和括号。`,
    );
  }

  tokens.push({ kind: 'eof' });
  return tokens;
}

class FormulaParser {
  private index = 0;

  constructor(private readonly tokens: Token[]) {}

  parse(): FormulaNode {
    if (this.peek().kind === 'eof') throw new FormulaError('公式不完整。');
    const node = this.expression();
    if (this.peek().kind !== 'eof') throw new FormulaError('公式在末尾有多余内容。');
    return node;
  }

  private peek(): Token {
    return this.tokens[this.index] ?? { kind: 'eof' };
  }

  private take(): Token {
    const token = this.peek();
    this.index += 1;
    return token;
  }

  private expression(): FormulaNode {
    let node = this.term();
    for (;;) {
      const token = this.peek();
      if (token.kind !== 'operator' || (token.value !== '+' && token.value !== '-')) return node;
      this.take();
      node = { kind: 'binary', operator: token.value, left: node, right: this.term() };
    }
  }

  private term(): FormulaNode {
    let node = this.unary();
    for (;;) {
      const token = this.peek();
      if (token.kind !== 'operator' || (token.value !== '*' && token.value !== '/')) return node;
      this.take();
      node = { kind: 'binary', operator: token.value, left: node, right: this.unary() };
    }
  }

  private unary(): FormulaNode {
    const token = this.peek();
    if (token.kind === 'operator' && (token.value === '+' || token.value === '-')) {
      this.take();
      return { kind: 'unary', operator: token.value, operand: this.unary() };
    }
    return this.primary();
  }

  private primary(): FormulaNode {
    const token = this.take();
    switch (token.kind) {
      case 'number':
        return { kind: 'number', value: token.value };
      case 'reference':
        return { kind: 'reference', name: token.name };
      case 'open': {
        const node = this.expression();
        if (this.take().kind !== 'close') throw new FormulaError('公式缺少右括号「)」。');
        return node;
      }
      case 'close':
        throw new FormulaError('公式存在多余的右括号「)」。');
      case 'operator':
        throw new FormulaError('公式此处缺少数字、字段或括号。');
      case 'eof':
        throw new FormulaError('公式不完整。');
    }
  }
}

export function parseFormula(expression: string): ParsedFormula {
  try {
    return { ok: true, node: new FormulaParser(tokenize(expression)).parse() };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof FormulaError ? error.message : '公式格式有误。',
    };
  }
}

export function formulaReferences(node: FormulaNode): string[] {
  const names = new Set<string>();
  const visit = (current: FormulaNode) => {
    switch (current.kind) {
      case 'number':
        return;
      case 'reference':
        names.add(current.name);
        return;
      case 'unary':
        visit(current.operand);
        return;
      case 'binary':
        visit(current.left);
        visit(current.right);
        return;
    }
  };
  visit(node);
  return [...names];
}

function parseNumberValue(raw: string): number | null {
  const text = raw.trim();
  if (!text || text.length > 40 || !NUMBER_PATTERN.test(text)) return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

function findCycle(
  table: Table,
  start: TableField,
  byName: Map<string, TableField>,
): string | null {
  const byId = new Map<string, TableField>();
  for (const field of table.fields) byId.set(field.id, field);

  const stack: TableField[] = [];
  const finished = new Set<string>();
  let message: string | null = null;

  const walk = (field: TableField): boolean => {
    const cycleStart = stack.findIndex((entry) => entry.id === field.id);
    if (cycleStart >= 0) {
      const path = [...stack.slice(cycleStart), field]
        .map((entry) => `{${entry.name}}`)
        .join(' → ');
      message = `存在循环引用：${path}。`;
      return true;
    }
    if (finished.has(field.id)) return false;

    stack.push(field);
    const parsed = parseFormula(field.formula);
    if (parsed.ok) {
      for (const name of formulaReferences(parsed.node)) {
        const target = byName.get(name);
        if (!target || target.type !== 'formula' || !byId.has(target.id)) continue;
        if (walk(target)) return true;
      }
    }
    stack.pop();
    finished.add(field.id);
    return false;
  };

  walk(start);
  return message;
}

/**
 * Checks everything that can be decided without looking at record values:
 * syntax, reference existence, reference type and circular references.
 */
export function formulaStructuralError(table: Table, field: TableField): string | null {
  if (field.type !== 'formula') return null;
  if (!field.formula.trim()) return '尚未填写公式。';

  const parsed = parseFormula(field.formula);
  if (!parsed.ok) return parsed.message;

  const byName = new Map<string, TableField>();
  for (const candidate of table.fields) byName.set(candidate.name, candidate);

  for (const name of formulaReferences(parsed.node)) {
    const target = byName.get(name);
    if (!target) return `引用了不存在的字段「${name}」。`;
    if (target.type !== 'number' && target.type !== 'formula') {
      return `只能引用数字或公式字段，「${name}」不是数字。`;
    }
  }

  return findCycle(table, field, byName);
}

function parseCached(cache: Map<string, ParsedFormula>, field: TableField): ParsedFormula {
  const existing = cache.get(field.id);
  if (existing) return existing;
  const parsed = parseFormula(field.formula);
  cache.set(field.id, parsed);
  return parsed;
}

function finiteResult(value: number): FormulaCellResult {
  return Number.isFinite(value)
    ? { ok: true, value }
    : { ok: false, message: '计算结果超出可表示范围。' };
}

function readNumberCell(field: TableField, row: TableRow): FormulaCellResult {
  const raw = row.values[field.id] ?? '';
  if (raw.trim() === '') return { ok: true, value: 0 };
  const value = parseNumberValue(raw);
  if (value === null) return { ok: false, message: `字段「${field.name}」不是有效数字。` };
  return { ok: true, value };
}

function evaluateField(
  field: TableField,
  row: TableRow,
  stack: TableField[],
  cache: Map<string, FormulaCellResult>,
  byName: Map<string, TableField>,
  parseCache: Map<string, ParsedFormula>,
): FormulaCellResult {
  const cached = cache.get(field.id);
  if (cached) return cached;

  const cycleStart = stack.findIndex((entry) => entry.id === field.id);
  if (cycleStart >= 0) {
    const path = [...stack.slice(cycleStart), field].map((entry) => `{${entry.name}}`).join(' → ');
    return { ok: false, message: `存在循环引用：${path}。` };
  }

  if (!field.formula.trim()) {
    const result: FormulaCellResult = { ok: false, message: '尚未填写公式。' };
    cache.set(field.id, result);
    return result;
  }

  const parsed = parseCached(parseCache, field);
  if (!parsed.ok) {
    const result: FormulaCellResult = { ok: false, message: parsed.message };
    cache.set(field.id, result);
    return result;
  }

  const result = evaluateNode(parsed.node, row, [...stack, field], cache, byName, parseCache);
  cache.set(field.id, result);
  return result;
}

function evaluateNode(
  node: FormulaNode,
  row: TableRow,
  stack: TableField[],
  cache: Map<string, FormulaCellResult>,
  byName: Map<string, TableField>,
  parseCache: Map<string, ParsedFormula>,
): FormulaCellResult {
  switch (node.kind) {
    case 'number':
      return { ok: true, value: node.value };
    case 'reference': {
      const target = byName.get(node.name);
      if (!target) return { ok: false, message: `引用了不存在的字段「${node.name}」。` };
      if (target.type === 'number') return readNumberCell(target, row);
      if (target.type === 'formula') {
        return evaluateField(target, row, stack, cache, byName, parseCache);
      }
      return { ok: false, message: `只能引用数字或公式字段，「${node.name}」不是数字。` };
    }
    case 'unary': {
      const operand = evaluateNode(node.operand, row, stack, cache, byName, parseCache);
      if (!operand.ok) return operand;
      return finiteResult(node.operator === '-' ? -operand.value : operand.value);
    }
    case 'binary': {
      const left = evaluateNode(node.left, row, stack, cache, byName, parseCache);
      if (!left.ok) return left;
      const right = evaluateNode(node.right, row, stack, cache, byName, parseCache);
      if (!right.ok) return right;
      switch (node.operator) {
        case '+':
          return finiteResult(left.value + right.value);
        case '-':
          return finiteResult(left.value - right.value);
        case '*':
          return finiteResult(left.value * right.value);
        case '/':
          return right.value === 0
            ? { ok: false, message: '除数为零，无法计算。' }
            : finiteResult(left.value / right.value);
      }
    }
  }
}

/**
 * Derives every formula cell for the current table snapshot. Source number
 * cells are read as zero when blank and reported separately when malformed.
 */
export function evaluateTable(table: Table): TableEvaluation {
  const structural: Record<string, string> = {};
  for (const field of table.fields) {
    if (field.type !== 'formula') continue;
    const issue = formulaStructuralError(table, field);
    if (issue) structural[field.id] = issue;
  }

  const invalidNumbers: Record<string, string> = {};
  for (const field of table.fields) {
    if (field.type !== 'number') continue;
    for (const row of table.rows) {
      const raw = row.values[field.id] ?? '';
      if (raw.trim() !== '' && parseNumberValue(raw) === null) {
        invalidNumbers[`${row.id}:${field.id}`] = `字段「${field.name}」不是有效数字。`;
      }
    }
  }

  const byName = new Map<string, TableField>();
  for (const field of table.fields) byName.set(field.name, field);

  const parseCache = new Map<string, ParsedFormula>();
  const formulas: Record<string, Record<string, FormulaCellResult>> = {};

  for (const field of table.fields) {
    if (field.type !== 'formula') continue;
    const perRow: Record<string, FormulaCellResult> = {};
    formulas[field.id] = perRow;
    for (const row of table.rows) {
      perRow[row.id] = evaluateField(field, row, [], new Map(), byName, parseCache);
    }
  }

  return { formulas, invalidNumbers, structural };
}

const groupedNumber = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 6 });

/** Rounds tiny floating-point noise for display and CSV output. */
export function formatFormulaNumber(value: number, grouped = false): string {
  if (!Number.isFinite(value)) return '';
  const rounded = Number(value.toFixed(6));
  return grouped ? groupedNumber.format(rounded) : String(rounded);
}
