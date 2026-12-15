import {
  AlertTriangle,
  ClipboardCheck,
  Inbox,
  Moon,
  PackageCheck,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { useEffect, useId, useMemo, useState } from 'react';
import { api, ApiError, type ApiApproval, type ApiMember } from '../../api/client';
import { roleLabel } from '../../session/roles';
import { useSessionStore } from '../../session/sessionStore';
import {
  NIGHT_APPROVAL_KIND,
  NIGHT_APPROVAL_SOURCE,
  NIGHT_FIXTURE,
  canRequestNightApproval,
  createNightApprovalLink,
  eligibleNightApprovers,
  emptyNightOrder,
  inspectNightApproval,
  isNightApproval,
  loadNightFixture,
  nightApprovalForDraft,
  nightApprovalPayload,
  nightApprovalPayloadMatches,
  nightApprovalPayloadText,
  nightApprovalStatusLabel,
  nightCheckLabel,
  nightReleaseBlockReason,
  replaceNightApproval,
  upsertNightApproval,
  type NightApprovalLink,
  type NightOrderState,
  type NightReceiveResult,
  type NightShipmentDraft,
  type NightVerification,
} from './nightOrders';

type NightViewProps = {
  night: NightOrderState | undefined;
  revision: number | null;
  dirty: boolean;
  busy: boolean;
  onChange: (next: NightOrderState | undefined) => void;
};

type Notice = { kind: 'info' | 'success' | 'warning' | 'error'; text: string };

function errorMessage(error: unknown) {
  if (error instanceof ApiError) {
    if (error.status === 401) return '登录已过期，请重新登录。';
    if (error.status === 403) return '当前角色没有审批操作权限。';
    return error.message;
  }
  return error instanceof Error ? error.message : '请求失败，请稍后重试。';
}

function noticeRole(notice: Notice) {
  return notice.kind === 'error' || notice.kind === 'warning' ? 'alert' : 'status';
}

function submissionOutcomeUnknown(error: unknown) {
  return (
    error instanceof ApiError &&
    (error.status === 0 || error.status === 408 || error.status === 409 || error.status >= 500)
  );
}

export default function NightView({ night, revision, dirty, busy, onChange }: NightViewProps) {
  const headingId = useId();
  const warehouseId = useId();
  const draftsId = useId();
  const [selectedId, setSelectedId] = useState('');
  const [batch, setBatch] = useState<NightReceiveResult | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [candidates, setCandidates] = useState<ApiMember[] | null>(null);
  const [approverId, setApproverId] = useState('');
  const [approvalBusy, setApprovalBusy] = useState(false);
  const [approvalNotice, setApprovalNotice] = useState<Notice | null>(null);
  const [verification, setVerification] = useState<NightVerification | null>(null);
  const [inbox, setInbox] = useState<ApiApproval[]>([]);
  const [inboxLoaded, setInboxLoaded] = useState(false);
  const [inboxBusy, setInboxBusy] = useState(false);
  const [inboxNotice, setInboxNotice] = useState<Notice | null>(null);
  const token = useSessionStore((session) => session.token);
  const user = useSessionStore((session) => session.user);

  const active = useMemo(() => {
    if (!night?.drafts.length) return null;
    return night.drafts.find((draft) => draft.id === selectedId) ?? night.drafts[0] ?? null;
  }, [night, selectedId]);
  const activeId = active?.id ?? '';
  const linkedApproval = active ? nightApprovalForDraft(night, active.id) : null;
  const approvalId = linkedApproval?.id ?? '';

  useEffect(() => {
    setVerification(null);
  }, [activeId, approvalId]);

  useEffect(() => {
    if (!token || !user || !canRequestNightApproval(user)) {
      setInbox([]);
      setInboxLoaded(false);
      setInboxBusy(false);
      return;
    }
    let cancelled = false;
    setInboxBusy(true);
    setInboxNotice(null);
    void api
      .approvals(token, user.orgId, {
        scope: 'mine',
        status: 'pending',
        kind: NIGHT_APPROVAL_KIND,
        limit: 20,
      })
      .then((result) => {
        if (cancelled) return;
        setInbox(result.items.filter(isNightApproval));
        setInboxLoaded(true);
        setInboxBusy(false);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setInboxLoaded(true);
        setInboxBusy(false);
        setInboxNotice({ kind: 'warning', text: `读取审批收件箱失败：${errorMessage(error)}` });
      });
    return () => {
      cancelled = true;
    };
  }, [token, user]);

  const warehouse = night?.warehouse ?? NIGHT_FIXTURE.warehouse;
  const releaseBlock = nightReleaseBlockReason(night, active, verification);
  const release = active ? night?.releases.find((entry) => entry.draftId === active.id) : undefined;
  const canRequest = canRequestNightApproval(user);
  const roleText = user ? `${roleLabel(user.roles)} · ${user.orgId}` : '登录状态不可用';

  function change(next: NightOrderState | undefined) {
    setConfirmClear(false);
    setVerification(null);
    onChange(next);
  }

  function attachApproval(link: NightApprovalLink) {
    if (!night) return;
    change(upsertNightApproval(night, link));
  }

  function findCreatedApproval(draft: NightShipmentDraft) {
    if (!token || !user) return Promise.resolve(null);
    const authToken = token;
    const authUser = user;
    const limit = 200;
    const maxScanned = 1_000;
    return (async () => {
      let offset = 0;
      let total = Number.POSITIVE_INFINITY;
      while (offset < total && offset < maxScanned) {
        const page = await api.approvals(authToken, authUser.orgId, {
          scope: 'created',
          kind: NIGHT_APPROVAL_KIND,
          limit,
          offset,
        });
        total = page.total;
        for (const candidate of page.items) {
          if (
            candidate.kind === NIGHT_APPROVAL_KIND &&
            candidate.sourceType === NIGHT_APPROVAL_SOURCE &&
            candidate.sourceId === draft.id &&
            nightApprovalPayloadMatches(candidate.payload, draft)
          ) {
            return candidate;
          }
        }
        if (page.items.length === 0) break;
        offset += page.items.length;
      }
      return null;
    })();
  }

  function loadFixture() {
    setNotice(null);
    setConfirmClear(false);
    setApprovalNotice(null);
    setCandidates(null);
    setApproverId('');
    try {
      const loaded = loadNightFixture(night ?? emptyNightOrder(), NIGHT_FIXTURE);
      change(loaded.night);
      setBatch(loaded.result);
      setNotice({
        kind: loaded.result.blocked || loaded.result.conflict ? 'warning' : 'success',
        text: loaded.reset
          ? `已载入 ${NIGHT_FIXTURE.label}。夹具库存变化，旧演练结果已重置，并重新处理 ${loaded.result.received} 条事件。`
          : `已处理 ${loaded.result.received} 条合成事件：可放行 ${loaded.result.ready}，已阻断 ${loaded.result.blocked}，重复忽略 ${loaded.result.duplicate}，冲突未接收 ${loaded.result.conflict}。`,
      });
    } catch (error) {
      setNotice({ kind: 'error', text: errorMessage(error) });
    }
  }

  function clearNight() {
    if (!confirmClear) {
      setConfirmClear(true);
      setNotice({
        kind: 'info',
        text: '再次点击「确认清空演练数据」只会从当前草稿移除夜间演练，订单追踪资料不受影响。',
      });
      return;
    }
    change(undefined);
    setBatch(null);
    setSelectedId('');
    setApprovalNotice(null);
    setCandidates(null);
    setApproverId('');
    setNotice({
      kind: 'success',
      text: '已从当前编辑中移除夜间演练数据，保存后生效；订单追踪资料未改变。',
    });
    setConfirmClear(false);
  }

  async function prepareApproval() {
    if (!token || !user) {
      setApprovalNotice({ kind: 'error', text: '登录状态不可用，无法读取审批人。' });
      return;
    }
    setApprovalBusy(true);
    setApprovalNotice(null);
    try {
      const { items } = await api.members(token, user.orgId);
      const eligible = eligibleNightApprovers(items, user.id);
      setCandidates(eligible);
      setApproverId(eligible[0]?.id ?? '');
      if (!eligible.length) {
        setApprovalNotice({
          kind: 'warning',
          text: '没有可指派的其他 owner/admin/viewer 成员。真实审批未提交；请核对下方本地演示审批草稿，外部/角色后端仍待确认。',
        });
      } else {
        setApprovalNotice({
          kind: 'info',
          text: `已读取 ${eligible.length} 位可审批成员。提交的是真实本地 OS 审批，不会发送外部通知。`,
        });
      }
    } catch (error) {
      setCandidates([]);
      setApprovalNotice({
        kind: 'error',
        text: `读取审批人失败：${errorMessage(error)}。真实审批未提交，未执行任何外部操作。`,
      });
    } finally {
      setApprovalBusy(false);
    }
  }

  async function submitApproval() {
    if (!active || !night) return;
    if (!token || !user) {
      setApprovalNotice({ kind: 'error', text: '登录状态不可用，无法提交审批。' });
      return;
    }
    if (linkedApproval) {
      setApprovalNotice({
        kind: 'info',
        text: `当前草稿已关联审批 ${linkedApproval.id}，不会重复创建。请读取或继续该审批。`,
      });
      return;
    }
    if (!approverId) {
      setApprovalNotice({ kind: 'warning', text: '请选择一位可审批成员后再提交。' });
      return;
    }
    setApprovalBusy(true);
    setApprovalNotice(null);
    let created: ApiApproval | null = null;
    let attached: NightApprovalLink | null = null;
    const authToken = token;
    const authUser = user;
    const draft = active;

    const submitExisting = async (approvalId: string) => {
      const submitted = await api.submitApproval(authToken, authUser.orgId, approvalId);
      const nextLink = createNightApprovalLink(submitted, draft, new Date().toISOString());
      if (!nextLink) {
        throw new Error('审批返回的来源或放行内容与当前草稿不一致，未建立关联。');
      }
      attachApproval(nextLink);
      return { approval: submitted, link: nextLink };
    };

    try {
      // Check the caller's own approvals for an exact canonical match before
      // creating anything. This resumes a stable id after an unknown response.
      let existing: ApiApproval | null;
      try {
        existing = await findCreatedApproval(active);
      } catch (error) {
        setApprovalNotice({
          kind: 'error',
          text: `无法确认是否已有同一草稿的审批：${errorMessage(error)}。为避免重复创建，本次未发起新的审批；请稍后重试或到审批中心核对。未执行任何外部操作。`,
        });
        return;
      }
      if (existing) {
        created = existing;
        const link = createNightApprovalLink(existing, active, new Date().toISOString());
        if (!link) {
          throw new Error('审批返回的来源或放行内容与当前草稿不一致，未建立关联。');
        }
        attached = link;
        attachApproval(link);
        if (existing.status === 'draft') {
          const submitted = await submitExisting(existing.id);
          created = submitted.approval;
          attached = submitted.link;
          setApprovalNotice({
            kind: 'success',
            text: `已继续提交既有本地审批 ${submitted.approval.id}，状态：${nightApprovalStatusLabel[submitted.approval.status]}。未创建第二个审批，不会发送外部通知。`,
          });
        } else {
          setApprovalNotice({
            kind: 'info',
            text: `已找到同一草稿的既有审批 ${existing.id}（${nightApprovalStatusLabel[existing.status]}），未重复创建。审批人处理后请回来读取结果。`,
          });
        }
        return;
      }

      let approval = await api.createApproval(authToken, authUser.orgId, {
        kind: NIGHT_APPROVAL_KIND,
        title: `夜间演练放行 · ${active.id}`,
        summary: `合成演练草稿 ${active.id}，来源 ${active.sourceId}/${active.eventId}。仅登记本地演练，不执行外部作业。`,
        mode: 'any',
        sourceType: NIGHT_APPROVAL_SOURCE,
        sourceId: active.id,
        payload: nightApprovalPayload(active) as unknown as Record<string, unknown>,
        approvers: [approverId],
        submit: true,
      });
      created = approval;
      const link = createNightApprovalLink(approval, active, new Date().toISOString());
      if (!link) {
        throw new Error('审批返回的来源或放行内容与当前草稿不一致，未建立关联。');
      }
      // Attach the validated approval before any separate submit so an uncertain
      // submit can always resume the same stable approval id.
      attached = link;
      attachApproval(link);
      if (approval.status === 'draft') {
        const submitted = await submitExisting(approval.id);
        approval = submitted.approval;
        created = submitted.approval;
        attached = submitted.link;
      }
      setApprovalNotice({
        kind: 'success',
        text: `已提交真实本地审批 ${approval.id}，状态：${nightApprovalStatusLabel[approval.status]}。不会发送外部通知；审批人处理后请回来读取结果。`,
      });
    } catch (error) {
      const uncertain = submissionOutcomeUnknown(error);
      if (attached) {
        setApprovalNotice({
          kind: 'error',
          text: uncertain
            ? `审批 ${attached.id} 已创建并记录为当前草稿的审批，但提交结果未确认：${errorMessage(error)}。网络中断或服务端错误可能发生在写入之后；请稍后读取审批结果核对，核对前不要重复提交。未执行任何外部操作。`
            : `审批 ${attached.id} 已创建并记录为当前草稿的审批，但提交未完成：${errorMessage(error)}。可使用「提交已创建审批」继续同一审批，不会创建第二个审批；未执行任何外部操作。`,
        });
      } else if (created) {
        setApprovalNotice({
          kind: 'error',
          text: uncertain
            ? `审批 ${created.id} 已创建，但结果未确认：${errorMessage(error)}。网络中断或服务端错误可能发生在写入之后；请到审批中心或本应用审批收件箱核对状态，核对前不要重复提交。未执行任何外部操作。`
            : `审批 ${created.id} 已创建，但未能建立关联：${errorMessage(error)}。请到审批中心核对状态后再处理，未执行任何外部操作。`,
        });
      } else if (uncertain) {
        setApprovalNotice({
          kind: 'error',
          text: `审批提交结果未确认：${errorMessage(error)}。网络中断或服务端错误可能发生在写入之后；请到审批中心或本应用审批收件箱核对是否已创建，核对前不要重复提交。未执行任何外部操作。`,
        });
      } else {
        setApprovalNotice({
          kind: 'error',
          text: `真实审批未提交：${errorMessage(error)}。请核对下方本地演示审批草稿；外部/角色后端仍待确认，未执行任何外部操作。`,
        });
      }
    } finally {
      setApprovalBusy(false);
    }
  }

  async function submitCreatedApproval() {
    if (!active || !night || !linkedApproval || linkedApproval.status !== 'draft') return;
    if (!token || !user) {
      setApprovalNotice({ kind: 'error', text: '登录状态不可用，无法提交审批。' });
      return;
    }
    setApprovalBusy(true);
    setApprovalNotice(null);
    try {
      let current: ApiApproval;
      try {
        current = await api.approval(token, user.orgId, linkedApproval.id);
      } catch (error) {
        setApprovalNotice({
          kind: 'error',
          text: `读取审批 ${linkedApproval.id} 状态失败：${errorMessage(error)}。为避免重复提交，本次未再次提交；请稍后重试同一审批。`,
        });
        return;
      }
      const inspection = inspectNightApproval(current, linkedApproval, active);
      if (!inspection.linked) {
        setApprovalNotice({ kind: 'error', text: inspection.reason });
        return;
      }
      if (current.status !== 'draft') {
        const refreshed = {
          ...linkedApproval,
          status: current.status,
          verifiedAt: new Date().toISOString(),
        };
        change(replaceNightApproval(night, refreshed));
        setApprovalNotice({
          kind: current.status === 'rejected' ? 'warning' : 'info',
          text: `审批 ${current.id} 已是${nightApprovalStatusLabel[current.status]}，未重复提交。`,
        });
        return;
      }
      try {
        const submitted = await api.submitApproval(token, user.orgId, linkedApproval.id);
        const nextLink = createNightApprovalLink(submitted, active, new Date().toISOString());
        if (!nextLink) {
          throw new Error('审批返回的来源或放行内容与当前草稿不一致，未建立关联。');
        }
        change(replaceNightApproval(night, nextLink));
        setApprovalNotice({
          kind: 'success',
          text: `已提交既有本地审批 ${submitted.id}，状态：${nightApprovalStatusLabel[submitted.status]}。未创建第二个审批，不会发送外部通知。`,
        });
      } catch (error) {
        setApprovalNotice({
          kind: 'error',
          text: submissionOutcomeUnknown(error)
            ? `审批 ${linkedApproval.id} 的提交结果未确认：${errorMessage(error)}。网络中断或服务端错误可能发生在写入之后；请稍后读取审批结果核对，核对前不要重复提交。`
            : `审批 ${linkedApproval.id} 未能提交：${errorMessage(error)}。该稳定编号已保留，可稍后继续同一审批，未创建第二个审批。`,
        });
      }
    } finally {
      setApprovalBusy(false);
    }
  }

  async function readBackApproval() {
    if (!active || !linkedApproval) {
      setApprovalNotice({ kind: 'warning', text: '当前草稿没有已提交的审批引用。' });
      return;
    }
    if (!token || !user) {
      setApprovalNotice({ kind: 'error', text: '登录状态不可用，无法读取审批结果。' });
      return;
    }
    setApprovalBusy(true);
    setApprovalNotice(null);
    try {
      const approval = await api.approval(token, user.orgId, linkedApproval.id);
      const inspection = inspectNightApproval(approval, linkedApproval, active);
      if (!inspection.linked) {
        setVerification(null);
        setApprovalNotice({ kind: 'error', text: inspection.reason });
        return;
      }
      const nextLink = {
        ...linkedApproval,
        status: approval.status,
        verifiedAt: new Date().toISOString(),
      };
      if (night) change(replaceNightApproval(night, nextLink));
      if (inspection.approved) {
        setVerification({
          draftId: active.id,
          approvalId: approval.id,
          status: approval.status,
          payloadHash: linkedApproval.payloadHash,
        });
        setApprovalNotice({
          kind: 'success',
          text: '审批已通过，且已读取并核对放行内容。可在本轮会话登记本地演练放行。',
        });
      } else {
        setVerification(null);
        setApprovalNotice({
          kind: inspection.status === 'rejected' ? 'error' : 'warning',
          text:
            inspection.status === 'rejected'
              ? '审批已驳回，放行操作保持不可用；未执行任何外部操作。'
              : `审批状态：${nightApprovalStatusLabel[inspection.status]}，放行操作保持不可用。`,
        });
      }
    } catch (error) {
      setVerification(null);
      setApprovalNotice({
        kind: 'error',
        text: `读取审批结果失败：${errorMessage(error)}。放行操作保持不可用。`,
      });
    } finally {
      setApprovalBusy(false);
    }
  }

  function recordRelease() {
    if (!night || !active) return;
    const reason = nightReleaseBlockReason(night, active, verification);
    if (reason) {
      setApprovalNotice({ kind: 'warning', text: reason });
      return;
    }
    const approval = nightApprovalForDraft(night, active.id);
    if (!approval) return;
    change({
      ...night,
      releases: [
        ...night.releases,
        {
          draftId: active.id,
          approvalId: approval.id,
          at: new Date().toISOString(),
          mode: 'local_drill_only',
        },
      ],
    });
    setApprovalNotice({
      kind: 'success',
      text: '已在本地登记演练放行。未调用 ERP、库存或支付接口；请保存订单工作台以保留记录。',
    });
  }

  async function refreshInbox() {
    if (!token || !user) return;
    setInboxBusy(true);
    try {
      const result = await api.approvals(token, user.orgId, {
        scope: 'mine',
        status: 'pending',
        kind: NIGHT_APPROVAL_KIND,
        limit: 20,
      });
      setInbox(result.items.filter(isNightApproval));
      setInboxLoaded(true);
    } catch (error) {
      setInboxNotice({ kind: 'warning', text: `读取审批收件箱失败：${errorMessage(error)}` });
    } finally {
      setInboxBusy(false);
    }
  }

  async function decideInbox(approval: ApiApproval, action: 'approve' | 'reject') {
    if (!token || !user || !approval.canDecide) return;
    setInboxBusy(true);
    setInboxNotice(null);
    try {
      const result =
        action === 'approve'
          ? await api.approveApproval(token, user.orgId, approval.id)
          : await api.rejectApproval(token, user.orgId, approval.id);
      setInbox((current) => current.filter((item) => item.id !== result.id));
      setInboxNotice({
        kind: 'success',
        text: `已${action === 'approve' ? '批准' : '驳回'}审批 ${result.id}（${
          nightApprovalStatusLabel[result.status]
        }）。申请人需自行读取审批结果；未发送外部通知。`,
      });
      await refreshInbox();
    } catch (error) {
      setInboxNotice({
        kind: 'error',
        text: `审批决定失败：${errorMessage(error)}。未执行任何外部操作。`,
      });
    } finally {
      setInboxBusy(false);
    }
  }

  return (
    <section className="night-view" aria-labelledby={headingId}>
      <div className="night-hero">
        <div className="night-title">
          <Moon size={27} aria-hidden="true" />
          <div>
            <h2 id={headingId}>夜间值守演练</h2>
            <p>
              用固定合成夹具预演夜间接单、库存核对和放行审批。演练数据只写入当前账号的官方应用存档，不连接外部系统。
            </p>
          </div>
        </div>
        <span className="night-badge">本地合成 · 无外部执行</span>
      </div>

      <div className="night-toolbar">
        <button type="button" onClick={loadFixture} disabled={busy}>
          <ClipboardCheck size={15} aria-hidden="true" /> 载入夜间合成夹具
        </button>
        <button
          type="button"
          className={confirmClear ? 'night-danger' : undefined}
          onClick={clearNight}
          disabled={busy || !night}
        >
          <Trash2 size={15} aria-hidden="true" />{' '}
          {confirmClear ? '确认清空演练数据' : '清空演练数据'}
        </button>
        <span className="night-fixture">
          夹具 {NIGHT_FIXTURE.id} · {NIGHT_FIXTURE.events.length} 条事件 ·{' '}
          {NIGHT_FIXTURE.warehouse.length} 个 SKU
        </span>
      </div>

      <section className="night-runtime" aria-label="运行状态">
        <div>
          <span>演练数据</span>
          <strong>本地合成</strong>
          <small>保存在当前账号的应用存档</small>
        </div>
        <div>
          <span>实际运行态</span>
          <strong>未接入外部系统</strong>
          <small>不调用 ERP、库存、支付或通知接口</small>
        </div>
        <div>
          <span>应用存档修订</span>
          <strong>{revision ?? '尚未保存'}</strong>
          <small>{dirty ? '有未保存的更改' : '当前编辑与已保存版本一致'}</small>
        </div>
        <div>
          <span>账号与租户</span>
          <strong>{user?.displayName ?? '未登录'}</strong>
          <small>{roleText}</small>
        </div>
      </section>

      {notice && (
        <div className={`night-notice night-notice-${notice.kind}`} role={noticeRole(notice)}>
          <p>{notice.text}</p>
        </div>
      )}

      <div className="night-grid">
        <section className="night-panel" aria-label="仓库库存">
          <div className="night-section-head">
            <h3 id={warehouseId}>仓库库存（合成夹具）</h3>
            <span className="night-count">{warehouse.length} 个 SKU</span>
          </div>
          <div className="night-table-wrap">
            <table className="night-table" aria-labelledby={warehouseId}>
              <thead>
                <tr>
                  <th scope="col">SKU</th>
                  <th scope="col">名称</th>
                  <th scope="col">现有库存</th>
                </tr>
              </thead>
              <tbody>
                {warehouse.map((line) => (
                  <tr key={line.sku}>
                    <td>
                      <code>{line.sku}</code>
                    </td>
                    <td>{line.name}</td>
                    <td className="night-number">{line.onHand}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="night-panel" aria-label="接单回执">
          <div className="night-section-head">
            <h3>接单回执</h3>
            <span className="night-count">{night?.receipts.length ?? 0} 条已接收</span>
          </div>
          {batch && (
            <div
              className="night-batch"
              role={batch.blocked || batch.conflict ? 'alert' : 'status'}
            >
              <p>
                收到 {batch.received} 条事件：可放行 {batch.ready}，已阻断 {batch.blocked}，重复忽略{' '}
                {batch.duplicate}，冲突未接收 {batch.conflict}。
              </p>
              {batch.items.some(
                (item) => item.outcome === 'duplicate' || item.outcome === 'conflict',
              ) && (
                <ul>
                  {batch.items
                    .filter((item) => item.outcome === 'duplicate' || item.outcome === 'conflict')
                    .map((item, index) => (
                      <li key={`${item.sourceId}-${item.eventId}-${item.outcome}-${index}`}>
                        {item.note}
                      </li>
                    ))}
                </ul>
              )}
            </div>
          )}
          {night?.receipts.length ? (
            <ul className="night-receipts">
              {night.receipts.map((receipt) => (
                <li key={`${receipt.sourceId}-${receipt.eventId}`}>
                  <div className="night-receipt-head">
                    <strong>
                      {receipt.sourceId}/{receipt.eventId}
                    </strong>
                    <span className="night-status" data-outcome={receipt.outcome}>
                      {receipt.outcome === 'ready' ? '收到并可放行' : '收到但已阻断'}
                    </span>
                  </div>
                  <p className="night-muted">
                    {receipt.receivedAt} · {receipt.note || '无备注'}
                    {receipt.draftId ? ` · 草稿 ${receipt.draftId}` : ''}
                  </p>
                  {receipt.warnings.length > 0 && (
                    <ul className="night-warnings">
                      {receipt.warnings.map((warning) => (
                        <li key={`${warning.code}-${warning.sku}`}>
                          <AlertTriangle size={14} aria-hidden="true" /> {warning.message}
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="night-empty">
              {batch
                ? '本批事件未生成可放行草稿或可保留回执。'
                : '尚未载入夜间合成演练。点击上方按钮接单。'}
            </p>
          )}
        </section>
      </div>

      <section className="night-panel" aria-label="待放行草稿">
        <div className="night-section-head">
          <h3 id={draftsId}>待放行草稿</h3>
          <span className="night-count">{night?.drafts.length ?? 0} 份</span>
        </div>
        {night?.drafts.length ? (
          <ul className="night-drafts">
            {night.drafts.map((draft) => (
              <li key={draft.id}>
                <button
                  type="button"
                  aria-pressed={active?.id === draft.id}
                  aria-label={`查看放行草稿 ${draft.id}`}
                  onClick={() => {
                    setSelectedId(draft.id);
                    setApprovalNotice(null);
                  }}
                >
                  <span>
                    <strong>{draft.id}</strong>
                    <small>
                      {draft.references.sourceId}/{draft.references.eventId} · {draft.lines.length}{' '}
                      个 SKU · {draft.lines.reduce((total, line) => total + line.quantity, 0)} 件
                    </small>
                  </span>
                  <span className="night-status" data-outcome="ready">
                    可放行
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="night-empty">
            没有可放行草稿。库存不足或未知 SKU 的事件会被阻断并保留回执。
          </p>
        )}
      </section>

      {active && (
        <section className="night-panel night-draft-detail" aria-label="草稿详情">
          <div className="night-detail-head">
            <PackageCheck size={24} aria-hidden="true" />
            <div>
              <h3>{active.id}</h3>
              <p>
                来源 {active.references.sourceId}/{active.references.eventId} · 夹具{' '}
                {active.references.fixtureId} · {active.receivedAt}
              </p>
            </div>
          </div>
          <div className="night-table-wrap">
            <table className="night-table">
              <thead>
                <tr>
                  <th scope="col">SKU</th>
                  <th scope="col">需求</th>
                  <th scope="col">现有</th>
                  <th scope="col">核对</th>
                </tr>
              </thead>
              <tbody>
                {active.checks.map((check) => (
                  <tr key={check.sku}>
                    <td>
                      <code>{check.sku}</code>
                    </td>
                    <td className="night-number">{check.requested}</td>
                    <td className="night-number">{check.onHand ?? '未登记'}</td>
                    <td>
                      <span className="night-status" data-outcome={check.result}>
                        {nightCheckLabel[check.result]}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <section className="night-approval" aria-label="放行审批">
            <div className="night-section-head">
              <h3>
                <ShieldCheck size={18} aria-hidden="true" /> 放行审批
              </h3>
              <span className="night-note">真实本地 OS 审批 · 无外部通知</span>
            </div>
            <p className="night-muted">
              审批通过前不会解锁放行登记。审批载荷与下方草稿身份和内容严格绑定；读取结果时会再次核对来源和载荷。
            </p>

            {linkedApproval ? (
              <div className="night-approval-link">
                <p>
                  审批编号 <code>{linkedApproval.id}</code> · 状态{' '}
                  <span className="night-status" data-status={linkedApproval.status}>
                    {nightApprovalStatusLabel[linkedApproval.status]}
                  </span>{' '}
                  · 载荷校验 <code>{linkedApproval.payloadHash}</code>
                </p>
                <p className="night-muted">
                  绑定草稿 {linkedApproval.draftId} · 提交时间{' '}
                  {linkedApproval.submittedAt ?? '未记录'}
                  {linkedApproval.verifiedAt ? ` · 最近读取 ${linkedApproval.verifiedAt}` : ''}
                </p>
                {linkedApproval.status === 'draft' && (
                  <button
                    type="button"
                    onClick={() => void submitCreatedApproval()}
                    disabled={busy || approvalBusy}
                  >
                    <ShieldCheck size={15} aria-hidden="true" /> 提交已创建审批
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void readBackApproval()}
                  disabled={busy || approvalBusy}
                >
                  <RefreshCw size={15} aria-hidden="true" /> 读取审批结果
                </button>
                {linkedApproval.status === 'draft' && (
                  <p className="night-muted">
                    该审批已创建但尚未确认提交；继续操作会先读取同一编号，不会创建第二个审批。
                  </p>
                )}
                {linkedApproval.status === 'approved' && !verification && !release && (
                  <p className="night-inline-warning">
                    审批记录显示已通过；请先重新读取确认，放行登记才会解锁。
                  </p>
                )}
              </div>
            ) : (
              <div className="night-approval-create">
                {!canRequest ? (
                  <p className="night-inline-warning" role="alert">
                    当前角色没有申请审批的权限（需要
                    approval.write）。真实审批未提交；可核对下方本地演示审批草稿，外部/角色后端仍待确认。
                  </p>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => void prepareApproval()}
                      disabled={busy || approvalBusy}
                    >
                      <ClipboardCheck size={15} aria-hidden="true" /> 准备真实本地审批
                    </button>
                    {candidates !== null && candidates.length > 0 && (
                      <div className="night-approver">
                        <label>
                          审批人{' '}
                          <select
                            value={approverId}
                            onChange={(event) => setApproverId(event.target.value)}
                            disabled={busy || approvalBusy}
                          >
                            {candidates.map((candidate) => (
                              <option key={candidate.id} value={candidate.id}>
                                {candidate.displayName}（{roleLabel(candidate.roles)}）
                              </option>
                            ))}
                          </select>
                        </label>
                        <button
                          type="button"
                          onClick={() => void submitApproval()}
                          disabled={busy || approvalBusy || !approverId}
                        >
                          <ShieldCheck size={15} aria-hidden="true" /> 创建并提交审批
                        </button>
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            {approvalNotice && (
              <div
                className={`night-notice night-notice-${approvalNotice.kind}`}
                role={noticeRole(approvalNotice)}
              >
                <p>{approvalNotice.text}</p>
              </div>
            )}

            <div className="night-release">
              <button
                type="button"
                onClick={recordRelease}
                disabled={busy || releaseBlock !== null}
                title={releaseBlock ?? undefined}
              >
                <PackageCheck size={15} aria-hidden="true" /> 登记演练放行（不执行外部作业）
              </button>
              <p className="night-muted">
                {release
                  ? `本地演练放行已登记：${release.at} · ${release.mode}`
                  : (releaseBlock ?? '审批已读取确认；登记只写入本地存档。')}
              </p>
            </div>

            <details className="night-demo-draft">
              <summary>本地演示审批草稿（无执行）</summary>
              <p className="night-muted">
                以下为提交给真实审批的完整放行载荷。若审批链路不可用，此草稿仅用于演示核对；外部/角色后端仍待确认，不会模拟审批通过，也不会调用外部系统。
              </p>
              <pre tabIndex={0} aria-label="本地演示审批载荷">
                {nightApprovalPayloadText(active)}
              </pre>
            </details>
          </section>
        </section>
      )}

      <section className="night-panel" aria-label="审批收件箱">
        <div className="night-section-head">
          <h3>
            <Inbox size={18} aria-hidden="true" /> 审批收件箱（我的待办）
          </h3>
          <button
            type="button"
            onClick={() => void refreshInbox()}
            disabled={busy || inboxBusy || !token || !user}
          >
            <RefreshCw size={15} aria-hidden="true" /> 刷新收件箱
          </button>
        </div>
        <p className="night-muted">
          只读取当前账号在真实本地 OS
          审批中待我处理的夜间放行审批；不会发送外部通知，也不会代申请人执行放行。
        </p>
        {inboxNotice && (
          <div
            className={`night-notice night-notice-${inboxNotice.kind}`}
            role={noticeRole(inboxNotice)}
          >
            <p>{inboxNotice.text}</p>
          </div>
        )}
        {inboxBusy && !inboxLoaded ? (
          <p role="status">正在读取审批收件箱…</p>
        ) : inbox.length ? (
          <ul className="night-inbox">
            {inbox.map((approval) => (
              <li key={approval.id}>
                <div className="night-inbox-head">
                  <strong>{approval.title}</strong>
                  <span className="night-status" data-status={approval.status}>
                    {nightApprovalStatusLabel[approval.status]}
                  </span>
                </div>
                <p className="night-muted">{approval.summary}</p>
                <p className="night-muted">
                  申请人 {approval.requesterName} · 来源 {approval.sourceId ?? '未填写'} · 已等待{' '}
                  {approval.waitedMinutes} 分钟
                  {approval.overdue ? ' · 已超时' : ''}
                </p>
                <div className="night-inbox-actions">
                  <button
                    type="button"
                    onClick={() => void decideInbox(approval, 'approve')}
                    disabled={inboxBusy || !approval.canDecide}
                  >
                    批准
                  </button>
                  <button
                    type="button"
                    onClick={() => void decideInbox(approval, 'reject')}
                    disabled={inboxBusy || !approval.canDecide}
                  >
                    驳回
                  </button>
                </div>
                {!approval.canDecide && (
                  <p className="night-muted">
                    仅被指派且待处理的审批人可决策；申请人不能审批自己的审批。
                  </p>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="night-empty">
            {inboxLoaded ? '当前没有待我处理的夜间放行审批。' : '尚未读取审批收件箱。'}
          </p>
        )}
      </section>

      <p className="night-footer">
        演练、审批引用和放行登记都只写入当前账号的官方应用存档；不会修改
        ERP、仓库库存、支付或发送外部通知。
      </p>
    </section>
  );
}
