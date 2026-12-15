import {
  ArrowDown,
  ArrowUp,
  Clapperboard,
  Copy,
  Download,
  FileVideo,
  LoaderCircle,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Save,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { saveBlobDownload } from '../../shell/documentPreview';
import { newId } from '../../shell/id';
import { useOfficialAppState } from '../useOfficialAppState';
import { videoEditorId } from './manifest';
import {
  clipDurationMs,
  decodeVideoEdit,
  fileProblem,
  formatFileSize,
  formatTimecode,
  matchRelinkFiles,
  MAX_CLIPS,
  MAX_CLIP_MS,
  MAX_SEGMENTS,
  MAX_TITLE,
  MIN_SEGMENT_MS,
  newSegment,
  parseSeconds,
  projectDurationMs,
  relinkMismatch,
  reviewProject,
  secondsText,
  type TimelineSegment,
  type VideoClip,
  type VideoProject,
} from './editor';
import {
  canExportVideo,
  createVideoUrl,
  exportSequence,
  readVideoMetadata,
  releaseVideoUrl,
} from './media';
import './video-editor.css';

type EditorState = ReturnType<typeof useOfficialAppState<VideoProject>>;
type Attachment = { file: File; url: string };
type Feedback = { kind: 'info' | 'error'; text: string };
type ExportView = {
  phase: 'idle' | 'running' | 'done' | 'error';
  ratio: number;
  message: string;
};

function errorText(error: unknown) {
  return error instanceof Error && error.message ? error.message : '视频文件无法读取。';
}

export default function App() {
  const state = useOfficialAppState(videoEditorId, decodeVideoEdit);
  return (
    <div className="video-editor">
      {state.data && state.scopeKey !== null ? (
        <Editor key={state.scopeKey} initial={state.data} state={state} />
      ) : (
        <section className="ve-start">
          <Clapperboard size={34} aria-hidden="true" />
          <h1>视频剪辑</h1>
          {state.error ? (
            <>
              <p role="alert">{state.error.message}</p>
              <button type="button" onClick={() => void state.reload()}>
                <RotateCcw size={15} aria-hidden="true" /> 重新加载
              </button>
            </>
          ) : (
            <p role="status">
              {state.status === 'unavailable' ? '当前账号无法访问剪辑。' : '正在读取已保存的剪辑。'}
            </p>
          )}
        </section>
      )}
    </div>
  );
}

function Editor({ initial, state }: { initial: VideoProject; state: EditorState }) {
  const [project, setProject] = useState<VideoProject>(initial);
  const [activeSegmentId, setActiveSegmentId] = useState<string | null>(
    initial.segments[0]?.id ?? null,
  );
  const [attachments, setAttachments] = useState<Record<string, Attachment>>({});
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [attempted, setAttempted] = useState(false);
  const [reloaded, setReloaded] = useState(false);
  const [importing, setImporting] = useState(false);
  const [exportView, setExportView] = useState<ExportView>({
    phase: 'idle',
    ratio: 0,
    message: '',
  });
  const titleId = useId();

  const mountedRef = useRef(true);
  const importInputRef = useRef<HTMLInputElement>(null);
  const relinkInputRef = useRef<HTMLInputElement>(null);
  const attachmentsRef = useRef<Record<string, Attachment>>({});
  const importingRef = useRef(false);
  const exportRef = useRef<AbortController | null>(null);
  const latestProjectRef = useRef(project);
  latestProjectRef.current = project;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      exportRef.current?.abort();
      for (const attachment of Object.values(attachmentsRef.current)) {
        releaseVideoUrl(attachment.url);
      }
      attachmentsRef.current = {};
    };
  }, []);

  const review = reviewProject(project);
  const showValidation = attempted && !review.valid;
  const clipById = new Map(project.clips.map((clip) => [clip.id, clip]));
  const activeSegment = project.segments.find((segment) => segment.id === activeSegmentId) ?? null;
  const activeIndex = activeSegment ? project.segments.indexOf(activeSegment) : -1;
  const activeClip = activeSegment ? (clipById.get(activeSegment.clipId) ?? null) : null;
  const activeAttachment = activeClip ? attachments[activeClip.id] : undefined;
  const activeError = activeSegment ? review.errors[activeSegment.id] : undefined;
  const missingClips = project.clips.filter((clip) => !attachments[clip.id]);
  const busy = state.status === 'loading' || state.status === 'saving';
  const exporting = exportView.phase === 'running';
  const needsReload =
    state.status === 'conflict' || state.error?.phase === 'load' || state.error?.kind === 'decode';
  const unchanged = state.data !== null && JSON.stringify(project) === JSON.stringify(state.data);
  const dirty = !unchanged;
  const currentSaved = unchanged && (state.revision ?? 0) > 0;
  const capability = canExportVideo();
  const canExport =
    project.segments.length > 0 && missingClips.length === 0 && capability && !exporting;
  const exportDisabledReason =
    project.segments.length === 0
      ? '先从素材库把视频加入时间线。'
      : missingClips.length > 0
        ? `还有 ${missingClips.length} 个素材待重新关联源文件。`
        : !capability
          ? '当前浏览器不支持本地视频导出，请使用最新版 Chrome 或 Edge。'
          : '';

  function replaceAttachments(next: Record<string, Attachment>) {
    attachmentsRef.current = next;
    setAttachments(next);
  }

  function detachClip(clipId: string) {
    const current = attachmentsRef.current[clipId];
    if (!current) return;
    releaseVideoUrl(current.url);
    const next = { ...attachmentsRef.current };
    delete next[clipId];
    replaceAttachments(next);
  }

  function pruneAttachments(project: VideoProject) {
    const ids = new Set(project.clips.map((clip) => clip.id));
    const next: Record<string, Attachment> = {};
    for (const [id, attachment] of Object.entries(attachmentsRef.current)) {
      if (ids.has(id)) next[id] = attachment;
      else releaseVideoUrl(attachment.url);
    }
    replaceAttachments(next);
  }

  function selectSegment(id: string) {
    setActiveSegmentId(id);
    setFeedback(null);
  }

  function updateSegment(id: string, patch: Partial<Pick<TimelineSegment, 'startMs' | 'endMs'>>) {
    setProject((current) => ({
      ...current,
      segments: current.segments.map((segment) =>
        segment.id === id ? { ...segment, ...patch } : segment,
      ),
    }));
    setFeedback(null);
  }

  function addToTimeline(clip: VideoClip) {
    if (exporting) return;
    if (project.segments.length >= MAX_SEGMENTS) {
      setFeedback({
        kind: 'error',
        text: `时间线最多保留 ${MAX_SEGMENTS} 个片段，请先移除多余片段。`,
      });
      return;
    }
    const segment = newSegment(clip);
    setProject((current) => ({ ...current, segments: [...current.segments, segment] }));
    setActiveSegmentId(segment.id);
    setFeedback(null);
  }

  function moveSegment(id: string, direction: -1 | 1) {
    setProject((current) => {
      const index = current.segments.findIndex((segment) => segment.id === id);
      const target = index + direction;
      if (index < 0 || target < 0 || target >= current.segments.length) return current;
      const segments = [...current.segments];
      const [segment] = segments.splice(index, 1);
      if (!segment) return current;
      segments.splice(target, 0, segment);
      return { ...current, segments };
    });
  }

  function duplicateSegment(id: string) {
    if (project.segments.length >= MAX_SEGMENTS) {
      setFeedback({
        kind: 'error',
        text: `时间线最多保留 ${MAX_SEGMENTS} 个片段，请先移除多余片段。`,
      });
      return;
    }
    const index = project.segments.findIndex((segment) => segment.id === id);
    const source = project.segments[index];
    if (!source) return;
    const duplicate = { ...source, id: newId() };
    const segments = [...project.segments];
    segments.splice(index + 1, 0, duplicate);
    setProject({ ...project, segments });
    setActiveSegmentId(duplicate.id);
    setFeedback(null);
  }

  function removeSegment(id: string) {
    const index = project.segments.findIndex((segment) => segment.id === id);
    if (index < 0) return;
    const segments = project.segments.filter((segment) => segment.id !== id);
    setProject({ ...project, segments });
    if (activeSegmentId === id) {
      const next = segments[Math.min(index, segments.length - 1)];
      setActiveSegmentId(next?.id ?? null);
    }
    setFeedback(null);
  }

  function removeClip(clip: VideoClip) {
    if (exporting) return;
    if (project.segments.some((segment) => segment.clipId === clip.id)) {
      setFeedback({ kind: 'error', text: '请先从时间线移除引用该素材的片段。' });
      return;
    }
    detachClip(clip.id);
    setProject((current) => ({
      ...current,
      clips: current.clips.filter((item) => item.id !== clip.id),
    }));
    setFeedback(null);
  }

  async function importFiles(files: File[]) {
    if (!files.length || importingRef.current || exportRef.current) return;
    importingRef.current = true;
    setImporting(true);
    setFeedback(null);
    const errors: string[] = [];
    const added: VideoClip[] = [];
    const addedAttachments: Record<string, Attachment> = {};
    const existing = project.clips;
    let total = existing.length;

    try {
      for (const file of files) {
        if (total >= MAX_CLIPS) {
          errors.push(`素材库最多保留 ${MAX_CLIPS} 个视频，未导入「${file.name}」。`);
          continue;
        }
        const problem = fileProblem(file);
        if (problem) {
          errors.push(problem);
          continue;
        }
        if (
          [...existing, ...added].some((clip) => clip.name === file.name && clip.size === file.size)
        ) {
          errors.push(`「${file.name}」已在素材库中，可直接从该素材添加多个时间线片段。`);
          continue;
        }
        try {
          const metadata = await readVideoMetadata(file);
          if (metadata.durationMs < MIN_SEGMENT_MS) {
            errors.push(`「${file.name}」太短，至少需要 0.1 秒的视频。`);
            continue;
          }
          if (metadata.durationMs > MAX_CLIP_MS) {
            errors.push(`「${file.name}」超过 ${MAX_CLIP_MS / 60_000} 分钟，请先裁剪后再导入。`);
            continue;
          }
          const clip: VideoClip = {
            id: newId(),
            name: file.name,
            size: file.size,
            type: file.type,
            durationMs: metadata.durationMs,
            width: metadata.width,
            height: metadata.height,
            lastModified: file.lastModified,
          };
          added.push(clip);
          addedAttachments[clip.id] = { file, url: createVideoUrl(file) };
          total += 1;
        } catch (error) {
          errors.push(`无法解码「${file.name}」：${errorText(error)}`);
        }
      }

      if (!mountedRef.current) {
        for (const attachment of Object.values(addedAttachments)) {
          releaseVideoUrl(attachment.url);
        }
        return;
      }
      if (added.length) {
        setProject((current) => ({ ...current, clips: [...current.clips, ...added] }));
        replaceAttachments({ ...attachmentsRef.current, ...addedAttachments });
      }
      if (errors.length) {
        setFeedback({ kind: 'error', text: errors.join(' ') });
      } else if (added.length) {
        setFeedback({
          kind: 'info',
          text: `已导入 ${added.length} 个素材，可从素材库加入时间线。`,
        });
      }
    } finally {
      importingRef.current = false;
      if (mountedRef.current) setImporting(false);
    }
  }

  async function relinkFiles(files: File[]) {
    if (!files.length || importingRef.current || exportRef.current) return;
    const missing = project.clips.filter((clip) => !attachmentsRef.current[clip.id]);
    if (!missing.length) {
      setFeedback({ kind: 'info', text: '没有待关联的素材。' });
      return;
    }
    importingRef.current = true;
    setImporting(true);
    setFeedback(null);
    const errors: string[] = [];
    const next = { ...attachmentsRef.current };
    const created: string[] = [];
    let linked = 0;

    try {
      const { matches, unmatched } = matchRelinkFiles(
        files.map((file) => ({
          name: file.name,
          size: file.size,
          type: file.type,
          lastModified: file.lastModified,
        })),
        missing,
      );
      for (const index of unmatched) {
        const file = files[index];
        if (file) errors.push(`「${file.name}」与待关联素材的名称或大小不匹配。`);
      }
      for (const { clip, fileIndex } of matches) {
        const file = files[fileIndex];
        if (!file) continue;
        try {
          const metadata = await readVideoMetadata(file);
          const mismatch = relinkMismatch(clip, metadata);
          if (mismatch) {
            errors.push(mismatch);
            continue;
          }
          const url = createVideoUrl(file);
          created.push(url);
          next[clip.id] = { file, url };
          linked += 1;
        } catch (error) {
          errors.push(`无法解码「${file.name}」：${errorText(error)}`);
        }
      }

      if (!mountedRef.current) {
        for (const url of created) releaseVideoUrl(url);
        return;
      }
      replaceAttachments(next);
      const remaining = missing.length - linked;
      if (errors.length) {
        setFeedback({ kind: 'error', text: errors.join(' ') });
      } else if (remaining > 0) {
        setFeedback({ kind: 'error', text: `还有 ${remaining} 个素材待关联源文件。` });
      } else {
        setFeedback({ kind: 'info', text: `已重新关联 ${linked} 个素材。` });
      }
    } finally {
      importingRef.current = false;
      if (mountedRef.current) setImporting(false);
    }
  }

  function saveProject() {
    if (busy || needsReload || exporting) return;
    setAttempted(true);
    const submitted = project;
    const checked = reviewProject(submitted);
    if (!checked.valid) {
      setFeedback({ kind: 'error', text: '请先修正标出的剪辑问题，再保存。' });
      return;
    }
    let payload: VideoProject;
    try {
      const serialized: unknown = JSON.parse(JSON.stringify(checked.project));
      payload = decodeVideoEdit(serialized as Record<string, unknown>);
    } catch (error) {
      setFeedback({ kind: 'error', text: errorText(error) });
      return;
    }
    setFeedback(null);
    void state.save(payload).then((saved) => {
      if (!mountedRef.current || !saved) return;
      const serializedSubmitted = JSON.stringify(submitted);
      const latest = JSON.stringify(latestProjectRef.current) === serializedSubmitted;
      setProject((current) =>
        JSON.stringify(current) === serializedSubmitted ? payload : current,
      );
      setFeedback({
        kind: 'info',
        text: latest ? '剪辑信息已保存。' : '已保存提交时的剪辑，之后的新编辑尚未保存。',
      });
    });
  }

  async function reloadVersion() {
    const loaded = await state.reload();
    if (!mountedRef.current) return;
    if (loaded) {
      setReloaded(true);
      setAttempted(false);
    }
  }

  function adoptSaved() {
    if (!state.data) return;
    pruneAttachments(state.data);
    setProject(state.data);
    setActiveSegmentId(state.data.segments[0]?.id ?? null);
    setAttempted(false);
    setReloaded(false);
    setFeedback(null);
  }

  async function runExport() {
    if (exportRef.current) return;
    setAttempted(true);
    const checked = reviewProject(project);
    if (!checked.valid) {
      setFeedback({ kind: 'error', text: '请先修正时间线，再导出视频。' });
      return;
    }
    if (!canExportVideo()) {
      setFeedback({
        kind: 'error',
        text: '当前浏览器不支持本地视频导出，请使用最新版 Chrome 或 Edge。',
      });
      return;
    }
    const clips = new Map(checked.project.clips.map((clip) => [clip.id, clip]));
    const segments = checked.project.segments.flatMap((segment, index) => {
      const clip = clips.get(segment.clipId);
      const attachment = attachmentsRef.current[segment.clipId];
      if (!clip || !attachment) {
        setFeedback({
          kind: 'error',
          text: `第 ${index + 1} 个时间线片段缺少源文件，请先重新关联。`,
        });
        return [];
      }
      return [
        {
          file: attachment.file,
          startMs: segment.startMs,
          endMs: segment.endMs,
          width: clip.width,
          height: clip.height,
        },
      ];
    });
    if (segments.length !== checked.project.segments.length) return;

    const controller = new AbortController();
    exportRef.current = controller;
    setFeedback(null);
    setExportView({ phase: 'running', ratio: 0, message: '正在准备导出…' });
    try {
      const result = await exportSequence({
        segments,
        title: checked.project.title,
        signal: controller.signal,
        onProgress: (ratio) => {
          if (exportRef.current !== controller || !mountedRef.current) return;
          setExportView({
            phase: 'running',
            ratio,
            message: `正在导出 ${Math.round(ratio * 100)}%…`,
          });
        },
      });
      if (exportRef.current !== controller || !mountedRef.current) return;
      saveBlobDownload(result.blob, result.fileName);
      setExportView({
        phase: 'done',
        ratio: 1,
        message: `已导出 ${result.fileName}（${formatFileSize(result.blob.size)}）。`,
      });
    } catch (error) {
      if (!mountedRef.current) return;
      if (controller.signal.aborted) {
        setExportView({ phase: 'idle', ratio: 0, message: '已取消导出，未生成文件。' });
      } else {
        setExportView({
          phase: 'error',
          ratio: 0,
          message: errorText(error),
        });
      }
    } finally {
      if (exportRef.current === controller) exportRef.current = null;
    }
  }

  function cancelExport() {
    exportRef.current?.abort();
  }

  const saveStatus = busy
    ? state.status === 'saving'
      ? '正在保存…'
      : '正在加载…'
    : state.error
      ? needsReload
        ? '需要重新加载'
        : '保存失败'
      : currentSaved
        ? '剪辑信息已保存'
        : dirty
          ? '有未保存的剪辑信息'
          : '尚未保存';

  return (
    <>
      <header className="ve-header">
        <div className="ve-brand">
          <span className="ve-brand-mark">
            <Clapperboard size={24} aria-hidden="true" />
          </span>
          <div>
            <h1>视频剪辑</h1>
            <p>本地素材 · 时间线 · 短片导出</p>
          </div>
        </div>
        <div className="ve-title-field">
          <label htmlFor={titleId}>剪辑标题</label>
          <input
            id={titleId}
            value={project.title}
            maxLength={MAX_TITLE}
            aria-invalid={showValidation && review.errors.title ? true : undefined}
            onChange={(event) => {
              setProject({ ...project, title: event.currentTarget.value });
              setFeedback(null);
            }}
          />
        </div>
        <div className="ve-header-actions">
          <p
            role="status"
            className={'ve-save-state' + (currentSaved ? ' is-saved' : dirty ? ' is-dirty' : '')}
          >
            {saveStatus}
          </p>
          <input
            ref={importInputRef}
            type="file"
            className="ve-file-input"
            tabIndex={-1}
            multiple
            accept="video/mp4,video/webm,video/ogg,video/quicktime,.mp4,.m4v,.webm,.ogv,.mov,.mkv"
            aria-label="导入视频片段"
            onChange={(event) => {
              const files = Array.from(event.currentTarget.files ?? []);
              event.currentTarget.value = '';
              void importFiles(files);
            }}
          />
          <input
            ref={relinkInputRef}
            type="file"
            className="ve-file-input"
            tabIndex={-1}
            multiple
            accept="video/mp4,video/webm,video/ogg,video/quicktime,.mp4,.m4v,.webm,.ogv,.mov,.mkv"
            aria-label="重新关联源文件"
            onChange={(event) => {
              const files = Array.from(event.currentTarget.files ?? []);
              event.currentTarget.value = '';
              void relinkFiles(files);
            }}
          />
          <button
            type="button"
            disabled={busy || exporting || importing || project.clips.length >= MAX_CLIPS}
            onClick={() => importInputRef.current?.click()}
          >
            {importing ? (
              <LoaderCircle size={15} className="ve-spin" aria-hidden="true" />
            ) : (
              <FileVideo size={15} aria-hidden="true" />
            )}
            {importing ? '正在读取…' : '导入片段'}
          </button>
          <button
            type="button"
            className="ve-primary"
            disabled={!dirty || busy || needsReload || exporting || importing}
            onClick={saveProject}
          >
            <Save size={15} aria-hidden="true" /> 保存剪辑
          </button>
        </div>
      </header>

      {state.error && (
        <div role="alert" className="ve-account-error">
          <p>{state.error.message}</p>
          {needsReload && (
            <button type="button" onClick={() => void reloadVersion()}>
              <RotateCcw size={15} aria-hidden="true" /> 重新加载版本
            </button>
          )}
        </div>
      )}

      {reloaded && (
        <div role="status" className="ve-reloaded">
          <p>已载入最新保存版本，当前编辑仍保留。</p>
          <button type="button" onClick={adoptSaved}>
            采用已保存的剪辑
          </button>
        </div>
      )}

      {feedback && (
        <p
          className={'ve-feedback' + (feedback.kind === 'error' ? ' is-error' : '')}
          role={feedback.kind === 'error' ? 'alert' : 'status'}
        >
          {feedback.text}
        </p>
      )}

      {showValidation && (
        <ul role="alert" className="ve-validation">
          {Object.values(review.errors).map((message, index) => (
            <li key={index}>{message}</li>
          ))}
        </ul>
      )}

      {!project.clips.length && !project.segments.length ? (
        <section className="ve-empty">
          <Clapperboard size={40} aria-hidden="true" />
          <h2>从本地片段开始剪辑</h2>
          <p>
            导入 MP4、WebM 或 MOV 视频，在时间线上设置入点和出点，预览排序后导出可播放的短片。
            源视频只在当前浏览器中处理，剪辑信息保存到你的账号。
          </p>
          <button
            type="button"
            className="ve-primary"
            disabled={importing}
            onClick={() => importInputRef.current?.click()}
          >
            {importing ? (
              <LoaderCircle size={16} className="ve-spin" aria-hidden="true" />
            ) : (
              <FileVideo size={16} aria-hidden="true" />
            )}
            {importing ? '正在读取视频…' : '导入视频片段'}
          </button>
        </section>
      ) : (
        <div className="ve-main">
          <div className="ve-body">
            <MediaPanel
              clips={project.clips}
              attachments={attachments}
              activeClipId={activeClip?.id ?? null}
              missingCount={missingClips.length}
              importing={importing}
              exporting={exporting}
              atSegmentLimit={project.segments.length >= MAX_SEGMENTS}
              onAdd={addToTimeline}
              onRemove={removeClip}
              onRelink={() => relinkInputRef.current?.click()}
            />
            <PreviewPanel
              activeSegment={activeSegment}
              activeClip={activeClip}
              activeIndex={activeIndex}
              segmentCount={project.segments.length}
              attachment={activeAttachment}
              segmentError={activeError}
              totalMs={projectDurationMs(project)}
              exporting={exporting}
              exportView={exportView}
              canExport={canExport}
              exportDisabledReason={exportDisabledReason}
              onExport={() => void runExport()}
              onCancelExport={cancelExport}
            />
          </div>
          <TimelinePanel
            project={project}
            activeSegmentId={activeSegmentId}
            errors={review.errors}
            exporting={exporting}
            onSelect={selectSegment}
            onUpdate={updateSegment}
            onMove={moveSegment}
            onDuplicate={duplicateSegment}
            onRemove={removeSegment}
          />
        </div>
      )}
    </>
  );
}

