import { formatFfmpegInstallHint } from '../ffmpegHint.ts';

export type VideoCompareErrorCode =
  | 'not-local'
  | 'invalid-id'
  | 'workspace-not-found'
  | 'invalid-request'
  | 'path-denied'
  | 'video-not-found'
  | 'no-video-stream'
  | 'duration-too-long'
  | 'invalid-range'
  | 'ffmpeg-missing'
  | 'service-unavailable'
  | 'timeout'
  | 'canceled'
  | 'compare-failed';

/** Safe route errors for video compare; upstream details never leak host paths or stacks. */
export class VideoCompareError extends Error {
  readonly code: VideoCompareErrorCode | string;
  readonly status: number;
  readonly upstream?: { code: string };

  constructor(code: VideoCompareErrorCode | string, message: string, status: number, upstream?: { code: string }) {
    super(message);
    this.name = 'VideoCompareError';
    this.code = code;
    this.status = status;
    this.upstream = upstream;
  }
}

const FAILURES: Record<string, [number, string]> = {
  'invalid-id': [400, '工作区标识无效'],
  'workspace-not-found': [404, '工作区不存在'],
  'not-local': [403, '拒绝跨来源的视频对比请求'],
  'path-denied': [403, '视频路径超出当前工作区或媒体目录安全范围'],
  'invalid-request': [400, '视频对比请求参数无效'],
  'video-not-found': [404, '未找到指定视频文件'],
  'no-video-stream': [422, '输入文件未包含有效视频画面'],
  'duration-too-long': [422, '输入视频时长超出 600 秒上限'],
  'invalid-range': [400, '高光区间超出视频时长或参数范围无效'],
  'service-unavailable': [503, '视频处理服务不可用，请检查视频插件配置'],
  'ffmpeg-missing': [503, formatFfmpegInstallHint()],
  timeout: [504, '视频对比处理超时，请缩短视频时长后重试'],
  canceled: [499, '视频对比处理已取消'],
  'compare-failed': [502, '视频对比处理失败，请重试'],
};

export function videoCompareFailure(error: unknown) {
  let status = 500;
  let code = 'compare-failed';
  let message = '视频对比发生内部错误，请稍后重试';
  let upstream: { code: string } | undefined;
  if (error instanceof VideoCompareError) {
    ({ status, code, message, upstream } = error);
  } else if (error && typeof error === 'object' && 'name' in error && error.name === 'AbortError') {
    code = 'canceled';
    [status, message] = FAILURES.canceled!;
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
