import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { crc32, deflateSync } from 'node:zlib'
import { ClipDomainError } from '../errors.js'
import { createClipDispatcher } from '../http/routes.js'
import { createExportJobs } from '../export-jobs.js'
import { createClipCommandBroker } from '../live/command-broker.js'
import { createMediaTransferRegistry } from '../media/mediaTransfer.js'
import {
  createMediaIndexStore,
  createProjectAutoIndexer,
  indexMediaFile,
  indexProjectMedia,
  searchProjectMedia,
} from '../media/mediaIndex.js'
import { createMediaNotesStore } from '../media/mediaNotes.js'
import { expandQueryWithSynonyms } from '../media/visualSynonyms.js'
import { createFakeMediaFfmpeg } from '../../test/media-ffmpeg-fixture.js'
import { ensureClipDirs, resolveClipPaths } from '../paths.js'
import { createNativeProject } from '../store/nativeProject.js'
import { createProjectStore } from '../store/projectStore.js'
import { createClipTools } from '../tools.js'
import { buildRoughCutPlan, buildTimelineImprovements } from './autoPlanner.js'

const canvasBinding = { workspaceId: 'ws_p4', nodeId: 'clip_p4', projectId: 'clip_node_p4' }
const execA = { agent: { session: { id: 'chat-p4-a' } }, session: { id: 'chat-p4-a' } }
const execB = { agent: { session: { id: 'chat-p4-b' } }, session: { id: 'chat-p4-b' } }

function makeSamplePng(width = 16, height = 16, seed = 1) {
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
  const rows = Buffer.alloc((4 * width + 1) * height)
  rows[1] = seed & 0xff
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

function makeSampleWav(durationSec = 6, sampleRate = 8000, amplitude = 800) {
  const channels = 1
  const bitsPerSample = 16
  const sampleCount = Math.round(durationSec * sampleRate)
  const dataSize = sampleCount * channels * (bitsPerSample / 8)
  const buf = Buffer.alloc(44 + dataSize)
  buf.write('RIFF', 0, 'ascii')
  buf.writeUInt32LE(36 + dataSize, 4)
  buf.write('WAVE', 8, 'ascii')
  buf.write('fmt ', 12, 'ascii')
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(channels, 22)
  buf.writeUInt32LE(sampleRate, 24)
  buf.writeUInt32LE(sampleRate * channels * (bitsPerSample / 8), 28)
  buf.writeUInt16LE(channels * (bitsPerSample / 8), 32)
  buf.writeUInt16LE(bitsPerSample, 34)
  buf.write('data', 36, 'ascii')
  buf.writeUInt32LE(dataSize, 40)
  for (let i = 0; i < sampleCount; i += 1) {
    buf.writeInt16LE(i % 2 === 0 ? amplitude : -amplitude, 44 + i * 2)
  }
  return buf
}

function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex')
}

