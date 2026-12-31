import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { createClipCommandBroker } from '../live/command-broker.js'
import { createMediaTransferRegistry } from '../media/mediaTransfer.js'
import { ensureClipDirs, resolveClipPaths } from '../paths.js'
import { createNativeProject } from '../store/nativeProject.js'
import { createProjectStore } from '../store/projectStore.js'
import { createClipTools, registerClipTools } from '../tools.js'
import { diagnoseNativeProject, enrichDiagnosticsWithReconcile } from './nativeProjectDiagnostics.js'

const execSession = { agent: { session: { id: 'sess-relink' } }, session: { id: 'sess-relink' } }

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex')
}

function makeProject() {
  const project = createNativeProject('clip_node_relink_g', 'Relink Guidance')
  project.mediaLibrary.items = [
    {
      id: 'm_cache',
      name: 'cache.mp4',
      type: 'video',
      metadata: { duration: 4 },
      missing: true,
      isPlaceholder: true,
      omnimuxSource: {
        id: 'library:lib_1:file_1',
        digest: 'a'.repeat(64),
        handle: { v: 1, scope: 'library-file', libraryAssetId: 'lib_1', fileId: 'file_1', sha256: 'a'.repeat(64) },
      },
    },
    {
      id: 'm_legacy',
      name: 'legacy.mp4',
      type: 'video',
      metadata: { duration: 3 },
      missing: true,
      isPlaceholder: true,
    },
    {
      id: 'm_drifted',
      name: 'drifted.wav',
      type: 'audio',
      metadata: { duration: 2 },
      missing: false,
      isPlaceholder: false,
      omnimuxSource: {
        id: 'canvas:ws_g:node_drift:0',
        digest: 'b'.repeat(64),
        handle: { v: 1, scope: 'canvas-node', workspaceId: 'ws_g', nodeId: 'node_drift', outputIndex: 0, sha256: 'b'.repeat(64) },
      },
    },
    {
      id: 'm_ambiguous',
      name: 'amb.mp4',
      type: 'video',
      metadata: { duration: 5 },
      missing: true,
      isPlaceholder: true,
    },
    {
      id: 'm_unlinked',
      name: 'lost.mp4',
      type: 'video',
      metadata: { duration: 1 },
      missing: true,
      isPlaceholder: true,
      omnimuxSource: {
        id: 'project:ws_g:artifacts/secret-rel.mp4',
        handle: { v: 1, scope: 'project-asset', workspaceId: 'ws_g', rel: 'artifacts/secret-rel.mp4' },
      },
    },
  ]
  project.timeline.tracks = [
    {
      id: 'trk_v1',
      name: 'Video 1',
      type: 'video',
      clips: [
        { id: 'c_cache_1', trackId: 'trk_v1', mediaId: 'm_cache', startTime: 0, duration: 2, inPoint: 0, outPoint: 2, speed: 1, volume: 1 },
        { id: 'c_cache_2', trackId: 'trk_v1', mediaId: 'm_cache', startTime: 2, duration: 2, inPoint: 2, outPoint: 4, speed: 1, volume: 1 },
      ],
      transitions: [],
    },
    {
      id: 'trk_a1',
      name: 'Audio 1',
      type: 'audio',
      clips: [
        { id: 'c_drift_1', trackId: 'trk_a1', mediaId: 'm_drifted', startTime: 0, duration: 2, inPoint: 0, outPoint: 2, speed: 1, volume: 1 },
      ],
      transitions: [],
    },
  ]
  project.timeline.duration = 4
  return project
}

