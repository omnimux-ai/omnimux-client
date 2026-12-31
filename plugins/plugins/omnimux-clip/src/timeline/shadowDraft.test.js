import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { describe, it } from 'node:test'
import { ClipDomainError } from '../errors.js'
import { createExportJobs } from '../export-jobs.js'
import { createClipDispatcher, registerClipRoutes } from '../http/routes.js'
import { createClipCommandBroker } from '../live/command-broker.js'
import { createMediaNotesStore } from '../media/mediaNotes.js'
import { ensureClipDirs, projectJsonPath, resolveClipPaths } from '../paths.js'
import { createNativeProject } from '../store/nativeProject.js'
import { createProjectStore } from '../store/projectStore.js'
import { createClipTools, registerClipTools } from '../tools.js'
import {
  DEFAULT_SHADOW_DRAFT_MAX,
  DEFAULT_SHADOW_DRAFT_TTL_MS,
  computeProjectNetDiff,
  createShadowDraftManager,
  isValidDraftId,
  sanitizeDraftSummary,
  validateDraftOption,
} from './shadowDraft.js'

const execSessionA = { agent: { session: { id: 'sess-a' } }, session: { id: 'sess-a' } }
const execSessionB = { agent: { session: { id: 'sess-b' } }, session: { id: 'sess-b' } }

function makeBaseProject(projectId = 'proj-shadow') {
  const project = createNativeProject(projectId, 'Shadow Draft Demo')
  project.mediaLibrary = {
    ingestPreset: 'proxy',
    items: [
      {
        id: 'media-1',
        name: 'clip.mp4',
        type: 'video',
        metadata: { duration: 12, width: 1920, height: 1080, frameRate: 30, codec: 'avc', sampleRate: 48000, channels: 2, fileSize: 1024, hasVideo: true, hasAudio: true },
        sourceRef: { kind: 'indexeddb', key: 'media-1', digest: 'a'.repeat(64) },
        missing: false,
        isPlaceholder: false,
      },
    ],
  }
  project.timeline.tracks = [
    {
      id: 'track-v1',
      name: 'Video 1',
      type: 'video',
      clips: [
        { id: 'clip-1', trackId: 'track-v1', mediaId: 'media-1', startTime: 0, duration: 5, inPoint: 0, outPoint: 5, speed: 1, volume: 1 },
      ],
      transitions: [],
    },
    { id: 'track-a1', name: 'Audio 1', type: 'audio', clips: [], transitions: [] },
    { id: 'track-t1', name: 'Text 1', type: 'text', clips: [], transitions: [] },
  ]
  project.timeline.duration = 5
  return project
}

function setupHeadlessHarness(t) {
  const home = mkdtempSync(join(tmpdir(), 'clip-shadow-headless-'))
  const paths = ensureClipDirs(resolveClipPaths({ homeDir: home, env: {} }))
  const store = createProjectStore({ paths })
  const broker = createClipCommandBroker({
    getHubEvents: () => ({ getWindows: () => [] }),
    pollMs: 5,
  })
  const rawTools = createClipTools({ store, broker })
  const registered = []
  registerClipTools({ tools: { register: (tool) => { registered.push(tool); return () => {} } } }, rawTools)
  const tools = new Map(registered.map((tool) => [tool.name, tool]))
  t.after(() => {
    broker.dispose()
    rmSync(home, { recursive: true, force: true })
  })
  return {
    home,
    paths,
    store,
    tools,
    execute: (name, args, exec = execSessionA) => tools.get(name).execute(args, exec),
  }
}

