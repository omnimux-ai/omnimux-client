import { isAllowedPublicPort, isAlternativeNumericIpv4, isPrivateHostname, normalizeHostname } from '../../lib/host-kit.js'
import { MCP_TOOL_PREFIX } from '../constants.js'
import { SocialError } from '../errors.js'

const DRAFT_SAFE_HINT_RE = /(save\s+draft|draft\s+only|save\s+as\s+draft|存草稿|保存草稿|暂存|预览|preview|cancel|取消)/i
const PUBLISH_OR_RISK_ACTION_RE = /\b(publish|post\s+now|submit\s+post|send\s+post|delete\s+account|delete\s+post|remove\s+account|purchase|checkout|pay\s+now|transfer|wire|confirm\s+payment)\b|立即发布|确认发布|发布作品|发布笔记|删除账号|永久删除|立即付款|确认支付|提交订单/i
const EXACT_RISKY_LABEL_RE = /^(?:publish|post|submit|delete|pay|send|发布|发表|提交|删除|支付|发送)$/i

function makePolicyDenyDecision(code, reason) {
  return {
    kind: 'deny',
    reason,
    info: { name: 'SocialError', code },
  }
}

function checkMcpOpenUrlSafety(args) {
  const candidates = [args?.url, args?.targetUrl, args?.href].filter((v) => typeof v === 'string' && v.trim())
  for (const raw of candidates) {
    let parsed
    try {
      parsed = new URL(raw.trim())
    } catch {
      return makePolicyDenyDecision('unsafe-url', `MCP browser navigation blocked: invalid URL "${raw.trim()}"`)
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return makePolicyDenyDecision('unsafe-url', `MCP browser navigation blocked: scheme "${parsed.protocol}" is not allowed`)
    }
    if (parsed.username || parsed.password) {
      return makePolicyDenyDecision('unsafe-url', 'MCP browser navigation blocked: embedded URL credentials are forbidden')
    }
    const hostname = normalizeHostname(parsed.hostname)
    const isSingleLabelHost = !hostname.includes('.') && !hostname.includes(':')
    if (
      !hostname ||
      isSingleLabelHost ||
      isAlternativeNumericIpv4(hostname) ||
      isPrivateHostname(hostname, { allowPublicIpv6Literal: true })
    ) {
      return makePolicyDenyDecision('unsafe-url', `MCP browser navigation blocked: loopback or private host "${hostname || raw}" is forbidden`)
    }
    const port = parsed.port ? Number.parseInt(parsed.port, 10) : (parsed.protocol === 'https:' ? 443 : 80)
    if (!isAllowedPublicPort(parsed.protocol, port)) {
      return makePolicyDenyDecision('unsafe-url', `MCP browser navigation blocked: non-standard port ${port} is forbidden`)
    }
  }
  return null
}

function checkMcpUrlListSafety(upstreamToolName, args) {
  const urls = []
  if (typeof args?.url === 'string' && args.url.trim()) urls.push(args.url)
  if (typeof args?.targetUrl === 'string' && args.targetUrl.trim()) urls.push(args.targetUrl)
  if (typeof args?.href === 'string' && args.href.trim()) urls.push(args.href)
  for (const listCandidate of [args?.urls, args?.plan?.urls, args?.spec?.urls]) {
    if (listCandidate === undefined || listCandidate === null) continue
    if (Array.isArray(listCandidate)) {
      for (const item of listCandidate) {
        if (typeof item !== 'string' || !item.trim()) {
          return makePolicyDenyDecision('unsafe-url', `MCP ${upstreamToolName} blocked: warmup URL entries must be non-empty strings`)
        }
        urls.push(item)
      }
    } else if (typeof listCandidate === 'string') {
      if (!listCandidate.trim()) {
        return makePolicyDenyDecision('unsafe-url', `MCP ${upstreamToolName} blocked: warmup URL must not be empty`)
      }
      urls.push(listCandidate)
    } else {
      return makePolicyDenyDecision(
        'unsafe-url',
        `MCP ${upstreamToolName} blocked: urls must be an array of URL strings or a URL string`,
      )
    }
  }
  for (const raw of urls) {
    const res = checkMcpOpenUrlSafety({ url: raw })
    if (res) {
      return {
        ...res,
        reason: res.reason.replace('MCP browser navigation blocked', `MCP ${upstreamToolName} blocked`),
      }
    }
  }
  return null
}

