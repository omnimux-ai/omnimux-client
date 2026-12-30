export class LayerSeparationError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details?: Record<string, unknown>;

  constructor(code: string, message: string, status = 500, details?: Record<string, unknown>) {
    super(message);
    this.name = 'LayerSeparationError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export function layerSeparationFailure(error: unknown): {
  status: number;
  body: { ok: false; code: number; error: string; message: string };
} {
  if (error instanceof LayerSeparationError) {
    return {
      status: error.status,
      body: {
        ok: false,
        code: error.status,
        error: error.code,
        message: error.message,
      },
    };
  }
  const message = error instanceof Error && error.message
    ? error.message
    : '图层分离请求失败，请重试';
  return {
    status: 502,
    body: {
      ok: false,
      code: 502,
      error: 'layer-separation-failed',
      message,
    },
  };
}
