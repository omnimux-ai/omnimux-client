/**
 * OmniMux tool domain taxonomy and on-demand activation rules for `omni-agent`.
 *
 * Keeps `ALL_OMNIMUX_TOOL_DOMAINS` and `MANAGED_DOMAIN_RULES` aligned 1:1 with
 * `plugins/omnimux-market/src/expert-tool-domains.ts` while providing pure,
 * deterministic helpers for domain resolution, trigger mapping, and prompt catalog formatting.
 */

import { isCanvasClipActive, isEmptyOrLoadingCanvasShell } from '../workbench/contract.js'
import { extractVirtualReferences } from '../workbench/reference-navigation.js'
import { classifyVirtualReference, extractLocalMediaAtReferences } from '../workbench/virtual-ref-parser.js'

/** @typedef {'products'|'assets'|'inspiration'|'workflow'|'clip'|'media_gen'|'tiktok_selection'|'social_data'|'social_ops'|'publish_accounts'|'analytics'|'browser'|'pibrowse'|'bots'|'influencer'|'viewer'|'market'|'workbench'} OmniMuxToolDomain */

/** @type {readonly OmniMuxToolDomain[]} */
export const ALL_OMNIMUX_TOOL_DOMAINS = Object.freeze([
  'products',
  'assets',
  'inspiration',
  'workflow',
  'clip',
  'media_gen',
  'tiktok_selection',
  'social_data',
  'social_ops',
  'publish_accounts',
  'analytics',
  'browser',
  'pibrowse',
  'bots',
  'influencer',
  'viewer',
  'market',
  'workbench',
])

/**
 * Managed domains kept always visible in `omni-agent`:
 * - `workbench` / `viewer`: compact universal workspace navigation and file display
 * - `bots`: gated dynamically per-Agent by `omnimux-bots` (`registerBotTool`), so leaving it unmanaged avoids interferring with Bot sessions
 * @type {readonly OmniMuxToolDomain[]}
 */
export const ALWAYS_ON_OMNI_AGENT_DOMAINS = Object.freeze([
  'workbench',
  'viewer',
  'bots',
])

const ALWAYS_ON_SET = new Set(ALWAYS_ON_OMNI_AGENT_DOMAINS)

/** @type {readonly OmniMuxToolDomain[]} */
export const LAZY_OMNI_AGENT_DOMAINS = Object.freeze(
  ALL_OMNIMUX_TOOL_DOMAINS.filter((domain) => !ALWAYS_ON_SET.has(domain)),
)

const LAZY_DOMAIN_SET = new Set(LAZY_OMNI_AGENT_DOMAINS)

/**
 * @type {Readonly<Record<OmniMuxToolDomain, { prefixes?: readonly string[], exact?: readonly string[] }>>}
 */
