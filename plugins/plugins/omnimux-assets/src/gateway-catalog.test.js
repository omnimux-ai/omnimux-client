import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, rm, symlink, mkdir, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { createCloudCatalog } from './cloud-catalog.js'
import { fetchPublishedMedia, isReviewedPublicAssetHost, resolveCatalogHost } from './gateway-catalog.js'
import { createAssetsDispatcher } from './http-routes.js'
import { createLibraryStore } from './library.js'

const A = 'a'.repeat(64)
const B = 'b'.repeat(64)
const BASE = 'https://gateway.example'
const FILE = 'https://cdn.example/published/coat-front.webp'
const BACK = 'https://cdn.example/published/coat-back.webp'
const THUMB = 'https://cdn.example/thumbs/coat.webp'
const COAT = {
  id: 'coat', revision: 'r1', aliases: ['coat-legacy'], category: 'costume', sub_category: 'formal',
  sub_categories: ['formal'], title_zh: '双面礼服', media_type: 'image',
  thumb_url: THUMB, cover_url: FILE, media_url: FILE, default_variant: 'front',
  variants: [{ key: 'front', url: FILE, format: 'webp' }, { key: 'back', url: BACK, format: 'webp' }],
  usages: ['preview', 'save', 'share'], surfaces: ['desktop'], tags: ['服饰'],
}
const SCENE = {
  id: 'scene-template', revision: 'r1', category: 'scene', sub_category: 'city',
  sub_categories: ['city'], title_zh: '城市街景', media_type: 'image',
  media_url: '/api/reference-templates/scene-template/asset/front', default_variant: 'front',
  variants: [{ key: 'front', url: '/api/reference-templates/scene-template/asset/front', format: 'webp' }],
  usages: ['preview', 'scene'], surfaces: ['desktop'],
}
const snapshot = (items = [COAT, SCENE], version = A) => ({
  version, items, collections: [], categories: [
    { id: 'costume', zh: '服饰', en: 'Clothing', sub_categories: [{ id: 'formal', zh: '正装礼服', en: 'Formal' }] },
    { id: 'scene', zh: '场景', en: 'Scene', sub_categories: [{ id: 'city', zh: '城市街景', en: 'City' }] },
  ],
})
const json = (data, etag) => Response.json({ success: true, data }, { headers: etag ? { etag } : {} })

