import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { createAccountActions } from '../accounts/account-actions.js'
import { createProbeStateStore, probeAccountLogin, resetLoginProbeBackoff } from '../accounts/login-probe.js'
import { isPlatformAllowedUrl, sanitizePlatformVerificationUrl } from '../accounts/profile-url.js'
import { createAccountsStore } from '../accounts/store.js'
import { createPlatformAnalyticsCollector, resolveAdaptiveNavTimeoutMs } from '../analytics/collectors/common.js'
import { createAnalyticsService } from '../analytics/service.js'
import { createAnalyticsStore } from '../analytics/store.js'
import { createTargetCarrierResolver } from '../analytics/target-carrier.js'
import { createCdpPageSession } from '../engine/cdp-session.js'
import { createConfigStore } from '../engine/config-store.js'
import { createSocialNotifier } from '../engine/notifier.js'
import { createRiskController } from './controller.js'

const tempDirs = []
afterEach(async () => {
  resetLoginProbeBackoff()
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop(), { recursive: true, force: true })
  }
})

async function makeTempDir() {
  const dir = await mkdtemp(join(tmpdir(), 'omx-soc-ch-'))
  tempDirs.push(dir)
  return dir
}

function makeFakeCdpWs() {
  let lastSocket = null
  const sentMethods = []
  const sentPayloads = []

  class FakeWs {
    constructor(url) {
      this.url = url
      this.listeners = new Map()
      this.readyState = 0
      lastSocket = this
      setTimeout(() => {
        this.readyState = 1
        this.emit('open', {})
      }, 0)
    }
    addEventListener(type, fn, opts) {
      if (!this.listeners.has(type)) this.listeners.set(type, [])
      this.listeners.get(type).push({ fn, once: Boolean(opts?.once) })
    }
    emit(type, ev) {
      const list = [...(this.listeners.get(type) || [])]
      for (const item of list) {
        item.fn(ev)
        if (item.once) {
          this.listeners.set(type, (this.listeners.get(type) || []).filter((x) => x !== item))
        }
      }
    }
    send(raw) {
      const req = JSON.parse(raw)
      sentMethods.push(req.method)
      sentPayloads.push(req)
      let result = {}
      if (req.method === 'Target.getTargets') {
        result = { targetInfos: [{ targetId: 't1', type: 'page', url: 'https://www.xiaohongshu.com/explore' }] }
      } else if (req.method === 'Target.attachToTarget') {
        result = { sessionId: 's1' }
      } else if (req.method === 'Network.getResponseBody') {
        result = {
          body: JSON.stringify({ code: 300012, msg: 'risk check required' }),
          base64Encoded: false,
        }
      }
      setTimeout(() => {
        this.emit('message', { data: JSON.stringify({ id: req.id, result }) })
      }, 0)
    }
    close() {
      this.readyState = 3
      this.emit('close', {})
    }
  }

  return {
    FakeWs,
    sentMethods,
    sentPayloads,
    emitEvent(method, params, sessionId = 's1') {
      lastSocket?.emit('message', { data: JSON.stringify({ method, params, sessionId }) })
    },
  }
}

function makeMockHttpsRequest({ statusCode = 200, body = '{"errcode":0}', onBody = null } = {}) {
  return (_targetUrl, _options, cb) => {
    const req = new EventEmitter()
    req.destroyed = false
    req.destroy = () => { req.destroyed = true }
    req.write = (buf) => { onBody?.(String(buf)) }
    req.end = (buf) => {
      if (buf) onBody?.(String(buf))
      const res = new EventEmitter()
      res.statusCode = statusCode
      res.destroyed = false
      res.resume = () => {}
      res.destroy = () => { res.destroyed = true }
      process.nextTick(() => {
        cb(res)
        if (body) res.emit('data', Buffer.from(body))
        res.emit('end')
      })
    }
    return req
  }
}

