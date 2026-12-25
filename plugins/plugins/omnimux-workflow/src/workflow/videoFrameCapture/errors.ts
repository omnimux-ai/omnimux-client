import { formatFfmpegInstallHint } from '../ffmpegHint.ts';

/** Safe route errors; upstream messages and stacks are never sent to clients. */
export class VideoFrameCaptureError extends Error {
  readonly code: string;
  readonly status: number;
  readonly upstream?: { code: string; detail: string };

  constructor(code: string, message: string, status: number, upstream?: { code: string; detail: string }) {
    super(message);
    this.name = 'VideoFrameCaptureError';
    this.code = code;
    this.status = status;
    this.upstream = upstream;
  }
}

const FAILURES: Record<string, [number, string]> = {
  'invalid-id': [400, '工作区标识无效'],
  'workspace-not-found': [404, '工作区不存在'],
  'not-local': [403, '拒绝跨来源的片段截图请求'],
  'invalid-request': [400, '片段截图请求参数无效'],
  'video-not-found': [404, '未找到指定视频文件'],
  'service-unavailable': [503, '视频处理服务不可用，请检查视频插件配置'],
  'ffmpeg-missing': [503, formatFfmpegInstallHint()],
  timeout: [504, '片段截图超时，请重试'],
  canceled: [502, '片段截图已取消'],
  'capture-failed': [502, '片段截图失败，请重试'],
};

export function videoFrameCaptureFailure(error: unknown) {
  let status = 500;
  let code = 'capture-failed';
  let message = '片段截图发生内部错误，请稍后重试';
  let upstream: { code: string; detail: string } | undefined;
  if (error instanceof VideoFrameCaptureError) {
    ({ status, code, message, upstream } = error);
  } else if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string') {
    const known = Object.hasOwn(FAILURES, error.code) ? FAILURES[error.code] : undefined;
    if (known) {
      code = error.code;
      [status, message] = known;
    }
  }
  const body: Record<string, unknown> = { ok: false, code: status, data: null, error: code, message };
  if (upstream) body.upstream = upstream;
  return { status, body };
}
