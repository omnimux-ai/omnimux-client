import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { createAuthDispatcher } from '../auth/http-routes.js'
import { createOfficialClient } from './client.js'
import { createInfluencerApi } from './influencer.js'

describe('omnimux official influencer seam & desktop-embed ticket route', () => {
  it('calls gateway /api/influencer/v1 endpoints, uploads local files via multipart, and isolates PAT from CDN downloads', async (t) => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'omnimux-inf-seam-'))
    t.after(() => rmSync(tmpDir, { recursive: true, force: true }))
    const localImg = join(tmpDir, 'sample.png')
    writeFileSync(localImg, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))

    const requests = []
    const fetcher = async (url, init = {}) => {
      requests.push({ url: String(url), method: init.method || 'GET', headers: init.headers || {}, body: init.body })
      const u = new URL(String(url))
      if (u.origin === 'https://omnimux.ai' && u.pathname === '/api/influencer/v1/options') {
        return new Response(JSON.stringify({ success: true, data: { character_models: ['gpt-image-2.6'] } }), { status: 200 })
      }
      if (
        u.origin === 'https://omnimux.ai'
        && (
          u.pathname === '/api/influencer/taxonomy'
          || u.pathname === '/api/influencer/presets'
          || u.pathname === '/api/influencer/styles'
          || u.pathname === '/api/influencer/explore'
        )
      ) {
        return new Response(JSON.stringify({ success: true, data: { route: u.pathname } }), { status: 200 })
      }
      if (u.origin === 'https://omnimux.ai' && u.pathname === '/api/v1/files/upload/stream') {
        return new Response(JSON.stringify({
          success: true,
          data: {
            file_id: 'f_1',
            file_url: 'https://cdn.example.com/uploads/sample.png',
            file_name: 'sample.png',
          },
        }), { status: 200 })
      }
      if (u.origin === 'https://omnimux.ai' && u.pathname === '/api/v1/files/download/f_1') {
        return new Response(new Uint8Array([1, 2, 3]), {
          status: 200,
          headers: { 'content-type': 'image/png', 'content-disposition': 'attachment; filename="gateway.png"' },
        })
      }
      if (u.origin === 'https://cdn.example.com' && u.pathname === '/outputs/mv.png') {
        return new Response(new Uint8Array([4, 5, 6, 7]), {
          status: 200,
          headers: { 'content-type': 'image/png' },
        })
      }
      return new Response(JSON.stringify({ success: true, data: { task_id: 'task_created', status: 'queued' } }), { status: 200 })
    }

    const client = createOfficialClient({
      fetcher,
      siteBaseUrl: 'https://omnimux.ai',
      resolveApiKey: () => undefined,
      resolveAccess: async () => ({ token: 'pat-secret-token', userId: 42 }),
    })

    const api = createInfluencerApi({ client, siteBaseUrl: 'https://omnimux.ai', fetcher })

    const opts = await api.getOptions()
    assert.deepEqual(opts, { character_models: ['gpt-image-2.6'] })
    assert.equal(requests.at(-1).headers.authorization, 'Bearer pat-secret-token')
    assert.equal(requests.at(-1).headers['New-Api-User'], '42')

    const taxonomy = await api.getTaxonomy()
    assert.equal(taxonomy.route, '/api/influencer/taxonomy')
    const presets = await api.listPresets({ source: 'all' })
    assert.equal(presets.route, '/api/influencer/presets')
    const styles = await api.getStyles({ kind: 'styling' })
    assert.equal(styles.route, '/api/influencer/styles')
    const explore = await api.getExplore({ surface: 'app' })
    assert.equal(explore.route, '/api/influencer/explore')

    const uploaded = await api.uploadLocalFile(localImg, { uploadPath: 'photos' })
    assert.equal(uploaded.file_url, 'https://cdn.example.com/uploads/sample.png')
    const uploadReq = requests.at(-1)
    assert.equal(uploadReq.url, 'https://omnimux.ai/api/v1/files/upload/stream')
    assert.ok(uploadReq.body instanceof FormData)
    assert.equal(uploadReq.body.get('upload_path'), 'photos')
    assert.equal(uploadReq.body.get('file_name'), 'sample.png')
    assert.ok(uploadReq.body.get('file'))

    // Same-origin download sends PAT headers
    const sameOriginDl = await api.downloadArtifact('https://omnimux.ai/api/v1/files/download/f_1')
    assert.deepEqual([...sameOriginDl.buffer], [1, 2, 3])
    assert.equal(sameOriginDl.fileName, 'gateway.png')
    assert.equal(requests.at(-1).headers.authorization, 'Bearer pat-secret-token')

    // Third-party CDN download MUST NOT leak PAT or New-Api-User
    const cdnDl = await api.downloadArtifact('https://cdn.example.com/outputs/mv.png')
    assert.deepEqual([...cdnDl.buffer], [4, 5, 6, 7])
    assert.equal(requests.at(-1).url, 'https://cdn.example.com/outputs/mv.png')
    assert.equal(requests.at(-1).headers.authorization, undefined)
    assert.equal(requests.at(-1).headers['New-Api-User'], undefined)
  })

  it('handles POST /omnimux/auth/desktop-embed-ticket for 200, identity-changed 409, 401, and 404 gracefully', async () => {
    let loggedIn = true
    let gatewayStatus = 200
    let revision = 1
    let bumpOnTicketFetch = false
    const store = {
      resolve: async () => (loggedIn ? 'pat-123' : undefined),
      describe: async () => ({ source: 'store' }),
      set: async () => {},
      unset: async () => {},
      readProfileCache: () => (loggedIn ? { id: 77, username: 'alice' } : null),
      writeProfileCache: () => {},
      writeConfig: () => {},
    }
    const identity = {
      require: async () => {
        if (!loggedIn) {
          const err = new Error('sign in required')
          err.code = 'needs-omnimux'
          throw err
        }
        return { id: 77, username: 'alice' }
      },
      load: async () => ({ kind: loggedIn ? 'ok' : 'unauthenticated', body: { logged_in: loggedIn } }),
      invalidate: () => ++revision,
      getRevision: () => revision,
      isCurrent: async () => loggedIn,
    }
    const fetcher = async () => {
      if (bumpOnTicketFetch) revision += 1
      if (gatewayStatus === 404) {
        return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 })
      }
      return new Response(JSON.stringify({ success: true, data: { ticket: 'sso-ticket-1', expires_in: 30, surface: 'influencer' } }), { status: 200 })
    }
    const dispatcher = createAuthDispatcher({
      store,
      pending: { clear: () => {}, save: () => 'f', get: () => null, remove: () => {} },
      siteBaseUrl: 'https://omnimux.ai',
      identity,
      fetcher,
    })

    const okRes = await dispatcher.dispatch({ method: 'POST', url: '/omnimux/auth/desktop-embed-ticket' })
    assert.deepEqual(okRes, {
      status: 200,
      body: { ok: true, ticket: 'sso-ticket-1', expires_in: 30, user_id: 77, site_base_url: 'https://omnimux.ai' },
    })

    bumpOnTicketFetch = true
    const conflictRes = await dispatcher.dispatch({ method: 'POST', url: '/omnimux/auth/desktop-embed-ticket' })
    assert.deepEqual(conflictRes, {
      status: 409,
      body: { ok: false, error: 'identity-changed' },
    })
    bumpOnTicketFetch = false

    gatewayStatus = 404
    const unsupportedRes = await dispatcher.dispatch({ method: 'POST', url: '/omnimux/auth/desktop-embed-ticket' })
    assert.deepEqual(unsupportedRes, {
      status: 404,
      body: { ok: false, supported: false, error: 'desktop-embed-sso-unsupported' },
    })

    loggedIn = false
    const unauthRes = await dispatcher.dispatch({ method: 'POST', url: '/omnimux/auth/desktop-embed-ticket' })
    assert.deepEqual(unauthRes, {
      status: 401,
      body: { ok: false, error: 'needs-omnimux' },
    })
  })

  it('blocks SSRF targets, enforces hop-by-hop HTTPS/443 redirects with PAT stripping, caps streaming downloads, and validates local uploads', async (t) => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'omnimux-inf-sec-'))
    t.after(() => rmSync(tmpDir, { recursive: true, force: true }))

    const validPng = join(tmpDir, 'real.png')
    writeFileSync(validPng, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))

    const symlinkPng = join(tmpDir, 'link.png')
    symlinkSync(validPng, symlinkPng)

    const envFile = join(tmpDir, '.env')
    writeFileSync(envFile, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))

    const fakePng = join(tmpDir, 'fake.png')
    writeFileSync(fakePng, '<svg><script>alert(1)</script></svg>')

    const seen = []
    let redirectLocation = 'https://cdn.example.com/out.png'
    const fetcher = async (url, init = {}) => {
      seen.push({ url: String(url), headers: init.headers || {} })
      const u = new URL(String(url))
      if (u.origin === 'https://omnimux.ai' && u.pathname === '/api/v1/files/download/redir-cdn') {
        return new Response(null, { status: 302, headers: { location: redirectLocation } })
      }
      if (u.origin === 'https://omnimux.ai' && u.pathname === '/api/v1/files/download/loop') {
        return new Response(null, { status: 302, headers: { location: '/api/v1/files/download/loop' } })
      }
      if (u.origin === 'https://cdn.example.com' && u.pathname === '/out.png') {
        return new Response(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), {
          status: 200,
          headers: { 'content-type': 'image/png' },
        })
      }
      if (u.origin === 'https://cdn.example.com' && u.pathname === '/stream-big.bin') {
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array(12))
            controller.enqueue(new Uint8Array(12))
            controller.close()
          },
        })
        return new Response(stream, { status: 200, headers: { 'content-type': 'application/octet-stream' } })
      }
      return new Response('unexpected', { status: 500 })
    }

    const client = createOfficialClient({
      fetcher,
      siteBaseUrl: 'https://omnimux.ai',
      resolveApiKey: () => undefined,
      resolveAccess: async () => ({ token: 'pat-secret-token', userId: 42 }),
    })

    const api = createInfluencerApi({
      client,
      siteBaseUrl: 'https://omnimux.ai',
      fetcher,
      lookup: async (hostname) => {
        if (hostname === 'rebind.example.com') {
          return [{ address: '10.0.0.1', family: 4 }]
        }
        return [{ address: '93.184.216.34', family: 4 }]
      },
    })

    for (const blocked of [
      'http://169.254.169.254/latest/meta-data/',
      'https://127.0.0.1/secret',
      'https://cdn.example.com:8443/x.png',
      'http://cdn.example.com/x.png',
      'https://rebind.example.com/x.png',
    ]) {
      await assert.rejects(() => api.downloadArtifact(blocked), { code: 'ssrf-blocked' })
    }
    assert.equal(seen.length, 0)

    // Same-origin 302 -> HTTPS CDN strips PAT credentials
    const redirected = await api.downloadArtifact('https://omnimux.ai/api/v1/files/download/redir-cdn')
    assert.equal(redirected.buffer.length, 8)
    assert.equal(seen[0].headers.authorization, 'Bearer pat-secret-token')
    assert.equal(seen[1].url, 'https://cdn.example.com/out.png')
    assert.equal(seen[1].headers.authorization, undefined)
    assert.equal(seen[1].headers['New-Api-User'], undefined)

    // Unsafe redirect hops and excessive redirect chains are blocked before contacting target
    for (const badHop of [
      'https://127.0.0.1/secret',
      'http://cdn.example.com/downgrade.png',
      'https://cdn.example.com:8443/port.png',
    ]) {
      redirectLocation = badHop
      await assert.rejects(() => api.downloadArtifact('https://omnimux.ai/api/v1/files/download/redir-cdn'), {
        code: 'ssrf-blocked',
      })
    }
    await assert.rejects(() => api.downloadArtifact('https://omnimux.ai/api/v1/files/download/loop'), {
      code: 'ssrf-blocked',
    })

    // Streaming cap enforced without Content-Length
    await assert.rejects(() => api.downloadArtifact('https://cdn.example.com/stream-big.bin', { maxBytes: 16 }), {
      code: 'payload-too-large',
    })

    // Local upload rejects symlinks, credential files, and fake SVG payloads
    await assert.rejects(() => api.uploadLocalFile(symlinkPng, { uploadPath: 'photos' }), { code: 'forbidden-path' })
    await assert.rejects(() => api.uploadLocalFile(envFile, { uploadPath: 'photos' }), { code: 'forbidden-path' })
    await assert.rejects(() => api.uploadLocalFile(fakePng, { uploadPath: 'photos' }), { code: 'unsupported-media-type' })
  })
})
