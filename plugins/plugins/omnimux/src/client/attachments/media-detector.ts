import type { ConversationAttachment } from './types.ts';

export const IMAGE_EXTENSIONS = new Set([
  'PNG',
  'JPG',
  'JPEG',
  'WEBP',
  'GIF',
  'SVG',
  'BMP',
  'ICO',
  'AVIF',
  'HEIC',
]);

export const VIDEO_EXTENSIONS = new Set([
  'MP4',
  'MOV',
  'WEBM',
  'MKV',
  'AVI',
  'M4V',
  'FLV',
  'OGV',
]);

export const AUDIO_EXTENSIONS = new Set([
  'MP3',
  'WAV',
  'OGG',
  'M4A',
  'FLAC',
  'AAC',
  'OPUS',
]);

export const TEXT_EXTENSIONS = new Set([
  'TXT',
  'MD',
  'JSON',
  'YAML',
  'YML',
  'CSV',
  'LOG',
  'HTABLE',
  'SRT',
]);

const TEXT_PREVIEWABLE_EXTENSIONS = new Set([
  'TXT',
  'MD',
  'JSON',
  'YAML',
  'YML',
  'CSV',
  'LOG',
  'SRT',
]);

const BINARY_DOCUMENT_EXTENSIONS = new Set([
  'PDF',
  'DOC',
  'DOCX',
  'XLS',
  'XLSX',
  'PPT',
  'PPTX',
  'ZIP',
  'RAR',
  '7Z',
  'BIN',
]);

export const PREVIEW_ATTACHMENT_EVENT = 'omnimux:attachments:preview';

const PATH_QUERY_KEYS = new Set(['path', 'rel', 'file', 'src']);

export type MediaThumbMode = 'image' | 'video' | 'none';
export type PreviewMediaKind = 'image' | 'video' | 'audio' | 'text';

export interface PreviewDetailItem {
  label: string;
  value: string;
}

export interface PreviewTarget {
  src?: string;
  alt: string;
  mediaKind?: PreviewMediaKind;
  poster?: string;
  audioSrc?: string;
  details?: PreviewDetailItem[];
  textContent?: string;
  fileList?: string[];
  attachmentId?: string;
  source?: 'draft' | 'submitted';
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch (err) {
    console.warn('[media-detector] decodeURIComponent failed:', err);
    return value;
  }
}

function extractUpperExtension(candidate: string): string {
  const trimmed = candidate.trim().replace(/[/\\]+$/, '');
  if (!trimmed) return '';
  const base = trimmed.split(/[/\\]/).pop() || '';
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return '';
  return base.slice(dot + 1).toUpperCase();
}

function collectUrlExtensions(url: string): { extensions: string[]; pathname: string; which: string } {
  const hashAt = url.indexOf('#');
  const withoutHash = hashAt >= 0 ? url.slice(0, hashAt) : url;
  const queryAt = withoutHash.indexOf('?');
  const pathPart = queryAt >= 0 ? withoutHash.slice(0, queryAt) : withoutHash;
  const query = queryAt >= 0 ? withoutHash.slice(queryAt + 1) : '';

  const parts: string[] = [pathPart];
  let which = '';
  if (query) {
    for (const pair of query.split('&')) {
      const eq = pair.indexOf('=');
      if (eq <= 0) continue;
      const key = pair.slice(0, eq).trim().toLowerCase();
      const val = safeDecode(pair.slice(eq + 1));
      if (key === 'which') {
        which = val.trim().toLowerCase();
      } else if (PATH_QUERY_KEYS.has(key) && val) {
        parts.push(val);
      }
    }
  }

  const extensions: string[] = [];
  for (const part of parts) {
    const ext = extractUpperExtension(part);
    if (ext && !extensions.includes(ext)) extensions.push(ext);
  }
  return { extensions, pathname: pathPart.toLowerCase(), which };
}

/**
 * 清洗并归一化附件预览 URL：
 * - 剔除空值、控制字符、`[object Object]` 与不安全协议（`javascript:` / `vbscript:` / 非 `data:image/`）
 * - 将工作流历史遗留的无前缀 `/api/local-file?` 规范化为 `/omnimux-workflow/api/local-file?`
 */
export function normalizeAttachmentPreviewUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes('[object Object]') || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    return '';
  }
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('javascript:') || lower.startsWith('vbscript:')) {
    return '';
  }
  if (lower.startsWith('data:') && !lower.startsWith('data:image/')) {
    return '';
  }
  if (trimmed === '/api/local-file' || trimmed.startsWith('/api/local-file?')) {
    return `/omnimux-workflow${trimmed}`;
  }
  const hostLocalMatch = /^(https?:\/\/[^/]+)\/api\/local-file(\?.*)?$/i.exec(trimmed);
  if (hostLocalMatch) {
    return `${hostLocalMatch[1]}/omnimux-workflow/api/local-file${hostLocalMatch[2] || ''}`;
  }
  return trimmed;
}

/**
 * 为视频 URL 追加 `#t=0.001` 锚点，避免 Chromium 下 `<video preload="metadata">` 停在第 0 秒黑屏。
 */
export function withVideoFirstFrameHash(url: string): string {
  const normalized = normalizeAttachmentPreviewUrl(url);
  if (!normalized || normalized.startsWith('data:') || normalized.includes('#')) {
    return normalized;
  }
  return `${normalized}#t=0.001`;
}

/**
 * 判定附件是否以自适应缩略图卡片展示（omx-att-card--media）。
 *
 * 满足以下任一条件即为媒体卡片：
 * 1. 显式 kind 为 image 或 video
 * 2. 具备非空 previewUrl，且属于图像/视频格式（扩展名在集合内，或 kind 为 asset/inspiration/product），
 *    同时排除明确的纯音频与纯文本格式。
 */
export function isMediaAttachment(attachment: ConversationAttachment): boolean {
  if (!attachment) return false;
  const ext = (attachment.extension || '').toUpperCase();
  const hasPreview = Boolean(attachment.previewUrl);
  const isAudioOrText =
    attachment.kind === 'audio' ||
    attachment.kind === 'document' ||
    attachment.kind === 'table' ||
    AUDIO_EXTENSIONS.has(ext) ||
    TEXT_EXTENSIONS.has(ext);

  return (
    attachment.kind === 'image' ||
    attachment.kind === 'video' ||
    (hasPreview &&
      !isAudioOrText &&
      (IMAGE_EXTENSIONS.has(ext) ||
        VIDEO_EXTENSIONS.has(ext) ||
        attachment.kind === 'asset' ||
        attachment.kind === 'inspiration' ||
        attachment.kind === 'product'))
  );
}

/**
 * 判定媒体卡片是否展示视频播放三角图标及播放时长徽标。
 */
export function isVideoAttachment(attachment: ConversationAttachment): boolean {
  if (!attachment) return false;
  return (
    attachment.kind === 'video' ||
    Boolean(attachment.extension && VIDEO_EXTENSIONS.has(attachment.extension.toUpperCase())) ||
    (attachment.kind === 'inspiration' && Boolean(attachment.duration))
  );
}

/**
 * 判定缩略图应以 `<img>`、`video` 还是无缩略图呈现。
 *
 * 地址特征优先于声明类型（带独立封面图 `/cover.jpg` / `which=cover` 走 `image`，
 * 视频流 URL 走 `video`，避免用 `<img>` 加载 `.mp4` 失败成黑灰占位块）。
 */
