import { assertCapabilityEnabled, isToolEnabled } from '../gate/guard.js'
import { connectAccount, listAccounts } from './accounts.js'
import { localAvatarUrl, pickAccountsView, pickConnectView } from './public-account.js'

export const SOCIAL_CONNECT_ACTION = 'omnimux_social_connect_plan'
export const SOCIAL_CONNECT_SKILL_NAME = 'omnimux-social-connect-card'
const BUNDLED_SKILL_RANK = 600
const ALLOWED_PROVIDERS = new Set(['tiktok_direct', 'zernio'])
const SELECTABLE_STATUSES = new Set(['active', 'expiring'])
const MAX_PLATFORMS = 10
const MAX_ACCOUNTS_SNAPSHOT = 50

const SKILL_DESCRIPTION = 'Offer an interactive checklist action card (omnimux_social_connect_plan) to verify, connect, and select social publishing accounts before creating posts.'
const SKILL_CONTENT = `Before creating social posts when account availability or selection needs user confirmation, output one \`\`\`action-card\`\`\` fenced JSON block.

Required shape:
\`\`\`json
{
  "action": "omnimux_social_connect_plan",
  "title": "社媒发布账号确认",
  "brief": "勾选已连接账号，或先完成未连接平台的浏览器授权",
  "details": {
    "provider": "zernio",
    "platforms": ["tiktok", "instagram"],
    "purpose": "发布新品推广短视频"
  }
}
\`\`\`

Rules:
- For \`provider: "tiktok_direct"\`, \`platforms\` may only include \`"tiktok"\`.
- Never claim an account is ready without checking live status via the card or \`omnimux_accounts_list\`.
- Respect the action card status notice returned on the next turn; do not re-offer a dismissed card.`

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function own(record, key) {
  return Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined
}

function fail(message) {
  return { success: false, error: new Error(message) }
}

function isSafeAvatarUrl(value, id) {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return false
  if (/^https:\/\//i.test(trimmed)) {
    if (trimmed.length > 2048 || /\s/.test(trimmed)) return false
    try {
      const parsed = new URL(trimmed)
      return parsed.protocol === 'https:'
    } catch {
      return false
    }
  }
  const expected = localAvatarUrl(id)
  return expected !== '' && trimmed === expected
}

function sanitizeAccountSnapshot(row) {
  if (!isPlainObject(row)) return null
  const id = typeof row.id === 'string' ? row.id.trim() : (typeof row.id === 'number' ? String(row.id) : '')
  const platform = typeof row.platform === 'string' ? row.platform.trim().toLowerCase() : ''
  if (!id || !platform) return null
  const status = typeof row.status === 'string' ? row.status.trim().toLowerCase() : 'active'
  const out = { id, platform, status }
  for (const key of ['provider', 'display_name', 'username', 'name', 'group']) {
    if (typeof row[key] === 'string' && row[key].trim()) {
      out[key] = row[key].trim().slice(0, 120)
    }
  }
  if (isSafeAvatarUrl(row.avatar_url, id)) {
    out.avatar_url = row.avatar_url.trim()
  }
  return out
}

/**
 * Strictly validate an `omnimux_social_connect_plan` proposal's `details`.
 * @param {unknown} raw
 */
