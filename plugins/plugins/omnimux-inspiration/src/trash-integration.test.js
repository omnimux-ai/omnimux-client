import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createAssetTrashService } from '../../omnimux/src/trash/store.js'
import { handleBatchDelete, handleDeleteItem } from './http-handlers.js'
import { createLocalStore } from './local-store.js'
import { resolveInspirationPaths } from './paths.js'
import { registerInspirationTrashRestorer } from './trash-vault.js'

test('inspiration single and batch delete stage managed media into Trash and restore cleanly', async () => {
  const home = mkdtempSync(join(tmpdir(), 'omnimux-insp-trash-'))
  try {
    const paths = resolveInspirationPaths({ homeDir: home })
    mkdirSync(paths.coversDir, { recursive: true })
    const coverA = join(paths.coversDir, 'cover-a.png')
    const coverB = join(paths.coversDir, 'cover-b.png')
    writeFileSync(coverA, 'cover-a-bytes')
    writeFileSync(coverB, 'cover-b-bytes')

    const store = createLocalStore({ paths })
    const assetTrash = createAssetTrashService({ home })
    const dispose = registerInspirationTrashRestorer({ assetTrash, store, paths })

    const itemA = store.add({
      id: 'insp_a',
      title: '爆款灵感 A',
      source_platform: 'tiktok',
      type: 'video',
      local_paths: { cover: coverA },
    })
    const itemB = store.add({
      id: 'insp_b',
      title: '爆款灵感 B',
      source_platform: 'youtube',
      type: 'video',
      local_paths: { cover: coverB },
    })

    const delA = await handleDeleteItem({
      id: itemA.id,
      store,
      paths,
      getAssetTrash: () => assetTrash,
    })
    assert.equal(delA.status, 200)
    assert.ok(delA.body.data.trashedId)
    assert.equal(store.get(itemA.id), null)
    assert.equal(existsSync(coverA), false)

    const restoreA = await assetTrash.restore(delA.body.data.trashedId)
    assert.equal(restoreA.ok, true)
    assert.equal(store.get(itemA.id)?.title, '爆款灵感 A')
    assert.equal(existsSync(coverA), true)
    assert.equal(readFileSync(coverA, 'utf8'), 'cover-a-bytes')

    const batchRes = await handleBatchDelete({
      req: { body: { ids: [itemA.id, itemB.id] } },
      store,
      paths,
      getAssetTrash: () => assetTrash,
    })
    assert.equal(batchRes.status, 200)
    assert.equal(batchRes.body.data.trashedIds.length, 2)
    assert.equal(store.readAll().length, 0)
    assert.equal(existsSync(coverB), false)

    const afterBatch = await assetTrash.list({ kind: 'inspiration' })
    const entryB = afterBatch.items.find((row) => row.originalId === itemB.id)
    assert.ok(entryB, 'itemB must be present in Trash after batch delete')
    const restoreB = await assetTrash.restore(entryB.id)
    assert.equal(restoreB.ok, true)
    assert.equal(store.get(itemB.id)?.title, '爆款灵感 B')
    assert.equal(readFileSync(coverB, 'utf8'), 'cover-b-bytes')

    dispose()
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