export function resolveMediaThumbMode(input: {
  kind?: string;
  previewUrl?: string;
  extension?: string;
  sourcePlugin?: string;
  duration?: string;
}): MediaThumbMode {
  const href = normalizeAttachmentPreviewUrl(input?.previewUrl);
  if (!href) return 'none';

  const ext = (input.extension || '').toUpperCase();
  const kind = (input.kind || '').toLowerCase();
  if (
    kind === 'audio' ||
    kind === 'document' ||
    kind === 'table' ||
    kind === 'canvas' ||
    AUDIO_EXTENSIONS.has(ext) ||
    TEXT_EXTENSIONS.has(ext)
  ) {
    return 'none';
  }

  const lower = href.toLowerCase();
  if (lower.startsWith('data:image/')) {
    return 'image';
  }

  const { extensions, pathname, which } = collectUrlExtensions(href);
  if (extensions.some((item) => AUDIO_EXTENSIONS.has(item) || TEXT_EXTENSIONS.has(item))) {
    return 'none';
  }
  if (which === 'cover' || extensions.some((item) => IMAGE_EXTENSIONS.has(item))) {
    return 'image';
  }
  if (extensions.some((item) => VIDEO_EXTENSIONS.has(item))) {
    return 'video';
  }

  const videoDeclared =
    kind === 'video' ||
    VIDEO_EXTENSIONS.has(ext) ||
    (kind === 'inspiration' && Boolean(input.duration));

  if (
    videoDeclared &&
    (which === 'media' ||
      input.sourcePlugin === 'omnimux-workflow' ||
      pathname === '/omnimux/assets/library/preview')
  ) {
    return 'video';
  }

  return (
    kind === 'image' ||
    kind === 'video' ||
    kind === 'asset' ||
    kind === 'inspiration' ||
    kind === 'product' ||
    kind === 'rival_post' ||
    IMAGE_EXTENSIONS.has(ext) ||
    VIDEO_EXTENSIONS.has(ext)
  ) ? 'image' : 'none';
}

export function hasExplicitVideoExtension(url: string): boolean {
  const { extensions } = collectUrlExtensions(url);
  return extensions.some((item) => VIDEO_EXTENSIONS.has(item));
}

export function resolveEffectiveThumbMode(input: {
  baseMode: MediaThumbMode;
  normalizedUrl: string;
  isVideoKind: boolean;
  imgFailedUrl: string | null;
  videoFailedUrl: string | null;
}): MediaThumbMode {
  const { baseMode, normalizedUrl, isVideoKind, imgFailedUrl, videoFailedUrl } = input;
  if (!normalizedUrl || baseMode === 'none') return 'none';

  const imgFailed = imgFailedUrl === normalizedUrl;
  const videoFailed = videoFailedUrl === normalizedUrl;

  if (baseMode === 'image') {
    if (!imgFailed) return 'image';
    if (isVideoKind && !videoFailed) return 'video';
    return 'none';
  }

  if (!videoFailed) return 'video';
  if (!hasExplicitVideoExtension(normalizedUrl) && !imgFailed) return 'image';
  return 'none';
}

export function seekVideoFirstFrame(
  video: { currentTime: number; duration: number } | null | undefined,
  sourceLabel: string,
): void {
  if (!video) return;
  try {
    if (video.currentTime === 0 && Number.isFinite(video.duration) && video.duration > 0.01) {
      video.currentTime = 0.001;
    }
  } catch (err) {
    console.warn(`[${sourceLabel}] video frame seek failed:`, err);
  }
}

function asNonEmptyText(value: unknown): string {
  return typeof value === 'string' && value.trim() ? value.trim() : '';
}

function isAudioUrl(url: string): boolean {
  const { extensions } = collectUrlExtensions(url);
  return extensions.some((item) => AUDIO_EXTENSIONS.has(item));
}

function extractProductPreviewInfo(metadata: Record<string, unknown> | undefined): {
  details: PreviewDetailItem[];
  textParts: string[];
} {
  const details: PreviewDetailItem[] = [];
  const textParts: string[] = [];
  const product = metadata?.product;
  if (!product || typeof product !== 'object' || Array.isArray(product)) {
    return { details, textParts };
  }
  const p = product as Record<string, unknown>;
  const brand = asNonEmptyText(p.brand);
  if (brand) details.push({ label: '品牌', value: brand });
  if (p.price !== undefined && p.price !== null && String(p.price).trim()) {
    details.push({ label: '价格', value: String(p.price).trim() });
  }
  const sku = asNonEmptyText(p.sku);
  if (sku) details.push({ label: 'SKU', value: sku });
  const audience = asNonEmptyText(p.target_audience);
  if (audience) details.push({ label: '受众', value: audience });

  const formatList = (val: unknown, heading: string) => {
    if (Array.isArray(val)) {
      const lines = val.map((item) => asNonEmptyText(item)).filter(Boolean);
      if (lines.length > 0) textParts.push(`${heading}\n${lines.map((line) => `- ${line}`).join('\n')}`);
      return;
    }
    const text = asNonEmptyText(val);
    if (text) textParts.push(`${heading}\n${text}`);
  };

  formatList(p.selling_points, '核心卖点');
  formatList(p.features, '产品特点');
  const desc = asNonEmptyText(p.description);
  if (desc) textParts.push(`商品描述\n${desc}`);

  return { details, textParts };
}