export function validateSocialConnectDetails(raw) {
  if (!isPlainObject(raw)) return fail('details must be a plain object')
  const provider = typeof raw.provider === 'string' ? raw.provider.trim() : ''
  if (!ALLOWED_PROVIDERS.has(provider)) {
    return fail('details.provider must be "tiktok_direct" or "zernio"')
  }
  if (!Array.isArray(raw.platforms) || raw.platforms.length === 0 || raw.platforms.length > MAX_PLATFORMS) {
    return fail(`details.platforms must be an array of 1..${MAX_PLATFORMS} platform names`)
  }
  const platforms = []
  const seen = new Set()
  for (let i = 0; i < raw.platforms.length; i += 1) {
    const plat = typeof raw.platforms[i] === 'string' ? raw.platforms[i].trim().toLowerCase() : ''
    if (!plat || plat.length > 40 || !/^[a-z0-9_-]+$/.test(plat)) {
      return fail(`details.platforms[${i}] must be a valid lowercase platform slug`)
    }
    if (provider === 'tiktok_direct' && plat !== 'tiktok') {
      return fail('tiktok_direct only supports "tiktok"')
    }
    if (!seen.has(plat)) {
      seen.add(plat)
      platforms.push(plat)
    }
  }

  let purpose
  if (raw.purpose !== undefined) {
    if (typeof raw.purpose !== 'string') return fail('details.purpose must be a string')
    const trimmed = raw.purpose.trim().slice(0, 200)
    if (trimmed) purpose = trimmed
  }

  let accounts
  if (raw.accounts !== undefined) {
    if (!Array.isArray(raw.accounts) || raw.accounts.length > MAX_ACCOUNTS_SNAPSHOT) {
      return fail(`details.accounts must be an array of at most ${MAX_ACCOUNTS_SNAPSHOT} entries`)
    }
    accounts = raw.accounts.map(sanitizeAccountSnapshot).filter(Boolean)
  }

  return {
    success: true,
    data: {
      provider,
      platforms,
      ...(purpose ? { purpose } : {}),
      ...(accounts ? { accounts } : {}),
    },
  }
}

export const SOCIAL_CONNECT_DETAILS_SCHEMA = Object.freeze({
  safeParse: validateSocialConnectDetails,
})

function refused(reason) {
  return { status: 'refused', reason }
}

function settled(decision) {
  return { status: 'settled', decision }
}

function filterAndSummarizeAccounts(rawPayload, platforms, meta) {
  const platformSet = new Set(platforms)
  const view = pickAccountsView(rawPayload, { meta })
  const accounts = view.accounts
    .filter((row) => platformSet.has(String(row.platform || '').toLowerCase()))
    .map(sanitizeAccountSnapshot)
    .filter(Boolean)
  const readyPlatforms = new Set(
    accounts
      .filter((row) => SELECTABLE_STATUSES.has(row.status))
      .map((row) => row.platform),
  )
  const missingPlatforms = platforms.filter((plat) => !readyPlatforms.has(plat))
  return { accounts, missingPlatforms }
}

/**
 * Register `omnimux_social_connect_plan` action card kind and its switch-governed skill.
 * Gated on `omnimux_accounts_list` capability so production Alpha gating stays consistent.
 *
 * @param {any} ctx
 * @param {{ client: any, gate?: any, accountMetaStore?: { readForAuthorization?: () => Record<string, Record<string, unknown>> } }} deps
 */
