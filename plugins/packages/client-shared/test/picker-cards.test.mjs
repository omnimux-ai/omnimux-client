import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveThumbnails } from '../src/picker-cards/product-thumbnails.js'

test('resolveThumbnails extracts deduplicated image URLs across media, thumbnails, and images', () => {
  assert.deepEqual(resolveThumbnails(null), [])
  assert.deepEqual(resolveThumbnails({}), [])

  const list = resolveThumbnails({
    id: 'prd_1',
    media: [
      { id: 'img_1', kind: 'image' },
      { id: 'vid_1', kind: 'video' },
      { url: 'https://example.com/a.jpg' },
    ],
    thumbnails: [
      'https://example.com/a.jpg',
      { src: 'https://example.com/b.jpg' },
    ],
    images: [
      { preview: 'https://example.com/c.jpg' },
      'https://example.com/d.jpg',
    ],
  })

  assert.deepEqual(list, [
    '/omnimux/products/prd_1?preview=img_1',
    'https://example.com/a.jpg',
    'https://example.com/b.jpg',
    'https://example.com/c.jpg',
    'https://example.com/d.jpg',
  ])
})
