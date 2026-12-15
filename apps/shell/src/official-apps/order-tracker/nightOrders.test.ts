import { describe, expect, it } from 'vitest';
import {
  MAX_NIGHT_APPROVALS,
  MAX_NIGHT_LINES,
  MAX_NIGHT_QUANTITY,
  NIGHT_APPROVAL_SOURCE,
  NIGHT_FIXTURE,
  NIGHT_STATE_SCHEMA,
  createNightApprovalLink,
  decodeNightOrderState,
  emptyNightOrder,
  inspectNightApproval,
  inspectNightLines,
  loadNightFixture,
  nightApprovalForDraft,
  nightApprovalPayload,
  nightApprovalPayloadText,
  nightDraftId,
  nightReleaseBlockReason,
  replaceNightApproval,
  upsertNightApproval,
  type NightOrderState,
  type NightShipmentDraft,
} from './nightOrders';
import { decodeOrders } from './orders';

function firstRun() {
  return loadNightFixture(emptyNightOrder());
}

function firstDraft(state: NightOrderState): NightShipmentDraft {
  const draft = state.drafts[0];
  if (!draft) throw new Error('expected a ready draft');
  return draft;
}

function clone(value: unknown): Record<string, unknown> {
  return JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
}

describe('night drill fixture', () => {
  it('receives stable source/event pairs, builds ready drafts and keeps deterministic warnings', () => {
    const loaded = firstRun();
    expect(loaded.result).toMatchObject({
      received: 7,
      ready: 2,
      blocked: 3,
      duplicate: 1,
      conflict: 1,
    });
    expect(loaded.night.receipts).toHaveLength(5);
    expect(loaded.night.drafts).toHaveLength(2);

    const stable = nightDraftId('NIGHT-WMS-01', 'EV-2401');
    expect(stable).toBe(nightDraftId('NIGHT-WMS-01', 'EV-2401'));
    expect(stable).toMatch(/^SHP-/);
    expect(stable.length).toBeLessThanOrEqual(80);
    expect(nightDraftId('NIGHT-WMS-01', 'EV-2404')).not.toBe(stable);

    const first = loaded.night.drafts.find((draft) => draft.sourceId === 'NIGHT-WMS-01');
    expect(first?.id).toBe(stable);
    expect(first?.references).toEqual({
      fixtureId: NIGHT_FIXTURE.id,
      sourceId: 'NIGHT-WMS-01',
      eventId: 'EV-2401',
    });
    expect(first?.checks.every((check) => check.result === 'ok')).toBe(true);

    const shortage = loaded.night.receipts.find((receipt) => receipt.eventId === 'EV-2402');
    expect(shortage?.warnings).toEqual([
      {
        code: 'insufficient_stock',
        sku: 'SKU-COFFEE-12',
        requested: 60,
        onHand: 48,
        message: '库存不足：SKU-COFFEE-12 需 60，现有 48。',
      },
    ]);

    const unknown = loaded.night.receipts.find((receipt) => receipt.eventId === 'EV-2403');
    expect(unknown?.warnings).toEqual([
      {
        code: 'unknown_sku',
        sku: 'SKU-GHOST-99',
        requested: 5,
        onHand: null,
        message: '未知 SKU：SKU-GHOST-99。',
      },
    ]);

    const zeroStock = loaded.night.receipts.find((receipt) => receipt.eventId === 'EV-2405');
    expect(zeroStock?.warnings[0]).toMatchObject({
      code: 'insufficient_stock',
      sku: 'SKU-MAT-02',
      requested: 1,
      onHand: 0,
    });
    expect(loaded.result.items.filter((item) => item.outcome === 'duplicate')).toHaveLength(1);
    expect(loaded.result.items.find((item) => item.outcome === 'conflict')?.note).toContain('冲突');
  });

  it('ignores a replay and preserves the original draft set', () => {
    const first = firstRun();
    const replay = loadNightFixture(first.night);
    expect(replay.result).toMatchObject({
      received: 7,
      ready: 0,
      blocked: 0,
      duplicate: 6,
      conflict: 1,
    });
    expect(replay.night.drafts).toEqual(first.night.drafts);
    expect(replay.night.receipts).toEqual(first.night.receipts);
    expect(replay.reset).toBe(false);
  });

  it('checks normal stock and sorts shortage before unknown SKU deterministically', () => {
    const normal = inspectNightLines(
      [{ sku: 'SKU-TEA-06', quantity: 20 }],
      NIGHT_FIXTURE.warehouse,
    );
    expect(normal.warnings).toEqual([]);
    expect(normal.checks).toEqual([{ sku: 'SKU-TEA-06', requested: 20, onHand: 20, result: 'ok' }]);

    const blocked = inspectNightLines(
      [
        { sku: 'SKU-GHOST-99', quantity: 5 },
        { sku: 'SKU-COFFEE-12', quantity: 60 },
      ],
      NIGHT_FIXTURE.warehouse,
    );
    expect(blocked.warnings.map((warning) => warning.message)).toEqual([
      '库存不足：SKU-COFFEE-12 需 60，现有 48。',
      '未知 SKU：SKU-GHOST-99。',
    ]);
    expect(blocked.checks.map((check) => [check.sku, check.result])).toEqual([
      ['SKU-COFFEE-12', 'insufficient_stock'],
      ['SKU-GHOST-99', 'unknown_sku'],
    ]);
  });
});

