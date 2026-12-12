import { lookup as dnsLookup } from 'node:dns/promises';
import * as http from 'node:http';
import * as https from 'node:https';
import { isIP } from 'node:net';
import { Readable, type Transform } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import { VideoExtractionError } from './errors.ts';
import {
  isBlockedIp,
  isPrivateHostname,
  isSyntheticProxyIpv4,
} from '../../../lib/host-kit.js';

export { isSyntheticProxyIpv4 };

export type VideoUrlLookup = (
  hostname: string,
) => Promise<Array<{ address: string; family?: number }>>;

export type PinnedVideoRequestFn = typeof https.request;

export interface PinnedAddress {
  address: string;
  family: 4 | 6;
}

export interface SafeResolvedVideoUrl {
  url: URL;
  addresses: PinnedAddress[];
}

export const MAX_VIDEO_REDIRECTS = 5;
export const DEFAULT_MAX_VIDEO_BYTES = 250 * 1024 * 1024;
export const DEFAULT_VIDEO_FETCH_TIMEOUT_MS = 60_000;
const DNS_LOOKUP_TIMEOUT_MS = 5_000;
const CROSS_ORIGIN_SENSITIVE_HEADERS = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'cookie2',
  'x-api-key',
]);

export function stripCrossOriginHeaders(
  headers?: Record<string, string>,
): Record<string, string> | undefined {
  if (!headers) return undefined;
  const cleaned: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (CROSS_ORIGIN_SENSITIVE_HEADERS.has(key.toLowerCase())) continue;
    cleaned[key] = value;
  }
  return cleaned;
}

const ALLOWED_VIDEO_MIME_PREFIXES = ['video/'];
const ALLOWED_VIDEO_MIME_EXACT = new Set([
  'application/octet-stream',
  'binary/octet-stream',
  'application/mp4',
]);
const ALLOWED_IMAGE_MIME_EXACT = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif',
  'application/octet-stream',
  'binary/octet-stream',
]);
const ALLOWED_AUDIO_MIME_PREFIXES = ['audio/'];
const ALLOWED_AUDIO_MIME_EXACT = new Set([
  'application/octet-stream',
  'binary/octet-stream',
]);

export const DEFAULT_MAX_IMAGE_BYTES = 25 * 1024 * 1024;
export const DEFAULT_MAX_AUDIO_BYTES = 50 * 1024 * 1024;
export const DEFAULT_MAX_CAROUSEL_IMAGES = 35;

/**
 * Reviewed static media CDN host suffixes eligible for RFC 2544 fake-IP
 * (`198.18.0.0/15`) exemption during media downloads when a transparent TUN
 * proxy is active on the user's machine. Multi-tenant hosting suffixes are
 * deliberately excluded.
 */
export const REVIEWED_SOCIAL_MEDIA_CDN_SUFFIXES = Object.freeze([
  'tiktokcdn.com',
  'tiktokcdn-us.com',
  'tiktokcdn-eu.com',
  'ttcdn-us.com',
  'tiktokv.com',
  'tiktokv.us',
  'ibyteimg.com',
  'byteimg.com',
  'ibytedtos.com',
  'muscdn.com',
  'cdninstagram.com',
  'fbcdn.net',
  'twimg.com',
  'googlevideo.com',
  'ytimg.com',
  'ggpht.com',
  'douyinpic.com',
  'douyinvod.com',
  'douyincdn.com',
  'xhscdn.com',
  'omnimux.ai',
]);

export function isBlockedIpAddress(rawIp: string): boolean {
  const cleaned = rawIp.trim().replace(/^\[|\]$/g, '');
  if (!cleaned || cleaned.includes('%')) return true;
  return isBlockedIp(cleaned);
}

export function normalizeHostname(rawHost: string): string {
  return rawHost.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
}

export function isBlockedHostname(rawHost: string): boolean {
  const host = normalizeHostname(rawHost);
  if (!host || host.includes('%')) return true;
  return isPrivateHostname(host, { allowPublicIpv6Literal: true });
}

