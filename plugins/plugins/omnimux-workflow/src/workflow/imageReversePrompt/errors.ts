/**
 * Safe errors for the image reverse-prompt host route.
 * Upstream stacks, secrets, and raw internal paths are never exposed to clients.
 */
export class ImageReversePromptError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status: number) {
    super(message);
    this.name = 'ImageReversePromptError';
    this.code = code;
    this.status = status;
  }
}

const FAILURES: Record<string, [number, string]> = {
  'invalid-id': [400, '工作区标识无效'],
  'workspace-not-found': [404, '工作区不存在'],
  'not-local': [403, '拒绝跨来源的图片提示词反推请求'],
  'invalid-request': [400, '提示词反推请求参数无效'],
  'path-denied': [400, '图片路径超出当前工作区或媒体目录安全范围'],
  'image-not-found': [404, '未找到指定图片文件'],
  'stale-input': [409, '图片内容在反推过程中发生变化，请重试'],
  'analyze-unavailable': [502, '图像理解能力不可用，请确认已启用执行中枢无头技能服务后重试'],
  'analyze-model-unavailable': [502, '模型目录中没有可执行且支持图片输入的文本模型，请先在「模型设置」中同步并启用后再试'],
  'analyze-empty': [502, '模型未返回有效的提示词反推结果，请重试'],
  'analyze-failed': [502, '提示词反推调用失败，请检查模型渠道配置后重试'],
};

export function imageReversePromptFailure(error: unknown): { status: number; body: Record<string, unknown> } {
  let status = 500;
  let code = 'analyze-failed';
  let message = '提示词反推发生内部错误，请稍后重试';
  if (error instanceof ImageReversePromptError) {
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
