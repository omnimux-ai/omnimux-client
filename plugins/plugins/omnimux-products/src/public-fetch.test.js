import test from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, sign as cryptoSign } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { createServer as createHttpServer } from 'node:http'
import { createServer as createHttpsServer } from 'node:https'
import { connect as netConnect } from 'node:net'
import { Readable } from 'node:stream'
import { connect as realTlsConnect } from 'node:tls'
import { brotliCompressSync, deflateSync, gzipSync } from 'node:zlib'
import { publicFetch, publicLookup } from './public-fetch.js'
import { isSyntheticProxyIpv4 } from './public-host.js'

const resolveWith = (rows, all = false) => new Promise((resolve, reject) => {
  publicLookup(async () => rows)('shop.example', { all }, (err, value, family) => err ? reject(err) : resolve({ value, family }))
})
test('socket lookup rejects private, mapped, reserved and mixed DNS responses', async () => {
  for (const address of ['127.0.0.1', '10.0.0.1', '169.254.169.254', '100.64.0.1', '198.51.100.3', '::ffff:7f00:1', '64:ff9b::7f00:1', '2002:7f00:1::', 'fe80::1']) {
    await assert.rejects(resolveWith([{ address: '8.8.8.8', family: 4 }, { address, family: address.includes(':') ? 6 : 4 }]), /non-public/)
  }
  await assert.rejects(resolveWith([]), /non-public/)
})
test('socket receives the exact checked public IPv4 and IPv6 answers', async () => {
  assert.deepEqual(await resolveWith([{ address: '8.8.4.4', family: 4 }]), { value: '8.8.4.4', family: 4 })
  const rows = [{ address: '2606:4700::1111', family: 6 }]
  assert.deepEqual(await resolveWith(rows, true), { value: rows, family: undefined })
})
test('transport pins its lookup and preserves original HTTPS Host, SNI and signed query', async () => {
  let lookups = 0
  let checked
  const url = 'https://cdn.example/image?signature=a%2Fb&expires=999'
  const response = await publicFetch(url, {}, {
    lookup: async () => { lookups++; return [{ address: '8.8.8.8', family: 4 }] },
    request: (target, options, done) => {
      assert.equal(target.href, url)
      assert.equal(options.servername, 'cdn.example')
      assert.equal(options.agent, false)
      const req = new EventEmitter()
      req.end = () => options.lookup(target.hostname, {}, (error, address) => {
        assert.ifError(error); checked = address
        const incoming = Readable.from([Buffer.from('ok')])
        incoming.statusCode = 200; incoming.headers = {}
        done(incoming)
      })
      return req
    },
  })
  assert.equal(await response.text(), 'ok')
  assert.equal(checked, '8.8.8.8')
  assert.equal(lookups, 1)
})
test('unsafe URL never invokes transport', async () => {
  for (const url of ['http://127.1/x', 'http://[::ffff:127.0.0.1]/', 'http://localhost./', 'https://u:p@example.com/', 'file:///tmp/x']) {
    await assert.rejects(publicFetch(url, {}, { request: () => assert.fail('dialed unsafe URL') }))
  }
})

test('asynchronous invalid response construction rejects and destroys the request and response', async () => {
  for (const init of [{}, { method: 'HEAD' }]) {
    for (const bad of [{ status: 600, headers: {} }, { status: 200, headers: { 'invalid header': 'value' } }]) {
      let incoming, requestDestroyed = false
      await assert.rejects(publicFetch('https://cdn.example/a', init, {
        request: (_target, _options, done) => {
          const req = new EventEmitter()
          req.destroy = () => { requestDestroyed = true }
          req.end = () => setImmediate(() => {
            incoming = Readable.from([Buffer.from('untrusted')])
            incoming.statusCode = bad.status
            incoming.headers = bad.headers
            done(incoming)
          })
          return req
        },
      }), /unsupported HTTP status|invalid header name/i)
      assert.equal(incoming.destroyed, true)
      assert.equal(requestDestroyed, true)
    }
  }
})