describe('P2-2 actionable broken-media relink guidance', () => {
  it('enriches all 5 reconcile states, static fallback, relinkSummary, and unimportedUpstreams with zero path leakage', () => {
    const project = makeProject()
    const envelope = { projectId: project.id, revision: 3, project }
    const staticReport = diagnoseNativeProject(envelope)

    const staticCache = staticReport.issues.find((i) => i.mediaId === 'm_cache')
    assert.equal(staticCache.mediaName, 'cache.mp4')
    assert.equal(staticCache.mediaType, 'video')
    assert.deepEqual(staticCache.affectedClipIds, ['c_cache_1', 'c_cache_2'])
    assert.deepEqual(staticCache.relinkGuidance.suggestedOperation, {
      type: 'relink_media',
      mediaId: 'm_cache',
      source: { libraryAssetId: 'lib_1', fileId: 'file_1' },
    })

    const reconcileReport = {
      items: [
        {
          mediaId: 'm_cache',
          name: 'cache.mp4',
          type: 'video',
          reconcileState: 'online_exact',
          canonicalHandle: project.mediaLibrary.items[0].omnimuxSource.handle,
        },
        {
          mediaId: 'm_legacy',
          name: 'legacy.mp4',
          type: 'video',
          reconcileState: 'legacy_unsigned_exact',
          suggestedSourceNodeId: 'node_legacy',
          suggestedOutputIndex: 2,
          canonicalHandle: { v: 1, scope: 'canvas-node', workspaceId: 'ws_g', nodeId: 'node_legacy', outputIndex: 2, sha256: 'c'.repeat(64) },
        },
        {
          mediaId: 'm_drifted',
          name: 'drifted.wav',
          type: 'audio',
          reconcileState: 'source_drifted',
          expectedSha256: 'b'.repeat(64),
          currentSha256: 'd'.repeat(64),
          suggestedSourceNodeId: 'node_drift',
          suggestedOutputIndex: 0,
          canonicalHandle: project.mediaLibrary.items[2].omnimuxSource.handle,
        },
        {
          mediaId: 'm_ambiguous',
          name: 'amb.mp4',
          type: 'video',
          reconcileState: 'legacy_ambiguous',
          candidates: [
            { sourceNodeId: 'node_a', outputIndex: 0, name: 'Take A', materialType: 'video', durationMs: 5000, canonicalHandle: { rel: '/secret/abs/a.mp4' } },
            { sourceNodeId: 'node_b', outputIndex: 1, name: 'Take B', materialType: 'video', durationMs: 5200, canonicalHandle: { rel: '/secret/abs/b.mp4' } },
          ],
        },
        {
          mediaId: 'm_unlinked',
          name: 'lost.mp4',
          type: 'video',
          reconcileState: 'missing_unlinked',
        },
      ],
      unimportedUpstreams: [
        { sourceNodeId: 'node_extra', outputIndex: 0, name: 'B-Roll', materialType: 'video', durationMs: 4200, canonicalHandle: { rel: '/secret/abs/broll.mp4' } },
      ],
    }

    const enriched = enrichDiagnosticsWithReconcile(staticReport, reconcileReport, envelope)
    const serialized = JSON.stringify(enriched)
    assert.equal(serialized.includes('/secret/abs'), false)
    assert.equal(serialized.includes('secret-rel.mp4'), false)

    assert.deepEqual(enriched.relinkSummary, {
      missingMediaCount: 5,
      recoverableCount: 2,
      driftedCount: 1,
      ambiguousCount: 1,
      unlinkedCount: 1,
      unimportedUpstreamCount: 1,
    })
    assert.deepEqual(enriched.unimportedUpstreams, [
      { sourceNodeId: 'node_extra', outputIndex: 0, name: 'B-Roll', materialType: 'video', durationSec: 4.2 },
    ])

    const byMedia = new Map(enriched.issues.filter((i) => i.code === 'media_missing').map((i) => [i.mediaId, i]))
    assert.equal(byMedia.get('m_cache').relinkGuidance.action, 'reopen_or_relink')
    assert.equal(byMedia.get('m_cache').relinkGuidance.autoRecoverable, true)
    assert.equal(byMedia.get('m_cache').relinkGuidance.requiresAllowVersionUpdate, false)

    assert.equal(byMedia.get('m_legacy').suggestedOutputIndex, 2)
    assert.deepEqual(byMedia.get('m_legacy').relinkGuidance.suggestedOperation, {
      type: 'relink_media',
      mediaId: 'm_legacy',
      source: { canvasNodeId: 'node_legacy', outputIndex: 2 },
    })

    const drift = byMedia.get('m_drifted')
    assert.deepEqual(drift.affectedClipIds, ['c_drift_1'])
    assert.equal(drift.relinkGuidance.requiresAllowVersionUpdate, true)
    assert.equal(drift.relinkGuidance.expectedSha256, 'b'.repeat(64))
    assert.equal(drift.relinkGuidance.currentSha256, 'd'.repeat(64))
    assert.deepEqual(drift.relinkGuidance.suggestedOperation, {
      type: 'relink_media',
      mediaId: 'm_drifted',
      source: { canvasNodeId: 'node_drift', outputIndex: 0 },
      allowVersionUpdate: true,
    })

    const amb = byMedia.get('m_ambiguous')
    assert.equal(amb.relinkGuidance.action, 'choose_candidate_and_relink')
    assert.equal(amb.relinkGuidance.candidates.length, 2)
    assert.equal(amb.relinkGuidance.candidates[0].durationSec, 5)
    assert.equal(Array.isArray(amb.relinkGuidance.acceptedSourceFields), true)

    const unlinked = byMedia.get('m_unlinked')
    assert.equal(unlinked.relinkGuidance.action, 'provide_replacement_source')
    assert.equal(unlinked.relinkGuidance.requiresAllowVersionUpdate, true)
    assert.equal(unlinked.relinkGuidance.suggestedOperation, undefined)
  })

  it('handles project-asset, inspiration-media, product-media, compound clips, summary deduplication, and caps', () => {
    const project = createNativeProject('clip_node_relink_scopes', 'Relink Scopes')
    project.mediaLibrary.items = [
      {
        id: 'm_proj_asset',
        name: 'asset.mp4',
        type: 'video',
        metadata: { duration: 2 },
        missing: true,
        isPlaceholder: true,
        omnimuxSource: {
          id: 'project:ws_s:asset_1',
          handle: { v: 1, scope: 'project-asset', workspaceId: 'ws_s', assetId: 'asset_1', rel: 'artifacts/asset.mp4' },
        },
      },
      {
        id: 'm_insp',
        name: 'insp.mp4',
        type: 'video',
        metadata: { duration: 3 },
        missing: true,
        isPlaceholder: true,
        omnimuxSource: {
          id: 'inspiration:insp_1:video',
          handle: { v: 1, scope: 'inspiration-media', inspirationId: 'insp_1', mediaKey: 'video' },
        },
      },
      {
        id: 'm_prod',
        name: 'prod.png',
        type: 'image',
        metadata: { duration: 1 },
        missing: true,
        isPlaceholder: true,
        omnimuxSource: {
          id: 'product:prod_1:pm_1',
          handle: { v: 1, scope: 'product-media', productId: 'prod_1', mediaId: 'pm_1' },
        },
      },
      {
        id: 'm_many_amb',
        name: 'many.mp4',
        type: 'video',
        metadata: { duration: 4 },
        missing: true,
        isPlaceholder: true,
      },
    ]
    project.timeline.tracks = [
      {
        id: 'trk_v',
        name: 'Video 1',
        type: 'video',
        clips: [
          { id: 'c_dup_1', trackId: 'trk_v', mediaId: 'm_proj_asset', startTime: 0, duration: 2, inPoint: 0, outPoint: 2, speed: 1, volume: 1 },
          { id: 'c_dup_2', trackId: 'trk_v', mediaId: 'm_proj_asset', startTime: 2, duration: 2, inPoint: 0, outPoint: 2, speed: 1, volume: 1 },
          { id: 'c_compound', trackId: 'trk_v', mediaId: 'compound:seq_missing', startTime: 4, duration: 2, inPoint: 0, outPoint: 2, speed: 1, volume: 1 },
        ],
        transitions: [],
      },
    ]
    project.timeline.duration = 6
    const envelope = { projectId: project.id, revision: 1, project }
    const staticReport = diagnoseNativeProject(envelope)

    const projAssetIssue = staticReport.issues.find((i) => i.mediaId === 'm_proj_asset')
    assert.deepEqual(projAssetIssue.affectedClipIds, ['c_dup_1', 'c_dup_2'])
    assert.deepEqual(projAssetIssue.relinkGuidance.suggestedOperation, {
      type: 'relink_media',
      mediaId: 'm_proj_asset',
      source: { projectAssetId: 'asset_1', workspaceId: 'ws_s' },
    })

    const inspIssue = staticReport.issues.find((i) => i.mediaId === 'm_insp')
    assert.deepEqual(inspIssue.relinkGuidance.suggestedOperation, {
      type: 'relink_media',
      mediaId: 'm_insp',
      source: { inspirationId: 'insp_1', mediaKey: 'video' },
    })

    const prodIssue = staticReport.issues.find((i) => i.mediaId === 'm_prod')
    assert.deepEqual(prodIssue.relinkGuidance.suggestedOperation, {
      type: 'relink_media',
      mediaId: 'm_prod',
      source: { productId: 'prod_1', productMediaId: 'pm_1' },
    })

    const compoundIssue = staticReport.issues.find((i) => i.mediaId === 'compound:seq_missing')
    assert.ok(compoundIssue)
    assert.equal(compoundIssue.relinkGuidance, undefined)

    const manyCandidates = Array.from({ length: 15 }, (_, idx) => ({
      sourceNodeId: `node_cand_${idx}`,
      outputIndex: idx,
      name: `Candidate ${idx}`,
      materialType: 'video',
      durationMs: 4000,
    }))
    const manyUpstreams = Array.from({ length: 25 }, (_, idx) => ({
      sourceNodeId: `node_up_${idx}`,
      outputIndex: 0,
      name: `Upstream ${idx}`,
      materialType: 'video',
      durationMs: 2500,
    }))
    const enriched = enrichDiagnosticsWithReconcile(
      staticReport,
      {
        items: [
          { mediaId: 'm_proj_asset', reconcileState: 'online_exact', canonicalHandle: project.mediaLibrary.items[0].omnimuxSource.handle },
          { mediaId: 'm_insp', reconcileState: 'online_exact', canonicalHandle: project.mediaLibrary.items[1].omnimuxSource.handle },
          { mediaId: 'm_prod', reconcileState: 'online_exact', canonicalHandle: project.mediaLibrary.items[2].omnimuxSource.handle },
          { mediaId: 'm_many_amb', reconcileState: 'legacy_ambiguous', candidates: manyCandidates },
        ],
        unimportedUpstreams: manyUpstreams,
      },
      envelope,
    )

    // Two clips referencing m_proj_asset are deduplicated in relinkSummary, and compound:seq_missing is accounted for in otherMissingCount
    assert.deepEqual(enriched.relinkSummary, {
      missingMediaCount: 5,
      recoverableCount: 3,
      driftedCount: 0,
      ambiguousCount: 1,
      unlinkedCount: 0,
      otherMissingCount: 1,
      unimportedUpstreamCount: 20,
    })
    assert.equal(
      enriched.relinkSummary.recoverableCount
        + enriched.relinkSummary.driftedCount
        + enriched.relinkSummary.ambiguousCount
        + enriched.relinkSummary.unlinkedCount
        + enriched.relinkSummary.otherMissingCount,
      enriched.relinkSummary.missingMediaCount,
    )
    assert.equal(enriched.issues.find((i) => i.mediaId === 'm_many_amb').relinkGuidance.candidates.length, 10)
    assert.equal(enriched.unimportedUpstreams.length, 20)
  })

  it('executes clip_diagnostics suggestedOperation directly through headless clip_edit and improves headlessSnapshot missing-media errors', async (t) => {
    const home = mkdtempSync(join(tmpdir(), 'clip-relink-e2e-'))
    const paths = ensureClipDirs(resolveClipPaths({ homeDir: home, env: {} }))
    t.after(() => rmSync(home, { recursive: true, force: true }))

    const v1 = Buffer.from('RIFF\x24\x00\x00\x00WAVEfmt v1-payload')
    const v2 = Buffer.from('RIFF\x24\x00\x00\x00WAVEfmt v2-updated')
    const filePath = join(home, 'voice.wav')
    writeFileSync(filePath, v2)
    const oldSha = sha256(v1)
    const newSha = sha256(v2)

    const mediaResolver = {
      async stat(handle) {
        if (handle.scope === 'library-file' && handle.libraryAssetId === 'lib_voice' && handle.fileId === 'f_voice') {
          return {
            status: handle.sha256 && handle.sha256 !== newSha ? 'digest_mismatch' : 'ok',
            exists: true,
            currentSha256: newSha,
            canonicalHandle: { ...handle, sha256: newSha },
            size: v2.length,
            mimeType: 'audio/wav',
          }
        }
        return { status: 'not_found', exists: false }
      },
      async open(handle) {
        const st = await this.stat(handle)
        if (st.status !== 'ok') throw Object.assign(new Error('not found'), { code: st.status === 'digest_mismatch' ? 'media-version-mismatch' : 'media-not-found' })
        return {
          canonicalHandle: st.canonicalHandle,
          sha256: newSha,
          size: v2.length,
          mimeType: 'audio/wav',
          displayName: 'voice.wav',
          async *openRange() { yield v2 },
        }
      },
    }

    const store = createProjectStore({ paths })
    const project = createNativeProject('proj_relink_exec', 'Exec Relink')
    project.mediaLibrary.items = [
      {
        id: 'm_voice',
        name: 'voice.wav',
        type: 'audio',
        metadata: { duration: 1 },
        missing: false,
        isPlaceholder: false,
        omnimuxSource: {
          id: 'library:lib_voice:f_voice',
          version: `sha256:${oldSha}`,
          digest: oldSha,
          handle: { v: 1, scope: 'library-file', libraryAssetId: 'lib_voice', fileId: 'f_voice', sha256: oldSha },
        },
      },
      {
        id: 'm_frame_missing',
        name: 'missing-video.mp4',
        type: 'video',
        metadata: { duration: 3 },
        missing: true,
        isPlaceholder: true,
      },
    ]
    project.timeline.tracks = [
      {
        id: 'trk_v',
        name: 'Video 1',
        type: 'video',
        clips: [{ id: 'c_missing', trackId: 'trk_v', mediaId: 'm_frame_missing', startTime: 0, duration: 2, inPoint: 0, outPoint: 2, speed: 1, volume: 1 }],
        transitions: [],
      },
      {
        id: 'trk_a',
        name: 'Audio 1',
        type: 'audio',
        clips: [{ id: 'c_voice', trackId: 'trk_a', mediaId: 'm_voice', startTime: 0, duration: 1, inPoint: 0, outPoint: 1, speed: 1, volume: 1 }],
        transitions: [],
      },
    ]
    project.timeline.duration = 2
    store.create('proj_relink_exec', project)

    const broker = createClipCommandBroker({ getHubEvents: () => ({ getWindows: () => [] }), pollMs: 5 })
    t.after(() => broker.dispose())
    const mediaTransfers = createMediaTransferRegistry()
    t.after(() => mediaTransfers.clear())
    const rawTools = createClipTools({
      store,
      broker,
      mediaTransfers,
      getMediaResolver: () => mediaResolver,
      getAssetLibrary: () => ({
        resolveFile: async (assetId, fileId) => ({ assetId, fileId, mimeType: 'audio/wav', size: v2.length, name: 'voice.wav' }),
      }),
    })
    const registered = []
    registerClipTools({ tools: { register: (tool) => { registered.push(tool); return () => {} } } }, rawTools)
    const tools = new Map(registered.map((tool) => [tool.name, tool]))

    const diag = await tools.get('clip_diagnostics').execute({ projectId: 'proj_relink_exec' }, execSession)
    const drifted = diag.issues.find((i) => i.mediaId === 'm_voice')
    assert.equal(drifted.reason, 'source_drifted')
    assert.equal(drifted.relinkGuidance.requiresAllowVersionUpdate, true)
    assert.ok(drifted.relinkGuidance.suggestedOperation)

    const edited = await tools.get('clip_edit').execute({
      projectId: 'proj_relink_exec',
      baseRevision: diag.revision,
      description: 'Apply suggested relink operation',
      operations: [drifted.relinkGuidance.suggestedOperation],
    }, execSession)
    assert.equal(edited.revision, diag.revision + 1)
    assert.equal(edited.results[0].relinked, true)
    assert.equal(edited.results[0].versionUpdated, true)

    await assert.rejects(
      () => tools.get('clip_snapshot').execute({ projectId: 'proj_relink_exec', times: [0.5] }, execSession),
      (err) => err.code === 'media_missing'
        && err.message.includes('m_frame_missing')
        && err.message.includes('clip_diagnostics'),
    )
  })
})
