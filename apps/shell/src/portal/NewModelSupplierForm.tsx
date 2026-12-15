import { useRef, useState, type FormEvent } from 'react';
import { Plug } from 'lucide-react';
import { ApiError, api } from '../api/client';
import type { ModelChannel, ModelOperations, ModelProtocol } from '../api/modelOperations';
import { newId } from '../shell/id';
import { FormFeedback } from './ConsoleNotices';
import { ModelField } from './ModelOperationFields';
import { isModelConflict, modelOperationError } from './modelOperationErrors';
import { miniMaxVideoBaseUrl } from './modelMappingPresets';
import { modelConfigurationBody, operationIdPattern, protocolLabels } from './modelOperationForm';

type NewModelSupplierFormProps = {
  token: string;
  configuration: ModelOperations;
  onChange: (value: ModelOperations) => void;
  onSaved: (id: string) => void;
  onCancel: () => void;
  onBusyChange: (busy: boolean) => void;
};

type IssuedConnection = { channel: ModelChannel; credentialId: string };

const qwenIdPattern = new RegExp(`^(?:${operationIdPattern})$`);
const endpoints: Partial<Record<ModelProtocol, string>> = {
  deepseek: 'https://api.deepseek.com',
  glm: 'https://open.bigmodel.cn',
  minimax: miniMaxVideoBaseUrl,
};

function validEndpoint(value: string) {
  try {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      !!url.hostname &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
    );
  } catch {
    return false;
  }
}

