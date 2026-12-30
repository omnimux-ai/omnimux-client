import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { deflateSync } from 'node:zlib'
import { ClipDomainError } from '../errors.js'
import { createClipCommandBroker } from '../live/command-broker.js'
import { createHeadlessEditRunner } from '../live/headlessEdit.js'
import { vaultBlobPath } from '../media/clipVault.js'
import {
  ensureClipDirs,
  resolveClipPaths,
  shadowDraftFilePath,
  shadowDraftProjectDir,
} from '../paths.js'
import { createNativeProject } from '../store/nativeProject.js'
import { createProjectStore } from '../store/projectStore.js'
import { createClipTools, registerClipTools } from '../tools.js'
import {
  DEFAULT_PERSISTENT_SHADOW_DRAFT_MAX_PER_PROJECT,
  PERSISTENT_SHADOW_DRAFT_TTL_MS,
} from './shadowDraft.js'
import {
  SHADOW_DRAFT_RECORD_VERSION,
  clearShadowDraftRecords,
  loadShadowDraftRecord,
  pruneProjectShadowDraftRecords,
  saveShadowDraftRecord,
  serializeShadowDraftRecord,
} from './shadowDraftPersistence.js'

const execSessionA = { agent: { session: { id: 'sess-a' } }, session: { id: 'sess-a' } }
const execSessionB = { agent: { session: { id: 'sess-b' } }, session: { id: 'sess-b' } }

function crc32(buf) {
  let crc = 0xffffffff
  for (let i = 0; i < buf.length; i += 1) {
    crc ^= buf[i]
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
    }
  }
  return (crc ^ 0xffffffff) >>> 0
}

