import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  createPinnedLookup,
  expandIpv6Words,
  isAllowedConnectPort,
  isAllowedPublicPort,
  isAlternativeNumericIpv4,
  isBlockedIp,
  isBlockedIpv4,
  isPrivateHostname,
  isSyntheticProxyIpv4,
  normalizeHostname,
  parseNumericIpv4,
  resolvePublicHost,
} from '../src/ssrf.js'

describe('@omnimux/host-kit ssrf', () => {
  it('normalizes brackets, zone ids, case, and trailing root dots', () => {
    assert.equal(normalizeHostname(' LOCALHOST. '), 'localhost')
    assert.equal(normalizeHostname('[::1]'), '::1')
    assert.equal(normalizeHostname('[fe80::1%en0]'), 'fe80::1')
    assert.equal(normalizeHostname('cdn.example.com..'), 'cdn.example.com')
    assert.equal(normalizeHostname(''), '')
  })

  it('blocks private/special IPv4, non-canonical numeric IPv4, and local hostnames', () => {
    const blockedHosts = [
      '',
      '.',
      'localhost',
      'localhost.localdomain',
      'ip6-localhost',
      'metadata.google.internal',
      'instance-data',
      'printer.local',
      'box.home.arpa',
      '127.0.0.1',
      '127.1',
      '0177.0.0.1',
      '0x7f000001',
      '2130706433',
      '0.0.0.0',
      '10.0.0.1',
      '172.16.0.1',
      '172.31.255.254',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '192.0.2.1',
      '192.88.99.1',
      '198.18.0.1',
      '198.51.100.1',
      '203.0.113.1',
      '224.0.0.1',
      '255.255.255.255',
    ]
    for (const host of blockedHosts) {
      assert.equal(isPrivateHostname(host), true, `expected ${host} to be private`)
    }
    for (const host of ['8.8.4.4', 'example.com', '169.254.example.com', '172.15.0.1', '172.32.0.1']) {
      assert.equal(isPrivateHostname(host), false, `expected ${host} to be public`)
    }
    assert.equal(isAlternativeNumericIpv4('0x7f000001'), true)
    assert.equal(isAlternativeNumericIpv4('0x7F000001'), true)
    assert.deepEqual(parseNumericIpv4('0x7F000001'), { bytes: [127, 0, 0, 1], canonical: false })
    assert.equal(isAlternativeNumericIpv4('0177.0.0.1'), true)
    assert.equal(isAlternativeNumericIpv4('127.1'), true)
    assert.equal(isAlternativeNumericIpv4('8.8.4.4'), false)
    assert.equal(isBlockedIpv4('192.0.0.1'), true)
    assert.equal(isBlockedIpv4('192.0.2.1'), true)
    assert.equal(isBlockedIpv4('192.0.1.1'), false)
  })

  it('applies fail-closed IPv6 classification and allowPublicIpv6Literal policy', () => {
    assert.equal(expandIpv6Words('1:2:3:4:5:6:7::8'), null)
    const blockedIps = [
      '::',
      '::1',
      '::127.0.0.1',
      '::ffff:127.0.0.1',
      '::ffff:169.254.169.254',
      '64:ff9b::127.0.0.1',
      '100::1',
      '2001:0::1',
      '2001:2::1',
      '2001:db8::1',
      '2002:7f00:1::',
      '3fff::1',
      'fc00::1',
      'fd12:3456::1',
      'fe80::1',
      'fec0::1',
      'ff02::1',
      'not-an-ip',
      '',
    ]
    for (const ip of blockedIps) {
      assert.equal(isBlockedIp(ip), true, `expected ${ip} to be blocked`)
    }
    for (const ip of ['93.184.216.34', '2606:2800:220:1:248:1893:25c8:1946', '2001:4860:4860::8888', '::ffff:93.184.216.34']) {
      assert.equal(isBlockedIp(ip), false, `expected ${ip} to be allowed`)
    }
    assert.equal(isPrivateHostname('[2606:4700::1111]', { allowPublicIpv6Literal: true }), false)
    assert.equal(isPrivateHostname('[2606:4700::1111]', { allowPublicIpv6Literal: false }), true)
  })

  it('validates synthetic proxy IPs and ports strictly', () => {
    assert.equal(isSyntheticProxyIpv4('198.18.0.0'), true)
    assert.equal(isSyntheticProxyIpv4('198.19.255.255'), true)
    for (const nonMatch of ['198.17.255.255', '198.20.0.0', '198.18.01.1', '198.18.52.164.', '[198.18.52.164]', '::ffff:198.18.0.1']) {
      assert.equal(isSyntheticProxyIpv4(nonMatch), false, nonMatch)
    }
    assert.equal(isAllowedPublicPort('https:', ''), true)
    assert.equal(isAllowedPublicPort('https:', '443'), true)
    assert.equal(isAllowedPublicPort('https:', '8443'), false)
    assert.equal(isAllowedConnectPort(443), true)
    assert.equal(isAllowedConnectPort('80'), true)
    assert.equal(isAllowedConnectPort(8080), false)
  })

  it('resolves public hosts, blocks DNS rebinding, and builds pinned lookups', async () => {
    await assert.rejects(() => resolvePublicHost('ftp://example.com/a'), { code: 'disallowed-protocol' })
    await assert.rejects(() => resolvePublicHost('https://u:p@example.com/a'), { code: 'credentials-not-allowed' })
    await assert.rejects(() => resolvePublicHost('https://example.com:8443/a', { enforceStandardPort: true }), { code: 'disallowed-port' })
    await assert.rejects(() => resolvePublicHost('https://intranet/a', { requireDotInHostname: true }), { code: 'private-host' })
    await assert.rejects(
      () => resolvePublicHost('https://evil.example/a', { lookup: async () => [{ address: '127.0.0.1', family: 4 }] }),
      { code: 'non-public-ip' },
    )
    const ok = await resolvePublicHost('https://cdn.example/video.mp4', {
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    })
    assert.equal(ok.host, 'cdn.example')
    assert.deepEqual(ok.addresses, [{ address: '93.184.216.34', family: 4 }])

    const pinned = createPinnedLookup(ok.addresses)
    await new Promise((resolve) => {
      pinned('cdn.example', { all: true }, (err, list) => {
        assert.equal(err, null)
        assert.deepEqual(list, [{ address: '93.184.216.34', family: 4 }])
        resolve()
      })
    })
    await new Promise((resolve) => {
      pinned('cdn.example', {}, (err, addr, family) => {
        assert.equal(err, null)
        assert.equal(addr, '93.184.216.34')
        assert.equal(family, 4)
        resolve()
      })
    })
  })
})
