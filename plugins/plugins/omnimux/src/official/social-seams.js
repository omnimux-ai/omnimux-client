import { assertCapabilityEnabled, isToolEnabled } from '../gate/guard.js'
import { resolveExplicitOfficialApiKey } from '../auth/api-key.js'
import { OmnimuxError } from '../errors/omnimux-error.js'
import { mergeMeta } from './account-meta.js'
import { connectAccount, disconnectAccount, getSeats, listAccounts } from './accounts.js'
import { getDailyMetrics, getPostAnalytics } from './analytics.js'
import { createInspirationCatalogApi } from './inspiration.js'
import { createInspirationShareApi } from './inspiration-share.js'
import { createInfluencerApi } from './influencer.js'
import { computeStatus, pickConnectView } from './public-account.js'
import { createPost, creatorInfo, getPost, presignMedia, putPresignedMedia } from './publish.js'

/**
 * Normalize a string or parameter-bag lookup into `{ url, id, ...extras }`
 * for the Cordis social platform seams.
 * @param {string | Record<string, any> | undefined} args
 * @param {string[]} idKeys
 * @param {{ allowDotAsUrl?: boolean, extras?: (obj: Record<string, any> | undefined) => Record<string, unknown> }} [options]
 * @returns {Record<string, unknown>}
 */
export function resolveSocialTarget(args, idKeys, { allowDotAsUrl = false, extras } = {}) {
  if (typeof args === 'string') {
    return (args.includes('://') || (allowDotAsUrl && args.includes('.')))
      ? { url: args }
      : { id: args }
  }
  let id
  for (const key of idKeys) {
    if (args?.[key]) {
      id = args[key]
      break
    }
  }
  return {
    url: args?.url,
    id,
    ...(extras ? extras(args) : {}),
  }
}

/**
 * Expose all gate-checked official Hub Cordis seams (`inspirationShare`,
 * `inspirationCatalog`, `socialData`, `youtube`, `tiktok`, `instagram`, `x`,
 * `omnimuxAccounts`, `omnimuxAnalytics`) when the host supports `ctx.provide`.
 * @param {{ provide?: (name: string, api: any) => void }} ctx
 * @param {{
 *   client: any,
 *   gate: any,
 *   deps: Record<string, any>,
 *   env: Record<string, string | undefined>,
 *   guardedSocialFetch: (toolName: string, args: Record<string, unknown>, exec?: any) => Promise<unknown>,
 * }} options
 */
