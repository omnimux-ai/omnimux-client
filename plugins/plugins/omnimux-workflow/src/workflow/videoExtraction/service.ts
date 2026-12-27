import { closeSync, createWriteStream, existsSync, mkdirSync, openSync, readSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { WORKFLOW_ROUTE_PREFIX } from '../../shared/api.ts';
import { sniffMimeType } from '../../shared/localMedia.ts';
import { extractSocialVideoUrl } from '../../shared/socialMediaVideoUrl.ts';
import type { WorkspaceStore } from '../workspace/WorkspaceStore.ts';
import type { ExtractedAudioItem, ExtractedImageItem, ExtractVideoRequest, ExtractVideoResult } from './schema.ts';
import { VideoExtractionError } from './errors.ts';
import {
  DEFAULT_MAX_AUDIO_BYTES,
  DEFAULT_MAX_CAROUSEL_IMAGES,
  DEFAULT_MAX_IMAGE_BYTES,
  DEFAULT_MAX_VIDEO_BYTES,
  assertSafeRemoteVideoUrl,
  fetchWithSafeRedirects,
  isAllowedAudioContentType,
  isAllowedImageContentType,
  isAllowedVideoContentType,
  isReviewedSocialMediaCdnHost,
  isSafeHttpUrlLexical,
  isTikTokHostname,
  isTikWmApiHost,
  type PinnedVideoRequestFn,
  type VideoUrlLookup,
} from './urlGuard.ts';

import type { PersistProjectMediaFn } from '../ingest/persistProjectMedia.ts';

export interface VideoExtractionServiceDeps {
  store: Pick<WorkspaceStore, 'get'>;
  mediaDir: string;
  getSeam?: (name: string) => unknown;
  fetcher?: typeof fetch;
  /** Optional Node http(s).request implementation for pinned socket testing. */
  requestImpl?: PinnedVideoRequestFn;
  /** Optional DNS lookup override for deterministic SSRF testing. */
  lookup?: VideoUrlLookup;
  /** Maximum allowed downloaded video size in bytes. */
  maxVideoBytes?: number;
  /** Maximum allowed downloaded image size in bytes. */
  maxImageBytes?: number;
  /** Maximum allowed downloaded audio size in bytes. */
  maxAudioBytes?: number;
  /** Maximum allowed carousel images per extraction. */
  maxCarouselImages?: number;
  /** Optional project-local persister; moves downloaded staging files into `<ProjectRoot>/assets/imported/`. */
  persistProjectMedia?: PersistProjectMediaFn;
}

const MAX_FALLBACK_JSON_BYTES = 1024 * 1024;
const MEDIA_SNIFF_BYTES = 512;
const CAROUSEL_DOWNLOAD_CONCURRENCY = 4;
const NON_MEDIA_BODY_RE = /^\s*(?:<!doctype\s|<html[\s>]|<\?xml[\s?]|<head[\s>]|<body[\s>]|<Error[\s>]|<\?php)/i;

const IMAGE_EXT_BY_MIME: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/avif': '.avif',
};

const AUDIO_FORMAT_BY_MIME: Record<string, { ext: string; format: string }> = {
  'audio/mp4': { ext: '.m4a', format: 'm4a' },
  'audio/mpeg': { ext: '.mp3', format: 'mp3' },
  'audio/aac': { ext: '.aac', format: 'aac' },
  'audio/wav': { ext: '.wav', format: 'wav' },
  'audio/ogg': { ext: '.ogg', format: 'ogg' },
  'audio/opus': { ext: '.opus', format: 'opus' },
  'audio/flac': { ext: '.flac', format: 'flac' },
};

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asNonEmptyText(value: unknown): string {
  return typeof value === 'string' && value.trim() ? value.trim() : '';
}

function firstUrlEntry(list: unknown): string {
  for (const item of asArray(list)) {
    const candidate = asNonEmptyText(item);
    if (isSafeHttpUrlLexical(candidate)) return candidate;
  }
  return '';
}

function isHeicUrl(url: string): boolean {
  return /\.heic(?:$|\?)|~[^/?]*\.heic/i.test(url);
}

function isRasterExtUrl(url: string): boolean {
  return /\.(?:jpe?g|png|webp|gif|avif)(?:$|\?)/i.test(url);
}

function pickRenderableImageUrl(values: unknown[]): string {
  const candidates: string[] = [];
  for (const value of values) {
    const candidate = asNonEmptyText(value);
    if (candidate && isSafeHttpUrlLexical(candidate)) {
      candidates.push(candidate);
    }
  }
  if (candidates.length === 0) return '';
  return candidates.find(isRasterExtUrl)
    || candidates.find((url) => !isHeicUrl(url))
    || candidates[0]!;
}

function isAudioLikeUrl(url: string): boolean {
  if (!url) return false;
  return /[?&]mime_type=audio_|\.(?:mp3|m4a|aac|wav|ogg|opus|flac)(?:$|\?)/i.test(url);
}

/**
 * 探测视频 URL 对应扩展名，兜底 .mp4
 */
function detectVideoExt(url: string): string {
  try {
    const pathname = new URL(url).pathname;
    const ext = extname(pathname).toLowerCase();
    if (['.mp4', '.mov', '.webm', '.m4v'].includes(ext)) {
      return ext;
    }
  } catch {
    // fallback
  }
  return '.mp4';
}

