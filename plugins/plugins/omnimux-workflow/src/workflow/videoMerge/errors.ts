import { formatFfmpegInstallHint } from '../ffmpegHint.ts';

/** Safe route errors for video merge; upstream details never leak host paths or stacks. */
export class VideoMergeError extends Error {
  readonly code: string;
  readonly status: number;
  readonly upstream?: { code: string };

  constructor(code: string, message: string, status: number, upstream?: { code: string }) {
    super(message);
    this.name = 'VideoMergeError';
    this.code = code;
    this.status = status;
    this.upstream = upstream;
  }
}

const FAILURES: Record<string, [number, string]> = {
  'invalid-id': [400, '工作区标识无效'],
  'workspace-not-found': [404, '工作区不存在'],
  'not-local': [403, '拒绝跨来源的视频拼接请求'],
  'path-denied': [400, '视频路径超出当前工作区或媒体目录安全范围'],
  'invalid-request': [400, '视频拼接请求参数无效'],
  'video-not-found': [404, '未找到指定视频文件'],
  'incompatible-streams': [422, '所选视频的分辨率、编码或音轨规格不一致，请切换为「自动兼容」模式后再拼接'],
  'service-unavailable': [503, '视频处理服务不可用，请检查视频插件配置'],
  'ffmpeg-missing': [503, formatFfmpegInstallHint()],
  timeout: [504, '视频拼接处理超时，请减少片段或缩短时长后重试'],
  canceled: [502, '视频拼接处理已取消'],
  'merge-failed': [502, '视频拼接处理失败，请重试'],
};

export function videoMergeFailure(error: unknown) {
  let status = 500;
  let code = 'merge-failed';
  let message = '视频拼接发生内部错误，请稍后重试';
  let upstream: { code: string } | undefined;
  if (error instanceof VideoMergeError) {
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
