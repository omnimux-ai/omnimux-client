import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { apply as applyAssets } from '../../plugins/omnimux-assets/src/index.js'
import { createMediaResolver } from '../../plugins/omnimux/src/host/media-resolver.js'
import { createClipDispatcher, registerClipRoutes } from '../../plugins/omnimux-clip/src/http/routes.js'
import { authorizeClipEditOperations } from '../../plugins/omnimux-clip/src/media/authorizeToolMedia.js'
import { createClipVaultMediaProvider } from '../../plugins/omnimux-clip/src/media/clipVault.js'
import { createMediaTransferRegistry } from '../../plugins/omnimux-clip/src/media/mediaTransfer.js'
import { createMotionClipService } from '../../plugins/omnimux-clip/src/motion/service.js'
import { ensureClipDirs, resolveClipPaths } from '../../plugins/omnimux-clip/src/paths.js'
import { createProjectStore } from '../../plugins/omnimux-clip/src/store/projectStore.js'
import { createClipTools } from '../../plugins/omnimux-clip/src/tools.js'

const here = dirname(fileURLToPath(import.meta.url))
const clipClientDir = join(here, '..', '..', 'plugins', 'omnimux-clip', 'src', 'client')
const clipVendorDir = join(clipClientDir, 'openreel') + '/'
const require = createRequire(join(here, '..', '..', 'plugins', 'omnimux-clip', 'package.json'))

async function loadNativeEditRuntime() {
  const built = await build({
    stdin: {
      contents: `
        export { executeNativeEdit } from './live/native-edit';
        export { useProjectStore } from './openreel/web/stores/project-store';
        export { getMediaEngine } from './openreel/core/media/mediabunny-engine';
        export { EffectsBridge } from './openreel/web/bridges/effects-bridge';
      `,
      resolveDir: clipClientDir,
      loader: 'ts',
    },
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    packages: 'external',
    jsx: 'automatic',
    alias: {
      '@openreel/core': `${clipVendorDir}core`,
      '@openreel/ui': `${clipVendorDir}ui`,
      '@openreel/agent': `${clipVendorDir}agent`,
      '@openreel/creation-schema': `${clipVendorDir}creation-schema`,
    },
    define: { 'import.meta.env': '{}', 'import.meta.hot': 'undefined', 'import.meta.url': JSON.stringify(import.meta.url) },
    loader: { '.wgsl': 'text', '.css': 'empty', '.svg': 'dataurl', '.wasm': 'dataurl' },
    plugins: [{
      name: 'unused-browser-workers',
      setup(pluginBuild) {
        pluginBuild.onResolve({ filter: /\?worker&url$/ }, () => ({ path: 'worker', namespace: 'worker' }))
        pluginBuild.onLoad({ filter: /.*/, namespace: 'worker' }, () => ({ contents: 'export default "about:blank"' }))
      },
    }],
  })
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: () => null, setItem() {}, removeItem() {} },
  })
  globalThis.OffscreenCanvas = class {
    constructor(width, height) { this.width = width; this.height = height }
    getContext() { return { drawImage() {} } }
  }
  globalThis.self = {}
  const mod = { exports: {} }
  new Function('require', 'module', 'exports', built.outputFiles[0].text)(require, mod, mod.exports)
  return mod.exports
}

function fakeMp4(tag) {
  return Buffer.concat([
    Buffer.from([0x00, 0x00, 0x00, 0x18]),
    Buffer.from('ftypisom'),
    Buffer.from([0x00, 0x00, 0x02, 0x00]),
    Buffer.from(`isommp41-${tag}`),
  ])
}

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

