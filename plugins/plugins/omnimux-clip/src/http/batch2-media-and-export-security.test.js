import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, describe, it } from 'node:test'
import { createExportJobs } from '../export-jobs.js'
import { createClipVaultMediaProvider, MAX_IMAGE_UPLOAD_BYTES } from '../media/clipVault.js'
import { ensureClipDirs, resolveClipPaths } from '../paths.js'
import { createProjectStore } from '../store/projectStore.js'
import { createNativeProject, normalizeNativeProject } from '../store/nativeProject.js'
import { sanitizeBackgroundImageUrl } from '../timeline/nativeProjectFields.js'
import { createClipDispatcher, registerClipRoutes } from './routes.js'

const temps = []
afterEach(() => {
  while (temps.length) rmSync(temps.pop(), { recursive: true, force: true })
})

const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
])

function fakeRes() {
  const state = { status: 0, headers: {}, chunks: [], writableEnded: false }
  return {
    state,
    get writableEnded() { return state.writableEnded },
    on() {},
    off() {},
    writeHead(status, headers = {}) {
      state.status = status
      state.headers = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]))
    },
    write(chunk) {
      state.chunks.push(Buffer.from(chunk))
      return true
    },
    end(chunk) {
      if (chunk) state.chunks.push(Buffer.from(chunk))
      state.writableEnded = true
    },
    json() {
      return Buffer.concat(state.chunks).length ? JSON.parse(Buffer.concat(state.chunks).toString('utf8')) : null
    },
  }
}

function makeReq(method, url, headers = {}, chunks = []) {
  const stream = Readable.from(chunks)
  stream.method = method
  stream.url = url
  stream.headers = { host: '127.0.0.1:45120', ...headers }
  return stream
}

function setupHost({ rejectStatus = undefined, onCommitExport } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'clip-batch2-sec-'))
  temps.push(home)
  const paths = ensureClipDirs(resolveClipPaths({ homeDir: home, env: {} }))
  const store = createProjectStore({ paths })
  const vault = createClipVaultMediaProvider({ paths })
  const exportJobs = createExportJobs({
    paths,
    getWorkflowClip: () => ({
      commitExport: onCommitExport ?? (async () => ({ status: 'committed', canvasCommitted: true, workspaceVersion: 2 })),
    }),
  })
  const dispatcher = createClipDispatcher({
    paths,
    store,
    exportJobs,
    getMediaResolver: () => ({
      stat: (handle, auth, signal) => vault.stat(handle, auth, signal),
      open: (handle, auth, signal) => vault.open(handle, auth, signal),
    }),
  })
  let handler
  registerClipRoutes(
    { register(route) { handler = route.handler; return () => {} } },
    dispatcher,
    {
      paths,
      getConnection: () => ({ requestRejection: () => rejectStatus }),
    },
  )
  return { home, paths, store, exportJobs, handler }
}

