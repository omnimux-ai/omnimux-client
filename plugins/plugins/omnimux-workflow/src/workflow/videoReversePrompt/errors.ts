/**
 * Safe errors for the video reverse-prompt host route.
 * Upstream stacks, secrets, and raw internal paths are never exposed to clients.
 */
export class VideoReversePromptError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status: number) {
    super(message);
    this.name = 'VideoReversePromptError';
    this.code = code;
    this.status = status;
  }
}

const FAILURES: Record<string, [number, string]> = {
  'invalid-id': [400, '工作区标识无效'],
  'workspace-not-found': [404, '工作区不存在'],
  'not-local': [403, '拒绝跨来源的视频提示词反推请求'],
  'path-denied': [400, '不支持内网或回环地址视频链接'],
  'invalid-request': [400, '视频提示词反推请求参数无效'],
  'video-not-found': [404, '未找到指定视频文件'],
  'stale-input': [409, '视频内容在反推过程中发生变化，请重试'],
  'analyze-unavailable': [502, '视频理解能力不可用，请确认已启用执行中枢无头技能服务后重试'],
  'analyze-model-unavailable': [502, '模型目录中没有可执行且支持视频输入的分析模型，请先在「模型设置」中同步并启用后再试'],
  'analyze-empty': [502, '模型未返回有效的视频提示词反推结果，请重试'],
  'analyze-failed': [502, '视频提示词反推调用失败，请检查模型渠道配置后重试'],
};

export function videoReversePromptFailure(error: unknown): { status: number; body: Record<string, unknown> } {
  let status = 500;
  let code = 'analyze-failed';
  let message = '视频提示词反推发生内部错误，请稍后重试';
  if (error instanceof VideoReversePromptError) {
    ({ status, code, message } = error);
  } else if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string') {
    const known = Object.hasOwn(FAILURES, error.code) ? FAILURES[error.code] : undefined;
    if (known) {
      code = error.code;
      [status, message] = known;
    }
  }
  return { status, body: { ok: false, code: status, data: null, error: code, message } };
}
