import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Plus,
  ArrowLeft,
  ArrowRight,
  Check,
  Link2,
  LoaderCircle,
  Plug,
  RefreshCw,
} from 'lucide-react';
import { ApiError, api } from '../api/client';
import type {
  ModelChannel,
  ModelOperations,
  ModelProtocol,
  ModelRetailPrice,
  OfficialModel,
} from '../api/modelOperations';
import { newId } from '../shell/id';
import { SupplierModelPicker } from './SupplierModelPicker';
import './model-picker-connection.css';
import { FormFeedback } from './ConsoleNotices';
import { ModelField } from './ModelOperationFields';
import { ModelMappingForm } from './ModelMappingForm';
import { isModelConflict, modelDiscoveryError, modelOperationError } from './modelOperationErrors';
import {
  pricePattern,
  modelConfigurationBody,
  operationIdPattern,
  protocolLabels,
  retailPrice,
} from './modelOperationForm';
import type { ModelMappingSource } from './modelMappingDraft';
import {
  isMiniMaxCompatibleEndpoint,
  miniMaxBaseUrl,
  miniMaxH3,
  miniMaxM3,
  miniMaxVideoBaseUrl,
} from './modelMappingPresets';

const deepSeekFlash = 'deepseek-flash';
const deepSeekBaseUrl = 'https://api.deepseek.com';
// Canonical ID first: the vendor's temporary native aliases are only a fallback.
const nativeFlashIds = [deepSeekFlash, 'deepseek-v4-flash', 'deepseek-v4-flash-vision-exp'];
const gatewayFlashIds = [
  'deepseek/deepseek-v4.1-flash-1017',
  'deepseek/deepseek-v4.1-flash',
  'deepseek/deepseek-flash',
  'deepseek-v4.1-flash-1017',
  'deepseek-v4.1-flash',
  deepSeekFlash,
];
const endpoints: Partial<Record<ModelProtocol, string>> = {
  deepseek: deepSeekBaseUrl,
  glm: 'https://open.bigmodel.cn',
  minimax: miniMaxVideoBaseUrl,
};
const modelIdPattern = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,191}$/;
const qwenIdPattern = new RegExp(`^(?:${operationIdPattern})$`);
const tokenPricePattern = pricePattern('input_tokens_1k');
type QuickProps = {
  token: string;
  configuration: ModelOperations;
  onChange: (next: ModelOperations) => void;
  onOpenAdvanced: (view: 'models' | 'channels', selectedModelId?: string) => void;
  onBusyChange: (busy: boolean) => void;
  startWithNewConnection?: boolean;
};
type ProviderConnection = { channel: ModelChannel; credentialId: string; endpointId: string };
type Phase = 'connect' | 'choose' | 'price' | 'confirm' | 'done';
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
function storedConnections(configuration: ModelOperations) {
  return configuration.channels.flatMap((channel) =>
    channel.credentials
      .filter(
        (key) =>
          key.configured &&
          !key.disabled &&
          channel.endpoints.some((endpoint) => endpoint.id === key.endpointId),
      )
      .map((key) => ({ channel, credentialId: key.id, endpointId: key.endpointId })),
  );
}
export function ModelQuickOnboarding({
  token,
  configuration: snapshot,
  onChange: applySnapshot,
  onOpenAdvanced,
  onBusyChange,
  startWithNewConnection = false,
}: QuickProps) {
  const stored = storedConnections(snapshot);
  const [phase, setPhase] = useState<Phase>(() =>
    stored.length && !startWithNewConnection ? 'choose' : 'connect',
  );
  const [protocol, setProtocol] = useState<ModelProtocol>('openai_compatible');
  const [connectionName, setConnectionName] = useState('');
  const [url, setUrl] = useState('');
  const [region, setRegion] = useState('');
  const [workspace, setWorkspace] = useState('');
  const [pendingConnection, setPendingConnection] = useState<ProviderConnection | null>(null);
  const [connection, setConnection] = useState<ProviderConnection | null>(() =>
    startWithNewConnection ? null : (stored[0] ?? null),
  );
  const endpointUrl = connection?.channel.endpoints.find(
    (endpoint) => endpoint.id === connection.endpointId,
  )?.url;
  const miniMaxConnection = isMiniMaxCompatibleEndpoint(connection?.channel.protocol, endpointUrl);
  const videoConnection = connection?.channel.protocol === 'minimax';
  const [catalogRevision, setCatalogRevision] = useState(0);
  const [ids, setIds] = useState<string[]>([]);
  const [loadingCatalog, setLoadingCatalog] = useState(Boolean(connection));
  const [selected, setSelected] = useState('');
  const [manual, setManual] = useState(false);
  const [mappingMode, setMappingMode] = useState(false);
  const [mappingSource, setMappingSource] = useState<ModelMappingSource | null>(null);
  const [modelId, setModelId] = useState('');
  const savedModel = snapshot.models.find((model) => model.id === modelId);
  const [testedRevision, setTestedRevision] = useState<number | null>(null);
  const tested = testedRevision !== null && testedRevision === snapshot.revision;
  const [pricing, setPricing] = useState({ input: '', output: '' });
  const [displayName, setDisplayName] = useState('');
  const [busy, setBusy] = useState(false);
  const active = useRef(false);
  const [stale, setStale] = useState(false);
  const [feedback, setFeedback] = useState({ success: '', error: '' });
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    title.current?.focus();
  }, [phase, mappingSource]);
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
  function message(error: string) {
    setFeedback({ success: '', error });
  }
  function failure(error: unknown, fallback: string) {
    if (isModelConflict(error)) setStale(true);
    message(modelOperationError(error, token, fallback));
  }
  function resetPricing() {
    setPricing({ input: '', output: '' });

    setTestedRevision(null);
    setModelId('');
  }
  function selectConnection(target: ProviderConnection | null) {
    setIds([]);
    setSelected('');
    setManual(false);
    setLoadingCatalog(Boolean(target));
    setConnection(target);
    setCatalogRevision((version) => version + 1);
    setPhase(target ? 'choose' : 'connect');
    message('');
  }
  useEffect(() => {
    if (!connection || videoConnection) return;
    let current = true;
    async function discover(credentialId: string) {
      try {
        const result = await api.discoverModelCredential(token, credentialId);
        if (!current) return;
        const values = [
          ...new Set(
            result.items
              .map(({ id }) => id)
              .filter((id) => modelIdPattern.test(id) && !(miniMaxConnection && id === miniMaxH3)),
          ),
        ];
        setIds(values);
        if (!values.length) {
          setManual(true);
          setFeedback({ success: '', error: '供应商未返回可用模型，可手动输入模型 ID。' });
        }
      } catch (error) {
        if (!current) return;
        setManual(true);
        if (isModelConflict(error)) setStale(true);
        setFeedback({
          success: '',
          error: modelDiscoveryError(error, token),
        });
      } finally {
        if (current) setLoadingCatalog(false);
      }
    }
    void discover(connection.credentialId);
    return () => {
      current = false;
    };
  }, [connection, token, catalogRevision, miniMaxConnection, videoConnection]);
  async function connect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (active.current || stale) return;
    const secret = String(new FormData(event.currentTarget).get('apiKey') ?? '').trim();
    if (
      !pendingConnection &&
      (!validEndpoint(url.trim()) ||
        (protocol === 'qwen' &&
          [region.trim(), workspace.trim()].some((v) => v && !qwenIdPattern.test(v))))
    ) {
      message('请核对 HTTPS 接入地址及地域、工作空间标识。');
      return;
    }
    if (!secret) {
      message('请输入 API Key。');
      return;
    }
    const keyInput = event.currentTarget.elements.namedItem('apiKey');
    if (keyInput instanceof HTMLInputElement) keyInput.value = '';
    begin();
    message('');
    try {
      let target = pendingConnection;
      let current = snapshot;
      if (!target) {
        const endpointId = newId();
        const credentialId = newId();
        const channel: ModelChannel = {
          id: newId(),
          name: connectionName.trim() || protocolLabels[protocol],
          protocol,
          endpoints: [{ id: endpointId, url: url.trim() }],
          credentials: [{ id: credentialId, endpointId, label: 'API Key' }],
          ...(protocol === 'qwen' && region.trim() ? { region: region.trim() } : {}),
          ...(protocol === 'qwen' && workspace.trim() ? { workspace: workspace.trim() } : {}),
        };
        target = { channel, credentialId, endpointId };
        // Preserve these IDs when a response is lost; even an uncertain PUT cannot duplicate this channel.
        setPendingConnection(target);
      }
      if (!current.channels.some((c) => c.id === target.channel.id)) {
        try {
          current =
            (await api.saveModelOperations(
              token,
              modelConfigurationBody(current, { channels: [...current.channels, target.channel] }),
            )) ?? (await api.modelOperations(token));
        } catch (error) {
          if (error instanceof ApiError && error.status === 400) setPendingConnection(null);
          throw error;
        }
        applySnapshot(current);
      }
      await api.saveModelCredential(token, target.credentialId, current.revision, secret);
      try {
        applySnapshot(await api.modelOperations(token));
      } catch (error) {
        setStale(true);
        failure(error, '密钥已保存，请刷新配置后继续。');
        return;
      }
      setPendingConnection(null);
      selectConnection(target);
    } catch (error) {
      failure(error, '连接未完成，请核对 API Key 后重试。');
    } finally {
      end();
    }
  }
  function existingModel(id: string) {
    return snapshot.models.find((model) =>
      model.routes.some(
        (route) =>
          route.credentialId === connection?.credentialId &&
          route.channelId === connection.channel.id &&
          route.endpointId === connection.endpointId &&
          route.upstreamModel === id,
      ),
    );
  }
  function validUpstreamModel(id: string) {
    if (!modelIdPattern.test(id)) {
      message('请从供应商控制台复制有效的模型 ID。');
      return false;
    }
    if (videoConnection) return id === miniMaxH3;
    if (id === miniMaxH3) {
      message('MiniMax-H3 使用视频生成接口。请选择一个聊天模型。');
      return false;
    }
    return manual || ids.includes(id);
  }
  function openMapping(value: string, presetId?: string) {
    if (active.current || stale || !connection) return;
    const id = value.trim();
    if (!validUpstreamModel(id)) return;
    setMappingSource({
      name: connection.channel.name,
      channelId: connection.channel.id,
      endpointId: connection.endpointId,
      credentialId: connection.credentialId,
      upstreamModel: id,
      ...(presetId ? { presetId } : {}),
      ...(nativeDeepSeek && id === deepSeekFlash ? { contextTokens: 1_048_576 } : {}),
    });
  }
  async function choose(value: string) {
    if (mappingMode || videoConnection) {
      openMapping(value);
      return;
    }
    if (active.current || stale || !connection) return;
    const id = value.trim();
    if (!validUpstreamModel(id)) return;
    const existing = existingModel(id);
    if (existing) {
      onOpenAdvanced('models', existing.id);
      return;
    }
    const model: OfficialModel = {
      id: newId(),
      displayName: id.slice(0, 128),
      enabled: false,
      maxOutputTokens: 2048,
      capabilities: ['chat'],
      prices: [],
      routes: [
        {
          id: newId(),
          channelId: connection.channel.id,
          endpointId: connection.endpointId,
          credentialId: connection.credentialId,
          upstreamModel: id,
          capabilities: ['chat'],
          maxInFlight: 8,
          prices: [],
        },
      ],
    };
    begin();
    message('');
    try {
      const next =
        (await api.saveModelOperations(
          token,
          modelConfigurationBody(snapshot, { models: [...snapshot.models, model] }),
        )) ?? (await api.modelOperations(token));
      applySnapshot(next);
      resetPricing();
      setModelId(model.id);
      setDisplayName(model.displayName);
      setPhase('price');
    } catch (error) {
      failure(error, '模型草稿保存失败，请刷新后重试。');
    } finally {
      end();
    }
  }
  function saveModel(model: OfficialModel) {
    return api.saveModelOperations(
      token,
      modelConfigurationBody(snapshot, {
        models: snapshot.models.map((entry) => (entry.id === model.id ? model : entry)),
      }),
    );
  }

  async function testRoute(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!savedModel || active.current || savedModel.enabled || stale) return;
    if (!pricing.input.trim() || !pricing.output.trim()) {
      setFeedback({ success: '', error: '请填写输入和输出 Token 的客户点数单价。' });
      return;
    }
    const name = displayName.trim();
    if (!name || new TextEncoder().encode(name).length > 128) {
      message('请填写展示名称，最多 128 个 UTF-8 字节。');
      return;
    }
    let prices: ModelRetailPrice[];
    try {
      prices = [
        retailPrice({
          capability: 'chat',
          unit: 'input_tokens_1k',
          amount: pricing.input.trim(),
          currency: 'CNY',
          cnyRate: '',
          effectiveAt: '',
        }),
        retailPrice({
          capability: 'chat',
          unit: 'output_tokens_1k',
          amount: pricing.output.trim(),
          currency: 'CNY',
          cnyRate: '',
          effectiveAt: '',
        }),
      ];
    } catch (failure) {
      setFeedback({
        success: '',
        error: failure instanceof Error ? failure.message : '请核对客户点数定价。',
      });
      return;
    }
    const routeId = savedModel.routes[0]!.id;
    begin();
    setFeedback({ success: '', error: '' });
    setTestedRevision(null);
    try {
      let current = snapshot;
      const matchesPrices = (model: OfficialModel) =>
        model.prices.length === prices.length &&
        prices.every((price) =>
          model.prices.some(
            (item) =>
              item.capability === price.capability &&
              item.unit === price.unit &&
              item.pointsMicros === price.pointsMicros &&
              !item.effectiveAt,
          ),
        );
      if (!matchesPrices(savedModel) || savedModel.displayName !== name) {
        const saved = await saveModel({ ...savedModel, enabled: false, displayName: name, prices });
        current = saved ?? (await api.modelOperations(token));
        applySnapshot(current);
      }
      const pricedModel = current.models.find((model) => model.id === savedModel.id);
      if (
        !pricedModel ||
        pricedModel.enabled ||
        pricedModel.displayName !== name ||
        !matchesPrices(pricedModel)
      ) {
        throw new Error('Pricing was not confirmed.');
      }
      const result = await api.testModelRoute(token, routeId, 'chat');
      if (
        result?.status !== 'verified' ||
        result.routeId !== routeId ||
        result.capability !== 'chat'
      ) {
        throw new Error('Probe did not confirm this route.');
      }
      setTestedRevision(current.revision);
      setPhase('confirm');
      message('');
    } catch (error) {
      if (isModelConflict(error)) setStale(true);
      setFeedback({
        success: '',
        error: modelOperationError(
          error,
          token,
          '定价保存或链路测试未完成，模型仍为草稿。请核对价格、API 地址、Key 和上游模型 ID 后重试。',
        ),
      });
    } finally {
      end();
    }
  }

  async function publishModel(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!savedModel || active.current || !tested || savedModel.enabled || stale) return;
    begin();
    setFeedback({ success: '', error: '' });
    try {
      const saved = await saveModel({ ...savedModel, enabled: true });
      const fresh = saved ?? (await api.modelOperations(token));
      applySnapshot(fresh);
      if (!fresh.models.some((m) => m.id === savedModel.id && m.enabled))
        throw new Error('Publish not confirmed');
      setPhase('done');
      setFeedback({
        success: '此模型已加入官方模型目录。',
        error: '',
      });
    } catch (error) {
      if (isModelConflict(error)) setStale(true);
      if (error instanceof ApiError && error.status === 400) {
        setTestedRevision(null);
        setPhase('price');
        setFeedback({
          success: '',
          error: '发布校验未通过：请确认聊天链路测试已通过、定价格式正确后再发布。',
        });
      } else {
        setFeedback({
          success: '',
          error: modelOperationError(error, token, '模型发布失败，草稿仍保留。请刷新配置后重试。'),
        });
      }
    } finally {
      end();
    }
  }

  async function refresh() {
    if (active.current) return;
    begin();
    message('');
    try {
      const next = await api.modelOperations(token);
      applySnapshot(next);
      setStale(false);
      setTestedRevision(null);
      if (phase === 'confirm') setPhase('price');
      const target = storedConnections(next).find(
        (c) => c.credentialId === (connection?.credentialId ?? pendingConnection?.credentialId),
      );
      if (phase === 'choose' || phase === 'connect') {
        if (target) setPendingConnection(null);
        selectConnection(target ?? null);
      }
    } catch (error) {
      failure(error, '刷新配置失败，请重试。');
    } finally {
      end();
    }
  }
  const titleText = {
    connect: '连接供应商',
    choose: '选择模型',
    price: '定价与测试',
    confirm: '确认发布',
    done: '模型已发布',
  }[phase];
  const step = { connect: 1, choose: 2, price: 3, confirm: 4, done: 4 }[phase];
  const nativeDeepSeek =
    connection?.channel.protocol === 'deepseek' &&
    /^https:\/\/api\.deepseek\.com(?:\/v1)?\/?$/i.test(endpointUrl ?? '');
  const deepSeekTemplateId = (
    nativeDeepSeek
      ? nativeFlashIds
      : connection?.channel.protocol === 'openai_compatible'
        ? gatewayFlashIds
        : []
  ).find((id) => ids.includes(id));
  const showMiniMaxTemplate = miniMaxConnection && ids.includes(miniMaxM3.upstreamModel);
  const selection = selected.trim();
  const existing = selection ? existingModel(selection) : undefined;
  if (mappingSource) {
    return (
      <ModelMappingForm
        token={token}
        configuration={snapshot}
        source={mappingSource}
        onChange={applySnapshot}
        onCancel={() => setMappingSource(null)}
        onOpenModel={(id) => onOpenAdvanced('models', id)}
        onBusyChange={onBusyChange}
      />
    );
  }
  return (
    <div className="portal-model-onboard mc-onboarding" aria-busy={busy}>
      <header className="mc-onboarding-head">
        <div className="mc-onboarding-title">
          <h2 ref={title} tabIndex={-1}>
            {titleText}
          </h2>
          <span className="mc-onboarding-position" aria-label={`第 ${step} 步，共 4 步`}>
            {step} / 4
          </span>
        </div>
        <div className="mc-onboarding-progress" aria-hidden="true">
          {[1, 2, 3, 4].map((n) => (
            <span key={n} data-complete={n <= step} />
          ))}
        </div>
        {phase === 'connect' && <p>连接供应商后，即可读取此 API Key 可用的模型。</p>}
        {phase === 'price' && (
          <p>填写展示名称和点数单价。聊天测试最多向供应商发送两次请求，每次都可能计费。</p>
        )}
        {phase === 'confirm' && <p>聊天测试已通过。发布后，用户可在官方模型目录中选择此模型。</p>}
      </header>
      <FormFeedback {...feedback} />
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
      {(phase === 'connect' || phase === 'choose') && stored.length > 0 && (
        <div className="portal-model-connection-picker">
          <label className="portal-console-field">
            供应商连接
            <select
              value={connection?.credentialId ?? ''}
              disabled={busy || stale}
              onChange={(event) => {
                setPendingConnection(null);
                selectConnection(
                  stored.find((item) => item.credentialId === event.target.value) ?? null,
                );
              }}
            >
              {stored.map((item) => (
                <option key={item.credentialId} value={item.credentialId}>
                  {item.channel.name} ·{' '}
                  {item.channel.credentials.find((c) => c.id === item.credentialId)?.label}
                  {' · '}
                  {item.channel.endpoints.find((e) => e.id === item.endpointId)?.url}
                </option>
              ))}
              <option value="">添加供应商连接</option>
            </select>
          </label>
          {connection && !videoConnection && (
            <button
              type="button"
              className="portal-console-button"
              disabled={busy || loadingCatalog || stale}
              onClick={() => selectConnection(connection)}
            >
              <RefreshCw
                size={15}
                aria-hidden="true"
                className={loadingCatalog ? 'mc-onboarding-spin' : undefined}
              />
              刷新模型
            </button>
          )}
          {endpointUrl && (
            <div className="mc-connection-endpoint">
              <Link2 size={14} aria-hidden="true" />
              <code>{endpointUrl}</code>
              <button
                className="model-console-link"
                type="button"
                disabled={busy || stale}
                onClick={() => {
                  setPendingConnection(null);
                  selectConnection(null);
                }}
              >
                <Plus size={14} aria-hidden="true" />
                新建连接
              </button>
            </div>
          )}
        </div>
      )}
      {phase === 'connect' && (
        <form onSubmit={connect} noValidate>
          <fieldset disabled={busy || stale}>
            <fieldset disabled={!!pendingConnection}>
              <div className="portal-model-actions">
                <button
                  type="button"
                  className="portal-console-button"
                  onClick={() => {
                    setProtocol('deepseek');
                    setUrl(deepSeekBaseUrl);
                    setRegion('');
                    setWorkspace('');
                    setMappingMode(true);
                    message('');
                  }}
                >
                  使用 DeepSeek V4.1 Flash 官方模板
                </button>
                <button
                  type="button"
                  className="portal-console-button"
                  onClick={() => {
                    setProtocol('openai_compatible');
                    setUrl(miniMaxBaseUrl);
                    setRegion('');
                    setWorkspace('');
                    setMappingMode(true);
                    message('');
                  }}
                >
                  使用 MiniMax-M3 官方模板
                </button>
                <button
                  type="button"
                  className="portal-console-button"
                  onClick={() => {
                    setProtocol('minimax');
                    setUrl(miniMaxVideoBaseUrl);
                    setRegion('');
                    setWorkspace('');
                    setMappingMode(true);
                    message('');
                  }}
                >
                  使用 MiniMax-H3 官方模板
                </button>
              </div>
              <ModelField
                label="连接名称（可选）"
                placeholder="例如 公司模型网关"
                maxLength={128}
                value={connectionName}
                onChange={(event) => setConnectionName(event.target.value)}
              />
              <div className="mc-onboarding-provider-fields">
                <label className="portal-console-field">
                  供应商
                  <select
                    value={protocol}
                    onChange={(event) => {
                      const value = event.target.value as ModelProtocol;
                      setProtocol(value);
                      setUrl(endpoints[value] ?? '');
                      setRegion('');
                      setWorkspace('');
                      message('');
                    }}
                  >
                    {Object.entries(protocolLabels).map(([key, label]) => (
                      <option key={key} value={key}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                <ModelField
                  label="API 基础地址（Base URL）"
                  type="url"
                  placeholder={
                    protocol === 'openai_compatible' ? 'https://gateway.example.com/v1' : 'https://'
                  }
                  value={url}
                  onChange={(event) => setUrl(event.target.value)}
                />
              </div>
              {protocol === 'qwen' && (
                <div className="portal-model-connection-row">
                  <ModelField
                    label="地域（可选）"
                    value={region}
                    onChange={(e) => setRegion(e.target.value)}
                  />
                  <ModelField
                    label="工作空间（可选）"
                    value={workspace}
                    onChange={(e) => setWorkspace(e.target.value)}
                  />
                </div>
              )}
            </fieldset>
            <ModelField
              label="API Key"
              placeholder="输入供应商签发的 API Key"
              name="apiKey"
              type="password"
              autoComplete="new-password"
              spellCheck={false}
              maxLength={4096}
            />
            <button className="portal-console-button is-primary" type="submit">
              <Plug size={16} aria-hidden="true" />
              {busy ? '正在连接…' : '连接供应商'}
            </button>
          </fieldset>
        </form>
      )}
      {phase === 'choose' && (
        <div className="portal-model-choice-stage">
          {videoConnection ? (
            <button
              type="button"
              className="portal-console-button is-primary"
              onClick={() => openMapping(miniMaxH3)}
              disabled={busy || stale}
            >
              MiniMax-H3 视频模板
            </button>
          ) : loadingCatalog ? (
            <p className="mc-onboarding-loading" role="status">
              <LoaderCircle size={17} className="mc-onboarding-spin" aria-hidden="true" />
              正在获取模型列表…
            </p>
          ) : (
            <>
              <div className="portal-model-actions">
                {deepSeekTemplateId && (
                  <button
                    type="button"
                    className="portal-console-button is-primary"
                    onClick={() => openMapping(deepSeekTemplateId, deepSeekFlash)}
                    disabled={busy || stale}
                  >
                    DeepSeek V4.1 Flash 模板
                  </button>
                )}
                {showMiniMaxTemplate && (
                  <button
                    type="button"
                    className="portal-console-button is-primary"
                    onClick={() => openMapping(miniMaxM3.upstreamModel)}
                    disabled={busy || stale}
                  >
                    MiniMax-M3 模板
                  </button>
                )}
                <button
                  type="button"
                  className="portal-console-button"
                  disabled={busy || stale}
                  onClick={() => {
                    setMappingMode(!mappingMode);
                    message('');
                  }}
                >
                  {mappingMode ? '返回普通添加' : '创建模型映射'}
                </button>
              </div>
              {mappingMode && <p>选择要复用的上游。可为它创建一个或多个调用 ID。</p>}
              {!manual && (
                <SupplierModelPicker
                  ids={ids}
                  onSelect={(id) => void choose(id)}
                  isConfigured={(id) => !mappingMode && Boolean(existingModel(id))}
                  disabled={busy || stale}
                />
              )}
              {manual && (
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    void choose(selected);
                  }}
                >
                  <fieldset disabled={busy || stale}>
                    <ModelField
                      label="上游模型 ID"
                      placeholder="从供应商控制台复制模型 ID"
                      maxLength={192}
                      value={selected}
                      onChange={(event) => setSelected(event.target.value)}
                    />
                    <button
                      type="submit"
                      className="portal-console-button is-primary"
                      disabled={!selection}
                    >
                      {mappingMode ? '使用此上游' : existing ? '编辑已配置模型' : '使用此模型'}
                    </button>
                  </fieldset>
                </form>
              )}
              {ids.length > 0 && (
                <button
                  type="button"
                  className="portal-console-button"
                  disabled={busy || stale}
                  onClick={() => {
                    setManual(!manual);
                    setSelected('');
                    message('');
                  }}
                >
                  {manual ? '从列表选择' : '手动输入模型 ID'}
                </button>
              )}
            </>
          )}
        </div>
      )}
      {(phase === 'price' || phase === 'confirm') && savedModel && connection && (
        <div className="portal-model-selected-route">
          <div className="mc-onboarding-selected">
            <span>{connection.channel.name}</span>
            <strong>{savedModel.routes[0]?.upstreamModel}</strong>
          </div>
          <button
            type="button"
            className="portal-console-button"
            disabled={busy || stale}
            onClick={() => {
              resetPricing();
              setPhase('choose');
              message('');
            }}
          >
            重新选择模型
          </button>
        </div>
      )}
      {phase === 'price' && savedModel && (
        <form onSubmit={testRoute} noValidate>
          <fieldset disabled={busy || stale}>
            <ModelField
              label="展示名称"
              value={displayName}
              maxLength={128}
              onChange={(event) => setDisplayName(event.target.value)}
            />
            <div className="portal-model-connection-row">
              {(['input', 'output'] as const).map((key) => (
                <ModelField
                  key={key}
                  label={
                    key === 'input' ? '输入价格（点 / 1M Token）' : '输出价格（点 / 1M Token）'
                  }
                  inputMode="decimal"
                  pattern={tokenPricePattern}
                  value={pricing[key]}
                  onChange={(event) => {
                    const value = event.target.value;
                    setPricing((prev) => ({ ...prev, [key]: value }));

                    setTestedRevision(null);
                  }}
                />
              ))}
            </div>
            <button
              type="submit"
              className="portal-console-button is-primary"
              disabled={!displayName.trim() || !pricing.input.trim() || !pricing.output.trim()}
            >
              {busy ? '正在测试…' : '保存定价并测试链路'}
              <ArrowRight size={15} aria-hidden="true" />
            </button>
          </fieldset>
        </form>
      )}
      {phase === 'confirm' && savedModel && (
        <form onSubmit={publishModel}>
          <fieldset disabled={busy || stale}>
            <dl className="mc-onboarding-summary">
              <div>
                <dt>发布名称</dt>
                <dd>{savedModel.displayName}</dd>
              </div>
              <div>
                <dt>输入价格（每百万 Token）</dt>
                <dd>{pricing.input} 点</dd>
              </div>
              <div>
                <dt>输出价格（每百万 Token）</dt>
                <dd>{pricing.output} 点</dd>
              </div>
            </dl>
            <div className="portal-model-actions">
              <button className="portal-console-button is-primary" type="submit" disabled={!tested}>
                <Check size={15} aria-hidden="true" />
                发布模型
              </button>
              <button
                className="portal-console-button"
                type="button"
                onClick={() => {
                  setPhase('price');
                  setTestedRevision(null);
                  message('');
                }}
              >
                修改定价
              </button>
            </div>
          </fieldset>
        </form>
      )}
      {phase === 'done' && (
        <div className="portal-model-actions">
          <button
            className="portal-console-button is-primary"
            type="button"
            onClick={() => onOpenAdvanced('models', modelId)}
          >
            管理此模型
          </button>
          <button
            className="portal-console-button"
            type="button"
            onClick={() => {
              resetPricing();
              setPhase('choose');
              setSelected('');
              message('');
            }}
          >
            <ArrowLeft size={16} aria-hidden="true" />
            继续选择模型
          </button>
        </div>
      )}
    </div>
  );
}