describe('batch2 HTTP media security and retry-canvas route', () => {
  it('enforces strict magic-byte raster image MIME, rejects SVG/HTML/spoofed bytes with 415, rejects >25 MiB with 413, and sets CSP/CORP on media GET', async () => {
    const { store, handler } = setupHost()
    const projectId = 'proj_bg_sec'
    const mediaId = 'bg_img_1'
    const url = `/omnimux-clip/api/projects/${projectId}/media/${mediaId}/bytes`

    // SVG disguised as image/png -> 415
    const svgRes = fakeRes()
    await handler(
      makeReq('PUT', url, {
        'content-type': 'application/octet-stream',
        'x-clip-media-purpose': 'background-image',
        'x-clip-media-mime': 'image/png',
        'x-clip-media-name': 'evil.png',
      }, [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')]),
      svgRes,
    )
    assert.equal(svgRes.state.status, 415)

    // HTML disguised as image/png -> 415
    const htmlRes = fakeRes()
    await handler(
      makeReq('PUT', url, {
        'content-type': 'application/octet-stream',
        'x-clip-media-purpose': 'background-image',
        'x-clip-media-mime': 'image/png',
        'x-clip-media-name': 'page.png',
      }, [Buffer.from('<!doctype html><html><body>x</body></html>')]),
      htmlRes,
    )
    assert.equal(htmlRes.state.status, 415)

    // Random non-image bytes disguised as .png + image/png -> 415 (NO extension/claim fallback)
    const spoofRes = fakeRes()
    await handler(
      makeReq('PUT', url, {
        'content-type': 'application/octet-stream',
        'x-clip-media-purpose': 'background-image',
        'x-clip-media-mime': 'image/png',
        'x-clip-media-name': 'fake.png',
      }, [Buffer.from('NOT_A_REAL_PNG_MAGIC_HEADER_AT_ALL')]),
      spoofRes,
    )
    assert.equal(spoofRes.state.status, 415)

    // Oversized > 25 MiB background image -> 413
    const bigRes = fakeRes()
    const chunk = Buffer.alloc(1024 * 1024, 0x41)
    const chunks = Array.from({ length: Math.ceil((MAX_IMAGE_UPLOAD_BYTES + 1) / chunk.length) }, (_, idx) =>
      idx === 0 ? Buffer.concat([PNG_BYTES, chunk.subarray(PNG_BYTES.length)]) : chunk,
    )
    await handler(
      makeReq('PUT', url, {
        'content-type': 'application/octet-stream',
        'x-clip-media-purpose': 'background-image',
        'x-clip-media-mime': 'image/png',
        'x-clip-media-name': 'huge.png',
      }, chunks),
      bigRes,
    )
    assert.equal(bigRes.state.status, 413)

    // Real PNG magic bytes -> 200
    const okRes = fakeRes()
    await handler(
      makeReq('PUT', url, {
        'content-type': 'application/octet-stream',
        'x-clip-media-purpose': 'background-image',
        'x-clip-media-mime': 'image/png',
        'x-clip-media-name': 'bg.png',
      }, [PNG_BYTES]),
      okRes,
    )
    assert.equal(okRes.state.status, 200)
    const uploaded = okRes.json()
    assert.equal(uploaded.mimeType, 'image/png')
    assert.equal(uploaded.sha256, createHash('sha256').update(PNG_BYTES).digest('hex'))

    // Save project referencing the uploaded background media handle and verify GET headers
    const project = createNativeProject(projectId, 'BG Test')
    project.mediaLibrary.items.push({
      id: mediaId,
      name: 'bg.png',
      type: 'image',
      metadata: { duration: 0, width: 1, height: 1, frameRate: 0, codec: 'image/png', sampleRate: 0, channels: 0, fileSize: PNG_BYTES.length },
      omnimuxSource: { id: mediaId, version: `sha256:${uploaded.sha256}`, digest: uploaded.sha256, handle: uploaded.handle },
    })
    store.create(projectId, project)

    const getRes = fakeRes()
    await handler(makeReq('GET', url, {}), getRes)
    assert.equal(getRes.state.status, 200)
    assert.equal(getRes.state.headers['content-security-policy'], "sandbox; default-src 'none'")
    assert.equal(getRes.state.headers['cross-origin-resource-policy'], 'same-origin')
    assert.equal(getRes.state.headers['x-content-type-options'], 'nosniff')
  })

  it('authenticates POST /exports/:exportJobId/retry-canvas with requestRejection and x-clip-export-proof', async () => {
    let commits = 0
    const { paths, exportJobs, handler } = setupHost({
      onCommitExport: async () => {
        commits += 1
        return { status: 'committed', canvasCommitted: true, workspaceVersion: 5 }
      },
    })
    const projectId = 'clip_node_retry_1'
    const reserved = exportJobs.begin({
      requestId: 'req-retry-1',
      projectId,
      projectRevision: 1,
      revisionEpoch: 0,
      editorInstanceId: 'editor-1',
      manualWindowId: 'win-1',
      binding: { workspaceId: 'ws_1', nodeId: 'node_1', projectId },
    })

    // Stage a persisted file.json + canvas.json in failed state to exercise retryCanvas().
    const jobDir = join(paths.exportsDir, 'jobs', String(reserved.exportJobId))
    mkdirSync(jobDir, { recursive: true })
    const mp4Path = join(jobDir, 'video.mp4')
    writeFileSync(mp4Path, Buffer.from('mp4-bytes'))
    writeFileSync(join(jobDir, 'file.json'), JSON.stringify({
      bytes: 9,
      output: { videoPath: mp4Path, revision: '1:9', durationMs: 1000, width: 1280, height: 720 },
      superseded: false,
    }))
    writeFileSync(join(jobDir, 'canvas.json'), JSON.stringify({
      status: 'canvas-failed',
      error: { code: 'canvas-commit-failed', message: 'try again' },
    }))

    const routeUrl = `/omnimux-clip/api/exports/${reserved.exportJobId}/retry-canvas?projectId=${projectId}`

    // Missing proof -> 403
    const missingProof = fakeRes()
    await handler(makeReq('POST', routeUrl, {}), missingProof)
    assert.equal(missingProof.state.status, 403)
    assert.equal(commits, 0)

    // Wrong proof -> 403
    const badProof = fakeRes()
    await handler(makeReq('POST', routeUrl, { 'x-clip-export-proof': 'A'.repeat(43) }), badProof)
    assert.equal(badProof.state.status, 403)
    assert.equal(commits, 0)

    // Wrong projectId -> 403
    const badProject = fakeRes()
    await handler(
      makeReq('POST', `/omnimux-clip/api/exports/${reserved.exportJobId}/retry-canvas?projectId=other_proj`, {
        'x-clip-export-proof': reserved.uploadToken,
      }),
      badProject,
    )
    assert.equal(badProject.state.status, 403)
    assert.equal(commits, 0)

    // Unauthenticated requestRejected -> 401
    const unauth = setupHost({ rejectStatus: 401 })
    const unauthRes = fakeRes()
    await unauth.handler(
      makeReq('POST', routeUrl, { 'x-clip-export-proof': reserved.uploadToken }),
      unauthRes,
    )
    assert.equal(unauthRes.state.status, 401)

    // Valid proof + projectId -> 200 committed
    const okRes = fakeRes()
    await handler(makeReq('POST', routeUrl, { 'x-clip-export-proof': reserved.uploadToken }), okRes)
    assert.equal(okRes.state.status, 200)
    assert.equal(okRes.json().status, 'committed')
    assert.equal(okRes.json().canvasCommitted, true)
    assert.equal(commits, 1)
  })

  it('rejects disallowed schemes in persisted clip.metadata.backgroundRemoval.backgroundImageUrl', () => {
    const projectId = 'proj_bg_norm'
    const validUrl = `/omnimux-clip/api/projects/${projectId}/media/bg_1/bytes`
    assert.equal(sanitizeBackgroundImageUrl(validUrl), validUrl)

    const makeProject = (bgUrl) => {
      const p = createNativeProject(projectId, 'Norm Test')
      p.mediaLibrary.items.push({ id: 'm1', name: 'a.mp4', type: 'video', metadata: {} })
      p.timeline.tracks.push({
        id: 't1',
        type: 'video',
        name: 'V1',
        clips: [{
          id: 'c1',
          mediaId: 'm1',
          startTime: 0,
          duration: 5,
          metadata: {
            backgroundRemoval: {
              enabled: true,
              mode: 'image',
              blurAmount: 0,
              backgroundColor: '#000000',
              backgroundImageMediaId: 'bg_1',
              backgroundImageUrl: bgUrl,
              edgeBlur: 2,
              threshold: 0.7,
            },
          },
        }],
      })
      return p
    }

    const ok = normalizeNativeProject(makeProject(validUrl), projectId)
    assert.equal(ok.timeline.tracks[0].clips[0].metadata.backgroundRemoval.backgroundImageUrl, validUrl)

    for (const bad of [
      'javascript:alert(1)',
      'data:image/png;base64,iVBORw0KGgo=',
      'file:///tmp/x.png',
      'blob:https://example.invalid/1234',
      'https://evil.example/a.png',
    ]) {
      assert.throws(
        () => normalizeNativeProject(makeProject(bad), projectId),
        (err) => err.code === 'invalid-json',
        `Expected invalid-json for ${bad}`,
      )
    }
  })

  it('exposes positive integer systemMemoryBytes from GET /health', async () => {
    const { handler } = setupHost()
    const req = makeReq('GET', '/omnimux-clip/api/health')
    const res = fakeRes()
    await handler(req, res)
    assert.equal(res.state.status, 200)
    const body = res.json()
    assert.equal(body.clip, true)
    assert.ok(Number.isSafeInteger(body.systemMemoryBytes) && body.systemMemoryBytes > 0, `unexpected systemMemoryBytes: ${body.systemMemoryBytes}`)
  })
})
