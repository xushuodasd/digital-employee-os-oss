import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, api, type ApiWorkspaceAIKey } from '../api/client';
import type { OfficialModelCatalogItem } from '../api/modelOperations';
import { mutationError } from './consoleMutationError';
import './console-api-keys.css';

const numberFormat = new Intl.NumberFormat('zh-CN');
const dateFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium' });

type PageStatus = 'loading' | 'ready' | 'no-workspace' | 'unavailable' | 'error';

type SecretDisplay = { title: string; secret: string };

function isAIKeysUnavailable(error: unknown) {
  return error instanceof ApiError && error.status === 503 && error.code === 'AI_KEYS_UNAVAILABLE';
}

function statusLabel(status: string) {
  if (status === 'active') return '启用';
  if (status === 'revoked') return '已吊销';
  return status || '未知';
}

export function ConsoleApiKeys({ token, orgId }: { token: string; orgId: string }) {
  const [status, setStatus] = useState<PageStatus>('loading');
  const [workspaceId, setWorkspaceId] = useState<string | null>(null);
  const [keys, setKeys] = useState<ApiWorkspaceAIKey[]>([]);
  const [models, setModels] = useState<OfficialModelCatalogItem[]>([]);
  const [revision, setRevision] = useState(0);
  const [secretDisplay, setSecretDisplay] = useState<SecretDisplay | null>(null);
  const [copied, setCopied] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState('');
  const [limit, setLimit] = useState('0');
  const [expires, setExpires] = useState('');
  const [selectedModels, setSelectedModels] = useState<string[]>([]);
  const secretRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let current = true;
    api.listOfficialModels(token, orgId).then(
      (result) => {
        if (current) setModels(result.models.filter((model) => model.enabled));
      },
      () => {
        if (current) setModels([]);
      },
    );
    return () => {
      current = false;
    };
  }, [token, orgId, revision]);

  useEffect(() => {
    let current = true;
    setStatus('loading');
    setWorkspaceId(null);
    setKeys([]);
    void (async () => {
      try {
        const workspaces = await api.listWorkspaces(token, orgId);
        if (!current) return;
        const personal = workspaces.items.find((workspace) => workspace.kind === 'personal');
        if (!personal) {
          setStatus('no-workspace');
          return;
        }
        setWorkspaceId(personal.id);
        try {
          const result = await api.listWorkspaceAIKeys(token, orgId, personal.id);
          if (!current) return;
          setKeys(result.items);
          setStatus('ready');
        } catch (error) {
          if (!current) return;
          setStatus(isAIKeysUnavailable(error) ? 'unavailable' : 'error');
        }
      } catch (error) {
        if (!current) return;
        setStatus(isAIKeysUnavailable(error) ? 'unavailable' : 'error');
      }
    })();
    return () => {
      current = false;
    };
  }, [token, orgId, revision]);

  const reloadKeys = useCallback(
    async (id: string) => {
      const result = await api.listWorkspaceAIKeys(token, orgId, id);
      setKeys(result.items);
      setStatus('ready');
    },
    [token, orgId],
  );

  async function refreshAfterMutation(id: string) {
    try {
      await reloadKeys(id);
    } catch {
      setActionError('操作已完成，但列表刷新失败，请刷新页面。');
    }
  }

  function showSecret(title: string, secret: string) {
    setSecretDisplay({ title, secret });
    setCopied(false);
  }

  async function copySecret() {
    const secret = secretDisplay?.secret;
    if (!secret) return;
    secretRef.current?.focus();
    secretRef.current?.select();
    if (!navigator.clipboard?.writeText) {
      setCopied(false);
      return;
    }
    try {
      await navigator.clipboard.writeText(secret);
      setCopied(true);
    } catch {
      // Keeping the value selected still lets the user copy it manually.
      setCopied(false);
    }
  }

  async function createKey(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!workspaceId || busy) return;
    const trimmed = name.trim();
    if (!trimmed) {
      setActionError('请输入密钥名称。');
      return;
    }
    const monthlyTokenLimit = Number(limit);
    if (!Number.isInteger(monthlyTokenLimit) || monthlyTokenLimit < 0) {
      setActionError('月限额需为不小于 0 的整数。');
      return;
    }
    setBusy(true);
    setActionError(null);
    try {
      const result = await api.createWorkspaceAIKey(token, orgId, workspaceId, {
        name: trimmed,
        monthlyTokenLimit,
        ...(selectedModels.length ? { allowedModels: selectedModels } : {}),
        ...(expires ? { expiresAt: new Date(`${expires}T23:59:59`).toISOString() } : {}),
      });
      showSecret(`新密钥「${result.key.name}」`, result.secret);
      setName('');
      setLimit('0');
      setExpires('');
      setSelectedModels([]);
      await refreshAfterMutation(workspaceId);
    } catch (error) {
      setActionError(mutationError(error, token, '创建密钥失败。'));
    } finally {
      setBusy(false);
    }
  }

  async function rotateKey(key: ApiWorkspaceAIKey) {
    if (!workspaceId || busy) return;
    setBusy(true);
    setActionError(null);
    try {
      const result = await api.rotateWorkspaceAIKey(token, orgId, workspaceId, key.id);
      showSecret(`新密钥「${result.key.name}」`, result.secret);
      await refreshAfterMutation(workspaceId);
    } catch (error) {
      setActionError(mutationError(error, token, '轮换密钥失败。'));
    } finally {
      setBusy(false);
    }
  }

  async function revokeKey(key: ApiWorkspaceAIKey) {
    if (!workspaceId || busy) return;
    const confirmed = window.confirm(`确定吊销「${key.name}」吗？使用该密钥的应用将立即失去访问。`);
    if (!confirmed) return;
    setBusy(true);
    setActionError(null);
    try {
      await api.revokeWorkspaceAIKey(token, orgId, workspaceId, key.id);
      await refreshAfterMutation(workspaceId);
    } catch (error) {
      setActionError(mutationError(error, token, '吊销密钥失败。'));
    } finally {
      setBusy(false);
    }
  }

  function toggleModel(id: string, checked: boolean) {
    setSelectedModels((current) =>
      checked ? [...current, id] : current.filter((model) => model !== id),
    );
  }

  return (
    <div className="portal-api-keys-page">
      {secretDisplay ? (
        <section
          className="portal-console-panel portal-api-keys-secret"
          aria-labelledby="api-keys-secret-title"
        >
          <h2 id="api-keys-secret-title">{secretDisplay.title}</h2>
          <p className="portal-api-keys-warning" role="alert">
            请立即复制并妥善保存。此密钥只显示一次，关闭后将无法再次查看。
          </p>
          <div className="portal-api-keys-secret-row">
            <input
              ref={secretRef}
              className="portal-api-keys-secret-input"
              aria-label="完整密钥"
              readOnly
              value={secretDisplay.secret}
              onFocus={(event) => event.currentTarget.select()}
            />
            <button
              type="button"
              className="portal-console-button"
              onClick={() => void copySecret()}
            >
              复制
            </button>
            <button
              type="button"
              className="portal-console-button"
              onClick={() => setSecretDisplay(null)}
            >
              我已保存
            </button>
          </div>
          {copied ? (
            <p role="status" className="portal-api-keys-copied">
              已复制到剪贴板。
            </p>
          ) : null}
        </section>
      ) : null}

      {status === 'loading' ? (
        <section className="portal-console-panel">
          <p className="portal-console-muted" role="status">
            正在加载 API 密钥…
          </p>
        </section>
      ) : null}

      {status === 'no-workspace' ? (
        <section className="portal-console-panel">
          <p className="portal-console-muted">尚未创建个人工作区</p>
          <p className="portal-console-muted">创建个人工作区后即可管理 AI 访问密钥。</p>
        </section>
      ) : null}

      {status === 'unavailable' ? (
        <section className="portal-console-panel">
          <p className="portal-console-muted">部署未开启 AI 接入</p>
        </section>
      ) : null}

      {status === 'error' ? (
        <section className="portal-console-panel">
          <div className="portal-console-actions">
            <p className="portal-console-error" role="alert">
              API 密钥暂时无法加载。
            </p>
            <button
              className="portal-console-button"
              type="button"
              onClick={() => setRevision((value) => value + 1)}
            >
              重新加载
            </button>
          </div>
        </section>
      ) : null}

      {status === 'ready' ? (
        <>
          <p className="portal-console-muted">
            轮换或吊销后，已打开的个人程序会在下次打开时使用新密钥；交互式工作区需重启后生效。
          </p>
          {actionError ? (
            <p className="portal-console-error" role="alert">
              {actionError}
            </p>
          ) : null}

          <form
            className="portal-console-panel portal-api-keys-form"
            aria-label="创建 API 密钥"
            onSubmit={(event) => void createKey(event)}
          >
            <header className="portal-api-keys-form-head">
              <h2>创建密钥</h2>
              <p>为个人工作区中的程序或外部工具创建访问平台 AI 的密钥。</p>
            </header>
            <div className="portal-api-keys-fields">
              <label className="portal-api-keys-field">
                <span>名称</span>
                <input
                  className="portal-api-keys-input"
                  aria-label="密钥名称"
                  maxLength={64}
                  required
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </label>
              <label className="portal-api-keys-field">
                <span>每月 Token 限额</span>
                <input
                  className="portal-api-keys-input"
                  aria-label="每月 Token 限额"
                  inputMode="numeric"
                  value={limit}
                  onChange={(event) => setLimit(event.target.value)}
                />
                <small>0 表示不限。</small>
              </label>
              <label className="portal-api-keys-field">
                <span>有效期</span>
                <input
                  className="portal-api-keys-input"
                  type="date"
                  aria-label="有效期"
                  value={expires}
                  onChange={(event) => setExpires(event.target.value)}
                />
                <small>留空表示长期有效。</small>
              </label>
            </div>
            <fieldset className="portal-api-keys-models">
              <legend>模型范围</legend>
              <p className="portal-api-keys-hint">不勾选表示可使用全部模型。</p>
              {models.length === 0 ? (
                <p className="portal-api-keys-hint">模型列表暂不可用，将允许全部模型。</p>
              ) : (
                <div className="portal-api-keys-model-options">
                  {models.map((model) => (
                    <label key={model.id} className="portal-api-keys-model">
                      <input
                        type="checkbox"
                        checked={selectedModels.includes(model.id)}
                        onChange={(event) => toggleModel(model.id, event.target.checked)}
                      />
                      <span>{model.displayName}</span>
                    </label>
                  ))}
                </div>
              )}
            </fieldset>
            <div className="portal-api-keys-actions">
              <button
                className="portal-console-button"
                type="submit"
                disabled={busy}
                aria-busy={busy || undefined}
              >
                创建密钥
              </button>
            </div>
          </form>

          <section className="portal-console-panel" aria-labelledby="api-keys-list-title">
            <div className="portal-api-keys-list-head">
              <h2 id="api-keys-list-title">密钥列表</h2>
              <span className="portal-api-keys-count">{keys.length} 个密钥</span>
            </div>
            {keys.length === 0 ? (
              <p className="portal-usage-empty">还没有创建 API 密钥。</p>
            ) : (
              <div className="portal-api-keys-table-wrap">
                <table className="portal-api-keys-table">
                  <caption className="portal-api-keys-sr-only">API 密钥列表</caption>
                  <thead>
                    <tr>
                      <th scope="col">名称</th>
                      <th scope="col">前缀</th>
                      <th scope="col">已用 Token</th>
                      <th scope="col">每月限额</th>
                      <th scope="col">状态</th>
                      <th scope="col">有效期</th>
                      <th scope="col">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {keys.map((key) => (
                      <tr key={key.id}>
                        <td className="portal-api-keys-name">
                          <strong>{key.name}</strong>
                          <small>
                            {key.allowedModels.length ? key.allowedModels.join('、') : '全部模型'}
                          </small>
                        </td>
                        <td>
                          <code className="portal-api-keys-prefix">{key.prefix}</code>
                        </td>
                        <td className="portal-api-keys-numeric">
                          {numberFormat.format(key.tokensUsed)}
                        </td>
                        <td className="portal-api-keys-numeric">
                          {key.monthlyTokenLimit === 0
                            ? '不限'
                            : numberFormat.format(key.monthlyTokenLimit)}
                        </td>
                        <td>
                          <span className={`portal-api-keys-status is-${key.status}`}>
                            {statusLabel(key.status)}
                          </span>
                        </td>
                        <td className="portal-api-keys-date">
                          {key.expiresAt ? dateFormat.format(new Date(key.expiresAt)) : '长期有效'}
                        </td>
                        <td>
                          <div className="portal-api-keys-row-actions">
                            <button
                              type="button"
                              className="portal-console-button"
                              aria-label={`轮换 ${key.name}`}
                              disabled={busy || key.status !== 'active'}
                              onClick={() => void rotateKey(key)}
                            >
                              轮换
                            </button>
                            <button
                              type="button"
                              className="portal-console-button portal-api-keys-danger"
                              aria-label={`吊销 ${key.name}`}
                              disabled={busy || key.status !== 'active'}
                              onClick={() => void revokeKey(key)}
                            >
                              吊销
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      ) : null}
    </div>
  );
}
