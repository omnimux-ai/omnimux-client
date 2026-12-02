import { createElement } from 'react'

function svg(props, ...children) {
  return createElement(
    'svg',
    {
      width: props.size || 16,
      height: props.size || 16,
      viewBox: '0 0 16 16',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: '1.35',
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      className: props.className,
      'aria-hidden': 'true',
    },
    ...children,
  )
}

export function IconStudioStar(props = {}) {
  return svg(
    props,
    createElement('circle', { key: 'h', cx: '7.5', cy: '5.5', r: '2.5' }),
    createElement('path', { key: 'b', d: 'M3 13.2a4.6 4.6 0 0 1 9 0' }),
    createElement('path', { key: 's', d: 'M12.8 2.2v3M11.3 3.7h3' }),
  )
}

export function IconSparkle(props = {}) {
  return svg(
    props,
    createElement('path', { key: '1', d: 'M8 2l1.4 3.6L13 7l-3.6 1.4L8 12l-1.4-3.6L3 7l3.6-1.4L8 2z' }),
    createElement('path', { key: '2', d: 'M13 11.5v2M12 12.5h2' }),
  )
}

export function IconHistory(props = {}) {
  return svg(
    props,
    createElement('circle', { key: 'c', cx: '8', cy: '8', r: '5.5' }),
    createElement('path', { key: 'h', d: 'M8 4.8v3.4l2.3 1.4' }),
  )
}

export function IconSliders(props = {}) {
  return svg(
    props,
    createElement('path', { key: 'l1', d: 'M2.5 4.5h11M2.5 8h11M2.5 11.5h11' }),
    createElement('circle', { key: 'k1', cx: '5.5', cy: '4.5', r: '1.4', fill: 'var(--dsw-alias-bg-layer-1)' }),
    createElement('circle', { key: 'k2', cx: '10.5', cy: '8', r: '1.4', fill: 'var(--dsw-alias-bg-layer-1)' }),
    createElement('circle', { key: 'k3', cx: '6.5', cy: '11.5', r: '1.4', fill: 'var(--dsw-alias-bg-layer-1)' }),
  )
}

export function IconUserFace(props = {}) {
  return svg(
    props,
    createElement('circle', { key: 'h', cx: '8', cy: '5.5', r: '2.7' }),
    createElement('path', { key: 'b', d: 'M3 13.5c0-2.6 2.2-4.2 5-4.2s5 1.6 5 4.2' }),
  )
}

export function IconVideoFilm(props = {}) {
  return svg(
    props,
    createElement('rect', { key: 'r', x: '2.2', y: '3.2', width: '11.6', height: '9.6', rx: '2' }),
    createElement('path', { key: 'p', d: 'M6.6 5.9l3.6 2.1-3.6 2.1V5.9z', fill: 'currentColor', stroke: 'none' }),
  )
}

export function IconUpload(props = {}) {
  return svg(
    props,
    createElement('path', { key: 'a', d: 'M8 10V3M5.3 5.7 8 3l2.7 2.7' }),
    createElement('path', { key: 't', d: 'M3 11.5v1.3A1.2 1.2 0 0 0 4.2 14h7.6a1.2 1.2 0 0 0 1.2-1.2v-1.3' }),
  )
}

export function IconShuffle(props = {}) {
  return svg(
    props,
    createElement('path', { key: '1', d: 'M2.5 5h2.6l5.8 6H13.5' }),
    createElement('path', { key: '2', d: 'M2.5 11h2.6l2-2.1M9.2 6.8L10.9 5H13.5' }),
    createElement('path', { key: '3', d: 'M11.8 3.3 13.5 5l-1.7 1.7M11.8 9.3 13.5 11l-1.7 1.7' }),
  )
}

export function IconLock(props = {}) {
  return svg(
    props,
    createElement('rect', { key: 'b', x: '3.2', y: '7', width: '9.6', height: '6.5', rx: '1.6' }),
    createElement('path', { key: 's', d: 'M5.2 7V5.2a2.8 2.8 0 0 1 5.6 0V7' }),
  )
}

export function IconUnlock(props = {}) {
  return svg(
    props,
    createElement('rect', { key: 'b', x: '3.2', y: '7', width: '9.6', height: '6.5', rx: '1.6' }),
    createElement('path', { key: 's', d: 'M5.2 7V5.2a2.8 2.8 0 0 1 5.3-1.2' }),
  )
}

export function IconChevronDown(props = {}) {
  return svg(props, createElement('path', { key: 'c', d: 'M4 6l4 4 4-4' }))
}

