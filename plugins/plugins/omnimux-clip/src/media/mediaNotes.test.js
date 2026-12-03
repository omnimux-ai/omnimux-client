import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { ClipDomainError } from '../errors.js'
import { ensureClipDirs, mediaNotePath, resolveClipPaths } from '../paths.js'
import { compactNoteProjection, createMediaNotesStore } from './mediaNotes.js'

const DIGEST_A = 'a'.repeat(64)
const DIGEST_B = 'b'.repeat(64)

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'clip-media-notes-'))
  const paths = ensureClipDirs(resolveClipPaths({ homeDir: home, env: {} }))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  let tick = 1000
  const store = createMediaNotesStore({ paths, now: () => (tick += 100) })
  return { paths, store }
}

describe('mediaNotes SHA-256 visual notes cache', () => {
  it('stores, updates, lists, filters, and deletes notes keyed strictly by sha256', async (t) => {
    const { paths, store } = fixture(t)

    assert.equal(await store.get(DIGEST_A), null)

    const saved = await store.set(DIGEST_A, {
      summary: 'Close-up espresso pour with warm rim lighting',
      tags: ['coffee', 'Coffee', 'Hero Shot'],
      shots: [{ fromSec: 1.25, toSec: 3.5, label: 'Clean crema pour', quality: 'good' }],
      displayName: 'espresso_a.mp4',
    })
    assert.equal(saved.sha256, DIGEST_A)
    assert.deepEqual(saved.tags, ['coffee', 'Hero Shot'])
    assert.equal(saved.shots.length, 1)
    assert.equal(saved.createdAt, saved.updatedAt)

    const updated = await store.set(DIGEST_A, {
      summary: 'Updated hero pour shot with cream swirl',
      tags: ['hero'],
    })
    assert.equal(updated.createdAt, saved.createdAt)
    assert.ok(updated.updatedAt > saved.updatedAt)
    assert.equal(updated.displayName, 'espresso_a.mp4')

    await store.set(DIGEST_B, {
      summary: 'Dark outdoor alleyway wide establishing shot',
      tags: ['establishing', 'night'],
      displayName: 'alley_b.mp4',
    })

    const listedAll = await store.list()
    assert.equal(listedAll.count, 2)
    assert.equal(listedAll.notes[0].sha256, DIGEST_B)

    const byTag = await store.list({ tag: 'hero' })
    assert.equal(byTag.count, 1)
    assert.equal(byTag.notes[0].sha256, DIGEST_A)

    const byQuery = await store.list({ query: 'alleyway' })
    assert.equal(byQuery.count, 1)
    assert.equal(byQuery.notes[0].sha256, DIGEST_B)

    // Digest isolation: modifying file bytes produces a different sha256 and never leaks stale notes.
    const modifiedDigest = 'c'.repeat(64)
    assert.equal(await store.get(modifiedDigest), null)

    const del = await store.delete(DIGEST_A)
    assert.deepEqual(del, { sha256: DIGEST_A, deleted: true })
    assert.equal(await store.get(DIGEST_A), null)
    assert.deepEqual(await store.delete(DIGEST_A), { sha256: DIGEST_A, deleted: false })

    // Corrupt note file is skipped gracefully without crashing list().
    writeFileSync(mediaNotePath(paths, DIGEST_A), '{bad json')
    assert.equal(await store.get(DIGEST_A), null)
    const afterCorrupt = await store.list()
    assert.equal(afterCorrupt.count, 1)
  })

  it('rejects invalid sha256 digests, empty summaries, invalid shot bounds, and enriches media lists', async (t) => {
    const { store } = fixture(t)

    await assert.rejects(
      () => store.get('../escape'),
      (error) => error instanceof ClipDomainError && error.code === 'invalid-id',
    )
    await assert.rejects(
      () => store.set(DIGEST_A, { summary: '   ' }),
      (error) => error instanceof ClipDomainError && error.code === 'note-invalid',
    )
    await assert.rejects(
      () => store.set(DIGEST_A, { summary: 'ok', shots: [{ fromSec: 3, toSec: 1, label: 'bad' }] }),
      (error) => error instanceof ClipDomainError && error.code === 'note-invalid',
    )

    const note = await store.set(DIGEST_A, {
      summary: 'Product unboxing macro angle',
      tags: ['macro', 'unboxing'],
      shots: [{ fromSec: 0, toSec: 2, label: 'Box opens' }],
    })
    const enriched = await store.enrichMediaList([
      { id: 'm1', name: 'clip1', omnimuxSource: { digest: DIGEST_A } },
      { id: 'm2', name: 'clip2', omnimuxSource: { digest: DIGEST_B } },
      { id: 'm3', name: 'clip3' },
    ])
    assert.deepEqual(enriched[0].visualNote, compactNoteProjection(note))
    assert.equal('visualNote' in enriched[1], false)
    assert.equal('visualNote' in enriched[2], false)
  })
})
