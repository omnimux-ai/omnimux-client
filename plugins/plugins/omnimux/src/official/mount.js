import { assertCapabilityEnabled, isToolEnabled } from '../gate/guard.js'
import { OmnimuxError } from '../errors/omnimux-error.js'
import { connectAccount, disconnectAccount, listAccounts } from './accounts.js'
import { createHubOfficialClient } from './client.js'
import { formatSocialSeatToolError, requireSocialProvider } from './provider.js'
import { createPost, creatorInfo, getPost, presignMedia } from './publish.js'
import { fetchSocialData } from './social-data.js'
import { provideOfficialSeams } from './social-seams.js'
import { registerSocialReadTools } from './social-tools.js'
import { registerInspirationAndAnalyticsTools } from './inspiration-analytics-tools.js'
import { registerSocialConnectActionCard } from './social-connect-action-card.js'
import { sanitizeLosslessJson } from '../../lib/host-kit.js'

/**
 * Mount the official Hub Cordis seams and 42 gateway agent tools (social read,
 * accounts, publish, inspiration, and analytics).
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
  const client = deps.client ?? createHubOfficialClient({
    env,
    fetcher: deps.fetcher,
    siteBaseUrl: deps.siteBaseUrl,
    resolveApiKey: deps.resolveApiKey,
    credentials: deps.credentials,
    identity: deps.identity,
    store: deps.store,
  })

  const fetchSocial = async (args, exec) => sanitizeLosslessJson(await fetchSocialData(client, args, {
    fetcher: deps.fetcher,
    signal: exec?.signal,
    // Preserve the existing import switch for users who disabled public reads.
    allowPublicTweet: !['off', '0', 'false', 'no'].includes(String(env.OMNIMUX_INSPIRATION_SOCIAL_FALLBACK || '').trim().toLowerCase()),
  }), { nullishFallback: {} })

  const guardedSocialFetch = async (toolName, args, exec) => {
    assertCapabilityEnabled(gate, toolName, 'tool')
    return await fetchSocial(args, exec)
  }

  provideOfficialSeams(ctx, { client, gate, deps, env, guardedSocialFetch })

  /**
   * @param {string} name
   * @param {string} description
   * @param {Record<string, object>} fields
   * @param {(args: Record<string, unknown>, exec?: any) => Promise<unknown>} run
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
          const safeArgs = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
          return await run(safeArgs, exec)
        } catch (error) {
          if (error instanceof OmnimuxError) throw formatSocialSeatToolError(error)
          return deps.rethrow(error)
        }
      },
    })
  }

  registerSocialReadTools(tool, fetchSocial)

  // Keep accounts and publish tool literals in this entry module so
  // `plugins/scripts/generate-hub-interfaces-html.mjs` extracts them directly.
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
    'Create a social post via OmniMux. Requires OmniMux sign-in. Pass dry_run=true to validate provider, accounts, permissions, and payload without publishing.',
    {
      provider: { type: 'string', enum: ['tiktok_direct', 'zernio'], required: true },
      account_ids: { type: 'array', required: true, items: { type: 'string' } },
      content: { type: 'string' },
      media_items: {
        type: 'array',
        items: { type: 'object', additionalProperties: true },
        description: 'Uploaded media items from omnimux_publish_presign.',
      },
      tiktok_options: { type: 'object', additionalProperties: true },
      title: { type: 'string' },
      description: { type: 'string' },
      photo_cover_index: { type: 'integer' },
      is_aigc: { type: 'boolean' },
      dry_run: { type: 'boolean', description: 'Validate provider, accounts, permissions, and payload without publishing.' },
    },
    (args) => createPost(client, args, deps.accountMetaStore),
  )
  tool(
    'omnimux_publish_get',
    'Get a social post by id. Requires OmniMux sign-in.',
    { id: { type: 'string', required: true }, provider: { type: 'string', enum: ['tiktok_direct', 'zernio'], required: true } },
    (args) => getPost(client, args),
  )

  registerInspirationAndAnalyticsTools(tool, { client, identity: deps.identity })
  registerSocialConnectActionCard(ctx, { client, gate, accountMetaStore: deps.accountMetaStore })
}