export function isTikTokHostname(rawHost: string): boolean {
  const host = normalizeHostname(rawHost);
  return (
    host === 'tiktok.com'
    || host.endsWith('.tiktok.com')
    || host === 'tiktokv.com'
    || host.endsWith('.tiktokv.com')
  );
}

export function isReviewedSocialMediaCdnHost(hostname: unknown): boolean {
  if (typeof hostname !== 'string') return false;
  const raw = hostname.trim().toLowerCase();
  if (!raw || raw.startsWith('.') || raw.includes('..') || /\.{2,}$/.test(raw)) return false;
  const host = raw.replace(/\.$/, '');
  if (!host || isIP(host) !== 0 || isBlockedHostname(host)) return false;
  return REVIEWED_SOCIAL_MEDIA_CDN_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}

export function isTikWmApiHost(hostname: unknown): boolean {
  if (typeof hostname !== 'string') return false;
  const raw = hostname.trim().toLowerCase();
  if (!raw || raw.startsWith('.') || raw.includes('..') || /\.{2,}$/.test(raw)) return false;
  const host = raw.replace(/\.$/, '');
  return host === 'tikwm.com' || host === 'www.tikwm.com';
}

async function defaultLookupWithTimeout(
  hostname: string,
): Promise<Array<{ address: string; family?: number }>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      dnsLookup(hostname, { all: true, verbatim: true }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('DNS lookup timeout')), DNS_LOOKUP_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function resolveSafeRemoteVideoUrl(
  rawUrl: string,
  options: {
    lookup?: VideoUrlLookup;
    skipDns?: boolean;
    allowSyntheticProxyForHostname?: (hostname: string) => boolean;
  } = {},
): Promise<SafeResolvedVideoUrl> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new VideoExtractionError('unsafe-url', '无效的远程链接', 400);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new VideoExtractionError('unsafe-url', '仅允许 HTTP(S) 协议的远程链接', 400);
  }
  if (parsed.username || parsed.password) {
    throw new VideoExtractionError('unsafe-url', '不允许携带内嵌凭据的远程链接', 400);
  }

  const host = normalizeHostname(parsed.hostname);
  if (isBlockedHostname(host) || host.includes('%')) {
    throw new VideoExtractionError('unsafe-url', '拒绝访问私网、环回或元数据地址', 400);
  }

  const literalFamily = isIP(host);
  if (literalFamily === 4 || literalFamily === 6) {
    return {
      url: parsed,
      addresses: [{ address: host, family: literalFamily }],
    };
  }

  const allowSyntheticProxy = Boolean(
    typeof options.allowSyntheticProxyForHostname === 'function'
    && host
    && isIP(host) === 0
    && !isBlockedHostname(host)
    && options.allowSyntheticProxyForHostname(host) === true,
  );

  const addresses: PinnedAddress[] = [];
  if (!options.skipDns) {
    const lookupFn = options.lookup ?? defaultLookupWithTimeout;
    let resolved: Array<{ address: string; family?: number }>;
    try {
      resolved = await lookupFn(host);
    } catch {
      throw new VideoExtractionError('unsafe-url', '目标域名解析失败，已拒绝请求', 400);
    }
    if (!Array.isArray(resolved) || resolved.length === 0) {
      throw new VideoExtractionError('unsafe-url', '目标域名未返回有效 IP，已拒绝请求', 400);
    }
    for (const entry of resolved) {
      if (!entry || typeof entry.address !== 'string') {
        throw new VideoExtractionError('unsafe-url', '目标域名返回无效 IP 地址族，已拒绝请求', 400);
      }
      const normalized = entry.address.trim().replace(/^\[|\]$/g, '');
      const detected = isIP(normalized);
      if (detected !== 4 && detected !== 6) {
        throw new VideoExtractionError('unsafe-url', '目标域名返回无效 IP 地址族，已拒绝请求', 400);
      }
      if (entry.family !== undefined && entry.family !== detected) {
        throw new VideoExtractionError('unsafe-url', '目标域名返回不匹配的 IP 地址族，已拒绝请求', 400);
      }
      const allowedSynthetic = allowSyntheticProxy
        && detected === 4
        && isSyntheticProxyIpv4(entry.address);
      if (isBlockedIpAddress(normalized) && !allowedSynthetic) {
        throw new VideoExtractionError('unsafe-url', '目标域名解析到私网或环回地址，已拒绝请求', 400);
      }
      addresses.push({ address: normalized, family: detected });
    }
  }

  return { url: parsed, addresses };
}