function createByteLimitTransform(maxBytes: number, subjectLabel: string): Transform {
  let received = 0;
  return new Transform({
    transform(chunk, _encoding, callback) {
      received += Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(String(chunk));
      if (received > maxBytes) {
        callback(
          new VideoExtractionError(
            'download-too-large',
            `${subjectLabel}超出最大允许体积限制（${Math.round(maxBytes / (1024 * 1024))} MB）`,
            413,
          ),
        );
        return;
      }
      callback(null, chunk);
    },
  });
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  const contentLength = Number(response.headers?.get?.('content-length') ?? 0);
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await response.body?.cancel?.().catch(() => {});
    throw new VideoExtractionError('download-too-large', '解析响应体积超出限制', 413);
  }
  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          total += value.byteLength;
          if (total > maxBytes) {
            await reader.cancel().catch(() => {});
            throw new VideoExtractionError('download-too-large', '解析响应体积超出限制', 413);
          }
          chunks.push(value);
        }
      }
    } finally {
      reader.releaseLock();
    }
    return Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength))).toString('utf8');
  }
  if (typeof response.text === 'function') {
    const text = await response.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw new VideoExtractionError('download-too-large', '解析响应体积超出限制', 413);
    }
    return text;
  }
  return JSON.stringify(await response.json());
}

function readLeadingBytes(filePath: string, maxBytes = MEDIA_SNIFF_BYTES): Buffer {
  const fd = openSync(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(maxBytes);
    const bytesRead = readSync(fd, buf, 0, maxBytes, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    closeSync(fd);
  }
}

function safeUnlink(filePath: string): void {
  if (!existsSync(filePath)) return;
  try {
    unlinkSync(filePath);
  } catch (err) {
    console.debug?.('[videoExtraction] Failed to remove temp file:', err instanceof Error ? err.message : String(err));
  }
}

interface DownloadMediaOptions {
  fetcher: typeof fetch;
  requestImpl?: PinnedVideoRequestFn;
  lookup?: VideoUrlLookup;
  skipDns: boolean;
  allowSyntheticProxyForHostname?: (hostname: string) => boolean;
  maxBytes: number;
  subjectLabel: string;
  isAllowedContentType: (contentType: string | null | undefined) => boolean;
  rejectContentTypePrefix: string;
}

async function downloadValidatedToTempFile(
  url: string,
  destDir: string,
  options: DownloadMediaOptions,
): Promise<{ tempPath: string; finalUrl: string; contentType: string | null }> {
  if (!existsSync(destDir)) mkdirSync(destDir, { recursive: true });

  const { response, finalUrl } = await fetchWithSafeRedirects(url, {
    fetcher: options.fetcher,
    requestImpl: options.requestImpl,
    lookup: options.lookup,
    skipDns: options.skipDns,
    allowSyntheticProxyForHostname: options.allowSyntheticProxyForHostname,
  });

  if (!response.ok) {
    await response.body?.cancel?.().catch(() => {});
    throw new VideoExtractionError(
      'download-failed',
      `${options.subjectLabel}下载失败：HTTP ${response.status}`,
      502,
    );
  }

  const contentType = response.headers?.get?.('content-type') ?? null;
  if (!options.isAllowedContentType(contentType)) {
    await response.body?.cancel?.().catch(() => {});
    throw new VideoExtractionError(
      'unsafe-content-type',
      `${options.rejectContentTypePrefix}：${contentType ?? 'unknown'}`,
      415,
    );
  }

  const contentLengthHeader = response.headers?.get?.('content-length');
  if (contentLengthHeader) {
    const declaredLength = Number(contentLengthHeader);
    if (Number.isFinite(declaredLength) && declaredLength > options.maxBytes) {
      await response.body?.cancel?.().catch(() => {});
      throw new VideoExtractionError(
        'download-too-large',
        `${options.subjectLabel}超出最大允许体积限制（${Math.round(options.maxBytes / (1024 * 1024))} MB）`,
        413,
      );
    }
  }

  const tempPath = join(destDir, `.tmp_${randomUUID().slice(0, 12)}.part`);
  try {
    if (response.body && typeof response.body.getReader === 'function') {
      const nodeStream = Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]);
      await pipeline(
        nodeStream,
        createByteLimitTransform(options.maxBytes, options.subjectLabel),
        createWriteStream(tempPath),
      );
    } else if (typeof response.arrayBuffer === 'function') {
      const buffer = Buffer.from(await response.arrayBuffer());
      if (buffer.length > options.maxBytes) {
        throw new VideoExtractionError(
          'download-too-large',
          `${options.subjectLabel}超出最大允许体积限制（${Math.round(options.maxBytes / (1024 * 1024))} MB）`,
          413,
        );
      }
      writeFileSync(tempPath, buffer);
    } else {
      throw new VideoExtractionError('download-failed', '不支持的响应数据流格式', 502);
    }

    return { tempPath, finalUrl, contentType };
  } catch (err) {
    safeUnlink(tempPath);
    if (err instanceof VideoExtractionError) throw err;
    throw new VideoExtractionError(
      'download-failed',
      `${options.subjectLabel}写入磁盘失败: ${err instanceof Error ? err.message : String(err)}`,
      502,
    );
  }
}

async function downloadVideoToDisk(
  url: string,
  destDir: string,
  options: {
    fetcher: typeof fetch;
    requestImpl?: PinnedVideoRequestFn;
    lookup?: VideoUrlLookup;
    skipDns: boolean;
    maxVideoBytes: number;
  },
): Promise<string> {
  const { tempPath, finalUrl } = await downloadValidatedToTempFile(url, destDir, {
    fetcher: options.fetcher,
    requestImpl: options.requestImpl,
    lookup: options.lookup,
    skipDns: options.skipDns,
    allowSyntheticProxyForHostname: isReviewedSocialMediaCdnHost,
    maxBytes: options.maxVideoBytes,
    subjectLabel: '视频文件',
    isAllowedContentType: isAllowedVideoContentType,
    rejectContentTypePrefix: '拒绝非视频响应类型',
  });

  const ext = detectVideoExt(finalUrl);
  const filename = `video_${randomUUID().slice(0, 8)}${ext}`;
  const targetPath = join(destDir, filename);
  try {
    renameSync(tempPath, targetPath);
    return filename;
  } catch (err) {
    safeUnlink(tempPath);
    throw new VideoExtractionError(
      'download-failed',
      `视频写入磁盘失败: ${err instanceof Error ? err.message : String(err)}`,
      502,
    );
  }
}

