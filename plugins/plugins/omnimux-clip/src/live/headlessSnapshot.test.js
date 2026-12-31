import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { crc32, deflateSync } from 'node:zlib'
import { ClipDomainError } from '../errors.js'
import { createClipVaultMediaProvider } from '../media/clipVault.js'
import { createMediaTransferRegistry } from '../media/mediaTransfer.js'
import { ensureClipDirs, resolveClipPaths } from '../paths.js'
import { createNativeProject } from '../store/nativeProject.js'
import { createProjectStore } from '../store/projectStore.js'
import { createClipTools, registerClipTools } from '../tools.js'
import { createClipCommandBroker } from './command-broker.js'
import {
  collectVisibleMediaIdsAtTimes,
  computeProjectDuration,
  computeSnapshotSampleTimes,
  createSnapshotSandboxServer,
  sanitizeProjectForBrowser,
} from './headlessSnapshot.js'

const binding = { workspaceId: 'ws_snap_hl', nodeId: 'comp_snap', projectId: 'clip_node_snap_hl' }

function makePng(width = 16, height = 16, rgb = [220, 60, 40]) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length, 0)
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(crc32(body) >>> 0, 0)
    return Buffer.concat([len, body, crc])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  const raw = Buffer.alloc((width * 4 + 1) * height)
  for (let y = 0; y < height; y += 1) {
    const row = y * (width * 4 + 1)
    raw[row] = 0
    for (let x = 0; x < width; x += 1) {
      const px = row + 1 + x * 4
      raw[px] = rgb[0]
      raw[px + 1] = rgb[1]
      raw[px + 2] = rgb[2]
      raw[px + 3] = 255
    }
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

function makeHarness(t, { rendererOverride } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'omnimux-clip-snap-hl-'))
  const workspaceDir = join(home, 'workspace')
  mkdirSync(workspaceDir, { recursive: true })
  const paths = ensureClipDirs(resolveClipPaths({ homeDir: home, env: {} }))
  const store = createProjectStore({ paths })
  const mediaTransfers = createMediaTransferRegistry()
  const vaultProvider = createClipVaultMediaProvider({ paths })
  const windows = []
  const workflowClip = {
    resolveBinding(value, sessionId) {
      if (
        value?.workspaceId === binding.workspaceId
        && value?.nodeId === binding.nodeId
        && value?.projectId === binding.projectId
        && sessionId === 'chat-a'
      ) {
        return { ...binding, title: 'Snap Canvas Comp' }
      }
      throw Object.assign(new Error('forbidden'), { code: 'outside-project-boundary' })
    },
  }
  const mediaResolver = {
    async stat(handle) {
      if (handle?.scope === 'clip-vault') return vaultProvider.stat(handle)
      return { status: 'not_found', exists: false }
    },
    async open(handle) {
      if (handle?.scope === 'clip-vault') return vaultProvider.open(handle)
      throw Object.assign(new Error('not found'), { code: 'media-not-found' })
    },
  }
  const broker = createClipCommandBroker({
    getHubEvents: () => ({
      getWindows: (sid) => windows.filter((w) => w.info.getViewport()?.sessionId === sid).map((w) => w.info),
    }),
    getWorkflowClip: () => workflowClip,
    pollMs: 5,
  })
  const rawTools = createClipTools({
    store,
    broker,
    getWorkflowClip: () => workflowClip,
    getMediaResolver: () => mediaResolver,
    mediaTransfers,
    headlessSnapshotRenderer: rendererOverride,
  })
  const registered = []
  registerClipTools({ tools: { register: (tool) => { registered.push(tool); return () => {} } } }, rawTools)
  const tools = new Map(registered.map((tool) => [tool.name, tool]))

  t.after(() => {
    broker.dispose()
    mediaTransfers.clear()
    rmSync(home, { recursive: true, force: true })
  })

  function connectWindow(id, sessionId = 'chat-a') {
    let current = { ok: true, sessionId, surface: { tabId: 'other', instanceId: `tab:other-${id}`, panelOpen: true }, view: null }
    const events = []
    const info = {
      windowInstanceId: id,
      isAlive: () => true,
      getViewport: () => current,
      send(type, payload) {
        events.push({ type, payload })
        return true
      },
    }
    const client = {
      info,
      events,
      showEditor(projectId, revision = 1, revisionEpoch = 0) {
        current = {
          ok: true,
          sessionId,
          surface: { tabId: 'omnimux-clip:studio', instanceId: `tab:${id}`, panelOpen: true },
          view: { extra: { clip: { mode: 'standalone', projectId, editorInstanceId: `ed-${id}`, tabInstanceId: `tab:${id}`, title: projectId, revision, revisionEpoch } } },
        }
        return broker.lease(info, current.view.extra.clip)
      },
    }
    windows.push(client)
    return client
  }

  return {
    home,
    workspaceDir,
    paths,
    store,
    broker,
    tools,
    connectWindow,
    execA: { session: { id: 'chat-a', header: { cwd: workspaceDir } } },
    execB: { session: { id: 'chat-b', header: { cwd: workspaceDir } } },
    execute: (name, args, exec = { session: { id: 'chat-a', header: { cwd: workspaceDir } } }) => tools.get(name).execute(args, exec),
  }
}

