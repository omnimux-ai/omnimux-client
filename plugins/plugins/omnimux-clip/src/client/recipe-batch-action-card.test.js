import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { parseRecipeBatchDetails } from './recipes/recipe-batch-schema.js'

const here = dirname(fileURLToPath(import.meta.url))

describe('omnimux-clip recipe batch action card', () => {
  it('validates details cleanly and never fabricates estimatedCredits', () => {
    assert.equal(parseRecipeBatchDetails({ recipeAssetId: '', recipeName: 'A', products: [] }), null)
    const parsed = parseRecipeBatchDetails({
      recipeAssetId: 'ast_1',
      recipeName: '口播模板',
      aspect: '9:16',
      durationSec: 18,
      products: [{ productId: 'prd_1', name: '防晒霜', mediaCount: 0, warning: '无实拍素材' }],
    })
    assert.equal(parsed.estimatedCredits, undefined)
    assert.equal(parsed.products[0].warning, '无实拍素材')
  })

  it('registers omnimux_recipe_batch_plan with symmetrical zh/en keys and zero middots', () => {
    const src = readFileSync(join(here, 'index.js'), 'utf8')
    assert.match(src, /ctx\.inject\(\['actionCards'\]/)
    assert.match(src, /action:\s*RECIPE_BATCH_ACTION/)
    const zhKeys = [...src.matchAll(/'(actionCard\.batch\.[^']+)':/g)].map((m) => m[1])
    assert.equal(zhKeys.length % 2, 0)
    const half = zhKeys.length / 2
    assert.deepEqual(zhKeys.slice(0, half).sort(), zhKeys.slice(half).sort())
    assert.equal(src.includes('\u00b7'), false)
  })
})
