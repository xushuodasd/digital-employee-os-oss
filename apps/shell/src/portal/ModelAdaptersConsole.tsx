import { useState, type FormEvent } from 'react';
import { api, type ApiModelAdapter, type ApiModelAdapters } from '../api/client';
import { mutationError } from './consoleMutationError';
import { FormFeedback, ResourceNotice } from './ConsoleNotices';
import type { BillingResource } from './useBillingResource';

const priceFields = {
  inputMicrosPer1K: '用户输入费率',
  outputMicrosPer1K: '用户输出费率',
  upstreamInputMicrosPer1K: '上游输入成本',
  upstreamOutputMicrosPer1K: '上游输出成本',
} as const;

type PriceField = keyof typeof priceFields;
const logicalModelId = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const upstreamModelId = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,191}$/;

function rateMicros(value: string) {
  const match = /^(\d+)(?:\.(\d{1,3}))?$/.exec(value);
  if (!match) return null;
  const rate = Number(match[1]) * 1_000 + Number((match[2] ?? '').padEnd(3, '0'));
  return Number.isSafeInteger(rate) && rate <= 100_000_000 ? rate : null;
}

function priceDraft(adapter?: ApiModelAdapter): Record<PriceField, string> {
  return {
    inputMicrosPer1K: adapter ? String(adapter.inputMicrosPer1K / 1_000) : '',
    outputMicrosPer1K: adapter ? String(adapter.outputMicrosPer1K / 1_000) : '',
    upstreamInputMicrosPer1K: String((adapter?.upstreamInputMicrosPer1K ?? 0) / 1_000),
    upstreamOutputMicrosPer1K: String((adapter?.upstreamOutputMicrosPer1K ?? 0) / 1_000),
  };
}