function extractAssetFileList(metadata: Record<string, unknown> | undefined): string[] {
  const files = metadata?.files;
  if (!Array.isArray(files)) return [];
  const result: string[] = [];
  for (const row of files) {
    if (typeof row === 'string' && row.trim()) {
      result.push(row.trim());
    } else if (row && typeof row === 'object' && !Array.isArray(row)) {
      const rec = row as Record<string, unknown>;
      const label =
        asNonEmptyText(rec.original_name) ||
        asNonEmptyText(rec.name) ||
        asNonEmptyText(rec.relative_path);
      if (label) result.push(label);
    }
  }
  return result;
}

function extractCompoundMetadata(att: ConversationAttachment): {
  details: PreviewDetailItem[];
  textContent: string;
  fileList: string[];
  mediaUrl: string;
  mediaType: string;
} {
  const metadata = (att.metadata && typeof att.metadata === 'object' ? att.metadata : undefined) as
    | Record<string, unknown>
    | undefined;
  const details: PreviewDetailItem[] = [];
  const textParts: string[] = [];

  const productInfo = extractProductPreviewInfo(metadata);
  details.push(...productInfo.details);
  textParts.push(...productInfo.textParts);

  const platform = asNonEmptyText(metadata?.source_platform) || asNonEmptyText(metadata?.platform);
  if (platform) details.push({ label: '平台', value: platform });

  const category = asNonEmptyText(metadata?.category);
  if (category) details.push({ label: '分类', value: category });

  if (Array.isArray(metadata?.tags)) {
    const tags = metadata.tags.map((item) => asNonEmptyText(item)).filter(Boolean);
    if (tags.length > 0) details.push({ label: '标签', value: tags.slice(0, 6).join(' / ') });
  }

  const hook = asNonEmptyText(metadata?.hook);
  if (hook) textParts.push(`开头钩子\n${hook}`);

  const summary = asNonEmptyText(metadata?.summary);
  if (summary && summary !== att.title) textParts.push(`内容摘要\n${summary}`);

  const postText = asNonEmptyText(metadata?.text);
  if (postText) textParts.push(`原帖正文\n${postText}`);

  const prompt = asNonEmptyText(metadata?.prompt);
  if (prompt) textParts.push(`提示词\n${prompt}`);

  const textPreview = asNonEmptyText(metadata?.textPreview);
  if (textPreview) textParts.push(textPreview);

  const fileList = extractAssetFileList(metadata);
  const mediaUrl =
    normalizeAttachmentPreviewUrl(metadata?.media_url) ||
    normalizeAttachmentPreviewUrl(metadata?.source_media_url);
  const mediaType = asNonEmptyText(metadata?.media_type).toLowerCase();

  return {
    details,
    textContent: textParts.join('\n\n'),
    fileList,
    mediaUrl,
    mediaType,
  };
}

/**
 * 将会话附件解析为 `AttachmentPreviewModal` 消费的预览目标（零新增实体，按内容自适应）。
 * 无法安全预览（如空表格、ComfyUI 占位、未知二进制文档）时返回 `null`。
 */