export function provideOfficialSeams(ctx, { client, gate, deps, env, guardedSocialFetch }) {
  if (typeof ctx.provide !== 'function') return

  // Publish a local inspiration (upload assets -> publish) on behalf of a
  // vertical. The vertical owns the local library and hands over file paths plus
  // metadata; the gateway key, the upload route and the publish payload stay in
  // the hub. Absent when the official surface is unmounted, which the consumer
  // reports instead of silently skipping the share.
  ctx.provide('inspirationShare', createInspirationShareApi({
    client,
    siteBaseUrl: deps.siteBaseUrl,
    resolveApiKey: deps.resolveApiKey ?? (() => resolveExplicitOfficialApiKey({ env, credentials: deps.credentials })),
  }))
  ctx.provide('inspirationCatalog', createInspirationCatalogApi({ client }))
  ctx.provide('omnimuxInfluencer', createInfluencerApi({
    client,
    siteBaseUrl: deps.siteBaseUrl,
    fetcher: deps.fetcher,
  }))
  ctx.provide('socialData', {
    // Same capability assertion the tool wrapper runs, so a consumer of the
    // seam cannot reach the upstream while `omnimux_social_data` is disabled.
    fetch: (args, exec) => guardedSocialFetch('omnimux_social_data', args, exec),
    fetchVideo: (args, exec) => guardedSocialFetch(
      'omnimux_social_data',
      { ...args, capability: args?.capability || 'video' },
      exec,
    ),
  })
  ctx.provide('youtube', {
    getVideo: (args, exec) => guardedSocialFetch(
      'omnimux_youtube_video',
      { platform: 'youtube', capability: 'video', ...resolveSocialTarget(args, ['video_id', 'id'], { allowDotAsUrl: true }) },
      exec,
    ),
    getChannel: (args, exec) => guardedSocialFetch(
      'omnimux_youtube_channel',
      { platform: 'youtube', capability: 'user', ...resolveSocialTarget(args, ['channel_id', 'id']) },
      exec,
    ),
    getPosts: (args, exec) => guardedSocialFetch(
      'omnimux_youtube_posts',
      {
        platform: 'youtube',
        capability: 'posts',
        ...resolveSocialTarget(args, ['channel_id', 'id'], { extras: (obj) => ({ continuation_token: obj?.continuation_token }) }),
      },
      exec,
    ),
    search: (args, exec) => {
      const query = typeof args === 'string' ? args : args?.query
      return guardedSocialFetch('omnimux_youtube_search', { platform: 'youtube', capability: 'search', query }, exec)
    },
  })
  ctx.provide('tiktok', {
    getVideo: (args, exec) => guardedSocialFetch(
      'omnimux_tiktok_video',
      { platform: 'tiktok', capability: 'video', ...resolveSocialTarget(args, ['aweme_id', 'id']) },
      exec,
    ),
    getUser: (args, exec) => guardedSocialFetch(
      'omnimux_tiktok_user',
      { platform: 'tiktok', capability: 'user', ...resolveSocialTarget(args, ['unique_id', 'uniqueId', 'id']) },
      exec,
    ),
    getPosts: (args, exec) => guardedSocialFetch(
      'omnimux_tiktok_posts',
      {
        platform: 'tiktok',
        capability: 'posts',
        ...resolveSocialTarget(args, ['unique_id', 'uniqueId', 'id'], { extras: (obj) => ({ cursor: obj?.cursor }) }),
      },
      exec,
    ),
    search: (args, exec) => {
      const query = typeof args === 'string' ? args : args?.query || args?.keyword
      return guardedSocialFetch('omnimux_tiktok_search', { platform: 'tiktok', capability: 'search', query }, exec)
    },
    searchShop: (args, exec) => {
      const query = typeof args === 'string' ? args : args?.query || args?.search_word || args?.keyword
      const region = typeof args === 'object' ? args?.region : undefined
      return guardedSocialFetch('omnimux_tiktok_shop_search', { platform: 'tiktok', capability: 'shop_search_v2', query, region }, exec)
    },
    getProduct: (args, exec) => guardedSocialFetch(
      'omnimux_tiktok_shop_product',
      {
        platform: 'tiktok',
        capability: 'shop_product',
        ...resolveSocialTarget(args, ['product_id', 'id'], { extras: (obj) => ({ region: obj?.region }) }),
      },
      exec,
    ),
  })
  ctx.provide('instagram', {
    getPost: (args, exec) => guardedSocialFetch(
      'omnimux_instagram_post',
      { platform: 'instagram', capability: 'post', ...resolveSocialTarget(args, ['media_id', 'id']) },
      exec,
    ),
    getUser: (args, exec) => guardedSocialFetch(
      'omnimux_instagram_user',
      { platform: 'instagram', capability: 'user', ...resolveSocialTarget(args, ['username', 'id']) },
      exec,
    ),
    getPosts: (args, exec) => guardedSocialFetch(
      'omnimux_instagram_posts',
      { platform: 'instagram', capability: 'posts', ...resolveSocialTarget(args, ['username', 'id']) },
      exec,
    ),
    search: (args, exec) => {
      const query = typeof args === 'string' ? args : args?.query
      return guardedSocialFetch('omnimux_instagram_search', { platform: 'instagram', capability: 'search', query }, exec)
    },
  })
  ctx.provide('x', {
    getTweet: (args, exec) => guardedSocialFetch(
      'omnimux_x_tweet',
      { platform: 'x', capability: 'tweet', ...resolveSocialTarget(args, ['tweet_id', 'id']) },
      exec,
    ),
    getUser: (args, exec) => guardedSocialFetch(
      'omnimux_x_user',
      { platform: 'x', capability: 'user', ...resolveSocialTarget(args, ['screen_name', 'username', 'id']) },
      exec,
    ),
    getPosts: (args, exec) => guardedSocialFetch(
      'omnimux_x_posts',
      {
        platform: 'x',
        capability: 'posts',
        ...resolveSocialTarget(args, ['screen_name', 'username', 'id'], { extras: (obj) => ({ cursor: obj?.cursor }) }),
      },
      exec,
    ),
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
    ctx.provide('omnimuxOfficialSocial', {
      /** @param {{ provider?: unknown }} args */
      listAccounts: async (args) => {
        assertCapabilityEnabled(gate, 'omnimux_accounts_list', 'tool')
        const res = await listAccounts(client, args ?? {})
        if (typeof deps.accountMetaStore?.readForAuthorization !== 'function') {
          throw new OmnimuxError('account-policy-unavailable', 'account permissions are unavailable', { status: 503 })
        }
        const meta = deps.accountMetaStore.readForAuthorization()
        const now = Date.now()
        return {
          accounts: res.accounts.map((row) => {
            const id = row?.id != null ? String(row.id) : ''
            const merged = id && Object.hasOwn(meta, id) ? mergeMeta(row, meta[id]) : { ...row }
            merged.status = computeStatus(merged, now)
            return merged
          }),
        }
      },
      /** @param {{ provider?: unknown, platform?: string, redirect_url?: string }} args */
      connectAccount: async (args) => {
        assertCapabilityEnabled(gate, 'omnimux_accounts_connect', 'tool')
        const raw = await connectAccount(client, args ?? {})
        return pickConnectView(raw)
      },
      /** @param {{ id?: string, provider?: unknown }} args */
      disconnectAccount: (args) => {
        assertCapabilityEnabled(gate, 'omnimux_accounts_disconnect', 'tool')
        return disconnectAccount(client, args ?? {})
      },
      /** @param {{ id?: string, provider?: unknown }} args */
      creatorInfo: (args) => {
        assertCapabilityEnabled(gate, 'omnimux_accounts_creator_info', 'tool')
        return creatorInfo(client, args ?? {})
      },
      /** @param {{ filename?: string, content_type?: string, size_bytes?: number }} args */
      presignMedia: (args) => {
        assertCapabilityEnabled(gate, 'omnimux_publish_presign', 'tool')
        return presignMedia(client, args ?? {})
      },
      /** @param {{ uploadUrl: string, bytes: Uint8Array | Buffer | ArrayBuffer, contentType?: string, headers?: Record<string, string>, uploadMethod?: string, signal?: AbortSignal }} args */
      putPresignedMedia: (args) => {
        assertCapabilityEnabled(gate, 'omnimux_publish_presign', 'tool')
        return putPresignedMedia({ ...(args ?? {}), allowLoopbackHttp: false, fetcher: deps.fetcher })
      },
      /** @param {Record<string, unknown>} args @param {{ caller?: string }} [opts] */
      createPost: (args, opts) => {
        assertCapabilityEnabled(gate, 'omnimux_publish_create', 'tool')
        return createPost(client, args ?? {}, deps.accountMetaStore, {
          skipAgentPermissionCheck: opts?.caller === 'ui',
        })
      },
      /** @param {{ id?: string, provider?: unknown }} args */
      getPost: (args) => {
        assertCapabilityEnabled(gate, 'omnimux_publish_get', 'tool')
        return getPost(client, args ?? {})
      },
      getSeats: () => {
        assertCapabilityEnabled(gate, 'omnimux_accounts_list', 'tool')
        return getSeats(client)
      },
      /** @param {string} accountId @param {Record<string, unknown>} patch @param {{ caller?: string }} [opts] */
      setAccountMeta: (accountId, patch, opts) => {
        assertCapabilityEnabled(gate, 'omnimux_accounts_list', 'tool')
        if (opts?.caller !== 'ui') {
          throw new OmnimuxError('account-permission-owner-only', 'Only direct UI owner actions may update account metadata', { status: 403 })
        }
        if (typeof deps.accountMetaStore?.update !== 'function') {
          throw new OmnimuxError('account-policy-unavailable', 'account metadata store is unavailable', { status: 503 })
        }
        return deps.accountMetaStore.update(String(accountId ?? ''), patch ?? {})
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
