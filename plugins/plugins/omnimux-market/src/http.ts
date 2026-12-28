import type { FetchOptions } from './types.js'

export class HttpError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message)
  }
}

export type JsonFetchOptions = FetchOptions & {
  /** Bypass TTL memo when true, or when the URL carries `refresh=1`. */
  refresh?: boolean
  /** Per-call TTL override (ms). `0` disables caching for this call. */
  cacheTtlMs?: number
}

type CacheEntry = { at: number; value: unknown }

const jsonCache = new Map<string, CacheEntry>()
let nowMs = () => Date.now()
/** Default TTL for SkillHub JSON memo (ms). Host wires `plazaCacheTtlSec`. */
let defaultTtlMs = 90_000

/** Test hook: fake clock for TTL assertions. */
export function setHttpNow(fn: () => number): void {
  nowMs = fn
}

export function resetHttpNow(): void {
  nowMs = () => Date.now()
}

export function configureHttpJsonCache(opts: { ttlMs?: number } = {}): void {
  if (opts.ttlMs != null && Number.isFinite(opts.ttlMs) && opts.ttlMs >= 0) {
    defaultTtlMs = Math.floor(opts.ttlMs)
  }
}

export function clearHttpJsonCache(): void {
  jsonCache.clear()
}

export function httpJsonCacheSize(): number {
  return jsonCache.size
}

function cacheKey(url: string, options: FetchOptions): string {
  return `${options.userAgent || ''}\n${url}`
}

function wantsRefresh(url: string, options: JsonFetchOptions): boolean {
  if (options.refresh) return true
  try {
    const u = new URL(url)
    return u.searchParams.get('refresh') === '1'
  } catch {
    return false
  }
}

export async function fetchJson<T>(url: string, options: JsonFetchOptions, signal?: AbortSignal): Promise<T> {
  const ttl = options.cacheTtlMs != null ? options.cacheTtlMs : defaultTtlMs
  const refresh = wantsRefresh(url, options)
  const key = cacheKey(url, options)
  if (!refresh && ttl > 0) {
    const hit = jsonCache.get(key)
    if (hit && nowMs() - hit.at < ttl) return hit.value as T
  }
  const value = await fetchJsonUncached<T>(url, options, signal)
  if (ttl > 0) jsonCache.set(key, { at: nowMs(), value })
  return value
}

/** Direct network path used by tests that need to assert cache bypasses. */
export async function fetchJsonUncached<T>(url: string, options: FetchOptions, signal?: AbortSignal): Promise<T> {
  const res = await request(url, options, signal)
  return res.json() as Promise<T>
}

const DEFAULT_MAX_BYTES = 50 * 1024 * 1024

export async function fetchBytes(
  url: string,
  options: FetchOptions & { maxBytes?: number },
  signal?: AbortSignal,
): Promise<{ body: Buffer; contentType: string }> {
  const maxBytes = typeof options.maxBytes === 'number' && options.maxBytes > 0 ? options.maxBytes : DEFAULT_MAX_BYTES
  const res = await request(url, options, signal)
  const declared = Number(res.headers.get('content-length') ?? 0)
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body?.cancel?.().catch(() => {})
    throw new HttpError(`response exceeds ${maxBytes} byte limit`, 413)
  }
  const contentType = res.headers.get('content-type') || 'application/octet-stream'
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader()
    const chunks: Buffer[] = []
    let totalBytes = 0
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value || value.byteLength === 0) continue
        totalBytes += value.byteLength
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => {})
          throw new HttpError(`response exceeds ${maxBytes} byte limit`, 413)
        }
        chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength))
      }
    } finally {
      reader.releaseLock()
    }
    return { body: Buffer.concat(chunks, totalBytes), contentType }
  }
  const buf = Buffer.from(await res.arrayBuffer())
  if (buf.length > maxBytes) {
    throw new HttpError(`response exceeds ${maxBytes} byte limit`, 413)
  }
  return { body: buf, contentType }
}

async function request(url: string, options: FetchOptions, signal?: AbortSignal): Promise<Response> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), options.timeoutMs)
  const onAbort = () => ctrl.abort()
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: { 'user-agent': options.userAgent, accept: '*/*' },
      redirect: 'follow',
    })
    if (!res.ok) throw new HttpError(`HTTP ${res.status} ${url}`, res.status)
    return res
  } catch (err) {
    if (err instanceof HttpError) throw err
    const name = err instanceof Error ? err.name : ''
    if (name === 'AbortError') throw new HttpError(`timeout ${options.timeoutMs}ms ${url}`)
    throw new HttpError(err instanceof Error ? err.message : String(err))
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}
