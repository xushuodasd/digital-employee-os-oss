import type { ApiApproval, ApiMember } from '../../api/client';

export const NIGHT_SCHEMA = 1;
/** Persisted night-drill state schema. Schema 1 used a single `approval` slot. */
export const NIGHT_STATE_SCHEMA = 2;
export const NIGHT_FIXTURE_ID = 'fixture-night-2026-12-04';
export const NIGHT_APPROVAL_KIND = 'order_night_release';
export const NIGHT_APPROVAL_SOURCE = 'order_night_shipment';
export const MAX_NIGHT_WAREHOUSE = 60;
export const MAX_NIGHT_RECEIPTS = 120;
export const MAX_NIGHT_DRAFTS = 60;
export const MAX_NIGHT_APPROVALS = 60;
export const MAX_NIGHT_RELEASES = 60;
export const MAX_NIGHT_LINES = 20;
export const MAX_NIGHT_QUANTITY = 1_000_000;
export const MAX_NIGHT_TEXT = 240;
export const MAX_NIGHT_REVIEWED_PAYLOAD = 16 * 1024;
const MAX_NIGHT_ID = 80;
const MAX_NIGHT_APPROVAL_ID = 120;
const APPROVAL_REQUEST_ROLES = new Set(['owner', 'admin', 'viewer', 'manager', 'member']);
const APPROVER_ROLES = new Set(['owner', 'admin', 'viewer']);
const SKU_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;
const LOCAL_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d)$/;

export type NightApprovalStatus = 'draft' | 'pending' | 'approved' | 'rejected' | 'cancelled';
export type NightReceiptOutcome = 'ready' | 'blocked';
export type NightReceiveOutcome = 'ready' | 'blocked' | 'duplicate' | 'conflict';
export type NightCheckResult = 'ok' | 'insufficient_stock' | 'unknown_sku';
export type NightWarningCode = 'insufficient_stock' | 'unknown_sku';

export type NightSkuRequest = { sku: string; quantity: number };
export type NightStockLine = { sku: string; name: string; onHand: number };

export type NightStockCheck = {
  sku: string;
  requested: number;
  onHand: number | null;
  result: NightCheckResult;
};

export type NightWarning = {
  code: NightWarningCode;
  sku: string;
  requested: number;
  onHand: number | null;
  message: string;
};

export type NightFixtureEvent = {
  sequence: number;
  sourceId: string;
  eventId: string;
  receivedAt: string;
  note: string;
  lines: NightSkuRequest[];
};

export type NightFixture = {
  schema: 1;
  id: string;
  label: string;
  source: string;
  warehouse: NightStockLine[];
  events: NightFixtureEvent[];
};

export type NightReceipt = {
  sourceId: string;
  eventId: string;
  receivedAt: string;
  note: string;
  lines: NightSkuRequest[];
  fingerprint: string;
  outcome: NightReceiptOutcome;
  draftId: string | null;
  warnings: NightWarning[];
};

export type NightEventReference = { fixtureId: string; sourceId: string; eventId: string };

export type NightShipmentDraft = {
  id: string;
  status: 'ready';
  execution: 'none';
  references: NightEventReference;
  sourceId: string;
  eventId: string;
  receivedAt: string;
  lines: NightSkuRequest[];
  checks: NightStockCheck[];
};

export type NightRelease = {
  draftId: string;
  approvalId: string;
  at: string;
  mode: 'local_drill_only';
};

export type NightApprovalLink = {
  id: string;
  status: NightApprovalStatus;
  draftId: string;
  payloadHash: string;
  reviewedPayload: string;
  submittedAt: string | null;
  verifiedAt: string | null;
};

export type NightOrderState = {
  schema: typeof NIGHT_STATE_SCHEMA;
  fixtureId: string;
  warehouse: NightStockLine[];
  receipts: NightReceipt[];
  drafts: NightShipmentDraft[];
  /** At most one validated approval per draft, keyed by the stable server approval id. */
  approvals: NightApprovalLink[];
  releases: NightRelease[];
};

export type NightReceiveItem = {
  sourceId: string;
  eventId: string;
  outcome: NightReceiveOutcome;
  draftId?: string;
  warnings: NightWarning[];
  note?: string;
};

export type NightReceiveResult = {
  received: number;
  ready: number;
  blocked: number;
  duplicate: number;
  conflict: number;
  items: NightReceiveItem[];
};

export type NightLoadResult = {
  night: NightOrderState;
  result: NightReceiveResult;
  reset: boolean;
};

export type NightVerification = {
  draftId: string;
  approvalId: string;
  status: NightApprovalStatus;
  payloadHash: string;
};

export type NightApprovalInspection = {
  linked: boolean;
  approved: boolean;
  status: NightApprovalStatus;
  reason: string;
};

export type NightApprovalPayload = {
  schema: 1;
  draftId: string;
  fixtureId: string;
  sourceId: string;
  eventId: string;
  receivedAt: string;
  lines: NightSkuRequest[];
  checks: NightStockCheck[];
  execution: 'none';
};

export const nightOutcomeLabel: Record<NightReceiveOutcome, string> = {
  ready: '可放行',
  blocked: '已阻断',
  duplicate: '重复忽略',
  conflict: '冲突未接收',
};

