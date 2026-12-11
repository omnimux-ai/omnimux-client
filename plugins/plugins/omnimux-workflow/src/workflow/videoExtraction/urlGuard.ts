import { lookup as dnsLookup } from 'node:dns/promises';
import * as http from 'node:http';
import * as https from 'node:https';
import { isIP } from 'node:net';
import { Readable, type Transform } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import { VideoExtractionError } from './errors.ts';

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

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata.google.internal',
  'metadata.goog',
  'metadata',
  '0.0.0.0',
]);

const BLOCKED_HOSTNAME_SUFFIXES = [
  '.localhost',
  '.local',
  '.localdomain',
  '.internal',
  '.home.arpa',
];

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    nums.push(n);
  }
  return [nums[0]!, nums[1]!, nums[2]!, nums[3]!];
}

function isBlockedIpv4(ip: string): boolean {
  const octets = parseIpv4Octets(ip);
  if (!octets) return true;
  const [a, b, c] = octets;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return true; // 192.88.99.0/24 6to4 relay
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmark
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 TEST-NET-3
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved
  return false;
}

function expandIpv6Words(raw: string): number[] | null {
  const withoutZone = raw.split('%')[0] ?? raw;
  const lower = withoutZone.toLowerCase();
  if (!lower) return null;

  let normalized = lower;
  const lastColon = lower.lastIndexOf(':');
  const tail = lastColon >= 0 ? lower.slice(lastColon + 1) : '';
  if (tail.includes('.')) {
    const octets = parseIpv4Octets(tail);
    if (!octets) return null;
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    normalized = `${lower.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const halves = normalized.split('::');
  if (halves.length > 2) return null;

  const parseSide = (side: string): number[] | null => {
    if (!side) return [];
    const tokens = side.split(':');
    const words: number[] = [];
    for (const token of tokens) {
      if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
      words.push(parseInt(token, 16));
    }
    return words;
  };

  if (halves.length === 1) {
    const words = parseSide(halves[0]!);
    return words && words.length === 8 ? words : null;
  }

  const left = parseSide(halves[0]!);
  const right = parseSide(halves[1]!);
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function isBlockedIpv6(ip: string): boolean {
  if (ip.includes('%')) return true;
  const words = expandIpv6Words(ip);
  if (!words) return true;
  const [w0, w1, , , , w5, w6, w7] = words as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const allZeroPrefix = words[0] === 0 && words[1] === 0 && words[2] === 0 && words[3] === 0 && words[4] === 0;
  // ::ffff:0:0/96 (IPv4-mapped IPv6): delegate embedded IPv4 to IPv4 private/reserved guard
  if (allZeroPrefix && w5 === 0xffff) {
    const embedded = `${(w6 >> 8) & 0xff}.${w6 & 0xff}.${(w7 >> 8) & 0xff}.${w7 & 0xff}`;
    return isBlockedIpv4(embedded);
  }
  // Fail-closed: only allow global unicast 2000::/3 outside reserved sub-ranges
  if ((w0 & 0xe000) !== 0x2000) return true;
  // 2001::/23 (IETF protocol assignments: Teredo, ORCHID, benchmarking, etc.)
  if (w0 === 0x2001 && w1 < 0x0200) return true;
  // 2001:db8::/32 (documentation)
  if (w0 === 0x2001 && w1 === 0x0db8) return true;
  // 2002::/16 (6to4)
  if (w0 === 0x2002) return true;
  // 3fff::/20 (documentation, RFC 9637)
  if (w0 === 0x3fff && w1 < 0x1000) return true;
  return false;
}

export function isBlockedIpAddress(rawIp: string): boolean {
  const cleaned = rawIp.trim().replace(/^\[|\]$/g, '');
  if (cleaned.includes('%')) return true;
  const version = isIP(cleaned);
  if (version === 4) return isBlockedIpv4(cleaned);
  if (version === 6) return isBlockedIpv6(cleaned);
  return true;
}

function isAlternativeNumericIpv4Host(hostname: string): boolean {
  if (/^\d+$/.test(hostname)) return true;
  if (/^0x[0-9a-f]+$/i.test(hostname)) return true;
  const parts = hostname.split('.');
  if (parts.length >= 2 && parts.length <= 4 && parts.every((p) => /^(0x[0-9a-f]+|0[0-7]*|[1-9]\d*)$/i.test(p))) {
    return true;
  }
  return false;
}

export function normalizeHostname(rawHost: string): string {
  return rawHost.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
}

export function isBlockedHostname(rawHost: string): boolean {
  const host = normalizeHostname(rawHost);
  if (!host || host.includes('%')) return true;
  if (BLOCKED_HOSTNAMES.has(host)) return true;
  for (const suffix of BLOCKED_HOSTNAME_SUFFIXES) {
    if (host.endsWith(suffix)) return true;
  }
  if (isIP(host) !== 0) {
    return isBlockedIpAddress(host);
  }
  if (isAlternativeNumericIpv4Host(host)) return true;
  return false;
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

/**
 * RFC 2544 benchmark range (`198.18.0.0/15`) used by transparent TUN/fake-IP proxies.
 * Matches only strict canonical dotted-quad IPv4 strings (no leading whitespace,
 * trailing dots, leading zeros, or IPv4-mapped IPv6 forms).
 */
export function isSyntheticProxyIpv4(address: unknown): boolean {
  if (typeof address !== 'string' || isIP(address) !== 4) return false;
  const parts = address.split('.');
  if (parts.length !== 4 || !parts.every((part) => /^(?:0|[1-9]\d{0,2})$/.test(part))) return false;
  const octets = parts.map(Number);
  if (octets.some((value) => value < 0 || value > 255)) return false;
  const [a, b] = octets;
  return a === 198 && (b === 18 || b === 19);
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
