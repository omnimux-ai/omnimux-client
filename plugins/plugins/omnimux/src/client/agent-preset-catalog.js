/**
 * Agent-preset DOM markers, geometry constants, localized display-name resolution,
 * runtime/host avatar overrides, and deterministic pixel avatar resolution.
 */

import { generatePixelAvatarDataUrl } from 'dsh-ui-kit/pixel-avatar'

/* ── Markers written onto the official DOM ───────────────────────────────── */

/** Seat avatar `<img>` class — 18px, ringed. */
export const PRESET_SEAT_AVATAR_CLASS = 'omnimux-preset-seat-avatar'
/** Menu row avatar `<img>` class — 20px, ringed. */
export const PRESET_MENU_AVATAR_CLASS = 'omnimux-preset-menu-avatar'
/** Marks the portaled preset menu (its rows are the ones HUB_CSS tightens). */
export const PRESET_MENU_ATTR = 'data-omnimux-preset-menu'
/** Marks a preset row and records the resolved preset id on it. */
export const PRESET_ITEM_ATTR = 'data-omnimux-preset-item'
/** Marks a description node for hiding, for hosts whose CSS module renamed it. */
export const PRESET_DESC_ATTR = 'data-omnimux-preset-desc'
/** Marks a duplicate preset row that should be hidden from the picker menu. */
export const PRESET_DUPLICATE_ATTR = 'data-omnimux-preset-duplicate'
/** Marks the seat chip itself, so other chrome can find it without a class hash. */
export const PRESET_SEAT_ATTR = 'data-omnimux-preset-seat'
/** Marks the fixed outline glyph the avatar replaces. */
export const PRESET_ICON_HIDDEN_ATTR = 'data-omnimux-preset-icon-hidden'
/** Records the resolved preset id on an injected avatar. */
export const PRESET_ID_ATTR = 'data-omnimux-preset-id'
/** Global event dispatched when active agent preset changes. */
export const AGENT_PRESET_CHANGED_EVENT = 'omnimux:agent-preset-changed'
/** Host-published override bag: `window.__omnimuxPresetAvatars`. */
export const PRESET_AVATAR_HOST_KEY = '__omnimuxPresetAvatars'

/* ── Geometry (kept identical to the HUB_CSS block below) ─────────────────── */

/** Seat glyph box. */
export const SEAT_AVATAR_SIZE_PX = 18
/** Menu row avatar box. */
export const MENU_AVATAR_SIZE_PX = 20
/** Compact row height for a single-line preset option. */
export const MENU_ITEM_MIN_HEIGHT_PX = 36

/**
 * Known experts. `hue` is the only knob that varies: blobatar derives shape,
 * eyes, and the rest from the id, so two experts never share a face while each
 * one stays stable forever. Hues are spread around the wheel so adjacent rows
 * stay distinguishable in a list.
 */
export const AGENT_PRESET_AVATARS = Object.freeze({
  'omni-agent': Object.freeze({ hue: 320 }),
  'marketing-agent': Object.freeze({ hue: 35 }),
  'drama-agent': Object.freeze({ hue: 270 }),
  'software-company': Object.freeze({ hue: 214 }),
  standard: Object.freeze({ hue: 246 }),
  cordis: Object.freeze({ hue: 280 }),
  'tiktok-ecommerce-expert': Object.freeze({ hue: 172 }),
  'amazon-operations-expert': Object.freeze({ hue: 200 }),
  'superpowers-zh': Object.freeze({ hue: 152 }),
  ptc: Object.freeze({ hue: 186 }),
  minimal: Object.freeze({ hue: 100 }),
  'daily-work': Object.freeze({ hue: 62 }),
  'ecom-market-research': Object.freeze({ hue: 196 }),
  'ecom-product-strategy': Object.freeze({ hue: 44 }),
  'ecom-brand-curator': Object.freeze({ hue: 78 }),
  'ecom-listing-copy': Object.freeze({ hue: 138 }),
  'ecom-visual-studio': Object.freeze({ hue: 294 }),
  'ecom-video-director': Object.freeze({ hue: 14 }),
  'ecom-global-localizer': Object.freeze({ hue: 256 }),
  'ecom-ads-optimizer': Object.freeze({ hue: 228 }),
  'ecom-review-voc': Object.freeze({ hue: 162 }),
  'ecom-creator-growth': Object.freeze({ hue: 336 }),
})

