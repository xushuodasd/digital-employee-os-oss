import { Archive, Download, ImagePlus, PenLine, RotateCcw, Save, Trash2 } from 'lucide-react';
import { useId, useState, type ChangeEvent } from 'react';
import { saveBlobDownload } from '../../shell/documentPreview';
import { useOfficialAppState } from '../useOfficialAppState';
import {
  CHANNEL_IDS,
  MAX_ALT,
  MAX_ASSET_NOTE,
  MAX_AUDIENCE,
  MAX_BRAND,
  MAX_CAMPAIGN,
  MAX_CTA,
  MAX_FILE_NAME,
  MAX_IMAGE_BYTES,
  MAX_POINTS,
  MAX_PRODUCT,
  MAX_REVISIONS,
  MAX_SOURCE,
  MAX_STATE_BYTES,
  campaigns,
  channels,
  charCount,
  clipChars,
  createSnapshot,
  decodeContent,
  emptyContent,
  exampleBrief,
  formatSnapshotTime,
  generateDrafts,
  imageFormat,
  isCompleteImage,
  isSafeImageDataUrl,
  reviewBrief,
  reviewContent,
  statePayloadBytes,
  type Brief,
  type ChannelDraft,
  type ChannelId,
  type ContentAsset,
  type ContentSnapshot,
  type ContentState,
  type ImageFormat,
} from './content';
import { contentDocument, contentFileName, snapshotSummary } from './contentDocument';
import { contentId } from './manifest';
import './content.css';

type ContentStateApi = ReturnType<typeof useOfficialAppState<ContentState>>;
type Attempt = 'none' | 'brief' | 'content';

type BriefTextField = {
  key:
    | 'brandName'
    | 'productName'
    | 'campaignName'
    | 'audience'
    | 'keyPoints'
    | 'sourceNote'
    | 'callToAction';
  label: string;
  limit: number;
  rows?: number;
  hint?: string;
};

const briefTextFields: readonly BriefTextField[] = [
  { key: 'brandName', label: '品牌名称', limit: MAX_BRAND },
  { key: 'productName', label: '产品名称', limit: MAX_PRODUCT },
  { key: 'campaignName', label: '活动名称', limit: MAX_CAMPAIGN },
  { key: 'audience', label: '目标受众', limit: MAX_AUDIENCE },
  {
    key: 'keyPoints',
    label: '核心卖点与原始资料',
    limit: MAX_POINTS,
    rows: 5,
    hint: '每行一个要点；整理草稿时取前 6 行，每行最多 90 字符。',
  },
  {
    key: 'sourceNote',
    label: '资料来源与授权',
    limit: MAX_SOURCE,
    rows: 2,
    hint: '写明资料名称、提供方或授权依据；导出时附在稿件后。',
  },
  {
    key: 'callToAction',
    label: '行动入口（选填）',
    limit: MAX_CTA,
    hint: '例如：访问门店、登录工作台或联系负责人。',
  },
];

function mimeFormat(type: string): ImageFormat | null {
  switch (type.toLowerCase()) {
    case 'image/png':
      return 'png';
    case 'image/jpeg':
    case 'image/jpg':
      return 'jpeg';
    case 'image/webp':
      return 'webp';
    default:
      return null;
  }
}

function readDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('read failed'));
    };
    reader.onerror = () => reject(reader.error ?? new Error('read failed'));
    reader.readAsDataURL(file);
  });
}

/** Reads the bytes through FileReader; some jsdom File shims lack File.arrayBuffer. */
function readFileBytes(file: File): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result !== null && typeof reader.result !== 'string') resolve(reader.result);
      else reject(new Error('read failed'));
    };
    reader.onerror = () => reject(reader.error ?? new Error('read failed'));
    reader.readAsArrayBuffer(file);
  });
}

function safeFileName(name: string): string {
  return clipChars(name.replace(/[\u0000-\u001f\u007f]/g, ' ').trim() || '本地图片', MAX_FILE_NAME);
}

