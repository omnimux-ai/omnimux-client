import { formatFfmpegInstallHint } from '../ffmpegHint.ts';

/** Safe route errors for video scene split; upstream details never leak host paths or stacks. */
export class VideoSceneSplitError extends Error {
  readonly code: string;
  readonly status: number;
  readonly upstream?: { code: string };

  constructor(code: string, message: string, status: number, upstream?: { code: string }) {
    super(message);
    this.name = 'VideoSceneSplitError';
    this.code = code;
    this.status = status;
    this.upstream = upstream;
  }
}

const FAILURES: Record<string, [number, string]> = {
  'invalid-id': [400, '工作区标识无效'],
  'workspace-not-found': [404, '工作区不存在'],
  'not-local': [403, '拒绝跨来源的镜头拆段请求'],
  'path-denied': [400, '视频路径超出当前工作区或媒体目录安全范围'],
  'invalid-request': [400, '镜头拆段请求参数无效'],
  'video-not-found': [404, '未找到指定视频文件'],
  'service-unavailable': [503, '视频处理服务不可用，请检查视频插件配置'],
  'ffmpeg-missing': [503, formatFfmpegInstallHint()],
  timeout: [504, '镜头拆段处理超时，请缩短视频或减少片段后重试'],
  canceled: [502, '镜头拆段处理已取消'],
  'split-failed': [502, '镜头拆段处理失败，请重试'],
};

export function videoSceneSplitFailure(error: unknown) {
  let status = 500;
  let code = 'split-failed';
  let message = '镜头拆段发生内部错误，请稍后重试';
  let upstream: { code: string } | undefined;
  if (error instanceof VideoSceneSplitError) {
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