describe('headless clip_snapshot helpers & sandbox server', () => {
  it('computes sample times, terminal boundary clamp, and validates bounds', () => {
    const project = createNativeProject('p1', 'Timing')
    project.settings = { ...project.settings, frameRate: 25 }
    project.timeline.tracks = [{
      id: 'v1',
      name: 'V1',
      type: 'video',
      clips: [{ id: 'c1', mediaId: 'm1', startTime: 0, duration: 4, inPoint: 0, outPoint: 4 }],
      transitions: [],
    }]
    project.mediaLibrary.items = [{ id: 'm1', name: 'a.mp4', type: 'video', metadata: { duration: 4 } }]

    assert.deepEqual(computeSnapshotSampleTimes(project, {}), { times: [0], requestedTimes: [0], durationSec: 4 })
    assert.deepEqual(computeSnapshotSampleTimes(project, { times: [0.5, 4] }), {
      times: [0.5, 4 - 1 / 25],
      requestedTimes: [0.5, 4],
      durationSec: 4,
    })
    const ranged = computeSnapshotSampleTimes(project, { fromSec: 1, toSec: 3, count: 2 })
    assert.deepEqual(ranged.times, [1.5, 2.5])
    assert.throws(() => computeSnapshotSampleTimes(project, { times: [5] }), /between 0 and 4/)
    assert.throws(() => computeSnapshotSampleTimes(project, { fromSec: 2, toSec: 2 }), /fromSec < toSec/)
    assert.throws(() => computeSnapshotSampleTimes(project, { times: [0], fromSec: 0, toSec: 1 }), /explicit frame times/)
  })

  it('collects only visible visual media overlapping requested times including nested compounds', () => {
    const project = createNativeProject('p2', 'Visible Media')
    project.mediaLibrary.items = [
      { id: 'img-hit', name: 'hit.png', type: 'image' },
      { id: 'img-miss', name: 'miss.png', type: 'image' },
      { id: 'img-hidden', name: 'hidden.png', type: 'image' },
      { id: 'aud-hit', name: 'vo.wav', type: 'audio' },
      { id: 'img-nested', name: 'nested.png', type: 'image' },
    ]
    project.compoundClips = [{
      id: 'cmp-1',
      name: 'Comp',
      content: {
        duration: 2,
        tracks: [{
          id: 'cv1',
          name: 'CV1',
          type: 'video',
          clips: [{ id: 'nc1', mediaId: 'img-nested', startTime: 0, duration: 2, inPoint: 0, outPoint: 2 }],
          transitions: [],
        }],
      },
    }]
    project.timeline.tracks = [
      {
        id: 'v1',
        name: 'V1',
        type: 'video',
        clips: [
          { id: 'c1', mediaId: 'img-hit', startTime: 0, duration: 2, inPoint: 0, outPoint: 2 },
          { id: 'c2', mediaId: 'img-miss', startTime: 3, duration: 2, inPoint: 0, outPoint: 2 },
          { id: 'c3', mediaId: 'compound:cmp-1', startTime: 0, duration: 2, inPoint: 0, outPoint: 2 },
        ],
        transitions: [],
      },
      {
        id: 'v2',
        name: 'V2',
        type: 'video',
        hidden: true,
        clips: [{ id: 'c4', mediaId: 'img-hidden', startTime: 0, duration: 2, inPoint: 0, outPoint: 2 }],
        transitions: [],
      },
      {
        id: 'a1',
        name: 'A1',
        type: 'audio',
        clips: [{ id: 'c5', mediaId: 'aud-hit', startTime: 0, duration: 2, inPoint: 0, outPoint: 2 }],
        transitions: [],
      },
    ]

    assert.deepEqual(collectVisibleMediaIdsAtTimes(project, [0.5]), ['img-hit', 'img-nested'])
  })

  it('serves tokenized assets with byte-range support and blocks traversal, bad tokens, and POST', async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'clip-snap-srv-'))
    const mediaPath = join(dir, 'sample.bin')
    writeFileSync(mediaPath, Buffer.from('0123456789abcdef'))
    const server = await createSnapshotSandboxServer({
      bundleCode: 'window.__OK__ = true;',
      payloadJson: JSON.stringify({ times: [0] }),
      mediaFiles: [{ filePath: mediaPath, mimeType: 'application/octet-stream' }],
      token: 'tok12345',
    })
    t.after(async () => {
      await server.close()
      rmSync(dir, { recursive: true, force: true })
    })

    const htmlRes = await fetch(server.entryUrl)
    assert.equal(htmlRes.status, 200)
    assert.match(htmlRes.headers.get('content-security-policy') || '', /frame-src 'none'/)
    assert.equal(htmlRes.headers.get('cache-control'), 'no-store')

    const rangeRes = await fetch(`http://127.0.0.1:${server.port}/tok12345/media/0`, {
      headers: { Range: 'bytes=2-5' },
    })
    assert.equal(rangeRes.status, 206)
    assert.equal(rangeRes.headers.get('content-range'), 'bytes 2-5/16')
    assert.equal(await rangeRes.text(), '2345')

    const badRangeRes = await fetch(`http://127.0.0.1:${server.port}/tok12345/media/0`, {
      headers: { Range: 'bytes=99-100' },
    })
    assert.equal(badRangeRes.status, 416)

    const wrongToken = await fetch(`http://127.0.0.1:${server.port}/bad/payload.json`)
    assert.equal(wrongToken.status, 403)

    const postRes = await fetch(`http://127.0.0.1:${server.port}/tok12345/payload.json`, { method: 'POST' })
    assert.equal(postRes.status, 403)

    const travRes = await fetch(`http://127.0.0.1:${server.port}/tok12345/../media/0`)
    assert.equal(travRes.status, 403)
  })

  it('returns 416 on suffix range requests for 0-byte media files', async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'clip-snap-empty-'))
    const emptyPath = join(dir, 'empty.bin')
    writeFileSync(emptyPath, Buffer.alloc(0))
    const server = await createSnapshotSandboxServer({
      bundleCode: 'window.__OK__ = true;',
      payloadJson: JSON.stringify({ times: [0] }),
      mediaFiles: [{ filePath: emptyPath, mimeType: 'application/octet-stream' }],
      token: 'tokempty',
    })
    t.after(async () => {
      await server.close()
      rmSync(dir, { recursive: true, force: true })
    })
    const res = await fetch(`http://127.0.0.1:${server.port}/tokempty/media/0`, {
      headers: { Range: 'bytes=-10' },
    })
    assert.equal(res.status, 416)
    assert.equal(res.headers.get('content-range'), 'bytes */0')
  })

  it('strips locator fields in sanitizeProjectForBrowser and matches calculateProjectDuration scoping', () => {
    const project = createNativeProject('p3', 'Duration And Sanitize')
    project.sequences = [{ id: 'seq-1' }, { id: 'seq-2' }]
    project.timeline.tracks = [{
      id: 'v1',
      name: 'V1',
      type: 'video',
      clips: [{ id: 'clip-1', mediaId: 'm1', startTime: -1, duration: 3, inPoint: 0, outPoint: 3 }],
      transitions: [],
    }]
    project.adjustmentLayers = [{ id: 'adj-1', trackId: 'v1', startTime: 2, duration: 3 }]
    project.nestedInstances = [
      { id: 'clip-1', startTime: 0, duration: 6 },
      { id: 'other-seq-clip', startTime: 0, duration: 99 },
    ]
    project.textClips = [{ id: 'txt-other', trackId: 'other-track', startTime: 0, duration: 50 }]
    project.mediaLibrary.items = [{
      id: 'm1',
      name: 'safe.mp4',
      type: 'video',
      omnimuxSource: { url: '/secret' },
      sourceRef: { kind: 'legacy', url: '/legacy' },
      sourceFile: 'local.mp4',
      copiedFrom: 'copy.mp4',
      proxy: { url: '/proxy' },
      path: 'raw.mp4',
      url: 'https://example.invalid/a.mp4',
      originalUrl: 'https://example.invalid/orig.mp4',
      nativeSource: { handle: true },
    }]

    assert.equal(computeProjectDuration(project), 6)
    const sanitized = sanitizeProjectForBrowser(project)
    const item = sanitized.mediaLibrary.items[0]
    for (const forbidden of ['blob', 'fileHandle', 'nativeSource', 'omnimuxSource', 'sourceRef', 'sourceFile', 'copiedFrom', 'proxy', 'path', 'url', 'originalUrl']) {
      assert.equal(Object.hasOwn(item, forbidden), false, `expected ${forbidden} stripped`)
    }
    assert.equal(item.id, 'm1')
  })
})

