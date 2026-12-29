import { execFile } from 'node:child_process'
import { createHmac } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { request as httpsRequest } from 'node:https'
import { isIP } from 'node:net'
import { atomicWriteJson, createPinnedLookup, isPrivateHostname, resolvePublicHost } from '../../lib/host-kit.js'
import { SocialError } from '../errors.js'
import { redactAny, redactLogLine } from '../redact.js'

const MAX_RECEIPTS = 50
const RISK_ALERT_DEDUPE_MS = 900_000
const WEBHOOK_TIMEOUT_MS = 5_000
const MAX_RESPONSE_BYTES = 64 * 1024
const NOTIFIABLE_STATUSES = new Set(['failed', 'needs_human_auth', 'uncertain', 'missed'])
const receiptsWriteTails = new Map()

function isExactOrSubdomain(host, domain) {
  return host === domain || host.endsWith(`.${domain}`)
}

function detectWebhookKind(urlString) {
  try {
    const host = new URL(urlString).hostname.toLowerCase()
    if (isExactOrSubdomain(host, 'open.feishu.cn') || isExactOrSubdomain(host, 'open.larksuite.com')) return 'feishu'
    if (isExactOrSubdomain(host, 'oapi.dingtalk.com')) return 'dingtalk'
    if (isExactOrSubdomain(host, 'qyapi.weixin.qq.com')) return 'wecom'
    if (isExactOrSubdomain(host, 'hooks.slack.com')) return 'slack'
    if (isExactOrSubdomain(host, 'discord.com') || isExactOrSubdomain(host, 'discordapp.com')) return 'discord'
  } catch {
    return 'generic'
  }
  return 'generic'
}

export function maskWebhookUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null
  try {
    const parsed = new URL(rawUrl.trim())
    const kind = detectWebhookKind(parsed.href)
    let maskedPath = '/***'
    if (kind === 'slack') {
      maskedPath = '/services/***'
    } else if (kind === 'discord') {
      maskedPath = parsed.pathname.includes('/webhooks/') ? '/api/webhooks/***' : '/***'
    } else if (kind === 'feishu') {
      maskedPath = parsed.pathname.replace(/(\/bot\/v\d+\/hook\/).+$/i, '$1***')
      if (maskedPath === parsed.pathname) maskedPath = '/***'
    } else if (kind === 'dingtalk') {
      maskedPath = parsed.pathname === '/robot/send' ? '/robot/send' : '/***'
    } else if (kind === 'wecom') {
      maskedPath = parsed.pathname === '/cgi-bin/webhook/send' ? '/cgi-bin/webhook/send' : '/***'
    }
    const queryKeys = [...parsed.searchParams.keys()]
    const query = queryKeys.length > 0
      ? `?${queryKeys.map((k) => `${k}=***`).join('&')}`
      : ''
    return `${parsed.origin}${maskedPath}${query}`
  } catch {
    return '[REDACTED]'
  }
}

function mapResolveWebhookError(err) {
  if (err instanceof SocialError) return err
  const code = err && typeof err === 'object' ? String(err.code || '') : ''
  const msg = redactLogLine(err instanceof Error ? err.message : String(err || 'Invalid webhook URL'))
  if (code === 'invalid-url') return new SocialError('invalid-input', msg)
  if (
    code === 'private-host' ||
    code === 'non-public-ip' ||
    code === 'disallowed-port' ||
    code === 'disallowed-protocol' ||
    code === 'credentials-not-allowed'
  ) {
    return new SocialError('forbidden', msg)
  }
  return new SocialError('team-error', msg)
}

function validateWebhookUrlStatic(rawUrl) {
  let parsed
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw new SocialError('invalid-input', 'Webhook URL is invalid')
  }
  if (parsed.protocol !== 'https:') {
    throw new SocialError('forbidden', 'Webhook URL must use HTTPS')
  }
  if (parsed.username || parsed.password) {
    throw new SocialError('forbidden', 'Webhook URL must not contain embedded credentials')
  }
  if (parsed.port && parsed.port !== '443') {
    throw new SocialError('forbidden', 'Webhook URL must use standard HTTPS port 443')
  }
  const host = parsed.hostname.toLowerCase()
  if (isPrivateHostname(host, { allowPublicIpv6Literal: true })) {
    throw new SocialError('forbidden', 'Webhook URL host must be a public hostname')
  }
  if (!host.includes('.') && isIP(host) === 0) {
    throw new SocialError('forbidden', 'Webhook URL host must be a public domain')
  }
  return parsed
}

