/**
 * Assistant Media Extraction, Normalization & Turn Deduplication.
 * Pure TypeScript DOM/string helpers with zero React, store, or style imports.
 */

export interface AspectRatioClampConfig {
  minRatio?: number;
  maxRatio?: number;
  fallbackRatio?: number;
}

export const DEFAULT_THUMB_MIN_RATIO = 0.5;
export const DEFAULT_THUMB_MAX_RATIO = 2.0;
export const DEFAULT_THUMB_FALLBACK_RATIO = 1.0;
export const DEFAULT_VIDEO_FALLBACK_RATIO = 16 / 9;
export const DEFAULT_STAGE_MIN_RATIO = 0.25;
export const DEFAULT_STAGE_MAX_RATIO = 4.0;
export const DEFAULT_STAGE_FALLBACK_RATIO = 1.0;
export const STAGE_CLAMP_CONFIG: AspectRatioClampConfig = {
  minRatio: DEFAULT_STAGE_MIN_RATIO,
  maxRatio: DEFAULT_STAGE_MAX_RATIO,
  fallbackRatio: DEFAULT_STAGE_FALLBACK_RATIO,
};

/**
 * 钳制媒体宽高比，防止极限过高或过宽的素材导致布局破损或裁切失真。
 * 纯函数，严格防御各种非法输入并返回保留 4 位小数的钳制比值。
 */
export function clampRatio(
  width: number | null | undefined,
  height: number | null | undefined,
  config?: AspectRatioClampConfig
): number {
  let min = (config?.minRatio !== null && config?.minRatio !== undefined && Number.isFinite(config.minRatio) && config.minRatio > 0)
    ? config.minRatio
    : DEFAULT_THUMB_MIN_RATIO;
  let max = (config?.maxRatio !== null && config?.maxRatio !== undefined && Number.isFinite(config.maxRatio) && config.maxRatio > 0)
    ? config.maxRatio
    : DEFAULT_THUMB_MAX_RATIO;
  if (min > max) {
    const tmp = min;
    min = max;
    max = tmp;
  }
  const fallback = (config?.fallbackRatio !== null && config?.fallbackRatio !== undefined && Number.isFinite(config.fallbackRatio) && config.fallbackRatio > 0)
    ? config.fallbackRatio
    : DEFAULT_THUMB_FALLBACK_RATIO;

  if (
    typeof width !== "number" ||
    typeof height !== "number" ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    const clampedFallback = Math.min(Math.max(fallback, min), max);
    return Number(clampedFallback.toFixed(4));
  }

  const rawRatio = width / height;
  const clamped = Math.min(Math.max(rawRatio, min), max);
  return Number(clamped.toFixed(4));
}

export interface DetectedMedia {
  id?: string;
  url: string;
  type: 'image' | 'video';
  title?: string;
  timestamp?: number;
  filename?: string;
  canonicalKey?: string;
  isDataUrl?: boolean;
  score?: number;
  sessionId?: string;
  turn?: number | string;
  source?: string;
}

/**
 * Extract a canonical filename (e.g. "image-2026-09-14T...jpg") from a URL,
 * alt attribute, title attribute, or nearby path strings.
 */