describe('CreatorHub-informed hardening: URLs, CDP interception, risk early-stop, probe store, and receipts', () => {
  it('validates platform-scoped HTTPS verification URLs strictly', () => {
    assert.equal(
      sanitizePlatformVerificationUrl('xhs', 'https://www.xiaohongshu.com/website-login/captcha?verifyType=102'),
      'https://www.xiaohongshu.com/website-login/captcha?verifyType=102',
    )
    assert.equal(
      isPlatformAllowedUrl('youtube', 'https://accounts.google.com/ServiceLogin?continue=https://studio.youtube.com'),
      true,
    )
    // Reject HTTP, cross-domain phishing, private IPs, credentials, control chars, and secret-bearing URLs
    assert.equal(sanitizePlatformVerificationUrl('xhs', 'http://www.xiaohongshu.com/explore'), null)
    assert.equal(sanitizePlatformVerificationUrl('xhs', 'https://evil-xiaohongshu.com/captcha'), null)
    assert.equal(sanitizePlatformVerificationUrl('douyin', 'https://www.xiaohongshu.com/explore'), null)
    assert.equal(sanitizePlatformVerificationUrl('tiktok', 'https://127.0.0.1/verify'), null)
    assert.equal(sanitizePlatformVerificationUrl('tiktok', 'https://user:pass@www.tiktok.com/verify'), null)
    const syntheticToken = ['sk', '1234567890abcdef12345'].join('-')
    assert.equal(sanitizePlatformVerificationUrl('tiktok', `https://www.tiktok.com/verify?token=${syntheticToken}`), null)
    assert.equal(sanitizePlatformVerificationUrl('tiktok', 'https://www.tiktok.com/verify\nline2'), null)
    assert.equal(sanitizePlatformVerificationUrl('tiktok', `https://www.tiktok.com/${'a'.repeat(1024)}`), null)
  })

  it('supports setBlockedMedia and passive HTTP 461/429/401 + XHS JSON risk code interception without Runtime.enable', async () => {
    const ws = makeFakeCdpWs()
    const logs = []
    const session = await createCdpPageSession({
      wsEndpoint: 'ws://127.0.0.1:9333/devtools/browser/test',
      WebSocketImpl: ws.FakeWs,
      logger: { debug: (...a) => logs.push(a), warn: (...a) => logs.push(a) },
    })

    const blockedOn = await session.setBlockedMedia(true)
    assert.equal(blockedOn, true)
    const setBlockedReq = ws.sentPayloads.find((p) => p.method === 'Network.setBlockedURLs')
    assert.ok(Array.isArray(setBlockedReq?.params?.urls) && setBlockedReq.params.urls.includes('*.mp4'))

    const capture = session.createNetworkCapture({
      urlPatterns: [/\/api\/sns\/web\/v1\/user_posted/i],
      platform: 'xhs',
    })
    await capture.start()

    ws.emitEvent('Network.responseReceived', {
      requestId: 'r_461',
      type: 'XHR',
      response: {
        url: 'https://edith.xiaohongshu.com/api/sns/web/v1/user_posted',
        status: 461,
        mimeType: 'application/json',
        headers: { verifyUuid: 'ephemeral-uuid-123', verifyType: '102', verifyBiz: '461' },
      },
    })
    ws.emitEvent('Network.responseReceived', {
      requestId: 'r_429',
      type: 'XHR',
      response: {
        url: 'https://edith.xiaohongshu.com/api/sns/web/v1/user_posted',
        status: 429,
        mimeType: 'application/json',
        headers: { 'Retry-After': '120' },
      },
    })
    ws.emitEvent('Network.responseReceived', {
      requestId: 'r_401',
      type: 'XHR',
      response: {
        url: 'https://edith.xiaohongshu.com/api/sns/web/v1/user_posted',
        status: 401,
        mimeType: 'application/json',
        headers: {},
      },
    })
    ws.emitEvent('Network.responseReceived', {
      requestId: 'r_json',
      type: 'XHR',
      response: {
        url: 'https://edith.xiaohongshu.com/api/sns/web/v1/user_posted',
        status: 200,
        mimeType: 'application/json',
        headers: {},
      },
    })
    ws.emitEvent('Network.loadingFinished', { requestId: 'r_json' })
    await capture.getCaptured({ settleMs: 30 })

    const signals = capture.getRiskSignals()
    assert.ok(signals.some((s) => s.kind === 'captcha' && s.status === 461 && s.verificationUrl?.includes('/website-login/captcha')))
    assert.ok(signals.some((s) => s.kind === 'rate_limit' && s.status === 429 && s.retryAfterSec === 120))
    assert.ok(signals.some((s) => s.kind === 'auth_expired' && s.status === 401))
    assert.ok(signals.some((s) => s.kind === 'captcha' && s.reasonCode === 'platform_risk_code_300012'))
    assert.equal(JSON.stringify(logs).includes('ephemeral-uuid-123'), false)

    await capture.stop()
    await session.setBlockedMedia(false)
    const clearBlockedReq = ws.sentPayloads.filter((p) => p.method === 'Network.setBlockedURLs').at(-1)
    assert.deepEqual(clearBlockedReq?.params?.urls, [])

    // Strict stealth invariant
    assert.equal(ws.sentMethods.includes('Runtime.enable'), false)
    assert.equal(ws.sentMethods.includes('Debugger.enable'), false)
    assert.equal(ws.sentMethods.includes('Console.enable'), false)
    await session.dispose()
  })

  it('enables blockMedia with guaranteed finally reset, adapts timeout, and early-stops scrolls on HTTP 461', async () => {
    assert.equal(resolveAdaptiveNavTimeoutMs({ platform: 'douyin', hasProxy: false }), 8_000)
    assert.equal(resolveAdaptiveNavTimeoutMs({ platform: 'douyin', hasProxy: true }), 20_000)
    assert.equal(resolveAdaptiveNavTimeoutMs({ platform: 'tiktok', hasProxy: false }), 20_000)
    assert.equal(resolveAdaptiveNavTimeoutMs({ platform: 'tiktok', hasProxy: true, explicitMs: 500 }), 500)

    const blockCalls = []
    let scrollCalls = 0
    const collector = createPlatformAnalyticsCollector({
      platform: 'xhs',
      resolveTargetUrl: () => 'https://creator.xiaohongshu.com/new/note-manager',
      waitAfterNavMs: 0,
      navTimeoutMs: 100,
      navPollMs: 10,
      scrollSteps: 4,
    })

    const res = await collector.collect({
      driver: {},
      account: { id: 'a1', handle: '@x', profileId: 'p1' },
      profile: { id: 'p1' },
      blockMedia: true,
      cdpSession: {
        async setBlockedMedia(enabled) {
          blockCalls.push(enabled)
          return true
        },
        createNetworkCapture() {
          return {
            async start() {},
            async stop() { return [] },
            count: () => 0,
            getRiskSignals: () => [{
              kind: 'captcha',
              status: 461,
              reasonCode: 'http_461_captcha',
              verificationUrl: 'https://www.xiaohongshu.com/website-login/captcha?verifyType=102',
            }],
          }
        },
        async call() { return {} },
        async evalMain(expr) {
          if (String(expr).includes('readyState')) {
            return { href: 'https://creator.xiaohongshu.com/new/note-manager', readyState: 'complete', hasBody: true, wafMarker: false }
          }
          return { url: 'https://creator.xiaohongshu.com/new/note-manager', text: 'ok' }
        },
        async scrollWindow() { scrollCalls += 1 },
      },
    })

    assert.equal(res.ok, false)
    assert.equal(res.status, 'needs_human_auth')
    assert.equal(res.reasonCode, 'http_461_captcha')
    assert.equal(res.riskCategory, 'risk')
    assert.equal(scrollCalls, 0)
    assert.deepEqual(blockCalls, [true, false])
  })

  it('tracks readCooldownUntil, verificationUrl, exit breaker early-stop, paused skip, lastProbedAt, and launch_browser auto-verify URL', async () => {
    const dir = await makeTempDir()
    const accountsStore = createAccountsStore({ accountsFile: join(dir, 'accounts.json') })
    const a1 = await accountsStore.create({ platform: 'xhs', handle: '@one', profileId: 'p1', proxyId: 'px1', loginState: 'logged_in' })
    const a2 = await accountsStore.create({ platform: 'xhs', handle: '@two', profileId: 'p2', proxyId: 'px1', loginState: 'logged_in' })
    const aPaused = await accountsStore.create({ platform: 'xhs', handle: '@paused', profileId: 'p3', proxyId: 'px2', status: 'paused', loginState: 'logged_in' })

    const riskController = createRiskController({ paths: { riskStateFile: join(dir, 'risk.json') } })
    const analyticsStore = createAnalyticsStore({ paths: { analyticsWorksFile: join(dir, 'w.json'), analyticsSnapshotsFile: join(dir, 's.json') } })
    const alerts = []
    const notifier = {
      async notifyRiskAlert(payload) {
        alerts.push(payload)
        return { ok: true }
      },
    }

    let collectCalls = 0
    const collectors = new Map([[
      'xhs',
      {
        async collect() {
          collectCalls += 1
          return {
            ok: false,
            status: 'needs_human_auth',
            reasonCode: 'http_461_captcha',
            riskCategory: 'risk',
            verificationUrl: 'https://www.xiaohongshu.com/website-login/captcha?verifyType=102',
            message: 'HTTP 461 captcha',
            items: [],
          }
        },
      },
    ]])

    const driver = {
      listProfiles: async () => ({
        profiles: [
          { id: 'p1', proxy_id: 'px1' },
          { id: 'p2', proxy_id: 'px1' },
          { id: 'p3', proxy_id: 'px2' },
        ],
      }),
      listProxies: async () => ({
        proxies: [
          { id: 'px1', last_ip: '203.0.113.10' },
          { id: 'px2', last_ip: '203.0.113.20' },
        ],
      }),
    }

    const svc = createAnalyticsService({
      accountsStore,
      driver,
      riskController,
      analyticsStore,
      collectors,
      notifier,
    })

    const syncRes = await svc.syncAccounts({ platform: 'xhs', caller: 'ui' })
    assert.equal(collectCalls, 1) // @paused skipped and @two short-circuited by shared exit IP breaker!
    assert.equal(syncRes.results.find((r) => r.accountId === aPaused.id), undefined)
    assert.equal(syncRes.results.find((r) => r.accountId === a1.id)?.status, 'needs_human_auth')
    assert.equal(syncRes.results.find((r) => r.accountId === a2.id)?.status, 'skipped_risk')
    assert.equal(alerts.length, 1)
    assert.equal(alerts[0].eventType, 'captcha_detected')

    const refreshedA1 = await accountsStore.getById(a1.id)
    assert.equal(refreshedA1.loginState, 'needs_login')
    assert.ok(refreshedA1.lastProbedAt)

    const savedVerifyUrl = await riskController.getVerificationUrl(a1.id, 'xhs')
    assert.equal(savedVerifyUrl, 'https://www.xiaohongshu.com/website-login/captcha?verifyType=102')

    const readGate = await riskController.checkReadPreflight({ account: a2, exitKey: 'ip:203.0.113.10' })
    assert.equal(readGate.allowed, false)
    assert.equal(readGate.code, 'circuit-open')

    // target-carrier also blocks accounts in cooling / readCooldownUntil
    const carrierResolver = createTargetCarrierResolver({
      accountsStore,
      driver,
      riskController,
    })
    const blockedCarrier = await carrierResolver.resolveCarrier({
      platform: 'xhs',
      accountId: a1.id,
      caller: 'ui',
    })
    assert.equal(blockedCarrier.ok, false)
    assert.equal(blockedCarrier.status, 'skipped_risk')

    // Move @two off @one's exit before testing launch_browser so the anti-association gate passes cleanly
    await accountsStore.update(a2.id, { proxyId: 'px3' }, { caller: 'ui' })

    // account-actions launch_browser opens saved verificationUrl when url omitted
    let launchedUrl = null
    const actions = createAccountActions({
      ctx: {
        safeLoadDriverContext: async () => ({
          profiles: [{ id: 'p1', proxy_id: 'px1' }],
          proxies: [{ id: 'px1', last_ip: '203.0.113.10' }],
        }),
        safeLoadDevices: async () => [],
        launchInteractiveWindow: async ({ url }) => {
          launchedUrl = url
          return { reused: false, launch: { ok: true } }
        },
        assertProfileIdsUsableForCaller: async () => {},
        assertDeviceIdsUsableForCaller: async () => {},
        isDriverSidecarRunning: async () => true,
      },
      driver,
      accountsStore,
      loginFlow: null,
      analyticsService: svc,
      sessionPool: null,
      riskController,
      notifier,
    })
    const launchOut = await actions.manageAccount({ action: 'launch_browser', accountId: a1.id }, { caller: 'ui' })
    assert.equal(launchOut.openedVerificationUrl, true)
    assert.equal(launchedUrl, 'https://www.xiaohongshu.com/website-login/captcha?verifyType=102')

    // manualOverride clears readCooldownUntil and verificationUrl
    await riskController.manualOverride(
      { accountId: a1.id, stage: 'warming', reason: 'verified in browser', confirm: true, exitKey: 'ip:203.0.113.10' },
      { caller: 'ui' },
    )
    assert.equal(await riskController.getVerificationUrl(a1.id, 'xhs'), null)
  })

  it('persists login-probe backoff across restarts, resets on exit change, and detects explicit geo-restriction', async () => {
    const dir = await makeTempDir()
    const probeStateFile = join(dir, 'probe-state.json')
    const store1 = createProbeStateStore({ probeStateFile })
    let clockMs = 1_700_000_000_000
    let listCalls = 0
    const account = { id: 'acc_persist', platform: 'tiktok', handle: '@p', profileId: 'pf_p', loginState: 'logged_in' }
    const failingDriver = {
      getRuntimeStatus: async () => ({ sidecar: { running: true } }),
      listProfiles: async () => {
        listCalls += 1
        throw new Error('proxy timeout')
      },
    }

    const r1 = await probeAccountLogin({
      account,
      driver: failingDriver,
      probeStateStore: store1,
      exitKey: 'ip:1.2.3.4',
      nowMs: () => clockMs,
    })
    assert.equal(r1.backoffApplied, true)
    assert.equal(listCalls, 1)
    // Wait briefly for fire-and-forget persist
    await new Promise((r) => setTimeout(r, 40))

    // Simulate process restart: clear in-memory map and create fresh store pointing to same file
    resetLoginProbeBackoff()
    const store2 = createProbeStateStore({ probeStateFile })
    const r2 = await probeAccountLogin({
      account,
      driver: failingDriver,
      probeStateStore: store2,
      exitKey: 'ip:1.2.3.4',
      nowMs: () => clockMs + 5_000,
    })
    assert.equal(r2.backedOff, true)
    assert.equal(listCalls, 1)

    // Changing exitKey clears stale backoff immediately
    const r3 = await probeAccountLogin({
      account,
      driver: {
        getRuntimeStatus: async () => ({ sidecar: { running: true } }),
        listProfiles: async () => ({ profiles: [{ id: 'pf_p', running: true }] }),
        readPage: async () => ({
          pages: [{ url: 'https://www.tiktok.com/about', text: 'TikTok is not available in your country' }],
        }),
      },
      probeStateStore: store2,
      exitKey: 'ip:5.6.7.8',
      nowMs: () => clockMs + 6_000,
    })
    assert.equal(r3.regionBlocked, true)
    assert.equal(r3.loginState, 'logged_in')

    // HTTP 503 during silentProbe triggers backoff and preserves logged_in
    const r503 = await probeAccountLogin({
      account: { id: 'acc_503', platform: 'x', handle: '@503', profileId: 'pf_503', loginState: 'logged_in' },
      driver: {
        getRuntimeStatus: async () => ({ sidecar: { running: true } }),
        listProfiles: async () => ({ profiles: [{ id: 'pf_503', running: false }] }),
      },
      sessionPool: {
        async withSession(_opts, fn) {
          return fn({
            cdp: {
              onEvent(ev, cb) {
                if (ev === 'Network.responseReceived') {
                  cb({ type: 'Document', response: { status: 503 } })
                }
                return () => {}
              },
              call: async () => ({}),
              evalMain: async () => ({ href: 'https://x.com/home', readyState: 'complete', hasBody: true }),
            },
            markStatus: () => {},
          })
        },
      },
      silentProbe: true,
      navTimeoutMs: 100,
      navPollMs: 5,
      navSettleMs: 0,
      nowMs: () => clockMs,
    })
    assert.equal(r503.backoffApplied, true)
    assert.equal(r503.httpStatus, 503)
    assert.equal(r503.loginState, 'logged_in')
  })

  it('persists redacted notification receipts (0o600, max 50) across restarts and dedupes risk alerts for 15 minutes', async () => {
    const dir = await makeTempDir()
    const receiptsFile = join(dir, 'notification-receipts.json')
    const configStore = createConfigStore({ configFile: join(dir, 'config.json') })
    await configStore.update({
      notifications: {
        desktopEnabled: true,
        notifyOnSuccess: false,
        webhookUrl: 'https://example.com/hook?token=supersecret999',
        webhookSecret: 'hmacsecret888',
      },
    })
    let clockMs = 1_700_000_000_000
    const webhookBodies = []
    const notifier1 = createSocialNotifier({
      configStore,
      receiptsFile,
      now: () => clockMs,
      resolveHostImpl: async (url) => ({ url: new URL(url), host: 'example.com', addresses: [{ address: '93.184.216.34', family: 4 }] }),
      requestImpl: makeMockHttpsRequest({ statusCode: 200, body: '{}', onBody: (b) => webhookBodies.push(b) }),
    })

    const alert1 = await notifier1.notifyRiskAlert({
      account: { id: 'a1', platform: 'xhs', handle: '@demo' },
      eventType: 'captcha_detected',
      reason: 'HTTP 461 token=leaked_value_123',
      verificationUrlPresent: true,
    })
    assert.equal(Boolean(alert1.webhook?.ok), true)
    const alertDeduped = await notifier1.notifyRiskAlert({
      account: { id: 'a1', platform: 'xhs', handle: '@demo' },
      eventType: 'captcha_detected',
      reason: 'HTTP 461 again',
    })
    assert.equal(alertDeduped.skipped, true)
    assert.equal(alertDeduped.reason, 'deduped')

    // After 15 minutes, alert fires again
    clockMs += 900_001
    const alertAfter = await notifier1.notifyRiskAlert({
      account: { id: 'a1', platform: 'xhs', handle: '@demo' },
      eventType: 'captcha_detected',
      reason: 'HTTP 461 persisted',
    })
    assert.equal(Boolean(alertAfter.webhook?.ok), true)
    await notifier1.flushReceipts()

    const fileText = await readFile(receiptsFile, 'utf8')
    assert.equal(fileText.includes('supersecret999'), false)
    assert.equal(fileText.includes('hmacsecret888'), false)
    assert.equal(fileText.includes('leaked_value_123'), false)
    const st = await stat(receiptsFile)
    if (process.platform !== 'win32') {
      assert.equal(st.mode & 0o777, 0o600)
    }

    // Restart notifier and verify persistence
    const notifier2 = createSocialNotifier({
      configStore,
      receiptsFile,
      now: () => clockMs,
    })
    const pub = await notifier2.getPublicConfig()
    assert.ok(pub.recentReceipts.length >= 2)
    assert.ok(pub.recentReceipts.every((r) => r.eventType === 'captcha_detected'))
    assert.ok(webhookBodies.some((b) => b.includes('"platform":"xhs"') && !b.includes('leaked_value_123')))
  })
})