export function registerSocialConnectActionCard(ctx, { client, gate, accountMetaStore }) {
  if (!ctx || typeof ctx.inject !== 'function' || !client) return
  if (!isToolEnabled(gate, 'omnimux_accounts_list')) return

  const fetchSnapshot = async (details) => {
    const raw = await listAccounts(client, { provider: details.provider })
    const meta = accountMetaStore?.readForAuthorization?.()
    return filterAndSummarizeAccounts(raw, details.platforms, meta)
  }

  ctx.inject(['actionCards'], (inner) => {
    const actionCards = inner.actionCards ?? inner.get?.('actionCards')
    if (!actionCards || typeof actionCards.register !== 'function') return

    const register = () => actionCards.register({
      action: SOCIAL_CONNECT_ACTION,
      details: SOCIAL_CONNECT_DETAILS_SCHEMA,
      verbs: { recheck: {}, connect: {}, confirm: {} },
      openPhases: ['ready', 'needs-connect', 'auth-started', 'failed'],
      statusGuidance: 'Social connect card: confirmed includes the exact selectedAccountIds that passed live verification; ready or needs-connect reflects latest account status; auth-started means OAuth has been opened for the user; dismissed means the user declined account selection.',
      statusFields: ['provider', 'selectedAccountIds', 'missingPlatforms', 'errorCode'],
      async reconcile(agent, proposal) {
        const current = own(actionCards.view(agent.session).decisions, proposal.cardId)
        if (current?.phase === 'confirmed' || current?.phase === 'dismissed') return
        try {
          const { accounts, missingPlatforms } = await fetchSnapshot(proposal.details)
          const phase = accounts.some((a) => SELECTABLE_STATUSES.has(a.status)) && missingPlatforms.length === 0
            ? 'ready'
            : 'needs-connect'
          actionCards.record(agent, {
            cardId: proposal.cardId,
            action: SOCIAL_CONNECT_ACTION,
            phase,
            data: { provider: proposal.details.provider, accounts, missingPlatforms },
          })
        } catch (err) {
          console.debug?.('[omnimux:social-connect-card] reconcile skipped:', err instanceof Error ? err.message : String(err))
        }
      },
      async act(agent, proposal, verb, payload) {
        const current = own(actionCards.view(agent.session).decisions, proposal.cardId)
        if (current?.phase === 'confirmed') return settled(current)

        if (verb === 'recheck') {
          try {
            assertCapabilityEnabled(gate, 'omnimux_accounts_list', 'tool')
            const { accounts, missingPlatforms } = await fetchSnapshot(proposal.details)
            const hasSelectable = accounts.some((a) => SELECTABLE_STATUSES.has(a.status))
            const phase = hasSelectable && missingPlatforms.length === 0 ? 'ready' : 'needs-connect'
            const decision = {
              cardId: proposal.cardId,
              action: SOCIAL_CONNECT_ACTION,
              phase,
              data: { provider: proposal.details.provider, accounts, missingPlatforms },
            }
            actionCards.record(agent, decision)
            return settled(decision)
          } catch (err) {
            const errorCode = typeof err?.code === 'string' ? err.code : 'recheck-failed'
            const errorMessage = err instanceof Error ? err.message : String(err)
            console.warn('[omnimux:social-connect-card] recheck failed:', errorCode, errorMessage)
            const failedDecision = {
              cardId: proposal.cardId,
              action: SOCIAL_CONNECT_ACTION,
              phase: 'failed',
              data: { provider: proposal.details.provider, errorCode, errorMessage },
            }
            actionCards.record(agent, failedDecision)
            return settled(failedDecision)
          }
        }

        if (verb === 'connect') {
          const platform = typeof payload?.platform === 'string' ? payload.platform.trim().toLowerCase() : ''
          if (!platform || !proposal.details.platforms.includes(platform)) {
            return refused('invalid-platform')
          }
          try {
            assertCapabilityEnabled(gate, 'omnimux_accounts_connect', 'tool')
            const raw = await connectAccount(client, {
              provider: proposal.details.provider,
              platform,
            })
            const { auth_url: authUrl } = pickConnectView(raw)
            if (!authUrl) {
              const failedDecision = {
                cardId: proposal.cardId,
                action: SOCIAL_CONNECT_ACTION,
                phase: 'failed',
                data: {
                  provider: proposal.details.provider,
                  authPlatform: platform,
                  errorCode: 'missing-auth-url',
                  errorMessage: 'No safe https authorization link was returned.',
                },
              }
              actionCards.record(agent, failedDecision)
              return settled(failedDecision)
            }
            const decision = {
              cardId: proposal.cardId,
              action: SOCIAL_CONNECT_ACTION,
              phase: 'auth-started',
              data: {
                ...(isPlainObject(current?.data) ? current.data : {}),
                provider: proposal.details.provider,
                authPlatform: platform,
                authUrl,
              },
            }
            actionCards.record(agent, decision)
            return settled(decision)
          } catch (err) {
            const errorCode = typeof err?.code === 'string' ? err.code : 'connect-failed'
            const errorMessage = err instanceof Error ? err.message : String(err)
            console.warn('[omnimux:social-connect-card] connect failed:', platform, errorCode, errorMessage)
            const failedDecision = {
              cardId: proposal.cardId,
              action: SOCIAL_CONNECT_ACTION,
              phase: 'failed',
              data: { provider: proposal.details.provider, authPlatform: platform, errorCode, errorMessage },
            }
            actionCards.record(agent, failedDecision)
            return settled(failedDecision)
          }
        }

        if (verb === 'confirm') {
          if (!isPlainObject(payload) || !Array.isArray(payload.accountIds) || payload.accountIds.length === 0) {
            return refused('empty-selection')
          }
          const requestedIds = []
          const seen = new Set()
          for (const rawId of payload.accountIds) {
            const id = typeof rawId === 'string' ? rawId.trim() : ''
            if (!id) return refused('invalid-account-id')
            if (!seen.has(id)) {
              seen.add(id)
              requestedIds.push(id)
            }
          }
          try {
            assertCapabilityEnabled(gate, 'omnimux_accounts_list', 'tool')
            const { accounts, missingPlatforms } = await fetchSnapshot(proposal.details)
            const byId = new Map(accounts.map((row) => [row.id, row]))
            const selectedAccounts = []
            for (const id of requestedIds) {
              const row = byId.get(id)
              if (!row || !SELECTABLE_STATUSES.has(row.status)) {
                const staleDecision = {
                  cardId: proposal.cardId,
                  action: SOCIAL_CONNECT_ACTION,
                  phase: 'needs-connect',
                  data: {
                    provider: proposal.details.provider,
                    accounts,
                    missingPlatforms,
                    errorCode: 'account-not-ready',
                    errorMessage: `Account ${id} is missing or requires re-authorization.`,
                  },
                }
                actionCards.record(agent, staleDecision)
                return settled(staleDecision)
              }
              selectedAccounts.push(row)
            }
            const confirmedDecision = {
              cardId: proposal.cardId,
              action: SOCIAL_CONNECT_ACTION,
              phase: 'confirmed',
              data: {
                provider: proposal.details.provider,
                selectedAccountIds: requestedIds,
                selectedAccounts,
                accounts,
                missingPlatforms,
              },
            }
            actionCards.record(agent, confirmedDecision)
            return settled(confirmedDecision)
          } catch (err) {
            const errorCode = typeof err?.code === 'string' ? err.code : 'confirm-failed'
            const errorMessage = err instanceof Error ? err.message : String(err)
            console.warn('[omnimux:social-connect-card] confirm failed:', errorCode, errorMessage)
            const failedDecision = {
              cardId: proposal.cardId,
              action: SOCIAL_CONNECT_ACTION,
              phase: 'failed',
              data: { provider: proposal.details.provider, errorCode, errorMessage },
            }
            actionCards.record(agent, failedDecision)
            return settled(failedDecision)
          }
        }

        return refused('unavailable')
      },
    })

    if (typeof inner.effect === 'function') inner.effect(register, 'omnimux: social connect action card')
    else register()
  })

  ctx.inject(['actionCards', 'skills'], (inner) => {
    const actionCards = inner.actionCards ?? inner.get?.('actionCards')
    const skills = inner.skills ?? inner.get?.('skills')
    if (!actionCards || typeof actionCards.skillProvider !== 'function' || !skills || typeof skills.registerProvider !== 'function') {
      return
    }
    const candidate = {
      name: SOCIAL_CONNECT_SKILL_NAME,
      description: SKILL_DESCRIPTION,
      invocation: { modelInvocable: true, userInvocable: false },
      provider: 'omnimux-social-connect-action-card',
      source: 'bundled',
      rank: BUNDLED_SKILL_RANK,
      locator: null,
    }
    const providerFactory = actionCards.skillProvider(candidate, async (listed) => {
      const { rank: _rank, locator: _locator, ...entry } = listed
      return { ...entry, content: SKILL_CONTENT }
    })
    const registerSkill = () => skills.registerProvider(providerFactory)
    if (typeof inner.effect === 'function') inner.effect(registerSkill, 'omnimux: social connect card skill')
    else registerSkill()
  })
}