function ModelAdapterForm({
  token,
  adapter,
  providers,
  onSaved,
}: {
  token: string;
  adapter?: ApiModelAdapter;
  providers: ApiModelAdapters['providers'];
  onSaved: (adapter: ApiModelAdapter) => void;
}) {
  const [id, setId] = useState(adapter?.id ?? '');
  const [displayName, setDisplayName] = useState(adapter?.displayName ?? '');
  const [providerId, setProviderId] = useState(adapter?.providerId ?? providers[0]?.id ?? '');
  const [upstreamModel, setUpstreamModel] = useState(adapter?.upstreamModel ?? '');
  const [maxOutputTokens, setMaxOutputTokens] = useState(String(adapter?.maxOutputTokens ?? 2048));
  const [maxTokensField, setMaxTokensField] = useState<ApiModelAdapter['maxTokensField']>(
    adapter?.maxTokensField ?? 'max_tokens',
  );
  const [temperatureMode, setTemperatureMode] = useState<ApiModelAdapter['temperatureMode']>(
    adapter?.temperatureMode ?? 'request',
  );
  const [temperature, setTemperature] = useState(String(adapter?.defaultTemperature ?? 0.7));
  const [prices, setPrices] = useState(() => priceDraft(adapter));
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const providerAvailable = providers.some((provider) => provider.id === providerId);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const maxOutput = Number(maxOutputTokens);
    const defaultTemperature = Number(temperature);
    const inputMicrosPer1K = rateMicros(prices.inputMicrosPer1K);
    const outputMicrosPer1K = rateMicros(prices.outputMicrosPer1K);
    const upstreamInputMicrosPer1K = rateMicros(prices.upstreamInputMicrosPer1K);
    const upstreamOutputMicrosPer1K = rateMicros(prices.upstreamOutputMicrosPer1K);
    if (
      !logicalModelId.test(id.trim()) ||
      !upstreamModelId.test(upstreamModel.trim()) ||
      !displayName.trim() ||
      new TextEncoder().encode(displayName.trim()).length > 128 ||
      !providerAvailable
    ) {
      setError('请核对模型 ID、显示名称和上游模型名称，并选择可用的上游。');
      return;
    }
    if (!Number.isInteger(maxOutput) || maxOutput < 1 || maxOutput > 1_048_576) {
      setError('最大输出必须在 1 至 1,048,576 Token 之间。');
      return;
    }
    if (
      temperatureMode === 'default' &&
      (!temperature.trim() ||
        !Number.isFinite(defaultTemperature) ||
        defaultTemperature < 0 ||
        defaultTemperature > 2)
    ) {
      setError('默认 temperature 必须在 0 到 2 之间。');
      return;
    }
    if (
      inputMicrosPer1K === null ||
      outputMicrosPer1K === null ||
      upstreamInputMicrosPer1K === null ||
      upstreamOutputMicrosPer1K === null
    ) {
      setError('费率须在 0 至 100,000 元之间，最多三位小数。');
      return;
    }

    setError('');
    setSaving(true);
    try {
      const saved = await api.saveModelAdapter(token, id.trim(), {
        displayName: displayName.trim(),
        providerId,
        upstreamModel: upstreamModel.trim(),
        maxOutputTokens: maxOutput,
        maxTokensField,
        temperatureMode,
        ...(temperatureMode === 'default' ? { defaultTemperature } : {}),
        inputMicrosPer1K,
        outputMicrosPer1K,
        upstreamInputMicrosPer1K,
        upstreamOutputMicrosPer1K,
      });
      onSaved(saved);
    } catch (failure) {
      setError(
        mutationError(failure, token, '暂时无法保存。请核对模型 ID、参数和上游状态后重试。'),
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="portal-console-form" onSubmit={save}>
      <fieldset className="portal-console-form" disabled={saving}>
        <legend>模型连接</legend>
        <div className="portal-console-field-row">
          <label className="portal-console-field">
            逻辑模型 ID
            <input
              required
              value={id}
              maxLength={64}
              readOnly={Boolean(adapter)}
              onChange={(event) => setId(event.target.value)}
            />
          </label>
          <label className="portal-console-field">
            显示名称
            <input
              required
              value={displayName}
              maxLength={128}
              onChange={(event) => setDisplayName(event.target.value)}
            />
          </label>
          <label className="portal-console-field">
            上游
            <select
              required
              value={providerId}
              onChange={(event) => setProviderId(event.target.value)}
            >
              {!providerAvailable && (
                <option value={providerId}>
                  {providerId || '请选择上游'}
                  {providerId ? '（当前不可用）' : ''}
                </option>
              )}
              {providers.map((provider) => (
                <option value={provider.id} key={provider.id}>
                  {provider.id}
                </option>
              ))}
            </select>
          </label>
          <label className="portal-console-field">
            上游模型名称
            <input
              required
              value={upstreamModel}
              maxLength={192}
              onChange={(event) => setUpstreamModel(event.target.value)}
            />
          </label>
        </div>
      </fieldset>
      <fieldset className="portal-console-form" disabled={saving}>
        <legend>参数适配</legend>
        <div className="portal-console-field-row">
          <label className="portal-console-field">
            最大输出 Token
            <input
              required
              type="number"
              min="1"
              max="1048576"
              step="1"
              value={maxOutputTokens}
              onChange={(event) => setMaxOutputTokens(event.target.value)}
            />
          </label>
          <label className="portal-console-field">
            上游输出长度字段
            <select
              value={maxTokensField}
              onChange={(event) =>
                setMaxTokensField(
                  event.target.value === 'max_completion_tokens'
                    ? 'max_completion_tokens'
                    : 'max_tokens',
                )
              }
            >
              <option value="max_tokens">max_tokens</option>
              <option value="max_completion_tokens">max_completion_tokens</option>
            </select>
          </label>
          <label className="portal-console-field">
            temperature 处理
            <select
              value={temperatureMode}
              onChange={(event) =>
                setTemperatureMode(event.target.value as ApiModelAdapter['temperatureMode'])
              }
            >
              <option value="request">沿用请求值</option>
              <option value="default">缺省时使用默认值</option>
              <option value="omit">省略此参数</option>
            </select>
          </label>
          {temperatureMode === 'default' && (
            <label className="portal-console-field">
              默认 temperature
              <input
                required
                type="number"
                min="0"
                max="2"
                step="any"
                value={temperature}
                onChange={(event) => setTemperature(event.target.value)}
              />
            </label>
          )}
        </div>
      </fieldset>
      <fieldset className="portal-console-form" disabled={saving}>
        <legend>计费（元／百万 Token）</legend>
        <div className="portal-console-field-row">
          {(Object.keys(priceFields) as PriceField[]).map((field) => (
            <label className="portal-console-field" key={field}>
              {priceFields[field]}
              <input
                required
                inputMode="decimal"
                value={prices[field]}
                onChange={(event) =>
                  setPrices((previous) => ({ ...previous, [field]: event.target.value }))
                }
              />
            </label>
          ))}
        </div>
      </fieldset>
      <button
        className="portal-console-button is-primary"
        type="submit"
        disabled={saving || providers.length === 0}
      >
        {saving ? '正在保存…' : '保存模型配置'}
      </button>
      <FormFeedback error={error} />
    </form>
  );
}

export function ModelAdaptersConsole({
  token,
  resource,
  reload,
}: {
  token: string;
  resource: BillingResource<ApiModelAdapters>;
  reload: () => void;
}) {
  const [selected, setSelected] = useState('');
  const [notice, setNotice] = useState('');
  if (resource.status !== 'ready') {
    return (
      <section className="portal-console-panel">
        <FormFeedback error="" success={notice} />
        <ResourceNotice status={resource.status} topic="模型配置" onRetry={reload} />
      </section>
    );
  }
  const { providers, models } = resource.data;
  const adapter = models.find((model) => model.id === selected);

  return (
    <section className="portal-console-panel" aria-labelledby="model-adapters-heading">
      <h2 id="model-adapters-heading">模型适配</h2>
      {providers.length === 0 && (
        <p role="status" className="portal-console-muted">
          部署环境还没有可用的 OpenAI 兼容上游。
        </p>
      )}
      <label className="portal-console-field">
        配置
        <select
          value={adapter?.id ?? ''}
          onChange={(event) => {
            setSelected(event.target.value);
            setNotice('');
          }}
        >
          <option value="">新增模型配置</option>
          {models.map((model) => (
            <option value={model.id} key={model.id}>
              {model.displayName} · {model.id}
            </option>
          ))}
        </select>
      </label>
      {!adapter && (
        <p className="portal-console-muted">
          填入已有逻辑模型 ID 可以更新它的上游和参数，填入新 ID 可以接入新模型。
        </p>
      )}
      <FormFeedback error="" success={notice} />
      <ModelAdapterForm
        key={adapter?.id ?? ''}
        token={token}
        adapter={adapter}
        providers={providers}
        onSaved={(saved) => {
          setSelected(saved.id);
          setNotice('模型配置已保存。');
          reload();
        }}
      />
    </section>
  );
}
