import { assertCapabilityEnabled, isToolEnabled } from '../gate/guard.js'
import { OmnimuxError } from '../errors/omnimux-error.js'
import { connectAccount, disconnectAccount, getSeats, listAccounts } from './accounts.js'
import {
  getDailyMetrics,
  getBestTimeToPost,
  getPostingFrequency,
  getContentDecay,
  getFollowerStats,
  getPostAnalytics,
  syncExternalPosts,
  getInboxAnalytics,
} from './analytics.js'
import { createOfficialClient } from './client.js'
import { formatSocialSeatToolError, requireSocialProvider } from './provider.js'
import {
  createInspiration,
  createInspirationCatalogApi,
  deleteInspiration,
  getInspiration,
  inspirationStatus,
  listInspirations,
  listTags,
  updateInspiration,
  uploadMedia,
} from './inspiration.js'
import { createPost, creatorInfo, getPost, presignMedia } from './publish.js'
import { createInspirationShareApi } from './inspiration-share.js'
import { fetchSocialData } from './social-data.js'

/**
 * @param {{
 *   tools: { register: (tool: object) => unknown },
 * }} ctx
 * @param {{
 *   hub: { official: { mount: boolean }, gate?: object },
 *   gate?: object,
 *   accountMetaStore: { readForAuthorization: () => Record<string, Record<string, unknown>> },
 *   identity: { require: Function },
 *   store: { resolve: () => Promise<string | undefined> },
 *   siteBaseUrl: string,
 *   env?: Record<string, string | undefined>,
 *   fetcher?: typeof fetch,
 *   objectParams: Function,
 *   jsonOut: object,
 *   rethrow: (error: unknown) => never,
 * }} deps
 */