export const MANAGED_DOMAIN_RULES = Object.freeze({
  products: Object.freeze({
    exact: Object.freeze([
      'products_list',
      'products_search',
      'products_get',
      'products_read_media',
      'products_import_from_link',
      'products_create',
      'products_update',
      'products_delete',
      'products_topics',
    ]),
  }),
  assets: Object.freeze({
    exact: Object.freeze([
      'assets_list',
      'assets_search',
      'assets_cloud_save',
      'assets_get',
      'assets_create',
      'assets_update',
      'assets_delete',
      'assets_upload',
      'assets_manage_categories',
      'assets_quick_prompts',
    ]),
  }),
  inspiration: Object.freeze({
    prefixes: Object.freeze(['inspiration_', 'omnimux_inspiration_']),
    exact: Object.freeze([
      'omnimux_creative_templates_search',
      'omnimux_creative_template_get',
      'omnimux_marketing_presets_search',
    ]),
  }),
  workflow: Object.freeze({
    exact: Object.freeze([
      'workflow_connect',
      'workflow_disconnect',
      'workflow_execution_control',
      'workflow_list',
      'workflow_page',
      'workflow_run',
      'workflow_snapshot',
      'workflow_create',
      'workflow_node_add',
      'workflow_node_update',
      'workflow_node_remove',
      'workflow_graph_mutate',
      'workflow_director',
      'workflow_templates',
      'canvas_write_table_node',
      'canvas_get_table_node',
    ]),
  }),
  clip: Object.freeze({
    exact: Object.freeze([
      'clip_list',
      'clip_create',
      'clip_open',
      'clip_get',
      'clip_edit',
      'clip_view',
      'clip_snapshot',
      'clip_diagnostics',
      'clip_export',
      'clip_templates',
      'clip_recipes',
      'clip_recipe_save',
      'clip_recipe_export',
      'clip_recipe_batch',
      'clip_motion_clip',
      'clip_look_media',
      'clip_note_media',
      'clip_analyze',
    ]),
  }),
  media_gen: Object.freeze({
    prefixes: Object.freeze(['omnimux_image_', 'omnimux_video_', 'omnimux_audio_']),
    exact: Object.freeze([
      'video_process',
      'video_depth',
      'video_matting',
      'video_analyze',
      'video_reverse_prompt',
    ]),
  }),
  tiktok_selection: Object.freeze({
    prefixes: Object.freeze(['tiktok_selection_']),
  }),
  social_data: Object.freeze({
    prefixes: Object.freeze(['omnimux_tiktok_', 'omnimux_instagram_', 'omnimux_x_', 'omnimux_youtube_']),
    exact: Object.freeze(['omnimux_social_data']),
  }),
  social_ops: Object.freeze({
    prefixes: Object.freeze(['social_']),
  }),
  publish_accounts: Object.freeze({
    prefixes: Object.freeze(['omnimux_publish_', 'omnimux_accounts_']),
    exact: Object.freeze([
      'accounts_list',
      'accounts_update_group',
      'publish_list_records',
      'publish_create_draft',
      'publish_update_draft',
      'publish_delete_draft',
      'publish_list_accounts',
      'publish_assign_accounts',
      'publish_submit',
      'publish_get_record',
      'publish_retry_task',
    ]),
  }),
  analytics: Object.freeze({
    prefixes: Object.freeze(['omnimux_analytics_']),
    exact: Object.freeze([
      'analytics_query_metrics',
      'analytics_get_summary',
      'analytics_get_local_funnel',
    ]),
  }),
  browser: Object.freeze({
    exact: Object.freeze([
      'browser_snapshot',
      'browser_click',
      'browser_type',
      'browser_press',
      'browser_scroll',
      'browser_navigate',
      'browser_open_tab',
      'browser_list_tabs',
      'browser_get_text',
      'browser_wait',
      'browser_follow_tab',
      'browser_close_tab',
      'browser_back',
      'browser_forward',
      'browser_reload',
      'browser_screenshot',
      'browser_clipboard',
      'browser_upload',
      'browser_devtools_elements',
      'browser_devtools_set_element_style',
      'browser_devtools_set_element_attribute',
      'browser_console_eval',
      'browser_console_logs',
      'browser_devtools_network',
      'browser_devtools_list_requests',
      'browser_devtools_get_request',
      'browser_devtools_request_body',
    ]),
  }),
  pibrowse: Object.freeze({
    prefixes: Object.freeze(['pibrowse_', 'mcp__pibrowse__', 'mcp__omnimux-social-browser__']),
  }),
  bots: Object.freeze({
    prefixes: Object.freeze(['omnimux_bot_']),
  }),
  influencer: Object.freeze({
    exact: Object.freeze([
      'influencer_get_overview',
      'influencer_generate_character',
      'influencer_generate_multiview',
      'influencer_generate_styling',
      'influencer_plan_recreate',
      'influencer_inspect_video',
      'influencer_generate_motion',
      'influencer_upscale',
      'influencer_list_tasks',
      'influencer_save_asset',
    ]),
  }),
  viewer: Object.freeze({
    exact: Object.freeze(['display_file']),
  }),
  market: Object.freeze({
    prefixes: Object.freeze(['skillhub_', 'plaza_']),
    exact: Object.freeze([
      'plugin_search',
      'plugin_install',
      'plugin_uninstall',
      'plugin_list',
      'connector_search',
      'connector_install',
      'connector_uninstall',
      'connector_list',
    ]),
  }),
  workbench: Object.freeze({
    exact: Object.freeze([
      'workbench_get_active_view',
      'workbench_open_tab',
      'omnimux_ask_creative_brief',
    ]),
  }),
})

