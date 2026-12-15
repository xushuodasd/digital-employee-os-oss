import { Download, ImagePlus, RefreshCw, Sparkles, Upload, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { OfficialVideoJobFailedError } from '../../api/client';
import { saveBlobDownload } from '../../shell/documentPreview';
import { newId } from '../../shell/id';
import { useSessionStore } from '../../session/sessionStore';
import {
  decodeVideoBase64,
  exportFileName,
  inspectFirstFrame,
  releaseUrl,
  type FirstFrame,
} from './media';
import {
  decodeModelCatalog,
  decodeVideoJob,
  inputFromSnapshot,
  isEnabledVideoModel,
  isInsufficientBalance,
  isTerminalPollError,
  isUncertainSubmission,
  videoErrorMessage,
  videoGenerationApi,
  type OfficialVideoJob,
  type OfficialVideoModel,
} from './officialVideo';
import {
  ASPECT_RATIOS,
  MAX_PROMPT,
  RESOLUTIONS,
  VIDEO_DURATION_DEFAULT,
  VIDEO_DURATION_MAX,
  VIDEO_DURATION_MIN,
  type AspectRatio,
  type GenerationRecord,
  type GenerationSettings,
  type Project,
  type Resolution,
} from './project';
import './video-generation.css';

type Phase = 'idle' | 'submitting' | 'polling' | 'ready';
type Tone = 'ok' | 'error' | 'info';
type Message = { tone: Tone; text: string } | null;
type Catalog =
  | { status: 'loading'; models: OfficialVideoModel[] }
  | { status: 'ready'; models: OfficialVideoModel[] }
  | { status: 'error'; models: OfficialVideoModel[]; message: string };

type GenerationResult = {
  blob: Blob;
  url: string;
  video: { durationSeconds: number; resolution: Resolution; aspectRatio: string };
};

function waitFor(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('查询已取消。', 'AbortError'));
      return;
    }
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', aborted);
      resolve();
    }, ms);
    const aborted = () => {
      window.clearTimeout(timer);
      reject(new DOMException('查询已取消。', 'AbortError'));
    };
    signal.addEventListener('abort', aborted, { once: true });
  });
}

function messageText(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}

function definitiveFailureText(code: string): string {
  switch (code.toLowerCase()) {
    case 'video_generation_timeout':
      return '视频生成超时，任务已结束。可稍后重新生成。';
    case 'video_result_too_large':
      return '生成的视频超过下载大小限制，任务已结束。可缩短时长或降低分辨率后重新生成。';
    case 'video_generation_failed':
      return '视频服务未能完成生成，任务已结束。可调整描述后重新生成。';
    case 'invalid_upstream_usage':
      return '视频服务返回的计量信息无效，任务已结束。请联系管理员核对点数。';
    case 'billing_unavailable':
      return '结算服务暂时不可用，任务已结束。如已产生点数，请联系管理员核对。';
    case 'model_unavailable':
      return '生成模型当前不可用，任务已结束。请稍后或选择其他模型重新生成。';
    case 'invocation_interrupted':
      return '网关在保存上游结果前重启，任务已结束。请重新生成。';
    case 'upstream_submission_unknown':
      return '无法确认上游是否已开始处理，任务已结束。请先核对供应商任务记录，再决定是否重新生成。';
    case 'insufficient_balance':
      return '账户余额不足，任务已结束。请联系管理员充值后再重新生成。';
    case 'content_blocked':
      return '描述或首帧未通过内容检查，任务已结束。请修改后重新生成。';
    default:
      return '视频生成失败，任务已结束。可修改设置后重新生成。';
  }
}

// Only the dedicated marker from the validated 2xx wire is terminal. A plain
// ApiError with the same 502 status (proxy, timeout, forbidden, missing) is a
// recoverable polling error and must keep the original invocation id.
function terminalFailureText(error: unknown): string {
  return error instanceof OfficialVideoJobFailedError ? definitiveFailureText(error.code) : '';
}

/**
 * Test doubles bypass the shared client, so accept a resolved failed wire only
 * after checking the same identity fields the client validates.
 */