export function mountOfficial(ctx, deps) {
  if (!deps.hub?.official?.mount) return
  const gate = deps.gate ?? deps.hub?.gate ?? ctx.get?.('gate')
  const env = deps.env ?? process.env
  const client = createOfficialClient({
    fetcher: deps.fetcher,
    siteBaseUrl: deps.siteBaseUrl,
    apiBaseUrl: (env.OMNIMUX_BASE_URL || 'https://api.omnimux.ai/v1').replace(/\/v1\/?$/, ''),
    resolveApiKey: deps.resolveApiKey ?? (() => env.OMNIMUX_API_KEY || env.OMNIMUX_TOKEN),
    async resolveAccess() {
      const profile = await deps.identity.require()
      const token = await deps.store.resolve()
      if (!token) {
        throw new OmnimuxError('needs-omnimux', 'sign in to OmniMux or set OMNIMUX_ACCESS_TOKEN')
      }
      return { token, userId: profile.id }
    },
  })

  const fetchSocial = (args, exec) => fetchSocialData(client, args, {
    fetcher: deps.fetcher,
    signal: exec?.signal,
    // Preserve the existing import switch for users who disabled public reads.
    allowPublicTweet: !['off', '0', 'false', 'no'].includes(String(env.OMNIMUX_INSPIRATION_SOCIAL_FALLBACK || '').trim().toLowerCase()),
  })

  const guardedSocialFetch = async (toolName, args, exec) => {
    assertCapabilityEnabled(gate, toolName, 'tool')
    return await fetchSocial(args, exec)
  }

  // Publish a local inspiration (upload assets → publish) on behalf of a
  // vertical. The vertical owns the local library and hands over file paths plus
  // metadata; the gateway key, the upload route and the publish payload stay in
  // the hub. Absent when the official surface is unmounted, which the consumer
  // reports instead of silently skipping the share.
  if (typeof ctx.provide === 'function') {
    ctx.provide('inspirationShare', createInspirationShareApi({
      client,
      siteBaseUrl: deps.siteBaseUrl,
      resolveApiKey: deps.resolveApiKey ?? (() => env.OMNIMUX_API_KEY || env.OMNIMUX_TOKEN),
    }))
    ctx.provide('inspirationCatalog', createInspirationCatalogApi({ client }))
    ctx.provide('socialData', {
      // Same capability assertion the tool wrapper runs, so a consumer of the
      // seam cannot reach the upstream while `omnimux_social_data` is disabled.
      fetch: (args, exec) => guardedSocialFetch('omnimux_social_data', args, exec),
    })
    ctx.provide('youtube', {
      getVideo: (args, exec) => {
        const payload = typeof args === 'string'
          ? (args.includes('://') || args.includes('.') ? { url: args } : { id: args })
          : { url: args?.url, id: args?.video_id || args?.id }
        return guardedSocialFetch('omnimux_youtube_video', { platform: 'youtube', capability: 'video', ...payload }, exec)
      },
      getChannel: (args, exec) => {
        const payload = typeof args === 'string'
          ? (args.includes('://') ? { url: args } : { id: args })
          : { url: args?.url, id: args?.channel_id || args?.id }
        return guardedSocialFetch('omnimux_youtube_channel', { platform: 'youtube', capability: 'user', ...payload }, exec)
      },
      getPosts: (args, exec) => {
        const payload = typeof args === 'string'
          ? (args.includes('://') ? { url: args } : { id: args })
          : { url: args?.url, id: args?.channel_id || args?.id, query: args?.continuation_token }
        return guardedSocialFetch('omnimux_youtube_posts', { platform: 'youtube', capability: 'posts', ...payload }, exec)
      },
      search: (args, exec) => {
        const query = typeof args === 'string' ? args : args?.query
        return guardedSocialFetch('omnimux_youtube_search', { platform: 'youtube', capability: 'search', query }, exec)
      },
    })
    ctx.provide('tiktok', {
      getVideo: (args, exec) => {
        const payload = typeof args === 'string'
          ? (args.includes('://') ? { url: args } : { id: args })
          : { url: args?.url, id: args?.aweme_id || args?.id }
        return guardedSocialFetch('omnimux_tiktok_video', { platform: 'tiktok', capability: 'video', ...payload }, exec)
      },
      getUser: (args, exec) => {
        const payload = typeof args === 'string'
          ? (args.includes('://') ? { url: args } : { id: args })
          : { url: args?.url, id: args?.unique_id || args?.uniqueId || args?.id }
        return guardedSocialFetch('omnimux_tiktok_user', { platform: 'tiktok', capability: 'user', ...payload }, exec)
      },
      getPosts: (args, exec) => {
        const payload = typeof args === 'string'
          ? (args.includes('://') ? { url: args } : { id: args })
          : { url: args?.url, id: args?.unique_id || args?.uniqueId || args?.id, query: args?.cursor }
        return guardedSocialFetch('omnimux_tiktok_posts', { platform: 'tiktok', capability: 'posts', ...payload }, exec)
      },
      search: (args, exec) => {
        const query = typeof args === 'string' ? args : args?.query || args?.keyword
        return guardedSocialFetch('omnimux_tiktok_search', { platform: 'tiktok', capability: 'search', query }, exec)
      },
      searchShop: (args, exec) => {
        const query = typeof args === 'string' ? args : args?.query || args?.search_word || args?.keyword
        const region = typeof args === 'object' ? args?.region : undefined
        return guardedSocialFetch('omnimux_tiktok_shop_search', { platform: 'tiktok', capability: 'shop_search_v2', query, region }, exec)
      },
      getProduct: (args, exec) => {
        const payload = typeof args === 'string'
          ? (args.includes('://') ? { url: args } : { id: args })
          : { url: args?.url, id: args?.product_id || args?.id, region: args?.region }
        return guardedSocialFetch('omnimux_tiktok_shop_product', { platform: 'tiktok', capability: 'shop_product', ...payload }, exec)
      },
    })
    ctx.provide('instagram', {
      getPost: (args, exec) => {
        const payload = typeof args === 'string'
          ? (args.includes('://') ? { url: args } : { id: args })
          : { url: args?.url, id: args?.media_id || args?.id }
        return guardedSocialFetch('omnimux_instagram_post', { platform: 'instagram', capability: 'post', ...payload }, exec)
      },
      getUser: (args, exec) => {
        const payload = typeof args === 'string'
          ? (args.includes('://') ? { url: args } : { id: args })
          : { url: args?.url, id: args?.username || args?.id }
        return guardedSocialFetch('omnimux_instagram_user', { platform: 'instagram', capability: 'user', ...payload }, exec)
      },
      getPosts: (args, exec) => {
        const payload = typeof args === 'string'
          ? (args.includes('://') ? { url: args } : { id: args })
          : { url: args?.url, id: args?.username || args?.id }
        return guardedSocialFetch('omnimux_instagram_posts', { platform: 'instagram', capability: 'posts', ...payload }, exec)
      },
      search: (args, exec) => {
        const query = typeof args === 'string' ? args : args?.query
        return guardedSocialFetch('omnimux_instagram_search', { platform: 'instagram', capability: 'search', query }, exec)
      },
    })
    ctx.provide('x', {
      getTweet: (args, exec) => {
        const payload = typeof args === 'string'
          ? (args.includes('://') ? { url: args } : { id: args })
          : { url: args?.url, id: args?.tweet_id || args?.id }
        return guardedSocialFetch('omnimux_x_tweet', { platform: 'x', capability: 'tweet', ...payload }, exec)
      },
      getUser: (args, exec) => {
        const payload = typeof args === 'string'
          ? (args.includes('://') ? { url: args } : { id: args })
          : { url: args?.url, id: args?.screen_name || args?.username || args?.id }
        return guardedSocialFetch('omnimux_x_user', { platform: 'x', capability: 'user', ...payload }, exec)
      },
      getPosts: (args, exec) => {
        const payload = typeof args === 'string'
          ? (args.includes('://') ? { url: args } : { id: args })
          : { url: args?.url, id: args?.screen_name || args?.username || args?.id }
        return guardedSocialFetch('omnimux_x_posts', { platform: 'x', capability: 'posts', ...payload }, exec)
      },
      search: (args, exec) => {
        const query = typeof args === 'string' ? args : args?.query || args?.keyword
        return guardedSocialFetch('omnimux_x_search', { platform: 'x', capability: 'search', query }, exec)
      },
    })
    // Domain plugins read connected accounts and analytics through these seams.
    // Reaching the same data by executing a tool definition taken from
    // `ctx.tools.get()` would skip the tool pipeline (pre-execute policy,
    // guards, result audit) — see docs/contracts/headless-skill-execution.md.
    // A seam exists only while its tool capability is enabled, so the capability
    // gate keeps governing both entry points instead of leaking a second door.
    if (isToolEnabled(gate, 'omnimux_accounts_list')) {
      ctx.provide('omnimuxAccounts', {
        /** @param {{ provider?: unknown }} args */
        list: (args) => {
          assertCapabilityEnabled(gate, 'omnimux_accounts_list', 'tool')
          return listAccounts(client, args ?? {})
        },
        seats: () => {
          assertCapabilityEnabled(gate, 'omnimux_accounts_list', 'tool')
          return getSeats(client)
        },
      })
    }
    /** @type {Record<string, (args: Record<string, unknown>) => Promise<unknown>>} */
    const analyticsSeam = {}
    if (isToolEnabled(gate, 'omnimux_analytics_daily_metrics')) {
      /**
       * Daily aggregated metrics. `args` are the gateway's own query keys
       * (`fromDate`, `toDate`, `platform`, `timezone`, `account_ids`); `profileId`
       * is resolved server-side from the signed-in tenant and is not accepted.
       */
      analyticsSeam.dailyMetrics = (args) => {
        assertCapabilityEnabled(gate, 'omnimux_analytics_daily_metrics', 'tool')
        return getDailyMetrics(client, args ?? {})
      }
    }
    if (isToolEnabled(gate, 'omnimux_analytics_posts')) {
      /**
       * Post analytics list or single post detail (`post_id`, `platform`,
       * `sortBy`, `sortOrder`, `page`, `limit`).
       */
      analyticsSeam.posts = (args) => {
        assertCapabilityEnabled(gate, 'omnimux_analytics_posts', 'tool')
        return getPostAnalytics(client, args ?? {})
      }
    }
    if (Object.keys(analyticsSeam).length > 0) ctx.provide('omnimuxAnalytics', analyticsSeam)
  }

  /**
   * @param {string} name
   * @param {string} description
   * @param {Record<string, object>} fields
   * @param {(args: Record<string, unknown>) => Promise<unknown>} run
   */
  function tool(name, description, fields, run) {
    if (!isToolEnabled(gate, name)) return
    ctx.tools.register({
      name,
      description,
      parameters: deps.objectParams(fields),
      output: deps.jsonOut,
      async execute(args, exec) {
        try {
          assertCapabilityEnabled(gate, name, 'tool')
          return await run(args, exec)
        } catch (error) {
          if (error instanceof OmnimuxError) throw formatSocialSeatToolError(error)
          return deps.rethrow(error)
        }
      },
    })
  }

  tool(
    'omnimux_social_data',
    [
      'Fetch read-only OmniMux social post/profile/shop data (NOT publishing).',
      'Required pair platform+capability:',
      'tiktok/video|user|posts|search|shop_product_link|shop_product|shop_product_v1|shop_search|shop_seller_products|shop_reviews,',
      'instagram/post|user|posts|search, youtube/video|user|posts|search, x/tweet|user|posts|search.',
      'Pass url and/or id and/or query (and optional region for TikTok Shop); hub maps them to upstream top-level fields',
      '(x/tweet→tweet_id from status URL or numeric id; tiktok/video→aweme_id; instagram/post→url;',
      'youtube/video→video_id; */search→keyword|query|search_query; profiles→username|screen_name|channel_id|uniqueId;',
      'tiktok/shop_product_link→share_link; tiktok/shop_product→product_id+region via tiktok-shop-product-v3;',
      'tiktok/shop_product_v1→product_id+region via tiktok-shop-product).',
      'Returns {platform,capability,model,field,value,extras,data}.',
      'For x/tweet, data typically includes text/display_text, author{name,screen_name,image},',
      'engagement (likes/views/retweets/replies/bookmarks), and media attachments:',
      'data.media.video[].variants[].url (mp4/m3u8), data.media.video[].media_url_https (thumb),',
      'plus data.entities.media[] (type, media_url_https, expanded_url, video_info.variants).',
      'X/tweet reads public X embeds first; other capabilities and cloud fallback require OMNIMUX_API_KEY. Example: {platform:"x", capability:"tweet", url:"https://x.com/<user>/status/<tweet_id>"}.',
      'Shop example: {platform:"tiktok", capability:"shop_product", url:"https://shop.tiktok.com/sg/pdp/<id>", region:"SG"}.',
    ].join(' '),
    {
      platform: { type: 'string', required: true, enum: ['tiktok', 'instagram', 'youtube', 'x'] },
      capability: {
        type: 'string',
        required: true,
        enum: [
          'video', 'user', 'post', 'posts', 'tweet', 'search',
          'shop_product_link', 'shop_product', 'shop_product_v1',
          'shop_search', 'shop_seller_products', 'shop_reviews',
          'shop_shop_link', 'shop_reviews_v2', 'shop_categories',
          'shop_category_products', 'shop_live_products', 'shop_live_products_v2',
          'shop_creator', 'live_room_id', 'shop_search_v2', 'shop_search_suggest',
          'shop_seller_products_v2', 'creator_milestones', 'creator_search_insights',
          'creator_search_detail', 'creator_search_trend', 'creator_search_videos',
        ],
      },
      url: { type: 'string' },
      id: { type: 'string' },
      query: { type: 'string' },
      region: { type: 'string' },
      author_id: { type: 'string' },
    },
    (args, exec) => fetchSocial(args, exec),
  )

  tool(
    'omnimux_tiktok_video',
    'Fetch TikTok video public metadata and direct media download URL by video URL or aweme ID.',
    {
      url: { type: 'string', description: 'TikTok video URL' },
      aweme_id: { type: 'string', description: 'TikTok aweme/video numeric ID' },
    },
    (args, exec) => fetchSocial({
      platform: 'tiktok',
      capability: 'video',
      url: args.url,
      id: args.aweme_id,
    }, exec),
  )

  tool(
    'omnimux_tiktok_user',
    'Fetch TikTok creator public profile metadata by unique handle or secUid.',
    {
      url: { type: 'string', description: 'TikTok creator profile URL' },
      unique_id: { type: 'string', description: 'TikTok username/unique handle (@...)' },
    },
    (args, exec) => fetchSocial({
      platform: 'tiktok',
      capability: 'user',
      url: args.url,
      id: args.unique_id,
    }, exec),
  )

  tool(
    'omnimux_tiktok_posts',
    'Fetch TikTok creator recent post video list by unique handle or secUid with optional pagination cursor.',
    {
      url: { type: 'string', description: 'TikTok creator profile URL' },
      unique_id: { type: 'string', description: 'TikTok username/unique handle' },
      cursor: { type: 'string', description: 'Pagination cursor for next page' },
    },
    (args, exec) => fetchSocial({
      platform: 'tiktok',
      capability: 'posts',
      url: args.url,
      id: args.unique_id,
      query: args.cursor,
    }, exec),
  )

  tool(
    'omnimux_tiktok_search',
    'Search TikTok public videos by keyword query.',
    {
      query: { type: 'string', required: true, description: 'Search keyword query' },
    },
    (args, exec) => fetchSocial({
      platform: 'tiktok',
      capability: 'search',
      query: args.query,
    }, exec),
  )

  tool(
    'omnimux_tiktok_shop_search',
    'Search TikTok Shop products by keyword and region.',
    {
      query: { type: 'string', required: true, description: 'Product search keyword' },
      region: { type: 'string', description: 'Country/region code (e.g. US, SG, GB, ID, MY, TH, VN, PH). Defaults to SG' },
    },
    (args, exec) => fetchSocial({
      platform: 'tiktok',
      capability: 'shop_search_v2',
      query: args.query,
      region: args.region,
    }, exec),
  )

  tool(
    'omnimux_tiktok_shop_product',
    'Fetch TikTok Shop product details and pricing by product ID or product share link.',
    {
      url: { type: 'string', description: 'TikTok Shop product link or share URL' },
      product_id: { type: 'string', description: 'TikTok Shop product numeric ID' },
      region: { type: 'string', description: 'Country/region code (e.g. US, SG). Auto-detected if URL has region' },
    },
    (args, exec) => fetchSocial({
      platform: 'tiktok',
      capability: 'shop_product',
      url: args.url,
      id: args.product_id,
      region: args.region,
    }, exec),
  )

  tool(
    'omnimux_instagram_post',
    'Fetch Instagram post or reel details by post URL or media ID.',
    {
      url: { type: 'string', description: 'Instagram post/reel URL (https://www.instagram.com/p/... or /reel/...)' },
      media_id: { type: 'string', description: 'Instagram media ID' },
    },
    (args, exec) => fetchSocial({
      platform: 'instagram',
      capability: 'post',
      url: args.url,
      id: args.media_id,
    }, exec),
  )

  tool(
    'omnimux_instagram_user',
    'Fetch Instagram user public profile metadata by username or profile URL.',
    {
      url: { type: 'string', description: 'Instagram profile URL' },
      username: { type: 'string', description: 'Instagram username' },
    },
    (args, exec) => fetchSocial({
      platform: 'instagram',
      capability: 'user',
      url: args.url,
      id: args.username,
    }, exec),
  )

  tool(
    'omnimux_instagram_posts',
    'Fetch Instagram user recent posts list by username with optional pagination token.',
    {
      url: { type: 'string', description: 'Instagram profile URL' },
      username: { type: 'string', description: 'Instagram username' },
    },
    (args, exec) => fetchSocial({
      platform: 'instagram',
      capability: 'posts',
      url: args.url,
      id: args.username,
    }, exec),
  )

  tool(
    'omnimux_instagram_search',
    'Search Instagram public accounts, hashtags, and places by keyword query.',
    {
      query: { type: 'string', required: true, description: 'Search keyword query' },
    },
    (args, exec) => fetchSocial({
      platform: 'instagram',
      capability: 'search',
      query: args.query,
    }, exec),
  )

  tool(
    'omnimux_x_tweet',
    'Fetch X (Twitter) tweet details, engagement stats, and media attachments by tweet URL or tweet ID.',
    {
      url: { type: 'string', description: 'X / Twitter tweet URL (https://x.com/.../status/...)' },
      tweet_id: { type: 'string', description: 'Numeric tweet ID' },
    },
    (args, exec) => fetchSocial({
      platform: 'x',
      capability: 'tweet',
      url: args.url,
      id: args.tweet_id,
    }, exec),
  )

  tool(
    'omnimux_x_user',
    'Fetch X (Twitter) user profile and follower statistics by username (@screen_name) or profile URL.',
    {
      url: { type: 'string', description: 'X / Twitter profile URL' },
      screen_name: { type: 'string', description: 'X / Twitter username without @' },
    },
    (args, exec) => fetchSocial({
      platform: 'x',
      capability: 'user',
      url: args.url,
      id: args.screen_name,
    }, exec),
  )

  tool(
    'omnimux_x_posts',
    'Fetch X (Twitter) user recent tweets/posts timeline by username or user ID.',
    {
      url: { type: 'string', description: 'X / Twitter profile URL' },
      screen_name: { type: 'string', description: 'X / Twitter username' },
      cursor: { type: 'string', description: 'Pagination cursor for next page' },
    },
    (args, exec) => fetchSocial({
      platform: 'x',
      capability: 'posts',
      url: args.url,
      id: args.screen_name,
      query: args.cursor,
    }, exec),
  )

  tool(
    'omnimux_x_search',
    'Search X (Twitter) timeline by keyword query.',
    {
      query: { type: 'string', required: true, description: 'Search keyword query' },
    },
    (args, exec) => fetchSocial({
      platform: 'x',
      capability: 'search',
      query: args.query,
    }, exec),
  )

  tool(
    'omnimux_youtube_video',
    'Fetch YouTube video details (title, description, duration, author/channel, thumbnails, metrics, and media stream variants if available) by URL or video ID.',
    {
      url: { type: 'string', description: 'YouTube video URL (watch, youtu.be, or shorts link)' },
      video_id: { type: 'string', description: 'YouTube video ID' },
    },
    (args, exec) => fetchSocial({
      platform: 'youtube',
      capability: 'video',
      url: args.url,
      id: args.video_id,
    }, exec),
  )

  tool(
    'omnimux_youtube_channel',
    'Fetch YouTube channel profile and statistics by channel ID, custom URL, or handle URL.',
    {
      url: { type: 'string', description: 'YouTube channel URL (e.g. https://www.youtube.com/@handle or /channel/UC...)' },
      channel_id: { type: 'string', description: 'YouTube channel ID (UC...) or handle (@...)' },
    },
    (args, exec) => fetchSocial({
      platform: 'youtube',
      capability: 'user',
      url: args.url,
      id: args.channel_id,
    }, exec),
  )

  tool(
    'omnimux_youtube_posts',
    'Fetch public videos/posts list from a YouTube channel by channel ID or channel URL with optional pagination token.',
    {
      url: { type: 'string', description: 'YouTube channel URL' },
      channel_id: { type: 'string', description: 'YouTube channel ID or handle' },
      continuation_token: { type: 'string', description: 'Pagination token for next page of videos' },
    },
    (args, exec) => fetchSocial({
      platform: 'youtube',
      capability: 'posts',
      url: args.url,
      id: args.channel_id,
      query: args.continuation_token,
    }, exec),
  )

  tool(
    'omnimux_youtube_search',
    'Search public YouTube videos by keyword query.',
    {
      query: { type: 'string', required: true, description: 'Search keyword query' },
    },
    (args, exec) => fetchSocial({
      platform: 'youtube',
      capability: 'search',
      query: args.query,
    }, exec),
  )

  tool(
    'omnimux_accounts_list',
    'List connected social accounts. Requires OmniMux sign-in. Does not store a local matrix.',
    { provider: { type: 'string', enum: ['tiktok_direct', 'zernio'], required: true } },
    (args) => listAccounts(client, args),
  )
  tool(
    'omnimux_accounts_connect',
    'Start connecting a social account. Returns auth_url. Requires OmniMux sign-in.',
    {
      provider: { type: 'string', enum: ['tiktok_direct', 'zernio'], required: true },
      platform: { type: 'string', required: true },
      redirect_url: { type: 'string' },
    },
    (args) => connectAccount(client, args),
  )
  tool(
    'omnimux_accounts_disconnect',
    'Disconnect a social account by id. Requires OmniMux sign-in and confirm: true.',
    {
      id: { type: 'string', required: true },
      provider: { type: 'string', enum: ['tiktok_direct', 'zernio'], required: true },
      confirm: { type: 'boolean', required: true, description: 'Must be true to confirm disconnecting the social account' },
    },
    (args) => {
      // Validate provider before confirm so callers missing provider receive invalid-provider first.
      requireSocialProvider(args?.provider)
      if (args?.confirm !== true) {
        throw new OmnimuxError(
          'confirmation-required',
          'omnimux_accounts_disconnect is destructive; confirm must be explicitly true',
          { status: 400 },
        )
      }
      return disconnectAccount(client, args)
    },
  )
  tool(
    'omnimux_publish_presign',
    'Presign media for a social post. Requires OmniMux sign-in.',
    {
      filename: { type: 'string', required: true },
      content_type: { type: 'string' },
    },
    (args) => presignMedia(client, args),
  )
  tool(
    'omnimux_accounts_creator_info',
    'Read the TikTok account publishing capability (privacy level options, disabled interactions). Requires OmniMux sign-in.',
    { id: { type: 'string', required: true }, provider: { type: 'string', enum: ['tiktok_direct', 'zernio'], required: true } },
    (args) => creatorInfo(client, args),
  )
  tool(
    'omnimux_publish_create',
    'Create a social post via OmniMux. Requires OmniMux sign-in. Not a scheduling calendar.',
    {
      provider: { type: 'string', enum: ['tiktok_direct', 'zernio'], required: true },
      account_ids: { type: 'array', required: true, items: { type: 'string' } },
      content: { type: 'string' },
      media_items: { type: 'array' },
      tiktok_options: { type: 'object', additionalProperties: true },
      title: { type: 'string' },
      description: { type: 'string' },
      photo_cover_index: { type: 'integer' },
      is_aigc: { type: 'boolean' },
    },
    (args) => createPost(client, args, deps.accountMetaStore),
  )
  tool(
    'omnimux_publish_get',
    'Get a social post by id. Requires OmniMux sign-in.',
    { id: { type: 'string', required: true }, provider: { type: 'string', enum: ['tiktok_direct', 'zernio'], required: true } },
    (args) => getPost(client, args),
  )
  tool(
    'omnimux_inspiration_list',
    'List inspiration items. Requires OmniMux sign-in. Filters: type, tag, tags, q, is_favorite, sort, page, page_size.',
    {
      type: { type: 'string' },
      tag: { type: 'string' },
      tags: { type: 'string' },
      q: { type: 'string' },
      is_favorite: { type: 'boolean' },
      sort: { type: 'string', enum: ['hot', 'new', 'fav'] },
      page: { type: 'number' },
      page_size: { type: 'number' },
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
    if (!deps.identity || typeof deps.identity.require !== 'function') return
    const profile = await deps.identity.require()
    const isAdmin = Boolean(profile?.is_admin || (typeof profile?.role === 'number' && profile.role >= 10))
    if (!isAdmin) {
      throw new OmnimuxError(
        'admin-required',
        '云端公共灵感库仅限官方管理员录入与管理。收录素材请使用本地灵感库工具 (inspiration_create)。'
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
      tags: { type: 'array' },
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
      tags: { type: 'array' },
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
