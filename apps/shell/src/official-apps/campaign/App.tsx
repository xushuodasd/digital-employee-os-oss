import { Download, FileText, Megaphone, Plus, RotateCcw, Save, Trash2 } from 'lucide-react';
import { useId, useState, type FormEvent } from 'react';
import { saveBlobDownload } from '../../shell/documentPreview';
import { useOfficialAppState } from '../useOfficialAppState';
import {
  CHANNELS,
  CONSENTS,
  LEAD_STATUSES,
  MAX_ASSIGNEE,
  MAX_CAMPAIGN_NAME,
  MAX_COMPANY,
  MAX_CONTACT_NAME,
  MAX_LEAD_NOTE,
  MAX_LEADS,
  MAX_MATERIAL_BODY,
  MAX_MATERIAL_TITLE,
  MAX_MATERIALS,
  MAX_RECIPIENT,
  MAX_SOURCE,
  campaignFingerprint,
  decodeCampaign,
  draftFromLead,
  draftFromMaterial,
  dueState,
  emptyLeadDraft,
  emptyMaterialDraft,
  formatActionTime,
  isChannel,
  isConsent,
  isLeadStatus,
  recipientHint,
  reviewLead,
  reviewMaterial,
  verifyCampaign,
  type Campaign,
  type CampaignLead,
  type CampaignMaterial,
  type Channel,
  type LeadDraft,
  type LeadStatus,
  type MaterialDraft,
} from './campaign';
import {
  materialDocument,
  materialFileName,
  taskFileName,
  taskSheetDocument,
} from './campaignDocument';
import { campaignAppId } from './manifest';
import './campaign.css';

type CampaignState = ReturnType<typeof useOfficialAppState<Campaign>>;
type WorkspaceTab = 'queue' | 'materials';

const statusTone: Record<LeadStatus, string> = {
  待邀约: 'queued',
  已邀约: 'invited',
  待跟进: 'followup',
  已转交: 'handoff',
};

export default function App() {
  const state = useOfficialAppState(campaignAppId, decodeCampaign);
  return (
    <div className="campaign-app">
      {state.data && state.scopeKey !== null ? (
        <CampaignWorkspace key={state.scopeKey} initial={state.data} state={state} />
      ) : (
        <CampaignStart state={state} />
      )}
    </div>
  );
}

function CampaignStart({ state }: { state: CampaignState }) {
  return (
    <section className="cmp-start" aria-labelledby="campaign-start-title">
      <Megaphone size={30} aria-hidden="true" />
      <h1 id="campaign-start-title">投放员工</h1>
      {state.error ? (
        <>
          <p role="alert">{state.error.message}</p>
          <button type="button" onClick={() => void state.reload()}>
            <RotateCcw size={15} aria-hidden="true" /> 重新加载
          </button>
        </>
      ) : (
        <p role="status">
          {state.status === 'unavailable'
            ? '当前账号无法访问投放活动。'
            : '正在读取已保存的投放活动…'}
        </p>
      )}
    </section>
  );
}

