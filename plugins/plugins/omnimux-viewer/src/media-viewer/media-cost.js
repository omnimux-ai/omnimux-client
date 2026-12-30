import { estimateDynamicGenerationPoints } from '@omnimux/client-shared/model-contracts';

/**
 * Display-only cost estimate for the media composer.
 *
 * The model catalog exposes `pricing` per channel. Helpers derive image,
 * per-second video, tiered, or per-task estimates strictly from Hub-published
 * catalog fields; never invent prices or show numbers for BYOK/token/unknown lines.
 */

/** Round a raw point value for display: integers at >=10, 1dp at >=1, 2dp below. */
export function formatEstimatedPoints(points) {
  const value = Number(points);
  if (!Number.isFinite(value) || value < 0) return '';
  if (value >= 10) return String(Math.round(value));
  if (value >= 1) return Number(value.toFixed(1)).toString();
  return Number(value.toFixed(2)).toString();
}

/**
 * @param {{ points?: number | null, count?: number | string | null }} [input]
 * @returns {{ points: number, text: string } | null}
 */
export function estimateMediaPoints({ points, count } = {}) {
  if (typeof points !== 'number' || !Number.isFinite(points) || points < 0) return null;
  const unit = points;
  const batch = Number.parseInt(String(count ?? 1), 10);
  // Image submissions clamp to 1..4 (MediaViewerTab); the estimate must match.
  const quantity = Math.min(4, Math.max(1, Number.isFinite(batch) && batch > 0 ? batch : 1));
  const raw = unit * quantity;
  const rounded = raw >= 10
    ? Math.round(raw)
    : raw >= 1
      ? Math.round(raw * 10) / 10
      : Math.round(raw * 100) / 100;
  const text = rounded === 0 && raw > 0 ? '<0.01' : formatEstimatedPoints(rounded);
  return { points: rounded, text };
}

/**
 * Resolve real-time composer cost estimate across image and video modes.
 * @param {{
 *   mode?: 'image' | 'video' | string,
 *   channel?: { pricing?: Record<string, any> | null, points?: number | null } | null,
 *   params?: Record<string, any> | null,
 *   catalogLive?: { image?: boolean, video?: boolean } | null,
 * }} [input]
 */
export function estimateComposerCost({ mode, channel, params, catalogLive } = {}) {
  if (mode !== 'image' && mode !== 'video') return null;
  if (!catalogLive?.[mode]) return null;
  if (channel?.pricing && typeof channel.pricing === 'object') {
    return estimateDynamicGenerationPoints({
      pricing: channel.pricing,
      capability: mode,
      duration: params?.duration,
      resolution: params?.resolution,
      quality: params?.quality,
      size: params?.size,
      sound: params?.hasSound ?? params?.sound,
      count: params?.batch,
    });
  }
  if (mode === 'image') {
    const legacy = estimateMediaPoints({ points: channel?.points, count: params?.batch });
    if (!legacy) return null;
    return {
      kind: 'exact',
      points: legacy.points,
      text: legacy.text,
      unitSuffix: '',
      billingMode: 'per_task',
    };
  }
  return null;
}
