export function getSafeExternalUrl(url) {
  if (typeof url !== 'string') return '';
  const trimmed = url.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return trimmed;
  if (/^(?:https?:|blob:)/i.test(trimmed)) return trimmed;
  return '';
}

const SAFE_DOWNLOAD_DATA_URL_RE = /^data:(?:image\/(?:png|jpeg|webp|gif|bmp)|video\/(?:mp4|webm|ogg|quicktime)|audio\/(?:mpeg|mp3|wav|x-wav|ogg|webm|mp4|aac|flac));base64,/i;

export function getSafeDownloadUrl(url) {
  const ext = getSafeExternalUrl(url);
  if (ext) return ext;
  if (typeof url === 'string') {
    const trimmed = url.trim();
    if (SAFE_DOWNLOAD_DATA_URL_RE.test(trimmed)) return trimmed;
  }
  return '';
}

const SAFE_PREVIEW_DATA_URL_RE = /^data:(?:image\/(?:png|jpeg|webp|gif|bmp|svg\+xml)|video\/(?:mp4|webm|ogg|quicktime)|audio\/(?:mpeg|mp3|wav|x-wav|ogg|webm|mp4|aac|flac));/i;

export function getSafePreviewMediaUrl(url) {
  const ext = getSafeExternalUrl(url);
  if (ext) return ext;
  if (typeof url === 'string') {
    const trimmed = url.trim();
    if (SAFE_PREVIEW_DATA_URL_RE.test(trimmed)) return trimmed;
  }
  return '';
}

export function formatMediaDuration(seconds) {
  const value = Number(seconds);
  if (!Number.isFinite(value) || value <= 0) return '';
  const total = value < 1 ? 1 : Math.floor(value);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const mm = String(mins).padStart(2, '0');
  const ss = String(secs).padStart(2, '0');
  return hrs > 0 ? `${hrs}:${mm}:${ss}` : `${mm}:${ss}`;
}

const ANNOTATION_MARKER_RE = /\s*\[(?:区域重绘|画面标注区域)(?:[^\]"]|"(?:\\.|[^"\\])*")*\]?/g;

export function formatDisplayTitle(rawTitle, fallback = '') {
  if (typeof rawTitle !== 'string' || !rawTitle.trim()) return fallback;
  const cleaned = rawTitle.replace(ANNOTATION_MARKER_RE, '').trim();
  return cleaned || fallback;
}
