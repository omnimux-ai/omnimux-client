import { normalizePlatformId } from 'dsh-ui-kit/social-platforms'
import { pickAccountSeat } from 'dsh-ui-kit/social-seat'
import { createAccountMetaStore, mergeMeta } from './account-meta.js'

export const name = 'omnimux-accounts'
export const inject = ['tools']

export const ACCOUNTS_TOOL_NAMES = [
  'accounts_list',
  'accounts_update_group',
]

const SUPPORTED_PROVIDERS = /** @type {const} */ (['tiktok_direct', 'zernio'])

function objectParams(fields) {
  const properties = {}
  const required = []
  for (const [key, spec] of Object.entries(fields)) {
    const { required: isRequired, ...rest } = spec
    properties[key] = rest
    if (isRequired) required.push(key)
  }
  return {
    type: 'object',
    properties,
    ...(required.length > 0 ? { required } : {}),
    additionalProperties: false,
  }
}

const jsonOut = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
}

/**
 * Whitelist-copy account publishing capabilities, same four keys as the hub
 * (`upload_draft`, `publish_direct`, `max_media_items`, `max_images`).
 * @param {unknown} raw
 * @returns {{ upload_draft?: boolean, publish_direct?: boolean, max_media_items?: number, max_images?: number } | undefined}
 */
function pickCapabilities(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const src = /** @type {Record<string, unknown>} */ (raw)
  /** @type {{ upload_draft?: boolean, publish_direct?: boolean, max_media_items?: number, max_images?: number }} */
  const out = {}
  if (typeof src.upload_draft === 'boolean') out.upload_draft = src.upload_draft
  if (typeof src.publish_direct === 'boolean') out.publish_direct = src.publish_direct
  if (typeof src.max_media_items === 'number' && Number.isInteger(src.max_media_items) && src.max_media_items > 0) {
    out.max_media_items = src.max_media_items
  }
  if (typeof src.max_images === 'number' && Number.isInteger(src.max_images) && src.max_images > 0) {
    out.max_images = src.max_images
  }
  return Object.keys(out).length > 0 ? out : undefined
}

/**
 * @param {{
 *   tools: { register: (tool: object) => unknown },
 *   get?: (name: string) => unknown,
 *   effect?: (factory: () => () => void, label?: string) => void,
 * }} ctx
 */