describe('night drill validation', () => {
  it('accepts a v1 order record without night data and round-trips a night subsection', () => {
    const legacy = decodeOrders({
      version: 1,
      ordersCsv: '',
      eventsCsv: '',
      asOf: '2026-12-04',
      followups: {},
    });
    expect('night' in legacy).toBe(false);

    const night = firstRun().night;
    const decoded = decodeOrders(
      clone({
        version: 1,
        ordersCsv: '',
        eventsCsv: '',
        asOf: '2026-12-04',
        followups: {},
        night,
      }),
    );
    expect(decoded.night?.drafts.map((draft) => draft.id)).toEqual(
      night.drafts.map((draft) => draft.id),
    );
    expect(decoded.night?.receipts).toHaveLength(5);
    expect(() => decodeNightOrderState(decoded.night)).not.toThrow();
  });

  it('rejects unbounded stock, invalid quantities and invalid persisted night state', () => {
    const loaded = firstRun();
    const overStock = clone(loaded.night);
    const warehouse = overStock.warehouse as Record<string, unknown>[];
    const firstWarehouse = warehouse[0];
    if (!firstWarehouse) throw new Error('expected warehouse line');
    warehouse[0] = { ...firstWarehouse, onHand: MAX_NIGHT_QUANTITY + 1 };
    expect(() => decodeNightOrderState(overStock)).toThrow('夜间值守演练数据格式有误');

    const overQuantity = clone(loaded.night);
    const drafts = overQuantity.drafts as Record<string, unknown>[];
    const firstDraftLines = (drafts[0]?.lines ?? []) as Record<string, unknown>[];
    const firstLine = firstDraftLines[0];
    if (!firstLine) throw new Error('expected draft line');
    firstDraftLines[0] = { ...firstLine, quantity: MAX_NIGHT_QUANTITY + 1 };
    expect(() => decodeNightOrderState(overQuantity)).toThrow('夜间值守演练数据格式有误');

    const duplicateWarehouse = {
      ...NIGHT_FIXTURE,
      warehouse: [
        { sku: 'SKU-COFFEE-12', name: '冷萃咖啡', onHand: 1 },
        { sku: 'SKU-COFFEE-12', name: '重复', onHand: 2 },
      ],
    };
    expect(() => loadNightFixture(emptyNightOrder(), duplicateWarehouse)).toThrow(
      '夜间合成夹具格式有误',
    );

    const tooManyLines = {
      ...NIGHT_FIXTURE,
      events: [
        {
          sequence: 1,
          sourceId: 'NIGHT-WMS-09',
          eventId: 'EV-9001',
          receivedAt: '2026-12-04T23:00',
          note: '超长',
          lines: Array.from({ length: MAX_NIGHT_LINES + 1 }, (_, index) => ({
            sku: `SKU-EXTRA-${index}`,
            quantity: 1,
          })),
        },
      ],
    };
    expect(() => loadNightFixture(emptyNightOrder(), tooManyLines)).toThrow('夜间合成夹具格式有误');

    const zeroQuantity = {
      ...NIGHT_FIXTURE,
      events: [
        {
          sequence: 1,
          sourceId: 'NIGHT-WMS-09',
          eventId: 'EV-9002',
          receivedAt: '2026-12-04T23:00',
          note: '零数量',
          lines: [{ sku: 'SKU-TEA-06', quantity: 0 }],
        },
      ],
    };
    expect(() => loadNightFixture(emptyNightOrder(), zeroQuantity)).toThrow('夜间合成夹具格式有误');
  });
});

