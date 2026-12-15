import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ApiError, api } from '../../api/client';
import type {
  OfficialModelCatalogItem,
  OfficialTranscriptionInvocation,
} from '../../api/modelOperations';
import { useSessionStore } from '../../session/sessionStore';
import { officialAppGrant } from '../../shell/appRegistry';
import { newId } from '../../shell/id';
import { transcriptIssue } from './meeting';
import { meetingAppId } from './manifest';

const MAX_TRANSCRIPTION_BYTES = 12 * 1024 * 1024;
const waves = ['audio/wav', 'audio/wave', 'audio/x-wav', 'audio/vnd.wave'];
const rates = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 6 });
const priceUnits: Record<string, string> = { minute: '分钟', call: '次' };

type Attempt = {
  key: string;
  model: string;
  name: string;
  fingerprint: string;
  id?: string;
  nextPollAt?: number;
};
type Preview = { text: string; pointsMicros?: number };
type Completed = Extract<OfficialTranscriptionInvocation, { status: 'completed' }>;

function loadAttempt(key: string): Attempt | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(key) ?? 'null') as Attempt | null;
    if (
      value &&
      typeof value.key === 'string' &&
      typeof value.model === 'string' &&
      typeof value.name === 'string' &&
      typeof value.fingerprint === 'string' &&
      (value.id === undefined || typeof value.id === 'string') &&
      (value.nextPollAt === undefined || Number.isFinite(value.nextPollAt))
    ) {
      return value;
    }
  } catch {
    // A browser can disable storage. The attempt is also kept in memory.
  }
  return null;
}

function validModels(models: OfficialModelCatalogItem[]) {
  return models
    .filter((model) => model.enabled && model.capabilities.includes('transcription'))
    .map((model) => ({
      ...model,
      prices: model.prices.filter((price) => price.capability === 'transcription'),
    }))
    .filter(
      ({ prices }) =>
        prices.length &&
        prices.every(
          ({ unit, pointsMicros }) =>
            Object.hasOwn(priceUnits, unit) &&
            Number.isSafeInteger(pointsMicros) &&
            pointsMicros >= 0,
        ),
    );
}

function audioIssue(file: File | null) {
  if (!file) return '';
  if (file.size > MAX_TRANSCRIPTION_BYTES) return '官方转写最多接收 12 MiB 的 WAV 文件。';
  if (!file.size) return '请选择包含录音内容的 WAV 文件。';
  if (!waves.includes(file.type) && (file.type || !/\.wav$/i.test(file.name))) {
    return '官方转写支持 WAV。可继续试听当前音频，或选择 WAV 文件提交转写。';
  }
  return '';
}

function readAudio(file: File, signal: AbortSignal) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    const abort = () => reader.abort();
    reader.onloadend = () => signal.removeEventListener('abort', abort);
    reader.onload = () => {
      const result = String(reader.result);
      resolve(result.slice(result.indexOf(',') + 1));
    };
    reader.onerror = () => reject(new Error('无法读取音频文件。'));
    reader.onabort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    reader.readAsDataURL(file);
  });
}

async function fingerprintAudio(file: File, data: string) {
  const hash = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(file.name + '\n' + data),
  );
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function waitUntil(time: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const abort = () => {
      window.clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = window.setTimeout(
      () => {
        signal.removeEventListener('abort', abort);
        resolve();
      },
      Math.min(3_600_000, Math.max(0, time - Date.now())),
    );
    signal.addEventListener('abort', abort, { once: true });
  });
}

