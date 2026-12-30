import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { createClipCommandBroker } from '../live/command-broker.js'
import { createClipDispatcher } from '../http/routes.js'
import { createMediaIndexStore } from '../media/mediaIndex.js'
import { createMediaNotesStore } from '../media/mediaNotes.js'
import { ensureClipDirs, resolveClipPaths } from '../paths.js'
import { createNativeProject } from '../store/nativeProject.js'
import { createProjectStore } from '../store/projectStore.js'
import { createClipTools } from '../tools.js'
import { LOOK_MEDIA_OUTPUT } from '../tools-media-analyze.js'
import { validateRead } from '../tools-receipts.js'
import { createFakeMediaFfmpeg } from '../../test/media-ffmpeg-fixture.js'
import { nativeProjectView } from './nativeProjectView.js'

const sessionExec = { agent: { session: { id: 'sess-layers' } }, session: { id: 'sess-layers' } }

function makeMediaItem(id, name, type = 'video', duration = 12) {
  return {
    id,
    name,
    type,
    metadata: {
      duration,
      width: type === 'audio' ? 0 : 1920,
      height: type === 'audio' ? 0 : 1080,
      frameRate: 30,
      codec: type === 'audio' ? 'aac' : 'avc',
      sampleRate: 48000,
      channels: 2,
      fileSize: 1024,
      hasVideo: type !== 'audio',
      hasAudio: type !== 'image',
    },
    sourceRef: { kind: 'indexeddb', key: id, digest: 'b'.repeat(64) },
    missing: false,
    isPlaceholder: false,
  }
}

function setupHarness(t) {
  const home = mkdtempSync(join(tmpdir(), 'clip-layers-overwrite-'))
  const work = mkdtempSync(join(tmpdir(), 'clip-layers-work-'))
  const paths = ensureClipDirs(resolveClipPaths({ homeDir: home, env: {} }))
  const store = createProjectStore({ paths })
  const mediaNotes = createMediaNotesStore({ paths })
  const mediaIndex = createMediaIndexStore({ paths })
  const fakeFfmpeg = createFakeMediaFfmpeg({ supportsDrawtext: true, durationSec: 10 })
  const broker = createClipCommandBroker({
    getHubEvents: () => ({ getWindows: () => [] }),
    pollMs: 5,
  })
  const tools = new Map(createClipTools({
    store,
    broker,
    mediaNotes,
    mediaIndex,
    mediaFfmpeg: fakeFfmpeg,
  }).map((tool) => [tool.name, tool]))
  t.after(() => {
    broker.dispose()
    rmSync(home, { recursive: true, force: true })
    rmSync(work, { recursive: true, force: true })
  })
  return {
    home,
    work,
    paths,
    store,
    mediaNotes,
    mediaIndex,
    fakeFfmpeg,
    tools,
    exec: (name, args) => tools.get(name).execute(args, sessionExec),
  }
}

