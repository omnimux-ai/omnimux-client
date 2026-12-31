import { mediaTypeDisplayNoun } from './prompt-ref-format.js';

const OPAQUE_HASH_FILENAME_RE = /^(?:[0-9a-f]{24,}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\.[a-z0-9]{2,5})?$/i;
const GENERIC_ROLE_LABELS = new Set(['图片', '视频', '音频', '参考图', '参考图片', '参考素材', '参考']);

export function isOpaqueHashFilename(label) {
  const trimmed = String(label ?? '').trim();
  if (!trimmed) return false;
  return OPAQUE_HASH_FILENAME_RE.test(trimmed);
}

export function resolveCandidateSecondaryText(item, primaryLabel, query = '') {
  const rawLabel = typeof item?.label === 'string' ? item.label.trim() : '';
  if (!rawLabel || rawLabel === primaryLabel) return '';
  if (isOpaqueHashFilename(rawLabel)) {
    const trimmedQuery = String(query ?? '').trim();
    if (trimmedQuery && rawLabel.toLocaleLowerCase().includes(trimmedQuery.toLocaleLowerCase())) {
      return rawLabel;
    }
    return '';
  }
  return rawLabel;
}

export function resolveCandidateRoleLabel(item) {
  const role = typeof item?.roleLabel === 'string' ? item.roleLabel.trim() : '';
  if (!role) return '';
  if (role === mediaTypeDisplayNoun(item?.materialType, 'zh')) return '';
  if (GENERIC_ROLE_LABELS.has(role)) return '';
  return role;
}

export function computePopoverPlacement(position, viewport) {
  const vw = Number.isFinite(viewport?.width) && viewport.width > 0
    ? viewport.width
    : (typeof window !== 'undefined' && window.innerWidth ? window.innerWidth : 1280);
  const vh = Number.isFinite(viewport?.height) && viewport.height > 0
    ? viewport.height
    : (typeof window !== 'undefined' && window.innerHeight ? window.innerHeight : 720);
  const safeX = Number.isFinite(position?.x) ? position.x : 12;
  const lineTop = Number.isFinite(position?.y) ? position.y : 0;
  const lineBottom = Number.isFinite(position?.bottom) ? position.bottom : lineTop + 22;
  const width = Math.round(Math.min(280, Math.max(200, vw - 24)));
  const left = Math.round(Math.max(12, Math.min(safeX, vw - width - 12)));
  const spaceAbove = Math.max(0, lineTop - 16);
  const spaceBelow = Math.max(0, vh - lineBottom - 16);
  const openAbove = spaceAbove >= spaceBelow || spaceBelow < 180;
  if (openAbove) {
    return {
      placement: 'top',
      left,
      top: null,
      bottom: Math.round(Math.max(12, vh - lineTop + 8)),
      width,
      maxHeight: Math.round(Math.min(320, Math.max(140, spaceAbove))),
    };
  }
  return {
    placement: 'bottom',
    left,
    top: Math.round(Math.max(12, lineBottom + 8)),
    bottom: null,
    width,
    maxHeight: Math.round(Math.min(320, Math.max(140, spaceBelow))),
  };
}