test('end-to-end motion clip render -> media-transfer HTTP fetch -> import_media -> hot relink + trim clamp + single-step Undo', async (t) => {
  const native = await loadNativeEditRuntime()
  t.mock.method(native.EffectsBridge.prototype, 'initialize', async () => {})
  const engine = native.getMediaEngine()
  t.mock.method(engine, 'initialize', async () => {})
  let mockedDuration = 4
  t.mock.method(engine, 'extractMetadata', async () => ({
    canDecode: true,
    duration: mockedDuration,
    width: 1080,
    height: 1920,
    frameRate: 30,
    codec: 'avc',
    sampleRate: 0,
    channels: 0,
    fileSize: 1024,
    hasVideo: true,
    hasAudio: false,
  }))

  const home = realpathSync(mkdtempSync(join(tmpdir(), 'clip-motion-relink-')))
  const paths = ensureClipDirs(resolveClipPaths({ homeDir: home, env: {} }))
  const store = createProjectStore({ paths })
  const resolver = createMediaResolver()
  const unregisterVault = resolver.registerProvider(createClipVaultMediaProvider({ paths }))
  const mediaTransfers = createMediaTransferRegistry()

  const motionService = createMotionClipService({
    paths,
    getMediaResolver: () => resolver,
    chromeProbe: async () => '/mock/chrome',
    ffmpegProbe: async () => ({ ffmpeg: 'ffmpeg', ffprobe: 'ffprobe', version: '7.1', missing: false }),
    renderer: async ({ spec, outputMp4Path }) => {
      writeFileSync(outputMp4Path, fakeMp4(`metric=${spec.params.metric}-dur=${spec.durationSec}`))
      return {
        probe: { codec: 'h264', pixFmt: 'yuv420p', width: spec.width, height: spec.height, nbFrames: spec.totalFrames, durationSec: spec.durationSec },
        previewBuffers: { start: TINY_PNG, mid: TINY_PNG, end: TINY_PNG },
        blockedRequests: 0,
        ffmpegVersion: '7.1',
      }
    },
  })

  const dispatcher = createClipDispatcher({
    paths,
    store,
    getMediaResolver: () => resolver,
    motionService,
    mediaTransfers,
  })
  const tools = createClipTools({
    store,
    getMediaResolver: () => resolver,
    motionService,
    mediaTransfers,
  })
  const motionTool = tools.find((tool) => tool.name === 'clip_motion_clip')

  let routeHandler
  registerClipRoutes({ register(route) { routeHandler = route.handler; return () => {} } }, dispatcher, {
    getConnection: () => ({ requestRejection: () => undefined }),
    getHubEvents: () => ({
      authorizeWindow: () => ({
        isAlive: () => true,
        getViewport: () => ({ sessionId: 'sess-e2e' }),
      }),
    }),
  })

  t.after(() => {
    unregisterVault()
    motionService.dispose()
    mediaTransfers.clear()
    rmSync(home, { recursive: true, force: true })
  })

  async function resolveTransfer(operation) {
    const req = Object.assign(Readable.from([]), {
      method: 'GET',
      url: operation.resolvedMedia.transferUrl,
      headers: { host: '127.0.0.1:45120', 'test-window-proof': 'ok' },
    })
    const chunks = []
    let status = 0
    await routeHandler(req, {
      writeHead(s) { status = s },
      write(c) { chunks.push(Buffer.from(c)); return true },
      end(c) { if (c) chunks.push(Buffer.from(c)) },
      on() {},
      off() {},
    })
    assert.equal(status, 200)
    const file = new File([Buffer.concat(chunks)], operation.resolvedMedia.name || 'motion.mp4', { type: 'video/mp4' })
    return {
      file,
      source: {
        id: operation.resolvedMedia.sourceId,
        version: `sha256:${operation.resolvedMedia.sha256}`,
        digest: operation.resolvedMedia.sha256,
        handle: operation.resolvedMedia.handle,
      },
    }
  }

  // 1. Render v1 (4s) via clip_motion_clip
  const html = '<html><body><script>window.__OMNIMUX_MOTION__.onFrame(()=>{})</script></body></html>'
  const v1 = await motionTool.execute({
    action: 'render',
    name: 'KPI Chart',
    html,
    params: { metric: 32 },
    durationSec: 4,
    fps: 30,
  }, { session: { id: 'sess-e2e' } })

  // 2. Authorize & import v1 into native OpenReel project via motionClipId + add clip on timeline + unrelated voice track
  const projStore = native.useProjectStore.getState()
  projStore.createNewProject('Motion Relink Test', { width: 1080, height: 1920, frameRate: 30 })

  const authorizedImport = await authorizeClipEditOperations(
    {
      description: 'Import motion v1',
      operations: [
        { type: 'add_track', trackType: 'video', trackId: 'v_main' },
        { type: 'import_media', mediaId: 'med_motion', motionClipId: v1.motionClipId, trackId: 'v_main', placeOnTimeline: true },
        { type: 'import_subtitles', cues: [{ text: 'Keep subtitle intact', startSec: 0, endSec: 2 }] },
      ],
    },
    { command: { projectId: 'demo' }, sessionId: 'sess-e2e', getMediaResolver: () => resolver, getMotionService: () => motionService, mediaTransfers },
  )
  assert.ok(authorizedImport.operations[1].resolvedMedia.transferUrl.includes('/media-transfer/'))

  await native.executeNativeEdit(
    { operations: authorizedImport.operations, description: 'Import motion v1' },
    { assertCurrent: () => {}, resolveMedia: resolveTransfer },
  )
  let current = native.useProjectStore.getState().getFullProject()
  assert.equal(current.mediaLibrary.items[0].omnimuxSource.digest, v1.sha256)
  assert.equal(current.timeline.tracks.find((tr) => tr.id === 'v_main').clips[0].duration, 4)

  // 3. Render shorter v2 (2.5s) via expectedVersion optimistic lock
  mockedDuration = 2.5
  const v2 = await motionTool.execute({
    action: 'render',
    motionClipId: v1.motionClipId,
    expectedVersion: 1,
    params: { metric: 48 },
    durationSec: 2.5,
  }, { session: { id: 'sess-e2e' } })
  assert.equal(v2.version, 2)
  assert.notEqual(v2.sha256, v1.sha256)

  // 4. Relink with allowVersionUpdate=false MUST fail with media-version-mismatch
  const relinkNoForce = await authorizeClipEditOperations(
    {
      description: 'Attempt stale relink',
      operations: [{ type: 'relink_media', mediaId: 'med_motion', source: { motionClipId: v1.motionClipId }, allowVersionUpdate: false }],
    },
    { command: { projectId: 'demo' }, sessionId: 'sess-e2e', getMediaResolver: () => resolver, getMotionService: () => motionService, mediaTransfers },
  )
  await assert.rejects(
    native.executeNativeEdit({ operations: relinkNoForce.operations, description: 'Attempt stale relink' }, { assertCurrent: () => {}, resolveMedia: resolveTransfer }),
    (err) => err?.code === 'media-version-mismatch',
  )

  // 5. Relink with allowVersionUpdate=true clamps 4s trim to 2.5s, preserves subtitle track, and supports single-step Undo back to v1
  const relinkForce = await authorizeClipEditOperations(
    {
      description: 'Hot update motion v2',
      operations: [{ type: 'relink_media', mediaId: 'med_motion', source: { motionClipId: v1.motionClipId }, allowVersionUpdate: true }],
    },
    { command: { projectId: 'demo' }, sessionId: 'sess-e2e', getMediaResolver: () => resolver, getMotionService: () => motionService, mediaTransfers },
  )
  const relinkRes = await native.executeNativeEdit(
    { operations: relinkForce.operations, description: 'Hot update motion v2' },
    { assertCurrent: () => {}, resolveMedia: resolveTransfer },
  )
  assert.equal(relinkRes.results[0].versionUpdated, true)
  assert.equal(relinkRes.results[0].clampedClipCount, 1)

  current = native.useProjectStore.getState().getFullProject()
  assert.equal(current.mediaLibrary.items[0].omnimuxSource.digest, v2.sha256)
  assert.equal(current.timeline.tracks.find((tr) => tr.id === 'v_main').clips[0].duration, 2.5)
  assert.equal(current.timeline.subtitles.find((s) => s.text === 'Keep subtitle intact')?.text, 'Keep subtitle intact')

  // Single-step Undo restores v1 digest and 4s duration cleanly
  await native.useProjectStore.getState().undo()
  current = native.useProjectStore.getState().getFullProject()
  assert.equal(current.mediaLibrary.items[0].omnimuxSource.digest, v1.sha256)
  assert.equal(current.timeline.tracks.find((tr) => tr.id === 'v_main').clips[0].duration, 4)
})

