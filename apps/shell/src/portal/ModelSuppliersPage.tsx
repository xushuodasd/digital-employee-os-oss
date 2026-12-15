import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowLeft, ArrowRight, Plus, RefreshCw } from 'lucide-react';
import { api } from '../api/client';
import type {
  ModelCapability,
  ModelChannel,
  ModelOperations,
  ModelUnit,
  ModelUpstreamSource,
  ModelWholesalePrice,
  OfficialModel,
} from '../api/modelOperations';
import { newId } from '../shell/id';
import { FormFeedback } from './ConsoleNotices';
import { ModelChannelEditor } from './ModelChannelEditor';
import { ModelField, PriceEditor } from './ModelOperationFields';
import { NewModelSupplierForm } from './NewModelSupplierForm';
import { SupplierModelPicker } from './SupplierModelPicker';
import { isModelConflict, modelDiscoveryError, modelOperationError } from './modelOperationErrors';
import { miniMaxH3 } from './modelMappingPresets';
import {
  capabilityLabels,
  decimalPattern,
  modelConfigurationBody,
  protocolLabels,
  toPriceDraft,
  wholesalePrice,
  type PriceDraft,
} from './modelOperationForm';
import './model-suppliers.css';

type Props = {
  token: string;
  configuration: ModelOperations;
  channelId: string | null;
  disabled?: boolean;
  onSelectChannel: (id: string | null) => void;
  onChange: (configuration: ModelOperations) => void;
  onBusyChange: (busy: boolean) => void;
  onOpenMapping: (channelId: string, source: ModelUpstreamSource) => void;
};

type Binding = Pick<ModelUpstreamSource, 'endpointId' | 'credentialId' | 'upstreamModel'>;
type Selection = { binding: Binding; id: string; saved: boolean };
type RegisteredSource = ModelUpstreamSource & { maxInFlight?: number };

const defaultSourceConcurrency = 16;
const maxSourceConcurrency = 10000;

const upstreamIdPattern = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,191}$/;
const costUnits = ['input_tokens_1k', 'output_tokens_1k'] as const;
const costLabels = ['输入成本 / 1M Token', '输出成本 / 1M Token'] as const;
const videoCostUnits = ['video_768p_second', 'video_2k_second'] as const;
const videoCostLabels = ['768P 成本 / 秒', '2K 成本 / 秒'] as const;

function hasSameBinding(left: Binding, right: Binding) {
  return (
    left.endpointId === right.endpointId &&
    left.credentialId === right.credentialId &&
    left.upstreamModel === right.upstreamModel
  );
}

function activeCredentials(channel: ModelChannel) {
  return channel.credentials.filter(
    (item) =>
      item.configured &&
      !item.disabled &&
      channel.endpoints.some((endpoint) => endpoint.id === item.endpointId),
  );
}

function KeyStatus({ channel, showLabel = false }: { channel: ModelChannel; showLabel?: boolean }) {
  const available = activeCredentials(channel).length > 0;
  return (
    <span className="model-console-status" data-active={available}>
      {showLabel ? 'Key ' : ''}
      {available
        ? '已保存'
        : channel.credentials.some((key) => key.configured)
          ? '已停用'
          : '未保存'}
    </span>
  );
}

function legacyModels(configuration: ModelOperations, channel: ModelChannel): Binding[] {
  const saved = channel.upstreamModels ?? [];
  const legacy = new Map<string, Binding>();
  for (const model of configuration.models) {
    for (const route of model.routes) {
      if (route.channelId !== channel.id || saved.some((source) => hasSameBinding(source, route)))
        continue;
      const { endpointId, credentialId, upstreamModel } = route;
      legacy.set(JSON.stringify([endpointId, credentialId, upstreamModel]), {
        endpointId,
        credentialId,
        upstreamModel,
      });
    }
  }
  return [...legacy.values()];
}