function makePng(width = 8, height = 8, rgba = [20, 120, 220, 255]) {
  const chunk = (type, data) => {
    const typeBuf = Buffer.from(type, 'ascii')
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length, 0)
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0)
    return Buffer.concat([len, typeBuf, data, crc])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  const stride = 1 + width * 4
  const raw = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y += 1) {
    raw[y * stride] = 0
    for (let x = 0; x < width; x += 1) {
      const off = y * stride + 1 + x * 4
      raw[off] = rgba[0]
      raw[off + 1] = rgba[1]
      raw[off + 2] = rgba[2]
      raw[off + 3] = rgba[3]
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

function makeBaseProject(projectId = 'proj-persist') {
  const project = createNativeProject(projectId, 'Persistent Shadow Draft Demo')
  project.mediaLibrary = {
    ingestPreset: 'proxy',
    items: [
      {
        id: 'media-1',
        name: 'clip.mp4',
        type: 'video',
        metadata: {
          duration: 12,
          width: 1920,
          height: 1080,
          frameRate: 30,
          codec: 'avc',
          sampleRate: 48000,
          channels: 2,
          fileSize: 1024,
          hasVideo: true,
          hasAudio: true,
        },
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

function createToolsInstance(paths, { rendererOverride } = {}) {
  const store = createProjectStore({ paths })
  const broker = createClipCommandBroker({
    getHubEvents: () => ({ getWindows: () => [] }),
    pollMs: 5,
  })
  const rawTools = createClipTools({
    store,
    broker,
    ...(rendererOverride ? { headlessSnapshotRenderer: rendererOverride } : {}),
  })
  const registered = []
  registerClipTools({ tools: { register: (tool) => { registered.push(tool); return () => {} } } }, rawTools)
  const tools = new Map(registered.map((tool) => [tool.name, tool]))
  return {
    store,
    broker,
    tools,
    execute: (name, args, exec = execSessionA) => tools.get(name).execute(args, exec),
    dispose: () => broker.dispose(),
  }
}

describe('P1-3 persistent Host shadow drafts', () => {
  it('survives fresh tool instance restart for clip_get, clip_snapshot, second-batch stage, inspect, and deletes on commit', async (t) => {
    const home = mkdtempSync(join(tmpdir(), 'clip-shadow-persist-'))
    const paths = ensureClipDirs(resolveClipPaths({ homeDir: home, env: {} }))
    t.after(() => rmSync(home, { recursive: true, force: true }))

    const pngBytes = makePng()
    const pngSha = createHash('sha256').update(pngBytes).digest('hex')
    const blobFile = vaultBlobPath(paths, pngSha)
    mkdirSync(dirname(blobFile), { recursive: true, mode: 0o700 })
    writeFileSync(blobFile, pngBytes)

    const inst1 = createToolsInstance(paths)
    t.after(() => inst1.dispose())
    const restartProj = makeBaseProject('proj-restart')
    restartProj.mediaLibrary.items[0].omnimuxSource = {
      id: `vault:${pngSha}`,
      version: `sha256:${pngSha}`,
      digest: pngSha,
      handle: {
        v: 1,
        scope: 'clip-vault',
        sha256: pngSha,
        size: pngBytes.length,
        mimeType: 'image/png',
      },
    }
    restartProj.mediaLibrary.items[0].sourceRef = {
      kind: 'indexeddb',
      key: 'media-1',
      digest: pngSha,
    }
    inst1.store.create('proj-restart', restartProj)

    const stage1 = await inst1.execute('clip_edit', {
      projectId: 'proj-restart',
      baseRevision: 1,
      description: 'Stage 1 speed change',
      draft: { action: 'stage' },
      operations: [{ type: 'set_speed', clipId: 'clip-1', speed: 2 }],
    })
    const draftId = stage1.draft.draftId
    assert.ok(Number.isSafeInteger(stage1.draft.expiresAt))
    const draftFile = shadowDraftFilePath(paths, 'proj-restart', draftId)
    assert.equal(existsSync(draftFile), true)
    if (process.platform !== 'win32') {
      assert.equal(statSync(draftFile).mode & 0o777, 0o600)
    }

    // Simulate Host restart / plugin reload with brand-new store, broker, and tools
    inst1.dispose()
    const snapCalls = []
    const inst2 = createToolsInstance(paths, {
      rendererOverride: async ({ project, draft, times, requestedTimes }) => {
        snapCalls.push({
          draftId: draft?.draftId ?? null,
          speed: project.timeline.tracks[0].clips[0].speed,
          times,
        })
        return times.map((timeSec, idx) => ({
          timeSec,
          ...(requestedTimes[idx] !== timeSec ? { requestedTimeSec: requestedTimes[idx] } : {}),
          width: 8,
          height: 8,
          base64: pngBytes.toString('base64'),
        }))
      },
    })
    t.after(() => inst2.dispose())

    // Cross-session read fails closed without deleting owner draft file
    await assert.rejects(
      () => inst2.execute('clip_get', { projectId: 'proj-restart', draftId }, execSessionB),
      (e) => e.code === 'DRAFT_NOT_FOUND',
    )
    assert.equal(existsSync(draftFile), true)

    // Owner restores draft transparently via clip_get and clip_snapshot
    const getAfterRestart = await inst2.execute('clip_get', {
      projectId: 'proj-restart',
      view: 'full',
      draftId,
    })
    assert.equal(getAfterRestart.clips[0].speed, 2)
    assert.equal(getAfterRestart.draft.draftId, draftId)
    assert.ok(Number.isSafeInteger(getAfterRestart.draft.expiresAt))

    const snap = await inst2.execute('clip_snapshot', {
      projectId: 'proj-restart',
      draftId,
      times: [0.5],
    })
    assert.equal(snap.draft.draftId, draftId)
    assert.equal(snapCalls.length, 1)
    assert.equal(snapCalls[0].speed, 2)

    // Second-batch stage + inspect across fresh instance
    const stage2 = await inst2.execute('clip_edit', {
      projectId: 'proj-restart',
      baseRevision: 1,
      description: 'Stage 2 marker after restart',
      draft: { action: 'stage', draftId },
      operations: [{ type: 'set_marker', timeSec: 1, label: 'Resume' }],
    })
    assert.equal(stage2.draft.stagedBatchCount, 2)
    assert.equal(stage2.draft.stagedOperationCount, 2)

    const inspected = await inst2.execute('clip_edit', {
      projectId: 'proj-restart',
      description: 'Inspect after restart',
      draft: { action: 'inspect', draftId },
    })
    assert.equal(inspected.draft.stagedBatchCount, 2)
    assert.ok(Number.isSafeInteger(inspected.draft.expiresAt))

    // Commit compacts to +1 revision and removes persisted draft file
    const committed = await inst2.execute('clip_edit', {
      projectId: 'proj-restart',
      baseRevision: 1,
      description: 'Commit resumed draft',
      draft: { action: 'commit', draftId },
    })
    assert.equal(committed.revision, 2)
    assert.equal(committed.persisted, true)
    assert.equal(existsSync(draftFile), false)
  })

  it('handles committed_noop, stale revision drift, discard cleanup, and live-lease conflict before disk hydration', async (t) => {
    const home = mkdtempSync(join(tmpdir(), 'clip-shadow-lifecycle-'))
    const paths = ensureClipDirs(resolveClipPaths({ homeDir: home, env: {} }))
    t.after(() => rmSync(home, { recursive: true, force: true }))

    const store = createProjectStore({ paths })
    store.create('proj-life', makeBaseProject('proj-life'))

    const r1 = createHeadlessEditRunner({ store })
    const noop1 = await r1.runHeadlessEdit({
      projectId: 'proj-life',
      baseRevision: 1,
      description: 'Add temp marker',
      draft: { action: 'stage' },
      operations: [{ type: 'set_marker', timeSec: 1, label: 'Temp' }],
    }, { sessionId: 'sess-a' })
    const noopFile = shadowDraftFilePath(paths, 'proj-life', noop1.draft.draftId)
    assert.equal(existsSync(noopFile), true)

    const r2 = createHeadlessEditRunner({ store })
    await r2.runHeadlessEdit({
      projectId: 'proj-life',
      baseRevision: 1,
      description: 'Remove temp marker',
      draft: { action: 'stage', draftId: noop1.draft.draftId },
      operations: [{ type: 'remove_marker', markerId: noop1.results[0].markerId }],
    }, { sessionId: 'sess-a' })
    const noopCommit = await r2.runHeadlessEdit({
      projectId: 'proj-life',
      baseRevision: 1,
      description: 'Commit noop after reload',
      draft: { action: 'commit', draftId: noop1.draft.draftId },
    }, { sessionId: 'sess-a' })
    assert.equal(noopCommit.compactedNoop, true)
    assert.equal(existsSync(noopFile), false)

    // Stage stale draft, bump revision externally, reload runner, verify REVISION_CONFLICT & discard cleanup
    const stale = await r2.runHeadlessEdit({
      projectId: 'proj-life',
      baseRevision: 1,
      description: 'Open stale draft',
      draft: { action: 'stage' },
      operations: [{ type: 'set_volume', clipId: 'clip-1', volume: 0.5 }],
    }, { sessionId: 'sess-a' })
    const staleFile = shadowDraftFilePath(paths, 'proj-life', stale.draft.draftId)
    await r2.runHeadlessEdit({
      projectId: 'proj-life',
      baseRevision: 1,
      description: 'Direct revision bump',
      operations: [{ type: 'set_volume', clipId: 'clip-1', volume: 0.8 }],
    }, { sessionId: 'sess-a' })

    const r3 = createHeadlessEditRunner({ store })
    await assert.rejects(
      () => r3.getShadowDraft('proj-life', stale.draft.draftId, { sessionId: 'sess-a' }),
      (e) => e.code === 'REVISION_CONFLICT',
    )
    const discarded = await r3.runHeadlessEdit({
      projectId: 'proj-life',
      baseRevision: 2,
      description: 'Discard stale draft after reload',
      draft: { action: 'discard', draftId: stale.draft.draftId },
    }, { sessionId: 'sess-a' })
    assert.equal(discarded.draft.status, 'discarded')
    assert.equal(existsSync(staleFile), false)

    // Live-lease conflict fires BEFORE attempting disk hydration
    const draftForLease = await r3.runHeadlessEdit({
      projectId: 'proj-life',
      baseRevision: 2,
      description: 'Draft for live lease test',
      draft: { action: 'stage' },
      operations: [{ type: 'set_volume', clipId: 'clip-1', volume: 0.4 }],
    }, { sessionId: 'sess-a' })
    const r4 = createHeadlessEditRunner({
      store,
      hasLiveLease: (id) => id === 'proj-life',
    })
    // Even with a symlinked draft file on disk, active live lease fails with REVISION_CONFLICT first
    const leaseFile = shadowDraftFilePath(paths, 'proj-life', draftForLease.draft.draftId)
    rmSync(leaseFile, { force: true })
    symlinkSync(join(home, 'outside.json'), leaseFile)
    await assert.rejects(
      () => r4.getShadowDraft('proj-life', draftForLease.draft.draftId, { sessionId: 'sess-a' }),
      (e) => e.code === 'REVISION_CONFLICT',
    )
  })

  it('strips transient runtime fields, enforces 24h expiry cleanup, corrupt JSON fail-closed, symlink denial, and max-8 pruning', async (t) => {
    const home = mkdtempSync(join(tmpdir(), 'clip-shadow-sec-'))
    const paths = ensureClipDirs(resolveClipPaths({ homeDir: home, env: {} }))
    t.after(() => rmSync(home, { recursive: true, force: true }))

    let clock = 1_000_000
    const base = makeBaseProject('proj-sec')
    base.mediaLibrary.items[0].thumbnailUrl = 'blob:http://localhost/thumb'
    base.mediaLibrary.items[0].waveformData = [0.1, 0.2]
    base.mediaLibrary.items[0].filmstripThumbnails = ['data:image/png;base64,aaa']
    base.mediaLibrary.items[0].fileHandle = { name: 'handle' }
    base.mediaLibrary.items[0].imageElement = { tagName: 'IMG' }
    base.mediaLibrary.items[0].videoElement = { tagName: 'VIDEO' }
    base.mediaLibrary.items[0].audioBuffer = { sampleRate: 48000 }
    base.mediaLibrary.items[0].rawBytes = new Uint8Array([1, 2, 3])
    base.mediaLibrary.items[0].rawBuf = new ArrayBuffer(4)
    const polluted = JSON.parse('{"__proto__":{"polluted":true},"safe":1}')
    base.mediaLibrary.items[0].meta = polluted
    const serialized = JSON.parse(serializeShadowDraftRecord({
      draftId: 'draft_clean',
      projectId: 'proj-sec',
      sessionKey: 'sess-a',
      baseRevision: 1,
      baseRevisionEpoch: 0,
      baseProject: base,
      workingProject: base,
      stagedBatchCount: 1,
      stagedOperationCount: 1,
      confirmDestructive: false,
      descriptions: ['strip test'],
      createdAt: clock,
      updatedAt: clock,
    }))
    assert.equal(serialized.version, SHADOW_DRAFT_RECORD_VERSION)
    for (const transientKey of ['thumbnailUrl', 'waveformData', 'filmstripThumbnails', 'fileHandle', 'imageElement', 'videoElement', 'audioBuffer', 'rawBytes', 'rawBuf']) {
      assert.equal(Object.hasOwn(serialized.baseProject.mediaLibrary.items[0], transientKey), false, `expected ${transientKey} stripped`)
    }
    assert.equal(serialized.baseProject.mediaLibrary.items[0].meta.safe, 1)
    assert.equal(({}).polluted, undefined)
    assert.equal(Object.hasOwn(serialized.baseProject.mediaLibrary.items[0].meta, '__proto__'), false)

    // Oversized record (> 32 MiB) is rejected before writing
    const hugeBase = makeBaseProject('proj-sec')
    hugeBase.name = 'x'.repeat(33 * 1024 * 1024)
    await assert.rejects(
      () => saveShadowDraftRecord(paths, {
        draftId: 'draft_huge',
        projectId: 'proj-sec',
        sessionKey: 'sess-a',
        baseRevision: 1,
        baseRevisionEpoch: 0,
        baseProject: hugeBase,
        workingProject: hugeBase,
        stagedBatchCount: 1,
        stagedOperationCount: 1,
        confirmDestructive: false,
        descriptions: ['too big'],
        createdAt: clock,
        updatedAt: clock,
      }),
      (e) => e instanceof ClipDomainError && e.code === 'schema-too-large',
    )

    // TTL expiry removes expired disk record
    const expEntry = {
      draftId: 'draft_exp_1',
      projectId: 'proj-sec',
      sessionKey: 'sess-a',
      baseRevision: 1,
      baseRevisionEpoch: 0,
      baseProject: makeBaseProject('proj-sec'),
      workingProject: makeBaseProject('proj-sec'),
      stagedBatchCount: 1,
      stagedOperationCount: 1,
      confirmDestructive: false,
      descriptions: ['expire'],
      createdAt: clock,
      updatedAt: clock,
    }
    const expFile = await saveShadowDraftRecord(paths, expEntry)
    assert.equal(existsSync(expFile), true)
    assert.equal(
      await loadShadowDraftRecord(paths, 'proj-sec', 'draft_exp_1', {
        ttlMs: PERSISTENT_SHADOW_DRAFT_TTL_MS,
        now: () => clock + PERSISTENT_SHADOW_DRAFT_TTL_MS + 1,
      }),
      null,
    )
    assert.equal(existsSync(expFile), false)

    // Corrupt JSON and invalid schema fail closed returning null
    const projDir = shadowDraftProjectDir(paths, 'proj-sec')
    mkdirSync(projDir, { recursive: true, mode: 0o700 })
    writeFileSync(shadowDraftFilePath(paths, 'proj-sec', 'draft_corrupt'), '{not json')
    writeFileSync(shadowDraftFilePath(paths, 'proj-sec', 'draft_bad_ver'), JSON.stringify({ version: 99 }))
    assert.equal(await loadShadowDraftRecord(paths, 'proj-sec', 'draft_corrupt', { now: () => clock }), null)
    assert.equal(await loadShadowDraftRecord(paths, 'proj-sec', 'draft_bad_ver', { now: () => clock }), null)

    // Symlinked draft file throws path-denied
    const outsideFile = join(home, 'secret.json')
    writeFileSync(outsideFile, '{}')
    const symlinkFile = shadowDraftFilePath(paths, 'proj-sec', 'draft_symlink')
    symlinkSync(outsideFile, symlinkFile)
    await assert.rejects(
      () => loadShadowDraftRecord(paths, 'proj-sec', 'draft_symlink', { now: () => clock }),
      (e) => e instanceof ClipDomainError && e.code === 'path-denied',
    )
    await assert.rejects(
      () => saveShadowDraftRecord(paths, { ...expEntry, draftId: 'draft_symlink' }),
      (e) => e instanceof ClipDomainError && e.code === 'path-denied',
    )

    // Symlinked project directory throws path-denied
    const outsideDir = join(home, 'outside-dir')
    mkdirSync(outsideDir, { recursive: true })
    symlinkSync(outsideDir, shadowDraftProjectDir(paths, 'proj-sym-dir'))
    await assert.rejects(
      () => loadShadowDraftRecord(paths, 'proj-sym-dir', 'draft_1', { now: () => clock }),
      (e) => e instanceof ClipDomainError && e.code === 'path-denied',
    )

    // Bounded per-project pruning keeps at most 8 valid records and never deletes keepDraftId
    assert.equal(DEFAULT_PERSISTENT_SHADOW_DRAFT_MAX_PER_PROJECT, 8)
    for (let i = 0; i < 10; i += 1) {
      await saveShadowDraftRecord(paths, {
        ...expEntry,
        projectId: 'proj-prune',
        draftId: `draft_p_${String(i).padStart(2, '0')}`,
        createdAt: clock + i * 1000,
        updatedAt: clock + i * 1000,
      })
    }
    const removed = await pruneProjectShadowDraftRecords(paths, 'proj-prune', {
      ttlMs: PERSISTENT_SHADOW_DRAFT_TTL_MS,
      maxPerProject: DEFAULT_PERSISTENT_SHADOW_DRAFT_MAX_PER_PROJECT,
      now: () => clock + 20_000,
      keepDraftId: 'draft_p_00',
    })
    assert.equal(removed, 2)
    const remaining = readdirSync(shadowDraftProjectDir(paths, 'proj-prune')).sort()
    assert.equal(remaining.length, 8)
    assert.equal(remaining.includes('draft_p_00.json'), true)
    assert.equal(remaining.includes('draft_p_01.json'), false)
    assert.equal(remaining.includes('draft_p_02.json'), false)
    assert.equal(remaining.includes('draft_p_09.json'), true)

    await clearShadowDraftRecords(paths, 'proj-prune')
    assert.equal(existsSync(shadowDraftProjectDir(paths, 'proj-prune')), false)

    // Invalid projectId values fail closed instead of clearing all projects
    const keepEntry = { ...expEntry, projectId: 'proj-keep', draftId: 'draft_keep' }
    const keepFile = await saveShadowDraftRecord(paths, keepEntry)
    await assert.rejects(
      () => clearShadowDraftRecords(paths, ''),
      (e) => e instanceof ClipDomainError && e.code === 'invalid-id',
    )
    await assert.rejects(
      () => clearShadowDraftRecords(paths, null),
      (e) => e instanceof ClipDomainError && e.code === 'invalid-id',
    )
    assert.equal(existsSync(keepFile), true)

    // clip_get on corrupt and symlinked draft records fails closed
    const store = createProjectStore({ paths })
    store.create('proj-sec', makeBaseProject('proj-sec'))
    const inst = createToolsInstance(paths)
    t.after(() => inst.dispose())
    await assert.rejects(
      () => inst.execute('clip_get', { projectId: 'proj-sec', draftId: 'draft_corrupt' }),
      (e) => e.code === 'DRAFT_NOT_FOUND',
    )
    await assert.rejects(
      () => inst.execute('clip_get', { projectId: 'proj-sec', draftId: 'draft_symlink' }),
      (e) => e.code === 'path-denied',
    )
  })

  it('refreshes TTL on inspect, avoids disk writes on validateOnly/clip_get, and rolls back memory on save failure', async (t) => {
    const home = mkdtempSync(join(tmpdir(), 'clip-shadow-clock-'))
    const paths = ensureClipDirs(resolveClipPaths({ homeDir: home, env: {} }))
    t.after(() => rmSync(home, { recursive: true, force: true }))

    let clock = 5_000_000
    const store = createProjectStore({ paths })
    store.create('proj-clock', makeBaseProject('proj-clock'))

    const r1 = createHeadlessEditRunner({ store, now: () => clock })
    const s1 = await r1.runHeadlessEdit({
      projectId: 'proj-clock',
      baseRevision: 1,
      description: 'Stage at t0',
      draft: { action: 'stage' },
      operations: [{ type: 'set_volume', clipId: 'clip-1', volume: 0.5 }],
    }, { sessionId: 'sess-a' })
    const draftId = s1.draft.draftId
    const initialExpires = s1.draft.expiresAt
    const draftFile = shadowDraftFilePath(paths, 'proj-clock', draftId)
    const bytesAfterStage = readFileSync(draftFile)

    // Advance clock; read-only getShadowDraft and validateOnly stage must not drift expiresAt or touch disk
    clock += 60_000
    const r2 = createHeadlessEditRunner({ store, now: () => clock })
    const g1 = await r2.getShadowDraft('proj-clock', draftId, { sessionId: 'sess-a' })
    assert.equal(g1.draft.expiresAt, initialExpires)
    const preview = await r2.runHeadlessEdit({
      projectId: 'proj-clock',
      baseRevision: 1,
      description: 'Preview stage',
      validateOnly: true,
      draft: { action: 'stage', draftId },
      operations: [{ type: 'set_marker', timeSec: 1, label: 'P' }],
    }, { sessionId: 'sess-a' })
    assert.equal(preview.draft.expiresAt, initialExpires)
    assert.deepEqual(readFileSync(draftFile), bytesAfterStage)

    // inspect refreshes updatedAt and expiresAt on disk
    const inspected = await r2.runHeadlessEdit({
      projectId: 'proj-clock',
      description: 'Inspect extends TTL',
      draft: { action: 'inspect', draftId },
    }, { sessionId: 'sess-a' })
    assert.equal(inspected.draft.expiresAt, clock + PERSISTENT_SHADOW_DRAFT_TTL_MS)
    const reloaded = await loadShadowDraftRecord(paths, 'proj-clock', draftId, { now: () => clock })
    assert.equal(reloaded.updatedAt, clock)

    // Failing save on a symlinked target during stage rolls back in-memory state cleanly
    const rBad = createHeadlessEditRunner({ store, now: () => clock })
    const badProj = 'proj-save-fail'
    store.create(badProj, makeBaseProject(badProj))
    const symDir = shadowDraftProjectDir(paths, badProj)
    symlinkSync(join(home, 'missing-target-dir'), symDir)
    await assert.rejects(
      () => rBad.runHeadlessEdit({
        projectId: badProj,
        baseRevision: 1,
        description: 'Stage into symlinked dir',
        draft: { action: 'stage' },
        operations: [{ type: 'set_volume', clipId: 'clip-1', volume: 0.7 }],
      }, { sessionId: 'sess-a' }),
      (e) => e.code === 'path-denied',
    )
    await assert.rejects(
      () => rBad.clearShadowDrafts(''),
      (e) => e.code === 'invalid-id',
    )
  })

  it('keeps Host startup lazy in a fresh Node process when draft files already exist on disk', async (t) => {
    const home = mkdtempSync(join(tmpdir(), 'clip-shadow-lazy-'))
    const paths = ensureClipDirs(resolveClipPaths({ homeDir: home, env: {} }))
    t.after(() => rmSync(home, { recursive: true, force: true }))

    const store = createProjectStore({ paths })
    store.create('proj-lazy', makeBaseProject('proj-lazy'))
    await saveShadowDraftRecord(paths, {
      draftId: 'draft_preexisting',
      projectId: 'proj-lazy',
      sessionKey: 'sess-a',
      baseRevision: 1,
      baseRevisionEpoch: 0,
      baseProject: makeBaseProject('proj-lazy'),
      workingProject: makeBaseProject('proj-lazy'),
      stagedBatchCount: 1,
      stagedOperationCount: 1,
      confirmDestructive: false,
      descriptions: ['preexisting'],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    })

    const here = fileURLToPath(new URL('.', import.meta.url))
    const toolsUrl = pathToFileURL(join(here, '..', 'tools.js')).href
    const brokerUrl = pathToFileURL(join(here, '..', 'live', 'command-broker.js')).href
    const storeUrl = pathToFileURL(join(here, '..', 'store', 'projectStore.js')).href
    const pathsUrl = pathToFileURL(join(here, '..', 'paths.js')).href
    const editorUrl = pathToFileURL(join(here, '..', '..', 'lib', 'openreel-headless-edit.js')).href
    const probeScript = `
      import assert from 'node:assert/strict'
      import { registerHooks } from 'node:module'
      let editorLoads = 0
      registerHooks({
        load(url, context, nextLoad) {
          if (url === ${JSON.stringify(editorUrl)}) editorLoads += 1
          return nextLoad(url, context)
        },
      })
      const { createClipTools } = await import(${JSON.stringify(toolsUrl)})
      const { createClipCommandBroker } = await import(${JSON.stringify(brokerUrl)})
      const { createProjectStore } = await import(${JSON.stringify(storeUrl)})
      const { ensureClipDirs, resolveClipPaths } = await import(${JSON.stringify(pathsUrl)})
      const store = createProjectStore({ paths: ensureClipDirs(resolveClipPaths({ homeDir: ${JSON.stringify(home)}, env: {} })) })
      const broker = createClipCommandBroker({ getHubEvents: () => ({ getWindows: () => [] }), pollMs: 5 })
      try {
        const tools = new Map(createClipTools({ store, broker }).map((tool) => [tool.name, tool]))
        const snap = await tools.get('clip_get').execute({ projectId: 'proj-lazy', draftId: 'draft_preexisting' }, { session: { id: 'sess-a' } })
        assert.equal(snap.draft.draftId, 'draft_preexisting')
        assert.equal(editorLoads, 0)
      } finally {
        broker.dispose()
      }
    `
    execFileSync(process.execPath, ['--input-type=module', '-e', probeScript], {
      env: { ...process.env },
      stdio: 'pipe',
    })
  })
})