export const nightApprovalStatusLabel: Record<NightApprovalStatus, string> = {
  draft: '草稿',
  pending: '待审批',
  approved: '已通过',
  rejected: '已驳回',
  cancelled: '已取消',
};

export const nightCheckLabel: Record<NightCheckResult, string> = {
  ok: '库存满足',
  insufficient_stock: '库存不足',
  unknown_sku: '未知 SKU',
};

export const NIGHT_FIXTURE: NightFixture = {
  schema: 1,
  id: NIGHT_FIXTURE_ID,
  label: '夜间合成接单夹具',
  source: '七曜夜间合成台',
  warehouse: [
    { sku: 'SKU-COFFEE-12', name: '冷萃咖啡 12 瓶', onHand: 48 },
    { sku: 'SKU-TEA-06', name: '茉莉茶 6 罐', onHand: 20 },
    { sku: 'SKU-MUG-01', name: '陶瓷杯 1 只', onHand: 8 },
    { sku: 'SKU-MAT-02', name: '防滑垫 2 张', onHand: 0 },
  ],
  events: [
    {
      sequence: 1,
      sourceId: 'NIGHT-WMS-01',
      eventId: 'EV-2401',
      receivedAt: '2026-12-04T23:10',
      note: '夜班首单',
      lines: [
        { sku: 'SKU-COFFEE-12', quantity: 24 },
        { sku: 'SKU-TEA-06', quantity: 10 },
      ],
    },
    {
      sequence: 2,
      sourceId: 'NIGHT-WMS-01',
      eventId: 'EV-2401',
      receivedAt: '2026-12-04T23:10',
      note: '夜班首单',
      lines: [
        { sku: 'SKU-COFFEE-12', quantity: 24 },
        { sku: 'SKU-TEA-06', quantity: 10 },
      ],
    },
    {
      sequence: 3,
      sourceId: 'NIGHT-WMS-01',
      eventId: 'EV-2401',
      receivedAt: '2026-12-04T23:10',
      note: '夜班首单',
      lines: [
        { sku: 'SKU-COFFEE-12', quantity: 30 },
        { sku: 'SKU-TEA-06', quantity: 10 },
      ],
    },
    {
      sequence: 4,
      sourceId: 'NIGHT-WMS-01',
      eventId: 'EV-2402',
      receivedAt: '2026-12-04T23:20',
      note: '追加补货',
      lines: [{ sku: 'SKU-COFFEE-12', quantity: 60 }],
    },
    {
      sequence: 5,
      sourceId: 'NIGHT-WMS-02',
      eventId: 'EV-2403',
      receivedAt: '2026-12-04T23:24',
      note: '新 SKU 试单',
      lines: [{ sku: 'SKU-GHOST-99', quantity: 5 }],
    },
    {
      sequence: 6,
      sourceId: 'NIGHT-WMS-02',
      eventId: 'EV-2404',
      receivedAt: '2026-12-04T23:30',
      note: '常规补货',
      lines: [
        { sku: 'SKU-TEA-06', quantity: 8 },
        { sku: 'SKU-MUG-01', quantity: 4 },
      ],
    },
    {
      sequence: 7,
      sourceId: 'NIGHT-WMS-02',
      eventId: 'EV-2405',
      receivedAt: '2026-12-04T23:36',
      note: '零库存试单',
      lines: [{ sku: 'SKU-MAT-02', quantity: 1 }],
    },
  ],
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function boundedText(value: unknown, max: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= max &&
    value.trim().length > 0 &&
    !/[\u0000-\u001f]/.test(value)
  );
}

function validSku(value: unknown): value is string {
  return typeof value === 'string' && SKU_PATTERN.test(value);
}

function validLocalDateTime(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const match = LOCAL_DATE_TIME.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

function validTimestamp(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 40 &&
    Number.isFinite(Date.parse(value))
  );
}

function readQuantity(value: unknown): number | null {
  return typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 1 &&
    value <= MAX_NIGHT_QUANTITY
    ? value
    : null;
}

function readStock(value: unknown): number | null {
  return typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= MAX_NIGHT_QUANTITY
    ? value
    : null;
}

function canonicalLines(lines: NightSkuRequest[]): NightSkuRequest[] {
  return [...lines]
    .sort((left, right) => left.sku.localeCompare(right.sku))
    .map((line) => ({ sku: line.sku, quantity: line.quantity }));
}

function readLines(value: unknown): NightSkuRequest[] | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_NIGHT_LINES) return null;
  const lines: NightSkuRequest[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (!isRecord(entry)) return null;
    const sku = entry.sku;
    const quantity = readQuantity(entry.quantity);
    if (!validSku(sku) || quantity === null || seen.has(sku)) return null;
    seen.add(sku);
    lines.push({ sku, quantity });
  }
  return canonicalLines(lines);
}

function readWarehouse(value: unknown, minimum: number): NightStockLine[] | null {
  if (!Array.isArray(value) || value.length < minimum || value.length > MAX_NIGHT_WAREHOUSE) {
    return null;
  }
  const lines: NightStockLine[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (!isRecord(entry)) return null;
    const sku = entry.sku;
    const name = entry.name;
    const onHand = readStock(entry.onHand);
    if (!validSku(sku) || !boundedText(name, 80) || onHand === null || seen.has(sku)) return null;
    seen.add(sku);
    lines.push({ sku, name, onHand });
  }
  return lines.sort((left, right) => left.sku.localeCompare(right.sku));
}

