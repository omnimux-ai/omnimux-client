import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLibraryStore } from '../library.js'
import { resolveAssetsPaths } from '../paths.js'
import { createQuickPromptsStore, DEFAULT_SEED_ITEMS, sanitizeGroupFolderName, sanitizePromptFileName } from './store.js'

function createFixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'omnimux-qp-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const paths = resolveAssetsPaths({ homeDir: home })
  const events = []
  const library = createLibraryStore({ paths })
  const store = createQuickPromptsStore({
    library,
    paths,
    emitChanged: (op, asset) => events.push({ op, id: asset?.id, type: asset?.type }),
  })
  return { home, paths, library, store, events }
}

test('seeds 4 default prompts as standalone .md files under local knowledge category folders', async (t) => {
  const { library, store, paths } = createFixture(t)
  const initial = await store.load()
  assert.equal(initial.items.length, DEFAULT_SEED_ITEMS.length)
  assert.equal(initial.ui.collapsed, true)

  const knowledgeAssets = library.list({ type: 'knowledge' })
  assert.ok(knowledgeAssets.length >= 3, 'expected category folder assets for 通用 / 研发 / 排查')
  for (const item of initial.items) {
    assert.ok(item.assetId)
    assert.ok(item.fileName.endsWith('.md'))
    const doc = await library.readTextFile(item.assetId, item.fileId, item.fileName)
    assert.equal(doc.content, item.content)
  }
  assert.equal(existsSync(paths.quickPromptsFile), true)
})

test('supports upsert, title rename, cross-category move, empty folder pruning, pin, reorder, and delete', async (t) => {
  const { library, store } = createFixture(t)
  await store.load()

  const created = await store.upsertItem({
    title: '新分类提示词',
    group: '营销',
    pinned: true,
    content: '帮我提炼三条产品卖点。',
  })
  assert.equal(created.item.group, '营销')
  assert.equal(created.item.pinned, true)
  const oldAssetId = created.item.assetId
  const oldFileName = created.item.fileName

  // Rename within same category: new .md created, old .md removed
  const renamed = await store.upsertItem({
    id: created.item.id,
    title: '卖点提炼',
    group: '营销',
    pinned: true,
    content: '帮我提炼五条产品卖点。',
  })
  assert.notEqual(renamed.item.fileName, oldFileName)
  const entriesAfterRename = library.listFileEntries(oldAssetId, renamed.item.fileId, '')
  assert.deepEqual(entriesAfterRename.entries.map((e) => e.name), [renamed.item.fileName])

  // Move to another category: empty old category folder asset gets pruned
  const moved = await store.upsertItem({
    id: renamed.item.id,
    title: '卖点提炼',
    group: '商业',
    pinned: false,
    content: '帮我提炼五条核心卖点。',
  })
  assert.equal(moved.item.group, '商业')
  assert.equal(library.getView(oldAssetId), null, 'empty old group folder asset should be pruned')

  // Toggle pin & reorder & UI collapse
  const pinnedRes = await store.togglePin(moved.item.id, true)
  assert.equal(pinnedRes.item.pinned, true)
  const movedUp = await store.moveItem(moved.item.id, 'up')
  const movedIdx = movedUp.data.items.findIndex((x) => x.id === moved.item.id)
  assert.equal(movedIdx, movedUp.data.items.length - 2)
  const uiRes = await store.setUiState({ collapsed: true })
  assert.equal(uiRes.data.ui.collapsed, true)
  const uiExpanded = await store.setUiState({ collapsed: false })
  assert.equal(uiExpanded.data.ui.collapsed, false)
  assert.equal((await store.load()).ui.collapsed, false)
  const uiCollapsedAgain = await store.setUiState({ collapsed: true })
  assert.equal(uiCollapsedAgain.data.ui.collapsed, true)
  assert.equal((await store.load()).ui.collapsed, true)

  // Delete removes .md and prunes empty category asset
  const delRes = await store.deleteItem(moved.item.id)
  assert.equal(delRes.data.items.some((x) => x.id === moved.item.id), false)
  assert.equal(library.getView(moved.item.assetId), null)
})

