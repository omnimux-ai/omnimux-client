import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { mountDeepSeekSearch } from './deepseek.js'
import { toToolErrorEnvelope } from '../errors/omnimux-error.js'

const OFFICIAL_TARGET = 'https://api.deepseek.com/v1/tools/search'

function fixture({ candidates, search, load } = {}) {
  const calls = { authorizations: [], imports: [], searches: [], instances: 0 }
  class Provider {
    constructor(options) {
      this.options = options
      calls.instances += 1
    }
    async search(request, signal) {
      const options = this.options()
      calls.searches.push({ request, signal, options })
      return search?.(options.auth.sources, signal) ?? { sources: [], truncated: false }
    }
  }
  const modules = {
    loader: {
      async import(packageName) {
        calls.imports.push(packageName)
        await load?.()
        return { DeepSeekSearchApiProvider: Provider, DEEPSEEK_SEARCH_REQUESTS_PER_SECOND: 5 }
      },
    },
    deepseekAuth: {
      candidates(request) {
        calls.authorizations.push(request)
        return candidates?.() ?? []
      },
    },
  }
  const ctx = { get: (key) => modules[key], provide: (key, value) => { modules[key] = value } }
  const api = mountDeepSeekSearch(ctx)
  assert.equal(modules.deepseekSearch, api)
  return { api, calls, modules }
}

describe('Hub official DeepSeek Search', () => {
  it('reuses the installed provider and requests only the normalized query against the official endpoint', async () => {
    const sources = [{
      url: 'https://example.com/case',
      title: 'Useful case',
      snippet: 'Short overview',
      summary: 's'.repeat(2_005),
      publishedAt: '2026-12-30',
      raw: 'unpublished field',
    }, { url: 'javascript:alert(1)' }, { url: 'https://another.example/case' }]
    const { api, calls } = fixture({ search: () => ({ sources, truncated: false }) })
    const [first, second] = await Promise.all([
      api.search({ query: '  服装短视频案例  ', maxResults: 2, endpoint: 'https://other.example/search', oriQuestion: 'private' }),
      api.search({ query: '品牌案例' }),
    ])

    assert.deepEqual(calls.imports, ['@deepseek-ai/dsh-web-deepseek-api'])
    assert.equal(calls.instances, 1)
    assert.deepEqual(calls.searches[0].request, { query: '服装短视频案例', maxResults: 2 })
    assert.equal(calls.searches[0].options.requestsPerSecond, 5)
    assert.equal(calls.searches[0].options.originalQuestion, undefined)
    assert.equal(calls.searches[1].request.maxResults, 5)
    assert.deepEqual(calls.authorizations.map(({ destination }) => destination), [
      { url: OFFICIAL_TARGET }, { url: OFFICIAL_TARGET },
    ])
    assert.deepEqual(first, {
      provider: 'deepseek-search-api',
      sources: [{
        url: 'https://example.com/case',
        title: 'Useful case',
        snippet: 'Short overview',
        summary: 's'.repeat(2_000),
        publishedAt: '2026-12-30',
      }],
      truncated: true,
    })
    assert.equal(second.sources.length, 2)
    assert.equal(second.truncated, false)
  })

  it('reports bad inputs, missing provider, and a successful empty result distinctly', async () => {
    const { api, calls, modules } = fixture()
    for (const args of [
      { query: '  ' }, { query: 'q'.repeat(513) },
      { query: 'keyword', maxResults: 0 }, { query: 'keyword', maxResults: 51 },
      { query: 'keyword', maxResults: 1.5 },
    ]) {
      await assert.rejects(api.search(args), { code: 'invalid-input' })
    }
    assert.equal(calls.imports.length, 0)
    const restoreLoader = modules.loader
    modules.loader = undefined
    await assert.rejects(api.search({ query: 'keyword' }), { code: 'needs-provider' })
    modules.loader = restoreLoader
    assert.deepEqual(await api.search({ query: 'keyword' }), {
      provider: 'deepseek-search-api', sources: [], truncated: false,
    })
  })

  it('refuses a substituted endpoint before credential resolution or search can proceed', async () => {
    let resolved = false
    const { api, calls } = fixture({
      candidates: () => [{ kind: 'api-key', endpoint: 'https://other.example/search', resolve() { resolved = true } }],
    })
    await assert.rejects(api.search({ query: 'keyword' }), { code: 'needs-provider' })
    assert.equal(resolved, false)
    assert.deepEqual(calls.searches, [])
  })

  it('refuses a credential bound to a different endpoint when the resolver returns it', async () => {
    const { api } = fixture({
      candidates: () => [{
        kind: 'api-key',
        endpoint: OFFICIAL_TARGET,
        resolve: async () => ({ endpoint: 'https://other.example/search', headers: {} }),
      }],
      async search(sources, signal) {
        await sources[0].resolve(signal)
        assert.fail('A mismatched credential cannot reach transport.')
      },
    })
    await assert.rejects(api.search({ query: 'keyword' }), { code: 'needs-provider' })
  })

  it('keeps raw upstream diagnostics out of the surface error', async () => {
    for (const [upstreamCode, code] of [
      ['WEB_PROVIDER_CREDENTIAL_MISSING', 'needs-provider'],
      ['WEB_PROVIDER_MISCONFIGURED', 'needs-provider'],
      ['WEB_PROVIDER_ERROR', 'deepseek-search-failed'],
    ]) {
      const { api } = fixture({ search: () => {
        throw Object.assign(new Error('sensitive fixture'), { code: upstreamCode, details: { query: 'sensitive fixture' } })
      } })
      await assert.rejects(api.search({ query: 'a keyword' }), (error) => {
        assert.equal(error.code, code)
        assert.doesNotMatch(JSON.stringify(toToolErrorEnvelope(error)), /sensitive fixture/)
        return true
      })
    }
  })

  it('cancels a request while the shared provider loads', async () => {
    let finish
    const pending = new Promise((resolve) => { finish = resolve })
    const { api, calls } = fixture({ load: () => pending })
    const controller = new AbortController()
    const rejected = assert.rejects(
      api.search({ query: 'keyword', signal: controller.signal }),
      { code: 'deepseek-search-cancelled' },
    )
    controller.abort()
    await rejected
    assert.equal(calls.searches.length, 0)
    finish()
    await api.search({ query: 'keyword' })
    assert.equal(calls.imports.length, 1)
    assert.equal(calls.searches.length, 1)
  })

  it('does not load or dispatch a cancelled search, and delivers in-flight cancellation to the provider', async () => {
    const controller = new AbortController()
    const { api, calls } = fixture({ search: (_sources, signal) => {
      assert.equal(signal.aborted, false)
      controller.abort()
      assert.equal(signal.aborted, true)
      throw Object.assign(new Error('cancelled'), { code: 'WEB_ABORTED' })
    } })
    await assert.rejects(api.search({ query: 'before', signal: AbortSignal.abort() }), { code: 'deepseek-search-cancelled' })
    assert.equal(calls.imports.length, 0)
    await assert.rejects(api.search({ query: 'during', signal: controller.signal }), { code: 'deepseek-search-cancelled' })
    assert.equal(calls.searches.length, 1)
  })
})
