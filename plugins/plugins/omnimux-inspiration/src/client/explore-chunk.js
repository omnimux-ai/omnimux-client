import { installGuideStyles } from '@omnimux/client-shared/session-guide-styles'
import { guideZh, guideEn } from '../explore/catalog.js'
export { SessionGuide } from '../explore/SessionGuide.jsx'

export function ensureExploreAssets(ctx) {
  if (ctx?.locale && typeof ctx.locale.register === 'function') {
    ctx.effect?.(() => ctx.locale.register('omnimux-session-guide', { zh: guideZh, en: guideEn }), 'omnimux-inspiration: starter locale')
  }
  if (typeof document !== 'undefined') {
    ctx.effect?.(() => installGuideStyles(document), 'omnimux-inspiration: starter styles')
  }
}
