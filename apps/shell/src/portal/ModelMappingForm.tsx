import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import { api } from '../api/client';
import type { ModelCapability, ModelOperations, OfficialModel } from '../api/modelOperations';
import { FormFeedback } from './ConsoleNotices';
import { MappingPresetField } from './MappingPresetField';
import { ModelField } from './ModelOperationFields';
import { isModelConflict, modelOperationError } from './modelOperationErrors';
import { capabilityLabels, modelConfigurationBody, pricePattern } from './modelOperationForm';
import {
  createModelMappings,
  mappingConnectionLabel,
  supplierNamesWithMultipleKeys,
  suggestMappingId,
  type ModelMappingSource,
} from './modelMappingDraft';
import {
  availableMappingCapabilities,
  isMiniMaxVideoMapping,
  mappingPresetDefaults,
  miniMaxH3,
  miniMaxMappingPreset,
} from './modelMappingPresets';
import './model-mapping.css';

type MappingProps = {
  token: string;
  configuration: ModelOperations;
  source: ModelMappingSource;
  onChange: (snapshot: ModelOperations) => void;
  onCancel: () => void;
  onOpenModel: (modelId: string) => void;
  onBusyChange: (busy: boolean) => void;
  onDirtyChange?: (dirty: boolean) => void;
};