describe('clip_snapshot windowless & shadow draft routing', () => {
  it('routes saved projects and shadow drafts headlessly without opening a window, while keeping live-first and fail-closed boundaries', async (t) => {
    const calls = []
    const basePng = makePng(16, 16, [20, 120, 220])
    const draftPng = makePng(16, 16, [240, 80, 40])
    const h = makeHarness(t, {
      rendererOverride: async ({ project, draft, times, requestedTimes, mediaFiles }) => {
        calls.push({
          draftId: draft?.draftId ?? null,
          times,
          requestedTimes,
          textCount: project.textClips?.length ?? 0,
          mediaCount: mediaFiles.length,
        })
        const bytes = draft ? draftPng : basePng
        return times.map((timeSec, idx) => ({
          timeSec,
          ...(requestedTimes[idx] !== timeSec ? { requestedTimeSec: requestedTimes[idx] } : {}),
          width: 16,
          height: 16,
          base64: bytes.toString('base64'),
        }))
      },
    })

    writeFileSync(join(h.workspaceDir, 'hero.png'), makePng(16, 16, [10, 200, 10]))
    const created = await h.execute('clip_create', { name: 'Headless Snap', resolution: 'portrait', fps: 30 })
    const edited = await h.execute('clip_edit', {
      projectId: created.projectId,
      baseRevision: created.revision,
      baseRevisionEpoch: 0,
      description: 'Import hero image',
      operations: [{ type: 'import_media', path: 'hero.png', durationSec: 2, startSec: 0 }],
    }, h.execA)

    // Hidden editor connected, no projectId -> still fails closed with EDITOR_NOT_VISIBLE.
    const win = h.connectWindow('win-hidden')
    await assert.rejects(
      () => h.execute('clip_snapshot', { times: [0] }, h.execA),
      (err) => err instanceof ClipDomainError && err.code === 'EDITOR_NOT_VISIBLE',
    )

    // Saved projectId with no visible Clip window runs headlessly without stealing focus.
    const baseSnap = await h.execute('clip_snapshot', { projectId: created.projectId, times: [0.5] }, h.execA)
    assert.equal(baseSnap.executionMode, 'headless')
    assert.equal(baseSnap.revision, edited.revision)
    assert.equal(baseSnap.frames.length, 1)
    assert.deepEqual(readFileSync(baseSnap.frames[0].path), basePng)
    assert.equal(statSync(baseSnap.frames[0].path).mode & 0o777, 0o600)
    assert.equal(win.events.length, 0)
    assert.equal(calls.at(-1).draftId, null)
    assert.equal(calls.at(-1).mediaCount, 1)

    // Stage a shadow draft adding a title and snapshot it without committing.
    const staged = await h.execute('clip_edit', {
      projectId: created.projectId,
      baseRevision: edited.revision,
      baseRevisionEpoch: 0,
      description: 'Stage title overlay',
      draft: { action: 'stage' },
      operations: [{ type: 'add_text', kind: 'title', content: 'Draft Title', startSec: 0, durationSec: 2 }],
    }, h.execA)
    const draftId = staged.draft.draftId
    const draftSnap = await h.execute('clip_snapshot', {
      projectId: created.projectId,
      draftId,
      times: [0.5],
    }, h.execA)
    assert.equal(draftSnap.executionMode, 'headless')
    assert.equal(draftSnap.draft.draftId, draftId)
    assert.deepEqual(readFileSync(draftSnap.frames[0].path), draftPng)
    assert.equal(calls.at(-1).textCount, 1)
    assert.equal(calls.at(-1).draftId, draftId)

    // Visible live editor takes priority over headless fallback.
    const lease = win.showEditor(created.projectId, edited.revision, 0)
    assert.ok(lease.leaseId)
    const callsBeforeLive = calls.length
    const livePromise = h.execute('clip_snapshot', {
      projectId: created.projectId,
      times: [0.2],
      requestId: 'snap-live-first',
    }, h.execA)
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(win.events.at(-1).type, 'omnimux:clip:command')
    const claimed = await h.broker.claim(win.info, { leaseId: lease.leaseId, requestId: 'snap-live-first' })
    await h.broker.receipt(win.info, {
      leaseId: lease.leaseId,
      requestId: 'snap-live-first',
      receiptToken: claimed.command.receiptToken,
      result: { revision: edited.revision, frames: [{ timeSec: 0.2, base64: basePng.toString('base64') }] },
    })
    const liveSnap = await livePromise
    assert.equal(liveSnap.executionMode, undefined)
    assert.equal(calls.length, callsBeforeLive)
    h.broker.release(win.info, { leaseId: lease.leaseId })

    // Oversized resolution fails closed before spawning Chromium.
    const hugeProj = createNativeProject('huge-snap', 'Huge')
    hugeProj.settings = { ...hugeProj.settings, width: 5000, height: 5000, frameRate: 30 }
    h.store.create('huge-snap', hugeProj)
    await assert.rejects(
      () => h.execute('clip_snapshot', { projectId: 'huge-snap', times: [0] }, h.execA),
      (err) => err instanceof ClipDomainError && err.code === 'PREVIEW_NOT_READY',
    )

    // Missing visual media fails closed with media_missing.
    const missingProj = createNativeProject('missing-media-snap', 'Missing')
    missingProj.settings = { ...missingProj.settings, width: 16, height: 16, frameRate: 30 }
    missingProj.mediaLibrary.items = [{ id: 'm-missing', name: 'gone.png', type: 'image', isPlaceholder: true, missing: true }]
    missingProj.timeline.tracks = [{
      id: 'v1',
      name: 'V1',
      type: 'video',
      clips: [{ id: 'c1', mediaId: 'm-missing', startTime: 0, duration: 2, inPoint: 0, outPoint: 2 }],
      transitions: [],
    }]
    h.store.create('missing-media-snap', missingProj)
    await assert.rejects(
      () => h.execute('clip_snapshot', { projectId: 'missing-media-snap', times: [0.5] }, h.execA),
      (err) => err instanceof ClipDomainError && err.code === 'media_missing',
    )

    // Canvas-bound project enforces session ACL before headless snapshot.
    h.store.create(binding.projectId, createNativeProject(binding.projectId, 'Canvas Snap'), { binding })
    await assert.rejects(
      () => h.execute('clip_snapshot', { projectId: binding.projectId, times: [0] }, h.execB),
      (err) => err instanceof ClipDomainError && err.code === 'outside-project-boundary',
    )

    // Stale draft after saved revision bump returns REVISION_CONFLICT.
    await h.execute('clip_edit', {
      projectId: created.projectId,
      baseRevision: edited.revision,
      baseRevisionEpoch: 0,
      description: 'Bump saved revision',
      operations: [{ type: 'set_marker', timeSec: 0, label: 'Bump' }],
    }, h.execA)
    await assert.rejects(
      () => h.execute('clip_snapshot', { projectId: created.projectId, draftId, times: [0.5] }, h.execA),
      (err) => err instanceof ClipDomainError && err.code === 'REVISION_CONFLICT',
    )
  })
})