export async function assertSafeRemoteVideoUrl(
  rawUrl: string,
  options: {
    lookup?: VideoUrlLookup;
    skipDns?: boolean;
    allowSyntheticProxyForHostname?: (hostname: string) => boolean;
  } = {},
): Promise<URL> {
  const { url } = await resolveSafeRemoteVideoUrl(rawUrl, options);
  return url;
}

export function isAllowedVideoContentType(contentTypeHeader: string | null | undefined): boolean {
  if (!contentTypeHeader) return true;
  const mime = contentTypeHeader.split(';')[0]?.trim().toLowerCase() ?? '';
  if (!mime) return true;
  if (ALLOWED_VIDEO_MIME_EXACT.has(mime)) return true;
  return ALLOWED_VIDEO_MIME_PREFIXES.some((prefix) => mime.startsWith(prefix));
}

export function isAllowedImageContentType(contentTypeHeader: string | null | undefined): boolean {
  if (!contentTypeHeader) return true;
  const mime = contentTypeHeader.split(';')[0]?.trim().toLowerCase() ?? '';
  if (!mime) return true;
  return ALLOWED_IMAGE_MIME_EXACT.has(mime);
}

export function isAllowedAudioContentType(contentTypeHeader: string | null | undefined): boolean {
  if (!contentTypeHeader) return true;
  const mime = contentTypeHeader.split(';')[0]?.trim().toLowerCase() ?? '';
  if (!mime) return true;
  if (ALLOWED_AUDIO_MIME_EXACT.has(mime)) return true;
  return ALLOWED_AUDIO_MIME_PREFIXES.some((prefix) => mime.startsWith(prefix));
}

export function isSafeHttpUrlLexical(rawUrl: unknown): rawUrl is string {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    return !isBlockedHostname(parsed.hostname);
  } catch {
    return false;
  }
}

function buildPinnedLookup(addresses: PinnedAddress[]): NonNullable<https.RequestOptions['lookup']> {
  const normalized = addresses.map((entry) => ({ address: entry.address, family: entry.family }));
  return ((_hostname, opts, cb) => {
    const callback = typeof opts === 'function' ? opts : cb;
    if (typeof callback !== 'function') return;
    if (opts && typeof opts === 'object' && 'all' in opts && opts.all) {
      (callback as (err: NodeJS.ErrnoException | null, addresses: PinnedAddress[]) => void)(null, normalized);
      return;
    }
    const requestedFamily = opts && typeof opts === 'object' && 'family' in opts ? opts.family : undefined;
    const picked = requestedFamily === 4 || requestedFamily === 6
      ? normalized.find((entry) => entry.family === requestedFamily)
      : normalized[0];
    if (!picked) {
      const err = Object.assign(new Error('Pinned address family mismatch'), { code: 'ENOTFOUND' });
      (callback as (err: NodeJS.ErrnoException | null, address: string, family: number) => void)(err, '', 0);
      return;
    }
    (callback as (err: NodeJS.ErrnoException | null, address: string, family: number) => void)(
      null,
      picked.address,
      picked.family,
    );
  }) as NonNullable<https.RequestOptions['lookup']>;
}

function decodeBodyStream(res: http.IncomingMessage): { stream: Readable; decoded: boolean } {
  const encoding = String(res.headers['content-encoding'] ?? '').trim().toLowerCase();
  let decoder: Transform | null = null;
  if (encoding === 'gzip' || encoding === 'x-gzip') {
    decoder = createGunzip();
  } else if (encoding === 'deflate') {
    decoder = createInflate();
  } else if (encoding === 'br') {
    decoder = createBrotliDecompress();
  }
  if (!decoder) return { stream: res, decoded: false };
  res.on('error', (err) => {
    decoder!.destroy(err);
  });
  return { stream: res.pipe(decoder), decoded: true };
}

