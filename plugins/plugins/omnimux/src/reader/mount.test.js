import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { parseGateConfig } from '../gate/config.js'
import { apply } from '../index.js'
import { OmnimuxError } from '../errors/omnimux-error.js'
import { objectParams, JSON_TOOL_OUTPUT, rethrow } from '../tools/schema.js'
import { READER_UNAVAILABLE_MESSAGE } from './client.js'
import { mountReader } from './mount.js'

describe('mountReader', () => {
  it('registers omnimux_page_fetch when official.mount is true and gate is enabled', () => {
    const names = []
    mountReader(
      { tools: { register(tool) { names.push(tool.name) } } },
      { hub: { official: { mount: true }, gate: parseGateConfig(undefined) }, objectParams, jsonOut: JSON_TOOL_OUTPUT, rethrow },
    )
    assert.deepEqual(names, ['omnimux_page_fetch'])
  })

  it('skips when official.mount is false', () => {
    const names = []
    mountReader(
      { tools: { register(tool) { names.push(tool.name) } } },
      { hub: { official: { mount: false }, gate: parseGateConfig(undefined) }, objectParams, jsonOut: JSON_TOOL_OUTPUT, rethrow },
    )
    assert.deepEqual(names, [])
  })

  it('skips when gate.tools.omnimux_page_fetch is false', () => {
    const names = []
    mountReader(
      { tools: { register(tool) { names.push(tool.name) } } },
      { hub: { official: { mount: true }, gate: parseGateConfig({ tools: { omnimux_page_fetch: false } }) }, objectParams, jsonOut: JSON_TOOL_OUTPUT, rethrow },
    )
    assert.deepEqual(names, [])
  })

  it('execute without a key throws omnimux-unconfigured', async () => {
    const tools = {}
    const previousKey = process.env.OMNIMUX_API_KEY
    const previousToken = process.env.OMNIMUX_TOKEN
    delete process.env.OMNIMUX_API_KEY
    delete process.env.OMNIMUX_TOKEN
    try {
      mountReader(
        { tools: { register(tool) { tools[tool.name] = tool } } },
        {
          hub: { official: { mount: true }, gate: parseGateConfig(undefined) },
          env: {},
          objectParams,
          jsonOut: JSON_TOOL_OUTPUT,
          rethrow,
        },
      )
      await assert.rejects(
        () => tools.omnimux_page_fetch.execute({ url: 'https://example.com' }),
        (error) => error instanceof OmnimuxError && error.code === 'omnimux-unconfigured',
      )
    } finally {
      if (previousKey === undefined) delete process.env.OMNIMUX_API_KEY
      else process.env.OMNIMUX_API_KEY = previousKey
      if (previousToken === undefined) delete process.env.OMNIMUX_TOKEN
      else process.env.OMNIMUX_TOKEN = previousToken
    }
  })

  it('execute sends X-Omnimux-Group data-reader and propagates classified OmnimuxError codes', async () => {
    const cases = [
      {
        status: 402,
        body: { error: { message: 'Insufficient balance' } },
        expectedCode: 'quota-exceeded',
        expectedRetryable: false,
      },
      {
        status: 403,
        body: { error: { code: 'insufficient_user_quota', message: 'quota exhausted' } },
        expectedCode: 'quota-exceeded',
        expectedRetryable: false,
      },
      {
        status: 403,
        body: { error: { message: 'forbidden for group data-reader' } },
        expectedCode: 'needs-omnimux',
        expectedRetryable: false,
        expectedMessage: 'forbidden for group data-reader',
      },
      {
        status: 503,
        body: { error: { message: '当前分组 data-reader 下模型 jina-reader-v1 无可用渠道 (distributor)' } },
        expectedCode: 'CHANNEL_UNAVAILABLE',
        expectedRetryable: true,
        expectedMessage: READER_UNAVAILABLE_MESSAGE,
      },
    ]

    for (const tc of cases) {
      let pageFetchTool = null
      let seenGroup = ''
      mountReader(
        { tools: { register(tool) { pageFetchTool = tool } } },
        {
          hub: { official: { mount: true }, gate: parseGateConfig(undefined) },
          env: { OMNIMUX_API_KEY: 'sk-test' },
          fetcher: async (_url, init) => {
            seenGroup = String(init?.headers?.['X-Omnimux-Group'] || '')
            return Response.json(tc.body, { status: tc.status })
          },
          objectParams,
          jsonOut: JSON_TOOL_OUTPUT,
          rethrow,
        },
      )
      assert.equal(pageFetchTool?.name, 'omnimux_page_fetch')
      await assert.rejects(
        () => pageFetchTool.execute({ url: 'https://example.com' }),
        (error) => error instanceof OmnimuxError
          && error.code === tc.expectedCode
          && error.status === tc.status
          && error.retryable === tc.expectedRetryable
          && (!tc.expectedMessage || error.message.includes(tc.expectedMessage)),
      )
      assert.equal(seenGroup, 'data-reader')
    }
  })

  it('forwards exec signal and timeoutMs through the pageFetch seam', async () => {
    const provided = new Map()
    let seenSignal = null
    const controller = new AbortController()
    mountReader(
      {
        tools: { register() {} },
        provide(name, value) { provided.set(name, value) },
      },
      {
        hub: { official: { mount: true }, gate: parseGateConfig(undefined) },
        env: { OMNIMUX_API_KEY: 'sk-test' },
        fetcher: (_url, init) => new Promise((_resolve, reject) => {
          seenSignal = init?.signal ?? null
          init?.signal?.addEventListener?.('abort', () => {
            reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }))
          }, { once: true })
        }),
        objectParams,
        jsonOut: JSON_TOOL_OUTPUT,
        rethrow,
      },
    )
    const seam = provided.get('pageFetch')
    assert.equal(typeof seam?.fetch, 'function')
    await assert.rejects(
      () => seam.fetch({ url: 'https://example.com' }, { signal: controller.signal, timeoutMs: 35 }),
      (error) => error instanceof OmnimuxError && error.code === 'omnimux-timeout',
    )
    assert.equal(seenSignal?.aborted, true)
  })

  it('propagates web_fetch fallback guidance and remediation on CHANNEL_UNAVAILABLE through omnimux_page_fetch', async () => {
    let pageFetchTool = null
    mountReader(
      { tools: { register(tool) { pageFetchTool = tool } } },
      {
        hub: { official: { mount: true }, gate: parseGateConfig(undefined) },
        env: { OMNIMUX_API_KEY: 'sk-test' },
        fetcher: async () => Response.json({
          error: {
            message: '当前分组 data-reader 下模型 jina-reader-v1 无可用渠道 (distributor)',
            type: 'new_api_error',
          },
        }, { status: 503 }),
        objectParams,
        jsonOut: JSON_TOOL_OUTPUT,
        rethrow,
      },
    )
    assert.equal(pageFetchTool?.name, 'omnimux_page_fetch')
    await assert.rejects(
      () => pageFetchTool.execute({ url: 'https://example.com' }),
      (error) => {
        assert.ok(error instanceof OmnimuxError)
        assert.equal(error.code, 'CHANNEL_UNAVAILABLE')
        assert.equal(error.status, 503)
        assert.equal(error.retryable, true)
        assert.equal(error.message.includes('web_fetch'), true)
        assert.equal(error.message.includes('模型'), false)
        assert.equal(typeof error.remediation, 'string')
        assert.equal(error.remediation.includes('web_fetch'), true)
        assert.equal(error.nextAction, 'web_fetch')
        return true
      },
    )
  })
})

