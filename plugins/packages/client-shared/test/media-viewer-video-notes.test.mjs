import test from 'node:test'
import assert from 'node:assert/strict'
import { MAX_VIDEO_FRAME_NOTES, createMediaViewerStore } from '../src/media-viewer-store.js'

test('videoFrameNotes supports sorted add, update, remove, clear, and enforces cap', () => {
  const store = createMediaViewerStore()
  const r1 = store.addVideoFrameNote('vid-1', {
    timestampSec: 8.6,
    timecode: '00:08.6',
    comment: '上移字幕条',
    snapshotDataUrl: 'data:image/png;base64,AAAA',
    snapshotMime: 'image/png',
  })
  assert.equal(r1.ok, true)

  const r2 = store.addVideoFrameNote('vid-1', {
    timestampSec: 3.2,
    timecode: '00:03.2',
    comment: '缩小价格标签',
    snapshotDataUrl: 'data:image/png;base64,BBBB',
    snapshotMime: 'image/png',
  })
  assert.equal(r2.ok, true)

  const sorted = store.getVideoFrameNotes('vid-1')
  assert.equal(sorted.length, 2)
  assert.equal(sorted[0].timecode, '00:03.2')
  assert.equal(sorted[1].timecode, '00:08.6')

  const updated = store.updateVideoFrameNote('vid-1', r2.note.id, { comment: '右下角放价格标签' })
  assert.equal(updated.comment, '右下角放价格标签')

  for (let i = 2; i < MAX_VIDEO_FRAME_NOTES; i += 1) {
    const added = store.addVideoFrameNote('vid-1', { timestampSec: i + 10, timecode: `00:${i + 10}.0`, comment: `f-${i}` })
    assert.equal(added.ok, true)
  }
  const overflow = store.addVideoFrameNote('vid-1', { timestampSec: 99, timecode: '01:39.0', comment: 'over' })
  assert.equal(overflow.ok, false)
  assert.match(overflow.error, /最多定格/)

  assert.equal(store.removeVideoFrameNote('vid-1', r1.note.id), true)
  assert.equal(store.getVideoFrameNotes('vid-1').length, MAX_VIDEO_FRAME_NOTES - 1)

  store.clearVideoFrameNotes('vid-1')
  assert.deepEqual(store.getVideoFrameNotes('vid-1'), [])
})

test('openFullscreenPreview preserves video item metadata', () => {
  const store = createMediaViewerStore()
  const opened = store.openFullscreenPreview({
    item: {
      id: 'v1',
      url: '/omnimux-viewer/asset?path=demo.mp4',
      type: 'video',
      title: '演示成片',
      durationSec: 15.4,
      posterUrl: '/poster.png',
      mime: 'video/mp4',
      localPath: 'demo.mp4',
    },
    source: 'media-viewer-tab',
    sessionId: 'sess-1',
  })
  assert.equal(opened, true)
  const item = store.getSnapshot().fullscreenPreview.items[0]
  assert.equal(item.type, 'video')
  assert.equal(item.durationSec, 15.4)
  assert.equal(item.posterUrl, '/poster.png')
  assert.equal(item.mime, 'video/mp4')
  assert.equal(item.localPath, 'demo.mp4')
})
