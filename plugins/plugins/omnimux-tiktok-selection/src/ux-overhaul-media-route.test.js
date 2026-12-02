import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import http from 'node:http'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { createAssetsPipeline } from './assets-pipeline.js'
import { createDataSourceAdapter } from './datasource.js'
import { createSelectionDispatcher } from './dispatcher.js'
import { createHttpHandler, registerSelectionRoutes, ROUTE_PREFIX, sendMediaStream } from './http-routes.js'
import { createSelectionScheduler } from './scheduler.js'
import { createSelectionStore } from './store.js'
import { createThreeGateEngine } from './three-gate.js'

function makeTestStack() {
  const rootDir = mkdtempSync(join(tmpdir(), 'ttsel-media-'))
  const store = createSelectionStore({ rootDir })
  const dataSource = createDataSourceAdapter({ store, getService: () => null })
  const threeGate = createThreeGateEngine({ store, dataSource, getService: () => null })
  const assetsPipeline = createAssetsPipeline({ store, dataSource, getService: () => null })
  const scheduler = createSelectionScheduler({ store, dataSource, threeGate, assetsPipeline })
  const dispatcher = createSelectionDispatcher({ store, dataSource, threeGate, assetsPipeline, scheduler })
  const http = createHttpHandler(dispatcher)
  return {
    rootDir,
    store,
    dispatcher,
    http,
    cleanup() {
      scheduler.dispose()
      threeGate.dispose()
      rmSync(rootDir, { recursive: true, force: true })
    },
  }
}

function makeMockStreamResponse() {
  const res = new EventEmitter()
  res.status = 0
  res.headers = {}
  res.headersSent = false
  const chunks = []
  res.writeHead = (status, headers = {}) => {
    res.status = status
    res.headers = headers
    res.headersSent = true
  }
  res.write = (chunk) => {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    return true
  }
  res.end = (chunk) => {
    if (chunk !== undefined) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    res.body = Buffer.concat(chunks)
    res.emit('finish')
  }
  res.destroy = () => {
    res.emit('close')
  }
  return res
}

