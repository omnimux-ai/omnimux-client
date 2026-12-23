export function getSafeExternalUrl(url) {
  if (typeof url !== 'string') return '';
  const trimmed = url.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return trimmed;
  if (/^(?:https?:|blob:)/i.test(trimmed)) return trimmed;
  return '';
}

export function getSafeDownloadUrl(url) {
  const ext = getSafeExternalUrl(url);
  if (ext) return ext;
  if (typeof url === 'string') {
    const trimmed = url.trim();
    if (/^data:image\/(?:png|jpeg|webp|gif|bmp);base64,/i.test(trimmed)) return trimmed;
  }
  return '';
}

const ANNOTATION_MARKER_RE = /\s*\[(?:区域重绘|画面标注区域)(?:[^\]"]|"(?:\\.|[^"\\])*")*\]?/g;

export function formatDisplayTitle(rawTitle, fallback = '') {
  if (typeof rawTitle !== 'string' || !rawTitle.trim()) return fallback;
  const cleaned = rawTitle.replace(ANNOTATION_MARKER_RE, '').trim();
  return cleaned || fallback;
}
