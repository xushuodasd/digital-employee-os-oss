import { AlertTriangle, Download, Palette, RotateCcw, Save, Sparkles, Trash2 } from 'lucide-react';
import { useMemo, useRef, useState, type ChangeEvent, type CSSProperties } from 'react';
import { saveBlobDownload } from '../../shell/documentPreview';
import { useOfficialAppState } from '../useOfficialAppState';
import { posterAppId } from './manifest';
import { loadPhoto, photoFileProblem } from './photo';
import {
  briefLimits,
  composeCopy,
  composeIssue,
  contrastRatio,
  copyLimits,
  decodePoster,
  getTemplate,
  MIN_READABLE_CONTRAST,
  palettes,
  posterFileName,
  preparePosterForSave,
  templateSample,
  templates,
  toneOptions,
  withPalette,
  type CopyKey,
  type PalettePreset,
  type PalettePresetId,
  type Poster,
  type PosterBrief,
  type TemplateId,
  type Tone,
} from './poster';
import { rasterizePoster } from './posterRaster';
import { posterSvg } from './posterSvg';
import './poster.css';

type PosterState = ReturnType<typeof useOfficialAppState<Poster>>;

const copyKeys: readonly CopyKey[] = ['headline', 'subhead', 'detail', 'footer'];
const colorFields = [
  { key: 'background', label: '背景' },
  { key: 'ink', label: '文字' },
  { key: 'accent', label: '强调' },
] as const;

function swatchStyle(palette: PalettePreset): CSSProperties {
  return {
    '--swatch-bg': palette.background,
    '--swatch-ink': palette.ink,
    '--swatch-accent': palette.accent,
  } as CSSProperties;
}

export default function App() {
  const state = useOfficialAppState(posterAppId, decodePoster);
  return (
    <div className="poster-app">
      {state.data && state.scopeKey !== null ? (
        <PosterEditor key={state.scopeKey} initial={state.data} state={state} />
      ) : (
        <PosterStart state={state} />
      )}
    </div>
  );
}

function PosterStart({ state }: { state: PosterState }) {
  return (
    <section className="poster-start">
      <Palette size={30} aria-hidden="true" />
      <h1>AI 海报设计</h1>
      {state.error ? (
        <>
          <p role="alert">{state.error.message}</p>
          <button type="button" onClick={() => void state.reload()}>
            <RotateCcw size={15} aria-hidden="true" /> 重新加载
          </button>
        </>
      ) : (
        <p role="status">
          {state.status === 'unavailable'
            ? '当前账号无法访问海报工作台。'
            : '正在读取已保存的海报…'}
        </p>
      )}
    </section>
  );
}

