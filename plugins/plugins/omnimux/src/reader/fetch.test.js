import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { OmnimuxError } from '../errors/omnimux-error.js'
import { DEFAULT_READER_TIMEOUT_MS, READER_GROUP, READER_MODEL, READER_UNAVAILABLE_MESSAGE, resolveReaderBaseUrl } from './client.js'
import { clipPageContent, fetchPage, normalizePageUrl } from './fetch.js'

describe('normalizePageUrl', () => {
  it('accepts http(s) and rejects everything else', () => {
    assert.equal(normalizePageUrl('https://example.com/a'), 'https://example.com/a')
    assert.equal(normalizePageUrl('http://example.com'), 'http://example.com/')
    assert.throws(
      () => normalizePageUrl('ftp://example.com'),
      (error) => error instanceof OmnimuxError && error.code === 'omnimux-invalid-request',
    )
    assert.throws(
      () => normalizePageUrl('not-a-url'),
      (error) => error instanceof OmnimuxError && error.code === 'omnimux-invalid-request',
    )
    assert.throws(
      () => normalizePageUrl(''),
      (error) => error instanceof OmnimuxError && error.code === 'omnimux-invalid-request',
    )
  })
})

describe('resolveReaderBaseUrl', () => {
  it('keeps /v1 and appends it when missing', () => {
    assert.equal(resolveReaderBaseUrl(undefined), 'https://api.omnimux.ai/v1')
    assert.equal(resolveReaderBaseUrl('https://api.omnimux.ai/v1/'), 'https://api.omnimux.ai/v1')
    assert.equal(resolveReaderBaseUrl('https://omnimux.ai'), 'https://omnimux.ai/v1')
  })
})

