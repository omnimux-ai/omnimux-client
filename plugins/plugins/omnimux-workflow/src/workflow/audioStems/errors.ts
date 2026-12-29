import { formatFfmpegInstallHint } from '../ffmpegHint.ts';
import { createWorkflowLogger } from '../execution/logger.ts';
import { WorkflowStoreError } from '../workspace/WorkflowStoreError.ts';

const logger = createWorkflowLogger('audio-stems');

export class AudioStemsError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status = 500) {
    super(message);
    this.name = 'AudioStemsError';
    this.code = code;
    this.status = status;
  }
}

const KNOWN_ERROR_MAP: Readonly<Record<string, [string, number, string]>> = {
  'audio-stems-deps-missing': ['stems-deps-missing', 503, '人声与伴奏分离依赖未安装，请安装 numpy 与 onnxruntime，或配置 Python/uv 环境后重试'],
  'ffmpeg-missing': ['ffmpeg-missing', 503, formatFfmpegInstallHint()],
  'video-timeout': ['timeout', 504, '人声分离处理超时，请重试'],
  'video-canceled': ['canceled', 502, '人声分离处理已取消'],
  'omnimux-aborted': ['canceled', 502, '人声分离处理已取消'],
  'video-invalid-input': ['invalid-request', 400, '人声分离请求参数无效'],
};

const STORE_ERROR_MAP: Readonly<Record<string, [string, number, string]>> = {
  'workspace-not-found': ['workspace-not-found', 404, '工作区不存在'],
  'not-found': ['workspace-not-found', 404, '工作区不存在'],
  'project-not-found': ['audio-not-found', 404, '未找到指定音频文件'],
  'invalid-id': ['invalid-id', 400, '工作区标识无效'],
  'not-a-file': ['path-denied', 400, '音频路径必须指向常规文件'],
};

export function audioStemsFailure(error: unknown): {
  status: number;
  body: { ok: false; error: string; code: string; message: string };
} {
  if (error instanceof AudioStemsError) {
    return {
      status: error.status,
      body: { ok: false, error: error.code, code: error.code, message: error.message },
    };
  }

  const errName = error instanceof Error ? error.name : '';
  if (errName === 'AbortError') {
    return {
      status: 502,
      body: { ok: false, error: 'canceled', code: 'canceled', message: '人声分离处理已取消' },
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
    logger.warn('audio stems store error', { rawCode: rawCode || 'unknown' });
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
    logger.warn('audio stems upstream mapped error', { rawCode, code, status });
    return { status, body: { ok: false, error: code, code, message } };
  }

  logger.error('audio stems failed', { code: rawCode || errName || 'unknown' });
  return {
    status: 502,
    body: {
      ok: false,
      error: 'separate-failed',
      code: 'separate-failed',
      message: '人声分离失败，请重试',
    },
  };
}