function makeRefreshableHarness(t, { rendererOverride } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'omnimux-clip-snap-refresh-'))
  const workspaceDir = join(home, 'workspace')
  mkdirSync(workspaceDir, { recursive: true })
  const paths = ensureClipDirs(resolveClipPaths({ homeDir: home, env: {} }))
  const store = createProjectStore({ paths })
  const windows = new Map()
  let nowMs = 1_000_000
  let refreshCalls = 0
  let onRefresh = null

  const getWindows = (sessionId) => {
    const out = []
    for (const entry of windows.values()) {
      if (entry.alive && entry.viewport && nowMs - entry.receivedAt <= 5500 && entry.viewport.sessionId === sessionId) {
        out.push(entry.info)
      }
    }
    return out
  }
  const getAllWindows = () => {
    const out = []
    for (const entry of windows.values()) {
      if (entry.alive) out.push(entry.info)
    }
    return out
  }
  const broker = createClipCommandBroker({
    now: () => nowMs,
    getHubEvents: () => ({
      getWindows,
      getAllWindows,
      async refreshViewports(sessionId, signal) {
        refreshCalls += 1
        if (onRefresh) await onRefresh({ sessionId, signal })
        if (signal?.aborted) return []
        return getWindows(sessionId).map((info) => info.getViewport()).filter(Boolean)
      },
    }),
    pollMs: 5,
  })
  const exportJobs = {
    begin: () => ({ exportJobId: 1, uploadToken: 'tok_unused_export' }),
    get: () => null,
  }
  const rawTools = createClipTools({
    store,
    broker,
    exportJobs,
    headlessSnapshotRenderer: rendererOverride,
  })
  const registered = new Map()
  registerClipTools({ tools: { register: (tool) => { registered.set(tool.name, tool); return () => {} } } }, rawTools)

  t.after(() => {
    broker.dispose()
    rmSync(home, { recursive: true, force: true })
  })

  function connectWindow(id, sessionId, viewport) {
    const events = []
    const entry = {
      alive: true,
      receivedAt: nowMs,
      viewport: viewport ?? {
        ok: true,
        sessionId,
        surface: { tabId: 'other', instanceId: `tab:other-${id}`, panelOpen: false },
        view: null,
      },
      events,
      info: null,
    }
    entry.info = {
      windowInstanceId: id,
      isAlive: () => entry.alive,
      getViewport: () => (entry.alive && entry.viewport && nowMs - entry.receivedAt <= 5500 ? entry.viewport : null),
      send(type, payload) {
        if (!entry.alive) return false
        events.push({ type, payload })
        return true
      },
    }
    entry.touch = (nextViewport) => {
      if (nextViewport !== undefined) entry.viewport = nextViewport
      entry.receivedAt = nowMs
    }
    entry.kill = () => { entry.alive = false }
    windows.set(id, entry)
    return entry
  }

  return {
    store,
    broker,
    connectWindow,
    advanceTime: (ms) => { nowMs += ms },
    setOnRefresh: (fn) => { onRefresh = fn },
    getRefreshCalls: () => refreshCalls,
    execute: (name, args, exec = { session: { id: 'sess-a', header: { cwd: workspaceDir } } }) => registered.get(name).execute(args, exec),
  }
}

