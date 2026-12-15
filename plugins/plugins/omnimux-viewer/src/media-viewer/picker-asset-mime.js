/**
 * Asset-picker projection: keep the real file MIME / filename that the asset
 * APIs expose.
 *
 * The picker preview URL is extension-less and the asset `type` is a category
 * (`character`/`product`), so the submit layer cannot infer a media type from
 * the rendered item alone. These mappers preserve the authoritative metadata;
 * the submission layer (`inferMimeType`) is deliberately unchanged.
 *
 * Cloud rows are the reason media and cover MIME must stay separate: 99 rows in
 * the bundled catalog are `media_type: audio/video` with a `.png` cover.
 */
import { inferMimeType, isSafeAbsoluteLocalPath } from './media-slot.js';

/**
 * @param {object | string | null | undefined} source
 * @returns {string}
 */
export function pickerMimeOf(source) {
  if (!source) return '';
  if (typeof source === 'string') return inferMimeType({ url: source });
  const direct = source.mime || source.mimeType || source.mime_type || source.mediaType || source.media_type_mime;
  if (typeof direct === 'string' && direct.includes('/') && !direct.endsWith('/')) return direct.toLowerCase();
  const name = source.original_name || source.originalName || source.name || source.filename || source.file_name || source.real_path || '';
  const byName = inferMimeType({ name });
  if (byName) return byName;
  const fromUrl = source.url || source.previewUrl || source.cover_url || source.coverUrl;
  return fromUrl ? inferMimeType({ url: String(fromUrl) }) : '';
}

/**
 * @param {string} mime
 * @param {string} category
 * @returns {'image' | 'video' | 'audio'}
 */
export function pickerKindOf(mime, category) {
  if (typeof mime === 'string' && mime.startsWith('video/')) return 'video';
  if (typeof mime === 'string' && mime.startsWith('audio/')) return 'audio';
  if (typeof mime === 'string' && mime.startsWith('image/')) return 'image';
  if (category === 'video') return 'video';
  if (category === 'audio') return 'audio';
  return 'image';
}

const localPreviewUrl = (id, fileId) => (
  fileId ? `/omnimux/assets/library/preview?id=${encodeURIComponent(id)}&file=${encodeURIComponent(fileId)}` : ''
);
const cloudPreviewUrl = (c) => c.meta?.source_cover_url || c.cover_url || `/omnimux/assets/cloud/media?id=${encodeURIComponent(c.id)}&which=cover`;

/** Map one `/omnimux/assets/state` asset row. */
export function mapLocalAsset(a) {
  const files = Array.isArray(a.files) ? a.files : [];
  const previewable = files.filter((file) => file?.id && (file.kind === 'image' || file.kind === 'video'));
  const coverFile = a.cover?.kind === 'image' && a.cover?.id
    ? a.cover
    : (previewable.find((file) => file.kind === 'image') || null);
  const coverUrl = coverFile?.id ? localPreviewUrl(a.id, coverFile.id) : '';
  const mediaByKind = {};
  const variants = coverFile?.id ? [coverFile, ...previewable] : previewable;
  for (const file of variants) {
    const kind = file?.kind;
    // Preview route serves image/video only; audio-only assets are not pickable
    // here (their preview URL would 400), so they never become dead cards.
    if (!file?.id || !kind || !['image', 'video'].includes(kind)) continue;
    if (!mediaByKind[kind]) {
      const sizeBytes = Number.isFinite(file.size) ? file.size : (Number.isFinite(file.sizeBytes) ? file.sizeBytes : undefined);
      const dur = Number.isFinite(file.durationSec) ? file.durationSec : (Number.isFinite(file.duration) ? file.duration : undefined);
      const safeLocalPath = isSafeAbsoluteLocalPath(file.real_path) ? file.real_path.trim() : '';
      mediaByKind[kind] = {
        url: localPreviewUrl(a.id, file.id),
        mime: pickerMimeOf(file) || undefined,
        filename: file.original_name,
        ...(sizeBytes !== undefined ? { size: sizeBytes } : {}),
        ...(dur !== undefined ? { durationSec: dur } : {}),
        ...(safeLocalPath ? { localPath: safeLocalPath } : {}),
      };
    }
  }
  const defaultVariant = mediaByKind.image || mediaByKind.video || null;
  const defaultUrl = defaultVariant?.url || coverUrl;
  const mime = defaultVariant?.mime || '';
  return {
    id: a.id,
    title: a.name || a.handle || a.id,
    name: a.name || a.handle || a.id,
    filename: defaultVariant?.filename,
    url: defaultUrl,
    thumbUrl: coverUrl || defaultUrl,
    hasImageCover: Boolean(coverUrl),
    type: pickerKindOf(mime, a.type),
    mime: mime || undefined,
    ...(defaultVariant?.size !== undefined ? { size: defaultVariant.size } : {}),
    ...(defaultVariant?.durationSec !== undefined ? { durationSec: defaultVariant.durationSec } : {}),
    ...(defaultVariant?.localPath ? { localPath: defaultVariant.localPath } : {}),
    mediaByKind,
    isMine: true,
    raw: a,
  };
}

/**
 * Pick the file variant that matches the slot being filled. The library asset
 * category (character/scene/…) says nothing about a file's media kind, so the
 * image/video/audio choice must happen against the target slot.
 * @param {object} item
 * @param {'image' | 'video' | 'audio' | undefined} targetType
 * @returns {object}
 */