function MediaPanel({
  clips,
  attachments,
  activeClipId,
  missingCount,
  importing,
  exporting,
  atSegmentLimit,
  onAdd,
  onRemove,
  onRelink,
}: {
  clips: VideoClip[];
  attachments: Record<string, Attachment>;
  activeClipId: string | null;
  missingCount: number;
  importing: boolean;
  exporting: boolean;
  atSegmentLimit: boolean;
  onAdd: (clip: VideoClip) => void;
  onRemove: (clip: VideoClip) => void;
  onRelink: () => void;
}) {
  return (
    <section className="ve-panel ve-media" aria-label="素材库">
      <div className="ve-section-head">
        <div>
          <h2>素材库</h2>
          <p>
            {clips.length} / {MAX_CLIPS} 个视频
          </p>
        </div>
      </div>
      {missingCount > 0 && (
        <div className="ve-relink">
          <p>已恢复 {missingCount} 个素材的剪辑信息，需要重新找到源文件才能预览和导出。</p>
          <button type="button" disabled={importing || exporting} onClick={onRelink}>
            <FileVideo size={15} aria-hidden="true" /> 重新关联源文件
          </button>
        </div>
      )}
      <ul className="ve-media-list">
        {clips.map((clip) => {
          const linked = Boolean(attachments[clip.id]);
          return (
            <li
              key={clip.id}
              className={'ve-media-item' + (clip.id === activeClipId ? ' is-active' : '')}
            >
              <FileVideo size={20} aria-hidden="true" />
              <div className="ve-media-info">
                <strong title={clip.name}>{clip.name}</strong>
                <p>
                  {formatTimecode(clip.durationMs)} · {clip.width}×{clip.height} ·{' '}
                  {formatFileSize(clip.size)}
                </p>
                <p className={linked ? 've-linked' : 've-unlinked'}>
                  {linked ? '已关联源文件' : '待重新关联源文件'}
                </p>
              </div>
              <div className="ve-media-actions">
                <button
                  type="button"
                  aria-label={`将 ${clip.name} 加入时间线`}
                  disabled={exporting || atSegmentLimit}
                  onClick={() => onAdd(clip)}
                >
                  <Plus size={14} aria-hidden="true" /> 加入
                </button>
                <button
                  type="button"
                  aria-label={`移除素材 ${clip.name}`}
                  title="移除素材"
                  disabled={exporting}
                  onClick={() => onRemove(clip)}
                >
                  <Trash2 size={14} aria-hidden="true" />
                </button>
              </div>
            </li>
          );
        })}
      </ul>
      {atSegmentLimit && <p className="ve-limit-note">时间线已满，请先移除多余片段。</p>}
    </section>
  );
}

