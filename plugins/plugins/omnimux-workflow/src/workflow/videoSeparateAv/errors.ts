import { formatFfmpegInstallHint } from '../ffmpegHint.ts';

/** Safe route errors for audio/video separation; upstream messages never leak to clients. */
export class VideoSeparateAvError extends Error {
  readonly code: string;
  readonly status: number;
  readonly upstream?: { code: string };

  constructor(code: string, message: string, status: number, upstream?: { code: string }) {
    super(message);
    this.name = 'VideoSeparateAvError';
    this.code = code;
    this.status = status;
    this.upstream = upstream;
  }
}

const FAILURES: Record<string, [number, string]> = {
  'invalid-id': [400, '工作区标识无效'],
  'workspace-not-found': [404, '工作区不存在'],
  'not-local': [403, '拒绝跨来源的音视频分离请求'],
  'invalid-request': [400, '音视频分离请求参数无效'],
  'video-not-found': [404, '未找到指定视频文件'],
  'no-audio-stream': [422, '该视频未检测到音轨，无法分离'],
  'stems-deps-missing': [503, '人声/伴奏分离依赖未安装，请安装 numpy 与 onnxruntime，或配置 Python/uv 环境后重试'],
  'service-unavailable': [503, '视频处理服务不可用，请检查视频插件配置'],
  'ffmpeg-missing': [503, formatFfmpegInstallHint()],
  timeout: [504, '音视频分离处理超时，请重试'],
  canceled: [502, '音视频分离处理已取消'],
  'separate-failed': [502, '音视频分离失败，请重试'],
};

export function videoSeparateAvFailure(error: unknown) {
  let status = 500;
  let code = 'separate-failed';
  let message = '音视频分离发生内部错误，请稍后重试';
  let upstream: { code: string } | undefined;
  if (error instanceof VideoSeparateAvError) {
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