/** @type {Readonly<Record<string, string>>} */
export const DOMAIN_CATALOG_SUMMARIES = Object.freeze({
  products: 'Product catalog, URL import, keywords and topic history (`products_*`)',
  assets: 'Reusable characters, scenes, voices & media assets (`assets_*`)',
  inspiration: 'Viral references, rival accounts, creative templates & marketing presets (`inspiration_*`, `omnimux_inspiration_*`)',
  workflow: 'Visual Canvas DAG, nodes, execution & 3D Director (`workflow_*`, `canvas_*_table_node`)',
  clip: 'Multi-track video timeline editing, diagnostics, recipes & export (`clip_*`)',
  media_gen: 'Image/video/audio generation, voices & local video analysis/processing (`omnimux_{image,video,audio}_*`, `video_*`)',
  tiktok_selection: 'TikTok product selection, rankings, tasks & risk words (`tiktok_selection_*`)',
  social_data: 'Public TikTok/Instagram/X/YouTube post, creator & shop lookup (`omnimux_social_data`, `omnimux_{tiktok,instagram,x,youtube}_*`)',
  social_ops: 'Local social accounts, devices, runtime, publish & risk ops (`social_*`)',
  publish_accounts: 'Cloud OAuth social accounts & official publish drafts/tasks (`omnimux_accounts_*`, `omnimux_publish_*`)',
  analytics: 'Social performance metrics, best-time & inbox analytics (`omnimux_analytics_*`, `analytics_*`)',
  browser: 'Built-in browser companion navigation, DOM & DevTools (`browser_*`)',
  pibrowse: 'Optional external social browser MCP tools when installed (`mcp__pibrowse__*`, `mcp__omnimux-social-browser__*`)',
  influencer: 'Virtual influencer character, multiview, styling & motion generation (`influencer_*`)',
  market: 'SkillHub, Plaza experts, plugin & connector marketplace (`skillhub_*`, `plaza_*`, `plugin_*`, `connector_*`)',
})

const EXACT_TAB_DOMAIN_MAP = Object.freeze({
  'omnimux-workflow:library': Object.freeze(['workflow', 'products']),
  'omnimux-workflow:app': Object.freeze(['workflow', 'media_gen', 'assets', 'products']),
  'omnimux-clip:studio': Object.freeze(['clip', 'media_gen', 'assets']),
  'omnimux-assets:library': Object.freeze(['assets', 'products', 'media_gen']),
  'omnimux:asset-hub': Object.freeze(['assets', 'products', 'inspiration', 'media_gen']),
  'omnimux-inspiration:library': Object.freeze(['inspiration', 'media_gen', 'social_data']),
  'omnimux-social:workbench': Object.freeze(['social_ops', 'publish_accounts', 'analytics', 'social_data']),
  'omnimux-analytics:library': Object.freeze(['analytics', 'publish_accounts']),
  'omnimux-market:plaza': Object.freeze(['market']),
  'omnimux:media-viewer': Object.freeze(['media_gen']),
  'omnimux-products:library': Object.freeze(['products']),
  'omnimux-influencer:workbench': Object.freeze(['influencer', 'media_gen', 'assets']),
  'omnimux-tiktok-selection:workbench': Object.freeze(['tiktok_selection', 'products', 'social_data']),
})

