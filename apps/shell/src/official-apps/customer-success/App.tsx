import { Download, HeartHandshake, Plus, RotateCcw, Save, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { saveBlobDownload } from '../../shell/documentPreview';
import { useOfficialAppState } from '../useOfficialAppState';
import {
  advise,
  decodeWorkspace,
  MAX_CASES,
  MAX_CUSTOMER,
  MAX_EVIDENCE,
  MAX_FOLLOW_UP,
  MAX_LABEL,
  MAX_NAME,
  MAX_NOTES,
  MAX_REQUIREMENTS,
  MAX_SERVICES,
  MAX_SOURCE,
  MAX_SUMMARY,
  newCustomerCase,
  newRequirement,
  newService,
  recommendationErrors,
  reviewWorkspace,
  sampleWorkspace,
  TIERS,
  UNCONFIRMED_TIER,
  type CaseCheck,
  type CheckState,
  type CustomerCase,
  type Service,
  type Tier,
  type Workspace,
} from './customer-success';
import { customerSuccessAppId } from './manifest';
import { recommendationDocument, recommendationFileName } from './recommendation';
import './customer-success.css';

type CustomerSuccessState = ReturnType<typeof useOfficialAppState<Workspace>>;

const checkOptions: ReadonlyArray<{ state: CheckState; label: string }> = [
  { state: 'met', label: '符合' },
  { state: 'unmet', label: '不符合' },
  { state: 'unverified', label: '未核实' },
];

const verdictLabels = {
  eligible: '可办理',
  incomplete: '需补充核实',
  incompatible: '不适用',
} as const;
const statusLabels = { met: '符合', unmet: '不符合', unverified: '未核实' } as const;

export default function App() {
  const state = useOfficialAppState(customerSuccessAppId, decodeWorkspace);
  return (
    <div className="cs-app">
      {state.data && state.scopeKey !== null ? (
        <Desk key={state.scopeKey} initial={state.data} state={state} />
      ) : (
        <Start state={state} />
      )}
    </div>
  );
}

function Start({ state }: { state: CustomerSuccessState }) {
  return (
    <section className="cs-start">
      <HeartHandshake size={30} aria-hidden="true" />
      <h1>增值服务员工</h1>
      {state.error ? (
        <div role="alert" className="cs-alert">
          <p>{state.error.message}</p>
          <button type="button" onClick={() => void state.reload()}>
            <RotateCcw size={15} aria-hidden="true" /> 重新加载
          </button>
        </div>
      ) : (
        <p role="status">
          {state.status === 'unavailable'
            ? '当前账号无法访问增值服务记录。'
            : '正在读取服务目录与客户案例…'}
        </p>
      )}
    </section>
  );
}

function Desk({ initial, state }: { initial: Workspace; state: CustomerSuccessState }) {
  const [draft, setDraft] = useState<Workspace>(initial);
  const [attemptedSave, setAttemptedSave] = useState(false);
  const [exportErrors, setExportErrors] = useState<string[]>([]);
  const [reloaded, setReloaded] = useState(false);

  const busy = state.status === 'saving' || state.status === 'loading';
  const needsReload =
    state.status === 'conflict' || state.error?.phase === 'load' || state.error?.kind === 'decode';
  const dirty = JSON.stringify(draft) !== JSON.stringify(state.data);
  const review = reviewWorkspace(draft);
  const showValidation = attemptedSave && !review.valid;
  const service = draft.services.find((item) => item.id === draft.activeServiceId);
  const customerCase = draft.cases.find((item) => item.id === draft.activeCaseId);
  const advice = service && customerCase ? advise(service, customerCase) : null;
  const hasContent = draft.services.length > 0 || draft.cases.length > 0;

  const statusText = busy
    ? state.status === 'saving'
      ? '正在保存…'
      : '正在加载…'
    : dirty
      ? '有未保存的修改'
      : hasContent
        ? '记录已保存'
        : '等待录入';

  function edit(updater: (previous: Workspace) => Workspace) {
    setExportErrors([]);
    setDraft(updater);
  }

  function patchService(patch: Partial<Service>) {
    if (!service) return;
    edit((previous) => ({
      ...previous,
      services: previous.services.map((item) =>
        item.id === service.id ? { ...item, ...patch } : item,
      ),
    }));
  }

  function patchRequirement(id: string, patch: Partial<{ label: string; source: string }>) {
    if (!service) return;
    patchService({
      requirements: service.requirements.map((item) =>
        item.id === id ? { ...item, ...patch } : item,
      ),
    });
  }

  function patchCase(patch: Partial<CustomerCase>) {
    if (!customerCase) return;
    edit((previous) => ({
      ...previous,
      cases: previous.cases.map((item) =>
        item.id === customerCase.id ? { ...item, ...patch } : item,
      ),
    }));
  }

  function setCheck(requirementId: string, patch: Partial<CaseCheck>) {
    if (!customerCase) return;
    const current = customerCase.checks[requirementId] ?? {
      state: 'unverified' as const,
      evidence: '',
    };
    patchCase({ checks: { ...customerCase.checks, [requirementId]: { ...current, ...patch } } });
  }

  function addService() {
    const created = newService();
    edit((previous) => ({
      ...previous,
      services: [...previous.services, created],
      activeServiceId: created.id,
    }));
  }

  function addCase() {
    const created = newCustomerCase();
    edit((previous) => ({
      ...previous,
      cases: [...previous.cases, created],
      activeCaseId: created.id,
    }));
  }

  function removeService(id: string) {
    edit((previous) => {
      const services = previous.services.filter((item) => item.id !== id);
      return {
        ...previous,
        services,
        activeServiceId:
          previous.activeServiceId === id ? (services[0]?.id ?? '') : previous.activeServiceId,
      };
    });
  }

  function removeCase(id: string) {
    edit((previous) => {
      const cases = previous.cases.filter((item) => item.id !== id);
      return {
        ...previous,
        cases,
        activeCaseId: previous.activeCaseId === id ? (cases[0]?.id ?? '') : previous.activeCaseId,
      };
    });
  }

  function toggleTier(tier: Tier, enabled: boolean) {
    if (!service) return;
    const selected = new Set<Tier>(service.tiers);
    if (enabled) selected.add(tier);
    else selected.delete(tier);
    patchService({ tiers: TIERS.filter((item) => selected.has(item)) });
  }

  function addRequirement() {
    if (!service || service.requirements.length >= MAX_REQUIREMENTS) return;
    patchService({ requirements: [...service.requirements, newRequirement()] });
  }

  function removeRequirement(id: string) {
    if (!service) return;
    patchService({ requirements: service.requirements.filter((item) => item.id !== id) });
  }

  async function save() {
    setAttemptedSave(true);
    setExportErrors([]);
    if (!review.valid) return;

    let payload: Workspace | null = null;
    try {
      payload = decodeWorkspace(review.workspace as unknown as Record<string, unknown>);
    } catch (error) {
      setExportErrors([error instanceof Error ? error.message : '保存内容未通过校验。']);
      return;
    }
    if (!payload) return;

    setReloaded(false);
    if (await state.save(payload)) setDraft(payload);
  }

  function exportAdvice() {
    if (!service || !customerCase || !advice) return;
    const errors = recommendationErrors(service, customerCase);
    if (errors.length) {
      setExportErrors(errors);
      return;
    }
    setExportErrors([]);
    saveBlobDownload(
      new Blob([recommendationDocument(service, customerCase, advice, draft.fixture)], {
        type: 'text/html;charset=utf-8',
      }),
      recommendationFileName(service, customerCase),
    );
  }

  async function reloadVersion() {
    setReloaded((await state.reload()) !== null);
  }

  function adoptSaved() {
    if (state.data) setDraft(state.data);
    setAttemptedSave(false);
    setExportErrors([]);
    setReloaded(false);
  }

  function loadSample() {
    setDraft(sampleWorkspace());
    setAttemptedSave(false);
    setExportErrors([]);
    setReloaded(false);
  }

  return (
    <>
      <header className="cs-header">
        <div className="cs-brand">
          <HeartHandshake size={26} aria-hidden="true" />
          <div>
            <h1>增值服务员工</h1>
            <p>核对服务范围与适用条件，形成可追溯的办理建议。</p>
          </div>
        </div>
        <div className="cs-actions">
          <p role="status" className="cs-status">
            {statusText}
          </p>
          <button type="button" onClick={exportAdvice} disabled={!advice}>
            <Download size={15} aria-hidden="true" /> 导出建议
          </button>
          <button
            type="button"
            className="cs-save"
            disabled={busy || needsReload || !dirty}
            onClick={() => void save()}
          >
            <Save size={15} aria-hidden="true" /> 保存记录
          </button>
        </div>
      </header>

      {hasContent && draft.fixture === 'sample' && (
        <div className="cs-sample" role="note">
          <p>
            <strong>示例数据（虚构）</strong>
            ：服务、客户与证据仅用于本地演示，可自由编辑；导出时会保留此标注。
          </p>
          <button
            type="button"
            onClick={() => edit((previous) => ({ ...previous, fixture: 'user' }))}
          >
            改为我的记录
          </button>
        </div>
      )}

      <main className="cs-main">
        {state.error && (
          <div role="alert" className="cs-alert">
            <p>{state.error.message}</p>
            {needsReload && (
              <button type="button" disabled={busy} onClick={() => void reloadVersion()}>
                <RotateCcw size={15} aria-hidden="true" /> 重新加载版本
              </button>
            )}
          </div>
        )}
        {showValidation && (
          <ul role="alert" className="cs-alert cs-errors">
            {review.errors.map((message, index) => (
              <li key={index}>{message}</li>
            ))}
          </ul>
        )}
        {exportErrors.length > 0 && (
          <ul role="alert" className="cs-alert cs-errors">
            {exportErrors.map((message, index) => (
              <li key={index}>{message}</li>
            ))}
          </ul>
        )}
        {reloaded && (
          <div className="cs-reloaded">
            <p role="status">已加载最新版本，当前编辑已保留。</p>
            <button type="button" onClick={adoptSaved}>
              采用已保存版本
            </button>
          </div>
        )}

        {!hasContent ? (
          <section className="cs-empty" aria-label="空白记录">
            <HeartHandshake size={30} aria-hidden="true" />
            <h2>还没有服务目录和客户案例</h2>
            <p>
              载入一份虚构示例，体验「可办理」「需补充核实」「不适用」三种判断；也可以从空白目录开始录入。
            </p>
            <div className="cs-empty-actions">
              <button type="button" className="cs-save" onClick={loadSample}>
                载入示例数据
              </button>
              <button type="button" onClick={addService}>
                新增服务
              </button>
              <button type="button" onClick={addCase}>
                新增客户案例
              </button>
            </div>
            <p className="cs-hint">
              示例与后续录入只保存在当前账号的应用数据中，不会发送到外部服务。
            </p>
          </section>
        ) : (
          <div className="cs-layout">
            <aside className="cs-rail">
              <section className="cs-rail-block" aria-label="服务目录">
                <div className="cs-block-head">
                  <h2>服务目录</h2>
                  <button
                    type="button"
                    className="cs-small"
                    disabled={draft.services.length >= MAX_SERVICES}
                    onClick={addService}
                  >
                    <Plus size={14} aria-hidden="true" /> 新增
                  </button>
                </div>
                {draft.services.length ? (
                  <ul className="cs-list">
                    {draft.services.map((item) => (
                      <li key={item.id}>
                        <button
                          type="button"
                          className="cs-list-item"
                          aria-current={item.id === draft.activeServiceId ? 'true' : undefined}
                          onClick={() =>
                            edit((previous) => ({ ...previous, activeServiceId: item.id }))
                          }
                        >
                          <span className="cs-list-title">{item.name.trim() || '未命名服务'}</span>
                          <span className="cs-list-meta">
                            {item.tiers.length ? item.tiers.join(' / ') : '未设置层级'}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="cs-hint">服务目录为空。新增一项服务以定义适用层级和条件。</p>
                )}
              </section>

              <section className="cs-rail-block" aria-label="客户案例">
                <div className="cs-block-head">
                  <h2>客户案例</h2>
                  <button
                    type="button"
                    className="cs-small"
                    disabled={draft.cases.length >= MAX_CASES}
                    onClick={addCase}
                  >
                    <Plus size={14} aria-hidden="true" /> 新增
                  </button>
                </div>
                {draft.cases.length ? (
                  <ul className="cs-list">
                    {draft.cases.map((item) => {
                      const caseVerdict = service
                        ? verdictLabels[advise(service, item).verdict]
                        : '未选服务';
                      return (
                        <li key={item.id}>
                          <button
                            type="button"
                            className="cs-list-item"
                            aria-current={item.id === draft.activeCaseId ? 'true' : undefined}
                            onClick={() =>
                              edit((previous) => ({ ...previous, activeCaseId: item.id }))
                            }
                          >
                            <span className="cs-list-title">
                              {item.customer.trim() || '未命名客户'}
                            </span>
                            <span className="cs-list-meta">
                              {item.tier} · {caseVerdict}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <p className="cs-hint">尚未添加客户案例。新增后可逐项核对事实和证据。</p>
                )}
              </section>
            </aside>

            <div className="cs-work">
              <section className="cs-panel cs-panel-service" aria-label="服务定义">
                <div className="cs-block-head">
                  <h2>服务定义</h2>
                  {service && (
                    <button
                      type="button"
                      className="cs-small cs-danger"
                      aria-label="删除当前服务"
                      onClick={() => removeService(service.id)}
                    >
                      <Trash2 size={14} aria-hidden="true" /> 删除
                    </button>
                  )}
                </div>
                {service ? (
                  <>
                    <div className="cs-grid">
                      <label className="cs-field">
                        <span>服务名称</span>
                        <input
                          value={service.name}
                          maxLength={MAX_NAME}
                          placeholder="例如：专属客户成功经理"
                          onChange={(event) => patchService({ name: event.currentTarget.value })}
                        />
                      </label>
                      <label className="cs-field">
                        <span>依据出处</span>
                        <input
                          value={service.source}
                          maxLength={MAX_SOURCE}
                          placeholder="例如：增值服务目录 V3 · 2.4"
                          onChange={(event) => patchService({ source: event.currentTarget.value })}
                        />
                      </label>
                      <label className="cs-field cs-wide">
                        <span>服务说明</span>
                        <textarea
                          rows={2}
                          value={service.summary}
                          maxLength={MAX_SUMMARY}
                          placeholder="服务内容、交付边界与适用场景"
                          onChange={(event) => patchService({ summary: event.currentTarget.value })}
                        />
                      </label>
                      <label className="cs-field cs-wide">
                        <span>办理路径</span>
                        <textarea
                          rows={2}
                          value={service.followUp}
                          maxLength={MAX_FOLLOW_UP}
                          placeholder="谁提交、谁复核、多久生效"
                          onChange={(event) =>
                            patchService({ followUp: event.currentTarget.value })
                          }
                        />
                      </label>
                    </div>

                    <fieldset className="cs-tiers">
                      <legend>适用层级</legend>
                      <div className="cs-tier-options">
                        {TIERS.map((tier) => (
                          <label key={tier}>
                            <input
                              type="checkbox"
                              checked={service.tiers.includes(tier)}
                              onChange={(event) => toggleTier(tier, event.currentTarget.checked)}
                            />
                            <span>{tier}</span>
                          </label>
                        ))}
                      </div>
                    </fieldset>

                    <div className="cs-requirements">
                      <div className="cs-block-head">
                        <h3>适用条件</h3>
                        <button
                          type="button"
                          className="cs-small"
                          disabled={service.requirements.length >= MAX_REQUIREMENTS}
                          onClick={addRequirement}
                        >
                          <Plus size={14} aria-hidden="true" /> 添加条件
                        </button>
                      </div>
                      {service.requirements.map((requirement, index) => (
                        <fieldset key={requirement.id} className="cs-requirement">
                          <legend>条件 {index + 1}</legend>
                          <button
                            type="button"
                            className="cs-icon"
                            aria-label={`移除条件 ${index + 1}`}
                            onClick={() => removeRequirement(requirement.id)}
                          >
                            <Trash2 size={14} aria-hidden="true" />
                          </button>
                          <label className="cs-field">
                            <span>适用条件</span>
                            <input
                              aria-label={`适用条件 ${index + 1}`}
                              value={requirement.label}
                              maxLength={MAX_LABEL}
                              placeholder="例如：合同处于有效期内"
                              onChange={(event) =>
                                patchRequirement(requirement.id, {
                                  label: event.currentTarget.value,
                                })
                              }
                            />
                          </label>
                          <label className="cs-field">
                            <span>依据出处</span>
                            <input
                              aria-label={`依据出处 ${index + 1}`}
                              value={requirement.source}
                              maxLength={MAX_SOURCE}
                              placeholder="例如：交付手册 · 3.1"
                              onChange={(event) =>
                                patchRequirement(requirement.id, {
                                  source: event.currentTarget.value,
                                })
                              }
                            />
                          </label>
                        </fieldset>
                      ))}
                      {!service.requirements.length && (
                        <p className="cs-hint">未设置适用条件时，将以客户层级作为唯一判断依据。</p>
                      )}
                      {service.requirements.length >= MAX_REQUIREMENTS && (
                        <p className="cs-hint">每项服务最多设置 {MAX_REQUIREMENTS} 条适用条件。</p>
                      )}
                    </div>
                  </>
                ) : (
                  <p className="cs-hint">从左侧选择或新增一项服务。</p>
                )}
              </section>

              <section className="cs-panel cs-panel-case" aria-label="案例事实">
                <div className="cs-block-head">
                  <h2>案例事实</h2>
                  {customerCase && (
                    <button
                      type="button"
                      className="cs-small cs-danger"
                      aria-label="删除当前客户案例"
                      onClick={() => removeCase(customerCase.id)}
                    >
                      <Trash2 size={14} aria-hidden="true" /> 删除
                    </button>
                  )}
                </div>
                {customerCase ? (
                  <>
                    <div className="cs-grid">
                      <label className="cs-field">
                        <span>客户名称</span>
                        <input
                          value={customerCase.customer}
                          maxLength={MAX_CUSTOMER}
                          placeholder="例如：华东精密制造集团"
                          onChange={(event) => patchCase({ customer: event.currentTarget.value })}
                        />
                      </label>
                      <label className="cs-field">
                        <span>客户层级</span>
                        <select
                          value={customerCase.tier}
                          onChange={(event) =>
                            patchCase({ tier: event.currentTarget.value as CustomerCase['tier'] })
                          }
                        >
                          <option value={UNCONFIRMED_TIER}>{UNCONFIRMED_TIER}</option>
                          {TIERS.map((tier) => (
                            <option key={tier} value={tier}>
                              {tier}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>

                    <div className="cs-facts">
                      <div className="cs-block-head">
                        <h3>条件核对</h3>
                        {service && (
                          <p className="cs-hint">
                            依据来自「{service.name.trim() || '未命名服务'}」的适用条件。
                          </p>
                        )}
                      </div>
                      {!service ? (
                        <p className="cs-hint">先选择一项服务，再核对客户事实。</p>
                      ) : service.requirements.length ? (
                        service.requirements.map((requirement, index) => {
                          const label = requirement.label.trim() || `条件 ${index + 1}`;
                          const entry =
                            customerCase.checks[requirement.id] ??
                            ({ state: 'unverified', evidence: '' } as const);
                          return (
                            <fieldset key={requirement.id} className="cs-fact">
                              <legend>{label}</legend>
                              <p className="cs-fact-source">
                                依据：{requirement.source.trim() || '未填写出处'}
                              </p>
                              <div className="cs-choices">
                                {checkOptions.map((option) => (
                                  <label key={option.state} className="cs-choice">
                                    <input
                                      type="radio"
                                      name={`check-${customerCase.id}-${requirement.id}`}
                                      checked={entry.state === option.state}
                                      aria-label={`${option.label}：${label}`}
                                      onChange={() =>
                                        setCheck(requirement.id, { state: option.state })
                                      }
                                    />
                                    <span>{option.label}</span>
                                  </label>
                                ))}
                              </div>
                              <label className="cs-evidence">
                                <span>证据 / 依据</span>
                                <input
                                  aria-label={`证据：${label}`}
                                  value={entry.evidence}
                                  maxLength={MAX_EVIDENCE}
                                  placeholder="合同编号、会议纪要、系统记录或客户确认"
                                  onChange={(event) =>
                                    setCheck(requirement.id, {
                                      evidence: event.currentTarget.value,
                                    })
                                  }
                                />
                              </label>
                            </fieldset>
                          );
                        })
                      ) : (
                        <p className="cs-hint">该服务未设置适用条件，层级符合即可办理。</p>
                      )}
                    </div>

                    <label className="cs-field cs-notes">
                      <span>跟进记录</span>
                      <textarea
                        rows={4}
                        value={customerCase.notes}
                        maxLength={MAX_NOTES}
                        placeholder="记录客户诉求、承诺事项和下一步跟进时间"
                        onChange={(event) => patchCase({ notes: event.currentTarget.value })}
                      />
                    </label>
                    <p className="cs-hint">跟进记录会随建议一起保存和导出。</p>
                  </>
                ) : (
                  <p className="cs-hint">从左侧选择或新增一位客户案例。</p>
                )}
              </section>

              <section className="cs-panel cs-panel-advice" aria-label="办理建议" role="region">
                <div className="cs-block-head">
                  <h2>办理建议</h2>
                </div>
                {advice && service ? (
                  <>
                    <div className="cs-verdict" data-verdict={advice.verdict}>
                      <p className="cs-verdict-label">{verdictLabels[advice.verdict]}</p>
                      <h3>{advice.headline}</h3>
                    </div>
                    <dl className="cs-meta">
                      <div>
                        <dt>客户</dt>
                        <dd>{advice.customerName}</dd>
                      </div>
                      <div>
                        <dt>服务</dt>
                        <dd>{advice.serviceName}</dd>
                      </div>
                      <div>
                        <dt>当前层级</dt>
                        <dd>{advice.tier}</dd>
                      </div>
                      <div>
                        <dt>适用层级</dt>
                        <dd>{service.tiers.length ? service.tiers.join('、') : '未设置'}</dd>
                      </div>
                    </dl>
                    <p className="cs-tier-note" data-status={advice.tierStatus}>
                      {advice.tierNote}
                    </p>
                    {advice.items.length ? (
                      <ol className="cs-trace">
                        {advice.items.map((item) => (
                          <li key={item.id} data-status={item.status}>
                            <div className="cs-trace-head">
                              <strong>{item.label}</strong>
                              <span className="cs-trace-status">{statusLabels[item.status]}</span>
                            </div>
                            <p className="cs-trace-line">出处：{item.source || '未填写出处'}</p>
                            <p className="cs-trace-line">案例证据：{item.evidence || '未填写'}</p>
                            {item.note && <p className="cs-trace-note">{item.note}</p>}
                          </li>
                        ))}
                      </ol>
                    ) : (
                      <p className="cs-hint">该服务没有设置适用条件，本次判断仅依据客户层级。</p>
                    )}
                    {advice.unverifiedCount > 0 && (
                      <p className="cs-warning">
                        有 {advice.unverifiedCount}{' '}
                        项依据尚未核实，建议先向客户或内部系统确认后再办理。
                      </p>
                    )}
                    <div className="cs-follow">
                      <h3>下一步跟进</h3>
                      <p>{advice.followUp || '服务目录尚未填写办理路径。'}</p>
                      <p className="cs-source">依据：{advice.source || '未填写出处'}</p>
                    </div>
                  </>
                ) : (
                  <p className="cs-hint">
                    选择一项服务和一位客户案例后，这里会给出带出处、案例证据和跟进路径的建议。
                  </p>
                )}
              </section>
            </div>
          </div>
        )}
      </main>
    </>
  );
}