describe('GET /omnimux/tiktok-selection/assets/media/:itemId/:slotId', () => {
  it('streams verified image and video assets with nosniff headers under Host auth', async () => {
    const stack = makeTestStack()
    try {
      const { added } = stack.store.ingestProducts([{ productId: 'prod-media-1', region: 'US', title: 'Media Product' }])
      const itemId = added[0].id
      const prodDir = join(stack.store.paths.assetsDir, 'prod-media-1')
      mkdirSync(prodDir, { recursive: true })
      const imgFile = join(prodDir, 'img_1.png')
      const vidFile = join(prodDir, 'vid_1.mp4')
      const pngBytes = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('PNG_BODY_12345')])
      const mp4Bytes = Buffer.concat([Buffer.from([0x00, 0x00, 0x00, 0x18]), Buffer.from('ftypisom'), Buffer.from('MP4_BODY_67890')])
      writeFileSync(imgFile, pngBytes)
      writeFileSync(vidFile, mp4Bytes)

      stack.store.updateLibraryItem(itemId, {
        generatedImages: [{ id: 'img_1', kind: 'image', status: 'ready', path: imgFile }],
        generatedVideos: [{ id: 'vid_1', kind: 'video', status: 'ready', path: vidFile }],
      })

      let route = null
      registerSelectionRoutes(
        { register(r) { route = r; return () => {} } },
        stack.dispatcher,
        undefined,
        { getConnection: () => ({ requestRejection: () => undefined }) },
      )
      assert.equal(route.auth, 'required')

      const imgRes = makeMockStreamResponse()
      await new Promise((resolve) => {
        imgRes.once('finish', resolve)
        void route.handler({ method: 'GET', url: `${ROUTE_PREFIX}/assets/media/${itemId}/img_1`, headers: {} }, imgRes)
      })
      assert.equal(imgRes.status, 200)
      assert.equal(imgRes.headers['Content-Type'], 'image/png')
      assert.equal(imgRes.headers['X-Content-Type-Options'], 'nosniff')
      assert.equal(imgRes.headers['Content-Security-Policy'], "sandbox; default-src 'none'")
      assert.equal(imgRes.headers['Cross-Origin-Resource-Policy'], 'same-origin')
      assert.deepEqual(imgRes.body, pngBytes)

      const vidRes = makeMockStreamResponse()
      await new Promise((resolve) => {
        vidRes.once('finish', resolve)
        void route.handler({ method: 'GET', url: `${ROUTE_PREFIX}/assets/media/${itemId}/vid_1`, headers: {} }, vidRes)
      })
      assert.equal(vidRes.status, 200)
      assert.equal(vidRes.headers['Content-Type'], 'video/mp4')
      assert.equal(vidRes.headers['X-Content-Type-Options'], 'nosniff')
      assert.equal(vidRes.headers['Content-Security-Policy'], "sandbox; default-src 'none'")
      assert.equal(vidRes.headers['Cross-Origin-Resource-Policy'], 'same-origin')
      assert.deepEqual(vidRes.body, mp4Bytes)

      // Unauthenticated request returns 401
      let rejectedRoute = null
      registerSelectionRoutes(
        { register(r) { rejectedRoute = r; return () => {} } },
        stack.dispatcher,
        undefined,
        { getConnection: () => ({ requestRejection: () => 401 }) },
      )
      const unauthRes = makeMockStreamResponse()
      await rejectedRoute.handler({ method: 'GET', url: `${ROUTE_PREFIX}/assets/media/${itemId}/img_1`, headers: {} }, unauthRes)
      assert.equal(unauthRes.status, 401)
    } finally {
      stack.cleanup()
    }
  })

  it('rejects symlink escape outside assetsDir with 403 and rejects non-media extensions with 400', async () => {
    const stack = makeTestStack()
    const outsideDir = mkdtempSync(join(tmpdir(), 'ttsel-outside-'))
    try {
      const secretFile = join(outsideDir, 'secret.png')
      writeFileSync(secretFile, 'SECRET')

      const prodDir = join(stack.store.paths.assetsDir, 'prod-sec-1')
      mkdirSync(prodDir, { recursive: true })
      const symlinkPath = join(prodDir, 'escape.png')
      symlinkSync(secretFile, symlinkPath)

      const svgPath = join(prodDir, 'xss.svg')
      writeFileSync(svgPath, '<svg onload="alert(1)"/>')

      const spoofedPngPath = join(prodDir, 'spoofed.png')
      writeFileSync(spoofedPngPath, '<html><script>alert(1)</script></html>')

      const { added } = stack.store.ingestProducts([{ productId: 'prod-sec-1', region: 'US', title: 'Security Product' }])
      const itemId = added[0].id
      stack.store.updateLibraryItem(itemId, {
        generatedImages: [
          { id: 'slot-escape', kind: 'image', status: 'ready', path: symlinkPath },
          { id: 'slot-svg', kind: 'image', status: 'ready', path: svgPath },
          { id: 'slot-spoof', kind: 'image', status: 'ready', path: spoofedPngPath },
          { id: 'slot-missing', kind: 'image', status: 'ready', path: join(prodDir, 'does-not-exist.png') },
        ],
      })

      const resEscape = await stack.http.dispatch({
        method: 'GET',
        url: `${ROUTE_PREFIX}/assets/media/${itemId}/slot-escape`,
      })
      assert.equal(resEscape.status, 403)
      assert.equal(resEscape.body.error, 'forbidden')

      const resSvg = await stack.http.dispatch({
        method: 'GET',
        url: `${ROUTE_PREFIX}/assets/media/${itemId}/slot-svg`,
      })
      assert.equal(resSvg.status, 400)
      assert.equal(resSvg.body.error, 'invalid-request')

      const resSpoof = await stack.http.dispatch({
        method: 'GET',
        url: `${ROUTE_PREFIX}/assets/media/${itemId}/slot-spoof`,
      })
      assert.equal(resSpoof.status, 400)
      assert.equal(resSpoof.body.error, 'invalid-request')

      const resMissing = await stack.http.dispatch({
        method: 'GET',
        url: `${ROUTE_PREFIX}/assets/media/${itemId}/slot-missing`,
      })
      assert.equal(resMissing.status, 404)
    } finally {
      rmSync(outsideDir, { recursive: true, force: true })
      stack.cleanup()
    }
  })

  it('closes opened FileHandle on premature response close or writeHead error without leaking descriptors', async () => {
    const stack = makeTestStack()
    try {
      const { added } = stack.store.ingestProducts([{ productId: 'prod-fd-1', region: 'US', title: 'FD Product' }])
      const itemId = added[0].id
      const prodDir = join(stack.store.paths.assetsDir, 'prod-fd-1')
      mkdirSync(prodDir, { recursive: true })
      const imgFile = join(prodDir, 'big.png')
      const validBigPng = Buffer.alloc(128 * 1024, 65)
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(validBigPng, 0)
      writeFileSync(imgFile, validBigPng)
      stack.store.updateLibraryItem(itemId, {
        generatedImages: [{ id: 'img_fd', kind: 'image', status: 'ready', path: imgFile }],
      })

      // Case 1: premature response close destroys stream and closes fileHandle
      const mediaRes1 = await stack.dispatcher.getAssetMedia({ itemId, slotId: 'img_fd' })
      assert.ok(mediaRes1.fileHandle, 'getAssetMedia must return validated fileHandle')
      const abortRes = makeMockStreamResponse()
      let closedPromise = new Promise((resolve) => { abortRes.once('close', resolve) })
      abortRes.write = () => {
        abortRes.destroy()
        return false
      }
      sendMediaStream(abortRes, 200, mediaRes1)
      await closedPromise
      await new Promise((r) => setTimeout(r, 20))
      await assert.rejects(() => mediaRes1.fileHandle.stat(), /closed|EBADF/i)

      // Case 2: synchronous writeHead failure closes fileHandle immediately
      const mediaRes2 = await stack.dispatcher.getAssetMedia({ itemId, slotId: 'img_fd' })
      const throwingRes = new EventEmitter()
      throwingRes.writeHead = () => { throw new Error('socket gone') }
      throwingRes.destroy = () => {}
      assert.throws(() => sendMediaStream(throwingRes, 200, mediaRes2), /socket gone/)
      await new Promise((r) => setTimeout(r, 20))
      await assert.rejects(() => mediaRes2.fileHandle.stat(), /closed|EBADF/i)

      // Case 3: already-closed response passed to sendMediaStream closes fileHandle without piping
      const mediaRes3 = await stack.dispatcher.getAssetMedia({ itemId, slotId: 'img_fd' })
      const preClosedRes = makeMockStreamResponse()
      preClosedRes.destroyed = true
      sendMediaStream(preClosedRes, 200, mediaRes3)
      assert.equal(preClosedRes.headersSent, false)
      await new Promise((r) => setTimeout(r, 20))
      await assert.rejects(() => mediaRes3.fileHandle.stat(), /closed|EBADF/i)

      // Case 4: real Node http.Server connection aborts while async getAssetMedia is in flight
      let openedHandle = null
      let releaseSlowMedia
      const origGetAssetMedia = stack.dispatcher.getAssetMedia
      const slowDispatcher = {
        ...stack.dispatcher,
        async getAssetMedia(args) {
          openedHandle = await origGetAssetMedia(args)
          await new Promise((resolve) => { releaseSlowMedia = resolve })
          return openedHandle
        },
      }
      let registeredRoute = null
      registerSelectionRoutes(
        { register(r) { registeredRoute = r; return () => {} } },
        slowDispatcher,
        undefined,
        { getConnection: () => ({ requestRejection: () => undefined }) },
      )
      const server = http.createServer((req, res) => {
        void registeredRoute.handler(req, res)
      })
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
      try {
        const { port } = server.address()
        await new Promise((resolve) => {
          const clientReq = http.get(`http://127.0.0.1:${port}${ROUTE_PREFIX}/assets/media/${itemId}/img_fd`)
          clientReq.on('error', () => {})
          setTimeout(() => {
            clientReq.destroy()
            setTimeout(() => {
              releaseSlowMedia?.()
              setTimeout(resolve, 40)
            }, 30)
          }, 30)
        })
        assert.ok(openedHandle?.fileHandle, 'dispatcher opened handle before client abort')
        await assert.rejects(() => openedHandle.fileHandle.stat(), /closed|EBADF/i)
      } finally {
        await new Promise((resolve) => server.close(resolve))
      }

      // Case 5: synchronous stream setup throw AFTER writeHead destroys ServerResponse without ERR_HTTP_HEADERS_SENT and closes FileHandle
      let throwHandle = null
      const throwDispatcher = {
        ...stack.dispatcher,
        async getAssetMedia(args) {
          const media = await origGetAssetMedia(args)
          throwHandle = media.fileHandle
          return {
            ...media,
            fileHandle: {
              close: () => media.fileHandle.close(),
              createReadStream: () => { throw new Error('boom-after-headers') },
            },
          }
        },
      }
      let throwRoute = null
      registerSelectionRoutes(
        { register(r) { throwRoute = r; return () => {} } },
        throwDispatcher,
        undefined,
        { getConnection: () => ({ requestRejection: () => undefined }) },
      )
      const errServer = http.createServer((req, res) => {
        void throwRoute.handler(req, res)
      })
      await new Promise((resolve) => errServer.listen(0, '127.0.0.1', resolve))
      try {
        const { port } = errServer.address()
        const clientOutcome = await new Promise((resolve) => {
          const clientReq = http.get(`http://127.0.0.1:${port}${ROUTE_PREFIX}/assets/media/${itemId}/img_fd`, (clientRes) => {
            clientRes.on('error', () => resolve('res-error'))
            clientRes.on('aborted', () => resolve('res-aborted'))
            clientRes.on('close', () => resolve('res-close'))
          })
          clientReq.on('error', () => resolve('req-error'))
          clientReq.on('close', () => resolve('req-close'))
        })
        assert.notEqual(clientOutcome, '')
        await new Promise((r) => setTimeout(r, 20))
        await assert.rejects(() => throwHandle.stat(), /closed|EBADF/i)
      } finally {
        await new Promise((resolve) => errServer.close(resolve))
      }
    } finally {
      stack.cleanup()
    }
  })
})