export async function pinnedVideoFetch(
  targetUrl: URL | string,
  pinnedAddresses: PinnedAddress[],
  options: {
    headers?: Record<string, string>;
    signal?: AbortSignal;
    requestImpl?: PinnedVideoRequestFn;
  } = {},
): Promise<Response> {
  if (!Array.isArray(pinnedAddresses) || pinnedAddresses.length === 0) {
    throw new VideoExtractionError('unsafe-url', '缺少已验证的目标 IP 地址，已拒绝请求', 400);
  }
  const parsed = typeof targetUrl === 'string' ? new URL(targetUrl) : targetUrl;
  const isHttps = parsed.protocol === 'https:';
  if (!isHttps && parsed.protocol !== 'http:') {
    throw new VideoExtractionError('unsafe-url', '仅允许 HTTP(S) 协议的远程视频链接', 400);
  }
  const bareHost = normalizeHostname(parsed.hostname);
  const sanitizedHeaders: Record<string, string> = {};
  if (options.headers) {
    for (const [key, value] of Object.entries(options.headers)) {
      if (key.toLowerCase() === 'accept-encoding') continue;
      sanitizedHeaders[key] = value;
    }
  }
  sanitizedHeaders['accept-encoding'] = 'identity';

  const requestFn = options.requestImpl ?? (isHttps ? https.request : http.request);
  const signal = options.signal;

  return new Promise<Response>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason instanceof Error ? signal.reason : new Error('Aborted'));
      return;
    }
    let settled = false;
    let activeRes: http.IncomingMessage | undefined;
    let activeStream: Readable | undefined;
    let req: http.ClientRequest | undefined;
    let destroyOnAssign = false;
    const onAbort = () => {
      const err = signal?.reason instanceof Error ? signal.reason : new Error('Aborted');
      if (activeStream) activeStream.destroy(err);
      else activeRes?.destroy(err);
      req?.destroy(err);
      if (!settled) {
        settled = true;
        reject(err);
      }
    };
    const cleanup = () => {
      if (signal) {
        signal.removeEventListener('abort', onAbort);
      }
    };
    const reqOpts: https.RequestOptions = {
      hostname: bareHost,
      port: parsed.port ? Number(parsed.port) : isHttps ? 443 : 80,
      path: `${parsed.pathname}${parsed.search}`,
      method: 'GET',
      headers: sanitizedHeaders,
      agent: false,
      lookup: buildPinnedLookup(pinnedAddresses),
      ...(isHttps && isIP(bareHost) === 0 ? { servername: bareHost } : {}),
    };
    req = requestFn(reqOpts, (res) => {
      if (settled) {
        res.on('error', () => {});
        res.resume();
        return;
      }
      settled = true;
      activeRes = res;
      let stream: Readable | undefined;
      try {
        const status = res.statusCode ?? 500;
        if (!Number.isInteger(status) || status < 200 || status > 599) {
          throw new VideoExtractionError('download-failed', `无效的 HTTP 响应状态码: ${String(res.statusCode)}`, 502);
        }
        const webHeaders = new Headers();
        for (const [key, value] of Object.entries(res.headers)) {
          if (Array.isArray(value)) {
            for (const item of value) webHeaders.append(key, item);
          } else if (typeof value === 'string') {
            webHeaders.set(key, value);
          }
        }
        if (status === 301 || status === 302 || status === 303 || status === 307 || status === 308) {
          cleanup();
          res.on('error', () => {});
          res.destroy();
          if (req) req.destroy();
          else destroyOnAssign = true;
          resolve(new Response(null, { status, statusText: res.statusMessage ?? '', headers: webHeaders }));
          return;
        }
        if (status === 204 || status === 205 || status === 304) {
          cleanup();
          res.on('error', () => {});
          res.resume();
          if (req) req.destroy();
          else destroyOnAssign = true;
          resolve(new Response(null, { status, statusText: res.statusMessage ?? '', headers: webHeaders }));
          return;
        }
        const decodedResult = decodeBodyStream(res);
        stream = decodedResult.stream;
        activeStream = stream;
        if (decodedResult.decoded) {
          webHeaders.delete('content-encoding');
          webHeaders.delete('content-length');
        }
        stream.once('end', cleanup);
        stream.once('close', cleanup);
        stream.once('error', cleanup);
        const originalDestroy = stream.destroy.bind(stream);
        stream.destroy = ((error?: Error) => {
          if (stream && stream !== res) {
            res.destroy(error);
          }
          req?.destroy(error);
          return originalDestroy(error);
        }) as typeof stream.destroy;
        const webBody = Readable.toWeb(stream) as unknown as ReadableStream<Uint8Array>;
        resolve(
          new Response(webBody, {
            status,
            statusText: res.statusMessage ?? '',
            headers: webHeaders,
          }),
        );
      } catch (err) {
        cleanup();
        res.on('error', () => {});
        if (stream && stream !== res) stream.destroy();
        res.destroy();
        if (req) req.destroy();
        else destroyOnAssign = true;
        reject(err instanceof VideoExtractionError ? err : new VideoExtractionError(
          'download-failed',
          `视频响应处理失败: ${err instanceof Error ? err.message : String(err)}`,
          502,
        ));
      }
    });
    if (destroyOnAssign) {
      req.destroy();
    } else if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }
    req.on('error', (err) => {
      cleanup();
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
    req.end();
  });
}