export function nightWarningMessage(
  code: NightWarningCode,
  sku: string,
  requested: number,
  onHand: number | null,
) {
  return code === 'unknown_sku'
    ? `未知 SKU：${sku}。`
    : `库存不足：${sku} 需 ${requested}，现有 ${onHand ?? 0}。`;
}

function readWarning(value: unknown): NightWarning | null {
  if (!isRecord(value)) return null;
  const code = value.code;
  if (code !== 'insufficient_stock' && code !== 'unknown_sku') return null;
  const sku = value.sku;
  const requested = readQuantity(value.requested);
  if (!validSku(sku) || requested === null) return null;
  const onHand = value.onHand === null ? null : readStock(value.onHand);
  if (code === 'unknown_sku') {
    if (onHand !== null) return null;
  } else if (onHand === null || onHand >= requested) {
    return null;
  }
  const message = nightWarningMessage(code, sku, requested, onHand);
  if (value.message !== message) return null;
  return { code, sku, requested, onHand, message };
}

function readWarnings(value: unknown): NightWarning[] | null {
  if (!Array.isArray(value) || value.length > MAX_NIGHT_LINES * 2) return null;
  const warnings: NightWarning[] = [];
  for (const entry of value) {
    const warning = readWarning(entry);
    if (!warning) return null;
    warnings.push(warning);
  }
  return sortWarnings(warnings);
}

function sortWarnings(warnings: NightWarning[]) {
  return [...warnings].sort(
    (left, right) => left.sku.localeCompare(right.sku) || left.code.localeCompare(right.code),
  );
}

function readCheck(value: unknown): NightStockCheck | null {
  if (!isRecord(value)) return null;
  const sku = value.sku;
  const requested = readQuantity(value.requested);
  const onHand = value.onHand === null ? null : readStock(value.onHand);
  const result = value.result;
  if (!validSku(sku) || requested === null) return null;
  if (result !== 'ok' && result !== 'insufficient_stock' && result !== 'unknown_sku') return null;
  if (result === 'unknown_sku') {
    if (onHand !== null) return null;
  } else if (onHand === null) {
    return null;
  } else if (result === 'ok' && onHand < requested) {
    return null;
  } else if (result === 'insufficient_stock' && onHand >= requested) {
    return null;
  }
  return { sku, requested, onHand, result };
}

function readChecks(value: unknown, lines: NightSkuRequest[], allowFailures: boolean) {
  if (!Array.isArray(value) || value.length !== lines.length) return null;
  const checks: NightStockCheck[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    const check = readCheck(entry);
    if (!check || seen.has(check.sku)) return null;
    if (!allowFailures && check.result !== 'ok') return null;
    seen.add(check.sku);
    checks.push(check);
  }
  for (const line of lines) {
    if (!seen.has(line.sku)) return null;
  }
  return checks.sort((left, right) => left.sku.localeCompare(right.sku));
}

export function nightEventFingerprint(event: {
  receivedAt: string;
  note: string;
  lines: NightSkuRequest[];
}) {
  return JSON.stringify({
    receivedAt: event.receivedAt,
    note: event.note,
    lines: canonicalLines(event.lines),
  });
}