export default function App() {
  const state = useOfficialAppState(contentId, decodeContent);
  return (
    <div className="content-app">
      {state.data && state.scopeKey !== null ? (
        <ContentEditor key={state.scopeKey} initial={state.data} state={state} />
      ) : (
        <section className="content-gate">
          <PenLine size={28} aria-hidden="true" />
          <h1>内容员工</h1>
          {state.error ? (
            <>
              <p role="alert">{state.error.message}</p>
              <button type="button" onClick={() => void state.reload()}>
                <RotateCcw size={15} aria-hidden="true" /> 重新加载
              </button>
            </>
          ) : (
            <p role="status">
              {state.status === 'unavailable' ? '当前账号无法访问内容方案。' : '正在读取内容方案…'}
            </p>
          )}
        </section>
      )}
    </div>
  );
}

function ContentEditor({ initial, state }: { initial: ContentState; state: ContentStateApi }) {
  const [draft, setDraft] = useState<ContentState>(initial);
  const [attempted, setAttempted] = useState<Attempt>('none');
  const [formError, setFormError] = useState('');
  const [notice, setNotice] = useState('');
  const [uploadError, setUploadError] = useState('');
  const [readingImage, setReadingImage] = useState(false);
  const [confirmGenerate, setConfirmGenerate] = useState(false);
  const [pendingRestore, setPendingRestore] = useState<string | null>(null);
  const [reloaded, setReloaded] = useState(false);
  const uid = useId().replace(/[^A-Za-z0-9_-]/g, '');

  const briefReview = reviewBrief(draft.brief);
  const { data, errors, valid } = reviewContent(draft);
  const busy = state.status === 'loading' || state.status === 'saving';
  const needsReload =
    state.status === 'conflict' || state.error?.phase === 'load' || state.error?.kind === 'decode';
  const currentSaved =
    state.revision !== null && JSON.stringify(data) === JSON.stringify(state.data);
  const draftsStarted = CHANNEL_IDS.some((id) => {
    const value = draft.drafts[id];
    return Boolean(value.title.trim() || value.summary.trim() || value.body.trim());
  });
  const briefStarted = Boolean(
    draft.brief.brandName.trim() ||
    draft.brief.productName.trim() ||
    draft.brief.campaignName.trim() ||
    draft.brief.audience.trim() ||
    draft.brief.keyPoints.trim() ||
    draft.brief.sourceNote.trim() ||
    draft.brief.callToAction.trim() ||
    draft.brief.confirmed,
  );
  const assetStarted = Boolean(
    draft.asset.fileName || draft.asset.altText || draft.asset.description || draft.asset.dataUrl,
  );
  const started = briefStarted || draftsStarted || assetStarted || draft.revisions.length > 0;
  const showContentErrors = attempted === 'content';
  const showBriefErrors = attempted !== 'none';
  const summaryErrors =
    attempted === 'content'
      ? Object.values(errors)
      : attempted === 'brief'
        ? Object.values(briefReview.errors)
        : [];
  const statusText = busy
    ? state.status === 'saving'
      ? '正在保存…'
      : '正在加载…'
    : needsReload
      ? '需要重新加载最新版本'
      : currentSaved && started
        ? '已保存'
        : started
          ? '有未保存的编辑'
          : '尚未开始';

  function fieldId(key: string): string {
    return `${uid}-${key.replace(/[^A-Za-z0-9_-]/g, '-')}`;
  }

  function update(next: ContentState) {
    setDraft(next);
    setConfirmGenerate(false);
    setNotice('');
  }

  function editBrief<K extends keyof Brief>(key: K, value: Brief[K]) {
    const brief = { ...draft.brief };
    brief[key] = value;
    update({ ...draft, brief });
  }

  function editChannel(id: ChannelId, key: keyof ChannelDraft, value: string) {
    update({
      ...draft,
      drafts: { ...draft.drafts, [id]: { ...draft.drafts[id], [key]: value } },
    });
  }

  function editAsset<K extends keyof ContentAsset>(key: K, value: ContentAsset[K]) {
    const asset = { ...draft.asset };
    asset[key] = value;
    update({ ...draft, asset });
  }

  async function persist(next: ContentState): Promise<boolean> {
    setFormError('');
    const bytes = statePayloadBytes(next);
    if (bytes > MAX_STATE_BYTES) {
      setFormError(
        `内容约 ${Math.ceil(bytes / 1024)} KB，超过 ${MAX_STATE_BYTES / 1024} KB 的保存上限。请精简正文或减少归档版本。`,
      );
      return false;
    }
    let checked: ContentState;
    try {
      checked = decodeContent(next as unknown as Record<string, unknown>);
    } catch (error) {
      setFormError(error instanceof Error ? error.message : '保存内容未通过检查。');
      return false;
    }
    try {
      return await state.save(checked);
    } catch {
      setFormError('保存请求失败，请重试。');
      return false;
    }
  }

  async function save() {
    setAttempted('content');
    setFormError('');
    setNotice('');
    if (!valid) return;
    if (await persist(data)) {
      setReloaded(false);
      setNotice('已保存当前稿。');
    }
  }

  function exportDocument() {
    setAttempted('content');
    setFormError('');
    setNotice('');
    if (!valid) {
      setFormError('还有未通过检查的内容，已停止导出。');
      return;
    }
    saveBlobDownload(
      new Blob([contentDocument(data)], { type: 'text/html;charset=utf-8' }),
      contentFileName(data.brief.productName),
    );
    setNotice('已导出当前三渠道稿件、活动信息和配图方案。');
  }

  function generate() {
    setAttempted((previous) => (previous === 'content' ? 'content' : 'brief'));
    setFormError('');
    if (!briefReview.valid) {
      setFormError('请先补齐品牌资料与来源确认，再整理草稿。');
      return;
    }
    if (draftsStarted && !confirmGenerate) {
      setConfirmGenerate(true);
      setNotice('再次点击「确认覆盖三渠道草稿」将覆盖当前草稿。');
      return;
    }
    const generated = generateDrafts(briefReview.data);
    update({ ...draft, drafts: generated });
    setNotice('已按固定模板整理三份渠道草稿，可逐条修改；未调用生成模型。');
  }

  async function archive() {
    setAttempted('content');
    setFormError('');
    setNotice('');
    if (!valid) {
      setFormError('内容通过检查后才能归档。');
      return;
    }
    const snapshot = createSnapshot(data);
    const next: ContentState = {
      ...data,
      revisions: [...data.revisions, snapshot].slice(-MAX_REVISIONS),
    };
    if (await persist(next)) {
      setDraft((previous) => ({ ...previous, revisions: next.revisions }));
      setReloaded(false);
      setNotice(`已归档第 ${snapshot.sequence} 版，并保存当前稿。`);
    } else {
      setFormError((current) => current || '归档未保存，当前编辑已保留。请按提示处理后重试。');
    }
  }

  function restore(snapshot: ContentSnapshot) {
    const drafts = {} as Record<ChannelId, ChannelDraft>;
    for (const id of CHANNEL_IDS) drafts[id] = { ...snapshot.drafts[id] };
    update({
      ...draft,
      brief: {
        ...draft.brief,
        campaign: snapshot.campaign,
        campaignName: snapshot.campaignName,
      },
      drafts,
      asset: {
        ...draft.asset,
        fileName: draft.asset.dataUrl ? draft.asset.fileName : snapshot.asset.fileName,
        altText: draft.asset.dataUrl ? draft.asset.altText : snapshot.asset.altText,
        description: snapshot.asset.description,
      },
    });
    setPendingRestore(null);
    setAttempted('none');
    setNotice(
      `已恢复第 ${snapshot.sequence} 版到编辑区，尚未保存。归档不含图片文件，当前图片和替代文本会保留。`,
    );
  }

  async function reloadVersion() {
    setFormError('');
    const latest = await state.reload();
    if (latest) setReloaded(true);
  }

  function adoptSaved() {
    if (!state.data) return;
    setDraft(state.data);
    setAttempted('none');
    setReloaded(false);
    setNotice('已采用服务器保存的内容。');
  }

  function fillSample() {
    const brief = reviewBrief(exampleBrief()).data;
    update({ ...emptyContent(), brief, drafts: generateDrafts(brief) });
    setAttempted('none');
    setNotice('已填入示例资料并整理草稿；可直接修改。');
  }

  function removeImage() {
    update({ ...draft, asset: { ...draft.asset, dataUrl: '', fileName: '' } });
    setUploadError('');
  }

  async function chooseImage(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = '';
    setUploadError('');
    setFormError('');
    setNotice('');
    if (!file) return;

    if (file.size > MAX_IMAGE_BYTES) {
      setUploadError(
        `图片 ${Math.ceil(file.size / 1024)} KB，超过 ${MAX_IMAGE_BYTES / 1024} KB 上限。请压缩后再选择。`,
      );
      return;
    }
    const declared = file.type ? mimeFormat(file.type) : null;
    if (file.type && !declared) {
      setUploadError('仅支持 PNG、JPEG 或 WebP 图片。');
      return;
    }

    setReadingImage(true);
    try {
      const bytes = new Uint8Array(await readFileBytes(file));
      const detected = imageFormat(bytes);
      if (!detected) {
        setUploadError('文件内容不是有效的 PNG、JPEG 或 WebP 图片。');
        return;
      }
      if (declared && declared !== detected) {
        setUploadError('文件类型与图片内容不一致，请重新导出后再选择。');
        return;
      }
      if (!isCompleteImage(bytes, detected)) {
        setUploadError('图片文件不完整或已损坏，请重新导出后再选择。');
        return;
      }
      const result = await readDataUrl(file);
      const comma = result.indexOf(',');
      if (comma < 0) throw new Error('invalid data url');
      const dataUrl = `data:image/${detected};base64,${result.slice(comma + 1)}`;
      if (!isSafeImageDataUrl(dataUrl)) {
        setUploadError('图片数据过大或格式不受支持，请压缩后再选择。');
        return;
      }
      setDraft((previous) => ({
        ...previous,
        asset: { ...previous.asset, fileName: safeFileName(file.name), dataUrl },
      }));
      setConfirmGenerate(false);
      setNotice('已选择本地图片；导出时会附上图片和替代文本。');
    } catch {
      setUploadError('无法读取这张图片，请换一张重试。');
    } finally {
      setReadingImage(false);
    }
  }

  return (
    <>
      <header className="content-toolbar">
        <div className="content-title">
          <span className="content-title-icon">
            <PenLine size={23} aria-hidden="true" />
          </span>
          <div>
            <h1>内容员工</h1>
            <p role="status">{statusText}</p>
          </div>
        </div>
        <div className="content-actions">
          <button type="button" onClick={exportDocument} disabled={busy || needsReload}>
            <Download size={15} aria-hidden="true" /> 导出 HTML
          </button>
          <button
            type="button"
            className="content-primary"
            onClick={() => void save()}
            disabled={busy || needsReload || currentSaved}
          >
            <Save size={15} aria-hidden="true" /> 保存
          </button>
        </div>
      </header>

      <div className="content-layout">
        <aside className="content-brief" aria-labelledby={fieldId('brief-heading')}>
          <div className="content-brief-head">
            <h2 id={fieldId('brief-heading')}>品牌与来源</h2>
            <p>活动类型、来源和授权确认会一起参与导出前检查。</p>
          </div>

          <div className="content-brief-fields">
            {briefTextFields.map((field) => {
              const value = draft.brief[field.key];
              const count = charCount(value);
              const key = field.key;
              const error = showBriefErrors ? errors[key] : undefined;
              const id = fieldId(key);
              const hintId = fieldId(`${key}-hint`);
              const errorId = fieldId(`${key}-error`);
              return (
                <div className="content-field" key={key}>
                  <div className="content-field-head">
                    <label htmlFor={id}>{field.label}</label>
                    <span className={'content-count' + (count > field.limit ? ' is-over' : '')}>
                      {count.toLocaleString('zh-CN')} / {field.limit.toLocaleString('zh-CN')}
                    </span>
                  </div>
                  {field.rows ? (
                    <textarea
                      id={id}
                      rows={field.rows}
                      value={value}
                      onChange={(event) => editBrief(key, event.currentTarget.value)}
                      aria-invalid={error ? true : undefined}
                      aria-describedby={error ? errorId : field.hint ? hintId : undefined}
                    />
                  ) : (
                    <input
                      id={id}
                      value={value}
                      onChange={(event) => editBrief(key, event.currentTarget.value)}
                      aria-invalid={error ? true : undefined}
                      aria-describedby={error ? errorId : field.hint ? hintId : undefined}
                    />
                  )}
                  {field.hint && (
                    <p className="content-hint" id={hintId}>
                      {field.hint}
                    </p>
                  )}
                  {error && (
                    <p className="content-field-error" id={errorId}>
                      {error}
                    </p>
                  )}
                </div>
              );
            })}

            <fieldset className="content-campaign" aria-describedby={fieldId('campaign-help')}>
              <legend>活动类型</legend>
              <div className="content-campaign-options">
                {(['product', 'announcement'] as const).map((type) => (
                  <label
                    key={type}
                    className="content-campaign-option"
                    data-selected={draft.brief.campaign === type || undefined}
                  >
                    <input
                      type="radio"
                      name={fieldId('campaign')}
                      value={type}
                      checked={draft.brief.campaign === type}
                      onChange={() => editBrief('campaign', type)}
                    />
                    <span>
                      <strong>{campaigns[type].label}</strong>
                      <small>{campaigns[type].hint}</small>
                    </span>
                  </label>
                ))}
              </div>
              <p className="content-hint" id={fieldId('campaign-help')}>
                产品推广侧重卖点与行动入口；公告通知侧重变更和活动安排。
              </p>
              {showBriefErrors && errors.campaign && (
                <p className="content-field-error">{errors.campaign}</p>
              )}
            </fieldset>

            <label className="content-confirm">
              <input
                type="checkbox"
                checked={draft.brief.confirmed}
                onChange={(event) => editBrief('confirmed', event.currentTarget.checked)}
                aria-invalid={showBriefErrors && errors.confirmed ? true : undefined}
                aria-describedby={
                  showBriefErrors && errors.confirmed ? fieldId('confirmed-error') : undefined
                }
              />
              <span>我确认以上品牌资料与图片属于本品牌或已获授权。</span>
            </label>
            {showBriefErrors && errors.confirmed && (
              <p className="content-field-error" id={fieldId('confirmed-error')}>
                {errors.confirmed}
              </p>
            )}
          </div>
        </aside>

        <div className="content-workspace">
          {state.error && (
            <div role="alert" className="content-alert">
              <p>{state.error.message}</p>
              {needsReload && (
                <button type="button" onClick={() => void reloadVersion()}>
                  <RotateCcw size={15} aria-hidden="true" /> 重新加载版本
                </button>
              )}
            </div>
          )}
          {formError && (
            <div role="alert" className="content-alert">
              <p>{formError}</p>
            </div>
          )}
          {summaryErrors.length > 0 && (
            <div role="alert" className="content-alert content-validation">
              <p>还有 {summaryErrors.length} 处需要处理：</p>
              <ul>
                {summaryErrors.map((message, index) => (
                  <li key={message + index}>{message}</li>
                ))}
              </ul>
            </div>
          )}
          {reloaded && (
            <div className="content-reloaded">
              <p role="status">已加载最新版本，当前编辑已保留。</p>
              <button type="button" onClick={adoptSaved}>
                采用已保存内容
              </button>
            </div>
          )}
          {notice && (
            <p role="status" className="content-notice">
              {notice}
            </p>
          )}

          <section className="content-desk" aria-labelledby={fieldId('desk-heading')}>
            <div className="content-desk-head">
              <div>
                <h2 id={fieldId('desk-heading')}>三渠道稿件</h2>
                <p>按左侧资料用固定模板整理，再逐条修改；三份稿件相互独立。</p>
              </div>
              <button
                type="button"
                className="content-generate"
                onClick={generate}
                disabled={busy || needsReload}
              >
                <PenLine size={15} aria-hidden="true" />
                {confirmGenerate ? '确认覆盖三渠道草稿' : '按资料整理三渠道草稿'}
              </button>
            </div>
            {confirmGenerate && (
              <p className="content-warn" role="status">
                再次点击会覆盖当前三份渠道草稿。修改左侧资料可取消这一步。
              </p>
            )}

            {!started && (
              <section className="content-empty" aria-labelledby={fieldId('empty-heading')}>
                <PenLine size={22} aria-hidden="true" />
                <div>
                  <h2 id={fieldId('empty-heading')}>还没有开始整理</h2>
                  <p>
                    先在左侧填写品牌、产品和来源，再整理三份渠道草稿。也可以先填入一份示例资料，所有字段都能继续修改。
                  </p>
                  <button type="button" onClick={fillSample}>
                    填入示例资料
                  </button>
                </div>
              </section>
            )}

            <div className="content-channels">
              {channels.map((channel, index) => (
                <article
                  className="content-channel"
                  data-channel={channel.id}
                  key={channel.id}
                  aria-labelledby={fieldId(`${channel.id}-heading`)}
                >
                  <header className="content-channel-head">
                    <span className="content-channel-index" aria-hidden="true">
                      {String(index + 1).padStart(2, '0')}
                    </span>
                    <div>
                      <h3 id={fieldId(`${channel.id}-heading`)}>{channel.name}</h3>
                      <p>{channel.constraint}</p>
                    </div>
                  </header>
                  <div className="content-channel-fields">
                    {channel.fields.map((field) => {
                      const value = draft.drafts[channel.id][field.key];
                      const count = charCount(value);
                      const key = `${channel.id}.${field.key}`;
                      const error = showContentErrors ? errors[key] : undefined;
                      const id = fieldId(key);
                      const hintId = fieldId(`${key}-hint`);
                      const errorId = fieldId(`${key}-error`);
                      const common = {
                        id,
                        value,
                        'aria-label': `${channel.name} ${field.label}`,
                        'aria-invalid': error ? (true as const) : undefined,
                        'aria-describedby': error ? errorId : field.hint ? hintId : undefined,
                        onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
                          editChannel(channel.id, field.key, event.currentTarget.value),
                      };
                      return (
                        <div
                          className={
                            'content-field' + (field.key === 'body' ? ' content-field-wide' : '')
                          }
                          key={field.key}
                        >
                          <div className="content-field-head">
                            <label htmlFor={id}>{field.label}</label>
                            <span
                              className={'content-count' + (count > field.limit ? ' is-over' : '')}
                            >
                              {count.toLocaleString('zh-CN')} /{' '}
                              {field.limit.toLocaleString('zh-CN')}
                            </span>
                          </div>
                          {field.rows > 1 ? (
                            <textarea {...common} rows={field.rows} />
                          ) : (
                            <input {...common} />
                          )}
                          {field.hint && (
                            <p className="content-hint" id={hintId}>
                              {field.hint}
                            </p>
                          )}
                          {error && (
                            <p className="content-field-error" id={errorId}>
                              {error}
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </article>
              ))}
            </div>
          </section>

          <section
            className="content-panel content-asset"
            aria-labelledby={fieldId('asset-heading')}
          >
            <div className="content-panel-head">
              <div>
                <h2 id={fieldId('asset-heading')}>配图方案</h2>
                <p>可选。选择本地图片并填写替代文本，或只写配图说明。</p>
              </div>
            </div>
            <div className="content-asset-body">
              <div className="content-image-preview">
                {draft.asset.dataUrl ? (
                  <>
                    <img
                      src={draft.asset.dataUrl}
                      alt={draft.asset.altText || '配图预览（尚未填写替代文本）'}
                    />
                    <p className="content-image-name">{draft.asset.fileName}</p>
                    <button type="button" onClick={removeImage}>
                      <Trash2 size={15} aria-hidden="true" /> 移除图片
                    </button>
                  </>
                ) : (
                  <p className="content-image-empty">未选择本地图片</p>
                )}
                <div className="content-file-row">
                  <input
                    id={fieldId('image-file')}
                    className="content-file-input"
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    disabled={busy || readingImage}
                    aria-invalid={uploadError ? true : undefined}
                    aria-describedby={fieldId('image-help')}
                    onChange={(event) => void chooseImage(event)}
                  />
                  <label htmlFor={fieldId('image-file')} className="content-file-button">
                    <ImagePlus size={15} aria-hidden="true" />
                    {readingImage ? '正在读取…' : '选择本地图片'}
                  </label>
                  <span id={fieldId('image-help')}>
                    PNG、JPEG 或 WebP，不超过 {MAX_IMAGE_BYTES / 1024} KB
                  </span>
                </div>
                {uploadError && (
                  <p role="alert" className="content-field-error">
                    {uploadError}
                  </p>
                )}
                {showContentErrors && errors['asset.fileName'] && (
                  <p className="content-field-error">{errors['asset.fileName']}</p>
                )}
                {showContentErrors && errors['asset.dataUrl'] && (
                  <p className="content-field-error">{errors['asset.dataUrl']}</p>
                )}
              </div>

              <div className="content-asset-fields">
                <div className="content-field">
                  <div className="content-field-head">
                    <label htmlFor={fieldId('asset-description')}>配图说明</label>
                    <span
                      className={
                        'content-count' +
                        (charCount(draft.asset.description) > MAX_ASSET_NOTE ? ' is-over' : '')
                      }
                    >
                      {charCount(draft.asset.description).toLocaleString('zh-CN')} /{' '}
                      {MAX_ASSET_NOTE}
                    </span>
                  </div>
                  <textarea
                    id={fieldId('asset-description')}
                    rows={4}
                    value={draft.asset.description}
                    onChange={(event) => editAsset('description', event.currentTarget.value)}
                    aria-invalid={
                      showContentErrors && errors['asset.description'] ? true : undefined
                    }
                    aria-describedby={
                      showContentErrors && errors['asset.description']
                        ? fieldId('asset-description-error')
                        : fieldId('asset-description-hint')
                    }
                  />
                  <p className="content-hint" id={fieldId('asset-description-hint')}>
                    说明建议画面、尺寸或素材来源；导出时附在稿件后。
                  </p>
                  {showContentErrors && errors['asset.description'] && (
                    <p className="content-field-error" id={fieldId('asset-description-error')}>
                      {errors['asset.description']}
                    </p>
                  )}
                </div>
                <div className="content-field">
                  <div className="content-field-head">
                    <label htmlFor={fieldId('asset-alt')}>替代文本</label>
                    <span
                      className={
                        'content-count' +
                        (charCount(draft.asset.altText) > MAX_ALT ? ' is-over' : '')
                      }
                    >
                      {charCount(draft.asset.altText).toLocaleString('zh-CN')} / {MAX_ALT}
                    </span>
                  </div>
                  <input
                    id={fieldId('asset-alt')}
                    value={draft.asset.altText}
                    onChange={(event) => editAsset('altText', event.currentTarget.value)}
                    aria-invalid={showContentErrors && errors['asset.altText'] ? true : undefined}
                    aria-describedby={
                      showContentErrors && errors['asset.altText']
                        ? fieldId('asset-alt-error')
                        : fieldId('asset-alt-hint')
                    }
                  />
                  <p className="content-hint" id={fieldId('asset-alt-hint')}>
                    选择图片后必填；说明图片传达的信息。
                  </p>
                  {showContentErrors && errors['asset.altText'] && (
                    <p className="content-field-error" id={fieldId('asset-alt-error')}>
                      {errors['asset.altText']}
                    </p>
                  )}
                </div>
              </div>
            </div>
          </section>

          <section
            className="content-panel content-archive"
            aria-labelledby={fieldId('archive-heading')}
          >
            <div className="content-panel-head">
              <div>
                <h2 id={fieldId('archive-heading')}>版本归档</h2>
                <p>最多保留 {MAX_REVISIONS} 版；保存文字稿和配图方案，不保存图片文件。</p>
              </div>
              <button type="button" onClick={() => void archive()} disabled={busy || needsReload}>
                <Archive size={15} aria-hidden="true" /> 归档当前稿
              </button>
            </div>
            {!draft.revisions.length ? (
              <p className="content-empty-line">还没有归档版本。内容通过检查后可归档当前稿。</p>
            ) : (
              <ol className="content-revisions">
                {[...draft.revisions].reverse().map((snapshot) => (
                  <li key={snapshot.id}>
                    <div className="content-revision-head">
                      <strong>第 {snapshot.sequence} 版</strong>
                      <span>{formatSnapshotTime(snapshot.savedAt)}</span>
                    </div>
                    <p>
                      {campaigns[snapshot.campaign].label} · {snapshot.campaignName}
                    </p>
                    <p className="content-revision-summary">{snapshotSummary(snapshot)}</p>
                    {pendingRestore === snapshot.id ? (
                      <div className="content-revision-confirm">
                        <p role="status">恢复将覆盖当前草稿；归档不含图片，当前配图预览会保留。</p>
                        <div>
                          <button type="button" onClick={() => restore(snapshot)}>
                            确认恢复
                          </button>
                          <button type="button" onClick={() => setPendingRestore(null)}>
                            取消
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button type="button" onClick={() => setPendingRestore(snapshot.id)}>
                        恢复此版
                      </button>
                    )}
                  </li>
                ))}
              </ol>
            )}
          </section>
        </div>
      </div>
    </>
  );
}
