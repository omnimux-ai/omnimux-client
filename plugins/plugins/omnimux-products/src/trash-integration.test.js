import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createAssetTrashService } from '../../omnimux/src/trash/store.js'
import { createProductsDispatcher } from './http-routes.js'
import { createLibraryStore } from './library.js'
import { resolveProductsPaths } from './paths.js'
import { registerProductsTrashRestorer } from './trash.js'

test('product DELETE stages managed media copies into Trash, preserves external files, and restores', async () => {
  const home = mkdtempSync(join(tmpdir(), 'omnimux-products-trash-'))
  try {
    const paths = resolveProductsPaths({ homeDir: home })
    mkdirSync(paths.mediaDir, { recursive: true })
    const managedFile = join(paths.mediaDir, 'prd-shot.png')
    const externalDir = join(home, 'desktop')
    mkdirSync(externalDir, { recursive: true })
    const externalFile = join(externalDir, 'orig.txt')
    writeFileSync(managedFile, 'managed-product-bytes')
    writeFileSync(externalFile, 'user-external-bytes')

    const library = createLibraryStore({ paths })
    const assetTrash = createAssetTrashService({ home })
    const dispose = registerProductsTrashRestorer({ assetTrash, library, paths })

    const created = library.add({
      name: '抗老精华',
      kind: 'physical',
      selling_points: '温和修护',
      media: [
        { real_path: managedFile, original_name: 'prd-shot.png' },
        { real_path: externalFile, original_name: 'orig.txt' },
      ],
    })

    const dispatcher = createProductsDispatcher({
      library,
      paths,
      getService: (name) => (name === 'assetTrash' ? assetTrash : undefined),
    })

    const delRes = await dispatcher.dispatch({
      method: 'DELETE',
      url: `/omnimux/products/${encodeURIComponent(created.id)}`,
    })
    assert.equal(delRes.status, 200)
    assert.ok(delRes.body.trashedId)
    assert.equal(library.get(created.id), null)
    assert.equal(existsSync(managedFile), false)
    assert.equal(existsSync(externalFile), true)
    assert.equal(readFileSync(externalFile, 'utf8'), 'user-external-bytes')

    const restored = await assetTrash.restore(delRes.body.trashedId)
    assert.equal(restored.ok, true)
    assert.ok(library.get(created.id))
    assert.equal(existsSync(managedFile), true)
    assert.equal(readFileSync(managedFile, 'utf8'), 'managed-product-bytes')
    assert.equal(readFileSync(externalFile, 'utf8'), 'user-external-bytes')

    dispose()
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
