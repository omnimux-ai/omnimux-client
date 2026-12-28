export const PREVIEW_PLATFORM_IDS = Object.freeze([
  'tiktok',
  'xhs',
  'youtube',
  'instagram',
  'douyin',
  'x',
])

const PREVIEW_SPECS = Object.freeze({
  tiktok: Object.freeze({
    id: 'tiktok',
    layout: 'vertical',
    titleMax: 80,
    showTitle: true,
    safeZones: Object.freeze({ top: true, right: true, bottom: true }),
  }),
  douyin: Object.freeze({
    id: 'douyin',
    layout: 'vertical',
    titleMax: 30,
    showTitle: true,
    safeZones: Object.freeze({ top: true, right: true, bottom: true }),
  }),
  youtube: Object.freeze({
    id: 'youtube',
    layout: 'vertical',
    titleMax: 100,
    showTitle: true,
    safeZones: Object.freeze({ top: true, right: true, bottom: true }),
  }),
  instagram: Object.freeze({
    id: 'instagram',
    layout: 'vertical',
    titleMax: 100,
    showTitle: false,
    safeZones: Object.freeze({ top: true, right: true, bottom: true }),
  }),
  xhs: Object.freeze({
    id: 'xhs',
    layout: 'xhs',
    titleMax: 20,
    showTitle: true,
    safeZones: Object.freeze({ top: true, right: false, bottom: true }),
  }),
  x: Object.freeze({
    id: 'x',
    layout: 'feed',
    titleMax: 280,
    showTitle: false,
    safeZones: Object.freeze({ top: false, right: false, bottom: false }),
  }),
})

export function getPreviewSpec(platformId) {
  const id = String(platformId || 'tiktok').toLowerCase()
  return PREVIEW_SPECS[id] || PREVIEW_SPECS.tiktok
}

export function resolvePreviewPlatform({ activeAccount, selectedAccounts = [], manualPlatform = null } = {}) {
  if (manualPlatform && PREVIEW_SPECS[manualPlatform]) return manualPlatform
  if (activeAccount?.platform && PREVIEW_SPECS[activeAccount.platform]) return activeAccount.platform
  for (const acc of selectedAccounts) {
    if (acc?.platform && PREVIEW_SPECS[acc.platform]) return acc.platform
  }
  return 'tiktok'
}
