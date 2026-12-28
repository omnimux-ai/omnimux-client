/**
 * Controlled error wrapper for multilingual video dubbing routes.
 * Exposes only `{ code }` under `upstream`; never leaks raw messages or paths.
 */

export interface VideoDubbingUpstreamRef {
  code: string;
}

export class VideoDubbingError extends Error {
  readonly code: string;
  readonly status: number;
  readonly upstream?: VideoDubbingUpstreamRef;

  constructor(code: string, message: string, status = 500, upstream?: VideoDubbingUpstreamRef) {
    super(message);
    this.name = 'VideoDubbingError';
    this.code = code;
    this.status = status;
    if (upstream) this.upstream = { code: upstream.code };
  }
}

export function videoDubbingFailure(error: unknown): {
  status: number;
  body: {
    ok: false;
    code: number;
    error: string;
    message: string;
    upstream?: VideoDubbingUpstreamRef;
  };
} {
  if (error instanceof VideoDubbingError) {
    return {
      status: error.status,
      body: {
        ok: false,
        code: error.status,
        error: error.code,
        message: error.message,
        ...(error.upstream ? { upstream: { code: error.upstream.code } } : {}),
      },
    };
  }
  const errName = error instanceof Error ? error.name : 'unknown';
  return {
    status: 502,
    body: {
      ok: false,
      code: 502,
      error: 'dub-failed',
      message: '多语种配音处理失败，请重试',
      upstream: { code: errName },
    },
  };
}