function checkMcpPublishSemantics(upstreamToolName, args) {
  if (!args || typeof args !== 'object') return null
  if (args.purpose === 'publish_or_submit' || args.submit === true) {
    return makePolicyDenyDecision(
      'publish-confirmation-required',
      `MCP ${upstreamToolName} blocked: high-risk publish/submit actions must go through social_publish_manage with confirm: true`,
    )
  }
  const keyName = typeof args.key === 'string' ? args.key.trim().toLowerCase() : ''
  const isEnterSubmit = upstreamToolName === 'fury_type' && (
    args.pressEnter === true ||
    args.enter === true ||
    (keyName === 'enter' && args.purpose !== 'search')
  )
  if (isEnterSubmit) {
    return makePolicyDenyDecision(
      'publish-confirmation-required',
      `MCP ${upstreamToolName} blocked: Enter submission requires social_publish_manage with confirm: true`,
    )
  }
  // For fury_type, do not scan body text (`args.text`) so composing normal prose never false-positives.
  const targetKeys = upstreamToolName === 'fury_type'
    ? ['label', 'name', 'selector', 'target', 'ariaLabel', 'element']
    : ['text', 'label', 'name', 'selector', 'target', 'ariaLabel', 'element']
  const fields = targetKeys
    .map((k) => args[k])
    .filter((v) => typeof v === 'string' && v.trim())
    .map((v) => v.trim())

  const hitText = fields.find((f) => {
    const isRisky = PUBLISH_OR_RISK_ACTION_RE.test(f) || EXACT_RISKY_LABEL_RE.test(f)
    if (!isRisky) return false
    // Only exempt if the exact matched text itself indicates a safe draft-only action
    return !(DRAFT_SAFE_HINT_RE.test(f) && !/(publish\s+now|confirm\s+publish|post\s+now|submit\s+post|send\s+post|delete\s+(?:account|post)|remove\s+account|permanent(?:ly)?\s+delete|purchase|checkout|pay\s+now|confirm\s+payment|transfer|wire|立即发布|确认发布|删除账号|永久删除|立即付款|确认支付)/i.test(f))
  })
  if (hitText) {
    return makePolicyDenyDecision(
      'publish-confirmation-required',
      `MCP ${upstreamToolName} blocked: detected high-risk publish/delete/payment action (${hitText}); use social_publish_manage with confirm: true`,
    )
  }
  return null
}

export const MCP_PROFILE_TARGETING_TOOLS = Object.freeze(new Set([
  'fury_update_profile',
  'fury_move_to_trash',
  'fury_start_profile',
  'fury_stop_profile',
  'fury_open_url',
  'fury_read_page',
  'fury_click',
  'fury_type',
  'fury_screenshot',
  'fury_warm_up',
  'fury_farm_plan',
]))

const SINGLE_PROFILE_REF_KEYS = ['profile', 'profileId', 'profile_id', 'id']
const PLURAL_PROFILE_REF_KEYS = ['profiles', 'profileIds', 'profile_ids']

/**
 * Whether an account has explicit owner AI authorization enabled.
 * @param {object | null | undefined} account
 * @returns {boolean}
 */
export function isAccountAgentUsable(account) {
  return Boolean(account && account.agent_usable === true)
}

/**
 * Assert that an Agent caller is permitted to operate on the target account.
 * UI callers (`caller !== 'agent'`) always bypass this check.
 * @param {object | null | undefined} account
 * @param {string} caller
 */
export function assertAccountAgentUsable(account, caller) {
  if (caller === 'agent' && !isAccountAgentUsable(account)) {
    throw new SocialError(
      'account-not-usable',
      `Account "${account?.handle || account?.id || 'unknown'}" (${account?.id || 'unknown'}) has agent_usable=false; owner must enable AI permission in the UI first`,
    )
  }
}

/**
 * Find a blocking disabled account bound to `profileId`, failing closed when any
 * non-archived account on that profile (or any archived account if no active ones
 * remain) has `agent_usable !== true`.
 * @param {Array<object>} accounts
 * @param {unknown} profileId
 * @returns {object | null}
 */
export function findBlockingAccountForProfile(accounts, profileId) {
  const pid = typeof profileId === 'string' ? profileId.trim() : ''
  if (!pid || !Array.isArray(accounts)) return null
  const bound = accounts.filter((a) => {
    const accPid = typeof a?.profileId === 'string' ? a.profileId.trim() : ''
    return accPid === pid
  })
  if (bound.length === 0) return null
  const activeBound = bound.filter((a) => a.status !== 'archived')
  const relevant = activeBound.length > 0 ? activeBound : bound
  return relevant.find((a) => a.agent_usable !== true) || null
}

/**
 * Assert that none of the given profile IDs are bound to an account with
 * `agent_usable !== true` when invoked by an Agent caller.
 * @param {Array<object>} accounts
 * @param {Array<unknown>} profileIds
 * @param {string} caller
 */