describe('night approval binding', () => {
  const loaded = firstRun();
  const draft = firstDraft(loaded.night);
  const payloadText = nightApprovalPayloadText(draft);
  const approval = {
    id: 'approval-night-1',
    status: 'pending' as const,
    sourceType: NIGHT_APPROVAL_SOURCE,
    sourceId: draft.id,
    payload: JSON.parse(payloadText) as Record<string, unknown>,
  };

  it('stores exactly the reviewed payload and validates the approval read-back', () => {
    const link = createNightApprovalLink(approval, draft, '2026-12-05T00:00:00.000Z');
    if (!link) throw new Error('expected approval link');
    expect(link.reviewedPayload).toBe(payloadText);
    expect(link.payloadHash).toMatch(/^[0-9a-f]{8}$/);
    expect(link.draftId).toBe(draft.id);

    expect(inspectNightApproval(approval, link, draft)).toMatchObject({
      linked: true,
      approved: false,
      status: 'pending',
      reason: '',
    });
    expect(inspectNightApproval({ ...approval, status: 'approved' }, link, draft)).toMatchObject({
      linked: true,
      approved: true,
      status: 'approved',
    });
    expect(inspectNightApproval({ ...approval, status: 'rejected' }, link, draft)).toMatchObject({
      linked: true,
      approved: false,
      status: 'rejected',
    });

    const secondDraft = loaded.night.drafts[1];
    if (!secondDraft) throw new Error('expected second draft');
    expect(inspectNightApproval(approval, link, secondDraft).linked).toBe(false);
    expect(
      inspectNightApproval(
        { ...approval, payload: { ...approval.payload, sourceId: 'OTHER-SOURCE' } },
        link,
        draft,
      ),
    ).toMatchObject({ linked: false });
  });

  it('keeps release locked before read-back and after rejection, and opens after approval', () => {
    const link = createNightApprovalLink(approval, draft, '2026-12-05T00:00:00.000Z');
    if (!link) throw new Error('expected approval link');
    const pendingNight = { ...loaded.night, approvals: [link] };
    const approvedLink = { ...link, status: 'approved' as const };
    const approvedNight = { ...loaded.night, approvals: [approvedLink] };
    const approvedVerification = {
      draftId: draft.id,
      approvalId: link.id,
      status: 'approved' as const,
      payloadHash: link.payloadHash,
    };

    expect(nightReleaseBlockReason(loaded.night, draft, null)).toBe(
      '尚未为当前草稿提交真实本地审批。',
    );
    expect(nightReleaseBlockReason(pendingNight, draft, null)).toBe('需先读取审批结果并确认关联。');
    expect(
      nightReleaseBlockReason(pendingNight, draft, {
        ...approvedVerification,
        status: 'rejected',
      }),
    ).toBe('审批尚未通过，放行操作保持不可用。');
    expect(nightReleaseBlockReason(approvedNight, draft, approvedVerification)).toBeNull();

    const releaseNight = {
      ...approvedNight,
      releases: [
        {
          draftId: draft.id,
          approvalId: link.id,
          at: '2026-12-05T00:00:00.000Z',
          mode: 'local_drill_only' as const,
        },
      ],
    };
    expect(nightReleaseBlockReason(releaseNight, draft, approvedVerification)).toBe(
      '该草稿已在本地登记放行。',
    );
    expect(() => decodeNightOrderState(releaseNight)).not.toThrow();

    const badHash = { ...link, payloadHash: '00000000' };
    expect(() => decodeNightOrderState({ ...loaded.night, approvals: [badHash] })).toThrow(
      '夜间值守演练数据格式有误',
    );
  });

  it('serializes the exact draft identity, checks and no-execution marker in the payload', () => {
    const payload = nightApprovalPayload(draft);
    expect(payload).toMatchObject({
      schema: 1,
      draftId: draft.id,
      fixtureId: draft.references.fixtureId,
      sourceId: draft.sourceId,
      eventId: draft.eventId,
      execution: 'none',
    });
    expect(payload.lines).toEqual(draft.lines);
    expect(payload.checks).toEqual(draft.checks);
  });
});

