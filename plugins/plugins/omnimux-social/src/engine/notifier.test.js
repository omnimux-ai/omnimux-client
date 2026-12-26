import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { createConfigStore } from './config-store.js'
import { buildAppleScriptArgs, buildWebhookPayload, createSocialNotifier, maskWebhookUrl, sendPinnedWebhook } from './notifier.js'
import { containsLeakedSecret } from '../redact.js'

const tempDirs = []
afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop(), { recursive: true, force: true })
  }
})

function makeMockRequest({ statusCode = 200, body = '{"errcode":0}', onCall = null } = {}) {
  return (targetUrl, options, cb) => {
    onCall?.({ targetUrl, options })
    const req = new EventEmitter()
    req.destroyed = false
    req.destroy = () => { req.destroyed = true }
    req.end = () => {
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

describe('social notifier SSRF guards, redaction, signatures, and receipts', () => {
  it('blocks http, loopback/private hosts, non-443 ports, credentials, and redirects, and disables synthetic proxy', async () => {
    await assert.rejects(() => sendPinnedWebhook({ url: 'http://hooks.slack.com/services/a/b', title: 't', message: 'm' }), /HTTPS/)
    await assert.rejects(() => sendPinnedWebhook({ url: 'https://127.0.0.1/hook', title: 't', message: 'm' }), /public/)
    await assert.rejects(() => sendPinnedWebhook({ url: 'https://hooks.slack.com:8443/hook', title: 't', message: 'm' }), /443/)
    await assert.rejects(() => sendPinnedWebhook({ url: 'https://u:p@hooks.slack.com/hook', title: 't', message: 'm' }), /credentials/)

    let seenOpts = null
    let seenReqOpts = null
    const okRes = await sendPinnedWebhook({
      url: 'https://hooks.slack.com/services/demo/path',
      title: 'Alert',
      message: 'Body',
      resolveHostImpl: async (_url, opts) => {
        seenOpts = opts
        return { url: new URL(_url), host: 'hooks.slack.com', addresses: [{ address: '93.184.216.34', family: 4 }] }
      },
      requestImpl: makeMockRequest({
        statusCode: 200,
        body: 'ok',
        onCall: ({ options }) => { seenReqOpts = options },
      }),
    })
    assert.equal(okRes.ok, true)
    assert.equal(seenOpts.allowSyntheticProxy, false)
    assert.equal(seenOpts.enforceStandardPort, true)
    assert.equal(seenOpts.requireDotInHostname, true)
    assert.equal(seenReqOpts.agent, false)
    assert.equal(seenReqOpts.servername, 'hooks.slack.com')
    assert.equal(typeof seenReqOpts.lookup, 'function')

    await assert.rejects(
      () => sendPinnedWebhook({
        url: 'https://hooks.slack.com/services/demo/path',
        title: 'Alert',
        message: 'Body',
        resolveHostImpl: async (_url) => ({ url: new URL(_url), host: 'hooks.slack.com', addresses: [{ address: '93.184.216.34', family: 4 }] }),
        requestImpl: makeMockRequest({ statusCode: 302, body: '' }),
      }),
      /redirects/,
    )
  })

  it('builds Feishu/DingTalk HMAC payloads and detects IM errcode failures', async () => {
    const feishu = buildWebhookPayload({
      kind: 'feishu',
      title: 'Title',
      message: 'Msg',
      secret: 'demo-sign-secret',
      timestampMs: 1_700_000_000_000,
      url: 'https://open.feishu.cn/open-apis/bot/v2/hook/demo',
    })
    assert.equal(feishu.body.msg_type, 'text')
    assert.ok(feishu.body.sign && feishu.body.timestamp === '1700000000')

    const ding = buildWebhookPayload({
      kind: 'dingtalk',
      title: 'Title',
      message: 'Msg',
      secret: 'demo-sign-secret',
      timestampMs: 1_700_000_000_000,
      url: 'https://oapi.dingtalk.com/robot/send?access_token=sample',
    })
    assert.ok(ding.targetUrl.includes('timestamp=1700000000'))
    assert.ok(ding.targetUrl.includes('sign='))

    const errRes = await sendPinnedWebhook({
      url: 'https://open.feishu.cn/open-apis/bot/v2/hook/demo',
      title: 'Title',
      message: 'Msg',
      resolveHostImpl: async (_url) => ({ url: new URL(_url), host: 'open.feishu.cn', addresses: [{ address: '93.184.216.34', family: 4 }] }),
      requestImpl: makeMockRequest({ statusCode: 200, body: '{"errcode":19024,"errmsg":"bad sign"}' }),
    })
    assert.equal(errRes.ok, false)
    assert.equal(errRes.errcode, 19024)
  })

  it('never leaks webhookSecret or access_token in public config and caps receipt log at 50', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'omx-soc-notif-'))
    tempDirs.push(dir)
    const configStore = createConfigStore({ configFile: join(dir, 'config.json') })
    const notifier = createSocialNotifier({
      configStore,
      resolveHostImpl: async (_url) => ({ url: new URL(_url), host: 'oapi.dingtalk.com', addresses: [{ address: '93.184.216.34', family: 4 }] }),
      requestImpl: makeMockRequest({ statusCode: 200, body: '{"errcode":0}' }),
    })

    const saved = await notifier.updateConfig({
      desktopEnabled: true,
      notifyOnSuccess: false,
      webhookUrl: 'https://oapi.dingtalk.com/robot/send?access_token=mysecretvalue123',
      webhookSecret: 'signsecretvalue456',
    })
    const serialized = JSON.stringify(saved)
    assert.equal(saved.hasWebhookUrl, true)
    assert.equal(saved.hasWebhookSecret, true)
    assert.equal(serialized.includes('mysecretvalue123'), false)
    assert.equal(serialized.includes('signsecretvalue456'), false)
    assert.equal(containsLeakedSecret(serialized), false)
    assert.equal(maskWebhookUrl('https://open.feishu.cn/open-apis/bot/v2/hook/abc123'), 'https://open.feishu.cn/open-apis/bot/v2/hook/***')
    assert.equal(maskWebhookUrl('https://hooks.slack.com/services/T0/B0/secret'), 'https://hooks.slack.com/services/***')
    assert.equal(maskWebhookUrl('https://discord.com/api/webhooks/123/secret'), 'https://discord.com/api/webhooks/***')
    assert.equal(maskWebhookUrl('https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=sec'), 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=***')
    assert.equal(maskWebhookUrl('https://example.com/custom-hook/secret'), 'https://example.com/***')
    assert.equal(maskWebhookUrl('https://oapi.dingtalk.com/robot/send/extra-secret'), 'https://oapi.dingtalk.com/***')

    const trickyMsg = `${'a'.repeat(219)}"`
    const args = buildAppleScriptArgs('Title', trickyMsg)
    assert.ok(args.includes('on run argv'))
    assert.ok(args.includes('--'))
    assert.equal(args.at(-2), 'Title')
    assert.equal(args.at(-1), trickyMsg)
    assert.equal(args.slice(0, args.indexOf('--')).some((s) => s.includes('aaa')), false)

    for (let i = 0; i < 60; i += 1) {
      await notifier.sendTestNotification()
    }
    assert.equal(notifier.getRecentReceipts().length, 50)
  })
})