test('bidirectional sync reflects Asset Library edits, manual file additions, and deletions', async (t) => {
  const { library, store } = createFixture(t)
  const initial = await store.load()
  const target = initial.items[0]

  // Edit content through Asset Library text writer
  const doc = await library.readTextFile(target.assetId, target.fileId, target.fileName)
  await library.writeTextFile(target.assetId, target.fileId, target.fileName, {
    content: '从资产库文本编辑器更新的内容。',
    expectedEtag: doc.etag,
  })
  const reloadedAfterEdit = await store.load()
  assert.equal(reloadedAfterEdit.items.find((x) => x.id === target.id)?.content, '从资产库文本编辑器更新的内容。')

  // Manually drop a new .md file inside the managed folder
  const assetView = library.getView(target.assetId)
  const folderAbs = assetView.files[0].real_path
  writeFileSync(join(folderAbs, '手动补充.md'), '手工放进文件夹的提示词。', 'utf8')
  const reloadedAfterDrop = await store.load()
  const discovered = reloadedAfterDrop.items.find((x) => x.title === '手动补充')
  assert.ok(discovered, 'new .md file added in folder should be discovered')
  assert.equal(discovered.content, '手工放进文件夹的提示词。')
  assert.equal(discovered.pinned, false)

  // Delete the file on disk -> load reconciles cleanly
  rmSync(join(folderAbs, '手动补充.md'))
  const reloadedAfterRm = await store.load()
  assert.equal(reloadedAfterRm.items.find((x) => x.title === '手动补充'), undefined)
})

test('supports Antigravity-compatible export and 500-item batch import (merge and replace)', async (t) => {
  const { store, library } = createFixture(t)
  await store.load()

  const batchItems = Array.from({ length: 500 }, (_, i) => ({
    id: `imp-${i}`,
    title: `批量条目 ${i}`,
    group: `分类${i % 7}`,
    pinned: i < 5,
    content: `这是第 ${i} 条批量导入提示词，包含 access_token 和 sk-example123 示例文本。`,
  }))

  const mergeRes = await store.importData({ version: 1, ui: { collapsed: false }, items: batchItems }, { mode: 'merge' })
  assert.equal(mergeRes.imported, 500)
  assert.equal(mergeRes.updated, 0)
  assert.equal(mergeRes.total, 504)

  // Re-importing same payload updates in place without duplicating
  const mergeAgain = await store.importData({ version: 1, items: batchItems.slice(0, 10) }, { mode: 'merge' })
  assert.equal(mergeAgain.imported, 0)
  assert.equal(mergeAgain.updated, 10)
  assert.equal(mergeAgain.total, 504)

  // Export clean JSON
  const exported = await store.exportData()
  assert.equal(exported.version, 1)
  assert.equal(exported.items.length, 504)
  assert.equal('assetId' in exported.items[0], false)

  // Replace mode clears old items and empty category assets
  const replaceRes = await store.importData([
    { id: 'only-1', title: '仅保留项', group: '专属', pinned: true, content: '覆盖后的唯一提示词。' },
  ], { mode: 'replace' })
  assert.equal(replaceRes.total, 1)
  assert.equal(library.list({ type: 'knowledge' }).length, 1)
})

test('sanitizes hostile titles and group names to prevent vault traversal', async (t) => {
  assert.equal(sanitizeGroupFolderName('../etc/passwd').includes('..'), false)
  assert.equal(sanitizeGroupFolderName('../etc/passwd').includes('/'), false)
  const used = new Set()
  const safeName = sanitizePromptFileName('../../evil:name?.md', 'id1', used)
  assert.equal(safeName.includes('/'), false)
  assert.equal(safeName.includes('\\'), false)
  assert.equal(safeName.startsWith('.'), false)
  assert.equal(safeName.endsWith('.md'), true)

  const { store, paths } = createFixture(t)
  await store.load()
  const res = await store.upsertItem({
    title: '../escape/attempt',
    group: '../../outside',
    pinned: false,
    content: 'safe payload',
  })
  assert.ok(res.item.fileName.endsWith('.md'))
  assert.equal(res.item.fileName.includes('/'), false)
  const indexRaw = JSON.parse(readFileSync(paths.quickPromptsFile, 'utf8'))
  const entry = indexRaw.items.find((x) => x.id === res.item.id)
  assert.ok(entry)
  assert.equal(existsSync(join(paths.dir, '../outside')), false)
  assert.ok(readdirSync(paths.dir).includes('quick-prompts.json'))
})

