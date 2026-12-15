import { api, ApiError } from '../../api/client';
import {
  ASPECT_RATIOS,
  RESOLUTIONS,
  VIDEO_DURATION_MAX,
  VIDEO_DURATION_MIN,
  type AspectRatio,
  type GenerationSnapshot,
  type Resolution,
} from './project';

export type OfficialVideoModel = {
  id: string;
  displayName: string;
  enabled: boolean;
  capabilities: string[];
};

export type OfficialVideoMedia = {
  mediaType: 'video/mp4';
  data: string;
  video: {
    durationSeconds: number;
    resolution: Resolution;
    aspectRatio: string;
  };
};

export type OfficialVideoJob = {
  id: string;
  model: string;
  capability: 'video_generation';
  status: 'running' | 'completed';
  retryAfterSeconds?: number;
  result?: OfficialVideoMedia;
};

export type OfficialVideoInput = {
  text: string;
  video: {
    durationSeconds: number;
    resolution: Resolution;
    aspectRatio: AspectRatio;
    generateAudio: boolean;
  };
  attachments?: { name: string; mimeType: string; data: string }[];
};

/**
 * The shared client gains these methods on the official-model branch. Keeping
 * the surface structural lets this app be built and tested independently while
 * still calling the exact shared API names and arguments.
 */
export type OfficialVideoApi = {
  listOfficialModels(
    token: string,
    orgId: string,
    signal?: AbortSignal,
  ): Promise<{ models: OfficialVideoModel[] }>;
  submitOfficialVideo(
    token: string,
    orgId: string,
    modelId: string,
    input: OfficialVideoInput,
    idempotencyKey: string,
    signal?: AbortSignal,
  ): Promise<OfficialVideoJob>;
  getOfficialVideo(
    token: string,
    orgId: string,
    invocationId: string,
    signal?: AbortSignal,
  ): Promise<OfficialVideoJob>;
};

export function videoGenerationApi(): OfficialVideoApi {
  return api as unknown as OfficialVideoApi;
}

function text(value: unknown, max: number, required = false): value is string {
  return typeof value === 'string' && value.length <= max && (!required || !!value.trim());
}

function decodeModel(value: unknown): OfficialVideoModel {
  if (!value || typeof value !== 'object') throw new Error('模型列表格式有误。');
  const model = value as Partial<OfficialVideoModel>;
  if (
    !text(model.id, 160, true) ||
    !text(model.displayName, 120, true) ||
    typeof model.enabled !== 'boolean' ||
    !Array.isArray(model.capabilities) ||
    !model.capabilities.every((item) => typeof item === 'string')
  ) {
    throw new Error('模型列表格式有误。');
  }
  return {
    id: model.id,
    displayName: model.displayName,
    enabled: model.enabled,
    capabilities: [...model.capabilities],
  };
}

export function decodeModelCatalog(payload: unknown): OfficialVideoModel[] {
  if (!payload || typeof payload !== 'object') throw new Error('模型列表格式有误。');
  const { models } = payload as { models?: unknown };
  if (!Array.isArray(models)) throw new Error('模型列表格式有误。');
  const decoded = models.map(decodeModel);
  if (new Set(decoded.map((model) => model.id)).size !== decoded.length) {
    throw new Error('模型列表包含重复编号。');
  }
  return decoded;
}

function decodeMedia(value: unknown): OfficialVideoMedia {
  if (!value || typeof value !== 'object') throw new Error('生成结果缺少视频数据。');
  const media = value as Partial<OfficialVideoMedia>;
  const video = media.video as Partial<OfficialVideoMedia['video']> | undefined;
  if (
    media.mediaType !== 'video/mp4' ||
    !text(media.data, 400_000_000, true) ||
    !video ||
    typeof video.durationSeconds !== 'number' ||
    !Number.isFinite(video.durationSeconds) ||
    video.durationSeconds <= 0 ||
    !RESOLUTIONS.includes(video.resolution as Resolution) ||
    !text(video.aspectRatio, 20, true)
  ) {
    throw new Error('生成结果格式有误，无法播放。');
  }
  return {
    mediaType: 'video/mp4',
    data: media.data,
    video: {
      durationSeconds: video.durationSeconds,
      resolution: video.resolution as Resolution,
      aspectRatio: video.aspectRatio,
    },
  };
}