describe('night approval ledger', () => {
  const loaded = firstRun();
  const [draftA, draftB] = loaded.night.drafts;
  if (!draftA || !draftB) throw new Error('expected two fixture drafts');

  function makeLink(
    draft: NightShipmentDraft,
    status: 'draft' | 'pending' | 'approved' | 'rejected' | 'cancelled',
    id: string,
  ) {
    const link = createNightApprovalLink(
      {
        id,
        status,
        sourceType: NIGHT_APPROVAL_SOURCE,
        sourceId: draft.id,
        payload: nightApprovalPayload(draft) as unknown as Record<string, unknown>,
      },
      draft,
      '2026-12-05T00:00:00.000Z',
    );
    if (!link) throw new Error('expected approval link');
    return link;
  }

  it('keeps draft A approval and release valid after draft B gets its own approval', () => {
    const linkA = makeLink(draftA, 'approved', 'approval-a');
    const linkB = makeLink(draftB, 'pending', 'approval-b');
    const state = {
      ...loaded.night,
      approvals: [linkA, linkB],
      releases: [
        {
          draftId: draftA.id,
          approvalId: linkA.id,
          at: '2026-12-05T00:00:00.000Z',
          mode: 'local_drill_only' as const,
        },
      ],
    };

    const decoded = decodeNightOrderState(clone(state));
    expect(decoded.schema).toBe(NIGHT_STATE_SCHEMA);
    expect(decoded.approvals.map((entry) => [entry.draftId, entry.id])).toEqual([
      [draftA.id, 'approval-a'],
      [draftB.id, 'approval-b'],
    ]);
    expect(decoded.releases).toHaveLength(1);
    expect(nightApprovalForDraft(decoded, draftA.id)?.id).toBe('approval-a');
    expect(nightApprovalForDraft(decoded, draftB.id)?.id).toBe('approval-b');
    expect(nightReleaseBlockReason(decoded, draftB, null)).toBe('需先读取审批结果并确认关联。');
  });

  it('migrates a schema 1 single-approval payload into the per-draft ledger', () => {
    const linkA = makeLink(draftA, 'approved', 'approval-legacy');
    const legacy = clone({
      ...loaded.night,
      schema: 1,
      approval: linkA,
      releases: [
        {
          draftId: draftA.id,
          approvalId: linkA.id,
          at: '2026-12-05T00:00:00.000Z',
          mode: 'local_drill_only',
        },
      ],
    });
    delete legacy.approvals;

    const decoded = decodeOrders({
      version: 1,
      ordersCsv: '',
      eventsCsv: '',
      asOf: '2026-12-04',
      followups: {},
      night: legacy,
    }).night;
    if (!decoded) throw new Error('expected migrated night state');
    expect(decoded.schema).toBe(NIGHT_STATE_SCHEMA);
    expect(decoded.approvals).toEqual([linkA]);
    expect(decoded.releases).toHaveLength(1);

    const emptyLegacy = clone({ ...loaded.night, schema: 1, approval: null });
    delete emptyLegacy.approvals;
    const emptyDecoded = decodeOrders({
      version: 1,
      ordersCsv: '',
      eventsCsv: '',
      asOf: '2026-12-04',
      followups: {},
      night: emptyLegacy,
    }).night;
    expect(emptyDecoded?.approvals).toEqual([]);
  });

  it('rejects duplicate, unbounded and mismatched approval references', () => {
    const linkA = makeLink(draftA, 'approved', 'approval-a');
    const linkB = makeLink(draftB, 'pending', 'approval-b');

    expect(() => decodeNightOrderState({ ...loaded.night, approvals: [linkA, linkA] })).toThrow(
      '夜间值守演练数据格式有误',
    );
    expect(() =>
      decodeNightOrderState({
        ...loaded.night,
        approvals: [linkA, { ...linkA, id: 'approval-a-second' }],
      }),
    ).toThrow('夜间值守演练数据格式有误');
    expect(() =>
      decodeNightOrderState({
        ...loaded.night,
        approvals: Array.from({ length: MAX_NIGHT_APPROVALS + 1 }, () => linkA),
      }),
    ).toThrow('夜间值守演练数据格式有误');
    expect(() =>
      decodeNightOrderState({
        ...loaded.night,
        approvals: [linkA, linkB],
        releases: [
          {
            draftId: draftA.id,
            approvalId: linkB.id,
            at: '2026-12-05T00:00:00.000Z',
            mode: 'local_drill_only',
          },
        ],
      }),
    ).toThrow('夜间值守演练数据格式有误');
    expect(() =>
      decodeNightOrderState({
        ...loaded.night,
        approvals: [linkA],
        releases: [
          {
            draftId: draftA.id,
            approvalId: 'approval-missing',
            at: '2026-12-05T00:00:00.000Z',
            mode: 'local_drill_only',
          },
        ],
      }),
    ).toThrow('夜间值守演练数据格式有误');
  });

  it('replaces one stable approval per draft on upsert and read-back', () => {
    const pending = makeLink(draftA, 'pending', 'approval-a');
    const upserted = upsertNightApproval(loaded.night, pending);
    expect(nightApprovalForDraft(upserted, draftA.id)).toEqual(pending);

    const approved = { ...pending, status: 'approved' as const };
    const refreshed = replaceNightApproval(upserted, approved);
    expect(refreshed.approvals).toHaveLength(1);
    expect(nightApprovalForDraft(refreshed, draftA.id)?.status).toBe('approved');

    const resubmitted = upsertNightApproval(upserted, {
      ...pending,
      id: 'approval-a-next',
      status: 'pending',
    });
    expect(resubmitted.approvals).toHaveLength(1);
    expect(nightApprovalForDraft(resubmitted, draftA.id)?.id).toBe('approval-a-next');
    expect(() => decodeNightOrderState(resubmitted)).not.toThrow();
  });
});
