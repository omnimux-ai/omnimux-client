import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { describe, it } from 'node:test'
import { buildNameCandidates, createCloudAssetSync } from './asset-sync.js'

const PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

function createMockAssetLibrary() {
  const assets = new Map()
  let seq = 0
  return {
    assets,
    findBySource(sourceKey) {
      for (const a of assets.values()) {
        if (a.source === sourceKey && Array.isArray(a.files) && a.files.length > 0) return a
      }
      return null
    },
    getAsset(id) {
      return assets.get(id) || null
    },
    async saveTypedAsset(input) {
      for (const existing of assets.values()) {
        if (existing.name === input.name) {
          const err = new Error('name-conflict')
          err.code = 'name-conflict'
          throw err
        }
      }
      const id = `asset_${++seq}`
      const record = {
        id,
        type: input.type,
        name: input.name,
        description: input.description,
        tags: input.tags,
        source: input.source,
        files: (input.files || []).map((f, idx) => ({ id: `${id}_f${idx}`, ...f })),
      }
      record.cover = record.files[0]
      assets.set(id, record)
      return { asset: record, filesAttached: true }
    },
    async attachFiles({ assetId, files }) {
      const existing = assets.get(assetId)
      if (!existing) throw new Error('asset not found')
      const added = files.map((f, idx) => ({ id: `${assetId}_f${existing.files.length + idx}`, ...f }))
      existing.files = [...existing.files, ...added]
      return { asset: existing }
    },
  }
}

