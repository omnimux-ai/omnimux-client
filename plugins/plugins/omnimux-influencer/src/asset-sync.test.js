import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { describe, it } from 'node:test'
import { apply as applyInfluencer } from './index.js'
import {
  ASSET_NAME_MAX,
  buildCharacterAssetName,
  buildNameCandidates,
  characterAssetSourceKey,
  clampUtf16Safe,
  createCharacterAssetSync,
} from './asset-sync.js'

const VALID_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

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

function buildIsolatedHarness(tmpRoot, assetLibraryImpl) {
  const services = {
    identity: { status: async () => ({ logged_in: true, base_url: 'https://omnimux.ai' }) },
    modelCatalog: {
      list: () => ({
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
        video: [],
        text: [],
        defaults: { image: 'gpt-image-2.6' },
      }),
    },
    hubEvents: { emit: () => {} },
    imageGenerate: {
      execute: async (req) => {
        writeFileSync(req.dest, VALID_PNG_BYTES)
        return { mode: 'live', taskId: 'upstream_unit', dest: req.dest }
      },
    },
    ...(assetLibraryImpl !== undefined ? { assetLibrary: assetLibraryImpl } : {}),
  }

  const ctx = {
    tools: { register: () => () => {} },
    webServer: { register: () => () => {} },
    systemPrompt: { section: () => () => {} },
    skills: { registerProvider: () => () => {} },
    get: (name) => services[name],
    inject: () => {},
    effect: (fn) => (typeof fn === 'function' ? fn() : () => {}),
    logger: { info: () => {}, warn: () => {}, error: () => {} },
  }

  return applyInfluencer(ctx, { home: join(tmpRoot, 'inf'), releaseChannel: 'development' }).service
}

