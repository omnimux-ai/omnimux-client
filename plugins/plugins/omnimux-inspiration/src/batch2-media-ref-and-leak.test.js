import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createEmptyCreationDraft, reconcileCreationDraft } from './creation-draft.js'
import { handleMaterializeCreationReferences, handlePrepareCreationReferences } from './creation-handlers.js'
import { createLocalStore } from './local-store.js'
import { createInspirationMediaProvider, resolveInspirationManagedMedia } from './media-provider.js'

const MP4 = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00])

test('creation-attachments disposes registerSource on every call (zero leak over 20 calls)', async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'insp-leak-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const paths = {
    dir,
    libraryFile: join(dir, 'library.json'),
    mediaDir: join(dir, 'media'),
    videosDir: join(dir, 'media', 'videos'),
    imagesDir: join(dir, 'media', 'images'),
    coversDir: join(dir, 'media', 'covers'),
  }
  const store = createLocalStore({ paths })
  const row = store.add({ id: 'insp_1', title: 'Demo', content: 'hello', source_url: 'https://example.com/v', media_items: [] })
  const draft = reconcileCreationDraft(store.get(row.id), createEmptyCreationDraft(store.get(row.id)), { references: [{ kind: 'body' }] })

  let active = 0
  let peak = 0
  let totalDisposed = 0
  const capability = {
    registerSource() {
      active += 1
      peak = Math.max(peak, active)
      return () => {
        active -= 1
        totalDisposed += 1
      }
    },
    async materializeProduced(input) {
      return { results: input.files.map((f, i) => ({ ok: true, relativePath: `assets/imported/ref_${i}.md`, title: f.title, extension: 'MD', kind: 'document', size: 10 })) }
    },
  }

  const prep = await handlePrepareCreationReferences({ id: row.id, store, paths, req: { body: { draft } }, composerAttachments: () => capability })
  assert.equal(prep.status, 200)
  const refId = prep.body.data.creation_reference.id

  for (let i = 0; i < 20; i += 1) {
    const res = await handleMaterializeCreationReferences({
      id: row.id,
      req: { body: { sessionId: 'sess_1', reference_id: refId } },
      store,
      paths,
      composerAttachments: () => capability,
    })
    assert.equal(res.status, 200)
  }
  assert.equal(totalDisposed, 20)
  assert.equal(active, 0)
  assert.equal(peak, 1)
})

test('inspiration resolves @inspiration/rival:<acc>:<post>, @materials/trending/, and explore-uploads/', async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'insp-vref-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const mediaDir = join(root, 'media')
  const rivalDir = join(mediaDir, 'rival-accounts', 'acc_1')
  const exploreDir = join(mediaDir, 'explore-uploads')
  mkdirSync(rivalDir, { recursive: true })
  mkdirSync(exploreDir, { recursive: true })

  const rivalVideo = join(rivalDir, 'post_9.mp4')
  const exploreVideo = join(exploreDir, 'upload_1.mp4')
  writeFileSync(rivalVideo, MP4)
  writeFileSync(exploreVideo, MP4)

  const rivalStore = {
    listAccounts: () => [{ id: 'acc_1' }],
    readPosts: () => [{ id: 'post_9', title: 'Rival 9', video_local_path: rivalVideo }],
  }
  const store = { get: () => null, readAll: () => [] }
  const deps = { store, paths: { mediaDir }, rivalStore, rivalPaths: { mediaDir } }

  const byRival = resolveInspirationManagedMedia(deps, '@inspiration/rival:acc_1:post_9/video')
  assert.equal(byRival.ok, true)
  assert.equal(byRival.inspirationId, 'rival:acc_1:post_9')
  assert.equal(byRival.path, rivalVideo)

  const byExplore = resolveInspirationManagedMedia(deps, exploreVideo)
  assert.equal(byExplore.ok, true)
  assert.equal(byExplore.inspirationId, 'explore-upload:upload_1.mp4')

  const provider = createInspirationMediaProvider(deps)
  const st = await provider.stat({ v: 1, scope: 'inspiration-media', inspirationId: 'explore-upload:upload_1.mp4', mediaKey: 'media' })
  assert.equal(st.status, 'ok')
  assert.equal(st.mimeType, 'video/mp4')
})
