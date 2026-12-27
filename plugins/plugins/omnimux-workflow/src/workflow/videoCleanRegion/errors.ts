import { formatFfmpegInstallHint } from '../ffmpegHint.ts';

/** Safe route errors for video subtitle removal; upstream messages never leak to clients. */
export class VideoCleanRegionError extends Error {
  readonly code: string;
  readonly status: number;
  readonly upstream?: { code: string };

  constructor(code: string, message: string, status: number, upstream?: { code: string }) {
    super(message);
    this.name = 'VideoCleanRegionError';
    this.code = code;
    this.status = status;
    this.upstream = upstream;
  }
}

const FAILURES: Record<string, [number, string]> = {
  'invalid-id': [400, '工作区标识无效'],
  'workspace-not-found': [404, '工作区不存在'],
  'not-local': [403, '拒绝跨来源的去字幕请求'],
  'invalid-request': [400, '去字幕请求参数无效'],
  'video-not-found': [404, '未找到指定视频文件'],
  'no-subtitle-detected': [422, '未检测到明显硬字幕或固定叠加层，请改用框选去字幕手动框选'],
  'service-unavailable': [503, '视频处理服务不可用，请检查视频插件配置'],
  'ffmpeg-missing': [503, formatFfmpegInstallHint()],
  timeout: [504, '去字幕处理超时，请重试'],
  canceled: [502, '去字幕处理已取消'],
  'clean-failed': [502, '去字幕处理失败，请重试'],
};

export function videoCleanRegionFailure(error: unknown) {
  let status = 500;
  let code = 'clean-failed';
  let message = '去字幕发生内部错误，请稍后重试';
  let upstream: { code: string } | undefined;
  if (error instanceof VideoCleanRegionError) {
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