/**
 * Display names that resolve to a preset id. The roster's names are localized
 * (`preset.yml` ships 中文, the OmniMux i18n patch rewrites a few), and the DOM
 * only ever exposes the rendered name — so both languages map here, and an
 * unknown name still gets a deterministic face seeded by its own text.
 */
export const AGENT_PRESET_NAMES = Object.freeze({
  OmniMux: 'omni-agent',
  '内容电商助手': 'omni-agent',
  '全域社媒操盘手': 'omni-agent',
  '社媒专家': 'omni-agent',
  '全能社媒操盘手': 'omni-agent',
  'Social Media Lead': 'omni-agent',
  'omni-agent': 'omni-agent',
  'tiktok-agent': 'tiktok-agent',
  'TikTok运营专家团': 'tiktok-agent',
  'TikTok 运营专家团': 'tiktok-agent',
  'TikTok 运营操盘手': 'tiktok-agent',
  'TikTok Ops Team': 'tiktok-agent',
  '营销专家': 'marketing-agent',
  '全能营销操盘手': 'marketing-agent',
  'Marketing Lead': 'marketing-agent',
  'marketing-agent': 'marketing-agent',
  '短剧专家': 'drama-agent',
  '全能短剧操盘手': 'drama-agent',
  'Short Drama Showrunner': 'drama-agent',
  'drama-agent': 'drama-agent',
  '软件开发团队': 'software-company',
  'Software Company': 'software-company',
  'software-company': 'software-company',
  '代码开发': 'standard',
  '标准模式': 'standard',
  CodeDev: 'standard',
  Standard: 'standard',
  standard: 'standard',
  '创建Agent': 'cordis',
  '创建 Agent': 'cordis',
  '创造模式': 'cordis',
  '创作模式': 'cordis',
  'Create Agent': 'cordis',
  'Creator Mode': 'cordis',
  cordis: 'cordis',
  'AI编程方法论专家': 'superpowers-zh',
  'Superpowers ZH': 'superpowers-zh',
  'superpowers-zh': 'superpowers-zh',
  'PTC 模式': 'ptc',
  'PTC Mode': 'ptc',
  ptc: 'ptc',
  '极简模式': 'minimal',
  Minimal: 'minimal',
  minimal: 'minimal',
  '日常工作': 'daily-work',
  WorkAssistant: 'daily-work',
  'daily-work': 'daily-work',
  'Shopee运营专家': 'shopee-ops-expert',
  'Shopee 运营专家': 'shopee-ops-expert',
  'Shopee Ops Expert': 'shopee-ops-expert',
  'shopee-ops-expert': 'shopee-ops-expert',
  'YouTube创作者专家': 'youtube-creator-expert',
  'YouTube 创作者专家': 'youtube-creator-expert',
  'YouTube Creator Expert': 'youtube-creator-expert',
  'youtube-creator-expert': 'youtube-creator-expert',
  '亚马逊运营专家': 'amazon-operations-expert',
  '亚马逊运营专员': 'amazon-operations-expert',
  'Amazon Ops Expert': 'amazon-operations-expert',
  'Amazon Operations Expert': 'amazon-operations-expert',
  'amazon-operations-expert': 'amazon-operations-expert',
  'amazon-ops-expert': 'amazon-operations-expert',
  'TikTok电商专家': 'tiktok-ecommerce-expert',
  'TikTok Ecommerce Expert': 'tiktok-ecommerce-expert',
  'tiktok-ecommerce-expert': 'tiktok-ecommerce-expert',
  'TikTok Shop运营专家': 'tiktok-ecommerce-expert',
  'TikTok Shop 运营专家': 'tiktok-ecommerce-expert',
  'TikTok Shop': 'tiktok-ecommerce-expert',
  'TikTok Shop Ops Expert': 'tiktok-ecommerce-expert',
  'tiktok-shop-ops-expert': 'tiktok-ecommerce-expert',
  '媒体创作者': 'media-creator',
  'Media Creator': 'media-creator',
  'media-creator': 'media-creator',
  '选品专家': 'ecom-market-research',
  'Market Analyst': 'ecom-market-research',
  '市场选品与竞品调研专家': 'ecom-market-research',
  'Market Research & Competitor Analyst': 'ecom-market-research',
  'ecom-market-research': 'ecom-market-research',
  '定价专家': 'ecom-product-strategy',
  'Pricing Strategist': 'ecom-product-strategy',
  '产品定位与定价策略专家': 'ecom-product-strategy',
  'Product Strategy & Pricing Expert': 'ecom-product-strategy',
  'ecom-product-strategy': 'ecom-product-strategy',
  '品牌管家': 'ecom-brand-curator',
  'Brand Curator': 'ecom-brand-curator',
  '品牌与商品建档专家': 'ecom-brand-curator',
  'Brand & Product Kit Curator': 'ecom-brand-curator',
  'ecom-brand-curator': 'ecom-brand-curator',
  '文案专家': 'ecom-listing-copy',
  'Listing Copywriter': 'ecom-listing-copy',
  '跨境 Listing 与合规文案专家': 'ecom-listing-copy',
  'Listing Copy & Compliance Specialist': 'ecom-listing-copy',
  'ecom-listing-copy': 'ecom-listing-copy',
  '视觉专家': 'ecom-visual-studio',
  'Visual Designer': 'ecom-visual-studio',
  '电商主图与商详视觉专家': 'ecom-visual-studio',
  'E-commerce Main Image & Visual Designer': 'ecom-visual-studio',
  'ecom-visual-studio': 'ecom-visual-studio',
  '视频导演': 'ecom-video-director',
  'Video Director': 'ecom-video-director',
  '带货短视频与爆款复刻导演': 'ecom-video-director',
  'Shoppable Video & Viral Replication Director': 'ecom-video-director',
  'ecom-video-director': 'ecom-video-director',
  '本土专家': 'ecom-global-localizer',
  'Global Localizer': 'ecom-global-localizer',
  '跨国本土化与多语广告专家': 'ecom-global-localizer',
  'Cross-Market Localization & Ad Specialist': 'ecom-global-localizer',
  'ecom-global-localizer': 'ecom-global-localizer',
  '广告专家': 'ecom-ads-optimizer',
  'Ads Optimizer': 'ecom-ads-optimizer',
  '跨境广告诊断与买量优化专家': 'ecom-ads-optimizer',
  'Cross-Border Ads & Growth Diagnostics Expert': 'ecom-ads-optimizer',
  'ecom-ads-optimizer': 'ecom-ads-optimizer',
  '评论运营': 'ecom-review-voc',
  'Review Analyst': 'ecom-review-voc',
  '评论 VOC 与售后话术专家': 'ecom-review-voc',
  'Review VOC & Customer Care Specialist': 'ecom-review-voc',
  'ecom-review-voc': 'ecom-review-voc',
  '达人运营': 'ecom-creator-growth',
  'Creator Manager': 'ecom-creator-growth',
  '达人建联与社媒增长专家': 'ecom-creator-growth',
  'Creator Partnerships & Social Growth Expert': 'ecom-creator-growth',
  'ecom-creator-growth': 'ecom-creator-growth',
})