async function downloadImageToDisk(
  url: string,
  destDir: string,
  index: number,
  options: {
    fetcher: typeof fetch;
    requestImpl?: PinnedVideoRequestFn;
    lookup?: VideoUrlLookup;
    skipDns: boolean;
    maxImageBytes: number;
  },
): Promise<ExtractedImageItem> {
  const { tempPath } = await downloadValidatedToTempFile(url, destDir, {
    fetcher: options.fetcher,
    requestImpl: options.requestImpl,
    lookup: options.lookup,
    skipDns: options.skipDns,
    allowSyntheticProxyForHostname: isReviewedSocialMediaCdnHost,
    maxBytes: options.maxImageBytes,
    subjectLabel: '图片文件',
    isAllowedContentType: isAllowedImageContentType,
    rejectContentTypePrefix: '拒绝非图片响应类型',
  });

  try {
    const head = readLeadingBytes(tempPath);
    const headText = head.toString('latin1');
    if (NON_MEDIA_BODY_RE.test(headText)) {
      throw new VideoExtractionError('unsafe-content-type', '拒绝非图片响应内容', 415);
    }
    const sniffed = sniffMimeType(head);
    const ext = sniffed ? IMAGE_EXT_BY_MIME[sniffed] : undefined;
    if (!sniffed || !ext) {
      throw new VideoExtractionError(
        'unsafe-content-type',
        `拒绝不支持的图片内容类型：${sniffed ?? 'unknown'}`,
        415,
      );
    }
    const filename = `img_${randomUUID().slice(0, 8)}${ext}`;
    const targetPath = join(destDir, filename);
    renameSync(tempPath, targetPath);
    const mediaUrl = `${WORKFLOW_ROUTE_PREFIX}/media/images/${filename}`;
    return {
      imagePath: targetPath,
      mediaUrl,
      previewUrl: mediaUrl,
      mimeType: sniffed,
      index,
    };
  } catch (err) {
    safeUnlink(tempPath);
    if (err instanceof VideoExtractionError) throw err;
    throw new VideoExtractionError(
      'download-failed',
      `图片写入磁盘失败: ${err instanceof Error ? err.message : String(err)}`,
      502,
    );
  }
}

async function downloadAudioToDisk(
  url: string,
  destDir: string,
  options: {
    fetcher: typeof fetch;
    requestImpl?: PinnedVideoRequestFn;
    lookup?: VideoUrlLookup;
    skipDns: boolean;
    maxAudioBytes: number;
    title?: string;
    duration?: number;
  },
): Promise<ExtractedAudioItem> {
  const { tempPath, contentType } = await downloadValidatedToTempFile(url, destDir, {
    fetcher: options.fetcher,
    requestImpl: options.requestImpl,
    lookup: options.lookup,
    skipDns: options.skipDns,
    allowSyntheticProxyForHostname: isReviewedSocialMediaCdnHost,
    maxBytes: options.maxAudioBytes,
    subjectLabel: '音频文件',
    isAllowedContentType: isAllowedAudioContentType,
    rejectContentTypePrefix: '拒绝非音频响应类型',
  });

  try {
    const head = readLeadingBytes(tempPath);
    const headText = head.toString('latin1');
    if (NON_MEDIA_BODY_RE.test(headText)) {
      throw new VideoExtractionError('unsafe-content-type', '拒绝非音频响应内容', 415);
    }
    const rawSniffed = sniffMimeType(head);
    const responseMime = (contentType ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
    const effectiveMime =
      rawSniffed === 'video/mp4' && responseMime.startsWith('audio/')
        ? 'audio/mp4'
        : rawSniffed;
    const mapped = effectiveMime ? AUDIO_FORMAT_BY_MIME[effectiveMime] : undefined;
    if (!effectiveMime || !mapped) {
      throw new VideoExtractionError(
        'unsafe-content-type',
        `拒绝不支持的音频内容类型：${rawSniffed ?? 'unknown'}`,
        415,
      );
    }
    const filename = `audio_${randomUUID().slice(0, 8)}${mapped.ext}`;
    const targetPath = join(destDir, filename);
    renameSync(tempPath, targetPath);
    const mediaUrl = `${WORKFLOW_ROUTE_PREFIX}/media/audio/${filename}`;
    return {
      audioPath: targetPath,
      mediaUrl,
      previewUrl: mediaUrl,
      title: options.title,
      duration: options.duration,
      format: mapped.format,
      mimeType: effectiveMime,
    };
  } catch (err) {
    safeUnlink(tempPath);
    if (err instanceof VideoExtractionError) throw err;
    throw new VideoExtractionError(
      'download-failed',
      `音频写入磁盘失败: ${err instanceof Error ? err.message : String(err)}`,
      502,
    );
  }
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<Array<PromiseSettledResult<R>>> {
  const results: Array<PromiseSettledResult<R>> = new Array(items.length);
  let nextIndex = 0;
  const workerCount = Math.min(Math.max(1, limit), items.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (true) {
        const current = nextIndex;
        nextIndex += 1;
        if (current >= items.length) break;
        try {
          const value = await worker(items[current]!, current);
          results[current] = { status: 'fulfilled', value };
        } catch (reason) {
          results[current] = { status: 'rejected', reason };
        }
      }
    }),
  );
  return results;
}

/**
 * Bounded one-level unwrap of common social-data gateway envelopes.
 */