export function ModelMappingForm({
  token,
  configuration,
  source,
  onChange,
  onCancel,
  onOpenModel,
  onBusyChange,
  onDirtyChange,
}: MappingProps) {
  const channel = configuration.channels.find(({ id }) => id === source.channelId);
  const protocol = channel?.protocol;
  const endpointUrl = channel?.endpoints.find(({ id }) => id === source.endpointId)?.url;
  const videoMapping = isMiniMaxVideoMapping(source.upstreamModel, protocol);
  const needsVideoEndpoint =
    !videoMapping && (protocol === 'minimax' || source.upstreamModel === miniMaxH3);
  const miniMaxPreset = miniMaxMappingPreset(source.upstreamModel, protocol, endpointUrl);
  const initialPresetId = miniMaxPreset?.id ?? source.presetId ?? '';
  const initialPresetDefaults = mappingPresetDefaults(
    initialPresetId,
    source.upstreamModel,
    protocol,
    [],
    endpointUrl,
  );
  const initialCapabilities: ModelCapability[] = initialPresetDefaults?.capabilities ?? ['chat'];
  const [batch, setBatch] = useState(false);
  const [presetId, setPresetId] = useState(initialPresetId);
  const [capabilities, setCapabilities] = useState(initialCapabilities);
  const [manualId, setManualId] = useState<string | null>(null);
  const [manualDisplayName, setManualDisplayName] = useState<string | null>(null);
  const [aliases, setAliases] = useState('');
  const [inputPrice, setInputPrice] = useState('');
  const [outputPrice, setOutputPrice] = useState('');
  const [created, setCreated] = useState<OfficialModel[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [stale, setStale] = useState(false);
  const active = useRef(false);
  const title = useRef<HTMLHeadingElement>(null);
  const formId = useId();
  const entryId = useId();
  const entryHelp = useId();
  const suppliersWithMultipleKeys = useMemo(
    () => supplierNamesWithMultipleKeys(configuration.channels),
    [configuration.channels],
  );
  const connection = mappingConnectionLabel(channel, source, suppliersWithMultipleKeys);
  const presetDefaults = mappingPresetDefaults(
    presetId,
    source.upstreamModel,
    protocol,
    [],
    endpointUrl,
  );
  const supportedCapabilities = availableMappingCapabilities(
    source.upstreamModel,
    protocol,
    [],
    endpointUrl,
  );
  const id = manualId ?? (presetId ? suggestMappingId(presetId, configuration.models) : '');
  const displayName = manualDisplayName ?? presetDefaults?.name ?? '';
  const changed =
    created.length === 0 &&
    (presetId !== initialPresetId ||
      Boolean(manualId || manualDisplayName || aliases || inputPrice || outputPrice) ||
      capabilities.length !== initialCapabilities.length ||
      capabilities.some((capability) => !initialCapabilities.includes(capability)));
  useEffect(() => {
    title.current?.focus();
  }, []);
  useLayoutEffect(() => {
    onDirtyChange?.(changed);
    return () => onDirtyChange?.(false);
  }, [changed, onDirtyChange]);

  async function perform(action: () => Promise<void>, fallback: string) {
    active.current = true;
    setBusy(true);
    onBusyChange(true);
    setError('');
    try {
      await action();
    } catch (failure) {
      if (isModelConflict(failure)) setStale(true);
      setError(modelOperationError(failure, token, fallback));
    } finally {
      active.current = false;
      setBusy(false);
      onBusyChange(false);
    }
  }

  function applyPreset(next: string) {
    setPresetId(next);
    setError('');
    const preset = mappingPresetDefaults(next, source.upstreamModel, protocol, [], endpointUrl);
    if (preset) setCapabilities(preset.capabilities);
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (active.current || stale || needsVideoEndpoint) return;

    if (
      !channel?.endpoints.some(({ id }) => id === source.endpointId) ||
      !channel.credentials.some(
        ({ id, endpointId }) => id === source.credentialId && endpointId === source.endpointId,
      )
    ) {
      setError('这条上游连接已变更。请返回并重新选择上游。');
      return;
    }

    if (
      source.upstreamSourceId &&
      !channel.upstreamModels?.some(
        (entry) =>
          entry.id === source.upstreamSourceId &&
          entry.endpointId === source.endpointId &&
          entry.credentialId === source.credentialId &&
          entry.upstreamModel === source.upstreamModel,
      )
    ) {
      setError('这个上游模型已变更。请返回并重新选择上游模型。');
      return;
    }

    let drafts: OfficialModel[];
    try {
      drafts = createModelMappings(
        batch ? aliases : { id, displayName },
        inputPrice,
        outputPrice,
        configuration.models,
        source,
        {
          capabilities,
          contextTokens:
            presetDefaults?.contextTokens === undefined
              ? source.contextTokens
              : Math.min(
                  presetDefaults.contextTokens,
                  source.contextTokens ?? presetDefaults.contextTokens,
                ),
          maxOutputTokens:
            miniMaxPreset?.id === presetId || source.presetId === presetId
              ? presetDefaults?.maxOutputTokens
              : presetDefaults?.maxOutputTokens === undefined
                ? undefined
                : Math.min(4096, presetDefaults.maxOutputTokens),
        },
      );
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '请核对调用 ID 和价格。');
      return;
    }

    void perform(async () => {
      const next =
        (await api.saveModelOperations(
          token,
          modelConfigurationBody(configuration, { models: [...configuration.models, ...drafts] }),
        )) ?? (await api.modelOperations(token));
      onChange(next);
      const models = next.models.filter(({ id }) => drafts.some((draft) => draft.id === id));
      if (models.length !== drafts.length) throw new Error('Mapping save was not confirmed');
      setCreated(models);
    }, '映射草稿保存失败。请核对调用 ID 和费率后重试。');
  }

  function reload() {
    if (active.current) return;
    void perform(async () => {
      onChange(await api.modelOperations(token));
      setStale(false);
    }, '刷新配置失败，请重试。');
  }

  return (
    <section className="mc-mapping" aria-label="创建模型映射" aria-busy={busy}>
      <h2 ref={title} tabIndex={-1}>
        创建模型映射
      </h2>
      <div className="mc-mapping-source">
        <div>
          <span>上游模型</span>
          <strong>{source.upstreamModel}</strong>
        </div>
        <div>
          <strong>{source.name}</strong>
          <span>{connection.address}</span>
          <span>密钥 {connection.key}</span>
        </div>
      </div>
      <FormFeedback error={error} success={created.length ? '映射草稿已保存。' : ''} />
      {created.length > 0 ? (
        <>
          <p>已创建 {created.length} 个映射。点开任意草稿可独立设置价格、测试和发布。</p>
          <ul className="mc-mapping-list" aria-label="新建映射">
            {created.map(({ id, displayName }) => (
              <li key={id}>
                <button
                  className="model-console-link"
                  type="button"
                  onClick={() => onOpenModel(id)}
                >
                  <span>{displayName}</span>
                  <code>{id}</code>
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : needsVideoEndpoint ? (
        <p>MiniMax-H3 使用视频生成接口。请在视频生成连接上配置此模型。</p>
      ) : (
        <form id={formId} onSubmit={save} noValidate>
          <fieldset disabled={busy || stale}>
            <div className="mc-mapping-fields">
              {!videoMapping && <MappingPresetField value={presetId} onChange={applyPreset} />}
              {!batch && (
                <ModelField
                  label="调用 ID"
                  placeholder="例如 glm5.3"
                  value={id}
                  onChange={(event) => setManualId(event.target.value)}
                />
              )}
            </div>
            <div className="mc-mapping-fields mc-mapping-names">
              {batch ? (
                <div className="portal-console-field">
                  <label htmlFor={entryId}>调用 ID 和显示名称</label>
                  <textarea
                    id={entryId}
                    aria-describedby={entryHelp}
                    value={aliases}
                    onChange={(event) => setAliases(event.target.value)}
                    placeholder={'glm5.3 | GLM 5.3\nteam-chat | 团队对话'}
                    rows={5}
                  />
                  <small id={entryHelp}>每行一个调用 ID，使用 | 分隔可选的显示名称。</small>
                </div>
              ) : (
                <ModelField
                  label="显示名称（可选）"
                  placeholder="例如 GLM 5.3"
                  value={displayName}
                  onChange={(event) => setManualDisplayName(event.target.value)}
                />
              )}
              <button
                className="model-console-link mc-mapping-mode"
                type="button"
                onClick={() => {
                  setError('');
                  setBatch(!batch);
                }}
              >
                {batch ? '单个添加' : '批量粘贴'}
              </button>
            </div>
            <div className="mc-capability-set" role="group" aria-label="映射能力">
              <strong>映射能力</strong>
              <div>
                {(presetDefaults?.capabilities ?? supportedCapabilities).map((capability) => (
                  <label key={capability}>
                    <input
                      type="checkbox"
                      checked={capabilities.includes(capability)}
                      disabled={capability === 'chat' || videoMapping}
                      onChange={(event) =>
                        setCapabilities((current) =>
                          event.target.checked
                            ? [...current, capability]
                            : current.filter((entry) => entry !== capability),
                        )
                      }
                    />
                    <span>{capabilityLabels[capability]}</span>
                  </label>
                ))}
              </div>
            </div>
            <div className="mc-mapping-price">
              <div className="mc-mapping-fields">
                <ModelField
                  label={videoMapping ? '768P 价格（点 / 秒）' : '输入价格（点 / 1M Token）'}
                  inputMode="decimal"
                  pattern={pricePattern(videoMapping ? 'video_768p_second' : 'input_tokens_1k')}
                  value={inputPrice}
                  onChange={(event) => setInputPrice(event.target.value)}
                />
                <ModelField
                  label={videoMapping ? '2K 价格（点 / 秒）' : '输出价格（点 / 1M Token）'}
                  inputMode="decimal"
                  pattern={pricePattern(videoMapping ? 'video_2k_second' : 'output_tokens_1k')}
                  value={outputPrice}
                  onChange={(event) => setOutputPrice(event.target.value)}
                />
              </div>
              {batch || capabilities.length > 1 ? <p>初始价格应用于所选映射和能力。</p> : null}
            </div>
          </fieldset>
        </form>
      )}
      <div className="mc-mapping-actions mc-mapping__save">
        <button type="button" className="portal-console-button" onClick={onCancel} disabled={busy}>
          返回映射列表
        </button>
        {stale ? (
          <button type="button" className="portal-console-button" onClick={reload} disabled={busy}>
            重新加载配置
          </button>
        ) : (
          created.length === 0 &&
          !needsVideoEndpoint && (
            <button
              type="submit"
              form={formId}
              className="portal-console-button is-primary"
              disabled={busy}
            >
              {busy ? '正在保存…' : '保存映射草稿'}
            </button>
          )
        )}
      </div>
    </section>
  );
}