export function nightDraftId(sourceId: string, eventId: string) {
  const slug =
    `${sourceId}-${eventId}`
      .replace(/[^A-Za-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 24) || 'EVENT';
  return `SHP-${slug}-${nightPayloadHash(`${sourceId}\u0000${eventId}`)}`;
}

export function nightPayloadHash(text: string) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

export function inspectNightLines(
  lines: NightSkuRequest[],
  warehouse: NightStockLine[],
): { checks: NightStockCheck[]; warnings: NightWarning[] } {
  const stock = new Map(warehouse.map((line) => [line.sku, line] as const));
  const checks: NightStockCheck[] = [];
  const warnings: NightWarning[] = [];
  for (const line of canonicalLines(lines)) {
    const available = stock.get(line.sku);
    if (!available) {
      checks.push({
        sku: line.sku,
        requested: line.quantity,
        onHand: null,
        result: 'unknown_sku',
      });
      warnings.push({
        code: 'unknown_sku',
        sku: line.sku,
        requested: line.quantity,
        onHand: null,
        message: nightWarningMessage('unknown_sku', line.sku, line.quantity, null),
      });
      continue;
    }
    const result: NightCheckResult = line.quantity > available.onHand ? 'insufficient_stock' : 'ok';
    checks.push({
      sku: line.sku,
      requested: line.quantity,
      onHand: available.onHand,
      result,
    });
    if (result === 'insufficient_stock') {
      warnings.push({
        code: 'insufficient_stock',
        sku: line.sku,
        requested: line.quantity,
        onHand: available.onHand,
        message: nightWarningMessage(
          'insufficient_stock',
          line.sku,
          line.quantity,
          available.onHand,
        ),
      });
    }
  }
  return { checks, warnings: sortWarnings(warnings) };
}

function readFixtureEvent(value: unknown): NightFixtureEvent | null {
  if (!isRecord(value)) return null;
  const sequence = value.sequence;
  const sourceId = value.sourceId;
  const eventId = value.eventId;
  const receivedAt = value.receivedAt;
  const note = value.note;
  const lines = readLines(value.lines);
  if (
    typeof sequence !== 'number' ||
    !Number.isSafeInteger(sequence) ||
    sequence < 0 ||
    sequence > 1_000_000_000 ||
    !boundedText(sourceId, 60) ||
    !boundedText(eventId, 60) ||
    !validLocalDateTime(receivedAt) ||
    typeof note !== 'string' ||
    note.length > MAX_NIGHT_TEXT ||
    /[\u0000-\u001f]/.test(note) ||
    !lines
  ) {
    return null;
  }
  return { sequence, sourceId, eventId, receivedAt, note, lines };
}

function readFixture(value: unknown): NightFixture | null {
  if (!isRecord(value) || value.schema !== NIGHT_SCHEMA) return null;
  const id = value.id;
  const label = value.label;
  const source = value.source;
  if (!boundedText(id, MAX_NIGHT_ID) || !boundedText(label, 80) || !boundedText(source, 80)) {
    return null;
  }
  const warehouse = readWarehouse(value.warehouse, 1);
  const sourceEvents = value.events;
  if (!warehouse || !Array.isArray(sourceEvents) || sourceEvents.length > MAX_NIGHT_RECEIPTS) {
    return null;
  }
  const events: NightFixtureEvent[] = [];
  const sequences = new Set<number>();
  for (const entry of sourceEvents) {
    const event = readFixtureEvent(entry);
    if (!event || sequences.has(event.sequence)) return null;
    sequences.add(event.sequence);
    events.push(event);
  }
  events.sort((left, right) => left.sequence - right.sequence);
  return {
    schema: NIGHT_SCHEMA,
    id,
    label,
    source,
    warehouse,
    events,
  };
}

function nightWarehouseFingerprint(warehouse: NightStockLine[]) {
  return JSON.stringify(
    [...warehouse]
      .sort((left, right) => left.sku.localeCompare(right.sku))
      .map((line) => [line.sku, line.onHand]),
  );
}

function readReceipt(value: unknown): NightReceipt | null {
  if (!isRecord(value)) return null;
  const sourceId = value.sourceId;
  const eventId = value.eventId;
  const receivedAt = value.receivedAt;
  const note = value.note;
  const draftId = value.draftId;
  const lines = readLines(value.lines);
  const warnings = readWarnings(value.warnings);
  const outcome = value.outcome;
  if (
    !boundedText(sourceId, 60) ||
    !boundedText(eventId, 60) ||
    !validLocalDateTime(receivedAt) ||
    typeof note !== 'string' ||
    note.length > MAX_NIGHT_TEXT ||
    /[\u0000-\u001f]/.test(note) ||
    !lines ||
    !warnings ||
    (outcome !== 'ready' && outcome !== 'blocked')
  ) {
    return null;
  }
  const fingerprint = nightEventFingerprint({ receivedAt, note, lines });
  if (value.fingerprint !== fingerprint) return null;
  if (outcome === 'ready') {
    if (warnings.length || !boundedText(draftId, MAX_NIGHT_ID)) return null;
    return {
      sourceId,
      eventId,
      receivedAt,
      note,
      lines,
      fingerprint,
      outcome,
      draftId,
      warnings,
    };
  }
  if (!warnings.length || (draftId !== null && draftId !== undefined)) return null;
  return {
    sourceId,
    eventId,
    receivedAt,
    note,
    lines,
    fingerprint,
    outcome,
    draftId: null,
    warnings,
  };
}

function readReceipts(value: unknown): NightReceipt[] | null {
  if (!Array.isArray(value) || value.length > MAX_NIGHT_RECEIPTS) return null;
  const receipts: NightReceipt[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    const receipt = readReceipt(entry);
    if (!receipt) return null;
    const key = `${receipt.sourceId}\u0000${receipt.eventId}`;
    if (seen.has(key)) return null;
    seen.add(key);
    receipts.push(receipt);
  }
  return receipts.sort(
    (left, right) =>
      left.sourceId.localeCompare(right.sourceId) || left.eventId.localeCompare(right.eventId),
  );
}

function readDraft(value: unknown): NightShipmentDraft | null {
  if (!isRecord(value)) return null;
  const references = value.references;
  const id = value.id;
  const sourceId = value.sourceId;
  const eventId = value.eventId;
  const receivedAt = value.receivedAt;
  const lines = readLines(value.lines);
  if (
    !isRecord(references) ||
    !boundedText(id, MAX_NIGHT_ID) ||
    value.status !== 'ready' ||
    value.execution !== 'none' ||
    !boundedText(references.fixtureId, MAX_NIGHT_ID) ||
    !boundedText(references.sourceId, 60) ||
    !boundedText(references.eventId, 60) ||
    !boundedText(sourceId, 60) ||
    !boundedText(eventId, 60) ||
    !validLocalDateTime(receivedAt) ||
    !lines
  ) {
    return null;
  }
  if (
    references.sourceId !== sourceId ||
    references.eventId !== eventId ||
    id !== nightDraftId(sourceId, eventId)
  ) {
    return null;
  }
  const checks = readChecks(value.checks, lines, false);
  if (!checks) return null;
  return {
    id,
    status: 'ready',
    execution: 'none',
    references: {
      fixtureId: references.fixtureId,
      sourceId,
      eventId,
    },
    sourceId,
    eventId,
    receivedAt,
    lines,
    checks,
  };
}

function readDrafts(value: unknown): NightShipmentDraft[] | null {
  if (!Array.isArray(value) || value.length > MAX_NIGHT_DRAFTS) return null;
  const drafts: NightShipmentDraft[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    const draft = readDraft(entry);
    if (!draft || seen.has(draft.id)) return null;
    seen.add(draft.id);
    drafts.push(draft);
  }
  return drafts.sort((left, right) => left.id.localeCompare(right.id));
}

function readRelease(value: unknown): NightRelease | null {
  if (!isRecord(value)) return null;
  const draftId = value.draftId;
  const approvalId = value.approvalId;
  const at = value.at;
  if (
    !boundedText(draftId, MAX_NIGHT_ID) ||
    !boundedText(approvalId, MAX_NIGHT_APPROVAL_ID) ||
    !validTimestamp(at) ||
    value.mode !== 'local_drill_only'
  ) {
    return null;
  }
  return {
    draftId,
    approvalId,
    at,
    mode: 'local_drill_only',
  };
}

function readReleases(
  value: unknown,
  drafts: NightShipmentDraft[],
  approvals: NightApprovalLink[],
): NightRelease[] | null {
  if (!Array.isArray(value) || value.length > MAX_NIGHT_RELEASES) return null;
  const draftIds = new Set(drafts.map((draft) => draft.id));
  const approvalById = new Map(approvals.map((approval) => [approval.id, approval] as const));
  const releases: NightRelease[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    const release = readRelease(entry);
    if (!release || seen.has(release.draftId) || !draftIds.has(release.draftId)) return null;
    const approval = approvalById.get(release.approvalId);
    if (!approval || approval.status !== 'approved' || approval.draftId !== release.draftId) {
      return null;
    }
    seen.add(release.draftId);
    releases.push(release);
  }
  return releases.sort((left, right) => left.draftId.localeCompare(right.draftId));
}

function readApprovalLink(value: unknown): NightApprovalLink | null {
  if (!isRecord(value)) return null;
  const id = value.id;
  const draftId = value.draftId;
  const status = value.status;
  const reviewedPayload = value.reviewedPayload;
  const payloadHash = value.payloadHash;
  const submittedAt = value.submittedAt;
  const verifiedAt = value.verifiedAt;
  if (
    status !== 'draft' &&
    status !== 'pending' &&
    status !== 'approved' &&
    status !== 'rejected' &&
    status !== 'cancelled'
  ) {
    return null;
  }
  if (
    !boundedText(id, MAX_NIGHT_APPROVAL_ID) ||
    !boundedText(draftId, MAX_NIGHT_ID) ||
    typeof reviewedPayload !== 'string' ||
    reviewedPayload.length > MAX_NIGHT_REVIEWED_PAYLOAD ||
    typeof payloadHash !== 'string' ||
    !/^[0-9a-f]{8}$/.test(payloadHash) ||
    !(submittedAt === null || validTimestamp(submittedAt)) ||
    !(verifiedAt === null || validTimestamp(verifiedAt))
  ) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(reviewedPayload);
  } catch {
    return null;
  }
  const payload = readNightApprovalPayload(parsed);
  if (!payload) return null;
  const canonical = JSON.stringify(payload);
  if (canonical !== reviewedPayload) return null;
  if (payload.draftId !== draftId || payloadHash !== nightPayloadHash(canonical)) {
    return null;
  }
  return {
    id,
    status,
    draftId,
    payloadHash,
    reviewedPayload: canonical,
    submittedAt,
    verifiedAt,
  };
}

