/**
 * Shared error type for director workspace and model validation/manifest modules.
 */
export class DirectorHostError extends Error {
  readonly code: string;
  constructor(code: string) { super(code); this.name = 'DirectorHostError'; this.code = code; }
}