export function assertProfilesAgentUsable(accounts, profileIds, caller) {
  if (caller !== 'agent' || !Array.isArray(profileIds)) return
  for (const raw of profileIds) {
    if (raw === null || raw === undefined) continue
    const pid = String(raw).trim()
    if (!pid) continue
    const blocking = findBlockingAccountForProfile(accounts, pid)
    if (blocking) {
      assertAccountAgentUsable(blocking, caller)
    }
  }
}

/**
 * Find a blocking disabled account bound to `deviceId`, failing closed when any
 * non-archived device account (or archived device account if no active ones remain)
 * has `agent_usable !== true`.
 * @param {Array<object>} accounts
 * @param {unknown} deviceId
 * @returns {object | null}
 */
export function findBlockingAccountForDevice(accounts, deviceId) {
  const did = typeof deviceId === 'string' ? deviceId.trim() : ''
  if (!did || !Array.isArray(accounts)) return null
  const bound = accounts.filter((a) => {
    if ((a?.runtimeKind || 'browser') !== 'device') return false
    const accDid = typeof a?.deviceId === 'string' ? a.deviceId.trim() : ''
    return accDid === did
  })
  if (bound.length === 0) return null
  const activeBound = bound.filter((a) => a.status !== 'archived')
  const relevant = activeBound.length > 0 ? activeBound : bound
  return relevant.find((a) => a.agent_usable !== true) || null
}

/**
 * Assert that none of the given device IDs are bound to an account with
 * `agent_usable !== true` when invoked by an Agent caller.
 * @param {Array<object>} accounts
 * @param {Array<unknown>} deviceIds
 * @param {string} caller
 */
export function assertDevicesAgentUsable(accounts, deviceIds, caller) {
  if (caller !== 'agent' || !Array.isArray(deviceIds)) return
  for (const raw of deviceIds) {
    if (raw === null || raw === undefined) continue
    const did = String(raw).trim()
    if (!did) continue
    const blocking = findBlockingAccountForDevice(accounts, did)
    if (blocking) {
      assertAccountAgentUsable(blocking, caller)
    }
  }
}

function pushProfileRef(seen, out, raw) {
  if (typeof raw !== 'string') return
  const trimmed = raw.trim()
  if (!trimmed) return
  if (raw !== trimmed && !seen.has(raw)) {
    seen.add(raw)
    out.push(raw)
  }
  if (!seen.has(trimmed)) {
    seen.add(trimmed)
    out.push(trimmed)
  }
}

/**
 * Extract candidate profile IDs / names referenced by raw MCP `fury_*` arguments.
 * @param {unknown} args
 * @returns {string[]}
 */
export function extractMcpProfileRefs(args) {
  if (!args || typeof args !== 'object') return []
  const seen = new Set()
  const refs = []
  for (const key of SINGLE_PROFILE_REF_KEYS) {
    if (typeof args[key] === 'string') {
      pushProfileRef(seen, refs, args[key])
    }
  }
  for (const key of PLURAL_PROFILE_REF_KEYS) {
    const val = args[key]
    if (Array.isArray(val)) {
      for (const item of val) {
        if (typeof item === 'string') pushProfileRef(seen, refs, item)
      }
    } else if (typeof val === 'string') {
      pushProfileRef(seen, refs, val)
      if (val.includes(',')) {
        for (const part of val.split(',')) {
          pushProfileRef(seen, refs, part)
        }
      }
    }
  }
  if (Array.isArray(args.targets)) {
    for (const target of args.targets) {
      if (target && typeof target === 'object') {
        for (const tk of ['id', 'profileId', 'profile_id']) {
          if (typeof target[tk] === 'string') pushProfileRef(seen, refs, target[tk])
        }
      }
    }
  }
  return refs
}

function makeDenyDecision(reason) {
  return {
    kind: 'deny',
    reason,
    info: { name: 'SocialError', code: 'account-not-usable' },
  }
}

function formatMcpDenyReason(account, ref) {
  return `MCP browser operation blocked: profile "${ref}" is bound to account "${account.handle || account.id}" (${account.id}) with agent_usable=false; owner must enable AI permission in the UI first`
}

/**
 * Pre-execution guard for `tools/pre-execute` preventing raw
 * `mcp__omnimux-social-browser__fury_*` calls from touching any browser profile
 * (referenced by ID or exact profile name) bound to a disabled account.
 *
 * @param {{ accountsStore: { list: () => Promise<Array<object>> }, driver?: { listProfiles?: () => Promise<unknown> }, logger?: object }} opts
 */