function readApprovals(value: unknown, drafts: NightShipmentDraft[]): NightApprovalLink[] | null {
  if (!Array.isArray(value) || value.length > MAX_NIGHT_APPROVALS) return null;
  const draftById = new Map(drafts.map((draft) => [draft.id, draft] as const));
  const approvals: NightApprovalLink[] = [];
  const seenIds = new Set<string>();
  const seenDraftIds = new Set<string>();
  for (const entry of value) {
    const approval = readApprovalLink(entry);
    if (!approval || seenIds.has(approval.id) || seenDraftIds.has(approval.draftId)) {
      return null;
    }
    const draft = draftById.get(approval.draftId);
    if (!draft || nightApprovalPayloadText(draft) !== approval.reviewedPayload) return null;
    seenIds.add(approval.id);
    seenDraftIds.add(approval.draftId);
    approvals.push(approval);
  }
  return approvals.sort(
    (left, right) => left.draftId.localeCompare(right.draftId) || left.id.localeCompare(right.id),
  );
}

function readMigratedApprovals(
  value: Record<string, unknown>,
  drafts: NightShipmentDraft[],
): NightApprovalLink[] | null {
  // Schema 1 persisted exactly one approval slot. Migrate it into the per-draft ledger.
  if (value.schema === NIGHT_SCHEMA && value.approval !== undefined && value.approval !== null) {
    const legacy = readApprovalLink(value.approval);
    return legacy ? readApprovals([legacy], drafts) : null;
  }
  if (value.approvals !== undefined) return readApprovals(value.approvals, drafts);
  if (value.schema === NIGHT_SCHEMA) return [];
  return null;
}