test('asynchronous ordinary response statuses retain their body and status', async () => {
  for (const status of [200, 302, 404, 599, 204, 304]) {
    const response = await publicFetch('https://cdn.example/a', {}, {
      request: (_target, _options, done) => {
        const req = new EventEmitter()
        req.destroy = () => assert.fail('valid response destroyed')
        req.end = () => setImmediate(() => {
          const incoming = Readable.from([Buffer.from('body')])
          incoming.statusCode = status
          incoming.headers = {}
          done(incoming)
        })
        return req
      },
    })
    assert.equal(response.status, status)
    assert.equal(await response.text(), [204, 304].includes(status) ? '' : 'body')
  }
})

test('bodyless asynchronous responses never decode their content-encoding header', async () => {
  for (const encoding of ['gzip', 'deflate', 'br']) {
    for (const [method, status] of [['HEAD', 200], ['GET', 204], ['GET', 205], ['GET', 304]]) {
      const response = await publicFetch('https://cdn.example/a', { method }, {
        request: (_target, _options, done) => {
          const req = new EventEmitter()
          req.destroy = () => {}
          req.end = () => setImmediate(() => {
            const incoming = Readable.from([])
            incoming.statusCode = status
            incoming.headers = { 'content-encoding': encoding }
            done(incoming)
          })
          return req
        },
      })
      assert.equal(response.status, status)
      assert.equal(await response.text(), '')
      // Flush asynchronous stream/decompress work so any uncaught error fails this test.
      await new Promise(resolve => setImmediate(resolve))
    }
  }
})

test('compressed response bodies enforce the decoded-byte quota', async () => {
  const sample = Buffer.from('Example compressed response')
  for (const [encoding, compress] of [['gzip', gzipSync], ['deflate', deflateSync], ['br', brotliCompressSync]]) {
    const encoded = compress(sample)
    const request = (_target, _options, done) => {
      const req = new EventEmitter()
      req.destroy = () => { req.destroyed = true }
      req.end = () => {
        const incoming = Readable.from([encoded], { objectMode: false })
        incoming.statusCode = 200
        incoming.headers = { 'content-encoding': encoding, 'content-length': String(encoded.length) }
        done(incoming)
      }
      return req
    }
    const accepted = await publicFetch('https://cdn.example/a', {}, { request, maxDecodedBytes: sample.length })
    assert.equal(accepted.headers.get('content-encoding'), null)
    assert.equal(accepted.headers.get('content-length'), null)
    assert.deepEqual(Buffer.from(await accepted.arrayBuffer()), sample)

    const rejected = await publicFetch('https://cdn.example/a', {}, { request, maxDecodedBytes: sample.length - 1 })
    await assert.rejects(rejected.arrayBuffer(), /decoded response exceeds byte limit/, encoding)
  }
})

test('a malformed encoded GET rejects its body read instead of emitting an uncaught error', async () => {
  for (const encoding of ['gzip', 'deflate', 'br']) {
    const response = await publicFetch('https://cdn.example/a', {}, {
      request: (_target, _options, done) => {
        const req = new EventEmitter()
        req.destroy = () => {}
        req.end = () => setImmediate(() => {
          const incoming = Readable.from([])
          incoming.statusCode = 200
          incoming.headers = { 'content-encoding': encoding }
          done(incoming)
        })
        return req
      },
    })
    await assert.rejects(response.text())
  }
})