/**
 * Known market expert covers from omnimux-market.
 * 专家头像已全面统一为确定性像素艺术头像（pixel-avatar），此处清空历史旧图映射。
 */
export const BUILTIN_EXPERT_COVERS = Object.freeze({})

/**
 * Resolve a preset avatar URL or cover path to a browser-loadable image URI.
 * @param {string} url
 * @returns {string}
 */
export function resolvePresetCoverUrl(url) {
  if (!url) return ''
  if (url.startsWith('data:') || url.startsWith('http://') || url.startsWith('https://')) return url
  if (typeof globalThis !== 'undefined' && typeof globalThis.iconSrc === 'function') {
    try {
      const res = globalThis.iconSrc(url)
      if (res) return res
    } catch {}
  }
  return '/api/plugin/omnimux-market/icon?url=' + encodeURIComponent(url)
}

/**
 * Configured avatars, keyed by preset id or display name. A host (or a
 * deployment config) can pin a real image here; anything unset keeps its
 * deterministic blobatar. `globalThis.__omnimuxPresetAvatars` is read on every
 * resolve, so an injected config takes effect without re-mounting.
 * @type {Map<string, string>}
 */
const presetAvatarOverrides = new Map()

/** Every label that resolves to one preset id, so a config may key either form. */
const PRESET_ID_ALIASES = (() => {
  /** @type {Map<string, string[]>} */
  const index = new Map()
  for (const [name, id] of Object.entries(AGENT_PRESET_NAMES)) {
    const names = index.get(id) ?? []
    names.push(name)
    index.set(id, names)
  }
  return index
})()

