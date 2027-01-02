import {
  isAllowedPublicPort,
  isAlternativeNumericIpv4,
  isPrivateHostname,
  normalizeHostname,
} from '../../lib/host-kit.js'
import { listAccounts } from './accounts.js'
import { OmnimuxError } from '../errors/omnimux-error.js'
import { assertSocialSuccess, requireSocialProvider } from './provider.js'
/**
 * @param {{ withPat: Function }} client
 * @param {{ filename?: string, content_type?: string, size_bytes?: number }} args
 */
export function presignMedia(client, args) {
  const filename = String(args?.filename ?? '').trim()
  if (!filename) {
    throw new OmnimuxError('omnimux-invalid-request', 'filename is required', { status: 400 })
  }
  /** @type {Record<string, unknown>} */
  const body = {
    filename,
    content_type: args.content_type,
  }
  if (typeof args?.size_bytes === 'number' && Number.isInteger(args.size_bytes) && args.size_bytes > 0) {
    body.size_bytes = args.size_bytes
  }
  return client.withPat('/api/social/v1/media/presign', {
    method: 'POST',
    body,
  })
}

/**
 * Validate a presigned object-storage upload URL and forward all returned
 * signed headers verbatim (including `If-None-Match`) without attaching any
 * OmniMux auth credentials.
 * @param {{
 *   uploadUrl: string,
 *   bytes: Uint8Array | Buffer | ArrayBuffer,
 *   contentType?: string,
 *   headers?: Record<string, string>,
 *   uploadMethod?: string,
 *   fetcher?: typeof fetch,
 *   signal?: AbortSignal,
 * }} args
 */
export async function putPresignedMedia(args) {
  const rawUrl = String(args?.uploadUrl ?? '').trim()
  let parsed
  try {
    parsed = new URL(rawUrl)
  } catch (err) {
    throw new OmnimuxError('omnimux-invalid-request', 'presigned upload_url is invalid', {
      status: 400,
      cause: err,
    })
  }
  if (parsed.username || parsed.password) {
    throw new OmnimuxError('omnimux-invalid-request', 'presigned upload_url must not contain credentials', { status: 400 })
  }
  const hostname = normalizeHostname(parsed.hostname)
  const isLoopbackHttpAllowed = args?.allowLoopbackHttp === true
    && parsed.protocol === 'http:'
    && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '[::1]')
  if (!isLoopbackHttpAllowed) {
    if (parsed.protocol !== 'https:') {
      throw new OmnimuxError('omnimux-invalid-request', 'presigned upload_url must use https', { status: 400 })
    }
    const isSingleLabelHost = !hostname.includes('.') && !hostname.includes(':')
    if (
      !hostname
      || isSingleLabelHost
      || isAlternativeNumericIpv4(hostname)
      || isPrivateHostname(hostname, { allowPublicIpv6Literal: true })
    ) {
      throw new OmnimuxError('omnimux-invalid-request', 'presigned upload_url host is not allowed', { status: 400 })
    }
    const port = parsed.port ? Number.parseInt(parsed.port, 10) : 443
    if (!isAllowedPublicPort(parsed.protocol, port)) {
      throw new OmnimuxError('omnimux-invalid-request', 'presigned upload_url port is not allowed', { status: 400 })
    }
  }
  /** @type {Record<string, string>} */
  const forwardHeaders = {}
  let hasContentType = false
  if (args?.headers && typeof args.headers === 'object' && !Array.isArray(args.headers)) {
    for (const [key, value] of Object.entries(args.headers)) {
      if (typeof value !== 'string') continue
      const lower = key.toLowerCase()
      if (lower === 'authorization' || lower === 'new-api-user' || lower === 'cookie') continue
      if (lower === 'content-type') hasContentType = true
      forwardHeaders[key] = value
    }
  }
  if (!hasContentType && typeof args?.contentType === 'string' && args.contentType.trim() !== '') {
    forwardHeaders['Content-Type'] = args.contentType.trim()
  }
  const method = String(args?.uploadMethod || 'PUT').trim().toUpperCase() || 'PUT'
  if (method !== 'PUT' && method !== 'POST') {
    throw new OmnimuxError('omnimux-invalid-request', 'presigned upload_method must be PUT or POST', { status: 400 })
  }
  const fetcher = args?.fetcher ?? fetch
  const response = await fetcher(parsed.toString(), {
    method,
    headers: forwardHeaders,
    body: args.bytes,
    redirect: 'error',
    ...(args?.signal ? { signal: args.signal } : {}),
  })
  if (!response.ok) {
    let detail = ''
    try {
      detail = (await response.text()).slice(0, 240).trim()
    } catch (readErr) {
      detail = readErr instanceof Error ? readErr.message : ''
    }
    throw new OmnimuxError(
      'omnimux-upload-failed',
      detail ? `media upload failed (HTTP ${response.status}): ${detail}` : `media upload failed (HTTP ${response.status})`,
      { status: response.status },
    )
  }
  return { ok: true, status: response.status }
}

