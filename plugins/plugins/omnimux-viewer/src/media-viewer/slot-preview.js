import { inferMimeType } from './media-slot.js';
import { getSafePreviewMediaUrl } from './fullscreen-utils.js';

function defaultTitleForType(type) {
  if (type === 'video') return '视频';
  if (type === 'audio') return '音频';
  return '图片';
}

/**
 * 归一化卡槽素材的预览媒体类型。
 * 本地上传项的 item.type 可能是原始 MIME 字符串（如 'audio/mpeg'），
 * 必须优先以 slot.type 为准，其次再从 MIME 前缀推断。
 */
export function resolveSlotMediaType(slot, item) {
  if (slot?.type === 'video' || slot?.type === 'audio' || slot?.type === 'image') {
    return slot.type;
  }
  const raw = String(inferMimeType(item) || item?.mime || item?.type || '').trim().toLowerCase();
  if (raw === 'video' || raw.startsWith('video/')) return 'video';
  if (raw === 'audio' || raw.startsWith('audio/')) return 'audio';
  return 'image';
}

/**
 * 收集当前可见卡槽中所有可预览素材，生成无冲突 ID 的全屏纯预览载荷。
 */
export function buildSlotPreviewPayload({
  shownSlots,
  buckets,
  bucketKey,
  targetSlot,
  targetItem,
  targetIndex,
}) {
  const slotList = Array.isArray(shownSlots) ? shownSlots : [];
  const resolveKey = typeof bucketKey === 'function' ? bucketKey : (slot) => slot?.key || '';
  const targetKey = resolveKey(targetSlot);
  const items = [];
  let activeId = null;

  for (const slot of slotList) {
    if (!slot) continue;
    const key = resolveKey(slot);
    const list = Array.isArray(buckets?.[key]) ? buckets[key] : [];
    for (let idx = 0; idx < list.length; idx += 1) {
      const entry = list.at(idx);
      if (!entry || typeof entry !== 'object') continue;
      const safeUrl = getSafePreviewMediaUrl(entry.url);
      if (!safeUrl) continue;
      const type = resolveSlotMediaType(slot, entry);
      const mime = inferMimeType(entry) || (typeof entry.mime === 'string' ? entry.mime : '');
      const rawDuration = entry.durationSec ?? entry.duration ?? entry.metadata?.durationSec ?? entry.metadata?.duration;
      const duration = Number(rawDuration);
      const posterCandidate = type === 'video'
        ? (entry.posterUrl || (entry.thumbUrl && entry.thumbUrl !== entry.url ? entry.thumbUrl : ''))
        : '';
      const posterUrl = posterCandidate ? getSafePreviewMediaUrl(posterCandidate) : '';
      const rawTitle = entry.name || entry.title || entry.filename || slot.label || defaultTitleForType(type);
      const id = `slot-preview:${key}:${entry.id || idx}:${idx}`;

      items.push({
        id,
        url: safeUrl,
        type,
        status: 'completed',
        title: String(rawTitle).trim() || defaultTitleForType(type),
        ...(mime ? { mime } : {}),
        ...(entry.localPath ? { localPath: entry.localPath } : {}),
        ...(Number.isFinite(duration) && duration > 0 ? { durationSec: duration } : {}),
        ...(posterUrl ? { posterUrl } : {}),
      });

      const matchesSlotAndIndex = key === targetKey && idx === targetIndex;
      const matchesFallback = !activeId && !Number.isInteger(targetIndex) && entry === targetItem;
      if (matchesSlotAndIndex || matchesFallback) {
        activeId = id;
      }
    }
  }

  if (items.length === 0 || !activeId) return null;
  return {
    items,
    activeId,
    source: 'composer-slot',
  };
}
