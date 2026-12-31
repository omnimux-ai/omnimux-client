import assert from 'node:assert/strict'
import { chmodSync, closeSync, constants, existsSync, fsyncSync, linkSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import fc from 'fast-check'
import { createAssetsDispatcher, parseByteRange, registerAssetsRoutes, resolveCatalogPagePath, sendPreview } from './http-routes.js'
import { storagePath } from './import-sources.js'
import { copyIntoVault, copyIntoVaultSync, uniqueName } from './ingest.js'
import { createArtifactStore } from './artifacts.js'
import { createCloudCatalog } from './cloud-catalog.js'
import { createLibraryStore } from './library.js'
import { createQuickPromptsStore } from './quick-prompts/store.js'
import { createMappingStore } from './mappings.js'

let root
let realDir

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'assets-routes-'))
  realDir = join(root, 'scan-target')
  mkdirSync(realDir)
  writeFileSync(join(realDir, 'hero.png'), 'png')
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

function makeDispatcher(opts = {}) {
  const storeDir = opts.storeDir ?? join(root, 'store')
  const mappings = createMappingStore({
    paths: {
      mappingsFile: join(storeDir, 'mappings.json'),
      scansDir: join(storeDir, 'scans'),
    },
  })
  const artifacts = createArtifactStore({
    paths: {
      artifactsFile: join(storeDir, 'artifacts.json'),
      artifactsDir: join(storeDir, 'artifacts'),
    },
  })
  const library = createLibraryStore({
    paths: { libraryFile: join(storeDir, 'library.json') },
  })
  const deps = { mappings, artifacts, library }
  if (opts.picker) deps.picker = opts.picker
  if (opts.getService) deps.getService = opts.getService
  if (opts.platform) deps.platform = opts.platform
  if (opts.run) deps.run = opts.run
  if (opts.onAssetChanged) deps.onAssetChanged = opts.onAssetChanged
  if (opts.paths) deps.paths = opts.paths
  return { dispatcher: createAssetsDispatcher(deps), mappings, artifacts, library }
}

async function pickFixture(kind) {
  return { paths: [kind === 'file' ? join(realDir, 'hero.png') : realDir] }
}

/** POST with default local headers. */
function post(path, body, extra = {}) {
  return { method: 'POST', url: path, body, ...extra }
}

/** Files under the catalog staging area, slices included. */
function stagedCount(dir = join(root, 'catalog', '.staging')) {
  if (!existsSync(dir)) return 0
  return readdirSync(dir, { withFileTypes: true })
    .reduce((total, entry) => total + (entry.isDirectory() ? stagedCount(join(dir, entry.name)) : 1), 0)
}

/** Poll until the staging area holds `expected` files: a download lands later. */
async function waitForStaging(expected, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (stagedCount() === expected) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  assert.equal(stagedCount(), expected, 'timed out waiting for the expected staging state')
}

/** A successful remote answer whose content type follows the URL. */
function remoteOkResponse(url) {
  const isImage = /\.(jpe?g|png|webp|gif)$/i.test(String(url))
  return {
    ok: true,
    headers: { get: (name) => (name === 'content-type' ? (isImage ? 'image/jpeg' : 'video/mp4') : null) },
    arrayBuffer: async () => new TextEncoder().encode('remote-bytes').buffer,
  }
}

/**
 * Exercise the registered prefix route through an actual local HTTP request.
 * The small webServer adapter is the same seat contract used by apply().
 * @param {{ dispatch: Function }} dispatcher
 */
async function openRegisteredRoutes(dispatcher, takeSelectedFiles) {
  let registered
  const webServer = {
    takeSelectedFiles,
    register(route) {
      registered = route
      return () => { registered = undefined }
    },
  }
  const dispose = registerAssetsRoutes(webServer, dispatcher, {
    getConnection: () => ({ requestRejection: () => undefined }),
  })
  const server = createServer((req, res) => {
    void registered.handler(req, res)
  })
  await new Promise((resolve, reject) => {
    const onError = (error) => {
      server.off('listening', onListening)
      reject(error)
    }
    const onListening = () => {
      server.off('error', onError)
      resolve()
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(0, '127.0.0.1')
  })
  const address = server.address()
  assert.equal(typeof address, 'object')
  return {
    port: address.port,
    async close() {
      dispose()
      await new Promise((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve())
      })
    },
  }
}

/**
 * @param {number} port
 * @param {{ method?: string, path: string, body?: unknown }} options
 */
async function requestJson(port, options) {
  const payload = options.body === undefined ? undefined : JSON.stringify(options.body)
  const response = await fetch(`http://127.0.0.1:${port}${options.path}`, {
    method: options.method ?? 'GET',
    headers: payload ? { 'Content-Type': 'application/json' } : undefined,
    body: payload,
    signal: AbortSignal.timeout(1_000),
  })
  const text = await response.text()
  return {
    status: response.status,
    contentType: response.headers.get('content-type'),
    text,
    body: JSON.parse(text),
  }
}

describe('AssetsDispatcher state', () => {
  it('returns full state initially and unchanged when revisions match', async () => {
    const { dispatcher, library } = makeDispatcher()
    const first = await dispatcher.dispatch({ method: 'GET', url: '/omnimux/assets/state' })
    assert.equal(first.status, 200)
    assert.equal(first.body.unchanged, false)
    assert.equal(first.body.lrev, 0)
    assert.deepEqual(first.body.assets, [])
    assert.deepEqual(first.body.mappings, [])

    await library.add({ name: '林晓', type: 'character' })
    const second = await dispatcher.dispatch({ method: 'GET', url: '/omnimux/assets/state?mrev=0&arev=0' })
    assert.equal(second.status, 200)
    assert.equal(second.body.unchanged, false)
    assert.equal(second.body.assets.length, 1)

    const mrev = second.body.mrev
    const third = await dispatcher.dispatch({ method: 'GET', url: `/omnimux/assets/state?mrev=${mrev}&arev=0` })
    assert.equal(third.body.unchanged, true)
    assert.equal(third.body.lrev, mrev)
  })

  it('requires a user selection for every manual create and replacement over registered HTTP', async () => {
    const events = []
    const source = join(realDir, 'hero.png')
    const { dispatcher, library } = makeDispatcher({
      picker: async () => ({ paths: [source] }),
      onAssetChanged: op => events.push(op),
    })
    const routes = await openRegisteredRoutes(dispatcher)
    const send = (path, body) => requestJson(routes.port, { method: 'POST', path: '/omnimux/assets/' + path, body })
    try {
      const empty = await send('library', { name: 'Empty' })
      const id = empty.body.asset.id
      for (const ref of [source, { path: source }, { real_path: source }, realDir]) {
        for (const route of ['library', 'library/update']) {
          const rejected = await send(route, { id, name: 'Unselected', source: 'workflow-canvas', files: [ref] })
          assert.equal(rejected.body.error, 'path-denied')
          assert.equal(library.get(id).name, 'Empty')
          assert.equal(library.revision(), 1)
        }
      }
      assert.deepEqual(events, ['create'])
      assert.equal((await send('pick', { kind: 'file' })).status, 200)
      assert.equal((await send('library', { name: 'Empty', files: [source] })).status, 409)
      const ok = await send('library/update', { id, files: [{ path: source }] })
      assert.equal(ok.status, 200)
      assert.equal(readFileSync(ok.body.asset.files[0].real_path, 'utf8'), 'png')
      assert.equal((await send('library', { name: 'Replay', files: [source] })).body.error, 'path-denied')
      assert.deepEqual(events, ['create', 'update'])
    } finally {
      await routes.close()
    }
  })

  it('consumes only the selecting session’s files, once, even across concurrent submissions', async () => {
    const { dispatcher } = makeDispatcher({ picker: pickFixture })
    const source = join(realDir, 'hero.png')
    const peer = {}
    const pick = () => dispatcher.dispatch(post('/omnimux/assets/pick', { kind: 'file' }, { peer, selectionScope: 'first' }))
    const save = (name, scope, requester = peer) => dispatcher.dispatch(post('/omnimux/assets/library', {
      name, files: [source],
    }, { peer: requester, selectionScope: scope }))
    await pick()
    assert.equal((await save('Wrong session', 'second')).body.error, 'path-denied')
    assert.equal((await save('Wrong peer', 'first', {})).body.error, 'path-denied')
    await dispatcher.dispatch(post('/omnimux/assets/pick', { kind: 'file' }, { peer, selectionScope: 'second' }))
    const results = await Promise.all([save('First', 'first'), save('Retry', 'first')])
    assert.deepEqual(results.map(row => row.status).sort(), [200, 400])
    assert.equal((await save('Second', 'second')).status, 200)
  })

  it('reserves the new name while a replacement checks and copies selected files', async () => {
    const { dispatcher, library } = makeDispatcher({ picker: pickFixture })
    const { id } = await library.add({ name: 'Existing' })
    await dispatcher.dispatch(post('/omnimux/assets/pick', { kind: 'file' }))
    const update = dispatcher.dispatch(post('/omnimux/assets/library/update', {
      id, name: 'Replacement', files: [join(realDir, 'hero.png')],
    }))
    const duplicate = await dispatcher.dispatch(post('/omnimux/assets/library', { name: 'Replacement' }))
    const result = await update
    assert.equal(duplicate.status, 409)
    assert.equal(result.status, 200)
    assert.equal(readFileSync(result.body.asset.files[0].real_path, 'utf8'), 'png')
    assert.equal(library.list().length, 1)
  })

  it('holds a submitted name even if it initially matches the current asset during replacement', async () => {
    const { dispatcher, library } = makeDispatcher({ picker: pickFixture })
    const { id } = await library.add({ name: 'Original' })
    await dispatcher.dispatch(post('/omnimux/assets/pick', { kind: 'file' }))
    const update = dispatcher.dispatch(post('/omnimux/assets/library/update', {
      id, name: 'Original', files: [join(realDir, 'hero.png')],
    }))
    await library.update(id, { name: 'Other' })
    const duplicate = await dispatcher.dispatch(post('/omnimux/assets/library', { name: 'Original' }))
    const result = await update
    assert.equal(duplicate.status, 409)
    assert.equal(result.status, 200)
    assert.deepEqual(library.list().map(asset => asset.name), ['Original'])
  })

  it('combines registered Workflow media and desktop selections without trusting extra submitted paths', async () => {
    const source = join(realDir, 'hero.png')
    const media = join(root, '.dsh', 'workspace', 'artifacts', 'media.jpg')
    const canonicalMedia = storagePath(media)
    const workflowCalls = []
    const selectedCalls = []
    mkdirSync(join(media, '..'), { recursive: true })
    writeFileSync(media, 'managed')
    const identify = path => ({ path, dev: lstatSync(path).dev, ino: lstatSync(path).ino })
    const { dispatcher, library } = makeDispatcher({
      getService: name => name === 'workflowAssetSources' ? {
        resolve: async paths => {
          workflowCalls.push(paths)
          return paths.includes(canonicalMedia) ? [identify(canonicalMedia)] : []
        },
      } : undefined,
    })
    const routes = await openRegisteredRoutes(dispatcher, async (_req, files) => {
      selectedCalls.push(files)
      return files.length === 1 && files[0] === source ? [identify(source)] : null
    })
    const save = files => requestJson(routes.port, {
      method: 'POST', path: '/omnimux/assets/library', body: { name: 'Batch', files },
    })
    try {
      assert.equal((await save([source, media, realDir])).body.error, 'path-denied')
      assert.equal(library.revision(), 0)
      assert.equal(existsSync(library.paths.filesDir), false)
      const batch = await save([source, media])
      assert.equal(batch.status, 200)
      assert.deepEqual(batch.body.asset.files.map(file => readFileSync(file.real_path, 'utf8')), ['png', 'managed'])
      assert.ok(workflowCalls.length === 2 && workflowCalls.every(paths => paths.includes(canonicalMedia)))
      assert.deepEqual(selectedCalls, [[source, realDir], [source]])
    } finally {
      await routes.close()
    }
  })

  it('rejects changed selections, redirected folder members and protected files before copying', async () => {
    const source = join(realDir, 'hero.png')
    const { dispatcher, library } = makeDispatcher({ picker: async kind => ({ paths: [kind === 'file' ? source : realDir] }) })
    const pick = kind => dispatcher.dispatch(post('/omnimux/assets/pick', { kind }))
    const save = path => dispatcher.dispatch(post('/omnimux/assets/library', { name: 'Picked', files: [path] }))
    await pick('file')
    renameSync(source, join(root, 'original.png'))
    writeFileSync(source, 'replacement')
    assert.equal((await save(source)).body.error, 'path-denied')
    await pick('directory')
    symlinkSync(join(root, 'original.png'), join(realDir, 'alias.png'))
    assert.equal((await save(realDir)).body.error, 'path-denied')
    unlinkSync(join(realDir, 'alias.png'))
    linkSync(join(root, 'original.png'), join(realDir, 'link.png'))
    await pick('directory')
    assert.equal((await save(realDir)).body.error, 'path-denied')
    unlinkSync(join(realDir, 'link.png'))
    writeFileSync(join(realDir, '.env.local'), 'fixture')
    await pick('directory')
    assert.equal((await save(realDir)).body.error, 'path-denied')
    assert.equal(library.revision(), 0)
    assert.equal(existsSync(library.paths.filesDir), false)
  })

  it('refuses an ancestor redirected above the configured artifact store', async () => {
    const external = join(root, 'external')
    mkdirSync(external)
    const link = join(root, 'redirect')
    symlinkSync(external, link, 'dir')
    const home = join(link, 'profile')
    const storeDir = join(home, 'omnimux', 'assets')
    const paths = { trustedRoot: home, dir: storeDir, artifactsDir: join(storeDir, 'artifacts') }
    const { dispatcher, artifacts, library } = makeDispatcher({ storeDir, paths })
    const artifact = artifacts.report(join(realDir, 'hero.png'), { agent: 'image_generate' }, 'Preview')
    const promoted = await dispatcher.dispatch(post('/omnimux/assets/library', { artifact_id: artifact.id }))
    assert.equal(promoted.body.error, 'path-denied')
    assert.equal(library.revision(), 0)
    assert.equal(existsSync(library.paths.filesDir), false)
  })

  it('creates a creative asset over POST /library', async () => {
    const { dispatcher, library } = makeDispatcher({ picker: pickFixture })
    await dispatcher.dispatch(post('/omnimux/assets/pick', { kind: 'directory' }))
    const nested = join(realDir, 'looks')
    mkdirSync(nested)
    writeFileSync(join(nested, 'front.png'), 'png')
    const created = await dispatcher.dispatch(post('/omnimux/assets/library', {
      name: '林晓',
      type: 'character',
      description: '冷白皮',
      files: [{ real_path: realDir }],
    }))
    assert.equal(created.status, 200)
    assert.equal(created.body.asset.type, 'character')
    assert.equal(created.body.asset.cite, '@角色/林晓')
    assert.equal(library.list().length, 1)

    const conflict = await dispatcher.dispatch(post('/omnimux/assets/library', { name: '林晓', type: 'scene' }))
    assert.equal(conflict.status, 409)
    assert.equal(conflict.body.error, 'name-conflict')

    const updated = await dispatcher.dispatch(post('/omnimux/assets/library/update', {
      id: created.body.asset.id,
      description: '冷白皮长直发',
    }))
    assert.equal(updated.status, 200)
    assert.equal(updated.body.asset.description, '冷白皮长直发')

    const listed = await dispatcher.dispatch({ method: 'GET', url: '/omnimux/assets/library?type=character&q=冷白' })
    assert.equal(listed.status, 200)
    assert.equal(listed.body.assets.length, 1)

    const fileId = created.body.asset.files[0].id
    const layer = await dispatcher.dispatch({
      method: 'GET',
      url: `/omnimux/assets/library/files?id=${created.body.asset.id}&file=${fileId}`,
    })
    assert.equal(layer.status, 200)
    assert.equal(layer.body.entries.some((row) => row.name === 'hero.png' && !row.is_dir), true)
    assert.equal(layer.body.entries.some((row) => row.name === 'looks' && row.is_dir), true)
    assert.equal(layer.body.entries.some((row) => row.name === 'front.png'), false)
    const inner = await dispatcher.dispatch({
      method: 'GET',
      url: `/omnimux/assets/library/files?id=${created.body.asset.id}&file=${fileId}&path=looks`,
    })
    assert.equal(inner.body.entries.map((row) => row.name).join(), 'front.png')
    const preview = await dispatcher.dispatch({
      method: 'GET',
      url: `/omnimux/assets/library/preview?id=${created.body.asset.id}&file=${fileId}&path=looks/front.png`,
    })
    assert.equal(preview.status, 200)
    assert.equal(preview.stream.mime, 'image/png')
    assert.equal(preview.stream.absolutePath.endsWith('front.png'), true)
    const previewFolder = await dispatcher.dispatch({
      method: 'GET',
      url: `/omnimux/assets/library/preview?id=${created.body.asset.id}&file=${fileId}`,
    })
    assert.equal(previewFolder.status, 400)
    const escaped = await dispatcher.dispatch({
      method: 'GET',
      url: `/omnimux/assets/library/files?id=${created.body.asset.id}&file=${fileId}&path=..`,
    })
    assert.equal(escaped.status, 400)

    const deleted = await dispatcher.dispatch(post('/omnimux/assets/library/delete', { id: created.body.asset.id }))
    assert.equal(deleted.status, 200)
    assert.equal(library.list().length, 0)
  })

  it('copies on POST /library and returns 413 when disk is short', async () => {
    const { dispatcher, library } = makeDispatcher({ picker: pickFixture })
    await dispatcher.dispatch(post('/omnimux/assets/pick', { kind: 'file' }))
    const created = await dispatcher.dispatch(post('/omnimux/assets/library', {
      name: '副本',
      type: 'character',
      files: [{ real_path: join(realDir, 'hero.png') }],
    }))
    assert.equal(created.status, 200)
    assert.equal(created.body.asset.files[0].relative_path.startsWith(`data/files/${created.body.asset.id}/`), true)
    assert.equal(JSON.stringify(created.body.asset.files[0].relative_path).includes('/Users'), false)
    const listed = library.list()
    assert.equal(listed[0].files[0].real_path.startsWith(join(root, 'store')), true)
  })
})

