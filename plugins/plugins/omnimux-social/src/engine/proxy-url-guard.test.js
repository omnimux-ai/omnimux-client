import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { SocialError } from '../errors.js'
import { assertSafeProxyActionUrlResolved, assertSafeProxyActionUrlSyntax } from './proxy-url-guard.js'

describe('proxy-url-guard SSRF protections', () => {
  it('blocks private, loopback, metadata, alt-IPv4, bad-scheme, credential, and non-standard port URLs', () => {
    const blocked = [
      'http://127.0.0.1/rotate',
      'http://localhost/rotate',
      'http://169.254.169.254/latest/meta-data',
      'http://10.0.0.1/rotate',
      'http://192.168.1.5/rotate',
      'http://100.64.0.1/rotate',
      'http://[::1]/rotate',
      'http://2130706433/rotate',
      'file:///etc/passwd',
      'ftp://rotate.example.com/hook',
      'https://user:pass@rotate.example.com/hook',
      'https://rotate.example.com:8443/hook',
      'https://internal/hook',
      'https://rotate.example.com/hook\r\nX-Inject: 1',
      'https://ipinfo.io/json|/etc/passwd',
    ]
    for (const url of blocked) {
      assert.throws(
        () => assertSafeProxyActionUrlSyntax(url, { label: 'rotate_url' }),
        (err) => err instanceof SocialError && err.code === 'insecure-endpoint',
        `expected blocked URL: ${url}`,
      )
    }
  })

  it('allows clean public HTTP(S) URLs and rejects DNS rebinding to private IPs', async () => {
    const parsed = assertSafeProxyActionUrlSyntax('https://rotate.example.com/hook?token=abc')
    assert.equal(parsed.hostname, 'rotate.example.com')

    const okRes = await assertSafeProxyActionUrlResolved('https://rotate.example.com/hook', {
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    })
    assert.ok(okRes)

    await assert.rejects(
      () => assertSafeProxyActionUrlResolved('https://rebind.example.com/hook', {
        lookup: async () => [{ address: '127.0.0.1', family: 4 }],
      }),
      (err) => err instanceof SocialError && err.code === 'insecure-endpoint',
    )
    await assert.rejects(
      () => assertSafeProxyActionUrlResolved('https://rebind-meta.example.com/hook', {
        lookup: async () => [{ address: '169.254.169.254', family: 4 }],
      }),
      (err) => err instanceof SocialError && err.code === 'insecure-endpoint',
    )
  })
})