function makeLayeredProject(projectId = 'proj-layers') {
  const project = createNativeProject(projectId, 'Layered Demo')
  project.mediaLibrary = {
    ingestPreset: 'proxy',
    items: [
      makeMediaItem('m-v1', 'main.mp4', 'video', 12),
      makeMediaItem('m-v2', 'broll.mp4', 'video', 12),
      makeMediaItem('m-a1', 'voice.wav', 'audio', 12),
    ],
  }
  project.timeline.tracks = [
    {
      id: 't-top',
      name: 'Top Video + Text',
      type: 'video',
      clips: [
        { id: 'c-top-v', trackId: 't-top', mediaId: 'm-v2', startTime: 0, duration: 2, inPoint: 0, outPoint: 2, speed: 1, volume: 1 },
        { id: 'c-top-v-next', trackId: 't-top', mediaId: 'm-v2', startTime: 2, duration: 2, inPoint: 2, outPoint: 4, speed: 1, volume: 1 },
      ],
      transitions: [],
    },
    {
      id: 't-hidden',
      name: 'Hidden Video',
      type: 'video',
      hidden: true,
      clips: [
        { id: 'c-hidden-v', trackId: 't-hidden', mediaId: 'm-v1', startTime: 0, duration: 5, inPoint: 0, outPoint: 5, speed: 1, volume: 1 },
      ],
      transitions: [],
    },
    {
      id: 't-base',
      name: 'Base Video',
      type: 'video',
      clips: [
        { id: 'c-base-v', trackId: 't-base', mediaId: 'm-v1', startTime: 0, duration: 10, inPoint: 0, outPoint: 10, speed: 1, volume: 1 },
      ],
      transitions: [],
    },
    {
      id: 't-audio',
      name: 'Audio',
      type: 'audio',
      clips: [
        { id: 'c-audio', trackId: 't-audio', mediaId: 'm-a1', startTime: 0, duration: 10, inPoint: 0, outPoint: 10, speed: 1, volume: 1 },
      ],
      transitions: [],
    },
  ]
  project.textClips = [
    {
      id: 'txt-top',
      trackId: 't-top',
      text: 'Overlay Title',
      startTime: 0.5,
      duration: 3,
      style: { fontFamily: 'Inter', fontSize: 56, color: '#ffffff' },
      transform: { position: { x: 0.5, y: 0.2 }, scale: { x: 1, y: 1 }, rotation: 0, opacity: 0.9 },
    },
  ]
  project.timeline.subtitles = [
    {
      id: 'sub-1',
      captionTrackId: 't-top',
      text: 'Active Caption',
      startTime: 0,
      endTime: 3,
      hidden: false,
      style: { fontSize: 42, color: '#ffffff' },
    },
    {
      id: 'sub-hidden',
      captionTrackId: 't-top',
      text: 'Hidden Caption',
      startTime: 0,
      endTime: 3,
      hidden: true,
      style: { fontSize: 42, color: '#ffffff' },
    },
  ]
  project.timeline.duration = 10
  return project
}