function unwrapSocialLayers(data: unknown): Array<Record<string, unknown>> {
  const root = asObject(data);
  const nested = Object.keys(asObject(root.data)).length > 0 ? asObject(root.data) : null;
  const firstOf = (container: Record<string, unknown> | null, key: string): Record<string, unknown> | null => {
    if (!container) return null;
    const item = asArray(container[key])[0];
    return Object.keys(asObject(item)).length > 0 ? asObject(item) : null;
  };
  const wrappedData = (wrapper: Record<string, unknown> | null): Record<string, unknown> | null => {
    if (!wrapper) return null;
    const inner = asObject(wrapper.data);
    return Object.keys(inner).length > 0 ? inner : null;
  };

  const rootFirstItem = firstOf(root, 'items');
  const nestedFirstItem = firstOf(nested, 'items');
  const rootResult = Object.keys(asObject(root.result)).length > 0 ? asObject(root.result) : null;
  const nestedResult = nested && Object.keys(asObject(nested.result)).length > 0 ? asObject(nested.result) : null;
  const candidates = [
    rootFirstItem,
    wrappedData(rootFirstItem),
    nested,
    nestedFirstItem,
    wrappedData(nestedFirstItem),
    rootResult,
    wrappedData(rootResult),
    nestedResult,
    firstOf(nested, 'aweme_list'),
    firstOf(nested, 'contents'),
    nested && Object.keys(asObject(nested.aweme_detail)).length > 0 ? asObject(nested.aweme_detail) : null,
    Object.keys(asObject(root.aweme_detail)).length > 0 ? asObject(root.aweme_detail) : null,
    firstOf(root, 'aweme_list'),
    firstOf(root, 'item_list'),
  ];
  const layers: Array<Record<string, unknown>> = [root];
  for (const candidate of candidates) {
    if (candidate && !layers.includes(candidate)) {
      layers.push(candidate);
    }
  }
  return layers;
}

// Hub 已校验外层响应。data 和消息正文仍可能包含业务错误，不能把残留素材当成成功结果。
function hasSocialFailure(layer: Record<string, unknown>): boolean {
  const { error, ok, success } = layer;
  if (ok === false || success === false) return true;
  if (error && (typeof error !== 'object' || Object.keys(error).length > 0)) return true;
  return [layer.code, layer.status, layer.status_code].some((value) => {
    if (typeof value !== 'number' && typeof value !== 'string') return false;
    const numeric = Number(value);
    return numeric < 0 || numeric >= 400
      || /^(?:error|failed|failure|denied|forbidden|unauthorized|capability-disabled|needs-omnimux|quota-exceeded|omnimux-unconfigured)$/i.test(String(value).trim());
  });
}

function extractImageUrlsFromLayers(
  layers: Array<Record<string, unknown>>,
  maxImages: number,
): { urls: string[]; hasImagePostInfo: boolean } {
  const collected: string[] = [];
  const seen = new Set<string>();
  let hasImagePostInfo = false;

  const pushImage = (url: string) => {
    if (!url || seen.has(url) || collected.length >= maxImages) return;
    if (isHeicUrl(url) && !isRasterExtUrl(url)) return;
    seen.add(url);
    collected.push(url);
  };

  const hasAnyLayerVideo = layers.some((layer) => Boolean(
    layer.video_url
    || layer.play_url
    || layer.play
    || layer.download_url
    || layer.video
    || asArray(layer.videos).length > 0
    || asArray(layer.video_versions).length > 0,
  ));

  for (const layer of layers) {
    const imagePostImages = asArray(asObject(layer.image_post_info).images);
    if (imagePostImages.length > 0) hasImagePostInfo = true;
    for (const raw of imagePostImages) {
      const item = asObject(raw);
      const url = pickRenderableImageUrl([
        ...asArray(asObject(item.display_image).url_list),
        ...asArray(asObject(item.owner_watermark_image).url_list),
        ...asArray(asObject(item.user_watermark_image).url_list),
        ...asArray(asObject(item.image_URL).url_list),
        ...asArray(asObject(item.thumbnail).url_list),
        item.url,
        item.src,
      ]);
      pushImage(url);
    }

    // Instagram carousel_media[]
    for (const raw of asArray(layer.carousel_media)) {
      const item = asObject(raw);
      const candidates = asArray(asObject(item.image_versions2).candidates);
      const bestCandidate = asObject(candidates[0]).url;
      const url = pickRenderableImageUrl([bestCandidate, item.display_url, item.url, item.src]);
      pushImage(url);
    }

    // X / Twitter mediaDetails / entities.media / media.photo
    for (const list of [layer.mediaDetails, asObject(layer.extended_entities).media, asObject(layer.entities).media]) {
      for (const raw of asArray(list)) {
        const item = asObject(raw);
        const type = asNonEmptyText(item.type).toLowerCase();
        if (type === 'photo' || type === 'image') {
          pushImage(pickRenderableImageUrl([item.media_url_https, item.media_url, item.display_url, item.url, item.src]));
        }
      }
    }
    for (const raw of [
      ...asArray(asObject(layer.media).photo),
      ...asArray(asObject(layer.media).photos),
      ...asArray(layer.photos),
    ]) {
      if (typeof raw === 'string') {
        pushImage(pickRenderableImageUrl([raw]));
      } else {
        const item = asObject(raw);
        pushImage(pickRenderableImageUrl([item.media_url_https, item.media_url, item.display_url, item.url, item.src]));
      }
    }

    // Flat images[] / image_urls[]
    for (const raw of [...asArray(layer.images), ...asArray(layer.image_urls)]) {
      if (typeof raw === 'string') {
        pushImage(pickRenderableImageUrl([raw]));
      } else {
        const item = asObject(raw);
        pushImage(
          pickRenderableImageUrl([
            ...asArray(asObject(item.display_image).url_list),
            ...asArray(item.url_list),
            item.url,
            item.src,
            item.display_url,
          ]),
        );
      }
    }

    // Single-image Instagram post fallback when no video exists across any layer
    if (!hasAnyLayerVideo) {
      const candidates = asArray(asObject(layer.image_versions2).candidates);
      const single = pickRenderableImageUrl([layer.display_url, asObject(candidates[0]).url, layer.image_url]);
      pushImage(single);
    }
  }

  return { urls: collected, hasImagePostInfo };
}