describe('fetchPage', () => {
  it('throws omnimux-unconfigured without a key', async () => {
    await assert.rejects(
      () => fetchPage({ env: {}, fetcher: async () => { throw new Error('no fetch') } }, { url: 'https://example.com' }),
      (error) => error instanceof OmnimuxError && error.code === 'omnimux-unconfigured',
    )
  })

  it('uses resolveApiKey when env has no key', async () => {
    const markdown = 'Title: Example Domain\n\n# Example Domain\n'
    const result = await fetchPage(
      {
        env: {},
        resolveApiKey: async () => 'sk-from-credentials',
        fetcher: async (_url, init) => {
          assert.match(String(init.headers.authorization), /^Bearer sk-from-credentials$/)
          return new Response(markdown, { status: 200 })
        },
      },
      { url: 'https://example.com' },
    )
    assert.equal(result.title, 'Example Domain')
    assert.equal(result.mode, 'live')
  })

  it('POSTs /v1/reader as JSON and parses text/plain markdown', async () => {
    /** @type {{ url?: string, init?: RequestInit }} */
    const seen = {}
    const markdown = 'Title: Example Domain\n\nURL Source: https://example.com/\n\n# Example Domain\n'
    const result = await fetchPage(
      {
        env: { OMNIMUX_API_KEY: 'sk-test', OMNIMUX_BASE_URL: 'https://api.omnimux.ai/v1' },
        fetcher: async (url, init) => {
          seen.url = String(url)
          seen.init = init
          return new Response(markdown, { status: 200, headers: { 'content-type': 'text/plain' } })
        },
      },
      { url: 'https://example.com' },
    )
    assert.equal(seen.url, 'https://api.omnimux.ai/v1/reader')
    assert.equal(seen.init.method, 'POST')
    assert.equal(READER_GROUP, 'data-reader')
    assert.equal(READER_MODEL, 'web-reader-v1')
    assert.equal(DEFAULT_READER_TIMEOUT_MS, 30_000)
    assert.equal(seen.init.headers['X-Omnimux-Group'], 'data-reader')
    assert.equal(JSON.parse(String(seen.init.body)).model, 'web-reader-v1')
    assert.equal(JSON.parse(String(seen.init.body)).url, 'https://example.com/')
    assert.match(String(seen.init.headers.authorization), /^Bearer sk-test$/)
    assert.deepEqual(result, {
      mode: 'live',
      model: 'web-reader-v1',
      url: 'https://example.com/',
      title: 'Example Domain',
      pageContent: markdown,
    })
  })

  const readerLimit = 2 * 1024 * 1024
  it('caps declared and streamed reader bytes and cancels each oversized response', async () => {
    for (const { status, declared } of [
      { status: 200, declared: String(readerLimit + 1) },
      { status: 200, declared: '64' },
      { status: 502 },
    ]) {
      let pulled = 0
      let cancelled = false
      const chunks = [Buffer.alloc(readerLimit, 0x61), Buffer.from('b')].values()
      const body = new ReadableStream({
        pull(controller) {
          const chunk = chunks.next()
          if (chunk.done) return controller.close()
          pulled++
          controller.enqueue(chunk.value)
        },
        cancel() { cancelled = true },
      }, { highWaterMark: 0 })
      const response = new Response(body, {
        status,
        headers: declared ? { 'content-length': declared } : undefined,
      })
      await assert.rejects(
        fetchPage(
          { env: {}, resolveApiKey: async () => 'reader-test-fixture', fetcher: async () => response },
          { url: 'https://example.com' },
        ),
        { name: 'OmnimuxError', code: 'payload-too-large', status: 413 },
      )
      assert.equal(cancelled, true)
      assert.equal(pulled, Number(declared) > readerLimit ? 0 : 2)
    }
  })

  it('accepts the exact byte limit before clipping markdown', async () => {
    const heading = 'Title: Sample Page\n\n'
    const markdown = heading + 'a'.repeat(readerLimit - Buffer.byteLength(heading))
    const result = await fetchPage(
      {
        env: {},
        resolveApiKey: async () => 'reader-test-fixture',
        fetcher: async () => new Response(markdown, { status: 200 }),
      },
      { url: 'https://example.com' },
    )
    assert.equal(result.title, 'Sample Page')
    assert.equal(result.truncated, true)
    assert.match(result.pageContent, /\[truncated\]$/)
  })

  it('maps JSON invalid_request to omnimux-invalid-request', async () => {
    await assert.rejects(
      () => fetchPage(
        {
          env: { OMNIMUX_API_KEY: 'sk-test' },
          fetcher: async () => Response.json({ error: 'invalid_request' }, { status: 500 }),
        },
        { url: 'https://example.com' },
      ),
      (error) => error instanceof OmnimuxError && error.code === 'omnimux-invalid-request',
    )
  })

  it('maps 401 to needs-omnimux', async () => {
    await assert.rejects(
      () => fetchPage(
        {
          env: { OMNIMUX_API_KEY: 'sk-test' },
          fetcher: async () => Response.json({ error: { message: 'Invalid token', type: 'invalid_request' } }, { status: 401 }),
        },
        { url: 'https://example.com' },
      ),
      (error) => error instanceof OmnimuxError && error.code === 'needs-omnimux',
    )
  })

  it('sets status 401 and retryable false on 401 needs-omnimux', async () => {
    await assert.rejects(
      () => fetchPage(
        {
          env: { OMNIMUX_API_KEY: 'sk-test' },
          fetcher: async () => Response.json({ error: { message: 'Invalid token', type: 'invalid_request' } }, { status: 401 }),
        },
        { url: 'https://example.com' },
      ),
      (error) => error instanceof OmnimuxError && error.code === 'needs-omnimux' && error.status === 401 && error.retryable === false,
    )
  })

  it('classifies a bodyless 401 by its HTTP status', async () => {
    await assert.rejects(
      fetchPage(
        {
          env: {},
          resolveApiKey: async () => 'reader-test-fixture',
          fetcher: async () => new Response(null, { status: 401 }),
        },
        { url: 'https://example.com' },
      ),
      { name: 'OmnimuxError', code: 'needs-omnimux', status: 401, retryable: false },
    )
  })

  it('maps 402 to quota-exceeded', async () => {
    await assert.rejects(
      () => fetchPage(
        {
          env: { OMNIMUX_API_KEY: 'sk-test' },
          fetcher: async () => Response.json({ error: { message: 'Payment required' } }, { status: 402 }),
        },
        { url: 'https://example.com' },
      ),
      (error) => error instanceof OmnimuxError && error.code === 'quota-exceeded' && error.status === 402 && error.retryable === false,
    )
  })

  it('maps 403 with quota evidence to quota-exceeded', async () => {
    await assert.rejects(
      () => fetchPage(
        {
          env: { OMNIMUX_API_KEY: 'sk-test' },
          fetcher: async () => Response.json({ error: { code: 'insufficient_user_quota', message: '预扣费额度失败' } }, { status: 403 }),
        },
        { url: 'https://example.com' },
      ),
      (error) => error instanceof OmnimuxError && error.code === 'quota-exceeded' && error.status === 403 && error.retryable === false,
    )
  })

  it('maps non-quota 403 to needs-omnimux while preserving diagnostic message', async () => {
    await assert.rejects(
      () => fetchPage(
        {
          env: { OMNIMUX_API_KEY: 'sk-test' },
          fetcher: async () => Response.json({ error: { message: '当前令牌无权访问分组 data-reader' } }, { status: 403 }),
        },
        { url: 'https://example.com' },
      ),
      (error) => error instanceof OmnimuxError
        && error.code === 'needs-omnimux'
        && error.status === 403
        && error.retryable === false
        && error.message.includes('无权访问分组 data-reader'),
    )
  })

  it('maps 503 distributor no-channel evidence to retryable CHANNEL_UNAVAILABLE', async () => {
    await assert.rejects(
      () => fetchPage(
        {
          env: { OMNIMUX_API_KEY: 'sk-test' },
          fetcher: async () => Response.json({
            error: {
              message: '当前分组 data-reader 下对于模型 jina-reader-v1 无可用渠道 (distributor)',
              type: 'new_api_error',
            },
          }, { status: 503 }),
        },
        { url: 'https://example.com' },
      ),
      (error) => error instanceof OmnimuxError
        && error.code === 'CHANNEL_UNAVAILABLE'
        && error.status === 503
        && error.retryable === true
        && error.message === READER_UNAVAILABLE_MESSAGE
        && !error.message.includes('模型')
        && !error.message.includes('换一个'),
    )
  })

  it('keeps generic 503 without channel evidence as omnimux-request-failed', async () => {
    await assert.rejects(
      () => fetchPage(
        {
          env: { OMNIMUX_API_KEY: 'sk-test' },
          fetcher: async () => Response.json({ error: { message: 'upstream gateway timeout' } }, { status: 503 }),
        },
        { url: 'https://example.com' },
      ),
      (error) => error instanceof OmnimuxError
        && error.code === 'omnimux-request-failed'
        && error.status === 503
        && error.message === 'upstream gateway timeout',
    )
  })

  it('guides callers to web_fetch with self-healing metadata on channel-unavailable responses', async () => {
    const channelCases = [
      {
        label: '503 distributor JSON',
        status: 503,
        makeResponse: () => Response.json({
          error: {
            message: '当前分组 data-reader 下对于模型 jina-reader-v1 无可用渠道 (distributor)',
            type: 'new_api_error',
          },
        }, { status: 503 }),
      },
      {
        label: '402 upstream vendor balance JSON',
        status: 402,
        makeResponse: () => Response.json({
          error: {
            type: 'apimart_error',
            message: '[token_id=12345] insufficient balance',
          },
        }, { status: 402 }),
      },
      {
        label: '503 plain text distributor message',
        status: 503,
        makeResponse: () => new Response('当前分组 data-reader 下模型 jina-reader-v1 无可用渠道 (distributor)', {
          status: 503,
          headers: { 'content-type': 'text/plain' },
        }),
      },
    ]

    for (const tc of channelCases) {
      await assert.rejects(
        () => fetchPage(
          {
            env: { OMNIMUX_API_KEY: 'sk-test' },
            fetcher: async () => tc.makeResponse(),
          },
          { url: 'https://example.com' },
        ),
        (error) => {
          assert.ok(error instanceof OmnimuxError, `${tc.label}: expected OmnimuxError`)
          assert.equal(error.code, 'CHANNEL_UNAVAILABLE', tc.label)
          assert.equal(error.status, tc.status, tc.label)
          assert.equal(error.retryable, true, tc.label)
          assert.equal(error.message, READER_UNAVAILABLE_MESSAGE, tc.label)
          assert.equal(error.message.includes('web_fetch'), true, `${tc.label}: message must guide callers to web_fetch`)
          assert.equal(error.message.includes('模型'), false, tc.label)
          assert.equal(error.message.includes('换一个'), false, tc.label)
          assert.equal(typeof error.remediation, 'string', `${tc.label}: remediation must be attached`)
          assert.equal(error.remediation.includes('web_fetch'), true, `${tc.label}: remediation must name web_fetch`)
          assert.equal(error.nextAction, 'web_fetch', tc.label)
          return true
        },
      )
    }

    const nonChannelCases = [
      { status: 401, code: 'needs-omnimux', body: { error: { message: 'Invalid token' } } },
      { status: 402, code: 'quota-exceeded', body: { error: { type: 'new_api_error', message: 'insufficient balance' } } },
      { status: 503, code: 'omnimux-request-failed', body: { error: { message: 'upstream gateway timeout' } } },
    ]
    for (const tc of nonChannelCases) {
      await assert.rejects(
        () => fetchPage(
          {
            env: { OMNIMUX_API_KEY: 'sk-test' },
            fetcher: async () => Response.json(tc.body, { status: tc.status }),
          },
          { url: 'https://example.com' },
        ),
        (error) => {
          assert.ok(error instanceof OmnimuxError)
          assert.equal(error.code, tc.code)
          assert.notEqual(error.nextAction, 'web_fetch')
          return true
        },
      )
    }
  })
})

