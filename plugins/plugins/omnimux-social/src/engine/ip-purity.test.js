import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { classifyIpPurity, evaluateExitIpUsage } from './ip-purity.js'

describe('ip-purity classification and exit IP usage', () => {
  it('classifies datacenter, mobile, residential, residential_isp, and unknown orgs', () => {
    assert.deepEqual(
      classifyIpPurity({ org: 'AS24940 Hetzner Online GmbH' }),
      { kind: 'datacenter', score: 34, isDatacenter: true, reason: 'AS24940 Hetzner Online GmbH' },
    )
    assert.equal(classifyIpPurity({ notes: ['datacenter_exit'] }).isDatacenter, true)
    assert.equal(classifyIpPurity({ org: 'T-Mobile USA Inc.' }).kind, 'mobile')
    assert.equal(classifyIpPurity({ org: 'Comcast Cable Communications' }).kind, 'residential_isp')
    assert.equal(classifyIpPurity({ suggestedKind: 'residential', org: 'Example ISP' }).kind, 'residential')
    assert.equal(classifyIpPurity({ suggestedKind: 'residential', org: 'AS24940 Hetzner Online GmbH' }).isDatacenter, true)
    assert.equal(classifyIpPurity({ org: 'Beltelecom ISP' }).kind, 'unknown')
    assert.equal(classifyIpPurity({}).kind, 'unknown')
  })

  it('detects exit IP reuse across live proxy IP and pinned boundExitIp, excluding self', () => {
    const accounts = [
      { id: 'a1', handle: '@one', platform: 'tiktok', status: 'active', runtimeKind: 'browser', profileId: 'p1', proxyId: 'px1' },
      { id: 'a2', handle: '@two', platform: 'tiktok', status: 'active', runtimeKind: 'browser', profileId: 'p2', proxyId: 'px2', boundExitIp: '198.51.100.77' },
      { id: 'a3', handle: '@x1', platform: 'x', status: 'active', runtimeKind: 'browser', profileId: 'p3', proxyId: 'px3' },
      { id: 'a4', handle: '@old', platform: 'tiktok', status: 'archived', runtimeKind: 'browser', profileId: 'p4', proxyId: 'px1' },
    ]
    const profiles = [
      { id: 'p1', proxy_id: 'px1' },
      { id: 'p2', proxy_id: 'px2' },
      { id: 'p3', proxy_id: 'px3' },
    ]
    const proxies = [
      { id: 'px1', last_ip: '198.51.100.77' },
      { id: 'px2', last_ip: '203.0.113.10' },
      { id: 'px3', last_ip: '198.51.100.77' },
    ]

    const usage = evaluateExitIpUsage({
      exitIp: '198.51.100.77',
      proxyId: 'px1',
      accounts,
      profiles,
      proxies,
      excludeAccountId: 'a1',
      platform: 'tiktok',
    })
    assert.equal(usage.used, true)
    assert.equal(usage.samePlatformConflict, true)
    assert.equal(usage.samePlatformCount, 1)
    assert.equal(usage.accountCount, 2)
    assert.equal(usage.proxyCount, 2)

    const crossPlatformOnly = evaluateExitIpUsage({
      exitIp: '198.51.100.77',
      proxyId: 'px3',
      accounts,
      profiles,
      proxies,
      excludeAccountId: 'a3',
      platform: 'youtube',
    })
    assert.equal(crossPlatformOnly.used, true)
    assert.equal(crossPlatformOnly.samePlatformConflict, false)
  })
})
