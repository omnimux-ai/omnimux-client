/**
 * Asset library HTTP client for canvas Style Library (`omnimux-assets` SSOT).
 * Reads real cloud style catalog pages, search, media covers, local `type=style` assets,
 * and saves cloud styles into the user's local asset library.
 */

import {
  extractCloudSourceIdFromAsset,
  stripCloudMetadataLines,
  type NodeStyleRef,
} from '../../shared/graph/styleContext.ts';
import type { AssetsFetch } from './assetsLibraryClient.ts';

export interface StyleCategoryOption {
  id: string;
  label: string;
  labelEn: string;
  count: number;
  pages: number;
}

export interface StyleLibraryItem {
  id: string;
  source: 'cloud' | 'local';
  name: string;
  promptText: string;
  description: string;
  coverUrl: string;
  subCategory: string;
  subCategoryLabel: string;
  subCategories: string[];
  pack: string;
  tags: string[];
  cloudSourceId: string | null;
  revision?: string;
  variant?: string;
  canSave?: boolean;
  textFileId: string | null;
}

export interface StyleCategoriesResult {
  ok: boolean;
  total: number;
  totalPages: number;
  categories: StyleCategoryOption[];
  version?: string;
  error?: string;
}

export interface StylePageResult {
  ok: boolean;
  items: StyleLibraryItem[];
  hasMore: boolean;
  total: number;
  page: number;
  versionConflict?: boolean;
  error?: string;
}

export interface StyleSaveResult {
  ok: boolean;
  assetId: string;
  error?: string;
}

const IMAGE_FILE_RE = /\.(png|jpe?g|webp|gif|svg|avif)$/i;
const TEXT_FILE_RE = /\.(txt|md|markdown)$/i;

const FALLBACK_SUBCATEGORY_LABELS: Record<string, { zh: string; en: string }> = {
  'live-action': { zh: '真人影视', en: 'Live Action' },
  'anime-2d': { zh: '2D 动漫', en: '2D Anime' },
  'render-3d': { zh: '3D 动画', en: '3D Render' },
  'photography': { zh: '胶片摄影', en: 'Photography' },
  'traditional-art': { zh: '国风传统', en: 'Traditional Art' },
  'video-tone': { zh: '调性氛围', en: 'Mood Tone' },
};

function defaultFetch(): AssetsFetch {
  return globalThis.fetch.bind(globalThis) as unknown as AssetsFetch;
}

async function safeJson(res: { json: () => Promise<unknown> }): Promise<Record<string, unknown>> {
  try {
    const parsed = await res.json();
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // non-JSON or aborted stream
  }
  return {};
}

function cleanStr(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

function cleanStrList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.map((v) => cleanStr(v)).filter(Boolean))];
}

function isAborted(err: unknown, signal?: AbortSignal): boolean {
  return Boolean(signal?.aborted) || (err instanceof Error && err.name === 'AbortError');
}

function resolveSubCategoryLabel(subCategory: string, manifestLabels?: Map<string, string>): string {
  if (!subCategory) return '';
  return manifestLabels?.get(subCategory)
    ?? FALLBACK_SUBCATEGORY_LABELS[subCategory]?.zh
    ?? subCategory;
}

export function mapCloudStyleRow(
  raw: Record<string, unknown>,
  manifestLabels?: Map<string, string>,
): StyleLibraryItem | null {
  const id = cleanStr(raw.id);
  const name = cleanStr(raw.name);
  if (!id || !name) return null;
  const meta = raw.meta && typeof raw.meta === 'object' ? (raw.meta as Record<string, unknown>) : {};
  const subCategory = cleanStr(raw.sub_category);
  const subCategories = cleanStrList(raw.sub_categories);
  const description = cleanStr(raw.description);
  const metaPrompt = cleanStr(meta.prompt_text);
  const promptText = metaPrompt || description || name;
  const revision = cleanStr(raw.revision);
  const variant = cleanStr(raw.default_variant);
  const coverParams = new URLSearchParams({ id, which: 'cover', ...(revision ? { revision } : {}) });
  const coverUrl = cleanStr(revision ? raw.thumb_url : raw.cover_url)
    ? `/omnimux/assets/cloud/media?${coverParams}`
    : '';
  return {
    id,
    source: 'cloud',
    name,
    promptText,
    description,
    coverUrl,
    subCategory,
    subCategoryLabel: resolveSubCategoryLabel(subCategory, manifestLabels),
    subCategories: subCategories.length > 0 ? subCategories : (subCategory ? [subCategory] : []),
    pack: cleanStr(meta.pack),
    tags: cleanStrList(raw.tags),
    cloudSourceId: id,
    ...(revision ? { revision, variant, canSave: cleanStrList(raw.usages).includes('save') } : {}),
    textFileId: null,
  };
}

