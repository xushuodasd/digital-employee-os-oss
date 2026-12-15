import { useEffect, useId, useRef, useState } from 'react';
import {
  api,
  ApiError,
  type ApiWorkspace,
  type ApiWorkspaceRuntimePolicyView,
} from '../api/client';

type Scope = { token: string; orgId: string };

const networkNames: Record<ApiWorkspaceRuntimePolicyView['networkMode'], string> = {
  deployment: '沿用部署设置',
  private: '仅部署方允许的内网',
  disabled: '禁用工作区对外连接',
};

type Load =
  { attempt: number; policy: ApiWorkspaceRuntimePolicyView } | { attempt: number; error: string };

function displayPolicyError(error: unknown) {
  if (error instanceof ApiError) {
    if (error.status === 409) return '运行策略已在其他会话更新。重新读取后再保存。';
    if (error.status === 403) return '当前账号没有管理此工作区的权限。';
    if (error.code === 'WORKSPACE_NETWORK_POLICY_UNAVAILABLE')
      return '当前节点或网络拓扑不支持切换此网络模式。';
    if (error.status === 503) return '当前服务无法设置自动停止。工作区仍可手动启停。';
  }
  return '无法保存运行策略，请重试。';
}

export default function WorkspaceRuntimePolicySettings({
  token,
  orgId,
  workspaceId,
  showAIEngine = true,
}: Scope & { workspaceId: string; showAIEngine?: boolean }) {
  const titleId = useId();
  const formId = useId();
  const idleToggleId = useId();
  const idleSecondsId = useId();
  const networkId = useId();
  const webToggleId = useId();
  const aiEngineToggleId = useId();
  const webHintId = useId();
  const aiEngineHintId = useId();
  const [attempt, setAttempt] = useState(0);
  const [load, setLoad] = useState<Load>();
  const [idleDraft, setIdleDraft] = useState<string | null>();
  const [networkDraft, setNetworkDraft] = useState<ApiWorkspaceRuntimePolicyView['networkMode']>();
  const [webDraft, setWebDraft] = useState<boolean>();
  const [aiEngineDraft, setAiEngineDraft] = useState<boolean>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error?: boolean; reload?: boolean }>();
  const saveRequest = useRef<AbortController | undefined>(undefined);
  useEffect(() => {
    const controller = new AbortController();
    void api.getWorkspaceRuntimePolicy(token, orgId, workspaceId, controller.signal).then(
      (policy) => {
        if (!controller.signal.aborted) setLoad({ attempt, policy });
      },
      () => {
        if (!controller.signal.aborted) setLoad({ attempt, error: '无法读取工作区运行策略。' });
      },
    );
    return () => controller.abort();
  }, [attempt, orgId, token, workspaceId]);
  useEffect(() => () => saveRequest.current?.abort(), []);

  const policy = load?.attempt === attempt && 'policy' in load ? load.policy : undefined;
  const savedIdle = policy?.idleTimeoutSeconds ?? null;
  const idle = idleDraft !== undefined ? idleDraft : savedIdle === null ? null : String(savedIdle);
  const idleChanged =
    idleDraft !== undefined && idleDraft !== (savedIdle === null ? null : String(savedIdle));
  const network = networkDraft ?? policy?.networkMode;
  const networkModes = policy?.networkModes ?? [];
  const networkChanged = networkDraft !== undefined && networkDraft !== policy?.networkMode;
  const webAvailable = policy?.webAccessAvailable === true;
  // 部署未开放网页访问时，开关显示为未勾选（即使历史值为 true）并保持禁用。
  const savedWeb = webAvailable && (policy?.webAccessEnabled ?? true);
  const web = webDraft ?? savedWeb;
  const webChanged = webDraft !== undefined && webDraft !== savedWeb;
  const aiEngineAvailable = policy?.aiEngineAvailable === true;
  // 部署未启用按工作区 AI 引擎时，开关显示为未勾选（即使历史值为 true）并保持禁用。
  const savedAiEngine = aiEngineAvailable && (policy?.aiEngineEnabled ?? false);
  const aiEngine = aiEngineDraft ?? savedAiEngine;
  const aiEngineChanged = aiEngineDraft !== undefined && aiEngineDraft !== savedAiEngine;
  const pending = policy?.networkStatus === 'pending';
  const canSubmit =
    policy?.canManage &&
    (idleChanged ||
      networkChanged ||
      (webAvailable && webChanged) ||
      (aiEngineAvailable && aiEngineChanged) ||
      (pending && networkModes.length > 0)) &&
    (!idleChanged || policy.idleAvailable || idle === null) &&
    (!networkChanged || networkModes.includes(networkDraft));
  const reload = () => {
    setNotice(undefined);
    setAttempt((value) => value + 1);
  };

  async function save() {
    if (!policy || !network || saveRequest.current || !canSubmit || notice?.reload) return;
    const seconds = idle === null ? null : Number(idle);
    if (
      idle !== null &&
      (!/^\d+$/.test(idle.trim()) || seconds === null || seconds < 1 || seconds > 2147483647)
    ) {
      setNotice({ text: '空闲秒数须为 1 至 2147483647 的整数。', error: true });
      return;
    }
    const controller = new AbortController();
    saveRequest.current = controller;
    setBusy(true);
    setNotice(undefined);
    try {
      const result = await api.updateWorkspaceRuntimePolicy(
        token,
        orgId,
        workspaceId,
        {
          idleTimeoutSeconds: seconds,
          networkMode: network,
          revision: policy.revision,
          ...(webChanged ? { webAccessEnabled: web } : {}),
          ...(aiEngineChanged ? { aiEngineEnabled: aiEngine } : {}),
        },
        controller.signal,
      );
      if (!controller.signal.aborted) {
        setLoad({ attempt, policy: result });
        setIdleDraft(undefined);
        setNetworkDraft(undefined);
        setWebDraft(undefined);
        setAiEngineDraft(undefined);
        if (result.networkStatus !== 'pending') setNotice({ text: '已保存运行策略' });
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        setNotice({
          text: displayPolicyError(error),
          error: true,
          reload: error instanceof ApiError && [403, 409, 503].includes(error.status),
        });
      }
    } finally {
      if (!controller.signal.aborted) {
        saveRequest.current = undefined;
        setBusy(false);
      }
    }
  }

  return (
    <section className="settings-group" aria-labelledby={titleId}>
      {policy ? (
        <form
          id={formId}
          className="settings-policy-form"
          aria-label="修改运行策略"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <div className="settings-group-head">
            <h2 id={titleId}>运行策略</h2>
            {policy.canManage ? (
              <button
                type="submit"
                className="settings-action settings-action--primary"
                disabled={!canSubmit || busy || notice?.reload}
              >
                {busy
                  ? '正在保存…'
                  : pending && !idleChanged && !networkChanged && !webChanged && !aiEngineChanged
                    ? '重试应用网络策略'
                    : '保存策略'}
              </button>
            ) : null}
          </div>
          <div className="settings-line">
            <div className="settings-line-copy">
              <label className="settings-line-title" htmlFor={idleToggleId}>
                自动停止空闲工作区
              </label>
              <p className="settings-line-desc">空闲超时后自动停止容器，卷内文件保留。</p>
            </div>
            <div className="settings-line-control">
              <input
                id={idleToggleId}
                type="checkbox"
                checked={idle !== null}
                disabled={
                  !policy.canManage || busy || (!policy.idleAvailable && savedIdle === null)
                }
                onChange={(event) => {
                  setIdleDraft(event.target.checked ? String(savedIdle ?? 300) : null);
                  if (!notice?.reload) setNotice(undefined);
                }}
              />
            </div>
          </div>
          {idle !== null ? (
            <div className="settings-line">
              <div className="settings-line-copy">
                <label className="settings-line-title" htmlFor={idleSecondsId}>
                  空闲秒数
                </label>
              </div>
              <div className="settings-line-control">
                <input
                  id={idleSecondsId}
                  className="settings-input"
                  inputMode="numeric"
                  value={idle}
                  disabled={!policy.canManage || !policy.idleAvailable || busy}
                  onChange={(event) => {
                    setIdleDraft(event.target.value);
                    if (!notice?.reload) setNotice(undefined);
                  }}
                />
              </div>
            </div>
          ) : null}
          <div className="settings-line">
            <div className="settings-line-copy">
              <label className="settings-line-title" htmlFor={networkId}>
                网络访问
              </label>
              <p className="settings-line-desc">控制工作区对外连接。</p>
            </div>
            <div className="settings-line-control">
              <select
                id={networkId}
                className="settings-input"
                value={network}
                disabled={!policy.canManage || networkModes.length === 0 || busy}
                onChange={(event) => {
                  const selected = networkModes.find((mode) => mode === event.target.value);
                  if (selected) setNetworkDraft(selected);
                  if (!notice?.reload) setNotice(undefined);
                }}
              >
                {Array.from(new Set([policy.networkMode, ...networkModes])).map((mode) => (
                  <option key={mode} value={mode} disabled={!networkModes.includes(mode)}>
                    {networkNames[mode]}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="settings-line">
            <div className="settings-line-copy">
              <label className="settings-line-title" htmlFor={webToggleId}>
                允许网页访问
              </label>
              <p id={webHintId} className="settings-line-desc">
                {webAvailable
                  ? '允许数字员工和你在工作区中读取公开网页正文。'
                  : '部署未开放网页访问。'}
              </p>
            </div>
            <div className="settings-line-control">
              <input
                id={webToggleId}
                type="checkbox"
                checked={web}
                disabled={!policy.canManage || busy || !webAvailable}
                aria-describedby={webHintId}
                onChange={(event) => {
                  setWebDraft(event.target.checked);
                  if (!notice?.reload) setNotice(undefined);
                }}
              />
            </div>
          </div>
          {showAIEngine ? (
            <div className="settings-line">
              <div className="settings-line-copy">
                <label className="settings-line-title" htmlFor={aiEngineToggleId}>
                  AI 引擎
                </label>
                <p id={aiEngineHintId} className="settings-line-desc">
                  {aiEngineAvailable
                    ? '为当前工作区启用按工作区隔离的 AI 引擎。'
                    : '当前部署未启用按工作区 AI 引擎'}
                </p>
              </div>
              <div className="settings-line-control">
                <input
                  id={aiEngineToggleId}
                  type="checkbox"
                  checked={aiEngine}
                  disabled={!policy.canManage || busy || !aiEngineAvailable}
                  aria-describedby={aiEngineHintId}
                  onChange={(event) => {
                    setAiEngineDraft(event.target.checked);
                    if (!notice?.reload) setNotice(undefined);
                  }}
                />
              </div>
            </div>
          ) : null}
          {pending ? (
            <div className="settings-line">
              <div className="settings-line-copy">
                <p className="settings-line-desc" role="status">
                  网络策略待生效。节点尚未确认当前设置。
                </p>
              </div>
            </div>
          ) : null}
          {!policy.canManage ? (
            <div className="settings-line">
              <div className="settings-line-copy">
                <p className="settings-line-desc">仅工作区管理员可修改。</p>
              </div>
            </div>
          ) : null}
          {policy.canManage && !policy.idleAvailable ? (
            <div className="settings-line">
              <div className="settings-line-copy">
                <p className="settings-line-desc">此部署暂不可自动停止工作区。</p>
              </div>
              {!notice?.reload ? (
                <div className="settings-line-control">
                  <button type="button" className="settings-action" onClick={reload}>
                    重新读取
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}
          {notice ? (
            <div className="settings-line">
              <div className="settings-line-copy">
                <p
                  className={
                    notice.error ? 'settings-line-desc settings-inline-error' : 'settings-line-desc'
                  }
                  role={notice.error ? 'alert' : 'status'}
                >
                  {notice.text}
                </p>
              </div>
              {notice.reload ? (
                <div className="settings-line-control">
                  <button type="button" className="settings-action" onClick={reload}>
                    重新读取
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}
        </form>
      ) : (
        <>
          <div className="settings-group-head">
            <h2 id={titleId}>运行策略</h2>
          </div>
          {load?.attempt !== attempt ? (
            <div className="settings-line">
              <div className="settings-line-copy">
                <p className="settings-line-desc" role="status">
                  正在读取运行策略…
                </p>
              </div>
            </div>
          ) : null}
          {load?.attempt === attempt && 'error' in load ? (
            <div className="settings-line">
              <div className="settings-line-copy">
                <p className="settings-line-desc settings-inline-error" role="alert">
                  {load.error}
                </p>
              </div>
              <div className="settings-line-control">
                <button type="button" className="settings-action" onClick={reload}>
                  重新读取
                </button>
              </div>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}

export function TeamWorkspaceRuntimePolicySettings({ token, orgId }: Scope) {
  const [items, setItems] = useState<ApiWorkspace[]>();
  const [selected, setSelected] = useState('');
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void api.listWorkspaces(token, orgId, controller.signal).then(
      ({ items }) => {
        if (!controller.signal.aborted) setItems(items.filter(({ kind }) => kind === 'team'));
      },
      () => {
        if (!controller.signal.aborted) setError(true);
      },
    );
    return () => controller.abort();
  }, [attempt, orgId, token]);
  const workspaceId = items?.find(({ id }) => id === selected)?.id ?? items?.[0]?.id;
  return (
    <section
      className="settings-pane settings-pane--container settings-pane--flat"
      aria-label="团队工作区策略"
    >
      <header className="settings-pane-header">
        <h1>工作区策略</h1>
      </header>
      {error ? (
        <div className="settings-actions">
          <p className="settings-inline-error" role="alert">
            无法读取团队工作区。
          </p>
          <button
            type="button"
            className="settings-action"
            onClick={() => {
              setError(false);
              setAttempt((value) => value + 1);
            }}
          >
            重新读取
          </button>
        </div>
      ) : items === undefined ? (
        <p role="status">正在读取团队工作区…</p>
      ) : workspaceId ? (
        <>
          <label className="settings-field settings-policy-selection">
            <span className="settings-field-label">团队工作区</span>
            <select
              className="settings-input"
              value={workspaceId}
              onChange={(event) => setSelected(event.target.value)}
            >
              {items.map(({ id }) => (
                <option key={id} value={id}>
                  工作区 {id.slice(0, 8)}
                </option>
              ))}
            </select>
          </label>
          <WorkspaceRuntimePolicySettings
            key={workspaceId}
            token={token}
            orgId={orgId}
            workspaceId={workspaceId}
            showAIEngine={false}
          />
        </>
      ) : (
        <p className="settings-empty">当前账号没有可访问的团队工作区。</p>
      )}
    </section>
  );
}
