import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { OmnimuxError } from '../errors/omnimux-error.js'
import { createOfficialClient } from './client.js'

describe('official client', () => {
  it('keeps a confirmed missing-channel reason and removes provider diagnostics', async () => {
    const client = createOfficialClient({
      siteBaseUrl: 'https://omnimux.ai', resolveApiKey: () => 'fixture-key', resolveAccess: async () => ({ token: '' }),
      fetcher: async () => ({ ok: false, status: 503, json: async () => ({ error: { message: '分组 auto 下模型 sample 无可用渠道（distributor） secret-diagnostic' } }) }),
    })
    await assert.rejects(() => client.withSk('/v1/chat/completions'),
      (error) => error.code === 'CHANNEL_UNAVAILABLE' && error.status === 503 && !error.message.includes('secret-diagnostic'))
  })

  it('withSk throws omnimux-unconfigured without a key', async () => {
    const client = createOfficialClient({
      siteBaseUrl: 'https://omnimux.ai',
      resolveApiKey: () => '',
      resolveAccess: async () => ({ token: '' }),
    })
    await assert.rejects(
      () => client.withSk('/v1/chat/completions', { method: 'POST', body: {} }),
      (error) => error instanceof OmnimuxError && error.code === 'omnimux-unconfigured',
    )
  })

  it('withPat throws needs-omnimux without a token', async () => {
    const client = createOfficialClient({
      siteBaseUrl: 'https://omnimux.ai',
      resolveApiKey: () => 'sk-x',
      resolveAccess: async () => {
        throw new OmnimuxError('needs-omnimux', 'sign in')
      },
    })
    await assert.rejects(
      () => client.withPat('/api/social/v1/accounts'),
      (error) => error instanceof OmnimuxError && error.code === 'needs-omnimux',
    )
  })

  it('refuses a secret-bearing payload', async () => {
    const client = createOfficialClient({
      siteBaseUrl: 'https://omnimux.ai',
      apiBaseUrl: 'https://api.omnimux.ai',
      resolveApiKey: () => 'sk-x',
      resolveAccess: async () => ({ token: 'pat-x', userId: 1 }),
      fetcher: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ access_token: 'pat-leaked' }),
      }),
    })
    await assert.rejects(
      () => client.withSk('/v1/models'),
      (error) => error instanceof OmnimuxError && error.code === 'omnimux-invalid-response',
    )
  })

  it('maps 401 to needs-omnimux', async () => {
    const client = createOfficialClient({
      siteBaseUrl: 'https://omnimux.ai',
      resolveApiKey: () => 'sk-x',
      resolveAccess: async () => ({ token: 'pat-x' }),
      fetcher: async () => ({
        ok: false,
        status: 401,
        json: async () => ({ error: 'unauthorized' }),
      }),
    })
    await assert.rejects(
      () => client.withSk('/v1/chat/completions', { method: 'POST', body: {} }),
      (error) => error instanceof OmnimuxError && error.code === 'needs-omnimux',
    )
  })

  it('maps withSk 402 to quota-exceeded', async () => {
    const client = createOfficialClient({
      siteBaseUrl: 'https://omnimux.ai',
      resolveApiKey: () => 'sk-x',
      resolveAccess: async () => ({ token: 'pat-x' }),
      fetcher: async () => ({ ok: false, status: 402, json: async () => ({ error: 'payment required' }) }),
    })
    await assert.rejects(() => client.withSk('/v1/models'), (error) => error instanceof OmnimuxError && error.code === 'quota-exceeded')
  })

  it('maps withSk 403 insufficient user quota to quota-exceeded', async () => {
    const client = createOfficialClient({
      siteBaseUrl: 'https://omnimux.ai',
      resolveApiKey: () => 'sk-x',
      resolveAccess: async () => ({ token: 'pat-x' }),
      fetcher: async () => ({ ok: false, status: 403, json: async () => ({ code: 'insufficient_user_quota' }) }),
    })
    await assert.rejects(() => client.withSk('/v1/models'), (error) => error instanceof OmnimuxError && error.code === 'quota-exceeded')
  })

  it('keeps an evidence-free withSk 403 as request-failed', async () => {
    const client = createOfficialClient({
      siteBaseUrl: 'https://omnimux.ai',
      resolveApiKey: () => 'sk-x',
      resolveAccess: async () => ({ token: 'pat-x' }),
      fetcher: async () => ({ ok: false, status: 403, json: async () => ({ error: 'forbidden' }) }),
    })
    await assert.rejects(() => client.withSk('/v1/models'), (error) => error instanceof OmnimuxError && error.code === 'omnimux-request-failed')
  })

  it('maps withPatRaw 402 to quota-exceeded', async () => {
    const client = createOfficialClient({
      siteBaseUrl: 'https://omnimux.ai',
      resolveApiKey: () => 'sk-x',
      resolveAccess: async () => ({ token: 'pat-x' }),
      fetcher: async () => ({ ok: false, status: 402 }),
    })
    await assert.rejects(() => client.withPatRaw('/api/media'), (error) => error instanceof OmnimuxError && error.code === 'quota-exceeded')
  })

  it('withSkSite calls the site origin with the gateway key', async () => {
    /** @type {any[]} */
    const seen = []
    const client = createOfficialClient({
      siteBaseUrl: 'https://omnimux.ai/',
      apiBaseUrl: 'https://api.omnimux.ai/v1/',
      resolveApiKey: () => ' sk-gateway ',
      resolveAccess: async () => ({ token: 'pat-x' }),
      fetcher: async (url, init) => {
        seen.push({ url, init })
        return { ok: true, status: 200, json: async () => ({ success: true, data: { file_id: 'f1' } }) }
      },
    })

    const json = await client.withSkSite('/api/v1/files/upload/stream', { method: 'POST', body: { a: 1 } })

    assert.deepEqual(json, { success: true, data: { file_id: 'f1' } })
    assert.equal(seen[0].url, 'https://omnimux.ai/api/v1/files/upload/stream')
    assert.equal(seen[0].init.headers.authorization, 'Bearer sk-gateway')
    assert.equal(seen[0].init.headers['content-type'], 'application/json')
    assert.equal(seen[0].init.body, JSON.stringify({ a: 1 }))
  })

  it('withSkSite passes a FormData body through as multipart', async () => {
    /** @type {any[]} */
    const seen = []
    const client = createOfficialClient({
      siteBaseUrl: 'https://omnimux.ai',
      resolveApiKey: () => 'sk-x',
      resolveAccess: async () => ({ token: 'pat-x' }),
      fetcher: async (url, init) => {
        seen.push({ url, init })
        return { ok: true, status: 200, json: async () => ({ success: true }) }
      },
    })

    const form = new FormData()
    form.append('file', new Blob([new Uint8Array([7])], { type: 'image/png' }), 'c.png')
    form.append('file_name', 'c.png')
    await client.withSkSite('/api/v1/files/upload/stream', { method: 'POST', body: form })

    assert.equal(seen[0].init.body, form)
    assert.equal('content-type' in seen[0].init.headers, false, 'fetch owns the multipart boundary header')
  })

  it('withSkSite reports the missing key like withSk', async () => {
    const client = createOfficialClient({
      siteBaseUrl: 'https://omnimux.ai',
      resolveApiKey: () => undefined,
      resolveAccess: async () => ({ token: 'pat-x' }),
    })
    await assert.rejects(
      () => client.withSkSite('/api/inspiration/v1/publish', { method: 'POST', body: {} }),
      (error) => error instanceof OmnimuxError && error.code === 'omnimux-unconfigured',
    )
  })

  it('preserves structured SOCIAL_SEAT_* conflict codes and 402 SOCIAL_SEAT_QUOTA metadata', async () => {
    const conflictCases = [
      { code: 'SOCIAL_SEAT_CAP', message: '社媒绑定席位已达上限，请先解绑一个账号' },
      { code: 'SOCIAL_SEAT_EXPIRED', message: '社媒绑定席位已过期，请续费或解绑' },
      { code: 'SOCIAL_SEAT_RENEW_LIMIT', message: '社媒绑定席位已达最长有效期上限', max_validity_days: 90 },
      { code: 'SOCIAL_SEAT_SWAP_LIMIT', message: '当前空席已达本周期跨号换绑上限' },
    ]
    for (const payload of conflictCases) {
      const client = createOfficialClient({
        siteBaseUrl: 'https://omnimux.ai',
        resolveApiKey: () => 'sk-x',
        resolveAccess: async () => ({ token: 'pat-x', userId: 7 }),
        fetcher: async () => ({ ok: false, status: 409, json: async () => ({ success: false, ...payload }) }),
      })
      await assert.rejects(
        () => client.withPat('/api/social/v1/posts', { method: 'POST', body: {} }),
        (error) => error instanceof OmnimuxError
          && error.code === payload.code
          && error.status === 409
          && error.message === payload.message
          && error.details?.code === payload.code
          && (payload.max_validity_days === undefined || error.details?.max_validity_days === payload.max_validity_days),
      )
    }

    const quotaClient = createOfficialClient({
      siteBaseUrl: 'https://omnimux.ai',
      resolveApiKey: () => 'sk-x',
      resolveAccess: async () => ({ token: 'pat-x', userId: 7 }),
      fetcher: async () => ({
        ok: false,
        status: 402,
        json: async () => ({
          success: false,
          code: 'SOCIAL_SEAT_QUOTA',
          message: '社媒绑定席位不足或余额不够',
          need_credits: 20,
        }),
      }),
    })
    await assert.rejects(
      () => quotaClient.withPat('/api/social/v1/accounts/12/renew?provider=tiktok_direct', { method: 'POST', body: {} }),
      (error) => error instanceof OmnimuxError
        && error.code === 'quota-exceeded'
        && error.status === 402
        && error.details?.code === 'SOCIAL_SEAT_QUOTA'
        && error.details?.need_credits === 20,
    )
  })

  it('sends official client version headers and rejects HTTP 426 / CLIENT_VERSION_TOO_OLD cleanly', async () => {
    const seenHeaders = []
    const client = createOfficialClient({
      siteBaseUrl: 'https://omnimux.ai',
      resolveApiKey: () => 'sk-x',
      resolveAccess: async () => ({ token: 'pat-x', userId: 7 }),
      fetcher: async (_url, init) => {
        seenHeaders.push(init.headers)
        return {
          ok: false,
          status: 426,
          json: async () => ({
            code: 'CLIENT_VERSION_TOO_OLD',
            minVersion: '0.2.0',
          }),
        }
      },
    })
    await assert.rejects(
      () => client.withSk('/v1/models'),
      (error) => error instanceof OmnimuxError
        && error.code === 'client-version-too-old'
        && error.status === 426
        && error.retryable === false
        && error.details?.minVersion === '0.2.0',
    )
    assert.equal(seenHeaders[0]['x-omnimux-client'], 'omnimux-hub')
    assert.ok(seenHeaders[0]['x-omnimux-client-version'])
  })

  it('marks HTTP 405 responses non-retryable with HTTP 405 status, detail extraction, and remediation', async () => {
    const envelopes = [
      { error: { message: 'Method Not Allowed' } },
      { message: 'Method Not Allowed' },
      { detail: 'Method Not Allowed' },
      { data: { detail: 'Method Not Allowed' } },
      {},
    ]
    for (const payload of envelopes) {
      const client = createOfficialClient({
        siteBaseUrl: 'https://site.example',
        apiBaseUrl: 'https://api.example',
        resolveApiKey: () => 'fixture-key',
        resolveAccess: async () => ({ token: '' }),
        fetcher: async () => ({
          ok: false,
          status: 405,
          json: async () => payload,
        }),
      })
      await assert.rejects(
        () => client.withSk('/v1/chat/completions', { method: 'POST', body: { model: 'x-search', keyword: 'sample' } }),
        (error) => error instanceof OmnimuxError
          && error.code === 'omnimux-request-failed'
          && error.status === 405
          && error.retryable === false
          && error.message.includes('Method Not Allowed')
          && error.message.includes('HTTP 405')
          && typeof error.remediation === 'string'
          && /HTTP 405/i.test(error.remediation)
          && /do not retry/i.test(error.remediation),
      )
    }

    const nestedDetailClient = createOfficialClient({
      siteBaseUrl: 'https://site.example',
      apiBaseUrl: 'https://api.example',
      resolveApiKey: () => 'fixture-key',
      resolveAccess: async () => ({ token: '' }),
      fetcher: async () => ({
        ok: false,
        status: 422,
        json: async () => ({ detail: { message: 'missing keyword parameter' } }),
      }),
    })
    await assert.rejects(
      () => nestedDetailClient.withSk('/v1/chat/completions', { method: 'POST', body: { model: 'x-search' } }),
      (error) => error instanceof OmnimuxError
        && error.status === 422
        && error.message === 'missing keyword parameter',
    )

    // Substring digits containing "405" must still append "(HTTP 405)"
    const digitClient = createOfficialClient({
      siteBaseUrl: 'https://site.example',
      apiBaseUrl: 'https://api.example',
      resolveApiKey: () => 'fixture-key',
      resolveAccess: async () => ({ token: '' }),
      fetcher: async () => ({
        ok: false,
        status: 405,
        json: async () => ({ message: 'request id 14059 Method Not Allowed' }),
      }),
    })
    await assert.rejects(
      () => digitClient.withSk('/v1/chat/completions', { method: 'POST', body: { model: 'x-search' } }),
      (error) => error instanceof OmnimuxError
        && error.status === 405
        && error.retryable === false
        && error.message.includes('HTTP 405')
        && error.message.includes('14059'),
    )

    // pickErrorMessage skips arrays, whitespace-only/object nested fields, and keeps plain-object fallback
    const edgeCases = [
      { body: { error: { message: '   ', code: 'real_code' } }, expected: 'real_code' },
      { body: { error: { message: { nested: true }, type: 'bad_req' } }, expected: 'bad_req' },
      { body: { detail: [{ msg: 'ignored' }], message: 'fallback message' }, expected: 'fallback message' },
      { body: { detail: [], error: 'from error' }, expected: 'from error' },
      { body: { error: { extra_flag: 1 } }, expected: '{"extra_flag":1}' },
    ]
    for (const edge of edgeCases) {
      const edgeClient = createOfficialClient({
        siteBaseUrl: 'https://site.example',
        apiBaseUrl: 'https://api.example',
        resolveApiKey: () => 'fixture-key',
        resolveAccess: async () => ({ token: '' }),
        fetcher: async () => ({ ok: false, status: 400, json: async () => edge.body }),
      })
      await assert.rejects(
        () => edgeClient.withSk('/v1/chat/completions', { method: 'POST', body: {} }),
        (error) => error instanceof OmnimuxError && error.message === edge.expected,
      )
    }
  })
})
