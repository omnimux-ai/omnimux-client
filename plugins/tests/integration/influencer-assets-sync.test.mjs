import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
    } catch {
      // retry transient ENOTEMPTY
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
  const mediaCalls = []

  const catalog = {
    image: [{
      id: 'gpt-image-2.6',
      label: 'GPT Image 2.6',
      source: 'gateway',
      executionStatus: 'ready',
      operations: [
        { id: 'text_to_image', parameters: { resolution: { options: [{ value: '2k' }] } } },
        { id: 'image_to_image', parameters: { resolution: { options: [{ value: '2k' }] } } },
      ],
      inputCapability: {
        modalities: ['text', 'image'],
        referenceImages: { max: 16, allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp'], maxSizeMb: 20 },
      },
      channelGroups: [{ id: 'default', label: '标准版', default: true }],
    }],
    video: [{
      id: 'seedance-2-5',
      label: 'Seedance 2.5',
      source: 'gateway',
      executionStatus: 'ready',
      operations: [
        { id: 'first_frame', parameters: { aspectRatio: { options: [{ value: '9:16' }] }, resolution: { options: [{ value: '720p' }] }, duration: { options: [{ value: 5 }] } } },
      ],
      inputCapability: { modalities: ['text', 'image'], referenceImages: { min: 0, max: 1, allowedMimeTypes: ['image/png', 'image/jpeg', 'image/webp'], maxSizeMb: 20 } },
      channelGroups: [{ id: 'default', label: '标准版', default: true }],
    }],
    text: [],
    defaults: { image: 'gpt-image-2.6', video: 'seedance-2-5' },
  }

  services.identity = { status: async () => ({ logged_in: true, base_url: 'https://omnimux.ai' }) }
  services.modelCatalog = { list: () => catalog }
  services.hubEvents = { emit: (ev) => emittedEvents.push(ev) }
  services.imageGenerate = {
    execute: async (req) => {
      mediaCalls.push({ kind: 'image', req })
      writeFileSync(req.dest, VALID_PNG_BYTES)
      return { mode: 'live', taskId: `upstream_img_${mediaCalls.length}`, dest: req.dest }
    },
  }
  services.videoGenerate = {
    execute: async (req) => {
      mediaCalls.push({ kind: 'video', req })
      writeFileSync(req.dest, VALID_MP4_BYTES)
      return { mode: 'live', taskId: `upstream_vid_${mediaCalls.length}`, dest: req.dest }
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
    releaseChannel: 'development',
  })

  return {
    service,
    tools,
    services,
    emittedEvents,
    mediaCalls,
    restoreEnv: () => {
      if (prevHome !== undefined) process.env.DSH_HOME = prevHome
      else delete process.env.DSH_HOME
    },
  }
}

describe('Character Studio -> real omnimux-assets Character Library integration', () => {
  it('auto-ingests sheets, disambiguates duplicate names, attaches multiviews, supports preview reference round-trips & delete recovery', async (t) => {
    const tmpRoot = mkdtempSync(join(tmpdir(), 'inf-real-assets-'))
    const h = buildLiveAssetsAndInfluencerHarness(tmpRoot)
    t.after(() => {
      h.restoreEnv()
      rmWithRetry(tmpRoot)
    })

    // 1. Character 1 (empty brief) -> auto-saved to real omnimux-assets (type: 'character')
    const res1 = await h.tools.get('influencer_generate_character').execute({
      tier: 'normal',
      selection: { gender: ['female'], age: ['adult'], ethnicity_origin_base: ['east_asian'] },
      brief: '',
    })
    assert.equal(res1.task.status, 'SUCCESS')
    assert.ok(res1.task.assetId, 'root task records assetId')

    let chars = h.services.assetLibrary.listAssets({ type: 'character' })
    assert.equal(chars.length, 1)
    const char1 = chars[0]
    assert.equal(char1.id, res1.task.assetId)
    assert.equal(char1.type, 'character')
    assert.equal(char1.source, `influencer:${res1.task.task_id}`)
    assert.equal(char1.name, '角色 女性 成年 亚洲裔')
    assert.equal(char1.files.length, 1)
    assert.equal(existsSync(char1.files[0].real_path), true)
    assert.equal(
      h.emittedEvents.some((e) => e.type === 'omnimux:assets:changed' && e.payload?.op === 'create' && e.payload?.ids?.includes(char1.id)),
      true,
    )

    // 2. Character 2 with identical traits & empty brief -> disambiguated with (2), no name-conflict failure
    const res2 = await h.tools.get('influencer_generate_character').execute({
      tier: 'normal',
      selection: { gender: ['female'], age: ['adult'], ethnicity_origin_base: ['east_asian'] },
      brief: '',
    })
    assert.equal(res2.task.status, 'SUCCESS')
    assert.ok(res2.task.assetId && res2.task.assetId !== char1.id)
    chars = h.services.assetLibrary.listAssets({ type: 'character' })
    assert.equal(chars.length, 2)
    const char2 = h.services.assetLibrary.getAsset(res2.task.assetId)
    assert.equal(char2.name, '角色 女性 成年 亚洲裔 (2)')

    // 3. listReferences returns real /omnimux/assets/library/preview?id=...&file=... URLs, and reference round-trip resolves locally
    const refs = await h.service.listReferences()
    const libRef1 = refs.library.find((item) => item.id === char1.id)
    assert.ok(libRef1, 'Character 1 visible in listReferences().library')
    assert.equal(libRef1.url, `/omnimux/assets/library/preview?id=${encodeURIComponent(char1.id)}&file=${encodeURIComponent(char1.cover.id)}`)
    assert.equal(libRef1.mime, 'image/png')
    assert.equal(libRef1.sizeBytes, VALID_PNG_BYTES.length)

    // Reject sub-path inside asset preview reference
    assert.throws(
      () => h.service.uploads.resolveRefToLocalOrUrl(`${libRef1.url}&path=nested.png`),
      { code: 'invalid-input' },
    )

    const res3 = await h.tools.get('influencer_generate_character').execute({
      tier: 'normal',
      selection: { gender: ['female'] },
      referenceImage: libRef1.url,
    })
    assert.equal(res3.task.status, 'SUCCESS')
    const editCall = h.mediaCalls[2]
    assert.equal(editCall.req.operation, 'image_to_image')
    assert.equal(editCall.req.references[0].pathOrUrl, char1.files[0].real_path, 'resolves preview URL straight to vault file')
    chars = h.services.assetLibrary.listAssets({ type: 'character' })
    assert.equal(chars.length, 3)

    // 4. Multiview on Character 1 attaches as 2nd file without replacing cover
    const evBeforeUpdate = h.emittedEvents.length
    const mv1 = await h.tools.get('influencer_generate_multiview').execute({ parentTaskId: res1.task.task_id })
    assert.equal(mv1.task.status, 'SUCCESS')
    assert.equal(mv1.task.assetId, char1.id)

    chars = h.services.assetLibrary.listAssets({ type: 'character' })
    assert.equal(chars.length, 3, 'multiview does not create a duplicate character asset')
    const updatedChar1 = h.services.assetLibrary.getAsset(char1.id)
    assert.equal(updatedChar1.files.length, 2)
    assert.equal(updatedChar1.cover.id, char1.cover.id, 'portrait sheet remains primary cover')
    assert.equal(
      h.emittedEvents.slice(evBeforeUpdate).some((e) => e.type === 'omnimux:assets:changed' && e.payload?.op === 'update' && e.payload?.ids?.includes(char1.id)),
      true,
    )

    // 5. Idempotent manual saves (on both root task and multiview task) do not duplicate; delete -> manual re-save restores both files
    const manualRoot = await h.tools.get('influencer_save_asset').execute({ target: 'asset_library', taskId: res1.task.task_id })
    assert.equal(manualRoot.alreadySaved, true)
    assert.equal(h.services.assetLibrary.listAssets({ type: 'character' }).length, 3)

    const manualMv = await h.tools.get('influencer_save_asset').execute({ target: 'asset_library', taskId: mv1.task.task_id })
    assert.equal(manualMv.alreadySaved, true)
    assert.equal(manualMv.asset.id, char1.id)
    assert.equal(h.services.assetLibrary.listAssets({ type: 'character' }).length, 3)

    await h.tools.get('assets_delete').execute({ id: char1.id, confirm: true })
    assert.equal(h.services.assetLibrary.listAssets({ type: 'character' }).length, 2)

    const recreated = await h.tools.get('influencer_save_asset').execute({
      target: 'asset_library',
      taskId: res1.task.task_id,
      name: '恢复角色',
    })
    assert.equal(recreated.alreadySaved, false)
    assert.equal(recreated.asset.name, '恢复角色')
    assert.equal(recreated.asset.files.length, 2, 'recreated asset includes both portrait and multiview')
    assert.equal(h.service.getTask(res1.task.task_id).task.assetId, recreated.asset.id)
    assert.equal(h.services.assetLibrary.listAssets({ type: 'character' }).length, 3)

    // 6. Motion video generation MUST NOT auto-ingest into Character Library
    const motionRes = await h.tools.get('influencer_generate_motion').execute({
      mode: 'motion',
      characterUrls: [res2.task.outputUrl],
      prompt: '@image 1 waves cleanly',
    })
    assert.equal(motionRes.task.status, 'SUCCESS')
    assert.equal(h.services.assetLibrary.listAssets({ type: 'character' }).length, 3)

    // Bidirectional file verification: materialized vault bytes match PNG payload & preserve role names
    const storedBytes = readFileSync(recreated.asset.files[0].real_path)
    assert.equal(Buffer.compare(storedBytes, VALID_PNG_BYTES), 0)
    assert.equal(basename(recreated.asset.files[0].original_name), `${res1.task.task_id}-sheet.png`)
    assert.equal(basename(recreated.asset.files[1].original_name), `${mv1.task.task_id}-multiview.png`)
  })
})
