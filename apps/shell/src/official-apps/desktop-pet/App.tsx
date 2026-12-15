import { Cat, ImagePlus, RotateCcw, Save } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { useOfficialAppState } from '../useOfficialAppState';
import { petAppId } from './manifest';
import {
  MAX_ASSET_BYTES,
  MAX_MESSAGE,
  MAX_NAME,
  MOTION_LABELS,
  PET_MOTIONS,
  decodePet,
  formatBytes,
  isPetAsset,
  reviewPet,
  validatePetForSave,
  type PetAsset,
  type PetState,
} from './pet';
import { PetOverlay } from './PetOverlay';
import { PetStage } from './PetStage';
import { preparePetImage } from './petImage';
import './desktop-pet.css';

type PetStore = ReturnType<typeof useOfficialAppState<PetState>>;

export default function App() {
  const state = useOfficialAppState(petAppId, decodePet);
  return (
    <div className="desktop-pet">
      {state.data && state.scopeKey !== null ? (
        <PetStudio key={state.scopeKey} initial={state.data} state={state} />
      ) : (
        <section className="desktop-pet-start">
          <span className="desktop-pet-mark" aria-hidden="true">
            <Cat size={28} />
          </span>
          <h1>桌宠模拟器</h1>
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
                ? '当前账号无法访问桌宠配置。'
                : '正在读取已保存的桌宠配置。'}
            </p>
          )}
        </section>
      )}
    </div>
  );
}

