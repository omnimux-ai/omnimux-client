import { formatFfmpegInstallHint } from '../ffmpegHint.ts';

/** Safe route errors for video smart matting; upstream messages never leak raw host details. */
export class VideoMattingError extends Error {
  readonly code: string;
  readonly status: number;
  readonly upstream?: { code: string; detail?: string };

  constructor(code: string, message: string, status: number, upstream?: { code: string; detail?: string }) {
    super(message);
    this.name = 'VideoMattingError';
    this.code = code;
    this.status = status;
    this.upstream = upstream;
  }
}

const FAILURES: Record<string, [number, string]> = {
  'invalid-id': [400, '工作区标识无效'],
  'workspace-not-found': [404, '工作区不存在'],
  'not-local': [403, '拒绝跨来源的智能抠像请求'],
  'invalid-request': [400, '智能抠像请求参数无效'],
  'video-not-found': [404, '未找到指定视频文件'],
  'deps-missing': [
    503,
    '本机缺少人像抠像 Python 依赖（numpy / opencv-python / onnxruntime），可改用绿幕抠像或安装依赖后重试',
  ],
  'service-unavailable': [503, '视频处理服务不可用，请检查视频插件配置'],
  'ffmpeg-missing': [503, formatFfmpegInstallHint()],
  timeout: [504, '智能抠像处理超时，请缩短视频后重试'],
  canceled: [502, '智能抠像处理已取消'],
  'matting-failed': [502, '智能抠像处理失败，请重试'],
};

export function videoMattingFailure(error: unknown) {
  let status = 500;
  let code = 'matting-failed';
  let message = '智能抠像发生内部错误，请稍后重试';
  let upstream: { code: string; detail?: string } | undefined;
  if (error instanceof VideoMattingError) {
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