describe('apply registers reader with official tools', () => {
  it('includes omnimux_page_fetch by default', () => {
    const names = []
    apply({
      tools: { register(tool) { names.push(tool.name) } },
      provide() {},
      get() { return undefined },
    })
    assert.ok(names.includes('omnimux_page_fetch'))
    assert.ok(names.includes('omnimux_social_data'))
  })

  it('execute resolves OMNIMUX_API_KEY from credentials when env is empty', async () => {
    const tools = {}
    const previousKey = process.env.OMNIMUX_API_KEY
    const previousToken = process.env.OMNIMUX_TOKEN
    delete process.env.OMNIMUX_API_KEY
    delete process.env.OMNIMUX_TOKEN
    const markdown = 'Title: Example Domain\n\n# Example Domain\n'
    try {
      apply({
        tools: { register(tool) { tools[tool.name] = tool } },
        provide() {},
        get(name) {
          if (name !== 'credentials') return undefined
          return {
            resolve: async (ref) => (ref === 'OMNIMUX_API_KEY' ? { value: 'sk-yaml', source: 'file' } : undefined),
          }
        },
      })
      const originalFetch = globalThis.fetch
      globalThis.fetch = async (_url, init) => {
        assert.match(String(init.headers.authorization), /^Bearer sk-yaml$/)
        assert.equal(init.headers['X-Omnimux-Group'], 'data-reader')
        return new Response(markdown, { status: 200 })
      }
      try {
        const result = await tools.omnimux_page_fetch.execute({ url: 'https://example.com' })
        assert.equal(result.title, 'Example Domain')
        assert.equal(result.mode, 'live')
      } finally {
        globalThis.fetch = originalFetch
      }
    } finally {
      if (previousKey === undefined) delete process.env.OMNIMUX_API_KEY
      else process.env.OMNIMUX_API_KEY = previousKey
      if (previousToken === undefined) delete process.env.OMNIMUX_TOKEN
      else process.env.OMNIMUX_TOKEN = previousToken
    }
  })

  it('omits omnimux_page_fetch when official.mount is false', () => {
    const names = []
    apply({
      tools: { register(tool) { names.push(tool.name) } },
      provide() {},
      get() { return undefined },
    }, { official: { mount: false } })
    assert.equal(names.includes('omnimux_page_fetch'), false)
    assert.ok(names.includes('omnimux_text_complete'))
  })
})