describe('clip_snapshot stale viewport refresh and offline remediation', () => {
  it('refreshes stale heartbeats before classifying EDITOR_OFFLINE or queuing autoOpen', async (t) => {
    const h = makeRefreshableHarness(t)
    const proj = createNativeProject('proj-refresh', 'Refresh Proj')
    proj.settings = { width: 16, height: 16, frameRate: 30 }
    h.store.create('proj-refresh', proj)

    const win = h.connectWindow('win-live', 'sess-a')
    // Simulate renderer heartbeat falling past the 5500ms TTL while the panel is collapsed.
    h.advanceTime(6000)
    assert.equal(win.info.getViewport(), null)

    h.setOnRefresh(async () => {
      win.touch({
        ok: true,
        sessionId: 'sess-a',
        surface: { tabId: 'omnimux-clip:studio', instanceId: 'tab:live', panelOpen: false },
        view: null,
      })
    })

    // Pinned windowInstanceId wakes the alive collapsed socket and reports EDITOR_NOT_VISIBLE, not EDITOR_OFFLINE.
    await assert.rejects(
      () => h.execute('clip_snapshot', { projectId: 'proj-refresh', windowInstanceId: 'win-live', times: [0] }),
      (err) => err instanceof ClipDomainError
        && err.code === 'EDITOR_NOT_VISIBLE'
        && /Omit windowInstanceId and autoOpen with projectId to capture headlessly, or open Clip\.$/.test(err.message),
    )
    assert.equal(h.getRefreshCalls(), 1)

    // Warm cache hit does not trigger refreshViewports (no extra microtask on hot path).
    await assert.rejects(
      () => h.execute('clip_snapshot', { projectId: 'proj-refresh', windowInstanceId: 'win-live', times: [0] }),
      (err) => err instanceof ClipDomainError && err.code === 'EDITOR_NOT_VISIBLE',
    )
    assert.equal(h.getRefreshCalls(), 1)

    // Let heartbeat lapse again: autoOpen=true wakes the active window and sends omnimux:clip:open instead of queuing.
    h.advanceTime(6000)
    const openAttempt = h.execute('clip_snapshot', {
      projectId: 'proj-refresh',
      times: [0],
      autoOpen: true,
      requestId: 'snap-refresh-open',
    })
    await new Promise((resolve) => setTimeout(resolve, 25))
    assert.equal(win.events.at(-1)?.type, 'omnimux:clip:open')
    assert.equal(win.events.some((ev) => ev.type === 'omnimux:clip:open-queued'), false)

    const visibleViewport = {
      ok: true,
      sessionId: 'sess-a',
      surface: { tabId: 'omnimux-clip:studio', instanceId: 'tab:live', panelOpen: true },
      view: { extra: { clip: { mode: 'standalone', projectId: 'proj-refresh', editorInstanceId: 'ed-live', tabInstanceId: 'tab:live', title: 'Refresh Proj', revision: 1, revisionEpoch: 0 } } },
    }
    win.touch(visibleViewport)
    const { leaseId } = h.broker.lease(win.info, visibleViewport.view.extra.clip)
    await new Promise((resolve) => setTimeout(resolve, 25))
    const claimed = await h.broker.claim(win.info, { leaseId, requestId: 'snap-refresh-open' })
    const pngBytes = makePng(16, 16, [40, 180, 90])
    await h.broker.receipt(win.info, {
      leaseId,
      requestId: 'snap-refresh-open',
      receiptToken: claimed.command.receiptToken,
      result: { revision: 1, frames: [{ timeSec: 0, base64: pngBytes.toString('base64') }] },
    })
    const liveResult = await openAttempt
    assert.equal(liveResult.frames.length, 1)
    assert.equal(h.getRefreshCalls(), 2)

    // Queued foreground open retry also wakes a stale viewport before returning queued.
    const otherWin = h.connectWindow('win-other-retry', 'sess-b')
    h.broker.release(win.info, { leaseId })
    win.kill()
    const queued = await h.broker.open({
      selector: { projectId: 'proj-refresh' },
      requestId: 'req-queued-refresh',
      sessionId: 'sess-a',
      timeoutMs: 2000,
      resolveTarget: () => ({ projectId: 'proj-refresh', mode: 'standalone', title: 'Refresh Proj', revision: 1 }),
    })
    assert.equal(queued.status, 'queued')
    otherWin.touch({
      ok: true,
      sessionId: 'sess-a',
      surface: { tabId: 'omnimux-clip:studio', instanceId: 'tab:other-retry', panelOpen: true },
      view: { extra: { clip: { mode: 'standalone', projectId: 'proj-refresh', editorInstanceId: 'ed-retry', tabInstanceId: 'tab:other-retry', title: 'Refresh Proj', revision: 1, revisionEpoch: 0 } } },
    })
    h.broker.lease(otherWin.info, otherWin.viewport.view.extra.clip)
    h.advanceTime(6000)
    h.setOnRefresh(async () => {
      otherWin.touch()
    })
    const retried = await h.broker.open({
      selector: { projectId: 'proj-refresh' },
      requestId: 'req-queued-refresh',
      sessionId: 'sess-a',
      timeoutMs: 2000,
      resolveTarget: () => ({ projectId: 'proj-refresh', mode: 'standalone', title: 'Refresh Proj', revision: 1 }),
    })
    assert.equal(retried.status, 'opened')
    assert.equal(retried.windowInstanceId, 'win-other-retry')
  })

  it('aborts cleanly if signal fires while refreshing a stale viewport', async (t) => {
    const h = makeRefreshableHarness(t)
    const proj = createNativeProject('proj-abort', 'Abort Proj')
    h.store.create('proj-abort', proj)
    const win = h.connectWindow('win-abort', 'sess-a')
    h.advanceTime(6000)

    const controller = new AbortController()
    h.setOnRefresh(async () => {
      controller.abort(new Error('refresh-canceled'))
    })

    await assert.rejects(
      () => h.execute('clip_snapshot', { projectId: 'proj-abort', windowInstanceId: 'win-abort', times: [0] }, {
        session: { id: 'sess-a' },
        signal: controller.signal,
      }),
      /refresh-canceled/,
    )
    assert.equal(win.events.length, 0)
  })

  it('provides untruncated headless remediation on stale windowInstanceId, autoOpen offline/queued, and missing projectId', async (t) => {
    const pngBytes = makePng(16, 16, [90, 90, 220])
    const h = makeRefreshableHarness(t, {
      rendererOverride: async ({ times }) => times.map((timeSec) => ({
        timeSec,
        width: 16,
        height: 16,
        base64: pngBytes.toString('base64'),
      })),
    })
    const proj = createNativeProject('proj-remediate', 'Remediate Proj')
    proj.settings = { width: 16, height: 16, frameRate: 30 }
    h.store.create('proj-remediate', proj)

    // Case 1: no window connected at all
    await assert.rejects(
      () => h.execute('clip_snapshot', { projectId: 'proj-remediate', times: [0], autoOpen: true }),
      (err) => {
        assert.equal(err instanceof ClipDomainError, true)
        assert.equal(err.code, 'EDITOR_OFFLINE')
        assert.match(err.message, /Omit autoOpen and windowInstanceId with projectId to capture headlessly\.$/)
        return true
      },
    )
    await assert.rejects(
      () => h.execute('clip_snapshot', { times: [0] }),
      (err) => {
        assert.equal(err instanceof ClipDomainError, true)
        assert.equal(err.code, 'EDITOR_OFFLINE')
        assert.equal(err.details?.reason, undefined)
        assert.match(err.message, /Pass a saved projectId without windowInstanceId and autoOpen to capture headlessly\.$/)
        return true
      },
    )

    // Case 2: another conversation active -> open-queued and conversation-inactive keep codes/details and add remediation
    h.connectWindow('win-other', 'sess-other')
    await assert.rejects(
      () => h.execute('clip_snapshot', { projectId: 'proj-remediate', times: [0], autoOpen: true, requestId: 'snap-bg-guide' }),
      (err) => {
        assert.equal(err instanceof ClipDomainError, true)
        assert.equal(err.code, 'EDITOR_NOT_VISIBLE')
        assert.equal(err.details?.reason, 'open-queued')
        assert.match(err.message, /then retry\. Or omit autoOpen with projectId to capture headlessly\./)
        return true
      },
    )
    await assert.rejects(
      () => h.execute('clip_snapshot', { times: [0] }),
      (err) => {
        assert.equal(err instanceof ClipDomainError, true)
        assert.equal(err.code, 'EDITOR_OFFLINE')
        assert.equal(err.details?.reason, 'conversation-inactive')
        assert.match(err.message, /another conversation is active.*then retry\. Or pass projectId without autoOpen to capture headlessly\./i)
        return true
      },
    )
    // clip_export must NOT receive snapshot-specific headless guidance
    await assert.rejects(
      () => h.execute('clip_export', { projectId: 'proj-remediate', confirm: true, autoOpen: true, requestId: 'exp-bg-guide' }),
      (err) => {
        assert.equal(err instanceof ClipDomainError, true)
        assert.equal(err.code, 'EDITOR_NOT_VISIBLE')
        assert.equal(err.details?.reason, 'open-queued')
        assert.equal(/headlessly/i.test(err.message), false)
        return true
      },
    )

    // Case 3: pinned stale windowInstanceId keeps details.reason undefined and suggests omitting it; omitting succeeds headlessly
    await assert.rejects(
      () => h.execute('clip_snapshot', { projectId: 'proj-remediate', windowInstanceId: 'win-stale', times: [0] }),
      (err) => {
        assert.equal(err instanceof ClipDomainError, true)
        assert.equal(err.code, 'EDITOR_OFFLINE')
        assert.equal(err.details?.reason, undefined)
        assert.match(err.message, /Omit windowInstanceId and autoOpen with projectId to capture headlessly, or re-read with clip_get\.$/)
        return true
      },
    )
    const fallbackSnap = await h.execute('clip_snapshot', { projectId: 'proj-remediate', times: [0] })
    assert.equal(fallbackSnap.executionMode, 'headless')
    assert.equal(fallbackSnap.frames.length, 1)

    // Case 4: Host shutdown / disposed broker keeps original Host error message instead of masking it
    h.broker.dispose()
    await assert.rejects(
      () => h.execute('clip_snapshot', { projectId: 'proj-remediate', windowInstanceId: 'win-stale', times: [0] }),
      (err) => err instanceof ClipDomainError && err.code === 'EDITOR_OFFLINE' && err.message === '[EDITOR_OFFLINE] The Clip Host stopped.',
    )
  })

  it('adds headless remediation if a window disconnects right after autoOpen resolves', async (t) => {
    const h = makeRefreshableHarness(t)
    const proj = createNativeProject('proj-race', 'Race Proj')
    proj.settings = { width: 16, height: 16, frameRate: 30 }
    h.store.create('proj-race', proj)

    const visibleViewport = {
      ok: true,
      sessionId: 'sess-a',
      surface: { tabId: 'omnimux-clip:studio', instanceId: 'tab:race', panelOpen: true },
      view: { extra: { clip: { mode: 'standalone', projectId: 'proj-race', editorInstanceId: 'ed-race', tabInstanceId: 'tab:race', title: 'Race Proj', revision: 1, revisionEpoch: 0 } } },
    }
    const win = h.connectWindow('win-race', 'sess-a', visibleViewport)
    const { leaseId } = h.broker.lease(win.info, visibleViewport.view.extra.clip)
    assert.ok(leaseId)
    win.info.send = () => {
      win.kill()
      return false
    }

    await assert.rejects(
      () => h.execute('clip_snapshot', { projectId: 'proj-race', times: [0], autoOpen: true, requestId: 'snap-race-offline' }),
      (err) => {
        assert.equal(err instanceof ClipDomainError, true)
        assert.equal(err.code, 'EDITOR_OFFLINE')
        assert.equal(err.details?.requestId, 'snap-race-offline')
        assert.match(err.message, /Omit autoOpen and windowInstanceId with projectId to capture headlessly\./)
        return true
      },
    )
  })
})