function PetStudio({ initial, state }: { initial: PetState; state: PetStore }) {
  const [draft, setDraft] = useState<PetState>(() => initial);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState('');
  const [importNote, setImportNote] = useState('');
  const [attempted, setAttempted] = useState(false);
  const [reloaded, setReloaded] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const toggleRef = useRef<HTMLInputElement>(null);
  const alive = useRef(true);
  const fileId = useId();
  const fileHintId = useId();
  const validationId = useId();

  const { pet, errors, valid } = reviewPet(draft);
  const stageAsset: PetAsset | null = draft.asset && isPetAsset(draft.asset) ? draft.asset : null;
  const dirty = !state.data || JSON.stringify(pet) !== JSON.stringify(state.data);
  const currentSaved = Boolean(state.data) && valid && !dirty;
  const busy = state.status === 'loading' || state.status === 'saving';
  const needsReload =
    state.status === 'conflict' || state.error?.phase === 'load' || state.error?.kind === 'decode';
  const showErrors = attempted && !valid;
  const name = pet.name.trim() || '桌宠';

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const statusText =
    state.status === 'saving'
      ? '正在保存…'
      : state.status === 'loading'
        ? '正在加载…'
        : importing
          ? '正在本地压缩图片…'
          : currentSaved
            ? '配置已保存'
            : !valid
              ? stageAsset
                ? '请完善配置'
                : '导入形象后即可保存'
              : '有未保存的修改';

  async function importFile(file: File | undefined) {
    if (!file || importing) return;
    setImportError('');
    setImportNote('');
    setImporting(true);
    try {
      const asset = await preparePetImage(file);
      if (!alive.current) return;
      setDraft((previous) => ({ ...previous, asset }));
      setImportNote(
        `已导入「${asset.source.name}」：输出 ${asset.width}×${asset.height}，${formatBytes(
          asset.bytes,
        )}，未超过 128 KiB。`,
      );
      setAttempted(false);
    } catch (error) {
      if (!alive.current) return;
      const message = error instanceof Error ? error.message : '无法处理这张图片，请重试。';
      setImportError(`${message} 原有形象保持不变。`);
    } finally {
      if (alive.current) setImporting(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  }

  function submit() {
    setAttempted(true);
    if (!valid) return;
    setReloaded(false);
    // Validate the exact persisted shape with the same decoder the hook uses.
    void state.save(validatePetForSave(pet));
  }

  function closeOverlay() {
    setDraft((previous) => ({ ...previous, overlay: false }));
    toggleRef.current?.focus();
  }

  async function reloadVersion() {
    setReloaded((await state.reload()) !== null);
  }

  function adoptSaved() {
    if (state.data) setDraft(state.data);
    setImportError('');
    setImportNote('');
    setAttempted(false);
    setReloaded(false);
  }

  return (
    <>
      <header className="desktop-pet-toolbar">
        <div className="desktop-pet-brand">
          <span className="desktop-pet-mark" aria-hidden="true">
            <Cat size={24} />
          </span>
          <div>
            <h1>桌宠模拟器</h1>
            <p role="status">{statusText}</p>
          </div>
        </div>
        <button
          type="button"
          className="desktop-pet-save"
          disabled={busy || importing || needsReload || !dirty}
          onClick={submit}
        >
          <Save size={15} aria-hidden="true" /> 保存配置
        </button>
      </header>

      <div className="desktop-pet-banners">
        {state.error && (
          <div className="desktop-pet-alert" role="alert">
            <p>
              {state.error.message}
              {state.error.phase === 'save' ? ' 当前编辑已保留，可再次保存。' : ''}
            </p>
            {needsReload ? (
              <button type="button" onClick={() => void reloadVersion()}>
                <RotateCcw size={15} aria-hidden="true" /> 重新加载版本
              </button>
            ) : state.error.phase === 'save' ? (
              <button type="button" onClick={submit} disabled={busy || importing}>
                再次保存
              </button>
            ) : null}
          </div>
        )}
        {reloaded && (
          <div className="desktop-pet-notice">
            <p role="status">已载入最新版本，当前编辑已保留。</p>
            <button type="button" onClick={adoptSaved}>
              采用已保存配置
            </button>
          </div>
        )}
        {showErrors && (
          <ul className="desktop-pet-alert desktop-pet-validation" role="alert" id={validationId}>
            {Object.entries(errors).map(([field, message]) => (
              <li key={field}>{message}</li>
            ))}
          </ul>
        )}
      </div>

      <div className="desktop-pet-layout">
        <section className="desktop-pet-studio" aria-label="宠物预览">
          <div className="desktop-pet-studio-head">
            <div>
              <h2>{name}</h2>
              <p>本地形象 · 不会发送到外部服务</p>
            </div>
            <div className="desktop-pet-view-switch" role="group" aria-label="预览方式">
              <button
                type="button"
                aria-pressed={draft.view === '2d'}
                onClick={() => setDraft((previous) => ({ ...previous, view: '2d' }))}
              >
                2D 平面
              </button>
              <button
                type="button"
                aria-pressed={draft.view === '3d'}
                onClick={() => setDraft((previous) => ({ ...previous, view: '3d' }))}
              >
                3D 立牌
              </button>
            </div>
          </div>

          {stageAsset ? (
            <PetStage pet={pet} asset={stageAsset} />
          ) : (
            <div className="desktop-pet-empty">
              <span className="desktop-pet-empty-mark" aria-hidden="true">
                <Cat size={44} />
              </span>
              <h2>给桌宠一张脸</h2>
              <p>
                导入 PNG、JPEG 或 WebP 图片。它会在本机压缩到 128 KiB 以内，不会发送到外部服务。
              </p>
              <button type="button" onClick={() => inputRef.current?.click()} disabled={importing}>
                <ImagePlus size={16} aria-hidden="true" />
                {importing ? '正在处理图片…' : '选择图片'}
              </button>
            </div>
          )}

          <p className="desktop-pet-studio-foot">
            点击形象看它回应你。保存后，配置与压缩形象会同步到你的七曜账号。
          </p>
        </section>

        <aside className="desktop-pet-panel" aria-label="桌宠设置">
          <section className="desktop-pet-card">
            <div className="desktop-pet-card-head">
              <h2>宠物形象</h2>
              <span>本地压缩</span>
            </div>
            <input
              ref={inputRef}
              id={fileId}
              className="desktop-pet-file"
              type="file"
              accept="image/png,image/jpeg,image/webp"
              aria-label="选择宠物图片"
              aria-describedby={fileHintId}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                void importFile(file);
              }}
            />
            <label className="desktop-pet-pick" htmlFor={fileId}>
              <ImagePlus size={16} aria-hidden="true" />
              {stageAsset ? '替换图片' : '选择宠物图片'}
            </label>
            <p className="desktop-pet-hint" id={fileHintId}>
              PNG、JPEG 或 WebP，原图不超过 8 MiB、宽高不超过 4096 像素。图片在本机压缩为静态
              WebP，原图不会被修改或上传。
            </p>
            {importing && <p role="status">正在本地压缩图片…</p>}
            {importNote && (
              <p className="desktop-pet-import-note" role="status">
                {importNote}
              </p>
            )}
            {importError && (
              <p className="desktop-pet-import-error" role="alert">
                {importError}
              </p>
            )}
            {stageAsset && (
              <div className="desktop-pet-asset">
                <dl>
                  <div>
                    <dt>原图</dt>
                    <dd title={stageAsset.source.name}>{stageAsset.source.name}</dd>
                  </div>
                  <div>
                    <dt>输出</dt>
                    <dd>
                      {stageAsset.width}×{stageAsset.height} WebP · {formatBytes(stageAsset.bytes)}
                    </dd>
                  </div>
                  <div>
                    <dt>原图信息</dt>
                    <dd>
                      {stageAsset.source.type.replace('image/', '').toUpperCase()} ·{' '}
                      {formatBytes(stageAsset.source.size)}
                    </dd>
                  </div>
                </dl>
                <div className="desktop-pet-quota">
                  <div>
                    <span>压缩体积</span>
                    <span>
                      {formatBytes(stageAsset.bytes)} / {formatBytes(MAX_ASSET_BYTES)}
                    </span>
                  </div>
                  <progress
                    max={MAX_ASSET_BYTES}
                    value={stageAsset.bytes}
                    aria-label="压缩后体积占 128 KiB 上限的比例"
                  />
                </div>
              </div>
            )}
          </section>

          <section className="desktop-pet-card">
            <h2>宠物设定</h2>
            <label className="desktop-pet-field">
              <span>宠物名字</span>
              <input
                value={draft.name}
                maxLength={MAX_NAME}
                aria-invalid={showErrors && errors.name ? true : undefined}
                aria-describedby={showErrors && errors.name ? validationId : undefined}
                onChange={(event) => {
                  const value = event.currentTarget.value;
                  setDraft((previous) => ({ ...previous, name: value }));
                }}
              />
            </label>
            <label className="desktop-pet-field">
              <span>想说的话</span>
              <textarea
                rows={2}
                value={draft.message}
                maxLength={MAX_MESSAGE}
                aria-invalid={showErrors && errors.message ? true : undefined}
                aria-describedby={showErrors && errors.message ? validationId : undefined}
                onChange={(event) => {
                  const value = event.currentTarget.value;
                  setDraft((previous) => ({ ...previous, message: value }));
                }}
              />
            </label>
            <div className="desktop-pet-field-row">
              <label className="desktop-pet-field">
                <span>动作</span>
                <select
                  value={draft.motion}
                  onChange={(event) => {
                    const motion = event.currentTarget.value as PetState['motion'];
                    setDraft((previous) => ({ ...previous, motion }));
                  }}
                >
                  {PET_MOTIONS.map((motion) => (
                    <option key={motion} value={motion}>
                      {MOTION_LABELS[motion]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="desktop-pet-field">
                <span>大小 {draft.scale}%</span>
                <input
                  type="range"
                  min={70}
                  max={130}
                  step={5}
                  value={draft.scale}
                  aria-valuetext={`${draft.scale}%`}
                  onChange={(event) => {
                    const scale = Number(event.currentTarget.value);
                    setDraft((previous) => ({ ...previous, scale }));
                  }}
                />
              </label>
            </div>
          </section>

          <section className="desktop-pet-card">
            <div className="desktop-pet-card-head">
              <h2>桌面悬浮</h2>
              <span>{draft.overlay ? '已开启' : '已关闭'}</span>
            </div>
            <label className="desktop-pet-switch">
              <input
                ref={toggleRef}
                type="checkbox"
                checked={draft.overlay}
                disabled={!stageAsset}
                onChange={(event) => {
                  const overlay = event.currentTarget.checked;
                  setDraft((previous) => ({ ...previous, overlay }));
                }}
              />
              <span className="desktop-pet-switch-track" aria-hidden="true" />
              <span className="desktop-pet-switch-text">
                <strong>显示悬浮桌宠</strong>
                <small>
                  {stageAsset ? '可在悬浮层拖动位置并点击互动。' : '导入形象后可以开启。'}
                </small>
              </span>
            </label>
            <p className="desktop-pet-hint">
              开关会随配置保存。关闭应用窗口、退出登录或卸载应用时，悬浮会自动移除。
            </p>
          </section>
        </aside>
      </div>

      {draft.overlay && stageAsset && (
        <PetOverlay
          pet={pet}
          asset={stageAsset}
          onClose={closeOverlay}
          onPosition={(x, y) => setDraft((previous) => ({ ...previous, restX: x, restY: y }))}
        />
      )}
    </>
  );
}