function PosterEditor({ initial, state }: { initial: Poster; state: PosterState }) {
  const [draft, setDraft] = useState<Poster>(initial);
  const [saveError, setSaveError] = useState('');
  const [photoError, setPhotoError] = useState('');
  const [composeError, setComposeError] = useState('');
  const [composed, setComposed] = useState('');
  const [exportError, setExportError] = useState('');
  const [photoBusy, setPhotoBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [reloaded, setReloaded] = useState(false);
  const photoTicket = useRef(0);

  const template = getTemplate(draft.template);
  const preview = useMemo(() => posterSvg(draft, { placeholders: true }), [draft]);
  const previewSrc = useMemo(
    () => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(preview.markup)}`,
    [preview.markup],
  );
  const dirty = JSON.stringify(draft) !== JSON.stringify(state.data);
  const saved = (state.revision ?? 0) > 0 && !dirty;
  const busy = state.status === 'loading' || state.status === 'saving';
  const needsReload =
    state.status === 'conflict' || state.error?.phase === 'load' || state.error?.kind === 'decode';
  const lowContrast = contrastRatio(draft.background, draft.ink) < MIN_READABLE_CONTRAST;
  const copyEmpty = copyKeys.every((key) => !draft[key].trim());

  const statusText = photoBusy
    ? '正在读取并压缩图片…'
    : state.status === 'saving'
      ? '正在保存…'
      : state.status === 'loading'
        ? '正在加载…'
        : state.status === 'conflict'
          ? '保存冲突，请先重新加载'
          : state.error
            ? state.error.phase === 'save'
              ? '保存失败，编辑仍保留'
              : '读取失败'
            : saved
              ? '设置已保存'
              : state.revision
                ? '有未保存的修改'
                : '新海报 · 尚未保存';

  function update(next: (current: Poster) => Poster) {
    setDraft(next);
    setSaveError('');
    setExportError('');
    setComposeError('');
    setComposed('');
  }

  function setCopy(key: CopyKey, value: string) {
    update((current) => {
      const next: Poster = { ...current };
      next[key] = value;
      return next;
    });
  }

  function setBrief<K extends keyof PosterBrief>(key: K, value: PosterBrief[K]) {
    update((current) => {
      const next: Poster = { ...current, brief: { ...current.brief } };
      next.brief[key] = value;
      return next;
    });
  }

  function setColor(key: (typeof colorFields)[number]['key'], value: string) {
    update((current) => {
      const next: Poster = { ...current };
      next[key] = value;
      next.palette = 'custom';
      return next;
    });
  }

  function chooseTemplate(id: TemplateId) {
    update((current) => ({ ...current, template: id }));
  }

  function choosePalette(id: PalettePresetId) {
    update((current) => withPalette(current, id));
  }

  function generate() {
    const issue = composeIssue(draft.brief);
    if (issue) {
      setComposeError(issue);
      return;
    }
    const copy = composeCopy(draft.template, draft.brief);
    update((current) => ({ ...current, ...copy }));
    setComposeError('');
    setComposed('已按当前模板生成文案，可继续修改。');
  }

  function fillSample() {
    const copy = templateSample(draft.template);
    update((current) => ({
      ...current,
      ...copy,
      brief: { ...current.brief, topic: current.brief.topic || copy.headline },
    }));
    setComposeError('');
    setComposed('已填入模板示例文案，可直接修改。');
  }

  async function choosePhoto(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;

    const problem = photoFileProblem(file);
    if (problem) {
      setPhotoError(problem);
      return;
    }

    const ticket = ++photoTicket.current;
    setPhotoError('');
    setPhotoBusy(true);
    try {
      const photo = await loadPhoto(file);
      if (photoTicket.current !== ticket) return;
      setDraft((current) => ({ ...current, photo }));
      setComposed('');
      setSaveError('');
      setExportError('');
    } catch (error) {
      if (photoTicket.current === ticket) {
        setPhotoError(error instanceof Error ? error.message : '无法读取这张图片，请换一张重试。');
      }
    } finally {
      if (photoTicket.current === ticket) setPhotoBusy(false);
    }
  }

  function removePhoto() {
    photoTicket.current += 1;
    setPhotoBusy(false);
    setPhotoError('');
    update((current) => ({ ...current, photo: null }));
  }

  function save() {
    const prepared = preparePosterForSave(draft);
    if (!prepared.ok) {
      setSaveError(prepared.error);
      return;
    }
    setSaveError('');
    setReloaded(false);
    void state.save(prepared.poster);
  }

  async function exportPng() {
    setExportError('');
    if (!draft.headline.trim()) {
      setExportError('请先填写主标题，再导出 PNG。');
      return;
    }
    if (photoBusy) {
      setExportError('图片仍在校验，请稍候再导出。');
      return;
    }
    const prepared = preparePosterForSave(draft);
    if (!prepared.ok) {
      setExportError(prepared.error);
      return;
    }

    setExporting(true);
    try {
      const { markup, width, height } = posterSvg(prepared.poster);
      const blob = await rasterizePoster(markup, width, height);
      saveBlobDownload(blob, posterFileName(prepared.poster));
    } catch {
      setExportError('无法生成 PNG，请重试；若反复失败，可先移除照片再导出。');
    } finally {
      setExporting(false);
    }
  }

  async function reloadVersion() {
    setSaveError('');
    setReloaded((await state.reload()) !== null);
  }

  function adoptSaved() {
    if (state.data) setDraft(state.data);
    setReloaded(false);
    setSaveError('');
    setPhotoError('');
    setExportError('');
    setComposeError('');
    setComposed('');
  }

  return (
    <>
      <header className="poster-toolbar">
        <div className="poster-heading">
          <Palette size={25} aria-hidden="true" />
          <div>
            <h1>AI 海报设计</h1>
            <p role="status">{statusText}</p>
          </div>
        </div>
        <div className="poster-actions">
          <button
            type="button"
            className="poster-save"
            disabled={busy || needsReload || photoBusy || !dirty}
            onClick={save}
          >
            <Save size={15} aria-hidden="true" /> 保存设置
          </button>
          <button
            type="button"
            className="poster-export"
            disabled={exporting || photoBusy}
            onClick={() => void exportPng()}
          >
            <Download size={15} aria-hidden="true" />
            {exporting ? '正在导出…' : '导出 PNG'}
          </button>
        </div>
        {exportError && (
          <p role="alert" className="poster-export-error">
            {exportError}
          </p>
        )}
      </header>

      <div className="poster-workspace">
        <aside className="poster-panel" aria-label="海报设置">
          {state.error && (
            <div role="alert" className="poster-alert">
              <p>{state.error.message}</p>
              {needsReload && (
                <button type="button" onClick={() => void reloadVersion()}>
                  <RotateCcw size={15} aria-hidden="true" /> 重新加载版本
                </button>
              )}
            </div>
          )}
          {reloaded && (
            <div className="poster-reloaded">
              <p role="status">已加载最新版本，当前编辑已保留。</p>
              <button type="button" onClick={adoptSaved}>
                采用已保存的海报
              </button>
            </div>
          )}
          {saveError && (
            <p role="alert" className="poster-alert">
              {saveError}
            </p>
          )}

          <section className="poster-section">
            <h2>
              <span className="poster-step">01</span> 模板
            </h2>
            <div className="poster-templates">
              {templates.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className="poster-template"
                  aria-pressed={draft.template === item.id}
                  onClick={() => chooseTemplate(item.id)}
                >
                  <span className="poster-thumb" data-template={item.id} aria-hidden="true" />
                  <span className="poster-template-copy">
                    <strong>{item.name}</strong>
                    <small>{item.summary}</small>
                  </span>
                </button>
              ))}
            </div>
          </section>

          <section className="poster-section">
            <h2>
              <span className="poster-step">02</span> 文案
            </h2>
            <div className="poster-brief">
              <label className="poster-field poster-span">
                <span>海报主题</span>
                <input
                  value={draft.brief.topic}
                  maxLength={briefLimits.topic}
                  placeholder="例如：秋日开放日"
                  onChange={(event) => setBrief('topic', event.currentTarget.value)}
                />
              </label>
              <label className="poster-field">
                <span>受众</span>
                <input
                  value={draft.brief.audience}
                  maxLength={briefLimits.audience}
                  placeholder="例如：合作伙伴"
                  onChange={(event) => setBrief('audience', event.currentTarget.value)}
                />
              </label>
              <label className="poster-field">
                <span>语气</span>
                <select
                  value={draft.brief.tone}
                  onChange={(event) => setBrief('tone', event.currentTarget.value as Tone)}
                >
                  {toneOptions.map((tone) => (
                    <option key={tone.id} value={tone.id}>
                      {tone.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="poster-field poster-span">
                <span>关键词</span>
                <input
                  value={draft.brief.keywords}
                  maxLength={briefLimits.keywords}
                  placeholder="用顿号或逗号分隔，最多取前 3 个"
                  onChange={(event) => setBrief('keywords', event.currentTarget.value)}
                />
              </label>
            </div>
            <div className="poster-inline-actions">
              <button type="button" className="poster-generate" onClick={generate}>
                <Sparkles size={15} aria-hidden="true" /> 生成文案
              </button>
              <button type="button" className="poster-link" onClick={fillSample}>
                填入示例文案
              </button>
            </div>
            <p className="poster-hint">本地模拟生成，不调用外部模型；生成后可继续修改。</p>
            {composeError && (
              <p role="alert" className="poster-inline-error">
                {composeError}
              </p>
            )}
            {composed && (
              <p role="status" className="poster-hint">
                {composed}
              </p>
            )}

            <div className="poster-copy">
              {copyKeys.map((key) => (
                <label key={key} className="poster-field">
                  <span className="poster-label">
                    {template.labels[key]}
                    <small aria-hidden="true">
                      {draft[key].length}/{copyLimits[key]}
                    </small>
                  </span>
                  {key === 'detail' ? (
                    <textarea
                      aria-label={template.labels[key]}
                      value={draft[key]}
                      rows={3}
                      maxLength={copyLimits[key]}
                      onChange={(event) => setCopy(key, event.currentTarget.value)}
                    />
                  ) : (
                    <input
                      aria-label={template.labels[key]}
                      value={draft[key]}
                      maxLength={copyLimits[key]}
                      onChange={(event) => setCopy(key, event.currentTarget.value)}
                    />
                  )}
                </label>
              ))}
            </div>
          </section>

          <section className="poster-section">
            <h2>
              <span className="poster-step">03</span> 配色
            </h2>
            <div className="poster-palettes">
              {palettes.map((palette) => (
                <button
                  key={palette.id}
                  type="button"
                  className="poster-palette"
                  aria-pressed={draft.palette === palette.id}
                  style={swatchStyle(palette)}
                  onClick={() => choosePalette(palette.id)}
                >
                  <span className="poster-swatch" aria-hidden="true" />
                  <span>{palette.name}</span>
                </button>
              ))}
            </div>
            <div className="poster-colors">
              {colorFields.map((field) => (
                <label key={field.key} className="poster-color">
                  <span>{field.label}</span>
                  <input
                    type="color"
                    value={draft[field.key]}
                    onChange={(event) => setColor(field.key, event.currentTarget.value)}
                  />
                </label>
              ))}
            </div>
            {lowContrast && (
              <p role="status" className="poster-warning">
                <AlertTriangle size={16} aria-hidden="true" />
                文字与背景对比度较低，导出后可能不易阅读。
              </p>
            )}
          </section>

          <section className="poster-section">
            <h2>
              <span className="poster-step">04</span> 图片
            </h2>
            {draft.photo ? (
              <div className="poster-photo">
                <img src={draft.photo.dataUrl} alt="当前海报照片" />
                <div>
                  <strong>{draft.photo.name || '本地图片'}</strong>
                  <p className="poster-hint">
                    {draft.photo.width} × {draft.photo.height} px · 已压缩保存
                  </p>
                  <button type="button" className="poster-link" onClick={removePhoto}>
                    <Trash2 size={14} aria-hidden="true" /> 移除照片
                  </button>
                </div>
              </div>
            ) : (
              <p className="poster-hint">
                尚未添加图片。上传后可作为模板主图，也可以不配图直接导出。
              </p>
            )}
            <label className="poster-field poster-upload">
              <span>添加照片</span>
              <input
                type="file"
                accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp"
                disabled={photoBusy}
                onChange={(event) => void choosePhoto(event)}
              />
            </label>
            {photoBusy && (
              <p role="status" className="poster-hint">
                正在读取并压缩图片…
              </p>
            )}
            {photoError && (
              <p role="alert" className="poster-inline-error">
                {photoError}
              </p>
            )}
            <p className="poster-hint">
              支持 PNG、JPEG、WebP，单张不超过 12
              MB；图片会压缩后随海报保存到当前账号，不会发送到外部服务。
            </p>
          </section>
        </aside>

        <section className="poster-preview-area" aria-label="海报预览区">
          <div className="poster-stage">
            <div className="poster-frame" data-template={draft.template}>
              <img
                className="poster-art"
                src={previewSrc}
                width={preview.width}
                height={preview.height}
                alt="海报预览"
              />
            </div>
          </div>
          <div className="poster-meta">
            <span>{template.name}</span>
            <span>
              {preview.width} × {preview.height} px
            </span>
          </div>
          <p className="poster-preview-note">
            {copyEmpty
              ? '还没有文案：填写左侧内容、生成模拟文案，或载入示例。'
              : '未填写的浅色文字为占位提示，不会出现在导出的 PNG 中。'}
          </p>
        </section>
      </div>
    </>
  );
}
