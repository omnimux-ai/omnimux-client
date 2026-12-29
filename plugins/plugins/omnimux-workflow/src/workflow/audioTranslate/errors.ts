import { createWorkflowLogger } from '../execution/logger.ts';
import { WorkflowStoreError } from '../workspace/WorkflowStoreError.ts';

const logger = createWorkflowLogger('audio-translate');

export class AudioTranslateError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status = 500) {
    super(message);
    this.name = 'AudioTranslateError';
    this.code = code;
    this.status = status;
  }
}

const KNOWN_ERROR_MAP: Readonly<Record<string, [string, number, string]>> = {
  'omnimux-aborted': ['canceled', 502, '音频翻译处理已取消'],
  'quota-exceeded': ['quota-exceeded', 429, '语音识别或翻译配额已耗尽，请检查账户额度后重试'],
  'needs-omnimux': ['needs-provider', 503, '语音转写或翻译服务不可用，请检查中枢配置'],
  'channel-unavailable': ['needs-provider', 503, '语音转写或翻译通道暂不可用，请稍后重试'],
  'needs-provider': ['needs-provider', 503, '语音转写或翻译服务未注入，请启用中枢对应服务'],
};

const STORE_ERROR_MAP: Readonly<Record<string, [string, number, string]>> = {
  'workspace-not-found': ['workspace-not-found', 404, '工作区不存在'],
  'not-found': ['workspace-not-found', 404, '工作区不存在'],
  'project-not-found': ['audio-not-found', 404, '未找到指定音频文件'],
  'invalid-id': ['invalid-id', 400, '工作区标识无效'],
  'not-a-file': ['path-denied', 400, '音频路径必须指向常规文件'],
};

export function audioTranslateFailure(error: unknown): {
  status: number;
  body: { ok: false; error: string; code: string; message: string };
} {
  if (error instanceof AudioTranslateError) {
    return {
      status: error.status,
      body: { ok: false, error: error.code, code: error.code, message: error.message },
    };
  }

  const errName = error instanceof Error ? error.name : '';
  if (errName === 'AbortError') {
    return {
      status: 502,
      body: { ok: false, error: 'canceled', code: 'canceled', message: '音频翻译处理已取消' },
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
    logger.warn('audio translate store error', { rawCode: rawCode || 'unknown' });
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
    logger.warn('audio translate upstream mapped error', { rawCode, code, status });
    return { status, body: { ok: false, error: code, code, message } };
  }

  logger.error('audio translate failed', { code: rawCode || errName || 'unknown' });
  return {
    status: 502,
    body: {
      ok: false,
      error: 'transcribe-failed',
      code: 'transcribe-failed',
      message: '音频转写或翻译失败，请重试',
    },
  };
}