export function IconChevronUp(props = {}) {
  return svg(props, createElement('path', { key: 'c', d: 'M4 10l4-4 4 4' }))
}

export function IconChevronRight(props = {}) {
  return svg(props, createElement('path', { key: 'c', d: 'M6 4l4 4-4 4' }))
}

export function IconTrash(props = {}) {
  return svg(
    props,
    createElement('path', { key: 't', d: 'M2.8 4.5h10.4M6 4.5V3h4v1.5M4.5 4.5l.7 8.2a1 1 0 0 0 1 .9h3.6a1 1 0 0 0 1-.9l.7-8.2' }),
  )
}

export function IconBookmark(props = {}) {
  return svg(
    props,
    createElement('path', { key: 'b', d: 'M4 2.8h8v10.7L8 10.6 4 13.5V2.8z' }),
  )
}

export function IconDownload(props = {}) {
  return svg(
    props,
    createElement('path', { key: 'a', d: 'M8 2.8v6.8M5.4 7.2 8 9.8l2.6-2.6M3.2 12.6h9.6' }),
  )
}

export function IconMaximize(props = {}) {
  return svg(
    props,
    createElement('path', { key: '1', d: 'M9.8 2.6h3.6v3.6M13.4 2.6 9.3 6.7M6.2 13.4H2.6V9.8M2.6 13.4l4.1-4.1' }),
  )
}

export function IconGrid(props = {}) {
  return svg(
    props,
    createElement('rect', { key: '1', x: '2.5', y: '2.5', width: '4.5', height: '4.5', rx: '1' }),
    createElement('rect', { key: '2', x: '9', y: '2.5', width: '4.5', height: '4.5', rx: '1' }),
    createElement('rect', { key: '3', x: '2.5', y: '9', width: '4.5', height: '4.5', rx: '1' }),
    createElement('rect', { key: '4', x: '9', y: '9', width: '4.5', height: '4.5', rx: '1' }),
  )
}

export function IconPalette(props = {}) {
  return svg(
    props,
    createElement('path', { key: 'p', d: 'M8 2.2a5.8 5.8 0 1 0 0 11.6c1 0 1.4-.6 1.4-1.3 0-.4-.2-.7-.2-1s.3-.7.8-.7h1.2a2.6 2.6 0 0 0 2.6-2.6A5.8 5.8 0 0 0 8 2.2z' }),
    createElement('circle', { key: 'd1', cx: '5.5', cy: '6.5', r: '.7', fill: 'currentColor', stroke: 'none' }),
    createElement('circle', { key: 'd2', cx: '8.2', cy: '5.2', r: '.7', fill: 'currentColor', stroke: 'none' }),
    createElement('circle', { key: 'd3', cx: '10.6', cy: '7', r: '.7', fill: 'currentColor', stroke: 'none' }),
  )
}

export function IconClose(props = {}) {
  return svg(
    props,
    createElement('path', { key: 'x', d: 'M4 4l8 8M12 4l-8 8' }),
  )
}

export function IconCheck(props = {}) {
  return svg(
    props,
    createElement('path', { key: 'k', d: 'M3.2 8.2 6.4 11.4 12.8 4.8' }),
  )
}

export function IconAlert(props = {}) {
  return svg(
    props,
    createElement('path', { key: 't', d: 'M8 2.4 14 13H2L8 2.4z' }),
    createElement('path', { key: 'd', d: 'M8 6.4v3.4M8 11.4h.01' }),
  )
}

export function IconPlus(props = {}) {
  return svg(
    props,
    createElement('path', { key: 'p', d: 'M8 3.2v9.6M3.2 8h9.6' }),
  )
}

export function IconPlayFilled(props = {}) {
  return createElement(
    'svg',
    {
      width: props.size || 16,
      height: props.size || 16,
      viewBox: '0 0 16 16',
      fill: 'currentColor',
      className: props.className,
      'aria-hidden': 'true',
    },
    createElement('path', { key: 'p', d: 'M5.2 3.4a.7.7 0 0 1 1.06-.6l6.7 4.2a.7.7 0 0 1 0 1.2l-6.7 4.2a.7.7 0 0 1-1.06-.6V3.4z' }),
  )
}

export function IconClapperboard(props = {}) {
  return svg(
    props,
    createElement('rect', { key: 'b', x: '2.4', y: '4.4', width: '11.2', height: '8.6', rx: '1.6' }),
    createElement('path', { key: 'c', d: 'M2.4 7h11.2M5.2 4.4l1.4 2.6M9.4 4.4l1.4 2.6' }),
  )
}

