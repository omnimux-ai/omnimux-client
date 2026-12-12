import type { ApiUpstream } from './api.ts';

/** Error-envelope fields the host may attach to any route response. */
export interface ApiErrorEnvelope {
  error?: string;
  message?: string;
  /** Upstream attribution, present only on failures that carry a real cause. */
  upstream?: ApiUpstream;
}

export interface ApiResult<T> {
  ok: boolean;
  status: number;
  /** Success payload intersected with the error envelope fields. */
  body: T & ApiErrorEnvelope;
}

export async function request<T>(
  path: string,
  opts: Pick<RequestInit, 'method' | 'signal' | 'cache'> & { body?: unknown } = {},
): Promise<ApiResult<T>> {
  const response = await fetch(path, {
    method: opts.method ?? 'GET',
    headers: opts.body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    signal: opts.signal,
    cache: opts.cache,
  });
  let json = {} as T & ApiErrorEnvelope;
  try {
    json = (await response.json()) as T & ApiErrorEnvelope;
  } catch {
    json = { error: `HTTP ${String(response.status)}` } as T & ApiErrorEnvelope;
  }
  return { ok: response.ok, status: response.status, body: json };
}