describe('AssetsDispatcher reveal route', () => {
  /** Seed one directory-backed asset and return its asset/file ids. */
  async function seedDirectoryAsset(dispatcher, name = '科技Vlogger') {
    mkdirSync(join(realDir, 'looks'), { recursive: true })
    writeFileSync(join(realDir, 'looks', 'front.png'), 'png')
    await dispatcher.dispatch(post('/omnimux/assets/pick', { kind: 'directory' }))
    const created = await dispatcher.dispatch(post('/omnimux/assets/library', {
      name,
      type: 'custom',
      files: [{ real_path: realDir }],
    }))
    assert.equal(created.status, 200)
    return { id: created.body.asset.id, fileId: created.body.asset.files[0].id }
  }

  it('opens a folder entry directly and selects a file entry in place', async () => {
    const calls = []
    const { dispatcher } = makeDispatcher({
      picker: pickFixture,
      platform: 'darwin',
      run: async (command, args) => { calls.push({ command, args }) },
    })
    const { id, fileId } = await seedDirectoryAsset(dispatcher)

    const folder = await dispatcher.dispatch(post('/omnimux/assets/library/reveal', { id, file: fileId }))
    assert.equal(folder.status, 200)
    assert.equal(folder.body.isDirectory, true)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].command, '/usr/bin/open')
    assert.deepEqual(calls[0].args, ['--', folder.body.path])

    const file = await dispatcher.dispatch(post('/omnimux/assets/library/reveal', {
      id, file: fileId, path: 'hero.png',
    }))
    assert.equal(file.status, 200)
    assert.equal(file.body.isDirectory, false)
    assert.equal(file.body.path.endsWith('hero.png'), true)
    assert.deepEqual(calls[1].args, ['-R', '--', file.body.path])
  })

  it('refuses an escaping sub path without spawning a helper', async () => {
    const calls = []
    const { dispatcher } = makeDispatcher({
      picker: pickFixture,
      platform: 'darwin',
      run: async (command, args) => { calls.push({ command, args }) },
    })
    const { id, fileId } = await seedDirectoryAsset(dispatcher)

    const escaped = await dispatcher.dispatch(post('/omnimux/assets/library/reveal', {
      id, file: fileId, path: '../../..',
    }))
    assert.equal(escaped.status, 400)
    assert.equal(escaped.body.error, 'path-denied')
    assert.equal(calls.length, 0)
  })

  it('answers 501 off macOS and 500 when the helper fails', async () => {
    const foreign = makeDispatcher({ picker: pickFixture, platform: 'linux', run: async () => {} })
    const seeded = await seedDirectoryAsset(foreign.dispatcher)
    const unsupported = await foreign.dispatcher.dispatch(post('/omnimux/assets/library/reveal', {
      id: seeded.id, file: seeded.fileId,
    }))
    assert.equal(unsupported.status, 501)
    assert.equal(unsupported.body.error, 'reveal-unsupported')

    const failing = makeDispatcher({ picker: pickFixture, platform: 'darwin', run: async () => { throw new Error('boom') } })
    const broken = await seedDirectoryAsset(failing.dispatcher, '科技Vlogger二')
    const failed = await failing.dispatcher.dispatch(post('/omnimux/assets/library/reveal', {
      id: broken.id, file: broken.fileId,
    }))
    assert.equal(failed.status, 500)
    assert.equal(failed.body.error, 'reveal-failed')
  })

  it('reports an unknown asset and an unknown file ref', async () => {
    const { dispatcher } = makeDispatcher({ picker: pickFixture, platform: 'darwin', run: async () => {} })
    const missingAsset = await dispatcher.dispatch(post('/omnimux/assets/library/reveal', {
      id: 'ast_deadbeef', file: 'f1',
    }))
    assert.equal(missingAsset.status, 404)
    assert.equal(missingAsset.body.error, 'asset-not-found')

    const { id } = await seedDirectoryAsset(dispatcher)
    const missingFile = await dispatcher.dispatch(post('/omnimux/assets/library/reveal', { id, file: 'nope' }))
    assert.equal(missingFile.status, 400)
    assert.equal(missingFile.body.error, 'path-not-found')
  })
})

describe('AssetsDispatcher loopback guard', () => {
  it('rejects cross-origin POST writes with 403 not-local', async () => {
    const { dispatcher } = makeDispatcher()
    const evil = post('/omnimux/assets/mappings', { path: realDir, name: 'x' }, { origin: 'http://evil.example' })
    const result = await dispatcher.dispatch(evil)
    assert.equal(result.status, 403)
    assert.equal(result.body.error, 'not-local')

    const crossSite = post('/omnimux/assets/mappings', { path: realDir, name: 'x' }, { secFetchSite: 'cross-site' })
    const refused = await dispatcher.dispatch(crossSite)
    assert.equal(refused.status, 403)
    assert.equal(refused.body.error, 'not-local')
  })

  it('accepts localhost origins and same-origin fetches', async () => {
    const { dispatcher } = makeDispatcher()
    const local = post('/omnimux/assets/mappings', { path: realDir, name: 'x' }, { origin: 'http://127.0.0.1:3210' })
    const a = await dispatcher.dispatch(local)
    assert.equal(a.status, 200)
    const sameOrigin = post('/omnimux/assets/mappings', { path: realDir, name: 'y' }, { secFetchSite: 'same-origin' })
    const b = await dispatcher.dispatch(sameOrigin)
    assert.equal(b.status, 200)
  })
})

describe('AssetsDispatcher mappings routes', () => {
  it('validates JSON bodies with invalid-json', async () => {
    const { dispatcher } = makeDispatcher()
    const bad = await dispatcher.dispatch(post('/omnimux/assets/mappings', null))
    assert.equal(bad.status, 400)
    assert.equal(bad.body.error, 'invalid-json')
  })

  it('adds, renames, lists files, rescans, and deletes mappings', async () => {
    const { dispatcher } = makeDispatcher()

    const added = await dispatcher.dispatch(post('/omnimux/assets/mappings', { path: realDir, name: '素材' }))
    assert.equal(added.status, 200)
    const id = added.body.mapping.id
    assert.equal(added.body.mapping.status, 'ok')

    const files = await dispatcher.dispatch({ method: 'GET', url: `/omnimux/assets/mappings/files?id=${id}` })
    assert.equal(files.status, 200)
    assert.equal(files.body.files.length, 1)
    assert.equal(files.body.files[0].name, 'hero.png')

    const renamed = await dispatcher.dispatch(post('/omnimux/assets/mappings/rename', { id, name: '新名字' }))
    assert.equal(renamed.status, 200)
    assert.equal(renamed.body.mapping.display_name, '新名字')

    const rescan = await dispatcher.dispatch(post('/omnimux/assets/mappings/rescan', { id }))
    assert.equal(rescan.status, 200)
    assert.equal(rescan.body.files.length, 1)

    const deleted = await dispatcher.dispatch(post('/omnimux/assets/mappings/delete', { id }))
    assert.equal(deleted.status, 200)
    assert.equal(typeof deleted.body.mrev, 'number')

    const missing = await dispatcher.dispatch(post('/omnimux/assets/mappings/delete', { id }))
    assert.equal(missing.status, 404)
    assert.equal(missing.body.error, 'mapping-not-found')
  })

  it('surfaces path validation failures as 400 error codes', async () => {
    const { dispatcher } = makeDispatcher()
    const notFound = await dispatcher.dispatch(post('/omnimux/assets/mappings', { path: join(root, 'nope'), name: 'x' }))
    assert.equal(notFound.status, 400)
    assert.equal(notFound.body.error, 'path-not-found')

    const noName = await dispatcher.dispatch(post('/omnimux/assets/mappings', { path: realDir, name: '' }))
    assert.equal(noName.status, 400)
    assert.equal(noName.body.error, 'name-required')
  })

  it('drills into sub directories with relative paths, and refuses escapes', async () => {
    mkdirSync(join(realDir, 'nested'))
    writeFileSync(join(realDir, 'nested', 'deep.png'), 'png')
    const { dispatcher } = makeDispatcher()
    const added = await dispatcher.dispatch(post('/omnimux/assets/mappings', { path: realDir, name: '根' }))
    const id = added.body.mapping.id

    const sub = await dispatcher.dispatch({ method: 'GET', url: `/omnimux/assets/mappings/files?id=${id}&path=nested` })
    assert.equal(sub.status, 200)
    assert.equal(sub.body.files.length, 1)
    assert.equal(sub.body.files[0].name, 'deep.png')
    assert.equal(sub.body.files[0].relative_path, 'nested/deep.png')

    const escapeAttempt = await dispatcher.dispatch({ method: 'GET', url: `/omnimux/assets/mappings/files?id=${id}&path=..%2F..` })
    assert.equal(escapeAttempt.status, 400)
    assert.equal(escapeAttempt.body.error, 'path-denied')

    const missing = await dispatcher.dispatch({ method: 'GET', url: `/omnimux/assets/mappings/files?id=${id}&path=no-such-sub` })
    assert.equal(missing.status, 400)
    assert.equal(missing.body.error, 'path-not-found')
  })

  it('accepts a file path and lists it as a single-entry file mapping', async () => {
    const { dispatcher } = makeDispatcher()
    const added = await dispatcher.dispatch(post('/omnimux/assets/mappings', { path: join(realDir, 'hero.png'), name: '单图' }))
    assert.equal(added.status, 200)
    assert.equal(added.body.mapping.kind, 'file')

    const files = await dispatcher.dispatch({ method: 'GET', url: `/omnimux/assets/mappings/files?id=${added.body.mapping.id}` })
    assert.equal(files.status, 200)
    assert.equal(files.body.files.length, 1)
    assert.equal(files.body.files[0].name, 'hero.png')
    assert.equal(files.body.files[0].is_dir, false)
  })

  it('picks a native path through the injected picker', async () => {
    const { dispatcher } = makeDispatcher({
      picker: async (kind) => ({
        path: kind === 'file' ? '/tmp/a.png' : '/tmp/dir',
        paths: kind === 'file' ? ['/tmp/a.png', '/tmp/b.jpg'] : ['/tmp/dir'],
      }),
    })
    const pickedFile = await dispatcher.dispatch(post('/omnimux/assets/pick', { kind: 'file' }))
    assert.equal(pickedFile.status, 200)
    assert.equal(pickedFile.body.path, '/tmp/a.png')
    assert.deepEqual(pickedFile.body.paths, ['/tmp/a.png', '/tmp/b.jpg'])

    const pickedDir = await dispatcher.dispatch(post('/omnimux/assets/pick', {}))
    assert.equal(pickedDir.body.path, '/tmp/dir')
    assert.deepEqual(pickedDir.body.paths, ['/tmp/dir'])
  })

  it('reports picker cancellation as a null path', async () => {
    const { dispatcher } = makeDispatcher({ picker: async () => ({ path: null, paths: [] }) })
    const cancelled = await dispatcher.dispatch(post('/omnimux/assets/pick', { kind: 'directory' }))
    assert.equal(cancelled.status, 200)
    assert.equal(cancelled.body.path, null)
    assert.deepEqual(cancelled.body.paths, [])
  })

  it('uses the hub nativeFilePicker seam by default and forwards the assets prompt', async () => {
    const calls = []
    const { dispatcher } = makeDispatcher({
      getService: (name) => (name === 'nativeFilePicker'
        ? {
            pick: async (kind, options) => {
              calls.push({ kind, options })
              return { path: '/tmp/a.png', paths: ['/tmp/a.png'] }
            },
          }
        : undefined),
    })
    const picked = await dispatcher.dispatch(post('/omnimux/assets/pick', { kind: 'file' }))
    assert.equal(picked.status, 200)
    assert.deepEqual(picked.body, { path: '/tmp/a.png', paths: ['/tmp/a.png'] })
    assert.deepEqual(calls, [{ kind: 'file', options: { prompt: '选择要添加的文件' } }])
  })

  it('answers 503 picker-unavailable when the hub seam is missing', async () => {
    const { dispatcher } = makeDispatcher({ getService: () => undefined })
    const missing = await dispatcher.dispatch(post('/omnimux/assets/pick', { kind: 'file' }))
    assert.equal(missing.status, 503)
    assert.equal(missing.body.error, 'picker-unavailable')
  })

  it('maps coded picker failures to 400 / 501 / 500 and unknown errors to internal', async () => {
    for (const [code, status] of [['picker-invalid-kind', 400], ['picker-unsupported', 501], ['picker-failed', 500]]) {
      const { dispatcher } = makeDispatcher({
        picker: async () => { throw Object.assign(new Error(code), { code }) },
      })
      const result = await dispatcher.dispatch(post('/omnimux/assets/pick', { kind: 'file' }))
      assert.equal(result.status, status, code)
      assert.equal(result.body.error, code)
    }
    const { dispatcher } = makeDispatcher({
      picker: async () => { throw new Error('boom') },
    })
    const plain = await dispatcher.dispatch(post('/omnimux/assets/pick', { kind: 'file' }))
    assert.equal(plain.status, 500)
    assert.equal(plain.body.error, 'internal')
  })
})

describe('AssetsDispatcher artifacts routes', () => {
  it('lists, filters by type, and resolves details', async () => {
    const { dispatcher, artifacts } = makeDispatcher()
    writeFileSync(join(realDir, 'out.json'), '{}')
    const artifact = artifacts.report(join(realDir, 'out.json'), { agent: 'a', run_id: 'r' })

    const empty = await dispatcher.dispatch({ method: 'GET', url: '/omnimux/assets/artifacts' })
    assert.equal(empty.status, 200)
    assert.equal(empty.body.artifacts.length, 1)

    const sameRev = await dispatcher.dispatch({ method: 'GET', url: `/omnimux/assets/artifacts?arev=${empty.body.arev}` })
    assert.equal(sameRev.body.unchanged, true)

    const filtered = await dispatcher.dispatch({ method: 'GET', url: '/omnimux/assets/artifacts?type=image' })
    assert.equal(filtered.status, 200)
    assert.equal(filtered.body.artifacts.length, 0)

    const detail = await dispatcher.dispatch({ method: 'GET', url: `/omnimux/assets/artifacts/detail?id=${artifact.id}` })
    assert.equal(detail.status, 200)
    assert.equal(detail.body.artifact.id, artifact.id)

    const missing = await dispatcher.dispatch({ method: 'GET', url: '/omnimux/assets/artifacts/detail?id=art_missing' })
    assert.equal(missing.status, 404)
    assert.equal(missing.body.error, 'artifact-not-found')
  })
})

describe('AssetsDispatcher unknown routes', () => {
  it('answers 404 with a structured error body', async () => {
    const { dispatcher } = makeDispatcher()
    const result = await dispatcher.dispatch({ method: 'GET', url: '/omnimux/assets/nope' })
    assert.equal(result.status, 404)
    assert.equal(result.body.error, 'not-found')
  })
})

describe('Assets routes serialized response guard', () => {
  it('returns ordinary asset prose through registered HTTP create, update, list, state, and detail routes', async () => {
    const { dispatcher } = makeDispatcher({ picker: pickFixture })
    const routes = await openRegisteredRoutes(dispatcher)
    try {
      await requestJson(routes.port, { method: 'POST', path: '/omnimux/assets/pick', body: { kind: 'file' } })
      const created = await requestJson(routes.port, {
        method: 'POST',
        path: '/omnimux/assets/library',
        body: {
          name: 'Task-owned',
          type: 'character',
          description: 'risk-taking\n\t\\ ordinary prose',
          tags: ['Task-owned', 'risk-taking'],
          files: [{ real_path: join(realDir, 'hero.png'), original_name: 'Task-owned-risk-taking.png' }],
        },
      })
      assert.equal(created.status, 200)
      assert.equal(created.contentType, 'application/json; charset=utf-8')
      assert.equal(created.body.asset.name, 'Task-owned')
      assert.equal(created.body.asset.description, 'risk-taking\n\t\\ ordinary prose')
      assert.deepEqual(created.body.asset.tags, ['Task-owned', 'risk-taking'])
      assert.equal(created.body.asset.files[0].original_name, 'Task-owned-risk-taking.png')

      const id = created.body.asset.id
      await requestJson(routes.port, { method: 'POST', path: '/omnimux/assets/pick', body: { kind: 'file' } })
      const updated = await requestJson(routes.port, {
        method: 'POST',
        path: '/omnimux/assets/library/update',
        body: {
          id,
          name: 'Task-owned revised',
          description: 'risk-taking revised\n\t\\ prose',
          tags: ['Task-owned', 'risk-taking', 'ordinary'],
          files: [{ real_path: join(realDir, 'hero.png'), original_name: 'Task-owned-risk-taking-revised.png' }],
        },
      })
      assert.equal(updated.status, 200)
      assert.equal(updated.body.asset.name, 'Task-owned revised')
      assert.equal(updated.body.asset.description, 'risk-taking revised\n\t\\ prose')
      assert.equal(updated.body.asset.files[0].original_name, 'Task-owned-risk-taking-revised.png')

      const listed = await requestJson(routes.port, { path: '/omnimux/assets/library' })
      assert.equal(listed.status, 200)
      assert.equal(listed.body.assets[0].name, 'Task-owned revised')
      assert.equal(listed.body.assets[0].tags[1], 'risk-taking')

      const state = await requestJson(routes.port, { path: '/omnimux/assets/state' })
      assert.equal(state.status, 200)
      assert.equal(state.body.assets[0].description, 'risk-taking revised\n\t\\ prose')

      const detail = await requestJson(routes.port, { path: `/omnimux/assets/library/detail?id=${id}` })
      assert.equal(detail.status, 200)
      assert.equal(detail.body.asset.files[0].original_name, 'Task-owned-risk-taking-revised.png')
    } finally {
      await routes.close()
    }
  })

  it('refuses synthetic secrets returned by the real asset create, update, list, state, and detail paths', async () => {
    const { dispatcher, library } = makeDispatcher()
    const routes = await openRegisteredRoutes(dispatcher)
    try {
      const created = await requestJson(routes.port, {
        method: 'POST',
        path: '/omnimux/assets/library',
        body: { name: 'sk-a', type: 'character' },
      })
      assertRefused(created, 'sk-a')
      const createdId = library.list()[0].id

      assertRefused(await requestJson(routes.port, { path: '/omnimux/assets/library' }), 'sk-a')
      assertRefused(await requestJson(routes.port, { path: '/omnimux/assets/state' }), 'sk-a')
      assertRefused(await requestJson(routes.port, { path: `/omnimux/assets/library/detail?id=${createdId}` }), 'sk-a')

      const safe = await requestJson(routes.port, {
        method: 'POST',
        path: '/omnimux/assets/library',
        body: { name: 'ordinary asset', type: 'character' },
      })
      assert.equal(safe.status, 200)
      const updated = await requestJson(routes.port, {
        method: 'POST',
        path: '/omnimux/assets/library/update',
        body: { id: safe.body.asset.id, description: 'Bearer sk-a' },
      })
      assertRefused(updated, 'Bearer sk-a')
    } finally {
      await routes.close()
    }
  })

  it('checks serialized keys and values for token boundaries without reserializing response objects', async () => {
    let body = { text: 'Task-owned risk-taking prefixsk-a', escaped: 'line\n\t\\ prose', upper: 'ACCESS_TOKEN' }
    const routes = await openRegisteredRoutes({
      dispatch: async () => ({ status: 201, body }),
    })
    try {
      const ordinary = await requestJson(routes.port, { path: '/omnimux/assets/arbitrary' })
      assert.equal(ordinary.status, 201)
      assert.deepEqual(ordinary.body, body)

      const tail = Array.from({ length: 21 }, () => 'ordinary')
      tail.push('sk-a')
      let deep = { value: 'sk-a' }
      for (let depth = 0; depth < 9; depth += 1) deep = { next: deep }
      const rejected = [
        ['standalone', { value: 'sk-a' }, 'sk-a'],
        ['long', { value: 'sk-abcdefghijklmnop' }, 'sk-abcdefghijklmnop'],
        ['project prefix', { value: 'sk-proj-a' }, 'sk-proj-a'],
        ['service-account prefix', { value: 'sk-svcacct-a' }, 'sk-svcacct-a'],
        ['project separator', { value: 'proj sk-a' }, 'proj sk-a'],
        ['service-account separator', { value: 'svcacct/sk-a' }, 'svcacct/sk-a'],
        ['Bearer', { value: 'Bearer sk-a' }, 'Bearer sk-a'],
        ['URL', { value: 'https://example.test/sk-a' }, 'https://example.test/sk-a'],
        ['Chinese separator', { value: '中文sk-a' }, '中文sk-a'],
        ['underscore separator', { value: 'proj_sk-a' }, 'proj_sk-a'],
        ['escaped newline', { value: ['line', 'sk-a'].join('\n') }, 'sk-a'],
        ['escaped tab', { value: ['line', 'sk-a'].join('\t') }, 'sk-a'],
        ['escaped backslash', { value: 'line\\sk-a' }, 'sk-a'],
        ['escaped quote', { value: 'line\"sk-a' }, 'sk-a'],
        ['key', { 'sk-a': 'ordinary' }, 'sk-a'],
        ['nested array', { rows: [{ value: 'sk-a' }] }, 'sk-a'],
        ['array tail', { rows: tail }, 'sk-a'],
        ['deep object', deep, 'sk-a'],
        ['access_token prose', { value: 'the access_token field is sensitive' }, 'access_token'],
        ['nested access_token key', { rows: [{ access_token: null }] }, 'access_token'],
        ['access_token suffix key', { access_token_suffix: 'ordinary' }, 'access_token'],
      ]
      for (const [label, next, original] of rejected) {
        body = next
        const response = await requestJson(routes.port, { path: '/omnimux/assets/arbitrary' })
        assertRefused(response, original)
      }

      let getterReads = 0
      body = {
        get value() {
          getterReads += 1
          return 'sk-a'
        },
      }
      assertRefused(await requestJson(routes.port, { path: '/omnimux/assets/arbitrary' }), 'sk-a')
      assert.equal(getterReads, 1)

      let toJsonCalls = 0
      body = {
        toJSON() {
          toJsonCalls += 1
          return 'Bearer sk-a'
        },
      }
      assertRefused(await requestJson(routes.port, { path: '/omnimux/assets/arbitrary' }), 'Bearer sk-a')
      assert.equal(toJsonCalls, 1)

      body = { boxed: new String('sk-a') }
      assertRefused(await requestJson(routes.port, { path: '/omnimux/assets/arbitrary' }), 'sk-a')

      const cyclic = {}
      cyclic.self = cyclic
      body = cyclic
      const failedSerialization = await requestJson(routes.port, { path: '/omnimux/assets/arbitrary' })
      assert.equal(failedSerialization.status, 500)
      assert.deepEqual(failedSerialization.body, { error: 'internal', message: 'internal error' })
    } finally {
      await routes.close()
    }
  })
})