export function computeWebhookSignature(kind, secret, timestampSecOrMs) {
  if (!secret) return null
  if (kind === 'feishu') {
    const stringToSign = `${timestampSecOrMs}\n${secret}`
    return createHmac('sha256', stringToSign).digest('base64')
  }
  if (kind === 'dingtalk') {
    const stringToSign = `${timestampSecOrMs}\n${secret}`
    return createHmac('sha256', secret).update(stringToSign).digest('base64')
  }
  return createHmac('sha256', secret).update(String(timestampSecOrMs)).digest('hex')
}

export function buildWebhookPayload({ kind, title, message, secret, timestampMs = Date.now(), url, meta = null }) {
  const fullText = `${title}\n${message}`
  if (kind === 'feishu') {
    const payload = { msg_type: 'text', content: { text: fullText } }
    if (secret) {
      const tsSec = Math.floor(timestampMs / 1000)
      payload.timestamp = String(tsSec)
      payload.sign = computeWebhookSignature('feishu', secret, tsSec)
    }
    return { targetUrl: url, body: payload }
  }
  if (kind === 'dingtalk') {
    let targetUrl = url
    if (secret) {
      const sign = encodeURIComponent(computeWebhookSignature('dingtalk', secret, timestampMs))
      const u = new URL(url)
      u.searchParams.set('timestamp', String(timestampMs))
      u.searchParams.set('sign', decodeURIComponent(sign))
      targetUrl = u.toString()
    }
    return { targetUrl, body: { msgtype: 'text', text: { content: fullText } } }
  }
  if (kind === 'wecom') {
    return { targetUrl: url, body: { msgtype: 'text', text: { content: fullText } } }
  }
  if (kind === 'slack') {
    return { targetUrl: url, body: { text: fullText } }
  }
  if (kind === 'discord') {
    return { targetUrl: url, body: { content: fullText.slice(0, 1900) } }
  }
  return {
    targetUrl: url,
    body: {
      event: 'omnimux.social.publish',
      title,
      message,
      timestamp: new Date(timestampMs).toISOString(),
      ...(meta && typeof meta === 'object' ? { meta: redactAny(meta) } : {}),
    },
  }
}

export function buildAppleScriptArgs(title, message) {
  const cleanTitle = String(title ?? '').replace(/[\r\n\0]+/g, ' ').slice(0, 120)
  const cleanMsg = String(message ?? '').replace(/[\r\n\0]+/g, ' ').slice(0, 220)
  return [
    '-e', 'on run argv',
    '-e', 'display notification (item 2 of argv) with title (item 1 of argv)',
    '-e', 'end run',
    '--',
    cleanTitle,
    cleanMsg,
  ]
}

function sendMacOsDesktopNotification(title, message, execFileImpl = execFile) {
  if (process.platform !== 'darwin' || process.env.NODE_TEST_CONTEXT) {
    return Promise.resolve({ ok: false, skipped: true, reason: 'desktop-disabled-env' })
  }
  const args = buildAppleScriptArgs(title, message)
  return new Promise((resolve) => {
    execFileImpl('osascript', args, { timeout: 3_000 }, (err) => {
      if (err) {
        resolve({ ok: false, skipped: false, error: redactLogLine(err.message || 'osascript failed') })
        return
      }
      resolve({ ok: true, skipped: false })
    })
  })
}

/**
 * Send a single strictly SSRF/DNS-pinned HTTPS webhook POST with zero redirects,
 * 5s timeout, 64 KiB response cap, and IM `errcode` validation.
 */