describe('P1-1: track Z-order, dual coordinate spaces, atSec layers view, and opt-in overwrite', () => {
  it('exposes trackOrder, descending visual zIndex (omitted on audio), and coordinateSpace across views', (t) => {
    const h = setupHarness(t)
    const project = makeLayeredProject()
    const envelope = { projectId: project.id, project, revision: 1, revisionEpoch: 0, updatedAt: 100 }

    const summary = nativeProjectView(envelope, { view: 'summary' })
    assert.equal(summary.trackOrder, 'index-0-top')

    const tracksView = nativeProjectView(envelope, { view: 'tracks' })
    assert.deepEqual(
      tracksView.tracks.map((row) => [row.id, row.index, row.zIndex]),
      [
        ['t-top', 0, 2],
        ['t-hidden', 1, 1],
        ['t-base', 2, 0],
        ['t-audio', 3, undefined],
      ],
    )
    assert.equal('zIndex' in tracksView.tracks[3], false)

    const clipsView = nativeProjectView(envelope, { view: 'clips' })
    const byId = new Map(clipsView.clips.map((c) => [c.id, c]))
    assert.equal(byId.get('c-base-v').coordinateSpace, 'center-px-offset')
    assert.equal(byId.get('txt-top').coordinateSpace, 'normalized-0-1')
    assert.equal('coordinateSpace' in byId.get('c-audio'), false)

    // validateRead preserves additive fields
    const validatedTracks = validateRead(
      { ...tracksView, mode: 'standalone' },
      { projectId: project.id, mode: 'standalone', revisionEpoch: 0, args: { view: 'tracks' } },
    )
    assert.equal(validatedTracks.trackOrder, 'index-0-top')
    assert.equal(validatedTracks.tracks[0].zIndex, 2)
  })

  it('orders view=layers front-to-back with half-open [start, end) atSec boundaries and tracks hiddenLayerCount', async (t) => {
    const h = setupHarness(t)
    h.store.create('proj-layers', makeLayeredProject())

    // Passing atSec without explicit view defaults to layers
    const at1 = await h.exec('clip_get', { projectId: 'proj-layers', atSec: 1 })
    assert.equal(at1.view, 'layers')
    assert.equal(at1.trackOrder, 'index-0-top')
    assert.equal(at1.layerOrder, 'front-to-back')
    assert.equal(at1.atSec, 1)
    assert.equal(at1.hiddenLayerCount, 1)
    assert.deepEqual(
      at1.layers.map((l) => [l.stackIndex, l.id, l.kind, l.coordinateSpace]),
      [
        [0, 'sub-1', 'subtitle', 'normalized-0-1'],
        [1, 'txt-top', 'text', 'normalized-0-1'],
        [2, 'c-top-v', 'media', 'center-px-offset'],
        [3, 'c-base-v', 'media', 'center-px-offset'],
      ],
    )

    // Butt-cut boundary atSec=2 matches [2,4) ONLY, never [0,2)
    const at2 = await h.exec('clip_get', { projectId: 'proj-layers', view: 'layers', atSec: 2 })
    const layerIdsAt2 = at2.layers.map((l) => l.id)
    assert.equal(layerIdsAt2.includes('c-top-v'), false)
    assert.equal(layerIdsAt2.includes('c-top-v-next'), true)

    // validateRead preserves layers contract
    const validatedLayers = validateRead(
      { ...at1, mode: 'standalone' },
      { projectId: 'proj-layers', mode: 'standalone', revisionEpoch: 0, args: { view: 'layers', atSec: 1 } },
    )
    assert.equal(validatedLayers.hiddenLayerCount, 1)
    assert.equal(validatedLayers.layers.length, 4)
    assert.equal(validatedLayers.layers[0].id, 'sub-1')

    // atSec is mutually exclusive with fromSec/toSec
    await assert.rejects(
      () => h.exec('clip_get', { projectId: 'proj-layers', atSec: 1, fromSec: 0 }),
      (e) => e.code === 'invalid-json',
    )
    await assert.rejects(
      () => h.exec('clip_get', { projectId: 'proj-layers', atSec: 1, toSec: 2 }),
      (e) => e.code === 'invalid-json',
    )

    // draftId + atSec works seamlessly on headless shadow draft
    const staged = await h.exec('clip_edit', {
      projectId: 'proj-layers',
      baseRevision: 1,
      description: 'Stage a title at 5s',
      draft: { action: 'stage' },
      operations: [{ type: 'add_text', trackId: 't-top', kind: 'title', content: 'Draft Banner', startSec: 5, durationSec: 2 }],
    })
    assert.equal(staged.results[0].coordinateSpace, 'normalized-0-1')
    const draftLayers = await h.exec('clip_get', {
      projectId: 'proj-layers',
      draftId: staged.draft.draftId,
      atSec: 5.5,
    })
    assert.equal(draftLayers.draft.draftId, staged.draft.draftId)
    assert.ok(draftLayers.layers.some((l) => l.text === 'Draft Banner'))
  })

  it('returns index/zIndex on add_track, actionable clip_overlap by default, and full overwrite receipts when opted in', async (t) => {
    const h = setupHarness(t)
    const project = makeLayeredProject('proj-overwrite')
    project.timeline.tracks = [
      {
        id: 'v1',
        name: 'Video 1',
        type: 'video',
        clips: [
          { id: 'c1', trackId: 'v1', mediaId: 'm-v1', startTime: 0, duration: 10, inPoint: 0, outPoint: 10, speed: 1, volume: 1 },
        ],
        transitions: [],
      },
      {
        id: 'v2',
        name: 'Video 2',
        type: 'video',
        clips: [
          { id: 'c2', trackId: 'v2', mediaId: 'm-v2', startTime: 0, duration: 4, inPoint: 0, outPoint: 4, speed: 1, volume: 1 },
          { id: 'c3', trackId: 'v2', mediaId: 'm-v2', startTime: 5, duration: 4, inPoint: 0, outPoint: 4, speed: 1, volume: 1 },
        ],
        transitions: [],
      },
      {
        id: 'g1',
        name: 'Graphics',
        type: 'graphics',
        clips: [],
        transitions: [],
      },
      {
        id: 'v-lock',
        name: 'Locked',
        type: 'video',
        locked: true,
        clips: [
          { id: 'c-lock', trackId: 'v-lock', mediaId: 'm-v1', startTime: 0, duration: 5, inPoint: 0, outPoint: 5, speed: 1, volume: 1 },
        ],
        transitions: [],
      },
      {
        id: 'v-motion',
        name: 'Motion',
        type: 'video',
        clips: [
          { id: 'c-motion', trackId: 'v-motion', mediaId: 'm-v1', startTime: 0, duration: 5, inPoint: 0, outPoint: 5, speed: 1, volume: 1, metadata: { motionClip: { motionClipId: 'mc_demo1', version: 1 } } },
        ],
        transitions: [],
      },
    ]
    project.textClips = [
      { id: 't-old', trackId: 'g1', text: 'Old', startTime: 0, duration: 4, style: { fontSize: 48, color: '#fff' }, transform: { position: { x: 0.5, y: 0.5 }, scale: { x: 1, y: 1 }, rotation: 0, opacity: 1 } },
    ]
    h.store.create('proj-overwrite', project)

    // 1) add_track returns index & zIndex; default overlap fails with colliding IDs and overwrite hint
    const addRes = await h.exec('clip_edit', {
      projectId: 'proj-overwrite',
      baseRevision: 1,
      description: 'Add top overlay track',
      operations: [{ type: 'add_track', trackType: 'video', position: 0, name: 'Overlay Top' }],
    })
    assert.equal(addRes.results[0].index, 0)
    assert.equal(typeof addRes.results[0].zIndex, 'number')
    assert.ok(addRes.results[0].zIndex >= 5)

    await assert.rejects(
      () => h.exec('clip_edit', {
        projectId: 'proj-overwrite',
        baseRevision: addRes.revision,
        description: 'Collide without overwrite',
        operations: [{ type: 'add_clip', trackId: 'v1', mediaId: 'm-v2', startSec: 3, durationSec: 3 }],
      }),
      (e) => e.code === 'clip_overlap' && /c1/.test(e.message) && /overwrite: true/.test(e.message),
    )

    // 2) middle overwrite splits c1 -> left keeps c1 (trimmedClipIds), right gets new ID (splitClipIds)
    const midOverwrite = await h.exec('clip_edit', {
      projectId: 'proj-overwrite',
      baseRevision: addRes.revision,
      description: 'Overwrite middle of c1',
      operations: [{ type: 'add_clip', trackId: 'v1', mediaId: 'm-v2', clipId: 'c-mid', startSec: 3, durationSec: 3, overwrite: true }],
    })
    assert.deepEqual(midOverwrite.results[0].overwritten.trimmedClipIds, ['c1'])
    assert.equal(midOverwrite.results[0].overwritten.splitClipIds.length, 1)
    assert.deepEqual(midOverwrite.results[0].overwritten.removedClipIds, [])

    // 3) move_clip with overwrite across tracks removes c2 and trims c3
    const moveOverwrite = await h.exec('clip_edit', {
      projectId: 'proj-overwrite',
      baseRevision: midOverwrite.revision,
      description: 'Move c-mid onto v2 overwriting c2..c3',
      operations: [{ type: 'move_clip', clipId: 'c-mid', trackId: 'v2', startSec: 0, overwrite: true }],
    })
    assert.equal(moveOverwrite.results[0].overwritten.removedClipIds.includes('c2'), true)
    assert.ok(moveOverwrite.results[0].overwritten.splitClipIds.length >= 1)

    // 4) add_text with overwrite + add_solid with overwrite + no-collision overwrite omits receipt
    const textOverwrite = await h.exec('clip_edit', {
      projectId: 'proj-overwrite',
      baseRevision: moveOverwrite.revision,
      description: 'Overwrite text, solid, and transform',
      operations: [
        { type: 'add_text', trackId: 'g1', kind: 'title', clipId: 't-new', content: 'New', startSec: 0, durationSec: 4, overwrite: true },
        { type: 'add_solid', trackId: 'g1', clipId: 's-new', color: '#112233', startSec: 1, durationSec: 2, overwrite: true },
        { type: 'set_transform', clipId: 'c-mid', x: 100, y: -40 },
        { type: 'add_solid', trackId: 'g1', clipId: 's-free', color: '#445566', startSec: 8, durationSec: 1, overwrite: true },
      ],
    })
    assert.equal(textOverwrite.results[0].coordinateSpace, 'normalized-0-1')
    assert.deepEqual(textOverwrite.results[0].overwritten.removedClipIds, ['t-old'])
    assert.equal(textOverwrite.results[1].coordinateSpace, 'normalized-0-1')
    assert.deepEqual(textOverwrite.results[1].overwritten.trimmedClipIds, ['t-new'])
    assert.equal(textOverwrite.results[2].coordinateSpace, 'center-px-offset')
    assert.equal('overwritten' in textOverwrite.results[3], false)

    // 5) trim_clip with overwrite expands c-mid over remaining fragment
    const trimOverwrite = await h.exec('clip_edit', {
      projectId: 'proj-overwrite',
      baseRevision: textOverwrite.revision,
      description: 'Trim c-mid longer with overwrite',
      operations: [{ type: 'trim_clip', clipId: 'c-mid', startSec: 0, sourceInSec: 0, sourceOutSec: 8, overwrite: true }],
    })
    assert.ok(trimOverwrite.results[0].overwritten.removedClipIds.length >= 1)

    // 6) Locked track and motion clip remain fail-closed even with overwrite: true
    await assert.rejects(
      () => h.exec('clip_edit', {
        projectId: 'proj-overwrite',
        baseRevision: trimOverwrite.revision,
        description: 'Cannot overwrite locked track',
        operations: [{ type: 'add_clip', trackId: 'v-lock', mediaId: 'm-v1', startSec: 0, durationSec: 2, overwrite: true }],
      }),
      (e) => e.code === 'TRACK_LOCKED',
    )
    await assert.rejects(
      () => h.exec('clip_edit', {
        projectId: 'proj-overwrite',
        baseRevision: trimOverwrite.revision,
        description: 'Cannot overwrite motion clip',
        operations: [{ type: 'add_clip', trackId: 'v-motion', mediaId: 'm-v1', startSec: 0, durationSec: 2, overwrite: true }],
      }),
      (e) => e.code === 'motion-expression-denied',
    )

    // 7) Pixel coordinates on caption position give normalized-fraction hint
    await assert.rejects(
      () => h.exec('clip_edit', {
        projectId: 'proj-overwrite',
        baseRevision: trimOverwrite.revision,
        description: 'Wrong pixel position on text',
        operations: [{ type: 'add_text', trackId: 'g1', kind: 'title', content: 'BadPos', startSec: 12, durationSec: 1, position: { x: 540, y: 960 } }],
      }),
      (e) => e.code === 'invalid-json' && /normalized 0\.05\.\.0\.95/i.test(e.message) && /not pixels/i.test(e.message),
    )
  })
})