function PreviewPanel({
  activeSegment,
  activeClip,
  activeIndex,
  segmentCount,
  attachment,
  segmentError,
  totalMs,
  exporting,
  exportView,
  canExport,
  exportDisabledReason,
  onExport,
  onCancelExport,
}: {
  activeSegment: TimelineSegment | null;
  activeClip: VideoClip | null;
  activeIndex: number;
  segmentCount: number;
  attachment: Attachment | undefined;
  segmentError: string | undefined;
  totalMs: number;
  exporting: boolean;
  exportView: ExportView;
  canExport: boolean;
  exportDisabledReason: string;
  onExport: () => void;
  onCancelExport: () => void;
}) {
  return (
    <section className="ve-panel ve-preview" aria-label="片段预览与导出">
      <div className="ve-section-head ve-preview-head">
        <div>
          <h2>预览</h2>
          <p>
            {activeSegment && activeClip
              ? `片段 ${activeIndex + 1} / ${segmentCount} · ${activeClip.name}`
              : '未选择时间线片段'}
          </p>
        </div>
        <p className="ve-total">总时长 {formatTimecode(totalMs)}</p>
      </div>
      <div className="ve-preview-stage">
        {!activeSegment || !activeClip ? (
          <div className="ve-preview-empty">
            <Clapperboard size={30} aria-hidden="true" />
            <p>
              {segmentCount
                ? '在时间线上选择一个片段开始预览。'
                : '时间线为空。将素材加入时间线后可在这里预览。'}
            </p>
          </div>
        ) : !attachment ? (
          <div className="ve-preview-empty">
            <FileVideo size={30} aria-hidden="true" />
            <p>「{activeClip.name}」的源文件尚未关联。</p>
            <p className="ve-preview-sub">找到原文件并重新关联后即可预览与导出。</p>
          </div>
        ) : (
          <PreviewVideo
            segment={activeSegment}
            sourceUrl={attachment.url}
            segmentError={segmentError}
          />
        )}
      </div>
      <div className="ve-export">
        <div className="ve-export-head">
          <div className="ve-export-copy">
            <h2>导出短片</h2>
            <p>按时间线依次播放并录制画面与声音，输出浏览器支持的 WebM 或 MP4 文件。</p>
          </div>
          {exporting ? (
            <button type="button" onClick={onCancelExport}>
              <X size={15} aria-hidden="true" /> 取消导出
            </button>
          ) : (
            <button type="button" className="ve-primary" disabled={!canExport} onClick={onExport}>
              <Download size={15} aria-hidden="true" /> 导出视频
            </button>
          )}
        </div>
        {exporting && (
          <div
            className="ve-progress"
            role="progressbar"
            aria-label="导出进度"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(exportView.ratio * 100)}
          >
            <span style={{ width: `${Math.max(0, Math.min(1, exportView.ratio)) * 100}%` }} />
          </div>
        )}
        {exportView.message && (
          <p
            className={'ve-export-message' + (exportView.phase === 'error' ? ' is-error' : '')}
            role={exportView.phase === 'error' ? 'alert' : 'status'}
          >
            {exportView.message}
          </p>
        )}
        {!canExport && !exporting && exportDisabledReason && (
          <p className="ve-export-hint">{exportDisabledReason}</p>
        )}
        {canExport && (
          <p className="ve-export-hint">
            导出按实时播放进行，请保持此窗口在前台；预计用时约 {formatTimecode(totalMs)}。
          </p>
        )}
      </div>
    </section>
  );
}

