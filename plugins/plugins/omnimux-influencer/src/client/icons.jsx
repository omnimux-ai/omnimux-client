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