test('preserves files on merge rename+reuse and case-only renames, and survives hostile group/source inputs', async (t) => {
  const { store, library } = createFixture(t)
  await store.load()

  // P1 #2: merge rename + reuse old filename in the same batch must keep the new item's file
  const alpha = await store.upsertItem({ title: 'Alpha', group: 'G1', pinned: false, content: 'old alpha' })
  const merged = await store.importData([
    { id: alpha.item.id, title: 'Beta', group: 'G1', pinned: false, content: 'renamed beta' },
    { id: 'qp-new-alpha', title: 'Alpha', group: 'G1', pinned: false, content: 'brand new alpha' },
  ], { mode: 'merge' })
  assert.equal(merged.imported, 1)
  assert.equal(merged.updated, 1)
  const afterMerge = await store.load()
  assert.equal(afterMerge.items.some((x) => x.id === alpha.item.id && x.title === 'Beta'), true)
  assert.equal(afterMerge.items.some((x) => x.id === 'qp-new-alpha' && x.content === 'brand new alpha'), true)

  // P1 #3: case-only rename on case-insensitive FS (macOS APFS / Windows NTFS) must not unlink the newly written inode
  const lower = await store.upsertItem({ title: 'api', group: 'CaseG', pinned: false, content: 'lower body' })
  await store.upsertItem({ id: lower.item.id, title: 'API', group: 'CaseG', pinned: false, content: 'UPPER BODY' })
  const afterCaseRename = await store.load()
  const caseItem = afterCaseRename.items.find((x) => x.id === lower.item.id)
  assert.ok(caseItem)
  assert.equal(caseItem.content, 'UPPER BODY')

  // P2 #8: __proto__ group name, NUL bytes in title/group, and malformed source URI
  const protoRes = await store.upsertItem({ title: 'ProtoCheck', group: '__proto__', pinned: false, content: 'proto safe' })
  const afterProto = await store.load()
  assert.equal(afterProto.items.some((x) => x.id === protoRes.item.id && x.group === '__proto__'), true)

  await assert.rejects(() => store.upsertItem({ title: 'bad\0title', group: 'G1', content: 'x' }))
  await assert.rejects(() => store.upsertItem({ title: 'ok', group: 'bad\0group', content: 'x' }))

  await library.createManagedFolderAsset({
    name: '坏编码提示词',
    type: 'knowledge',
    description: 'bad percent source',
    tags: ['quick-prompts'],
    source: 'quick-prompts:group:%E0%A4%A',
    folderName: 'bad-percent',
  })
  const afterBadSource = await store.load()
  assert.equal(afterBadSource.items.some((x) => x.id === 'qp-new-alpha'), true)
})

test('missing ui.collapsed in persisted index defaults to true while explicit false is preserved', async (t) => {
  const { paths, library, store } = createFixture(t)
  await store.load()

  // Missing ui.collapsed -> defaults to true
  const raw = JSON.parse(readFileSync(paths.quickPromptsFile, 'utf8'))
  const withoutCollapsed = { ...raw, ui: {} }
  writeFileSync(paths.quickPromptsFile, `${JSON.stringify(withoutCollapsed, null, 2)}\n`, 'utf8')
  const storeMissing = createQuickPromptsStore({ library, paths })
  assert.equal((await storeMissing.load()).ui.collapsed, true)

  // Explicit false -> preserved
  const withExplicitFalse = { ...raw, ui: { collapsed: false } }
  writeFileSync(paths.quickPromptsFile, `${JSON.stringify(withExplicitFalse, null, 2)}\n`, 'utf8')
  const storeExplicit = createQuickPromptsStore({ library, paths })
  assert.equal((await storeExplicit.load()).ui.collapsed, false)
})
