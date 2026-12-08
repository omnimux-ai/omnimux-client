import { createElement } from 'react'
import { EXTENDED_SOCIAL_PLATFORMS, getPlatformMeta } from 'dsh-ui-kit/social-platforms'

export const SOCIAL_PLATFORMS = Object.freeze(
  EXTENDED_SOCIAL_PLATFORMS.map((id) => {
    const meta = getPlatformMeta(id)
    return Object.freeze({ id: meta.id, label: meta.label, color: meta.color })
  }),
)

export function resolvePlatformInfo(platformId) {
  const meta = getPlatformMeta(platformId)
  return {
    id: meta.id,
    label: meta.label,
    tone: meta.tone,
    color: meta.color,
  }
}

/**
 * Format proxy option display label without duplicating `:port` when already included in `name`.
 */
export function formatProxyOptionLabel(proxy) {
  const name = String(proxy?.name || '').trim()
  const host = String(proxy?.host || '').trim()
  const port = proxy?.port != null && String(proxy.port).trim() ? String(proxy.port).trim() : ''
  if (!name) return port ? `${host}:${port}` : host
  if (!port || name.endsWith(`:${port}`)) return name
  return `${name} (${host}:${port})`
}

export function formatGroupLabel(group, t) {
  const raw = String(group || '').trim()
  if (!raw || raw === 'default') return t('envDefaultGroupName')
  return raw
}

/**
 * Geometric original vector glyphs keyed cleanly to canonical platform IDs.
 */
export function PlatformGlyph({ platform, size = 14 }) {
  const id = resolvePlatformInfo(platform).id
  const base = {
    width: size,
    height: size,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: '1.6',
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
    case 'facebook':
      return createElement('svg', base, [
        createElement('rect', { key: 'f1', x: '2.2', y: '2.2', width: '11.6', height: '11.6', rx: '2.8' }),
        createElement('path', { key: 'f2', d: 'M9.6 13.6V8.6h1.6l.3-1.9H9.6V5.6c0-.5.2-.9.9-.9h1.1V3h-1.6c-1.5 0-2.3.9-2.3 2.3v1.4H6.4v1.9h1.3v5' }),
      ])
    case 'douyin':
      return createElement('svg', base, [
        createElement('path', { key: 'd1', d: 'M9.2 2.4v7.4a2.8 2.8 0 1 1-2.5-2.8' }),
        createElement('path', { key: 'd2', d: 'M9.2 2.4c.7 1.6 2 2.7 3.8 2.9' }),
        createElement('circle', { key: 'd3', cx: '6.5', cy: '9.8', r: '0.9', fill: 'currentColor', stroke: 'none' }),
      ])
    case 'xhs':
      return createElement('svg', base, [
        createElement('rect', { key: 'r1', x: '2.2', y: '3.2', width: '11.6', height: '9.6', rx: '2.4' }),
        createElement('path', { key: 'r2', d: 'M5.1 8h5.8' }),
        createElement('path', { key: 'r3', d: 'M8 5.4v5.2' }),
      ])
    case 'kuaishou':
      return createElement('svg', base, [
        createElement('circle', { key: 'k1', cx: '6.3', cy: '5.5', r: '1.8' }),
        createElement('circle', { key: 'k2', cx: '10.3', cy: '5.5', r: '1.8' }),
        createElement('rect', { key: 'k3', x: '2.6', y: '7.5', width: '8.8', height: '5.3', rx: '1.6' }),
        createElement('path', { key: 'k4', d: 'M11.4 9.1 13.6 7.9v4.4l-2.2-1.2' }),
      ])
    case 'wechat-channels':
      return createElement('svg', base, [
        createElement('circle', { key: 'w1', cx: '8', cy: '8', r: '5.6' }),
        createElement('path', { key: 'w2', d: 'M6.4 5.9v4.2L10.3 8 6.4 5.9Z' }),
      ])
    case 'bilibili':
      return createElement('svg', base, [
        createElement('path', { key: 'b1', d: 'M5.2 2.4 7 4.2' }),
        createElement('path', { key: 'b2', d: 'M10.8 2.4 9 4.2' }),
        createElement('rect', { key: 'b3', x: '2.2', y: '4.4', width: '11.6', height: '8.6', rx: '2.2' }),
        createElement('path', { key: 'b4', d: 'M5.6 8v1.3M10.4 8v1.3' }),
      ])
    case 'instagram':
      return createElement('svg', base, [
        createElement('rect', { key: 'i1', x: '2.2', y: '2.2', width: '11.6', height: '11.6', rx: '3.2' }),
        createElement('circle', { key: 'i2', cx: '8', cy: '8', r: '2.6' }),
        createElement('circle', { key: 'i3', cx: '11.3', cy: '4.7', r: '0.6', fill: 'currentColor', stroke: 'none' }),
      ])
    default:
      return createElement('svg', base, [
        createElement('circle', { key: 'g1', cx: '8', cy: '8', r: '5.5' }),
        createElement('path', { key: 'g2', d: 'M2.7 8h10.6' }),
        createElement('path', { key: 'g3', d: 'M8 2.5c1.7 1.5 1.7 9.5 0 11' }),
        createElement('path', { key: 'g4', d: 'M8 2.5c-1.7 1.5-1.7 9.5 0 11' }),
      ])
  }
}