function setupBrokerHarness(t) {
  const home = mkdtempSync(join(tmpdir(), 'clip-shadow-broker-'))
  const paths = ensureClipDirs(resolveClipPaths({ homeDir: home, env: {} }))
  const store = createProjectStore({ paths })
  const exportJobs = createExportJobs({ paths })
  const mediaNotes = createMediaNotesStore({ paths })
  const windows = []
  const getHubEvents = () => ({
    getWindows: (sessionId) => windows.filter(({ info }) => info.getViewport()?.sessionId === sessionId).map(({ info }) => info),
    authorizeWindow: (req) => windows.find(({ proof }) => proof === req.headers['test-window-proof'])?.info,
  })
  const broker = createClipCommandBroker({ getHubEvents, pollMs: 5 })
  const dispatcher = createClipDispatcher({ paths, store, broker, exportJobs, mediaNotes })
  const tools = new Map(createClipTools({ store, broker, exportJobs, mediaNotes }).map((tool) => [tool.name, tool]))
  let handler
  registerClipRoutes({ register(route) { handler = route.handler; return () => {} } }, dispatcher, {
    getHubEvents,
    getConnection: () => ({ requestRejection: () => undefined }),
  })
  t.after(() => {
    broker.dispose()
    rmSync(home, { recursive: true, force: true })
  })
  function connect(id, sessionId = 'sess-a') {
    let current
    const proof = `proof-${id}`
    const info = {
      windowInstanceId: id,
      isAlive: () => true,
      getViewport: () => current,
      send: () => true,
    }
    const client = {
      id,
      proof,
      info,
      editor(projectId) {
        const editor = { mode: 'standalone', projectId, editorInstanceId: `ed-${id}`, tabInstanceId: `tab-${id}`, title: projectId, revision: 1 }
        current = {
          ok: true,
          sessionId,
          surface: { tabId: 'omnimux-clip:studio', instanceId: editor.tabInstanceId, panelOpen: true },
          view: { extra: { clip: editor } },
        }
        return editor
      },
    }
    windows.push(client)
    return client
  }
  async function post(client, action, body) {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
      method: 'POST',
      url: `/omnimux-clip/api/live/${action}`,
      headers: { host: '127.0.0.1:45812', 'test-window-proof': client.proof },
    })
    const res = {}
    await handler(req, { writeHead(status) { res.status = status }, end(text) { res.body = text ? JSON.parse(text) : null } })
    return res
  }
  return {
    store,
    connect,
    post,
    execute: (name, args, exec = execSessionA) => tools.get(name).execute(args, exec),
  }
}

