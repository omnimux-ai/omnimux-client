import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  EXTRA_INTERNAL_HOST_SUFFIXES,
  isHttpsSyntheticProxyAllowed,
  isPublicDomainForProxy,
  matchesNoProxy,
  resolveEnvProxyForUrl,
} from './proxy-policy.js'

describe('proxy-policy - domain eligibility', () => {
  it('allows multi-label public domains for HTTPS/WSS Fake-IP only', () => {
    for (const host of [
      'www.lorealparisusa.com',
      'shop.example.com',
      'cdn-1.brand.co.uk',
      'sub.example.com.',
    ]) {
      assert.equal(isPublicDomainForProxy(host), true, host)
      assert.equal(isHttpsSyntheticProxyAllowed('https:', host), true, `https ${host}`)
      assert.equal(isHttpsSyntheticProxyAllowed('wss:', host), true, `wss ${host}`)
      assert.equal(isHttpsSyntheticProxyAllowed('http:', host), false, `http ${host}`)
      assert.equal(isHttpsSyntheticProxyAllowed('ws:', host), false, `ws ${host}`)
    }
  })

  it('blocks literal IPs, single-label names, internal suffixes, and numeric TLDs', () => {
    const blocked = [
      '',
      'localhost',
      'router',
      'nas',
      '127.0.0.1',
      '198.18.56.154',
      '93.184.216.34',
      '[2606:4700::1111]',
      'metadata.google.internal',
      'printer.local',
      'db.localdomain',
      'api.internal',
      'gateway.home.arpa',
      'bad..example.com',
      'host.1234',
      ...EXTRA_INTERNAL_HOST_SUFFIXES.map((suffix) => `svc${suffix}`),
    ]
    for (const host of blocked) {
      assert.equal(isPublicDomainForProxy(host), false, `expected blocked: ${host}`)
      assert.equal(isHttpsSyntheticProxyAllowed('https:', host), false, `expected https blocked: ${host}`)
    }
  })
})

describe('proxy-policy - environment proxy resolution', () => {
  it('prefers lowercase proxy vars and always bypasses loopback/private hosts', () => {
    const env = {
      https_proxy: 'http://127.0.0.1:7890',
      HTTPS_PROXY: 'http://127.0.0.1:9999',
      http_proxy: 'http://127.0.0.1:7891',
      HTTP_PROXY: 'http://127.0.0.1:9998',
    }
    const httpsRoute = resolveEnvProxyForUrl('https://www.lorealparisusa.com/item', env)
    assert.equal(httpsRoute.kind, 'proxy')
    assert.equal(httpsRoute.url.href, 'http://127.0.0.1:7890/')

    const httpRoute = resolveEnvProxyForUrl('http://shop.example.com/item', env)
    assert.equal(httpRoute.kind, 'proxy')
    assert.equal(httpRoute.url.href, 'http://127.0.0.1:7891/')

    for (const privateUrl of [
      'http://127.0.0.1:80/admin',
      'https://localhost:443/health',
      'https://10.0.0.1/status',
      'https://198.18.56.154/item',
      'https://nas.local/share',
      'https://intranet/docs',
      'https://corp.lan/login',
      'https://user:pass@shop.example.com/item',
      'https://shop.example.com:8443/item',
    ]) {
      assert.equal(resolveEnvProxyForUrl(privateUrl, env).kind, 'direct', privateUrl)
    }
  })

  it('handles no_proxy exact, wildcard, domain-boundary, and port matches', () => {
    assert.equal(matchesNoProxy('127.0.0.1', '443', ''), true)
    assert.equal(matchesNoProxy('localhost', '80', ''), true)
    assert.equal(matchesNoProxy('www.example.com', '443', '*'), true)
    assert.equal(matchesNoProxy('sub.example.com', '443', '.example.com'), true)
    assert.equal(matchesNoProxy('example.com', '443', '.example.com'), true)
    assert.equal(matchesNoProxy('notexample.com', '443', '.example.com'), false)
    assert.equal(matchesNoProxy('api.example.com', '443', '*.example.com:443'), true)
    assert.equal(matchesNoProxy('api.example.com', '80', '*.example.com:443'), false)

    const bypassed = resolveEnvProxyForUrl('https://sub.example.com/p', {
      https_proxy: 'http://127.0.0.1:7890',
      no_proxy: '.example.com',
      NO_PROXY: 'other.org',
    })
    assert.equal(bypassed.kind, 'direct')
  })

  it('rejects SOCKS and malformed proxy slots without falling back across schemes', () => {
    const socksHttps = resolveEnvProxyForUrl('https://shop.example.com/p', {
      https_proxy: 'socks5://127.0.0.1:7891',
      http_proxy: 'http://127.0.0.1:7890',
    })
    assert.deepEqual(socksHttps, { kind: 'unsupported', reason: 'socks' })

    const invalidHttps = resolveEnvProxyForUrl('https://shop.example.com/p', {
      https_proxy: 'not-a-proxy',
      http_proxy: 'http://127.0.0.1:7890',
    })
    assert.deepEqual(invalidHttps, { kind: 'unsupported', reason: 'invalid' })

    const httpFallback = resolveEnvProxyForUrl('https://shop.example.com/p', {
      http_proxy: 'http://127.0.0.1:7890',
    })
    assert.equal(httpFallback.kind, 'proxy')
    assert.equal(httpFallback.url.href, 'http://127.0.0.1:7890/')

    // Unsupported http_proxy must NOT fall through to all_proxy on https: targets.
    const socksHttpWithAll = resolveEnvProxyForUrl('https://shop.example.com/p', {
      http_proxy: 'socks5://127.0.0.1:7891',
      all_proxy: 'http://127.0.0.1:7890',
    })
    assert.deepEqual(socksHttpWithAll, { kind: 'unsupported', reason: 'socks' })

    // Malformed percent-encoding in proxy credentials must return unsupported/invalid instead of throwing URIError.
    const badCreds = resolveEnvProxyForUrl('https://shop.example.com/p', {
      https_proxy: 'http://user:p%ss@127.0.0.1:7890',
    })
    assert.deepEqual(badCreds, { kind: 'unsupported', reason: 'invalid' })
  })

  it('encodes proxy credentials into proxyAuthorization only', () => {
    const route = resolveEnvProxyForUrl('https://shop.example.com/p', {
      https_proxy: 'http://demo-user:demo-pass@127.0.0.1:7890',
    })
    assert.equal(route.kind, 'proxy')
    assert.equal(
      route.proxyAuthorization,
      `Basic ${Buffer.from('demo-user:demo-pass').toString('base64')}`,
    )
  })
})