function failedJobWireText(
  payload: unknown,
  expected: { invocationId: string; model: string },
): string {
  if (!payload || typeof payload !== 'object') return '';
  const job = payload as {
    id?: unknown;
    model?: unknown;
    capability?: unknown;
    status?: unknown;
    error?: { code?: unknown };
  };
  if (
    typeof job.id !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(job.id) ||
    job.id !== expected.invocationId ||
    typeof job.model !== 'string' ||
    !job.model ||
    job.model !== expected.model ||
    job.capability !== 'video_generation' ||
    job.status !== 'failed'
  ) {
    return '';
  }
  return definitiveFailureText(typeof job.error?.code === 'string' ? job.error.code : '');
}

export default function GenerationPanel({
  project,
  onChange,
  persist,
}: {
  project: Project;
  onChange: (next: Project) => void;
  persist: (next: Project) => Promise<boolean>;
}) {
  const token = useSessionStore((session) => session.token);
  const orgId = useSessionStore((session) => session.user?.orgId);
  const saved = project.generation;
  const [catalog, setCatalog] = useState<Catalog>({ status: 'loading', models: [] });
  const [modelId, setModelId] = useState(saved?.modelId ?? '');
  const [prompt, setPrompt] = useState(saved?.input.text ?? '');
  const [duration, setDuration] = useState(
    String(saved?.input.video.durationSeconds ?? VIDEO_DURATION_DEFAULT),
  );
  const [resolution, setResolution] = useState<Resolution>(saved?.input.video.resolution ?? '768P');
  const [aspectRatio, setAspectRatio] = useState<AspectRatio>(
    saved?.input.video.aspectRatio ?? '16:9',
  );
  const [generateAudio, setGenerateAudio] = useState(saved?.input.video.generateAudio ?? true);
  const [firstFrame, setFirstFrame] = useState<FirstFrame | null>(null);
  const [frameBusy, setFrameBusy] = useState(false);
  const [phase, setPhase] = useState<Phase>('idle');
  const [message, setMessage] = useState<Message>(null);
  const [warning, setWarning] = useState('');
  const [jobFailure, setJobFailure] = useState('');
  const [returnedFromFailure, setReturnedFromFailure] = useState(false);
  const [result, setResult] = useState<GenerationResult | null>(null);
  const controller = useRef<AbortController | null>(null);
  const resultUrl = useRef<string | null>(null);
  const frameInput = useRef<HTMLInputElement>(null);
  const terminalRef = useRef<HTMLDivElement>(null);
  const startRef = useRef<HTMLButtonElement>(null);
  const creditHintId = useId();

  useEffect(() => {
    if (!token || !orgId) {
      setCatalog({ status: 'error', models: [], message: '登录状态已失效，请重新登录。' });
      return;
    }
    const abort = new AbortController();
    let active = true;
    setCatalog({ status: 'loading', models: [] });
    videoGenerationApi()
      .listOfficialModels(token, orgId, abort.signal)
      .then((payload) => {
        if (!active) return;
        const models = decodeModelCatalog(payload).filter(isEnabledVideoModel);
        setCatalog({ status: 'ready', models });
        setModelId((current) => current || models[0]?.id || '');
      })
      .catch((error) => {
        if (!active || abort.signal.aborted) return;
        setCatalog({
          status: 'error',
          models: [],
          message: videoErrorMessage(error),
        });
      });
    return () => {
      active = false;
      abort.abort();
    };
  }, [token, orgId]);

  useEffect(
    () => () => {
      controller.current?.abort();
      releaseUrl(resultUrl.current);
    },
    [],
  );

  // Bring a terminal outcome into view and keyboard reach on narrow screens,
  // where the form and task panel stack and the top notice can be off-screen.
  useEffect(() => {
    if (jobFailure) terminalRef.current?.focus();
  }, [jobFailure]);

  // After a terminal job returns to the form, land keyboard focus on the
  // explicit start control (and its new-credit instruction) again.
  useEffect(() => {
    if (returnedFromFailure) startRef.current?.focus();
  }, [returnedFromFailure]);

  const hasJob = !!saved;
  const locked = phase === 'submitting' || phase === 'polling' || hasJob;
  const modelAvailable = catalog.models.some((model) => model.id === modelId);
  const waiting =
    phase === 'submitting'
      ? '正在提交生成请求…'
      : phase === 'polling'
        ? '已提交，正在等待生成结果…'
        : '';

  function retryModels() {
    if (!token || !orgId) return;
    const abort = new AbortController();
    setCatalog({ status: 'loading', models: [] });
    videoGenerationApi()
      .listOfficialModels(token, orgId, abort.signal)
      .then((payload) => {
        const models = decodeModelCatalog(payload).filter(isEnabledVideoModel);
        setCatalog({ status: 'ready', models });
        setModelId((current) => current || models[0]?.id || '');
      })
      .catch((error) => {
        if (abort.signal.aborted) return;
        setCatalog({ status: 'error', models: [], message: videoErrorMessage(error) });
      });
  }

  function jobController() {
    controller.current?.abort();
    const next = new AbortController();
    controller.current = next;
    return next;
  }

  async function complete(job: OfficialVideoJob) {
    setJobFailure('');
    if (!job.result) {
      setPhase('idle');
      setMessage({ tone: 'error', text: '生成任务已完成，但没有返回视频文件。' });
      return;
    }
    let blob: Blob;
    try {
      blob = decodeVideoBase64(job.result.data);
    } catch (error) {
      setPhase('idle');
      setMessage({
        tone: 'error',
        text: messageText(error, '生成结果无法解码为视频文件，请重新获取。'),
      });
      return;
    }
    releaseUrl(resultUrl.current);
    const url = URL.createObjectURL(blob);
    resultUrl.current = url;
    setResult({ blob, url, video: job.result.video });
    setPhase('ready');
    setMessage({ tone: 'ok', text: '视频生成完成，可预览并下载 MP4 文件。' });
  }

  async function poll(invocationId: string, model: string, abort: AbortController) {
    if (!token || !orgId) return;
    while (!abort.signal.aborted) {
      try {
        const payload = await videoGenerationApi().getOfficialVideo(
          token,
          orgId,
          invocationId,
          abort.signal,
        );
        if (abort.signal.aborted) return;
        const terminalText = failedJobWireText(payload, { invocationId, model });
        if (terminalText) {
          setPhase('idle');
          setMessage(null);
          setJobFailure(terminalText);
          return;
        }
        const job = decodeVideoJob(payload);
        if (job.status === 'completed') {
          await complete(job);
          return;
        }
        const seconds = job.retryAfterSeconds ?? 2;
        const delay = Math.min(Math.max(seconds, 0.25), 60);
        setMessage({
          tone: 'info',
          text: `视频生成中… 每 ${delay < 1 ? delay.toFixed(1) : Math.round(delay)} 秒查询一次`,
        });
        await waitFor(delay * 1000, abort.signal);
      } catch (error) {
        if (abort.signal.aborted) return;
        setPhase('idle');
        const terminalText = terminalFailureText(error);
        if (terminalText) {
          setMessage(null);
          setJobFailure(terminalText);
          return;
        }
        setJobFailure('');
        const suffix = isTerminalPollError(error)
          ? ''
          : ' 可点击“继续获取结果”再次查询，不会重复扣费。';
        setMessage({ tone: 'error', text: videoErrorMessage(error) + suffix });
        return;
      }
    }
  }

  async function submitRecord(record: GenerationRecord) {
    if (!token || !orgId) {
      setMessage({ tone: 'error', text: '登录状态已失效，请重新登录。' });
      return;
    }
    if (record.input.hadFirstFrame && !firstFrame) {
      setMessage({
        tone: 'error',
        text: '上次请求包含首帧图，请重新选择同一张图片后再重试。',
      });
      return;
    }
    const abort = jobController();
    setPhase('submitting');
    setWarning('');
    setJobFailure('');
    setMessage({ tone: 'info', text: '正在提交生成请求…' });
    try {
      const input = inputFromSnapshot(
        record.input,
        record.input.hadFirstFrame && firstFrame
          ? { name: firstFrame.name, mimeType: firstFrame.mimeType, data: firstFrame.data }
          : null,
      );
      const job = decodeVideoJob(
        await videoGenerationApi().submitOfficialVideo(
          token,
          orgId,
          record.modelId,
          input,
          record.idempotencyKey,
          abort.signal,
        ),
      );
      if (abort.signal.aborted) return;
      if (job.status === 'completed') {
        const next = { ...project, generation: { ...record, invocationId: job.id } };
        onChange(next);
        if (!(await persist(next))) {
          setWarning('任务已完成，但任务编号未能保存；请在此页面下载生成的视频。');
        }
        await complete(job);
        return;
      }
      const next = { ...project, generation: { ...record, invocationId: job.id } };
      onChange(next);
      if (!(await persist(next))) {
        setWarning('任务已提交，但任务编号未能保存；请保持窗口打开，完成后在此页面下载。');
      }
      setPhase('polling');
      setMessage({ tone: 'info', text: '已提交，正在等待生成结果…' });
      await poll(job.id, record.modelId, abort);
    } catch (error) {
      if (abort.signal.aborted) return;
      setPhase('idle');
      if (error instanceof OfficialVideoJobFailedError) {
        // The submission response itself was a validated failed job. Keep the
        // server-confirmed invocation id as provenance, and never fall through
        // to the uncertain-retry path that would submit again.
        const invocationId = error.invocationId ?? record.invocationId;
        const next =
          invocationId && invocationId !== record.invocationId
            ? { ...project, generation: { ...record, invocationId } }
            : null;
        if (next) onChange(next);
        setReturnedFromFailure(false);
        setMessage(null);
        setJobFailure(definitiveFailureText(error.code));
        if (next && !(await persist(next))) {
          setWarning('任务已结束，但任务编号未能保存；可返回表单后重新生成。');
        }
        return;
      }
      if (isInsufficientBalance(error)) {
        setMessage({ tone: 'error', text: videoErrorMessage(error) });
        return;
      }
      if (isUncertainSubmission(error)) {
        setMessage({
          tone: 'error',
          text: '提交结果未知，可能已开始生成。使用原请求重试不会重复扣费。',
        });
        return;
      }
      setMessage({ tone: 'error', text: videoErrorMessage(error) });
    }
  }

  async function startGeneration() {
    if (locked) return;
    if (catalog.status !== 'ready' || !catalog.models.length) {
      setMessage({ tone: 'error', text: '当前没有可用的视频生成模型。' });
      return;
    }
    if (!modelId || !modelAvailable) {
      setMessage({ tone: 'error', text: '请选择一个可用的视频生成模型。' });
      return;
    }
    const text = prompt.trim();
    if (!text) {
      setMessage({ tone: 'error', text: '请填写画面描述后再开始生成。' });
      return;
    }
    const seconds = Number(duration);
    if (
      !Number.isSafeInteger(seconds) ||
      seconds < VIDEO_DURATION_MIN ||
      seconds > VIDEO_DURATION_MAX
    ) {
      setMessage({ tone: 'error', text: '时长须为 4 至 15 秒的整数。' });
      return;
    }
    const settings: GenerationSettings = {
      durationSeconds: seconds,
      resolution,
      aspectRatio,
      generateAudio,
    };
    setReturnedFromFailure(false);
    const record: GenerationRecord = {
      idempotencyKey: newId(),
      modelId,
      input: { text, video: settings, hadFirstFrame: !!firstFrame },
      invocationId: null,
      submittedAt: new Date().toISOString(),
    };
    const next = { ...project, generation: record };
    setPhase('submitting');
    setJobFailure('');
    setMessage({ tone: 'info', text: '正在保存生成请求…' });
    onChange(next);
    if (!(await persist(next))) {
      setPhase('idle');
      setMessage({
        tone: 'error',
        text: '生成请求未能保存，请检查网络或保存状态后重试。',
      });
      return;
    }
    await submitRecord(record);
  }

  async function retrySubmission() {
    if (!saved || saved.invocationId) return;
    if (catalog.status === 'ready' && !catalog.models.some((m) => m.id === saved.modelId)) {
      setMessage({
        tone: 'error',
        text: '原生成模型当前不可用，请放弃此请求并重新选择模型。',
      });
      return;
    }
    if (!(await persist(project))) {
      setMessage({
        tone: 'error',
        text: '生成请求未能保存，请检查网络或保存状态后重试。',
      });
      return;
    }
    setJobFailure('');
    setReturnedFromFailure(false);
    await submitRecord(saved);
  }

  function resumeJob() {
    const invocationId = saved?.invocationId;
    if (!invocationId) return;
    const abort = jobController();
    setPhase('polling');
    setJobFailure('');
    setMessage({ tone: 'info', text: '正在使用已保存的任务编号继续查询…' });
    void poll(invocationId, saved.modelId, abort);
  }

  async function discardJob() {
    // Never drop a pending idempotency key while its submission may still be
    // in flight: the server could already have accepted (and charged) it, and
    // losing the key would turn the next attempt into a fresh charge.
    if (phase === 'submitting') {
      setMessage({ tone: 'info', text: '正在提交生成请求，请等待提交结果后再操作。' });
      return;
    }
    controller.current?.abort();
    const hadResult = !!result;
    const next = { ...project, generation: null };
    onChange(next);
    setPhase('idle');
    setJobFailure('');
    setReturnedFromFailure(false);
    setResult(null);
    releaseUrl(resultUrl.current);
    resultUrl.current = null;
    setMessage({
      tone: 'info',
      text: hadResult
        ? '已清除生成结果，可以修改设置后开始新的生成。'
        : saved?.invocationId
          ? '已停止跟踪该任务；服务端可能仍在生成，但不会重复扣费。'
          : '已放弃原生成请求，可以修改内容后重新生成。',
    });
    if (!(await persist(next))) {
      setMessage({
        tone: 'error',
        text: '无法保存放弃操作，刷新后可能仍显示原请求。',
      });
    }
  }

  // A definitively failed job cannot be recovered by polling again. Return to
  // the form with the frozen prompt/model/settings intact; the explicit
  // "开始生成" click remains the only thing that can submit and charge again.
  async function returnToFormAfterFailure() {
    if (phase === 'submitting' || phase === 'polling') return;
    controller.current?.abort();
    if (saved) {
      setModelId(saved.modelId);
      setPrompt(saved.input.text);
      setDuration(String(saved.input.video.durationSeconds));
      setResolution(saved.input.video.resolution);
      setAspectRatio(saved.input.video.aspectRatio);
      setGenerateAudio(saved.input.video.generateAudio);
    }
    const next = { ...project, generation: null };
    onChange(next);
    setPhase('idle');
    setJobFailure('');
    setReturnedFromFailure(true);
    setResult(null);
    releaseUrl(resultUrl.current);
    resultUrl.current = null;
    setMessage({
      tone: 'info',
      text: '已回到生成设置，描述、模型和设置均已保留。',
    });
    if (!(await persist(next))) {
      setMessage({
        tone: 'error',
        text: '无法保存返回表单操作，刷新后可能仍显示原任务。',
      });
    }
  }

  async function handleFrame(file: File | undefined) {
    if (!file) return;
    setFrameBusy(true);
    setMessage(null);
    try {
      const frame = await inspectFirstFrame(file);
      setFirstFrame(frame);
      setAspectRatio(frame.aspectRatio);
    } catch (error) {
      setMessage({ tone: 'error', text: messageText(error, '无法读取首帧图片。') });
    } finally {
      setFrameBusy(false);
    }
  }

  function downloadResult() {
    if (!result) return;
    const fileName = exportFileName(project.title, 'video/mp4');
    saveBlobDownload(result.blob, fileName);
    setMessage({ tone: 'ok', text: `已下载 ${fileName}。` });
  }

  const noModels = catalog.status === 'ready' && catalog.models.length === 0;
  const formDisabled = phase === 'submitting' || phase === 'polling' || hasJob;

  return (
    <div className="vg-generate">
      <header className="vg-generate-head">
        <div>
          <h2>文本 / 首帧生成</h2>
          <p>选择企业已启用的视频模型，提交描述或首帧图片生成 MP4。</p>
        </div>
        <span className="vg-cost-note">生成将使用企业模型额度</span>
      </header>

      {message && (
        <div
          className={'vg-notice is-' + message.tone}
          role={message.tone === 'error' ? 'alert' : 'status'}
        >
          <p>{message.text}</p>
        </div>
      )}
      {warning && (
        <div className="vg-info-bar" role="status">
          <p>{warning}</p>
        </div>
      )}

      <div className="vg-generate-layout">
        <section className="vg-generate-form" aria-label="生成设置">
          {catalog.status === 'loading' && <p role="status">正在加载视频模型…</p>}
          {catalog.status === 'error' && (
            <div className="vg-form-error">
              <p role="alert">无法加载视频模型：{catalog.message}</p>
              <button type="button" onClick={retryModels}>
                <RefreshCw size={15} aria-hidden="true" /> 重新加载模型
              </button>
            </div>
          )}
          {noModels && (
            <p className="vg-form-empty" role="status">
              当前企业没有启用支持视频生成的模型。请联系管理员在模型配置中启用。
            </p>
          )}

          <label>
            <span>生成模型</span>
            <select
              value={modelId}
              disabled={formDisabled || catalog.status !== 'ready' || !catalog.models.length}
              onChange={(event) => setModelId(event.currentTarget.value)}
            >
              {catalog.models.map((model) => (
                <option key={model.id} value={model.id}>
                  {model.displayName}
                </option>
              ))}
            </select>
          </label>

          <label>
            <span>
              画面描述{' '}
              <small>
                {prompt.length}/{MAX_PROMPT}
              </small>
            </span>
            <textarea
              rows={6}
              value={prompt}
              maxLength={MAX_PROMPT}
              disabled={formDisabled}
              placeholder="描述主体、动作、场景与镜头运动，例如：清晨的办公室，镜头缓慢推近窗边的咖啡杯。"
              onChange={(event) => setPrompt(event.currentTarget.value)}
            />
          </label>

          <div className="vg-option-grid">
            <label>
              <span>时长（秒，4–15）</span>
              <input
                type="number"
                min={VIDEO_DURATION_MIN}
                max={VIDEO_DURATION_MAX}
                step={1}
                value={duration}
                disabled={formDisabled}
                onChange={(event) => setDuration(event.currentTarget.value)}
              />
            </label>
            <label>
              <span>分辨率</span>
              <select
                value={resolution}
                disabled={formDisabled}
                onChange={(event) => setResolution(event.currentTarget.value as Resolution)}
              >
                {RESOLUTIONS.map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>画幅比例</span>
              <select
                value={aspectRatio}
                disabled={formDisabled || !!firstFrame}
                onChange={(event) => setAspectRatio(event.currentTarget.value as AspectRatio)}
              >
                {ASPECT_RATIOS.map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {firstFrame && (
            <p className="vg-field-hint">
              首帧比例自动识别为 {firstFrame.aspectRatio}，画幅已按图片锁定。
            </p>
          )}

          <label className="vg-check">
            <input
              type="checkbox"
              checked={generateAudio}
              disabled={formDisabled}
              onChange={(event) => setGenerateAudio(event.currentTarget.checked)}
            />
            <span>生成音频</span>
          </label>

          <div className="vg-first-frame">
            <div className="vg-section-head">
              <h3>首帧图（可选）</h3>
              <span>JPEG / PNG / WebP，不超过 4 MB</span>
            </div>
            <input
              ref={frameInput}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              className="vg-file-input"
              aria-label="选择首帧图片"
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = '';
                void handleFrame(file);
              }}
            />
            {firstFrame ? (
              <div className="vg-frame-preview">
                <img src={firstFrame.dataUrl} alt="首帧图片预览" />
                <div>
                  <strong>{firstFrame.name}</strong>
                  <p>
                    {firstFrame.width} × {firstFrame.height} · 比例 {firstFrame.aspectRatio}
                  </p>
                  <button type="button" disabled={formDisabled} onClick={() => setFirstFrame(null)}>
                    <X size={15} aria-hidden="true" /> 移除首帧
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                className="vg-frame-pick"
                disabled={formDisabled || frameBusy}
                onClick={() => frameInput.current?.click()}
              >
                <ImagePlus size={16} aria-hidden="true" />
                {frameBusy ? '正在读取图片…' : '选择首帧图片'}
              </button>
            )}
          </div>

          <button
            type="button"
            ref={startRef}
            className="vg-primary vg-generate-button"
            aria-describedby={returnedFromFailure ? creditHintId : undefined}
            disabled={
              formDisabled ||
              catalog.status !== 'ready' ||
              !catalog.models.length ||
              !modelAvailable
            }
            onClick={() => void startGeneration()}
          >
            <Sparkles size={16} aria-hidden="true" /> 开始生成
          </button>
          {returnedFromFailure && (
            <p id={creditHintId} className="vg-new-credit">
              再次点击“开始生成”才会提交新的请求并消耗企业额度。
            </p>
          )}
          <p className="vg-help">
            仅在点击后提交请求；任务编号随项目保存，刷新后可继续查询，不会重新扣费。
          </p>
          {waiting && (
            <p className="vg-waiting" role="status">
              {waiting}
            </p>
          )}
        </section>

        <aside className="vg-job-panel" aria-label="生成任务">
          {result ? (
            <>
              <div className="vg-section-head">
                <h2>生成结果</h2>
                <span>
                  {result.video.resolution} · {result.video.aspectRatio} ·{' '}
                  {result.video.durationSeconds.toFixed(1)} 秒
                </span>
              </div>
              <video
                className="vg-result-video"
                src={result.url}
                controls
                playsInline
                preload="metadata"
                aria-label="生成的视频"
              />
              <div className="vg-job-actions">
                <button type="button" className="vg-primary" onClick={downloadResult}>
                  <Download size={15} aria-hidden="true" /> 下载视频
                </button>
                <button type="button" onClick={() => void discardJob()}>
                  生成新视频
                </button>
              </div>
            </>
          ) : saved ? (
            <>
              <div className="vg-section-head">
                <h2>{jobFailure || saved.invocationId ? '生成任务' : '待提交请求'}</h2>
                <span>
                  {jobFailure
                    ? '任务已结束'
                    : saved.invocationId
                      ? '已保存任务编号'
                      : '相同请求重试不重复扣费'}
                </span>
              </div>
              <dl className="vg-job-facts">
                <div>
                  <dt>模型</dt>
                  <dd>
                    {catalog.models.find((m) => m.id === saved.modelId)?.displayName ??
                      saved.modelId}
                  </dd>
                </div>
                <div>
                  <dt>设置</dt>
                  <dd>
                    {saved.input.video.durationSeconds} 秒 · {saved.input.video.resolution} ·{' '}
                    {saved.input.video.aspectRatio}
                  </dd>
                </div>
                <div>
                  <dt>描述</dt>
                  <dd>{saved.input.text}</dd>
                </div>
                {saved.input.hadFirstFrame && (
                  <div>
                    <dt>首帧</dt>
                    <dd>{firstFrame ? '图片已重新附上' : '需重新选择首帧图片'}</dd>
                  </div>
                )}
              </dl>
              {jobFailure ? (
                <div
                  className="vg-job-terminal"
                  role="alert"
                  tabIndex={-1}
                  ref={terminalRef}
                  aria-labelledby="vg-job-terminal-title"
                >
                  <h3 id="vg-job-terminal-title">生成任务失败</h3>
                  <p>{jobFailure}</p>
                  <p className="vg-job-terminal-hint">
                    任务已结束，不会继续生成或再次扣费。返回表单后可修改设置，但需再次点击“开始生成”确认新的请求。
                  </p>
                  <div className="vg-job-actions">
                    <button
                      type="button"
                      className="vg-primary"
                      onClick={() => void returnToFormAfterFailure()}
                    >
                      <RefreshCw size={15} aria-hidden="true" /> 返回表单重新生成
                    </button>
                  </div>
                </div>
              ) : saved.invocationId ? (
                <>
                  <p className="vg-job-status" role="status">
                    {phase === 'polling'
                      ? '正在按已保存的任务编号查询进度…'
                      : phase === 'submitting'
                        ? '正在提交…'
                        : '点击继续获取结果即可恢复进度，不会再次提交或扣费。'}
                  </p>
                  <div className="vg-job-actions">
                    <button
                      type="button"
                      className="vg-primary"
                      disabled={phase === 'polling' || phase === 'submitting'}
                      onClick={resumeJob}
                    >
                      <RefreshCw size={15} aria-hidden="true" /> 继续获取结果
                    </button>
                    <button type="button" onClick={() => void discardJob()}>
                      停止跟踪任务
                    </button>
                  </div>
                </>
              ) : (
                <>
                  {saved.input.hadFirstFrame && !firstFrame && (
                    <p className="vg-field-hint">
                      刷新后首帧图片不会保留，请重新选择同一张图片再重试。
                    </p>
                  )}
                  <div className="vg-job-actions">
                    <button
                      type="button"
                      className="vg-primary"
                      disabled={
                        phase === 'submitting' || (saved.input.hadFirstFrame && !firstFrame)
                      }
                      onClick={() => void retrySubmission()}
                    >
                      <Upload size={15} aria-hidden="true" /> 使用原请求重试
                    </button>
                    <button
                      type="button"
                      disabled={phase === 'submitting'}
                      onClick={() => void discardJob()}
                    >
                      放弃请求并修改
                    </button>
                  </div>
                </>
              )}
            </>
          ) : (
            <>
              <div className="vg-section-head">
                <h2>生成任务</h2>
                <span>本地预览与下载</span>
              </div>
              <p className="vg-job-placeholder">
                生成完成后，这里会播放真实的 MP4
                文件并提供下载。任务编号会随项目保存，刷新后可以继续查询。
              </p>
              <ul className="vg-job-steps">
                <li>1. 选择企业模型并填写描述。</li>
                <li>2. 点击“开始生成”后才提交请求。</li>
                <li>3. 按 Retry-After 查询进度，完成后本地解码预览。</li>
              </ul>
            </>
          )}
        </aside>
      </div>
    </div>
  );
}