test('allows 198.18.0.0/15 fake-IP proxy answers only for explicitly allowlisted non-IP hostnames', async () => {
  const resolveFakeIp = async () => [{ address: '198.18.52.164', family: 4 }]
  const resolveWithOpts = (hostname, opts) => new Promise((resolve, reject) => {
    publicLookup(resolveFakeIp, opts)(hostname, {}, (err, value, family) => (err ? reject(err) : resolve({ value, family })))
  })

  await assert.rejects(resolveWithOpts('p16-oec-general.ttcdn-us.com'), /non-public/)
  await assert.rejects(
    resolveWithOpts('unlisted.example.com', { allowSyntheticProxyForHostname: (h) => h.endsWith('.ttcdn-us.com') }),
    /non-public/,
  )
  assert.deepEqual(
    await resolveWithOpts('p16-oec-general.ttcdn-us.com', { allowSyntheticProxyForHostname: (h) => h.endsWith('.ttcdn-us.com') }),
    { value: '198.18.52.164', family: 4 },
  )

  // Private, loopback, reserved, IPv4-mapped IPv6, and mixed DNS answers stay rejected even when allowlisted.
  for (const rows of [
    [{ address: '127.0.0.1', family: 4 }],
    [{ address: '10.0.0.1', family: 4 }],
    [{ address: '169.254.169.254', family: 4 }],
    [{ address: '198.51.100.3', family: 4 }],
    [{ address: '::ffff:198.18.52.164', family: 6 }],
    [{ address: '198.18.52.164', family: 4 }, { address: '127.0.0.1', family: 4 }],
  ]) {
    await assert.rejects(
      new Promise((resolve, reject) => {
        publicLookup(async () => rows, { allowSyntheticProxyForHostname: () => true })(
          'p16-oec-general.ttcdn-us.com',
          {},
          (err, value, family) => (err ? reject(err) : resolve({ value, family })),
        )
      }),
      /non-public/,
    )
  }

  // Literal 198.18.x.x URLs remain refused before dialing even when opt-in callback returns true.
  await assert.rejects(
    publicFetch('https://198.18.52.164/a.webp', {}, {
      allowSyntheticProxyForHostname: () => true,
      request: () => assert.fail('dialed literal synthetic proxy IP'),
    }),
    /public HTTP\(S\) host/,
  )

  // Boundary checks on isSyntheticProxyIpv4 (strict canonical dotted-quad 198.18.0.0/15 only).
  assert.equal(isSyntheticProxyIpv4('198.18.0.0'), true)
  assert.equal(isSyntheticProxyIpv4('198.19.255.255'), true)
  assert.equal(isSyntheticProxyIpv4('198.17.255.255'), false)
  assert.equal(isSyntheticProxyIpv4('198.20.0.0'), false)
  assert.equal(isSyntheticProxyIpv4('198.18.01.1'), false)
  assert.equal(isSyntheticProxyIpv4('198.18.52.164.'), false)
  assert.equal(isSyntheticProxyIpv4('[198.18.52.164]'), false)

  // Exceptions thrown synchronously inside allowSyntheticProxyForHostname reject cleanly through lookup.
  await assert.rejects(
    resolveWithOpts('p16-oec-general.ttcdn-us.com', {
      allowSyntheticProxyForHostname: () => { throw new Error('callback boom') },
    }),
    /callback boom/,
  )
})

test('publicFetch forwards allowSyntheticProxyForHostname to socket lookup cleanly end to end', async () => {
  const dialed = []
  const okRes = await publicFetch('https://p16-oec-general.ttcdn-us.com/cover.webp', {}, {
    allowSyntheticProxyForHostname: (h) => h.endsWith('.ttcdn-us.com'),
    lookup: async () => [{ address: '198.18.52.164', family: 4 }],
    request: (target, options, done) => {
      const req = new EventEmitter()
      req.destroy = () => {}
      req.end = () => options.lookup(target.hostname, {}, (err, address, family) => {
        if (err) { req.emit('error', err); return }
        dialed.push({ host: target.hostname, address, family, servername: options.servername })
        const incoming = Readable.from([Buffer.from('webp-bytes')])
        incoming.statusCode = 200
        incoming.headers = { 'content-type': 'image/webp' }
        done(incoming)
      })
      return req
    },
  })
  assert.equal(okRes.status, 200)
  assert.equal(await okRes.text(), 'webp-bytes')
  assert.deepEqual(dialed, [{
    host: 'p16-oec-general.ttcdn-us.com',
    address: '198.18.52.164',
    family: 4,
    servername: 'p16-oec-general.ttcdn-us.com',
  }])

  // Unlisted host resolving to 198.18.x.x is rejected inside socket lookup before connecting.
  await assert.rejects(
    publicFetch('https://evil.example.com/cover.webp', {}, {
      allowSyntheticProxyForHostname: (h) => h.endsWith('.ttcdn-us.com'),
      lookup: async () => [{ address: '198.18.52.164', family: 4 }],
      request: (target, options) => {
        const req = new EventEmitter()
        req.destroy = () => {}
        req.end = () => options.lookup(target.hostname, {}, (err) => {
          if (err) req.emit('error', err)
          else assert.fail('unlisted host dialed fake IP')
        })
        return req
      },
    }),
    /non-public/,
  )
})