function readNightOrderState(value: unknown): NightOrderState | null {
  if (!isRecord(value)) return null;
  if (value.schema !== NIGHT_SCHEMA && value.schema !== NIGHT_STATE_SCHEMA) return null;
  const fixtureId = value.fixtureId;
  if (typeof fixtureId !== 'string' || fixtureId.length > MAX_NIGHT_ID) return null;
  const warehouse = readWarehouse(value.warehouse, 0);
  const receipts = readReceipts(value.receipts);
  const drafts = readDrafts(value.drafts);
  if (!warehouse || !receipts || !drafts) return null;
  const approvals = readMigratedApprovals(value, drafts);
  if (!approvals) return null;
  const releases = readReleases(value.releases, drafts, approvals);
  if (!releases) return null;
  const draftById = new Map(drafts.map((draft) => [draft.id, draft] as const));
  for (const receipt of receipts) {
    if (receipt.outcome === 'ready') {
      const draft = receipt.draftId ? draftById.get(receipt.draftId) : undefined;
      if (
        !draft ||
        draft.sourceId !== receipt.sourceId ||
        draft.eventId !== receipt.eventId ||
        draft.references.fixtureId !== fixtureId
      ) {
        return null;
      }
    }
  }
  for (const draft of drafts) {
    if (
      !receipts.some(
        (receipt) =>
          receipt.outcome === 'ready' &&
          receipt.draftId === draft.id &&
          receipt.sourceId === draft.sourceId &&
          receipt.eventId === draft.eventId,
      )
    ) {
      return null;
    }
    const expected = inspectNightLines(draft.lines, warehouse);
    if (
      expected.warnings.length ||
      JSON.stringify(expected.checks) !== JSON.stringify(draft.checks)
    ) {
      return null;
    }
  }
  return {
    schema: NIGHT_STATE_SCHEMA,
    fixtureId,
    warehouse,
    receipts,
    drafts,
    approvals,
    releases,
  };
}

export function decodeNightOrderState(value: unknown): NightOrderState {
  const state = readNightOrderState(value);
  if (!state) throw new Error('夜间值守演练数据格式有误，请重新载入合成夹具。');
  return state;
}

export function emptyNightOrder(): NightOrderState {
  return {
    schema: NIGHT_STATE_SCHEMA,
    fixtureId: '',
    warehouse: [],
    receipts: [],
    drafts: [],
    approvals: [],
    releases: [],
  };
}

function receiveNightEvents(
  state: NightOrderState,
  fixture: NightFixture,
): { receipts: NightReceipt[]; drafts: NightShipmentDraft[]; result: NightReceiveResult } {
  const receipts = new Map(
    state.receipts.map((receipt) => [`${receipt.sourceId}\u0000${receipt.eventId}`, receipt]),
  );
  const drafts = new Map(state.drafts.map((draft) => [draft.id, draft] as const));
  const result: NightReceiveResult = {
    received: 0,
    ready: 0,
    blocked: 0,
    duplicate: 0,
    conflict: 0,
    items: [],
  };

  for (const event of fixture.events) {
    result.received += 1;
    const key = `${event.sourceId}\u0000${event.eventId}`;
    const fingerprint = nightEventFingerprint(event);
    const existing = receipts.get(key);
    if (existing) {
      if (existing.fingerprint === fingerprint) {
        result.duplicate += 1;
        result.items.push({
          sourceId: event.sourceId,
          eventId: event.eventId,
          outcome: 'duplicate',
          warnings: [],
          note: `事件 ${event.sourceId}/${event.eventId} 已接收，重复回放已忽略。`,
        });
      } else {
        result.conflict += 1;
        result.items.push({
          sourceId: event.sourceId,
          eventId: event.eventId,
          outcome: 'conflict',
          warnings: [],
          note: `事件 ${event.sourceId}/${event.eventId} 与已接收内容冲突，未覆盖原回执。`,
        });
      }
      continue;
    }

    const { checks, warnings } = inspectNightLines(event.lines, state.warehouse);
    if (warnings.length) {
      receipts.set(key, {
        sourceId: event.sourceId,
        eventId: event.eventId,
        receivedAt: event.receivedAt,
        note: event.note,
        lines: canonicalLines(event.lines),
        fingerprint,
        outcome: 'blocked',
        draftId: null,
        warnings,
      });
      result.blocked += 1;
      result.items.push({
        sourceId: event.sourceId,
        eventId: event.eventId,
        outcome: 'blocked',
        warnings,
      });
      continue;
    }

    const draftId = nightDraftId(event.sourceId, event.eventId);
    if (drafts.has(draftId)) {
      result.conflict += 1;
      result.items.push({
        sourceId: event.sourceId,
        eventId: event.eventId,
        outcome: 'conflict',
        warnings,
        note: `稳定草稿编号 ${draftId} 已被其他事件占用，未覆盖原草稿。`,
      });
      continue;
    }
    const draft: NightShipmentDraft = {
      id: draftId,
      status: 'ready',
      execution: 'none',
      references: {
        fixtureId: fixture.id,
        sourceId: event.sourceId,
        eventId: event.eventId,
      },
      sourceId: event.sourceId,
      eventId: event.eventId,
      receivedAt: event.receivedAt,
      lines: canonicalLines(event.lines),
      checks,
    };
    drafts.set(draftId, draft);
    receipts.set(key, {
      sourceId: event.sourceId,
      eventId: event.eventId,
      receivedAt: event.receivedAt,
      note: event.note,
      lines: canonicalLines(event.lines),
      fingerprint,
      outcome: 'ready',
      draftId,
      warnings,
    });
    result.ready += 1;
    result.items.push({
      sourceId: event.sourceId,
      eventId: event.eventId,
      outcome: 'ready',
      draftId,
      warnings,
    });
  }

  return {
    receipts: [...receipts.values()].sort(
      (left, right) =>
        left.sourceId.localeCompare(right.sourceId) || left.eventId.localeCompare(right.eventId),
    ),
    drafts: [...drafts.values()].sort((left, right) => left.id.localeCompare(right.id)),
    result,
  };
}