export async function fetchWithSafeRedirects(
  rawUrl: string,
  options: {
    fetcher?: typeof fetch;
    lookup?: VideoUrlLookup;
    requestImpl?: PinnedVideoRequestFn;
    skipDns?: boolean;
    allowSyntheticProxyForHostname?: (hostname: string) => boolean;
    headers?: Record<string, string>;
    maxRedirects?: number;
    timeoutMs?: number;
  },
): Promise<{ response: Response; finalUrl: string }> {
  const maxRedirects = options.maxRedirects ?? MAX_VIDEO_REDIRECTS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_VIDEO_FETCH_TIMEOUT_MS;
  const shouldPinSocket = !options.fetcher || options.fetcher === globalThis.fetch || Boolean(options.requestImpl);
  let resolved = await resolveSafeRemoteVideoUrl(rawUrl, {
    lookup: options.lookup,
    skipDns: shouldPinSocket ? false : options.skipDns,
    allowSyntheticProxyForHostname: options.allowSyntheticProxyForHostname,
  });
  let currentHeaders = options.headers ? { ...options.headers } : undefined;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      const response = shouldPinSocket
        ? await pinnedVideoFetch(resolved.url, resolved.addresses, {
            headers: currentHeaders,
            signal: controller.signal,
            requestImpl: options.requestImpl,
          })
        : await options.fetcher!(resolved.url.href, {
            headers: currentHeaders,
            redirect: 'manual',
            signal: controller.signal,
          });

      const status = response.status;
      if (status === 301 || status === 302 || status === 303 || status === 307 || status === 308) {
        await response.body?.cancel?.().catch(() => {});
        const location = response.headers?.get?.('location');
        if (!location) {
          throw new VideoExtractionError('download-failed', '重定向缺少 Location 头', 502);
        }
        if (hop >= maxRedirects) {
          throw new VideoExtractionError('download-failed', '远程链接重定向次数过多', 502);
        }
        let nextHref: string;
        try {
          nextHref = new URL(location, resolved.url).href;
        } catch {
          throw new VideoExtractionError('unsafe-url', '重定向目标链接无效', 400);
        }
        const prevOrigin = resolved.url.origin;
        resolved = await resolveSafeRemoteVideoUrl(nextHref, {
          lookup: options.lookup,
          skipDns: shouldPinSocket ? false : options.skipDns,
          allowSyntheticProxyForHostname: options.allowSyntheticProxyForHostname,
        });
        if (resolved.url.origin !== prevOrigin) {
          currentHeaders = stripCrossOriginHeaders(currentHeaders);
        }
        continue;
      }

      return { response, finalUrl: resolved.url.href };
    }
    throw new VideoExtractionError('download-failed', '远程链接重定向次数过多', 502);
  } catch (err) {
    if (err instanceof VideoExtractionError) throw err;
    throw new VideoExtractionError(
      'download-failed',
      `视频下载请求失败: ${err instanceof Error ? err.message : String(err)}`,
      502,
    );
  } finally {
    clearTimeout(timer);
  }
}
