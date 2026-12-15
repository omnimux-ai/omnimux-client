import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { OmnimuxError } from '../errors/omnimux-error.js'
import { mountTweetWriter, TWEET_WRITER_CAPABILITY } from './mount.js'

describe('tweet-writer/mount', () => {
  it('provides tweetWriter seam without registering any chat agent tool', async () => {
    const provided = new Map()
    const registeredTools = []
    const ctx = {
      provide(name, api) {
        provided.set(name, api)
      },
      tools: {
        register(tool) {
          registeredTools.push(tool)
        },
      },
      get() {
        return undefined
      },
    }

    const fetcher = async (_url, init) => {
      if (init.method === 'POST') {
        return new Response(JSON.stringify({ task_id: 'xtw_mount', status: 'queued' }), { status: 200 })
      }
      return new Response(JSON.stringify({
        task_id: 'xtw_mount',
        status: 'succeeded',
        results: [{ item_id: 'item_1', mode: 'reply', lang: 'zh', status: 'succeeded', winner: '测试回复', candidates: [] }],
      }), { status: 200 })
    }

    mountTweetWriter(ctx, {
      fetcher,
      resolveApiKey: () => 'sk-mount-key',
    })

    assert.equal(registeredTools.length, 0)
    const service = provided.get('tweetWriter')
    assert.equal(typeof service?.generate, 'function')

    const out = await service.generate({ mode: 'reply', sourceText: '原推正文', lang: 'zh' })
    assert.equal(out.winner, '测试回复')
  })

  it('respects capability gate when omnimux_tweet_writer is disabled', async () => {
    const provided = new Map()
    const ctx = {
      provide(name, api) {
        provided.set(name, api)
      },
      get() {
        return undefined
      },
    }
    let fetchCalls = 0
    mountTweetWriter(ctx, {
      gate: { enabled: true, tools: { [TWEET_WRITER_CAPABILITY]: false } },
      fetcher: async () => {
        fetchCalls += 1
        return new Response('{}', { status: 200 })
      },
      resolveApiKey: () => 'sk-mount-key',
    })

    const service = provided.get('tweetWriter')
    assert.throws(
      () => service.generate({ mode: 'reply', sourceText: '原推正文', lang: 'zh' }),
      (err) => err instanceof OmnimuxError && err.code === 'capability-disabled',
    )
    assert.equal(fetchCalls, 0)
  })
})