function setupTestEnv(t, { withAutoIndexer = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'clip-p4-'))
  const workDir = join(root, 'workspace')
  mkdirSync(workDir, { recursive: true })
  const paths = ensureClipDirs(resolveClipPaths({ homeDir: join(root, 'home') }))
  const store = createProjectStore({ paths })
  const mediaNotes = createMediaNotesStore({ paths })
  const mediaIndex = createMediaIndexStore({ paths })
  const mediaFfmpeg = createFakeMediaFfmpeg({ durationSec: 12 })

  const libraryMap = new Map()
  const assetLibrary = {
    getAsset(id) {
      const entry = libraryMap.get(id)
      if (!entry) return null
      return {
        id: entry.assetId,
        name: entry.name,
        files: [{ id: `${entry.assetId}:file`, fileName: entry.name, mimeType: entry.mimeType }],
      }
    },
  }
  const mediaResolver = {
    async stat(handle) {
      if (handle?.scope === 'library-file' || handle?.kind === 'library-asset') {
        const assetId = handle.libraryAssetId ?? handle.assetId
        const entry = libraryMap.get(assetId)
        if (!entry) return { status: 'missing' }
        return {
          status: 'ok',
          canonicalHandle: handle,
          currentSha256: entry.sha256,
          mimeType: entry.mimeType,
          size: entry.size,
          displayName: entry.name,
        }
      }
      return { status: 'missing' }
    },
    async open(handle) {
      if (handle?.scope === 'library-file' || handle?.kind === 'library-asset') {
        const assetId = handle.libraryAssetId ?? handle.assetId
        const entry = libraryMap.get(assetId)
        if (!entry) return null
        return {
          sha256: entry.sha256,
          mimeType: entry.mimeType,
          size: entry.size,
          async *openRange(start = 0, end) {
            const buf = readFileSync(entry.filePath)
            const sliceEnd = end === undefined ? buf.length : end + 1
            yield buf.subarray(start, sliceEnd)
          },
        }
      }
      return null
    },
  }
  const workflowClip = {
    resolveBinding(binding, sessionId) {
      if (!sessionId || sessionId !== 'chat-p4-a') {
        const err = new Error('Canvas project belongs to another conversation.')
        err.code = 'outside-project-boundary'
        throw err
      }
      if (!binding || binding.workspaceId !== canvasBinding.workspaceId || binding.nodeId !== canvasBinding.nodeId) {
        const err = new Error('Invalid canvas binding.')
        err.code = 'clip-binding-mismatch'
        throw err
      }
      return { projectId: canvasBinding.projectId, workspaceId: binding.workspaceId, nodeId: binding.nodeId }
    },
    saveDraft() {},
  }

  let autoIndexer
  if (withAutoIndexer) {
    autoIndexer = createProjectAutoIndexer({
      paths,
      indexStore: mediaIndex,
      bin: mediaFfmpeg.bin,
      runChild: mediaFfmpeg.runChild,
      resolveMedia: async (job) => {
        const entry = [...libraryMap.values()].find((item) => item.sha256 === job.sha256)
        if (!entry) throw new Error('missing test media')
        return { filePath: entry.filePath, sha256: entry.sha256, mimeType: entry.mimeType, displayName: entry.name, cleanup: async () => {} }
      },
    })
  }

  const broker = createClipCommandBroker({ getWorkflowClip: () => workflowClip })
  const exportJobs = createExportJobs({ paths, getWorkflowClip: () => workflowClip })
  const mediaTransfers = createMediaTransferRegistry()
  const dispatcher = createClipDispatcher({
    paths,
    store,
    broker,
    exportJobs,
    getWorkflowClip: () => workflowClip,
    getMediaResolver: () => mediaResolver,
    getAssetLibrary: () => assetLibrary,
    mediaTransfers,
    mediaNotes,
    mediaIndex,
    autoIndexer,
    mediaFfmpeg,
  })
  const toolList = createClipTools({
    store,
    broker,
    exportJobs,
    getWorkflowClip: () => workflowClip,
    getMediaResolver: () => mediaResolver,
    getAssetLibrary: () => assetLibrary,
    mediaTransfers,
    mediaNotes,
    mediaIndex,
    autoIndexer,
    mediaFfmpeg,
  })
  const tools = new Map(toolList.map((tool) => [tool.name, tool]))

  t.after(() => {
    autoIndexer?.dispose()
    broker.dispose()
    mediaTransfers.clear()
    rmSync(root, { recursive: true, force: true })
  })

  function addLibraryMedia(id, fileName, buffer, mimeType) {
    const filePath = join(workDir, fileName)
    writeFileSync(filePath, buffer)
    const sha256 = sha256Hex(buffer)
    libraryMap.set(id, { assetId: id, filePath, name: fileName, mimeType, sha256, size: buffer.length })
    return { assetId: id, filePath, sha256, mimeType, name: fileName }
  }

  return { root, workDir, paths, store, mediaNotes, mediaIndex, mediaFfmpeg, libraryMap, dispatcher, tools, addLibraryMedia, autoIndexer }
}