function CampaignWorkspace({ initial, state }: { initial: Campaign; state: CampaignState }) {
  const firstLead = initial.leads[0] ?? null;
  const firstMaterial = initial.materials[0] ?? null;
  const [draft, setDraft] = useState<Campaign>(initial);
  const [tab, setTab] = useState<WorkspaceTab>('queue');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<LeadStatus | ''>('');
  const [channelFilter, setChannelFilter] = useState<Channel | ''>('');
  const [selectedId, setSelectedId] = useState<string | null>(firstLead?.id ?? null);
  const [creating, setCreating] = useState(!firstLead);
  const [leadForm, setLeadForm] = useState<LeadDraft>(() =>
    firstLead ? draftFromLead(firstLead) : emptyLeadDraft(),
  );
  const [leadErrors, setLeadErrors] = useState<Record<string, string>>({});
  const [materialEditingId, setMaterialEditingId] = useState<string | null>(
    firstMaterial?.id ?? null,
  );
  const [materialForm, setMaterialForm] = useState<MaterialDraft>(() =>
    firstMaterial ? draftFromMaterial(firstMaterial) : emptyMaterialDraft(),
  );
  const [materialErrors, setMaterialErrors] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState('');
  const [saveIssue, setSaveIssue] = useState('');
  const [reloaded, setReloaded] = useState(false);
  const leadErrorId = useId();
  const materialErrorId = useId();

  const selectedLead = selectedId
    ? (draft.leads.find((lead) => lead.id === selectedId) ?? null)
    : null;
  const dirty = state.data ? campaignFingerprint(draft) !== campaignFingerprint(state.data) : true;
  const busy = state.status === 'saving' || state.status === 'loading';
  const needsReload =
    state.status === 'conflict' || state.error?.phase === 'load' || state.error?.kind === 'decode';
  const now = new Date();
  const overdueCount = draft.leads.filter(
    (lead) => dueState(lead.nextActionAt, now) === 'overdue',
  ).length;
  const needle = search.trim().toLocaleLowerCase('zh-CN');
  const filteredLeads = draft.leads.filter((lead) => {
    if (statusFilter && lead.status !== statusFilter) return false;
    if (channelFilter && lead.channel !== channelFilter) return false;
    if (!needle) return true;
    return [
      lead.contactName,
      lead.company,
      lead.recipient,
      lead.source,
      lead.assignee,
      lead.note,
    ].some((value) => value.toLocaleLowerCase('zh-CN').includes(needle));
  });

  function clearFeedback() {
    setNotice('');
    setSaveIssue('');
  }

  function saveLabel() {
    if (state.status === 'saving') return '正在保存…';
    if (state.status === 'loading') return '正在读取…';
    if (state.status === 'conflict') return '其他窗口已保存新版本';
    if (state.error) {
      return state.error.phase === 'save' ? '保存失败，编辑仍保留' : '数据读取失败';
    }
    if (reloaded) return '已加载最新版本，当前编辑仍保留';
    if (dirty) return '有未保存的编辑';
    return state.revision ? '活动已保存' : '';
  }

  function saveCampaign() {
    clearFeedback();
    if (!draft.name.trim()) {
      setSaveIssue('请填写活动名称。');
      return;
    }
    const verified = verifyCampaign(draft);
    const verifiedCampaign = verified.campaign;
    if (!verifiedCampaign) {
      setSaveIssue(verified.message ?? '活动数据未通过校验，未保存。');
      return;
    }
    setReloaded(false);
    void state.save(verifiedCampaign);
  }

  async function reloadVersion() {
    const latest = await state.reload();
    setReloaded(latest !== null);
    if (latest) {
      setNotice('');
      setSaveIssue('');
    }
  }

  function adoptSaved() {
    const saved = state.data;
    if (!saved) return;
    setDraft(saved);
    const keep = saved.leads.find((lead) => lead.id === selectedId) ?? saved.leads[0] ?? null;
    if (keep) {
      setSelectedId(keep.id);
      setCreating(false);
      setLeadForm(draftFromLead(keep));
    } else {
      setSelectedId(null);
      setCreating(true);
      setLeadForm(emptyLeadDraft());
    }
    const material = saved.materials[0] ?? null;
    setMaterialEditingId(material?.id ?? null);
    setMaterialForm(material ? draftFromMaterial(material) : emptyMaterialDraft());
    setLeadErrors({});
    setMaterialErrors({});
    setReloaded(false);
    setNotice('已采用最近保存的活动。');
  }

  function startNewLead() {
    clearFeedback();
    if (draft.leads.length >= MAX_LEADS) {
      setNotice(`最多管理 ${MAX_LEADS} 条线索。请先移除不再跟进的线索。`);
      return;
    }
    setTab('queue');
    setSelectedId(null);
    setCreating(true);
    setLeadForm(emptyLeadDraft());
    setLeadErrors({});
  }

  function chooseLead(lead: CampaignLead) {
    clearFeedback();
    setSelectedId(lead.id);
    setCreating(false);
    setLeadForm(draftFromLead(lead));
    setLeadErrors({});
  }

  function setLeadField<K extends keyof LeadDraft>(key: K, value: LeadDraft[K]) {
    setLeadForm((previous) => {
      const next = { ...previous };
      next[key] = value;
      return next;
    });
    setLeadErrors({});
    clearFeedback();
  }

  function submitLead(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const result = reviewLead(
      leadForm,
      draft.leads,
      creating ? undefined : (selectedId ?? undefined),
    );
    const lead = result.value;
    if (!lead) {
      setLeadErrors(result.errors);
      setNotice('');
      return;
    }
    if (creating && draft.leads.length >= MAX_LEADS) {
      setNotice(`最多管理 ${MAX_LEADS} 条线索。请先移除不再跟进的线索。`);
      return;
    }
    setDraft({
      ...draft,
      leads: creating
        ? [...draft.leads, lead]
        : draft.leads.map((item) => (item.id === lead.id ? lead : item)),
    });
    setLeadForm(draftFromLead(lead));
    setLeadErrors({});
    setSelectedId(lead.id);
    setCreating(false);
    setSaveIssue('');
    setNotice('线索已加入队列。点击「保存活动」后写入本地记录。');
  }

  function recordInvite() {
    if (!selectedLead) return;
    const result = reviewLead({ ...leadForm, status: '已邀约' }, draft.leads, selectedLead.id);
    const lead = result.value;
    if (!lead) {
      setLeadErrors(result.errors);
      setNotice('');
      return;
    }
    setDraft({
      ...draft,
      leads: draft.leads.map((item) => (item.id === lead.id ? lead : item)),
    });
    setLeadForm(draftFromLead(lead));
    setLeadErrors({});
    setSaveIssue('');
    setNotice('已记录邀约，未发送任何消息。保存活动后写入本地记录。');
  }

  function deleteLead() {
    if (!selectedLead) return;
    const remaining = draft.leads.filter((lead) => lead.id !== selectedLead.id);
    setDraft({ ...draft, leads: remaining });
    setLeadErrors({});
    setSaveIssue('');
    setNotice('线索已从队列移除。保存活动后生效。');
    const next = remaining[0] ?? null;
    if (next) {
      setSelectedId(next.id);
      setCreating(false);
      setLeadForm(draftFromLead(next));
    } else {
      setSelectedId(null);
      setCreating(true);
      setLeadForm(emptyLeadDraft());
    }
  }

  function cancelLead() {
    clearFeedback();
    setLeadErrors({});
    if (selectedLead) {
      setCreating(false);
      setLeadForm(draftFromLead(selectedLead));
    } else {
      setCreating(false);
      setLeadForm(emptyLeadDraft());
    }
  }

  function exportTasks() {
    clearFeedback();
    if (!draft.name.trim()) {
      setSaveIssue('请先填写活动名称再导出。');
      return;
    }
    if (!draft.leads.length) {
      setNotice('队列中还没有线索，无法导出跟进任务。');
      return;
    }
    const verified = verifyCampaign(draft);
    const verifiedCampaign = verified.campaign;
    if (!verifiedCampaign) {
      setSaveIssue(verified.message ?? '活动数据未通过校验，未导出。');
      return;
    }
    saveBlobDownload(
      new Blob([taskSheetDocument(verifiedCampaign)], { type: 'text/html;charset=utf-8' }),
      taskFileName(draft.name),
    );
    setNotice('跟进任务已导出为本地 HTML 文件，未发送任何消息。');
  }

  function startNewMaterial() {
    clearFeedback();
    if (draft.materials.length >= MAX_MATERIALS) {
      setNotice(`最多保存 ${MAX_MATERIALS} 份分发稿。请先移除不再使用的分发稿。`);
      return;
    }
    setMaterialEditingId(null);
    setMaterialForm(emptyMaterialDraft());
    setMaterialErrors({});
  }

  function chooseMaterial(material: CampaignMaterial) {
    clearFeedback();
    setMaterialEditingId(material.id);
    setMaterialForm(draftFromMaterial(material));
    setMaterialErrors({});
  }

  function setMaterialField<K extends keyof MaterialDraft>(key: K, value: MaterialDraft[K]) {
    setMaterialForm((previous) => {
      const next = { ...previous };
      next[key] = value;
      return next;
    });
    setMaterialErrors({});
    clearFeedback();
  }

  function saveMaterial(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    clearFeedback();
    const result = reviewMaterial(materialForm, materialEditingId ?? undefined);
    const material = result.value;
    if (!material) {
      setMaterialErrors(result.errors);
      return;
    }
    if (!materialEditingId && draft.materials.length >= MAX_MATERIALS) {
      setNotice(`最多保存 ${MAX_MATERIALS} 份分发稿。请先移除不再使用的分发稿。`);
      return;
    }
    setDraft({
      ...draft,
      materials: materialEditingId
        ? draft.materials.map((item) => (item.id === material.id ? material : item))
        : [...draft.materials, material],
    });
    setMaterialEditingId(material.id);
    setMaterialForm(draftFromMaterial(material));
    setMaterialErrors({});
    setNotice('分发稿已保存到活动。点击「保存活动」后写入本地记录。');
  }

  function deleteMaterial() {
    if (!materialEditingId) return;
    const remaining = draft.materials.filter((item) => item.id !== materialEditingId);
    setDraft({ ...draft, materials: remaining });
    const next = remaining[0] ?? null;
    setMaterialEditingId(next?.id ?? null);
    setMaterialForm(next ? draftFromMaterial(next) : emptyMaterialDraft());
    setMaterialErrors({});
    setSaveIssue('');
    setNotice('分发稿已移除。保存活动后生效。');
  }

  function exportMaterial() {
    clearFeedback();
    const result = reviewMaterial(materialForm, materialEditingId ?? undefined);
    const material = result.value;
    if (!material) {
      setMaterialErrors(result.errors);
      setNotice('请先补全分发稿后再导出。');
      return;
    }
    saveBlobDownload(
      new Blob([materialDocument(draft.name, material)], { type: 'text/html;charset=utf-8' }),
      materialFileName(material.title),
    );
    setNotice('分发稿已导出为本地 HTML 文件，未发送任何消息。');
  }

  function clearFilters() {
    setSearch('');
    setStatusFilter('');
    setChannelFilter('');
  }

  return (
    <>
      <header className="cmp-header">
        <div className="cmp-brand">
          <Megaphone size={27} aria-hidden="true" />
          <div>
            <h1>投放员工</h1>
            <p>活动邀约、跟进与本地分发</p>
          </div>
        </div>
        <label className="cmp-name">
          <span>活动名称</span>
          <input
            aria-label="活动名称"
            value={draft.name}
            maxLength={MAX_CAMPAIGN_NAME}
            onChange={(event) => {
              setDraft({ ...draft, name: event.currentTarget.value });
              clearFeedback();
            }}
          />
        </label>
        <div className="cmp-header-actions">
          <p role="status" className="cmp-save-status">
            {saveLabel()}
          </p>
          <button
            type="button"
            className="cmp-save"
            disabled={busy || needsReload || !dirty}
            onClick={saveCampaign}
          >
            <Save size={16} aria-hidden="true" /> 保存活动
          </button>
        </div>
      </header>

      {state.error && (
        <div className="cmp-banner" data-kind="error">
          <p role="alert">{state.error.message}</p>
          {needsReload && (
            <button type="button" onClick={() => void reloadVersion()} disabled={busy}>
              <RotateCcw size={15} aria-hidden="true" /> 重新加载版本
            </button>
          )}
        </div>
      )}
      {reloaded && (
        <div className="cmp-banner" data-kind="info">
          <p role="status">已加载最新版本，当前编辑仍保留。</p>
          <button type="button" onClick={adoptSaved}>
            采用已保存的活动
          </button>
        </div>
      )}
      {saveIssue && (
        <div className="cmp-banner" data-kind="error">
          <p role="alert">{saveIssue}</p>
        </div>
      )}
      {notice && (
        <p className="cmp-notice" role="status">
          {notice}
        </p>
      )}

      <nav className="cmp-tabs" aria-label="投放工作区">
        <button type="button" aria-pressed={tab === 'queue'} onClick={() => setTab('queue')}>
          线索队列 <span className="cmp-tab-count">{draft.leads.length}</span>
        </button>
        <button
          type="button"
          aria-pressed={tab === 'materials'}
          onClick={() => setTab('materials')}
        >
          分发稿与导出 <span className="cmp-tab-count">{draft.materials.length}</span>
        </button>
      </nav>

      {tab === 'queue' ? (
        <section className="cmp-panel" aria-label="线索队列面板">
          <div className="cmp-panel-head">
            <div>
              <h2>线索队列</h2>
              <p>
                {overdueCount
                  ? `有 ${overdueCount} 条线索已逾期，请优先处理。`
                  : '按状态筛选并处理邀约与跟进。'}
              </p>
            </div>
            <div className="cmp-panel-actions">
              <button type="button" onClick={startNewLead}>
                <Plus size={16} aria-hidden="true" /> 新增线索
              </button>
              <button type="button" onClick={exportTasks}>
                <Download size={16} aria-hidden="true" /> 导出跟进任务
              </button>
            </div>
          </div>

          <div className="cmp-filters">
            <label className="cmp-filter cmp-search">
              <span>搜索</span>
              <input
                type="search"
                value={search}
                placeholder="联系人、公司、收件人或来源"
                onChange={(event) => setSearch(event.currentTarget.value)}
              />
            </label>
            <label className="cmp-filter">
              <span>筛选状态</span>
              <select
                value={statusFilter}
                onChange={(event) => {
                  const value = event.currentTarget.value;
                  setStatusFilter(isLeadStatus(value) ? value : '');
                }}
              >
                <option value="">全部状态</option>
                {LEAD_STATUSES.map((status) => (
                  <option key={status} value={status}>
                    {status}
                  </option>
                ))}
              </select>
            </label>
            <label className="cmp-filter">
              <span>筛选渠道</span>
              <select
                value={channelFilter}
                onChange={(event) => {
                  const value = event.currentTarget.value;
                  setChannelFilter(isChannel(value) ? value : '');
                }}
              >
                <option value="">全部渠道</option>
                {CHANNELS.map((channel) => (
                  <option key={channel} value={channel}>
                    {channel}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <p className="cmp-queue-summary">
            显示 {filteredLeads.length} 条，共 {draft.leads.length} 条线索
            {overdueCount ? `；逾期 ${overdueCount} 条` : ''}。
          </p>

          <div className="cmp-queue-layout">
            <section className="cmp-queue-card" aria-label="线索队列">
              {draft.leads.length === 0 ? (
                <div className="cmp-empty-queue">
                  <h3>队列中还没有线索</h3>
                  <p>添加联系人后，可记录邀约、安排跟进，并将任务清单导出到本地。</p>
                  <button type="button" className="cmp-primary" onClick={startNewLead}>
                    <Plus size={16} aria-hidden="true" /> 添加第一条线索
                  </button>
                </div>
              ) : filteredLeads.length === 0 ? (
                <div className="cmp-empty-queue">
                  <h3>没有符合筛选条件的线索</h3>
                  <p>调整状态、渠道或搜索词后再试。</p>
                  <button type="button" onClick={clearFilters}>
                    清除筛选
                  </button>
                </div>
              ) : (
                <ul className="cmp-lead-list" aria-label="线索列表">
                  {filteredLeads.map((lead) => {
                    const due = dueState(lead.nextActionAt, now);
                    return (
                      <li key={lead.id}>
                        <button
                          type="button"
                          className="cmp-lead-row"
                          aria-pressed={!creating && lead.id === selectedId}
                          onClick={() => chooseLead(lead)}
                        >
                          <span className="cmp-lead-identity">
                            <strong>{lead.contactName}</strong>
                            <span>
                              {lead.company || '未填写公司'} · 来源：
                              {lead.source || '未填写'}
                            </span>
                          </span>
                          <span className="cmp-lead-contact">
                            <span>
                              {lead.channel} · {lead.recipient}
                            </span>
                            <span>负责人：{lead.assignee}</span>
                          </span>
                          <span className="cmp-lead-state">
                            <span className={`cmp-tag cmp-tag-${statusTone[lead.status]}`}>
                              {lead.status}
                            </span>
                            <span className="cmp-consent" data-consent={lead.consent}>
                              {lead.consent}
                            </span>
                            <span className="cmp-due" data-due={due}>
                              {lead.nextActionAt
                                ? `${due === 'overdue' ? '逾期 · ' : due === 'today' ? '今天 · ' : ''}${formatActionTime(lead.nextActionAt)}`
                                : '未安排下次动作'}
                            </span>
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            <aside className="cmp-editor-card" aria-label="线索处理">
              {creating || selectedLead ? (
                <form
                  className="cmp-lead-form"
                  noValidate
                  onSubmit={submitLead}
                  aria-label={creating ? '新增线索表单' : '编辑线索表单'}
                >
                  <header className="cmp-form-head">
                    <div>
                      <p className="cmp-kicker">{creating ? '新增线索' : '线索详情'}</p>
                      <h2>
                        {creating ? '加入跟进队列' : selectedLead?.contactName || '未命名联系人'}
                      </h2>
                    </div>
                    {!creating && selectedLead && (
                      <span className={`cmp-tag cmp-tag-${statusTone[selectedLead.status]}`}>
                        {selectedLead.status}
                      </span>
                    )}
                  </header>

                  {Object.keys(leadErrors).length > 0 && (
                    <ul className="cmp-errors" role="alert" id={leadErrorId}>
                      {Object.entries(leadErrors).map(([field, message]) => (
                        <li key={field}>{message}</li>
                      ))}
                    </ul>
                  )}

                  <div className="cmp-fields">
                    <label className="cmp-field">
                      <span>联系人</span>
                      <input
                        aria-label="联系人"
                        value={leadForm.contactName}
                        maxLength={MAX_CONTACT_NAME}
                        aria-invalid={leadErrors.contactName ? true : undefined}
                        aria-describedby={leadErrors.contactName ? leadErrorId : undefined}
                        onChange={(event) => setLeadField('contactName', event.currentTarget.value)}
                      />
                    </label>
                    <label className="cmp-field">
                      <span>公司或机构</span>
                      <input
                        aria-label="公司或机构"
                        value={leadForm.company}
                        maxLength={MAX_COMPANY}
                        aria-invalid={leadErrors.company ? true : undefined}
                        aria-describedby={leadErrors.company ? leadErrorId : undefined}
                        onChange={(event) => setLeadField('company', event.currentTarget.value)}
                      />
                    </label>
                    <label className="cmp-field">
                      <span>渠道</span>
                      <select
                        aria-label="渠道"
                        value={leadForm.channel}
                        onChange={(event) => {
                          const value = event.currentTarget.value;
                          if (isChannel(value)) setLeadField('channel', value);
                        }}
                      >
                        {CHANNELS.map((channel) => (
                          <option key={channel} value={channel}>
                            {channel}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="cmp-field">
                      <span>收件人</span>
                      <input
                        aria-label="收件人"
                        value={leadForm.recipient}
                        maxLength={MAX_RECIPIENT}
                        placeholder={recipientHint(leadForm.channel)}
                        aria-invalid={leadErrors.recipient ? true : undefined}
                        aria-describedby={leadErrors.recipient ? leadErrorId : undefined}
                        onChange={(event) => setLeadField('recipient', event.currentTarget.value)}
                      />
                      <small>{recipientHint(leadForm.channel)}</small>
                    </label>
                    <label className="cmp-field">
                      <span>联系同意</span>
                      <select
                        aria-label="联系同意"
                        value={leadForm.consent}
                        aria-invalid={leadErrors.consent ? true : undefined}
                        aria-describedby={leadErrors.consent ? leadErrorId : undefined}
                        onChange={(event) => {
                          const value = event.currentTarget.value;
                          if (isConsent(value)) setLeadField('consent', value);
                        }}
                      >
                        {CONSENTS.map((consent) => (
                          <option key={consent} value={consent}>
                            {consent}
                          </option>
                        ))}
                      </select>
                      <small>只有已同意联系的联系人才能记录邀约。</small>
                    </label>
                    <label className="cmp-field">
                      <span>线索状态</span>
                      <select
                        aria-label="线索状态"
                        value={leadForm.status}
                        onChange={(event) => {
                          const value = event.currentTarget.value;
                          if (isLeadStatus(value)) setLeadField('status', value);
                        }}
                      >
                        {LEAD_STATUSES.map((status) => (
                          <option key={status} value={status}>
                            {status}
                          </option>
                        ))}
                      </select>
                      <small>已邀约或待跟进需填写下次动作时间。</small>
                    </label>
                    <label className="cmp-field">
                      <span>下次动作时间</span>
                      <input
                        aria-label="下次动作时间"
                        type="datetime-local"
                        value={leadForm.nextActionAt}
                        aria-invalid={leadErrors.nextActionAt ? true : undefined}
                        aria-describedby={leadErrors.nextActionAt ? leadErrorId : undefined}
                        onChange={(event) =>
                          setLeadField('nextActionAt', event.currentTarget.value)
                        }
                      />
                    </label>
                    <label className="cmp-field">
                      <span>负责人</span>
                      <input
                        aria-label="负责人"
                        value={leadForm.assignee}
                        maxLength={MAX_ASSIGNEE}
                        aria-invalid={leadErrors.assignee ? true : undefined}
                        aria-describedby={leadErrors.assignee ? leadErrorId : undefined}
                        onChange={(event) => setLeadField('assignee', event.currentTarget.value)}
                      />
                    </label>
                    <label className="cmp-field cmp-field-wide">
                      <span>来源</span>
                      <input
                        aria-label="来源"
                        value={leadForm.source}
                        maxLength={MAX_SOURCE}
                        placeholder="例如：园区展会名片、老客户转介绍"
                        onChange={(event) => setLeadField('source', event.currentTarget.value)}
                      />
                    </label>
                    <label className="cmp-field cmp-field-wide">
                      <span>备注</span>
                      <textarea
                        aria-label="备注"
                        rows={3}
                        maxLength={MAX_LEAD_NOTE}
                        value={leadForm.note}
                        onChange={(event) => setLeadField('note', event.currentTarget.value)}
                      />
                    </label>
                  </div>

                  <div className="cmp-form-actions">
                    <button type="submit" className="cmp-primary">
                      {creating ? '加入队列' : '更新线索'}
                    </button>
                    {!creating && (
                      <button type="button" className="cmp-danger" onClick={deleteLead}>
                        <Trash2 size={15} aria-hidden="true" /> 删除线索
                      </button>
                    )}
                    <button type="button" onClick={cancelLead}>
                      取消
                    </button>
                  </div>

                  {!creating && selectedLead?.status === '待邀约' && (
                    <section className="cmp-invite" aria-label="记录邀约">
                      <div>
                        <h3>记录邀约</h3>
                        <p>
                          只在本地记录状态，不会发送短信、邮件或企业微信消息。保存活动后才会写入本机记录。
                        </p>
                      </div>
                      <button type="button" onClick={recordInvite}>
                        记录邀约（不发送）
                      </button>
                    </section>
                  )}
                </form>
              ) : (
                <div className="cmp-empty-workbench">
                  <h2>选择一条线索</h2>
                  <p>从左侧队列选择线索进行处理，或新增一条线索。</p>
                  <button type="button" onClick={startNewLead}>
                    <Plus size={16} aria-hidden="true" /> 新增线索
                  </button>
                </div>
              )}
            </aside>
          </div>
        </section>
      ) : (
        <section className="cmp-materials" aria-label="分发稿与导出">
          <div className="cmp-material-bar">
            <div>
              <h2>分发稿与导出</h2>
              <p>按渠道撰写纯文本分发稿，导出为本地文件；不会自动发送。</p>
            </div>
            <button type="button" onClick={startNewMaterial}>
              <Plus size={16} aria-hidden="true" /> 新建分发稿
            </button>
          </div>

          <div className="cmp-material-chips" aria-label="已保存的分发稿">
            {draft.materials.length ? (
              draft.materials.map((material) => (
                <button
                  key={material.id}
                  type="button"
                  aria-pressed={material.id === materialEditingId}
                  onClick={() => chooseMaterial(material)}
                >
                  <FileText size={14} aria-hidden="true" />
                  <span>{material.title}</span>
                  <span className="cmp-chip-channel">{material.channel}</span>
                </button>
              ))
            ) : (
              <p>还没有分发稿。可先写一条渠道文案。</p>
            )}
          </div>

          <div className="cmp-material-layout">
            <form
              className="cmp-material-form"
              noValidate
              onSubmit={saveMaterial}
              aria-label="分发稿编辑"
            >
              <header>
                <p className="cmp-kicker">{materialEditingId ? '编辑分发稿' : '新建分发稿'}</p>
                <h2>{materialForm.title.trim() || '未命名分发稿'}</h2>
              </header>

              {Object.keys(materialErrors).length > 0 && (
                <ul className="cmp-errors" role="alert" id={materialErrorId}>
                  {Object.entries(materialErrors).map(([field, message]) => (
                    <li key={field}>{message}</li>
                  ))}
                </ul>
              )}

              <label className="cmp-field">
                <span>分发稿标题</span>
                <input
                  aria-label="分发稿标题"
                  value={materialForm.title}
                  maxLength={MAX_MATERIAL_TITLE}
                  aria-invalid={materialErrors.title ? true : undefined}
                  aria-describedby={materialErrors.title ? materialErrorId : undefined}
                  onChange={(event) => setMaterialField('title', event.currentTarget.value)}
                />
              </label>
              <label className="cmp-field">
                <span>分发渠道</span>
                <select
                  aria-label="分发渠道"
                  value={materialForm.channel}
                  onChange={(event) => {
                    const value = event.currentTarget.value;
                    if (isChannel(value)) setMaterialField('channel', value);
                  }}
                >
                  {CHANNELS.map((channel) => (
                    <option key={channel} value={channel}>
                      {channel}
                    </option>
                  ))}
                </select>
              </label>
              <label className="cmp-field">
                <span>分发稿正文</span>
                <textarea
                  aria-label="分发稿正文"
                  rows={10}
                  maxLength={MAX_MATERIAL_BODY}
                  value={materialForm.body}
                  aria-invalid={materialErrors.body ? true : undefined}
                  aria-describedby={materialErrors.body ? materialErrorId : undefined}
                  onChange={(event) => setMaterialField('body', event.currentTarget.value)}
                />
                <small>按纯文本导出，换行会保留，不会执行 HTML。</small>
              </label>

              <div className="cmp-form-actions">
                <button type="submit" className="cmp-primary">
                  保存分发稿
                </button>
                <button type="button" onClick={exportMaterial}>
                  <Download size={15} aria-hidden="true" /> 导出当前分发稿
                </button>
                {materialEditingId && (
                  <button type="button" className="cmp-danger" onClick={deleteMaterial}>
                    <Trash2 size={15} aria-hidden="true" /> 删除分发稿
                  </button>
                )}
              </div>
            </form>

            <aside className="cmp-material-preview" aria-label="分发稿预览">
              <p className="cmp-kicker">{materialForm.channel} · 本地预览</p>
              <h2>{materialForm.title.trim() || '未命名分发稿'}</h2>
              <p className="cmp-preview-body">{materialForm.body.trim() || '正文将在这里预览。'}</p>
              <p className="cmp-preview-note">
                导出只生成 HTML 文件，不会发送到短信、邮件、企业微信或任何外部服务。
              </p>
            </aside>
          </div>

          <section className="cmp-export-tasks" aria-label="导出跟进任务清单">
            <div>
              <h2>跟进任务清单</h2>
              <p>导出队列中的状态、联系同意、负责人和下次动作，便于本地交接。</p>
            </div>
            <button type="button" onClick={exportTasks}>
              <Download size={16} aria-hidden="true" /> 导出跟进任务
            </button>
          </section>
        </section>
      )}
    </>
  );
}