function Catalog({
  token,
  credentialId,
  busy,
  onPick,
  registered,
  nativeVideo,
}: {
  token: string;
  credentialId: string;
  busy: boolean;
  onPick: (upstreamModel: string) => void;
  registered: (upstreamModel: string) => boolean;
  nativeVideo: boolean;
}) {
  const [catalog, setCatalog] = useState<{ ids: string[]; error: string } | null>(null);
  const [reload, setReload] = useState(0);
  const [manual, setManual] = useState(false);
  const [model, setModel] = useState('');
  const manualId = model.trim();
  useEffect(() => {
    if (nativeVideo) return;
    let current = true;
    void api.discoverModelCredential(token, credentialId).then(
      ({ items }) => {
        if (!current) return;
        const ids = [
          ...new Set(items.map(({ id }) => id).filter((id) => upstreamIdPattern.test(id))),
        ];
        setCatalog({ ids, error: '' });
      },
      (error: unknown) => {
        if (!current) return;
        setCatalog({ ids: [], error: modelDiscoveryError(error, token) });
      },
    );
    return () => {
      current = false;
    };
  }, [credentialId, reload, token, nativeVideo]);

  if (nativeVideo) {
    return (
      <SupplierModelPicker
        ids={[miniMaxH3]}
        isConfigured={registered}
        onSelect={onPick}
        disabled={busy}
      />
    );
  }

  return (
    <div className="mc-supplier-catalog">
      <header className="mc-supplier-row">
        <button
          className="model-console-link"
          type="button"
          onClick={() => setManual(!manual)}
          disabled={busy}
        >
          {manual ? '返回模型列表' : '手动输入模型 ID'}
        </button>
        <button
          type="button"
          className="model-console-link"
          disabled={busy || !catalog}
          onClick={() => {
            setCatalog(null);
            setReload((previous) => previous + 1);
          }}
        >
          <RefreshCw size={14} aria-hidden="true" />
          刷新模型
        </button>
      </header>
      {!catalog && (
        <p role="status" className="portal-console-muted">
          正在获取模型列表…
        </p>
      )}
      {catalog?.error && (
        <p role="status" className="portal-console-muted">
          {catalog.error}
        </p>
      )}
      {catalog && !catalog.error && catalog.ids.length === 0 && (
        <p role="status" className="portal-console-muted">
          供应商未返回可用模型。
        </p>
      )}
      {!manual && catalog && catalog.ids.length > 0 && (
        <SupplierModelPicker
          ids={catalog.ids}
          isConfigured={registered}
          onSelect={onPick}
          disabled={busy}
        />
      )}
      {manual && (
        <form
          className="mc-supplier-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (upstreamIdPattern.test(manualId)) onPick(manualId);
          }}
        >
          <ModelField
            label="上游模型 ID"
            value={model}
            maxLength={192}
            onChange={(event) => setModel(event.target.value)}
            spellCheck={false}
            autoComplete="off"
          />
          <div className="mc-supplier-actions">
            <button
              type="submit"
              className="portal-console-button"
              disabled={busy || !upstreamIdPattern.test(manualId)}
            >
              使用此模型
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

function currentCost(prices: ModelWholesalePrice[], unit: ModelUnit, capability: ModelCapability) {
  const now = Date.now();
  let latest: ModelWholesalePrice | undefined;
  for (const price of prices) {
    if (price.capability !== capability || price.unit !== unit) continue;
    const time = price.effectiveAt ? Date.parse(price.effectiveAt) : -Infinity;
    const previous = latest?.effectiveAt ? Date.parse(latest.effectiveAt) : -Infinity;
    if (time <= now && (!latest || time > previous)) latest = price;
  }
  return latest;
}

function costSummary(prices: ModelWholesalePrice[], unit: ModelUnit, capability: ModelCapability) {
  const price = currentCost(prices, unit, capability);
  return price ? toPriceDraft(price).amount + ' ' + price.currency : '未设置';
}

function PriceForm({
  upstreamModel,
  saved,
  busy,
  onSave,
  onCancel,
  nativeVideo,
}: {
  upstreamModel: string;
  saved: RegisteredSource | undefined;
  busy: boolean;
  onSave: (prices: ModelWholesalePrice[], maxInFlight: number) => void;
  onCancel: () => void;
  nativeVideo: boolean;
}) {
  const previous = saved?.prices ?? [];
  const units: readonly [ModelUnit, ModelUnit] = nativeVideo ? videoCostUnits : costUnits;
  const labels = nativeVideo ? videoCostLabels : costLabels;
  const capability = nativeVideo ? 'video_generation' : 'chat';
  const isBaseCost = (price: ModelWholesalePrice) =>
    price.capability === capability && !price.effectiveAt && units.includes(price.unit);
  const input = previous.find((price) => isBaseCost(price) && price.unit === units[0]);
  const output = previous.find((price) => isBaseCost(price) && price.unit === units[1]);
  const basis = input ?? output;
  const separateRates =
    input &&
    output &&
    (input.currency !== output.currency || input.cnyRateMicros !== output.cnyRateMicros);
  const savedAdvanced = previous.filter((price) => !isBaseCost(price));
  const [inputCost, setInputCost] = useState(input ? toPriceDraft(input).amount : '');
  const [outputCost, setOutputCost] = useState(output ? toPriceDraft(output).amount : '');
  const [maxInFlight, setMaxInFlight] = useState(
    String(saved?.maxInFlight || defaultSourceConcurrency),
  );
  const [currency, setCurrency] = useState(basis?.currency ?? 'CNY');
  const [cnyRate, setCnyRate] = useState(basis ? toPriceDraft(basis).cnyRate : '');
  const [advanced, setAdvanced] = useState(false);
  const [rows, setRows] = useState<PriceDraft[]>([]);
  const [error, setError] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  const capabilities: ModelCapability[] = nativeVideo
    ? ['video_generation']
    : (Object.keys(capabilityLabels) as ModelCapability[]);

  function basicCosts(): PriceDraft[] {
    return [inputCost, outputCost].flatMap((amount, index) =>
      amount.trim()
        ? [
            {
              capability,
              unit: units[index]!,
              amount: amount.trim(),
              currency,
              cnyRate: cnyRate.trim(),
              effectiveAt: '',
            },
          ]
        : [],
    );
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    if (busy) return;
    const limit = maxInFlight.trim() ? Number(maxInFlight) : defaultSourceConcurrency;
    if (!Number.isInteger(limit) || limit < 0 || limit > maxSourceConcurrency) {
      setError('共享并发上限必须是 0 到 10000 的整数。');
      return;
    }
    try {
      const prices = advanced
        ? rows.map(wholesalePrice)
        : separateRates
          ? previous
          : [...savedAdvanced, ...basicCosts().map(wholesalePrice)];
      if (prices.some((price) => !/^[A-Z]{3}$/.test(price.currency))) {
        setError('请输入三位币种代码，例如 CNY 或 USD。');
        return;
      }
      onSave(prices, limit);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '请核对上游成本。');
    }
  }

  return (
    <form className="mc-supplier-form mc-supplier-price" onSubmit={save}>
      <header>
        <h3 ref={heading} tabIndex={-1}>
          {saved ? '编辑上游模型' : '接入上游模型'}
        </h3>
        <code>{upstreamModel}</code>
      </header>
      <FormFeedback error={error} />
      <fieldset disabled={busy}>
        {advanced ? (
          <PriceEditor wholesale prices={rows} capabilities={capabilities} onChange={setRows} />
        ) : (
          <>
            {separateRates ? (
              <p className="portal-console-muted">
                两项成本使用不同币种或汇率，可在高级成本中分别修改。
              </p>
            ) : (
              <div className="mc-supplier-price-fields">
                <ModelField
                  label={labels[0]}
                  inputMode="decimal"
                  value={inputCost}
                  onChange={(event) => setInputCost(event.target.value)}
                />
                <ModelField
                  label={labels[1]}
                  inputMode="decimal"
                  value={outputCost}
                  onChange={(event) => setOutputCost(event.target.value)}
                />
                <ModelField
                  label="币种"
                  value={currency}
                  maxLength={3}
                  spellCheck={false}
                  onChange={(event) => setCurrency(event.target.value.toUpperCase())}
                />
                {currency !== 'CNY' && (
                  <ModelField
                    label="折合人民币汇率（选填）"
                    inputMode="decimal"
                    pattern={decimalPattern}
                    value={cnyRate}
                    onChange={(event) => setCnyRate(event.target.value)}
                  />
                )}
              </div>
            )}
            <button
              type="button"
              className="model-console-link"
              onClick={() => {
                setRows(
                  separateRates
                    ? previous.map(toPriceDraft)
                    : [...savedAdvanced.map(toPriceDraft), ...basicCosts()],
                );
                setAdvanced(true);
              }}
            >
              高级成本
            </button>
          </>
        )}
        <div className="mc-supplier-limit">
          <ModelField
            label="共享并发上限"
            type="number"
            min={0}
            max={maxSourceConcurrency}
            step={1}
            value={maxInFlight}
            onChange={(event) => setMaxInFlight(event.target.value)}
            aria-describedby="supplier-shared-limit-help"
          />
          <p id="supplier-shared-limit-help" className="portal-console-muted">
            同一上游模型的所有映射共用此额度。留空或填 0 使用默认的 {defaultSourceConcurrency}。
          </p>
        </div>
        <div className="mc-supplier-actions">
          <button type="submit" className="portal-console-button is-primary">
            {saved ? '保存上游模型' : '接入模型'}
          </button>
          <button type="button" className="model-console-link" onClick={onCancel}>
            取消
          </button>
        </div>
      </fieldset>
    </form>
  );
}

function SupplierDeletion({
  name,
  mappings,
  busy,
  stale,
  error,
  onCancel,
  onRefresh,
  onConfirm,
}: {
  name: string;
  mappings: OfficialModel[];
  busy: boolean;
  stale: boolean;
  error: string;
  onCancel: () => void;
  onRefresh: () => void;
  onConfirm: () => void;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => cancel.current?.focus(), []);
  const referenced = mappings.length > 0;
  return (
    <section
      className="mc-supplier-workspace mc-supplier-confirmation"
      aria-labelledby="supplier-delete-title"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !busy) {
          event.preventDefault();
          onCancel();
        }
      }}
    >
      <h3 id="supplier-delete-title">{referenced ? `无法删除「${name}」` : `删除「${name}」？`}</h3>
      <FormFeedback error={error} />
      {referenced ? (
        <>
          <p>请先在「模型映射」中解除以下映射对此供应商的引用。</p>
          <ul>
            {mappings.map((model) => (
              <li key={model.id}>
                <span>{model.displayName}</span>
                {model.id !== model.displayName && <code>{model.id}</code>}
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p>此供应商的接入地址、上游模型和已保存的 API Key 将一并删除。</p>
      )}
      <div className="mc-supplier-actions">
        <button
          ref={cancel}
          type="button"
          className="portal-console-button"
          onClick={onCancel}
          disabled={busy}
        >
          {referenced ? '关闭' : '取消'}
        </button>
        {stale && (
          <button
            type="button"
            className="portal-console-button"
            onClick={onRefresh}
            disabled={busy}
          >
            刷新配置
          </button>
        )}
        {!referenced && (
          <button
            type="button"
            className="portal-console-button mc-supplier-delete-confirm"
            onClick={onConfirm}
            disabled={busy || stale}
          >
            {busy ? '正在删除…' : '确认删除'}
          </button>
        )}
      </div>
    </section>
  );
}

function SupplierDetails({
  token,
  configuration,
  channel,
  onChange,
  onSelectChannel,
  onOpenMapping,
  onBusyChange,
  onDeleted,
  disabled,
}: Omit<Props, 'channelId'> & { channel: ModelChannel; onDeleted: (name: string) => void }) {
  const keys = activeCredentials(channel);
  const [credentialId, setCredentialId] = useState('');
  const [catalogVersion, setCatalogVersion] = useState(0);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [saving, setSaving] = useState(false);
  const [stale, setStale] = useState(false);
  const active = useRef(false);
  const deleteButton = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  const busy = saving || Boolean(disabled);
  const credential = keys.find((key) => key.id === credentialId) ?? keys[0];
  const nativeVideo = channel.protocol === 'minimax';
  const sourceRateUnits = nativeVideo ? videoCostUnits : costUnits;
  const sourceRateCapability = nativeVideo ? 'video_generation' : 'chat';
  const saved: RegisteredSource[] = channel.upstreamModels ?? [];
  const showCatalog = Boolean(credential && catalogOpen && !selection);
  const legacy = legacyModels(configuration, channel);
  const mappings = configuration.models.filter((model) =>
    model.routes.some((route) => route.channelId === channel.id),
  );
  const selectedSource =
    selection && saved.find((source) => hasSameBinding(source, selection.binding));

  async function perform(action: () => Promise<void>, fallback: string) {
    if (active.current || disabled) return;
    active.current = true;
    setSaving(true);
    onBusyChange(true);
    setError('');
    setSuccess('');
    try {
      await action();
    } catch (failure) {
      if (isModelConflict(failure)) setStale(true);
      setError(modelOperationError(failure, token, fallback));
    } finally {
      active.current = false;
      setSaving(false);
      onBusyChange(false);
    }
  }

  async function saveChannel(next: ModelChannel) {
    const body = modelConfigurationBody(configuration, {
      channels: configuration.channels.map((item) => (item.id === next.id ? next : item)),
    });
    const stored =
      (await api.saveModelOperations(token, body)) ?? (await api.modelOperations(token));
    const updated = stored.channels.find((item) => item.id === next.id);
    if (
      !updated ||
      stored.revision <= configuration.revision ||
      updated.credentials.some(({ id }) => !next.credentials.some((key) => key.id === id)) ||
      updated.endpoints.some(({ id }) => !next.endpoints.some((endpoint) => endpoint.id === id))
    ) {
      throw new Error('Supplier settings write not confirmed');
    }
    onChange(stored);
    if (selection && !updated.credentials.some(({ id }) => id === selection.binding.credentialId)) {
      setSelection(null);
    }
  }

  function refreshConfiguration() {
    void perform(async () => {
      onChange(await api.modelOperations(token));
      setStale(false);
      setSelection(null);
      setCatalogVersion((version) => version + 1);
    }, '刷新配置失败，请重试。');
  }

  function deleteSupplier() {
    if (stale || mappings.length > 0) return;
    void perform(async () => {
      const body = modelConfigurationBody(configuration, {
        channels: configuration.channels.filter((item) => item.id !== channel.id),
      });
      const stored =
        (await api.saveModelOperations(token, body)) ?? (await api.modelOperations(token));
      if (
        stored.revision <= configuration.revision ||
        stored.channels.some((item) => item.id === channel.id)
      )
        throw new Error('Supplier deletion not confirmed');
      onChange(stored);
      onDeleted(channel.name);
    }, '无法确认供应商是否已删除。请刷新配置后重试。');
  }

  function pick(binding: Binding) {
    const existing = saved.find((source) => hasSameBinding(source, binding));
    setSelection({ binding, id: existing?.id ?? newId(), saved: Boolean(existing) });
    setError('');
    setSuccess('');
  }

  function saveUpstream(prices: ModelWholesalePrice[], maxInFlight: number) {
    if (!selection || stale) return;
    if (
      !channel.credentials.some(
        (key) =>
          key.id === selection.binding.credentialId &&
          key.endpointId === selection.binding.endpointId,
      ) ||
      (selection.saved && (!selectedSource || selectedSource.id !== selection.id)) ||
      (!selection.saved && Boolean(selectedSource))
    ) {
      setError('上游配置已经发生变化。请重新选择模型。');
      return;
    }
    void perform(async () => {
      const source: RegisteredSource = {
        ...selection.binding,
        id: selection.id,
        prices,
        maxInFlight,
      };
      const revision = configuration.revision;
      const next = modelConfigurationBody(configuration, {
        channels: configuration.channels.map((item) =>
          item.id !== channel.id
            ? item
            : {
                ...channel,
                upstreamModels: selection.saved
                  ? saved.map((item) => (item.id === source.id ? source : item))
                  : [...saved, source],
              },
        ),
      });
      const stored =
        (await api.saveModelOperations(token, next)) ?? (await api.modelOperations(token));
      onChange(stored);
      if (
        stored.revision <= revision ||
        !stored.channels.some(
          (item) =>
            item.id === channel.id && item.upstreamModels?.some((entry) => entry.id === source.id),
        )
      )
        throw new Error('Upstream model write not confirmed');
      setSelection(null);
      setCatalogOpen(false);
      setSuccess(selection.saved ? '上游模型已保存。' : '模型已接入。');
    }, '无法保存上游模型。请核对模型 ID 和成本。');
  }

  return (
    <section className="mc-supplier-screen" aria-label="供应商配置" aria-busy={busy}>
      <header className="mc-supplier-page-heading">
        <button
          type="button"
          className="model-console-back"
          disabled={busy}
          onClick={() => onSelectChannel(null)}
        >
          <ArrowLeft size={15} aria-hidden="true" /> 返回供应商
        </button>
        <div className="mc-supplier-heading-row">
          <h2 ref={heading} tabIndex={-1}>
            {channel.name}
          </h2>
          <button
            ref={deleteButton}
            type="button"
            className="model-console-link model-console-danger"
            aria-expanded={confirmingDelete}
            disabled={busy}
            onClick={() => {
              setError('');
              setConfirmingDelete(true);
            }}
          >
            删除供应商
          </button>
        </div>
      </header>
      {confirmingDelete ? (
        <SupplierDeletion
          name={channel.name}
          mappings={mappings}
          busy={busy}
          stale={stale}
          error={error}
          onCancel={() => {
            setConfirmingDelete(false);
            setError('');
            deleteButton.current?.focus();
          }}
          onRefresh={refreshConfiguration}
          onConfirm={deleteSupplier}
        />
      ) : (
        <FormFeedback error={error} success={success} />
      )}
      {stale && !confirmingDelete && (
        <div className="mc-supplier-actions">
          <button
            type="button"
            className="portal-console-button"
            disabled={busy}
            onClick={refreshConfiguration}
          >
            刷新配置
          </button>
        </div>
      )}
      <div className="mc-supplier-connection">
        {!advanced && (
          <dl>
            <div>
              <dt>API 地址</dt>
              <dd>
                {channel.endpoints.length
                  ? channel.endpoints.map((endpoint) => (
                      <code key={endpoint.id}>{endpoint.url}</code>
                    ))
                  : '未填写'}
              </dd>
            </div>
            <div>
              <dt>API Key</dt>
              <dd>
                <KeyStatus channel={channel} />
              </dd>
            </div>
          </dl>
        )}
        <button
          type="button"
          className="portal-console-button"
          aria-controls="supplier-connection-editor"
          aria-expanded={advanced}
          disabled={busy || confirmingDelete}
          onClick={() => setAdvanced(!advanced)}
        >
          {advanced ? '收起连接设置' : '编辑连接'}
        </button>
        <div id="supplier-connection-editor" hidden={!advanced}>
          {advanced && (
            <ModelChannelEditor
              key={channel.id + '/' + configuration.revision}
              saved={channel}
              bindings={[
                ...saved,
                ...mappings.flatMap((model) =>
                  model.routes.filter((route) => route.channelId === channel.id),
                ),
              ]}
              busy={busy || stale || confirmingDelete}
              onSave={(next) =>
                void perform(async () => {
                  await saveChannel(next);
                  setSuccess('供应商设置已保存。');
                  setCatalogVersion((version) => version + 1);
                }, '无法保存供应商设置。请核对接入地址。')
              }
              onRotate={(id, secret) =>
                void perform(async () => {
                  await api.saveModelCredential(token, id, configuration.revision, secret);
                  onChange(await api.modelOperations(token));
                  setSuccess('API Key 已存储。');
                  setCredentialId(id);
                  setCatalogVersion((version) => version + 1);
                }, '无法确认 Key 是否已存储。请刷新后重试。')
              }
            />
          )}
        </div>
      </div>
      <section className="mc-supplier-connected" aria-labelledby="supplier-connected-title">
        <header className="mc-supplier-section-heading">
          <h3 id="supplier-connected-title">上游模型</h3>
          {!selection && (
            <button
              type="button"
              className={showCatalog ? 'portal-console-button' : 'portal-console-button is-primary'}
              aria-expanded={showCatalog}
              aria-controls="supplier-model-workspace"
              disabled={busy || stale || confirmingDelete || !credential}
              onClick={() => {
                setSelection(null);
                setCatalogOpen(!showCatalog);
              }}
            >
              {!showCatalog && <Plus size={16} aria-hidden="true" />}
              {showCatalog ? '取消接入' : '接入模型'}
            </button>
          )}
        </header>
        {!credential && (
          <p className="portal-console-muted">请先在「编辑连接」中添加可用的 API Key。</p>
        )}
        <section
          id="supplier-model-workspace"
          className="mc-supplier-workspace mc-supplier-selection"
          aria-label="选择上游模型"
          hidden={!selection && !showCatalog}
        >
          {selection && (
            <PriceForm
              key={selection.id}
              upstreamModel={selection.binding.upstreamModel}
              nativeVideo={nativeVideo}
              saved={selectedSource || undefined}
              busy={busy || stale || confirmingDelete}
              onSave={saveUpstream}
              onCancel={() => setSelection(null)}
            />
          )}
          {catalogOpen && credential ? (
            <div hidden={!showCatalog}>
              {keys.length > 1 && (
                <label className="portal-console-field mc-supplier-key-choice">
                  模型目录使用的 Key
                  <select
                    value={credential.id}
                    disabled={busy || stale || confirmingDelete}
                    onChange={(event) => setCredentialId(event.target.value)}
                  >
                    {keys.map((key) => (
                      <option key={key.id} value={key.id}>
                        {key.label} ·{' '}
                        {channel.endpoints.find((endpoint) => endpoint.id === key.endpointId)?.url}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <Catalog
                key={credential.id + '/' + catalogVersion}
                token={token}
                credentialId={credential.id}
                nativeVideo={nativeVideo}
                busy={busy || stale || confirmingDelete}
                onPick={(upstreamModel) =>
                  pick({
                    upstreamModel,
                    endpointId: credential.endpointId,
                    credentialId: credential.id,
                  })
                }
                registered={(upstreamModel) =>
                  saved.some((source) =>
                    hasSameBinding(source, {
                      upstreamModel,
                      endpointId: credential.endpointId,
                      credentialId: credential.id,
                    }),
                  )
                }
              />
            </div>
          ) : null}
        </section>
        {saved.length > 0 ? (
          <div className="mc-supplier-table-wrap">
            <table className="mc-supplier-table" aria-label="已接入模型">
              <thead>
                <tr>
                  <th scope="col">模型</th>
                  <th scope="col" className="mc-supplier-numeric">
                    {nativeVideo ? '768P 成本' : '输入成本'}{' '}
                    <small>{nativeVideo ? '/ 秒' : '/ 1M'}</small>
                  </th>
                  <th scope="col" className="mc-supplier-numeric">
                    {nativeVideo ? '2K 成本' : '输出成本'}{' '}
                    <small>{nativeVideo ? '/ 秒' : '/ 1M'}</small>
                  </th>
                  <th scope="col" className="mc-supplier-numeric">
                    共享并发
                  </th>
                  <th scope="col">操作</th>
                </tr>
              </thead>
              <tbody>
                {saved.map((source) => (
                  <tr key={source.id}>
                    <th scope="row" data-label="模型">
                      <code className="mc-supplier-model-id">{source.upstreamModel}</code>
                    </th>
                    <td
                      data-label={nativeVideo ? videoCostLabels[0] : '输入成本 / 1M'}
                      className="mc-supplier-numeric"
                    >
                      {costSummary(source.prices, sourceRateUnits[0], sourceRateCapability)}
                    </td>
                    <td
                      data-label={nativeVideo ? videoCostLabels[1] : '输出成本 / 1M'}
                      className="mc-supplier-numeric"
                    >
                      {costSummary(source.prices, sourceRateUnits[1], sourceRateCapability)}
                    </td>
                    <td data-label="共享并发" className="mc-supplier-numeric">
                      <span>
                        {source.maxInFlight || defaultSourceConcurrency}
                        {!source.maxInFlight && <small className="mc-supplier-default">默认</small>}
                      </span>
                    </td>
                    <td data-label="操作">
                      <div className="mc-supplier-table-actions">
                        <button
                          type="button"
                          className="model-console-link"
                          disabled={busy || stale || confirmingDelete}
                          onClick={() => pick(source)}
                        >
                          编辑
                        </button>
                        <button
                          type="button"
                          className="model-console-link"
                          disabled={busy || stale || confirmingDelete}
                          onClick={() => onOpenMapping(channel.id, source)}
                        >
                          创建映射
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : credential && !showCatalog && !selection ? (
          <p className="portal-console-muted">尚未接入模型。</p>
        ) : null}
        {legacy.length > 0 && (
          <details className="mc-supplier-legacy">
            <summary>旧映射使用的上游模型（{legacy.length}）</summary>
            <p className="portal-console-muted">旧映射继续使用原成本。接入后可供新映射复用。</p>
            <ul>
              {legacy.map((source) => (
                <li key={JSON.stringify(source)}>
                  <code>{source.upstreamModel}</code>

                  <button
                    type="button"
                    className="model-console-link"
                    disabled={busy || stale || confirmingDelete}
                    onClick={() => pick(source)}
                  >
                    接入并设置成本
                  </button>
                </li>
              ))}
            </ul>
          </details>
        )}
      </section>
    </section>
  );
}

export function ModelSuppliersPage(props: Props) {
  const { token, configuration, channelId, disabled, onSelectChannel, onChange, onBusyChange } =
    props;
  const channel = configuration.channels.find((item) => item.id === channelId);
  const listHeading = useRef<HTMLHeadingElement>(null);
  const [deletedName, setDeletedName] = useState('');
  // Move focus in the same commit that swaps the detail view for the list, so the
  // visible deletion status and the regained heading focus never race.
  useLayoutEffect(() => {
    if (channelId === null) listHeading.current?.focus();
  }, [channelId]);
  function select(id: string | null) {
    setDeletedName('');
    onSelectChannel(id);
  }
  if (channelId === '') {
    return (
      <section className="mc-supplier-screen" aria-label="添加供应商">
        <header className="mc-supplier-page-heading">
          <h2>添加供应商</h2>
        </header>
        <NewModelSupplierForm
          token={token}
          configuration={configuration}
          onChange={onChange}
          onBusyChange={onBusyChange}
          onSaved={select}
          onCancel={() => select(null)}
        />
      </section>
    );
  }
  if (channel) {
    return (
      <SupplierDetails
        key={channel.id}
        {...props}
        channel={channel}
        onSelectChannel={select}
        onDeleted={(name) => {
          setDeletedName(name);
          onSelectChannel(null);
        }}
      />
    );
  }
  return (
    <section className="mc-supplier-screen" aria-labelledby="supplier-list-title">
      <header className="mc-supplier-page-heading mc-supplier-directory-heading">
        <h2 id="supplier-list-title" ref={listHeading} tabIndex={-1}>
          供应商
        </h2>
        <button
          type="button"
          className="portal-console-button is-primary"
          disabled={disabled}
          onClick={() => select('')}
        >
          <Plus size={16} aria-hidden="true" /> 添加供应商
        </button>
      </header>
      {deletedName && <FormFeedback error="" success={`已删除供应商「${deletedName}」。`} />}
      {configuration.channels.length ? (
        <ul className="mc-supplier-directory">
          {configuration.channels.map((item) => {
            const protocol = protocolLabels[item.protocol];
            const subtitle = item.name === protocol ? item.endpoints[0]?.url : protocol;
            return (
              <li key={item.id}>
                <div className="mc-supplier-directory-name">
                  <strong>{item.name}</strong>
                  {subtitle && <small>{subtitle}</small>}
                </div>
                <KeyStatus channel={item} showLabel />
                <button
                  type="button"
                  className="model-console-link"
                  aria-label={`管理 ${item.name}`}
                  disabled={disabled}
                  onClick={() => select(item.id)}
                >
                  管理 <ArrowRight size={14} aria-hidden="true" />
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="portal-console-muted">还没有供应商。</p>
      )}
    </section>
  );
}
