import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import './official-model-detail.css';
import type {
  ModelCapability,
  ModelChannel,
  ModelRetailPrice,
  ModelRoute,
  ModelRouteHealth,
  ModelUnit,
  OfficialModel,
} from '../api/modelOperations';
import { newId } from '../shell/id';
import { MappingPresetField } from './MappingPresetField';
import { getMappingPreset, mappingPresetDefaults } from './modelMappingPresets';
import { CapabilityChoices, ModelField, PriceEditor } from './ModelOperationFields';
import { ModelCustomerPricing, type CustomerPricingHandle } from './ModelCustomerPricing';
import { ModelPublicationChecklist, type ModelPublicationCheck } from './ModelPublicationChecklist';
import { ModelRouteSummary } from './ModelRouteSummary';
import { canTestModelCapability, hasEffectiveModelPrice } from './modelPublicationReadiness';
import {
  capabilityLabels,
  isTokenPriceUnit,
  modelPriceUnits,
  priceUnitLabels,
  operationIdPattern,
  type PriceDraft,
  retailPrice,
  timestampPattern,
  toPriceDraft,
  wholesalePrice,
} from './modelOperationForm';

type RouteDraft = Omit<ModelRoute, 'prices'> & { prices: PriceDraft[] };
type ModelDraft = Omit<OfficialModel, 'prices' | 'routes'> & {
  prices: PriceDraft[];
  routes: RouteDraft[];
};

type EditorProps = {
  saved?: OfficialModel;
  channels: ModelChannel[];
  health: ModelRouteHealth[];
  busy: boolean;
  onSave: (model: OfficialModel) => void;
  onDirtyChange: (dirty: boolean) => void;
  onTest: (
    routeId: string,
    capability: ModelCapability,
    inline?: boolean,
  ) => Promise<string | undefined>;
  onOpenSupplier: (channelId: string) => void;
  onCreateMapping: (route: ModelRoute) => void;
};

const allCapabilities = Object.keys(capabilityLabels) as ModelCapability[];
const priceTimestamp = new RegExp(timestampPattern);

function customerRateKey(capability: ModelCapability, unit: ModelUnit, effectiveAt?: string) {
  if (!effectiveAt) return [capability, unit, ''].join('/');
  const instant = new Date(effectiveAt).toISOString().slice(0, 19);
  // Go stores RFC 3339 timestamps up to nanoseconds. Keep scheduled prices within a millisecond distinct.
  const nanos = (effectiveAt.match(/\.(\d{1,9})(?=Z|[+-])/)?.[1] ?? '').padEnd(9, '0');
  return [capability, unit, instant, nanos].join('/');
}

function matchesSavedRoute(route: RouteDraft, saved: ModelRoute | undefined) {
  return Boolean(
    saved &&
    route.channelId === saved.channelId &&
    route.endpointId === saved.endpointId &&
    route.upstreamSourceId === saved.upstreamSourceId &&
    route.credentialId === saved.credentialId &&
    route.upstreamModel.trim() === saved.upstreamModel &&
    Boolean(route.disabled) === Boolean(saved.disabled) &&
    route.capabilities.join() === saved.capabilities.join(),
  );
}

function credentialFor(channels: ModelChannel[], route: RouteDraft) {
  return channels
    .find((channel) => channel.id === route.channelId)
    ?.credentials.find(
      (entry) => entry.id === route.credentialId && entry.endpointId === route.endpointId,
    );
}

function activeCredential(channel: ModelChannel | undefined, endpointId: string) {
  const choices =
    channel?.credentials.filter((entry) => entry.endpointId === endpointId && !entry.disabled) ??
    [];
  return choices.find((entry) => entry.configured)?.id ?? choices[0]?.id ?? '';
}

function makeRoute(channels: ModelChannel[], capabilities: ModelCapability[]): RouteDraft {
  const channel = channels[0];
  const endpointId = channel?.endpoints[0]?.id ?? '';
  return {
    id: newId(),
    channelId: channel?.id ?? '',
    endpointId,
    credentialId: activeCredential(channel, endpointId),
    upstreamModel: '',
    capabilities,
    maxInFlight: 8,
    prices: [],
  };
}

