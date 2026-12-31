/**
 * Shared store error (canvas.json + assets.json). HTTP maps `code` → status.
 */
export class WorkflowStoreError extends Error {
  readonly code: string;
  /**
   * Server-side current version/rev carried by version_conflict errors, so the
   * HTTP layer can surface it in the 409 body without parsing the message.
   */
  readonly current?: number;
  /** Structured diagnostic metadata returned by conflict / rejection errors. */
  readonly details?: Record<string, unknown>;

  constructor(
    code: string,
    message: string,
    details: { current?: number; [key: string]: unknown } = {},
  ) {
    super(message);
    this.code = code;
    this.current = details.current;
    const extraKeys = Object.keys(details).filter((key) => key !== 'current' && details[key] !== undefined);
    if (extraKeys.length > 0) {
      this.details = Object.fromEntries(extraKeys.map((key) => [key, details[key]]));
    }
    this.name = 'WorkflowStoreError';
  }
}