export function resolveAttachmentPreviewTarget(
  att: ConversationAttachment,
  source: 'draft' | 'submitted' = 'draft',
): PreviewTarget | null {
  if (!att) return null;

  const alt = asNonEmptyText(att.title) || 'attachment';
  const ext = (att.extension || '').toUpperCase();
  const kind = String(att.kind || '').toLowerCase();
  const previewUrl = normalizeAttachmentPreviewUrl(att.previewUrl);
  const meta = extractCompoundMetadata(att);

  const richFields: Partial<PreviewTarget> = {
    ...(meta.details.length > 0 ? { details: meta.details } : {}),
    ...(meta.textContent ? { textContent: meta.textContent } : {}),
    ...(meta.fileList.length > 0 ? { fileList: meta.fileList } : {}),
  };
  const hasRichInfo = Boolean(meta.details.length > 0 || meta.textContent || meta.fileList.length > 0);

  if (kind === 'table' || kind === 'canvas') {
    if (!meta.textContent) return null;
    return {
      alt,
      mediaKind: 'text',
      attachmentId: att.id,
      source,
      ...richFields,
    };
  }

  // 1. 纯音频分支
  if (kind === 'audio' || AUDIO_EXTENSIONS.has(ext)) {
    const isCoverRoute = /[?&]which=cover(?:&|$)/i.test(previewUrl);
    const audioSrc = meta.mediaUrl || (!isCoverRoute ? previewUrl : '');
    if (!audioSrc && !hasRichInfo) return null;
    if (!audioSrc) {
      return {
        alt,
        mediaKind: 'text',
        attachmentId: att.id,
        source,
        ...richFields,
      };
    }
    return {
      src: audioSrc,
      alt,
      mediaKind: 'audio',
      attachmentId: att.id,
      source,
      ...richFields,
    };
  }

  // 2. 文档 / 纯文本分支
  if (kind === 'document' || TEXT_EXTENSIONS.has(ext)) {
    if (meta.textContent) {
      return {
        ...(previewUrl ? { src: previewUrl } : {}),
        alt,
        mediaKind: 'text',
        attachmentId: att.id,
        source,
        ...richFields,
      };
    }
    if (!previewUrl) return null;
    const { extensions: urlExts } = collectUrlExtensions(previewUrl);
    const isKnownBinary =
      BINARY_DOCUMENT_EXTENSIONS.has(ext) ||
      urlExts.some((item) => BINARY_DOCUMENT_EXTENSIONS.has(item));
    const isTextLike =
      TEXT_PREVIEWABLE_EXTENSIONS.has(ext) ||
      urlExts.some((item) => TEXT_PREVIEWABLE_EXTENSIONS.has(item)) ||
      (kind === 'document' && !isKnownBinary);
    if (!isTextLike) return null;
    return {
      src: previewUrl,
      alt,
      mediaKind: 'text',
      attachmentId: att.id,
      source,
      ...richFields,
    };
  }

  // 3. 视频分支
  if (isVideoAttachment(att)) {
    const thumbMode = resolveMediaThumbMode({
      kind: att.kind,
      previewUrl,
      extension: att.extension,
      sourcePlugin: att.sourcePlugin,
      duration: att.duration,
    });
    if (thumbMode === 'video' && previewUrl) {
      return {
        src: previewUrl,
        alt,
        mediaKind: 'video',
        attachmentId: att.id,
        source,
        ...richFields,
      };
    }
    if (meta.mediaUrl) {
      return {
        src: meta.mediaUrl,
        ...(previewUrl ? { poster: previewUrl } : {}),
        alt,
        mediaKind: 'video',
        attachmentId: att.id,
        source,
        ...richFields,
      };
    }
    if (previewUrl) {
      return {
        src: previewUrl,
        alt,
        mediaKind: 'image',
        attachmentId: att.id,
        source,
        ...richFields,
      };
    }
    return hasRichInfo
      ? { alt, mediaKind: 'text', attachmentId: att.id, source, ...richFields }
      : null;
  }

  // 4. 图片 / 商品 / 视觉资产 / 灵感分支（含未带扩展名的视频资产兜底）
  if (previewUrl && (isMediaAttachment(att) || kind === 'rival_post' || kind === 'product' || kind === 'asset' || kind === 'inspiration')) {
    const fallbackThumbMode = resolveMediaThumbMode({
      kind: att.kind,
      previewUrl,
      extension: att.extension,
      sourcePlugin: att.sourcePlugin,
      duration: att.duration,
    });
    if (fallbackThumbMode === 'video') {
      return {
        src: previewUrl,
        alt,
        mediaKind: 'video',
        attachmentId: att.id,
        source,
        ...richFields,
      };
    }
    const audioSrc =
      meta.mediaUrl && (meta.mediaType === 'audio' || isAudioUrl(meta.mediaUrl))
        ? meta.mediaUrl
        : undefined;
    return {
      src: previewUrl,
      alt,
      mediaKind: 'image',
      ...(audioSrc ? { audioSrc } : {}),
      attachmentId: att.id,
      source,
      ...richFields,
    };
  }

  if (hasRichInfo) {
    return {
      alt,
      mediaKind: 'text',
      attachmentId: att.id,
      source,
      ...richFields,
    };
  }

  return null;
}