test('allowHttpsSyntheticProxy allows only HTTPS multi-label public domains on canonical 198.18.0.0/15', async () => {
  const dialed = []
  const ok = await publicFetch('https://www.lorealparisusa.com/makeup/eye/mascara', {}, {
    allowHttpsSyntheticProxy: true,
    lookup: async () => [{ address: '198.18.56.154', family: 4 }],
    request: (target, options, done) => {
      const req = new EventEmitter()
      req.destroy = () => {}
      req.end = () => options.lookup(target.hostname, {}, (err, address, family) => {
        if (err) { req.emit('error', err); return }
        dialed.push({ host: target.hostname, address, family, servername: options.servername, rejectUnauthorized: options.rejectUnauthorized })
        const incoming = Readable.from([Buffer.from('<html>ok</html>')])
        incoming.statusCode = 200
        incoming.headers = { 'content-type': 'text/html' }
        done(incoming)
      })
      return req
    },
  })
  assert.equal(ok.status, 200)
  assert.equal(await ok.text(), '<html>ok</html>')
  assert.deepEqual(dialed, [{
    host: 'www.lorealparisusa.com',
    address: '198.18.56.154',
    family: 4,
    servername: 'www.lorealparisusa.com',
    rejectUnauthorized: true,
  }])

  // Plain HTTP fake-IP must stay rejected with proxy-fake-ip-blocked.
  await assert.rejects(
    publicFetch('http://www.lorealparisusa.com/makeup', {}, {
      allowHttpsSyntheticProxy: true,
      lookup: async () => [{ address: '198.18.56.154', family: 4 }],
      request: (target, options) => {
        const req = new EventEmitter()
        req.destroy = () => {}
        req.end = () => options.lookup(target.hostname, {}, (err) => {
          if (err) req.emit('error', err)
          else assert.fail('plain HTTP dialed fake IP')
        })
        return req
      },
    }),
    (err) => err.code === 'proxy-fake-ip-blocked' && /non-public/.test(err.message),
  )

  // Literal 198.18.x.x, internal suffixes, single-label hosts, mapped IPv6, and mixed private answers stay blocked.
  for (const url of [
    'https://198.18.56.154/p',
    'https://router.local/p',
    'https://intranet/p',
    'https://svc.corp/p',
    'https://gw.lan/p',
  ]) {
    await assert.rejects(
      publicFetch(url, {}, {
        allowHttpsSyntheticProxy: true,
        lookup: async () => [{ address: '198.18.56.154', family: 4 }],
        request: (target, options) => {
          const req = new EventEmitter()
          req.destroy = () => {}
          req.end = () => options.lookup(target.hostname, {}, (err) => {
            if (err) req.emit('error', err)
            else assert.fail(`disallowed host dialed fake IP: ${url}`)
          })
          return req
        },
      }),
      /remote URL|non-public/,
    )
  }

  for (const rows of [
    [{ address: '::ffff:198.18.56.154', family: 6 }],
    [{ address: '198.18.56.154', family: 4 }, { address: '127.0.0.1', family: 4 }],
  ]) {
    await assert.rejects(
      publicFetch('https://www.lorealparisusa.com/p', {}, {
        allowHttpsSyntheticProxy: true,
        lookup: async () => rows,
        request: (target, options) => {
          const req = new EventEmitter()
          req.destroy = () => {}
          req.end = () => options.lookup(target.hostname, {}, (err) => {
            if (err) req.emit('error', err)
            else assert.fail('mixed/mapped fake IP dialed')
          })
          return req
        },
      }),
      (err) => err.code === 'non-public-ip',
    )
  }
})

