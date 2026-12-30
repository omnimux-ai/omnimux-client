import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createAssetTrashService } from '../../omnimux/src/trash/store.js'
import { createArtifactStore } from './artifacts.js'
import { createAssetsDispatcher } from './http-routes.js'
import { createLibraryStore } from './library.js'
import { createMappingStore } from './mappings.js'
import { resolveAssetsPaths } from './paths.js'
import { registerAssetsTrashRestorer } from './trash.js'

test('local_asset HTTP delete stages managed vault files into Trash and restores losslessly', async () => {
  const home = mkdtempSync(join(tmpdir(), 'omnimux-assets-trash-'))
  try {
    const paths = resolveAssetsPaths({ homeDir: home })
    mkdirSync(paths.filesDir, { recursive: true })
    const externalDir = join(home, 'external')
    mkdirSync(externalDir, { recursive: true })
    const sourceFile = join(externalDir, 'hero.txt')
    writeFileSync(sourceFile, 'asset-content-v1', 'utf8')

    const mappings = createMappingStore({ paths })
    const artifacts = createArtifactStore({ paths })
    const library = createLibraryStore({ paths })
    const assetTrash = createAssetTrashService({ home })
    const events = []
    const dispose = registerAssetsTrashRestorer({
      assetTrash,
      library,
      paths,
      onRestored: (asset) => events.push(asset.id),
    })

    const added = await library.add({
      name: '主角定妆',
      type: 'character',
      description: '测试角色',
      files: [{ real_path: sourceFile }],
    })
    assert.equal(added.files.length, 1)
    const managedDir = join(paths.filesDir, added.id)
    assert.equal(existsSync(managedDir), true)

    const dispatcher = createAssetsDispatcher({
      mappings,
      artifacts,
      library,
      paths,
      getService: (name) => (name === 'assetTrash' ? assetTrash : undefined),
    })

    const delRes = await dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/assets/library/delete',
      body: { id: added.id },
    })
    assert.equal(delRes.status, 200)
    assert.ok(delRes.body.trashedId)
    assert.equal(library.get(added.id), null)
    assert.equal(existsSync(sourceFile), true, 'external original must remain untouched')
    assert.equal(existsSync(managedDir), false, 'managed copy recycled after staging')

    const restored = await assetTrash.restore(delRes.body.trashedId)
    assert.equal(restored.ok, true)
    const afterRestore = library.getView(added.id)
    assert.ok(afterRestore)
    assert.equal(afterRestore.name, '主角定妆')
    assert.equal(afterRestore.files.length, 1)
    assert.equal(readFileSync(afterRestore.files[0].real_path, 'utf8'), 'asset-content-v1')
    assert.deepEqual(events, [added.id])

    dispose()
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
