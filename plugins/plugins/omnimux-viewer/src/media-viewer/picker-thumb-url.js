/**
 * Append an optional quantized thumbnail width (`?w=`) to same-origin preview
 * routes rendered inside the reference picker grid while leaving full-resolution
 * submission URLs untouched.
 */

export const PICKER_THUMB_WIDTH = 320;

const THUMB_ROUTE_RE = /^\/omnimux\/(?:assets\/(?:library|artifacts)\/preview|products\/[^/?#]+)(?:\?|$)/;

/**
 * Derive a thumbnail display URL for a reference picker grid card.
 * Only rewrites local library, artifact, and product preview routes for
 * image/covered cards; videos/audio without covers, cloud URLs, blob/data URLs,
 * and external origins are returned unchanged.
 *
 * @param {string | null | undefined} url
 * @param {{ mediaType?: string, hasImageCover?: boolean, width?: number }} [opts]
 * @returns {string | null | undefined}
 */
export function toPickerThumbUrl(url, { mediaType = 'image', hasImageCover = true, width = PICKER_THUMB_WIDTH } = {}) {
  if (!url || typeof url !== 'string') return url;
  if ((mediaType === 'video' || mediaType === 'audio') && !hasImageCover) return url;
  if (!THUMB_ROUTE_RE.test(url)) return url;

  const hashIdx = url.indexOf('#');
  const hash = hashIdx >= 0 ? url.slice(hashIdx) : '';
  const withoutHash = hashIdx >= 0 ? url.slice(0, hashIdx) : url;
  const queryIdx = withoutHash.indexOf('?');
  const path = queryIdx >= 0 ? withoutHash.slice(0, queryIdx) : withoutHash;
  const rawQuery = queryIdx >= 0 ? withoutHash.slice(queryIdx + 1) : '';
  const params = new URLSearchParams(rawQuery);

  if (path.startsWith('/omnimux/products/') && !params.has('preview')) return url;
  if (params.has('w')) return url;
  const safeWidth = Number.isFinite(width) && width > 0 ? Math.floor(width) : PICKER_THUMB_WIDTH;
  params.set('w', String(safeWidth));
  return `${path}?${params.toString()}${hash}`;
}