function createSelfSignedCert(commonName) {
  const derLen = (n) => {
    if (n < 0x80) return Buffer.from([n])
    const bytes = []
    for (let v = n; v > 0; v >>= 8) bytes.unshift(v & 0xff)
    return Buffer.from([0x80 | bytes.length, ...bytes])
  }
  const tlv = (tag, body) => Buffer.concat([Buffer.from([tag]), derLen(body.length), body])
  const seq = (...items) => tlv(0x30, Buffer.concat(items))
  const set = (...items) => tlv(0x31, Buffer.concat(items))
  const oid = (nums) => {
    const out = [40 * nums[0] + nums[1]]
    for (const num of nums.slice(2)) {
      const part = [num & 0x7f]
      let rest = Math.floor(num / 128)
      while (rest > 0) { part.unshift((rest & 0x7f) | 0x80); rest = Math.floor(rest / 128) }
      for (const b of part) out.push(b)
    }
    return tlv(0x06, Buffer.from(out))
  }
  const intBuf = (buf) => {
    const trimmed = buf.length > 1 && buf[0] === 0 && (buf[1] & 0x80) === 0 ? buf.subarray(1) : buf
    return tlv(0x02, (trimmed[0] & 0x80) ? Buffer.concat([Buffer.from([0]), trimmed]) : trimmed)
  }
  const utctime = (date) => {
    const pad = (n) => String(n).padStart(2, '0')
    const s = `${pad(date.getUTCFullYear() % 100)}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`
    return tlv(0x17, Buffer.from(s, 'ascii'))
  }
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const spki = publicKey.export({ type: 'spki', format: 'der' })
  const sigAlg = seq(oid([1, 2, 840, 10045, 4, 3, 2])) // ecdsa-with-SHA256
  const name = seq(set(seq(oid([2, 5, 4, 3]), tlv(0x0c, Buffer.from(commonName, 'utf8')))))
  const now = new Date()
  const later = new Date(now.getTime() + 24 * 60 * 60 * 1000)
  const sanExt = seq(oid([2, 5, 29, 17]), tlv(0x04, seq(tlv(0x82, Buffer.from(commonName, 'ascii')))))
  const tbs = seq(
    tlv(0xa0, intBuf(Buffer.from([2]))), // v3
    intBuf(Buffer.from([1])),
    sigAlg,
    name,
    seq(utctime(new Date(now.getTime() - 60_000)), utctime(later)),
    name,
    spki,
    tlv(0xa3, seq(sanExt)),
  )
  const sig = cryptoSign('sha256', tbs, privateKey)
  const certDer = seq(tbs, sigAlg, tlv(0x03, Buffer.concat([Buffer.from([0]), sig])))
  const b64 = certDer.toString('base64').replace(/(.{64})/g, '$1\n').trim()
  return {
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    cert: `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----\n`,
  }
}