const EXACT_SKILL_DOMAIN_MAP = Object.freeze({
  'a-plus-content': Object.freeze(['products', 'assets', 'workflow', 'media_gen']),
  'ad-creative': Object.freeze(['products', 'assets', 'inspiration', 'workflow', 'clip', 'media_gen']),
  'app-social-video': Object.freeze(['products', 'assets', 'inspiration', 'workflow', 'clip', 'media_gen', 'social_data', 'analytics']),
  'character-scene-storyboard': Object.freeze(['products', 'assets', 'workflow', 'media_gen']),
  'cinematic-motion-language': Object.freeze(['clip', 'media_gen']),
  'clip-craft': Object.freeze(['clip', 'media_gen']),
  'clip-export': Object.freeze(['clip', 'media_gen']),
  'clip-motion-code': Object.freeze(['clip']),
  'clip-recreate': Object.freeze(['clip', 'media_gen', 'assets', 'products', 'inspiration']),
  'content-strategy': Object.freeze(['products', 'inspiration', 'social_data', 'analytics', 'tiktok_selection']),
  'create-selling-video': Object.freeze(['products', 'assets', 'inspiration', 'workflow', 'clip', 'media_gen']),
  'dynamic-poster': Object.freeze(['products', 'assets', 'inspiration', 'workflow', 'media_gen']),
  'ecommerce-image': Object.freeze(['products', 'assets', 'inspiration', 'workflow', 'media_gen']),
  'global-ad-localizer': Object.freeze(['products', 'assets', 'inspiration', 'workflow', 'clip', 'media_gen', 'social_data']),
  'image-recreation': Object.freeze(['products', 'assets', 'workflow', 'media_gen']),
  'infographic': Object.freeze(['products', 'assets', 'workflow', 'media_gen']),
  'inspiration-deconstruct': Object.freeze(['inspiration', 'media_gen']),
  'inspiration-translate': Object.freeze(['inspiration']),
  'multi-angle-product-image': Object.freeze(['products', 'assets', 'workflow', 'media_gen']),
  'narrative-film-director': Object.freeze(['assets', 'workflow', 'clip', 'media_gen']),
  'omnimux-competitor-research': Object.freeze(['products', 'inspiration', 'social_data', 'tiktok_selection']),
  'omnimux-content-repurposing': Object.freeze(['inspiration', 'workflow', 'clip', 'media_gen', 'social_data']),
  'omnimux-creator-teardown': Object.freeze(['products', 'inspiration', 'social_data', 'analytics']),
  'omnimux-ecom-ads-diagnosis': Object.freeze(['products', 'analytics', 'social_data']),
  'omnimux-ecom-brand-curator': Object.freeze(['products', 'assets', 'inspiration', 'workflow', 'media_gen', 'social_data', 'browser']),
  'omnimux-ecom-listing-copy': Object.freeze(['products', 'assets', 'social_data']),
  'omnimux-ecom-market-research': Object.freeze(['products', 'inspiration', 'tiktok_selection', 'social_data']),
  'omnimux-ecom-platform-rules': Object.freeze(['products', 'social_data']),
  'omnimux-ecom-pricing-strategy': Object.freeze(['products', 'social_data']),
  'omnimux-ecom-review-voc': Object.freeze(['products', 'social_data']),
  'omnimux-ecom-video-script': Object.freeze(['products', 'assets', 'inspiration', 'workflow', 'clip', 'media_gen']),
  'omnimux-ecom-visual-qa': Object.freeze(['products', 'assets', 'inspiration', 'workflow', 'media_gen']),
  'omnimux-outlier-post-finder': Object.freeze(['inspiration', 'social_data', 'analytics']),
  'omnimux-product-demand': Object.freeze(['products', 'inspiration', 'tiktok_selection', 'social_data']),
  'omnimux-social-data': Object.freeze(['social_data']),
  'omnimux-social-listening': Object.freeze(['social_data', 'inspiration', 'analytics']),
  'omnimux-transcript-intelligence': Object.freeze(['inspiration', 'media_gen', 'social_data']),
  'omnimux-trend-discovery': Object.freeze(['inspiration', 'social_data', 'analytics', 'tiktok_selection']),
  'products-brand-strategy': Object.freeze(['products', 'assets']),
  'products-digital-basics': Object.freeze(['products']),
  'products-physical-import': Object.freeze(['products']),
  'replicate-carousel': Object.freeze(['products', 'assets', 'inspiration', 'workflow', 'clip', 'media_gen']),
  'replicate-viral-video': Object.freeze(['products', 'assets', 'inspiration', 'workflow', 'clip', 'media_gen']),
  'reverse-video-prompt': Object.freeze(['media_gen', 'inspiration']),
  'short-drama-selling': Object.freeze(['products', 'assets', 'workflow', 'clip', 'media_gen']),
  'skill-finder': Object.freeze(['market']),
  'stickman-video-director': Object.freeze(['media_gen', 'clip', 'workflow', 'assets']),
  'shoppable-carousel': Object.freeze(['products', 'assets', 'inspiration', 'workflow', 'clip', 'media_gen']),
  'social-caption': Object.freeze(['products', 'social_data', 'publish_accounts', 'analytics']),
  'social-card': Object.freeze(['products', 'assets', 'workflow', 'media_gen']),
  'talking-head-video': Object.freeze(['assets', 'workflow', 'clip', 'media_gen']),
  'tiktok-growth': Object.freeze(['social_data', 'analytics', 'publish_accounts']),
  'tiktok-selection-risk-audit': Object.freeze(['tiktok_selection', 'products']),
  'tiktok-selection-video-script': Object.freeze(['tiktok_selection', 'products', 'workflow', 'media_gen']),
  'ugc-ad-replicate': Object.freeze(['products', 'assets', 'inspiration', 'workflow', 'clip', 'media_gen']),
  'video-analyze': Object.freeze(['media_gen', 'inspiration']),
  'video-hook-analysis': Object.freeze(['media_gen', 'inspiration', 'social_data']),
  'video-reverse-prompt': Object.freeze(['media_gen', 'inspiration']),
  'viral-slideshow-replicate': Object.freeze(['products', 'assets', 'inspiration', 'workflow', 'media_gen', 'publish_accounts']),
  'workflow-director-analyze': Object.freeze(['workflow', 'media_gen', 'assets']),
  'workflow-image-reverse-prompt': Object.freeze(['workflow', 'media_gen', 'assets']),
  'workflow-video-deconstruct': Object.freeze(['workflow', 'media_gen', 'inspiration']),
})