describe('P1-2: clip_look_media times[], visualNote.shots, and mediaIndex summary linkage', () => {
  it('samples exact caller-ordered timestamps, clamps EOF with requestedTimeSec, enforces bounds/mutual exclusion, and surfaces notes + index', async (t) => {
    const h = setupHarness(t)
    const videoPath = join(h.work, 'exact.mp4')
    const imgPath = join(h.work, 'poster.png')
    writeFileSync(videoPath, Buffer.from('fake-mp4-for-exact-times'))
    writeFileSync(imgPath, Buffer.from('fake-png-for-exact-times'))

    const execWithCwd = {
      agent: { session: { id: 'sess-layers', header: { cwd: h.work } } },
      session: { id: 'sess-layers', header: { cwd: h.work } },
    }

    // Seed visual note with shots + cached media index for exact.mp4 (default fixture duration is 3s)
    const first = await h.tools.get('clip_look_media').execute({
      path: 'exact.mp4',
      times: [2.5, 0.25, 3.0],
    }, execWithCwd)
    assert.equal(first.contactSheet.samplingMode, 'times')
    assert.equal(first.contactSheet.frameCount, 3)
    assert.deepEqual(
      first.frames.map((f) => f.timeSec),
      [2.5, 0.25, 2.96],
    )
    assert.equal(first.frames[2].requestedTimeSec, 3)
    assert.equal('requestedTimeSec' in first.frames[0], false)

    await h.mediaNotes.set(first.sha256, {
      summary: 'Gesture transition test clip',
      tags: ['dance', 'hook'],
      shots: [{ fromSec: 0.2, toSec: 2.0, label: 'Opening pose', quality: 'good' }],
    })
    await h.mediaIndex.set(first.sha256, {
      mediaKind: 'video',
      durationSec: 3,
      width: 640,
      height: 360,
      fps: 24,
      hasAudio: true,
      sceneThreshold: 0.3,
      maxSceneCuts: 120,
      sceneCuts: [0.8, 1.7, 2.4],
      videoQuality: { sampleFrames: 8, avgBrightness: 0.55, avgSaturation: 0.4, avgMotion: 0.6, exposure: 'balanced', motionLevel: 'high', blurMetricAvailable: false, avgBlur: null },
      audio: { available: true, silent: false, integratedLufs: -15.2, truePeakDbtp: -1.1, lraLu: 4.0 },
    })

    const second = await h.tools.get('clip_look_media').execute({
      path: 'exact.mp4',
      times: [1.0, 2.4],
    }, execWithCwd)
    assert.equal(second.visualNote.summary, 'Gesture transition test clip')
    assert.deepEqual(second.visualNote.shots, [{ fromSec: 0.2, toSec: 2, label: 'Opening pose', quality: 'good' }])
    assert.equal(second.mediaIndex.sceneCutCount, 3)
    assert.deepEqual(second.mediaIndex.sceneCuts, [0.8, 1.7, 2.4])
    assert.equal(second.mediaIndex.exposure, 'balanced')
    assert.equal(second.mediaIndex.motionLevel, 'high')
    assert.equal(second.mediaIndex.integratedLufs, -15.2)

    const rendered = LOOK_MEDIA_OUTPUT.render({}, second)
    assert.match(rendered[0].text, /Visual note: Gesture transition test clip \[dance, hook\] \(1 shots\)/)
    assert.match(rendered[0].text, /Index: 3 cuts \(0\.8, 1\.7, 2\.4s\)/)

    // Out-of-bounds times[] reports exact duration
    await assert.rejects(
      () => h.tools.get('clip_look_media').execute({ path: 'exact.mp4', times: [1.0, 5.5] }, execWithCwd),
      (e) => e.code === 'invalid-json' && /exceeds video duration \(3s\)/.test(e.message),
    )

    // Mutual exclusion with fromSec/toSec/count
    await assert.rejects(
      () => h.tools.get('clip_look_media').execute({ path: 'exact.mp4', times: [1], fromSec: 0 }, execWithCwd),
      (e) => e.code === 'invalid-json',
    )
    await assert.rejects(
      () => h.tools.get('clip_look_media').execute({ path: 'exact.mp4', times: [1], count: 2 }, execWithCwd),
      (e) => e.code === 'invalid-json',
    )

    // Still image rejects times[]
    await assert.rejects(
      () => h.tools.get('clip_look_media').execute({ path: 'poster.png', times: [0] }, execWithCwd),
      (e) => e.code === 'invalid-json' && /video assets/i.test(e.message),
    )

    // HTTP /media/contact-sheet supports times[] + visualNote.shots + mediaIndex parity
    const proj = makeLayeredProject('proj-http-look')
    proj.mediaLibrary.items[0].sourceRef = { kind: 'clip-vault', digest: first.sha256, mimeType: 'video/mp4', size: 24 }
    proj.mediaLibrary.items[0].omnimuxSource = {
      id: `vault:${first.sha256}`,
      version: `sha256:${first.sha256}`,
      digest: first.sha256,
      handle: { v: 1, scope: 'clip-vault', sha256: first.sha256, mimeType: 'video/mp4', size: 24 },
    }
    h.store.create('proj-http-look', proj)
    const vaultDir = join(h.paths.blobsDir, first.sha256.slice(0, 2))
    const { mkdirSync } = await import('node:fs')
    mkdirSync(vaultDir, { recursive: true })
    writeFileSync(join(vaultDir, first.sha256), Buffer.from('fake-mp4-for-exact-times'))
    const dispatcher = createClipDispatcher({
      paths: h.paths,
      store: h.store,
      mediaNotes: h.mediaNotes,
      mediaIndex: h.mediaIndex,
      mediaFfmpeg: h.fakeFfmpeg,
      getMediaResolver: () => ({
        open: async () => ({
          size: 24,
          mimeType: 'video/mp4',
          openRange: async function* () { yield Buffer.from('fake-mp4-for-exact-times') },
        }),
      }),
    })
    const httpRes = await dispatcher.dispatch({
      method: 'POST',
      url: '/media/contact-sheet',
      body: { projectId: 'proj-http-look', mediaId: 'm-v1', times: [0.5, 2.99] },
      window: { getViewport: () => ({ sessionId: 'sess-layers' }) },
    })
    assert.equal(httpRes.status, 200)
    assert.equal(httpRes.body.contactSheet.samplingMode, 'times')
    assert.deepEqual(httpRes.body.frames.map((f) => f.timeSec), [0.5, 2.96])
    assert.equal(httpRes.body.frames[1].requestedTimeSec, 2.99)
    assert.equal(httpRes.body.visualNote.shots.length, 1)
    assert.equal(httpRes.body.mediaIndex.sceneCutCount, 3)
  })
})