export function assetForSlot(item, targetType) {
  const variant = targetType && item?.mediaByKind?.[targetType];
  if (!variant) return item;
  return {
    ...item,
    url: variant.url,
    mime: variant.mime,
    filename: variant.filename,
    ...(variant.size !== undefined ? { size: variant.size } : {}),
    ...(variant.durationSec !== undefined ? { durationSec: variant.durationSec } : {}),
    ...(variant.localPath ? { localPath: variant.localPath } : {}),
    thumbUrl: item.hasImageCover ? item.thumbUrl : variant.url,
    type: targetType,
  };
}

export const CREATIVE_USAGES = new Set(['scene', 'costume', 'style', 'hair', 'pose', 'portrait', 'animal', 'furniture', 'accessory']);

export async function resolveCatalogReference(ref, fetchImpl = fetch) {
  const res = await fetchImpl(`/omnimux/assets/cloud/resolve?${new URLSearchParams(ref)}`, { cache: 'no-store' });
  if (!res.ok) throw new Error('Public asset unavailable');
  const media = await res.json();
  if (typeof media?.url !== 'string' || !media.url.startsWith('https://')) throw new Error('Public asset media unavailable');
  return media.url;
}

export function withCatalogVariant(asset, variant) {
  const catalogRef = { ...asset.catalogRef, variant: variant.key };
  const params = new URLSearchParams({
    id: catalogRef.id, which: 'media', revision: catalogRef.revision, variant: catalogRef.variant,
  });
  return { ...asset, catalogRef, url: `/omnimux/assets/cloud/media?${params}`, mime: pickerMimeOf(variant.url) || asset.mime };
}

/** Map one `/omnimux/assets/cloud/search` row. Media MIME must come from the media file, never the cover. */
export function mapCloudAsset(c) {
  const usage = c.usages?.find((value) => CREATIVE_USAGES.has(value)) || (c.usages?.includes('share') ? 'share' : '');
  const catalogRef = c.revision ? { id: c.id, revision: c.revision, variant: c.default_variant || '', usage } : null;
  const coverUrl = catalogRef
    ? (c.thumb_url ? `/omnimux/assets/cloud/media?${new URLSearchParams({ id: c.id, which: 'cover', revision: c.revision })}` : '')
    : cloudPreviewUrl(c);
  const mediaUrl = c.media_url || c.meta?.source_media_url || `/omnimux/assets/cloud/media?id=${encodeURIComponent(c.id)}&which=media`;
  const mediaMime = pickerMimeOf(c.media_url) || pickerMimeOf(c.meta?.source_media_url) || pickerMimeOf({ mime: c.mime || c.mime_type });
  const coverMime = pickerMimeOf(c.cover_url) || pickerMimeOf(coverUrl);
  // A static image can legitimately be represented by its cover; a video/audio
  // row cannot, or the submit layer would treat a .png cover as the media.
  const mime = mediaMime || (c.media_type === 'image' ? coverMime : '');
  const dur = Number.isFinite(c.duration_sec) ? c.duration_sec : (Number.isFinite(c.duration) ? c.duration : undefined);
  return {
    id: c.id,
    title: c.name || c.id,
    name: c.name || c.id,
    url: catalogRef
      ? (catalogRef.usage ? `/omnimux/assets/cloud/media?${new URLSearchParams({
          id: c.id, which: 'media', revision: c.revision, variant: catalogRef.variant,
        })}` : '')
      : mediaUrl,
    thumbUrl: catalogRef ? coverUrl : coverUrl || mediaUrl,
    hasImageCover: Boolean(coverUrl && coverUrl !== mediaUrl),
    ...(catalogRef ? { catalogRef, variants: c.variants ?? [] } : {}),
    type: pickerKindOf(mime, c.media_type),
    mime: mime || undefined,
    ...(Number.isFinite(c.size_bytes) ? { size: c.size_bytes } : (Number.isFinite(c.size) ? { size: c.size } : {})),
    ...(dur !== undefined ? { durationSec: dur } : {}),
    isMine: false,
    raw: c,
  };
}

/** Map one `/omnimux/products/state` row. */
export function mapProductAsset(p) {
  const coverMediaId = p.cover_media_id || p.cover?.id;
  const coverUrl = coverMediaId ? `/omnimux/products/${encodeURIComponent(p.id)}?preview=${encodeURIComponent(coverMediaId)}` : '';
  const mime = pickerMimeOf(p.cover) || pickerMimeOf(p) || pickerMimeOf(coverUrl);
  return {
    id: p.id,
    title: p.name || p.id,
    name: p.name || p.id,
    url: coverUrl,
    thumbUrl: coverUrl,
    hasImageCover: Boolean(coverUrl),
    type: pickerKindOf(mime, 'image'),
    mime: mime || undefined,
    isMine: true,
    raw: p,
  };
}

/** Map one `/omnimux/assets/artifacts` row. */
export function mapArtifactAsset(art) {
  const coverUrl = `/omnimux/assets/artifacts/preview?id=${encodeURIComponent(art.id)}`;
  const mime = pickerMimeOf(art) || pickerMimeOf(coverUrl);
  const kind = pickerKindOf(mime, art.type);
  const dur = Number.isFinite(art.duration_sec) ? art.duration_sec : (Number.isFinite(art.duration) ? art.duration : undefined);
  return {
    id: art.id,
    title: art.title || art.id,
    name: art.title || art.id,
    url: coverUrl,
    thumbUrl: coverUrl,
    hasImageCover: kind === 'image',
    type: kind,
    mime: mime || undefined,
    ...(Number.isFinite(art.size) ? { size: art.size } : {}),
    ...(dur !== undefined ? { durationSec: dur } : {}),
    isMine: true,
    raw: art,
  };
}