export function loadNightFixture(
  current: NightOrderState,
  fixture: NightFixture = NIGHT_FIXTURE,
): NightLoadResult {
  const validated = readFixture(fixture);
  if (!validated) throw new Error('夜间合成夹具格式有误，未载入任何数据。');
  const sameWarehouse =
    nightWarehouseFingerprint(current.warehouse) === nightWarehouseFingerprint(validated.warehouse);
  const sameFixture = current.fixtureId === validated.id;
  const reset =
    (!sameFixture || !sameWarehouse) &&
    (current.receipts.length > 0 ||
      current.drafts.length > 0 ||
      current.approvals.length > 0 ||
      current.releases.length > 0);
  const base: NightOrderState =
    sameFixture && sameWarehouse
      ? { ...current, warehouse: validated.warehouse }
      : {
          schema: NIGHT_STATE_SCHEMA,
          fixtureId: validated.id,
          warehouse: validated.warehouse,
          receipts: [],
          drafts: [],
          approvals: [],
          releases: [],
        };
  const received = receiveNightEvents(base, validated);
  const next = decodeNightOrderState({
    schema: NIGHT_STATE_SCHEMA,
    fixtureId: validated.id,
    warehouse: validated.warehouse,
    receipts: received.receipts,
    drafts: received.drafts,
    approvals: base.approvals,
    releases: base.releases,
  });
  return { night: next, result: received.result, reset };
}

export function nightApprovalPayload(draft: NightShipmentDraft): NightApprovalPayload {
  return {
    schema: NIGHT_SCHEMA,
    draftId: draft.id,
    fixtureId: draft.references.fixtureId,
    sourceId: draft.sourceId,
    eventId: draft.eventId,
    receivedAt: draft.receivedAt,
    lines: canonicalLines(draft.lines),
    checks: [...draft.checks]
      .sort((left, right) => left.sku.localeCompare(right.sku))
      .map((check) => ({
        sku: check.sku,
        requested: check.requested,
        onHand: check.onHand,
        result: check.result,
      })),
    execution: 'none',
  };
}

export function nightApprovalPayloadText(draft: NightShipmentDraft) {
  return JSON.stringify(nightApprovalPayload(draft));
}

function readNightApprovalPayload(value: unknown): NightApprovalPayload | null {
  if (!isRecord(value) || value.schema !== NIGHT_SCHEMA || value.execution !== 'none') return null;
  const draftId = value.draftId;
  const fixtureId = value.fixtureId;
  const sourceId = value.sourceId;
  const eventId = value.eventId;
  const receivedAt = value.receivedAt;
  const lines = readLines(value.lines);
  if (
    !boundedText(draftId, MAX_NIGHT_ID) ||
    !boundedText(fixtureId, MAX_NIGHT_ID) ||
    !boundedText(sourceId, 60) ||
    !boundedText(eventId, 60) ||
    !validLocalDateTime(receivedAt) ||
    !lines
  ) {
    return null;
  }
  const checks = readChecks(value.checks, lines, false);
  if (!checks) return null;
  return {
    schema: NIGHT_SCHEMA,
    draftId,
    fixtureId,
    sourceId,
    eventId,
    receivedAt,
    lines,
    checks,
    execution: 'none',
  };
}

export function createNightApprovalLink(
  approval: Pick<ApiApproval, 'id' | 'status' | 'sourceType' | 'sourceId' | 'payload'>,
  draft: NightShipmentDraft,
  at: string,
): NightApprovalLink | null {
  if (
    !boundedText(approval.id, MAX_NIGHT_APPROVAL_ID) ||
    !validTimestamp(at) ||
    approval.sourceType !== NIGHT_APPROVAL_SOURCE ||
    approval.sourceId !== draft.id
  ) {
    return null;
  }
  const payload = readNightApprovalPayload(approval.payload);
  const expected = nightApprovalPayloadText(draft);
  if (!payload || JSON.stringify(payload) !== expected) return null;
  return {
    id: approval.id,
    status: approval.status,
    draftId: draft.id,
    payloadHash: nightPayloadHash(expected),
    reviewedPayload: expected,
    submittedAt: at,
    verifiedAt: null,
  };
}

