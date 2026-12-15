import {
  ChevronDown,
  ChevronUp,
  Clapperboard,
  Download,
  Film,
  Plus,
  RotateCcw,
  Save,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { saveBlobDownload } from '../../shell/documentPreview';
import { useOfficialAppState } from '../useOfficialAppState';
import GenerationPanel from './GenerationPanel';
import {
  MAX_CLIP_SECONDS,
  MAX_HEADING,
  MAX_NARRATION,
  MAX_SCENES,
  MAX_SUBTITLE,
  MAX_TITLE,
  MIN_CLIP_SECONDS,
  PLACEHOLDER_SECONDS,
  createScene,
  decodeProject,
  formatDuration,
  formatSeconds,
  narrationSummary,
  narrationTiming,
  projectDuration,
  sceneDuration,
  validateProject,
  type Project,
  type Scene,
} from './project';
import { exportLocalVideo, importVideoFile, releaseClip, type ImportedClip } from './media';
import { videoGenerationAppId } from './manifest';
import './video-generation.css';

type VideoState = ReturnType<typeof useOfficialAppState<Project>>;
type NoticeTone = 'ok' | 'error' | 'info';
type Notice = { tone: NoticeTone; message: string } | null;

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function roundTenths(value: number) {
  return Math.round(value * 10) / 10;
}

export default function App() {
  const state = useOfficialAppState(videoGenerationAppId, decodeProject);
  return (
    <div className="vg-app">
      {state.data && state.scopeKey !== null ? (
        <ProjectEditor key={state.scopeKey} initial={state.data} state={state} />
      ) : (
        <div className="vg-start">
          <Clapperboard size={30} aria-hidden="true" />
          <h1>AI 视频生成</h1>
          {state.error ? (
            <>
              <p role="alert">{state.error.message}</p>
              <button type="button" onClick={() => void state.reload()}>
                <RotateCcw size={15} aria-hidden="true" /> 重新加载
              </button>
            </>
          ) : (
            <p role="status">
              {state.status === 'unavailable' ? '当前账号无法访问短片项目。' : '正在加载短片项目…'}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function ProjectEditor({ initial, state }: { initial: Project; state: VideoState }) {
  const [project, setProject] = useState<Project>(initial);
  const [tab, setTab] = useState<'edit' | 'generate'>('edit');
  const [selectedId, setSelectedId] = useState(initial.scenes[0]?.id ?? '');
  const [clips, setClips] = useState<Record<string, ImportedClip | undefined>>({});
  const [notice, setNotice] = useState<Notice>(null);
  const [savedNotice, setSavedNotice] = useState('');
  const [importing, setImporting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState(0);
  const [reloaded, setReloaded] = useState(false);
  const titleId = useId();
  const fileInput = useRef<HTMLInputElement>(null);
  const pendingScene = useRef<string | null>(null);
  const clipsRef = useRef<Record<string, ImportedClip | undefined>>({});
  const projectRef = useRef<Project>(initial);
  const exportController = useRef<AbortController | null>(null);

  useEffect(() => {
    clipsRef.current = clips;
  }, [clips]);

  useEffect(
    () => () => {
      Object.values(clipsRef.current).forEach((clip) => releaseClip(clip));
      exportController.current?.abort();
    },
    [],
  );

  const totalSeconds = projectDuration(project);
  const busy = state.status === 'loading' || state.status === 'saving' || importing || exporting;
  const needsReload =
    state.status === 'conflict' || state.error?.phase === 'load' || state.error?.kind === 'decode';
  const currentSaved = !!state.revision && JSON.stringify(project) === JSON.stringify(state.data);
  const selected =
    project.scenes.find((scene) => scene.id === selectedId) ?? project.scenes[0] ?? null;

  function updateProject(next: Project) {
    projectRef.current = next;
    setProject(next);
    setSavedNotice('');
  }

  function updateScene(id: string, patch: Partial<Scene>) {
    updateProject({
      ...project,
      scenes: project.scenes.map((scene) => (scene.id === id ? { ...scene, ...patch } : scene)),
    });
  }

  async function persist(next: Project): Promise<boolean> {
    let validated: Project;
    try {
      validated = validateProject(next);
    } catch (error) {
      setNotice({ tone: 'error', message: errorText(error, '项目数据未通过校验，未保存。') });
      return false;
    }
    const saved = await state.save(validated);
    if (saved) {
      setSavedNotice('项目已保存');
      setNotice(null);
    }
    return saved;
  }

  async function saveProject() {
    if (await persist(project)) {
      setNotice({ tone: 'ok', message: '项目已保存。' });
    }
  }

  function addScene() {
    if (project.scenes.length >= MAX_SCENES) return;
    const scene = createScene();
    updateProject({ ...project, scenes: [...project.scenes, scene] });
    setSelectedId(scene.id);
    setTab('edit');
  }

  function deleteScene(scene: Scene) {
    const index = project.scenes.findIndex((entry) => entry.id === scene.id);
    const removed = clipsRef.current[scene.id];
    if (removed) {
      releaseClip(removed);
      const nextClips = { ...clipsRef.current };
      delete nextClips[scene.id];
      clipsRef.current = nextClips;
      setClips(nextClips);
    }
    const scenes = project.scenes.filter((entry) => entry.id !== scene.id);
    updateProject({ ...project, scenes });
    const fallback = scenes[Math.min(index, scenes.length - 1)];
    setSelectedId(fallback?.id ?? '');
  }

  function moveScene(scene: Scene, delta: number) {
    const index = project.scenes.findIndex((entry) => entry.id === scene.id);
    const target = index + delta;
    if (target < 0 || target >= project.scenes.length) return;
    const scenes = [...project.scenes];
    const [moved] = scenes.splice(index, 1);
    if (!moved) return;
    scenes.splice(target, 0, moved);
    updateProject({ ...project, scenes });
  }

  function requestImport(sceneId?: string) {
    if (importing) return;
    pendingScene.current = sceneId ?? null;
    fileInput.current?.click();
  }

  async function handleImport(file: File | undefined) {
    if (!file) return;
    const targetId = pendingScene.current;
    pendingScene.current = null;
    if (!targetId && projectRef.current.scenes.length >= MAX_SCENES) {
      setNotice({ tone: 'error', message: `最多 ${MAX_SCENES} 个分镜，请先删除一个再加入素材。` });
      return;
    }
    setImporting(true);
    setNotice(null);
    try {
      const clip = await importVideoFile(file);
      const latest = projectRef.current;
      const existing = targetId
        ? (latest.scenes.find((scene) => scene.id === targetId) ?? null)
        : null;
      if (!existing && latest.scenes.length >= MAX_SCENES) {
        URL.revokeObjectURL(clip.url);
        setNotice({
          tone: 'error',
          message: `最多 ${MAX_SCENES} 个分镜，请先删除一个再加入素材。`,
        });
        return;
      }
      let nextProject: Project;
      let sceneId: string;
      if (existing) {
        sceneId = existing.id;
        nextProject = {
          ...latest,
          scenes: latest.scenes.map((scene) =>
            scene.id === existing.id
              ? {
                  ...scene,
                  heading: scene.heading || file.name.replace(/\.[^.]+$/, '').slice(0, MAX_HEADING),
                  clip: {
                    name: file.name.slice(0, 180),
                    mimeType: clip.mimeType,
                    durationSeconds: clip.durationSeconds,
                  },
                  trimStartSeconds: 0,
                  trimEndSeconds: roundTenths(clip.durationSeconds),
                }
              : scene,
          ),
        };
      } else {
        const scene: Scene = {
          ...createScene(),
          heading: file.name.replace(/\.[^.]+$/, '').slice(0, MAX_HEADING),
          clip: {
            name: file.name.slice(0, 180),
            mimeType: clip.mimeType,
            durationSeconds: clip.durationSeconds,
          },
          trimEndSeconds: roundTenths(clip.durationSeconds),
        };
        sceneId = scene.id;
        nextProject = { ...latest, scenes: [...latest.scenes, scene] };
      }
      const previous = clipsRef.current[sceneId];
      if (previous) releaseClip(previous);
      const nextClips = { ...clipsRef.current, [sceneId]: clip };
      clipsRef.current = nextClips;
      setClips(nextClips);
      updateProject(nextProject);
      setSelectedId(sceneId);
      setTab('edit');
      setNotice({
        tone: 'ok',
        message: `已导入「${file.name}」，时长 ${formatDuration(clip.durationSeconds)}。`,
      });
    } catch (error) {
      setNotice({ tone: 'error', message: errorText(error, '导入视频失败，请重试。') });
    } finally {
      setImporting(false);
    }
  }

  function setTrim(scene: Scene, edge: 'start' | 'end', raw: string) {
    const value = Number(raw);
    if (!Number.isFinite(value)) return;
    const limit = scene.clip ? Math.min(scene.clip.durationSeconds, MAX_CLIP_SECONDS) : 10;
    if (edge === 'start') {
      const start = Math.min(Math.max(0, value), scene.trimEndSeconds - MIN_CLIP_SECONDS);
      updateScene(scene.id, { trimStartSeconds: roundTenths(Math.max(0, start)) });
      return;
    }
    const end = Math.max(Math.min(limit, value), scene.trimStartSeconds + MIN_CLIP_SECONDS);
    updateScene(scene.id, { trimEndSeconds: roundTenths(end) });
  }

  function exportProblem(): string | null {
    if (!project.scenes.length) return '请先添加至少一个分镜。';
    const missing = project.scenes.findIndex((scene) => scene.clip && !clips[scene.id]);
    if (missing >= 0) {
      return `第 ${missing + 1} 个分镜的素材需要重新导入后才能导出。`;
    }
    return null;
  }

  async function exportStoryboard() {
    const problem = exportProblem();
    if (problem) {
      setNotice({ tone: 'error', message: problem });
      return;
    }
    const controller = new AbortController();
    exportController.current = controller;
    setExporting(true);
    setExportProgress(0);
    setNotice({ tone: 'info', message: '正在本地合成短片，请保持窗口可见…' });
    try {
      const { blob, fileName } = await exportLocalVideo(
        project,
        clipsRef.current,
        setExportProgress,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      saveBlobDownload(blob, fileName);
      setNotice({
        tone: 'ok',
        message: `已导出 ${fileName}（${blob.type.includes('mp4') ? 'MP4' : 'WebM'}），可直接播放。`,
      });
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        setNotice({ tone: 'info', message: '已取消本地合成。' });
      } else {
        setNotice({ tone: 'error', message: errorText(error, '本地合成失败，请重试。') });
      }
    } finally {
      setExporting(false);
      exportController.current = null;
    }
  }

  async function reloadVersion() {
    const data = await state.reload();
    setReloaded(data !== null);
  }

  function adoptSaved() {
    if (!state.data) return;
    const saved = state.data;
    const kept: Record<string, ImportedClip | undefined> = {};
    for (const scene of saved.scenes) {
      const clip = clipsRef.current[scene.id];
      if (clip && scene.clip && clip.file.name === scene.clip.name) {
        kept[scene.id] = clip;
      }
    }
    for (const [id, clip] of Object.entries(clipsRef.current)) {
      if (!kept[id]) releaseClip(clip);
    }
    clipsRef.current = kept;
    setClips(kept);
    setProject(saved);
    setSelectedId(saved.scenes[0]?.id ?? '');
    setReloaded(false);
    setSavedNotice('已采用服务端版本');
    setNotice({ tone: 'ok', message: '已采用服务端最新版本。' });
  }

  const timing = selected ? narrationTiming(selected) : null;
  const selectedIndex = selected
    ? project.scenes.findIndex((scene) => scene.id === selected.id)
    : -1;
  const selectedClip = selected ? clips[selected.id] : undefined;

  return (
    <>
      <header className="vg-topbar">
        <div className="vg-brand">
          <span className="vg-brand-mark" aria-hidden="true">
            <Clapperboard size={21} />
          </span>
          <div>
            <h1>AI 视频生成</h1>
            <p>短片工作台</p>
          </div>
        </div>
        <p className="vg-save-state" role="status">
          {state.status === 'saving'
            ? '正在保存…'
            : state.status === 'loading'
              ? '正在加载…'
              : savedNotice || (currentSaved ? '项目已保存' : '有未保存的修改')}
        </p>
        <div className="vg-topbar-actions">
          {exporting && (
            <button
              type="button"
              className="vg-ghost"
              onClick={() => exportController.current?.abort()}
            >
              <X size={15} aria-hidden="true" /> 取消合成
            </button>
          )}
          <button
            type="button"
            onClick={() => void saveProject()}
            disabled={busy || needsReload || currentSaved}
          >
            <Save size={15} aria-hidden="true" /> 保存项目
          </button>
          <button
            type="button"
            className="vg-primary"
            onClick={() => void exportStoryboard()}
            disabled={exporting}
          >
            <Download size={15} aria-hidden="true" />
            {exporting ? `合成中 ${Math.round(exportProgress * 100)}%` : '导出成片'}
          </button>
        </div>
      </header>

      <div className="vg-tabs" role="tablist" aria-label="工作区">
        <button
          type="button"
          role="tab"
          id="vg-tab-edit"
          aria-controls="vg-panel-edit"
          aria-selected={tab === 'edit'}
          className={tab === 'edit' ? 'is-active' : ''}
          onClick={() => setTab('edit')}
        >
          <Film size={16} aria-hidden="true" /> 剪辑台
        </button>
        <button
          type="button"
          role="tab"
          id="vg-tab-generate"
          aria-controls="vg-panel-generate"
          aria-selected={tab === 'generate'}
          className={tab === 'generate' ? 'is-active' : ''}
          onClick={() => setTab('generate')}
        >
          <Clapperboard size={16} aria-hidden="true" /> AI 生成
        </button>
      </div>

      {state.error && (
        <div role="alert" className="vg-alert">
          <p>{state.error.message}</p>
          {needsReload && (
            <button type="button" onClick={() => void reloadVersion()}>
              <RotateCcw size={15} aria-hidden="true" /> 重新加载版本
            </button>
          )}
        </div>
      )}
      {reloaded && (
        <div className="vg-info-bar">
          <p role="status">已加载最新版本，当前编辑已保留。</p>
          <button type="button" onClick={adoptSaved}>
            采用服务端版本
          </button>
        </div>
      )}
      {notice && (
        <div
          className={'vg-notice is-' + notice.tone}
          role={notice.tone === 'error' ? 'alert' : 'status'}
        >
          <p>{notice.message}</p>
          <button
            type="button"
            className="vg-notice-close"
            aria-label="关闭提示"
            onClick={() => setNotice(null)}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      )}

      <input
        ref={fileInput}
        type="file"
        accept="video/mp4,video/webm,video/ogg,video/quicktime,.mp4,.webm,.ogv,.mov"
        className="vg-file-input"
        aria-label="导入视频片段"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          void handleImport(file);
        }}
      />

      {tab === 'edit' ? (
        <div role="tabpanel" id="vg-panel-edit" aria-labelledby="vg-tab-edit">
          <div className="vg-workspace">
            <aside className="vg-scenes" aria-label="分镜列表">
              <div className="vg-section-head">
                <h2>分镜</h2>
                <span>
                  {project.scenes.length}/{MAX_SCENES}
                </span>
              </div>
              {project.scenes.length ? (
                <ol className="vg-scene-list">
                  {project.scenes.map((scene, index) => {
                    const clip = clips[scene.id];
                    const missing = !!scene.clip && !clip;
                    return (
                      <li key={scene.id} className={scene.id === selected?.id ? 'is-selected' : ''}>
                        <button
                          type="button"
                          className="vg-scene-select"
                          aria-pressed={scene.id === selected?.id}
                          onClick={() => setSelectedId(scene.id)}
                        >
                          <span className="vg-scene-index">{index + 1}</span>
                          <span className="vg-scene-copy">
                            <strong>{scene.heading.trim() || '未命名镜头'}</strong>
                            <em>
                              {formatSeconds(sceneDuration(scene))} ·{' '}
                              {missing ? '需重新导入' : scene.clip ? '素材就绪' : '空镜'}
                            </em>
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ol>
              ) : (
                <p className="vg-scene-empty">还没有分镜。</p>
              )}
              <div className="vg-scene-actions">
                <button
                  type="button"
                  onClick={addScene}
                  disabled={project.scenes.length >= MAX_SCENES}
                >
                  <Plus size={15} aria-hidden="true" /> 添加分镜
                </button>
                <button
                  type="button"
                  onClick={() => requestImport()}
                  disabled={importing || project.scenes.length >= MAX_SCENES}
                >
                  <Upload size={15} aria-hidden="true" /> {importing ? '导入中…' : '导入片段'}
                </button>
              </div>
            </aside>

            <main className="vg-editor">
              <div className="vg-project-line">
                <label htmlFor={titleId}>短片名称</label>
                <input
                  id={titleId}
                  value={project.title}
                  maxLength={MAX_TITLE}
                  onChange={(event) =>
                    updateProject({ ...project, title: event.currentTarget.value })
                  }
                />
                <span>
                  {project.scenes.length} 个分镜 · 总时长 {formatSeconds(totalSeconds)}
                </span>
              </div>

              {selected ? (
                <>
                  <section className="vg-stage-panel" aria-label="镜头预览">
                    <div className="vg-section-head">
                      <h2>镜头预览</h2>
                      <span>{formatDuration(sceneDuration(selected))}</span>
                    </div>
                    <div className="vg-stage">
                      {selectedClip ? (
                        <video
                          key={selectedClip.url}
                          src={selectedClip.url}
                          controls
                          playsInline
                          preload="metadata"
                          aria-label={`分镜 ${selectedIndex + 1} 预览`}
                          onLoadedMetadata={(event) => {
                            event.currentTarget.currentTime = selected.trimStartSeconds;
                          }}
                          onTimeUpdate={(event) => {
                            const video = event.currentTarget;
                            if (video.currentTime >= selected.trimEndSeconds) {
                              video.currentTime = selected.trimStartSeconds;
                            } else if (video.currentTime < selected.trimStartSeconds - 0.15) {
                              video.currentTime = selected.trimStartSeconds;
                            }
                          }}
                        />
                      ) : (
                        <div className="vg-title-card">
                          <span aria-hidden="true">
                            <Clapperboard size={22} />
                          </span>
                          <strong>{selected.heading.trim() || project.title}</strong>
                          <small>{project.title}</small>
                        </div>
                      )}
                      {selected.subtitle.trim() && (
                        <p className="vg-subtitle-preview">{selected.subtitle}</p>
                      )}
                      {selected.clip && !selectedClip && (
                        <div className="vg-reimport-overlay">
                          <p>素材需重新导入</p>
                          <button
                            type="button"
                            onClick={() => requestImport(selected.id)}
                            disabled={importing}
                          >
                            <Upload size={15} aria-hidden="true" /> 重新导入
                          </button>
                        </div>
                      )}
                    </div>
                    <p className="vg-stage-note">
                      {selected.clip
                        ? selectedClip
                          ? `播放范围 ${formatSeconds(selected.trimStartSeconds)} – ${formatSeconds(selected.trimEndSeconds)}，字幕叠加在画面上。`
                          : `已保留素材信息「${selected.clip.name}」，浏览器不会保存视频文件，请重新导入。`
                        : '空镜会在成片中绘制标题卡，可调整时长并添加字幕。'}
                    </p>
                  </section>

                  <section className="vg-timeline-panel" aria-label="时间线">
                    <div className="vg-section-head">
                      <h2>时间线</h2>
                      <span>总时长 {formatSeconds(totalSeconds)}</span>
                    </div>
                    <div className="vg-timeline">
                      {project.scenes.map((scene, index) => (
                        <button
                          type="button"
                          key={scene.id}
                          className={scene.id === selected.id ? 'is-selected' : ''}
                          style={{ flexGrow: Math.max(0.5, sceneDuration(scene)) }}
                          aria-pressed={scene.id === selected.id}
                          onClick={() => setSelectedId(scene.id)}
                        >
                          <span>{index + 1}</span>
                          <strong>{scene.heading.trim() || '未命名'}</strong>
                          <em>{formatDuration(sceneDuration(scene))}</em>
                        </button>
                      ))}
                    </div>
                  </section>

                  <section className="vg-fields">
                    <div className="vg-section-head">
                      <h2>分镜 {selectedIndex + 1}</h2>
                      <div className="vg-icon-actions">
                        <button
                          type="button"
                          className="vg-icon-button"
                          aria-label="上移分镜"
                          title="上移"
                          disabled={selectedIndex <= 0}
                          onClick={() => moveScene(selected, -1)}
                        >
                          <ChevronUp size={16} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className="vg-icon-button"
                          aria-label="下移分镜"
                          title="下移"
                          disabled={selectedIndex >= project.scenes.length - 1}
                          onClick={() => moveScene(selected, 1)}
                        >
                          <ChevronDown size={16} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className="vg-icon-button vg-danger"
                          aria-label="删除分镜"
                          title="删除分镜"
                          onClick={() => deleteScene(selected)}
                        >
                          <Trash2 size={16} aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                    <div className="vg-field-grid">
                      <label>
                        <span>镜头标题</span>
                        <input
                          value={selected.heading}
                          maxLength={MAX_HEADING}
                          placeholder="例如：办公室清晨"
                          onChange={(event) =>
                            updateScene(selected.id, { heading: event.currentTarget.value })
                          }
                        />
                      </label>
                      <label className="vg-span-2">
                        <span>
                          字幕{' '}
                          <small>
                            {selected.subtitle.length}/{MAX_SUBTITLE}
                          </small>
                        </span>
                        <textarea
                          rows={2}
                          value={selected.subtitle}
                          maxLength={MAX_SUBTITLE}
                          placeholder="叠加在画面底部的字幕"
                          onChange={(event) =>
                            updateScene(selected.id, { subtitle: event.currentTarget.value })
                          }
                        />
                      </label>
                      <label className="vg-span-2">
                        <span>
                          旁白{' '}
                          <small>
                            {selected.narration.length}/{MAX_NARRATION}
                          </small>
                        </span>
                        <textarea
                          rows={3}
                          value={selected.narration}
                          maxLength={MAX_NARRATION}
                          placeholder="按中文约 4.2 字/秒估算口播时长"
                          onChange={(event) =>
                            updateScene(selected.id, { narration: event.currentTarget.value })
                          }
                        />
                      </label>
                    </div>
                    <div className="vg-clip-panel">
                      <div className="vg-clip-summary">
                        <h3>素材与裁剪</h3>
                        {selected.clip ? (
                          <p>
                            {selected.clip.name} · {formatDuration(selected.clip.durationSeconds)}
                            {!selectedClip && <strong> · 需重新导入</strong>}
                          </p>
                        ) : (
                          <p>当前为空镜，导出时绘制标题卡。</p>
                        )}
                        <button
                          type="button"
                          onClick={() => requestImport(selected.id)}
                          disabled={importing}
                        >
                          <Upload size={15} aria-hidden="true" />
                          {importing ? '导入中…' : selected.clip ? '替换素材' : '导入片段'}
                        </button>
                      </div>
                      <div className="vg-trim">
                        {selected.clip ? (
                          <label>
                            <span>开始 {formatDuration(selected.trimStartSeconds)}</span>
                            <input
                              type="range"
                              min={0}
                              max={Math.max(
                                0,
                                roundTenths(
                                  Math.min(selected.clip.durationSeconds, MAX_CLIP_SECONDS) -
                                    MIN_CLIP_SECONDS,
                                ),
                              )}
                              step={0.1}
                              value={selected.trimStartSeconds}
                              onChange={(event) =>
                                setTrim(selected, 'start', event.currentTarget.value)
                              }
                            />
                          </label>
                        ) : null}
                        <label>
                          <span>
                            {selected.clip ? '结束' : '空镜时长'}{' '}
                            {formatDuration(
                              selected.clip ? selected.trimEndSeconds : sceneDuration(selected),
                            )}
                          </span>
                          <input
                            type="range"
                            min={selected.clip ? MIN_CLIP_SECONDS : 1}
                            max={
                              selected.clip
                                ? Math.min(selected.clip.durationSeconds, MAX_CLIP_SECONDS)
                                : 10
                            }
                            step={0.1}
                            value={
                              selected.clip
                                ? selected.trimEndSeconds
                                : sceneDuration(selected) || PLACEHOLDER_SECONDS
                            }
                            onChange={(event) =>
                              setTrim(
                                selected,
                                'end',
                                selected.clip
                                  ? event.currentTarget.value
                                  : String(Number(event.currentTarget.value)),
                              )
                            }
                          />
                        </label>
                      </div>
                    </div>
                    {timing && (
                      <p className={`vg-timing is-${timing.state}`} role="status">
                        {narrationSummary(selected)}
                      </p>
                    )}
                  </section>
                </>
              ) : (
                <div className="vg-empty">
                  <Clapperboard size={34} aria-hidden="true" />
                  <h2>从一段素材开始</h2>
                  <p>
                    添加分镜可以先用空镜占位；导入视频后会读取原始时长，视频文件只保留在本机浏览器中。
                  </p>
                  <div>
                    <button type="button" onClick={addScene}>
                      <Plus size={15} aria-hidden="true" /> 添加分镜
                    </button>
                    <button
                      type="button"
                      className="vg-primary"
                      onClick={() => requestImport()}
                      disabled={importing}
                    >
                      <Upload size={15} aria-hidden="true" /> 导入片段
                    </button>
                  </div>
                </div>
              )}
            </main>
          </div>
        </div>
      ) : (
        <div role="tabpanel" id="vg-panel-generate" aria-labelledby="vg-tab-generate">
          <GenerationPanel project={project} onChange={updateProject} persist={persist} />
        </div>
      )}
    </>
  );
}