describe('P4 Visual Synonyms, Batch Auto-Indexer & Deterministic AutoPlanner (#651)', () => {
  it('expands CN/EN visual synonyms and ranks direct matches higher than synonym-only matches', async (t) => {
    const h = setupTestEnv(t)
    const exp = expandQueryWithSynonyms({ tokens: ['横屏', 'night'] })
    assert.ok(exp.directTokens.includes('横屏'))
    assert.ok(exp.expandedTokens.includes('landscape'))
    assert.ok(exp.expandedTokens.includes('16:9'))
    assert.ok(exp.expandedTokens.includes('夜景'))

    const shaDirect = '1'.repeat(64)
    const shaSynonym = '2'.repeat(64)
    const mediaSamplePath = join(h.workDir, 'night_sample.mp4')
    writeFileSync(mediaSamplePath, Buffer.from('synthetic-night-bytes'))

    await indexMediaFile({
      paths: h.paths,
      indexStore: h.mediaIndex,
      filePath: mediaSamplePath,
      sha256: shaDirect,
      mimeType: 'video/mp4',
      displayName: 'Landscape Street Scene',
      bin: h.mediaFfmpeg.bin,
      runChild: h.mediaFfmpeg.runChild,
    })
    await h.mediaNotes.set(shaDirect, {
      displayName: 'Landscape Street Scene',
      summary: 'Direct match for landscape street walk.',
      tags: ['landscape'],
    })
    await h.mediaNotes.set(shaSynonym, {
      displayName: 'City Trail',
      summary: 'Wide 16:9 widescreen sunlight walk.',
      tags: ['widescreen'],
    })

    const project = createNativeProject('proj_syn', 'Synonym Test')
    project.mediaLibrary.items = [
      { id: 'm_direct', name: 'Landscape Street', type: 'video', omnimuxSource: { digest: shaDirect }, metadata: { duration: 6, width: 1920, height: 1080 } },
      { id: 'm_synonym', name: 'City Trail', type: 'video', omnimuxSource: { digest: shaSynonym }, metadata: { duration: 6, width: 1920, height: 1080 } },
    ]
    const searched = await searchProjectMedia({
      project,
      query: 'landscape',
      notesStore: h.mediaNotes,
      indexStore: h.mediaIndex,
    })

    assert.ok(Array.isArray(searched.expandedTerms) && searched.expandedTerms.includes('横屏'))
    const directIdx = searched.matches.findIndex((m) => m.sha256 === shaDirect)
    const synIdx = searched.matches.findIndex((m) => m.sha256 === shaSynonym)
    assert.notEqual(directIdx, -1)
    assert.notEqual(synIdx, -1)
    assert.ok(searched.matches[directIdx].score > searched.matches[synIdx].score)
  })

  it('batch-indexes project media with SHA-256 deduplication and runs non-blocking autoIndexer on import/save', async (t) => {
    const h = setupTestEnv(t, { withAutoIndexer: true })
    const pngA = makeSamplePng(32, 32, 11)
    const pngB = makeSamplePng(32, 32, 22)
    const asset1 = h.addLibraryMedia('lib_1', 'hero-a.png', pngA, 'image/png')
    const asset2 = h.addLibraryMedia('lib_2', 'hero-b.png', pngB, 'image/png')
    // Same bytes as lib_1 to verify SHA-256 deduplication in indexProjectMedia.
    const dupPath = join(h.workDir, 'hero-a-dup.png')
    writeFileSync(dupPath, pngA)

    const createTool = h.tools.get('clip_create')
    const editTool = h.tools.get('clip_edit')
    const analyzeTool = h.tools.get('clip_analyze')

    const created = await createTool.execute({ name: 'Auto Index Project' }, execA)
    const projectId = created.projectId

    // 1. validateOnly MUST NOT trigger background auto-indexer.
    await editTool.execute({
      projectId,
      baseRevision: created.revision,
      validateOnly: true,
      description: 'Dry run import should not auto-index',
      operations: [{ type: 'import_media', libraryAssetId: asset1.assetId, mediaId: 'm1', placeOnTimeline: false }],
    }, execA)
    await new Promise((resolve) => setTimeout(resolve, 25))
    assert.equal(await h.mediaIndex.get(asset1.sha256), null)

    // 2. Real import triggers background autoIndexer and indexes asset1.
    const imp1 = await editTool.execute({
      projectId,
      baseRevision: created.revision,
      description: 'Import media to auto-index in background',
      operations: [{ type: 'import_media', libraryAssetId: asset1.assetId, mediaId: 'm1', placeOnTimeline: false }],
    }, execA)
    await h.autoIndexer.flush()
    assert.ok(await h.mediaIndex.get(asset1.sha256))
    assert.equal(h.autoIndexer.stats().indexed, 1)

    // 3. Stage media on a second project with duplicate SHA entries & run clip_analyze project-wide media_index.
    const p2Created = await createTool.execute({ name: 'Batch Index Project' }, execA)
    const loaded2 = h.store.load(p2Created.projectId)
    loaded2.project.mediaLibrary.items = [
      {
        id: 'img_1',
        name: 'Hero Copy 1',
        type: 'image',
        sourceRef: { kind: 'indexeddb', key: 'img_1', digest: asset1.sha256 },
        omnimuxSource: { id: 'library:lib_1', version: `sha256:${asset1.sha256}`, digest: asset1.sha256, handle: { v: 1, scope: 'library-file', libraryAssetId: asset1.assetId, fileId: `${asset1.assetId}:file` } },
        missing: false,
        isPlaceholder: false,
        metadata: { width: 32, height: 32 },
      },
      {
        id: 'img_dup',
        name: 'Hero Copy 2',
        type: 'image',
        sourceRef: { kind: 'indexeddb', key: 'img_dup', digest: asset1.sha256 },
        omnimuxSource: { id: 'library:lib_1', version: `sha256:${asset1.sha256}`, digest: asset1.sha256, handle: { v: 1, scope: 'library-file', libraryAssetId: asset1.assetId, fileId: `${asset1.assetId}:file` } },
        missing: false,
        isPlaceholder: false,
        metadata: { width: 32, height: 32 },
      },
      {
        id: 'img_2',
        name: 'Second Asset',
        type: 'image',
        sourceRef: { kind: 'indexeddb', key: 'img_2', digest: asset2.sha256 },
        omnimuxSource: { id: 'library:lib_2', version: `sha256:${asset2.sha256}`, digest: asset2.sha256, handle: { v: 1, scope: 'library-file', libraryAssetId: asset2.assetId, fileId: `${asset2.assetId}:file` } },
        missing: false,
        isPlaceholder: false,
        metadata: { width: 32, height: 32 },
      },
      { id: 'img_placeholder', name: 'Placeholder', type: 'image', isPlaceholder: true, missing: true, metadata: { width: 32, height: 32 } },
    ]
    h.store.save(p2Created.projectId, loaded2.project, { expectedRevision: loaded2.revision })

    const batchRes = await analyzeTool.execute({
      mode: 'media_index',
      projectId: p2Created.projectId,
      limit: 10,
    }, execA)
    assert.equal(batchRes.scope, 'project')
    assert.equal(batchRes.uniqueMediaCount, 2)
    assert.equal(batchRes.cachedCount, 1)
    assert.equal(batchRes.indexedCount, 1)
    assert.equal(batchRes.skippedCount, 1)

    // Verify dedup queue check directly on createProjectAutoIndexer.
    const dupEnqueue = h.autoIndexer.enqueue({ projectId, mediaId: 'm1', sha256: 'invalid-sha' })
    assert.equal(dupEnqueue.queued, false)
    assert.equal(dupEnqueue.reason, 'invalid-sha256')
    assert.ok(imp1.revision > created.revision)
  })

  it('builds documentary and beat-synced montage rough cuts and executes generated ops via real headless clip_edit', async (t) => {
    const h = setupTestEnv(t)
    const png1 = makeSamplePng(32, 32, 31)
    const png2 = makeSamplePng(32, 32, 41)
    const wav1 = makeSampleWav(8, 8000, 900)
    const assetA = h.addLibraryMedia('lib_va', 'talk-shot.png', png1, 'image/png')
    const assetB = h.addLibraryMedia('lib_vb', 'broll-shot.png', png2, 'image/png')
    const assetMusic = h.addLibraryMedia('lib_bgm', 'background-music.wav', wav1, 'audio/wav')

    const createTool = h.tools.get('clip_create')
    const editTool = h.tools.get('clip_edit')
    const analyzeTool = h.tools.get('clip_analyze')
    const diagTool = h.tools.get('clip_diagnostics')

    const created = await createTool.execute({ name: 'Rough Cut Plan Project' }, execA)
    const projectId = created.projectId

    const imported = await editTool.execute({
      projectId,
      baseRevision: created.revision,
      description: 'Import media before planning',
      operations: [
        { type: 'import_media', libraryAssetId: assetA.assetId, mediaId: 'm_a', name: 'Talk A', placeOnTimeline: false },
        { type: 'import_media', libraryAssetId: assetB.assetId, mediaId: 'm_b', name: 'Shot B', placeOnTimeline: false },
        { type: 'import_media', libraryAssetId: assetMusic.assetId, mediaId: 'm_bgm', name: 'BGM Bed', placeOnTimeline: false },
      ],
    }, execA)

    // Inject visual note and simulated video item metadata to test full rough-cut planning heuristics.
    await h.mediaNotes.set(assetA.sha256, {
      displayName: 'Talk A',
      summary: 'Key speaker intro talking about launch',
      tags: ['interview', 'talking'],
      shots: [{ fromSec: 0, toSec: 2.5, label: 'Hook Intro' }],
    })
    const loaded = h.store.load(projectId)
    loaded.project.mediaLibrary.items = loaded.project.mediaLibrary.items.map((item) => {
      if (item.id === 'm_a') {
        return { ...item, name: 'Interview Talk', metadata: { ...item.metadata, duration: 10, hasAudio: true } }
      }
      return item
    })
    const videoMediaSha = assetA.sha256
    await h.mediaIndex.set(videoMediaSha, {
      sha256: videoMediaSha,
      mediaKind: 'video',
      durationSec: 10,
      sceneCuts: [3.2, 6.4],
      videoQuality: { sampleFrames: 3, avgBrightness: 35, avgSaturation: 40, avgMotion: 4, exposure: 'dark', motionLevel: 'moderate', blurMetricAvailable: true, avgBlur: 3.1 },
      audio: { available: true, silent: false, integratedLufs: -22, truePeakDbtp: -3, lraLu: 4 },
    })
    const saved = h.store.save(projectId, loaded.project, { expectedRevision: imported.revision })

    const docPlan = await analyzeTool.execute({
      mode: 'plan',
      projectId,
      style: 'documentary',
      targetDurationSec: 5.5,
      aspectRatio: '9:16',
    }, execA)
    assert.equal(docPlan.mode, 'plan')
    assert.equal(docPlan.style, 'documentary')
    assert.equal(docPlan.aspectRatio, '9:16')
    assert.ok(docPlan.targetDurationSec <= 5.51 && docPlan.targetDurationSec >= 0.4)
    assert.ok(docPlan.operations.some((op) => op.type === 'set_sequence' && op.aspectPreset === '9:16'))
    assert.ok(docPlan.operations.some((op) => op.type === 'set_grade' && op.exposure > 0))
    assert.ok(docPlan.operations.some((op) => op.type === 'set_marker' && op.kind === 'chapter'))

    // Test montage style with beats[] on beat grid.
    const montagePlan = await buildRoughCutPlan({
      project: h.store.load(projectId).project,
      style: 'montage',
      beats: [0, 1.2, 2.4, 3.6, 4.8],
      targetDurationSec: 4.5,
      notesStore: h.mediaNotes,
      indexStore: h.mediaIndex,
    })
    assert.equal(montagePlan.summary.usedBeatSync, true)
    assert.ok(montagePlan.operations.some((op) => op.type === 'add_clip'))

    // Execute real headless clip_edit using the documentary plan's operations directly!
    const applied = await editTool.execute({
      projectId,
      baseRevision: saved.revision,
      description: 'Execute autoPlanner rough-cut operations',
      operations: docPlan.operations,
    }, execA)
    assert.ok(applied.revision > saved.revision)

    const diag = await diagTool.execute({ projectId }, execA)
    assert.equal(diag.ok, true)
    assert.equal(diag.issueCount, 0)
  })

  it('builds ordered timeline improvements (descending gap ripple, pauses/fillers, ducking, LUFS, exposure, static push-in) and closes real timeline gaps', async (t) => {
    const h = setupTestEnv(t)
    const png1 = makeSamplePng(32, 32, 51)
    const wavMusic = makeSampleWav(16, 8000, 900)
    const wavSpeech = makeSampleWav(6, 8000, 450)
    const assetVid = h.addLibraryMedia('lib_vid_imp', 'main-shot.png', png1, 'image/png')
    const assetMusic = h.addLibraryMedia('lib_mus_imp', 'ambient-music.wav', wavMusic, 'audio/wav')
    const assetSpeech = h.addLibraryMedia('lib_vo_imp', 'voiceover-narration.wav', wavSpeech, 'audio/wav')

    const createTool = h.tools.get('clip_create')
    const editTool = h.tools.get('clip_edit')
    const analyzeTool = h.tools.get('clip_analyze')
    const diagTool = h.tools.get('clip_diagnostics')
    const getTool = h.tools.get('clip_get')

    const created = await createTool.execute({ name: 'Timeline Improve Project' }, execA)
    const projectId = created.projectId

    const imp = await editTool.execute({
      projectId,
      baseRevision: created.revision,
      description: 'Import visual, voiceover, and music tracks',
      operations: [
        { type: 'import_media', libraryAssetId: assetVid.assetId, mediaId: 'v_src', placeOnTimeline: false },
        { type: 'import_media', libraryAssetId: assetMusic.assetId, mediaId: 'm_src', name: 'Background Music', placeOnTimeline: false },
        { type: 'import_media', libraryAssetId: assetSpeech.assetId, mediaId: 'vo_src', name: 'Host Voiceover', placeOnTimeline: false },
      ],
    }, execA)

    const videoTrackId = h.store.load(projectId).project.timeline.tracks.find((tr) => tr.type === 'video').id
    const audioTrackId = h.store.load(projectId).project.timeline.tracks.find((tr) => tr.type === 'audio').id

    // Place three video clips with TWO gaps: 2.0s..3.0s and 7.0s..8.2s, plus a 9s long third clip for static push-in check,
    // BGM clip + separate voiceover track without ducking/fades, and word-level subtitles with a pause and filler word!
    const setupEdit = await editTool.execute({
      projectId,
      baseRevision: imp.revision,
      description: 'Build messy timeline with gaps, long shot, pauses, fillers, and unducked BGM',
      operations: [
        { type: 'add_track', trackType: 'audio', trackId: 'audio_vo', name: 'Voiceover' },
        { type: 'add_clip', trackId: videoTrackId, mediaId: 'v_src', clipId: 'clip_1', startSec: 0, durationSec: 2 },
        { type: 'add_clip', trackId: videoTrackId, mediaId: 'v_src', clipId: 'clip_2', startSec: 3, durationSec: 4 },
        { type: 'add_clip', trackId: videoTrackId, mediaId: 'v_src', clipId: 'clip_long', startSec: 8.2, durationSec: 9 },
        { type: 'add_clip', trackId: audioTrackId, mediaId: 'm_src', clipId: 'clip_bgm', startSec: 0, sourceInSec: 0, sourceOutSec: 12 },
        { type: 'add_clip', trackId: 'audio_vo', mediaId: 'vo_src', clipId: 'clip_vo', startSec: 0, sourceInSec: 0, sourceOutSec: 5 },
        {
          type: 'import_subtitles',
          cues: [
            {
              startSec: 0.2,
              endSec: 1.8,
              text: 'um welcome',
              words: [
                { text: 'um', startSec: 0.2, endSec: 0.5 },
                { text: 'welcome', startSec: 1.5, endSec: 1.8 },
              ],
            },
          ],
        },
      ],
    }, execA)

    // Precondition check: diagnostics sees both timeline gaps before improvement.
    const diagBefore = await diagTool.execute({ projectId }, execA)
    const gapsBefore = diagBefore.issues.filter((i) => i.code === 'timeline_gap')
    assert.equal(gapsBefore.length, 2)

    await h.mediaIndex.set(assetVid.sha256, {
      sha256: assetVid.sha256,
      mediaKind: 'image',
      durationSec: 0,
      videoQuality: { sampleFrames: 1, avgBrightness: 228, avgSaturation: 30, avgMotion: 0, exposure: 'bright', motionLevel: 'static', blurMetricAvailable: false, avgBlur: null },
      audio: { available: false, silent: false, integratedLufs: null, truePeakDbtp: null, lraLu: null },
    })
    await h.mediaIndex.set(assetSpeech.sha256, {
      sha256: assetSpeech.sha256,
      mediaKind: 'audio',
      durationSec: 6,
      audio: { available: true, silent: false, integratedLufs: -21, truePeakDbtp: -4, lraLu: 5 },
    })

    const improveRes = await analyzeTool.execute({
      mode: 'improve',
      projectId,
      targetLufs: -14,
      maxStaticShotSec: 8,
      minPauseSec: 0.7,
      keepPauseSec: 0.2,
    }, execA)

    assert.equal(improveRes.mode, 'improve')
    assert.ok(improveRes.categoryCounts.gaps >= 2)
    assert.ok(improveRes.categoryCounts.pauses >= 1)
    assert.ok(improveRes.categoryCounts.fillers >= 1)
    assert.ok(improveRes.categoryCounts.audio >= 1)
    assert.ok(improveRes.categoryCounts.visual >= 1)
    assert.ok(improveRes.categoryCounts.pacing >= 1)

    // Verify safe operation ordering: property ops BEFORE remove_range (descending fromSec) BEFORE cut_transcript_ranges.
    const firstRemoveIdx = improveRes.operations.findIndex((op) => op.type === 'remove_range')
    const firstTranscriptCutIdx = improveRes.operations.findIndex((op) => op.type === 'cut_transcript_ranges')
    assert.ok(firstRemoveIdx > 0)
    assert.ok(firstTranscriptCutIdx > firstRemoveIdx)
    for (let i = 0; i < firstRemoveIdx; i += 1) {
      assert.notEqual(improveRes.operations[i].type, 'remove_range')
      assert.notEqual(improveRes.operations[i].type, 'cut_transcript_ranges')
    }
    const removeOps = improveRes.operations.filter((op) => op.type === 'remove_range')
    assert.equal(removeOps.length, 2)
    assert.ok(
      removeOps[0].fromSec > removeOps[1].fromSec,
      `Expected descending remove_range order, got ${removeOps[0].fromSec} before ${removeOps[1].fromSec}`,
    )

    // Execute generated fix operations end-to-end through real headless clip_edit!
    const fixed = await editTool.execute({
      projectId,
      baseRevision: setupEdit.revision,
      description: 'Apply buildTimelineImprovements fixes',
      operations: improveRes.operations,
    }, execA)
    assert.ok(fixed.revision > setupEdit.revision)

    // After applying the fixes cleanly, ALL black timeline_gap issues must be resolved.
    const diagAfter = await diagTool.execute({ projectId }, execA)
    const gapsAfter = diagAfter.issues.filter((i) => i.code === 'timeline_gap')
    assert.equal(gapsAfter.length, 0)

    const snapshot = await getTool.execute({ projectId, view: 'clips' }, execA)
    const longClip = snapshot.clips.find((c) => c.id === 'clip_long')
    const bgmClip = snapshot.clips.find((c) => c.id === 'clip_bgm')
    const voClip = snapshot.clips.find((c) => c.id === 'clip_vo')
    assert.ok(longClip && longClip.keyframeCount >= 2)
    assert.ok(longClip && longClip.colorGrading && longClip.colorGrading.exposure < 0)
    assert.ok(bgmClip && bgmClip.audioType === 'music' && bgmClip.liveDucking?.enabled === true)
    assert.ok(bgmClip && bgmClip.fade?.fadeInSec > 0 && bgmClip.fade?.fadeOutSec > 0)
    assert.ok(voClip && voClip.audioType === 'dialogue')
    assert.ok(voClip && voClip.volume > 1.2)
  })

  it('enforces schema exclusivity, HTTP parity routes, and canvas workflow authorization', async (t) => {
    const h = setupTestEnv(t)
    const png1 = makeSamplePng(24, 24, 99)
    const asset = h.addLibraryMedia('lib_http', 'http-asset.png', png1, 'image/png')

    // Materialize a canvas-bound project owned by session 'chat-p4-a'.
    h.store.materialize(canvasBinding.projectId, { binding: canvasBinding, title: 'Canvas Bound P4' })
    const env = h.store.load(canvasBinding.projectId)
    env.project.mediaLibrary.items = [
      {
        id: 'm_c1',
        name: 'Canvas Asset',
        type: 'image',
        sourceRef: { kind: 'indexeddb', key: 'm_c1', digest: asset.sha256 },
        omnimuxSource: { id: `library:${asset.assetId}`, version: `sha256:${asset.sha256}`, digest: asset.sha256, handle: { v: 1, scope: 'library-file', libraryAssetId: asset.assetId, fileId: `${asset.assetId}:file` } },
        missing: false,
        isPlaceholder: false,
        metadata: { width: 24, height: 24, duration: 4 },
      },
    ]
    h.store.save(canvasBinding.projectId, env.project, { expectedRevision: env.revision, binding: canvasBinding })

    const analyzeTool = h.tools.get('clip_analyze')

    // Cross-mode parameter guards
    await assert.rejects(
      () => analyzeTool.execute({ mode: 'plan', projectId: canvasBinding.projectId, maxStaticShotSec: 6 }, execA),
      (err) => err instanceof ClipDomainError && err.code === 'invalid-json',
    )
    await assert.rejects(
      () => analyzeTool.execute({ mode: 'improve', projectId: canvasBinding.projectId, beats: [0, 1] }, execA),
      (err) => err instanceof ClipDomainError && err.code === 'invalid-json',
    )

    // Cross-session binding enforcement on tool calls
    await assert.rejects(
      () => analyzeTool.execute({ mode: 'plan', projectId: canvasBinding.projectId }, execB),
      (err) => err instanceof ClipDomainError && err.code === 'outside-project-boundary',
    )

    const authWindow = { isAlive: () => true, getViewport: () => ({ sessionId: 'chat-p4-a' }) }
    const unauthWindow = { isAlive: () => true, getViewport: () => ({ sessionId: 'chat-p4-b' }) }

    // HTTP raw path injection denied
    const rawPathDenied = await h.dispatcher.dispatch({
      method: 'POST',
      url: `/omnimux-clip/api/projects/${canvasBinding.projectId}/media/index-all`,
      window: authWindow,
      body: { path: '/etc/passwd' },
    })
    assert.equal(rawPathDenied.status, 403)

    // HTTP unauthorized session denied
    const unauthPlan = await h.dispatcher.dispatch({
      method: 'POST',
      url: `/omnimux-clip/api/projects/${canvasBinding.projectId}/plan`,
      window: unauthWindow,
      body: { style: 'documentary' },
    })
    assert.equal(unauthPlan.status, 403)

    // HTTP authorized routes succeed and match tool parity
    const indexAllRes = await h.dispatcher.dispatch({
      method: 'POST',
      url: `/omnimux-clip/api/projects/${canvasBinding.projectId}/media/index-all`,
      window: authWindow,
      body: { limit: 5 },
    })
    assert.equal(indexAllRes.status, 200)
    assert.equal(indexAllRes.body.indexedCount, 1)

    const planRes = await h.dispatcher.dispatch({
      method: 'POST',
      url: `/omnimux-clip/api/projects/${canvasBinding.projectId}/plan`,
      window: authWindow,
      body: { style: 'montage', targetDurationSec: 3.0 },
    })
    assert.equal(planRes.status, 200)
    assert.equal(planRes.body.mode, 'plan')
    assert.ok(planRes.body.operations.some((op) => op.type === 'add_clip'))

    const improveRes = await h.dispatcher.dispatch({
      method: 'POST',
      url: `/omnimux-clip/api/projects/${canvasBinding.projectId}/improve`,
      window: authWindow,
      body: { focus: ['gaps'] },
    })
    assert.equal(improveRes.status, 200)
    assert.equal(improveRes.body.mode, 'improve')
  })
})
