import { createElement } from 'react'
import { getPlatformMeta } from 'dsh-ui-kit/social-platforms'

export const SOCIAL_PLATFORMS = Object.freeze([
  { id: 'tiktok', label: 'TikTok' },
  { id: 'x', label: 'X' },
  { id: 'youtube', label: 'YouTube' },
  { id: 'instagram', label: 'Instagram' },
])

export function resolvePlatformInfo(platformId) {
  const meta = getPlatformMeta(platformId)
  return {
    id: meta.id,
    label: meta.label,
    tone: meta.tone,
  }
}

export function PlatformGlyph({ platform, size = 14 }) {
  const id = resolvePlatformInfo(platform).id
  const base = {
    width: size,
    height: size,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: '1.4',
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': 'true',
  }
  switch (id) {
    case 'tiktok':
      return createElement('svg', base, [
        createElement('path', { key: 't1', d: 'M9.5 2.5v7.2a2.7 2.7 0 1 1-2.2-2.6' }),
        createElement('path', { key: 't2', d: 'M9.5 3.2c1 1.4 2.2 2.2 3.8 2.3' }),
      ])
    case 'x':
      return createElement('svg', base, [
        createElement('path', { key: 'x1', d: 'M3 2.5 13 13.5' }),
        createElement('path', { key: 'x2', d: 'M13 2.5 3 13.5' }),
      ])
    case 'youtube':
      return createElement('svg', base, [
        createElement('rect', { key: 'y1', x: '1.8', y: '3.5', width: '12.4', height: '9', rx: '2.4' }),
        createElement('path', { key: 'y2', d: 'M6.8 6.1v3.8L10.3 8 6.8 6.1Z', fill: 'currentColor', stroke: 'none' }),
      ])
    case 'instagram':
    default:
      return createElement('svg', base, [
        createElement('rect', { key: 'i1', x: '2.2', y: '2.2', width: '11.6', height: '11.6', rx: '3.2' }),
        createElement('circle', { key: 'i2', cx: '8', cy: '8', r: '2.6' }),
        createElement('circle', { key: 'i3', cx: '11.3', cy: '4.7', r: '0.6', fill: 'currentColor', stroke: 'none' }),
      ])
  }
}