export function NewModelSupplierForm({
  token,
  configuration,
  onChange,
  onSaved,
  onCancel,
  onBusyChange,
}: NewModelSupplierFormProps) {
  const [protocol, setProtocol] = useState<ModelProtocol>('openai_compatible');
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [region, setRegion] = useState('');
  const [workspace, setWorkspace] = useState('');
  const [pending, setPending] = useState<IssuedConnection | null>(null);
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const active = useRef(false);

  function begin() {
    active.current = true;
    setBusy(true);
    onBusyChange(true);
  }

  function end() {
    active.current = false;
    setBusy(false);
    onBusyChange(false);
  }

  function finish(snapshot: ModelOperations, id: string) {
    onChange(snapshot);
    setPending(null);
    onSaved(id);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (active.current || stale) return;
    const form = event.currentTarget;
    const secret = String(new FormData(form).get('apiKey') ?? '').trim();
    if (
      !validEndpoint(url.trim()) ||
      (protocol === 'qwen' &&
        [region.trim(), workspace.trim()].some((value) => value && !qwenIdPattern.test(value)))
    ) {
      setError('请填写有效的 HTTPS API 基础地址。地域和工作空间只能包含字母、数字及 . _ : -。');
      return;
    }
    if (!secret) {
      setError('请输入 API Key。');
      return;
    }
    // Clear the secret before any request so it is never retained by the form after submission.
    const keyInput = form.elements.namedItem('apiKey');
    if (keyInput instanceof HTMLInputElement) keyInput.value = '';
    begin();
    setError('');
    let channelConfirmed = false;
    try {
      let target = pending;
      if (!target) {
        const endpointId = newId();
        const credentialId = newId();
        target = {
          channel: {
            id: newId(),
            name: name.trim() || protocolLabels[protocol],
            protocol,
            endpoints: [{ id: endpointId, url: url.trim() }],
            credentials: [{ id: credentialId, endpointId, label: 'API Key' }],
            ...(protocol === 'qwen' && region.trim() ? { region: region.trim() } : {}),
            ...(protocol === 'qwen' && workspace.trim() ? { workspace: workspace.trim() } : {}),
          },
          credentialId,
        };
        // Keep the issued IDs even if the response is lost, so a retry cannot duplicate this supplier.
        setPending(target);
      }
      const issued = target;
      let current = configuration;
      if (!current.channels.some((channel) => channel.id === issued.channel.id)) {
        try {
          current =
            (await api.saveModelOperations(
              token,
              modelConfigurationBody(current, {
                channels: [...current.channels, issued.channel],
              }),
            )) ?? (await api.modelOperations(token));
        } catch (failure) {
          if (failure instanceof ApiError && failure.status === 400) setPending(null);
          throw failure;
        }
        onChange(current);
      }
      channelConfirmed = true;
      await api.saveModelCredential(token, issued.credentialId, current.revision, secret);
      try {
        finish(await api.modelOperations(token), issued.channel.id);
      } catch (failure) {
        setStale(true);
        setError(
          modelOperationError(
            failure,
            token,
            '供应商和 API Key 已保存，但最新配置未能加载。请重新加载配置后继续。',
          ),
        );
      }
    } catch (failure) {
      if (isModelConflict(failure)) setStale(true);
      setError(
        modelOperationError(
          failure,
          token,
          channelConfirmed
            ? '供应商已添加，但 API Key 未保存。请重新输入 API Key 后重试。'
            : '供应商和 API Key 均未确认保存，请核对信息后重试，或重新加载配置。',
        ),
      );
    } finally {
      end();
    }
  }

  async function refresh() {
    if (active.current) return;
    begin();
    setError('');
    try {
      const fresh = await api.modelOperations(token);
      onChange(fresh);
      setStale(false);
      const target = pending;
      const channel = target && fresh.channels.find((entry) => entry.id === target.channel.id);
      // A lost Key response can be settled from the refreshed snapshot instead of resubmitting it.
      if (target && channel) {
        const credential = channel.credentials.find((entry) => entry.id === target.credentialId);
        if (credential?.configured) finish(fresh, channel.id);
      }
    } catch (failure) {
      if (isModelConflict(failure)) setStale(true);
      setError(modelOperationError(failure, token, '刷新配置失败，请重试。'));
    } finally {
      end();
    }
  }

  return (
    <form className="mc-supplier-form" onSubmit={submit} noValidate aria-busy={busy}>
      <FormFeedback error={error} />
      {stale && (
        <button
          type="button"
          className="portal-console-button"
          disabled={busy}
          onClick={() => void refresh()}
        >
          重新加载配置
        </button>
      )}
      <fieldset disabled={busy || stale}>
        <div className="portal-console-field-row">
          <label className="portal-console-field">
            供应商协议
            <select
              value={protocol}
              disabled={Boolean(pending)}
              onChange={(event) => {
                const value = event.target.value as ModelProtocol;
                setProtocol(value);
                setUrl(endpoints[value] ?? '');
                setRegion('');
                setWorkspace('');
                setError('');
              }}
            >
              {Object.entries(protocolLabels).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <ModelField
            label="名称（可选）"
            placeholder={protocolLabels[protocol]}
            maxLength={128}
            value={name}
            disabled={Boolean(pending)}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <ModelField
          label="API 基础地址（HTTPS）"
          type="url"
          required
          placeholder={
            protocol === 'openai_compatible' ? 'https://gateway.example.com/v1' : 'https://'
          }
          value={url}
          disabled={Boolean(pending)}
          onChange={(event) => setUrl(event.target.value)}
        />
        {protocol === 'qwen' && (
          <details>
            <summary className="model-console-link">地域与工作空间（可选）</summary>
            <div className="portal-console-field-row">
              <ModelField
                label="地域"
                placeholder="cn-beijing"
                value={region}
                disabled={Boolean(pending)}
                onChange={(event) => setRegion(event.target.value)}
              />
              <ModelField
                label="工作空间"
                value={workspace}
                disabled={Boolean(pending)}
                onChange={(event) => setWorkspace(event.target.value)}
              />
            </div>
          </details>
        )}
        <ModelField
          label="API Key"
          name="apiKey"
          type="password"
          required
          autoComplete="new-password"
          spellCheck={false}
          maxLength={4096}
          placeholder="输入供应商签发的 API Key"
        />
        <div className="portal-console-field-row">
          <button className="portal-console-button is-primary" type="submit">
            <Plug size={16} aria-hidden="true" />
            {busy ? '正在保存…' : pending ? '重试保存 Key' : '添加供应商'}
          </button>
          <button
            className="portal-console-button"
            type="button"
            disabled={busy}
            onClick={onCancel}
          >
            取消
          </button>
        </div>
      </fieldset>
    </form>
  );
}
