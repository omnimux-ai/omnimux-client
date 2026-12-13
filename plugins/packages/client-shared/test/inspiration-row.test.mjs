import assert from 'node:assert/strict'
import test from 'node:test'
import {
  hostMediaSrc,
  pickCoverSrc,
  pickVideoSrc,
  mapInspirationRow,
} from '../src/inspiration-row.js'

test('inspiration-row: rewrites media URLs safely and maps cover/video rows consistently', () => {
  assert.equal(hostMediaSrc(''), '')
  assert.equal(hostMediaSrc('../secret.mp4'), '')
  assert.equal(hostMediaSrc('https://cdn.example.com/a.jpg'), 'https://cdn.example.com/a.jpg')
  assert.equal(hostMediaSrc('/api/inspiration/v1/media/item.mp4'), '/omnimux/inspiration/media/item.mp4')
  assert.equal(hostMediaSrc('/folder/thumb.webp'), '/omnimux/inspiration/media/folder/thumb.webp')

  assert.equal(pickCoverSrc({ cover_key: 'covers/1.jpg' }), '/omnimux/inspiration/media/covers/1.jpg')
  assert.equal(pickVideoSrc({ media_urls: ['clips/1.mp4'] }), '/omnimux/inspiration/media/clips/1.mp4')

  assert.equal(mapInspirationRow(null), null)
  assert.equal(mapInspirationRow({}), null)

  const mapped = mapInspirationRow({
    id: 42,
    title: 'Viral Demo',
    cover_url: '/omnimux/inspiration/media/42.jpg',
    media_url: 'clips/42.mp4',
    category: 'ugc',
    platform: 'tiktok',
  }, true)
  assert.deepEqual(
    { ...mapped, source: undefined },
    {
      id: '42',
      title: 'Viral Demo',
      name: 'Viral Demo',
      previewUrl: '/omnimux/inspiration/media/42.jpg',
      kind: 'video',
      is_local: true,
      category: 'ugc',
      platform: 'tiktok',
      source: undefined,
    },
  )
})