describe('fetchPage timeout and abort', () => {
  it('throws omnimux-aborted immediately when signal is pre-aborted without invoking fetcher', async () => {
    let called = false
    const controller = new AbortController()
    controller.abort()
    await assert.rejects(
      () => fetchPage(
        {
          env: { OMNIMUX_API_KEY: 'sk-test' },
          fetcher: async () => {
            called = true
            return new Response('should not run', { status: 200 })
          },
        },
        { url: 'https://example.com' },
        { signal: controller.signal },
      ),
      (error) => error instanceof OmnimuxError && error.code === 'omnimux-aborted',
    )
    assert.equal(called, false)
  })

  it('aborts hanging reader requests with retryable omnimux-timeout', async () => {
    let sawSignal = null
    await assert.rejects(
      () => fetchPage(
        {
          env: { OMNIMUX_API_KEY: 'sk-test' },
          fetcher: (_url, init) => new Promise((_resolve, reject) => {
            sawSignal = init?.signal ?? null
            init?.signal?.addEventListener?.('abort', () => {
              reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }))
            }, { once: true })
          }),
        },
        { url: 'https://example.com' },
        { timeoutMs: 40 },
      ),
      (error) => error instanceof OmnimuxError && error.code === 'omnimux-timeout' && error.retryable === true,
    )
    assert.equal(sawSignal?.aborted, true)
  })
})

describe('clipPageContent', () => {
  it('marks overflow without dropping the prefix', () => {
    const huge = 'x'.repeat(120_001)
    const clipped = clipPageContent(huge)
    assert.equal(clipped.truncated, true)
    assert.match(clipped.pageContent, /\[truncated\]$/)
    assert.equal(clipped.pageContent.startsWith('x'.repeat(32)), true)
  })
})