function PreviewVideo({
  segment,
  sourceUrl,
  segmentError,
}: {
  segment: TimelineSegment;
  sourceUrl: string;
  segmentError: string | undefined;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const [positionMs, setPositionMs] = useState(segment.startMs);
  const [message, setMessage] = useState('');
  const rangeId = useId();
  const startMs = segment.startMs;
  const endMs = segment.endMs;
  const valid = endMs > startMs;
  const position = Math.min(Math.max(positionMs, startMs), Math.max(endMs, startMs));

  useEffect(() => {
    const video = videoRef.current;
    try {
      video?.pause();
    } catch {
      // Media playback is unavailable in some preview environments.
    }
    setPlaying(false);
    setMessage('');
    setPositionMs(startMs);
    if (!video || !valid) return;
    const applyStart = () => {
      try {
        video.currentTime = startMs / 1000;
      } catch {
        // The media element may still be loading.
      }
    };
    if (video.readyState >= 1) applyStart();
    else video.addEventListener('loadedmetadata', applyStart, { once: true });
    return () => video.removeEventListener('loadedmetadata', applyStart);
  }, [sourceUrl, segment.id, startMs, endMs, valid]);

  function togglePlay() {
    const video = videoRef.current;
    if (!video || !valid) return;
    if (!video.paused) {
      try {
        video.pause();
      } catch {
        // Ignore a pause failure from an unavailable media element.
      }
      return;
    }
    const current = video.currentTime * 1000;
    if (current < startMs || current >= endMs - 30) {
      try {
        video.currentTime = startMs / 1000;
      } catch {
        // Seeking is retried once metadata is ready.
      }
    }
    setMessage('');
    try {
      const playback = video.play();
      void playback.catch(() => {
        setMessage('浏览器未能播放此片段，请重新关联源文件后再试。');
      });
    } catch {
      setMessage('浏览器未能播放此片段，请重新关联源文件后再试。');
    }
  }

  function seek(value: number) {
    const video = videoRef.current;
    if (!video) return;
    setPositionMs(value);
    try {
      video.currentTime = value / 1000;
    } catch {
      // Ignore a seek before metadata is available.
    }
  }

  return (
    <div className="ve-player">
      <div className="ve-video-frame">
        <video
          key={sourceUrl}
          ref={videoRef}
          src={sourceUrl}
          preload="metadata"
          playsInline
          aria-label="片段预览"
          onLoadedMetadata={() => {
            const video = videoRef.current;
            if (video && valid) {
              try {
                video.currentTime = startMs / 1000;
              } catch {
                // Keep the default position when seeking is unavailable.
              }
            }
          }}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={() => setPlaying(false)}
          onError={() => setMessage('无法播放此片段，请重新关联源文件后再试。')}
          onTimeUpdate={(event) => {
            const video = event.currentTarget;
            const current = video.currentTime * 1000;
            setPositionMs(Math.min(Math.max(current, startMs), Math.max(endMs, startMs)));
            if (!video.paused && current >= endMs) {
              try {
                video.pause();
              } catch {
                // Playback may already be unavailable.
              }
              try {
                video.currentTime = endMs / 1000;
              } catch {
                // The element may already be detached.
              }
              setPositionMs(endMs);
            }
          }}
        />
        {message && (
          <p role="alert" className="ve-preview-error">
            {message}
          </p>
        )}
      </div>
      <div className="ve-controls">
        <button
          type="button"
          className="ve-play"
          aria-label={playing ? '暂停片段' : '播放片段'}
          disabled={!valid}
          onClick={togglePlay}
        >
          {playing ? <Pause size={17} aria-hidden="true" /> : <Play size={17} aria-hidden="true" />}
        </button>
        <label className="ve-scrub" htmlFor={rangeId}>
          <span className="ve-sr-only">预览进度</span>
          <input
            id={rangeId}
            type="range"
            min={startMs}
            max={Math.max(startMs + 1, endMs)}
            step={50}
            value={position}
            disabled={!valid}
            onChange={(event) => seek(Number(event.currentTarget.value))}
          />
        </label>
        <span className="ve-timecode">
          {formatTimecode(Math.max(0, position - startMs))} /{' '}
          {formatTimecode(Math.max(0, endMs - startMs))}
        </span>
      </div>
      {segmentError && (
        <p role="alert" className="ve-segment-error">
          {segmentError}
        </p>
      )}
    </div>
  );
}

function TimelinePanel({
  project,
  activeSegmentId,
  errors,
  exporting,
  onSelect,
  onUpdate,
  onMove,
  onDuplicate,
  onRemove,
}: {
  project: VideoProject;
  activeSegmentId: string | null;
  errors: Record<string, string>;
  exporting: boolean;
  onSelect: (id: string) => void;
  onUpdate: (id: string, patch: Partial<Pick<TimelineSegment, 'startMs' | 'endMs'>>) => void;
  onMove: (id: string, direction: -1 | 1) => void;
  onDuplicate: (id: string) => void;
  onRemove: (id: string) => void;
}) {
  const inputId = useId();
  const activeIndex = project.segments.findIndex((segment) => segment.id === activeSegmentId);
  const active = activeIndex >= 0 ? project.segments[activeIndex] : undefined;
  const activeClip = active
    ? (project.clips.find((clip) => clip.id === active.clipId) ?? null)
    : null;
  const activeError = active ? errors[active.id] : undefined;
  const startInvalid = Boolean(
    active && activeError && (active.startMs < 0 || active.startMs >= active.endMs),
  );
  const endInvalid = Boolean(
    active &&
    activeError &&
    (active.endMs <= active.startMs || (activeClip && active.endMs > activeClip.durationMs)),
  );

  return (
    <section className="ve-panel ve-timeline" aria-label="时间线">
      <div className="ve-section-head">
        <div>
          <h2>时间线</h2>
          <p>
            {project.segments.length} 个片段 · 总时长 {formatTimecode(projectDurationMs(project))}
          </p>
        </div>
      </div>
      {project.segments.length ? (
        <>
          <ol className="ve-track">
            {project.segments.map((segment, index) => {
              const clip = project.clips.find((item) => item.id === segment.clipId);
              const length = clipDurationMs(segment);
              return (
                <li key={segment.id} style={{ flexGrow: Math.max(0.25, length / 1000) }}>
                  <button
                    type="button"
                    className="ve-segment"
                    aria-pressed={segment.id === activeSegmentId}
                    aria-label={`片段 ${index + 1}：${clip?.name ?? '未知素材'}，时长 ${formatTimecode(length)}`}
                    disabled={exporting}
                    onClick={() => onSelect(segment.id)}
                  >
                    <span>{index + 1}</span>
                    <strong>{clip?.name ?? '未知素材'}</strong>
                    <small>{formatTimecode(length)}</small>
                  </button>
                </li>
              );
            })}
          </ol>
          {active ? (
            <fieldset key={active.id} className="ve-inspector" disabled={exporting}>
              <legend>
                片段 {activeIndex + 1} · {activeClip?.name ?? '未知素材'}
              </legend>
              <div className="ve-points">
                <PointField
                  id={`${inputId}-in`}
                  label="入点（秒）"
                  valueMs={active.startMs}
                  invalid={startInvalid}
                  onCommit={(ms) => onUpdate(active.id, { startMs: ms })}
                />
                <PointField
                  id={`${inputId}-out`}
                  label="出点（秒）"
                  valueMs={active.endMs}
                  invalid={endInvalid}
                  onCommit={(ms) => onUpdate(active.id, { endMs: ms })}
                />
                <p className="ve-duration">
                  片段时长{' '}
                  <strong>{formatTimecode(Math.max(0, active.endMs - active.startMs))}</strong>
                  {activeClip && <span>（素材 {formatTimecode(activeClip.durationMs)}）</span>}
                </p>
              </div>
              {activeError && (
                <p role="alert" className="ve-segment-error">
                  {activeError}
                </p>
              )}
              <div className="ve-segment-actions">
                <button
                  type="button"
                  aria-label="上移片段"
                  disabled={activeIndex === 0}
                  onClick={() => onMove(active.id, -1)}
                >
                  <ArrowUp size={14} aria-hidden="true" /> 上移
                </button>
                <button
                  type="button"
                  aria-label="下移片段"
                  disabled={activeIndex === project.segments.length - 1}
                  onClick={() => onMove(active.id, 1)}
                >
                  <ArrowDown size={14} aria-hidden="true" /> 下移
                </button>
                <button
                  type="button"
                  aria-label="复制片段"
                  disabled={project.segments.length >= MAX_SEGMENTS}
                  onClick={() => onDuplicate(active.id)}
                >
                  <Copy size={14} aria-hidden="true" /> 复制
                </button>
                <button type="button" aria-label="移除片段" onClick={() => onRemove(active.id)}>
                  <Trash2 size={14} aria-hidden="true" /> 移除
                </button>
              </div>
            </fieldset>
          ) : (
            <p className="ve-track-empty">在时间线上选择一个片段以编辑入点和出点。</p>
          )}
        </>
      ) : (
        <p className="ve-track-empty">时间线为空。从素材库选择片段加入。</p>
      )}
    </section>
  );
}

function PointField({
  id,
  label,
  valueMs,
  invalid,
  onCommit,
}: {
  id: string;
  label: string;
  valueMs: number;
  invalid: boolean;
  onCommit: (ms: number) => void;
}) {
  const [text, setText] = useState(() => secondsText(valueMs));
  const focused = useRef(false);

  useEffect(() => {
    if (!focused.current) setText(secondsText(valueMs));
  }, [valueMs]);

  return (
    <div className="ve-point">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        value={text}
        inputMode="decimal"
        autoComplete="off"
        aria-invalid={invalid || undefined}
        onFocus={() => {
          focused.current = true;
        }}
        onBlur={() => {
          focused.current = false;
          setText(secondsText(valueMs));
        }}
        onChange={(event) => {
          const next = event.currentTarget.value;
          setText(next);
          const ms = parseSeconds(next);
          if (ms !== null) onCommit(ms);
        }}
      />
    </div>
  );
}
