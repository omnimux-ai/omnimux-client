import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { evaluateAccountConsistency, evaluateMatrixConsistency } from './consistency.js'

describe('ConsistencyGuard static rules', () => {
  it('passes when profile timezone, language, and dedicated proxy exit align with no peer overlap', () => {
    const res = evaluateAccountConsistency({
      account: { id: 'a1', platform: 'tiktok', handle: '@us1', profileId: 'p1', proxyId: 'px1', status: 'active' },
      accounts: [{ id: 'a1', platform: 'tiktok', handle: '@us1', profileId: 'p1', proxyId: 'px1', status: 'active' }],
      profiles: [{ id: 'p1', name: 'US-1', proxy_id: 'px1', timezone: 'America/New_York', language: 'en-US' }],
      proxies: [{ id: 'px1', name: 'US-East', host: '1.2.3.4', last_country: 'US', last_ip: '198.51.100.10' }],
    })
    assert.equal(res.level, 'pass')
    assert.equal(res.score, 100)
    assert.equal(res.remediation.length, 0)
  })

  it('flags timezone and language mismatch as warn', () => {
    const res = evaluateAccountConsistency({
      account: { id: 'a1', platform: 'youtube', handle: '@jp1', profileId: 'p1', proxyId: 'px1', status: 'active' },
      accounts: [{ id: 'a1', platform: 'youtube', handle: '@jp1', profileId: 'p1', proxyId: 'px1', status: 'active' }],
      profiles: [{ id: 'p1', name: 'JP-1', proxy_id: 'px1', timezone: 'Europe/Berlin', language: 'de-DE' }],
      proxies: [{ id: 'px1', name: 'Tokyo', host: '5.6.7.8', last_country: 'JP', last_ip: '203.0.113.20' }],
    })
    assert.equal(res.level, 'warn')
    assert.ok(res.checks.some((c) => c.id === 'timezone_country' && c.level === 'warn'))
    assert.ok(res.checks.some((c) => c.id === 'language_country' && c.level === 'warn'))
  })

  it('flags same-platform shared exit IP across active accounts as high risk', () => {
    const accounts = [
      { id: 'a1', platform: 'tiktok', handle: '@one', profileId: 'p1', proxyId: 'px1', status: 'active' },
      { id: 'a2', platform: 'tiktok', handle: '@two', profileId: 'p2', proxyId: 'px2', status: 'active' },
      { id: 'a3', platform: 'x', handle: '@otherplat', profileId: 'p3', proxyId: 'px2', status: 'active' },
    ]
    const profiles = [
      { id: 'p1', name: 'P1', proxy_id: 'px1', timezone: 'America/Los_Angeles', language: 'en-US' },
      { id: 'p2', name: 'P2', proxy_id: 'px2', timezone: 'America/Los_Angeles', language: 'en-US' },
      { id: 'p3', name: 'P3', proxy_id: 'px2', timezone: 'America/Los_Angeles', language: 'en-US' },
    ]
    const proxies = [
      { id: 'px1', name: 'NY-A', host: '10.0.0.1', last_country: 'US', last_ip: '198.51.100.77' },
      { id: 'px2', name: 'NY-B', host: '10.0.0.2', last_country: 'US', last_ip: '198.51.100.77' },
    ]
    const matrix = evaluateMatrixConsistency({ accounts, profiles, proxies })
    assert.equal(matrix.summary.high, 2)
    const otherPlat = matrix.results.find((r) => r.accountId === 'a3')
    assert.equal(otherPlat.level, 'pass')
  })
})