const SKILL_PREFIX_DOMAIN_RULES = Object.freeze([
  ['clip-', Object.freeze(['clip', 'media_gen'])],
  ['workflow-', Object.freeze(['workflow', 'media_gen'])],
  ['inspiration-', Object.freeze(['inspiration'])],
  ['products-', Object.freeze(['products'])],
  ['tiktok-selection-', Object.freeze(['tiktok_selection', 'products'])],
  ['video-', Object.freeze(['media_gen'])],
  ['ugc-ad-', Object.freeze(['products', 'assets', 'inspiration', 'workflow', 'clip', 'media_gen'])],
  ['viral-slideshow-', Object.freeze(['products', 'assets', 'inspiration', 'workflow', 'clip', 'media_gen'])],
  ['omnimux-ecom-', Object.freeze(['products', 'social_data'])],
  ['omnimux-social-', Object.freeze(['social_data'])],
  ['tiktok-growth', Object.freeze(['social_data', 'analytics', 'publish_accounts'])],
])

/**
 * Resolve which OmniMux managed Host domain owns `toolName`, or `null` when
 * `toolName` is a shared Hub core utility (including `omnimux_activate_tools`),
 * an Agent built-in tool, or belongs to an external/third-party plugin or MCP server.
 * @param {unknown} toolName
 * @returns {OmniMuxToolDomain | null}
 */
export function resolveManagedToolDomain(toolName) {
  if (typeof toolName !== 'string' || !toolName) return null
  for (const domain of ALL_OMNIMUX_TOOL_DOMAINS) {
    const rule = MANAGED_DOMAIN_RULES[domain]
    if (rule.exact && rule.exact.includes(toolName)) return domain
    if (rule.prefixes && rule.prefixes.some((prefix) => toolName.startsWith(prefix))) return domain
  }
  return null
}

/**
 * Compute sorted unique global Host tool names to hide via `agent.ctx.tools.restrict({ deny })`
 * for an `omni-agent` session given its currently `activatedDomains`.
 * @param {readonly string[]} globalToolNames
 * @param {Iterable<string>} [activatedDomains]
 * @returns {string[]}
 */
export function computeOmniAgentDeniedTools(globalToolNames, activatedDomains = []) {
  const active = new Set(activatedDomains)
  const seen = new Set()
  const denied = []
  for (const raw of Array.isArray(globalToolNames) ? globalToolNames : []) {
    const name = typeof raw === 'string' ? raw.trim() : ''
    if (!name || seen.has(name)) continue
    seen.add(name)
    const domain = resolveManagedToolDomain(name)
    if (domain !== null && LAZY_DOMAIN_SET.has(domain) && !active.has(domain)) {
      denied.push(name)
    }
  }
  return denied.sort()
}