export async function sendPinnedWebhook({
  url,
  secret = null,
  title,
  message,
  meta = null,
  resolveHostImpl = resolvePublicHost,
  requestImpl = httpsRequest,
  timeoutMs = WEBHOOK_TIMEOUT_MS,
  timestampMs = Date.now(),
}) {
  const rawUrl = String(url || '').trim()
  validateWebhookUrlStatic(rawUrl)

  // Strictly forbid synthetic proxy resolution on user-supplied webhook URLs.
  let resolved
  try {
    resolved = await resolveHostImpl(rawUrl, {
      enforceStandardPort: true,
      requireDotInHostname: true,
      allowSyntheticProxy: false,
    })
  } catch (err) {
    throw mapResolveWebhookError(err)
  }
  const kind = detectWebhookKind(rawUrl)
  const { targetUrl, body } = buildWebhookPayload({ kind, title, message, secret, timestampMs, url: rawUrl, meta })
  const payloadBuf = Buffer.from(JSON.stringify(body), 'utf8')
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(payloadBuf.length),
  }
  if (kind === 'generic' && secret) {
    headers['X-OmniMux-Signature'] = computeWebhookSignature('generic', secret, timestampMs)
    headers['X-OmniMux-Timestamp'] = String(timestampMs)
  }

  const lookup = createPinnedLookup(resolved.addresses)
  return new Promise((resolve, reject) => {
    let settled = false
    let req = null
    let activeRes = null
    const fail = (err) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (activeRes && !activeRes.destroyed) activeRes.destroy()
      if (req && !req.destroyed) req.destroy()
      reject(err)
    }
    const timer = setTimeout(() => {
      fail(new SocialError('ipc-timeout', `Webhook request timed out after ${timeoutMs}ms`))
    }, timeoutMs)
    timer.unref?.()

    try {
      req = requestImpl(
        targetUrl,
        {
          method: 'POST',
          agent: false,
          lookup,
          ...(isIP(resolved.host) === 0 ? { servername: resolved.host } : {}),
          headers,
        },
        (res) => {
          activeRes = res
          const status = Number(res.statusCode || 0)
          if (status >= 300 && status < 400) {
            res.resume()
            fail(new SocialError('forbidden', `Webhook redirects are disallowed (HTTP ${status})`))
            return
          }
          const chunks = []
          let total = 0
          res.on('data', (chunk) => {
            if (settled) return
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
            total += buf.length
            if (total > MAX_RESPONSE_BYTES) {
              fail(new SocialError('payload-too-large', 'Webhook response exceeded 64 KiB cap'))
              return
            }
            chunks.push(buf)
          })
          res.on('error', (err) => fail(new SocialError('team-error', redactLogLine(err.message || 'response error'))))
          res.on('end', () => {
            if (settled) return
            settled = true
            clearTimeout(timer)
            const text = Buffer.concat(chunks, total).toString('utf8')
            if (status < 200 || status >= 300) {
              resolve({ ok: false, kind, status, error: `HTTP ${status}` })
              return
            }
            if (text.trim()) {
              try {
                const json = JSON.parse(text)
                if (typeof json?.errcode === 'number' && json.errcode !== 0) {
                  resolve({ ok: false, kind, status, errcode: json.errcode, error: redactLogLine(String(json.errmsg || `errcode ${json.errcode}`)) })
                  return
                }
                if (typeof json?.code === 'number' && json.code !== 0) {
                  resolve({ ok: false, kind, status, code: json.code, error: redactLogLine(String(json.msg || `code ${json.code}`)) })
                  return
                }
              } catch {
                // Non-JSON 2xx responses are accepted for generic/Slack/Discord webhooks
                return resolve({ ok: true, kind, status })
              }
            }
            resolve({ ok: true, kind, status })
          })
        },
      )
      req.on('error', (err) => fail(new SocialError('team-error', redactLogLine(err.message || 'request error'))))
      req.end(payloadBuf)
    } catch (err) {
      fail(err instanceof SocialError ? err : new SocialError('team-error', redactLogLine(err instanceof Error ? err.message : String(err))))
    }
  })
}

function redactWebhookHost(rawUrl) {
  if (!rawUrl) return null
  try {
    return new URL(rawUrl).hostname
  } catch {
    return null
  }
}

/**
 * Notification service supporting macOS desktop alerts, SSRF-pinned HTTPS webhooks,
 * and a 50-entry redacted delivery receipt ring buffer.
 */