export function IconCube(props = {}) {
  return svg(
    props,
    createElement('path', { key: 'o', d: 'M8 2.3 13 5.1v5.8L8 13.7l-5-2.8V5.1L8 2.3z' }),
    createElement('path', { key: 'i', d: 'M3 5.1 8 7.9l5-2.8M8 7.9v5.8' }),
  )
}

export function IconShirt(props = {}) {
  return svg(
    props,
    createElement('path', { key: 's', d: 'M5.6 3.2 3 4.8l1.2 2.4L5.5 6.6v6.2h5V6.6l1.3.6L13 4.8l-2.6-1.6a2.6 2.6 0 0 1-4.8 0z' }),
  )
}

export function IconFilmReel(props = {}) {
  return svg(
    props,
    createElement('rect', { key: 'r', x: '2.2', y: '3.2', width: '11.6', height: '9.6', rx: '2' }),
    createElement('path', { key: 'p', d: 'M5 3.2v9.6M11 3.2v9.6M2.2 6.4h2.8M2.2 9.6h2.8M11 6.4h2.8M11 9.6h2.8' }),
  )
}

/**
 * Original geometric category badge icons for all 18 taxonomy traits + animals
 * (authored fresh using geometric shapes, zero copied third-party SVG paths).
 */
export function CategoryIcon({ categoryId, size = 16, className = '' }) {
  const props = { size, className }
  switch (categoryId) {
    case 'gender':
      return svg(props, createElement('circle', { key: '1', cx: '8', cy: '7', r: '3' }), createElement('path', { key: '2', d: 'M8 10v3.8M6.2 12h3.6' }))
    case 'ethnicity_origin_base':
      return svg(props, createElement('circle', { key: '1', cx: '8', cy: '8', r: '5.4' }), createElement('path', { key: '2', d: 'M2.8 8h10.4M8 2.6c1.8 2 1.8 8.8 0 10.8M8 2.6c-1.8 2-1.8 8.8 0 10.8' }))
    case 'age':
      return svg(props, createElement('rect', { key: '1', x: '2.8', y: '3.5', width: '10.4', height: '9.5', rx: '1.8' }), createElement('path', { key: '2', d: 'M5.5 2.4v2M10.5 2.4v2M3 6.8h10' }))
    case 'skin_tone':
    case 'coat_color':
    case 'eye_color':
    case 'hair_colour':
      return IconPalette(props)
    case 'height':
      return svg(props, createElement('path', { key: '1', d: 'M8 2.4v11.2M6 4.2L8 2.4l2 1.8M6 11.8l2 1.8 2-1.8M3.5 8h2M10.5 8h2' }))
    case 'body_type':
    case 'proportions':
      return svg(props, createElement('circle', { key: '1', cx: '8', cy: '3.6', r: '1.4' }), createElement('path', { key: '2', d: 'M4.2 6.8h7.6M6 6.8l-.6 6.6M10 6.8l.6 6.6' }))
    case 'freak_head':
    case 'freak_neck':
    case 'freak_face':
    case 'eye_shape':
      return svg(props, createElement('path', { key: '1', d: 'M2.5 8s2.3-3.5 5.5-3.5S13.5 8 13.5 8s-2.3 3.5-5.5 3.5S2.5 8 2.5 8z' }), createElement('circle', { key: '2', cx: '8', cy: '8', r: '1.4' }))
    case 'hair':
    case 'facial_hair':
      return svg(props, createElement('path', { key: '1', d: 'M3.5 8.2C3.5 4.9 5.5 3 8 3s4.5 1.9 4.5 5.2M4.5 9.5c.8 2.2 2.1 3.3 3.5 3.3s2.7-1.1 3.5-3.3' }))
    case 'aesthetic':
    case 'accessory':
      return IconSparkle(props)
    case 'animal_breed':
    case 'coat_pattern':
      return svg(props, createElement('circle', { key: '1', cx: '4.6', cy: '5.5', r: '1' }), createElement('circle', { key: '2', cx: '8', cy: '4.2', r: '1' }), createElement('circle', { key: '3', cx: '11.4', cy: '5.5', r: '1' }), createElement('path', { key: '4', d: 'M5.2 10.6c0-1.6 1.3-2.8 2.8-2.8s2.8 1.2 2.8 2.8c0 1.2-1 2-2.8 2s-2.8-.8-2.8-2z' }))
    default:
      return IconSliders(props)
  }
}
