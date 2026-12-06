import type { GenerationErrorDetail } from '../../shared/api.ts';

/** Typed execution-boundary failure shared by live, mock and material executors. */
export class SeamGatewayError extends Error {
  readonly code: string;
  readonly details?: GenerationErrorDetail;
  private readonly rawMessage: string;

  constructor(code: string, message: string, details?: GenerationErrorDetail) {
    super(`[omnimux:${code}] ${message}`);
    this.name = 'SeamGatewayError';
    this.code = code;
    this.rawMessage = message;
    if (details) this.details = details;
  }

  /** Return a copy carrying updated structured error details without double-prefixing. */
  withDetails(details: GenerationErrorDetail): SeamGatewayError {
    return new SeamGatewayError(this.code, this.rawMessage, details);
  }
}
