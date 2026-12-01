import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createServer, request as httpRequest } from 'node:http'
import { connect as netConnect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { buildAirgapBrowserArgs, isAllowedSceneSubresourceUrl, renderHeadlessMotionClip } from './headlessRenderer.js'
import { buildMotionRuntimeScript } from './motionRuntimeScript.js'
import { createAirgapGuardProxy, createSceneServer, injectRuntimeAndRewriteHtml } from './sandboxServer.js'

function proxyHttpGet(proxyPort, targetUrl, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      host: '127.0.0.1',
      port: proxyPort,
      method,
      path: targetUrl,
      agent: false,
    }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks),
      }))
    })
    req.on('error', reject)
    req.end()
  })
}

function proxyConnect(proxyPort, authority) {
  return new Promise((resolve, reject) => {
    const socket = netConnect({ host: '127.0.0.1', port: proxyPort }, () => {
      socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`)
    })
    let text = ''
    socket.on('data', (chunk) => { text += String(chunk) })
    socket.on('end', () => resolve(text))
    socket.on('close', () => resolve(text))
    socket.on('error', reject)
  })
}

describe('sandboxServer', () => {
  it('serves tokenized scene + vendored libraries with strict CSP and blocks sibling loopback ports, external hosts, CONNECT, and traversal', async (t) => {
    let siblingHits = 0
    const siblingServer = createServer((req, res) => {
      siblingHits += 1
      res.writeHead(200)
      res.end('host-secret')
    })
    await new Promise((resolve) => siblingServer.listen(0, '127.0.0.1', resolve))
    t.after(() => new Promise((resolve) => siblingServer.close(resolve)))
    const siblingPort = siblingServer.address().port

    const runtimeScript = buildMotionRuntimeScript({ width: 1080, height: 1920, fps: 30, durationSec: 2, totalFrames: 60, params: { bar: 42 } })
    const sceneServer = await createSceneServer({
      html: '<html><head></head><body><script src="/libs/gsap.min.js"></script><img src="/assets/logo"></body></html>',
      runtimeScript,
      resolvedAssets: [{ alias: 'logo', mimeType: 'image/png', bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47]) }],
    })
    t.after(() => sceneServer.close())
    const proxy = await createAirgapGuardProxy({ allowedPort: sceneServer.port, capabilityToken: sceneServer.token })
    t.after(() => proxy.close())

    // 1. Authorized scene, runtime, vendored GSAP/Three, and mounted asset succeed with strict CSP
    const htmlRes = await proxyHttpGet(proxy.port, sceneServer.entryUrl)
    assert.equal(htmlRes.status, 200)
    assert.match(String(htmlRes.headers['content-security-policy']), /connect-src 'none'/)
    assert.equal(htmlRes.headers['x-content-type-options'], 'nosniff')
    assert.ok(htmlRes.body.toString('utf8').includes(`/${sceneServer.token}/libs/gsap.min.js`))

    const runtimeRes = await proxyHttpGet(proxy.port, `http://127.0.0.1:${sceneServer.port}/${sceneServer.token}/runtime.js`)
    assert.equal(runtimeRes.status, 200)
    assert.ok(runtimeRes.body.toString('utf8').includes('__OMNIMUX_MOTION__'))

    const gsapRes = await proxyHttpGet(proxy.port, `http://127.0.0.1:${sceneServer.port}/${sceneServer.token}/libs/gsap.min.js`)
    assert.equal(gsapRes.status, 200)
    assert.ok(gsapRes.body.length > 10_000)

    const threeCoreRes = await proxyHttpGet(proxy.port, `http://127.0.0.1:${sceneServer.port}/${sceneServer.token}/libs/three.core.min.js`)
    assert.equal(threeCoreRes.status, 200)

    const assetRes = await proxyHttpGet(proxy.port, `http://127.0.0.1:${sceneServer.port}/${sceneServer.token}/assets/logo`)
    assert.equal(assetRes.status, 200)
    assert.equal(assetRes.headers['content-type'], 'image/png')

    // 2. Sibling loopback port (simulating Host API) MUST return 403 and receive 0 requests
    const siblingAttempt = await proxyHttpGet(proxy.port, `http://127.0.0.1:${siblingPort}/omnimux-clip/api/projects`)
    assert.equal(siblingAttempt.status, 403)
    assert.equal(siblingHits, 0)

    // 3. localhost alias, public domain, metadata IP, wrong token, traversal, CONNECT MUST all return 403
    for (const blockedUrl of [
      `http://localhost:${sceneServer.port}/${sceneServer.token}/index.html`,
      `http://127.0.0.1:${sceneServer.port}/badtoken/index.html`,
      `http://127.0.0.1:${sceneServer.port}/${sceneServer.token}/../secret`,
      'http://example.com/payload.js',
      'http://169.254.169.254/latest/meta-data',
    ]) {
      const denied = await proxyHttpGet(proxy.port, blockedUrl)
      assert.equal(denied.status, 403, `Expected 403 for ${blockedUrl}`)
    }

    const postDenied = await proxyHttpGet(proxy.port, sceneServer.entryUrl, 'POST')
    assert.equal(postDenied.status, 403)

    const connectResp = await proxyConnect(proxy.port, 'example.com:443')
    assert.match(connectResp, /^HTTP\/1\.1 403 Forbidden/)

    const connectSibling = await proxyConnect(proxy.port, `127.0.0.1:${siblingPort}`)
    assert.match(connectSibling, /^HTTP\/1\.1 403 Forbidden/)

    assert.ok(proxy.stats.blockedCount >= 8)
  })

  it('injectRuntimeAndRewriteHtml injects importmap and avoids double prefixing', () => {
    const out = injectRuntimeAndRewriteHtml('<head><script src="/libs/gsap.min.js"></script><img src="/tok1/assets/a"></head>', { token: 'tok1' })
    assert.ok(out.includes('"/tok1/libs/three.module.min.js"'))
    assert.ok(out.includes('"/tok1/runtime.js"'))
    assert.ok(out.includes('"/tok1/libs/gsap.min.js"'))
    assert.ok(!out.includes('/tok1/tok1/'))

    const bodyOnlyOut = injectRuntimeAndRewriteHtml('<body class="x">hi</body>', { token: 'tok1' })
    assert.match(bodyOnlyOut, /<head>[\s\S]*<\/head><body class="x">/)
  })

  it('hardens Chromium args, enforces CDP subresource allowlist, and fails fast without leaking on early exit', async () => {
    const args = buildAirgapBrowserArgs('/tmp/profile', { proxyUrl: 'http://127.0.0.1:9999', webgl: false })
    assert.ok(args.includes('--force-webrtc-ip-handling-policy=disable_non_proxied_udp'))
    assert.ok(args.includes('--proxy-bypass-list=<-loopback>'))
    assert.ok(args.includes('--disable-gpu'))

    const opts = { scenePort: 41234, capabilityToken: 'tok123' }
    assert.equal(isAllowedSceneSubresourceUrl('about:blank', opts), true)
    assert.equal(isAllowedSceneSubresourceUrl('http://127.0.0.1:41234/tok123/libs/gsap.min.js', opts), true)
    assert.equal(isAllowedSceneSubresourceUrl('blob:http://127.0.0.1:41234/uuid', opts), true)
    assert.equal(isAllowedSceneSubresourceUrl('data:image/png;base64,iVBOR', opts), true)
    assert.equal(isAllowedSceneSubresourceUrl('http://localhost:41234/tok123/index.html', opts), false)
    assert.equal(isAllowedSceneSubresourceUrl('http://127.0.0.1:45120/omnimux-clip/api/projects', opts), false)
    assert.equal(isAllowedSceneSubresourceUrl('data:image/svg+xml;utf8,<svg/>', opts), false)

    const fakeChild = Object.assign(new EventEmitter(), {
      exitCode: null,
      stderr: null,
      kill() {},
    })
    const startedAt = Date.now()
    await assert.rejects(
      renderHeadlessMotionClip({
        spec: { name: 'early-exit', html: '<html></html>', width: 320, height: 320, fps: 30, durationSec: 1, totalFrames: 30, webgl: false, params: {}, assets: [] },
        outputMp4Path: join(tmpdir(), `early-exit-${Date.now()}.mp4`),
        tmpRoot: tmpdir(),
        chromePath: '/mock/chrome',
        ffmpegBin: { ffmpeg: 'ffmpeg', ffprobe: 'ffprobe', version: '7.1', missing: false },
        spawnImpl: () => {
          setTimeout(() => {
            fakeChild.exitCode = 1
            fakeChild.emit('exit', 1, null)
          }, 20)
          return fakeChild
        },
      }),
      (err) => err?.code === 'motion-render-failed',
    )
    assert.ok(Date.now() - startedAt < 2000, 'Early Chromium exit should abort well before 15s timeout')
  })
})