export function MeetingTranscription({
  file,
  hasDraft,
  onUse,
}: {
  file: File | null;
  hasDraft: boolean;
  onUse: (text: string) => void;
}) {
  // The editor is keyed by the signed-in official app scope.
  const [{ token, user }] = useState(useSessionStore.getState);
  const storageKey = 'qiyao:meeting:transcription:' + JSON.stringify([user?.orgId, user?.id]);
  const [attempt, setAttempt] = useState(() => loadAttempt(storageKey));
  const [catalog, setCatalog] = useState<OfficialModelCatalogItem[] | null>(null);
  const [catalogError, setCatalogError] = useState(false);
  const [catalogVersion, setCatalogVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const controller = useRef<AbortController | null>(null);
  const issue = audioIssue(file);
  const shouldLoadCatalog = Boolean(file && !issue && !attempt?.id);
  const model = attempt
    ? catalog?.find(({ id }) => id === attempt.model)
    : (catalog?.find((item) => item.default) ?? catalog?.[0]);

  useLayoutEffect(() => () => controller.current?.abort(), []);

  useEffect(() => {
    if (!token || !user || !shouldLoadCatalog) return;
    const load = new AbortController();
    void api
      .listOfficialModels(token, user.orgId, load.signal)
      .then(({ models }) => {
        if (!load.signal.aborted) {
          setCatalog(validModels(models));
          setCatalogError(false);
        }
      })
      .catch(() => {
        if (!load.signal.aborted) setCatalogError(true);
      });
    return () => load.abort();
  }, [token, user, shouldLoadCatalog, catalogVersion]);

  function keep(next: Attempt | null) {
    setAttempt(next);
    try {
      if (next) sessionStorage.setItem(storageKey, JSON.stringify(next));
      else sessionStorage.removeItem(storageKey);
    } catch {
      // The current window can still retry with its in-memory copy.
    }
  }

  function current(signal?: AbortSignal) {
    const session = useSessionStore.getState();
    const install = session.apps.find((app) => app.id === meetingAppId);
    return (
      !signal?.aborted &&
      session.status === 'signedIn' &&
      session.token === token &&
      session.user?.id === user?.id &&
      session.user?.orgId === user?.orgId &&
      install &&
      officialAppGrant(install)
    );
  }

  function review(result: Completed) {
    setPreview({ text: result.result.text, pointsMicros: result.pointsMicros });
  }

  function forgetAttempt() {
    keep(null);
    setError('');
    setPreview(null);
  }

  async function run() {
    if (!token || !user || !current() || controller.current) return;
    if (!attempt?.id && (!file || issue || !model)) return;
    const task = new AbortController();
    const { signal } = task;
    controller.current = task;
    setBusy(true);
    setError('');
    let job = attempt;
    try {
      let result: OfficialTranscriptionInvocation;
      if (job?.id) {
        await waitUntil(job.nextPollAt ?? 0, signal);
        if (!current(signal)) return;
        result = await api.getOfficialTranscription(token, user.orgId, job.model, job.id, signal);
      } else if (file && model) {
        const data = await readAudio(file, signal);
        if (!current(signal)) return;
        const fingerprint = await fingerprintAudio(file, data);
        if (!current(signal)) return;
        if (job && fingerprint !== job.fingerprint) {
          setError('请选择上次提交的同一个 WAV 文件，再重试该任务。');
          return;
        }
        job ??= { key: newId(), model: model.id, name: file.name, fingerprint };
        const safeName =
          new TextEncoder().encode(file.name).byteLength <= 100 && !/[/\\"\r\n]/.test(file.name)
            ? file.name
            : 'meeting-audio.wav';
        keep(job);
        result = await api.submitOfficialTranscription(
          token,
          user.orgId,
          job.model,
          { attachments: [{ name: safeName, mimeType: 'audio/wav', data }] },
          job.key,
          signal,
        );
      } else {
        return;
      }

      while (current(signal) && result.status === 'running') {
        const { id, retryAfterSeconds } = result;
        const nextPollAt = Date.now() + retryAfterSeconds * 1000;
        job = { ...job, id, nextPollAt };
        keep(job);
        await waitUntil(nextPollAt, signal);
        if (!current(signal)) return;
        result = await api.getOfficialTranscription(token, user.orgId, job.model, id, signal);
      }
      if (!current(signal)) return;
      if (result.status === 'completed') {
        keep({ ...job, id: result.id, nextPollAt: undefined });
        review(result);
      } else if (result.status === 'failed') {
        keep(null);
        setError('转写未完成。可检查录音后重新提交。');
      }
    } catch (failure) {
      if (!current(signal)) return;
      if (failure instanceof ApiError && failure.status === 402) {
        keep(null);
        setError('账户点数不足，转写未提交。');
      } else if (
        !job?.id &&
        failure instanceof ApiError &&
        [400, 413, 422].includes(failure.status)
      ) {
        keep(null);
        setError('转写服务无法处理这段录音。请检查 WAV 格式、大小和时长。');
      } else {
        setError(
          job?.id ? '暂时无法查看转写结果，可以继续查看。' : '暂时无法确认提交结果，请重试。',
        );
      }
    } finally {
      if (controller.current === task) controller.current = null;
      if (current(signal)) setBusy(false);
    }
  }

  if (!file && !attempt && !preview) return null;
  const previewIssue = preview && transcriptIssue(preview.text);
  return (
    <div className="meeting-transcription">
      {preview ? (
        <section className="meeting-transcription-preview" aria-label="转写结果预览">
          <h3>转写结果预览</h3>
          {typeof preview.pointsMicros === 'number' && (
            <p>本次消耗 {rates.format(preview.pointsMicros / 1_000_000)} 点</p>
          )}
          <pre tabIndex={0} aria-label="转写文字稿">
            {preview.text}
          </pre>
          {previewIssue && <p role="alert">{previewIssue}</p>}
          {hasDraft && <p>采用后将替换当前原文并重新整理议题、决定和行动项。</p>}
          <div className="meeting-audio-actions">
            <button
              type="button"
              className="meeting-primary"
              disabled={Boolean(previewIssue)}
              onClick={() => {
                onUse(preview.text);
                forgetAttempt();
              }}
            >
              采用文字稿并重新整理
            </button>
            <button type="button" onClick={forgetAttempt}>
              丢弃转写结果
            </button>
          </div>
        </section>
      ) : (
        <>
          {attempt?.id ? (
            <p role="status">
              {busy ? `正在转写${attempt.name}…` : `待查看转写结果 · ${attempt.name}`}
            </p>
          ) : (
            <>
              <h3>官方转写</h3>
              {issue && <p role="status">{issue}</p>}
              {model && (
                <p>
                  <strong>{model.displayName}</strong>
                  {' · '}
                  {model.prices
                    .map(
                      ({ pointsMicros, unit }) =>
                        `${rates.format(pointsMicros / 1_000_000)} 点/${priceUnits[unit]}`,
                    )
                    .join(' + ')}
                </p>
              )}
              {model && <p>提交后会发送所选 WAV 音频并按公开价格扣点。</p>}
              {shouldLoadCatalog && !catalog && !catalogError && (
                <p role="status">正在获取转写价格…</p>
              )}
              {shouldLoadCatalog && catalog && !model && <p>当前没有可用的官方转写模型。</p>}
              {attempt && !file && <p>请选择上次提交的录音 {attempt.name}，再重试该任务。</p>}
              {catalogError && shouldLoadCatalog && (
                <button
                  type="button"
                  onClick={() => {
                    setCatalogError(false);
                    setCatalogVersion((value) => value + 1);
                  }}
                >
                  重新获取转写价格
                </button>
              )}
            </>
          )}
          {error && (
            <p className="meeting-transcription-error" role="alert">
              {error}
            </p>
          )}
          <div className="meeting-audio-actions">
            <button
              type="button"
              className="meeting-primary"
              disabled={busy || (!attempt?.id && (!file || Boolean(issue) || !model))}
              onClick={() => void run()}
            >
              {attempt?.id
                ? '继续查看转写'
                : attempt && !busy
                  ? '重试提交转写'
                  : busy
                    ? '正在提交转写…'
                    : '提交音频转写'}
            </button>
            {attempt && !busy && (
              <button type="button" onClick={forgetAttempt}>
                移除待查看记录
              </button>
            )}
          </div>
          {attempt && !busy && (
            <p>移除记录后将无法从此处查看原任务，已提交的任务仍可能完成并扣点。</p>
          )}
        </>
      )}
    </div>
  );
}
