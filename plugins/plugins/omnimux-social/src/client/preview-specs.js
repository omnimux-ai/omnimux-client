import { getPlatformPublishCapability } from './publish-capabilities.js'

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
    titleMax: getPlatformPublishCapability('tiktok').titleMax,
    showTitle: true,
    safeZones: Object.freeze({ top: true, right: true, bottom: true }),
  }),
  douyin: Object.freeze({
    id: 'douyin',
    layout: 'vertical',
    titleMax: getPlatformPublishCapability('douyin').titleMax,
    showTitle: true,
    safeZones: Object.freeze({ top: true, right: true, bottom: true }),
  }),
  youtube: Object.freeze({
    id: 'youtube',
    layout: 'vertical',
    titleMax: getPlatformPublishCapability('youtube').titleMax,
    showTitle: true,
    safeZones: Object.freeze({ top: true, right: true, bottom: true }),
  }),
  instagram: Object.freeze({
    id: 'instagram',
    layout: 'vertical',
    titleMax: null,
    showTitle: false,
    safeZones: Object.freeze({ top: true, right: true, bottom: true }),
  }),
  xhs: Object.freeze({
    id: 'xhs',
    layout: 'xhs',
    titleMax: getPlatformPublishCapability('xhs').titleMax,
    showTitle: true,
    safeZones: Object.freeze({ top: true, right: false, bottom: true }),
  }),
  x: Object.freeze({
    id: 'x',
    layout: 'feed',
    titleMax: null,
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