/** Exact canonical match used to resume an approval after an unknown create response. */
export function nightApprovalPayloadMatches(value: unknown, draft: NightShipmentDraft) {
  const payload = readNightApprovalPayload(value);
  return !!payload && JSON.stringify(payload) === nightApprovalPayloadText(draft);
}

export function nightApprovalForDraft(
  night: NightOrderState | undefined,
  draftId: string,
): NightApprovalLink | null {
  return night?.approvals.find((approval) => approval.draftId === draftId) ?? null;
}

/** Replace any existing approval for the draft, keeping at most one stable id per draft. */
export function upsertNightApproval(
  night: NightOrderState,
  link: NightApprovalLink,
): NightOrderState {
  const approvals = night.approvals.filter(
    (approval) => approval.draftId !== link.draftId && approval.id !== link.id,
  );
  return {
    ...night,
    approvals: [...approvals, link].sort(
      (left, right) => left.draftId.localeCompare(right.draftId) || left.id.localeCompare(right.id),
    ),
  };
}

export function replaceNightApproval(
  night: NightOrderState,
  link: NightApprovalLink,
): NightOrderState {
  return {
    ...night,
    approvals: night.approvals.map((approval) =>
      approval.draftId === link.draftId || approval.id === link.id ? link : approval,
    ),
  };
}

export function inspectNightApproval(
  approval: Pick<ApiApproval, 'status' | 'sourceType' | 'sourceId' | 'payload'>,
  link: NightApprovalLink,
  draft: NightShipmentDraft,
): NightApprovalInspection {
  const status = approval.status;
  if (approval.sourceType !== NIGHT_APPROVAL_SOURCE || approval.sourceId !== draft.id) {
    return {
      linked: false,
      approved: false,
      status,
      reason: '审批来源或来源编号与当前放行草稿不一致。',
    };
  }
  const payload = readNightApprovalPayload(approval.payload);
  if (!payload) {
    return {
      linked: false,
      approved: false,
      status,
      reason: '审批返回的放行内容格式有误，未确认关联。',
    };
  }
  const text = JSON.stringify(payload);
  if (text !== link.reviewedPayload || payload.draftId !== link.draftId) {
    return {
      linked: false,
      approved: false,
      status,
      reason: '审批绑定的放行内容与已提交版本不一致，未确认关联。',
    };
  }
  if (text !== nightApprovalPayloadText(draft)) {
    return {
      linked: false,
      approved: false,
      status,
      reason: '当前草稿已变更，请重新提交放行审批。',
    };
  }
  if (link.payloadHash !== nightPayloadHash(text)) {
    return {
      linked: false,
      approved: false,
      status,
      reason: '放行内容校验值不一致，未确认关联。',
    };
  }
  return {
    linked: true,
    approved: status === 'approved',
    status,
    reason: '',
  };
}

export function nightReleaseBlockReason(
  night: NightOrderState | undefined,
  draft: NightShipmentDraft | null,
  verification: NightVerification | null,
): string | null {
  if (!draft) return '请选择一份可放行草稿。';
  if (!night) return '尚未载入夜间合成演练数据。';
  if (night.releases.some((release) => release.draftId === draft.id)) {
    return '该草稿已在本地登记放行。';
  }
  const approval = nightApprovalForDraft(night, draft.id);
  if (!approval) {
    return '尚未为当前草稿提交真实本地审批。';
  }
  if (
    !verification ||
    verification.draftId !== draft.id ||
    verification.approvalId !== approval.id
  ) {
    return '需先读取审批结果并确认关联。';
  }
  if (verification.status !== 'approved') {
    return '审批尚未通过，放行操作保持不可用。';
  }
  if (verification.payloadHash !== approval.payloadHash) {
    return '审批内容与当前草稿不一致，放行操作保持不可用。';
  }
  return null;
}

export function canRequestNightApproval(
  user: { roles: string[]; permissions?: string[] } | null | undefined,
) {
  if (!user) return false;
  if (user.permissions?.includes('approval.write')) return true;
  return user.roles.some((role) => APPROVAL_REQUEST_ROLES.has(role));
}

export function eligibleNightApprovers(members: ApiMember[], requesterId: string) {
  return members
    .filter(
      (member) =>
        member.id !== requesterId &&
        member.status !== 'disabled' &&
        member.roles.some((role) => APPROVER_ROLES.has(role)),
    )
    .sort(
      (left, right) =>
        left.displayName.localeCompare(right.displayName, 'zh-CN') ||
        left.id.localeCompare(right.id),
    );
}

export function isNightApproval(
  approval: Pick<ApiApproval, 'kind' | 'sourceType'> | null | undefined,
) {
  return (
    !!approval &&
    approval.kind === NIGHT_APPROVAL_KIND &&
    approval.sourceType === NIGHT_APPROVAL_SOURCE
  );
}