test('saveToAssets persists long slash-containing motion clip names into real omnimux-assets and recovers when asset is deleted', async (t) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'clip-motion-assets-')))
  const priorHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  let assetLibrary
  let assetsHttpHandler
  let assetsCleanup
  applyAssets({
    provide(name, value) {
      if (name === 'assetLibrary') assetLibrary = value
    },
    webServer: {
      register(route) {
        assetsHttpHandler = route.handler
        return () => {}
      },
    },
    get(name) {
      if (name === 'connection') return { requestRejection: () => undefined }
      return undefined
    },
    effect(fn) {
      assetsCleanup = fn()
    },
    tools: { register() {} },
    systemPrompt: { section() {} },
  })
  const paths = ensureClipDirs(resolveClipPaths({ homeDir: home, env: { DSH_HOME: home } }))
  let seq = 0
  const motionService = createMotionClipService({
    paths,
    getAssetLibrary: () => assetLibrary,
    chromeProbe: async () => '/mock/chrome',
    ffmpegProbe: async () => ({ ffmpeg: 'ffmpeg', ffprobe: 'ffprobe', version: '7.1', missing: false }),
    renderer: async ({ outputMp4Path }) => {
      seq += 1
      writeFileSync(outputMp4Path, fakeMp4(`asset-${seq}`))
      return {
        probe: { codec: 'h264', pixFmt: 'yuv420p', width: 1080, height: 1920, nbFrames: 60, durationSec: 2 },
        previewBuffers: { start: TINY_PNG, mid: TINY_PNG, end: TINY_PNG },
        blockedRequests: 0,
        ffmpegVersion: '7.1',
      }
    },
  })
  t.after(() => {
    motionService.dispose()
    if (typeof assetsCleanup === 'function') assetsCleanup()
    if (priorHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = priorHome
    rmSync(home, { recursive: true, force: true })
  })

  const html = '<html><body><script>window.__OMNIMUX_MOTION__.onFrame(() => {})</script></body></html>'
  const v1 = await motionService.render({
    name: 'Revenue/Q4 Breakdown Chart Exceeding Forty Characters',
    html,
    saveToAssets: true,
  })
  assert.ok(v1.assetId)
  const stored1 = assetLibrary.getAsset(v1.assetId)
  assert.ok(stored1.name.length <= 40)
  assert.equal(stored1.name.includes('/'), false)
  assert.equal(stored1.files.length, 1)

  const v2 = await motionService.render({
    motionClipId: v1.motionClipId,
    expectedVersion: 1,
    params: { bump: true },
    saveToAssets: true,
  })
  assert.equal(v2.assetId, v1.assetId)
  assert.equal(assetLibrary.getAsset(v1.assetId).files.length, 2)

  // Deleting library asset via real omnimux-assets HTTP delete route forces clean fallback creation of a new asset on v3
  let delStatus = 0
  await assetsHttpHandler(
    Object.assign(Readable.from([Buffer.from(JSON.stringify({ id: v1.assetId }))]), {
      method: 'POST',
      url: '/omnimux/assets/library/delete',
      headers: { host: '127.0.0.1' },
    }),
    {
      writeHead(s) { delStatus = s },
      end() {},
    },
  )
  assert.equal(delStatus, 200)
  const v3 = await motionService.render({
    motionClipId: v1.motionClipId,
    expectedVersion: 2,
    params: { bump: 3 },
    saveToAssets: true,
  })
  assert.ok(v3.assetId && v3.assetId !== v1.assetId)
  assert.ok(assetLibrary.getAsset(v3.assetId).name.length <= 40)
})