test('allowEnvProxy routes HTTP absolute-URI and HTTPS CONNECT through proxy without leaking Proxy-Authorization', async () => {
  const { key, cert } = createSelfSignedCert('shop.example.com')

  const seenProxyAuth = []
  const seenPaths = []
  let originProxyAuth = 'unset'
  const echoOrigin = createHttpsServer({ key, cert }, (req, res) => {
    originProxyAuth = req.headers['proxy-authorization'] ?? null
    res.writeHead(200, { 'content-type': 'text/plain' })
    res.end('TUNNEL-ORIGIN-OK')
  })
  await new Promise((resolve) => echoOrigin.listen(0, '127.0.0.1', resolve))
  const originPort = echoOrigin.address().port

  const proxySockets = new Set()
  const proxyServer = createHttpServer((req, res) => {
    seenPaths.push(req.url)
    seenProxyAuth.push(req.headers['proxy-authorization'] ?? null)
    res.writeHead(200, { 'content-type': 'text/plain' })
    res.end('HTTP-PROXY-OK')
  })
  proxyServer.on('connect', (req, clientSocket) => {
    proxySockets.add(clientSocket)
    clientSocket.once('close', () => proxySockets.delete(clientSocket))
    seenPaths.push(`CONNECT ${req.url}`)
    seenProxyAuth.push(req.headers['proxy-authorization'] ?? null)
    if (req.url === 'reject.example.com:443') {
      clientSocket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n')
      return
    }
    const upstream = netConnect(originPort, '127.0.0.1', () => {
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      upstream.pipe(clientSocket)
      clientSocket.pipe(upstream)
    })
    proxySockets.add(upstream)
    upstream.once('close', () => proxySockets.delete(upstream))
    upstream.on('error', () => clientSocket.destroy())
    clientSocket.on('error', () => upstream.destroy())
    clientSocket.once('close', () => upstream.destroy())
    upstream.once('close', () => clientSocket.destroy())
  })
  await new Promise((resolve) => proxyServer.listen(0, '127.0.0.1', resolve))
  const proxyPort = proxyServer.address().port
  const proxyEnv = {
    http_proxy: `http://demo:secret@${'127.0.0.1'}:${proxyPort}`,
    https_proxy: `http://demo:secret@${'127.0.0.1'}:${proxyPort}`,
    no_proxy: 'bypass.example.com',
  }

  try {
    const httpRes = await publicFetch('http://shop.example.com/item?x=1', {}, {
      allowEnvProxy: true,
      proxyEnv,
    })
    assert.equal(httpRes.status, 200)
    assert.equal(await httpRes.text(), 'HTTP-PROXY-OK')

    // Real HTTPS end-to-end TLS over HTTP CONNECT tunnel, trusting only the ephemeral test CA.
    const httpsRes = await publicFetch('https://shop.example.com/secure?a=1', {}, {
      allowEnvProxy: true,
      proxyEnv,
      tlsConnect: (opts) => {
        assert.equal(opts.servername, 'shop.example.com')
        assert.equal(opts.rejectUnauthorized, true)
        return realTlsConnect({ ...opts, ca: cert })
      },
    })
    assert.equal(httpsRes.status, 200)
    assert.equal(await httpsRes.text(), 'TUNNEL-ORIGIN-OK')
    assert.equal(originProxyAuth, null, 'origin server must never receive Proxy-Authorization')

    // Default CA verification rejects the self-signed certificate inside the CONNECT tunnel.
    await assert.rejects(
      publicFetch('https://shop.example.com/untrusted', {}, {
        allowEnvProxy: true,
        proxyEnv,
      }),
      (err) => err.code === 'tls-cert-invalid',
    )

    // Rejected CONNECT surfaces code proxy-connect-failed.
    await assert.rejects(
      publicFetch('https://reject.example.com/x', {}, { allowEnvProxy: true, proxyEnv }),
      (err) => err.code === 'proxy-connect-failed',
    )

    // SOCKS / malformed proxy slots fail closed instead of falling back to direct egress.
    await assert.rejects(
      publicFetch('https://shop.example.com/socks', {}, {
        allowEnvProxy: true,
        proxyEnv: { https_proxy: 'socks5://127.0.0.1:7891' },
        lookup: async () => assert.fail('unsupported proxy must not fall back to direct DNS lookup'),
      }),
      (err) => err.code === 'proxy-connect-failed',
    )
    await assert.rejects(
      publicFetch('https://shop.example.com/bad-creds', {}, {
        allowEnvProxy: true,
        proxyEnv: { https_proxy: 'http://u:p%ss@127.0.0.1:7890' },
        lookup: async () => assert.fail('invalid proxy must not fall back to direct DNS lookup'),
      }),
      (err) => err.code === 'proxy-connect-failed',
    )

    // IP-literal HTTPS targets over proxy omit TLS SNI servername per RFC 6066.
    await publicFetch('https://93.184.216.34/ip', {}, {
      allowEnvProxy: true,
      proxyEnv,
      tlsConnect: (opts) => {
        assert.equal(opts.servername, undefined, 'IP literal target must not set SNI servername')
        assert.equal(opts.rejectUnauthorized, true)
        return realTlsConnect({ ...opts, ca: cert })
      },
    }).catch((err) => {
      // Hostname mismatch on shop.example.com cert is expected; servername assertion above is what matters.
      assert.equal(err.code, 'tls-cert-invalid')
    })

    // Private target never touches the proxy.
    const beforeLen = seenPaths.length
    await assert.rejects(publicFetch('http://127.0.0.1/secret', {}, { allowEnvProxy: true, proxyEnv }))
    assert.equal(seenPaths.length, beforeLen)

    // no_proxy bypasses the proxy and dials publicLookup directly.
    await assert.rejects(
      publicFetch('https://bypass.example.com/x', {}, {
        allowEnvProxy: true,
        proxyEnv,
        lookup: async () => [{ address: '127.0.0.1', family: 4 }],
      }),
      (err) => err.code === 'non-public-ip',
    )
    assert.equal(seenPaths.length, beforeLen)

    const expectedAuth = `Basic ${Buffer.from('demo:secret').toString('base64')}`
    assert.deepEqual(seenProxyAuth, [expectedAuth, expectedAuth, expectedAuth, expectedAuth, expectedAuth])
    assert.deepEqual(seenPaths, [
      'http://shop.example.com/item?x=1',
      'CONNECT shop.example.com:443',
      'CONNECT shop.example.com:443',
      'CONNECT reject.example.com:443',
      'CONNECT 93.184.216.34:443',
    ])
  } finally {
    for (const sock of proxySockets) sock.destroy()
    proxyServer.closeAllConnections?.()
    echoOrigin.closeAllConnections?.()
    await new Promise((resolve) => proxyServer.close(resolve))
    await new Promise((resolve) => echoOrigin.close(resolve))
  }
})
