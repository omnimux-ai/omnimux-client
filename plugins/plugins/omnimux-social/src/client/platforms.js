import { createElement } from 'react'
import {
  EXTENDED_SOCIAL_PLATFORMS,
  getPlatformIconSpec,
  getPlatformMeta,
} from 'dsh-ui-kit/social-platforms'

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
 * Resolve shared badge surface metadata and CSS custom properties for a platform.
 * Unrecognized platforms return `badgeId: 'unknown'` and `style: undefined`
 * so no inline brand color is injected.
 */
export function resolvePlatformBadgeStyle(platformId) {
  const spec = getPlatformIconSpec(platformId)
  const known = spec.id !== 'unknown' && typeof spec.badgeBackground === 'string' && spec.badgeBackground.length > 0
  return {
    badgeId: known ? spec.id : 'unknown',
    surface: known ? spec.badgeSurface : 'neutral',
    spec: known ? spec : getPlatformIconSpec('unknown'),
    style: known ? { '--stage-social-plat-bg': spec.badgeBackground } : undefined,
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

function renderPlatformVectorSvg(vector, size) {
  return createElement(
    'svg',
    {
      width: size,
      height: size,
      viewBox: vector.viewBox,
      fill: 'none',
      'aria-hidden': 'true',
    },
    vector.elements.map((el, idx) => createElement(el.tag, { key: idx, ...el.attrs })),
  )
}

/**
 * Structured vector glyphs sourced from `dsh-ui-kit/social-platforms`.
 */
export function PlatformGlyph({ platform, size = 14, variant = 'mono' }) {
  const id = resolvePlatformInfo(platform).id
  const mode = variant === 'badge' ? 'badge' : 'mono'
  switch (id) {
    case 'tiktok':
    case 'x':
    case 'youtube':
    case 'instagram':
    case 'facebook':
    case 'douyin':
    case 'xhs':
    case 'kuaishou':
    case 'wechat-channels':
    case 'bilibili':
      return renderPlatformVectorSvg(getPlatformIconSpec(id)[mode], size)
    default:
      return renderPlatformVectorSvg(getPlatformIconSpec('unknown')[mode], size)
  }
}

/**
 * Compute pixel size for a platform glyph inside a rounded or circular container
 * so wide wordmarks (xhs) and full-diagonal marks (x) stay clear of circular clips.
 */
export function resolvePlatformBadgeGlyphSize(spec, innerSize, shape = 'rounded') {
  const safeInner = Math.max(10, Number(innerSize) || 20)
  const scale = typeof spec?.badgeGlyphScale === 'number' ? spec.badgeGlyphScale : 0.68
  const shapeFactor = shape === 'circle' ? 0.82 : 1
  return Math.max(8, Math.round(safeInner * scale * shapeFactor))
}

/**
 * Framed platform brand badge with automatic light/dark contrast border handling.
 * Uses phrasing `<span>` so it can safely render inside dsh-ui-kit `<Button>` triggers.
 */
export function PlatformBadge({
  platform,
  size = 20,
  shape = 'rounded',
  className = '',
  showTitle = false,
}) {
  const info = resolvePlatformInfo(platform)
  const { badgeId, surface, spec, style } = resolvePlatformBadgeStyle(platform)
  const glyphSize = resolvePlatformBadgeGlyphSize(spec, size, shape)
  const mergedClassName = className
    ? `omnimux-social-plat-badge ${className}`
    : 'omnimux-social-plat-badge'
  const mergedStyle = style
    ? { '--stage-social-plat-size': `${size}px`, ...style }
    : { '--stage-social-plat-size': `${size}px` }

  return createElement(
    'span',
    {
      className: mergedClassName,
      'data-platform-badge': badgeId,
      'data-platform-shape': shape,
      'data-platform-surface': surface,
      style: mergedStyle,
      title: showTitle ? info.label : undefined,
      'aria-hidden': 'true',
    },
    createElement(PlatformGlyph, { platform: badgeId, size: glyphSize, variant: 'badge' }),
  )
}

/**
 * Build DropdownSelect options across all canonical platforms with brand badge icons.
 */
export function buildPlatformSelectOptions(allLabel = null, iconSize = 16) {
  const items = SOCIAL_PLATFORMS.map((p) => ({
    value: p.id,
    label: p.label,
    icon: createElement(PlatformBadge, { platform: p.id, size: iconSize, shape: 'rounded' }),
  }))
  return allLabel != null ? [{ value: 'all', label: allLabel }, ...items] : items
}
