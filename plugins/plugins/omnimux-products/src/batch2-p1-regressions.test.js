import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { createProductsDispatcher } from './http-routes.js'
import { createLibraryStore } from './library.js'
import { isManagedMediaPath, MAX_PRODUCT_MEDIA_BYTES, sniffProductMediaType } from './local-media-ingest.js'

const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
])

const tempDirs = []
afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop(), { recursive: true, force: true })
  }
})

function makeEnv(opts = {}) {
  const root = mkdtempSync(join(tmpdir(), 'omx-products-b2-'))
  tempDirs.push(root)
  const storeDir = join(root, 'store')
  const mediaDir = join(storeDir, 'media')
  const sourceDir = join(root, 'source')
  mkdirSync(mediaDir, { recursive: true })
  mkdirSync(sourceDir, { recursive: true })
  const paths = { trustedRoot: root, dir: storeDir, libraryFile: join(storeDir, 'library.json'), mediaDir }
  const library = createLibraryStore({ paths })
  const dispatcher = createProductsDispatcher({
    library,
    paths,
    picker: opts.picker ?? (async () => ({ paths: [] })),
    importFromUrl: opts.importFromUrl,
  })
  return { root, storeDir, mediaDir, sourceDir, paths, library, dispatcher }
}

describe('batch2-p1 omnimux-products regressions', () => {
  it('stages picked local files into mediaDir, mints med_* IDs, serves draft-media, and protects originals on delete', async () => {
    let heroPath = ''
    const env = makeEnv({
      picker: async () => ({ paths: [heroPath] }),
    })
    heroPath = join(env.sourceDir, 'hero.png')
    writeFileSync(heroPath, VALID_PNG)

    // Unattested stage call must fail closed (403).
    const unattested = await env.dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/products/media/stage',
      body: { paths: [heroPath] },
    })
    assert.equal(unattested.status, 403)
    assert.equal(unattested.body.error, 'path-denied')

    // Pick then stage -> copies into mediaDir and returns med_* id.
    const picked = await env.dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/products/pick',
      body: { kind: 'file' },
    })
    assert.equal(picked.status, 200)
    assert.deepEqual(picked.body.paths, [heroPath])

    const staged = await env.dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/products/media/stage',
      body: { paths: [heroPath] },
    })
    assert.equal(staged.status, 200)
    assert.equal(staged.body.media.length, 1)
    const item = staged.body.media[0]
    assert.match(item.id, /^med_[0-9a-f]{8}$/)
    assert.equal(isManagedMediaPath(item.real_path, realpathSync(env.mediaDir)), true)
    assert.equal(readFileSync(item.real_path).equals(VALID_PNG), true)

    // Draft preview resolves immediately before product save.
    const preview = await env.dispatcher.dispatch({
      method: 'GET',
      url: `/omnimux/products/draft-media/${item.id}`,
    })
    assert.equal(preview.status, 200)
    assert.equal(preview.stream.mime, 'image/png')

    // Create product using staged media, then delete -> only managed copy removed, original stays!
    const created = await env.dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/products',
      body: { name: 'Staged Product', media: [item] },
    })
    assert.equal(created.status, 200)
    const productId = created.body.product.id
    const del = await env.dispatcher.dispatch({
      method: 'DELETE',
      url: `/omnimux/products/${productId}`,
    })
    assert.equal(del.status, 200)
    assert.equal(existsSync(item.real_path), false, 'managed copy should be unlinked on delete')
    assert.equal(existsSync(heroPath), true, 'user original must never be deleted')
  })

  it('rejects symlinks, SVG/HTML magic bytes (415), and files exceeding 500 MiB (413)', async () => {
    const env = makeEnv()
    const realTarget = join(env.sourceDir, 'real.png')
    writeFileSync(realTarget, VALID_PNG)
    const linkPath = join(env.sourceDir, 'link.png')
    symlinkSync(realTarget, linkPath)

    const symResp = await env.dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/products',
      body: { name: 'Sym Prod', media: [{ real_path: linkPath }] },
    })
    assert.equal(symResp.status, 400)
    assert.equal(symResp.body.error, 'media-path-invalid')

    const svgPath = join(env.sourceDir, 'bad.svg')
    writeFileSync(svgPath, '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
    assert.equal(sniffProductMediaType(readFileSync(svgPath)), null)
    const svgResp = await env.dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/products',
      body: { name: 'Svg Prod', media: [{ real_path: svgPath }] },
    })
    assert.equal(svgResp.status, 415)
    assert.equal(svgResp.body.error, 'unsupported-media-type')

    const hugePath = join(env.sourceDir, 'huge.png')
    writeFileSync(hugePath, VALID_PNG)
    truncateSync(hugePath, MAX_PRODUCT_MEDIA_BYTES + 1)
    const hugeResp = await env.dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/products',
      body: { name: 'Huge Prod', media: [{ real_path: hugePath }] },
    })
    assert.equal(hugeResp.status, 413)
    assert.equal(hugeResp.body.error, 'media-too-large')
  })

  it('runs non-blocking import-jobs (HTTP 202), self-heals orphaned importing state, and dedupes retry-import', async () => {
    let finishFirst
    let callCount = 0
    const env = makeEnv({
      importFromUrl: () => {
        callCount += 1
        if (callCount === 1) {
          return new Promise((_resolve, reject) => {
            finishFirst = () => reject(new Error('upstream timeout'))
          })
        }
        return Promise.resolve({
          name: 'Imported Bottle',
          selling_points: 'Keeps cold 24h',
          link: 'https://shop.example.com/bottle',
        })
      },
    })

    const created = await env.dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/products/import-jobs',
      body: { url: 'https://shop.example.com/bottle', kind: 'physical' },
    })
    assert.equal(created.status, 202)
    assert.equal(created.body.product.status, 'importing')
    const id = created.body.product.id

    // Concurrent retry while active must dedupe (no second importFromUrl call).
    const deduped = await env.dispatcher.dispatch({
      method: 'POST',
      url: `/omnimux/products/${id}/retry-import`,
      body: {},
    })
    assert.equal(deduped.status, 202)
    assert.equal(deduped.body.alreadyRunning, true)
    assert.equal(callCount, 1)

    // Fail first job -> transitions to import_failed with message.
    finishFirst()
    await new Promise((r) => setTimeout(r, 25))
    const failedView = env.library.getView(id)
    assert.equal(failedView.status, 'import_failed')
    assert.match(failedView.import_error, /upstream timeout/)

    // Retry -> completes into active product with extracted fields.
    const retried = await env.dispatcher.dispatch({
      method: 'POST',
      url: `/omnimux/products/${id}/retry-import`,
      body: {},
    })
    assert.equal(retried.status, 202)
    assert.equal(retried.body.product.status, 'importing')
    await new Promise((r) => setTimeout(r, 25))
    const completedView = env.library.getView(id)
    assert.equal(completedView.status, 'active')
    assert.equal(completedView.name, 'Imported Bottle')
    assert.equal(completedView.selling_points, 'Keeps cold 24h')

    // Orphaned `importing` entry absent from activeImports must self-heal on GET /state.
    const orphan = env.library.add({ name: 'Orphan Import', status: 'importing', link: 'https://shop.example.com/orphan' })
    const state = await env.dispatcher.dispatch({ method: 'GET', url: '/omnimux/products/state' })
    assert.equal(state.status, 200)
    const healed = state.body.products.find((p) => p.id === orphan.id)
    assert.equal(healed.status, 'import_failed')
    assert.equal(Boolean(healed.import_error), true)

    // Reloading persisted library.json with a stuck `importing` record also self-heals on load.
    const persistedPath = resolve(env.paths.libraryFile)
    const raw = JSON.parse(readFileSync(persistedPath, 'utf8'))
    raw.products.push({
      id: 'prd_dead0001',
      name: 'Crash Stuck',
      handle: 'Crash Stuck',
      kind: 'physical',
      status: 'importing',
      link: 'https://shop.example.com/crash',
      media: [],
      categories: [],
    })
    writeFileSync(persistedPath, JSON.stringify(raw))
    const reloaded = createLibraryStore({ paths: env.paths })
    assert.equal(reloaded.getView('prd_dead0001').status, 'import_failed')
  })
})
