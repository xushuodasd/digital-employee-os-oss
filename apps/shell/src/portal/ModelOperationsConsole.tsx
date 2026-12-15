import {
  Activity,
  ArrowLeft,
  ChevronRight,
  Cpu,
  Layers3,
  Plus,
  RefreshCw,
  Search,
  Waypoints,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api } from '../api/client';
import { POLL_INTERVALS, startVisibilityPolling } from '../hooks/visibilityPolling';
import type {
  ModelCapability,
  ModelConfiguration,
  ModelOperations,
  ModelUpstreamSource,
  OfficialModel,
} from '../api/modelOperations';
import { FormFeedback, ResourceNotice } from './ConsoleNotices';
import { ModelMappingForm } from './ModelMappingForm';
import {
  mappingConnectionLabel,
  registeredMappingSource,
  supplierNamesWithMultipleKeys,
  type ModelMappingSource,
} from './modelMappingDraft';
import { ModelProviderHealth } from './ModelProviderHealth';
import { ModelSuppliersPage } from './ModelSuppliersPage';
import { ModelQuickOnboarding } from './ModelQuickOnboarding';
import { capabilityLabels, modelConfigurationBody } from './modelOperationForm';
import { modelOperationError, modelRouteTestError } from './modelOperationErrors';
import { verifyVideoRoute } from './modelVideoProbe';
import { OfficialModelEditor } from './OfficialModelEditor';
import { confirmPortalLeave, guardPortalLeave } from './routes';
import type { BillingResource } from './useBillingResource';
import './model-console-workspace.css';

const sections = [
  { id: 'channels', label: '供应商接入', Icon: Waypoints },
  { id: 'models', label: '模型映射', Icon: Layers3 },
  { id: 'health', label: '运行状态', Icon: Activity },
] as const;

type Section = (typeof sections)[number]['id'];
const generatedModelId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function ModelState({ model }: { model: OfficialModel }) {
  return (
    <span className="model-console-status" data-active={model.enabled}>
      {model.enabled ? (model.default ? '默认' : '已发布') : '未发布'}
    </span>
  );
}