export function extractFilename(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;

  // 1. Check query parameters (?path=..., ?file=..., ?target=...)
  const queryMatch = raw.match(/[?&](?:path|file|target)=([^&#]+)/i);
  if (queryMatch && queryMatch[1]) {
    try {
      const decoded = decodeURIComponent(queryMatch[1]);
      const base = decoded.split(/[\\/]/).pop();
      if (base && /\.(png|jpe?g|webp|gif|bmp|avif|mp4|webm|mov|m4v|ogg)$/i.test(base)) {
        return base;
      }
    } catch (err) {
      console.debug('[MediaEnhancer] query filename decode skipped', err);
    }
  }

  // 2. Direct path or filename pattern
  const fileMatch = raw.match(/(?:^|[\\/])([a-zA-Z0-9_\-\.\%]+\.(?:png|jpe?g|webp|gif|bmp|avif|mp4|webm|mov|m4v|ogg))(?:\?|#|$)/i);
  if (fileMatch && fileMatch[1]) {
    try {
      return decodeURIComponent(fileMatch[1]);
    } catch (err) {
      console.debug('[MediaEnhancer] direct filename decode fallback', err);
      return fileMatch[1];
    }
  }

  return undefined;
}

/**
 * 是否属于用户消息行：用户附件图不是「生成结果」，不得扫入助手媒体尾卡。
 */
export function isUserMessageNode(el: Element | null | undefined): boolean {
  if (!el || typeof (el as Element).closest !== 'function') return false;
  if ((el as Element).closest('div[class*="userRow"], div[class*="userStack"]')) return true;
  const className = typeof (el as Element).className === 'string' ? (el as Element).className : '';
  return /userRow|userStack/.test(className);
}

/**
 * 判定当前 turn 或消息节点是否属于视频分镜拆解或视频分析场景。
 * 视频分镜分析（.vbreakdown）属于专业高优先级工作台，在此场景下应屏蔽底层媒体嗅探器的强制抢占弹窗，
 * 保证右侧栏优先由「视频分析工作台」接管，普通视频素材只静默收录至全局媒体库供画廊使用，绝不横向抢焦。
 */
export function isBreakdownOrAnalysisTurn(nodesOrElement: readonly HTMLElement[] | Element | null | undefined): boolean {
  if (!nodesOrElement) return false;
  const nodes = Array.isArray(nodesOrElement) ? nodesOrElement : [nodesOrElement as HTMLElement];

  for (const node of nodes) {
    if (!node) continue;
    // 1. 检查是否存在 .vbreakdown 或相关属性/链接/类名工件标记
    if (
      node.querySelector?.(
        '[data-is-breakdown="true"], [data-breakdown-path], [class*="breakdown"], [class*="vbreakdown"], a[href*=".vbreakdown"], a[href*="vbreakdown"]'
      )
    ) {
      return true;
    }

    // 2. 检查节点内文本是否包含视频分镜分析的核心特征
    const text = node.textContent || '';
    if (
      text.includes('.vbreakdown') ||
      text.includes('video_breakdown_analyze') ||
      text.includes('Video Breakdown') ||
      (text.includes('分镜') && (text.includes('关键帧') || text.includes('镜头语言') || text.includes('落地建议') || text.includes('复刻与落地'))) ||
      (text.includes('视频分析') && (text.includes('时间轴') || text.includes('拆解') || text.includes('分镜清单') || text.includes('工作台')))
    ) {
      return true;
    }

    // 3. 检查类名或工具调用标记
    const className = typeof node.className === 'string' ? node.className : '';
    if (className.includes('breakdown') || className.includes('vbreakdown')) {
      return true;
    }
  }

  return false;
}

/**
 * Scan an element or subtree for generated images or videos,
 * ignoring avatars, icons, and small UI glyphs.
 * Computes normalization features (filename, canonicalKey, priority score).
 */
export function extractMediaFromElement(el: HTMLElement): DetectedMedia[] {
  const mediaList: DetectedMedia[] = [];
  // 用户气泡/附件行里的图是输入素材，不是助手生成结果
  if (isUserMessageNode(el)) return mediaList;

  // Context-level filename hint (e.g. from .dshview-path or toolview text)
  const pathElem = el.querySelector('.dshview-path');
  const contextPath = pathElem?.getAttribute('title') || pathElem?.textContent || el.getAttribute('data-target-path') || undefined;
  const contextFilename = extractFilename(contextPath) || extractFilename(el.textContent);

  // 1. Check img tags
  const imgs = el.querySelectorAll<HTMLImageElement>('img');
  for (const img of imgs) {
    // 跳过嵌套在用户行内的图片（整轮扫描时父节点可能是 turn 容器）
    if (isUserMessageNode(img)) continue;
    const src = img.getAttribute('src');
    if (!src) continue;
    // Exclude SVG badges and micro avatars
    if (src.startsWith('data:image/svg') || img.classList.contains('avatar') || img.width === 16 || img.height === 16) {
      continue;
    }

    const alt = img.getAttribute('alt') || '';
    const titleAttr = img.getAttribute('title') || '';
    const filename = extractFilename(src) || extractFilename(alt) || extractFilename(titleAttr) || contextFilename;
    const isData = src.startsWith('data:');
    const isBlob = src.startsWith('blob:');

    let canonicalKey: string;
    let score = 20; // Default persistent URL score
    if (filename) {
      canonicalKey = `file:${filename.toLowerCase()}`;
      if (isData) score = 5;
      else if (isBlob) score = 10;
    } else if (isData) {
      canonicalKey = `data:${src.length}:${src.slice(0, 100)}`;
      score = 5;
    } else if (isBlob) {
      canonicalKey = `blob:${src}`;
      score = 10;
    } else {
      canonicalKey = `url:${src.split('?')[0].split('#')[0].toLowerCase()}`;
      score = 20;
    }

    mediaList.push({
      url: src,
      type: 'image',
      title: (alt && !alt.startsWith('data:') && alt !== '生成图片' && alt !== '预览') ? alt : (filename || '生成图片'),
      filename,
      canonicalKey,
      isDataUrl: isData,
      score,
    });
  }

  // 2. Check video tags
  const videos = el.querySelectorAll<HTMLVideoElement>('video');
  for (const vid of videos) {
    if (isUserMessageNode(vid)) continue;
    const src = vid.getAttribute('src');
    if (!src) continue;

    const titleAttr = vid.getAttribute('title') || '';
    const filename = extractFilename(src) || extractFilename(titleAttr) || contextFilename;
    const isBlob = src.startsWith('blob:');

    let canonicalKey: string;
    let score = 20;
    if (filename) {
      canonicalKey = `file:${filename.toLowerCase()}`;
      if (isBlob) score = 10;
    } else if (isBlob) {
      canonicalKey = `blob:${src}`;
      score = 10;
    } else {
      canonicalKey = `url:${src.split('?')[0].split('#')[0].toLowerCase()}`;
    }

    mediaList.push({
      url: src,
      type: 'video',
      title: titleAttr || filename || '生成视频',
      filename,
      canonicalKey,
      isDataUrl: false,
      score,
    });
  }

  return mediaList;
}

/**
 * Deduplicate and normalize media items collected within a conversation turn:
 * 1. Merges data stream previews and persistent file views referencing the same filename.
 * 2. If a single data URL generation item and a single persistent viewer item exist in the turn,
 *    correlates them into the canonical persistent item.
 * 3. Preserves distinct files (multi-image generation) in multiple cards.
 * 4. Selects the highest quality persistent source for downstream display and right sidebar.
 */
export function deduplicateTurnMedia(rawItems: readonly DetectedMedia[]): DetectedMedia[] {
  if (rawItems.length <= 1) return [...rawItems];

  // 1. Check for single generation (unnamed data URL) + single viewer (named persistent URL)
  const persistentNamed = rawItems.filter((item) => !item.isDataUrl && item.filename);
  const unnamedDataUrls = rawItems.filter((item) => item.isDataUrl && !item.filename);

  if (persistentNamed.length === 1 && unnamedDataUrls.length === 1 && persistentNamed[0].type === unnamedDataUrls[0].type) {
    unnamedDataUrls[0].canonicalKey = persistentNamed[0].canonicalKey;
    unnamedDataUrls[0].filename = persistentNamed[0].filename;
  }

  // 2. Cluster items by canonicalKey
  const clusters = new Map<string, DetectedMedia[]>();
  for (const item of rawItems) {
    const key = item.canonicalKey || item.url;
    if (!clusters.has(key)) {
      clusters.set(key, []);
    }
    clusters.get(key)!.push(item);
  }

  // 3. For each cluster, elect the highest-scoring canonical representative
  const result: DetectedMedia[] = [];
  for (const group of clusters.values()) {
    if (group.length === 1) {
      result.push(group[0]);
      continue;
    }
    // Sort by score descending (persistent > blob > data URL)
    group.sort((a, b) => {
      const scoreDiff = (b.score ?? 0) - (a.score ?? 0);
      if (scoreDiff !== 0) return scoreDiff;
      // Prefer item with a specific filename/title over generic
      const aTitleValid = a.title && a.title !== '生成图片' && a.title !== '预览' ? 1 : 0;
      const bTitleValid = b.title && b.title !== '生成图片' && b.title !== '预览' ? 1 : 0;
      return bTitleValid - aTitleValid;
    });
    result.push(group[0]);
  }

  return result;
}
