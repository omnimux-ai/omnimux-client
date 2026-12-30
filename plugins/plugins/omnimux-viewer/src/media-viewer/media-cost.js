/**
 * Display-only cost estimate for the media composer.
 *
 * Delegates structured pricing derivation to `@omnimux/client-shared/model-contracts`
 * while preserving the legacy `{ points, count }` input shape.
 * Never invents a price when the catalog publishes no usable quote.
 */

import { estimateChannelMediaCost, formatEstimatedPoints } from '@omnimux/client-shared/model-contracts';

export { formatEstimatedPoints };

/**
 * @param {{
 *   pricing?: Record<string, any> | null,
 *   points?: number | null,
 *   kind?: 'image' | 'video',
 *   count?: number | string | null,
 *   duration?: number | string | null,
 *   dimensions?: Record<string, unknown>,
 * }} [input]
 * @returns {{ mode: 'exact' | 'range' | 'rate' | 'note', points?: number, min?: number, max?: number, text: string, suffix?: string } | null}
 */
export function estimateMediaPoints(input = {}) {
  const res = estimateChannelMediaCost(input);
  if (!res) return null;
  if (
    !input?.pricing
    && input?.kind === undefined
    && input?.duration === undefined
    && input?.dimensions === undefined
    && res.mode === 'exact'
  ) {
    return { points: res.points, text: res.text };
  }
  return res;
}
