import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { parseRecipeBatchDetails } from './recipe-batch-schema.js'

describe('omnimux-clip recipe batch action card schema', () => {
  it('parses safe recipe and product thumbnail URLs and derives cover preview URLs', () => {
    const parsed = parseRecipeBatchDetails({
      recipeAssetId: 'ast_1',
      recipeName: '美妆快节奏口播',
      recipeThumbnailUrl: '/omnimux/api/media/file?name=recipe-cover.jpg',
      aspect: '9:16',
      durationSec: 18,
      products: [
        { productId: 'prd_1', name: '防晒霜', thumbnailUrl: 'https://cdn.example.com/p1.jpg', mediaCount: 3 },
        { productId: 'prd_2', name: '修复乳', coverMediaId: 'med_2', mediaCount: 2 },
        { productId: 'prd_3', name: '礼盒', thumbnailUrl: 'javascript:alert(1)', mediaCount: 0 },
      ],
    })
    assert.equal(parsed.recipeThumbnailUrl, '/omnimux/api/media/file?name=recipe-cover.jpg')
    assert.equal(parsed.products[0].thumbnailUrl, 'https://cdn.example.com/p1.jpg')
    assert.equal(parsed.products[1].thumbnailUrl, '/omnimux/products/prd_2?preview=med_2')
    assert.equal(parsed.products[2].thumbnailUrl, '')
    assert.equal(parsed.estimatedCredits, undefined)
  })

  it('strips unsafe recipeThumbnailUrl and traversal paths without fabricating defaults', () => {
    const parsed = parseRecipeBatchDetails({
      recipeAssetId: 'ast_1',
      recipeName: '模板',
      recipeThumbnailUrl: '/omnimux/api/../../etc/passwd',
      products: [{ productId: 'prd_1', name: '商品', thumbnailUrl: '/tmp/local.png', coverMediaId: '../bad' }],
    })
    assert.equal(parsed.recipeThumbnailUrl, '')
    assert.equal(parsed.products[0].thumbnailUrl, '')
    assert.equal(parsed.products[0].coverMediaId, '')
  })
})
