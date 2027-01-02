import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { parseGateConfig } from '../gate/config.js'
import { mountOfficial } from './mount.js'
import { resolveSocialTarget } from './social-seams.js'
import { presignMedia, putPresignedMedia } from './publish.js'

function createHarness(gate) {
  const names = []
  const provided = new Map()
  let networkCalls = 0
  mountOfficial(
    {
      tools: { register(tool) { names.push(tool.name) } },
      provide(name, api) { provided.set(name, api) },
    },
    {
      hub: { official: { mount: true }, gate: parseGateConfig(gate) },
      identity: { require: async () => ({ id: 'u-1', role: 10, is_admin: true }) },
      store: { resolve: async () => 'tok' },
      siteBaseUrl: 'https://omnimux.ai',
      fetcher: async () => {
        networkCalls += 1
        throw new Error('must not call upstream')
      },
      objectParams: (fields) => ({ type: 'object', properties: fields }),
      jsonOut: { type: 'object' },
      rethrow: (error) => { throw error },
    },
  )
  return { names, provided, getNetworkCalls: () => networkCalls }
}

describe('official social-seams & mount modularization', () => {
  it('resolveSocialTarget distinguishes string URLs/handles, ordered idKeys, and extra fields', () => {
    assert.deepEqual(
      resolveSocialTarget('https://youtu.be/abc', ['video_id', 'id'], { allowDotAsUrl: true }),
      { url: 'https://youtu.be/abc' },
    )
    assert.deepEqual(
      resolveSocialTarget('youtu.be/abc', ['video_id', 'id'], { allowDotAsUrl: true }),
      { url: 'youtu.be/abc' },
    )
    assert.deepEqual(
      resolveSocialTarget('john.doe', ['username', 'id']),
      { id: 'john.doe' },
    )
    assert.deepEqual(
      resolveSocialTarget({ uniqueId: 'creator_handle', cursor: 'cur-2' }, ['unique_id', 'uniqueId', 'id'], {
        extras: (obj) => ({ query: obj?.cursor }),
      }),
      { url: undefined, id: 'creator_handle', query: 'cur-2' },
    )
    assert.deepEqual(
      resolveSocialTarget({ product_id: 'p-1', region: 'SG' }, ['product_id', 'id'], {
        extras: (obj) => ({ region: obj?.region }),
      }),
      { url: undefined, id: 'p-1', region: 'SG' },
    )
  })

  it('mountOfficial provides all 9 seams, preserves all 42 tool names, and enforces capability gates on seams', async () => {
    const enabled = createHarness()
    assert.deepEqual(
      [...enabled.provided.keys()],
      [
        'inspirationShare',
        'inspirationCatalog',
        'omnimuxInfluencer',
        'socialData',
        'youtube',
        'tiktok',
        'instagram',
        'x',
        'omnimuxAccounts',
        'omnimuxOfficialSocial',
        'omnimuxAnalytics',
      ],
    )
    assert.equal(typeof enabled.provided.get('socialData').fetch, 'function')
    assert.equal(typeof enabled.provided.get('socialData').fetchVideo, 'function')
    assert.equal(enabled.names.length, 42)
    assert.equal(enabled.names[0], 'omnimux_social_data')
    assert.equal(enabled.names[19], 'omnimux_accounts_list')
    assert.equal(enabled.names[26], 'omnimux_inspiration_list')
    assert.equal(enabled.names[41], 'omnimux_analytics_inbox')

    const disabled = createHarness({
      tools: {
        omnimux_social_data: false,
        omnimux_youtube_video: false,
        omnimux_tiktok_user: false,
      },
    })
    await assert.rejects(() => disabled.provided.get('socialData').fetch({ platform: 'x', capability: 'tweet', id: '1' }))
    await assert.rejects(() => disabled.provided.get('youtube').getVideo('abc'))
    await assert.rejects(() => disabled.provided.get('tiktok').getUser('creator'))
    assert.equal(disabled.getNetworkCalls(), 0)
  })

  it('omnimuxOfficialSocial forwards signed headers, enforces capability gates, and isolates UI vs agent permission checks', async () => {
    const requests = []
    const metaStoreData = new Map([['101', { agent_usable: false, group: 'brand' }]])
    const fakeMetaStore = {
      read: () => Object.fromEntries(metaStoreData),
      readForAuthorization: () => Object.fromEntries(metaStoreData),
      update: (id, patch) => {
        const next = { ...(metaStoreData.get(id) || {}), ...patch }
        metaStoreData.set(id, next)
        return next
      },
    }
    const provided = new Map()
    mountOfficial(
      {
        tools: { register() {} },
        provide(name, api) { provided.set(name, api) },
      },
      {
        hub: { official: { mount: true }, gate: parseGateConfig({}) },
        accountMetaStore: fakeMetaStore,
        identity: { require: async () => ({ id: 'u-1', role: 10, is_admin: true }) },
        store: { resolve: async () => 'tok' },
        siteBaseUrl: 'https://omnimux.ai',
        fetcher: async (url, init = {}) => {
          requests.push({ url: String(url), method: init.method || 'GET', headers: init.headers || {}, body: init.body })
          if (String(url).includes('/api/social/v1/accounts?')) {
            return new Response(JSON.stringify({
              success: true,
              data: { accounts: [{ id: 101, provider: 'tiktok_direct', platform: 'tiktok', username: 'creator', capabilities: { upload_draft: true, publish_direct: true } }] },
            }), { status: 200, headers: { 'content-type': 'application/json' } })
          }
          if (String(url).includes('/api/social/v1/posts')) {
            return new Response(JSON.stringify({ success: true, data: { id: 9001, status: 'processing' } }), { status: 200, headers: { 'content-type': 'application/json' } })
          }
          if (String(url).includes('/api/social/v1/media/presign')) {
            return new Response(JSON.stringify({ success: true, data: { upload_url: 'https://r2.example/obj' } }), { status: 200, headers: { 'content-type': 'application/json' } })
          }
          return new Response('', { status: 200 })
        },
        objectParams: (fields) => ({ type: 'object', properties: fields }),
        jsonOut: { type: 'object' },
        rethrow: (error) => { throw error },
      },
    )

    const seam = provided.get('omnimuxOfficialSocial')
    assert.ok(seam)
    const listed = await seam.listAccounts({ provider: 'tiktok_direct' })
    assert.equal(listed.accounts.length, 1)
    assert.equal(listed.accounts[0].agent_usable, false)
    assert.equal(listed.accounts[0].group, 'brand')
    assert.equal(listed.accounts[0].capabilities.publish_direct, true)

    await assert.rejects(() => seam.createPost({ provider: 'tiktok_direct', account_ids: ['101'], content: 'hi' }, { caller: 'agent' }))
    const uiCreated = await seam.createPost({ provider: 'tiktok_direct', account_ids: ['101'], content: 'hi' }, { caller: 'ui' })
    assert.equal(uiCreated.data.id, 9001)

    await seam.presignMedia({ filename: 'demo.mp4', content_type: 'video/mp4', size_bytes: 2048 })
    const presignReq = requests.find((r) => r.url.includes('/media/presign'))
    assert.equal(JSON.parse(presignReq.body).size_bytes, 2048)

    await putPresignedMedia({
      uploadUrl: 'https://r2.example/upload-target',
      bytes: Buffer.from('video-bytes'),
      contentType: 'video/mp4',
      headers: { 'If-None-Match': '*', 'X-Custom-Signed': 'sig-1', Authorization: 'should-drop', 'New-Api-User': '99' },
      uploadMethod: 'PUT',
      fetcher: async (url, init = {}) => {
        requests.push({ url: String(url), method: init.method, headers: init.headers })
        return new Response('', { status: 200 })
      },
    })
    const uploadReq = requests.at(-1)
    assert.equal(uploadReq.url, 'https://r2.example/upload-target')
    assert.equal(uploadReq.headers['If-None-Match'], '*')
    assert.equal(uploadReq.headers['X-Custom-Signed'], 'sig-1')
    assert.equal(uploadReq.headers['Content-Type'], 'video/mp4')
    assert.equal(uploadReq.headers.Authorization, undefined)
    assert.equal(uploadReq.headers['New-Api-User'], undefined)

    assert.throws(() => seam.setAccountMeta('101', { agent_usable: true }, { caller: 'agent' }))
    seam.setAccountMeta('101', { agent_usable: true }, { caller: 'ui' })
    assert.equal(metaStoreData.get('101').agent_usable, true)
    assert.throws(() => presignMedia({ withPat: async () => ({}) }, { filename: '' }))

    const makeListAccountsSeam = (accountMetaStore, accounts = [{ id: 101, provider: 'tiktok_direct', platform: 'tiktok', username: 'creator', capabilities: { upload_draft: true, publish_direct: true } }]) => {
      const localProvided = new Map()
      mountOfficial(
        {
          tools: { register() {} },
          provide(name, api) { localProvided.set(name, api) },
        },
        {
          hub: { official: { mount: true }, gate: parseGateConfig({}) },
          accountMetaStore,
          identity: { require: async () => ({ id: 'u-1', role: 10, is_admin: true }) },
          store: { resolve: async () => 'tok' },
          siteBaseUrl: 'https://omnimux.ai',
          fetcher: async () => new Response(JSON.stringify({ success: true, data: { accounts } }), { status: 200, headers: { 'content-type': 'application/json' } }),
          objectParams: (fields) => ({ type: 'object', properties: fields }),
          jsonOut: { type: 'object' },
          rethrow: (error) => { throw error },
        },
      )
      return localProvided.get('omnimuxOfficialSocial')
    }

    const corruptSeam = makeListAccountsSeam({
      read: () => ({}),
      readForAuthorization: () => { throw new Error('account-policy-unavailable: corrupt') },
    })
    await assert.rejects(() => corruptSeam.listAccounts({ provider: 'tiktok_direct' }), /account-policy-unavailable/)

    const missingStoreSeam = makeListAccountsSeam(undefined)
    await assert.rejects(() => missingStoreSeam.listAccounts({ provider: 'tiktok_direct' }), (err) => err?.code === 'account-policy-unavailable')

    const protoRowSeam = makeListAccountsSeam(
      { readForAuthorization: () => ({}) },
      [{ id: 'toString', provider: 'tiktok_direct', platform: 'tiktok', username: 'proto', capabilities: { upload_draft: true, publish_direct: true } }],
    )
    const protoRes = await protoRowSeam.listAccounts({ provider: 'tiktok_direct' })
    assert.equal(protoRes.accounts.length, 1)
    assert.equal(protoRes.accounts[0].group, undefined)
    assert.equal(protoRes.accounts[0].agent_usable, undefined)
  })

  it('putPresignedMedia enforces SSRF, credential, method, redirect=error, and loopback-opt-in guards', async () => {
    let sawRedirect = null
    await putPresignedMedia({
      uploadUrl: 'https://r2.example.com/obj',
      bytes: Buffer.from('ok'),
      contentType: 'video/mp4',
      uploadMethod: 'POST',
      fetcher: async (_url, init) => {
        sawRedirect = init.redirect
        return new Response('', { status: 200 })
      },
    })
    assert.equal(sawRedirect, 'error')

    await assert.rejects(() => putPresignedMedia({ uploadUrl: 'http://127.0.0.1:9999/put', bytes: Buffer.from('x'), fetcher: async () => new Response('') }))
    await assert.rejects(() => putPresignedMedia({ uploadUrl: 'https://169.254.169.254/latest/meta-data', bytes: Buffer.from('x'), fetcher: async () => new Response('') }))
    await assert.rejects(() => putPresignedMedia({ uploadUrl: 'https://user:pass@r2.example.com/obj', bytes: Buffer.from('x'), fetcher: async () => new Response('') }))
    await assert.rejects(() => putPresignedMedia({ uploadUrl: 'https://r2.example.com/obj', bytes: Buffer.from('x'), uploadMethod: 'DELETE', fetcher: async () => new Response('') }))

    let loopbackHit = false
    await putPresignedMedia({
      uploadUrl: 'http://[::1]:9999/obj',
      bytes: Buffer.from('ok'),
      allowLoopbackHttp: true,
      fetcher: async () => {
        loopbackHit = true
        return new Response('', { status: 200 })
      },
    })
    assert.equal(loopbackHit, true)

    const enabled = createHarness()
    await assert.rejects(() => enabled.provided.get('omnimuxOfficialSocial').putPresignedMedia({ uploadUrl: 'http://127.0.0.1:9999/obj', bytes: Buffer.from('x'), allowLoopbackHttp: true }))

    const disabledGate = createHarness(parseGateConfig({ official: { tools: { omnimux_accounts_list: false } } }))
    const disabledSeam = disabledGate.provided.get('omnimuxOfficialSocial')
    assert.throws(() => disabledSeam.setAccountMeta('101', { agent_usable: true }, { caller: 'ui' }))
  })
})