describe('P3-D shadow draft engine and single-undo compaction', () => {
  it('validates draft options, draftId syntax, and rejects malformed combinations', () => {
    assert.equal(validateDraftOption(undefined, { operations: [{ type: 'set_speed', clipId: 'c1', speed: 1.5 }] }), null)
    assert.throws(() => validateDraftOption(undefined, { operations: [] }), (e) => e.code === 'invalid-json')
    assert.throws(() => validateDraftOption('bad', { operations: [{ type: 'add_track', trackType: 'video' }] }), (e) => e.code === 'invalid-json')
    assert.throws(() => validateDraftOption({ action: 'stage', extra: 1 }, { operations: [{ type: 'add_track', trackType: 'video' }] }), (e) => e.code === 'invalid-json')
    assert.throws(() => validateDraftOption({ action: 'noop' }, { operations: [] }), (e) => e.code === 'invalid-json')
    assert.throws(() => validateDraftOption({ action: 'stage' }, { operations: [] }), (e) => e.code === 'invalid-json')
    assert.throws(() => validateDraftOption({ action: 'inspect' }, { operations: [] }), (e) => e.code === 'invalid-json')
    assert.throws(() => validateDraftOption({ action: 'inspect', draftId: 'draft_1' }, { operations: [{ type: 'add_track', trackType: 'video' }] }), (e) => e.code === 'invalid-json')
    assert.throws(() => validateDraftOption({ action: 'discard', draftId: 'draft_1' }, { operations: [], validateOnly: true }), (e) => e.code === 'invalid-json')
    assert.throws(() => validateDraftOption({ action: 'commit', draftId: '../escape' }, { operations: [] }), (e) => e.code === 'invalid-json')

    assert.equal(isValidDraftId('draft_abc123'), true)
    assert.equal(isValidDraftId('../bad'), false)
    assert.deepEqual(validateDraftOption({ action: 'stage' }, { operations: [{ type: 'add_track', trackType: 'video' }] }), { action: 'stage' })
    assert.deepEqual(validateDraftOption({ action: 'commit', draftId: 'draft_abc123' }, { operations: undefined }), { action: 'commit', draftId: 'draft_abc123' })
  })

  it('computes deterministic netDiff across entities and recognizes round-trip no-op edits', () => {
    const base = makeBaseProject()
    const transientOnly = structuredClone(base)
    transientOnly.modifiedAt = Date.now() + 9999
    transientOnly.timeline.duration = 99
    transientOnly.timeline.markers = undefined
    transientOnly.mediaLibrary.items[0].thumbnailUrl = 'blob:http://localhost/thumb'
    transientOnly.mediaLibrary.items[0].waveformData = [0.1, 0.2]
    const transientDiff = computeProjectNetDiff(base, transientOnly)
    assert.equal(transientDiff.isNoop, true)
    assert.equal(transientDiff.durationDeltaSec, 0)

    const modified = structuredClone(base)
    modified.timeline.tracks[0].clips[0].volume = 0.4
    modified.timeline.tracks[0].clips.push({
      id: 'clip-2', trackId: 'track-v1', mediaId: 'media-1', startTime: 5, duration: 3, inPoint: 0, outPoint: 3, speed: 1, volume: 1,
    })
    modified.timeline.markers = [{ id: 'm1', time: 2.5, label: 'Hook', color: '#ff0000' }]
    modified.timeline.inOut = { inSec: 1, outSec: 6 }
    modified.settings = { ...modified.settings, frameRate: 60 }
    const changedDiff = computeProjectNetDiff(base, modified)
    assert.equal(changedDiff.isNoop, false)
    assert.deepEqual(changedDiff.clips.added, ['clip-2'])
    assert.deepEqual(changedDiff.clips.updated, ['clip-1'])
    assert.deepEqual(changedDiff.markers.added, ['m1'])
    assert.equal(changedDiff.inOutChanged, true)
    assert.equal(changedDiff.settingsChanged, true)
    assert.equal(changedDiff.durationBeforeSec, 5)
    assert.equal(changedDiff.durationAfterSec, 8)
    assert.equal(changedDiff.durationDeltaSec, 3)

    // Restore modified values back to canonical base -> exact isNoop: true
    modified.timeline.tracks[0].clips.pop()
    modified.timeline.tracks[0].clips[0].volume = 1
    modified.timeline.markers = []
    modified.timeline.inOut = null
    modified.settings = { ...base.settings }
    const roundTripDiff = computeProjectNetDiff(base, modified)
    assert.equal(roundTripDiff.isNoop, true)
    assert.deepEqual(roundTripDiff.clips.added, [])
    assert.deepEqual(roundTripDiff.clips.updated, [])
    assert.equal(roundTripDiff.durationDeltaSec, 0)

    // mediaLibrary sibling field change is tracked and #N duplicate suffixes survive sanitization
    const metaChanged = structuredClone(base)
    metaChanged.mediaLibrary.ingestPreset = 'original'
    assert.equal(computeProjectNetDiff(base, metaChanged).isNoop, false)
    const sanitizedSummary = sanitizeDraftSummary({
      draftId: 'draft_dup',
      action: 'stage',
      status: 'open',
      baseRevision: 1,
      stagedBatchCount: 1,
      stagedOperationCount: 1,
      netDiff: { isNoop: false, clips: { added: ['clip-dup', 'clip-dup#2'], removed: [], updated: [] } },
    })
    assert.deepEqual(sanitizedSummary.netDiff.clips.added, ['clip-dup', 'clip-dup#2'])
  })

  it('enforces session/project isolation, TTL expiry, bounded LRU eviction, and expectedBatchCount guard', () => {
    let clock = 10_000
    const mgr = createShadowDraftManager({ ttlMs: 500, maxDrafts: 2, now: () => clock })
    const p1 = makeBaseProject('proj-1')
    const p2 = makeBaseProject('proj-2')

    assert.equal(DEFAULT_SHADOW_DRAFT_MAX, 8)
    assert.equal(DEFAULT_SHADOW_DRAFT_TTL_MS, 2 * 60 * 60_000)

    const d1 = mgr.open({ projectId: 'proj-1', sessionKey: 'sess-a', baseRevision: 1, baseProject: p1 })
    assert.throws(
      () => mgr.update(d1.draftId, { workingProject: p1, expectedBatchCount: 99 }),
      (e) => e.code === 'REVISION_CONFLICT',
    )
    clock += 100
    const d2 = mgr.open({ projectId: 'proj-2', sessionKey: 'sess-a', baseRevision: 1, baseProject: p2 })

    // Accessing d1 refreshes its LRU recency so opening d3 evicts d2 instead of d1
    assert.equal(mgr.get(d1.draftId, { projectId: 'proj-1', sessionKey: 'sess-a' }).draftId, d1.draftId)
    clock += 100
    const d3 = mgr.open({ projectId: 'proj-1', sessionKey: 'sess-a', baseRevision: 1, baseProject: p1 })
    assert.throws(() => mgr.get(d2.draftId, { projectId: 'proj-2', sessionKey: 'sess-a' }), (e) => e.code === 'DRAFT_NOT_FOUND')
    assert.throws(() => mgr.get(d1.draftId, { projectId: 'proj-2', sessionKey: 'sess-a' }), (e) => e.code === 'DRAFT_NOT_FOUND')
    assert.throws(() => mgr.get(d1.draftId, { projectId: 'proj-1', sessionKey: 'sess-b' }), (e) => e.code === 'DRAFT_NOT_FOUND')

    // TTL expiry prunes both remaining drafts after 500ms
    clock += 500
    assert.throws(() => mgr.get(d3.draftId, { projectId: 'proj-1', sessionKey: 'sess-a' }), (e) => e.code === 'DRAFT_NOT_FOUND')
    assert.equal(mgr.stats().size, 0)

    // hydrate() restores valid entries, rejects expired ones, and sanitizeDraftSummary forwards optional expiresAt
    const hydrated = mgr.hydrate({
      draftId: 'draft_hydrated_1',
      projectId: 'proj-1',
      sessionKey: 'sess-a',
      baseRevision: 2,
      baseRevisionEpoch: 0,
      baseProject: p1,
      workingProject: p1,
      stagedBatchCount: 2,
      stagedOperationCount: 4,
      confirmDestructive: true,
      descriptions: ['batch 1'],
      createdAt: clock - 100,
      updatedAt: clock - 50,
    })
    assert.equal(hydrated.draftId, 'draft_hydrated_1')
    assert.equal(hydrated.stagedBatchCount, 2)
    assert.equal(mgr.has('draft_hydrated_1'), true)
    assert.equal(mgr.hydrate({
      draftId: 'draft_expired_1',
      projectId: 'proj-1',
      sessionKey: 'sess-a',
      baseRevision: 2,
      baseProject: p1,
      workingProject: p1,
      createdAt: clock - 2000,
      updatedAt: clock - 1000,
    }), null)
    const withExpiry = sanitizeDraftSummary({
      draftId: 'draft_exp',
      action: 'stage',
      status: 'open',
      baseRevision: 1,
      stagedBatchCount: 1,
      stagedOperationCount: 1,
      expiresAt: 123456789,
      netDiff: { isNoop: false },
    })
    assert.equal(withExpiry.expiresAt, 123456789)
    const withoutExpiry = sanitizeDraftSummary({
      draftId: 'draft_no_exp',
      action: 'stage',
      status: 'open',
      baseRevision: 1,
      stagedBatchCount: 1,
      stagedOperationCount: 1,
      expiresAt: -5,
      netDiff: { isNoop: false },
    })
    assert.equal(Object.hasOwn(withoutExpiry, 'expiresAt'), false)
  })

  it('stages multi-turn headless edits, projects uncommitted draft via clip_get, compacts to +1 revision, skips no-ops, and guards conflicts', async (t) => {
    const h = setupHeadlessHarness(t)
    const base = makeBaseProject('proj-hl-draft')
    h.store.create('proj-hl-draft', base)
    const diskPath = projectJsonPath(h.paths, 'proj-hl-draft')

    // Failed initial stage never leaks an empty draft
    await assert.rejects(
      () => h.execute('clip_edit', {
        projectId: 'proj-hl-draft',
        description: 'bad initial stage',
        draft: { action: 'stage' },
        operations: [{ type: 'set_volume', clipId: 'missing-clip', volume: 0.5 }],
      }),
      (e) => e.code === 'not-found' && e.details?.operationIndex === 0,
    )

    // Explicit missing draftId on stage fails closed instead of silently creating a new draft
    await assert.rejects(
      () => h.execute('clip_edit', {
        projectId: 'proj-hl-draft',
        description: 'missing draftId stage',
        draft: { action: 'stage', draftId: 'draft_does_not_exist' },
        operations: [{ type: 'set_marker', timeSec: 1, label: 'Hook' }],
      }),
      (e) => e.code === 'DRAFT_NOT_FOUND',
    )

    // Turn 1: stage speed + marker off-store
    const stage1 = await h.execute('clip_edit', {
      projectId: 'proj-hl-draft',
      baseRevision: 1,
      description: 'Stage 1 speed',
      draft: { action: 'stage' },
      operations: [{ type: 'set_speed', clipId: 'clip-1', speed: 2 }],
    })
    assert.equal(stage1.revision, 1)
    assert.equal(stage1.persisted, false)
    assert.equal(stage1.undoStep, false)
    assert.equal(stage1.draft.action, 'stage')
    assert.equal(stage1.draft.status, 'open')
    assert.equal(stage1.draft.stagedBatchCount, 1)
    assert.equal(stage1.draft.stagedOperationCount, 1)
    assert.equal(stage1.draft.netDiff.isNoop, false)
    assert.equal(stage1.draft.netDiff.durationDeltaSec, -2.5)
    const draftId = stage1.draft.draftId

    // Regular clip_get still sees clean untouched disk revision 1
    const cleanGet = await h.execute('clip_get', { projectId: 'proj-hl-draft', view: 'full' })
    assert.equal(cleanGet.revision, 1)
    assert.equal(cleanGet.clips[0].speed, 1)
    assert.equal(cleanGet.markerCount, 0)

    // Turn 2: stage marker + read draft projection via clip_get({ draftId })
    const stage2 = await h.execute('clip_edit', {
      projectId: 'proj-hl-draft',
      baseRevision: 1,
      description: 'Stage 2 marker',
      draft: { action: 'stage', draftId },
      operations: [{ type: 'set_marker', timeSec: 1.2, label: 'Hook' }],
    })
    const hookMarkerId = stage2.results[0].markerId
    assert.equal(stage2.revision, 1)
    assert.equal(stage2.draft.stagedBatchCount, 2)
    assert.deepEqual(stage2.draft.netDiff.markers.added, [hookMarkerId])

    const draftGet = await h.execute('clip_get', { projectId: 'proj-hl-draft', view: 'full', draftId })
    assert.equal(draftGet.revision, 1)
    assert.equal(draftGet.clips[0].speed, 2)
    assert.equal(draftGet.markerCount, 1)
    assert.equal(draftGet.draft.draftId, draftId)
    assert.equal(draftGet.draft.isNoop, false)

    // Session B cannot read or mutate Session A's draft
    await assert.rejects(
      () => h.execute('clip_get', { projectId: 'proj-hl-draft', draftId }, execSessionB),
      (e) => e.code === 'DRAFT_NOT_FOUND',
    )

    // Inspect reports cumulative netDiff without saving to disk
    const inspected = await h.execute('clip_edit', {
      projectId: 'proj-hl-draft',
      description: 'Inspect multi-turn draft',
      draft: { action: 'inspect', draftId },
    })
    assert.equal(inspected.revision, 1)
    assert.equal(inspected.persisted, false)
    assert.deepEqual(inspected.draft.netDiff.clips.updated, ['clip-1'])
    assert.deepEqual(inspected.draft.netDiff.markers.added, [hookMarkerId])

    // Commit compacts both staged turns + optional trailing op into ONE disk revision bump (1 -> 2)
    const committed = await h.execute('clip_edit', {
      projectId: 'proj-hl-draft',
      baseRevision: 1,
      description: 'Commit multi-turn rough cut',
      draft: { action: 'commit', draftId },
      operations: [{ type: 'set_volume', clipId: 'clip-1', volume: 0.8 }],
    })
    assert.equal(committed.revision, 2)
    assert.equal(committed.mode, 'standalone')
    assert.equal(committed.persisted, true)
    assert.equal(committed.compactedNoop, false)
    assert.equal(committed.compactedIntoSingleUndo, true)
    assert.equal(committed.draft.status, 'committed')
    assert.equal(committed.draft.stagedBatchCount, 3)
    assert.equal(committed.draft.stagedOperationCount, 3)

    const afterCommit = await h.execute('clip_get', { projectId: 'proj-hl-draft', view: 'full' })
    assert.equal(afterCommit.revision, 2)
    assert.equal(afterCommit.clips[0].speed, 2)
    assert.equal(afterCommit.clips[0].volume, 0.8)
    assert.equal(afterCommit.markerCount, 1)
    await assert.rejects(
      () => h.execute('clip_edit', { projectId: 'proj-hl-draft', description: 'after commit', draft: { action: 'inspect', draftId } }),
      (e) => e.code === 'DRAFT_NOT_FOUND',
    )

    // Round-trip net zero edits skip disk save completely (revision stays 2, bytes untouched)
    const diskBytesBeforeNoop = readFileSync(diskPath)
    const noopStage1 = await h.execute('clip_edit', {
      projectId: 'proj-hl-draft',
      baseRevision: 2,
      description: 'Noop stage add marker',
      draft: { action: 'stage' },
      operations: [{ type: 'set_marker', timeSec: 0.5, label: 'Temp' }],
    })
    const tempMarkerId = noopStage1.results[0].markerId
    const noopStage2 = await h.execute('clip_edit', {
      projectId: 'proj-hl-draft',
      baseRevision: 2,
      description: 'Noop stage remove marker',
      draft: { action: 'stage', draftId: noopStage1.draft.draftId },
      operations: [{ type: 'remove_marker', markerId: tempMarkerId }],
    })
    assert.equal(noopStage2.draft.netDiff.isNoop, true)

    const noopCommit = await h.execute('clip_edit', {
      projectId: 'proj-hl-draft',
      baseRevision: 2,
      description: 'Commit round-trip noop',
      draft: { action: 'commit', draftId: noopStage1.draft.draftId },
    })
    assert.equal(noopCommit.revision, 2)
    assert.equal(noopCommit.mode, 'standalone')
    assert.equal(noopCommit.persisted, false)
    assert.equal(noopCommit.compactedNoop, true)
    assert.equal(noopCommit.compactedIntoSingleUndo, false)
    assert.equal(noopCommit.draft.status, 'committed_noop')
    assert.deepEqual(readFileSync(diskPath), diskBytesBeforeNoop)

    // Open draft invalidated on external revision bump -> REVISION_CONFLICT, while discard remains allowed
    const staleOpen = await h.execute('clip_edit', {
      projectId: 'proj-hl-draft',
      baseRevision: 2,
      description: 'Open draft before concurrent edit',
      draft: { action: 'stage' },
      operations: [{ type: 'set_marker', timeSec: 0.2, label: 'Stale' }],
    })
    const staleId = staleOpen.draft.draftId
    const directBump = await h.execute('clip_edit', {
      projectId: 'proj-hl-draft',
      baseRevision: 2,
      description: 'External direct edit',
      operations: [{ type: 'set_volume', clipId: 'clip-1', volume: 0.6 }],
    })
    assert.equal(directBump.revision, 3)

    await assert.rejects(
      () => h.execute('clip_get', { projectId: 'proj-hl-draft', draftId: staleId }),
      (e) => e.code === 'REVISION_CONFLICT',
    )
    await assert.rejects(
      () => h.execute('clip_edit', { projectId: 'proj-hl-draft', baseRevision: 3, description: 'stale commit', draft: { action: 'commit', draftId: staleId } }),
      (e) => e.code === 'REVISION_CONFLICT',
    )
    const discarded = await h.execute('clip_edit', {
      projectId: 'proj-hl-draft',
      baseRevision: 3,
      description: 'Discard stale draft cleanly',
      draft: { action: 'discard', draftId: staleId },
    })
    assert.equal(discarded.draft.status, 'discarded')
    assert.equal(discarded.revision, 3)

    // Multi-turn add-then-remove round-trip on an empty timeline must NOT trigger false CONFIRMATION_REQUIRED
    const emptyProj = createNativeProject('proj-empty-roundtrip', 'Empty Roundtrip')
    emptyProj.mediaLibrary = makeBaseProject('proj-empty-roundtrip').mediaLibrary
    emptyProj.timeline.tracks = [
      { id: 'track-empty-v1', name: 'Video 1', type: 'video', clips: [], transitions: [] },
    ]
    h.store.create('proj-empty-roundtrip', emptyProj)
    const emptyAdd = await h.execute('clip_edit', {
      projectId: 'proj-empty-roundtrip',
      baseRevision: 1,
      description: 'Add clip to empty timeline',
      draft: { action: 'stage' },
      operations: [{ type: 'add_clip', trackId: 'track-empty-v1', mediaId: 'media-1', clipId: 'temp-clip', startSec: 0, durationSec: 3 }],
    })
    await h.execute('clip_edit', {
      projectId: 'proj-empty-roundtrip',
      baseRevision: 1,
      description: 'Remove added clip back to empty timeline',
      draft: { action: 'stage', draftId: emptyAdd.draft.draftId },
      operations: [{ type: 'remove_clip', clipId: 'temp-clip' }],
    })
    const emptyNoopCommit = await h.execute('clip_edit', {
      projectId: 'proj-empty-roundtrip',
      baseRevision: 1,
      description: 'Commit empty roundtrip noop',
      draft: { action: 'commit', draftId: emptyAdd.draft.draftId },
    })
    assert.equal(emptyNoopCommit.compactedNoop, true)
    assert.equal(emptyNoopCommit.revision, 1)
  })

  it('enforces canvas binding auth and live-lease conflict on clip_get({ draftId })', async (t) => {
    const h = setupBrokerHarness(t)
    const canvasBinding = { workspaceId: 'ws_p3d', nodeId: 'node_p3d', projectId: 'proj-canvas-draft' }
    const allowedSessions = new Set(['sess-a'])
    const workflowClip = {
      resolveBinding(value, sessionId) {
        if (value?.projectId === canvasBinding.projectId && allowedSessions.has(sessionId)) {
          return { ...canvasBinding, title: 'Canvas Shadow Draft' }
        }
        throw Object.assign(new Error('forbidden'), { code: 'outside-project-boundary' })
      },
      saveDraft() {},
    }
    const home = mkdtempSync(join(tmpdir(), 'clip-shadow-auth-'))
    const paths = ensureClipDirs(resolveClipPaths({ homeDir: home, env: {} }))
    const store = createProjectStore({ paths })
    const broker = createClipCommandBroker({
      getHubEvents: () => ({ getWindows: () => [] }),
      getWorkflowClip: () => workflowClip,
      pollMs: 5,
    })
    const tools = new Map(createClipTools({ store, broker, getWorkflowClip: () => workflowClip }).map((tool) => [tool.name, tool]))
    t.after(() => {
      broker.dispose()
      rmSync(home, { recursive: true, force: true })
    })

    const proj = makeBaseProject(canvasBinding.projectId)
    store.create(canvasBinding.projectId, proj, { binding: canvasBinding })
    const staged = await tools.get('clip_edit').execute({
      projectId: canvasBinding.projectId,
      baseRevision: 1,
      description: 'Stage canvas draft',
      draft: { action: 'stage' },
      operations: [{ type: 'set_speed', clipId: 'clip-1', speed: 2 }],
    }, execSessionA)
    const canvasDraftId = staged.draft.draftId

    const okGet = await tools.get('clip_get').execute({
      projectId: canvasBinding.projectId,
      draftId: canvasDraftId,
    }, execSessionA)
    assert.equal(okGet.draft.draftId, canvasDraftId)

    // Session without valid identity or revoked workflow binding must be rejected
    await assert.rejects(
      () => tools.get('clip_get').execute({ projectId: canvasBinding.projectId, draftId: canvasDraftId }, {}),
      (e) => e.code === 'SESSION_REQUIRED',
    )
    allowedSessions.delete('sess-a')
    await assert.rejects(
      () => tools.get('clip_get').execute({ projectId: canvasBinding.projectId, draftId: canvasDraftId }, execSessionA),
      (e) => e.code === 'outside-project-boundary',
    )
    allowedSessions.add('sess-a')

    // Active live lease blocks headless draft readback via REVISION_CONFLICT
    let activeLease = false
    const { createHeadlessEditRunner } = await import('../live/headlessEdit.js')
    const runner = createHeadlessEditRunner({
      store,
      hasLiveLease: (id) => activeLease && id === canvasBinding.projectId,
      getWorkflowClip: () => workflowClip,
    })
    const leasedStage = await runner.runHeadlessEdit({
      projectId: canvasBinding.projectId,
      baseRevision: 1,
      description: 'Stage before live lease opens',
      draft: { action: 'stage' },
      operations: [{ type: 'set_speed', clipId: 'clip-1', speed: 1.5 }],
    }, { sessionId: 'sess-a' })
    activeLease = true
    await assert.rejects(
      () => runner.getShadowDraft(canvasBinding.projectId, leasedStage.draft.draftId, { sessionId: 'sess-a' }),
      (e) => e.code === 'REVISION_CONFLICT',
    )
  })

  it('validates live broker receipts for stage, committed_noop, commit, and clip_get draftId', async (t) => {
    const h = setupBrokerHarness(t)
    const proj = makeBaseProject('proj-live-broker')
    h.store.create('proj-live-broker', proj)
    const client = h.connect('win-1')
    const leaseRes = await h.post(client, 'lease', client.editor('proj-live-broker'))
    assert.equal(leaseRes.status, 200)
    const leaseId = leaseRes.body.leaseId

    const sampleDiff = computeProjectNetDiff(proj, { ...proj, settings: { ...proj.settings, frameRate: 60 } })
    const noopDiff = computeProjectNetDiff(proj, proj)

    // 1) stage receipt preserves baseRevision and undoStep=false
    const pendingStage = h.execute('clip_edit', {
      projectId: 'proj-live-broker',
      baseRevision: 1,
      requestId: 'req-live-stage',
      description: 'Stage on live broker',
      draft: { action: 'stage' },
      operations: [{ type: 'set_speed', clipId: 'clip-1', speed: 2 }],
    })
    const stageClaim = (await h.post(client, 'claim', { leaseId, requestId: 'req-live-stage' })).body.command
    await h.post(client, 'receipt', {
      leaseId,
      requestId: 'req-live-stage',
      receiptToken: stageClaim.receiptToken,
      result: {
        projectId: 'proj-live-broker',
        revision: 1,
        description: 'Stage on live broker',
        durationSec: 2.5,
        undoStep: false,
        persisted: false,
        synchronized: false,
        results: [{ type: 'set_speed', clipId: 'clip-1' }],
        draft: sanitizeDraftSummary({
          draftId: 'draft_live_1',
          action: 'stage',
          status: 'open',
          baseRevision: 1,
          stagedBatchCount: 1,
          stagedOperationCount: 1,
          netDiff: sampleDiff,
        }),
      },
    })
    const stagedResult = await pendingStage
    assert.equal(stagedResult.revision, 1)
    assert.equal(stagedResult.undoStep, false)
    assert.equal(stagedResult.persisted, false)
    assert.equal(stagedResult.draft.draftId, 'draft_live_1')

    // 2) live clip_get({ draftId }) validates draft metadata passthrough
    const pendingGet = h.execute('clip_get', {
      projectId: 'proj-live-broker',
      view: 'summary',
      draftId: 'draft_live_1',
      requestId: 'req-live-get-draft',
    })
    const getClaim = (await h.post(client, 'claim', { leaseId, requestId: 'req-live-get-draft' })).body.command
    await h.post(client, 'receipt', {
      leaseId,
      requestId: 'req-live-get-draft',
      receiptToken: getClaim.receiptToken,
      result: {
        projectId: 'proj-live-broker',
        title: 'Shadow Draft Demo',
        view: 'summary',
        revision: 1,
        revisionEpoch: 0,
        durationSec: 2.5,
        fps: 30,
        width: 1920,
        height: 1080,
        aspectRatio: '16:9',
        playheadSec: 0,
        isPlaying: false,
        trackCount: 3,
        clipCount: 1,
        mediaCount: 1,
        missingMediaCount: 0,
        subtitleCount: 0,
        markerCount: 0,
        graphicInstanceCount: 0,
        selectedClips: [],
        draft: {
          draftId: 'draft_live_1',
          baseRevision: 1,
          stagedBatchCount: 1,
          stagedOperationCount: 1,
          isNoop: false,
        },
      },
    })
    const liveDraftGet = await pendingGet
    assert.equal(liveDraftGet.draft.draftId, 'draft_live_1')
    assert.equal(liveDraftGet.draft.stagedBatchCount, 1)

    // 3) live committed_noop receipt keeps revision=1 & undoStep=false
    const pendingNoop = h.execute('clip_edit', {
      projectId: 'proj-live-broker',
      baseRevision: 1,
      requestId: 'req-live-noop-commit',
      description: 'Commit live noop',
      draft: { action: 'commit', draftId: 'draft_live_1' },
    })
    const noopClaim = (await h.post(client, 'claim', { leaseId, requestId: 'req-live-noop-commit' })).body.command
    await h.post(client, 'receipt', {
      leaseId,
      requestId: 'req-live-noop-commit',
      receiptToken: noopClaim.receiptToken,
      result: {
        projectId: 'proj-live-broker',
        revision: 1,
        description: 'Commit live noop',
        durationSec: 5,
        undoStep: false,
        persisted: false,
        synchronized: false,
        compactedNoop: true,
        compactedIntoSingleUndo: false,
        results: [],
        draft: sanitizeDraftSummary({
          draftId: 'draft_live_1',
          action: 'commit',
          status: 'committed_noop',
          baseRevision: 1,
          stagedBatchCount: 1,
          stagedOperationCount: 1,
          netDiff: noopDiff,
        }),
      },
    })
    const noopResult = await pendingNoop
    assert.equal(noopResult.compactedNoop, true)
    assert.equal(noopResult.revision, 1)

    // 4) tampered commit receipt claiming compactedNoop + undoStep=true fails INVALID_RECEIPT
    const pendingBad = h.execute('clip_edit', {
      projectId: 'proj-live-broker',
      baseRevision: 1,
      requestId: 'req-live-bad-commit',
      description: 'Bad commit receipt',
      draft: { action: 'commit', draftId: 'draft_live_2' },
    })
    const badRejection = assert.rejects(pendingBad, (e) => e.code === 'INVALID_RECEIPT')
    const badClaim = (await h.post(client, 'claim', { leaseId, requestId: 'req-live-bad-commit' })).body.command
    const badReceiptRes = await h.post(client, 'receipt', {
      leaseId,
      requestId: 'req-live-bad-commit',
      receiptToken: badClaim.receiptToken,
      result: {
        projectId: 'proj-live-broker',
        revision: 2,
        description: 'Bad commit receipt',
        durationSec: 5,
        undoStep: true,
        persisted: true,
        synchronized: true,
        compactedNoop: true,
        compactedIntoSingleUndo: false,
        results: [],
        draft: {
          draftId: 'draft_live_2',
          action: 'commit',
          status: 'committed_noop',
          baseRevision: 1,
          stagedBatchCount: 1,
          stagedOperationCount: 1,
          netDiff: noopDiff,
        },
      },
    })
    assert.equal(badReceiptRes.status, 400)
    await badRejection
  })
})