describe('Cloud catalog metadata routes', () => {
  /**
   * A dispatcher over a minimal on-disk catalog: `manifest.json`, a flat
   * `index.json`, and one category page — the same three files the real
   * catalog builder writes.
   */
  function makeCloudDispatcher() {
    const catalogDir = join(root, 'catalog')
    mkdirSync(join(catalogDir, 'scene'), { recursive: true })
    const rows = [
      {
        id: 'scene-aaa',
        category: 'scene',
        sub_category: '',
        name: 'Bedroom',
        description: '',
        media_type: 'image',
        tags: [],
        meta: {},
      },
    ]
    writeFileSync(join(catalogDir, 'manifest.json'), JSON.stringify({
      version: 1,
      pageSize: 24,
      totalAssets: rows.length,
      sourceRoot: '',
      categories: [{ id: 'scene', zh: '场景', en: 'Scenes', total: 1, pages: 1 }],
    }))
    writeFileSync(join(catalogDir, 'index.json'), JSON.stringify(rows))
    writeFileSync(join(catalogDir, 'scene', 'page-0000.json'), JSON.stringify({
      scope: 'scene',
      page: 0,
      pageSize: 24,
      total: 1,
      totalPages: 1,
      items: rows,
    }))

    const { mappings, artifacts, library } = makeDispatcher()
    return createAssetsDispatcher({
      mappings,
      artifacts,
      library,
      cloud: createCloudCatalog({ catalogDir }),
    })
  }

  it('answers the manifest under both the bare name and manifest.json', async () => {
    const dispatcher = makeCloudDispatcher()

    const bare = await dispatcher.dispatch({ method: 'GET', url: '/omnimux/assets/cloud/manifest' })
    assert.equal(bare.status, 200)
    assert.equal(bare.body.totalAssets, 1)

    const dotted = await dispatcher.dispatch({ method: 'GET', url: '/omnimux/assets/cloud/manifest.json' })
    assert.equal(dotted.status, 200)
    assert.equal(dotted.body.totalAssets, 1)
    assert.deepEqual(dotted.body.categories, bare.body.categories)
  })

  it('serves the flat index as a file instead of reading it as a page path', async () => {
    const dispatcher = makeCloudDispatcher()

    const response = await dispatcher.dispatch({ method: 'GET', url: '/omnimux/assets/cloud/index.json' })
    assert.equal(response.status, 200)
    assert.equal(response.stream.mime, 'application/json; charset=utf-8')
    assert.equal(response.stream.absolutePath.endsWith('index.json'), true)

    const bare = await dispatcher.dispatch({ method: 'GET', url: '/omnimux/assets/cloud/index' })
    assert.equal(bare.status, 200)
    assert.equal(bare.stream.absolutePath.endsWith('index.json'), true)
  })

  it('serves the paths the client asks for through the registered prefix route', async () => {
    const routes = await openRegisteredRoutes(makeCloudDispatcher())
    try {
      const manifest = await requestJson(routes.port, { path: '/omnimux/assets/cloud/manifest.json' })
      assert.equal(manifest.status, 200)
      assert.equal(manifest.body.totalAssets, 1)

      const index = await requestJson(routes.port, { path: '/omnimux/assets/cloud/index.json' })
      assert.equal(index.status, 200)
      assert.equal(Array.isArray(index.body), true)
      assert.equal(index.body[0].id, 'scene-aaa')
    } finally {
      await routes.close()
    }
  })

  it('still resolves a category page through the page route', async () => {    const dispatcher = makeCloudDispatcher()

    const page = await dispatcher.dispatch({ method: 'GET', url: '/omnimux/assets/cloud/scene/page-0000.json' })
    assert.equal(page.status, 200)
    assert.equal(page.stream.absolutePath.endsWith(join('scene', 'page-0000.json')), true)
  })

  it('reports a malformed page path as a page error, not as a missing catalog', async () => {
    const dispatcher = makeCloudDispatcher()

    const response = await dispatcher.dispatch({ method: 'GET', url: '/omnimux/assets/cloud/manifest.xml' })
    assert.equal(response.status, 404)
    assert.match(response.body.message, /catalog page path/)
  })

  it('percent-encodes non-ASCII media URLs in the 302 Location header (#3028)', async () => {
    // Object keys keep the library's original spelling, which is not a legal
    // header value: an unencoded Location throws in writeHead and reports a
    // fake 500. The voiceover shelf is the real-world carrier.
    const catalogDir = join(root, 'catalog')
    mkdirSync(catalogDir, { recursive: true })
    const rows = [{
      id: 'audio-voiceover-zh',
      category: 'audio',
      sub_category: 'voiceover',
      name: '中文音',
      description: '',
      media_type: 'audio',
      media_url: 'https://cdn.example.com/audio/voiceover/女声/6月5日.MP3',
      cover_url: '',
      tags: [],
      meta: {},
    }]
    writeFileSync(join(catalogDir, 'manifest.json'), JSON.stringify({
      version: 1, pageSize: 24, totalAssets: 1, sourceRoot: '',
      categories: [{ id: 'audio', zh: '声音', en: 'Audio', total: 1, pages: 1 }],
    }))
    writeFileSync(join(catalogDir, 'index.json'), JSON.stringify(rows))
    const { mappings, artifacts, library } = makeDispatcher()
    const dispatcher = createAssetsDispatcher({
      mappings, artifacts, library,
      cloud: createCloudCatalog({ catalogDir }),
    })
    const result = await dispatcher.dispatch({ method: 'GET', url: '/omnimux/assets/cloud/media?id=audio-voiceover-zh' })
    assert.equal(result.status, 302)
    assert.match(result.redirect, /^https:\/\/cdn\.example\.com\/audio\/voiceover\//)
    assert.doesNotMatch(result.redirect, /[\u4e00-\u9fff ]/, 'Location must be percent-encoded')
    assert.equal(decodeURIComponent(result.redirect.split('audio/voiceover/')[1]), '女声/6月5日.MP3')
  })
})

/**
 * 真实资产库分类体系的路由覆盖。
 *
 * 二级分类 id 由构建脚本 slug 化，`style/live-action` 这类连字符 id 是常规产物而
 * 不是例外。测试输入是仓库里真实 manifest 的每一个二级分类，而不是一个手写的
 * 样例作用域：路由正则少放行一个字符类，整架二级分类就会一起 404，样例作用域
 * 恰恰会漏掉这种整架失败。
 *
 * `character/character_filtered` 是 manifest 声明但目录里没有分片的筛选作用域，
 * 它由 `/filter` 查询路由回答，因此分片断言只覆盖磁盘上真有分片的二级分类；
 * 路径解析断言对它同样生效。
 */
describe('Real catalog sub-category routing', () => {
  const REAL_CATALOG_DIR = fileURLToPath(new URL('../cloud-catalog/', import.meta.url))
  const realManifest = JSON.parse(readFileSync(join(REAL_CATALOG_DIR, 'manifest.json'), 'utf8'))
  const subCategories = realManifest.categories.flatMap((category) =>
    (category.sub_categories ?? []).map((sub) => ({ scope: `${category.id}/${sub.id}`, segments: [category.id, sub.id] })),
  )

  function makeRealCatalogDispatcher() {
    const { mappings, artifacts, library } = makeDispatcher()
    return createAssetsDispatcher({
      mappings,
      artifacts,
      library,
      cloud: createCloudCatalog({ catalogDir: REAL_CATALOG_DIR }),
    })
  }

  it('reads a manifest that declares sub-categories', () => {
    assert.ok(subCategories.length > 0, 'the shipped manifest must declare sub-categories')
  })

  it('resolves every declared sub-category page inside the catalog directory', () => {
    for (const { scope, segments } of subCategories) {
      const file = resolveCatalogPagePath(REAL_CATALOG_DIR, [...segments, 'page-0000.json'])
      assert.equal(file, join(REAL_CATALOG_DIR, ...segments, 'page-0000.json'), scope)
    }
  })

  it('serves page-0000.json for every sub-category that has a shard on disk', async () => {
    const dispatcher = makeRealCatalogDispatcher()
    const served = []
    for (const { scope, segments } of subCategories) {
      const expected = join(REAL_CATALOG_DIR, ...segments, 'page-0000.json')
      if (!existsSync(expected)) continue
      const response = await dispatcher.dispatch({
        method: 'GET',
        url: `/omnimux/assets/cloud/${scope}/page-0000.json`,
      })
      assert.equal(response.status, 200, scope)
      assert.equal(response.stream.mime, 'application/json; charset=utf-8', scope)
      assert.equal(response.stream.absolutePath, expected, scope)
      served.push(scope)
    }
    assert.ok(served.length > 0, 'no sub-category shard was exercised')
    assert.ok(
      served.some((scope) => scope.includes('-')),
      'the served set must include the hyphenated ids the taxonomy produces',
    )
  })

  it('answers hyphenated sub-category shards over the registered HTTP route', async () => {
    const shardScopes = subCategories.filter(({ segments }) =>
      existsSync(join(REAL_CATALOG_DIR, ...segments, 'page-0000.json')),
    )
    const hyphenated = shardScopes.filter(({ scope }) => scope.includes('-'))
    assert.ok(hyphenated.length > 0, 'the taxonomy is expected to produce hyphenated ids')

    const routes = await openRegisteredRoutes(makeRealCatalogDispatcher())
    try {
      for (const { scope } of hyphenated) {
        const response = await requestJson(routes.port, { path: `/omnimux/assets/cloud/${scope}/page-0000.json` })
        assert.equal(response.status, 200, scope)
        assert.equal(response.body.scope, scope, scope)
        assert.equal(Array.isArray(response.body.items), true, scope)
      }
    } finally {
      await routes.close()
    }
  })

  it('shuffles bundled scopes across all pages with no duplicates, short pages, or discarded fields', async () => {
    const dispatcher = makeRealCatalogDispatcher()
    for (const scope of ['all', 'scene', 'scene/city', 'style']) {
      const physical = (page) => readFileSync(join(REAL_CATALOG_DIR, scope, `page-${String(page).padStart(4, '0')}.json`), 'utf8')
      const { totalPages } = JSON.parse(physical(0))
      const expectedPages = Array.from({ length: totalPages }, (_, page) => JSON.parse(physical(page)))
      const originals = expectedPages.flatMap((page) => page.items)
      const get = (page, seed) => dispatcher.dispatch({
        method: 'GET', url: `/omnimux/assets/cloud/${scope}/page-${page}.json?version=1&shuffle_seed=${seed}`,
      })
      const first = await get(0, 'session-a')
      assert.equal(first.status, 200)
      assert.ok(first.body?.items, 'seeded pages use the shuffled page envelope')
      assert.deepEqual((await get(0, 'session-a')).body, first.body)
      assert.notDeepEqual((await get(0, 'session-b')).body.items, first.body.items)
      assert.notDeepEqual(first.body.items, expectedPages[0].items)
      const actual = []
      for (const [page, original] of expectedPages.entries()) {
        const response = await get(page, 'session-a')
        assert.equal(response.status, 200, scope)
        assert.equal(response.body.page, page)
        assert.equal(response.body.version, realManifest.version)
        assert.equal(response.body.scope, original.scope, scope)
        assert.equal(response.body.pageSize, original.pageSize, scope)
        assert.equal(response.body.totalPages, original.totalPages, scope)
        assert.equal(response.body.total, original.total, scope)
        assert.equal(response.body.items.length, original.items.length, scope + ':' + page)
        for (const row of response.body.items) actual.push(row)
      }
      const ids = (rows) => rows.map((item) => item.id).toSorted()
      assert.deepEqual(ids(actual), ids(originals), scope)
      assert.deepEqual(actual.toSorted((a, b) => a.id.localeCompare(b.id)), originals.toSorted((a, b) => a.id.localeCompare(b.id)), scope)
      if (scope === 'scene') {
        assert.notDeepEqual(ids(first.body.items), ids(expectedPages[0].items))
        assert.equal((await get(totalPages, 'session-a')).status, 404)
        const stale = await dispatcher.dispatch({ method: 'GET', url: '/omnimux/assets/cloud/scene/page-0.json?version=stale&shuffle_seed=session-a' })
        assert.equal(stale.status, 409)
        const unseeded = await dispatcher.dispatch({ method: 'GET', url: '/omnimux/assets/cloud/scene/page-0.json?version=1' })
        assert.equal(unseeded.status, 200)
        assert.equal(readFileSync(unseeded.stream.absolutePath, 'utf8'), physical(0))
      }
    }
  })

  it('randomizes only seeded character filtering on the bundled index', async () => {
    const dispatcher = makeRealCatalogDispatcher()
    const query = '/omnimux/assets/cloud/filter?dims=1female&version=1&limit=17'
    const list = async (seed) => {
      const ids = []
      for (let offset = 0, total = 1; offset < total; offset += 17) {
        const result = await dispatcher.dispatch({ method: 'GET', url: query + '&offset=' + offset + seed })
        assert.equal(result.status, 200)
        total = result.body.total
        for (const row of result.body.items) {
          assert.equal(row.category, 'character')
          ids.push(row.id)
        }
      }
      return ids
    }
    const original = await list('')
    const seeded = await list('&shuffle_seed=a')
    assert.ok(original.length > 17)
    assert.deepEqual(seeded.toSorted(), original.toSorted())
    assert.notDeepEqual(seeded, original)
    assert.deepEqual(await list('&shuffle_seed=a'), seeded)
    const search = '/omnimux/assets/cloud/search?category=character&dims=1female&q='
    const baseline = await dispatcher.dispatch({ method: 'GET', url: search })
    assert.deepEqual(await dispatcher.dispatch({ method: 'GET', url: search + '&shuffle_seed=a' }), baseline)
  })

  it('keeps refusing traversal and non-id scope segments', async () => {
    const dispatcher = makeRealCatalogDispatcher()
    const refused = [
      'style/%2e%2e/page-0000.json',
      'style/%2E%2E/page-0000.json',
      'style%2flive-action/page-0000.json',
      'style/live-action%2f%2e%2e/page-0000.json',
      '%2e%2e%2fmanifest.json',
      'Style/page-0000.json',
      '-live-action/page-0000.json',
    ]
    for (const suffix of refused) {
      const response = await dispatcher.dispatch({ method: 'GET', url: `/omnimux/assets/cloud/${suffix}` })
      assert.equal(response.status, 404, suffix)
      assert.equal(response.stream, undefined, suffix)
    }
  })
})

/**
 * 角色的八维筛选走查询参数而不是分片目录：组合数远多于目录该承受的文件数，而
 * 服务端手里已有整份 `index.json`。路由必须与分片同形返回，客户端的分页才不必
 * 区分两种来源。
 */
describe('Cloud dimension filter route', () => {
  /** A catalog of four characters on two of the eight dimensions. */
  function makeFilterDispatcher() {
    const catalogDir = join(root, 'filter-catalog')
    mkdirSync(catalogDir, { recursive: true })
    const dims = (gender, scene, pose) => ({
      gender, age: 'Youth', figure: 'Average', name: gender === 'Female' ? 'Ava' : 'Ethan',
      industry: 'General Lifestyle', scene, pose, outfit: 'Casual/Lifestyle',
    })
    const rows = [
      { id: 'character-1', category: 'character', sub_category: 'female', name: 'Ava in car', description: '', media_type: 'video', tags: [], meta: { dims: dims('Female', 'Car', 'Selfie') } },
      { id: 'character-2', category: 'character', sub_category: 'female', name: 'Ava at home', description: '', media_type: 'video', tags: [], meta: { dims: dims('Female', 'Living Room', 'Frontal') } },
      { id: 'character-3', category: 'character', sub_category: 'male', name: 'Ethan in car', description: '', media_type: 'video', tags: [], meta: { dims: dims('Male', 'Car', 'Sitting') } },
      { id: 'audio-1', category: 'audio', sub_category: '', name: 'Voice', description: '', media_type: 'audio', tags: [], meta: {} },
    ]
    writeFileSync(join(catalogDir, 'manifest.json'), JSON.stringify({
      version: 1,
      pageSize: 24,
      totalAssets: rows.length,
      sourceRoot: '',
      categories: [
        { id: 'character', zh: '角色', en: 'Characters', total: 3, pages: 1 },
        { id: 'audio', zh: '声音', en: 'Audio', total: 1, pages: 1 },
      ],
    }))
    writeFileSync(join(catalogDir, 'index.json'), JSON.stringify(rows))

    const { mappings, artifacts, library } = makeDispatcher()
    return createAssetsDispatcher({
      mappings,
      artifacts,
      library,
      cloud: createCloudCatalog({ catalogDir }),
    })
  }

  it('returns the page envelope a shard would, filtered by one dimension', async () => {
    const dispatcher = makeFilterDispatcher()

    const response = await dispatcher.dispatch({ method: 'GET', url: '/omnimux/assets/cloud/filter?dims=1female' })
    assert.equal(response.status, 200)
    assert.equal(response.body.total, 2)
    assert.equal(response.body.totalPages, 1)
    assert.deepEqual(response.body.items.map((row) => row.id), ['character-1', 'character-2'])
  })

  it('narrows on every selected dimension at once', async () => {
    const dispatcher = makeFilterDispatcher()

    const response = await dispatcher.dispatch({ method: 'GET', url: '/omnimux/assets/cloud/filter?dims=1female&dims=1car' })
    assert.equal(response.status, 200)
    assert.equal(response.body.total, 1)
    assert.equal(response.body.items[0].id, 'character-1')
  })

  it('keeps the filtered rows out of every other category', async () => {
    const dispatcher = makeFilterDispatcher()

    const response = await dispatcher.dispatch({ method: 'GET', url: '/omnimux/assets/cloud/filter?dims=1youth' })
    assert.equal(response.status, 200)
    assert.equal(response.body.items.every((row) => row.category === 'character'), true)
  })

  it('matches an unknown token against nothing', async () => {
    const dispatcher = makeFilterDispatcher()

    const response = await dispatcher.dispatch({ method: 'GET', url: '/omnimux/assets/cloud/filter?dims=1nobody' })
    assert.equal(response.status, 200)
    assert.equal(response.body.total, 0)
    assert.deepEqual(response.body.items, [])
  })

  it('refuses a filter with no dimension at all', async () => {
    const dispatcher = makeFilterDispatcher()

    const response = await dispatcher.dispatch({ method: 'GET', url: '/omnimux/assets/cloud/filter' })
    assert.equal(response.status, 400)
    assert.equal(response.body.error, 'catalog-filter-invalid')
  })

  it('narrows a search by the selection, not only by the needle', async () => {
    const dispatcher = makeFilterDispatcher()

    const loose = await dispatcher.dispatch({ method: 'GET', url: '/omnimux/assets/cloud/search?q=Ethan' })
    assert.equal(loose.status, 200)
    assert.equal(loose.body.total, 1)

    const narrowed = await dispatcher.dispatch({ method: 'GET', url: '/omnimux/assets/cloud/search?q=Ethan&dims=1female' })
    assert.equal(narrowed.status, 200)
    assert.equal(narrowed.body.total, 0)
    assert.deepEqual(narrowed.body.items, [])
  })

  it('keeps a searched page inside every selected dimension', async () => {
    const dispatcher = makeFilterDispatcher()

    const response = await dispatcher.dispatch({
      method: 'GET',
      url: '/omnimux/assets/cloud/search?q=Ava&category=character&dims=1female&dims=1car',
    })
    assert.equal(response.status, 200)
    assert.deepEqual(response.body.items.map((row) => row.id), ['character-1'])
  })

  it('leaves an unfiltered search exactly as wide as before', async () => {
    const dispatcher = makeFilterDispatcher()

    const response = await dispatcher.dispatch({ method: 'GET', url: '/omnimux/assets/cloud/search?q=Ava' })
    assert.equal(response.status, 200)
    assert.equal(response.body.total, 2)
  })

  it('filters by media_type and returns facets when include_facets=1 on /omnimux/assets/cloud/search', async () => {
    const catalogDir = join(root, 'facet-catalog')
    mkdirSync(catalogDir, { recursive: true })
    const rows = [
      {
        id: 'scene-img-1',
        category: 'scene',
        sub_category: 'city',
        name: 'City Skyline',
        description: '',
        media_type: 'image',
        media_url: 'https://cdn.example.com/city.jpg',
        cover_url: 'https://cdn.example.com/city.jpg',
        tags: [],
      },
      {
        id: 'scene-vid-1',
        category: 'scene',
        sub_category: 'nature',
        name: 'Ocean Wave',
        description: '',
        media_type: 'video',
        media_url: 'https://cdn.example.com/ocean.mp4',
        cover_url: 'https://cdn.example.com/ocean.jpg',
        tags: [],
      },
    ]
    writeFileSync(join(catalogDir, 'manifest.json'), JSON.stringify({
      version: 1,
      pageSize: 24,
      totalAssets: rows.length,
      categories: [{ id: 'scene', zh: '场景', en: 'Scenes', total: 2, pages: 1, sub_categories: [] }],
    }))
    writeFileSync(join(catalogDir, 'index.json'), JSON.stringify(rows))
    const paths = { dir: root, cacheDir: join(root, 'cache'), artifactsDir: join(root, 'artifacts') }
    const library = createLibraryStore({ paths })
    const cloud = createCloudCatalog({ catalogDir, library })
    const dispatcher = createAssetsDispatcher({
      mappings: createMappingStore({ paths }),
      artifacts: createArtifactStore({ paths }),
      library,
      cloud,
    })

    const res = await dispatcher.dispatch({
      method: 'GET',
      url: '/omnimux/assets/cloud/search?media_type=image&category=scene&include_facets=1',
    })
    assert.equal(res.status, 200)
    assert.equal(res.body.total, 1)
    assert.deepEqual(res.body.items.map((r) => r.id), ['scene-img-1'])
    assert.deepEqual(res.body.facets, {
      categories: [{ id: 'scene', count: 1 }],
      subCategories: [{ id: 'city', count: 1 }],
    })
  })

  it('pages by offset', async () => {
    const dispatcher = makeFilterDispatcher()

    const response = await dispatcher.dispatch({
      method: 'GET',
      url: '/omnimux/assets/cloud/filter?dims=1female&limit=1&offset=1',
    })
    assert.equal(response.status, 200)
    assert.equal(response.body.total, 2)
    assert.equal(response.body.totalPages, 2)
    assert.deepEqual(response.body.items.map((row) => row.id), ['character-2'])
  })
})

describe('Cloud save route', () => {
  /**
   * A dispatcher over a catalog whose cover and media are both remote, so the
   * route's answer depends entirely on the injected fetch.
   * @param {typeof fetch} fetchImpl
   * @param {object[]} [extraRows] further rows appended to the default one
   */
  function makeSaveDispatcher(fetchImpl, extraRows = [], dispatcherOpts = {}) {
    const catalogDir = join(root, 'catalog')
    mkdirSync(catalogDir, { recursive: true })
    const rows = [
      {
        id: 'scene-remote-aaa',
        category: 'scene',
        sub_category: '',
        name: 'Kitchen',
        description: '厨房氛围',
        media_type: 'video',
        media_url: 'https://cdn.example.com/kitchen.mp4',
        cover_url: 'https://cdn.example.com/kitchen-poster.jpg',
        tags: [],
        meta: {},
      },
      ...extraRows,
    ]
    writeFileSync(join(catalogDir, 'manifest.json'), JSON.stringify({
      version: 1,
      pageSize: 24,
      totalAssets: rows.length,
      sourceRoot: '',
      categories: [{ id: 'scene', zh: '场景', en: 'Scenes', total: 1, pages: 1 }],
    }))
    writeFileSync(join(catalogDir, 'index.json'), JSON.stringify(rows))

    const { mappings, artifacts, library } = makeDispatcher(dispatcherOpts)
    const deps = {
      mappings,
      artifacts,
      library,
      cloud: createCloudCatalog({ catalogDir, library, fetchImpl }),
    }
    if (dispatcherOpts.onAssetChanged) deps.onAssetChanged = dispatcherOpts.onAssetChanged
    return {
      dispatcher: createAssetsDispatcher(deps),
      library,
    }
  }

  it('answers a failed remote download with 502', async () => {
    const { dispatcher, library } = makeSaveDispatcher(async () => {
      throw new Error('network down')
    })

    const response = await dispatcher.dispatch(
      post('/omnimux/assets/cloud/save', { id: 'scene-remote-aaa' }),
    )
    assert.equal(response.status, 502)
    assert.equal(response.body.error, 'remote-fetch-failed')
    assert.equal(library.list().length, 0, '失败不得落一条空资产')
  })

  it('answers a saved remote row with the asset', async () => {
    const { dispatcher, library } = makeSaveDispatcher(async (url) => ({
      ok: true,
      headers: {
        get: (name) => (name === 'content-type'
          ? (String(url).includes('poster') ? 'image/jpeg' : 'video/mp4')
          : null),
      },
      arrayBuffer: async () => new TextEncoder().encode('remote-bytes').buffer,
    }))

    const response = await dispatcher.dispatch(
      post('/omnimux/assets/cloud/save', { id: 'scene-remote-aaa' }),
    )
    assert.equal(response.status, 200)
    assert.equal(response.body.asset.files.length, 2)
    assert.equal(library.list().length, 1)
  })

  it('answers a save whose cover landed but the main media failed with 502', async () => {
    const { dispatcher, library } = makeSaveDispatcher(async (url) => {
      if (String(url).includes('kitchen.mp4')) return { ok: false, status: 404, headers: { get: () => null } }
      return remoteOkResponse(url)
    })

    const response = await dispatcher.dispatch(
      post('/omnimux/assets/cloud/save', { id: 'scene-remote-aaa' }),
    )
    assert.equal(response.status, 502)
    assert.equal(response.body.error, 'remote-fetch-failed')
    assert.equal(library.list().length, 0, '只有封面、没有内容文件的半截资产不得入库')
  })

  it('saves two overlapping rows without either clearing the other staging', async () => {
    let releaseMedia = () => {}
    const held = new Promise((resolve) => { releaseMedia = resolve })
    const { dispatcher, library } = makeSaveDispatcher(
      async (url) => {
        // B 的主媒体被闸门卡住，好让 A 在 B 还在途时跑完自己的 finally。
        if (String(url).includes('balcony.mp4')) await held
        return remoteOkResponse(url)
      },
      [{
        id: 'scene-remote-bbb',
        category: 'scene',
        sub_category: '',
        name: 'Balcony',
        description: '阳台氛围',
        media_type: 'video',
        media_url: 'https://cdn.example.com/balcony.mp4',
        cover_url: 'https://cdn.example.com/balcony-poster.jpg',
        tags: [],
        meta: {},
      }],
    )

    const savingB = dispatcher.dispatch(post('/omnimux/assets/cloud/save', { id: 'scene-remote-bbb' }))
    try {
      await waitForStaging(1)

      const responseA = await dispatcher.dispatch(post('/omnimux/assets/cloud/save', { id: 'scene-remote-aaa' }))
      assert.equal(responseA.status, 200)
      assert.equal(responseA.body.asset.files.length, 2)
      assert.equal(stagedCount(), 1, '先完成者不得抹掉在途者的暂存文件')
    } finally {
      // 断言失败也必须放行闸门，否则一条红灯会拖着 120s 的取用超时不让进程退出。
      releaseMedia()
    }

    const responseB = await savingB
    assert.equal(responseB.status, 200, 'B 不得因 A 的清理而 500')
    assert.equal(responseB.body.asset.files.length, 2, 'B 声明的封面与主媒体都必须入库')
    assert.equal(library.list().length, 2)
    assert.equal(stagedCount(), 0, '两次保存都结束后暂存区不得留下残片')
  })

  it('emits onAssetChanged once on first save and skips duplicate idempotent save', async () => {
    const events = []
    const { dispatcher } = makeSaveDispatcher(
      remoteOkResponse,
      [],
      { onAssetChanged: (op, asset) => events.push({ op, id: asset?.id, source: asset?.source }) },
    )

    const first = await dispatcher.dispatch(post('/omnimux/assets/cloud/save', { id: 'scene-remote-aaa' }))
    assert.equal(first.status, 200)
    assert.deepEqual(events, [{ op: 'create', id: first.body.asset.id, source: 'cloud:scene-remote-aaa' }])

    const second = await dispatcher.dispatch(post('/omnimux/assets/cloud/save', { id: 'scene-remote-aaa' }))
    assert.equal(second.status, 200)
    assert.equal(second.body.asset.id, first.body.asset.id)
    assert.equal(events.length, 1, 'idempotent save must not re-emit create event')
  })

  it('emits one creation per saved cloud record regardless of subsequent save order (#605 property)', async () => {
    const saveOrders = fc.array(fc.integer({ min: 0, max: 2 }), { minLength: 2, maxLength: 8 })
    await fc.assert(fc.asyncProperty(saveOrders, async (order) => {
      const ids = ['scene-remote-aaa', 'scene-remote-bbb', 'scene-remote-ccc']
      const events = []
      const { dispatcher, library } = makeSaveDispatcher(
        remoteOkResponse,
        ids.slice(1).map((id) => ({
          id, category: 'scene', sub_category: '', name: id, media_type: 'image',
          media_url: 'https://cdn.example.com/sample.png', cover_url: '', tags: [],
        })),
        {
          storeDir: mkdtempSync(join(root, 'cloud-events-')),
          onAssetChanged: (op, asset) => events.push({ op, id: asset.id, source: asset.source }),
        },
      )
      const savedIds = new Map()
      for (const index of order) {
        const cloudId = ids.at(index)
        const result = await dispatcher.dispatch(post('/omnimux/assets/cloud/save', { id: cloudId }))
        assert.equal(result.status, 200)
        if (savedIds.has(cloudId)) assert.equal(result.body.asset.id, savedIds.get(cloudId))
        savedIds.set(cloudId, result.body.asset.id)
      }
      assert.equal(library.list().length, savedIds.size)
      assert.deepEqual(events, Array.from(savedIds, ([cloudId, id]) => ({ op: 'create', id, source: `cloud:${cloudId}` })))
    }), { seed: 605, numRuns: 12, examples: [[[0, 0]]] })
  })

  it('answers a preview-only voice row with 403 before any fetch, write, or staging sweep (#3058)', async () => {
    let fetches = 0
    const catalogDir = join(root, 'catalog')
    mkdirSync(catalogDir, { recursive: true })
    writeFileSync(join(catalogDir, 'manifest.json'), JSON.stringify({
      version: 1, pageSize: 24, totalAssets: 1, sourceRoot: '',
      categories: [{ id: 'audio', zh: '声音', en: 'Audio', total: 1, pages: 1 }],
    }))
    writeFileSync(join(catalogDir, 'index.json'), JSON.stringify([{
      id: 'audio-voiceover-preview',
      category: 'audio',
      sub_category: 'voiceover',
      name: '林潇',
      description: '火山引擎官方音色',
      media_type: 'audio',
      media_url: 'https://cdn.example.com/voices/linxiao.mp3',
      cover_url: '',
      tags: ['火山引擎'],
      meta: {
        source: 'volcengine',
        voice_type: 'saturn_zh_female_linxiao_tob',
        playable: true,
        preview: {
          purpose: 'official-voice-preview',
          state: 'verified-file',
          primary_url: 'https://cdn.example.com/voices/linxiao.mp3',
          candidates: [],
          checked_at: '2026-10-02T00:00:00.000Z',
          evidence_ref: 'audit#124',
        },
      },
    }]))
    const { mappings, artifacts, library } = makeDispatcher()
    const cloud = createCloudCatalog({
      catalogDir,
      library,
      fetchImpl: async () => { fetches += 1; return remoteOkResponse('x') },
    })
    let sweeps = 0
    const originalClear = cloud.clearStaging
    cloud.clearStaging = (...args) => { sweeps += 1; return originalClear(...args) }
    const dispatcher = createAssetsDispatcher({ mappings, artifacts, library, cloud })

    const response = await dispatcher.dispatch(post('/omnimux/assets/cloud/save', { id: 'audio-voiceover-preview' }))
    assert.equal(response.status, 403)
    assert.equal(response.body.error, 'voice-preview-only')
    assert.equal(fetches, 0, '用途拒绝不得发出任何网络请求')
    assert.equal(stagedCount(), 0, '用途拒绝不得产生暂存文件')
    assert.equal(sweeps, 0, '用途拒绝后路由 finally 不得继续清理暂存区')
    assert.equal(library.list().length, 0, 'preview-only 行不得入库')
  })
})

describe('AssetsDispatcher managed text document & version routes', () => {
  it('reads/writes .md files over real HTTP including access_token prose, handles 409 conflicts, and manages snapshots', async () => {
    const packDir = join(root, 'skill-pack')
    mkdirSync(packDir, { recursive: true })
    const docOriginal = join(packDir, 'SKILL.md')
    const initialBody = '# 技能说明\n示例字段：`access_token` 与 `sk-a` 仅作文档演示。\n'
    writeFileSync(docOriginal, initialBody, 'utf8')

    let changedCount = 0
    const storeDir = join(root, 'store-text')
    const mappings = createMappingStore({
      paths: { mappingsFile: join(storeDir, 'mappings.json'), scansDir: join(storeDir, 'scans') },
    })
    const artifacts = createArtifactStore({
      paths: { artifactsFile: join(storeDir, 'artifacts.json'), artifactsDir: join(storeDir, 'artifacts') },
    })
    const library = createLibraryStore({
      paths: {
        dir: storeDir,
        libraryFile: join(storeDir, 'library.json'),
        filesDir: join(storeDir, 'data', 'files'),
      },
    })
    const dispatcher = createAssetsDispatcher({
      picker: async () => ({ paths: [packDir] }),
      mappings,
      artifacts,
      library,
      onAssetChanged: () => { changedCount += 1 },
    })

    const routes = await openRegisteredRoutes(dispatcher)
    try {
      await requestJson(routes.port, { method: 'POST', path: '/omnimux/assets/pick', body: { kind: 'directory' } })
      const created = await requestJson(routes.port, {
        method: 'POST',
        path: '/omnimux/assets/library',
        body: { name: '技能包', type: 'knowledge', files: [{ real_path: packDir }] },
      })
      assert.equal(created.status, 200)
      const assetId = created.body.asset.id
      const fileId = created.body.asset.files[0].id

      // 1. Read raw UTF-8 text via text/plain (must NOT be blocked by JSON secret guard).
      const readRes = await fetch(
        `http://127.0.0.1:${routes.port}/omnimux/assets/library/text?id=${assetId}&file=${fileId}&path=SKILL.md`,
        { signal: AbortSignal.timeout(1000) },
      )
      assert.equal(readRes.status, 200)
      assert.equal(readRes.headers.get('content-type'), 'text/plain; charset=utf-8')
      assert.equal(readRes.headers.get('x-asset-text-markdown'), 'true')
      assert.equal(readRes.headers.get('x-asset-text-editable'), 'true')
      const etag1 = readRes.headers.get('etag')
      assert.match(etag1 || '', /^[0-9a-f]{64}$/)
      assert.equal(await readRes.text(), initialBody)

      // 2. Create a manual snapshot of v1.
      const snap1 = await requestJson(routes.port, {
        method: 'POST',
        path: '/omnimux/assets/library/text/versions',
        body: { id: assetId, file: fileId, path: 'SKILL.md', name: '第一稿', content: initialBody },
      })
      assert.equal(snap1.status, 200)
      assert.equal(snap1.body.version.name, '第一稿')
      assert.equal(snap1.body.version.content, undefined)

      // 3. Save v2 with matching ETag.
      const updatedBody = '# 技能说明 v2\n已修订内容\n'
      const saved = await requestJson(routes.port, {
        method: 'POST',
        path: '/omnimux/assets/library/text',
        body: { id: assetId, file: fileId, path: 'SKILL.md', content: updatedBody, expectedEtag: etag1 },
      })
      assert.equal(saved.status, 200)
      assert.notEqual(saved.body.etag, etag1)
      assert.equal(changedCount >= 1, true)
      // Original file on disk must remain untouched.
      assert.equal(readFileSync(docOriginal, 'utf8'), initialBody)

      // 4. Stale ETag write returns 409 file-conflict with currentEtag.
      const conflict = await requestJson(routes.port, {
        method: 'POST',
        path: '/omnimux/assets/library/text',
        body: { id: assetId, file: fileId, path: 'SKILL.md', content: 'stale write', expectedEtag: etag1 },
      })
      assert.equal(conflict.status, 409)
      assert.equal(conflict.body.error, 'file-conflict')
      assert.equal(conflict.body.currentEtag, saved.body.etag)

      // 5. List snapshots (metadata only) and read snapshot content via text/plain.
      const listRes = await requestJson(routes.port, {
        path: `/omnimux/assets/library/text/versions?id=${assetId}&file=${fileId}&path=SKILL.md`,
      })
      assert.equal(listRes.status, 200)
      assert.equal(listRes.body.versions.length, 1)
      assert.equal(listRes.body.versions[0].content, undefined)

      const verTextRes = await fetch(
        `http://127.0.0.1:${routes.port}/omnimux/assets/library/text/version?id=${assetId}&file=${fileId}&path=SKILL.md&versionId=${snap1.body.version.id}`,
        { signal: AbortSignal.timeout(1000) },
      )
      assert.equal(verTextRes.status, 200)
      assert.equal(verTextRes.headers.get('content-type'), 'text/plain; charset=utf-8')
      assert.equal(await verTextRes.text(), initialBody)

      // 6. Revert to snap1 (writes v1 back & logs a revert snapshot).
      const reverted = await requestJson(routes.port, {
        method: 'POST',
        path: '/omnimux/assets/library/text/versions/revert',
        body: {
          id: assetId,
          file: fileId,
          path: 'SKILL.md',
          versionId: snap1.body.version.id,
          expectedEtag: saved.body.etag,
        },
      })
      assert.equal(reverted.status, 200)
      assert.equal(reverted.body.version.source, 'revert')
      const afterRevert = await fetch(
        `http://127.0.0.1:${routes.port}/omnimux/assets/library/text?id=${assetId}&file=${fileId}&path=SKILL.md`,
        { signal: AbortSignal.timeout(1000) },
      )
      assert.equal(await afterRevert.text(), initialBody)

      // 7. Delete snapshot.
      const delSnap = await requestJson(routes.port, {
        method: 'POST',
        path: '/omnimux/assets/library/text/versions/delete',
        body: { id: assetId, file: fileId, path: 'SKILL.md', versionId: snap1.body.version.id },
      })
      assert.equal(delSnap.status, 200)
      assert.equal(delSnap.body.deleted, true)

      // 8. Cross-origin POST write refused with 403 not-local.
      const cross = await dispatcher.dispatch(post(
        '/omnimux/assets/library/text',
        { id: assetId, file: fileId, path: 'SKILL.md', content: 'evil' },
        { origin: 'http://evil.example' },
      ))
      assert.equal(cross.status, 403)
      assert.equal(cross.body.error, 'not-local')

      // 9. Snapshot name containing restricted token pattern returns 400 secret-detected
      // without writing to disk, so subsequent GET /versions stays 200 (no 500 poison).
      const badSnap = await requestJson(routes.port, {
        method: 'POST',
        path: '/omnimux/assets/library/text/versions',
        body: { id: assetId, file: fileId, path: 'SKILL.md', name: 'access_token 备份', content: initialBody },
      })
      assert.equal(badSnap.status, 400)
      assert.equal(badSnap.body.error, 'secret-detected')
      const listAfterBad = await requestJson(routes.port, {
        path: `/omnimux/assets/library/text/versions?id=${assetId}&file=${fileId}&path=SKILL.md`,
      })
      assert.equal(listAfterBad.status, 200)

      // 10. Request body exceeding 4 MiB is rejected with 413 payload-too-large.
      const huge = await requestJson(routes.port, {
        method: 'POST',
        path: '/omnimux/assets/library/text',
        body: { id: assetId, file: fileId, path: 'SKILL.md', content: 'x'.repeat(4 * 1024 * 1024 + 512) },
      })
      assert.equal(huge.status, 413)
      assert.equal(huge.body.error, 'payload-too-large')
    } finally {
      await routes.close()
    }
  })
})

describe('AssetsDispatcher artifact_id promotion via POST /omnimux/assets/library', () => {
  it('resolves artifact_id server-side, copies real bytes into managed library vault, and rejects unknown or escaping artifacts', async () => {
    const storeDir = join(root, 'store-promote')
    const srcImage = join(root, 'produced-cover.png')
    const rawBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4])
    writeFileSync(srcImage, rawBytes)

    const mappings = createMappingStore({
      paths: { mappingsFile: join(storeDir, 'mappings.json'), scansDir: join(storeDir, 'scans') },
    })
    const artifacts = createArtifactStore({
      paths: { artifactsFile: join(storeDir, 'artifacts.json'), artifactsDir: join(storeDir, 'artifacts') },
    })
    const reported = artifacts.report(srcImage, { agent: 'image_generate', model: 'flux-pro' }, '夏日夜景封面')

    const filesDir = join(storeDir, 'data', 'files')
    const library = createLibraryStore({
      paths: { dir: storeDir, libraryFile: join(storeDir, 'library.json'), filesDir },
    })
    const dispatcher = createAssetsDispatcher({
      mappings,
      artifacts,
      library,
      paths: { dir: storeDir, artifactsDir: join(storeDir, 'artifacts') },
    })

    const routes = await openRegisteredRoutes(dispatcher)
    try {
      const okRes = await requestJson(routes.port, {
        method: 'POST',
        path: '/omnimux/assets/library',
        body: {
          name: '夜景封面资产',
          type: 'custom',
          description: '由 AI 生成一键转正',
          tags: ['flux-pro'],
          files: [],
          artifact_id: reported.id,
        },
      })
      assert.equal(okRes.status, 200)
      assert.equal(okRes.body.asset.files.length, 1)
      assert.equal(okRes.body.asset.files[0].original_name, '夏日夜景封面.png')
      assert.equal(okRes.body.asset.files[0].size, rawBytes.length)
      const storedBytes = readFileSync(okRes.body.asset.files[0].real_path)
      assert.deepEqual(storedBytes, rawBytes)

      const missingRes = await requestJson(routes.port, {
        method: 'POST',
        path: '/omnimux/assets/library',
        body: { name: '不存在', type: 'custom', files: [], artifact_id: 'art_does_not_exist' },
      })
      assert.equal(missingRes.status, 404)
      assert.equal(missingRes.body.error, 'artifact-not-found')

      const blankRes = await requestJson(routes.port, {
        method: 'POST',
        path: '/omnimux/assets/library',
        body: { name: '空 artifact_id', type: 'custom', files: [], artifact_id: '   ' },
      })
      assert.equal(blankRes.status, 404)
      assert.equal(blankRes.body.error, 'artifact-not-found')

      const numRes = await requestJson(routes.port, {
        method: 'POST',
        path: '/omnimux/assets/library',
        body: { name: '非法类型 artifact_id', type: 'custom', files: [], artifact_id: 123 },
      })
      assert.equal(numRes.status, 404)
      assert.equal(numRes.body.error, 'artifact-not-found')

      // Passing artifact_id must ignore any client-supplied files and sanitize reserved title characters.
      const dirtyArtifact = artifacts.report(srcImage, { agent: 'image_generate' }, 'CON')
      const sanitizedWinArtifact = artifacts.report(srcImage, { agent: 'image_generate' }, 'bad<name>:test*?.')
      const countBefore = library.list().length
      const ignoreClientFilesRes = await requestJson(routes.port, {
        method: 'POST',
        path: '/omnimux/assets/library',
        body: {
          name: '忽略伪造文件',
          type: 'custom',
          files: [{ real_path: join(root, 'not-even-used.png'), original_name: 'spoof.png' }],
          artifact_id: sanitizedWinArtifact.id,
        },
      })
      assert.equal(ignoreClientFilesRes.status, 200)
      assert.equal(ignoreClientFilesRes.body.asset.files.length, 1)
      assert.equal(ignoreClientFilesRes.body.asset.files[0].original_name, 'bad name test.png')

      const reservedRes = await requestJson(routes.port, {
        method: 'POST',
        path: '/omnimux/assets/library',
        body: { name: '保留名回退', type: 'custom', artifact_id: dirtyArtifact.id },
      })
      assert.equal(reservedRes.status, 200)
      assert.equal(reservedRes.body.asset.files.length, 1)
      assert.match(reservedRes.body.asset.files[0].original_name, /^[0-9a-f]+\.png$/i)
      assert.equal(library.list().length, countBefore + 2)

      // Traversal content_ref outside artifacts root must be refused with 400 path-denied.
      const escapedFile = join(root, 'secret-outside.png')
      writeFileSync(escapedFile, rawBytes)
      const poisonIndex = JSON.parse(readFileSync(join(storeDir, 'artifacts.json'), 'utf8'))
      poisonIndex.artifacts.push({
        id: 'art_escape_probe',
        title: 'Escape Probe',
        type: 'image',
        mime: 'image/png',
        size: rawBytes.length,
        content_ref: '../secret-outside.png',
        source: { agent: 'test' },
        created_at: new Date().toISOString(),
      })
      writeFileSync(join(storeDir, 'artifacts.json'), JSON.stringify(poisonIndex, null, 2))
      const artifactsReloaded = createArtifactStore({
        paths: { artifactsFile: join(storeDir, 'artifacts.json'), artifactsDir: join(storeDir, 'artifacts') },
      })
      const escapeDispatcher = createAssetsDispatcher({
        mappings,
        artifacts: artifactsReloaded,
        library,
        paths: { dir: storeDir, artifactsDir: join(storeDir, 'artifacts') },
      })
      const escapeRes = await escapeDispatcher.dispatch(post('/omnimux/assets/library', {
        name: '越界探针',
        type: 'custom',
        files: [],
        artifact_id: 'art_escape_probe',
      }))
      assert.equal(escapeRes.status, 400)
      assert.equal(escapeRes.body.error, 'path-denied')

      // Symlink target file (even when pointing inside artifacts root), symlink intermediate dir, and symlink artifacts root must all be rejected with 400 path-denied.
      const artifactsDir = join(storeDir, 'artifacts')
      const realArtifactFile = join(artifactsDir, 'real-inside.png')
      writeFileSync(realArtifactFile, rawBytes)
      const symLeafPath = join(artifactsDir, 'sym-leaf.png')
      symlinkSync(realArtifactFile, symLeafPath)

      const realSubDir = join(root, 'outside-sub')
      mkdirSync(realSubDir, { recursive: true })
      writeFileSync(join(realSubDir, 'hidden.png'), rawBytes)
      const symSubDir = join(artifactsDir, 'sym-sub')
      symlinkSync(realSubDir, symSubDir)

      const symIndex = JSON.parse(readFileSync(join(storeDir, 'artifacts.json'), 'utf8'))
      symIndex.artifacts.push(
        {
          id: 'art_sym_leaf',
          title: 'Symlink Leaf',
          type: 'image',
          mime: 'image/png',
          size: rawBytes.length,
          content_ref: 'artifacts/sym-leaf.png',
          source: { agent: 'test' },
          created_at: new Date().toISOString(),
        },
        {
          id: 'art_sym_dir',
          title: 'Symlink Dir',
          type: 'image',
          mime: 'image/png',
          size: rawBytes.length,
          content_ref: 'artifacts/sym-sub/hidden.png',
          source: { agent: 'test' },
          created_at: new Date().toISOString(),
        },
      )
      writeFileSync(join(storeDir, 'artifacts.json'), JSON.stringify(symIndex, null, 2))
      const symDispatcher = createAssetsDispatcher({
        mappings,
        artifacts: createArtifactStore({
          paths: { artifactsFile: join(storeDir, 'artifacts.json'), artifactsDir },
        }),
        library,
        paths: { dir: storeDir, artifactsDir },
      })
      const symLeafRes = await symDispatcher.dispatch(post('/omnimux/assets/library', {
        name: '符号链接目标文件',
        type: 'custom',
        files: [],
        artifact_id: 'art_sym_leaf',
      }))
      assert.equal(symLeafRes.status, 400)
      assert.equal(symLeafRes.body.error, 'path-denied')

      const symDirRes = await symDispatcher.dispatch(post('/omnimux/assets/library', {
        name: '符号链接子目录',
        type: 'custom',
        files: [],
        artifact_id: 'art_sym_dir',
      }))
      assert.equal(symDirRes.status, 400)
      assert.equal(symDirRes.body.error, 'path-denied')

      const symRootStoreDir = join(root, 'sym-root-store')
      mkdirSync(symRootStoreDir, { recursive: true })
      const symArtifactsRoot = join(symRootStoreDir, 'artifacts')
      symlinkSync(realSubDir, symArtifactsRoot)
      const symRootArtifactsFile = join(symRootStoreDir, 'artifacts.json')
      writeFileSync(symRootArtifactsFile, JSON.stringify({
        artifacts: [{
          id: 'art_sym_root',
          title: 'Symlink Root',
          type: 'image',
          mime: 'image/png',
          size: rawBytes.length,
          content_ref: 'artifacts/hidden.png',
          source: { agent: 'test' },
          created_at: new Date().toISOString(),
        }],
      }, null, 2))
      const symRootDispatcher = createAssetsDispatcher({
        mappings,
        artifacts: createArtifactStore({
          paths: { artifactsFile: symRootArtifactsFile, artifactsDir: symArtifactsRoot },
        }),
        library,
        paths: { dir: symRootStoreDir, artifactsDir: symArtifactsRoot },
      })
      const symRootRes = await symRootDispatcher.dispatch(post('/omnimux/assets/library', {
        name: '符号链接根目录',
        type: 'custom',
        files: [],
        artifact_id: 'art_sym_root',
      }))
      assert.equal(symRootRes.status, 400)
      assert.equal(symRootRes.body.error, 'path-denied')

      // 1. Long prompt (>55 chars, containing slashes) promotes cleanly with truncated name & full description.
      const longPrompt = '超长提示词测试生成一段包含很多形容词与场景细节的画面描述总共超过五十五个字符并且带有斜杠/分隔符'
      const longArt = artifacts.report(srcImage, { agent: 'image_generate', model: 'flux-pro' }, longPrompt)
      const longRes = await requestJson(routes.port, {
        method: 'POST',
        path: '/omnimux/assets/library',
        body: { name: longPrompt, type: 'custom', files: [], artifact_id: longArt.id },
      })
      assert.equal(longRes.status, 200)
      assert.ok(longRes.body.asset.name.length > 0 && longRes.body.asset.name.length <= 40)
      assert.equal(longRes.body.asset.name.includes('/'), false)
      assert.equal(longRes.body.asset.description, longPrompt)
      assert.equal(longRes.body.asset.files.length, 1)

      // 1b. Ultra-long (>335 chars / >900 UTF-8 bytes) multibyte prompt promotes with HTTP 200 and POSIX-safe filename (no ENAMETOOLONG).
      const ultraLongPrompt = '超长提示词测试生成画面细节/斜杠与标点 '.repeat(20)
      assert.ok(ultraLongPrompt.length >= 380)
      assert.ok(Buffer.byteLength(ultraLongPrompt, 'utf8') > 900)
      const ultraArt = artifacts.report(srcImage, { agent: 'image_generate', model: 'flux-pro' }, ultraLongPrompt)
      const ultraRes = await requestJson(routes.port, {
        method: 'POST',
        path: '/omnimux/assets/library',
        body: { name: ultraLongPrompt, type: 'custom', files: [], artifact_id: ultraArt.id },
      })
      assert.equal(ultraRes.status, 200)
      assert.ok(ultraRes.body.asset.name.length > 0 && ultraRes.body.asset.name.length <= 40)
      assert.equal(ultraRes.body.asset.description, ultraLongPrompt)
      assert.equal(ultraRes.body.asset.files.length, 1)
      const promotedFile = ultraRes.body.asset.files[0]
      assert.equal(existsSync(promotedFile.real_path), true)
      assert.ok(Buffer.byteLength(basename(promotedFile.real_path), 'utf8') <= 180)
      assert.equal(promotedFile.original_name.endsWith('.png'), true)
      const boundedIngest = uniqueName(realDir, `${'超长文件名测试'.repeat(60)}.png`)
      assert.ok(Buffer.byteLength(boundedIngest, 'utf8') <= 180)
      assert.equal(boundedIngest.endsWith('.png'), true)

      // 1c. Punctuation-only title ('///') falls back to a clamped artifact filename stem (<= 60 chars / <= 120 UTF-8 bytes).
      const slashArt = artifacts.report(srcImage, { agent: 'image_generate', model: 'flux-pro' }, '///')
      const slashRes = await requestJson(routes.port, {
        method: 'POST',
        path: '/omnimux/assets/library',
        body: { name: '符号标题回退测试', type: 'custom', files: [], artifact_id: slashArt.id },
      })
      assert.equal(slashRes.status, 200)
      assert.equal(slashRes.body.asset.files.length, 1)
      const slashFile = slashRes.body.asset.files[0]
      assert.equal(existsSync(slashFile.real_path), true)
      assert.equal(slashFile.original_name.endsWith('.png'), true)
      const slashStem = slashFile.original_name.slice(0, -4)
      assert.ok(slashStem.length > 0 && slashStem.length <= 60)
      assert.ok(Buffer.byteLength(slashStem, 'utf8') <= 120)

      // 1d. Surrogate pair straddling NAME_MAX=40, odd suffix collision cut (36), and 4,000-unit description clamp never split UTF-16 pairs.
      const surrogateTitle = `${'a'.repeat(39)}😀 描述保留完整表情`
      const surrArtA = artifacts.report(srcImage, { agent: 'image_generate', model: 'flux-pro' }, surrogateTitle)
      const surrArtA2 = artifacts.report(srcImage, { agent: 'image_generate', model: 'flux-pro' }, surrogateTitle)
      const surrArtOddA = artifacts.report(srcImage, { agent: 'image_generate', model: 'flux-pro' }, `${'a'.repeat(35)}😀bb`)
      const surrArtOddB = artifacts.report(srcImage, { agent: 'image_generate', model: 'flux-pro' }, `${'a'.repeat(35)}😀bb`)
      const descBoundaryTitle = `${'d'.repeat(3999)}😀tail`
      const surrDescArt = artifacts.report(srcImage, { agent: 'image_generate', model: 'flux-pro' }, descBoundaryTitle)
      const surrResA = await requestJson(routes.port, {
        method: 'POST',
        path: '/omnimux/assets/library',
        body: { type: 'custom', files: [], artifact_id: surrArtA.id },
      })
      assert.equal(surrResA.status, 200)
      assert.equal(surrResA.body.asset.name, 'a'.repeat(39))
      assert.equal(surrResA.body.asset.name.isWellFormed(), true)
      assert.equal(surrResA.body.asset.description, surrogateTitle)
      const surrClientClamp = await requestJson(routes.port, {
        method: 'POST',
        path: '/omnimux/assets/library',
        body: { name: `${'a'.repeat(39)}😀`, description: surrogateTitle, type: 'custom', files: [], artifact_id: surrArtA2.id },
      })
      assert.equal(surrClientClamp.status, 200)
      assert.equal(surrClientClamp.body.asset.name, 'a'.repeat(36) + ' (2)')
      assert.equal(surrClientClamp.body.asset.name.isWellFormed(), true)
      assert.equal(surrClientClamp.body.asset.description, surrogateTitle)

      // Odd collision cut at 36 (`NAME_MAX - ' (2)'.length`) when `'😀'` straddles UTF-16 index 35..36
      const surrOddResA = await requestJson(routes.port, {
        method: 'POST',
        path: '/omnimux/assets/library',
        body: { type: 'custom', files: [], artifact_id: surrArtOddA.id },
      })
      const surrOddResB = await requestJson(routes.port, {
        method: 'POST',
        path: '/omnimux/assets/library',
        body: { type: 'custom', files: [], artifact_id: surrArtOddB.id },
      })
      assert.equal(surrOddResA.status, 200)
      assert.equal(surrOddResB.status, 200)
      assert.equal(surrOddResA.body.asset.name, `${'a'.repeat(35)}😀bb`)
      assert.equal(surrOddResB.body.asset.name, `${'a'.repeat(35)} (2)`)
      assert.equal(surrOddResB.body.asset.name.isWellFormed(), true)
      assert.equal(surrOddResB.body.asset.name.length, 39)

      // 4,000 UTF-16 description clamp boundary when `'😀'` straddles 3999..4000
      const surrDescRes = await requestJson(routes.port, {
        method: 'POST',
        path: '/omnimux/assets/library',
        body: { type: 'custom', files: [], artifact_id: surrDescArt.id },
      })
      assert.equal(surrDescRes.status, 200)
      assert.equal(surrDescRes.body.asset.description, 'd'.repeat(3999))
      assert.equal(surrDescRes.body.asset.description.length, 3999)
      assert.equal(surrDescRes.body.asset.description.isWellFormed(), true)

      // 1e. Idempotent promotion by artifact_id (concurrent + repeat + GET promoted state + delete recovery)
      const idemArt = artifacts.report(srcImage, { agent: 'image_generate', model: 'flux-pro' }, '幂等入库作品')
      const listBeforeIdem = await dispatcher.dispatch({ method: 'GET', url: '/omnimux/assets/artifacts' })
      assert.equal(listBeforeIdem.status, 200)
      assert.equal(listBeforeIdem.body.artifacts.find((a) => a.id === idemArt.id)?.promoted, false)

      const countBeforeIdem = library.list().length
      const [idemC1, idemC2] = await Promise.all([
        dispatcher.dispatch(post('/omnimux/assets/library', { type: 'custom', artifact_id: idemArt.id })),
        dispatcher.dispatch(post('/omnimux/assets/library', { type: 'custom', artifact_id: idemArt.id })),
      ])
      const idemRepeat = await dispatcher.dispatch(post('/omnimux/assets/library', { type: 'custom', artifact_id: idemArt.id }))
      assert.equal(idemC1.status, 200)
      assert.equal(idemC2.status, 200)
      assert.equal(idemRepeat.status, 200)
      assert.equal(idemC1.body.asset.id, idemC2.body.asset.id)
      assert.equal(idemRepeat.body.asset.id, idemC1.body.asset.id)
      assert.equal(library.list().length, countBeforeIdem + 1, 'same artifact_id promoted concurrently or repeatedly must create only 1 asset')

      const listAfterIdem = await dispatcher.dispatch({ method: 'GET', url: '/omnimux/assets/artifacts' })
      assert.equal(listAfterIdem.body.artifacts.find((a) => a.id === idemArt.id)?.promoted, true)

      const delIdem = await dispatcher.dispatch(post('/omnimux/assets/library/delete', { id: idemC1.body.asset.id }))
      assert.equal(delIdem.status, 200)
      const listAfterDelete = await dispatcher.dispatch({ method: 'GET', url: '/omnimux/assets/artifacts' })
      assert.equal(listAfterDelete.body.artifacts.find((a) => a.id === idemArt.id)?.promoted, false)
      const idemReCreated = await dispatcher.dispatch(post('/omnimux/assets/library', { type: 'custom', artifact_id: idemArt.id }))
      assert.equal(idemReCreated.status, 200)
      assert.notEqual(idemReCreated.body.asset.id, idemC1.body.asset.id)

      // 2. Unreadable artifact file is refused before creating an empty 0-file asset (and library.add with requireFiles refuses 0 files).
      const unreadableArt = artifacts.report(srcImage, { agent: 'image_generate' }, '不可读产物')
      const unreadablePath = join(storeDir, unreadableArt.content_ref)
      chmodSync(unreadablePath, 0o000)
      const listBeforeUnreadable = library.list().length
      try {
        if (process.getuid?.() !== 0) {
          const deniedRes = await dispatcher.dispatch(post('/omnimux/assets/library', {
            name: '不可读资产探针',
            type: 'custom',
            artifact_id: unreadableArt.id,
          }))
          assert.equal(deniedRes.status, 400)
          assert.equal(deniedRes.body.error, 'path-denied')
          assert.equal(library.list().length, listBeforeUnreadable)
        }
      } finally {
        chmodSync(unreadablePath, 0o644)
      }
      await assert.rejects(
        () => library.add({ name: '空文件拒收探针', type: 'custom', files: [] }, { requireExisting: true, requireFiles: true }),
        (err) => err?.code === 'path-not-found',
      )

      // 3. Direct concurrent library.add() calls with identical name reject the second with name-conflict (zero duplicate handles).
      const directConcurrent = await Promise.allSettled([
        library.add({ name: '并发锁探针', type: 'custom', files: [srcImage] }),
        library.add({ name: '并发锁探针', type: 'custom', files: [srcImage] }),
      ])
      assert.equal(directConcurrent.filter((r) => r.status === 'fulfilled').length, 1)
      const directRejected = directConcurrent.filter((r) => r.status === 'rejected')
      assert.equal(directRejected.length, 1)
      assert.equal(directRejected[0].reason?.code, 'name-conflict')

      // 4. Concurrent promotions with identical prompt succeed with distinct handles, each backed by a real file.
      const dupArtA = artifacts.report(srcImage, { agent: 'image_generate' }, '并发同名提示词作品')
      const dupArtB = artifacts.report(srcImage, { agent: 'image_generate' }, '并发同名提示词作品')
      const [promoA, promoB] = await Promise.all([
        dispatcher.dispatch(post('/omnimux/assets/library', {
          name: '并发同名提示词作品',
          type: 'custom',
          artifact_id: dupArtA.id,
        })),
        dispatcher.dispatch(post('/omnimux/assets/library', {
          name: '并发同名提示词作品',
          type: 'custom',
          artifact_id: dupArtB.id,
        })),
      ])
      assert.equal(promoA.status, 200)
      assert.equal(promoB.status, 200)
      assert.notEqual(promoA.body.asset.handle, promoB.body.asset.handle)
      assert.equal(promoA.body.asset.files.length, 1)
      assert.equal(promoB.body.asset.files.length, 1)
      assert.equal(library.get(promoA.body.asset.handle)?.id, promoA.body.asset.id)
      assert.equal(library.get(promoB.body.asset.handle)?.id, promoB.body.asset.id)

      // 5. Spoofed source: "artifact:<id>" on manual create, 0-file artifact:* records, and conditional GET with lrev
      const guardArt1 = artifacts.report(srcImage, { agent: 'image_generate' }, '防伪造入库1')
      const listBeforeSpoof = await dispatcher.dispatch({ method: 'GET', url: '/omnimux/assets/artifacts' })
      const baseArev = listBeforeSpoof.body.arev
      const baseLrev = listBeforeSpoof.body.lrev
      assert.equal(Number.isInteger(baseLrev), true)

      const spoofedCreate = await dispatcher.dispatch(post('/omnimux/assets/library', {
        name: '手动伪造来源',
        type: 'custom',
        source: ` Artifact:${guardArt1.id}`,
        files: [],
      }))
      assert.equal(spoofedCreate.status, 200)
      assert.equal(spoofedCreate.body.asset.source, 'manual', 'manual create must strip caller-supplied artifact: source prefix')
      const afterSpoofList = await dispatcher.dispatch({ method: 'GET', url: '/omnimux/assets/artifacts' })
      assert.equal(afterSpoofList.body.artifacts.find((a) => a.id === guardArt1.id)?.promoted, false)
      const realPromote1 = await dispatcher.dispatch(post('/omnimux/assets/library', {
        name: '真实设资产1',
        type: 'custom',
        files: [],
        artifact_id: guardArt1.id,
      }))
      assert.equal(realPromote1.status, 200)
      assert.equal(realPromote1.body.already_promoted, undefined)
      assert.equal(realPromote1.body.asset.files.length, 1)
      assert.equal(realPromote1.body.asset.source, `artifact:${guardArt1.id}`)

      // 0-file legacy artifact:* record in library must NOT count as promoted or short-circuit promotion
      const guardArt2 = artifacts.report(srcImage, { agent: 'image_generate' }, '空文件不可短路')
      await library.add({ name: '空文件伪促进记录', type: 'custom', source: `artifact:${guardArt2.id}`, files: [] })
      const afterZeroFileList = await dispatcher.dispatch({ method: 'GET', url: '/omnimux/assets/artifacts' })
      assert.equal(afterZeroFileList.body.artifacts.find((a) => a.id === guardArt2.id)?.promoted, false)
      const realPromote2 = await dispatcher.dispatch(post('/omnimux/assets/library', {
        name: '真实补全设资产2',
        type: 'custom',
        files: [],
        artifact_id: guardArt2.id,
      }))
      assert.equal(realPromote2.status, 200)
      assert.equal(realPromote2.body.already_promoted, undefined)
      assert.equal(realPromote2.body.asset.files.length, 1)

      // Promoting an unknown artifact_id must 404 even if library already contains an orphaned artifact:<id> record
      await library.add({ name: '孤立来源记录', type: 'custom', source: 'artifact:art_orphaned_missing', files: [srcImage] })
      const missingPromote = await dispatcher.dispatch(post('/omnimux/assets/library', {
        name: '不存在产物',
        type: 'custom',
        artifact_id: 'art_orphaned_missing',
      }))
      assert.equal(missingPromote.status, 404)
      assert.equal(missingPromote.body.error, 'artifact-not-found')

      // Conditional GET /artifacts must invalidate unchanged cache when lrev changes (promotion/deletion)
      const revArt = artifacts.report(srcImage, { agent: 'image_generate' }, '修订联动校验')
      const initialCond = await dispatcher.dispatch({ method: 'GET', url: '/omnimux/assets/artifacts' })
      const condArev = initialCond.body.arev
      const condLrev0 = initialCond.body.lrev
      assert.equal(initialCond.body.artifacts.find((a) => a.id === revArt.id)?.promoted, false)
      const condSame0 = await dispatcher.dispatch({
        method: 'GET',
        url: `/omnimux/assets/artifacts?arev=${condArev}&lrev=${condLrev0}`,
      })
      assert.equal(condSame0.body.unchanged, true)
      assert.equal(condSame0.body.lrev, condLrev0)

      const revPromote = await dispatcher.dispatch(post('/omnimux/assets/library', {
        name: '修订联动产物资产',
        type: 'custom',
        artifact_id: revArt.id,
      }))
      assert.equal(revPromote.status, 200)
      const condLrev1 = revPromote.body.lrev
      assert.equal(condLrev1 > condLrev0, true)

      const condMissingLrev = await dispatcher.dispatch({
        method: 'GET',
        url: `/omnimux/assets/artifacts?arev=${condArev}`,
      })
      assert.equal(condMissingLrev.body.unchanged, undefined, 'GET ?arev without lrev must not claim unchanged when library.revision() > 0')
      assert.equal(condMissingLrev.body.lrev, condLrev1)
      assert.equal(condMissingLrev.body.artifacts.find((a) => a.id === revArt.id)?.promoted, true)

      const condStaleLrev = await dispatcher.dispatch({
        method: 'GET',
        url: `/omnimux/assets/artifacts?arev=${condArev}&lrev=${condLrev0}`,
      })
      assert.equal(condStaleLrev.body.unchanged, undefined, 'GET ?arev&lrev with stale lrev must return fresh list after promotion')
      assert.equal(condStaleLrev.body.artifacts.find((a) => a.id === revArt.id)?.promoted, true)

      const condFreshLrev = await dispatcher.dispatch({
        method: 'GET',
        url: `/omnimux/assets/artifacts?arev=${condArev}&lrev=${condLrev1}`,
      })
      assert.equal(condFreshLrev.body.unchanged, true)
      assert.equal(condFreshLrev.body.lrev, condLrev1)

      const delRevAsset = await dispatcher.dispatch(post('/omnimux/assets/library/delete', { id: revPromote.body.asset.id }))
      assert.equal(delRevAsset.status, 200)
      const condAfterDel = await dispatcher.dispatch({
        method: 'GET',
        url: `/omnimux/assets/artifacts?arev=${condArev}&lrev=${condLrev1}`,
      })
      assert.equal(condAfterDel.body.unchanged, undefined, 'library deletion must invalidate conditional GET /artifacts')
      assert.equal(condAfterDel.body.artifacts.find((a) => a.id === revArt.id)?.promoted, false)
    } finally {
      await routes.close()
    }
  })

  it('emits onAssetChanged for artifact promotion, manual add, and update without duplicate promote events or empty-file shadowing', async () => {
    const events = []
    const { dispatcher, artifacts, library } = makeDispatcher({
      onAssetChanged: (op, asset) => events.push({ op, id: asset.id, name: asset.name }),
    })

    const imgPath = join(realDir, 'hero.png')
    const artifact = artifacts.report(imgPath, { agent: 'gen-1', run_id: 'run-1', model: 'm1', prompt_hash: 'h1' }, 'Promo Art')

    // 0. At lrev === 0 (before any library writes): omitted lrev hits unchanged: true,
    //    whereas explicit empty `?arev=N&lrev=` must return the full list.
    assert.equal(library.revision(), 0)
    const arevZero = artifacts.revision()
    const omittedLrevZero = await dispatcher.dispatch({ method: 'GET', url: `/omnimux/assets/artifacts?arev=${arevZero}` })
    assert.equal(omittedLrevZero.status, 200)
    assert.equal(omittedLrevZero.body.unchanged, true, 'omitted lrev with matching arev at lrev=0 must return unchanged: true')
    const emptyLrevAtZero = await dispatcher.dispatch({ method: 'GET', url: `/omnimux/assets/artifacts?arev=${arevZero}&lrev=` })
    assert.equal(emptyLrevAtZero.status, 200)
    assert.equal(emptyLrevAtZero.body.unchanged, undefined, 'present empty lrev at lrev=0 must not trigger omitted-lrev unchanged bypass')
    assert.ok(Array.isArray(emptyLrevAtZero.body.artifacts))

    // 1. Pre-existing 0-file entry sharing source must not block initial artifact promotion.
    const emptyRow = await library.add({ name: 'Stale empty row', type: 'character', source: `artifact:${artifact.id}`, files: [] })
    assert.equal(emptyRow.files.length, 0)

    const p1 = await dispatcher.dispatch(post('/omnimux/assets/library', { artifact_id: artifact.id }))
    assert.equal(p1.status, 200)
    assert.equal(p1.body.already_promoted, undefined)
    const promotedId = p1.body.asset.id
    assert.notEqual(promotedId, emptyRow.id, '0-file row must not shadow valid artifact promotion')
    assert.equal(events.length, 1)
    assert.deepEqual(events[0].op, 'create')
    assert.equal(events[0].id, promotedId)

    // 2. Newer 0-file AND newer missing-on-disk-file records created AFTER promotion
    //    must not shadow the older intact promoted copy.
    await new Promise((r) => setTimeout(r, 5))
    const newerEmptyRow = await library.add({ name: 'Newer empty row', type: 'character', source: `artifact:${artifact.id}`, files: [] })
    assert.equal(newerEmptyRow.files.length, 0)
    await new Promise((r) => setTimeout(r, 5))
    const newerMissingDiskRow = await library.add({
      name: 'Newer missing disk row',
      type: 'character',
      source: `artifact:${artifact.id}`,
      files: [{ real_path: imgPath }],
    })
    const missingCopyPath = newerMissingDiskRow.files[0].real_path
    assert.notEqual(missingCopyPath, imgPath)
    unlinkSync(missingCopyPath)
    assert.equal(library.getView(newerMissingDiskRow.id)?.files.length, 0)

    const listAfterShadowRows = await dispatcher.dispatch({ method: 'GET', url: '/omnimux/assets/artifacts' })
    assert.equal(listAfterShadowRows.body.artifacts.find((a) => a.id === artifact.id)?.promoted, true)

    // Repeat promote still reuses older intact promoted asset with zero duplicate create event.
    const p2 = await dispatcher.dispatch(post('/omnimux/assets/library', { artifact_id: artifact.id }))
    assert.equal(p2.status, 200)
    assert.equal(p2.body.asset.id, promotedId)
    assert.equal(p2.body.already_promoted, true)
    assert.equal(events.length, 1)

    // Manual add and update also emit create/update events.
    const manualRes = await dispatcher.dispatch(post('/omnimux/assets/library', { name: 'Manual Asset', type: 'prop' }))
    assert.equal(manualRes.status, 200)
    assert.equal(events.length, 2)
    assert.equal(events[1].op, 'create')
    const patchRes = await dispatcher.dispatch(post('/omnimux/assets/library/update', {
      id: manualRes.body.asset.id,
      name: 'Manual Updated',
    }))
    assert.equal(patchRes.status, 200)
    assert.equal(events.length, 3)
    assert.equal(events[2].op, 'update')
    assert.equal(events[2].name, 'Manual Updated')
  })

  it('promoting a reported image always copies the reported bytes and creates at most one asset (#519 property)', async () => {
    const imagePayloads = fc.uint8Array({ minLength: 1, maxLength: 64 })
    await fc.assert(fc.asyncProperty(imagePayloads, async (payload) => {
      const bytes = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), payload])
      const storeDir = mkdtempSync(join(root, 'promote-'))
      const src = join(storeDir, 'generated-cover.png')
      writeFileSync(src, bytes)
      const events = []
      const { dispatcher, artifacts, library } = makeDispatcher({
        storeDir,
        onAssetChanged: (op, asset) => events.push([op, asset.id]),
      })
      const artifact = artifacts.report(src, { agent: 'image_generate' }, '夏日夜景封面')
      const request = post('/omnimux/assets/library', {
        name: '夜景封面资产', type: 'custom', files: [], artifact_id: artifact.id,
      })
      const first = await dispatcher.dispatch(request)
      assert.equal(first.status, 200)
      assert.equal(first.body.asset.files.length, 1, 'promotion must create a media file')
      const [saved] = first.body.asset.files
      assert.notEqual(saved.real_path, src)
      assert.deepEqual(readFileSync(saved.real_path), bytes)
      const repeated = await dispatcher.dispatch(request)
      assert.equal(repeated.status, 200)
      assert.equal(repeated.body.asset.id, first.body.asset.id)
      assert.equal(library.list().length, 1)
      assert.deepEqual(events, [['create', first.body.asset.id]])
    }), { seed: 519, numRuns: 16, examples: [[Uint8Array.of(1, 2, 3, 4)]] })
  })

  it('streams verified sourceFd after path unlink and blocks symlink escape into vault', async () => {
    const vaultRoot = join(root, 'vault-fd')
    const destDir = join(vaultRoot, 'asset-1')
    mkdirSync(destDir, { recursive: true })

    // 1. Copy succeeds via already-opened sourceFd even after pathname is unlinked.
    const ephemeralSrc = join(realDir, 'ephemeral.png')
    writeFileSync(ephemeralSrc, 'fd-streamed-bytes')
    const fd = openSync(ephemeralSrc, constants.O_RDONLY | (constants.O_NOFOLLOW || 0))
    let copied
    try {
      unlinkSync(ephemeralSrc)
      copied = await copyIntoVault({
        sourceAbs: ephemeralSrc,
        destDir,
        vaultRoot,
        originalName: 'ephemeral.png',
        sourceFd: fd,
      })
    } finally {
      closeSync(fd)
    }
    assert.equal(copied.destAbs, join(vaultRoot, copied.relativePath))
    assert.equal(readFileSync(copied.destAbs, 'utf8'), 'fd-streamed-bytes')

    // 2. Symlink intermediate inside destDir escaping vaultRoot is refused.
    const outsideDir = join(root, 'outside-escape')
    mkdirSync(outsideDir, { recursive: true })
    const symlinkDest = join(vaultRoot, 'symlink-dir')
    symlinkSync(outsideDir, symlinkDest)
    const cleanSrc = join(realDir, 'clean.png')
    writeFileSync(cleanSrc, 'ok')
    await assert.rejects(
      () => copyIntoVault({
        sourceAbs: cleanSrc,
        destDir: symlinkDest,
        vaultRoot,
        originalName: 'clean.png',
      }),
      /symbolic link|symlink|escapes vault/i,
    )

    // 3. Vault temp path is opened with O_CREAT | O_EXCL (+ O_NOFOLLOW) and refuses symlink pre-placement without clobbering target.
    const outsideCanary = join(outsideDir, 'canary.txt')
    writeFileSync(outsideCanary, 'untouched-canary')
    const tmpDestDir = join(vaultRoot, 'asset-tmp-excl')
    let observedFlags = 0
    let plantedTmpPath = ''
    await assert.rejects(
      () => copyIntoVault({
        sourceAbs: cleanSrc,
        destDir: tmpDestDir,
        vaultRoot,
        originalName: 'clean.png',
        fs: {
          openSync(filePath, flags, mode) {
            observedFlags = flags
            plantedTmpPath = filePath
            symlinkSync(outsideCanary, filePath)
            return openSync(filePath, flags, mode)
          },
        },
      }),
      (err) => err && err.code === 'path-denied',
    )
    assert.notEqual(observedFlags & constants.O_CREAT, 0, 'temp openSync must set O_CREAT')
    assert.notEqual(observedFlags & constants.O_EXCL, 0, 'temp openSync must set O_EXCL')
    if (constants.O_NOFOLLOW) {
      assert.notEqual(observedFlags & constants.O_NOFOLLOW, 0, 'temp openSync must set O_NOFOLLOW when platform supports it')
    }
    assert.equal(readFileSync(outsideCanary, 'utf8'), 'untouched-canary')
    assert.equal(existsSync(join(tmpDestDir, 'clean.png')), false)
    assert.ok(plantedTmpPath.includes('.tmp-'))
  })

  it('rejects symlink ancestors under trustedRoot on promotion/ingest, emits delete change event, and handles lone-surrogate titles on /library/text', async () => {
    // 1. Symlinked trustedRoot ancestor under dshHome is rejected on promotion & ingest.
    const symHome = join(root, 'sym-home')
    const outsideTarget = join(root, 'outside-target')
    mkdirSync(outsideTarget, { recursive: true })
    mkdirSync(symHome, { recursive: true })
    const linkedOmni = join(symHome, 'omnimux')
    symlinkSync(outsideTarget, linkedOmni)
    const assetsDir = join(linkedOmni, 'assets')
    mkdirSync(join(assetsDir, 'artifacts'), { recursive: true })
    writeFileSync(join(assetsDir, 'artifacts', 'raw.png'), 'png')

    const symMappings = createMappingStore({ paths: { mappingsFile: join(assetsDir, 'mappings.json'), scansDir: join(assetsDir, 'scans') } })
    const symArtifacts = createArtifactStore({ paths: { artifactsFile: join(assetsDir, 'artifacts.json'), artifactsDir: join(assetsDir, 'artifacts') } })
    const symLibrary = createLibraryStore({ paths: { trustedRoot: symHome, dir: assetsDir, libraryFile: join(assetsDir, 'library.json'), filesDir: join(assetsDir, 'data', 'files') } })
    const seededArt = symArtifacts.report(join(assetsDir, 'artifacts', 'raw.png'), { agent: 'image_generate' }, 'Symlink Ancestor')
    const symDispatcher = createAssetsDispatcher({
      mappings: symMappings,
      artifacts: symArtifacts,
      library: symLibrary,
      paths: { trustedRoot: symHome, dir: assetsDir, artifactsDir: join(assetsDir, 'artifacts') },
    })
    const promoBlocked = await symDispatcher.dispatch(post('/omnimux/assets/library', { artifact_id: seededArt.id }))
    assert.equal(promoBlocked.status, 400)
    assert.equal(promoBlocked.body.error, 'path-denied')

    const cleanSrc = join(realDir, 'ancestor-src.png')
    writeFileSync(cleanSrc, 'ok')
    await assert.rejects(
      () => copyIntoVault({
        sourceAbs: cleanSrc,
        destDir: join(assetsDir, 'data', 'files', 'ast_1'),
        vaultRoot: assetsDir,
        trustedRoot: symHome,
      }),
      (err) => err && err.code === 'path-denied',
    )

    // 2. HTTP delete emits onAssetChanged('delete', ...) and lone-surrogate artifact title promotes & serves /library/text 200.
    const events = []
    const localStoreDir = join(root, 'surrogate-store')
    const localArtFile = join(root, 'surrogate-note.txt')
    writeFileSync(localArtFile, 'hello text', 'utf8')
    const surMappings = createMappingStore({ paths: { mappingsFile: join(localStoreDir, 'mappings.json'), scansDir: join(localStoreDir, 'scans') } })
    const surArtifacts = createArtifactStore({ paths: { artifactsFile: join(localStoreDir, 'artifacts.json'), artifactsDir: join(localStoreDir, 'artifacts') } })
    const surLibrary = createLibraryStore({
      paths: { trustedRoot: root, dir: localStoreDir, libraryFile: join(localStoreDir, 'library.json'), filesDir: join(localStoreDir, 'data', 'files') },
    })
    const surDispatcher = createAssetsDispatcher({
      mappings: surMappings,
      artifacts: surArtifacts,
      library: surLibrary,
      paths: { trustedRoot: root, dir: localStoreDir, artifactsDir: join(localStoreDir, 'artifacts') },
      onAssetChanged: (op, asset) => events.push({ op, id: asset?.id, type: asset?.type }),
    })
    const badArt = surArtifacts.report(localArtFile, { agent: 'write_doc' }, 'Bad \uD800 Title')
    const promoted = await surDispatcher.dispatch(post('/omnimux/assets/library', {
      type: 'knowledge',
      artifact_id: badArt.id,
    }))
    assert.equal(promoted.status, 200)
    const promotedAsset = promoted.body.asset
    assert.equal(promotedAsset.files[0].original_name.isWellFormed(), true)
    assert.equal(events.some((e) => e.op === 'create' && e.id === promotedAsset.id), true)

    const textRes = await surDispatcher.dispatch({
      method: 'GET',
      url: `/omnimux/assets/library/text?id=${promotedAsset.id}&file=${promotedAsset.files[0].id}`,
    })
    assert.equal(textRes.status, 200)
    assert.equal(textRes.text, 'hello text')
    assert.equal(decodeURIComponent(textRes.headers['X-Asset-Text-Name']).isWellFormed(), true)

    const delRes = await surDispatcher.dispatch(post('/omnimux/assets/library/delete', { id: promotedAsset.id }))
    assert.equal(delRes.status, 200)
    assert.equal(events.some((e) => e.op === 'delete' && e.id === promotedAsset.id && e.type === 'knowledge'), true)
  })

  it('pins destination temp file inode across copyIntoVault and copyIntoVaultSync publish and cleanup', async () => {
    const vaultRoot = join(root, 'pin-vault')
    const destDir = join(vaultRoot, 'data', 'files', 'ast_pin')
    const srcFile = join(realDir, 'pin-source.png')
    writeFileSync(srcFile, 'trusted-source-bytes')

    // 1) Swapping temp path to a foreign inode right before publish must reject without publishing or deleting the foreign file.
    let swappedTmp = ''
    let linkCalls1 = 0
    await assert.rejects(
      () => copyIntoVault({
        sourceAbs: srcFile,
        destDir,
        vaultRoot,
        originalName: 'swapped.png',
        fs: {
          openSync(filePath, flags, mode) {
            const fd = openSync(filePath, flags, mode)
            if ((flags & constants.O_CREAT) !== 0) swappedTmp = filePath
            return fd
          },
          fsyncSync(fd) {
            fsyncSync(fd)
            const replacement = `${swappedTmp}.foreign`
            writeFileSync(replacement, 'foreign-tmp-payload')
            renameSync(replacement, swappedTmp)
          },
          linkSync(tmpPath, canonicalDest) {
            linkCalls1 += 1
            return linkSync(tmpPath, canonicalDest)
          },
        },
      }),
      (err) => err && err.code === 'path-denied',
    )
    assert.equal(linkCalls1, 0, 'swapped temp inode must abort before linkSync is called')
    assert.equal(existsSync(join(destDir, 'swapped.png')), false, 'foreign replacement at temp path must never be published')
    assert.equal(readFileSync(swappedTmp, 'utf8'), 'foreign-tmp-payload', 'error cleanup must not unlink a swapped non-owned temp path')

    // 2) Planting a pre-existing file at canonical dest right before publish must fail closed without overwriting.
    const existingDest = join(destDir, 'preexisting.png')
    await assert.rejects(
      () => copyIntoVault({
        sourceAbs: srcFile,
        destDir,
        vaultRoot,
        originalName: 'preexisting.png',
        fs: {
          linkSync(tmpPath, canonicalDest) {
            writeFileSync(canonicalDest, 'preexisting-owner-file')
            return linkSync(tmpPath, canonicalDest)
          },
        },
      }),
      (err) => err && err.code === 'path-denied',
    )
    assert.equal(readFileSync(existingDest, 'utf8'), 'preexisting-owner-file')

    // 3) Sync brother path (copyIntoVaultSync) enforces the exact same temp inode verification on publish & cleanup.
    let syncSwappedTmp = ''
    let syncLinkCalls = 0
    assert.throws(
      () => copyIntoVaultSync({
        sourceAbs: srcFile,
        destDir,
        vaultRoot,
        originalName: 'sync-swapped.png',
        fs: {
          openSync(filePath, flags, mode) {
            const fd = openSync(filePath, flags, mode)
            if ((flags & constants.O_CREAT) !== 0) syncSwappedTmp = filePath
            return fd
          },
          fsyncSync(fd) {
            fsyncSync(fd)
            const replacement = `${syncSwappedTmp}.foreign`
            writeFileSync(replacement, 'sync-foreign-tmp')
            renameSync(replacement, syncSwappedTmp)
          },
          linkSync(tmpPath, canonicalDest) {
            syncLinkCalls += 1
            return linkSync(tmpPath, canonicalDest)
          },
        },
      }),
      (err) => err && err.code === 'path-denied',
    )
    assert.equal(syncLinkCalls, 0)
    assert.equal(existsSync(join(destDir, 'sync-swapped.png')), false)
    assert.equal(readFileSync(syncSwappedTmp, 'utf8'), 'sync-foreign-tmp')
  })
})

