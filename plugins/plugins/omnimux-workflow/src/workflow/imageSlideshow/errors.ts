import { formatFfmpegInstallHint } from '../ffmpegHint.ts';

export type ImageSlideshowErrorCode =
  | 'not-local'
  | 'invalid-id'
  | 'workspace-not-found'
  | 'invalid-request'
  | 'path-denied'
  | 'image-not-found'
  | 'audio-not-found'
  | 'no-audio-stream'
  | 'duration-too-long'
  | 'ffmpeg-missing'
  | 'service-unavailable'
  | 'timeout'
  | 'canceled'
  | 'slideshow-failed';

/** Safe route errors for image slideshow export; upstream details never leak host paths or stacks. */
export class ImageSlideshowError extends Error {
  readonly code: ImageSlideshowErrorCode | string;
  readonly status: number;
  readonly upstream?: { code: string };

  constructor(code: ImageSlideshowErrorCode | string, message: string, status: number, upstream?: { code: string }) {
    super(message);
    this.name = 'ImageSlideshowError';
    this.code = code;
    this.status = status;
    this.upstream = upstream;
  }
}

const FAILURES: Record<string, [number, string]> = {
  'invalid-id': [400, '工作区标识无效'],
  'workspace-not-found': [404, '工作区不存在'],
  'not-local': [403, '拒绝跨来源的多图合成视频请求'],
  'path-denied': [403, '素材路径超出当前工作区或媒体目录安全范围'],
  'invalid-request': [400, '多图合成视频请求参数无效'],
  'image-not-found': [404, '未找到指定图片文件'],
  'audio-not-found': [404, '未找到指定背景音乐文件'],
  'no-audio-stream': [422, '所选背景音乐文件未包含有效音轨'],
  'duration-too-long': [422, '预计输出总时长超过 600 秒上限'],
  'service-unavailable': [503, '视频处理服务不可用，请检查视频插件配置'],
  'ffmpeg-missing': [503, formatFfmpegInstallHint()],
  timeout: [504, '多图合成视频超时，请减少图片或缩短每图时长后重试'],
  canceled: [499, '多图合成视频已取消'],
  'slideshow-failed': [502, '多图合成视频失败，请重试'],
};

export function imageSlideshowFailure(error: unknown) {
  let status = 500;
  let code = 'slideshow-failed';
  let message = '多图合成视频发生内部错误，请稍后重试';
  let upstream: { code: string } | undefined;
  if (error instanceof ImageSlideshowError) {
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