async function fixture(t, fetchImpl, warn) {
  const root = await mkdtemp(join(tmpdir(), 'gateway-assets-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const library = createLibraryStore({ paths: { libraryFile: join(root, 'state', 'library.json') } })
  const cacheFile = join(root, 'cache', 'public-catalog.json')
  return {
    root, library, cacheFile,
    make: (fetcher = fetchImpl) => createCloudCatalog({
      gateway: BASE, cacheFile, library, trustedRoot: root, fetchImpl: fetcher, warn,
    }),
  }
}

test('one Gateway snapshot feeds pages, search, original variants and restart offline reads', async (t) => {
  const conditions = []
  const deps = await fixture(t, async (url, init) => {
    assert.equal(String(url), BASE + '/api/assets/v1/snapshot?surface=desktop')
    conditions.push(init.headers['If-None-Match'])
    return conditions.length === 1 ? json(snapshot(), '"published-v1"') : new Response(null, { status: 304 })
  })
  const cloud = deps.make()
  assert.notEqual(cloud.getManifest().version, A)
  await Promise.all([cloud.refreshGateway(), cloud.refreshGateway()])
  await cloud.refreshGateway()
  assert.deepEqual(conditions, [undefined, '"published-v1"'])
  const dispatch = createAssetsDispatcher({ cloud }).dispatch
  const get = (path) => dispatch({ method: 'GET', url: '/omnimux/assets/cloud/' + path })
  const manifest = await get('manifest')
  assert.equal(manifest.body.version, A)
  assert.equal(manifest.body.categories[0].id, 'costume')
  assert.equal(manifest.headers['Cache-Control'], 'no-cache')
  const page = await get('costume/formal/page-0000.json?version=' + A)
  assert.equal(page.body.items[0].id, 'coat')
  assert.equal(page.body.items[0].thumb_url, THUMB)
  assert.equal((await get('search?q=双面&version=' + A)).body.items[0].id, 'coat')
  assert.equal((await get('resolve?id=coat&revision=r1&variant=back&usage=share')).status, 403)
  assert.equal((await get('resolve?id=coat&revision=r1&variant=back&usage=costume')).status, 403)
  assert.equal((await get('search?q=双面&version=' + B)).status, 409)
  assert.equal((await get('filter?dims=gender=female&version=' + B)).status, 409)
  assert.deepEqual((await get('search?usage=share&version=' + A)).body.items.map((item) => item.id), ['coat'])
  assert.deepEqual((await get('search?usage=share,scene&version=' + A)).body.items.map((item) => item.id), ['coat', 'scene-template'])
  assert.equal((await get('media?id=coat&which=cover&revision=r1')).redirect, THUMB)
  assert.equal((await get('media?id=scene-template&which=cover&revision=r1')).status, 404)
  assert.equal((await get('index')).body.length, 2)
  assert.equal((await get('media?id=coat-legacy&variant=back')).redirect, BACK)
  assert.equal((await get('media?id=scene-template')).redirect, BASE + SCENE.media_url)
  assert.equal((await get('costume/formal/page-0000.json?version=' + B)).status, 409)
  const offline = deps.make(async () => { throw new TypeError('offline') })
  await offline.readyGatewayCache()
  assert.equal(offline.getRow('coat')?.name, '双面礼服')
  await offline.refreshGateway()
  assert.equal(offline.gatewayPage('costume/formal', 0, A)?.items[0]?.id, 'coat')
  await assert.rejects(offline.resolveCloudMedia('coat'), { code: 'catalog-unavailable' })
})

test('browse seeds shuffle the full managed scope before slicing, including from the offline cache', async (t) => {
  const coats = Array.from({ length: 55 }, (_, index) => ({
    ...COAT, aliases: [], id: `coat-${index}`, title_zh: `礼服 ${index}`,
  }))
  const deps = await fixture(t, async () => json(snapshot([...coats, SCENE]), '"published-v1"'))
  const cloud = deps.make()
  await cloud.refreshGateway()

  function getPage(dispatch, seed, page, version = A) {
    const params = new URLSearchParams({ version })
    if (seed !== undefined) params.set('shuffle_seed', seed)
    return dispatch({
      method: 'GET',
      url: `/omnimux/assets/cloud/costume/formal/page-${page}.json?${params}`,
    })
  }
  async function getIDs(dispatch, seed) {
    const pages = await Promise.all([0, 1, 2].map((page) => getPage(dispatch, seed, page)))
    assert.deepEqual(pages.map((page) => page.status), [200, 200, 200])
    assert.deepEqual(pages.map((page) => page.body.items.length), [24, 24, 7])
    return pages.flatMap((page) => page.body.items.map((item) => item.id))
  }

  const dispatch = createAssetsDispatcher({ cloud }).dispatch
  const original = coats.map((item) => item.id)
  const shuffled = await getIDs(dispatch, 'session-a')
  assert.deepEqual([...shuffled].sort(), [...original].sort())
  assert.notDeepEqual(shuffled.slice(0, 24).sort(), original.slice(0, 24).sort())
  assert.deepEqual(await getIDs(dispatch, 'session-a'), shuffled)
  assert.notDeepEqual(await getIDs(dispatch, 'session-b'), shuffled)
  assert.deepEqual(await getIDs(dispatch), original)
  assert.equal((await getPage(dispatch, 'session-a', 1, B)).status, 409)
  for (const query of ['', '%ZZ', 'valid&shuffle_seed=again', 'a'.repeat(65)]) {
    const url = '/omnimux/assets/cloud/costume/page-0.json?shuffle_seed=' + query
    assert.equal((await dispatch({ method: 'GET', url })).status, 400)
  }

  const search = await dispatch({ method: 'GET', url: '/omnimux/assets/cloud/search?q=礼服&limit=200&shuffle_seed=session-a' })
  assert.deepEqual(search.body.items.map((item) => item.id), original)
  const offline = deps.make(async () => { throw new TypeError('offline') })
  await offline.readyGatewayCache()
  assert.deepEqual(await getIDs(createAssetsDispatcher({ cloud: offline }).dispatch, 'session-a'), shuffled)
})

test('save and sharing check the pinned variant and reject withdrawn or denied assets', async (t) => {
  let data = snapshot()
  const history = []
  let denied = false
  let badBody = false
  const bytes = Buffer.from('5249464610000000574542505650384c050000002f00000000', 'hex')
  const digest = createHash('sha256').update(bytes).digest('hex')
  data = snapshot([{ ...COAT, variants: COAT.variants.map((variant) => ({ ...variant, sha256: digest })) }, SCENE])
  const deps = await fixture(t, async (input, init) => {
    const url = new URL(input)
    if (url.pathname === '/api/assets/v1/snapshot') return json(data, '"' + data.version + '"')
    if (url.pathname === '/api/assets/v1/resolve') {
      const { surface, items } = JSON.parse(init.body)
      assert.equal(surface, 'desktop')
      const { asset_id, revision, variant, usage } = items[0]
      history.push([asset_id, revision, variant, usage])
      if (denied) return new Response(null, { status: 404 })
      assert.equal(revision, 'r1')
      return json({ version: data.version, items: [{ asset_id, revision, variant, url: asset_id === SCENE.id ? SCENE.media_url : variant === 'back' ? BACK : FILE }] })
    }
    assert.ok([BACK, FILE].includes(url.href))
    return new Response(badBody ? '<html>wrong object</html>' : bytes, { headers: { 'content-type': 'image/webp' } })
  })
  const cloud = deps.make()
  await cloud.refreshGateway()
  await assert.rejects(cloud.saveToLocal('scene-template'), { code: 'catalog-purpose-denied' })
  assert.equal(history.length, 0)
  await assert.rejects(cloud.saveToLocal('coat', { revision: 'too-old' }), { code: 'catalog-version-conflict' })
  assert.equal((await cloud.resolveCloudMedia('coat-legacy', 'media', 'back')).url, BACK)
  const dispatch = createAssetsDispatcher({ cloud }).dispatch
  const canvas = await dispatch({ method: 'GET', url: '/omnimux/assets/cloud/resolve?id=scene-template&revision=r1&variant=front&usage=scene' })
  assert.equal(canvas.status, 200)
  assert.equal(canvas.body.url, BASE + SCENE.media_url)

  badBody = true
  await assert.rejects(cloud.saveToLocal('coat', { variant: 'back' }), { code: 'remote-fetch-failed' })
  assert.equal(deps.library.list().length, 0)
  badBody = false
  const saved = await cloud.saveToLocal('coat', { variant: 'back' })
  assert.equal(saved.source, 'cloud:coat:r1:back')
  assert.equal(saved.files.length, 1)
  assert.deepEqual(await readFile(deps.library.getView(saved.id).files[0].real_path), bytes)
  assert.deepEqual(history, [
    ['coat', 'r1', 'back', 'share'], ['scene-template', 'r1', 'front', 'scene'], ['coat', 'r1', 'back', 'save'], ['coat', 'r1', 'back', 'save'],
  ])
  denied = true
  data = snapshot([], B)
  await assert.rejects(cloud.resolveCloudMedia('coat'), { code: 'catalog-purpose-denied' })
  await cloud.refreshGateway()
  assert.equal(cloud.getManifest().version, B)
  assert.equal(cloud.resolveRowMedia('coat'), null)
  assert.equal(cloud.search({ q: '双面' }).total, 0)
  const oldPin = { method: 'GET', url: '/omnimux/assets/cloud/resolve?id=scene-template&revision=r1&variant=front&usage=scene' }
  denied = false
  assert.equal((await dispatch(oldPin)).body.url, BASE + SCENE.media_url)
  denied = true
  assert.equal((await dispatch(oldPin)).status, 403)
  assert.equal(deps.library.list().length, 1)
  const restart = deps.make(async () => { throw new Error('offline') })
  await restart.readyGatewayCache()
  assert.equal(restart.getManifest().version, B)
  assert.equal(restart.getRow('coat-legacy'), null)
})

test('a cold managed host serves the offline catalog but checks pinned history with Gateway', async (t) => {
  const calls = []
  const deps = await fixture(t, async (input, init) => {
    const url = new URL(input)
    if (url.pathname === '/api/assets/v1/snapshot') throw new Error('snapshot unavailable')
    assert.equal(url.pathname, '/api/assets/v1/resolve')
    const [ref] = JSON.parse(init.body).items
    calls.push(ref)
    return json({ items: [{ ...ref, url: BACK }] })
  })
  const cloud = deps.make()
  const dispatch = createAssetsDispatcher({ cloud }).dispatch
  const legacy = cloud.search({ limit: 1 })
  assert.equal(legacy.version, '1')
  assert.ok(legacy.total > 0)
  assert.equal(cloud.search({ usage: 'share' }).total, 0)
  assert.throws(() => cloud.resolveCloudMedia(legacy.items[0].id), { code: 'catalog-purpose-denied' })
  await assert.rejects(cloud.saveToLocal(legacy.items[0].id), { code: 'catalog-purpose-denied' })
  assert.equal((await dispatch({ method: 'GET', url: '/omnimux/assets/cloud/share?id=coat' })).status, 403)
  const oldPin = await dispatch({ method: 'GET', url: '/omnimux/assets/cloud/share?id=coat&revision=r1&variant=back' })
  assert.equal(oldPin.body.url, BACK)
  assert.deepEqual(calls, [{ asset_id: 'coat', revision: 'r1', variant: 'back', usage: 'share' }])
})

test('a managed sound saves its cover and audio after sharing the same pinned media', async (t) => {
  const audioUrl = 'https://cdn.example/published/sound.wav'
  const audio = Buffer.from('524946462400000057415645666d7420', 'hex')
  const cover = Buffer.from('5249464610000000574542505650384c050000002f00000000', 'hex')
  const asset = {
    id: 'sound', revision: 'r1', category: 'audio', title_zh: '有封面的声音',
    media_type: 'audio', cover_url: FILE, usages: ['preview', 'share', 'save'], surfaces: ['desktop'],
    default_variant: 'audio', media_url: audioUrl,
    variants: [{ key: 'audio', format: 'wav', url: audioUrl, sha256: createHash('sha256').update(audio).digest('hex') }],
  }
  const data = snapshot([asset])
  data.categories.push({ id: 'audio', zh: '声音', en: 'Audio' })
  const resolved = []
  const downloaded = []
  const deps = await fixture(t, async (input, init) => {
    const url = new URL(input)
    if (url.pathname === '/api/assets/v1/snapshot') return json(data)
    if (url.pathname === '/api/assets/v1/resolve') {
      const [pin] = JSON.parse(init.body).items
      resolved.push(pin)
      return json({ items: [{ ...pin, url: audioUrl }] })
    }
    downloaded.push(url.href)
    assert.ok([FILE, audioUrl].includes(url.href))
    return new Response(url.href === FILE ? cover : audio)
  })
  const cloud = deps.make()
  await cloud.refreshGateway()
  const { dispatch } = createAssetsDispatcher({ cloud })
  const shared = await dispatch({ method: 'GET', url: '/omnimux/assets/cloud/share?id=sound&revision=r1&variant=audio' })
  assert.equal(shared.body.url, audioUrl)
  assert.deepEqual(downloaded, [])
  const saved = await cloud.saveToLocal('sound', { revision: 'r1', variant: 'audio' })
  assert.deepEqual(resolved, ['share', 'save'].map((usage) => ({ asset_id: 'sound', revision: 'r1', variant: 'audio', usage })))
  assert.deepEqual(downloaded, [FILE, audioUrl])
  const entry = deps.library.getView(saved.id)
  assert.equal(entry.cover_file_id, entry.files[0].id)
  assert.deepEqual(await Promise.all(entry.files.map((file) => readFile(file.real_path))), [cover, audio])
})

test('style prompts need a current revision and explicit style or retained text eligibility', async (t) => {
  const style = {
    id: 'local-legacy-style', revision: 'r1', category: 'style', origin: 'legacy-desktop',
    media_type: 'other', usages: ['preview'], surfaces: ['desktop'],
    meta: { prompt_text: 'Older text style' },
  }
  let current = style
  const deps = await fixture(t, async (input, init) => {
    const url = new URL(input)
    assert.equal(url.pathname, '/api/assets/v1/items/local-legacy-style')
    assert.equal(url.searchParams.get('surface'), 'desktop')
    assert.equal(init.headers['Cache-Control'], 'no-cache')
    return current ? json({ item: current }) : new Response(null, { status: 404 })
  })
  const cloud = deps.make()
  const dispatch = createAssetsDispatcher({ cloud }).dispatch
  const read = () => dispatch({ method: 'GET', url: '/omnimux/assets/cloud/style-prompt?id=local-legacy-style&revision=r1' })
  assert.deepEqual((await read()).body, { promptText: 'Older text style' })

  current = { ...style, media_type: 'image', usages: ['preview', 'share'] }
  assert.equal((await read()).status, 403)
  current = { ...current, usages: ['preview', 'style'] }
  assert.equal((await read()).status, 200)
  current = { ...style, revision: 'r2' }
  assert.equal((await read()).status, 409)
  current = null
  assert.equal((await read()).status, 403)
})

test('invalid or seed snapshots stay out of the cache and invalid replacement keeps the last full version', async (t) => {
  let data = snapshot([], '0'.repeat(16))
  const warnings = []
  const deps = await fixture(t, async () => json(data), (_message, details) => warnings.push(details))
  const cloud = deps.make()
  await cloud.refreshGateway()
  assert.notEqual(cloud.getManifest().source, 'gateway')
  data = snapshot()
  await cloud.refreshGateway()
  assert.equal(cloud.getManifest().version, A)
  data = snapshot([{ ...COAT, media_url: 'https://127.0.0.1/private' }], B)
  await cloud.refreshGateway()
  assert.equal(cloud.getManifest().version, A)
  assert.equal(cloud.getRow('coat')?.media_url, FILE)
  data = snapshot([{ ...COAT, media_url: 'https://[' }], B)
  await cloud.refreshGateway()
  assert.equal(cloud.getManifest().version, A)
  assert.equal(cloud.getRow('coat')?.media_url, FILE)
  await rm(dirname(deps.cacheFile), { recursive: true, force: true })
  const elsewhere = join(deps.root, 'unsafe')
  await mkdir(elsewhere)
  await symlink(elsewhere, dirname(deps.cacheFile), 'dir')
  const unsafe = deps.make()
  data = snapshot([], B)
  await unsafe.refreshGateway()
  assert.equal(unsafe.gatewayRows(), null)
  assert.deepEqual(warnings, [
    { reason: 'unmanaged-snapshot', usingCachedSnapshot: false },
    { reason: 'invalid-snapshot', usingCachedSnapshot: true },
    { reason: 'invalid-cache', usingCachedSnapshot: false },
    { reason: 'cache-write', usingCachedSnapshot: false },
  ])
})

test('gateway snapshot orders character region options canonically and omits region on older snapshots', async (t) => {
  const charRow = (id, region) => ({
    id, revision: 'r1', category: 'character', sub_category: 'digital-human',
    sub_categories: ['digital-human'], title_zh: id, media_type: 'video',
    thumb_url: THUMB, cover_url: FILE, media_url: FILE, default_variant: 'default',
    variants: [{ key: 'default', url: FILE, format: 'mp4' }],
    usages: ['preview', 'save', 'share'], surfaces: ['desktop'], tags: [],
    meta: { dims: { type: 'digital-human', ...(region ? { region } : {}), gender: 'Female' } },
  })
  const makeSnapshot = (items, version) => ({
    version, items, collections: [],
    categories: [{ id: 'character', zh: '角色', en: 'Characters', sub_categories: [{ id: 'digital-human', zh: '数字人', en: 'Digital Human' }] }],
  })
  let data = makeSnapshot([
    charRow('char-me', 'Middle East'),
    charRow('char-af', 'Africa'),
    charRow('char-as', 'Asia'),
    charRow('char-la', 'Latin America'),
    charRow('char-eu', 'Europe & America'),
    charRow('char-none', ''),
  ], A)
  const deps = await fixture(t, async () => json(data, `"${data.version}"`))
  const cloud = deps.make()
  await cloud.refreshGateway()
  const regionDim = cloud.getManifest().categories[0].dimensions.find((row) => row.id === 'region')
  assert.deepEqual(regionDim.options.map((option) => option.value), [
    'Asia', 'Europe & America', 'Africa', 'Latin America', 'Middle East',
  ])
  assert.equal(regionDim.total, 6)
  const dispatch = createAssetsDispatcher({ cloud }).dispatch
  const filtered = await dispatch({ method: 'GET', url: `/omnimux/assets/cloud/filter?dims=1asia&version=${A}` })
  assert.equal(filtered.status, 200)
  assert.deepEqual(filtered.body.items.map((item) => item.id), ['char-as'])

  data = makeSnapshot([charRow('char-legacy', '')], B)
  await cloud.refreshGateway()
  const legacyRegion = cloud.getManifest().categories[0].dimensions.find((row) => row.id === 'region')
  assert.deepEqual(legacyRegion.options, [])
})

test('resolveCatalogHost allows 198.18.0.0/15 fake-IP only for reviewed public asset hosts', async () => {
  const reviewedHosts = [
    'omnimux.ai',
    'assets.omnimux.ai',
    'files.omnimux.ai',
    'media.aftermark.ai',
    'media.aftermark.workers.dev',
    'lf3-static.bytednsdoc.com',
    'ASSETS.OMNIMUX.AI.',
  ]
  const fakeIps = ['198.18.0.1', '198.18.31.188', '198.19.255.254']
  for (const host of reviewedHosts) {
    assert.equal(isReviewedPublicAssetHost(host), true, `expected reviewed host: ${host}`)
    for (const ip of fakeIps) {
      const controller = new AbortController()
      const resolved = await resolveCatalogHost(new URL(`https://${host}/asset`), controller.signal, {
        lookup: async () => [{ address: ip, family: 4 }],
      })
      assert.deepEqual(resolved.addresses, [{ address: ip, family: 4 }])
    }
  }

  for (const host of [
    'evil.example',
    'notomnimux.ai',
    'attacker.workers.dev',
    'omnimux.ai.evil.com',
    'gateway.example',
    'other.bytednsdoc.com',
    '198.18.31.188',
    '.omnimux.ai',
    '..omnimux.ai',
    'foo..omnimux.ai',
    'omnimux.ai%evil.com',
    'omnimux.ai...',
    'foo.omnimux.ai\n',
    null,
    undefined,
  ]) {
    assert.equal(isReviewedPublicAssetHost(host), false, `expected rejected host: ${String(host)}`)
  }

  for (const host of [
    'evil.example',
    'notomnimux.ai',
    'attacker.workers.dev',
    'omnimux.ai.evil.com',
    'gateway.example',
  ]) {
    await assert.rejects(
      () => resolveCatalogHost(new URL(`https://${host}/api/assets/v1/snapshot`), new AbortController().signal, {
        lookup: async () => [{ address: '198.18.31.188', family: 4 }],
      }),
      { code: 'non-public-ip' },
    )
  }

  await assert.rejects(
    () => resolveCatalogHost(new URL('https://198.18.31.188/api/assets/v1/snapshot'), new AbortController().signal, {
      lookup: async () => [{ address: '198.18.31.188', family: 4 }],
    }),
    { code: 'private-host' },
  )

  const blockedAnswers = [
    [{ address: '127.0.0.1', family: 4 }],
    [{ address: '10.0.0.1', family: 4 }],
    [{ address: '169.254.169.254', family: 4 }],
    [{ address: '172.16.0.1', family: 4 }],
    [{ address: '192.168.1.1', family: 4 }],
    [{ address: '100.64.0.1', family: 4 }],
    [{ address: '::1', family: 6 }],
    [{ address: 'fc00::1', family: 6 }],
    [{ address: '::ffff:198.18.31.188', family: 6 }],
    [{ address: '198.18.31.188', family: 4 }, { address: '127.0.0.1', family: 4 }],
  ]
  for (const answers of blockedAnswers) {
    await assert.rejects(
      () => resolveCatalogHost(new URL('https://assets.omnimux.ai/a.webp'), new AbortController().signal, {
        lookup: async () => answers,
      }),
      { code: 'non-public-ip' },
    )
  }

  const visited = []
  await assert.rejects(
    () => fetchPublishedMedia(
      'https://assets.omnimux.ai/a.webp',
      { signal: new AbortController().signal },
      async (target, init) => {
        await resolveCatalogHost(new URL(target), init.signal, {
          lookup: async () => [{ address: '198.18.31.188', family: 4 }],
        })
        visited.push(target)
        return new Response(null, { status: 302, headers: { location: 'https://evil.example/b.webp' } })
      },
    ),
    { code: 'non-public-ip' },
  )
  assert.deepEqual(visited, ['https://assets.omnimux.ai/a.webp'])
})
