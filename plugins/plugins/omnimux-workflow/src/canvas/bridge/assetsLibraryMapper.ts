/**
 * Anti-corruption mapper: omnimux-assets library rows → drawer SubjectPack.
 * Copied TYPE_CITE labels (no import of omnimux-assets). Unknown type → custom.
 */
import type { SubjectPack } from '../editor/components/assets/types.ts';

export const LIBRARY_ASSET_TYPES = [
  'character',
  'scene',
  'prop',
  'material',
  'style',
  'audio',
  'costume',
  'pose',
  'accessory',
  'furniture',
  'animal',
  'lighting',
  'knowledge',
  'custom',
] as const;

export type LibraryAssetType = (typeof LIBRARY_ASSET_TYPES)[number];

/** TYPE_CITE 1:1 — aligned with cloud catalog labels, knowledge -> 提示词, custom -> 未分类. */
export const TYPE_CITE: Record<LibraryAssetType, string> = {
  character: '角色',
  scene: '场景',
  prop: '道具',
  material: '特效素材',
  style: '风格',
  audio: '声音',
  costume: '服饰',
  pose: '姿势',
  accessory: '配饰',
  furniture: '家具',
  animal: '动物',
  lighting: '灯光',
  knowledge: '提示词',
  custom: '未分类',
};

export interface LibraryCategoryView {
  id: string;
  zh?: string;
  en?: string;
  name?: string;
  kind?: 'cloud' | 'builtin' | 'custom' | string;
}

export const SUBJECT_CATEGORY_TABS: Array<{ id: string; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'character', label: TYPE_CITE.character },
  { id: 'scene', label: TYPE_CITE.scene },
  { id: 'prop', label: TYPE_CITE.prop },
  { id: 'material', label: TYPE_CITE.material },
  { id: 'style', label: TYPE_CITE.style },
  { id: 'audio', label: TYPE_CITE.audio },
  { id: 'costume', label: TYPE_CITE.costume },
  { id: 'pose', label: TYPE_CITE.pose },
  { id: 'accessory', label: TYPE_CITE.accessory },
  { id: 'furniture', label: TYPE_CITE.furniture },
  { id: 'animal', label: TYPE_CITE.animal },
  { id: 'lighting', label: TYPE_CITE.lighting },
  { id: 'knowledge', label: TYPE_CITE.knowledge },
];

export interface LibraryFileView {
  id?: string;
  kind?: string;
  real_path?: string;
  original_name?: string;
}

export interface LibraryAssetView {
  id?: string;
  name?: string;
  type?: string;
  tags?: unknown;
  files?: LibraryFileView[];
  cover?: { id?: string } | null;
  cover_file_id?: string | null;
  updated_at?: string;
  updatedAt?: number;
}

export function normalizeLibraryType(type: unknown, categories?: LibraryCategoryView[]): string {
  if (typeof type !== 'string') return 'custom';
  const raw = type.trim();
  if ((LIBRARY_ASSET_TYPES as readonly string[]).includes(raw)) return raw;
  if (Array.isArray(categories) && categories.some((c) => c?.id === raw)) return raw;
  if (/^cat_[a-z0-9]{4,32}$/.test(raw)) return raw;
  return 'custom';
}

export function resolveLibraryCategoryLabel(type: string, categories?: LibraryCategoryView[]): string {
  if (Array.isArray(categories)) {
    const match = categories.find((c) => c?.id === type);
    if (match) {
      if (match.kind === 'custom') return match.name || match.zh || type;
      const fallbackCite = Object.hasOwn(TYPE_CITE, type) ? TYPE_CITE[type as LibraryAssetType] : '';
      return match.zh || fallbackCite || match.en || type;
    }
  }
  return Object.hasOwn(TYPE_CITE, type) ? TYPE_CITE[type as LibraryAssetType] : TYPE_CITE.custom;
}

export function libraryPreviewUrl(assetId: string, fileId?: string): string {
  const params = new URLSearchParams({ id: assetId });
  if (fileId) params.set('file', fileId);
  return `/omnimux/assets/library/preview?${params.toString()}`;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((row): row is string => typeof row === 'string' && row.trim() !== '');
}

export function mapLibraryAssetToSubject(asset: LibraryAssetView, categories?: LibraryCategoryView[]): SubjectPack {
  const id = typeof asset.id === 'string' && asset.id.trim() !== '' ? asset.id : '';
  const name = typeof asset.name === 'string' && asset.name.trim() !== '' ? asset.name : '未命名主体';
  const type = normalizeLibraryType(asset.type, categories);
  const cite = resolveLibraryCategoryLabel(type, categories);
  const files = Array.isArray(asset.files) ? asset.files : [];
  const coverId =
    (asset.cover && typeof asset.cover.id === 'string' && asset.cover.id)
    || (typeof asset.cover_file_id === 'string' ? asset.cover_file_id : '')
    || (typeof files[0]?.id === 'string' ? files[0].id : '');
  const avatar = id && coverId ? libraryPreviewUrl(id, coverId) : '';
  const previewUrls = files
    .map((file) => (id && typeof file.id === 'string' ? libraryPreviewUrl(id, file.id) : ''))
    .filter((url) => url !== '')
    .slice(0, 4);
  const extraTags = asStringArray(asset.tags).filter((tag) => tag !== cite);
  const updatedAt =
    typeof asset.updatedAt === 'number'
      ? asset.updatedAt
      : (typeof asset.updated_at === 'string' ? Date.parse(asset.updated_at) || 0 : 0);

  const fileRefs = files
    .map((file) => {
      const realPath = typeof file.real_path === 'string' ? file.real_path.trim() : '';
      const originalName = typeof file.original_name === 'string' ? file.original_name.trim() : '';
      const fileId = typeof file.id === 'string' ? file.id : '';
      if (!realPath && !fileId && !originalName) return null;
      return {
        ...(fileId ? { id: fileId } : {}),
        ...(file.kind ? { kind: file.kind } : {}),
        ...(realPath ? { real_path: realPath } : {}),
        ...(originalName ? { original_name: originalName } : {}),
      };
    })
    .filter((row): row is NonNullable<typeof row> => Boolean(row));

  return {
    id,
    name,
    avatar,
    itemCount: files.length,
    tags: [cite, ...extraTags],
    updatedAt,
    previewUrls: previewUrls.length > 0 ? previewUrls : (avatar ? [avatar] : []),
    type,
    ...(fileRefs.length > 0 ? { files: fileRefs } : {}),
  };
}

export type PickKind = 'file' | 'directory';

export type PickInterpretation =
  | { kind: 'ok'; paths: string[] }
  | { kind: 'cancel' }
  | { kind: 'unsupported' }
  | { kind: 'error'; message: string };

export function interpretPickResponse(result: {
  ok: boolean;
  status: number;
  body?: { error?: string; message?: string; path?: string | null; paths?: string[] };
}): PickInterpretation {
  if (!result.ok) {
    const code = result.body?.error;
    if (result.status === 501 || code === 'picker-unsupported') {
      return { kind: 'unsupported' };
    }
    return {
      kind: 'error',
      message: result.body?.message || result.body?.error || `HTTP ${String(result.status)}`,
    };
  }
  const raw = result.body?.paths;
  const paths = Array.isArray(raw)
    ? raw.filter((row): row is string => typeof row === 'string' && row.trim() !== '')
    : (typeof result.body?.path === 'string' && result.body.path.trim() !== '' ? [result.body.path] : []);
  if (paths.length === 0) return { kind: 'cancel' };
  return { kind: 'ok', paths };
}
