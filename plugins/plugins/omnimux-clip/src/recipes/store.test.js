import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname } from 'node:path'
import { describe, it } from 'node:test'
import { ClipDomainError } from '../errors.js'
import { RECIPE_TAG, createRecipeStore, runRecipeRead } from './store.js'
import { createFakeAssetLibrary, sampleRecipe } from '../../test/recipe-fixture.js'

const rejectsCode = (promise, code, verify = () => true) =>
  assert.rejects(promise, (error) => error instanceof ClipDomainError && error.code === code && verify(error))

function setup() {
  const lib = createFakeAssetLibrary()
  const store = createRecipeStore({ getAssetLibrary: () => lib })
  return { lib, store }
}

describe('recipe store', () => {
  it('creates a recipe as a tagged knowledge asset holding recipe.json, then reads it back', async () => {
    const { lib, store } = setup()
    const saved = await store.save({ recipe: JSON.stringify(sampleRecipe()) })
    assert.equal(saved.created, true)
    assert.equal(lib.calls.save[0].type, 'knowledge')
    assert.deepEqual(lib.calls.save[0].tags, [RECIPE_TAG])
    assert.equal(lib.calls.save[0].files[0].original_name, 'recipe.json')
    const read = await store.get(saved.assetId)
    assert.equal(read.etag, saved.etag)
    assert.equal(read.name, '短剧反转带货')
    assert.equal(read.valid, true)
    assert.deepEqual(read.recipe, sampleRecipe())
  })

  it('lists valid recipes with summaries, reports a corrupt one instead of hiding it, and skips untagged assets', async () => {
    const { lib, store } = setup()
    await store.save({ recipe: sampleRecipe() })
    lib.putRaw({ id: 'ast_bad', name: '坏配方', type: 'custom', tags: [RECIPE_TAG], description: '', files: [{ id: 'fil_bad', original_name: 'recipe.json' }], updated_at: '2020-01-01T00:00:00.000Z' }, '{"schema":"nope"}')
    lib.putRaw({ id: 'ast_other', name: '普通知识包', type: 'knowledge', tags: [], description: '', files: [{ id: 'fil_o', original_name: 'recipe.json' }], updated_at: '2020-01-01T00:00:00.000Z' }, '{}')
    const listed = await store.list()
    assert.equal(listed.count, 2)
    const good = listed.recipes.find((row) => row.name === '短剧反转带货')
    assert.equal(good.valid, true)
    assert.equal(good.segmentCount, 6)
    assert.equal(good.durationSec, 23.2)
    const bad = listed.recipes.find((row) => row.assetId === 'ast_bad')
    assert.equal(bad.valid, false)
    assert.ok(bad.errors.length > 0)
  })

  it('updates only with the current etag and never forces', async () => {
    const { lib, store } = setup()
    const saved = await store.save({ recipe: sampleRecipe() })
    const edited = sampleRecipe({ summary: 'Edited summary.' })
    const updated = await store.save({ recipe: edited, assetId: saved.assetId, expectedEtag: saved.etag })
    assert.equal(updated.created, false)
    assert.notEqual(updated.etag, saved.etag)
    assert.equal(lib.calls.write.at(-1).force, undefined)
    assert.equal((await store.get(saved.assetId)).recipe.summary, 'Edited summary.')

    await rejectsCode(store.save({ recipe: edited, assetId: saved.assetId, expectedEtag: saved.etag }), 'recipe-conflict',
      (error) => error.details.reason === 'etag-mismatch' && typeof error.details.currentEtag === 'string')
    await rejectsCode(store.save({ recipe: edited, assetId: saved.assetId }), 'recipe-invalid')
  })

  it('keeps the asset name stable on update and maps a duplicate name to recipe-conflict', async () => {
    const { store } = setup()
    const saved = await store.save({ recipe: sampleRecipe() })
    await rejectsCode(store.save({ recipe: sampleRecipe({ name: '换个名字' }), assetId: saved.assetId, expectedEtag: saved.etag }), 'recipe-invalid',
      (error) => error.details.errors[0].includes('must stay'))
    await rejectsCode(store.save({ recipe: sampleRecipe() }), 'recipe-conflict', (error) => error.details.reason === 'name-conflict')
  })

  it('returns recipe-invalid with every error and writes nothing', async () => {
    const { lib, store } = setup()
    await rejectsCode(store.save({ recipe: { ...sampleRecipe(), segments: [] } }), 'recipe-invalid', (error) => error.details.errors.some((m) => m.startsWith('segments')))
    await rejectsCode(store.save({ recipe: '{broken' }), 'recipe-invalid')
    assert.equal(lib.calls.save.length, 0)
  })

  it('validateOnly checks without writing', async () => {
    const { lib, store } = setup()
    const result = await store.save({ recipe: sampleRecipe(), validateOnly: true })
    assert.equal(result.valid, true)
    assert.equal(lib.calls.save.length, 0)
  })

  it('returns recipe-not-found for unknown or non-recipe assets', async () => {
    const { lib, store } = setup()
    lib.putRaw({ id: 'ast_plain', name: '资料', type: 'knowledge', tags: [], description: '', files: [{ id: 'fil_p', original_name: 'notes.md' }], updated_at: 'x' }, 'hi')
    await rejectsCode(store.get('ast_missing'), 'recipe-not-found')
    await rejectsCode(store.get('ast_plain'), 'recipe-not-found')
    await rejectsCode(store.save({ recipe: sampleRecipe(), assetId: 'ast_plain', expectedEtag: 'e' }), 'recipe-not-found')
  })

  it('fails closed when the asset library service is missing', async () => {
    const store = createRecipeStore({ getAssetLibrary: () => undefined })
    await rejectsCode(store.list(), 'asset-library-unavailable')
    await rejectsCode(store.save({ recipe: sampleRecipe() }), 'asset-library-unavailable')
    const validated = await runRecipeRead(store, { action: 'validate', recipeJson: JSON.stringify(sampleRecipe()) })
    assert.equal(validated.valid, true)
  })

  it('removes its temp directory after create, also when the library rejects, and hides raw library errors', async () => {
    const { lib, store } = setup()
    await store.save({ recipe: sampleRecipe() })
    const createdDir = dirname(lib.calls.save[0].files[0].real_path)
    assert.equal(existsSync(createdDir), false)

    const original = lib.saveTypedAsset.bind(lib)
    let failedDir = ''
    lib.saveTypedAsset = async (input) => {
      failedDir = dirname(input.files[0].real_path)
      assert.equal(existsSync(failedDir), true, 'the temp dir exists while the library is called')
      await original({ ...input, name: `${input.name}-probe` }).catch(() => {})
      throw Object.assign(new Error(`ENOSPC at ${input.files[0].real_path}`), { code: 'disk-full' })
    }
    await rejectsCode(store.save({ recipe: sampleRecipe({ name: '另一个配方' }) }), 'asset-library-unavailable',
      (error) => !error.message.includes('clip-recipe-') && error.message.includes('disk-full'))
    assert.ok(failedDir)
    assert.equal(existsSync(failedDir), false)
  })

  it('updates a custom-type tagged asset and wraps a raw write error', async () => {
    const { lib, store } = setup()
    const text = `${JSON.stringify(sampleRecipe(), null, 2)}\n`
    lib.putRaw({ id: 'ast_custom', name: '短剧反转带货', type: 'custom', tags: [RECIPE_TAG], description: '', files: [{ id: 'fil_c', original_name: 'recipe.json' }], updated_at: '2020-01-01T00:00:00.000Z' }, text)
    const read = await store.get('ast_custom')
    assert.equal(read.valid, true)
    const updated = await store.save({ recipe: sampleRecipe({ summary: 'Edited custom.' }), assetId: 'ast_custom', expectedEtag: read.etag })
    assert.equal(updated.created, false)
    assert.equal((await store.get('ast_custom')).recipe.summary, 'Edited custom.')

    const failing = createRecipeStore({ getAssetLibrary: () => ({ ...lib, getAsset: lib.getAsset, listAssets: lib.listAssets, readTextFile: lib.readTextFile,
      writeTextFile: async () => { throw Object.assign(new Error('x'.repeat(500)), { code: 'file-too-large' }) } }) })
    await rejectsCode(failing.save({ recipe: sampleRecipe(), assetId: 'ast_custom', expectedEtag: updated.etag }), 'asset-library-unavailable',
      (error) => error.message.includes('file-too-large') && error.message.length < 200)
  })
})