export function mapLocalStyleAsset(raw: Record<string, unknown>): StyleLibraryItem | null {
  const id = cleanStr(raw.id);
  const name = cleanStr(raw.name);
  if (!id || !name) return null;
  const files = Array.isArray(raw.files)
    ? (raw.files.filter((f): f is Record<string, unknown> => Boolean(f) && typeof f === 'object'))
    : [];
  const coverFileId = cleanStr(raw.cover_file_id);
  const imageFile = files.find((f) => cleanStr(f.id) === coverFileId)
    ?? files.find((f) => {
      const mime = cleanStr(f.mime).toLowerCase();
      const fname = cleanStr(f.original_name || f.name || f.path);
      return mime.startsWith('image/') || IMAGE_FILE_RE.test(fname);
    });
  const textFile = files.find((f) => {
    const mime = cleanStr(f.mime).toLowerCase();
    const fname = cleanStr(f.original_name || f.name || f.path);
    return mime.startsWith('text/') || TEXT_FILE_RE.test(fname);
  });
  const coverId = cleanStr(imageFile?.id);
  const coverUrl = coverId
    ? `/omnimux/assets/library/preview?id=${encodeURIComponent(id)}&file=${encodeURIComponent(coverId)}`
    : '';
  const strippedDescription = stripCloudMetadataLines(raw.description);
  const promptText = strippedDescription || name;
  const cloudSourceId = extractCloudSourceIdFromAsset({
    source: raw.source,
    description: raw.description,
  });
  const [,, revision, variant] = cleanStr(raw.source).split(':');
  return {
    id,
    source: 'local',
    name,
    promptText,
    description: strippedDescription,
    coverUrl,
    subCategory: '',
    subCategoryLabel: '',
    subCategories: [],
    pack: '',
    tags: cleanStrList(raw.tags),
    cloudSourceId,
    ...(cloudSourceId && revision ? { revision, variant } : {}),
    textFileId: cleanStr(textFile?.id) || null,
  };
}

export function toNodeStyleRef(item: StyleLibraryItem, resolvedPromptText?: string): NodeStyleRef {
  const promptText = cleanStr(resolvedPromptText) || cleanStr(item.promptText) || item.name;
  return {
    id: item.id,
    source: item.source,
    ...(item.revision ? { revision: item.revision, variant: item.variant } : {}),
    name: item.name,
    promptText,
    ...(item.coverUrl ? { coverUrl: item.coverUrl } : {}),
    ...(item.subCategory ? { subCategory: item.subCategory } : {}),
    ...(item.subCategoryLabel ? { subCategoryLabel: item.subCategoryLabel } : {}),
    ...(item.pack ? { pack: item.pack } : {}),
    ...(item.tags.length > 0 ? { tags: item.tags } : {}),
  };
}