function extractAudioMetaFromLayers(
  layers: Array<Record<string, unknown>>,
  hasCarouselImages: boolean,
): { audioUrl: string; audioTitle?: string; audioDuration?: number } {
  let audioUrl = '';
  let audioTitle: string | undefined;
  let audioDuration: number | undefined;

  for (const layer of layers) {
    const musicInfo = asObject(layer.music_info);
    const musicObj = asObject(layer.music);
    const addedSound = asObject(layer.added_sound_music_info);

    if (!audioTitle) {
      audioTitle =
        asNonEmptyText(musicInfo.title)
        || asNonEmptyText(musicObj.title)
        || asNonEmptyText(addedSound.title)
        || undefined;
    }
    if (audioDuration === undefined) {
      const dur =
        (typeof musicInfo.duration === 'number' && musicInfo.duration > 0 ? musicInfo.duration : undefined)
        ?? (typeof musicObj.duration === 'number' && musicObj.duration > 0 ? musicObj.duration : undefined)
        ?? (typeof addedSound.duration === 'number' && addedSound.duration > 0 ? addedSound.duration : undefined);
      if (dur !== undefined) audioDuration = dur;
    }

    if (!audioUrl) {
      const candidates = [
        musicInfo.play,
        firstUrlEntry(asObject(musicInfo.play_url).url_list),
        typeof layer.music === 'string' ? layer.music : '',
        musicObj.play,
        firstUrlEntry(asObject(musicObj.play_url).url_list),
        addedSound.play,
        firstUrlEntry(asObject(addedSound.play_url).url_list),
        layer.audio_url,
        layer.bgm_url,
      ];
      for (const candidate of candidates) {
        const clean = asNonEmptyText(candidate);
        if (isSafeHttpUrlLexical(clean)) {
          audioUrl = clean;
          break;
        }
      }
    }

    if (!audioUrl && hasCarouselImages) {
      const playLike = [
        layer.play,
        layer.wmplay,
        firstUrlEntry(asObject(asObject(layer.video).play_addr).url_list),
      ]
        .map(asNonEmptyText)
        .find((u) => isSafeHttpUrlLexical(u) && isAudioLikeUrl(u));
      if (playLike) audioUrl = playLike;
    }
  }

  return { audioUrl, audioTitle, audioDuration };
}

function extractVideoMetaFromLayers(layers: Array<Record<string, unknown>>): {
  videoUrl: string;
  title?: string;
  coverUrl?: string;
  duration?: number;
} {
  let videoUrl = '';
  let title: string | undefined;
  let coverUrl: string | undefined;
  let duration: number | undefined;

  for (const layer of layers) {
    if (!title) {
      title = asNonEmptyText(layer.title) || asNonEmptyText(layer.desc) || asNonEmptyText(layer.text) || undefined;
    }
    if (!coverUrl) {
      const cover = pickRenderableImageUrl([
        layer.cover_url,
        layer.thumbnail_url,
        layer.origin_cover,
        layer.cover,
        firstUrlEntry(asObject(asObject(layer.video).cover).url_list),
      ]);
      if (cover) coverUrl = cover;
    }
    if (duration === undefined && typeof layer.duration === 'number') {
      duration = layer.duration;
    }
    if (!videoUrl) {
      const mediaObj = asObject(layer.media);
      const videoList = asArray(mediaObj.video);
      const firstMediaVideo = asObject(videoList[0]);
      const firstVariant = asObject(asArray(firstMediaVideo.variants)[0]);
      const entitiesMedia = asArray(asObject(layer.entities).media);
      const firstEntityMedia = asObject(entitiesMedia[0]);
      const variants = asArray(asObject(firstEntityMedia.video_info).variants);
      const mp4Variant = variants.find((v) => asObject(v).content_type === 'video/mp4');
      const videoObj = asObject(layer.video);
      const videoVersions = asArray(layer.video_versions);

      const candidates = [
        layer.video_url,
        layer.play_url,
        layer.play,
        layer.download_url,
        typeof layer.video === 'string' ? layer.video : '',
        asArray(layer.videos)[0],
        firstUrlEntry(asObject(videoObj.play_addr).url_list),
        firstUrlEntry(asObject(videoObj.playAddr).url_list),
        firstUrlEntry(asObject(videoObj.download_addr).url_list),
        asObject(videoVersions[0]).url,
        firstVariant.url,
        asObject(mp4Variant).url,
      ];
      for (const candidate of candidates) {
        const clean = asNonEmptyText(candidate);
        if (isSafeHttpUrlLexical(clean)) {
          videoUrl = clean;
          break;
        }
      }
    }
  }

  return { videoUrl, title, coverUrl, duration };
}

// Node fetch 的网络故障由 TypeError.cause 携带。普通异常（包括取消）不能授权转发。
const RETRYABLE_TRANSPORT_CODES = new Set([
  'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH',
  'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_SOCKET',
]);

function noMediaFound() {
  return new VideoExtractionError(
    'no-video-found',
    '未能从此链接提取到有效素材，请检查该社媒链接是否有效且公开可见',
    422,
  );
}

/**
 * 创建社媒素材提取服务，支持视频与轮播图文/独立音频分离提取。
 */