function RouteEditor({
  route,
  saved,
  channels,
  capabilities,
  onChange,
  onRemove,
  onTest,
  verifiedCapabilities,
  onOpenSupplier,
  hasUnsavedChanges,
}: {
  route: RouteDraft;
  saved?: ModelRoute;
  channels: ModelChannel[];
  capabilities: ModelCapability[];
  onChange: (next: RouteDraft) => void;
  onRemove: () => void;
  onTest: (routeId: string, capability: ModelCapability) => void;
  verifiedCapabilities: ModelCapability[];
  onOpenSupplier: EditorProps['onOpenSupplier'];
  hasUnsavedChanges: boolean;
}) {
  const [testCapability, setTestCapability] = useState<ModelCapability | ''>(
    saved?.capabilities[0] ?? '',
  );
  const channel = channels.find((item) => item.id === route.channelId);
  const credential = channel?.credentials.find((entry) => entry.id === route.credentialId);
  function change(input: Partial<RouteDraft>) {
    onChange({ ...route, ...input });
  }
  const routeChanged = !matchesSavedRoute(route, saved);
  const linked = Boolean(route.upstreamSourceId);
  return (
    <>
      {linked ? (
        <button
          type="button"
          className="model-console-link"
          disabled={hasUnsavedChanges}
          onClick={() => onOpenSupplier(route.channelId)}
        >
          前往供应商接入编辑上游价格
        </button>
      ) : (
        <div className="portal-console-field-row">
          <label className="portal-console-field">
            渠道
            <select
              value={route.channelId}
              required
              onChange={(event) => {
                const selected = channels.find((item) => item.id === event.target.value);
                const endpointId = selected?.endpoints[0]?.id ?? '';
                change({
                  channelId: event.target.value,
                  endpointId,
                  credentialId: activeCredential(selected, endpointId),
                });
              }}
            >
              <option value="">选择渠道</option>
              {channels.map((item) => (
                <option value={item.id} key={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
          <label className="portal-console-field">
            接入地址
            <select
              value={route.endpointId}
              required
              onChange={(event) =>
                change({
                  endpointId: event.target.value,
                  credentialId: activeCredential(channel, event.target.value),
                })
              }
            >
              <option value="">选择接入地址</option>
              {channel?.endpoints.map((item) => (
                <option value={item.id} key={item.id}>
                  {item.url}
                </option>
              ))}
            </select>
          </label>
          <label className="portal-console-field">
            凭据
            <select
              value={route.credentialId}
              required
              onChange={(event) => change({ credentialId: event.target.value })}
            >
              <option value="">选择凭据</option>
              {channel?.credentials
                .filter((entry) => entry.endpointId === route.endpointId)
                .map((item) => (
                  <option value={item.id} key={item.id}>
                    {item.label}
                    {item.disabled ? '（已停用）' : item.configured ? '' : '（待录入）'}
                  </option>
                ))}
            </select>
          </label>
          <ModelField
            label="上游模型 ID"
            required
            maxLength={192}
            value={route.upstreamModel}
            onChange={(event) => change({ upstreamModel: event.target.value })}
          />
        </div>
      )}
      <CapabilityChoices
        options={capabilities}
        value={route.capabilities}
        onChange={(next) => change({ capabilities: next })}
      />
      {!linked && (
        <PriceEditor
          capabilities={route.capabilities}
          prices={route.prices}
          wholesale
          onChange={(prices) => change({ prices })}
        />
      )}
      <div className="portal-console-actions">
        <label className="portal-model-check">
          <input
            type="checkbox"
            checked={Boolean(route.disabled)}
            onChange={(event) => change({ disabled: event.target.checked })}
          />{' '}
          停用链路
        </label>
        <button className="portal-console-button" type="button" onClick={onRemove}>
          移除链路
        </button>
      </div>
      {saved && (
        <div className="portal-console-field-row">
          <label className="portal-console-field">
            测试能力
            <select
              value={testCapability}
              onChange={(event) => setTestCapability(event.target.value as ModelCapability)}
              disabled={
                routeChanged ||
                Boolean(route.disabled) ||
                !credential?.configured ||
                Boolean(credential.disabled)
              }
            >
              <option value="">选择测试能力</option>
              {saved.capabilities.map((capability) => (
                <option key={capability} value={capability}>
                  {capabilityLabels[capability]}
                  {!routeChanged && verifiedCapabilities.includes(capability) ? '（已通过）' : ''}
                </option>
              ))}
            </select>
          </label>
          <button
            className="portal-console-button portal-model-test"
            type="button"
            disabled={
              !testCapability ||
              routeChanged ||
              Boolean(route.disabled) ||
              !credential?.configured ||
              Boolean(credential.disabled)
            }
            onClick={() => {
              if (testCapability) onTest(saved.id, testCapability);
            }}
          >
            测试链路
          </button>
          <p className="portal-console-muted">
            {testCapability === 'video_generation'
              ? '视频测试生成 4 秒视频，可能由供应商计费。'
              : '测试请求可能计费。文本接口能力最多向供应商发送两次请求。'}
          </p>
        </div>
      )}
    </>
  );
}

function toDraft(saved?: OfficialModel): ModelDraft {
  if (!saved) {
    return {
      id: '',
      displayName: '',
      enabled: false,
      maxOutputTokens: 2_048,
      capabilities: ['chat'],
      prices: [],
      routes: [],
    };
  }
  return {
    ...saved,
    prices: saved.prices.map(toPriceDraft),
    routes: saved.routes.map((route) => ({ ...route, prices: route.prices.map(toPriceDraft) })),
  };
}

export function OfficialModelEditor({
  saved,
  channels,
  health,
  busy,
  onSave,
  onDirtyChange,
  onTest,
  onOpenSupplier,
  onCreateMapping,
}: EditorProps) {
  const [initial] = useState(() => toDraft(saved));
  const [model, setModel] = useState(initial);
  const [error, setError] = useState('');
  const [priceError, setPriceError] = useState('');
  const [presetId, setPresetId] = useState('');
  const [testResults, setTestResults] = useState<Record<string, ModelPublicationCheck['result']>>(
    {},
  );
  const [confirmChatOnly, setConfirmChatOnly] = useState(false);
  const testing = useRef(false);
  const customerPricing = useRef<CustomerPricingHandle>(null);
  const connectionDetails = useRef<HTMLDetailsElement>(null);
  const draft = !saved?.enabled;
  const changed = JSON.stringify(model) !== JSON.stringify(initial);
  useLayoutEffect(() => {
    onDirtyChange(changed);
    return () => onDirtyChange(false);
  }, [changed, onDirtyChange]);
  const primaryRoute = model.routes[0];
  const primarySaved = saved?.routes.find(({ id }) => id === primaryRoute?.id);
  const activeRoutes = model.routes.filter((route) => !route.disabled);
  const connectedRoutes = activeRoutes.filter((route) => {
    const credential = credentialFor(channels, route);
    return (
      credential?.configured &&
      !credential.disabled &&
      channels.some(
        (channel) =>
          channel.id === route.channelId &&
          channel.endpoints.some(({ id }) => id === route.endpointId),
      )
    );
  });
  const testableRoutes = connectedRoutes.flatMap((route) => {
    const channel = channels.find(({ id }) => id === route.channelId);
    if (
      !channel ||
      !matchesSavedRoute(
        route,
        saved?.routes.find(({ id }) => id === route.id),
      )
    ) {
      return [];
    }
    return [{ route, channel, health: health.find(({ routeId }) => routeId === route.id) }];
  });
  const now = Date.now();
  const checks: ModelPublicationCheck[] = model.capabilities.map((capability) => {
    const candidates = testableRoutes.filter(
      ({ route, channel }) =>
        route.capabilities.includes(capability) &&
        canTestModelCapability(channel.protocol, capability),
    );
    const verified = candidates.find(({ health }) =>
      health?.verifiedCapabilities?.includes(capability),
    );
    const candidate =
      verified ?? candidates.find(({ health }) => health?.remainingCapacity !== 0) ?? candidates[0];
    return {
      capability,
      verified: Boolean(verified),
      priced: hasEffectiveModelPrice(capability, model.prices, now),
      blockedReason: verified
        ? undefined
        : changed
          ? '待保存草稿'
          : candidate
            ? undefined
            : '无可测试连接',
      route: candidate && {
        id: candidate.route.id,
        label: candidate.channel.name + ' / ' + candidate.route.upstreamModel,
      },
      result: candidate && testResults[candidate.route.id + '/' + capability],
    };
  });
  const onlyChatAvailable =
    model.capabilities.includes('chat') &&
    model.capabilities.length > 1 &&
    activeRoutes.some((route) => route.capabilities.includes('chat'));
  const missingKeyRoute = activeRoutes.find((route) => {
    const credential = credentialFor(channels, route);
    return credential && !credential.disabled && !credential.configured;
  });
  let publishHint = '';
  if (draft) {
    if (changed || !saved) publishHint = '请先保存草稿，再继续发布。';
    else if (!activeRoutes.length) publishHint = '发布前，请添加供应商连接并保存草稿。';
    else if (!connectedRoutes.length) {
      publishHint = missingKeyRoute
        ? '发布前，请录入供应商 API Key。'
        : '发布前，请在供应商连接中选择可用的 API 密钥。';
    } else if (!checks.length || checks.some(({ verified, priced }) => !verified || !priced)) {
      publishHint = '每项开放能力都需要通过测试，并设置已生效的客户费率。';
    }
  }
  const mayPublish = draft && Boolean(saved) && !publishHint;

  function openDetails(details: HTMLDetailsElement | null) {
    if (!details) return;
    details.open = true;
    details.querySelector('summary')?.focus();
  }

  function stageChatOnly() {
    change({
      capabilities: ['chat'],
      prices: model.prices.filter(({ capability }) => capability === 'chat'),
      routes: model.routes
        .filter(({ capabilities }) => capabilities.includes('chat'))
        .map((route) => ({
          ...route,
          capabilities: ['chat'],
          prices: route.prices.filter(({ capability }) => capability === 'chat'),
        })),
    });
    setConfirmChatOnly(false);
  }

  async function testCapability(routeId: string, capability: ModelCapability) {
    if (busy || testing.current) return;
    const key = routeId + '/' + capability;
    testing.current = true;
    setTestResults((previous) => ({
      ...previous,
      [key]: { state: 'testing', message: '正在等待供应商响应…' },
    }));
    try {
      const message = await onTest(routeId, capability, true);
      setTestResults((previous) => ({
        ...previous,
        [key]: message ? { state: 'failed', message } : undefined,
      }));
    } finally {
      testing.current = false;
    }
  }

  function change(input: Partial<ModelDraft>) {
    setError('');
    setModel((previous) => ({ ...previous, ...input }));
  }

  function applyPreset(next: string) {
    setPresetId(next);
    const preset = getMappingPreset(next);
    if (!preset) return;
    const routes = model.routes.map((route) => {
      if (!draft || route.disabled) return route;
      const channel = channels.find(({ id }) => id === route.channelId);
      const endpointUrl = channel?.endpoints.find(({ id }) => id === route.endpointId)?.url;
      const savedRoute = saved?.routes.find(({ id }) => id === route.id);
      const verified =
        savedRoute && matchesSavedRoute(route, savedRoute)
          ? health.find(({ routeId }) => routeId === route.id)?.verifiedCapabilities
          : undefined;
      const defaults = mappingPresetDefaults(
        next,
        route.upstreamModel,
        channel?.protocol,
        verified,
        endpointUrl,
      );
      return {
        ...route,
        capabilities: Array.from(
          new Set([...route.capabilities, ...(defaults?.capabilities ?? [])]),
        ),
      };
    });
    const limits = routes
      .filter((route) => !route.disabled)
      .map((route) => {
        const channel = channels.find(({ id }) => id === route.channelId);
        const endpointUrl = channel?.endpoints.find(({ id }) => id === route.endpointId)?.url;
        return mappingPresetDefaults(next, route.upstreamModel, channel?.protocol, [], endpointUrl);
      });
    const knownLimits =
      limits.length > 0 && limits.every((value) => value?.contextTokens !== undefined);
    change({
      displayName: preset.name,
      capabilities: Array.from(
        new Set([...model.capabilities, ...routes.flatMap((route) => route.capabilities)]),
      ),
      routes,
      ...(knownLimits
        ? {
            contextTokens: Math.min(
              model.contextTokens ?? Infinity,
              ...limits.map((value) => value?.contextTokens ?? Infinity),
            ),
            maxOutputTokens:
              model.maxOutputTokens === 0
                ? 0
                : Math.min(
                    model.maxOutputTokens,
                    ...limits.map((value) => value?.maxOutputTokens ?? Infinity),
                  ),
          }
        : {}),
      ...(!saved && !model.id ? { id: next } : {}),
    });
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    const publish = submitter?.getAttribute('value') === 'publish';
    if (publish && !mayPublish) return;
    const enabled = draft ? publish : model.enabled;
    setError('');
    setPriceError('');
    if (
      !model.capabilities.length ||
      model.routes.some(
        (route) =>
          !route.capabilities.length ||
          route.capabilities.some((capability) => !model.capabilities.includes(capability)),
      )
    ) {
      setError('请为模型和每条链路选择可用能力。链路的能力需要包含在模型能力中。');
      return;
    }
    const prices: ModelRetailPrice[] = [];
    const rateKeys = new Set<string>();
    for (const price of model.prices) {
      const { capability, unit, effectiveAt } = price;
      let openAdvanced = Boolean(effectiveAt) || !isTokenPriceUnit(unit) || !price.amount.trim();
      try {
        if (!model.capabilities.includes(capability))
          throw new Error('请启用该能力或移除对应费率。');
        if (!modelPriceUnits(capability).includes(unit))
          throw new Error('请选择该能力可用的计量单位。');
        if (!price.amount.trim()) throw new Error('请填写待填写的费率，或移除该条费率。');
        if (effectiveAt && !priceTimestamp.test(effectiveAt))
          throw new Error('请输入有效的生效时间。');
        const savedPrice = retailPrice(price);
        const key = customerRateKey(capability, unit, effectiveAt);
        if (rateKeys.has(key)) {
          openAdvanced = true;
          throw new Error(
            `${priceUnitLabels[unit]}的${effectiveAt ? '生效时间 ' + effectiveAt : '即时费率'}重复。请调整生效时间或移除重复费率。`,
          );
        }
        rateKeys.add(key);
        prices.push(savedPrice);
      } catch (failure) {
        setPriceError(
          `${capabilityLabels[capability]}：${failure instanceof Error ? failure.message : '请核对费率。'}`,
        );
        customerPricing.current?.editCapability(capability, openAdvanced, unit);
        return;
      }
    }
    if (
      enabled &&
      model.capabilities.includes('chat') &&
      !hasEffectiveModelPrice('chat', model.prices, Date.now())
    ) {
      setPriceError('请设置生效的聊天输入和输出费率，或仅设置按次费率。免费可填 0。');
      customerPricing.current?.editCapability('chat');
      return;
    }
    try {
      onSave({
        ...model,
        id: model.id.trim(),
        displayName: model.displayName.trim(),
        enabled,
        default: enabled && model.default ? true : undefined,
        prices,
        routes: model.routes.map((route) => ({
          ...route,
          upstreamModel: route.upstreamModel.trim(),
          prices: route.prices.map(wholesalePrice),
        })),
      });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '请核对价格格式。');
    }
  }

  return (
    <form
      className="mc-editor"
      onSubmit={save}
      onInvalidCapture={(event) => {
        if (
          event.target instanceof HTMLInputElement &&
          event.target.closest('.mc-customer-pricing')
        ) {
          setPriceError(
            event.target.validity.valueMissing
              ? '请填写待填写的费率，或移除该条费率。'
              : '请核对费率与生效时间格式。Token 费率最多保留三位小数。',
          );
        }
        let section = (event.target as HTMLElement).closest('details');
        while (section) {
          section.open = true;
          section = section.parentElement?.closest('details') ?? null;
        }
      }}
    >
      {error && (
        <p className="portal-console-error" role="alert">
          {error}
        </p>
      )}
      <fieldset className="mc-editor__body" aria-label="模型设置" disabled={busy}>
        <section className="mc-editor__source" aria-label="供应商模型">
          {primaryRoute ? (
            <div>
              <span>上游模型</span>
              <strong>{primaryRoute.upstreamModel || '待填写'}</strong>
              <small>
                {channels.find(({ id }) => id === primaryRoute.channelId)?.name ?? '待选择供应商'}
              </small>
            </div>
          ) : (
            <p className="mc-editor__empty">尚未绑定上游模型。</p>
          )}
          {primarySaved && !primarySaved.disabled && primarySaved.capabilities.includes('chat') && (
            <button
              type="button"
              className="model-console-link"
              disabled={changed}
              onClick={() => onCreateMapping(primarySaved)}
            >
              创建模型映射
            </button>
          )}
        </section>
        {saved && (
          <ModelRouteSummary model={saved} channels={channels} health={health} dirty={changed} />
        )}
        <div className="mc-editor__main">
          <div className="mc-editor__names">
            <MappingPresetField value={presetId} onChange={applyPreset} />
            <ModelField
              label="显示名称"
              required
              maxLength={128}
              value={model.displayName}
              onChange={(event) => change({ displayName: event.target.value })}
            />
            {!saved && (
              <ModelField
                label="官方模型 ID"
                required
                pattern={operationIdPattern}
                value={model.id}
                onChange={(event) => change({ id: event.target.value })}
              />
            )}
          </div>
          <div className="mc-capability-set" aria-label="映射能力">
            <strong>映射能力</strong>
            <ul>
              {model.capabilities.map((capability) => (
                <li key={capability}>{capabilityLabels[capability]}</li>
              ))}
            </ul>
          </div>
          {!draft && (
            <div className="mc-editor__switches" role="group" aria-label="发布设置">
              <label>
                <input
                  type="checkbox"
                  checked={model.enabled}
                  disabled={!saved}
                  onChange={(event) =>
                    change({
                      enabled: event.target.checked,
                      default: event.target.checked ? model.default : undefined,
                    })
                  }
                />
                网站可用
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={Boolean(model.default)}
                  disabled={!model.enabled}
                  onChange={(event) => change({ default: event.target.checked })}
                />
                设为网站默认
              </label>
            </div>
          )}
        </div>
        <ModelCustomerPricing
          ref={customerPricing}
          capabilities={model.capabilities}
          prices={model.prices}
          error={priceError}
          onChange={(prices) => {
            setPriceError('');
            change({ prices });
          }}
        />
        {draft && (
          <>
            <ModelPublicationChecklist
              checks={checks}
              onTest={(routeId, capability) => void testCapability(routeId, capability)}
              onOpenConnections={() => openDetails(connectionDetails.current)}
              onOpenRates={(capability) => customerPricing.current?.editCapability(capability)}
            />
            {onlyChatAvailable && (
              <div className="mc-editor__chat-only">
                {confirmChatOnly ? (
                  <>
                    <p>
                      将从草稿移除其他能力及其费率，以及不支持聊天的连接。聊天价格和聊天连接将保留。
                    </p>
                    <div className="portal-console-actions">
                      <button
                        className="portal-console-button"
                        type="button"
                        onClick={stageChatOnly}
                      >
                        将草稿改为仅聊天
                      </button>
                      <button
                        className="model-console-link"
                        type="button"
                        onClick={() => setConfirmChatOnly(false)}
                      >
                        取消
                      </button>
                    </div>
                  </>
                ) : (
                  <button
                    className="model-console-link"
                    type="button"
                    onClick={() => setConfirmChatOnly(true)}
                  >
                    只开放聊天
                  </button>
                )}
              </div>
            )}
            <div className="mc-editor__publication" aria-label="草稿操作">
              <div aria-live="polite">
                <p>{publishHint || '已完成定价和测试，可以发布。'}</p>
                {missingKeyRoute && !connectedRoutes.length && (
                  <button
                    className="portal-console-button"
                    type="button"
                    disabled={changed}
                    onClick={() => onOpenSupplier(missingKeyRoute.channelId)}
                  >
                    前往录入 API Key
                  </button>
                )}
              </div>
              <div className="mc-editor__publication-actions">
                <button
                  className={'portal-console-button' + (!mayPublish ? ' is-primary' : '')}
                  type="submit"
                >
                  保存草稿
                </button>
                {saved && (
                  <button
                    className="portal-console-button is-primary"
                    type="submit"
                    value="publish"
                    disabled={!mayPublish}
                  >
                    发布模型
                  </button>
                )}
              </div>
            </div>
          </>
        )}
        {!draft && (
          <div className="mc-editor__footer">
            <button className="portal-console-button is-primary" type="submit">
              保存修改
            </button>
          </div>
        )}
        <section className="mc-editor__section" aria-label="高级连接设置">
          <details ref={connectionDetails} className="mc-editor__disclosure">
            <summary>编辑供应商连接</summary>
            <div className="mc-editor__controls">
              {' '}
              {model.routes.map((route, index) => (
                <fieldset className="portal-console-form" key={route.id}>
                  <legend>连接 {index + 1}</legend>
                  {index > 0 &&
                    saved?.routes.some(
                      (entry) =>
                        entry.id === route.id &&
                        !entry.disabled &&
                        entry.capabilities.includes('chat'),
                    ) && (
                      <button
                        type="button"
                        className="model-console-link"
                        disabled={changed}
                        onClick={() =>
                          onCreateMapping(saved.routes.find((entry) => entry.id === route.id)!)
                        }
                      >
                        创建模型映射
                      </button>
                    )}
                  <RouteEditor
                    route={route}
                    saved={saved?.routes.find((entry) => entry.id === route.id)}
                    channels={channels}
                    capabilities={model.capabilities}
                    onChange={(next) =>
                      change({
                        routes: model.routes.map((entry) => (entry.id === route.id ? next : entry)),
                      })
                    }
                    onRemove={() =>
                      change({ routes: model.routes.filter((entry) => entry.id !== route.id) })
                    }
                    onTest={(routeId, capability) => void onTest(routeId, capability)}
                    onOpenSupplier={onOpenSupplier}
                    hasUnsavedChanges={changed}
                    verifiedCapabilities={
                      health.find((entry) => entry.routeId === route.id)?.verifiedCapabilities ?? []
                    }
                  />
                </fieldset>
              ))}
              <button
                className="portal-console-button"
                type="button"
                disabled={!channels.length}
                onClick={() =>
                  change({ routes: [...model.routes, makeRoute(channels, model.capabilities)] })
                }
              >
                添加链路
              </button>
              {!channels.length && <p className="portal-console-muted">请先连接一个供应商。</p>}
            </div>
          </details>
        </section>
        <details className="mc-editor__section mc-editor__disclosure">
          <summary>编辑模型能力与限额</summary>
          <div className="mc-editor__controls">
            <div className="portal-console-field-row">
              {saved && (
                <ModelField
                  label="官方模型 ID"
                  required
                  readOnly={Boolean(saved)}
                  pattern={operationIdPattern}
                  value={model.id}
                  onChange={(event) => change({ id: event.target.value })}
                />
              )}{' '}
              <ModelField
                label="输出上限（Token，0 使用默认值）"
                type="number"
                min="0"
                max="1048576"
                step="1"
                required
                value={model.maxOutputTokens}
                onChange={(event) => change({ maxOutputTokens: event.target.valueAsNumber || 0 })}
              />
              <ModelField
                label="上下文窗口（Token，可选）"
                type="number"
                min="1"
                max="4194304"
                step="1"
                value={model.contextTokens ?? ''}
                onChange={(event) =>
                  change({
                    contextTokens:
                      event.target.value === '' ? undefined : event.target.valueAsNumber,
                  })
                }
              />
            </div>
            <CapabilityChoices
              options={allCapabilities}
              value={model.capabilities}
              onChange={(capabilities) => change({ capabilities })}
            />
          </div>
        </details>
      </fieldset>
    </form>
  );
}