/**
 * @param {unknown} tabId
 * @param {object} [envelope]
 * @returns {OmniMuxToolDomain[]}
 */
export function resolveDomainsForTabId(tabId, envelope) {
  if (typeof tabId !== 'string' || !tabId) return []
  const normalized = tabId.trim()
  if (normalized === 'omnimux-workflow:canvas') {
    if (envelope && isEmptyOrLoadingCanvasShell(envelope)) return []
    const out = ['workflow', 'media_gen', 'assets', 'products']
    if (envelope && isCanvasClipActive(envelope)) out.push('clip')
    return out
  }
  const exact = EXACT_TAB_DOMAIN_MAP[normalized]
  return exact ? [...exact] : []
}

/**
 * Map attached virtual references (all OmniMux dialects plus explicit `@/abs/path`
 * local media references) to the lazy tool domains needed to inspect and act on them.
 * @param {unknown} text
 * @param {{ categories?: Array<{ id?: string, name?: string, zh?: string }> }} [options]
 * @returns {OmniMuxToolDomain[]}
 */
export function resolveDomainsForVirtualReferences(text, options = {}) {
  const refs = extractVirtualReferences(text, options)
  const localMediaRefs = extractLocalMediaAtReferences(text)
  if (refs.length === 0 && localMediaRefs.length === 0) return []
  const out = new Set()
  for (const ref of refs) {
    const classified = classifyVirtualReference(ref, options)
    if (classified.kind === 'inspiration') {
      out.add('inspiration')
      out.add('media_gen')
    } else if (classified.kind === 'asset') {
      out.add('assets')
      out.add('media_gen')
    } else if (classified.kind === 'product') {
      out.add('products')
      out.add('media_gen')
    } else if (classified.kind === 'template') {
      out.add('inspiration')
    }
  }
  if (localMediaRefs.length > 0) {
    out.add('media_gen')
  }
  return [...out]
}

/**
 * Map a loaded or slash-invoked Skill name to its required OmniMux lazy domains.
 * @param {unknown} skillName
 * @returns {OmniMuxToolDomain[]}
 */
export function resolveDomainsForSkill(skillName) {
  if (typeof skillName !== 'string') return []
  const normalized = skillName.trim().toLowerCase()
  if (!normalized) return []
  if (Object.hasOwn(EXACT_SKILL_DOMAIN_MAP, normalized)) {
    return [...EXACT_SKILL_DOMAIN_MAP[normalized]]
  }
  for (const [prefix, domains] of SKILL_PREFIX_DOMAIN_RULES) {
    if (normalized.startsWith(prefix)) return [...domains]
  }
  return []
}

/**
 * Reconstruct activated lazy domains from a persisted session `requestHeader().tools` array.
 * @param {unknown} declaredTools
 * @returns {OmniMuxToolDomain[]}
 */
export function extractDomainsFromDeclaredTools(declaredTools) {
  if (!Array.isArray(declaredTools) || declaredTools.length === 0) return []
  const out = new Set()
  for (const entry of declaredTools) {
    const name = typeof entry === 'string' ? entry : entry?.name
    const domain = resolveManagedToolDomain(name)
    if (domain !== null && LAZY_DOMAIN_SET.has(domain)) {
      out.add(domain)
    }
  }
  return [...out]
}

const RENDERED_DOMAIN_CATALOG = [
  'Call `omnimux_catalog_search` on Turn 1 for built-in catalogs. Domain tools start unloaded; use `omnimux_activate_tools` below (`workbench_open_tab`/`skill` auto-activate with an activation notice):',
  ...LAZY_OMNI_AGENT_DOMAINS.map((domain) => `- \`${domain}\`: ${DOMAIN_CATALOG_SUMMARIES[domain]}`),
].join('\n')

/**
 * Deterministic compact system-prompt catalog of lazily loaded OmniMux tool domains.
 * @returns {string}
 */
export function formatToolDomainsPromptSection() {
  return RENDERED_DOMAIN_CATALOG
}