export function createStyleLibraryClient(opts: { fetch?: AssetsFetch } = {}) {
  const fetchImpl = opts.fetch ?? defaultFetch();

  async function getStyleCategories(signal?: AbortSignal): Promise<StyleCategoriesResult> {
    try {
      const res = await fetchImpl('/omnimux/assets/cloud/manifest.json', { method: 'GET', signal });
      const body = await safeJson(res);
      if (!res.ok) {
        return {
          ok: false,
          total: 0,
          totalPages: 0,
          categories: [],
          error: cleanStr(body.error) || `HTTP ${String(res.status)}`,
        };
      }
      const styleCat = Array.isArray(body.categories)
        ? ((body.categories as unknown[]).find(
            (item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object' && (item as Record<string, unknown>).id === 'style',
          ) ?? {})
        : body.categories && typeof body.categories === 'object'
          ? (((body.categories as Record<string, unknown>).style as Record<string, unknown> | undefined) ?? {})
          : {};
      const subsRaw = styleCat.sub_categories;
      const categories: StyleCategoryOption[] = Array.isArray(subsRaw)
        ? subsRaw
            .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
            .map((entry) => {
              const id = cleanStr(entry.id);
              const fallback = FALLBACK_SUBCATEGORY_LABELS[id];
              const countRaw = entry.total ?? entry.count;
              return {
                id,
                label: cleanStr(entry.zh) || cleanStr(entry.label) || fallback?.zh || id,
                labelEn: cleanStr(entry.en) || cleanStr(entry.label_en) || fallback?.en || id,
                count: typeof countRaw === 'number' && Number.isFinite(countRaw) ? countRaw : 0,
                pages: typeof entry.pages === 'number' && Number.isFinite(entry.pages) ? entry.pages : 1,
              };
            })
            .filter((item) => item.id !== '')
        : subsRaw && typeof subsRaw === 'object'
          ? Object.entries(subsRaw as Record<string, unknown>).map(([id, value]) => {
              const entry = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
              const fallback = FALLBACK_SUBCATEGORY_LABELS[id];
              const countRaw = entry.total ?? entry.count;
              return {
                id,
                label: cleanStr(entry.zh) || cleanStr(entry.label) || fallback?.zh || id,
                labelEn: cleanStr(entry.en) || cleanStr(entry.label_en) || fallback?.en || id,
                count: typeof countRaw === 'number' && Number.isFinite(countRaw) ? countRaw : 0,
                pages: typeof entry.pages === 'number' && Number.isFinite(entry.pages) ? entry.pages : 1,
              };
            })
          : [];
      const totalRaw = styleCat.total ?? styleCat.count;
      return {
        ok: true,
        total: typeof totalRaw === 'number' && Number.isFinite(totalRaw) ? totalRaw : 0,
        totalPages: typeof styleCat.pages === 'number' && Number.isFinite(styleCat.pages) ? styleCat.pages : 0,
        categories,
        version: typeof body.version === 'number' ? String(body.version) : cleanStr(body.version),
      };
    } catch (err) {
      return {
        ok: false,
        total: 0,
        totalPages: 0,
        categories: [],
        error: isAborted(err, signal) ? 'aborted' : 'network',
      };
    }
  }

  async function listOfficialStyles(
    params: { subCategory?: string; page?: number; version?: string; categoryLabels?: Map<string, string> } = {},
    signal?: AbortSignal,
  ): Promise<StylePageResult> {
    const page = typeof params.page === 'number' && params.page >= 0 ? Math.floor(params.page) : 0;
    const padded = String(page).padStart(4, '0');
    const sub = cleanStr(params.subCategory);
    const path = sub && sub !== 'all'
      ? `/omnimux/assets/cloud/style/${encodeURIComponent(sub)}/page-${padded}.json`
      : `/omnimux/assets/cloud/style/page-${padded}.json`;
    const url = params.version ? `${path}?${new URLSearchParams({ version: params.version })}` : path;
    try {
      const res = await fetchImpl(url, { method: 'GET', signal });
      const body = await safeJson(res);
      if (!res.ok) {
        return {
          ok: false,
          items: [],
          hasMore: false,
          total: 0,
          page,
          error: cleanStr(body.error) || `HTTP ${String(res.status)}`,
          versionConflict: res.status === 409,
        };
      }
      const rows = Array.isArray(body.items) ? body.items : [];
      const items = rows
        .filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === 'object')
        .map((row) => mapCloudStyleRow(row, params.categoryLabels))
        .filter((item): item is StyleLibraryItem => item !== null);
      const total = typeof body.total === 'number' && Number.isFinite(body.total) ? body.total : items.length;
      const totalPagesRaw = body.totalPages ?? body.total_pages;
      const totalPages = typeof totalPagesRaw === 'number' && Number.isFinite(totalPagesRaw) ? totalPagesRaw : 1;
      const hasMoreRaw = body.hasMore ?? body.has_more;
      const hasMore = typeof hasMoreRaw === 'boolean' ? hasMoreRaw : page + 1 < totalPages;
      return { ok: true, items, hasMore, total, page };
    } catch (err) {
      return {
        ok: false,
        items: [],
        hasMore: false,
        total: 0,
        page,
        error: isAborted(err, signal) ? 'aborted' : 'network',
      };
    }
  }

  async function searchOfficialStyles(
    params: { q: string; subCategory?: string; limit?: number; offset?: number; version?: string; categoryLabels?: Map<string, string> },
    signal?: AbortSignal,
  ): Promise<StylePageResult> {
    const usp = new URLSearchParams();
    usp.set('category', 'style');
    usp.set('q', params.q.trim());
    if (params.version) usp.set('version', params.version);
    if (params.subCategory && params.subCategory !== 'all') usp.set('sub_category', params.subCategory);
    if (params.limit !== undefined) usp.set('limit', String(params.limit));
    if (params.offset !== undefined) usp.set('offset', String(params.offset));
    try {
      const res = await fetchImpl(`/omnimux/assets/cloud/search?${usp.toString()}`, { method: 'GET', signal });
      const body = await safeJson(res);
      if (!res.ok) {
        return {
          ok: false,
          items: [],
          hasMore: false,
          total: 0,
          page: 0,
          error: cleanStr(body.error) || `HTTP ${String(res.status)}`,
          versionConflict: res.status === 409,
        };
      }
      const rows = Array.isArray(body.items) ? body.items : [];
      const items = rows
        .filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === 'object')
        .map((row) => mapCloudStyleRow(row, params.categoryLabels))
        .filter((item): item is StyleLibraryItem => item !== null);
      const total = typeof body.total === 'number' && Number.isFinite(body.total) ? body.total : items.length;
      const offset = typeof body.offset === 'number' && Number.isFinite(body.offset) ? body.offset : 0;
      const hasMoreRaw = body.hasMore ?? body.has_more;
      const hasMore = typeof hasMoreRaw === 'boolean' ? hasMoreRaw : offset + items.length < total;
      return {
        ok: true,
        items,
        hasMore,
        total,
        page: 0,
      };
    } catch (err) {
      return {
        ok: false,
        items: [],
        hasMore: false,
        total: 0,
        page: 0,
        error: isAborted(err, signal) ? 'aborted' : 'network',
      };
    }
  }

  async function listMyStyles(
    params: { q?: string } = {},
    signal?: AbortSignal,
  ): Promise<StylePageResult> {
    const usp = new URLSearchParams();
    usp.set('type', 'style');
    if (params.q?.trim()) usp.set('q', params.q.trim());
    try {
      const res = await fetchImpl(`/omnimux/assets/library?${usp.toString()}`, { method: 'GET', signal });
      const body = await safeJson(res);
      if (!res.ok) {
        return {
          ok: false,
          items: [],
          hasMore: false,
          total: 0,
          page: 0,
          error: cleanStr(body.error) || `HTTP ${String(res.status)}`,
        };
      }
      const rows = Array.isArray(body.assets) ? body.assets : [];
      const items = rows
        .filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === 'object')
        .map(mapLocalStyleAsset)
        .filter((item): item is StyleLibraryItem => item !== null);
      return {
        ok: true,
        items,
        hasMore: false,
        total: items.length,
        page: 0,
      };
    } catch (err) {
      return {
        ok: false,
        items: [],
        hasMore: false,
        total: 0,
        page: 0,
        error: isAborted(err, signal) ? 'aborted' : 'network',
      };
    }
  }

  async function readOfficialStylePrompt(item: StyleLibraryItem): Promise<string | null> {
    const params = new URLSearchParams({
      id: item.id,
      ...(item.revision ? { revision: item.revision, variant: item.variant ?? '' } : {}),
    });
    try {
      const res = await fetchImpl(`/omnimux/assets/cloud/style-prompt?${params}`, { method: 'GET' });
      if (!res.ok) return null;
      const body = await safeJson(res);
      const prompt = cleanStr(body.promptText);
      return prompt && prompt === item.promptText.trim() ? prompt : null;
    } catch {
      return null;
    }
  }

  async function readLocalStyleText(assetId: string, fileId: string, signal?: AbortSignal): Promise<string> {
    const id = cleanStr(assetId);
    const file = cleanStr(fileId);
    if (!id || !file) return '';
    try {
      const res = await fetchImpl(
        `/omnimux/assets/library/text?id=${encodeURIComponent(id)}&file=${encodeURIComponent(file)}`,
        { method: 'GET', signal },
      ) as unknown as { ok: boolean; text?: () => Promise<string> };
      if (!res.ok || typeof res.text !== 'function') return '';
      const raw = await res.text();
      return stripCloudMetadataLines(raw);
    } catch {
      return '';
    }
  }

  async function saveCloudStyleToLocal(item: Pick<StyleLibraryItem, 'id' | 'revision' | 'variant'>): Promise<StyleSaveResult> {
    const id = cleanStr(item.id);
    if (!id) return { ok: false, assetId: '', error: 'invalid-id' };
    try {
      const res = await fetchImpl('/omnimux/assets/cloud/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, revision: item.revision, variant: item.variant }),
      });
      const body = await safeJson(res);
      if (!res.ok) {
        return {
          ok: false,
          assetId: '',
          error: cleanStr(body.message) || cleanStr(body.error) || `HTTP ${String(res.status)}`,
        };
      }
      const asset = body.asset && typeof body.asset === 'object' ? (body.asset as Record<string, unknown>) : {};
      return {
        ok: true,
        assetId: cleanStr(asset.id),
      };
    } catch {
      return { ok: false, assetId: '', error: 'network' };
    }
  }

  return {
    getStyleCategories,
    listOfficialStyles,
    searchOfficialStyles,
    listMyStyles,
    readOfficialStylePrompt,
    readLocalStyleText,
    saveCloudStyleToLocal,
  };
}

export const styleLibraryClient = createStyleLibraryClient();