/** @param {{ status: number, contentType: string, text: string, body: unknown }} response @param {string} original */
function assertRefused(response, original) {
  assert.equal(response.status, 500)
  assert.equal(response.contentType, 'application/json; charset=utf-8')
  assert.deepEqual(response.body, { error: 'refused to emit a secret' })
  assert.equal(response.text.includes(original), false)
}

describe('sendPreview Range / HEAD / 3-arg compatibility', () => {
  it('serves the requested bytes and preserves range headers for HEAD on nonempty library audio (#624 property)', async () => {
    const requests = fc.record({
      bytes: fc.uint8Array({ minLength: 1, maxLength: 64 }),
      startHint: fc.nat(128),
      countHint: fc.nat(128),
      kind: fc.constantFrom('closed', 'suffix'),
      format: fc.constantFrom(
        { extension: 'wav', mime: 'audio/wav' },
        { extension: 'WAV', mime: 'audio/wav' },
        { extension: 'ogg', mime: 'audio/ogg' },
        { extension: 'mp3', mime: 'audio/mpeg' },
      ),
    })
    const { dispatcher, library } = makeDispatcher()
    const routes = await openRegisteredRoutes(dispatcher)
    try {
      let index = 0
      await fc.assert(fc.asyncProperty(requests, async ({ bytes, startHint, countHint, kind, format }) => {
        const source = join(root, `tone-${++index}.${format.extension}`)
        writeFileSync(source, bytes)
        const asset = await library.add({ name: `Tone ${index}`, files: [{ real_path: source }] })
        const url = `http://127.0.0.1:${routes.port}/omnimux/assets/library/preview?id=${asset.id}&file=${asset.files[0].id}`
        const first = kind === 'suffix' ? 0 : startHint % bytes.length
        const count = 1 + countHint % (bytes.length - first)
        const start = kind === 'suffix' ? bytes.length - count : first
        const end = start + count - 1
        const headers = { Range: kind === 'suffix' ? `bytes=-${count}` : `bytes=${start}-${end}` }
        for (const method of ['GET', 'HEAD']) {
          const res = await fetch(url, { method, headers })
          const body = new Uint8Array(await res.arrayBuffer())
          assert.equal(res.status, 206)
          assert.equal(res.headers.get('content-type'), format.mime)
          assert.equal(res.headers.get('content-range'), `bytes ${start}-${end}/${bytes.length}`)
          assert.equal(res.headers.get('content-length'), String(count))
          assert.deepEqual(body, method === 'HEAD' ? new Uint8Array() : bytes.slice(start, end + 1))
        }
        const beyondEnd = await fetch(url, { headers: { Range: `bytes=${bytes.length}-` } })
        await beyondEnd.arrayBuffer()
        assert.equal(beyondEnd.status, 416)
        assert.equal(beyondEnd.headers.get('content-range'), `bytes */${bytes.length}`)
      }), {
        seed: 624, numRuns: 12,
        examples: [[{
          bytes: new TextEncoder().encode('0123456789'), startHint: 0, countHint: 3, kind: 'closed',
          format: { extension: 'wav', mime: 'audio/wav' },
        }]],
      })
    } finally {
      await routes.close()
    }
  })

  it('supports 200 Accept-Ranges, 206 single & suffix Range, 416 unsatisfiable, multi-range 200 fallback, and HEAD on library/artifact routes', async () => {
    const storeDir = join(root, 'range-store')
    const mappings = createMappingStore({
      paths: { mappingsFile: join(storeDir, 'mappings.json'), scansDir: join(storeDir, 'scans') },
    })
    const artifacts = createArtifactStore({
      paths: { artifactsFile: join(storeDir, 'artifacts.json'), artifactsDir: join(storeDir, 'artifacts') },
    })
    const library = createLibraryStore({
      paths: { dir: storeDir, libraryFile: join(storeDir, 'library.json'), filesDir: join(storeDir, 'data', 'files') },
    })

    const wavSrc = join(root, 'tone.wav')
    writeFileSync(wavSrc, '0123456789')
    const asset = await library.add({ name: 'Tone', files: [{ real_path: wavSrc }] })
    const fileId = asset.files[0].id

    const artifactSrc = join(root, 'sample.wav')
    writeFileSync(artifactSrc, 'ABCDEFGHIJ')
    const artifact = artifacts.report(artifactSrc, { agent: 'audio-gen' }, 'Gen Audio')

    const dispatcher = createAssetsDispatcher({
      mappings,
      library,
      artifacts,
      paths: { dir: storeDir },
    })
    const { port, close } = await openRegisteredRoutes(dispatcher)
    try {
      const base = `http://127.0.0.1:${port}`
      const libUrl = `${base}/omnimux/assets/library/preview?id=${asset.id}&file=${fileId}`
      const artUrl = `${base}/omnimux/assets/artifacts/preview?id=${artifact.id}`

      const fullRes = await fetch(libUrl)
      assert.equal(fullRes.status, 200)
      assert.equal(fullRes.headers.get('accept-ranges'), 'bytes')
      assert.equal(fullRes.headers.get('content-length'), '10')
      assert.equal(fullRes.headers.get('content-type'), 'audio/wav')
      assert.equal(await fullRes.text(), '0123456789')

      const rangeRes = await fetch(libUrl, { headers: { Range: 'bytes=0-3' } })
      assert.equal(rangeRes.status, 206)
      assert.equal(rangeRes.headers.get('content-range'), 'bytes 0-3/10')
      assert.equal(rangeRes.headers.get('content-length'), '4')
      assert.equal(await rangeRes.text(), '0123')

      const suffixRes = await fetch(libUrl, { headers: { Range: 'bytes=-4' } })
      assert.equal(suffixRes.status, 206)
      assert.equal(suffixRes.headers.get('content-range'), 'bytes 6-9/10')
      assert.equal(await suffixRes.text(), '6789')

      const badRangeRes = await fetch(libUrl, { headers: { Range: 'bytes=999-1000' } })
      assert.equal(badRangeRes.status, 416)
      assert.equal(badRangeRes.headers.get('content-range'), 'bytes */10')
      await badRangeRes.arrayBuffer()

      const multiRangeRes = await fetch(libUrl, { headers: { Range: 'bytes=0-1, 4-5' } })
      assert.equal(multiRangeRes.status, 200)
      assert.equal(await multiRangeRes.text(), '0123456789')

      const headLibRes = await fetch(libUrl, { method: 'HEAD' })
      assert.equal(headLibRes.status, 200)
      assert.equal(headLibRes.headers.get('accept-ranges'), 'bytes')
      assert.equal(headLibRes.headers.get('content-length'), '10')
      assert.equal((await headLibRes.arrayBuffer()).byteLength, 0)

      const headArtRes = await fetch(artUrl, { method: 'HEAD', headers: { Range: 'bytes=2-5' } })
      assert.equal(headArtRes.status, 206)
      assert.equal(headArtRes.headers.get('content-range'), 'bytes 2-5/10')
      assert.equal((await headArtRes.arrayBuffer()).byteLength, 0)

      const artRangeRes = await fetch(artUrl, { headers: { Range: 'bytes=2-5' } })
      assert.equal(artRangeRes.status, 206)
      assert.equal(await artRangeRes.text(), 'CDEF')
    } finally {
      await close()
    }
  })

  it('keeps legacy 3-argument sendPreview(res, status, stream) working with SVG CSP headers', async () => {
    const svgPath = join(root, 'vector.svg')
    writeFileSync(svgPath, '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>')
    const server = createServer((_req, res) => {
      sendPreview(res, 200, { absolutePath: svgPath, mime: 'image/svg+xml', size: 75 })
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const { port } = server.address()
      const res = await fetch(`http://127.0.0.1:${port}/`)
      assert.equal(res.status, 200)
      assert.equal(res.headers.get('accept-ranges'), 'bytes')
      assert.match(res.headers.get('content-security-policy') || '', /sandbox; default-src 'none'/)
      assert.match(await res.text(), /<svg/)
    } finally {
      await new Promise((resolve) => server.close(resolve))
    }
  })

  it('validates malformed/empty byte ranges, case-insensitive Range header, and zero-byte files', async () => {
    assert.deepEqual(parseByteRange('bytes=', 10), { invalid: true })
    assert.deepEqual(parseByteRange('bytes=-', 10), { invalid: true })
    assert.deepEqual(parseByteRange('bytes=-0', 10), { invalid: true })
    assert.deepEqual(parseByteRange('bytes=5-3', 10), { invalid: true })
    assert.deepEqual(parseByteRange('bytes=4-', 10), { start: 4, end: 9 })
    assert.deepEqual(parseByteRange('bytes=0-0', 0), { invalid: true })
    assert.equal(parseByteRange('items=0-5', 10), null)

    const emptyPath = join(root, 'empty.wav')
    writeFileSync(emptyPath, '')
    let lastMockStatus = 0
    let lastMockHeaders = {}
    const chunks = []
    const mockRes = {
      headersSent: true,
      writableEnded: false,
      writeHead(code, headers) {
        lastMockStatus = code
        lastMockHeaders = headers
      },
      end(chunk) {
        if (chunk) chunks.push(chunk)
        this.writableEnded = true
      },
    }
    sendPreview(mockRes, 200, { absolutePath: emptyPath, mime: 'audio/wav', size: 0 }, { headers: { Range: 'bytes=0-0' } })
    assert.equal(lastMockStatus, 416)
    assert.equal(lastMockHeaders['Content-Range'], 'bytes */0')

    mockRes.writableEnded = false
    sendPreview(mockRes, 200, { absolutePath: emptyPath, mime: 'audio/wav', size: 0 }, { headers: {} })
    assert.equal(lastMockStatus, 200)
    assert.equal(lastMockHeaders['Content-Length'], '0')
    assert.equal(mockRes.writableEnded, true)
    assert.equal(chunks.length, 0)
  })
})

describe('custom category HTTP routes', () => {
  let root
  let realDir

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'omnimux-assets-cats-'))
    realDir = join(root, 'src')
    mkdirSync(realDir, { recursive: true })
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('supports GET/POST /omnimux/assets/categories and exposes categories in /state and /library', async () => {
    const { dispatcher } = makeDispatcher()

    const stateRes = await dispatcher.dispatch({ method: 'GET', url: '/omnimux/assets/state' })
    assert.equal(stateRes.status, 200)
    assert.equal(Array.isArray(stateRes.body.categories), true)
    assert.equal(stateRes.body.categories.some((c) => c.id === 'costume' && c.zh === '服饰'), true)
    assert.equal(stateRes.body.categories.some((c) => c.id === 'knowledge' && c.zh === '提示词'), true)
    assert.deepEqual(stateRes.body.custom_categories, [])

    const createRes = await dispatcher.dispatch(post('/omnimux/assets/categories', { action: 'create', name: '项目甲' }))
    assert.equal(createRes.status, 200)
    const catId = createRes.body.category.id
    assert.match(catId, /^cat_[a-z0-9]{4,32}$/)

    const conflictRes = await dispatcher.dispatch(post('/omnimux/assets/categories', { action: 'create', name: '项目甲' }))
    assert.equal(conflictRes.status, 409)
    assert.equal(conflictRes.body.error, 'category-name-conflict')

    const invalidRes = await dispatcher.dispatch(post('/omnimux/assets/categories', { action: 'create', name: 'a/b' }))
    assert.equal(invalidRes.status, 400)
    assert.equal(invalidRes.body.error, 'category-name-invalid')

    const assetRes = await dispatcher.dispatch(post('/omnimux/assets/library', { name: '封面图', type: catId }))
    assert.equal(assetRes.status, 200)
    assert.equal(assetRes.body.asset.cite, '@项目甲/封面图')

    const renameRes = await dispatcher.dispatch(post('/omnimux/assets/categories', { action: 'rename', id: catId, name: '项目乙' }))
    assert.equal(renameRes.status, 200)
    assert.equal(renameRes.body.category.name, '项目乙')

    const listRes = await dispatcher.dispatch({ method: 'GET', url: '/omnimux/assets/library' })
    assert.equal(listRes.status, 200)
    assert.equal(listRes.body.assets[0].cite, '@项目乙/封面图')
    assert.equal(listRes.body.custom_categories.length, 1)

    const delDenied = await dispatcher.dispatch(post('/omnimux/assets/categories', { action: 'delete', id: catId }))
    assert.equal(delDenied.status, 400)
    assert.equal(delDenied.body.error, 'confirmation-required')

    const delRes = await dispatcher.dispatch(post('/omnimux/assets/categories', { action: 'delete', id: catId, confirm: true }))
    assert.equal(delRes.status, 200)
    assert.equal(delRes.body.reassignedCount, 1)

    const getCats = await dispatcher.dispatch({ method: 'GET', url: '/omnimux/assets/categories' })
    assert.equal(getCats.status, 200)
    assert.deepEqual(getCats.body.custom_categories, [])

    const afterLib = await dispatcher.dispatch({ method: 'GET', url: '/omnimux/assets/library' })
    assert.equal(afterLib.body.assets[0].type, 'custom')
    assert.equal(afterLib.body.assets[0].cite, '@未分类/封面图')
  })
})