export function decodeVideoJob(payload: unknown): OfficialVideoJob {
  if (!payload || typeof payload !== 'object') throw new Error('视频服务返回了无法识别的结果。');
  const job = payload as Partial<OfficialVideoJob>;
  if (
    !text(job.id, 200, true) ||
    !text(job.model, 160, true) ||
    job.capability !== 'video_generation' ||
    (job.status !== 'running' && job.status !== 'completed') ||
    (job.retryAfterSeconds !== undefined &&
      (typeof job.retryAfterSeconds !== 'number' ||
        !Number.isFinite(job.retryAfterSeconds) ||
        job.retryAfterSeconds < 0))
  ) {
    throw new Error('视频服务返回了无法识别的结果。');
  }
  if (job.status === 'completed' && !job.result) {
    throw new Error('生成任务已完成，但未返回视频文件。');
  }
  const decoded: OfficialVideoJob = {
    id: job.id,
    model: job.model,
    capability: 'video_generation',
    status: job.status,
  };
  if (job.retryAfterSeconds !== undefined) decoded.retryAfterSeconds = job.retryAfterSeconds;
  if (job.result) decoded.result = decodeMedia(job.result);
  return decoded;
}

export function isEnabledVideoModel(model: OfficialVideoModel): boolean {
  return model.enabled && model.capabilities.includes('video_generation');
}

export function inputFromSnapshot(
  snapshot: GenerationSnapshot,
  firstFrame: { name: string; mimeType: string; data: string } | null,
): OfficialVideoInput {
  const video = { ...snapshot.video };
  if (video.durationSeconds < VIDEO_DURATION_MIN) video.durationSeconds = VIDEO_DURATION_MIN;
  if (video.durationSeconds > VIDEO_DURATION_MAX) video.durationSeconds = VIDEO_DURATION_MAX;
  if (!RESOLUTIONS.includes(video.resolution)) video.resolution = '768P';
  if (!ASPECT_RATIOS.includes(video.aspectRatio)) video.aspectRatio = '16:9';
  return {
    text: snapshot.text,
    video,
    ...(snapshot.hadFirstFrame && firstFrame
      ? {
          attachments: [
            { name: firstFrame.name, mimeType: firstFrame.mimeType, data: firstFrame.data },
          ],
        }
      : {}),
  };
}

export function videoErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 402) return '账户余额不足，无法生成视频。请联系管理员充值后重试。';
    if (error.status === 401) return '登录已过期，请重新登录。';
    if (error.status === 403) return '当前账号无权使用视频生成。';
    if (error.status === 404) return '生成任务不存在或已过期。';
    if (error.status === 413) return '提交内容过大，请缩短描述或更换首帧图片。';
    if (error.message) return error.message;
  }
  if (error instanceof Error && error.message && !(error instanceof TypeError)) {
    return error.message;
  }
  return '视频服务暂时不可用，请检查网络后重试。';
}

export function isInsufficientBalance(error: unknown): boolean {
  return error instanceof ApiError && error.status === 402;
}

/**
 * A submission is uncertain when the request may have reached the server even
 * though no receipt was observed. Retrying it with the same idempotency key and
 * frozen input is safe and must not be treated as a fresh charge.
 */
export function isUncertainSubmission(error: unknown): boolean {
  if (error instanceof ApiError) {
    return [408, 409, 425, 429].includes(error.status) || error.status >= 500;
  }
  return !(error instanceof DOMException && error.name === 'AbortError');
}

export function isTerminalPollError(error: unknown): boolean {
  return error instanceof ApiError && [401, 402, 403, 404, 413].includes(error.status);
}