export function apply(ctx) {
  const homeDir = process.env.DSH_HOME || process.env.HOME || '.'
  const metaStore = createAccountMetaStore({ home: homeDir })

  /**
   * Connected-account rows come from the Hub's `omnimuxAccounts` seam across
   * all supported official providers (`tiktok_direct` and `zernio`).
   * Partial provider failures surface in `provider_errors` without dropping
   * healthy rows or fabricating placeholder data.
   * @param {string} [providerFilter]
   * @returns {Promise<{ accounts: Array<Record<string, unknown>>, provider_errors: Array<{ provider: string, error: string }> }>}
   */
  async function listAccountsByProviders(providerFilter = 'all') {
    const seam = typeof ctx.get === 'function' ? ctx.get('omnimuxAccounts') : undefined
    if (!seam || typeof seam.list !== 'function') {
      throw new Error('needs-hub: install the OmniMux execution hub')
    }
    const normalizedFilter = typeof providerFilter === 'string' && providerFilter.trim()
      ? providerFilter.trim()
      : 'all'
    /** @type {readonly string[]} */
    let targets
    if (normalizedFilter === 'all') {
      targets = SUPPORTED_PROVIDERS
    } else if (SUPPORTED_PROVIDERS.includes(/** @type {any} */ (normalizedFilter))) {
      targets = [normalizedFilter]
    } else {
      throw new Error(`invalid-provider: unsupported provider "${normalizedFilter}"`)
    }

    const settled = await Promise.allSettled(
      targets.map((provider) => seam.list({ provider })),
    )
    /** @type {Array<Record<string, unknown>>} */
    const accounts = []
    /** @type {Array<{ provider: string, error: string }>} */
    const provider_errors = []

    settled.forEach((outcome, index) => {
      const provider = targets[index]
      if (outcome.status === 'rejected') {
        provider_errors.push({
          provider,
          error: outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason || 'account list failed'),
        })
        return
      }
      const res = outcome.value
      if (res?.success === false) {
        provider_errors.push({
          provider,
          error: res.error?.message || res.message || 'account list failed',
        })
        return
      }
      const rows = Array.isArray(res?.accounts) ? res.accounts : res?.data?.accounts
      if (!Array.isArray(rows)) {
        provider_errors.push({
          provider,
          error: 'invalid account list response',
        })
        return
      }
      for (const acc of rows) {
        if (acc?.provider === provider) {
          accounts.push(acc)
        }
      }
    })

    if (provider_errors.length === targets.length) {
      throw new Error(provider_errors[0]?.error || 'account list failed')
    }
    return { accounts, provider_errors }
  }

  ctx.tools.register({
    name: 'accounts_list',
    description: 'List connected social accounts across official providers (tiktok_direct, zernio) with local group, lane, seat, and agent_usable settings.',
    parameters: objectParams({
      platform: { type: 'string', description: 'tiktok | instagram | youtube | x | facebook' },
      provider: { type: 'string', enum: ['all', 'tiktok_direct', 'zernio'], description: 'Filter by upstream channel provider (default all)' },
      group: { type: 'string', description: 'Filter by account group name' },
      agent_usable_only: { type: 'boolean', description: 'Only return accounts enabled for Agent use' },
    }),
    output: jsonOut,
    async execute(args = {}) {
      const { accounts: rawAccounts, provider_errors } = await listAccountsByProviders(args.provider)
      const meta = metaStore.read()
      let accounts = rawAccounts.map((acc) => {
        const id = String(acc.id || '')
        const overlaid = meta[id] ? mergeMeta(acc, meta[id]) : { ...acc }
        const capabilities = pickCapabilities(acc.capabilities)
        const seat = pickAccountSeat(acc.seat)
        const canonicalPlatform = normalizePlatformId(overlaid.platform) || overlaid.platform
        return {
          id,
          platform: canonicalPlatform,
          provider: overlaid.provider,
          lane: 'api',
          account_name: overlaid.account_name || overlaid.display_name || overlaid.name || id,
          avatar_url: overlaid.avatar_url,
          group: overlaid.group || null,
          agent_usable: overlaid.agent_usable !== false,
          status: overlaid.status || 'active',
          ...(capabilities ? { capabilities } : {}),
          ...(seat ? { seat } : {}),
        }
      })

      if (args.platform) {
        const p = normalizePlatformId(args.platform) || String(args.platform).trim().toLowerCase()
        accounts = accounts.filter((a) => String(a.platform || '').toLowerCase() === p)
      }
      if (args.group !== undefined && args.group !== '') {
        const g = String(args.group).trim()
        accounts = accounts.filter((a) => a.group === g)
      }
      if (args.agent_usable_only) {
        accounts = accounts.filter((a) => a.agent_usable === true)
      }

      return {
        count: accounts.length,
        accounts,
        ...(provider_errors.length > 0 ? { provider_errors } : {}),
      }
    },
  })

  ctx.tools.register({
    name: 'accounts_update_group',
    description: 'Update the business group name for a supported social account (tiktok_direct or zernio).',
    parameters: objectParams({
      id: { type: 'string', required: true, description: 'Social account unique ID' },
      group: { type: 'string', description: 'New business group name (empty string to unassign)' },
      provider: { type: 'string', enum: ['tiktok_direct', 'zernio'], description: 'Optional provider scope for disambiguating account ID' },
    }),
    output: jsonOut,
    async execute(args) {
      if (Object.hasOwn(args, 'agent_usable')) throw new Error('account-permission-owner-only: change permissions in account settings')
      const id = String(args.id)
      const { accounts: rows } = await listAccountsByProviders(args.provider || 'all')
      if (!rows.some((acc) => String(acc.id) === id)) {
        throw new Error('account-provider-mismatch: account does not belong to supported providers')
      }
      const patch = {}
      if (args.group !== undefined) patch.group = args.group === '' ? null : String(args.group)
      const updated = metaStore.patch(id, patch)
      return { ok: true, id, meta: updated }
    },
  })
}