export function createVideoExtractionService(deps: VideoExtractionServiceDeps) {
  const fetcher = deps.fetcher ?? globalThis.fetch;
  // In production (`deps.fetcher` omitted), always enforce real DNS resolution and pinned sockets.
  // When a unit test injects a mock `fetcher` without `lookup`/`requestImpl`, lexical/IP/redirect/size
  // guards still run while avoiding live DNS failures for RFC 2606 test domains.
  const skipDns = Boolean(deps.fetcher) && !deps.lookup && !deps.requestImpl;
  const maxVideoBytes = deps.maxVideoBytes ?? DEFAULT_MAX_VIDEO_BYTES;
  const maxImageBytes = deps.maxImageBytes ?? DEFAULT_MAX_IMAGE_BYTES;
  const maxAudioBytes = deps.maxAudioBytes ?? DEFAULT_MAX_AUDIO_BYTES;
  const maxCarouselImages = deps.maxCarouselImages ?? DEFAULT_MAX_CAROUSEL_IMAGES;

  return async (workspaceId: string, input: Required<ExtractVideoRequest>): Promise<ExtractVideoResult> => {
    // 1. 校验工作区存在性 & 链接语法/字面主机安全性（调用中枢前不触发多余本机 DNS 预检）
    deps.store.get(workspaceId);

    const targetUrl = input.url.trim();
    const parsedTarget = await assertSafeRemoteVideoUrl(targetUrl, { skipDns: true });
    // 先按路径判定媒体直链。来源和签名等查询参数仅用于下载，不参与帖子识别。
    const directVideo = /\.(mp4|webm|mov|m4v)$/i.test(parsedTarget.pathname);
    const detected = directVideo ? null : extractSocialVideoUrl(targetUrl);
    const platform = detected?.platform || 'tiktok';
    const isTikTokPhotoUrl = isTikTokHostname(parsedTarget.hostname) && /\/photo\/\d+/i.test(parsedTarget.pathname);

    let extractedVideoUrl = directVideo ? targetUrl : '';
    let useTikTokFallback = false;
    let extractedImageUrls: string[] = [];
    let extractedAudioUrl = '';
    let audioTitle: string | undefined;
    let audioDuration: number | undefined;
    let title: string | undefined;
    let coverUrl: string | undefined;
    let duration: number | undefined;

    // 2. 社媒服务与工具共享 Hub 的能力门禁，媒体直链不需要解析。
    const socialData = (directVideo ? undefined : deps.getSeam?.('socialData')) as {
      fetch?: (args: { platform: string; capability: string; url: string }) => Promise<{ data?: unknown }>;
    } | undefined;

    if (!directVideo && (detected || isTikTokHostname(parsedTarget.hostname)) && typeof socialData?.fetch !== 'function') {
      throw new VideoExtractionError('needs-provider', '社媒服务未加载，请检查 OmniMux 插件是否启用', 503);
    }
    if (typeof socialData?.fetch === 'function') {
      let data: unknown;
      try {
        const capability = platform === 'x' ? 'tweet' : platform === 'instagram' ? 'post' : 'video';
        const res = await socialData.fetch({
          platform,
          capability,
          url: targetUrl,
        });
        data = res?.data;
      } catch (error) {
        // 仅临时解析失败允许走已有的 TikTok 备用路径，不能绕过明确拒绝。
        const { code, status, retryable } = asObject(error);
        if (code === 'capability-disabled' || code === 'needs-omnimux'
          || code === 'omnimux-unconfigured' || code === 'quota-exceeded') throw error;
        // 业务拒绝会被 Hub 归为通用请求失败，HTTP 状态不能证明可以转发。
        // 短链不含作品 ID，Hub 校验能力后会在本地转换阶段报错，尚未发起请求。
        const invalidLink = code === 'omnimux-invalid-request' && status === undefined;
        const shortLink = invalidLink && isTikTokHostname(parsedTarget.hostname)
          && (['vt.tiktok.com', 'vm.tiktok.com'].includes(parsedTarget.hostname)
            || parsedTarget.pathname.startsWith('/t/'));
        if (invalidLink && !shortLink) throw noMediaFound();
        const channelUnavailable = code === 'CHANNEL_UNAVAILABLE' && retryable === true;
        const causeCode = error instanceof TypeError ? asObject(error.cause).code : undefined;
        const transportFailure = code === undefined && status === undefined
          && typeof causeCode === 'string' && RETRYABLE_TRANSPORT_CODES.has(causeCode);
        useTikTokFallback = isTikTokHostname(parsedTarget.hostname) && (shortLink || channelUnavailable || transportFailure);
        if (!useTikTokFallback) {
          if (!channelUnavailable && (status === 401 || status === 402 || status === 403)) {
            throw new VideoExtractionError('extract-failed', '社媒服务拒绝了请求，请检查账号权限或额度', status);
          }
          throw new VideoExtractionError('extract-failed', '社媒视频提取失败，请稍后重试', 502);
        }
      }

      if (data && typeof data === 'object') {
        const layers = unwrapSocialLayers(data);
        if (layers.some(hasSocialFailure)) {
          throw new VideoExtractionError('extract-failed', '社媒视频提取失败，请稍后重试', 502);
        }
        const imageRes = extractImageUrlsFromLayers(layers, maxCarouselImages);
        const videoMeta = extractVideoMetaFromLayers(layers);
        const suppressVideoForCarousel =
          imageRes.hasImagePostInfo
          || (imageRes.urls.length > 0 && (
            isTikTokHostname(parsedTarget.hostname)
            || isTikTokPhotoUrl
            || !videoMeta.videoUrl
            || isAudioLikeUrl(videoMeta.videoUrl)
            || videoMeta.duration === 0
          ));

        title = videoMeta.title;
        coverUrl = videoMeta.coverUrl;
        duration = videoMeta.duration;

        if (suppressVideoForCarousel) {
          extractedImageUrls = imageRes.urls;
          const audioMeta = extractAudioMetaFromLayers(layers, true);
          extractedAudioUrl = audioMeta.audioUrl;
          audioTitle = audioMeta.audioTitle;
          audioDuration = audioMeta.audioDuration;
        } else if (videoMeta.videoUrl) {
          extractedVideoUrl = videoMeta.videoUrl;
        } else if (imageRes.urls.length > 0) {
          extractedImageUrls = imageRes.urls;
          const audioMeta = extractAudioMetaFromLayers(layers, true);
          extractedAudioUrl = audioMeta.audioUrl;
          audioTitle = audioMeta.audioTitle;
          audioDuration = audioMeta.audioDuration;
        }
      }
    }

    // 3. 仅在上面的明确失败分支启用备用解析。空响应或纯文本也可能表示拒绝。
    if (useTikTokFallback) {
      try {
        const { response: fallbackResp } = await fetchWithSafeRedirects(
          `https://www.tikwm.com/api/?url=${encodeURIComponent(targetUrl)}`,
          {
            fetcher,
            requestImpl: deps.requestImpl,
            lookup: deps.lookup,
            skipDns,
            allowSyntheticProxyForHostname: (h) => isTikWmApiHost(h) || isReviewedSocialMediaCdnHost(h),
            timeoutMs: 15_000,
            headers: {
              'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
            },
          },
        );
        if (fallbackResp.ok) {
          const rawText = await readBoundedText(fallbackResp, MAX_FALLBACK_JSON_BYTES);
          const json = asObject(JSON.parse(rawText));
          const d = asObject(json.data);
          if (json.data && !hasSocialFailure(json) && !hasSocialFailure(d)) {
            const tikwmLayers = [d];
            const imageRes = extractImageUrlsFromLayers(tikwmLayers, maxCarouselImages);
            const fallbackTitle = asNonEmptyText(d.title) || undefined;
            if (imageRes.urls.length > 0) {
              extractedImageUrls = imageRes.urls;
              title = title || fallbackTitle;
              const audioMeta = extractAudioMetaFromLayers(tikwmLayers, true);
              extractedAudioUrl = audioMeta.audioUrl;
              audioTitle = audioMeta.audioTitle;
              audioDuration = audioMeta.audioDuration;
              const nonHeicCover = pickRenderableImageUrl([d.cover, d.origin_cover]);
              coverUrl = coverUrl || (nonHeicCover && !isHeicUrl(nonHeicCover) ? nonHeicCover : imageRes.urls[0]);
            } else {
              const playUrl = asNonEmptyText(d.play) || asNonEmptyText(d.wmplay) || asNonEmptyText(d.hdplay) || asNonEmptyText(asArray(d.videos)[0]);
              if (isSafeHttpUrlLexical(playUrl)) {
                extractedVideoUrl = playUrl;
                title = title || fallbackTitle;
                coverUrl = coverUrl || pickRenderableImageUrl([d.cover, d.origin_cover]) || undefined;
                duration = duration ?? (typeof d.duration === 'number' ? d.duration : undefined);
              }
            }
          }
        }
      } catch {
        // Fallback ignore
      }
    }

    // 4. 若为图文轮播，分别下载图片与独立背景音频
    if (extractedImageUrls.length > 0) {
      const imagesDir = join(deps.mediaDir, 'images');
      const settledImages = await mapWithConcurrency(
        extractedImageUrls,
        CAROUSEL_DOWNLOAD_CONCURRENCY,
        (imageUrl, index) =>
          downloadImageToDisk(imageUrl, imagesDir, index, {
            fetcher,
            requestImpl: deps.requestImpl,
            lookup: deps.lookup,
            skipDns,
            maxImageBytes,
          }),
      );

      const downloadedImages: ExtractedImageItem[] = [];
      let lastImageError: unknown;
      for (const settled of settledImages) {
        if (settled.status === 'fulfilled') {
          let imageItem = settled.value;
          if (deps.persistProjectMedia) {
            const persisted = await deps.persistProjectMedia({
              workspaceId,
              sourcePath: imageItem.imagePath,
              mode: 'move',
              bucket: 'imported',
              materialType: 'image',
              filename: `${title || 'carousel'}_${imageItem.index + 1}`,
              mimeType: imageItem.mimeType,
              lineage: {
                kind: 'video_extraction_carousel_image',
                sourceUrl: targetUrl,
                platform,
                nodeId: input.nodeId,
                index: imageItem.index,
              },
            });
            if (persisted) {
              imageItem = {
                imagePath: persisted.destAbs,
                mediaUrl: persisted.url,
                previewUrl: persisted.url,
                mimeType: persisted.mimeType,
                relativePath: persisted.relativePath,
                relPath: persisted.relPath,
                sha256: persisted.sha256,
                assetId: persisted.assetId,
                sizeBytes: persisted.sizeBytes,
                index: imageItem.index,
              };
            }
          }
          downloadedImages.push(imageItem);
        } else {
          lastImageError = settled.reason;
        }
      }

      if (downloadedImages.length === 0) {
        if (lastImageError instanceof VideoExtractionError) throw lastImageError;
        throw new VideoExtractionError(
          'download-failed',
          '轮播图片下载失败，请检查链接可访问性或稍后重试',
          502,
        );
      }

      let downloadedAudio: ExtractedAudioItem | undefined;
      if (extractedAudioUrl) {
        try {
          const audioDir = join(deps.mediaDir, 'audio');
          downloadedAudio = await downloadAudioToDisk(extractedAudioUrl, audioDir, {
            fetcher,
            requestImpl: deps.requestImpl,
            lookup: deps.lookup,
            skipDns,
            maxAudioBytes,
            title: audioTitle,
            duration: audioDuration,
          });
        } catch (err) {
          console.warn('[videoExtraction] Carousel audio download skipped:', err instanceof Error ? err.message : String(err));
        }
        if (downloadedAudio && deps.persistProjectMedia) {
          try {
            const persistedAudio = await deps.persistProjectMedia({
              workspaceId,
              sourcePath: downloadedAudio.audioPath,
              mode: 'move',
              bucket: 'imported',
              materialType: 'audio',
              filename: audioTitle || 'carousel_bgm',
              mimeType: downloadedAudio.mimeType,
              durationSec: downloadedAudio.duration,
              lineage: {
                kind: 'video_extraction_carousel_audio',
                sourceUrl: targetUrl,
                platform,
                nodeId: input.nodeId,
              },
            });
            if (persistedAudio) {
              downloadedAudio = {
                ...downloadedAudio,
                audioPath: persistedAudio.destAbs,
                mediaUrl: persistedAudio.url,
                previewUrl: persistedAudio.url,
                mimeType: persistedAudio.mimeType,
                relativePath: persistedAudio.relativePath,
                relPath: persistedAudio.relPath,
                sha256: persistedAudio.sha256,
                assetId: persistedAudio.assetId,
                sizeBytes: persistedAudio.sizeBytes,
              };
            }
          } catch (persistErr) {
            try {
              unlinkSync(downloadedAudio.audioPath);
            } catch (unlinkErr) {
              if ((unlinkErr as NodeJS.ErrnoException)?.code !== 'ENOENT') {
                console.warn('[videoExtraction] Failed to unlink staged carousel audio:', unlinkErr instanceof Error ? unlinkErr.message : String(unlinkErr));
              }
            }
            console.warn('[videoExtraction] Carousel audio persist failed; dropping unpersisted audio:', persistErr instanceof Error ? persistErr.message : String(persistErr));
            downloadedAudio = undefined;
          }
        }
      }

      const firstImage = downloadedImages[0]!;
      return {
        mediaKind: 'carousel',
        videoPath: '',
        mediaUrl: firstImage.mediaUrl,
        previewUrl: firstImage.previewUrl,
        ...(firstImage.relativePath ? { relativePath: firstImage.relativePath, relPath: firstImage.relPath } : {}),
        ...(firstImage.sha256 ? { sha256: firstImage.sha256 } : {}),
        ...(firstImage.assetId ? { assetId: firstImage.assetId } : {}),
        title: title || (detected?.platformName ? `${detected.platformName} 图文` : '提取素材'),
        coverUrl: firstImage.mediaUrl,
        platform,
        images: downloadedImages,
        ...(downloadedAudio ? { audio: downloadedAudio } : {}),
      };
    }

    // 5. 无法提取出任何有效视频或图文素材时阻断
    if (!extractedVideoUrl) throw noMediaFound();

    // 6. 下载视频至工作区媒体目录（全链路 SSRF、重定向与体积校验），并在项目绑定时移入项目目录
    const videosDir = join(deps.mediaDir, 'videos');
    const savedFilename = await downloadVideoToDisk(extractedVideoUrl, videosDir, {
      fetcher,
      requestImpl: deps.requestImpl,
      lookup: deps.lookup,
      skipDns,
      maxVideoBytes,
    });
    const targetVideoPath = join(videosDir, savedFilename);
    const relativeMediaUrl = `${WORKFLOW_ROUTE_PREFIX}/media/videos/${savedFilename}`;
    const safeCoverUrl = isSafeHttpUrlLexical(coverUrl) && !isHeicUrl(coverUrl) ? coverUrl.trim() : undefined;
    const resolvedTitle = title || (detected?.platformName ? `${detected.platformName} 视频` : '提取素材');

    if (deps.persistProjectMedia) {
      let persistedVideo;
      try {
        persistedVideo = await deps.persistProjectMedia({
          workspaceId,
          sourcePath: targetVideoPath,
          mode: 'move',
          bucket: 'imported',
          materialType: 'video',
          filename: title || savedFilename,
          durationSec: duration,
          lineage: {
            kind: 'video_extraction',
            sourceUrl: targetUrl,
            platform: directVideo ? undefined : platform,
            nodeId: input.nodeId,
          },
        });
      } catch (err) {
        safeUnlink(targetVideoPath);
        throw err;
      }

      if (persistedVideo) {
        let localCoverUrl: string | undefined;
        let coverRelativePath: string | undefined;
        let coverSha256: string | undefined;
        let coverAssetId: string | undefined;

        if (safeCoverUrl) {
          let coverTempPath = '';
          try {
            const imagesDir = join(deps.mediaDir, 'images');
            const downloadedCover = await downloadImageToDisk(safeCoverUrl, imagesDir, 0, {
              fetcher,
              requestImpl: deps.requestImpl,
              lookup: deps.lookup,
              skipDns,
              maxImageBytes,
            });
            coverTempPath = downloadedCover.imagePath;
            const persistedCover = await deps.persistProjectMedia({
              workspaceId,
              sourcePath: downloadedCover.imagePath,
              mode: 'move',
              bucket: 'imported',
              materialType: 'image',
              filename: `${title || 'video'}_cover`,
              mimeType: downloadedCover.mimeType,
              lineage: {
                kind: 'video_extraction_cover',
                sourceUrl: targetUrl,
                platform: directVideo ? undefined : platform,
                nodeId: input.nodeId,
              },
            });
            if (persistedCover) {
              localCoverUrl = persistedCover.url;
              coverRelativePath = persistedCover.relativePath;
              coverSha256 = persistedCover.sha256;
              coverAssetId = persistedCover.assetId;
            }
          } catch (err) {
            if (coverTempPath) safeUnlink(coverTempPath);
            console.debug?.('[videoExtraction] Cover localization skipped:', err instanceof Error ? err.message : String(err));
          }
        }

        return {
          mediaKind: 'video',
          videoPath: persistedVideo.destAbs,
          mediaUrl: persistedVideo.url,
          previewUrl: persistedVideo.url,
          relativePath: persistedVideo.relativePath,
          relPath: persistedVideo.relPath,
          sha256: persistedVideo.sha256,
          assetId: persistedVideo.assetId,
          sizeBytes: persistedVideo.sizeBytes,
          mimeType: persistedVideo.mimeType,
          title: resolvedTitle,
          duration,
          ...(localCoverUrl ? { coverUrl: localCoverUrl } : {}),
          ...(coverRelativePath ? { coverRelativePath } : {}),
          ...(coverSha256 ? { coverSha256 } : {}),
          ...(coverAssetId ? { coverAssetId } : {}),
          platform: directVideo ? undefined : platform,
        };
      }
    }

    return {
      mediaKind: 'video',
      videoPath: targetVideoPath,
      mediaUrl: relativeMediaUrl,
      previewUrl: relativeMediaUrl,
      title: resolvedTitle,
      duration,
      coverUrl: safeCoverUrl,
      platform: directVideo ? undefined : platform,
    };
  };
}
