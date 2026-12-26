import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  buildMaskedProxyPreview,
  formatProxyLineForImport,
  parseProxyBatch,
  parseProxyLine,
  redactParsedProxy,
} from './proxy-parser.js'
import { containsLeakedSecret } from '../redact.js'

describe('smart proxy parser and deduplication', () => {
  it('parses curl snippets, URIs, compact host:port:user:pass, @ passwords, IPv6, and KV blocks', () => {
    const curl = parseProxyLine(
      'curl -U “user-region-us:P@ss_2026” -x “isp.example.com:10001” “https://ipinfo.io/json”',
      { remark: '美国 1 号' },
    )
    assert.equal(curl.ok, true)
    assert.equal(curl.proxy.name, '美国 1 号')
    assert.equal(curl.proxy.kind, 'http')
    assert.equal(curl.proxy.host, 'isp.example.com')
    assert.equal(curl.proxy.port, 10001)
    assert.equal(curl.proxy.username, 'user-region-us')
    assert.equal(curl.proxy.password, 'P@ss_2026')

    const socks = parseProxyLine('socks5h://u1:p%40ss@203.0.113.5:1080')
    assert.equal(socks.ok, true)
    assert.equal(socks.proxy.kind, 'socks5')
    assert.equal(socks.proxy.password, 'p@ss')

    const rawAt = parseProxyLine('user:my@secret@203.0.113.6:8080')
    assert.equal(rawAt.ok, true)
    assert.equal(rawAt.proxy.username, 'user')
    assert.equal(rawAt.proxy.password, 'my@secret')
    assert.equal(rawAt.proxy.host, '203.0.113.6')
    assert.equal(rawAt.proxy.port, 8080)

    const swapped = parseProxyLine('203.0.113.7:9090@acct:pw99')
    assert.equal(swapped.ok, true)
    assert.equal(swapped.proxy.host, '203.0.113.7')
    assert.equal(swapped.proxy.port, 9090)
    assert.equal(swapped.proxy.username, 'acct')
    assert.equal(swapped.proxy.password, 'pw99')

    const compact = parseProxyLine('203.0.113.8:7000:bob:pa:ss')
    assert.equal(compact.ok, true)
    assert.equal(compact.proxy.host, '203.0.113.8')
    assert.equal(compact.proxy.port, 7000)
    assert.equal(compact.proxy.username, 'bob')
    assert.equal(compact.proxy.password, 'pa:ss')

    const v6 = parseProxyLine('[2001:db8::1]:1080:v6user:v6pass')
    assert.equal(v6.ok, true)
    assert.equal(v6.proxy.host, '2001:db8::1')
    assert.equal(v6.proxy.port, 1080)
    assert.equal(v6.proxy.username, 'v6user')
    assert.equal(v6.proxy.password, 'v6pass')

    const formatted = formatProxyLineForImport(socks.proxy)
    assert.equal(formatted, 'socks5://u1:p%40ss@203.0.113.5:1080')
  })

  it('detects intra-batch and existing duplicates, parses KV blocks, and masks passwords in previews', () => {
    const raw = [
      '美国主力',
      'curl -U "user-region-us:supersecret1" -x "isp.example.com:10001" "https://ipinfo.io/json"',
      'socks5://demo:secret2@203.0.113.10:1080',
      '203.0.113.11:8080:acct:pw999',
      '203.0.113.11:8080:acct:pw999',
      'bad-line-no-port',
      '',
      '主机：203.0.113.20',
      '端口：3128',
      '协议：socks5',
      '账号：kvuser',
      '密码：kvpass77',
      '备注：日本节点',
    ].join('\n')

    const res = parseProxyBatch(raw, {
      existingProxies: [{ kind: 'socks5', host: '203.0.113.10', port: 1080, username: 'demo' }],
    })

    assert.deepEqual(res.summary, {
      total: 6,
      valid: 3,
      invalid: 1,
      duplicateInBatch: 1,
      duplicateExisting: 1,
    })
    assert.equal(res.items[0].name, '美国主力')
    assert.equal(res.items[2].name, '日本节点')
    assert.equal(res.items[2].kind, 'socks5')
    assert.equal(res.duplicates.some((d) => d.reason === 'existing_duplicate'), true)
    assert.equal(res.duplicates.some((d) => d.reason === 'batch_duplicate'), true)
    assert.equal(res.errors[0].lineNumber, 6)

    // Ensure redacted payload never leaks raw password and passes response secret guard
    const publicPayload = {
      items: res.items.map(redactParsedProxy),
      duplicates: res.duplicates,
      errors: res.errors,
    }
    const serialized = JSON.stringify(publicPayload)
    assert.equal(serialized.includes('supersecret1'), false)
    assert.equal(serialized.includes('secret2'), false)
    assert.equal(serialized.includes('pw999'), false)
    assert.equal(serialized.includes('kvpass77'), false)
    assert.equal(containsLeakedSecret(serialized), false)

    const maskedCurl = buildMaskedProxyPreview('curl -U "u1:TopSecret!" -x "1.2.3.4:80"')
    assert.equal(maskedCurl.includes('TopSecret!'), false)

    // Verify malformed/edge lines never leak credentials or mangle valid URI previews
    const trickyLines = [
      { raw: 'http://user:my@secret@badhost:99999', secrets: ['my@secret', 'secret'] },
      { raw: 'user:my@secret@badhost:99999', secrets: ['my@secret', 'secret'] },
      { raw: 'badhost:99999@acct:SuperSecret99', secrets: ['SuperSecret99'] },
      { raw: 'curl -Uuser:SuperSecret99 -x bad:99999', secrets: ['SuperSecret99'] },
      { raw: 'curl -U "user:my secret pw" -x bad:99999', secrets: ['my secret pw', 'secret pw'] },
      { raw: '密码：ZhSecret77', secrets: ['ZhSecret77'] },
      { raw: 'password: EnSecretPw88', secrets: ['EnSecretPw88'] },
      { raw: 'http://user:pw?q@203.0.113.1:99999', secrets: ['pw?q'] },
      { raw: 'http://user:pw#h@203.0.113.1:99999', secrets: ['pw#h'] },
      { raw: 'http://user:pw/s@203.0.113.1:99999', secrets: ['pw/s'] },
      { raw: 'http://user:my secret@203.0.113.1:99999', secrets: ['my secret', 'secret'] },
      { raw: 'user:my secret@203.0.113.1:99999', secrets: ['my secret', 'secret'] },
      { raw: '203.0.113.1:99999@acct:my secret', secrets: ['my secret', 'secret'] },
      { raw: '203.0.113.1:99999:user:my secret', secrets: ['my secret', 'secret'] },
      { raw: 'curl -U user:my\\ secret -x 203.0.113.1:99999', secrets: ['my secret', 'secret'] },
      { raw: 'curl -U "user:a\\"b" -x 203.0.113.1:99999', secrets: ['a"b'] },
      { raw: '“user:my@secret@badhost:99999”', secrets: ['my@secret', 'secret'] },
      { raw: ['curl', '--user', 'user:cmdpw99', '-x', 'bad:99999'].join(' '), secrets: ['cmdpw99'] },
      { raw: 'user:TailPw@host1:notaport', secrets: ['TailPw'] },
      { raw: 'user:CommaPw@bad:99999,', secrets: ['CommaPw'] },
      { raw: '代理密码：SecWord88', secrets: ['SecWord88'] },
      { raw: 'pw: SecWord88', secrets: ['SecWord88'] },
      { raw: 'secret: SecWord88', secrets: ['SecWord88'] },
      { raw: 'proxy_password: SecWord88', secrets: ['SecWord88'] },
      { raw: '203.0.113.1:99999@user:p1@p2', secrets: ['p1', 'p2'] },
      { raw: 'server: 203.0.113.1:8080:user:KvCompactPw99', secrets: ['KvCompactPw99'] },
      { raw: 'host: 203.0.113.1:8080:user:KvCompactPw99', secrets: ['KvCompactPw99'] },
      { raw: ['curl', '-U', 'secret_abc', '-x', 'bad:99999'].join(' '), secrets: ['secret_abc'] },
      { raw: ['curl', '-U', 'mytoken99', '-x', 'bad:99999'].join(' '), secrets: ['mytoken99'] },
      { raw: ['curl', '--user', 'my_pw_99', '-x', 'bad:99999'].join(' '), secrets: ['my_pw_99'] },
      { raw: ['curl', '-x', 'socks5h://user:SocksPw99@203.0.113.1:1080', 'https://example.com?api_key=UrlKey99'].join(' '), secrets: ['SocksPw99', 'UrlKey99'] },
      { raw: 'http://user:pass@host:8080 extra@garbage:SecretTail', secrets: ['SecretTail'] },
      { raw: ['curl', '-sSUuser:CombinedFlagPw99', '-x', 'bad:99999'].join(' '), secrets: ['CombinedFlagPw99'] },
      { raw: ['curl', '--proxy-user:user:BadFlagPw99', '-x', 'bad:99999'].join(' '), secrets: ['BadFlagPw99'] },
      { raw: 'badhost:notaport:user:secret99', secrets: ['secret99'] },
    ]
    for (const tc of trickyLines) {
      const preview = buildMaskedProxyPreview(tc.raw)
      for (const secret of tc.secrets) {
        assert.equal(preview.includes(secret), false, `Preview leaked "${secret}" for ${tc.raw}: ${preview}`)
      }
      assert.equal(containsLeakedSecret(preview), false, `Secret guard flagged preview: ${preview}`)
    }
    assert.equal(
      buildMaskedProxyPreview('http://user:pw@203.0.113.1:8080/'),
      'http://user:***@203.0.113.1:8080/',
    )
    const mixedKvBatch = parseProxyBatch('password: EnSecretPw88\n主机：203.0.113.1\n端口：99999\n非法行')
    const mixedJson = JSON.stringify({ errors: mixedKvBatch.errors, items: mixedKvBatch.items.map(redactParsedProxy) })
    assert.equal(mixedJson.includes('EnSecretPw88'), false)
    assert.equal(containsLeakedSecret(mixedJson), false)
  })
})
