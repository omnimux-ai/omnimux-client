import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { describe, it } from 'node:test'
import { apply as applyAssets } from '../../plugins/omnimux-assets/src/index.js'
import { defaultCatalogDir } from '../../plugins/omnimux-assets/src/cloud-catalog.js'
import { apply as applyInfluencer } from '../../plugins/omnimux-influencer/src/index.js'

const VALID_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)
const VALID_MP4_BYTES = Buffer.from('00000018667479706d703432000000006d70343269736f6d', 'hex')

function rmWithRetry(dir) {
  for (let i = 0; i < 4; i += 1) {
    try {
      rmSync(dir, { recursive: true, force: true })
      return
    } catch (err) {
      if (i === 3) throw err
    }
  }
}

function makeTempAssetsCatalog(root) {
  const catalogDir = join(root, 'cloud-catalog')
  mkdirSync(catalogDir, { recursive: true })
  const shipped = defaultCatalogDir()
  for (const file of ['manifest.json', 'index.json']) {
    copyFileSync(join(shipped, file), join(catalogDir, file))
  }
  return catalogDir
}

function buildLiveAssetsAndInfluencerHarness(tmpRoot) {
  const dshHome = join(tmpRoot, 'dsh-home')
  const prevHome = process.env.DSH_HOME
  process.env.DSH_HOME = dshHome
  mkdirSync(dshHome, { recursive: true })

  const services = {}
  const tools = new Map()
  const emittedEvents = []
  const cloudCalls = []
  const uploadedFiles = []
  const tasks = new Map()
  let taskSeq = 0

  services.identity = { status: async () => ({ logged_in: true, base_url: 'https://omnimux.ai', id: 9 }) }
  services.hubEvents = { emit: (ev) => emittedEvents.push(ev) }
  services.omnimuxInfluencer = {
    getSiteBaseUrl: () => 'https://omnimux.ai',
    uploadLocalFile: async (filePath, opts) => {
      uploadedFiles.push({ filePath, opts })
      return { file_url: `https://cdn.example/uploads/${basename(filePath)}` }
    },
    createCharacter: async (body) => {
      cloudCalls.push({ kind: 'character', body })
      const taskId = `cloud_char_${++taskSeq}`
      const rec = {
        task_id: taskId,
        kind: 'character',
        status: 'succeeded',
        input: {
          tier: body.tier || 'normal',
          brief: body.brief || '云端角色',
        },
        artifacts: [{
          key: 'image',
          type: 'image',
          mime_type: 'image/png',
          content_url: `https://cdn.example/out/${taskId}.png`,
        }],
      }
      tasks.set(taskId, rec)
      return { task_id: taskId, status: 'queued', request_id: body.request_id }
    },
    createMultiView: async (parentTaskId, body) => {
      cloudCalls.push({ kind: 'multiview', parentTaskId, body })
      const taskId = `cloud_mv_${++taskSeq}`
      const rec = {
        task_id: taskId,
        parent_task_id: parentTaskId,
        kind: 'multiview',
        status: 'succeeded',
        artifacts: [{
          key: 'image',
          type: 'image',
          mime_type: 'image/png',
          content_url: `https://cdn.example/out/${taskId}.png`,
        }],
      }
      tasks.set(taskId, rec)
      return { task_id: taskId, status: 'queued', request_id: body.request_id }
    },
    createStyling: async (body) => {
      cloudCalls.push({ kind: 'styling', body })
      const taskId = `cloud_style_${++taskSeq}`
      const rec = {
        task_id: taskId,
        kind: 'styling',
        status: 'succeeded',
        input: {
          prompt: body.prompt || 'Lookbook Style',
        },
        artifacts: [{
          key: 'image',
          type: 'image',
          mime_type: 'image/png',
          content_url: `https://cdn.example/out/${taskId}.png`,
        }],
      }
      tasks.set(taskId, rec)
      return { task_id: taskId, status: 'queued', request_id: body.request_id }
    },
    createVideo: async (body) => {
      cloudCalls.push({ kind: 'video', body })
      const taskId = `cloud_vid_${++taskSeq}`
      const rec = {
        task_id: taskId,
        kind: 'video',
        status: 'succeeded',
        artifacts: [{
          key: 'video',
          type: 'video',
          mime_type: 'video/mp4',
          content_url: `https://cdn.example/out/${taskId}.mp4`,
        }],
      }
      tasks.set(taskId, rec)
      return { task_id: taskId, status: 'queued', request_id: body.request_id }
    },
    getTask: async (taskId) => tasks.get(taskId),
    getTaskArtifacts: async (taskId) => ({ artifacts: tasks.get(taskId)?.artifacts ?? [] }),
    downloadArtifact: async (url) => {
      const isVideo = url.endsWith('.mp4')
      return {
        buffer: isVideo ? VALID_MP4_BYTES : VALID_PNG_BYTES,
        contentType: isVideo ? 'video/mp4' : 'image/png',
        fileName: basename(url),
      }
    },
  }

  const makeCtx = () => ({
    provide: (name, val) => { services[name] = val },
    get: (name) => services[name],
    inject: (_deps, cb) => cb({
      webServer: { register: () => () => {} },
      skills: { registerProvider: () => () => {} },
      mediaResolver: { registerProvider: () => () => {} },
      get: (name) => services[name],
      effect: (fn) => (typeof fn === 'function' ? fn() : () => {}),
    }),
    tools: {
      register: (def) => {
        tools.set(def.name, def)
        return () => tools.delete(def.name)
      },
    },
    systemPrompt: { section: () => () => {} },
    effect: (fn) => (typeof fn === 'function' ? fn() : () => {}),
    logger: { info: () => {}, warn: () => {}, error: () => {} },
  })

  const catalogDir = makeTempAssetsCatalog(tmpRoot)
  applyAssets(makeCtx(), { catalogDir })

  const influencerHome = join(tmpRoot, 'influencer-home')
  const { service } = applyInfluencer(makeCtx(), {
    home: influencerHome,
    pollIntervalMs: 5,
  })

  return {
    service,
    tools,
    services,
    emittedEvents,
    cloudCalls,
    uploadedFiles,
    restoreEnv: () => {
      if (prevHome !== undefined) process.env.DSH_HOME = prevHome
      else delete process.env.DSH_HOME
    },
  }
}

