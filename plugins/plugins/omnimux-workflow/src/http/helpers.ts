/**
 * Shared Host HTTP primitives for workflow + project routes.
 *
 * Extracted so canvas and project dispatchers share one secret-guarded
 * JSON writer, one 1MB body cap, and one loopback write check. Behavior
 * is the original canvasRoutes / projects/routes copy, not a new protocol.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  HttpBodyError,
  readJsonBody as hostKitReadJsonBody,
  sendJson as hostKitSendJson,
} from '../../lib/host-kit.js';

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

/** Request-body cap for JSON routes (M2 QA fix #2: bound memory usage). */
export const MAX_JSON_BODY_BYTES = 1024 * 1024;

/** Minimal prompt-privacy guard: refuse obvious API tokens without falsely matching task/model names. */
export const SECRET_PATTERN = /(?:^|[^A-Za-z0-9])sk-(?:proj-)?[A-Za-z0-9]{8,}|access_token/;

export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  hostKitSendJson(res, status, body, {
    secretGuard: (text) => SECRET_PATTERN.test(text),
  });
}

/** Thrown by readJsonBody when the incoming body exceeds the byte cap. */
export class JsonBodyLimitError extends Error {
  readonly limit: number;

  constructor(limit: number) {
    super(`request body exceeds ${String(limit)} bytes`);
    this.limit = limit;
    this.name = 'JsonBodyLimitError';
  }
}

export async function readJsonBody(
  req: IncomingMessage,
  maxBytes: number = MAX_JSON_BODY_BYTES,
): Promise<unknown> {
  try {
    return await hostKitReadJsonBody(req, { maxBytes });
  } catch (err) {
    if (err instanceof HttpBodyError && err.code === 'payload-too-large') {
      throw new JsonBodyLimitError(maxBytes);
    }
    throw err;
  }
}

export function assertLocalWrite(headers: {
  origin?: string;
  referer?: string;
  secFetchSite?: string;
  host?: string;
  secure?: boolean;
}): void {
  const site = String(headers.secFetchSite || '').trim().toLowerCase();
  if (site && site !== 'same-origin' && site !== 'none') throw new Error('cross-origin write refused');
  let expected: string | null = null;
  if (headers.host !== undefined) {
    if (typeof headers.host !== 'string' || !headers.host || /[\s/?#@\\]/.test(headers.host)) {
      throw new Error('cross-origin write refused');
    }
    try {
      const expectedUrl = new URL(`${headers.secure === true ? 'https' : 'http'}://${headers.host}`);
      if (expectedUrl.username || expectedUrl.password || expectedUrl.host !== headers.host || !LOCAL_HOSTS.has(expectedUrl.hostname)) {
        throw new Error('cross-origin write refused');
      }
      expected = expectedUrl.origin;
    } catch {
      throw new Error('cross-origin write refused');
    }
  }
  for (const [candidate, canonicalOriginOnly] of [
    [headers.origin, true],
    [headers.referer, false],
  ] as const) {
    if (candidate === undefined || candidate === '') continue;
    if (typeof candidate !== 'string') throw new Error('cross-origin write refused');
    let parsed: URL;
    try {
      parsed = new URL(candidate);
    } catch {
      throw new Error('cross-origin write refused');
    }
    if (
      parsed.username
      || parsed.password
      || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
      || !LOCAL_HOSTS.has(parsed.hostname)
      || (canonicalOriginOnly && parsed.origin !== candidate)
    ) {
      throw new Error('cross-origin write refused');
    }
    if (expected !== null && parsed.origin !== expected) throw new Error('cross-origin write refused');
  }
}

export function header(
  req: { headers?: Record<string, string | string[] | undefined> },
  name: string,
): string | undefined {
  const value = req.headers?.[name] ?? req.headers?.[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function jsonBodyProblem(body: unknown): { status: number; body: unknown } | null {
  if (body === null) {
    return { status: 400, body: { error: 'invalid-json', message: 'request body is not valid JSON' } };
  }
  if (typeof body !== 'object' || Array.isArray(body)) {
    return { status: 400, body: { error: 'invalid-json', message: 'request body must be a JSON object' } };
  }
  return null;
}