export function createSocialNotifier({
  configStore,
  receiptsFile = null,
  now = () => Date.now(),
  logger = null,
  resolveHostImpl = resolvePublicHost,
  requestImpl = httpsRequest,
  execFileImpl = execFile,
}) {
  const receipts = []
  const riskAlertLastAt = new Map()
  let loaded = !receiptsFile
  let loadPromise = null

  function sanitizeReceipt(entry) {
    if (!entry || typeof entry !== 'object') return null
    const safe = {
      at: typeof entry.at === 'string' && entry.at ? entry.at : new Date(now()).toISOString(),
      channel: entry.channel === 'webhook' ? 'webhook' : 'desktop',
      eventType: typeof entry.eventType === 'string' ? entry.eventType.slice(0, 64) : 'alert',
      ok: Boolean(entry.ok),
    }
    if (entry.skipped !== undefined) safe.skipped = Boolean(entry.skipped)
    if (typeof entry.kind === 'string' && entry.kind) safe.kind = entry.kind.slice(0, 32)
    if (typeof entry.host === 'string' && entry.host) safe.host = entry.host.slice(0, 128)
    if (typeof entry.status === 'number' && Number.isFinite(entry.status)) safe.status = entry.status
    safe.error = entry.error ? redactLogLine(String(entry.error)).slice(0, 240) : null
    return safe
  }

  async function ensureLoaded() {
    if (loaded || !receiptsFile) return
    if (!loadPromise) {
      loadPromise = readFile(receiptsFile, 'utf8')
        .then((raw) => {
          const parsed = JSON.parse(raw)
          const items = Array.isArray(parsed?.receipts) ? parsed.receipts : (Array.isArray(parsed) ? parsed : [])
          receipts.length = 0
          for (const rawItem of items.slice(0, MAX_RECEIPTS)) {
            const clean = sanitizeReceipt(rawItem)
            if (clean) receipts.push(clean)
          }
          loaded = true
        })
        .catch((err) => {
          if (err?.code !== 'ENOENT') {
            logger?.warn?.('omnimux-social: notification-receipts.json read warning', {
              error: redactLogLine(err instanceof Error ? err.message : String(err)),
            })
          }
          loaded = true
        })
        .finally(() => {
          loadPromise = null
        })
    }
    await loadPromise
  }

  function persistReceipts() {
    if (!receiptsFile) return
    const snapshot = { version: 1, receipts: receipts.slice(0, MAX_RECEIPTS) }
    const prev = receiptsWriteTails.get(receiptsFile) ?? Promise.resolve()
    const run = prev
      .catch(() => {})
      .then(() => atomicWriteJson(receiptsFile, snapshot, { mode: 0o600, dirMode: 0o700, fsync: false }))
      .catch((err) => {
        logger?.warn?.('omnimux-social: notification-receipts.json write warning', {
          error: redactLogLine(err instanceof Error ? err.message : String(err)),
        })
      })
    const tail = run.then(() => undefined, () => undefined)
    receiptsWriteTails.set(receiptsFile, tail)
    void tail.finally(() => {
      if (receiptsWriteTails.get(receiptsFile) === tail) {
        receiptsWriteTails.delete(receiptsFile)
      }
    })
  }

  function pushReceipt(entry) {
    const clean = sanitizeReceipt({
      at: new Date(now()).toISOString(),
      ...entry,
    })
    if (!clean) return
    receipts.unshift(clean)
    if (receipts.length > MAX_RECEIPTS) {
      receipts.length = MAX_RECEIPTS
    }
    persistReceipts()
  }

  async function getPublicConfig() {
    await ensureLoaded()
    const cfg = await configStore.load()
    const n = cfg?.notifications || {}
    return {
      desktopEnabled: n.desktopEnabled !== false,
      notifyOnSuccess: Boolean(n.notifyOnSuccess),
      hasWebhookUrl: Boolean(n.webhookUrl),
      webhookHost: redactWebhookHost(n.webhookUrl),
      webhookKind: n.webhookUrl ? detectWebhookKind(n.webhookUrl) : null,
      webhookUrlMasked: maskWebhookUrl(n.webhookUrl),
      hasWebhookSecret: Boolean(n.webhookSecret),
      recentReceipts: [...receipts],
    }
  }

  async function updateConfig(patch = {}) {
    const current = (await configStore.load())?.notifications || {}
    const nextUrl = patch.clearWebhookUrl === true
      ? null
      : (typeof patch.webhookUrl === 'string' && patch.webhookUrl.trim()
          ? patch.webhookUrl.trim()
          : (current.webhookUrl || null))
    if (nextUrl) {
      validateWebhookUrlStatic(nextUrl)
    }
    const nextSecret = patch.clearWebhookSecret === true
      ? null
      : (typeof patch.webhookSecret === 'string' && patch.webhookSecret.trim()
          ? patch.webhookSecret.trim()
          : (current.webhookSecret || null))
    await configStore.update({
      notifications: {
        desktopEnabled: patch.desktopEnabled === undefined ? current.desktopEnabled !== false : Boolean(patch.desktopEnabled),
        notifyOnSuccess: patch.notifyOnSuccess === undefined ? Boolean(current.notifyOnSuccess) : Boolean(patch.notifyOnSuccess),
        webhookUrl: nextUrl,
        webhookSecret: nextSecret,
      },
    })
    return getPublicConfig()
  }

  async function dispatchAlert({ title, message, eventType = 'alert', meta = null, force = false }) {
    await ensureLoaded()
    const cfg = (await configStore.load())?.notifications || {}
    const results = {}
    if (cfg.desktopEnabled !== false || force) {
      const desktopRes = await sendMacOsDesktopNotification(title, message, execFileImpl)
      results.desktop = desktopRes
      pushReceipt({
        channel: 'desktop',
        eventType,
        ok: desktopRes.ok,
        skipped: Boolean(desktopRes.skipped),
        error: desktopRes.error ? redactLogLine(desktopRes.error) : null,
      })
    }
    if (cfg.webhookUrl) {
      const host = redactWebhookHost(cfg.webhookUrl)
      try {
        const whRes = await sendPinnedWebhook({
          url: cfg.webhookUrl,
          secret: cfg.webhookSecret || null,
          title,
          message,
          meta,
          resolveHostImpl,
          requestImpl,
        })
        results.webhook = whRes
        pushReceipt({
          channel: 'webhook',
          kind: whRes.kind,
          host,
          eventType,
          ok: whRes.ok,
          status: whRes.status || null,
          error: whRes.error ? redactLogLine(whRes.error) : null,
        })
      } catch (err) {
        const safeErr = redactLogLine(err instanceof Error ? err.message : String(err))
        results.webhook = { ok: false, error: safeErr }
        pushReceipt({
          channel: 'webhook',
          host,
          eventType,
          ok: false,
          error: safeErr,
        })
        logger?.warn?.('omnimux-social: webhook notification failed', { host, error: safeErr })
      }
    }
    return results
  }

  async function notifyRiskAlert({ account = null, eventType = 'risk_alert', reason = '', verificationUrlPresent = false } = {}) {
    const key = `${account?.id || 'global'}::${eventType}`
    const currentMs = Number(now())
    const lastSentMs = riskAlertLastAt.get(key) || 0
    if (lastSentMs > 0 && currentMs - lastSentMs < RISK_ALERT_DEDUPE_MS) {
      return { skipped: true, reason: 'deduped' }
    }
    riskAlertLastAt.set(key, currentMs)
    const label = account?.handle || account?.id || '账号'
    const platformLabel = account?.platform ? `[${account.platform}] ` : ''
    const title = eventType === 'captcha_detected'
      ? 'OmniMux 触发人机验证'
      : eventType === 'login_expired'
        ? 'OmniMux 登录态失效'
        : 'OmniMux 风控冷却提醒'
    const suffix = verificationUrlPresent ? '，请在风控页点「去验证」处理' : ''
    const safeReason = redactLogLine(String(reason || eventType)).slice(0, 140)
    const message = `${platformLabel}${label}: ${safeReason}${suffix}`
    const meta = account
      ? {
          accountId: account.id || null,
          platform: account.platform || null,
          handle: account.handle || null,
          eventType,
          verificationUrlPresent: Boolean(verificationUrlPresent),
        }
      : { eventType }
    return dispatchAlert({ title, message, eventType, meta })
  }

  async function notifyPublishOutcome({ record, task, status, reason = '' }) {
    const cfg = (await configStore.load())?.notifications || {}
    const isSuccess = status === 'published' || status === 'saved_to_platform_draft'
    if (isSuccess && !cfg.notifyOnSuccess) return { skipped: true }
    if (!isSuccess && !NOTIFIABLE_STATUSES.has(status)) return { skipped: true }
    const handle = task?.handle || task?.accountId || ''
    const title = isSuccess ? 'OmniMux 发布完成' : 'OmniMux 发布提醒'
    const label = record?.title || record?.platform || ''
    const detail = reason ? ` (${reason})` : ''
    const message = `${handle} ${label} -> ${status}${detail}`.trim()
    return dispatchAlert({ title, message, eventType: status })
  }

  async function sendTestNotification() {
    return dispatchAlert({
      title: 'OmniMux 测试通知',
      message: '社媒告警通道连接正常',
      eventType: 'test',
      force: true,
    })
  }

  return {
    getPublicConfig,
    updateConfig,
    notifyPublishOutcome,
    notifyRiskAlert,
    sendTestNotification,
    flushReceipts: async () => {
      if (receiptsFile && receiptsWriteTails.has(receiptsFile)) {
        await receiptsWriteTails.get(receiptsFile)
      }
    },
    getRecentReceipts: () => [...receipts],
  }
}