describe('Cloud Character Studio -> real omnimux-assets Character Library integration', () => {
  it('auto-ingests character, multiview & styling sheets into real omnimux-assets, resolves preview uploads, and skips video auto-ingest', async (t) => {
    const tmpRoot = realpathSync(mkdtempSync(join(tmpdir(), 'inf-real-assets-')))
    const h = buildLiveAssetsAndInfluencerHarness(tmpRoot)
    t.after(() => {
      h.restoreEnv()
      rmWithRetry(tmpRoot)
    })

    // 1. Character 1 -> auto-saved to real omnimux-assets (type: 'character')
    const res1 = await h.tools.get('influencer_generate_character').execute({
      tier: 'normal',
      brief: '东方女性角色',
    })
    assert.equal(res1.task.status, 'succeeded')
    assert.ok(res1.task.assetId, 'root task records assetId')

    let chars = h.services.assetLibrary.listAssets({ type: 'character' })
    assert.equal(chars.length, 1)
    const char1 = chars[0]
    assert.equal(char1.id, res1.task.assetId)
    assert.equal(char1.source, `influencer:${res1.task.task_id}`)
    assert.equal(char1.name, '东方女性角色')
    assert.equal(char1.files.length, 1)
    assert.equal(existsSync(char1.files[0].real_path), true)

    // 2. Character 2 with identical brief -> disambiguated with (2)
    const res2 = await h.tools.get('influencer_generate_character').execute({
      tier: 'normal',
      brief: '东方女性角色',
    })
    assert.ok(res2.task.assetId && res2.task.assetId !== char1.id)
    assert.equal(h.services.assetLibrary.getAsset(res2.task.assetId).name, '东方女性角色 (2)')

    // 3. Asset preview reference uploads vault file via omnimuxInfluencer.uploadLocalFile
    const previewUrl = `/omnimux/assets/library/preview?id=${encodeURIComponent(char1.id)}&file=${encodeURIComponent(char1.cover.id)}`
    await assert.rejects(
      () => h.tools.get('influencer_generate_character').execute({ image_url: `${previewUrl}&path=nested.png` }),
      { code: 'invalid-input' },
    )
    const res3 = await h.tools.get('influencer_generate_character').execute({
      tier: 'normal',
      brief: 'Reference Edit Hero',
      image_url: previewUrl,
    })
    assert.equal(res3.task.status, 'succeeded')
    assert.equal(h.uploadedFiles[0].filePath, char1.files[0].real_path)

    // 4. Multiview attaches as 2nd file to Character 1 without duplicate asset
    const mv1 = await h.tools.get('influencer_generate_multiview').execute({ parentTaskId: res1.task.task_id })
    assert.equal(mv1.task.assetId, char1.id)
    const updatedChar1 = h.services.assetLibrary.getAsset(char1.id)
    assert.equal(updatedChar1.files.length, 2)
    assert.equal(updatedChar1.cover.id, char1.cover.id)

    // 5. Styling auto-ingests into character library
    const styleRes = await h.tools.get('influencer_generate_styling').execute({
      subject_images: [previewUrl],
      prompt: 'Winter Coat Look',
    })
    assert.ok(styleRes.task.assetId)
    assert.equal(h.services.assetLibrary.listAssets({ type: 'character' }).length, 4)

    // 6. Idempotent manual save & delete recovery
    const idemp = await h.tools.get('influencer_save_asset').execute({ taskId: res1.task.task_id })
    assert.equal(idemp.alreadySaved, true)
    assert.equal(h.services.assetLibrary.listAssets({ type: 'character' }).length, 4)

    await h.tools.get('assets_delete').execute({ id: char1.id, confirm: true })
    assert.equal(h.services.assetLibrary.listAssets({ type: 'character' }).length, 3)

    const restored = await h.tools.get('influencer_save_asset').execute({
      taskId: res1.task.task_id,
      name: '恢复角色',
    })
    assert.equal(restored.alreadySaved, false)
    assert.equal(restored.asset.name, '恢复角色')
    assert.equal(h.services.assetLibrary.listAssets({ type: 'character' }).length, 4)

    // 7. Motion video NEVER auto-ingests into Asset Library, but explicit influencer_save_asset works via 'custom'
    const motionRes = await h.tools.get('influencer_generate_motion').execute({
      mode: 'motion',
      image_urls: ['https://cdn.example/out/sheet.png'],
      video_url: 'https://cdn.example/driving.mp4',
      wait: true,
    })
    assert.equal(motionRes.task.status, 'succeeded')
    assert.equal(h.services.assetLibrary.listAssets({ type: 'character' }).length, 4)
    assert.equal(h.services.assetLibrary.listAssets({ type: 'custom' }).length, 0)

    const savedVideo = await h.tools.get('influencer_save_asset').execute({
      taskId: motionRes.task.task_id,
      name: '动作参考视频',
    })
    assert.equal(savedVideo.ok, true)
    assert.equal(savedVideo.asset.type, 'custom')
    assert.equal(existsSync(savedVideo.asset.files[0].real_path), true)
    assert.equal(h.services.assetLibrary.listAssets({ type: 'custom' }).length, 1)

    const motionRes2 = await h.tools.get('influencer_generate_motion').execute({
      mode: 'motion',
      image_urls: ['https://cdn.example/out/sheet.png'],
      video_url: 'https://cdn.example/driving.mp4',
      wait: true,
    })
    const savedMaterial = await h.tools.get('influencer_save_asset').execute({
      taskId: motionRes2.task.task_id,
      assetType: 'material',
      name: '兼容物料视频',
    })
    assert.equal(savedMaterial.ok, true)
    assert.equal(savedMaterial.asset.type, 'material')
    assert.equal(h.services.assetLibrary.listAssets({ type: 'material' }).length, 1)
    assert.equal(h.services.assetLibrary.listAssets({ type: 'custom' }).length, 1)

    const storedBytes = readFileSync(restored.asset.files[0].real_path)
    assert.equal(Buffer.compare(storedBytes, VALID_PNG_BYTES), 0)
    assert.equal(basename(restored.asset.files[0].original_name), `${res1.task.task_id}-sheet.png`)
  })
})