/**
 * Gateway binds `account_ids` as int64 (local account ids). Local views keep
 * ids as strings, so numeric strings are widened here right before the wire
 * call; non-numeric ids pass through unchanged so historical fixtures and
 * third-party-sourced rows keep their existing behavior.
 * @param {string} id
 * @returns {string | number}
 */
function wireAccountId(id) {
  if (!/^\d+$/.test(id)) return id
  const widened = Number(id)
  if (!Number.isSafeInteger(widened)) {
    throw new OmnimuxError('invalid-account-ids', `account id ${id} exceeds the safe integer range`, {
      status: 400,
      retryable: true,
      remediation: 'Fetch valid account IDs using omnimux_accounts_list and retry.',
      nextAction: 'omnimux_accounts_list',
      missingPrerequisite: 'valid-account-id',
    })
  }
  return widened
}

function collectPublishPreflightIssues({ args, provider, accountIds, available, meta, metaUnavailable }) {
  const issues = []
  const missingAccounts = accountIds.filter((id) => !available.has(id))
  if (missingAccounts.length > 0) {
    issues.push({
      severity: 'error',
      code: 'account-provider-mismatch',
      message: `Account(s) not found under provider "${provider}": ${missingAccounts.join(', ')}`,
      remediation: 'Call omnimux_accounts_list with the selected provider and pass matching account_ids.',
      nextAction: 'omnimux_accounts_list',
    })
  }
  if (metaUnavailable) {
    issues.push({
      severity: 'error',
      code: 'account-policy-unavailable',
      message: 'Account permissions store is unavailable',
      remediation: 'Wait for the host account authorization store to initialize before retrying.',
    })
  } else {
    const disabledAccounts = accountIds.filter((id) => Object.hasOwn(meta, id) && meta[id].agent_usable === false)
    if (disabledAccounts.length > 0) {
      issues.push({
        severity: 'error',
        code: 'account-agent-disabled',
        message: `Account(s) disable Agent invocation: ${disabledAccounts.join(', ')}`,
        remediation: 'Enable AI/Agent permission for the target account in the OmniMux UI before publishing.',
      })
    }
  }
  const hasContent = typeof args.content === 'string' && args.content.trim().length > 0
  const hasTitleOrDesc = (typeof args.title === 'string' && args.title.trim().length > 0)
    || (typeof args.description === 'string' && args.description.trim().length > 0)
  const hasMedia = Array.isArray(args.media_items) && args.media_items.length > 0
  if (!hasContent && !hasTitleOrDesc && !hasMedia) {
    issues.push({
      severity: 'error',
      code: 'empty-publish-payload',
      message: 'Post has no content, title, description, or media_items',
      remediation: 'Provide non-empty content/title/description or at least one presigned media item.',
    })
  }
  if (provider === 'tiktok_direct' && args.tiktok_options !== undefined && (typeof args.tiktok_options !== 'object' || args.tiktok_options === null || Array.isArray(args.tiktok_options))) {
    issues.push({
      severity: 'error',
      code: 'invalid-tiktok-options',
      message: 'tiktok_options must be a plain object when supplied',
      remediation: 'Call omnimux_accounts_creator_info first and pass a valid tiktok_options object.',
      nextAction: 'omnimux_accounts_creator_info',
    })
  }
  return issues
}

/**
 * @param {{ withPat: Function }} client
 * @param {Record<string, unknown>} args
 * @param {{ readForAuthorization: () => Record<string, Record<string, unknown>> }} accountMetaStore
 * @param {{ skipAgentPermissionCheck?: boolean }} [opts]
 */