describe('omnimux-influencer asset-sync unit & fault-isolation contracts', () => {
  it('builds safe UTF-16 character names and collision candidates across tiers', () => {
    const emojiPrompt = '🌟'.repeat(30)
    const clampedEmoji = clampUtf16Safe(emojiPrompt, ASSET_NAME_MAX)
    assert.ok(clampedEmoji.length <= ASSET_NAME_MAX)
    assert.equal(clampedEmoji.endsWith('\ud83c'), false, 'must not split surrogate pair')

    const animalName = buildCharacterAssetName({
      meta: { tier: 'cats', selection: { animal_breed: ['cat_british_shorthair'], coat_color: ['coat_white'] } },
      task: { task_id: 'inf_abc123' },
      taxonomy: {
        categories: [
          { id: 'animal_breed', options: [{ id: 'cat_british_shorthair', label_en: 'British shorthair' }] },
          { id: 'coat_color', options: [{ id: 'coat_white', label_en: 'White' }] },
        ],
      },
      localeLabels: { 'British shorthair': '英国短毛猫', White: '白色' },
    })
    assert.equal(animalName, '猫咪角色 英国短毛猫 白色')

    const sanitized = buildCharacterAssetName({ explicitName: 'Hero / Look\u0007 Name   Extra' })
    assert.equal(sanitized, 'Hero Look Name Extra')

    const editFallback = buildCharacterAssetName({
      meta: { tier: 'normal', image_mode: 'edit', selection: {} },
      task: { task_id: 'inf_123456' },
    })
    assert.equal(editFallback, '参考角色 123456')

    const candidates = buildNameCandidates('角色 女性 成年 亚洲裔 超级长补充名称测试长度上限', 'inf_z9y8x7')
    assert.equal(candidates.length, 21)
    for (const c of candidates) {
      assert.ok(c.length <= ASSET_NAME_MAX, `candidate exceeded 40 chars: ${c.length}`)
    }
    assert.equal(characterAssetSourceKey('inf_xyz'), 'influencer:inf_xyz')
  })

  it('serializes concurrent saves for the same root task and retries name-conflict suffixes cleanly', async (t) => {
    const tmpRoot = mkdtempSync(join(tmpdir(), 'inf-sync-unit-'))
    t.after(() => rmWithRetry(tmpRoot))

    const sheetPath = join(tmpRoot, 'inf_root1.png')
    const mvPath = join(tmpRoot, 'inf_mv1.png')
    writeFileSync(sheetPath, VALID_PNG_BYTES)
    writeFileSync(mvPath, VALID_PNG_BYTES)

    const records = new Map([
      ['inf_root1', {
        id: 1,
        task_id: 'inf_root1',
        kind: 'sheet',
        status: 'SUCCESS',
        outputPath: sheetPath,
        properties: { input: JSON.stringify({ tier: 'normal', selection: { gender: ['female'] }, brief: '' }) },
      }],
      ['inf_mv1', {
        id: 2,
        task_id: 'inf_mv1',
        parent_task_id: 'inf_root1',
        kind: 'multiview',
        status: 'SUCCESS',
        outputPath: mvPath,
        properties: { input: JSON.stringify({ tier: 'normal' }) },
      }],
    ])

    const taskStore = {
      getTask: (id) => records.get(id) || null,
      listTasks: ({ parentTaskId } = {}) => [...records.values()].filter((r) => !parentTaskId || r.parent_task_id === parentTaskId),
      updateTask: (id, patch) => {
        const cur = records.get(id)
        const next = { ...cur, ...patch }
        records.set(id, next)
        return next
      },
    }

    const usedNames = new Set(['角色 女性'])
    const assets = []
    let createCalls = 0
    const mockAssetLib = {
      getAsset: (id) => assets.find((a) => a.id === id) || null,
      findBySource: (source) => assets.find((a) => a.source === source) || null,
      saveTypedAsset: async (payload) => {
        await new Promise((r) => setTimeout(r, 10))
        if (usedNames.has(payload.name)) {
          const err = new Error('an asset with this name already exists')
          err.code = 'name-conflict'
          throw err
        }
        createCalls += 1
        usedNames.add(payload.name)
        const asset = {
          id: `ast_${createCalls}`,
          ...payload,
          files: payload.files.map((f, idx) => ({
            id: `fil_${idx + 1}`,
            real_path: f.real_path,
            original_name: f.original_name || basename(f.real_path),
            kind: 'image',
          })),
        }
        assets.push(asset)
        return { asset }
      },
      attachFiles: async ({ assetId, files }) => {
        const asset = assets.find((a) => a.id === assetId)
        for (const f of files) {
          asset.files.push({ id: `fil_${asset.files.length + 1}`, real_path: f.real_path, original_name: f.original_name, kind: 'image' })
        }
        return { asset }
      },
    }

    const sync = createCharacterAssetSync({
      taskStore,
      getService: (n) => (n === 'assetLibrary' ? mockAssetLib : null),
      taxonomy: { categories: [{ id: 'gender', options: [{ id: 'female', label_en: 'Female' }] }] },
      localeLabels: { Female: '女性' },
    })

    const [a, b] = await Promise.all([
      sync.autoIngestTask(records.get('inf_root1')),
      sync.autoIngestTask(records.get('inf_mv1')),
    ])
    assert.equal(createCalls, 1, 'root lock serializes concurrent sheet + multiview saves')
    assert.equal(assets[0].name, '角色 女性 (2)', 'retries next suffix on name-conflict')
    assert.equal(assets[0].files.length, 2)
    assert.equal(a.asset.id, b.asset.id)
  })

  it('isolates missing or failing assetLibrary so completed character & multiview jobs stay SUCCESS', async (t) => {
    const tmpMissing = mkdtempSync(join(tmpdir(), 'inf-assets-missing-'))
    t.after(() => rmWithRetry(tmpMissing))
    const svcMissing = buildIsolatedHarness(tmpMissing, undefined)

    const resSheet = await svcMissing.generateCharacterSheet({ tier: 'normal', selection: { gender: ['male'] } })
    assert.equal(resSheet.status, 'SUCCESS')
    assert.equal(resSheet.assetId, '')
    assert.equal(existsSync(resSheet.outputPath), true)

    const resMv = await svcMissing.generateMultiView({ parentTaskId: resSheet.task_id })
    assert.equal(resMv.status, 'SUCCESS')
    assert.equal(resMv.assetId, '')

    const tmpFail = mkdtempSync(join(tmpdir(), 'inf-assets-fail-'))
    t.after(() => rmWithRetry(tmpFail))
    const svcFail = buildIsolatedHarness(tmpFail, {
      listAssets: async () => [],
      getAsset: () => null,
      findBySource: () => null,
      saveTypedAsset: async () => { throw new Error('EIO: simulated disk write error') },
    })

    const resFailSheet = await svcFail.generateCharacterSheet({ tier: 'normal', selection: { gender: ['female'] } })
    assert.equal(resFailSheet.status, 'SUCCESS')
    assert.equal(resFailSheet.assetId, '')
    assert.equal(existsSync(resFailSheet.outputPath), true)
  })
})