function Management({
  token,
  initial,
  adapters,
}: {
  token: string;
  initial: ModelOperations;
  adapters?: ReactNode;
}) {
  const [view, setView] = useState<Section | 'quick'>('channels');
  const [configuration, setConfiguration] = useState(initial);
  const [channelId, setChannelId] = useState<string | null>(null);
  const [returnToModel, setReturnToModel] = useState(false);
  // null opens the directory; an empty ID opens an unsaved manual model.
  const [modelId, setModelId] = useState<string | null>(null);
  const [mappingSource, setMappingSource] = useState<ModelMappingSource | null>(null);
  const [selectingSource, setSelectingSource] = useState(false);
  const [sourceKey, setSourceKey] = useState('');
  const [query, setQuery] = useState('');
  const stopGuardingDraft = useRef<(() => void) | undefined>(undefined);
  const [editorVersion, setEditorVersion] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const detailHeading = useRef<HTMLHeadingElement>(null);
  const sourceHeading = useRef<HTMLHeadingElement>(null);
  const returnTarget = useRef<string | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const [busy, setBusy] = useState(false);
  const [quickBusy, setQuickBusy] = useState(false);
  const [feedback, setFeedback] = useState({ success: '', error: '' });
  const [healthError, setHealthError] = useState(false);
  const writing = useRef(false);
  const videoProbe = useRef<AbortController | null>(null);
  const [waitingVideo, setWaitingVideo] = useState(false);
  const selectedModel = configuration.models.find((entry) => entry.id === modelId);
  const blocked = busy || quickBusy;
  const editing = modelId === '' || Boolean(selectedModel);
  const term = query.trim().toLowerCase();
  const visibleModels = configuration.models.filter((model) =>
    [
      model.displayName,
      model.id,
      ...model.routes.flatMap((route) => [
        route.upstreamModel,
        configuration.channels.find((channel) => channel.id === route.channelId)?.name ?? '',
      ]),
    ].some((value) => value.toLowerCase().includes(term)),
  );

  useEffect(() => () => videoProbe.current?.abort(), [token]);

  const setDirty = useCallback((dirty: boolean) => {
    stopGuardingDraft.current?.();
    stopGuardingDraft.current = dirty
      ? guardPortalLeave(() => window.confirm('放弃模型映射中未保存的修改？'))
      : undefined;
  }, []);

  useEffect(() => {
    if (view !== 'models') return;
    if (selectingSource && !mappingSource) {
      sourceHeading.current?.focus();
    } else if (editing) {
      detailHeading.current?.focus();
    } else if (returnTarget.current !== null) {
      const target = Array.from(list.current?.querySelectorAll('button') ?? []).find(
        (button) => button.dataset.modelId === returnTarget.current,
      );
      (target ?? heading.current)?.focus();
      returnTarget.current = null;
    }
  }, [view, editing, modelId, mappingSource, selectingSource]);

  function showDirectory() {
    returnTarget.current = modelId ?? '';
    setMappingSource(null);
    setSelectingSource(false);
    setView('models');
    setModelId(null);
    setFeedback({ success: '', error: '' });
  }

  function backToDirectory() {
    if (confirmPortalLeave()) showDirectory();
  }

  useEffect(() => {
    if (view !== 'health' || busy) return;
    let active = true;
    let loading = false;
    async function fetchHealth() {
      if (loading) return;
      loading = true;
      try {
        const snapshot = await api.modelOperations(token);
        if (active) {
          setConfiguration(snapshot);
          setHealthError(false);
        }
      } catch (error) {
        if (active) {
          modelOperationError(error, token, '');
          setHealthError(true);
        }
      } finally {
        loading = false;
      }
    }
    void fetchHealth();
    const stopPolling = startVisibilityPolling(POLL_INTERVALS.standard, () => void fetchHealth());
    return () => {
      active = false;
      stopPolling();
    };
  }, [token, view, busy]);

  async function doOperation(
    operation: () => Promise<void>,
    success: string,
    fallback: string | ((failure: unknown) => string),
    reportError = true,
  ) {
    if (writing.current) return;
    writing.current = true;
    setBusy(true);
    setFeedback({ success: '', error: '' });
    try {
      await operation();
      setFeedback({ success, error: '' });
    } catch (failure) {
      if (failure instanceof DOMException && failure.name === 'AbortError') {
        setFeedback({ success: '已停止等待视频测试。再次测试会续查同一配置的任务。', error: '' });
        return;
      }
      const error =
        typeof fallback === 'string'
          ? modelOperationError(failure, token, fallback)
          : fallback(failure);
      if (reportError) setFeedback({ success: '', error });
      return error;
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }

  async function verifySavedRoute(routeId: string, capability: ModelCapability) {
    if (capability !== 'video_generation') return api.testModelRoute(token, routeId, capability);
    const controller = new AbortController();
    const { signal } = controller;
    videoProbe.current = controller;
    setWaitingVideo(true);
    try {
      return await verifyVideoRoute(token, routeId, configuration.revision, signal);
    } catch (error) {
      signal.throwIfAborted();
      throw error;
    } finally {
      if (videoProbe.current === controller) {
        videoProbe.current = null;
        setWaitingVideo(false);
      }
    }
  }

  async function save(change: Pick<Partial<ModelConfiguration>, 'channels' | 'models'>) {
    const fresh = await api.saveModelOperations(
      token,
      modelConfigurationBody(configuration, change),
    );
    setConfiguration(fresh ?? (await api.modelOperations(token)));
  }

  function saveModel(model: OfficialModel) {
    const previous = configuration.models.find((entry) => entry.id === model.id);
    const existing = Boolean(previous);
    if (!modelId && existing) {
      setFeedback({ success: '', error: '该模型 ID 已存在。请选择现有模型或输入其他 ID。' });
      return;
    }
    void doOperation(
      async () => {
        const others = configuration.models.map((entry) =>
          entry.id === model.id ? model : model.default ? { ...entry, default: undefined } : entry,
        );
        await save({ models: existing ? others : [...others, model] });
        setModelId(model.id);
        setEditorVersion((version) => version + 1);
      },
      model.enabled
        ? previous?.enabled
          ? '模型修改已保存。'
          : '官方模型已发布。'
        : previous?.enabled
          ? '模型已下架。'
          : '草稿已保存。',
      model.enabled
        ? '模型发布或更新失败。请确认每项已启用能力都通过了当前供应商连接的测试。'
        : '草稿保存失败。请检查模型名称、供应商连接和价格格式。',
    );
  }

  function removeDraft() {
    if (
      !selectedModel ||
      selectedModel.enabled ||
      !window.confirm(`删除模型草稿「${selectedModel.displayName}」？`)
    )
      return;
    void doOperation(
      async () => {
        await save({
          models: configuration.models.filter((entry) => entry.id !== selectedModel.id),
        });
        showDirectory();
      },
      '模型草稿已删除。',
      '无法删除模型草稿，请刷新配置后重试。',
    );
  }

  const modelSection = view === 'models' || view === 'quick';
  const showDetail = view === 'quick' || editing || selectingSource || mappingSource !== null;
  const sources = useMemo(() => {
    const suppliersWithMultipleKeys = supplierNamesWithMultipleKeys(configuration.channels);
    return configuration.channels.flatMap((channel) =>
      (channel.upstreamModels ?? []).map((entry) => {
        const source = registeredMappingSource(channel, entry);
        const { address, key } = mappingConnectionLabel(channel, source, suppliersWithMultipleKeys);
        return {
          key: channel.id + '/' + entry.id,
          source,
          label: `${source.name} / ${source.upstreamModel} · ${address} · 密钥 ${key}`,
        };
      }),
    );
  }, [configuration.channels]);
  const selectedSource = sources.find(({ key }) => key === sourceKey) ?? sources[0];

  function openMappingPicker() {
    setView('models');
    setModelId(null);
    setMappingSource(null);
    setSelectingSource(true);
    setFeedback({ success: '', error: '' });
  }

  function openMappingFromSupplier(channelId: string, source: ModelUpstreamSource) {
    const channel = configuration.channels.find((entry) => entry.id === channelId);
    if (!channel) return;
    openMappingPicker();
    setSourceKey(channel.id + '/' + source.id);
    setMappingSource(registeredMappingSource(channel, source));
  }

  function openOnboardingDestination(next: 'models' | 'channels', selectedModelId?: string) {
    if (next === 'models') setModelId(selectedModelId ?? null);
    setView(next);
    setFeedback({ success: '', error: '' });
  }

  function openManualModel() {
    setView('models');
    setSelectingSource(false);
    setModelId('');
    setFeedback({ success: '', error: '' });
  }

  function openChannel(id: string | null) {
    setChannelId(id);
    setFeedback({ success: '', error: '' });
  }

  return (
    <section className="model-console" aria-labelledby="model-console-title">
      <header className="model-console-header">
        <div>
          <h1 id="model-console-title">模型配置</h1>
        </div>
        <div className="model-console-header-actions">
          <button
            type="button"
            className="portal-console-button model-console-refresh"
            disabled={blocked}
            aria-label="刷新配置"
            title="刷新配置"
            onClick={() => {
              if (!confirmPortalLeave()) return;
              const discardingDraft = Boolean(stopGuardingDraft.current);
              void doOperation(
                async () => {
                  const next = await api.modelOperations(token);
                  setConfiguration(next);
                  if (discardingDraft || (editing && next.revision !== configuration.revision)) {
                    setEditorVersion((version) => version + 1);
                  }
                },
                '已刷新配置。',
                '刷新配置失败，请重试。',
              );
            }}
          >
            <RefreshCw size={16} aria-hidden="true" />
          </button>
          {view === 'models' && !selectingSource && !mappingSource && (
            <button
              type="button"
              className="portal-console-button is-primary"
              onClick={() => {
                if (confirmPortalLeave()) openMappingPicker();
              }}
              disabled={blocked}
            >
              <Plus size={16} aria-hidden="true" />
              新建映射
            </button>
          )}
        </div>
      </header>
      <nav className="model-console-nav" aria-label="模型配置导航">
        {sections.map(({ id, label, Icon }) => (
          <button
            type="button"
            key={id}
            aria-current={(modelSection ? 'models' : view) === id ? 'page' : undefined}
            disabled={blocked}
            onClick={() => {
              if (id === view && (id !== 'models' || !showDetail)) return;
              if (!confirmPortalLeave()) return;
              if (id === 'models') {
                setReturnToModel(false);
                showDirectory();
                return;
              }
              setView(id);
              setReturnToModel(false);
              setMappingSource(null);
              setSelectingSource(false);
              setFeedback({ success: '', error: '' });
            }}
          >
            <Icon size={16} aria-hidden="true" />
            {label}
          </button>
        ))}
      </nav>
      {(view !== 'models' || !editing) && <FormFeedback {...feedback} />}

      {modelSection && (configuration.models.length > 0 || showDetail) && (
        <div
          className="model-console-workspace"
          data-detail={showDetail}
          data-mapping-view={showDetail ? 'active' : undefined}
          data-empty-directory={configuration.models.length === 0}
        >
          {!!configuration.models.length && (
            <section className="model-console-directory" aria-labelledby="official-models-title">
              <div className="model-console-directory-head">
                <h2 id="official-models-title" ref={heading} tabIndex={-1}>
                  映射列表
                </h2>
                <span className="model-console-count">{configuration.models.length}</span>
              </div>
              <label className="model-console-search">
                <Search size={16} aria-hidden="true" />
                <input
                  aria-label="搜索官方模型"
                  type="search"
                  placeholder="搜索模型或供应商"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </label>
              {visibleModels.length === 0 ? (
                <p className="model-console-no-matches" role="status">
                  没有匹配的模型
                </p>
              ) : (
                <ul className="model-console-list" aria-label="已配置的官方模型" ref={list}>
                  {visibleModels.map((model) => {
                    const primary = model.routes[0];
                    const provider = configuration.channels.find(
                      (channel) => channel.id === primary?.channelId,
                    )?.name;
                    return (
                      <li key={model.id}>
                        <button
                          type="button"
                          data-model-id={model.id}
                          aria-current={
                            view === 'models' && model.id === modelId ? 'true' : undefined
                          }
                          disabled={blocked}
                          onClick={() => {
                            if (
                              view === 'models' &&
                              editing &&
                              !mappingSource &&
                              model.id === modelId
                            )
                              return;
                            if (!confirmPortalLeave()) return;
                            setView('models');
                            setMappingSource(null);
                            setSelectingSource(false);
                            setModelId(model.id);
                            setFeedback({ success: '', error: '' });
                          }}
                        >
                          <Cpu size={17} className="model-console-row-icon" aria-hidden="true" />
                          <span className="model-console-row-copy">
                            <strong>{model.displayName}</strong>
                            <small>
                              {provider ?? '未关联供应商'}
                              {primary?.upstreamModel ? ' / ' + primary.upstreamModel : ''}
                            </small>
                          </span>
                          <ModelState model={model} />
                          <ChevronRight
                            size={14}
                            className="model-console-row-arrow"
                            aria-hidden="true"
                          />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          )}
          <div className="model-console-pane">
            {view === 'quick' && (
              <section className="model-console-add" aria-label="添加模型">
                <div className="model-console-pane-top">
                  <button
                    className="model-console-back"
                    type="button"
                    onClick={showDirectory}
                    disabled={blocked}
                  >
                    <ArrowLeft size={15} aria-hidden="true" />
                    返回模型列表
                  </button>
                </div>
                <ModelQuickOnboarding
                  token={token}
                  configuration={configuration}
                  onChange={setConfiguration}
                  onOpenAdvanced={openOnboardingDestination}
                  onBusyChange={setQuickBusy}
                />
              </section>
            )}
            {view === 'models' &&
              !editing &&
              !mappingSource &&
              (selectingSource ? (
                <section className="model-console-overview" aria-labelledby="mapping-source-title">
                  <button type="button" className="model-console-back" onClick={showDirectory}>
                    <ArrowLeft size={15} aria-hidden="true" /> 返回映射列表
                  </button>
                  <div className="model-console-pane-heading">
                    <h2 ref={sourceHeading} id="mapping-source-title" tabIndex={-1}>
                      选择上游模型
                    </h2>
                  </div>
                  {selectedSource ? (
                    <>
                      <label className="portal-console-field">
                        上游模型
                        <select
                          value={selectedSource.key}
                          onChange={(event) => setSourceKey(event.target.value)}
                        >
                          {sources.map(({ key, label }) => (
                            <option value={key} key={key}>
                              {label}
                            </option>
                          ))}
                        </select>
                      </label>
                      <button
                        type="button"
                        className="portal-console-button is-primary"
                        onClick={() => setMappingSource(selectedSource.source)}
                      >
                        继续
                      </button>
                    </>
                  ) : (
                    <>
                      <p>先在供应商接入页保存一个上游模型。</p>
                      <button
                        type="button"
                        className="portal-console-button is-primary"
                        onClick={() => setView('channels')}
                      >
                        前往供应商接入
                      </button>
                    </>
                  )}
                </section>
              ) : (
                <section
                  className="model-console-overview"
                  aria-labelledby="model-console-overview"
                >
                  <div className="model-console-pane-heading">
                    <h2 id="model-console-overview">选择一条映射</h2>
                    <p>查看或修改调用名称和售价。</p>
                  </div>
                </section>
              ))}
            {view === 'models' && mappingSource && (
              <ModelMappingForm
                key={editorVersion}
                token={token}
                configuration={configuration}
                source={mappingSource}
                onChange={setConfiguration}
                onCancel={backToDirectory}
                onOpenModel={(id) => {
                  setMappingSource(null);
                  setSelectingSource(false);
                  setModelId(id);
                }}
                onBusyChange={setQuickBusy}
                onDirtyChange={setDirty}
              />
            )}
            {view === 'models' && editing && !mappingSource && (
              <section
                className="model-console-detail"
                aria-labelledby="official-model-detail-title"
              >
                <button
                  className="model-console-back"
                  type="button"
                  onClick={backToDirectory}
                  disabled={busy}
                >
                  <ArrowLeft size={15} aria-hidden="true" />
                  返回模型列表
                </button>
                <header className="model-console-pane-heading">
                  <div className="model-console-detail-title">
                    <h2 ref={detailHeading} tabIndex={-1} id="official-model-detail-title">
                      {selectedModel?.displayName ?? '手动配置模型'}
                    </h2>
                    {selectedModel && <ModelState model={selectedModel} />}
                  </div>
                  {selectedModel && !generatedModelId.test(selectedModel.id) && (
                    <p className="model-console-model-id">调用 ID {selectedModel.id}</p>
                  )}
                </header>
                <FormFeedback {...feedback} />
                {waitingVideo && (
                  <button
                    className="portal-console-button"
                    type="button"
                    onClick={() => videoProbe.current?.abort()}
                  >
                    停止等待视频测试
                  </button>
                )}
                <OfficialModelEditor
                  key={`${modelId}/${editorVersion}`}
                  saved={selectedModel}
                  channels={configuration.channels}
                  health={configuration.health ?? []}
                  busy={busy}
                  onSave={saveModel}
                  onDirtyChange={setDirty}
                  onCreateMapping={(route) => {
                    if (!selectedModel || !confirmPortalLeave()) return;
                    const channel = configuration.channels.find(
                      (entry) => entry.id === route.channelId,
                    );
                    if (!channel) return;
                    setFeedback({ success: '', error: '' });
                    setMappingSource({
                      name: channel.name,
                      contextTokens: selectedModel.contextTokens,
                      channelId: route.channelId,
                      endpointId: route.endpointId,
                      credentialId: route.credentialId,
                      upstreamModel: route.upstreamModel,
                      upstreamSourceId: route.upstreamSourceId,
                    });
                  }}
                  onOpenSupplier={(id) => {
                    if (!confirmPortalLeave()) return;
                    setReturnToModel(true);
                    openChannel(id);
                    setView('channels');
                  }}
                  onTest={(routeId, capability, inline) =>
                    doOperation(
                      async () => {
                        const result = await verifySavedRoute(routeId, capability);
                        if (
                          result.status !== 'verified' ||
                          result.routeId !== routeId ||
                          result.capability !== capability
                        ) {
                          throw new Error(
                            'Model route test did not verify the requested capability',
                          );
                        }
                        setConfiguration((previous) => {
                          const health = previous.health ?? [];
                          const existing = health.find((entry) => entry.routeId === routeId);
                          const verified = Array.from(
                            new Set([...(existing?.verifiedCapabilities ?? []), result.capability]),
                          );
                          return {
                            ...previous,
                            health: [
                              ...health.filter((entry) => entry.routeId !== routeId),
                              {
                                ...existing,
                                routeId,
                                state: existing?.state ?? 'untested',
                                verifiedCapabilities: verified,
                              },
                            ],
                          };
                        });
                      },
                      `${capabilityLabels[capability]}测试通过。`,
                      (failure) => modelRouteTestError(failure, token),
                      !inline,
                    )
                  }
                />
                {selectedModel && !selectedModel.enabled && (
                  <div className="model-console-detail-footer">
                    <button
                      className="model-console-link model-console-danger"
                      type="button"
                      disabled={busy}
                      onClick={removeDraft}
                    >
                      删除模型草稿
                    </button>
                  </div>
                )}
              </section>
            )}
          </div>
        </div>
      )}
      {view === 'models' && !showDetail && configuration.models.length === 0 && (
        <div className="model-console-empty">
          <h2 ref={heading} tabIndex={-1}>
            还没有映射
          </h2>
          <p>从已接入的上游创建一个或多个调用名称。</p>
        </div>
      )}
      {view === 'channels' && (
        <>
          {returnToModel && (
            <button
              className="model-console-back"
              type="button"
              disabled={blocked}
              onClick={() => {
                setReturnToModel(false);
                setView('models');
                setFeedback({ success: '', error: '' });
              }}
            >
              <ArrowLeft size={15} aria-hidden="true" /> 返回模型映射
            </button>
          )}
          <ModelSuppliersPage
            token={token}
            configuration={configuration}
            channelId={channelId}
            disabled={blocked}
            onSelectChannel={openChannel}
            onChange={setConfiguration}
            onBusyChange={setQuickBusy}
            onOpenMapping={openMappingFromSupplier}
          />
        </>
      )}
      {view === 'health' && (
        <section
          className="model-console-pane model-console-full"
          aria-labelledby="model-console-health"
        >
          <header className="model-console-pane-heading">
            <h2 id="model-console-health">运行状态</h2>
          </header>
          {healthError && (
            <p className="portal-console-muted" role="status">
              状态暂未更新，将自动重试。
            </p>
          )}
          <ModelProviderHealth configuration={configuration} />
        </section>
      )}
      {view === 'models' && !editing && !selectingSource && !mappingSource && (
        <details className="model-console-advanced">
          <summary>兼容设置</summary>
          <div className="portal-console-actions">
            <button
              type="button"
              className="portal-console-button"
              disabled={blocked}
              onClick={() => {
                setView('quick');
                setFeedback({ success: '', error: '' });
              }}
            >
              旧版快速接入
            </button>
            <button
              type="button"
              className="portal-console-button"
              disabled={blocked}
              onClick={openManualModel}
            >
              手动配置
            </button>
          </div>
          {adapters}
        </details>
      )}
    </section>
  );
}

export function ModelOperationsConsole({
  token,
  resource,
  reload,
  adapters,
}: {
  token: string;
  resource: BillingResource<ModelOperations>;
  reload: () => void;
  adapters?: ReactNode;
}) {
  if (resource.status === 'ready') {
    return <Management token={token} initial={resource.data} adapters={adapters} />;
  }
  return (
    <section className="portal-console-panel">
      <ResourceNotice status={resource.status} topic="官方模型管理" onRetry={reload} />
    </section>
  );
}