export async function createPost(client, args, accountMetaStore, opts = {}) {
  const skipAgentPermissionCheck = opts?.skipAgentPermissionCheck === true
  const provider = requireSocialProvider(args.provider)
  if (!Array.isArray(args.account_ids) || args.account_ids.length === 0 || args.account_ids.some((id) => typeof id !== 'string' || id.trim() === '')) {
    throw new OmnimuxError('invalid-account-ids', 'explicit account IDs are required', {
      status: 400,
      retryable: true,
      remediation: 'Call omnimux_accounts_list to discover authorized account IDs and pass a non-empty string array.',
      nextAction: 'omnimux_accounts_list',
      missingPrerequisite: 'account_ids',
    })
  }
  const accountIds = [...new Set(args.account_ids)]
  const { accounts } = await listAccounts(client, { provider })
  const available = new Set(accounts.map((row) => row.id))
  const isDryRun = args.dry_run === true || args.dryRun === true

  if (isDryRun) {
    const metaUnavailable = !skipAgentPermissionCheck && typeof accountMetaStore?.readForAuthorization !== 'function'
    const meta = (skipAgentPermissionCheck || metaUnavailable) ? {} : accountMetaStore.readForAuthorization()
    const issues = collectPublishPreflightIssues({ args, provider, accountIds, available, meta, metaUnavailable })
    return {
      mode: 'dry_run',
      published: false,
      ready: issues.every((item) => item.severity !== 'error'),
      provider,
      accountIds,
      issues,
    }
  }

  if (accountIds.some((id) => !available.has(id))) {
    throw new OmnimuxError('account-provider-mismatch', 'account does not belong to the selected provider', {
      status: 409,
      retryable: true,
      remediation: 'Call omnimux_accounts_list with the selected provider and pass matching account_ids.',
      nextAction: 'omnimux_accounts_list',
      missingPrerequisite: 'matching-provider-account',
    })
  }
  if (!skipAgentPermissionCheck && typeof accountMetaStore?.readForAuthorization !== 'function') {
    throw new OmnimuxError('account-policy-unavailable', 'account permissions are unavailable', {
      status: 503,
      retryable: false,
      remediation: 'Ensure the host account authorization store is loaded before publishing.',
      missingPrerequisite: 'account-policy-store',
    })
  }
  const assertPermission = skipAgentPermissionCheck
    ? undefined
    : () => {
        const meta = accountMetaStore.readForAuthorization()
        if (accountIds.some((id) => Object.hasOwn(meta, id) && meta[id].agent_usable === false)) {
          throw new OmnimuxError('account-agent-disabled', 'account does not allow Agent invocation', {
            status: 403,
            retryable: false,
            remediation: 'Ask the user to enable AI/Agent permission for this account in the OmniMux UI.',
            missingPrerequisite: 'agent-usable-permission',
          })
        }
      }
  assertPermission?.()
  const { dry_run: _dryRunSnake, dryRun: _dryRunCamel, ...wireArgs } = args
  return assertSocialSuccess(await client.withPat('/api/social/v1/posts', {
    method: 'POST',
    body: { ...wireArgs, provider, account_ids: accountIds.map(wireAccountId) },
  }, assertPermission))
}

/**
 * Read the authorized account's live TikTok publishing capability (privacy
 * levels, disabled interactions). Used by the publishing composer before it
 * renders the options panel.
 * @param {{ withPat: Function }} client
 * @param {{ id?: string, provider?: unknown }} args
 */
export async function creatorInfo(client, args) {
  const provider = requireSocialProvider(args.provider)
  const rawId = String(args?.id ?? '').trim()
  if (!rawId) {
    throw new OmnimuxError('invalid-account-id', 'account id is required', { status: 400 })
  }
  const id = encodeURIComponent(rawId)
  return assertSocialSuccess(await client.withPat(`/api/social/v1/accounts/${id}/creator-info?provider=${provider}`))
}

/**
 * @param {{ withPat: Function }} client
 * @param {{ id?: string, provider?: unknown }} args
 */
export async function getPost(client, args) {
  const provider = requireSocialProvider(args.provider)
  const rawId = String(args?.id ?? '').trim()
  if (!rawId) {
    throw new OmnimuxError('omnimux-invalid-request', 'post id is required', { status: 400 })
  }
  const id = encodeURIComponent(rawId)
  return assertSocialSuccess(await client.withPat(`/api/social/v1/posts/${id}?provider=${provider}`))
}
