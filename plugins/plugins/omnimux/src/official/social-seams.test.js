import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { parseGateConfig } from '../gate/config.js'
import { mountOfficial } from './mount.js'
import { resolveSocialTarget } from './social-seams.js'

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
})
