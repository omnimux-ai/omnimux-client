import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { apply as applyAssets } from '../../plugins/omnimux-assets/src/index.js'
import { RECIPE_TAG, createDefaultRecipeStore, runRecipeRead, runRecipeSave } from '../../plugins/omnimux-clip/src/recipes/store.js'
import { sampleRecipe } from '../../plugins/omnimux-clip/src/recipes/recipe-fixture.js'

function mountRealLibrary(t) {
  const root = mkdtempSync(join(tmpdir(), 'clip-recipe-assets-'))
  const prior = process.env.DSH_HOME
  process.env.DSH_HOME = root
  let service
  applyAssets({
    provide(name, value) { if (name === 'assetLibrary') service = value },
    tools: { register() {} },
    systemPrompt: { section() {} },
  })
  t.after(() => {
    if (prior === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prior
    rmSync(root, { recursive: true, force: true })
  })
  assert.ok(service, 'assetLibrary service was not provided')
  return service
}

test('recipes round-trip through the real asset library with etag locking (#490)', async (t) => {
  const library = mountRealLibrary(t)
  const store = createDefaultRecipeStore({ getAssetLibrary: () => library })

  const created = await runRecipeSave(store, { recipeJson: JSON.stringify(sampleRecipe()) })
  assert.equal(created.created, true)

  // Stored as a tagged knowledge asset with a managed recipe.json.
  const asset = library.getAsset(created.assetId)
  assert.equal(asset.type, 'knowledge')
  assert.ok(asset.tags.includes(RECIPE_TAG))
  assert.equal(asset.files[0].original_name, 'recipe.json')

  const listed = await runRecipeRead(store, { action: 'list' })
  assert.equal(listed.count, 1)
  assert.equal(listed.recipes[0].valid, true)
  assert.equal(listed.recipes[0].segmentCount, 6)

  const read = await runRecipeRead(store, { action: 'get', assetId: created.assetId })
  assert.equal(read.etag, created.etag)
  assert.deepEqual(read.recipe, sampleRecipe())

  // A duplicate name is refused by the real library, not silently renamed.
  await assert.rejects(runRecipeSave(store, { recipeJson: JSON.stringify(sampleRecipe()) }), (error) => error.code === 'recipe-conflict')

  // Update with the current etag succeeds and changes the etag.
  const updated = await runRecipeSave(store, {
    recipeJson: JSON.stringify(sampleRecipe({ summary: 'Edited once.' })), assetId: created.assetId, expectedEtag: created.etag,
  })
  assert.notEqual(updated.etag, created.etag)
  assert.equal((await runRecipeRead(store, { action: 'get', assetId: created.assetId })).recipe.summary, 'Edited once.')
})

test('two writers holding the same etag cannot both win against the real library (#490)', async (t) => {
  const library = mountRealLibrary(t)
  const store = createDefaultRecipeStore({ getAssetLibrary: () => library })
  const created = await runRecipeSave(store, { recipeJson: JSON.stringify(sampleRecipe()) })

  const summaries = ['Writer A', 'Writer B']
  const attempt = (summary) => runRecipeSave(store, {
    recipeJson: JSON.stringify(sampleRecipe({ summary })), assetId: created.assetId, expectedEtag: created.etag,
  })
  const results = await Promise.allSettled(summaries.map(attempt))
  const winnerIndex = results.findIndex((result) => result.status === 'fulfilled')
  const lost = results.filter((result) => result.status === 'rejected')
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1)
  assert.equal(lost.length, 1)
  assert.equal(lost[0].reason.code, 'recipe-conflict')
  assert.equal(typeof lost[0].reason.details.currentEtag, 'string')

  // The file holds exactly the winner's content, and the loser's etag hint is the winner's etag.
  const final = await runRecipeRead(store, { action: 'get', assetId: created.assetId })
  assert.equal(final.recipe.summary, summaries[winnerIndex])
  assert.equal(final.etag, results[winnerIndex].value.etag)
  assert.equal(lost[0].reason.details.currentEtag, final.etag)
})
