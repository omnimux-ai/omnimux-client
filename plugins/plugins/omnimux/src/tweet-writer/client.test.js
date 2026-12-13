import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { OmnimuxError } from '../errors/omnimux-error.js'
import {
  DEFAULT_GATEWAY_ORIGIN,
  FORBIDDEN_SCRAPE_FIELDS,
  resolveGatewayOrigin,
  runTweetWriterJob,
  validateTweetWriterInput,
} from './client.js'

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

describe('tweet-writer/client', () => {
  it('resolveGatewayOrigin strips trailing /v1 and slashes', () => {
    assert.equal(resolveGatewayOrigin({}), DEFAULT_GATEWAY_ORIGIN)
    assert.equal(resolveGatewayOrigin({ OMNIMUX_BASE_URL: 'https://gw.example.com/v1/' }), 'https://gw.example.com')
    assert.equal(resolveGatewayOrigin({ OMNIMUX_BASE_URL: 'https://gw.example.com/v1' }), 'https://gw.example.com')
    assert.equal(resolveGatewayOrigin({ OMNIMUX_BASE_URL: 'https://gw.example.com/' }), 'https://gw.example.com')
  })

  it('validateTweetWriterInput rejects forbidden URL fields and unknown keys', () => {
    for (const field of FORBIDDEN_SCRAPE_FIELDS) {
      assert.throws(
        () => validateTweetWriterInput({ mode: 'reply', sourceText: 'hello', lang: 'en', [field]: 'https://x.com/a/1' }),
        (err) => err instanceof OmnimuxError && err.code === 'omnimux-invalid-request',
      )
      assert.throws(
        () => validateTweetWriterInput({ mode: 'reply', sourceText: 'hello', lang: 'en', [field.toUpperCase()]: 'https://x.com/a/1' }),
        (err) => err instanceof OmnimuxError && err.code === 'omnimux-invalid-request',
      )
    }

    assert.throws(
      () => validateTweetWriterInput({ mode: 'reply', sourceText: 'hello', lang: 'zh', style: 'witty' }),
      (err) => err instanceof OmnimuxError && err.code === 'omnimux-invalid-request',
    )
    assert.throws(
      () => validateTweetWriterInput({ mode: 'compose', sourceText: 'hello', lang: 'zh' }),
      (err) => err instanceof OmnimuxError && err.code === 'omnimux-invalid-request',
    )
    assert.throws(
      () => validateTweetWriterInput({ mode: 'remake', sourceText: '   ', lang: 'zh' }),
      (err) => err instanceof OmnimuxError && err.code === 'omnimux-invalid-request',
    )
    assert.throws(
      () => validateTweetWriterInput({ mode: 'remake', sourceText: 'x'.repeat(4001), lang: 'zh' }),
      (err) => err instanceof OmnimuxError && err.code === 'omnimux-invalid-request',
    )
    assert.throws(
      () => validateTweetWriterInput({ mode: 'reply', sourceText: 'ok', lang: 'zh', spark: 's'.repeat(501) }),
      (err) => err instanceof OmnimuxError && err.code === 'omnimux-invalid-request',
    )
    assert.throws(
      () => validateTweetWriterInput({ mode: 'reply', sourceText: 'ok', lang: 'zh', idempotencyKey: 'bad\nkey' }),
      (err) => err instanceof OmnimuxError && err.code === 'omnimux-invalid-request',
    )
  })

  it('submits to /x-tweet-writer/v1/jobs, polls queued -> running -> succeeded, and omits spark when unset', async () => {
    const calls = []
    let queryCount = 0
    const fetcher = async (url, init) => {
      calls.push({ url, method: init.method, headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined })
      if (init.method === 'POST') {
        return jsonResponse({ task_id: 'xtw_123', status: 'queued', created_at: 1000, usage: { item_count: 0, failed_count: 0, rank_enabled: true } })
      }
      queryCount += 1
      if (queryCount === 1) {
        return jsonResponse({ task_id: 'xtw_123', status: 'running', results: [] })
      }
      return jsonResponse({
        task_id: 'xtw_123',
        status: 'succeeded',
        usage: { item_count: 1, failed_count: 0, rank_enabled: true },
        results: [
          {
            item_id: 'item_1',
            mode: 'remake',
            lang: 'zh',
            status: 'succeeded',
            extracted_spark: '验证机制比多代理数量重要',
            winner: '少堆几个没测试的代理，先补一条真实验收。',
            candidates: [
              { index: 1, text: '少堆几个没测试的代理，先补一条真实验收。', rank_scores: { total: 88.5 } },
              { index: 2, text: '候选二', rank_scores: { total: 75 } },
            ],
            similarity_check: { score: 0.21, threshold: 0.4, passed: true },
          },
        ],
      })
    }

    const res = await runTweetWriterJob(
      {
        fetcher,
        env: { OMNIMUX_BASE_URL: 'https://gw.example.com/v1' },
        resolveApiKey: async () => 'sk-test-key',
        pollDelaysMs: [1, 1],
      },
      { mode: 'remake', sourceText: '原帖正文', lang: 'zh', candidateCount: 3, enableRank: true, idempotencyKey: 'tw_1' },
    )

    assert.equal(calls.length, 3)
    assert.equal(calls[0].url, 'https://gw.example.com/x-tweet-writer/v1/jobs')
    assert.equal(calls[0].headers.authorization, 'Bearer sk-test-key')
    assert.equal(calls[0].body.model, 'x-tweet-writer')
    assert.equal(calls[0].body.idempotency_key, 'tw_1')
    assert.equal('spark' in calls[0].body.items[0], false)
    assert.equal(calls[1].url, 'https://gw.example.com/x-tweet-writer/v1/jobs/xtw_123')

    assert.equal(res.taskId, 'xtw_123')
    assert.equal(res.winner, '少堆几个没测试的代理，先补一条真实验收。')
    assert.equal(res.extractedSpark, '验证机制比多代理数量重要')
    assert.equal(res.candidateCount, 2)
    assert.equal(res.topScore, 88.5)
    assert.equal(res.similarityScore, 0.21)
  })

  it('always issues at least one GET even when idempotent POST returns terminal status', async () => {
    const methods = []
    const fetcher = async (_url, init) => {
      methods.push(init.method)
      if (init.method === 'POST') {
        return jsonResponse({ task_id: 'xtw_idem', status: 'succeeded', created_at: 1000 })
      }
      return jsonResponse({
        task_id: 'xtw_idem',
        status: 'succeeded',
        results: [{ item_id: 'item_1', mode: 'reply', lang: 'zh', status: 'succeeded', winner: '幂等复放结果', candidates: [] }],
      })
    }

    const res = await runTweetWriterJob(
      { fetcher, resolveApiKey: () => 'sk-test-key', pollDelaysMs: [1] },
      { mode: 'reply', sourceText: '原推正文', lang: 'zh', spark: '补充工程反例' },
    )
    assert.deepEqual(methods, ['POST', 'GET'])
    assert.equal(res.winner, '幂等复放结果')
  })

  it('maps auth, quota, similarity rejection, timeout, cancellation, and secret leakage accurately', async () => {
    await assert.rejects(
      () => runTweetWriterJob(
        { fetcher: async () => jsonResponse({ error: { message: 'unauthorized' } }, 401), resolveApiKey: () => 'sk-test' },
        { mode: 'reply', sourceText: 'hi', lang: 'en' },
      ),
      (err) => err instanceof OmnimuxError && err.code === 'needs-omnimux',
    )

    await assert.rejects(
      () => runTweetWriterJob(
        { fetcher: async () => jsonResponse({ error: { message: 'insufficient user quota' } }, 402), resolveApiKey: () => 'sk-test' },
        { mode: 'reply', sourceText: 'hi', lang: 'en' },
      ),
      (err) => err instanceof OmnimuxError && err.code === 'quota-exceeded',
    )

    await assert.rejects(
      () => runTweetWriterJob(
        { fetcher: async () => jsonResponse({}), resolveApiKey: () => undefined },
        { mode: 'reply', sourceText: 'hi', lang: 'en' },
      ),
      (err) => err instanceof OmnimuxError && err.code === 'omnimux-unconfigured',
    )

    await assert.rejects(
      () => runTweetWriterJob(
        {
          fetcher: async (_url, init) => init.method === 'POST'
            ? jsonResponse({ task_id: 'xtw_sim', status: 'queued' })
            : jsonResponse({
              task_id: 'xtw_sim',
              status: 'failed',
              error: 'All remake candidates exceeded originality similarity threshold.',
              results: [{ item_id: 'item_1', status: 'failed', error: 'All remake candidates exceeded originality similarity threshold.' }],
            }),
          resolveApiKey: () => 'sk-test',
          pollDelaysMs: [1],
        },
        { mode: 'remake', sourceText: 'hi', lang: 'en' },
      ),
      (err) => err instanceof OmnimuxError && err.code === 'tweet-writer-similarity-rejected',
    )

    await assert.rejects(
      () => runTweetWriterJob(
        {
          fetcher: async (_url, init) => init.method === 'POST'
            ? jsonResponse({ task_id: 'xtw_slow', status: 'queued' })
            : jsonResponse({ task_id: 'xtw_slow', status: 'running' }),
          resolveApiKey: () => 'sk-test',
          timeoutMs: 25,
          pollDelaysMs: [10],
        },
        { mode: 'reply', sourceText: 'hi', lang: 'zh' },
      ),
      (err) => err instanceof OmnimuxError && err.code === 'tweet-writer-timeout',
    )

    const ac = new AbortController()
    let polls = 0
    await assert.rejects(
      () => runTweetWriterJob(
        {
          fetcher: async (_url, init) => {
            if (init.method === 'POST') return jsonResponse({ task_id: 'xtw_abort', status: 'queued' })
            polls += 1
            ac.abort()
            return jsonResponse({ task_id: 'xtw_abort', status: 'running' })
          },
          resolveApiKey: () => 'sk-test',
          pollDelaysMs: [20],
        },
        { mode: 'reply', sourceText: 'hi', lang: 'zh' },
        { signal: ac.signal },
      ),
      (err) => err instanceof OmnimuxError && err.code === 'cancelled',
    )
    assert.equal(polls, 1)

    await assert.rejects(
      () => runTweetWriterJob(
        {
          fetcher: async () => jsonResponse({ task_id: 'xtw_leak', leak: 'sk-secretvalue123456' }),
          resolveApiKey: () => 'sk-test',
        },
        { mode: 'reply', sourceText: 'hi', lang: 'zh' },
      ),
      (err) => err instanceof OmnimuxError && err.code === 'omnimux-invalid-response',
    )
  })
})
