import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { crc32, deflateSync } from 'node:zlib'
import { ClipDomainError } from '../errors.js'
import { createExportJobs } from '../export-jobs.js'
import { createClipVaultMediaProvider } from '../media/clipVault.js'
import { createMediaTransferRegistry } from '../media/mediaTransfer.js'
import { ensureClipDirs, projectJsonPath, resolveClipPaths } from '../paths.js'
import { createNativeProject } from '../store/nativeProject.js'
import { createProjectStore } from '../store/projectStore.js'
import { createClipTools, registerClipTools } from '../tools.js'
import { createClipCommandBroker } from './command-broker.js'
import { createHeadlessEditRunner } from './headlessEdit.js'
import { SpeedEngine, syncSpeedEngineForProject } from '../../lib/openreel-headless-edit.js'

const binding = { workspaceId: 'ws_canvas_hl', nodeId: 'comp_hl', projectId: 'clip_node_canvas_hl' }
const execSessionA = { agent: { session: { id: 'chat-a' } }, session: { id: 'chat-a' } }

function makeSamplePng(width = 16, height = 16) {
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
  rows[1] = 255
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

function makeSampleWav(durationSec = 2, sampleRate = 8000) {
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
  return buf
}

function setupHarness(t, { exportJobs } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'omnimux-clip-headless-'))
  const workspaceDir = join(home, 'workspace')
  mkdirSync(workspaceDir, { recursive: true })
  const paths = ensureClipDirs(resolveClipPaths({ homeDir: home, env: {} }))
  const store = createProjectStore({ paths })
  const mediaTransfers = createMediaTransferRegistry()
  const vaultProvider = createClipVaultMediaProvider({ paths })
  const windows = []
  const savedDrafts = []
  const workflowClip = {
    resolveBinding(value, sessionId) {
      if (
        value?.workspaceId === binding.workspaceId
        && value?.nodeId === binding.nodeId
        && value?.projectId === binding.projectId
        && sessionId === 'chat-a'
      ) {
        return { ...binding, title: 'Headless Canvas Comp' }
      }
      throw Object.assign(new Error('forbidden'), { code: 'outside-project-boundary' })
    },
    saveDraft(value) {
      savedDrafts.push(value)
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
  const getHubEvents = () => ({
    getWindows: (sessionId) => windows.filter(({ info }) => info.getViewport()?.sessionId === sessionId).map(({ info }) => info),
  })
  const broker = createClipCommandBroker({ getHubEvents, getWorkflowClip: () => workflowClip, pollMs: 5 })
  const resolvedExportJobs = exportJobs ?? createExportJobs({ paths, getWorkflowClip: () => workflowClip })
  const rawTools = createClipTools({
    store,
    broker,
    exportJobs: resolvedExportJobs,
    getWorkflowClip: () => workflowClip,
    getMediaResolver: () => mediaResolver,
    mediaTransfers,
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
    let current
    let alive = true
    const events = []
    const info = {
      windowInstanceId: id,
      isAlive: () => alive,
      getViewport: () => (alive ? current : null),
      send(type, payload) {
        events.push({ type, payload })
        return alive
      },
    }
    const client = {
      id,
      info,
      events,
      editor(projectId, canvasBinding, overrides = {}) {
        const mode = canvasBinding ? 'canvas' : 'standalone'
        const editor = {
          mode,
          projectId,
          editorInstanceId: `editor-${id}`,
          tabInstanceId: `tab:${id}`,
          title: projectId,
          revision: 1,
          ...canvasBinding,
          ...overrides,
        }
        current = {
          ok: true,
          sessionId,
          surface: {
            tabId: canvasBinding ? 'omnimux-workflow:canvas' : 'omnimux-clip:studio',
            instanceId: editor.tabInstanceId,
            panelOpen: true,
          },
          view: { extra: { ...(canvasBinding ? { workspaceId: canvasBinding.workspaceId } : {}), clip: editor } },
        }
        return editor
      },
      hide() {
        current = { ok: true, sessionId, surface: { tabId: 'other', instanceId: `tab:other-${id}`, panelOpen: true }, view: null }
      },
      retainCanvas(value) {
        current = { ...current, viewportDetails: { clip: { retainedCanvas: value } } }
      },
      disconnect() {
        alive = false
      },
    }
    client.hide()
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
    savedDrafts,
    connectWindow,
    execute: (name, args, exec = execSessionA) => tools.get(name).execute(args, exec),
    execWithCwd: { session: { id: 'chat-a', header: { cwd: workspaceDir } } },
  }
}

describe('omnimux-clip headless assembly & autoOpen (#559)', () => {
  it('assembles a complete saved project headlessly using OpenReel core without any open window', async (t) => {
    const h = setupHarness(t)
    writeFileSync(join(h.workspaceDir, 'hero.png'), makeSamplePng(16, 16))
    writeFileSync(join(h.workspaceDir, 'voiceover.wav'), makeSampleWav(2, 8000))

    const created = await h.execute('clip_create', { name: 'Headless UGC', resolution: 'portrait', fps: 30 })
    assert.equal(created.revision, 1)

    const editRes = await h.execute('clip_edit', {
      projectId: created.projectId,
      baseRevision: 1,
      baseRevisionEpoch: 0,
      requestId: 'hl-assemble-1',
      description: 'Assemble visuals, voiceover, subtitles, marker, and title text headlessly',
      operations: [
        { type: 'import_media', path: 'hero.png', durationSec: 2, startSec: 0 },
        { type: 'import_media', path: 'voiceover.wav', startSec: 0 },
        {
          type: 'import_subtitles',
          cues: [{
            id: 'sub-1',
            text: 'Meet your new daily favorite.',
            startSec: 0,
            endSec: 1.8,
            words: [
              { text: 'Meet', startSec: 0, endSec: 0.4 },
              { text: 'your', startSec: 0.4, endSec: 0.8 },
              { text: 'daily', startSec: 0.8, endSec: 1.3 },
              { text: 'favorite.', startSec: 1.3, endSec: 1.8 },
            ],
          }],
        },
        { type: 'set_marker', timeSec: 0, label: 'Hook', kind: 'chapter' },
        { type: 'add_text', kind: 'title', content: 'Daily Favorite', startSec: 0.1, durationSec: 1.5 },
      ],
    }, h.execWithCwd)

    assert.equal(editRes.executionMode, 'headless')
    assert.equal(editRes.mode, 'standalone')
    assert.equal(editRes.persisted, true)
    assert.equal(editRes.synchronized, true)
    assert.equal(editRes.undoStep, false)
    assert.equal(editRes.revision, 2)
    assert.equal(editRes.revisionEpoch, 0)
    assert.equal(editRes.durationSec, 2)
    assert.equal(editRes.results[0].scope, 'clip-vault')
    assert.equal(editRes.results[1].scope, 'clip-vault')
    assert.equal(editRes.results[2].subtitleCount, 1)

    // Idempotent replay with same requestId
    const replay = await h.execute('clip_edit', {
      projectId: created.projectId,
      baseRevision: 1,
      baseRevisionEpoch: 0,
      requestId: 'hl-assemble-1',
      description: 'Assemble visuals, voiceover, subtitles, marker, and title text headlessly',
      operations: [
        { type: 'import_media', path: 'hero.png', durationSec: 2, startSec: 0 },
        { type: 'import_media', path: 'voiceover.wav', startSec: 0 },
        {
          type: 'import_subtitles',
          cues: [{
            id: 'sub-1',
            text: 'Meet your new daily favorite.',
            startSec: 0,
            endSec: 1.8,
            words: [
              { text: 'Meet', startSec: 0, endSec: 0.4 },
              { text: 'your', startSec: 0.4, endSec: 0.8 },
              { text: 'daily', startSec: 0.8, endSec: 1.3 },
              { text: 'favorite.', startSec: 1.3, endSec: 1.8 },
            ],
          }],
        },
        { type: 'set_marker', timeSec: 0, label: 'Hook', kind: 'chapter' },
        { type: 'add_text', kind: 'title', content: 'Daily Favorite', startSec: 0.1, durationSec: 1.5 },
      ],
    }, h.execWithCwd)
    assert.deepEqual(replay, editRes)

    // Different args with same requestId -> REQUEST_ID_CONFLICT
    await assert.rejects(
      () => h.execute('clip_edit', {
        projectId: created.projectId,
        requestId: 'hl-assemble-1',
        description: 'Changed description',
        operations: [{ type: 'set_marker', timeSec: 1, label: 'Other' }],
      }, h.execWithCwd),
      (err) => err instanceof ClipDomainError && err.code === 'REQUEST_ID_CONFLICT',
    )

    // Saved projection & diagnostics confirm valid, gap-free timeline with resolved vault media
    const full = await h.execute('clip_get', { projectId: created.projectId, view: 'full' })
    assert.equal(full.revision, 2)
    assert.equal(full.subtitleCount, 1)
    assert.equal(full.markerCount, 1)
    assert.equal(full.missingMediaCount, 0)
    const diag = await h.execute('clip_diagnostics', { projectId: created.projectId })
    assert.equal(diag.ok, true, JSON.stringify(diag.issues))

    // Graphic template add + update + remove also works headlessly via OpenReel core
    const templates = await h.execute('clip_templates', { kind: 'graphic' })
    const templateId = templates.graphicTemplates[0].id
    const addedGraphic = await h.execute('clip_edit', {
      projectId: created.projectId,
      baseRevision: 2,
      description: 'Add and parameterize graphic template headlessly',
      operations: [{ type: 'add_graphic_instance', templateId, startSec: 0.1, durationSec: 1.5 }],
    })
    assert.equal(addedGraphic.revision, 3)
    const graphicFull = await h.execute('clip_get', { projectId: created.projectId, view: 'full' })
    assert.equal(graphicFull.graphicInstanceCount, 1)

    // Stale baseRevision and non-zero baseRevisionEpoch both fail CAS cleanly
    await assert.rejects(
      () => h.execute('clip_edit', {
        projectId: created.projectId,
        baseRevision: 1,
        description: 'Stale write',
        operations: [{ type: 'set_marker', timeSec: 1, label: 'Late' }],
      }),
      (err) => err instanceof ClipDomainError && err.code === 'REVISION_CONFLICT',
    )
    await assert.rejects(
      () => h.execute('clip_edit', {
        projectId: created.projectId,
        baseRevision: 3,
        baseRevisionEpoch: 1,
        description: 'Wrong epoch',
        operations: [{ type: 'set_marker', timeSec: 1, label: 'Epoch' }],
      }),
      (err) => err instanceof ClipDomainError && err.code === 'REVISION_CONFLICT',
    )
  })

  it('enforces validateOnly dry-run, confirmDestructive, relink_media clamp, and beat requirements headlessly', async (t) => {
    const h = setupHarness(t)
    writeFileSync(join(h.workspaceDir, 'voice-2s.wav'), makeSampleWav(2, 8000))
    writeFileSync(join(h.workspaceDir, 'voice-1s.wav'), makeSampleWav(1, 8000))
    const { projectId } = await h.execute('clip_create', { name: 'Headless Edit Ops' })

    const imported = await h.execute('clip_edit', {
      projectId,
      baseRevision: 1,
      description: 'Import 2s audio track',
      operations: [{ type: 'import_media', path: 'voice-2s.wav', startSec: 0 }],
    }, h.execWithCwd)
    const { mediaId, clipId } = imported.results[0]
    const savedBeforeDryRun = readFileSync(projectJsonPath(h.paths, projectId), 'utf8')

    // validateOnly must leave saved JSON untouched
    const dry = await h.execute('clip_edit', {
      projectId,
      baseRevision: 2,
      validateOnly: true,
      description: 'Dry run split',
      operations: [{ type: 'split_clip', clipId, atSec: 1 }],
    })
    assert.equal(dry.validateOnly, true)
    assert.equal(dry.persisted, false)
    assert.equal(dry.revision, 2)
    assert.equal(readFileSync(projectJsonPath(h.paths, projectId), 'utf8'), savedBeforeDryRun)

    // sync_clips_to_beats without explicit beats[] fails closed with EDITOR_NOT_VISIBLE headlessly
    await assert.rejects(
      () => h.execute('clip_edit', {
        projectId,
        baseRevision: 2,
        description: 'Implicit audio beat sync',
        operations: [{ type: 'sync_clips_to_beats', clipIds: [clipId] }],
      }),
      (err) => err instanceof ClipDomainError && err.code === 'EDITOR_NOT_VISIBLE',
    )

    // Explicit beats[] works headlessly
    const beatSynced = await h.execute('clip_edit', {
      projectId,
      baseRevision: 2,
      description: 'Sync with explicit beats',
      operations: [{ type: 'sync_clips_to_beats', clipIds: [clipId], beats: [0, 0.5, 1, 1.5], syncMode: 'preserve-duration' }],
    })
    assert.equal(beatSynced.revision, 3)

    // relink_media blocks mismatched digest unless allowVersionUpdate=true, then clamps duration
    await assert.rejects(
      () => h.execute('clip_edit', {
        projectId,
        baseRevision: 3,
        description: 'Relink without confirmation',
        operations: [{ type: 'relink_media', mediaId, source: { path: 'voice-1s.wav' } }],
      }, h.execWithCwd),
      (err) => err instanceof ClipDomainError && err.code === 'media-version-mismatch',
    )
    const relinked = await h.execute('clip_edit', {
      projectId,
      baseRevision: 3,
      description: 'Relink shortened voiceover',
      operations: [{ type: 'relink_media', mediaId, source: { path: 'voice-1s.wav' }, allowVersionUpdate: true }],
    }, h.execWithCwd)
    assert.equal(relinked.revision, 4)
    assert.equal(relinked.results[0].versionUpdated, true)
    assert.equal(relinked.results[0].clampedClipCount, 1)
    assert.equal(relinked.durationSec, 1)

    // Destructive track removal requires confirmDestructive=true
    const audioTrack = (await h.execute('clip_get', { projectId, view: 'tracks' })).tracks.find((tr) => tr.type === 'audio')
    await assert.rejects(
      () => h.execute('clip_edit', {
        projectId,
        baseRevision: 4,
        description: 'Remove populated track without confirmation',
        operations: [{ type: 'remove_track', trackId: audioTrack.id }],
      }),
      (err) => err instanceof ClipDomainError && err.code === 'CONFIRMATION_REQUIRED',
    )
    const cleared = await h.execute('clip_edit', {
      projectId,
      baseRevision: 4,
      confirmDestructive: true,
      description: 'Confirmed remove track',
      operations: [{ type: 'remove_track', trackId: audioTrack.id }],
    })
    assert.equal(cleared.revision, 5)
    assert.equal(cleared.durationSec, 0)
  })

  it('never runs headlessly when an active live lease or retained canvas exists for the project', async (t) => {
    const h = setupHarness(t)
    h.store.create('live-proj', createNativeProject('live-proj', 'Live Proj'))
    const diskBefore = readFileSync(projectJsonPath(h.paths, 'live-proj'), 'utf8')

    // Case 1: Active lease in another session blocks headless write completely
    const winA = h.connectWindow('win-a', 'chat-a')
    const leaseRes = h.broker.lease(winA.info, winA.editor('live-proj'))
    assert.ok(leaseRes.leaseId)
    assert.equal(h.broker.hasLiveLease('live-proj', { sessionId: 'chat-a' }), true)
    assert.equal(h.broker.hasLiveLease('live-proj', { sessionId: 'chat-b' }), true)

    await assert.rejects(
      () => h.execute('clip_edit', {
        projectId: 'live-proj',
        description: 'Cross-session edit must not bypass live lease',
        operations: [{ type: 'add_track', trackType: 'video' }],
      }, { session: { id: 'chat-b' } }),
      (err) => err instanceof ClipDomainError && err.code === 'EDITOR_LEASE_ACTIVE' && err.details?.heldByOtherSession === true,
    )
    assert.equal(readFileSync(projectJsonPath(h.paths, 'live-proj'), 'utf8'), diskBefore)

    // Case 2: Same-session clip_edit dispatches to live broker (not headless)
    const pendingLive = h.execute('clip_edit', {
      projectId: 'live-proj',
      baseRevision: 1,
      requestId: 'live-routed-edit',
      description: 'Route to active live window',
      operations: [{ type: 'add_track', trackType: 'video' }],
    })
    assert.equal(winA.events.length, 1)
    assert.equal(winA.events[0].type, 'omnimux:clip:command')
    const claimed = await h.broker.claim(winA.info, { leaseId: leaseRes.leaseId, requestId: 'live-routed-edit' })
    await h.broker.receipt(winA.info, {
      leaseId: leaseRes.leaseId,
      requestId: 'live-routed-edit',
      receiptToken: claimed.command.receiptToken,
      result: {
        projectId: 'live-proj',
        revision: 2,
        undoStep: true,
        persisted: true,
        synchronized: true,
        results: [{ type: 'add_track', trackId: 'tr-live-1' }],
      },
    })
    const liveResult = await pendingLive
    assert.equal(liveResult.undoStep, true)
    assert.equal(liveResult.executionMode, undefined)

    // Case 3: Retained canvas binding on alive window blocks headless mutation even if lease was released
    h.broker.release(winA.info, { leaseId: leaseRes.leaseId })
    h.store.create(binding.projectId, createNativeProject(binding.projectId, 'Canvas Saved'), { binding })
    h.broker.lease(winA.info, winA.editor('other-proj'))
    winA.retainCanvas(binding)
    const canvasDiskBefore = readFileSync(projectJsonPath(h.paths, binding.projectId), 'utf8')
    await assert.rejects(
      () => h.execute('clip_edit', {
        projectId: binding.projectId,
        baseRevision: 1,
        description: 'Retained canvas must not edit headlessly',
        operations: [{ type: 'add_track', trackType: 'video' }],
      }),
      (err) => err instanceof ClipDomainError && err.code === 'AMBIGUOUS_TARGET',
    )
    assert.equal(readFileSync(projectJsonPath(h.paths, binding.projectId), 'utf8'), canvasDiskBefore)

    // Clearing retained canvas enables headless canvas edit + draft notification with binding & revision
    winA.retainCanvas(null)
    const canvasHeadless = await h.execute('clip_edit', {
      projectId: binding.projectId,
      baseRevision: 1,
      description: 'Headless canvas edit after releasing retained view',
      operations: [{ type: 'add_track', trackType: 'video', name: 'Headless Canvas Track' }],
    })
    assert.equal(canvasHeadless.executionMode, 'headless')
    assert.equal(canvasHeadless.mode, 'canvas')
    assert.equal(canvasHeadless.revision, 2)
    assert.deepEqual(h.savedDrafts.at(-1), { ...binding, revision: 2 })

    // Case 4: Acquiring a live lease while a headless edit is in flight aborts persistence cleanly
    const lateWin = h.connectWindow('win-late', 'chat-a')
    const pngBytes = makeSamplePng(16, 16)
    const pngSha = createHash('sha256').update(pngBytes).digest('hex')
    const raceProject = await h.execute('clip_create', { name: 'Race Check' })
    const raceDiskBefore = readFileSync(projectJsonPath(h.paths, raceProject.projectId), 'utf8')
    let leaseAttachedDuringEdit = false
    const blockingTools = createClipTools({
      store: h.store,
      broker: h.broker,
      getMediaResolver: () => ({
        async stat(handle) {
          if (!leaseAttachedDuringEdit) {
            leaseAttachedDuringEdit = true
            h.broker.lease(lateWin.info, lateWin.editor(raceProject.projectId))
          }
          return {
            status: 'ok',
            canonicalHandle: handle,
            currentSha256: pngSha,
            mimeType: 'image/png',
            size: pngBytes.length,
            displayName: 'toctou.png',
          }
        },
        async open() {
          return {
            size: pngBytes.length,
            async *openRange() {
              yield pngBytes
            },
          }
        },
      }),
      mediaTransfers: createMediaTransferRegistry(),
    })
    const blockingEdit = blockingTools.find((tool) => tool.name === 'clip_edit')
    await assert.rejects(
      () => blockingEdit.execute({
        projectId: raceProject.projectId,
        baseRevision: 1,
        description: 'Race against live editor attach',
        operations: [{ type: 'import_media', libraryAssetId: 'ast_toctou', fileId: 'fil_toctou', durationSec: 1 }],
      }, h.execWithCwd),
      (err) => err instanceof ClipDomainError && err.code === 'REVISION_CONFLICT',
    )
    assert.equal(leaseAttachedDuringEdit, true)
    assert.equal(readFileSync(projectJsonPath(h.paths, raceProject.projectId), 'utf8'), raceDiskBefore)
  })

  it('supports opt-in autoOpen on clip_snapshot and clip_export while keeping fail-closed defaults', async (t) => {
    const begins = []
    const exportJobs = {
      begin(options) {
        begins.push(options)
        return { exportJobId: 1, uploadToken: 'tok_auto_open' }
      },
      get: () => ({
        status: 'file-saved',
        fileSaved: true,
        canvasCommitted: false,
        output: { durationMs: 1500, width: 1280, height: 720, videoPath: '/verified/out.mp4' },
      }),
    }
    const h = setupHarness(t, { exportJobs })
    h.store.create('snap-proj', createNativeProject('snap-proj', 'Snap Proj'))

    // No window connected: autoOpen=true reports EDITOR_OFFLINE
    await assert.rejects(
      () => h.execute('clip_snapshot', { projectId: 'snap-proj', times: [0], autoOpen: true }),
      (err) => err instanceof ClipDomainError && err.code === 'EDITOR_OFFLINE',
    )

    const win = h.connectWindow('win-auto')

    // Validation & confirmation guards must fail BEFORE triggering open
    await assert.rejects(
      () => h.execute('clip_export', { projectId: 'snap-proj', confirm: false, autoOpen: true }),
      (err) => err instanceof ClipDomainError && err.code === 'CONFIRMATION_REQUIRED',
    )
    await assert.rejects(
      () => h.execute('clip_snapshot', { projectId: 'snap-proj', times: [0], fromSec: 0, toSec: 1, autoOpen: true }),
      (err) => err instanceof ClipDomainError && err.code === 'invalid-json',
    )
    await assert.rejects(
      () => h.execute('clip_snapshot', { times: [0], autoOpen: true }),
      (err) => err instanceof ClipDomainError && err.code === 'invalid-json' && err.message.includes('autoOpen requires projectId'),
    )
    assert.deepEqual(win.events, [])
    assert.equal(begins.length, 0)

    // Default autoOpen=false still fails closed when editor is hidden on another tab
    // and no projectId is supplied for clip_snapshot (or on clip_export).
    await assert.rejects(
      () => h.execute('clip_snapshot', { times: [0] }),
      (err) => err instanceof ClipDomainError && err.code === 'EDITOR_NOT_VISIBLE',
    )
    await assert.rejects(
      () => h.execute('clip_export', { projectId: 'snap-proj', confirm: true }),
      (err) => err instanceof ClipDomainError && err.code === 'EDITOR_NOT_VISIBLE',
    )
    assert.deepEqual(win.events, [])

    // autoOpen=true opens the target project cleanly and delivers snapshot frames
    const snapPromise = h.execute('clip_snapshot', {
      projectId: 'snap-proj',
      times: [0],
      autoOpen: true,
      requestId: 'snap-auto-req',
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(win.events[0].type, 'omnimux:clip:open')
    assert.equal(win.events[0].payload.requestId, 'snap-auto-req:open')
    const { leaseId } = h.broker.lease(win.info, win.editor('snap-proj', undefined, { revision: 1, revisionEpoch: 0 }))
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(win.events[1].type, 'omnimux:clip:command')
    const claimedSnap = await h.broker.claim(win.info, { leaseId, requestId: 'snap-auto-req' })
    const pngBytes = makeSamplePng(8, 8)
    await h.broker.receipt(win.info, {
      leaseId,
      requestId: 'snap-auto-req',
      receiptToken: claimedSnap.command.receiptToken,
      result: { revision: 1, frames: [{ timeSec: 0, base64: pngBytes.toString('base64') }] },
    })
    const snapResult = await snapPromise
    assert.equal(snapResult.frames.length, 1)
    assert.deepEqual(readFileSync(snapResult.frames[0].path), pngBytes)

    // Hide editor again, then autoOpen=true on clip_export opens & completes export
    h.broker.release(win.info, { leaseId })
    win.hide()
    const exportPromise = h.execute('clip_export', {
      projectId: 'snap-proj',
      confirm: true,
      autoOpen: true,
      resolution: '720p',
      requestId: 'exp-auto-req',
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(win.events.at(-1).type, 'omnimux:clip:open')
    const reLease = h.broker.lease(win.info, win.editor('snap-proj', undefined, { revision: 1, revisionEpoch: 0 }))
    await new Promise((resolve) => setTimeout(resolve, 20))
    await h.broker.claim(win.info, { leaseId: reLease.leaseId, requestId: 'exp-auto-req' })
    const expResult = await exportPromise
    assert.equal(expResult.fileSaved, true)
    assert.equal(expResult.output.videoPath, '/verified/out.mp4')
  })

  it('deduplicates concurrent in-flight requestIds, honors REQUEST_EXPIRED, and blocks cross-session retainedCanvas', async (t) => {
    const h = setupHarness(t)
    let clockMs = 1_000_000
    const pngBytes = makeSamplePng(16, 16)
    const pngSha = createHash('sha256').update(pngBytes).digest('hex')
    const { projectId: inflightProjId } = await h.execute('clip_create', { name: 'Inflight Idempotency' })

    let releaseStat
    const statEntered = new Promise((resolve) => {
      releaseStat = resolve
    })
    let finishStat
    const statWait = new Promise((resolve) => {
      finishStat = resolve
    })
    let statCalls = 0
    const runner = createHeadlessEditRunner({
      store: h.store,
      hasLiveLease: (id, sid) => h.broker.hasLiveLease(id, { sessionId: sid }),
      getMediaResolver: () => ({
        async stat(handle) {
          statCalls += 1
          releaseStat()
          await statWait
          return {
            status: 'ok',
            canonicalHandle: handle,
            currentSha256: pngSha,
            mimeType: 'image/png',
            size: pngBytes.length,
            displayName: 'concurrent.png',
          }
        },
        async open() {
          return {
            size: pngBytes.length,
            async *openRange() {
              yield pngBytes
            },
          }
        },
      }),
      mediaTransfers: createMediaTransferRegistry(),
      now: () => clockMs,
    })

    const request = {
      projectId: inflightProjId,
      baseRevision: 1,
      requestId: 'concurrent-req-1',
      description: 'Import concurrent media once',
      operations: [{ type: 'import_media', libraryAssetId: 'ast_conc', fileId: 'fil_conc', durationSec: 2 }],
    }
    const call1 = runner.runHeadlessEdit(request, { sessionId: 'chat-a', cwd: h.workspaceDir })
    await statEntered
    const call2 = runner.runHeadlessEdit(request, { sessionId: 'chat-a', cwd: h.workspaceDir })
    finishStat()

    const [res1, res2] = await Promise.all([call1, call2])
    assert.equal(statCalls, 1)
    assert.deepEqual(res2, res1)
    assert.equal(res1.revision, 2)

    // Advancing clock past ledger TTL produces REQUEST_EXPIRED cleanly
    clockMs += 11 * 60_000
    await assert.rejects(
      () => runner.runHeadlessEdit(request, { sessionId: 'chat-a', cwd: h.workspaceDir }),
      (err) => err instanceof ClipDomainError && err.code === 'REQUEST_EXPIRED',
    )

    // Cross-session retainedCanvas exclusivity: Session A holds retainedCanvas -> Session B blocked
    const canvasProj = binding.projectId
    h.store.create(canvasProj, createNativeProject(canvasProj, 'Cross Session Canvas'), { binding })
    const winA = h.connectWindow('win-cross-a', 'chat-a')
    const leaseA = h.broker.lease(winA.info, winA.editor('other-proj'))
    winA.retainCanvas(binding)
    assert.equal(h.broker.hasLiveLease(canvasProj, { sessionId: 'chat-b' }), true)
    assert.equal(h.broker.hasLiveLease(canvasProj, { sessionId: undefined }), true)
    await assert.rejects(
      () => h.execute('clip_edit', {
        projectId: canvasProj,
        baseRevision: 1,
        description: 'Cross-session bypass attempt',
        operations: [{ type: 'add_track', trackType: 'video' }],
      }, { session: { id: 'chat-b' } }),
      (err) => err instanceof ClipDomainError && err.code === 'EDITOR_OFFLINE',
    )
    h.broker.release(winA.info, { leaseId: leaseA.leaseId })
  })

  it('rejects invalid or colliding mediaIds, protects O_NOFOLLOW staging paths, and bounds oversized probe streams', async (t) => {
    const h = setupHarness(t)
    const pngA = makeSamplePng(16, 16)
    const pngB = makeSamplePng(24, 24)
    writeFileSync(join(h.workspaceDir, 'a.png'), pngA)
    writeFileSync(join(h.workspaceDir, 'b.png'), pngB)
    const { projectId } = await h.execute('clip_create', { name: 'Safety Guards' })

    // Invalid mediaId rejected by referenceId
    await assert.rejects(
      () => h.execute('clip_edit', {
        projectId,
        baseRevision: 1,
        description: 'Invalid mediaId characters',
        operations: [{ type: 'import_media', path: 'a.png', mediaId: 'bad/id', durationSec: 1 }],
      }, h.execWithCwd),
      (err) => err instanceof ClipDomainError && err.code === 'invalid-json',
    )

    // First import claims media-fixed; importing distinct file B under same mediaId must fail cleanly
    await h.execute('clip_edit', {
      projectId,
      baseRevision: 1,
      description: 'Import A with fixed mediaId',
      operations: [{ type: 'import_media', path: 'a.png', mediaId: 'media-fixed', durationSec: 1 }],
    }, h.execWithCwd)
    await assert.rejects(
      () => h.execute('clip_edit', {
        projectId,
        baseRevision: 2,
        description: 'Attempt overwrite via mediaId collision',
        operations: [{ type: 'import_media', path: 'b.png', mediaId: 'media-fixed', durationSec: 1 }],
      }, h.execWithCwd),
      (err) => err instanceof ClipDomainError && err.code === 'invalid-json' && err.message.includes('already used'),
    )
    assert.equal(h.store.load(projectId).project.mediaLibrary.items.length, 1)

    // Oversized stream (> maxProbeBytes=32) aborts probing cleanly and falls back to explicit durationSec
    const runnerDirect = createHeadlessEditRunner({
      store: h.store,
      hasLiveLease: () => false,
      mediaTransfers: createMediaTransferRegistry(),
      maxProbeBytes: 32,
      getMediaResolver: () => ({
        async stat(handle) {
          return {
            status: 'ok',
            canonicalHandle: handle,
            currentSha256: createHash('sha256').update(Buffer.alloc(64, 7)).digest('hex'),
            mimeType: 'video/mp4',
            size: Number.NaN,
            displayName: 'oversized.mp4',
          }
        },
        async open() {
          return {
            size: Number.NaN,
            async *openRange() {
              yield Buffer.alloc(24, 7)
              yield Buffer.alloc(24, 7)
            },
          }
        },
      }),
    })
    const oversized = await runnerDirect.runHeadlessEdit({
      projectId,
      baseRevision: 2,
      description: 'Oversized stream skips probe and keeps explicit duration',
      operations: [{ type: 'import_media', libraryAssetId: 'ast_big', fileId: 'fil_big', durationSec: 3.5 }],
    }, { sessionId: 'chat-a', cwd: h.workspaceDir })
    assert.equal(oversized.revision, 3)
    assert.equal(oversized.results[0].durationSec, 3.5)
    assert.equal(oversized.durationSec, 4.5)

    // Post-auth O_NOFOLLOW symlink swap & file removal fail closed with zero host path leakage
    const swappedPath = join(h.workspaceDir, 'swap.png')
    const ephemeralPath = join(h.workspaceDir, 'ephemeral.png')
    writeFileSync(swappedPath, pngA)
    writeFileSync(ephemeralPath, pngA)
    let actionTrigger = null
    const triggerResolver = () => ({
      async stat(handle) {
        if (actionTrigger === 'symlink') {
          unlinkSync(swappedPath)
          symlinkSync(join(h.workspaceDir, 'a.png'), swappedPath)
        } else if (actionTrigger === 'unlink') {
          unlinkSync(ephemeralPath)
        }
        return {
          status: 'ok',
          canonicalHandle: handle,
          currentSha256: createHash('sha256').update(pngB).digest('hex'),
          mimeType: 'image/png',
          size: pngB.length,
          displayName: 'trigger.png',
        }
      },
      async open() {
        return {
          size: pngB.length,
          async *openRange() {
            yield pngB
          },
        }
      },
    })
    const raceTools = createClipTools({
      store: h.store,
      broker: h.broker,
      getMediaResolver: triggerResolver,
      mediaTransfers: createMediaTransferRegistry(),
    })
    const raceEdit = raceTools.find((tool) => tool.name === 'clip_edit')

    actionTrigger = 'symlink'
    await assert.rejects(
      () => raceEdit.execute({
        projectId,
        baseRevision: 3,
        description: 'Stage symlinked file fails cleanly',
        operations: [
          { type: 'import_media', path: 'swap.png', durationSec: 1 },
          { type: 'import_media', libraryAssetId: 'ast_trig_1', fileId: 'fil_trig_1', durationSec: 1 },
        ],
      }, h.execWithCwd),
      (err) => err instanceof ClipDomainError && err.code === 'path-denied' && !err.message.includes(h.workspaceDir),
    )

    actionTrigger = 'unlink'
    await assert.rejects(
      () => raceEdit.execute({
        projectId,
        baseRevision: 3,
        description: 'Stage missing file fails cleanly without leaking paths',
        operations: [
          { type: 'import_media', path: 'ephemeral.png', durationSec: 1 },
          { type: 'import_media', libraryAssetId: 'ast_trig_2', fileId: 'fil_trig_2', durationSec: 1 },
        ],
      }, h.execWithCwd),
      (err) => err instanceof ClipDomainError && err.code === 'media_missing' && !err.message.includes(h.workspaceDir),
    )

    // Aborted signal cancels cleanly before committing
    const ac = new AbortController()
    const abortReason = new Error('caller-canceled')
    ac.abort(abortReason)
    await assert.rejects(
      () => runnerDirect.runHeadlessEdit({
        projectId,
        baseRevision: 3,
        description: 'Aborted run',
        operations: [{ type: 'set_marker', timeSec: 0, label: 'Cancelled' }],
      }, { sessionId: 'chat-a', signal: ac.signal }),
      (err) => err === abortReason,
    )
    assert.equal(h.store.load(projectId).revision, 3)
  })
})

describe('P1 precision primitives: set_speed_ramp, SpeedEngine hydration, and set_transform (#600)', () => {
  it('applies and clears set_speed_ramp, enforces overlap, and hydrates SpeedEngine cleanly on reload', async (t) => {
    const h = setupHarness(t)
    const clipA = join(h.workspaceDir, 'clip-a.png')
    writeFileSync(clipA, makeSamplePng())
    const created = h.tools.get('clip_create')
    const editTool = h.tools.get('clip_edit')
    const getTool = h.tools.get('clip_get')
    const { projectId } = await created.execute({ name: 'Speed Ramp P1', resolution: 'landscape', fps: 30 })

    const batch1 = await editTool.execute({
      projectId,
      baseRevision: 1,
      description: 'Import two sequential clips on video track',
      operations: [
        { type: 'import_media', path: 'clip-a.png', mediaId: 'm_a', durationSec: 4 },
        { type: 'add_clip', trackId: h.store.load(projectId).project.timeline.tracks[0].id, mediaId: 'm_a', clipId: 'clip_b', startSec: 5, durationSec: 2 },
      ],
    }, h.execWithCwd)
    const clipAId = batch1.results[0].clipId

    const rampRes = await editTool.execute({
      projectId,
      baseRevision: batch1.revision,
      description: 'Apply variable speed ramp and disable pitch correction',
      operations: [{
        type: 'set_speed_ramp',
        clipId: clipAId,
        pitchCorrection: false,
        keyframes: [
          { timeSec: 0, speed: 1, easing: 'linear' },
          { timeSec: 2, speed: 2, easing: 'ease-in-out' },
          { timeSec: 4, speed: 4, easing: 'linear' },
        ],
      }],
    }, h.execWithCwd)
    const r = rampRes.results[0]
    assert.equal(r.type, 'set_speed_ramp')
    assert.equal(r.keyframeCount, 3)
    assert.equal(r.pitchCorrection, false)
    assert.equal(r.rampCleared, false)
    assert.ok(r.durationSec > 1.5 && r.durationSec < 2.8, `expected compressed duration, got ${r.durationSec}`)

    const fullSnap = await getTool.execute({ projectId, view: 'full' }, h.execWithCwd)
    const projectedClip = fullSnap.tracks[0].clips.find((c) => c.id === clipAId)
    assert.equal(projectedClip.speedKeyframeCount, 3)
    assert.equal(projectedClip.pitchCorrection, false)

    // Slowing down enough to collide with clip_b at 5s must be rejected with clip_overlap
    await assert.rejects(
      () => editTool.execute({
        projectId,
        baseRevision: rampRes.revision,
        description: 'Overlapping slow ramp fails placement',
        operations: [{
          type: 'set_speed_ramp',
          clipId: clipAId,
          keyframes: [
            { timeSec: 0, speed: 0.5 },
            { timeSec: 4, speed: 0.5 },
          ],
        }],
      }, h.execWithCwd),
      (err) => err instanceof ClipDomainError && err.code === 'clip_overlap',
    )

    // Overshooting Back/Elastic easings are rejected for set_speed_ramp
    await assert.rejects(
      () => editTool.execute({
        projectId,
        baseRevision: rampRes.revision,
        description: 'Reject overshooting speed ramp curve',
        operations: [{
          type: 'set_speed_ramp',
          clipId: clipAId,
          keyframes: [
            { timeSec: 0, speed: 0.2, easing: 'easeOutBack' },
            { timeSec: 4, speed: 4, easing: 'linear' },
          ],
        }],
      }, h.execWithCwd),
      (err) => err instanceof ClipDomainError && err.code === 'invalid-json',
    )

    // Hydrate reloaded project + freeze frame into a fresh SpeedEngine (regression test for store-helpers drop)
    const saved = structuredClone(h.store.load(projectId).project)
    saved.timeline.tracks[0].clips[0] = {
      ...saved.timeline.tracks[0].clips[0],
      freezeFrames: [{ id: 'ff_1', clipId: clipAId, sourceTime: 1.5, startTime: 0.5, duration: 0.4 }],
    }
    const engine = new SpeedEngine()
    syncSpeedEngineForProject(saved, engine)
    assert.equal(engine.isPitchCorrectionEnabled(clipAId), false)
    assert.equal(engine.getSpeedKeyframes(clipAId).length, 3)
    assert.equal(engine.getFreezeFrames(clipAId).length, 1)
    assert.ok(Math.abs(engine.getEffectiveDuration(clipAId) - r.durationSec) < 1e-6)
    assert.ok(engine.getSpeedAtTime(clipAId, 3) > 2.2)

    // Clearing the speed ramp restores constant speed duration
    const cleared = await editTool.execute({
      projectId,
      baseRevision: rampRes.revision,
      description: 'Clear speed ramp',
      operations: [{ type: 'set_speed_ramp', clipId: clipAId, clear: true, pitchCorrection: true }],
    }, h.execWithCwd)
    assert.equal(cleared.results[0].rampCleared, true)
    assert.equal(cleared.results[0].keyframeCount, 0)
    assert.equal(cleared.results[0].pitchCorrection, true)
    assert.ok(Math.abs(cleared.results[0].durationSec - 4) < 1e-6)
  })

  it('set_transform handles media crop, replace-on-clearCrop, reset, overlays, and animated push-in keyframes', async (t) => {
    const h = setupHarness(t)
    const clipPath = join(h.workspaceDir, 'hero.png')
    writeFileSync(clipPath, makeSamplePng())
    const created = h.tools.get('clip_create')
    const editTool = h.tools.get('clip_edit')
    const getTool = h.tools.get('clip_get')
    const { projectId } = await created.execute({ name: 'Transform P1', resolution: 'landscape', fps: 30 })

    const b1 = await editTool.execute({
      projectId,
      baseRevision: 1,
      description: 'Stage visual clip and title overlay',
      operations: [
        { type: 'import_media', path: 'hero.png', durationSec: 5 },
        { type: 'add_text', kind: 'title', clipId: 'title_1', content: 'Headline', startSec: 0, durationSec: 4 },
      ],
    }, h.execWithCwd)
    const heroId = b1.results[0].clipId

    const b2 = await editTool.execute({
      projectId,
      baseRevision: b1.revision,
      description: 'Frame, crop, and animate Ken Burns push-in',
      operations: [
        {
          type: 'set_transform',
          clipId: heroId,
          x: 24,
          y: -12,
          scale: 1.25,
          rotation: -3,
          opacity: 0.92,
          fitMode: 'cover',
          crop: { x: 0.1, y: 0.15, width: 0.7, height: 0.7 },
          keyframes: [
            { timeSec: 0, scale: 1.0, x: 0, easing: 'linear' },
            { timeSec: 3, scale: 1.3, x: 30, easing: 'ease-out' },
          ],
        },
        {
          type: 'set_transform',
          clipId: 'title_1',
          scaleX: 1.15,
          scaleY: 1.15,
          opacity: 0.85,
          rotation: 2,
        },
      ],
    }, h.execWithCwd)
    assert.deepEqual(b2.results[0], {
      type: 'set_transform',
      clipId: heroId,
      coordinateSpace: 'center-px-offset',
      fitMode: 'cover',
      hasCrop: true,
      animated: true,
      keyframeCount: 6,
      reset: false,
    })

    const snap2 = await getTool.execute({ projectId, view: 'full' }, h.execWithCwd)
    const hero2 = snap2.tracks.flatMap((tr) => tr.clips).find((c) => c.id === heroId)
    assert.deepEqual(hero2.transform.crop, { x: 0.1, y: 0.15, width: 0.7, height: 0.7 })
    assert.equal(hero2.transform.fitMode, 'cover')

    // clearCrop must strip stale crop (ActionExecutor requires replace: true) while preserving other settings
    const b3 = await editTool.execute({
      projectId,
      baseRevision: b2.revision,
      description: 'Clear crop rectangle only',
      operations: [{ type: 'set_transform', clipId: heroId, clearCrop: true }],
    }, h.execWithCwd)
    assert.equal(b3.results[0].hasCrop, false)
    assert.equal(b3.results[0].fitMode, 'cover')
    const saved3 = h.store.load(projectId).project
    const hero3 = saved3.timeline.tracks.flatMap((tr) => tr.clips).find((c) => c.id === heroId)
    assert.equal(Object.hasOwn(hero3.transform, 'crop'), false)
    assert.equal(hero3.transform.scale.x, 1.25)

    // reset restores identity media transform cleanly
    const b4 = await editTool.execute({
      projectId,
      baseRevision: b3.revision,
      description: 'Reset media framing',
      operations: [{ type: 'set_transform', clipId: heroId, reset: true }],
    }, h.execWithCwd)
    assert.equal(b4.results[0].reset, true)
    assert.equal(b4.results[0].fitMode, 'contain')
    const hero4 = h.store.load(projectId).project.timeline.tracks.flatMap((tr) => tr.clips).find((c) => c.id === heroId)
    assert.deepEqual(hero4.transform, {
      position: { x: 0, y: 0 },
      scale: { x: 1, y: 1 },
      rotation: 0,
      anchor: { x: 0.5, y: 0.5 },
      opacity: 1,
      fitMode: 'contain',
    })

    // Out-of-bounds crop and overlay fitMode rejection
    await assert.rejects(
      () => editTool.execute({
        projectId,
        baseRevision: b4.revision,
        description: 'Reject overflowing crop',
        operations: [{ type: 'set_transform', clipId: heroId, crop: { x: 0.6, y: 0.1, width: 0.5, height: 0.5 } }],
      }, h.execWithCwd),
      (err) => err instanceof ClipDomainError && err.code === 'invalid-json',
    )
    await assert.rejects(
      () => editTool.execute({
        projectId,
        baseRevision: b4.revision,
        description: 'Reject fitMode on text overlay',
        operations: [{ type: 'set_transform', clipId: 'title_1', fitMode: 'cover' }],
      }, h.execWithCwd),
      (err) => err instanceof ClipDomainError && err.code === 'invalid-json',
    )

    // Invalid keyframe timeSec fails upfront before mutating static transform, and >64 expanded scalar entries succeed atomically
    await assert.rejects(
      () => editTool.execute({
        projectId,
        baseRevision: b4.revision,
        description: 'Invalid keyframe should not apply partial static change',
        operations: [{
          type: 'set_transform',
          clipId: heroId,
          rotation: 45,
          keyframes: [{ timeSec: 99, scale: 1.2 }],
        }],
      }, h.execWithCwd),
      (err) => err instanceof ClipDomainError && err.code === 'keyframe-out-of-range',
    )
    const denseKeyframes = Array.from({ length: 12 }, (_, idx) => ({
      timeSec: Number((idx * 0.4).toFixed(2)),
      x: idx * 5,
      y: idx * -2,
      scale: 1 + idx * 0.05,
      rotation: idx,
      opacity: 0.5 + idx * 0.04,
      easing: 'ease-in-out',
    }))
    const b5 = await editTool.execute({
      projectId,
      baseRevision: b4.revision,
      description: 'Reset with explicit crop and 12 multi-channel transform keyframes (>64 scalar entries)',
      operations: [{
        type: 'set_transform',
        clipId: heroId,
        reset: true,
        crop: { x: 0.05, y: 0.05, width: 0.9, height: 0.9 },
        keyframeMode: 'replace',
        keyframes: denseKeyframes,
      }],
    }, h.execWithCwd)
    assert.equal(b5.results[0].hasCrop, true)
    assert.equal(b5.results[0].keyframeCount, 72)
  })
})

describe('P3-A primitives: look presets, grading, freeze, reverse, detach, duplicate, solid, sequence, in/out, solo/gainDb, fades & voiceIsolation (#630)', () => {
  it('executes all P3-A clip_edit operations headlessly with OpenReel parity and projects them via clip_get', async (t) => {
    const h = setupHarness(t)
    const tplTool = h.tools.get('clip_templates')
    const editTool = h.tools.get('clip_edit')
    const getTool = h.tools.get('clip_get')

    // 1. clip_templates kind=look lists built-in OpenReel looks and supports templateId/category filtering
    const looksCatalog = await tplTool.execute({ kind: 'look' })
    assert.equal(looksCatalog.graphicTemplates.length, 0)
    assert.equal(looksCatalog.editingTemplates.length, 0)
    assert.equal(looksCatalog.textAnimationPresets.length, 0)
    assert.ok(looksCatalog.lookPresets.some((p) => p.id === 'cinematic-teal-orange' && p.category === 'cinematic' && p.effectCount >= 1))
    const singleLook = await tplTool.execute({ kind: 'look', templateId: 'cinematic-noir' })
    assert.equal(singleLook.lookPresets.length, 1)
    assert.equal(singleLook.lookPresets[0].name, 'Film Noir')

    // Seed saved project containing a 6s 1280x720 video clip (with audio) for full primitive coverage
    const projectId = 'proj-p3a-headless'
    const baseProj = createNativeProject(projectId, 'P3A Headless')
    baseProj.settings = { width: 1280, height: 720, frameRate: 30, sampleRate: 48000, channels: 2 }
    baseProj.mediaLibrary.items.push({
      id: 'med-vid-1',
      name: 'scene.mp4',
      type: 'video',
      metadata: { duration: 6, width: 1280, height: 720, frameRate: 30, channels: 2, hasAudio: true, sampleRate: 48000 },
      omnimuxSource: { id: 'src-scene', version: 'v1' },
      missing: false,
      isPlaceholder: false,
    })
    baseProj.timeline.tracks = [
      {
        id: 'trk-v1',
        type: 'video',
        name: 'Video 1',
        clips: [
          {
            id: 'clip-main',
            mediaId: 'med-vid-1',
            trackId: 'trk-v1',
            startTime: 0,
            duration: 4,
            inPoint: 1,
            outPoint: 5,
            volume: 0.9,
            effects: [],
            audioEffects: [],
            keyframes: [{ id: 'kf-scale', time: 2, property: 'scale.x', value: 1.1, easing: 'linear' }],
            transform: { position: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0, anchor: { x: 0.5, y: 0.5 }, opacity: 1 },
          },
        ],
        transitions: [],
        locked: false,
        hidden: false,
        muted: false,
        solo: false,
      },
    ]
    baseProj.timeline.duration = 4
    h.store.create(projectId, baseProj)

    // 2. Apply grade, reverse, detach_audio, freeze_frame, duplicate_clip, add_solid, set_sequence, set_in_out, track solo/gainDb, volume fade+voiceIsolation
    const batch1 = await editTool.execute({
      projectId,
      baseRevision: 1,
      description: 'Apply P3-A editing primitives',
      operations: [
        {
          type: 'set_grade',
          clipId: 'clip-main',
          lookId: 'cinematic-teal-orange',
          intensity: 80,
          exposure: 0.25,
          contrast: 0.15,
          temperature: 12,
          tint: -4,
          saturation: 0.2,
          vignette: 0.35,
        },
        { type: 'reverse_clip', clipId: 'clip-main', reversed: true },
        { type: 'detach_audio', clipId: 'clip-main', audioClipId: 'clip-vo-detached' },
        { type: 'freeze_frame', clipId: 'clip-main', atSec: 1.5, durationSec: 1.2 },
        { type: 'duplicate_clip', clipId: 'clip-main', newClipId: 'clip-dup' },
        { type: 'add_solid', clipId: 'solid-bg', color: '#102030', startSec: 0, durationSec: 6.5, opacity: 0.75, name: 'Backdrop' },
        { type: 'set_sequence', aspectPreset: '9:16', fps: 24, backgroundFillMode: 'blur' },
        { type: 'set_in_out', inSec: 1, outSec: 4.5 },
        { type: 'set_track_state', trackId: 'trk-v1', solo: true, gainDb: -6 },
        { type: 'set_volume', clipId: 'clip-vo-detached', volume: 0.85, fadeInSec: 0.2, fadeOutSec: 0.3, voiceIsolation: true },
      ],
    }, h.execWithCwd)
    assert.equal(batch1.results.length, 10)
    assert.equal(batch1.results[0].lookId, 'cinematic-teal-orange')
    assert.equal(batch1.results[0].hasColorGrading, true)
    assert.equal(batch1.results[1].reversed, true)
    assert.equal(batch1.results[2].audioClipId, 'clip-vo-detached')
    assert.equal(batch1.results[3].freezeFrameCount, 1)
    assert.ok(Math.abs(batch1.results[3].durationSec - 5.2) < 1e-4)
    assert.equal(batch1.results[4].clipId, 'clip-dup')
    assert.ok(Math.abs(batch1.results[4].startSec - 5.2) < 1e-4)
    assert.equal(batch1.results[5].color, '#102030')
    assert.deepEqual({ width: batch1.results[6].width, height: batch1.results[6].height, fps: batch1.results[6].fps }, {
      width: 1080,
      height: 1920,
      fps: 24,
    })
    assert.deepEqual(batch1.results[7].inOut, { inSec: 1, outSec: 4.5 })
    assert.equal(batch1.results[8].solo, true)
    assert.equal(batch1.results[8].gainDb, -6)
    assert.equal(batch1.results[9].voiceIsolation, true)
    assert.equal(batch1.results[9].fadeInSec, 0.2)
    assert.equal(batch1.results[9].fadeOutSec, 0.3)

    // Verify full clip_get projections & saved OpenReel scale accuracy
    const view = await getTool.execute({ projectId, view: 'full' }, h.execWithCwd)
    assert.equal(view.width, 1080)
    assert.equal(view.height, 1920)
    assert.equal(view.fps, 24)
    assert.equal(view.backgroundFillMode, 'blur')
    assert.deepEqual(view.inOut, { inSec: 1, outSec: 4.5 })
    const vTrack = view.tracks.find((tr) => tr.id === 'trk-v1')
    assert.equal(vTrack.solo, true)
    assert.ok(Math.abs(vTrack.gainDb - (-6)) < 0.05)

    const mainView = view.clips.find((c) => c.id === 'clip-main')
    assert.equal(mainView.reversed, true)
    assert.equal(mainView.freezeFrameCount, 1)
    assert.equal(mainView.lookPresetId, 'cinematic-teal-orange')
    assert.equal(mainView.volume, 0)
    assert.equal(mainView.colorGrading.exposure, 0.25)
    assert.equal(mainView.colorGrading.temperature, 12)
    assert.equal(mainView.colorGrading.saturation, 0.2)
    assert.equal(mainView.colorGrading.vignette, 0.35)

    const voView = view.clips.find((c) => c.id === 'clip-vo-detached')
    assert.equal(voView.voiceIsolation, true)
    assert.deepEqual(voView.fade, { fadeInSec: 0.2, fadeOutSec: 0.3 })

    const solidView = view.clips.find((c) => c.id === 'solid-bg')
    assert.equal(solidView.solidColor, '#102030')
    assert.equal(solidView.transform.opacity, 0.75)

    // Hydrate SpeedEngine on saved project to confirm reverse + freeze frame source mapping
    const saved = h.store.load(projectId).project
    const rawMain = saved.timeline.tracks.find((tr) => tr.id === 'trk-v1').clips.find((c) => c.id === 'clip-main')
    const rawSolid = saved.shapeClips.find((s) => s.id === 'solid-bg')
    const expectedShapeSize = 1080 * 0.15
    // Notice shape was created BEFORE set_sequence changed 1280x720 -> 1080x1920!
    assert.ok(Math.abs(rawSolid.transform.scale.x - (1280 / (720 * 0.15))) < 1e-4)
    assert.ok(Math.abs(rawSolid.transform.scale.y - (720 / (720 * 0.15))) < 1e-4)
    assert.ok(expectedShapeSize > 0)
    const speedEngine = new SpeedEngine()
    syncSpeedEngineForProject(saved, speedEngine)
    // FreezeFrame.sourceTime stores offset within [0, outPoint - inPoint]; renderers add clip.inPoint.
    // Reversed 4s span at t=1.5 -> relative source offset 2.5s (absolute media time 1 + 2.5 = 3.5s).
    const ff = rawMain.freezeFrames[0]
    assert.ok(Math.abs(ff.sourceTime - 2.5) < 1e-4)
    assert.ok(Math.abs(speedEngine.getSourceTimeAtPlaybackTime('clip-main', 2.1) - ff.sourceTime) < 1e-4)
    assert.ok(Math.abs((rawMain.inPoint + speedEngine.getSourceTimeAtPlaybackTime('clip-main', 2.1)) - 3.5) < 1e-4)

    // 3. Test clearing/toggling primitives cleanly
    const batch2 = await editTool.execute({
      projectId,
      baseRevision: batch1.revision,
      description: 'Reset grade, clear freeze frames, toggle reverse, disable voiceIsolation, clear in/out',
      operations: [
        { type: 'set_grade', clipId: 'clip-main', reset: true },
        { type: 'freeze_frame', clipId: 'clip-main', clear: true },
        { type: 'reverse_clip', clipId: 'clip-main' },
        { type: 'set_volume', clipId: 'clip-vo-detached', voiceIsolation: false },
        { type: 'set_in_out', clear: true },
        { type: 'add_solid', clipId: 'solid-portrait', color: '#000000', startSec: 0, durationSec: 2 },
      ],
    }, h.execWithCwd)
    assert.equal(batch2.results[0].hasColorGrading, false)
    assert.equal(batch2.results[1].freezeFrameCount, 0)
    assert.equal(batch2.results[1].durationSec, 4)
    assert.equal(batch2.results[2].reversed, false)
    assert.equal(batch2.results[3].voiceIsolation, false)
    assert.equal(batch2.results[4].inOut, null)

    const view2 = await getTool.execute({ projectId, view: 'full' }, h.execWithCwd)
    assert.equal(view2.inOut, undefined)
    const main2 = view2.clips.find((c) => c.id === 'clip-main')
    assert.equal(main2.hasColorGrading, false)
    assert.equal(main2.lookPresetId, undefined)
    assert.equal(main2.reversed, undefined)
    assert.equal(view2.clips.find((c) => c.id === 'clip-vo-detached').voiceIsolation, undefined)
    const rawPortraitSolid = h.store.load(projectId).project.shapeClips.find((s) => s.id === 'solid-portrait')
    assert.ok(Math.abs(rawPortraitSolid.transform.scale.x - (1080 / (1080 * 0.15))) < 1e-4)
    assert.ok(Math.abs(rawPortraitSolid.transform.scale.y - (1920 / (1080 * 0.15))) < 1e-4)

    // 4. Rejections for invalid inputs & guards
    // Nested freeze inside active hold [1.5, 2.7) must fail cleanly
    await assert.rejects(
      () => editTool.execute({
        projectId,
        baseRevision: batch1.revision,
        description: 'Reject nested freeze inside existing freeze hold',
        operations: [{ type: 'freeze_frame', clipId: 'clip-main', atSec: 2.0, durationSec: 0.5 }],
      }, h.execWithCwd),
      (err) => err instanceof ClipDomainError,
    )
    for (const badOp of [
      { type: 'set_grade', clipId: 'clip-main', saturation: 1.5 },
      { type: 'freeze_frame', clipId: 'clip-main', atSec: 99, durationSec: 1 },
      { type: 'detach_audio', clipId: 'clip-main' },
      { type: 'add_solid', trackId: 'trk-v1', color: '#000000', startSec: 10, durationSec: 1 },
      { type: 'duplicate_clip', clipId: 'solid-bg', targetTrackId: 'trk-v1', startSec: 10 },
      { type: 'set_sequence', width: 1081, height: 1920 },
      { type: 'set_in_out', inSec: 5, outSec: 3 },
      { type: 'set_volume', clipId: 'clip-vo-detached', fadeInSec: 3, fadeOutSec: 2 },
    ]) {
      await assert.rejects(
        () => editTool.execute({
          projectId,
          baseRevision: batch2.revision,
          description: `Reject invalid ${badOp.type}`,
          operations: [badOp],
        }, h.execWithCwd),
        (err) => err instanceof ClipDomainError,
      )
    }
  })

  it('reports media bounds and allowed nested keys on source-range and onlyKeys errors', async (t) => {
    const h = setupHarness(t)
    writeFileSync(join(h.workspaceDir, 'vo.wav'), makeSampleWav(2, 8000))
    writeFileSync(join(h.workspaceDir, 'hero.png'), makeSamplePng(16, 16))
    const created = await h.execute('clip_create', { name: 'Bounds Diagnostics', resolution: 'portrait', fps: 30 })

    const imported = await h.execute('clip_edit', {
      projectId: created.projectId,
      baseRevision: created.revision,
      baseRevisionEpoch: 0,
      description: 'Import 2s audio clip and PNG visual media',
      operations: [
        { type: 'import_media', mediaId: 'med-vo', path: 'vo.wav', startSec: 0, placeOnTimeline: false },
        { type: 'import_media', mediaId: 'med-hero', path: 'hero.png', durationSec: 2, startSec: 0, placeOnTimeline: false },
      ],
    }, h.execWithCwd)
    const audioTrackId = h.store.load(created.projectId).project.timeline.tracks.find((tr) => tr.type === 'audio').id
    const videoTrackId = h.store.load(created.projectId).project.timeline.tracks.find((tr) => tr.type === 'video').id

    await assert.rejects(
      () => h.execute('clip_edit', {
        projectId: created.projectId,
        baseRevision: imported.revision,
        baseRevisionEpoch: 0,
        description: 'Add clip beyond source duration',
        operations: [{ type: 'add_clip', trackId: audioTrackId, mediaId: 'med-vo', sourceInSec: 0, sourceOutSec: 5 }],
      }, h.execWithCwd),
      (err) => {
        assert.equal(err.code, 'invalid-json')
        assert.match(err.message, /The edit exceeds the source bounds/)
        assert.match(err.message, /mediaId=med-vo/)
        assert.match(err.message, /requested 0s\.\.5s/)
        assert.match(err.message, /available 0s\.\.2s/)
        assert.match(err.message, /exceeds end by 3s/)
        assert.equal(err.message.includes(h.home), false)
        return true
      },
    )

    const placed = await h.execute('clip_edit', {
      projectId: created.projectId,
      baseRevision: imported.revision,
      baseRevisionEpoch: 0,
      description: 'Place valid audio clip and visual media clip',
      operations: [
        { type: 'add_clip', trackId: audioTrackId, mediaId: 'med-vo', clipId: 'clip-vo', startSec: 0, sourceInSec: 0, sourceOutSec: 1.5 },
        { type: 'add_clip', trackId: videoTrackId, mediaId: 'med-hero', clipId: 'clip-hero', startSec: 0, durationSec: 1.5 },
      ],
    }, h.execWithCwd)

    await assert.rejects(
      () => h.execute('clip_edit', {
        projectId: created.projectId,
        baseRevision: placed.revision,
        baseRevisionEpoch: 0,
        description: 'Trim clip past end',
        operations: [{ type: 'trim_clip', clipId: 'clip-vo', sourceOutSec: 3.5 }],
      }, h.execWithCwd),
      (err) => {
        assert.equal(err.code, 'invalid-json')
        assert.match(err.message, /The edit exceeds the source bounds/)
        assert.match(err.message, /clipId=clip-vo/)
        assert.match(err.message, /exceeds end by 1\.5s/)
        return true
      },
    )

    const runner = createHeadlessEditRunner({
      store: h.store,
      hasLiveLease: () => false,
    })
    await assert.rejects(
      () => runner.runHeadlessEdit({
        projectId: created.projectId,
        baseRevision: placed.revision,
        baseRevisionEpoch: 0,
        description: 'Invalid nested crop key hitting native onlyKeys',
        operations: [{ type: 'set_transform', clipId: 'clip-hero', crop: { x: 0, y: 0, width: 1, height: 1, extraField: 1 } }],
      }, { sessionId: 'chat-a' }),
      (err) => {
        assert.equal(err.code, 'invalid-json')
        assert.match(err.message, /"extraField"/)
        assert.match(err.message, /Allowed fields: x, y, width, height/)
        return true
      },
    )
  })
})
