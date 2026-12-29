import { OmnimuxError } from '../errors/omnimux-error.js'
import { isAdminProfile } from '../auth/omnimux-auth.js'
import {
  getBestTimeToPost,
  getContentDecay,
  getDailyMetrics,
  getFollowerStats,
  getInboxAnalytics,
  getPostAnalytics,
  getPostingFrequency,
  syncExternalPosts,
} from './analytics.js'
import {
  createInspiration,
  deleteInspiration,
  getInspiration,
  inspirationStatus,
  listInspirations,
  listTags,
  updateInspiration,
  uploadMedia,
} from './inspiration.js'

/**
 * Register the official Inspiration (read/admin) and Analytics tools onto the
 * official Hub tool registrar.
 *
 * Uses literal `tool('omnimux_...', ...)` calls so static agent-tool contract
 * verification continues to match every declared tool.
 *
 * @param {(name: string, description: string, fields: Record<string, object>, run: (args: Record<string, unknown>, exec?: any) => Promise<unknown>) => void} tool
 * @param {{ client: any, identity?: { require: Function } }} options
 */
export function registerInspirationAndAnalyticsTools(tool, { client, identity }) {
  tool(
    'omnimux_inspiration_list',
    'List cloud inspiration items. Requires OmniMux sign-in. Filters: type, tag, tags, q, is_favorite, sort (hot/new/views/fav), page, page_size, country, category, duration_min, duration_max, views_min, views_max, traffic_type, posted_after, posted_before.',
    {
      type: { type: 'string' },
      tag: { type: 'string' },
      tags: { type: 'string' },
      q: { type: 'string' },
      is_favorite: { type: 'boolean' },
      sort: { type: 'string', enum: ['hot', 'new', 'views', 'fav'] },
      page: { type: 'number' },
      page_size: { type: 'number' },
      country: { type: 'string' },
      category: { type: 'string' },
      duration_min: { type: 'number' },
      duration_max: { type: 'number' },
      views_min: { type: 'number' },
      views_max: { type: 'number' },
      traffic_type: { type: 'string' },
      posted_after: { type: 'string' },
      posted_before: { type: 'string' },
    },
    (args) => listInspirations(client, args),
  )
  tool(
    'omnimux_inspiration_get',
    'Get one inspiration item by id. Requires OmniMux sign-in.',
    { id: { type: 'string', required: true } },
    (args) => getInspiration(client, args),
  )

  const assertInspirationAdmin = async () => {
    if (!identity || typeof identity.require !== 'function') return
    const profile = await identity.require()
    if (!isAdminProfile(profile)) {
      throw new OmnimuxError(
        'admin-required',
        '云端公共灵感库仅限官方管理员录入与管理。收录素材请使用本地灵感库工具 (inspiration_create)。',
      )
    }
  }

  tool(
    'omnimux_inspiration_create',
    'Create an inspiration item from a source URL. Duplicate URLs return 409 unless return_existing. Requires OmniMux admin sign-in.',
    {
      source_url: { type: 'string', required: true },
      type: { type: 'string', enum: ['video', 'image', 'link'] },
      title: { type: 'string' },
      content: { type: 'string' },
      tags: { type: 'array', items: { type: 'string' } },
      is_favorite: { type: 'boolean' },
      hot_score: { type: 'number' },
      return_existing: { type: 'boolean' },
    },
    async (args) => {
      await assertInspirationAdmin()
      return createInspiration(client, args)
    },
  )
  tool(
    'omnimux_inspiration_update',
    'Patch an inspiration item (title/content/tags/is_favorite/hot_score). Requires OmniMux admin sign-in.',
    {
      id: { type: 'string', required: true },
      title: { type: 'string' },
      content: { type: 'string' },
      tags: { type: 'array', items: { type: 'string' } },
      is_favorite: { type: 'boolean' },
      hot_score: { type: 'number' },
    },
    async (args) => {
      await assertInspirationAdmin()
      return updateInspiration(client, args)
    },
  )
  tool(
    'omnimux_inspiration_delete',
    'Soft-delete an inspiration item by id. Requires OmniMux admin sign-in and confirm: true.',
    {
      id: { type: 'string', required: true },
      confirm: { type: 'boolean', required: true, description: 'Must be true to confirm deleting the inspiration item' },
    },
    async (args) => {
      if (args?.confirm !== true) {
        throw new OmnimuxError(
          'confirmation-required',
          'omnimux_inspiration_delete is destructive; confirm must be explicitly true',
          { status: 400 },
        )
      }
      await assertInspirationAdmin()
      return deleteInspiration(client, args)
    },
  )
  tool(
    'omnimux_inspiration_upload_media',
    'Upload a cover or media file to cloud storage (URL ingest or payload). Returns media key and rewritten path. Requires OmniMux admin sign-in.',
    {
      url: { type: 'string', required: true },
      kind: { type: 'string', enum: ['cover', 'media'] },
    },
    async (args) => {
      await assertInspirationAdmin()
      return uploadMedia(client, args)
    },
  )
  tool(
    'omnimux_inspiration_tags',
    'List inspiration tags with counts. Requires OmniMux sign-in.',
    {},
    () => listTags(client),
  )
  tool(
    'omnimux_inspiration_status',
    'Inspiration gateway probe: enabled / configured / gateway_ready. Requires OmniMux sign-in.',
    {},
    () => inspirationStatus(client),
  )

  tool(
    'omnimux_analytics_daily_metrics',
    'Fetch daily aggregated social analytics metrics and per-platform breakdown. Requires OmniMux sign-in.',
    {
      fromDate: { type: 'string' },
      toDate: { type: 'string' },
      platform: { type: 'string' },
      timezone: { type: 'string' },
      account_ids: { type: 'string' },
    },
    (args) => getDailyMetrics(client, args),
  )

  tool(
    'omnimux_analytics_best_time',
    'Fetch 7x24h best times to post based on historical engagement. Requires OmniMux sign-in.',
    {
      platform: { type: 'string' },
      account_id: { type: 'string' },
      timezone: { type: 'string' },
    },
    (args) => getBestTimeToPost(client, args),
  )

  tool(
    'omnimux_analytics_frequency',
    'Fetch correlation between posting frequency and engagement rate. Requires OmniMux sign-in.',
    {
      platform: { type: 'string' },
    },
    (args) => getPostingFrequency(client, args),
  )

  tool(
    'omnimux_analytics_content_decay',
    'Fetch how engagement accumulates over time post-publishing (decay curve). Requires OmniMux sign-in.',
    {
      platform: { type: 'string' },
    },
    (args) => getContentDecay(client, args),
  )

  tool(
    'omnimux_analytics_follower_stats',
    'Fetch follower count history and growth for connected accounts. Requires OmniMux sign-in.',
    {
      account_ids: { type: 'string' },
      days: { type: 'number' },
    },
    (args) => getFollowerStats(client, args),
  )

  tool(
    'omnimux_analytics_posts',
    'Fetch post analytics list or single post detail with sorting and pagination. Requires OmniMux sign-in.',
    {
      post_id: { type: 'string' },
      sortBy: { type: 'string' },
      sortOrder: { type: 'string', enum: ['asc', 'desc'] },
      platform: { type: 'string' },
      limit: { type: 'number' },
      page: { type: 'number' },
    },
    (args) => getPostAnalytics(client, args),
  )

  tool(
    'omnimux_analytics_sync_external',
    'Trigger on-demand sync for external posts published directly on platform. Requires OmniMux sign-in.',
    {
      account_id: { type: 'string', required: true },
      url: { type: 'string' },
    },
    (args) => syncExternalPosts(client, args),
  )

  tool(
    'omnimux_analytics_inbox',
    'Fetch inbox and conversation analytics (volume, response-time, heatmap, source-breakdown). Requires OmniMux sign-in.',
    {
      capability: { type: 'string', required: true, enum: ['volume', 'response-time', 'heatmap', 'source-breakdown'] },
      platform: { type: 'string' },
      fromDate: { type: 'string' },
      toDate: { type: 'string' },
      timezone: { type: 'string' },
    },
    (args) => {
      const { capability, ...query } = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
      return getInboxAnalytics(client, capability, query)
    },
  )
}
