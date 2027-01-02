import test from 'node:test'
import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, createFallbackDefineTool } from './index.js'
import { defaultCatalogDir } from './cloud-catalog.js'

/**
 * Copy the two files the tool path reads (manifest + index) from the shipped
 * catalog into a private directory under `root`. `saveToLocal` resolves every
 * row from `index.json`, so the page shards are never touched — and neither is
 * the shared shipped `<plugin>/cloud-catalog/.staging`, which sibling test
 * processes sweep concurrently (#3058).
 * @param {string} root
 * @returns {string}
 */
function makeTempCatalog(root) {
  const catalogDir = join(root, 'cloud-catalog')
  mkdirSync(catalogDir, { recursive: true })
  const shipped = defaultCatalogDir()
  for (const name of ['manifest.json', 'index.json']) {
    copyFileSync(join(shipped, name), join(catalogDir, name))
  }
  return catalogDir
}

test('omnimux-assets tools registration and execution', async (t) => {
  const tmp = mkdtempSync(join(tmpdir(), 'assets-tools-test-'))
  const prevHome = process.env.DSH_HOME
  process.env.DSH_HOME = tmp
  const catalogDir = makeTempCatalog(tmp)

  t.after(() => {
    if (prevHome !== undefined) process.env.DSH_HOME = prevHome
    else delete process.env.DSH_HOME
    rmSync(tmp, { recursive: true, force: true })
  })

  const registered = new Map()
  const mockCtx = {
    tools: {
      register(tool) {
        registered.set(tool.name, tool)
      },
    },
    systemPrompt: { section() {} },
  }

  apply(mockCtx, { catalogDir })

  assert.ok(registered.has('assets_list'), 'assets_list registered')
  assert.ok(registered.has('assets_search'), 'assets_search registered')
  assert.ok(registered.has('assets_get'), 'assets_get registered')
  assert.ok(registered.has('assets_upload'), 'assets_upload registered')
  assert.ok(registered.has('assets_create'), 'assets_create registered')
  assert.ok(registered.has('assets_update'), 'assets_update registered')
  assert.ok(registered.has('assets_delete'), 'assets_delete registered')
  assert.ok(registered.has('assets_cloud_save'), 'assets_cloud_save registered')

  // 1. Test assets_create
  const createTool = registered.get('assets_create')
  const createRes = await createTool.execute({
    name: '林晓',
    type: 'character',
    description: '短剧女主角，性格开朗',
    tags: ['主角', '女性'],
  })
  assert.equal(createRes.ok, true)
  assert.equal(createRes.asset.name, '林晓')
  assert.equal(createRes.asset.type, 'character')
  const assetId = createRes.asset.id

  // 2. Test assets_get
  const getTool = registered.get('assets_get')
  const getRes = await getTool.execute({ id: assetId })
  assert.ok(getRes && typeof getRes === 'object')
  assert.deepEqual(Object.keys(getRes), ['asset'])
  assert.equal(getRes.asset.id, assetId)
  assert.equal(getRes.asset.name, '林晓')
  await assert.rejects(
    async () => getTool.execute({ id: 123 }),
    (err) => {
      assert.equal(err.code, 'INVALID_ARGS')
      return true
    }
  )

  // 3. Test assets_search
  const searchTool = registered.get('assets_search')
  const searchRes = await searchTool.execute({ query: '林晓' })
  assert.equal(searchRes.assets.length, 1)
  assert.equal(searchRes.assets[0].id, assetId)

  // 4. Test assets_update
  const updateTool = registered.get('assets_update')
  const updateRes = await updateTool.execute({
    id: assetId,
    description: '短剧女主角，性格开朗温和',
    tags: ['主角', '女性', '都市'],
  })
  assert.equal(updateRes.ok, true)
  assert.equal(updateRes.asset.description, '短剧女主角，性格开朗温和')
  assert.deepEqual(updateRes.asset.tags, ['主角', '女性', '都市'])

  // 5. Test assets_delete without confirm
  const deleteTool = registered.get('assets_delete')
  await assert.rejects(
    async () => deleteTool.execute({ id: assetId, confirm: false }),
    { message: /confirm must be explicitly true/ }
  )

  // 6. Test assets_delete with confirm
  const deleteRes = await deleteTool.execute({ id: assetId, confirm: true })
  assert.equal(deleteRes.ok, true)
  assert.equal(deleteRes.id, assetId)
  assert.equal(deleteRes.deleted, true)

  // Verify it is gone
  await assert.rejects(
    async () => getTool.execute({ id: assetId }),
    { message: /no asset/ }
  )

  // 7. Test assets_cloud_save
  const cloudSaveTool = registered.get('assets_cloud_save')
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url) => {
    const isPng = String(url).includes('.png')
    return {
      ok: true,
      headers: { get: () => (isPng ? 'image/png' : 'audio/wav') },
      arrayBuffer: async () => new TextEncoder().encode(isPng ? 'mock-png' : 'mock-wav').buffer,
    }
  }

  try {
    const saveRes = await cloudSaveTool.execute({ id: 'character-fantasy-genrex-2908f54b4d8c' })
    assert.equal(saveRes.ok, true)
    assert.ok(saveRes.asset)
    assert.equal(saveRes.asset.name, 'Angel Influencer')
    assert.equal(saveRes.asset.source, 'cloud:character-fantasy-genrex-2908f54b4d8c')
    assert.ok(saveRes.asset.files.length >= 2, 'should download both cover image and audio media')

    // 8. Test assets_search with cloud fallback
    const cloudSearchRes = await searchTool.execute({ query: 'Greaser' })
    assert.ok(cloudSearchRes.cloud_assets?.length > 0, 'should return cloud matching assets when local has none')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('assets_cloud_save refuses a preview-only row without touching the staging sweep (#3058)', async (t) => {
  const tmp = mkdtempSync(join(tmpdir(), 'assets-tools-preview-save-'))
  const prevHome = process.env.DSH_HOME
  process.env.DSH_HOME = tmp
  // 本测试独占一份目录副本：探针与 handler 的暂存区都在其中，别的进程对
  // 随包目录的并发清扫永远扫不到它们（#3058 复测不再依赖时序运气）。
  const catalogDir = makeTempCatalog(tmp)
  const stagingRoot = join(catalogDir, '.staging')

  t.after(() => {
    if (prevHome !== undefined) process.env.DSH_HOME = prevHome
    else delete process.env.DSH_HOME
    rmSync(tmp, { recursive: true, force: true })
  })

  const registered = new Map()
  const mockCtx = {
    tools: {
      register(tool) {
        registered.set(tool.name, tool)
      },
    },
    systemPrompt: { section() {} },
  }
  apply(mockCtx, { catalogDir })
  const cloudSaveTool = registered.get('assets_cloud_save')
  const listTool = registered.get('assets_list')

  // 两个探针切片模拟「别的保存留下的过期残片」：空切片与超过 30 分钟的
  // 非空切片都会被裸清扫收走——它们还活着就证明清扫根本没跑，也就是
  // handler 对盘上其它 staging 保持了用户批准的 0 磁盘变更。
  const emptyProbe = join(stagingRoot, 'tools-test-sweep-empty')
  const staleProbe = join(stagingRoot, 'tools-test-sweep-stale')
  const seedProbes = () => {
    mkdirSync(emptyProbe, { recursive: true })
    mkdirSync(staleProbe, { recursive: true })
    writeFileSync(join(staleProbe, '.keep'), '')
    const old = new Date(Date.now() - 60 * 60 * 1000)
    utimesSync(staleProbe, old, old)
    utimesSync(join(staleProbe, '.keep'), old, old)
  }
  seedProbes()

  let fetches = 0
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => {
    fetches += 1
    return {
      ok: true,
      headers: { get: () => 'audio/mpeg' },
      arrayBuffer: async () => new TextEncoder().encode('mock-audio').buffer,
    }
  }

  try {
    // 1. preview-only 音色行：拒绝透传，且 0 fetch / 0 library.add / 0 staging 清扫。
    await assert.rejects(
      async () => cloudSaveTool.execute({ id: 'audio-voiceover-004a4873d762' }),
      (err) => {
        assert.equal(err.code, 'voice-preview-only')
        return true
      }
    )
    assert.equal(fetches, 0, '用途拒绝不得发出任何网络请求')
    const listRes = await listTool.execute({ scope: 'assets' })
    assert.equal(listRes.assets.length, 0, 'preview-only 行不得入库')
    assert.ok(existsSync(emptyProbe), '用途拒绝后 handler 不得再跑过期暂存切片清扫')
    assert.ok(existsSync(staleProbe), '用途拒绝后 handler 不得再跑过期暂存切片清扫')

    // 2. 真实错误的清理原逻辑不变：catalog-not-found 照常清扫掉探针切片。
    rmSync(emptyProbe, { recursive: true, force: true })
    rmSync(staleProbe, { recursive: true, force: true })
    seedProbes()
    await assert.rejects(
      async () => cloudSaveTool.execute({ id: 'no-such-cloud-asset' }),
      (err) => {
        assert.equal(err.code, 'catalog-not-found')
        return true
      }
    )
    assert.equal(existsSync(emptyProbe), false, '真实错误后仍应照常清理过期暂存切片')
    assert.equal(existsSync(staleProbe), false, '真实错误后仍应照常清理过期暂存切片')

    // 3. 普通保存路径的清扫原逻辑不变：成功后同样清扫探针切片。
    seedProbes()
    const saveRes = await cloudSaveTool.execute({ id: 'character-fantasy-genrex-2908f54b4d8c' })
    assert.equal(saveRes.ok, true)
    assert.ok(saveRes.asset, '普通保存应返回入库资产')
    assert.equal(existsSync(emptyProbe), false, '普通保存后仍应照常清理过期暂存切片')
    assert.equal(existsSync(staleProbe), false, '普通保存后仍应照常清理过期暂存切片')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('assets_get defineTool integration with host ToolRuntime', async (t) => {
  const hostToolsPath = '/Applications/DSH Desktop.app/Contents/Resources/app/node_modules/@deepseek-ai/dsh-tools/lib/index.js'
  const hostCordisPath = '/Applications/DSH Desktop.app/Contents/Resources/app/node_modules/@deepseek-ai/cordis/lib/index.js'

  const { existsSync } = await import('node:fs')
  if (!existsSync(hostToolsPath) || !existsSync(hostCordisPath)) {
    t.skip('Host @deepseek-ai/dsh-tools or @deepseek-ai/cordis not found in environment')
    return
  }

  const { ToolRuntime, ToolArgsError, defineTool } = await import(hostToolsPath)
  const { Context } = await import(hostCordisPath)

  const tmp = mkdtempSync(join(tmpdir(), 'assets-host-integration-test-'))
  const prevHome = process.env.DSH_HOME
  process.env.DSH_HOME = tmp

  t.after(() => {
    if (prevHome !== undefined) process.env.DSH_HOME = prevHome
    else delete process.env.DSH_HOME
    rmSync(tmp, { recursive: true, force: true })
  })

  const ctx = new Context()
  ctx.systemPrompt = { tools() {}, section() {}, getSectionOrder() { return 10 } }
  const runtime = new ToolRuntime(ctx)
  apply(ctx, { defineTool })

  const createTool = runtime.get('assets_create')
  const createRes = await createTool.execute({
    name: '测试资产',
    type: 'character',
    description: '用于契约验证的资产',
  })
  assert.equal(createRes.ok, true)
  const assetId = createRes.asset.id

  const getTool = runtime.get('assets_get')
  assert.ok(getTool, 'assets_get should be registered in ToolRuntime')

  // 1. 传入合法的 { id } 能正确返回 { asset }
  const validRes = await getTool.execute({ id: assetId })
  assert.ok(validRes.asset)
  assert.deepEqual(Object.keys(validRes), ['asset'])
  assert.equal(validRes.asset.id, assetId)
  assert.equal(validRes.asset.name, '测试资产')

  // 2. 传入非 string 的非法参数（如 { id: 123 }）时，真实 ToolRuntime 抛出 ToolArgsError（INVALID_ARGS）
  await assert.rejects(
    async () => getTool.execute({ id: 123 }),
    (err) => {
      assert.ok(err instanceof ToolArgsError, 'should be instance of ToolArgsError')
      assert.equal(err.name, 'ToolArgsError')
      assert.equal(err.code, 'INVALID_ARGS')
      return true
    }
  )

  // 3. 验证通过 ToolRuntime.execute 调度非法参数管道同样产出 INVALID_ARGS 错误
  const execRes = await runtime.execute({
    callId: 'call_host_dsl_test',
    name: 'assets_get',
    arguments: { id: 123 },
    signal: new AbortController().signal,
  })
  assert.equal(execRes.isError, true)
  assert.equal(execRes.error?.info?.name, 'ToolArgsError')
  assert.equal(execRes.error?.info?.code, 'INVALID_ARGS')
})

test('fallback defineTool rejects unexpected extra properties with ToolArgsError (strict check)', async () => {
  const fallbackDefineTool = createFallbackDefineTool()
  const dummyTool = fallbackDefineTool({
    name: 'test_strict_tool',
    description: 'Test strict properties check in fallback defineTool',
    parameters: {
      id: { type: 'string', required: true, description: 'Identifier' },
    },
    async execute(args) {
      return { success: true, id: args.id }
    },
  })

  // 1. 合法入参顺利通过
  const validRes = await dummyTool.execute({ id: 'valid_id' })
  assert.deepEqual(validRes, { success: true, id: 'valid_id' })

  // 2. 传入非法多余属性 { id: 'x', extra: true } 会被拒绝并抛出 ToolArgsError
  await assert.rejects(
    async () => dummyTool.execute({ id: 'x', extra: true }),
    (err) => {
      assert.equal(err.name, 'ToolArgsError')
      assert.equal(err.code, 'INVALID_ARGS')
      assert.ok(Array.isArray(err.violations))
      assert.ok(err.violations.some((v) => v.includes('unexpected extra property "extra"')))
      return true
    }
  )

  // 3. 缺失必填字段也会被拒绝
  await assert.rejects(
    async () => dummyTool.execute({}),
    (err) => {
      assert.equal(err.name, 'ToolArgsError')
      assert.equal(err.code, 'INVALID_ARGS')
      return true
    }
  )
})

test('assets_create({ artifact_id }) promotes artifacts idempotently, emits one create event, and rejects missing artifacts', async (t) => {
  const tmp = mkdtempSync(join(tmpdir(), 'assets-tool-promote-'))
  const catalogDir = makeTempCatalog(tmp)
  const prevHome = process.env.DSH_HOME
  process.env.DSH_HOME = tmp
  t.after(() => {
    if (prevHome !== undefined) process.env.DSH_HOME = prevHome
    else delete process.env.DSH_HOME
    rmSync(tmp, { recursive: true, force: true })
  })

  const sourceImg = join(tmp, 'generated-scene.png')
  writeFileSync(sourceImg, 'png-payload-bytes')

  const registered = new Map()
  const events = []
  const mockCtx = {
    tools: {
      register(tool) {
        registered.set(tool.name, tool)
      },
    },
    get(key) {
      if (key === 'hubEvents') {
        return { emit(evt) { events.push(evt) } }
      }
      return undefined
    },
    systemPrompt: { section() {} },
  }

  apply(mockCtx, { catalogDir })

  const uploadTool = registered.get('assets_upload')
  const createTool = registered.get('assets_create')
  assert.ok(uploadTool && createTool)

  const uploaded = await uploadTool.execute({
    path: sourceImg,
    agent: 'test-artist',
    title: 'Sunset Plaza',
  })
  const artifactId = uploaded?.artifact?.id
  assert.ok(artifactId)

  // First call with artifact_id (omitting name) creates library asset & emits 1 create event.
  const promoted1 = await createTool.execute({ artifact_id: artifactId })
  assert.equal(promoted1.ok, true)
  assert.equal(promoted1.already_promoted, undefined)
  assert.equal(promoted1.asset.name, 'Sunset Plaza')
  const createEventsAfterFirst = events.filter(
    (e) => e.type === 'omnimux:assets:changed' && e.payload?.op === 'create' && e.payload?.ids?.includes(promoted1.asset.id),
  )
  assert.equal(createEventsAfterFirst.length, 1)

  // Repeat call is idempotent and emits zero duplicate create events.
  const promoted2 = await createTool.execute({ artifact_id: artifactId })
  assert.equal(promoted2.ok, true)
  assert.equal(promoted2.already_promoted, true)
  assert.equal(promoted2.asset.id, promoted1.asset.id)
  const createEventsAfterSecond = events.filter(
    (e) => e.type === 'omnimux:assets:changed' && e.payload?.op === 'create' && e.payload?.ids?.includes(promoted1.asset.id),
  )
  assert.equal(createEventsAfterSecond.length, 1)

  // Unknown artifact_id rejects with explicit artifact-not-found error.
  await assert.rejects(
    () => createTool.execute({ artifact_id: 'art_does_not_exist' }),
    (err) => err?.code === 'artifact-not-found',
  )
})

test('assets_search browses cloud-only material/hook videos without query or local leakage', async (t) => {
  const tmp = mkdtempSync(join(tmpdir(), 'assets-cloud-hooks-test-'))
  const catalogDir = makeTempCatalog(tmp)
  const prevHome = process.env.DSH_HOME
  process.env.DSH_HOME = tmp
  t.after(() => {
    if (prevHome !== undefined) process.env.DSH_HOME = prevHome
    else delete process.env.DSH_HOME
    rmSync(tmp, { recursive: true, force: true })
  })

  const registered = new Map()
  apply({
    tools: { register: (tool) => registered.set(tool.name, tool) },
    systemPrompt: { section() {} },
  }, { catalogDir })

  const createTool = registered.get('assets_create')
  const searchTool = registered.get('assets_search')
  assert.ok(createTool && searchTool)

  // Seed an unrelated local character so cloud-only category filtering cannot leak it.
  await createTool.execute({ name: 'Local Char', type: 'character', description: 'local only' })

  assert.notEqual(searchTool.parameters.properties.query.required, true)
  const page1 = await searchTool.execute({
    type: 'material',
    sub_category: 'hook',
    media_type: 'video',
    include_cloud: true,
    limit: 5,
    offset: 0,
    include_facets: true,
  })
  assert.deepEqual(page1.assets, [])
  assert.equal(page1.cloud_assets.length, 5)
  assert.ok(page1.cloud_total > 100)
  assert.ok(page1.cloud_assets.every((row) => row.category === 'material' && row.sub_category === 'hook' && row.media_type === 'video'))
  assert.ok(Array.isArray(page1.cloud_facets?.categories) && page1.cloud_facets.categories.some((c) => c.id === 'material'))
  assert.ok(Array.isArray(page1.cloud_facets?.subCategories) && page1.cloud_facets.subCategories.some((c) => c.id === 'hook'))

  const page2 = await searchTool.execute({
    type: 'material',
    sub_category: 'hook',
    media_type: 'video',
    include_cloud: true,
    limit: 5,
    offset: 5,
  })
  assert.equal(page2.cloud_assets.length, 5)
  assert.notEqual(page2.cloud_assets[0].id, page1.cloud_assets[0].id)

  const localOnly = await searchTool.execute({
    query: 'definitely-missing-local',
    include_cloud: false,
  })
  assert.deepEqual(localOnly.assets, [])
  assert.equal(localOnly.cloud_assets, undefined)
  assert.equal(localOnly.cloud_total, undefined)

  const subCatOnly = await searchTool.execute({
    sub_category: 'hook',
    media_type: 'video',
    limit: 3,
  })
  assert.deepEqual(subCatOnly.assets, [])
  assert.equal(subCatOnly.cloud_assets.length, 3)

  // Missing catalog triggers explicit cloud_error when cloud-only filters or facets are requested.
  const brokenCatalog = join(tmp, 'empty-catalog')
  mkdirSync(brokenCatalog, { recursive: true })
  const brokenRegistered = new Map()
  apply({
    tools: { register: (tool) => brokenRegistered.set(tool.name, tool) },
    systemPrompt: { section() {} },
  }, { catalogDir: brokenCatalog })
  const brokenSearch = brokenRegistered.get('assets_search')
  const brokenRes = await brokenSearch.execute({ sub_category: 'hook', media_type: 'video' })
  assert.deepEqual(brokenRes.assets, [])
  assert.equal(brokenRes.cloud_total, 0)
  assert.ok(brokenRes.cloud_error && brokenRes.cloud_error.length > 0)
})

test('assets_search supplements cloud assets when local matches < limit, supports Chinese bilingual search, auto-facets on empty, and exposes assetLibrary.searchAssets', async (t) => {
  const tmp = mkdtempSync(join(tmpdir(), 'assets-supplement-test-'))
  const catalogDir = makeTempCatalog(tmp)
  const prevHome = process.env.DSH_HOME
  process.env.DSH_HOME = tmp
  t.after(() => {
    if (prevHome !== undefined) process.env.DSH_HOME = prevHome
    else delete process.env.DSH_HOME
    rmSync(tmp, { recursive: true, force: true })
  })

  const registered = new Map()
  const provided = new Map()
  apply({
    tools: { register: (tool) => registered.set(tool.name, tool) },
    provide: (name, api) => provided.set(name, api),
    systemPrompt: { section() {} },
  }, { catalogDir })

  const createTool = registered.get('assets_create')
  const searchTool = registered.get('assets_search')
  const assetLibrary = provided.get('assetLibrary')
  assert.equal(typeof assetLibrary?.searchAssets, 'function')

  // Seed 1 local asset matching 'cyberpunk'
  await createTool.execute({
    name: 'Local Cyberpunk Hero',
    type: 'character',
    description: 'local neon hero character',
    tags: ['cyberpunk'],
  })

  // 1 local match < limit 10 must STILL supplement with bundled cloud assets
  const supplemented = await searchTool.execute({ query: '赛博朋克', limit: 10 })
  assert.equal(supplemented.assets.length, 1)
  assert.ok(supplemented.cloud_assets?.length > 0, 'should supplement cloud assets when local < limit')
  assert.ok(supplemented.cloud_total > 0)

  // Seam returns equivalent structure
  const viaSeam = await assetLibrary.searchAssets({ query: '赛博朋克', limit: 5 })
  assert.equal(viaSeam.assets.length, 1)
  assert.ok(viaSeam.cloud_assets?.length > 0)

  // Explicit include_cloud: false skips cloud even when local matches < limit
  const localOnly = await searchTool.execute({ query: '赛博朋克', limit: 10, include_cloud: false })
  assert.equal(localOnly.assets.length, 1)
  assert.equal(localOnly.cloud_assets, undefined)
  assert.equal(localOnly.cloud_total, undefined)

  // Zero-hit query auto-populates cloud_facets
  const zeroHit = await searchTool.execute({ query: 'zzzz-no-such-asset-token-98765' })
  assert.deepEqual(zeroHit.assets, [])
  assert.equal(zeroHit.cloud_total, 0)
  assert.ok(zeroHit.cloud_facets?.categories?.length > 0)
})

function collectNonLosslessJsonPaths(value, path = '$', seen = new Set(), issues = []) {
  if (value === undefined) {
    issues.push(`${path}: undefined`)
    return issues
  }
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return issues
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) issues.push(`${path}: ${String(value)}`)
    else if (Object.is(value, -0)) issues.push(`${path}: -0`)
    return issues
  }
  if (typeof value === 'bigint' || typeof value === 'function' || typeof value === 'symbol') {
    issues.push(`${path}: ${typeof value}`)
    return issues
  }
  if (typeof value !== 'object') {
    issues.push(`${path}: unsupported`)
    return issues
  }
  if (seen.has(value)) {
    issues.push(`${path}: circular`)
    return issues
  }
  seen.add(value)
  if (Array.isArray(value)) {
    let idx = 0
    for (const item of value) {
      collectNonLosslessJsonPaths(item, `${path}[${idx}]`, seen, issues)
      idx += 1
    }
  } else {
    const proto = Object.getPrototypeOf(value)
    if (proto !== Object.prototype && proto !== null) {
      issues.push(`${path}: non-plain-object`)
    }
    for (const [key, val] of Object.entries(value)) {
      if (val === undefined) {
        issues.push(`${path}.${key}: undefined-property`)
      } else {
        collectNonLosslessJsonPaths(val, `${path}.${key}`, seen, issues)
      }
    }
  }
  seen.delete(value)
  return issues
}

function assertLosslessJson(value, label) {
  const issues = collectNonLosslessJsonPaths(value)
  assert.deepEqual(issues, [], `${label} must be lossless JSON, found: ${issues.join(', ')}`)
}

test('assets_search returns lossless JSON when gateway snapshot items omit aliases and default_variant', async (t) => {
  const tmp = mkdtempSync(join(tmpdir(), 'assets-lossless-gateway-'))
  const prevHome = process.env.DSH_HOME
  process.env.DSH_HOME = tmp
  t.after(() => {
    if (prevHome !== undefined) process.env.DSH_HOME = prevHome
    else delete process.env.DSH_HOME
    rmSync(tmp, { recursive: true, force: true })
  })

  const origin = 'https://gateway.example'
  const assetsDir = join(tmp, 'omnimux', 'assets')
  mkdirSync(assetsDir, { recursive: true })
  writeFileSync(
    join(assetsDir, 'public-catalog.json'),
    JSON.stringify({
      origin,
      etag: '"scene-v1"',
      data: {
        version: 'a'.repeat(64),
        collections: [],
        categories: [
          {
            id: 'scene',
            zh: '场景',
            en: 'Scene',
            sub_categories: [{ id: 'city', zh: '城市街景', en: 'City' }],
          },
        ],
        items: [
          {
            id: 'scene-no-optional',
            revision: 'r1',
            category: 'scene',
            sub_category: 'city',
            sub_categories: ['city'],
            title_zh: '雨夜街景',
            media_type: 'image',
            media_url: 'https://cdn.example/scene/rainy-street.webp',
            variants: [],
            usages: ['preview', 'scene'],
            surfaces: ['desktop'],
          },
        ],
      },
    }),
  )

  const registered = new Map()
  apply({
    tools: { register: (tool) => registered.set(tool.name, tool) },
    systemPrompt: { section() {} },
  }, { catalogGatewayUrl: origin })

  const searchTool = registered.get('assets_search')
  const res = await searchTool.execute({
    include_cloud: true,
    include_facets: true,
    limit: 1,
    query: '',
    type: 'scene',
  })

  assertLosslessJson(res, 'assets_search gateway response')
  assert.equal(res.cloud_assets.length, 1)
  const firstItem = res.cloud_assets.at(0)
  assert.equal(firstItem.id, 'scene-no-optional')
  assert.equal(Object.hasOwn(firstItem, 'aliases'), false)
  assert.equal(Object.hasOwn(firstItem, 'default_variant'), false)
  assert.equal(res.cloud_total, 1)
})

test('all 8 omnimux-assets tools sanitize tool outputs to lossless JSON', async (t) => {
  const tmp = mkdtempSync(join(tmpdir(), 'assets-lossless-all-'))
  const prevHome = process.env.DSH_HOME
  process.env.DSH_HOME = tmp
  const catalogDir = makeTempCatalog(tmp)
  t.after(() => {
    if (prevHome !== undefined) process.env.DSH_HOME = prevHome
    else delete process.env.DSH_HOME
    rmSync(tmp, { recursive: true, force: true })
  })

  const registered = new Map()
  apply({
    tools: { register: (tool) => registered.set(tool.name, tool) },
    systemPrompt: { section() {} },
  }, { catalogDir })

  const sourceFile = join(tmp, 'sample.txt')
  writeFileSync(sourceFile, 'synthetic lossless asset sample')

  const createRes = await registered.get('assets_create').execute({
    name: '无损校验',
    type: 'scene',
    description: '用于验证全量工具返回可无损序列化',
    tags: ['test'],
  })
  assertLosslessJson(createRes, 'assets_create')
  const assetId = createRes.asset.id

  assertLosslessJson(await registered.get('assets_get').execute({ id: assetId }), 'assets_get')
  assertLosslessJson(await registered.get('assets_list').execute({ scope: 'assets' }), 'assets_list assets')
  assertLosslessJson(await registered.get('assets_list').execute({ scope: 'mappings' }), 'assets_list mappings')
  assertLosslessJson(await registered.get('assets_list').execute({ scope: 'artifacts' }), 'assets_list artifacts')
  assertLosslessJson(
    await registered.get('assets_search').execute({ include_cloud: true, include_facets: true, limit: 2, query: '', type: 'scene' }),
    'assets_search',
  )
  assertLosslessJson(
    await registered.get('assets_update').execute({ id: assetId, description: '已更新描述' }),
    'assets_update',
  )
  const uploadRes = await registered.get('assets_upload').execute({
    path: sourceFile,
    title: '上传样本',
    agent: 'test-agent',
  })
  assertLosslessJson(uploadRes, 'assets_upload')
  assertLosslessJson(
    await registered.get('assets_create').execute({ artifact_id: uploadRes.artifact.id, type: 'knowledge' }),
    'assets_create artifact promotion',
  )
  assertLosslessJson(
    await registered.get('assets_delete').execute({ id: assetId, confirm: true }),
    'assets_delete',
  )

  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url) => {
    const isPng = String(url).includes('.png')
    return {
      ok: true,
      headers: { get: () => (isPng ? 'image/png' : 'audio/wav') },
      arrayBuffer: async () => new TextEncoder().encode(isPng ? 'mock-png' : 'mock-wav').buffer,
    }
  }
  try {
    const saveRes = await registered.get('assets_cloud_save').execute({ id: 'character-fantasy-genrex-2908f54b4d8c' })
    assertLosslessJson(saveRes, 'assets_cloud_save')
    assert.equal(saveRes.ok, true)
  } finally {
    globalThis.fetch = originalFetch
  }

  const matrix = [
    { aliases: undefined, default_variant: undefined },
    { aliases: ['legacy-a'], default_variant: undefined },
    { aliases: undefined, default_variant: 'main' },
    { aliases: ['legacy-b'], default_variant: 'main' },
  ]
  for (const [idx, variant] of matrix.entries()) {
    const caseDir = join(tmp, `matrix-${idx}`)
    const caseAssetsDir = join(caseDir, 'omnimux', 'assets')
    mkdirSync(caseAssetsDir, { recursive: true })
    const item = {
      id: `item-${idx}`,
      revision: 'r1',
      category: 'scene',
      sub_category: 'city',
      sub_categories: ['city'],
      title_zh: `矩阵场景 ${idx}`,
      media_type: 'image',
      media_url: `https://cdn.example/scene/matrix-${idx}.webp`,
      variants: variant.default_variant ? [{ key: variant.default_variant, url: `https://cdn.example/scene/matrix-${idx}.webp`, format: 'webp' }] : [],
      usages: ['preview', 'scene'],
      surfaces: ['desktop'],
      ...(variant.aliases !== undefined ? { aliases: variant.aliases } : {}),
      ...(variant.default_variant !== undefined ? { default_variant: variant.default_variant } : {}),
    }
    writeFileSync(join(caseAssetsDir, 'public-catalog.json'), JSON.stringify({
      origin: 'https://gateway.example',
      etag: `"m-${idx}"`,
      data: {
        version: 'b'.repeat(64),
        collections: [],
        categories: [{ id: 'scene', zh: '场景', en: 'Scene', sub_categories: [{ id: 'city', zh: '城市', en: 'City' }] }],
        items: [item],
      },
    }))
    process.env.DSH_HOME = caseDir
    const caseTools = new Map()
    apply({
      tools: { register: (tool) => caseTools.set(tool.name, tool) },
      systemPrompt: { section() {} },
    }, { catalogGatewayUrl: 'https://gateway.example' })
    const searchRes = await caseTools.get('assets_search').execute({ include_cloud: true, type: 'scene', query: '' })
    assertLosslessJson(searchRes, `assets_search matrix-${idx}`)
    const first = searchRes.cloud_assets.at(0)
    assert.equal(Object.hasOwn(first, 'aliases'), variant.aliases !== undefined, `matrix-${idx} aliases own-property`)
    assert.equal(Object.hasOwn(first, 'default_variant'), variant.default_variant !== undefined, `matrix-${idx} default_variant own-property`)
  }
})

test('assets_manage_categories supports list/create/rename/delete with confirm guard and new category search/create', async (t) => {
  const tmp = mkdtempSync(join(tmpdir(), 'omnimux-assets-tool-cats-'))
  const prevHome = process.env.DSH_HOME
  process.env.DSH_HOME = tmp
  t.after(() => {
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
    rmSync(tmp, { recursive: true, force: true })
  })

  const registered = new Map()
  apply({
    tools: { register: (tool) => registered.set(tool.name, tool) },
    systemPrompt: { section() {} },
  })
  const manage = registered.get('assets_manage_categories')
  assert.ok(manage, 'assets_manage_categories must be registered')

  const list0 = await manage.execute({ action: 'list' })
  assert.equal(list0.categories.some((c) => c.id === 'costume' && c.zh === '服饰'), true)
  assert.equal(list0.categories.some((c) => c.id === 'knowledge' && c.zh === '提示词'), true)

  const created = await manage.execute({ action: 'create', name: '客户组' })
  assert.equal(created.ok, true)
  const catId = created.category.id

  const costumeAsset = await registered.get('assets_create').execute({ name: '风衣造型', type: 'costume' })
  assert.equal(costumeAsset.asset.type, 'costume')
  assert.equal(costumeAsset.asset.cite, '@服饰/风衣造型')

  const customAsset = await registered.get('assets_create').execute({ name: 'Logo规范', type: catId })
  assert.equal(customAsset.asset.type, catId)
  assert.equal(customAsset.asset.cite, '@客户组/Logo规范')

  const foundCostume = await registered.get('assets_search').execute({ type: 'costume', query: '风衣', include_cloud: false })
  assert.equal(foundCostume.assets.length, 1)

  const foundCustom = await registered.get('assets_search').execute({ type: catId, query: 'Logo', include_cloud: false })
  assert.equal(foundCustom.assets.length, 1)

  const renamed = await manage.execute({ action: 'rename', id: catId, name: 'VIP客户' })
  assert.equal(renamed.ok, true)
  assert.equal(renamed.category.name, 'VIP客户')

  await assert.rejects(
    () => manage.execute({ action: 'delete', id: catId }),
    (err) => err?.code === 'confirmation-required',
  )

  const deleted = await manage.execute({ action: 'delete', id: catId, confirm: true })
  assert.equal(deleted.ok, true)
  assert.equal(deleted.reassignedCount, 1)

  const fetched = await registered.get('assets_get').execute({ id: customAsset.asset.id })
  assert.equal(fetched.asset.type, 'custom')
  assert.equal(fetched.asset.cite, '@未分类/Logo规范')

  const missingCatSearch = await registered.get('assets_search').execute({ type: 'cat_deleted01', include_cloud: false })
  assert.deepEqual(missingCatSearch.assets, [])

  const offlineDir = join(tmp, 'offline-vehicle')
  const offlineAssetsDir = join(offlineDir, 'omnimux', 'assets')
  mkdirSync(offlineAssetsDir, { recursive: true })
  writeFileSync(join(offlineAssetsDir, 'library.json'), JSON.stringify({
    schema: 2,
    revision: 1,
    migrated_mappings: true,
    custom_categories: [],
    assets: [{
      id: 'ast_veh01',
      name: '赛博摩托',
      handle: '赛博摩托',
      type: 'vehicle',
      description: '离线动态云端分类回归',
      tags: [],
      files: [],
      cover_file_id: null,
      source: 'cloud:veh-1',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }],
  }))
  process.env.DSH_HOME = offlineDir
  const offlineTools = new Map()
  apply({
    tools: { register: (tool) => offlineTools.set(tool.name, tool) },
    systemPrompt: { section() {} },
  })
  const offlineVehicle = await offlineTools.get('assets_search').execute({ type: 'vehicle', include_cloud: false })
  assert.deepEqual(offlineVehicle.assets.map((a) => a.id), ['ast_veh01'])
})

test('assets_quick_prompts supports full CRUD, import/export, lossless JSON, and confirm guards', async (t) => {
  const tmp = mkdtempSync(join(tmpdir(), 'omnimux-assets-tool-qp-'))
  const prevHome = process.env.DSH_HOME
  process.env.DSH_HOME = tmp
  t.after(() => {
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
    rmSync(tmp, { recursive: true, force: true })
  })

  const registered = new Map()
  apply({
    tools: { register: (tool) => registered.set(tool.name, tool) },
    systemPrompt: { section() {} },
  })
  const qp = registered.get('assets_quick_prompts')
  assert.ok(qp, 'assets_quick_prompts must be registered')

  const list0 = await qp.execute({ action: 'list' })
  assertLosslessJson(list0, 'assets_quick_prompts list')
  assert.equal(list0.total, 4)
  assert.equal(typeof list0.items[0].preview, 'string')
  assert.equal('content' in list0.items[0], false, 'list defaults to compact summaries')

  const created = await qp.execute({
    action: 'upsert',
    title: '工具创建项',
    group: '研发',
    pinned: true,
    content: '检查 access_token 和 sk-test123 的脱敏逻辑。',
  })
  assertLosslessJson(created, 'assets_quick_prompts upsert')
  const id = created.item.id

  const fetched = await qp.execute({ action: 'get', id })
  assertLosslessJson(fetched, 'assets_quick_prompts get')
  assert.equal(fetched.item.content, '检查 access_token 和 sk-test123 的脱敏逻辑。')

  const toggled = await qp.execute({ action: 'toggle_pin', id, pinned: false })
  assert.equal(toggled.item.pinned, false)

  const moved = await qp.execute({ action: 'move', id, direction: 'up' })
  assert.equal(moved.ok, true)

  const uiRes = await qp.execute({ action: 'set_ui', collapsed: true })
  assert.equal(uiRes.ui.collapsed, true)
  const uiOpen = await qp.execute({ action: 'set_ui', collapsed: false })
  assert.equal(uiOpen.ui.collapsed, false)

  const exported = await qp.execute({ action: 'export' })
  assertLosslessJson(exported, 'assets_quick_prompts export')
  assert.equal(exported.items.length, 5)

  await assert.rejects(
    () => qp.execute({ action: 'delete', id }),
    (err) => err?.code === 'confirmation-required',
  )
  await assert.rejects(
    () => qp.execute({ action: 'import', mode: 'replace', data: [] }),
    (err) => err?.code === 'confirmation-required',
  )

  const merged = await qp.execute({
    action: 'import',
    mode: 'merge',
    data: [{ id: 'tool-imp-1', title: '合并项', group: '写作', pinned: false, content: '润色文字。' }],
  })
  assert.equal(merged.imported, 1)
  assert.equal(merged.total, 6)

  const deleted = await qp.execute({ action: 'delete', id, confirm: true })
  assert.equal(deleted.deleted, true)
  assert.equal(deleted.total, 5)

  const replaced = await qp.execute({
    action: 'import',
    mode: 'replace',
    confirm: true,
    data: [{ id: 'only-one', title: '唯一项', group: '通用', pinned: true, content: '保留内容。' }],
  })
  assert.equal(replaced.total, 1)
})

test('assets_search matches narrow Chinese e-commerce synonyms against shipped cloud catalog', async (t) => {
  const tmp = mkdtempSync(join(tmpdir(), 'assets-zh-synonym-test-'))
  const catalogDir = makeTempCatalog(tmp)
  const prevHome = process.env.DSH_HOME
  process.env.DSH_HOME = tmp
  t.after(() => {
    if (prevHome !== undefined) process.env.DSH_HOME = prevHome
    else delete process.env.DSH_HOME
    rmSync(tmp, { recursive: true, force: true })
  })

  const registered = new Map()
  apply({
    tools: { register: (tool) => registered.set(tool.name, tool) },
    provide: () => {},
    systemPrompt: { section() {} },
  }, { catalogDir })

  const searchTool = registered.get('assets_search')
  for (const term of ['玻尿酸', '茶室', '客厅', '降噪耳机', '暖光', '书房', '居家办公', '餐厅', '咖啡馆', '咖啡厅']) {
    const res = await searchTool.execute({ query: term, limit: 5, include_cloud: true })
    assert.ok(res.cloud_total > 0, `expected shipped cloud assets to match ${term}, got cloud_total=${res.cloud_total}`)
    assert.ok(res.cloud_assets?.length > 0, `expected non-empty cloud_assets for ${term}`)
  }

  const restaurantRes = await searchTool.execute({ query: '餐厅', limit: 5, include_cloud: true })
  for (const row of restaurantRes.cloud_assets) {
    const hay = [row.name, row.description, ...(Array.isArray(row.tags) ? row.tags : [])].filter(Boolean).join(' ')
    assert.match(hay, /restaurant/i, `expected 餐厅 cloud asset to match restaurant, got ${row.name}`)
    assert.doesNotMatch(hay, /\bcafe\b/i, `expected 餐厅 cloud asset not to match cafe, got ${row.name}`)
  }

  const cafeRes = await searchTool.execute({ query: '咖啡馆', limit: 15, include_cloud: true })
  assert.ok(cafeRes.cloud_total > 0 && cafeRes.cloud_total < 30, `expected focused 咖啡馆 cloud assets, got ${cafeRes.cloud_total}`)
  for (const row of cafeRes.cloud_assets) {
    const hay = [row.name, row.description, ...(Array.isArray(row.tags) ? row.tags : [])].filter(Boolean).join(' ')
    assert.match(hay, /\b(?:cafe|coffee)\b|咖啡/i, `expected 咖啡馆 cloud asset to match cafe/coffee, got ${row.name}`)
  }

  const homeOfficeRes = await searchTool.execute({ query: '居家办公', limit: 5, include_cloud: true })
  assert.ok(homeOfficeRes.cloud_total > 0 && homeOfficeRes.cloud_total < 200, `expected focused 居家办公 cloud assets, got ${homeOfficeRes.cloud_total}`)
})