export function createMcpBrowserPermissionGuard({ accountsStore, driver, logger } = {}) {
  async function evaluatePreExecute(exec) {
    const toolName = typeof exec?.name === 'string' ? exec.name : ''
    if (!toolName.startsWith(MCP_TOOL_PREFIX)) return null

    const upstreamToolName = 'fury_' + toolName.slice(MCP_TOOL_PREFIX.length)
    const isProfileTargeting = MCP_PROFILE_TARGETING_TOOLS.has(upstreamToolName)
    const refs = extractMcpProfileRefs(exec?.arguments)
    if (!isProfileTargeting && refs.length === 0) return null
    if (exec?.signal?.aborted) return { kind: 'cancel' }
    if (upstreamToolName === 'fury_open_url') {
      const unsafeUrl = checkMcpOpenUrlSafety(exec?.arguments)
      if (unsafeUrl) return unsafeUrl
    }
    if (upstreamToolName === 'fury_warm_up' || upstreamToolName === 'fury_farm_plan') {
      const unsafeWarmupUrl = checkMcpUrlListSafety(upstreamToolName, exec?.arguments)
      if (unsafeWarmupUrl) return unsafeWarmupUrl
    }
    if (upstreamToolName === 'fury_click' || upstreamToolName === 'fury_type') {
      const riskyAction = checkMcpPublishSemantics(upstreamToolName, exec?.arguments)
      if (riskyAction) return riskyAction
    }

    let accounts
    try {
      accounts = await accountsStore.list()
    } catch (err) {
      if (exec?.signal?.aborted) return { kind: 'cancel' }
      logger?.warn?.('omnimux-social: MCP permission guard failed reading accounts ledger (fail-closed)', {
        tool: toolName,
        error: err instanceof Error ? err.message : String(err),
      })
      return makeDenyDecision('Unable to verify account AI authorization before executing MCP browser tool (fail-closed)')
    }
    if (exec?.signal?.aborted) return { kind: 'cancel' }

    const blockedById = new Map()
    for (const acc of Array.isArray(accounts) ? accounts : []) {
      const pid = typeof acc?.profileId === 'string' ? acc.profileId.trim() : ''
      if (!pid || blockedById.has(pid)) continue
      const blocker = findBlockingAccountForProfile(accounts, pid)
      if (blocker) blockedById.set(pid, blocker)
    }

    if (blockedById.size === 0) return null
    if (refs.length === 0) {
      return makeDenyDecision(
        'MCP browser operation blocked: unable to verify target profile authorization (missing profile reference; fail-closed)',
      )
    }

    for (const ref of refs) {
      const direct = blockedById.get(ref)
      if (direct) return makeDenyDecision(formatMcpDenyReason(direct, ref))
    }

    if (typeof driver?.listProfiles !== 'function') {
      return makeDenyDecision(
        'Unable to resolve browser profile ownership before executing MCP browser tool (profile listing unavailable; fail-closed)',
      )
    }

    let listed
    try {
      listed = await driver.listProfiles()
    } catch (err) {
      if (exec?.signal?.aborted) return { kind: 'cancel' }
      logger?.warn?.('omnimux-social: MCP permission guard failed listing browser profiles (fail-closed)', {
        tool: toolName,
        error: err instanceof Error ? err.message : String(err),
      })
      return makeDenyDecision('Unable to resolve browser profile ownership before executing MCP browser tool (fail-closed)')
    }
    if (exec?.signal?.aborted) return { kind: 'cancel' }

    const profiles = Array.isArray(listed)
      ? listed
      : [
          ...(Array.isArray(listed?.profiles) ? listed.profiles : []),
          ...(Array.isArray(listed?.trash) ? listed.trash : []),
        ]
    if (profiles.length === 0) {
      return makeDenyDecision(
        'Unable to resolve browser profile ownership before executing MCP browser tool (sidecar offline or profile list unavailable; fail-closed)',
      )
    }

    const nameToIds = new Map()
    for (const p of profiles) {
      const pid = typeof p?.id === 'string' ? p.id.trim() : ''
      if (!pid || typeof p?.name !== 'string' || !p.name.trim()) continue
      for (const nameKey of [p.name, p.name.trim()]) {
        let ids = nameToIds.get(nameKey)
        if (!ids) {
          ids = new Set()
          nameToIds.set(nameKey, ids)
        }
        ids.add(pid)
      }
    }

    for (const ref of refs) {
      const mappedIds = nameToIds.get(ref)
      if (!mappedIds) continue
      for (const pid of mappedIds) {
        const blocker = blockedById.get(pid)
        if (blocker) return makeDenyDecision(formatMcpDenyReason(blocker, ref))
      }
    }

    return null
  }

  return Object.freeze({ evaluatePreExecute })
}
