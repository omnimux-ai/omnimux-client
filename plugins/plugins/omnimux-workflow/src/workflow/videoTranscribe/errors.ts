import { formatFfmpegInstallHint } from '../ffmpegHint.ts';
import { createWorkflowLogger } from '../execution/logger.ts';
import { WorkflowStoreError } from '../workspace/WorkflowStoreError.ts';

const logger = createWorkflowLogger('video-transcribe');

export class VideoTranscribeError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status = 500) {
    super(message);
    this.name = 'VideoTranscribeError';
    this.code = code;
    this.status = status;
  }
}

const KNOWN_ERROR_MAP: Readonly<Record<string, [string, number, string]>> = {
  'ffmpeg-missing': ['ffmpeg-missing', 503, formatFfmpegInstallHint()],
  'video-timeout': ['timeout', 504, '视频转文字处理超时，请重试'],
  'video-canceled': ['canceled', 502, '视频转文字处理已取消'],
  'omnimux-aborted': ['canceled', 502, '视频转文字处理已取消'],
  'quota-exceeded': ['quota-exceeded', 429, '语音识别配额已耗尽，请检查账户额度后重试'],
  'needs-omnimux': ['needs-provider', 503, '语音转写服务不可用，请检查中枢配置'],
  'channel-unavailable': ['needs-provider', 503, '语音转写通道暂不可用，请稍后重试'],
  'needs-provider': ['needs-provider', 503, '语音转写服务未注入，请启用中枢 speechToText 服务'],
  'video-invalid-input': ['invalid-request', 400, '视频转文字请求参数无效'],
};

const STORE_ERROR_MAP: Readonly<Record<string, [string, number, string]>> = {
  'workspace-not-found': ['workspace-not-found', 404, '工作区不存在'],
  'not-found': ['workspace-not-found', 404, '工作区不存在'],
  'project-not-found': ['video-not-found', 404, '未找到指定视频文件'],
  'invalid-id': ['invalid-id', 400, '工作区标识无效'],
  'not-a-file': ['path-denied', 400, '视频路径必须指向常规文件'],
};

export function videoTranscribeFailure(error: unknown): {
  status: number;
  body: { ok: false; error: string; code: string; message: string };
} {
  if (error instanceof VideoTranscribeError) {
    return {
      status: error.status,
      body: { ok: false, error: error.code, code: error.code, message: error.message },
    };
  }

  const errName = error instanceof Error ? error.name : '';
  if (errName === 'AbortError') {
    return {
      status: 502,
      body: { ok: false, error: 'canceled', code: 'canceled', message: '视频转文字处理已取消' },
    };
  }

  if (error instanceof WorkflowStoreError || errName === 'WorkflowStoreError') {
    const rawCode =
      error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string'
        ? (error as { code: string }).code
        : '';
    const mappedStore = rawCode && Object.hasOwn(STORE_ERROR_MAP, rawCode) ? STORE_ERROR_MAP[rawCode] : undefined;
    if (mappedStore) {
      const [code, status, message] = mappedStore;
      return { status, body: { ok: false, error: code, code, message } };
    }
    logger.warn('video transcribe store error', { rawCode: rawCode || 'unknown' });
    return {
      status: 400,
      body: { ok: false, error: 'invalid-request', code: 'invalid-request', message: '工作区不可用或参数无效' },
    };
  }

  const rawCode =
    error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string'
      ? (error as { code: string }).code
      : '';
  const mapped = rawCode ? KNOWN_ERROR_MAP[rawCode] : undefined;
  if (mapped) {
    const [code, status, message] = mapped;
    logger.warn('video transcribe upstream mapped error', { rawCode, code, status });
    return { status, body: { ok: false, error: code, code, message } };
  }

  logger.error('video transcribe failed', { code: rawCode || errName || 'unknown' });
  return {
    status: 502,
    body: {
      ok: false,
      error: 'transcribe-failed',
      code: 'transcribe-failed',
      message: '视频转文字失败，请重试',
    },
  };
}
