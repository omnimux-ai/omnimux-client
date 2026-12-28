import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  PUBLISH_DRAFT_MAX_BYTES,
  PUBLISH_DRAFT_STORAGE_KEY,
  clearPublishDraftStorage,
  loadPublishDraftFromStorage,
  savePublishDraftToStorage,
} from './publish-draft-state.js'

function createMemoryStorage() {
  const map = new Map()
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)) },
    removeItem: (k) => { map.delete(k) },
  }
}

describe('publish-draft-state sessionStorage persistence', () => {
  it('persists only sanitized text, tags, selectedAccountIds, and media refs (never blobs or secrets)', () => {
    const storage = createMemoryStorage()
    const validSha = 'a'.repeat(64)
    const saved = savePublishDraftToStorage({
      selectedAccountIds: ['acc_1', 'acc_1', 'acc_2'],
      batchDraft: {
        mode: 'video',
        title: 'Launch day clip',
        caption: 'Behind the scenes',
        tags: ['launch', '  studio  ', 'Bearer secret_token_value'],
        visibility: 'private',
        mediaItems: [
          {
            sha256: validSha,
            kind: 'video',
            fileName: 'clip.mp4',
            mimeType: 'video/mp4',
            previewUrl: 'blob:http://localhost/should-strip',
            objectPath: '/secret/object/path',
            rawBlob: 'binary-data',
          },
          {
            sha256: 'not-a-valid-sha',
            kind: 'image',
            fileName: 'bad.png',
            mimeType: 'image/png',
          },
        ],
      },
    }, storage)

    assert.equal(saved, true)
    const raw = storage.getItem(PUBLISH_DRAFT_STORAGE_KEY)
    assert.ok(raw)
    assert.equal(raw.includes('should-strip'), false)
    assert.equal(raw.includes('/secret/object/path'), false)
    assert.equal(raw.includes('binary-data'), false)
    assert.equal(raw.includes('secret_token_value'), false)

    const loaded = loadPublishDraftFromStorage(storage, { validAccountIds: ['acc_1'] })
    assert.deepEqual(loaded.selectedAccountIds, ['acc_1'])
    assert.equal(loaded.batchDraft.title, 'Launch day clip')
    assert.deepEqual(loaded.batchDraft.tags, ['launch', 'studio'])
    assert.deepEqual(loaded.batchDraft.mediaItems, [
      { sha256: validSha, kind: 'video', fileName: 'clip.mp4', mimeType: 'video/mp4' },
    ])

    clearPublishDraftStorage(storage)
    assert.equal(storage.getItem(PUBLISH_DRAFT_STORAGE_KEY), null)
    assert.equal(loadPublishDraftFromStorage(storage), null)
  })

  it('rejects oversized drafts and fails safely when storage throws', () => {
    const storage = createMemoryStorage()
    const oversizedTags = Array.from({ length: 50 }, (_, i) => `tag_${i}_${'x'.repeat(60)}`)
    const ok = savePublishDraftToStorage({
      selectedAccountIds: ['acc_1'],
      batchDraft: {
        mode: 'text',
        title: '标'.repeat(400),
        caption: '文'.repeat(4000),
        tags: oversizedTags,
        mediaItems: Array.from({ length: 32 }, () => ({
          sha256: 'b'.repeat(64),
          kind: 'image',
          fileName: `${'f'.repeat(120)}.png`,
          mimeType: 'image/png',
        })),
      },
    }, storage)
    assert.equal(ok, false)
    assert.equal(storage.getItem(PUBLISH_DRAFT_STORAGE_KEY), null)

    storage.setItem(PUBLISH_DRAFT_STORAGE_KEY, 'x'.repeat(PUBLISH_DRAFT_MAX_BYTES + 10))
    assert.equal(loadPublishDraftFromStorage(storage), null)

    const throwingStorage = {
      getItem: () => { throw new Error('SecurityError') },
      setItem: () => { throw new Error('QuotaExceededError') },
      removeItem: () => { throw new Error('SecurityError') },
    }
    assert.equal(savePublishDraftToStorage({ selectedAccountIds: ['acc_1'], batchDraft: { title: 'ok' } }, throwingStorage), false)
    assert.equal(loadPublishDraftFromStorage(throwingStorage), null)
    assert.equal(clearPublishDraftStorage(throwingStorage), false)
  })
})