describe('quick prompts HTTP routes', () => {
  let root

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'omnimux-assets-qp-http-'))
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('serves GET/POST /omnimux/assets/quick-prompts, allows coding prose, and supports import/export', async () => {
    const paths = {
      dir: root,
      libraryFile: join(root, 'library.json'),
      quickPromptsFile: join(root, 'quick-prompts.json'),
      mappingsFile: join(root, 'mappings.json'),
      artifactsFile: join(root, 'artifacts.json'),
      scansDir: join(root, 'scans'),
      artifactsDir: join(root, 'artifacts'),
      filesDir: join(root, 'data', 'files'),
      textVersionsDir: join(root, 'data', 'text-versions'),
    }
    const mappings = createMappingStore({ paths })
    const artifacts = createArtifactStore({ paths })
    const library = createLibraryStore({ paths })
    const quickPrompts = createQuickPromptsStore({ library, paths })
    const dispatcher = createAssetsDispatcher({ mappings, artifacts, library, quickPrompts, paths })

    // Register via real webServer route wrapper to verify sendRawJson bypasses false secret-prefix blocks
    let registeredRoute = null
    registerAssetsRoutes({
      register: (route) => { registeredRoute = route; return () => {} },
    }, dispatcher, { getConnection: () => ({ authorizeHost: () => undefined }) })
    assert.ok(registeredRoute)

    const initial = await dispatcher.dispatch({ method: 'GET', url: '/omnimux/assets/quick-prompts' })
    assert.equal(initial.status, 200)
    assert.equal(initial.rawJson.items.length, 4)

    const codingPrompt = await dispatcher.dispatch(post('/omnimux/assets/quick-prompts', {
      action: 'upsert',
      title: '密钥审查',
      group: '研发',
      pinned: true,
      content: '排查代码中是否泄露 access_token 或 sk-example123。',
    }))
    assert.equal(codingPrompt.status, 200)
    const createdId = codingPrompt.rawJson.item.id

    // Call through HTTP handler directly (sendRawJson must emit 200, not 500 secret block)
    const chunks = []
    let statusCode = 0
    const mockRes = {
      headersSent: false,
      writableEnded: false,
      destroyed: false,
      on() {},
      off() {},
      writeHead(code) { statusCode = code; this.headersSent = true },
      end(buf) { if (buf) chunks.push(buf); this.writableEnded = true },
    }
    await registeredRoute.handler({
      method: 'GET',
      url: '/omnimux/assets/quick-prompts',
      headers: { host: '127.0.0.1:8080' },
      socket: {},
      on() {},
      off() {},
    }, mockRes, {})
    assert.equal(statusCode, 200)
    const parsedHttp = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    assert.equal(parsedHttp.items.some((x) => x.id === createdId && x.content.includes('access_token')), true)

    const exported = await dispatcher.dispatch({ method: 'GET', url: '/omnimux/assets/quick-prompts?format=export' })
    assert.equal(exported.status, 200)
    assert.equal(exported.rawJson.version, 1)
    assert.equal(exported.rawJson.items.length, 5)
    assert.match(exported.headers['Content-Disposition'], /omnimux-quick-prompts\.json/)

    const imported = await dispatcher.dispatch(post('/omnimux/assets/quick-prompts', {
      action: 'import',
      mode: 'merge',
      data: [{ id: 'http-imp-1', title: '接口导入', group: '文档', pinned: false, content: '整理接口文档。' }],
    }))
    assert.equal(imported.status, 200)
    assert.equal(imported.rawJson.imported, 1)

    const deleteRefused = await dispatcher.dispatch(post('/omnimux/assets/quick-prompts', {
      action: 'delete',
      id: createdId,
    }))
    assert.equal(deleteRefused.status, 400)
    assert.equal(deleteRefused.body.error, 'confirmation-required')

    const replaceRefused = await dispatcher.dispatch(post('/omnimux/assets/quick-prompts', {
      action: 'import',
      mode: 'replace',
      data: [{ id: 'http-rep-1', title: '覆盖校验', group: '文档', pinned: false, content: '拒绝无确认覆盖。' }],
    }))
    assert.equal(replaceRefused.status, 400)
    assert.equal(replaceRefused.body.error, 'confirmation-required')

    const deleteAllowed = await dispatcher.dispatch(post('/omnimux/assets/quick-prompts', {
      action: 'delete',
      id: createdId,
      confirm: true,
    }))
    assert.equal(deleteAllowed.status, 200)

    const crossSite = await dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/assets/quick-prompts',
      secFetchSite: 'cross-site',
      body: { action: 'set_ui', collapsed: true },
    })
    assert.equal(crossSite.status, 403)
  })

  it('serves downscaled ?w= thumbnails with ETag/304 on library and artifact previews while keeping originals and SVGs untouched', async () => {
    const storeDir = join(root, 'thumb-store')
    const mappings = createMappingStore({
      paths: { mappingsFile: join(storeDir, 'mappings.json'), scansDir: join(storeDir, 'scans') },
    })
    const artifacts = createArtifactStore({
      paths: { artifactsFile: join(storeDir, 'artifacts.json'), artifactsDir: join(storeDir, 'artifacts') },
    })
    const library = createLibraryStore({
      paths: { dir: storeDir, libraryFile: join(storeDir, 'library.json'), filesDir: join(storeDir, 'data', 'files') },
    })

    const pngSrc = join(root, 'hero.png')
    const originalPng = Buffer.alloc(60_000, 0x42)
    writeFileSync(pngSrc, originalPng)
    const asset = await library.add({ name: 'Thumb Hero', files: [{ real_path: pngSrc }] })
    const fileId = asset.files.at(0).id

    const svgSrc = join(root, 'vector.svg')
    const svgBody = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>'.repeat(1200)
    writeFileSync(svgSrc, svgBody)
    const svgAsset = await library.add({ name: 'Thumb SVG', files: [{ real_path: svgSrc }] })
    const svgFileId = svgAsset.files.at(0).id

    const artSrc = join(root, 'generated.png')
    writeFileSync(artSrc, Buffer.alloc(70_000, 0x55))
    const artifact = artifacts.report(artSrc, { agent: 'image-gen' }, 'Gen Image')

    let thumbCalls = 0
    const fakeThumbPath = join(root, 'cached-thumb.webp')
    const fakeThumbBytes = Buffer.from('RIFF....WEBPVP8 fake')
    writeFileSync(fakeThumbPath, fakeThumbBytes)
    const fakeThumbCache = {
      async getThumbnail(req) {
        if (req.mime === 'image/svg+xml') throw new Error('SVG must never be thumbnailed')
        thumbCalls += 1
        return {
          absolutePath: fakeThumbPath,
          mime: 'image/webp',
          size: fakeThumbBytes.length,
          mtimeMs: 1700000000000,
          etag: `"thumb-w${req.width}"`,
          cached: false,
        }
      },
    }

    const dispatcher = createAssetsDispatcher({
      mappings,
      library,
      artifacts,
      paths: { dir: storeDir },
      thumbCache: fakeThumbCache,
    })
    const { port, close } = await openRegisteredRoutes(dispatcher)
    try {
      const base = `http://127.0.0.1:${port}`
      const libOrigUrl = `${base}/omnimux/assets/library/preview?id=${asset.id}&file=${fileId}`
      const libThumbUrl = `${libOrigUrl}&w=320`
      const artThumbUrl = `${base}/omnimux/assets/artifacts/preview?id=${artifact.id}&w=320`
      const svgThumbUrl = `${base}/omnimux/assets/library/preview?id=${svgAsset.id}&file=${svgFileId}&w=320`

      const origRes = await fetch(libOrigUrl)
      assert.equal(origRes.status, 200)
      assert.equal(Buffer.from(await origRes.arrayBuffer()).length, originalPng.length)
      const origEtag = origRes.headers.get('etag')
      assert.ok(origEtag)
      assert.equal(origRes.headers.get('cache-control'), 'private, max-age=300')
      const orig304 = await fetch(libOrigUrl, { headers: { 'If-None-Match': origEtag } })
      assert.equal(orig304.status, 304)
      assert.equal(thumbCalls, 0)

      const thumbRes = await fetch(libThumbUrl)
      assert.equal(thumbRes.status, 200)
      assert.equal(thumbRes.headers.get('content-type'), 'image/webp')
      assert.equal(thumbRes.headers.get('cache-control'), 'private, max-age=86400')
      assert.equal(Buffer.from(await thumbRes.arrayBuffer()).length, fakeThumbBytes.length)
      const thumbEtag = thumbRes.headers.get('etag')
      assert.equal(thumbEtag, '"thumb-w384"')
      const thumb304 = await fetch(libThumbUrl, { headers: { 'If-None-Match': thumbEtag } })
      assert.equal(thumb304.status, 304)

      const artRes = await fetch(artThumbUrl)
      assert.equal(artRes.status, 200)
      assert.equal(artRes.headers.get('content-type'), 'image/webp')
      assert.equal(artRes.headers.get('cache-control'), 'private, max-age=31536000, immutable')
      const artEtag = artRes.headers.get('etag')
      assert.match(artEtag || '', /^"art-[a-f0-9]{24}-w384"$/)
      await artRes.arrayBuffer()
      const callsBeforeArt304 = thumbCalls
      const art304 = await fetch(artThumbUrl, { headers: { 'If-None-Match': artEtag } })
      assert.equal(art304.status, 304)
      assert.equal(thumbCalls, callsBeforeArt304, 'artifact 304 must short-circuit before thumbnail cache lookup')

      const svgRes = await fetch(svgThumbUrl)
      assert.equal(svgRes.status, 200)
      assert.equal(svgRes.headers.get('content-type'), 'image/svg+xml')
      assert.equal(svgRes.headers.get('cache-control'), 'private, max-age=300', 'SVG fallback must keep default 300s cache')
      await svgRes.arrayBuffer()
      assert.equal(thumbCalls, callsBeforeArt304, 'SVG must never invoke thumbnail cache')

      // Client abort during thumbnail lookup returns 499 aborted instead of streaming original.
      const abortCtrl = new AbortController()
      const abortedRes = await dispatcher.dispatch({
        method: 'GET',
        url: `/omnimux/assets/library/preview?id=${asset.id}&file=${fileId}&w=320`,
        signal: abortCtrl.signal,
      })
      assert.equal(abortedRes.status, 200)
      abortCtrl.abort()
      const preAborted = await dispatcher.dispatch({
        method: 'GET',
        url: `/omnimux/assets/library/preview?id=${asset.id}&file=${fileId}&w=320`,
        signal: abortCtrl.signal,
      })
      assert.equal(preAborted.status, 499)
      assert.equal(preAborted.aborted, true)
      assert.equal(preAborted.stream, undefined)

      // Thumbnail encode failure fallback must not pin original bytes as immutable or 24h cached.
      const failDispatcher = createAssetsDispatcher({
        mappings,
        library,
        artifacts,
        paths: { dir: storeDir },
        thumbCache: { async getThumbnail() { return null } },
      })
      const failRoutes = await openRegisteredRoutes(failDispatcher)
      try {
        const failBase = `http://127.0.0.1:${failRoutes.port}`
        const libFallback = await fetch(`${failBase}/omnimux/assets/library/preview?id=${asset.id}&file=${fileId}&w=320`)
        assert.equal(libFallback.status, 200)
        assert.equal(libFallback.headers.get('cache-control'), 'private, max-age=300')
        assert.equal(Buffer.from(await libFallback.arrayBuffer()).length, originalPng.length)

        const artFallback = await fetch(`${failBase}/omnimux/assets/artifacts/preview?id=${artifact.id}&w=320`)
        assert.equal(artFallback.status, 200)
        assert.equal(artFallback.headers.get('cache-control'), 'private, max-age=300')
        assert.match(artFallback.headers.get('etag') || '', /^"art-[a-f0-9]{24}"$/)
        await artFallback.arrayBuffer()
      } finally {
        await failRoutes.close()
      }
    } finally {
      await close()
    }
  })
})