describe('createCloudAssetSync', () => {
  it('downloads character sheet, attaches multiview to root asset, and handles idempotency & name conflicts', async (t) => {
    const cacheDir = mkdtempSync(join(tmpdir(), 'inf-asset-sync-'))
    t.after(() => rmSync(cacheDir, { recursive: true, force: true }))

    const lib = createMockAssetLibrary()
    let downloadCalls = 0
    const api = {
      async getTask(taskId) {
        if (taskId === 'task_mv1') {
          return {
            task_id: 'task_mv1',
            kind: 'multiview',
            parent_task_id: 'task_char1',
            status: 'succeeded',
            artifacts: [{ key: 'image', type: 'image', mime_type: 'image/png', content_url: 'https://cdn.example/mv1.png' }],
          }
        }
        if (taskId === 'task_up_vid1') {
          return {
            task_id: 'task_up_vid1',
            kind: 'video_upscale',
            status: 'succeeded',
            artifacts: [{ key: 'video', type: 'video', mime_type: 'video/mp4', content_url: 'https://cdn.example/up_vid1.mp4' }],
          }
        }
        return {
          task_id: taskId,
          kind: 'character',
          status: 'succeeded',
          input: {
            tier: 'normal',
            brief: 'Cyberpunk Hero',
          },
          artifacts: [{ key: 'image', type: 'image', mime_type: 'image/png', content_url: `https://cdn.example/${taskId}.png` }],
        }
      },
      async downloadArtifact(url) {
        downloadCalls += 1
        if (String(url || '').endsWith('.mp4')) {
          return {
            buffer: Buffer.from('00000018667479706d703432000000006d70343269736f6d', 'hex'),
            contentType: 'video/mp4',
            fileName: basename(url),
          }
        }
        return { buffer: PNG_BYTES, contentType: 'image/png', fileName: basename(url) }
      },
    }

    const serviceMap = new Map([
      ['assetLibrary', lib],
      ['omnimuxInfluencer', api],
    ])
    const sync = createCloudAssetSync({ getService: (name) => serviceMap.get(name), cacheDir })

    // 1. Auto-ingest character sheet using real TaskArtifactDto content_url
    const first = await sync.autoIngestCloudTask({
      task_id: 'task_char1',
      kind: 'character',
      status: 'succeeded',
      input: { tier: 'normal', brief: 'Cyberpunk Hero' },
      artifacts: [{ key: 'image', type: 'image', mime_type: 'image/png', content_url: 'https://cdn.example/task_char1.png' }],
    })
    assert.equal(first.ok, true)
    assert.equal(first.alreadySaved, false)
    assert.equal(first.asset.type, 'character')
    assert.equal(first.asset.name, 'Cyberpunk Hero')
    assert.equal(first.asset.files.length, 1)
    assert.equal(basename(first.asset.files[0].original_name), 'task_char1-sheet.png')
    assert.equal(Buffer.compare(readFileSync(first.asset.files[0].real_path), PNG_BYTES), 0)

    // 2. Idempotent re-sync does not re-download
    const downloadsBefore = downloadCalls
    const repeat = await sync.syncCloudArtifact({ taskId: 'task_char1' })
    assert.equal(repeat.alreadySaved, true)
    assert.equal(downloadCalls, downloadsBefore)

    // 3. Multiview attaches as 2nd file to root character asset without replacing cover
    const mv = await sync.autoIngestCloudTask({
      task_id: 'task_mv1',
      parent_task_id: 'task_char1',
      kind: 'multiview',
      status: 'succeeded',
      artifacts: [{ key: 'image', type: 'image', mime_type: 'image/png', content_url: 'https://cdn.example/mv1.png' }],
    })
    assert.equal(mv.asset.id, first.asset.id)
    assert.equal(mv.asset.files.length, 2)
    assert.equal(basename(mv.asset.files[1].original_name), 'task_mv1-multiview.png')
    assert.equal(lib.assets.size, 1)

    // 4. Duplicate brief disambiguates name cleanly
    const second = await sync.autoIngestCloudTask({
      task_id: 'task_char2',
      kind: 'character',
      status: 'succeeded',
      input: { tier: 'normal', brief: 'Cyberpunk Hero' },
      artifacts: [{ key: 'image', type: 'image', mime_type: 'image/png', content_url: 'https://cdn.example/task_char2.png' }],
    })
    assert.equal(second.asset.name, 'Cyberpunk Hero (2)')
    assert.equal(lib.assets.size, 2)

    // 5. Styling auto-ingests; motion/video NEVER auto-ingests
    const styling = await sync.autoIngestCloudTask({
      task_id: 'task_style1',
      kind: 'styling',
      status: 'succeeded',
      artifacts: [{ key: 'image', type: 'image', mime_type: 'image/png', content_url: 'https://cdn.example/style1.png' }],
    })
    assert.equal(styling.ok, true)
    assert.equal(lib.assets.size, 3)

    const motionSkip = await sync.autoIngestCloudTask({
      task_id: 'task_vid1',
      kind: 'video',
      status: 'succeeded',
      artifacts: [{ key: 'video', type: 'video', mime_type: 'video/mp4', content_url: 'https://cdn.example/vid1.mp4' }],
    })
    assert.equal(motionSkip, null)
    assert.equal(lib.assets.size, 3)

    // Explicit manual save works for videos too (normalizing to custom)
    const manualVid = await sync.syncCloudArtifact({
      taskId: 'task_vid1',
      kind: 'motion',
      videoUrl: 'https://cdn.example/vid1.mp4',
      name: 'Dance Clip',
    })
    assert.equal(manualVid.ok, true)
    assert.equal(manualVid.asset.type, 'custom')

    const legacyMaterialVid = await sync.syncCloudArtifact({
      taskId: 'task_vid2',
      kind: 'motion',
      videoUrl: 'https://cdn.example/vid2.mp4',
      assetType: 'material',
      name: 'Legacy Material Clip',
    })
    assert.equal(legacyMaterialVid.ok, true)
    assert.equal(legacyMaterialVid.asset.type, 'custom')

    const upscaledVid = await sync.syncCloudArtifact({
      taskId: 'task_up_vid1',
      name: 'Upscaled Video',
    })
    assert.equal(upscaledVid.ok, true)
    assert.equal(upscaledVid.asset.type, 'custom')
    assert.equal(upscaledVid.asset.cover.original_name, 'task_up_vid1-video.mp4')

    assert.ok(buildNameCandidates('Long'.repeat(20), 't1').every((c) => c.length <= 40))
  })

  it('falls back to attachFiles cleanly without ReferenceError when saveTypedAsset omits filesAttached and files', async (t) => {
    const cacheDir = mkdtempSync(join(tmpdir(), 'inf-asset-fallback-'))
    t.after(() => rmSync(cacheDir, { recursive: true, force: true }))

    const attachCalls = []
    const assets = new Map()
    const lib = {
      findBySource: () => null,
      getAsset: (id) => assets.get(id) || null,
      async saveTypedAsset(input) {
        const record = {
          id: 'asset_fallback_1',
          type: input.type,
          name: input.name,
          description: input.description,
          tags: input.tags,
          source: input.source,
          files: [],
        }
        assets.set(record.id, record)
        return { asset: record }
      },
      async attachFiles(payload) {
        attachCalls.push(payload)
        const rec = assets.get(payload.assetId)
        rec.files = payload.files.map((f, i) => ({ id: `f_${i}`, ...f }))
        return { asset: rec }
      },
    }
    const api = {
      async downloadArtifact() {
        return { buffer: PNG_BYTES, contentType: 'image/png', fileName: 'hero.png' }
      },
    }
    const sync = createCloudAssetSync({
      getService: (name) => (name === 'assetLibrary' ? lib : name === 'omnimuxInfluencer' ? api : null),
      cacheDir,
    })

    const res = await sync.syncCloudArtifact({
      taskId: 'task_fallback_1',
      kind: 'character',
      imageUrl: 'https://cdn.example/hero.png',
      name: 'Fallback Hero',
    })
    assert.equal(res.ok, true)
    assert.equal(res.alreadySaved, false)
    assert.equal(attachCalls.length, 1)
    assert.equal(attachCalls[0].assetId, 'asset_fallback_1')
    assert.match(basename(attachCalls[0].files[0].real_path), /^task_fallback_1-sheet-\d+-[0-9a-f]{8}\.png$/)
    assert.equal(res.asset.files.length, 1)
  })
})