/**
 * The configured avatar in effect for one expert, if any.
 * @param {Record<string, string>} overrides
 * @param {string} id resolved preset id
 * @param {string} label the label as it was rendered
 * @returns {string} the configured URI, or '' when the expert keeps its blobatar
 */
function configuredAvatarFor(overrides, id, label) {
  for (const key of [id, label, ...(PRESET_ID_ALIASES.get(id) ?? [])]) {
    const hit = overrides[key]
    if (typeof hit === 'string' && hit.trim()) return hit.trim()
  }
  return ''
}

/**
 * Pin a real avatar for one expert.
 * @param {string} key preset id or display name
 * @param {string} uri image URI (`data:` or `https:`)
 * @returns {boolean} true when the override was stored
 */
export function registerAgentPresetAvatar(key, uri) {
  const id = typeof key === 'string' ? key.trim() : ''
  const src = typeof uri === 'string' ? uri.trim() : ''
  if (!id || !src) return false
  presetAvatarOverrides.set(id, src)
  return true
}

/** Drop every runtime-pinned avatar; deterministic faces come back. */
export function clearAgentPresetAvatarOverrides() {
  presetAvatarOverrides.clear()
}

/**
 * Configured avatars in effect: anything the host published on
 * `globalThis.__omnimuxPresetAvatars`, overridden by runtime pins.
 * @returns {Record<string, string>}
 */
export function readAgentPresetAvatarOverrides() {
  /** @type {Record<string, string>} */
  const out = {}
  const published = globalThis[PRESET_AVATAR_HOST_KEY]
  if (published && typeof published === 'object') {
    for (const [key, value] of Object.entries(published)) {
      if (typeof value === 'string' && value.trim()) out[key] = value.trim()
    }
  }
  for (const [key, value] of presetAvatarOverrides) out[key] = value
  return out
}

/**
 * Resolve the preset id a rendered name belongs to. Unknown labels answer with
 * the label itself, which keeps them deterministic and collision-free.
 * @param {unknown} label
 * @returns {string} preset id ('' when the label is empty)
 */
export function resolveAgentPresetId(label) {
  const text = typeof label === 'string' ? label.trim() : ''
  if (!text) return ''
  return AGENT_PRESET_NAMES[text] ?? text
}

/**
 * The avatar for one expert.
 * @param {unknown} label preset id or rendered display name
 * @param {{ size?: number, overrides?: Record<string, string> }} [opts]
 * @returns {{ id: string, label: string, src: string } | null} null for an empty label
 */
export function resolveAgentPresetAvatar(label, opts = {}) {
  const text = typeof label === 'string' ? label.trim() : ''
  if (!text) return null
  const id = resolveAgentPresetId(text)
  const overrides = { ...readAgentPresetAvatarOverrides(), ...(opts.overrides ?? {}) }
  const configured = configuredAvatarFor(overrides, id, text)
  if (configured) return { id, label: text, src: configured }

  const size = Number.isFinite(Number(opts.size)) && Number(opts.size) > 0
    ? Math.round(Number(opts.size))
    : MENU_AVATAR_SIZE_PX
  return {
    id,
    label: text,
    src: generatePixelAvatarDataUrl(id, { size }),
  }
}
