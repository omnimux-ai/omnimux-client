/**
 * Cloud asset catalog: read-only reader for the prebuilt static pagination
 * directory (`cloud-catalog/`), plus the one thing the static files cannot do
 * on their own — materializing a catalog row into the local library on
 * "save to local".
 *
 * The catalog itself is produced by `scripts/build-cloud-assets-catalog.mjs` and
 * committed, so this module never writes to it. See that script for the
 * manifest / page / row contract.
 *
 * The shipped catalog is portable: every locator it carries is a public
 * `https://assets.omnimux.ai` URL, so media resolves identically on any
 * machine. Local `file:` locators are a legacy shape that always resolves to
 * nothing — the product never depends on paths that exist only on the machine
 * that built the catalog.
 */
import { createHash } from 'node:crypto'
import { constants, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { open, readFile, realpath } from 'node:fs/promises'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { atomicWriteFileSync, rankCatalogItems } from '../lib/host-kit.js'
import { checkCatalogFilePath, createGatewayCatalog, fetchPublishedMedia, readPublishedBody } from './gateway-catalog.js'
import { createSeededRandom, shuffleArray } from './catalog-shuffle.js'
import { AssetsError } from './mappings.js'
import { NAME_MAX, clampUtf16Safe, isValidDynamicCategoryId, sanitizePromotedAssetName } from './library.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const DEFAULT_CATALOG_DIR = resolve(HERE, '..', 'cloud-catalog')

const FILE_LOCATOR = 'file:'
/** Cross-category scope: the client's 全部 tab searches the whole catalog. */
const ALL_CATEGORY = 'all'
/** The one category whose rows carry the eight professional dimensions. */
const CHARACTER_CATEGORY = 'character'
/** Saving a remote asset to the local library is bounded so one click cannot
 *  pull a multi-gigabyte clip; local copies are trusted and not size-checked. */
const MAX_REMOTE_SAVE_BYTES = 512 * 1024 * 1024
const MAX_BUNDLED_PAGE_BYTES = 1024 * 1024
const REMOTE_FETCH_TIMEOUT_MS = 120_000
/** A staging slice left behind by a crashed save is swept once it is this old.
 *  A running save cannot reach that age: both of its downloads are bounded by
 *  the fetch timeout, so the whole save finishes far sooner. */
const STAGING_STALE_MS = 30 * 60 * 1000
/** A staging slice is a name this module minted, never a path a caller steers. */
const STAGING_SCOPE_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/

const MIME_BY_EXT = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.m4v': 'video/x-m4v',
  '.ogv': 'video/ogg',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/opus',
  '.flac': 'audio/flac',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
}

/**
 * @param {string} file
 * @returns {Record<string, unknown> | null}
 */
function readJsonFile(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

/** @param {string} file @param {Buffer} data */
function writeFileAtomic(file, data) {
  atomicWriteFileSync(file, data, { mode: 0o600, dirMode: 0o700, fsync: false })
}

/** @param {string} value */
function mimeOf(value) {
  const dot = value.lastIndexOf('.')
  if (dot <= 0) return 'application/octet-stream'
  return MIME_BY_EXT[value.slice(dot).toLowerCase()] ?? 'application/octet-stream'
}

/** @param {string} value */
/**
 * @typedef {{ id: string, category: string, sub_category: string,
 *   sub_categories?: string[], name: string,
 *   media_type: string, media_url: string, cover_url: string, tags: string[] }} CatalogIndexRow
 */

/**
 * Every shelf a catalog row belongs to.
 *
 * A row's `sub_category` is its primary shelf; `sub_categories` carries the full
 * membership list and is only longer where a category has more than one axis
 * (角色: gender and scene). A catalog built before that field existed still
 * scopes correctly, because the primary shelf is the fallback.
 * @param {CatalogIndexRow} row
 * @returns {string[]}
 */
export function catalogShelves(row) {
  const shelves = Array.isArray(row?.sub_categories) ? row.sub_categories : []
  if (shelves.length > 0) return shelves
  return row?.sub_category ? [row.sub_category] : []
}

/**
 * @param {{
 *   catalogDir?: string,
 *   library?: ReturnType<typeof import('./library.js').createLibraryStore>,
 *   fetchImpl?: typeof fetch,
 *   env?: NodeJS.ProcessEnv,
 *   gateway?: string,
 *   cacheFile?: string,
 *   shareCacheDir?: string,
 *   trustedRoot?: string,
 *   warn?: (message: string, details: object) => void,
 * }} [deps]
 */
export function createCloudCatalog(deps = {}) {
  const catalogDir = deps.catalogDir ?? DEFAULT_CATALOG_DIR
  const library = deps.library
  const env = deps.env ?? process.env
  const getFetch = () => deps.fetchImpl ?? globalThis.fetch
  const gatewayConfigured = Boolean(deps.gateway && deps.cacheFile)
  const gateway = gatewayConfigured ? createGatewayCatalog({
    gateway: deps.gateway,
    cacheFile: deps.cacheFile,
    fetchImpl: deps.fetchImpl,
    trustedRoot: deps.trustedRoot,
    warn: deps.warn,
    getBundledManifest: async () => {
      try {
        return JSON.parse(await readFile(join(catalogDir, 'manifest.json'), 'utf8'))
      } catch {
        return null
      }
    },
  }) : null

  /** @type {Record<string, unknown> | null} */
  let manifest = null
  /** @type {Map<string, CatalogIndexRow> | null} */
  let index = null
  let manifestLoaded = false
  let indexLoaded = false
  /** Monotonic generation incremented on reload() so stale async warms drop cleanly. */
  let loadGen = 0
  /** @type {Promise<void> | null} */
  let indexWarming = null
  /** Monotonic part of a staging slice name: the clock alone can repeat. */
  let stagingSeq = 0

  /**
   * 仅加载轻量 `manifest.json`（~5.6 KB）。首次切到「公共」Tab 时只需要清单即可渲染
   * 分类导航与分片路由，绝不再同步阻塞读取 4.3 MB 的 `index.json`。
   * 读到有效清单后才上锁；目录尚未物化完时保持未加载，允许后续请求自愈。
   */
  function loadManifest() {
    if (manifestLoaded) return true
    const parsedManifest = readJsonFile(join(catalogDir, 'manifest.json'))
    if (!parsedManifest || typeof parsedManifest !== 'object' || Array.isArray(parsedManifest)) return false
    manifestLoaded = true
    manifest = parsedManifest
    return true
  }

  /** @param {unknown} parsedIndex */
  function hydrateIndex(parsedIndex) {
    if (!Array.isArray(parsedIndex)) return false
    const next = new Map()
    for (const row of parsedIndex) {
      if (row && typeof row.id === 'string') next.set(row.id, /** @type {CatalogIndexRow} */ (row))
    }
    index = next
    indexLoaded = true
    return true
  }

  /**
   * 仅在查询单条行（media 重定向 / 保存到本地 / 搜索 / 维度筛选）时加载 4.3 MB `index.json`。
   */
  function loadIndex() {
    if (indexLoaded) return true
    const parsedIndex = readJsonFile(join(catalogDir, 'index.json'))
    return hydrateIndex(parsedIndex)
  }

  /**
   * 后台非阻塞异步预热 `index.json`：不阻塞 Host 主线程上的首次 `manifest.json` 响应，
   * 又让随后到达的搜索、筛选或媒体解析直接命中内存 Map。
   */
  function warmIndexAsync() {
    if (indexLoaded) return Promise.resolve()
    if (indexWarming !== null) return indexWarming
    const gen = loadGen
    const target = join(catalogDir, 'index.json')
    const task = readFile(target, 'utf8')
      .then((text) => {
        if (gen !== loadGen || indexLoaded) return
        const parsed = JSON.parse(text)
        hydrateIndex(parsed)
      })
      .catch((error) => {
        // 预热失败保持 indexLoaded=false，后续同步调用按既有自愈路径重试；ENOENT 属未物化常态不刷日志。
        if (error && typeof error === 'object' && error.code !== 'ENOENT') {
          console.warn('[assets] async cloud index warm failed:', error.message || error)
        }
      })
      .finally(() => {
        if (indexWarming === task) indexWarming = null
      })
    indexWarming = task
    return task
  }

  /** Force a re-read; used by tests and after a catalog rebuild. */
  function reload() {
    loadGen += 1
    manifestLoaded = false
    indexLoaded = false
    indexWarming = null
    manifest = null
    index = null
    loadManifest()
    loadIndex()
  }

  function ready() {
    if (gateway?.current()) return true
    if (!loadManifest() || manifest === null) return false
    const hasIndex = loadIndex()
    return hasIndex && index !== null
  }

  function getManifest() {
    const managed = gateway?.current()
    if (managed) return managed.manifest
    if (!loadManifest() || manifest === null) {
      throw new AssetsError('catalog-unavailable', 'cloud assets catalog is not built; run the build:cloud-catalog script')
    }
    if (!indexLoaded && indexWarming === null) {
      setImmediate(() => { void warmIndexAsync() })
    }
    return /** @type {Record<string, unknown>} */ (manifest)
  }

  /** @param {string} id */
  function getRow(id) {
    const managed = gateway?.current()
    if (managed) return managed.index.get(managed.aliases.get(id) ?? id) ?? null
    if (!loadIndex() || index === null) return null
    return /** @type {Map<string, CatalogIndexRow>} */ (index).get(id) ?? null
  }

  /**
   * Resolve one locator into a redirect target, or `null` when the locator is
   * empty, a legacy `file:` locator, or not an http(s) URL. The shipped catalog
   * carries no `file:` locators; one that arrives from an older catalog simply
   * resolves to nothing rather than reading whatever sits at that path here.
   * @param {string} locator
   * @returns {{ kind: 'remote', url: string } | null}
   */
  function resolveMedia(locator) {
    const value = String(locator ?? '')
    if (value === '' || value.startsWith(FILE_LOCATOR)) return null
    if (/^https?:\/\//i.test(value)) return { kind: 'remote', url: value }
    return null
  }

  /**
   * Media for a catalog row by id. Only ids present in `index.json` resolve, so
   * an id is an opaque handle rather than a path the caller supplies.
   *
   * A `cover` request is image-or-nothing: the client renders it into an `<img>`,
   * so returning a multi-megabyte video because the row happens to have one
   * would be a silent waste. A row with no poster simply reports no cover and
   * the card falls back to its hover video preview or its type icon.
   * @param {string} id
   * @param {'media' | 'cover'} [which]
   */
  function resolveRowMedia(id, which = 'media', variant = '', revision = '') {
    const row = getRow(id)
    if (!row) return null
    assertRevision(row, revision)
    if (row.revision) {
      if (!row.usages.includes('preview')) return null
      if (which === 'cover') return resolveMedia(row.thumb_url)
      if (variant) return resolveMedia(row.variants.find((entry) => entry.key === variant)?.url)
    }
    const sourceKey = which === 'cover' ? 'source_cover_url' : 'source_media_url'

    const primary = which === 'cover' ? row.cover_url : row.media_url
    const sourceFallback = row.meta?.[sourceKey]

    if (which === 'cover') {
      for (const candidate of [primary, sourceFallback]) {
        const resolved = resolveMedia(candidate)
        if (resolved !== null) return resolved
      }
      return null
    }

    return resolveMedia(primary) ?? resolveMedia(row.cover_url) ?? resolveMedia(sourceFallback)
  }

  /**
   * Search the whole catalog. The index is a flat array, so this is a scan — it
   * is only reachable from an explicit search box, never from page loading.
   *
   * `dims` carries the 角色 filter bar's selection, so a search narrows what the
   * chips already narrowed instead of widening it: after picking 女性, typing a
   * male name must not surface a male row. The tokens are matched exactly as
   * `filter` matches them, so the two routes can never disagree about what a
   * combination means.
   * @param {{ q?: string, category?: string, subCategory?: string,
   *   dims?: string | string[], limit?: number, offset?: number }} query
   */
  function search(query) {
    if (!ready()) {
      throw new AssetsError('catalog-unavailable', 'cloud assets catalog is not built; run the build:cloud-catalog script')
    }
    const needle = String(query.q ?? '').trim().toLowerCase()
    const category = String(query.category ?? '')
    const subCategory = String(query.subCategory ?? '')
    const mediaType = String(query.mediaType ?? '').trim().toLowerCase()
    const usages = String(query.usage ?? '').split(',').filter(Boolean)
    const includeFacets = query.includeFacets === true
    const autoFacetsOnEmpty = query.autoFacetsOnEmpty === true
    const wants = asTokenList(query.dims)
    const limit = Math.min(200, Math.max(1, Number(query.limit) || 24))
    const offset = Math.max(0, Number(query.offset) || 0)

    const allRows = [...(gateway?.current()?.index ?? index).values()]
    const scopedByMedia = allRows.filter((row) => {
      if (usages.length && (row.revision ? !usages.some((usage) => row.usages.includes(usage)) : gatewayConfigured)) return false
      if (mediaType !== '') {
        if (row.media_type !== mediaType) return false
        if ((mediaType === 'video' || mediaType === 'image') && resolveResource(row.media_url, row.meta?.source_media_url) === null) {
          return false
        }
      }
      if (!matchesDimensionTokens(row, wants)) return false
      return true
    })

    const categoryScoped = scopedByMedia.filter((row) => {
      // 全部 is a scope, not a category: it matches every row, so the search box
      // keeps working while the tab sits on the whole-catalog view.
      if (category !== '' && category !== ALL_CATEGORY && row.category !== category) return false
      if (subCategory !== '' && !catalogShelves(row).includes(subCategory)) return false
      return true
    })

    const rows = needle === ''
      ? categoryScoped
      : rankCatalogItems(categoryScoped, query.q, {
          getFields: (row) => [
            { text: row.name, weight: 6 },
            // 音色按其稳定标识可搜：display name 之外，voice_type（代号/别名键）是
            // 画布与资产库共用的同一身份。
            { text: String(row.meta?.voice_type ?? ''), weight: 5 },
            { text: (row.tags ?? []).join(' '), weight: 4 },
            { text: [row.category, row.sub_category, ...(row.sub_categories ?? [])].filter(Boolean).join(' '), weight: 3 },
            { text: row.description, weight: 2 },
          ],
          extraScore: (row) => (matchesRegionKeyword(row.meta?.dims?.region, needle) ? 5 : 0),
        }).map((entry) => entry.item)

    let facets
    if (includeFacets || (autoFacetsOnEmpty && rows.length === 0)) {
      const catCounts = new Map()
      for (const row of scopedByMedia) {
        if (!row.category) continue
        catCounts.set(row.category, (catCounts.get(row.category) || 0) + 1)
      }
      const categoryManifest = gateway?.current()?.manifest ?? manifest
      const manifestOrder = Array.isArray(categoryManifest?.categories)
        ? categoryManifest.categories.map((c) => c?.id).filter((id) => typeof id === 'string')
        : []
      const categories = []
      const seenCats = new Set()
      for (const id of manifestOrder) {
        const count = catCounts.get(id) || 0
        if (count > 0) {
          categories.push({ id, count })
          seenCats.add(id)
        }
      }
      for (const id of [...catCounts.keys()].sort((a, b) => a.localeCompare(b))) {
        if (!seenCats.has(id)) categories.push({ id, count: catCounts.get(id) })
      }

      const subCounts = new Map()
      if (category !== '' && category !== ALL_CATEGORY) {
        for (const row of scopedByMedia) {
          if (row.category !== category) continue
          for (const shelf of catalogShelves(row)) {
            if (!shelf) continue
            subCounts.set(shelf, (subCounts.get(shelf) || 0) + 1)
          }
        }
      }
      const subCategories = [...subCounts.entries()]
        .map(([id, count]) => ({ id, count }))
        .sort((a, b) => (b.count - a.count) || a.id.localeCompare(b.id))

      facets = { categories, subCategories }
    }

    return {
      total: rows.length,
      offset,
      limit,
      items: rows.slice(offset, offset + limit),
      ...(facets ? { facets } : {}),
      ...(gatewayConfigured ? { version: String(gateway?.current()?.manifest.version ?? manifest?.version ?? '') } : {}),
    }
  }

  /**
   * Read-only locator resolution for cross-plugin staging without importing catalog internals
   * or writing into the user's local asset library.
   * @param {string} id
   * @param {'media' | 'cover'} [which]
   */
  function resolveCloudMedia(id, which = 'media', variant = '', revision = '', usage = 'share') {
    if (!ready() && !(gateway && revision)) {
      throw new AssetsError('catalog-unavailable', 'cloud assets catalog is not built; run the build:cloud-catalog script')
    }
    const safeId = String(id ?? '').trim()
    const row = getRow(safeId)
    const historical = Boolean(revision && gateway && revision !== row?.revision)
    if (!row && !historical) throw new AssetsError('catalog-not-found', 'cloud asset not found')
    if (row?.meta?.preview?.purpose === 'official-voice-preview') {
      throw new AssetsError('voice-preview-only', 'official voice previews are listen-only and cannot be saved')
    }
    if (row?.revision || historical) {
      // Resolve old composer pins against the Gateway's retained releases.
      // A current row (or a bundled fallback) never substitutes its bytes.
      const candidate = historical
        ? { id: safeId, name: row?.name ?? safeId, revision: '', usages: [] }
        : row
      return gateway.resolve(candidate, usage, variant || (historical ? '' : row.default_variant), revision || row.revision).then((url) => {
        if (which === 'cover') url = historical ? '' : row.cover_url
        if (!url) throw new AssetsError('cloud-media-unavailable', 'cloud asset media is not available')
        return mediaResult(url, candidate)
      })
    }
    if (gatewayConfigured) throw new AssetsError('catalog-purpose-denied', 'asset requires an authorized catalog revision')
    assertRevision(row, revision)
    let resolved
    if (which === 'cover') {
      resolved = resolveRowMedia(row.id, 'cover')
    } else {
      const primaryMedia = resolveMedia(row.media_url) ?? resolveMedia(row.meta?.source_media_url)
      resolved = primaryMedia ?? (row.media_type === 'video' || row.media_type === 'image' ? null : resolveRowMedia(row.id, 'media'))
    }
    if (!resolved) throw new AssetsError('cloud-media-unavailable', 'cloud asset media is not available')
    return mediaResult(resolved.url, row)
  }

  function readStylePrompt(id, revision, variant) {
    if (gateway) return gateway.readStylePrompt(id, revision, variant)
    if (gatewayConfigured || revision) throw new AssetsError('catalog-unavailable', 'public style authorization could not be verified')
    const row = getRow(id)
    if (row?.category !== 'style') throw new AssetsError('catalog-not-found', 'cloud style not found')
    return row.meta?.prompt_text || row.description || row.name
  }

  function assertRevision(row, revision) {
    if (revision && revision !== row.revision) {
      throw new AssetsError('catalog-version-conflict', 'asset has changed; select it again')
    }
  }

  function mediaResult(url, row) {
    const rendition = row.variants?.find((v) => v.url === url)
    return {
      id: row.id,
      name: row.name,
      category: row.category,
      mediaType: row.media_type,
      url,
      coverUrl: row.cover_url || row.meta?.source_cover_url || '',
      ext: rendition?.format && /^[a-z0-9]{2,6}$/.test(rendition.format)
        ? '.' + rendition.format : extensionFor(url, ''),
    }
  }

  /**
   * The catalog rows that satisfy a dimension query, paged.
   *
   * 角色 is catalogued on eight professional dimensions, and their combination
   * space is far larger than the catalog should carry as files, so the filtered
   * view is answered here from `index.json` instead of from a page shard. Both
   * sides of the comparison are tokenized the same way, so a token the caller
   * makes up simply matches nothing rather than being trusted.
   *
   * @param {{ dims?: string | string[], limit?: number, offset?: number }} query
   */
  function filter(query) {
    if (!ready()) {
      throw new AssetsError('catalog-unavailable', 'cloud assets catalog is not built; run the build:cloud-catalog script')
    }
    const wants = asTokenList(query.dims)
    if (wants.length === 0) {
      throw new AssetsError('catalog-filter-invalid', 'a dimension filter needs at least one token')
    }
    const limit = Math.min(200, Math.max(1, Number(query.limit) || 24))
    const offset = Math.max(0, Number(query.offset) || 0)
    const catalog = gateway?.current()
    const rows = [...(catalog?.index ?? index).values()]
      .filter((row) => row.category === CHARACTER_CATEGORY)
      // Every selected dimension must match: the eight chips narrow one query,
      // so a row has to satisfy all of them, not any one of them.
      .filter((row) => matchesDimensionTokens(row, wants))
    const total = rows.length
    return {
      total,
      offset,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      items: browseRows(rows, catalog?.manifest.version ?? manifest?.version, query.shuffleSeed).slice(offset, offset + limit),
    }
  }

  /**
   * Helper to resolve either a primary locator or a remote fallback locator.
   * @param {string | undefined} primaryLocator
   * @param {string | undefined} fallbackLocator
   */
  function resolveResource(primaryLocator, fallbackLocator) {
    if (primaryLocator) {
      const resolved = resolveMedia(primaryLocator)
      if (resolved !== null) return resolved
    }
    if (fallbackLocator) {
      const resolved = resolveMedia(fallbackLocator)
      if (resolved !== null) return resolved
    }
    return null
  }

  /**
   * Copy (or download) one catalog row's media into the local asset library.
   *
   * Downloads both cover (image) and media (audio/video/other) files into the
   * local managed library vault, falling back to cloud remote URLs when local
   * file locators are unavailable.
   *
   * Two saves may overlap — the client admits one save per asset id, so clicking
   * a second card while the first is still running starts a second request. Each
   * save therefore downloads into a staging slice of its own and clears only
   * that slice: a save finishing must never delete what another save staged.
   *
   * @param {string} id
   * @param {{ type?: string, name?: string, variant?: string, revision?: string, signal?: AbortSignal, onProgress?: (progress: { loaded: number, total: number }) => void }} [options]
   */
  async function saveToLocal(id, options = {}) {
    if (!library) throw new AssetsError('catalog-unavailable', 'local library is not available')
    const signal = options.signal
    const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null
    if (signal?.aborted) throw abortErrorOf(signal)
    const row = getRow(id)
    if (!row) throw new AssetsError('catalog-not-found', 'cloud asset not found')

    assertRevision(row, options.revision)

    // 官方音色试听是 preview-only 用途：在任何网络请求、暂存目录、入库写入
    // 之前整行拒绝，不是只在 UI 藏按钮。已验证链接只允许播放，不允许落盘。
    if (row.meta?.preview?.purpose === 'official-voice-preview') {
      throw new AssetsError('voice-preview-only', 'official voice previews are listen-only and cannot be saved')
    }

    const variant = options.variant || row.default_variant
    if ((gatewayConfigured && !row.revision) || (row.revision && !row.usages.includes('save'))) {
      throw new AssetsError('catalog-purpose-denied', 'asset is unavailable for this purpose')
    }
    const explicitName = String(options.name ?? '').trim()
    // 若已存过该云端行且未指定重命名，直接复用返回现有资产
    if (!explicitName && typeof library.list === 'function') {
      const existing = library.list().find((item) => {
        if (typeof item.source !== 'string' || !item.source.startsWith('cloud:')) return false
        const [oldId, savedRevision, savedVariant] = item.source.slice(6).split(':')
        if (getRow(oldId)?.id !== row.id) return false
        if (savedRevision) return savedRevision === row.revision && savedVariant === (variant || '')
        return !options.revision && (!options.variant || options.variant === row.default_variant)
      })
      if (existing) return existing
    }

    const baseName = explicitName || sanitizePromotedAssetName(row.name, row.id)
    let targetName = baseName
    let nameSuffix = 2
    while (typeof library.get === 'function' && library.get(targetName)) {
      const suffix = ` (${nameSuffix})`
      const stem = clampUtf16Safe(baseName, Math.max(1, NAME_MAX - suffix.length)).trim()
      targetName = `${stem || baseName}${suffix}`
      nameSuffix += 1
    }

    /** @type {{ real_path: string, original_name: string }[]} */
    const files = []
    const seenPaths = new Set()
    /** The first remote download that failed, held back so a partial save can still land. */
    let remoteFailure = null
    /** A failed main-media slot: the row's content file never landed. */
    let mediaStagingFailed = null

    const mediaPrimary = row.revision ? await gateway.resolve(row, 'save', variant) : row.media_url
    const mediaFallback = row.revision ? '' : row.meta?.source_media_url
    const selectedImage = row.revision && row.media_type === 'image' && options.variant
    const coverPrimary = selectedImage ? mediaPrimary : row.cover_url
    const coverFallback = selectedImage ? '' : row.meta?.source_cover_url
    const digest = row.variants?.find((entry) => entry.key === variant)?.sha256
    /** Whether the row declared anything to fetch at all. A descriptor-only row
     *  declares nothing, which is why an empty file list stays legal for it. */
    const declaredLocators = Boolean(coverPrimary || coverFallback || mediaPrimary || mediaFallback)

    // 本次保存独占一片暂存区：并发保存的清理只删自己那一片，绝不整目录抹除。
    const stagingScope = newStagingScope()
    try {
      // 1. 优先解析并下载封面图片 (cover)
      if (coverPrimary || coverFallback) {
        const resolvedCover = resolveResource(coverPrimary, coverFallback)
        if (resolvedCover !== null) {
          try {
            const stagedCover = await stageRemote(resolvedCover.url, stagingScope,
              row.revision ? 'image' : '', resolvedCover.url === mediaPrimary ? digest : undefined,
              { signal, onProgress })
            if (stagedCover && !seenPaths.has(stagedCover)) {
              const ext = row.revision ? extname(stagedCover) : extensionFor(resolvedCover.url, '')
              files.push({ real_path: stagedCover, original_name: `${targetName}-cover${ext}` })
              seenPaths.add(stagedCover)
            }
          } catch (error) {
            if (isAbortError(error, signal)) throw abortErrorOf(signal, error)
            // 封面失败只记不抛：主媒体仍有机会落地，file-too-large 保持立即失败。
            if (error instanceof AssetsError && error.code === 'file-too-large') throw error
            remoteFailure = error
          }
        }
      }

      // 2. 解析并下载主媒体文件 (audio/video/other)
      if (mediaPrimary || mediaFallback) {
        const isSameAsCover = (mediaPrimary && mediaPrimary === coverPrimary) || (mediaFallback && mediaFallback === coverFallback)
        if (!isSameAsCover) {
          const resolvedMedia = resolveResource(mediaPrimary, mediaFallback)
          if (resolvedMedia === null) {
            // 声明了主媒体却连定位符都解析不出内容 —— 主媒体槽同样是空的。
            mediaStagingFailed = new AssetsError('cloud-media-unavailable', 'cloud asset media is not available')
          } else {
            try {
              const stagedMedia = await stageRemote(resolvedMedia.url, stagingScope, row.revision ? row.media_type : '', digest,
                { signal, onProgress })
              if (stagedMedia && !seenPaths.has(stagedMedia)) {
                const ext = row.revision ? extname(stagedMedia) : extensionFor(resolvedMedia.url, '')
                files.push({ real_path: stagedMedia, original_name: `${targetName}${ext}` })
                seenPaths.add(stagedMedia)
              }
            } catch (error) {
              if (isAbortError(error, signal)) throw abortErrorOf(signal, error)
              // 主媒体失败只记不抛：封面可能已经落地，是否成行交给下面那道闸判断。
              if (error instanceof AssetsError && error.code === 'file-too-large') throw error
              remoteFailure = error
              mediaStagingFailed = error
            }
          }
        }
      }

      // 主媒体槽失败即抛 —— 封面落地也不能把「没存下内容文件」报成成功；
      // 声明了定位符却一个文件都没落地同样是失败，必须可见，不得落一条空资产。
      if (mediaStagingFailed || (files.length === 0 && (remoteFailure || declaredLocators))) {
        throw mediaStagingFailed ?? remoteFailure ?? new AssetsError('cloud-media-unavailable', 'cloud asset media is not available')
      }

      // 复制阶段不得静默少文件：声明过的路径必须先全部还在盘上。
      const missing = missingDeclaredFiles(files)
      if (missing.length > 0) {
        console.error(`[assets] cloud save ${row.id}: declared file is gone before the copy: ${missing.join(', ')}`)
        throw new AssetsError('internal', `declared file is gone before the copy: ${missing.join(', ')}`)
      }

      const explicitType = String(options.type ?? '').trim()
      const asset = await library.add({
        name: targetName,
        type: explicitType || typeForCategory(row.category),
        description: descriptionFor(row),
        tags: row.tags ?? [],
        files,
        source: row.revision ? `cloud:${row.id}:${row.revision}:${variant || ''}` : `cloud:${row.id}`,
      }, { allowDynamicType: !explicitType })

      // library.add 对已消失的路径静默 continue；落地数少于声明数就是「已声明却未落地」。
      // 半截资产不得冒充成功：撤掉它，把失败交给调用方。
      if (Array.isArray(asset?.files) && asset.files.length < files.length) {
        const detail = `${asset.files.length}/${files.length} declared files landed`
        console.error(`[assets] cloud save ${row.id}: copy stage dropped a declared file (${detail})`)
        rollbackAddedAsset(asset)
        throw new AssetsError('internal', `copy stage dropped a declared file (${detail})`)
      }
      return asset
    } finally {
      clearStaging(stagingScope)
    }
  }

  /** Root of the staging area; one slice per save lives under it. */
  function stagingRoot() {
    return join(deps.cacheFile ? dirname(deps.cacheFile) : catalogDir, '.staging')
  }

  /** Root of the managed share cache; independent from the saved local library. */
  function shareCacheRoot() {
    if (deps.shareCacheDir) return resolve(deps.shareCacheDir)
    if (deps.cacheFile) return join(dirname(deps.cacheFile), '.share-cache')
    if (library?.paths?.dir) return join(library.paths.dir, '.share-cache')
    return join(catalogDir, '.share-cache')
  }

  function assertNotSymlinkSegment(targetPath) {
    let stat
    try {
      stat = lstatSync(targetPath)
    } catch (error) {
      if (error?.code === 'ENOENT') return null
      throw error
    }
    if (stat.isSymbolicLink()) {
      throw new AssetsError('path-denied', 'share cache path must not be a symlink')
    }
    return stat
  }

  function ensureShareCacheDir(root) {
    const existing = assertNotSymlinkSegment(root)
    if (existing && !existing.isDirectory()) {
      throw new AssetsError('path-denied', 'share cache root is not a directory')
    }
    if (!existing) mkdirSync(root, { recursive: true, mode: 0o700 })
  }

  async function readShareCacheEntry(key) {
    const safeKey = String(key ?? '').trim()
    if (!/^[0-9a-f]{32}$/.test(safeKey)) {
      throw new AssetsError('catalog-not-found', 'invalid share cache key')
    }
    const root = shareCacheRoot()
    const rootStat = assertNotSymlinkSegment(root)
    if (!rootStat || !rootStat.isDirectory()) {
      throw new AssetsError('catalog-not-found', 'share cache file not found')
    }
    const entryDir = join(root, safeKey)
    const entryStat = assertNotSymlinkSegment(entryDir)
    if (!entryStat || !entryStat.isDirectory()) {
      throw new AssetsError('catalog-not-found', 'share cache file not found')
    }
    const metaPath = join(entryDir, 'meta.json')
    const metaStat = assertNotSymlinkSegment(metaPath)
    if (!metaStat || !metaStat.isFile()) {
      throw new AssetsError('catalog-not-found', 'share cache file not found')
    }
    const meta = readJsonFile(metaPath)
    const ext = typeof meta?.ext === 'string' ? meta.ext.toLowerCase() : ''
    if (!/^\.[a-z0-9]{2,5}$/.test(ext)) {
      throw new AssetsError('catalog-not-found', 'share cache metadata is invalid')
    }
    const filePath = join(entryDir, `media${ext}`)
    const fileStat = assertNotSymlinkSegment(filePath)
    if (!fileStat || !fileStat.isFile()) {
      throw new AssetsError('catalog-not-found', 'share cache file not found')
    }
    const rootReal = await realpath(root)
    const fileReal = await realpath(filePath)
    if (!fileReal.startsWith(rootReal + (rootReal.endsWith('/') ? '' : '/'))) {
      throw new AssetsError('path-denied', 'share cache path escapes cache root')
    }
    return {
      key: safeKey,
      absolutePath: fileReal,
      mime: typeof meta.mime === 'string' && meta.mime ? meta.mime : mimeOf(filePath),
      size: fileStat.size,
      sha256: typeof meta.sha256 === 'string' ? meta.sha256 : '',
      ext,
      original_name: typeof meta.original_name === 'string' ? meta.original_name : `media${ext}`,
      name: typeof meta.name === 'string' ? meta.name : '',
      category: typeof meta.category === 'string' ? meta.category : '',
      mediaType: typeof meta.mediaType === 'string' ? meta.mediaType : '',
    }
  }

  /**
   * Materialize a share-authorized cloud catalog row into the managed share-cache
   * directory so Add-to-Chat hands off a persistent local file + URL instead of
   * an expiring signed remote link. Works even when the row grants `share` without
   * `save`, while still rejecting `official-voice-preview` rows.
   * @param {string} id
   * @param {{ variant?: string, revision?: string, signal?: AbortSignal }} [options]
   */
  async function materializeShareMedia(id, options = {}) {
    const signal = options.signal
    if (signal?.aborted) throw abortErrorOf(signal)
    const safeId = String(id ?? '').trim()
    const row = getRow(safeId)
    const revision = String(options.revision ?? '')
    const variant = String(options.variant ?? '')
    if (row?.meta?.preview?.purpose === 'official-voice-preview') {
      throw new AssetsError('voice-preview-only', 'official voice previews are listen-only and cannot be shared')
    }
    if (gatewayConfigured && !revision) {
      throw new AssetsError('catalog-purpose-denied', 'a catalog revision is required')
    }
    const resolved = await resolveCloudMedia(safeId, 'media', variant, revision, 'share')
    if (!resolved?.url) throw new AssetsError('cloud-media-unavailable', 'cloud asset media is not available')

    const key = createHash('sha256')
      .update(`${safeId}\0${revision || row?.revision || ''}\0${variant || row?.default_variant || ''}\0${resolved.url}`)
      .digest('hex')
      .slice(0, 32)
    const root = shareCacheRoot()
    ensureShareCacheDir(root)
    const existing = await readShareCacheEntry(key).catch((error) => {
      if (error instanceof AssetsError && error.code === 'catalog-not-found') return null
      throw error
    })
    if (existing) {
      return {
        key: existing.key,
        url: `/omnimux/assets/cloud/share-local/file?key=${existing.key}`,
        real_path: existing.absolutePath,
        original_name: existing.original_name,
        mime: existing.mime,
        size: existing.size,
        sha256: existing.sha256,
        ext: existing.ext,
        name: existing.name || resolved.name,
        category: existing.category || resolved.category,
        mediaType: existing.mediaType || resolved.mediaType,
      }
    }

    const fetchFunc = getFetch()
    if (typeof fetchFunc !== 'function') {
      throw new AssetsError('remote-fetch-failed', 'remote asset download failed')
    }
    const controller = new AbortController()
    const onCallerAbort = () => controller.abort(signal.reason)
    if (signal) signal.addEventListener('abort', onCallerAbort, { once: true })
    const timer = setTimeout(() => controller.abort(), REMOTE_FETCH_TIMEOUT_MS)
    try {
      const response = deps.fetchImpl
        ? await fetchPublishedMedia(resolved.url, { signal: controller.signal }, deps.fetchImpl)
        : await fetchPublishedMedia(resolved.url, { signal: controller.signal })
      if (!response.ok) {
        await response.body?.cancel().catch(() => {})
        throw new AssetsError('remote-fetch-failed', `remote asset answered HTTP ${response.status}`)
      }
      const buffer = await readBodyWithLimit(response, MAX_REMOTE_SAVE_BYTES, { signal: controller.signal })
      const digest = row?.variants?.find((entry) => entry.key === (variant || row.default_variant))?.sha256
      const expected = row?.media_type || resolved.mediaType || 'other'
      const ext = checkPublishedMediaForShare(buffer, expected, digest)
      const mime = mimeOf(`media${ext}`)
      const sha256 = createHash('sha256').update(buffer).digest('hex')
      const entryDir = join(root, key)
      assertNotSymlinkSegment(entryDir)
      mkdirSync(entryDir, { recursive: true, mode: 0o700 })
      const filePath = join(entryDir, `media${ext}`)
      assertNotSymlinkSegment(filePath)
      const metaPath = join(entryDir, 'meta.json')
      assertNotSymlinkSegment(metaPath)
      const safeName = sanitizePromotedAssetName(resolved.name || row?.name || safeId, safeId)
      const originalName = `${safeName}${ext}`
      writeFileAtomic(filePath, buffer)
      writeFileAtomic(metaPath, Buffer.from(JSON.stringify({
        key,
        assetId: safeId,
        ext,
        mime,
        size: buffer.byteLength,
        sha256,
        original_name: originalName,
        name: resolved.name || safeName,
        category: resolved.category || row?.category || '',
        mediaType: resolved.mediaType || expected,
      }), 'utf8'))
      return {
        key,
        url: `/omnimux/assets/cloud/share-local/file?key=${key}`,
        real_path: filePath,
        original_name: originalName,
        mime,
        size: buffer.byteLength,
        sha256,
        ext,
        name: resolved.name || safeName,
        category: resolved.category || row?.category || '',
        mediaType: resolved.mediaType || expected,
      }
    } catch (error) {
      if (isAbortError(error, signal)) throw abortErrorOf(signal, error)
      if (error instanceof AssetsError) throw error
      throw new AssetsError('remote-fetch-failed', 'remote asset download failed')
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onCallerAbort)
    }
  }

  /**
   * A staging slice name for one save. Two saves running at the same time get
   * different slices, so the one that finishes first cannot delete the other's
   * downloads — which is what the client's per-asset-id concurrency produces.
   */
  function newStagingScope() {
    stagingSeq += 1
    return `${Date.now().toString(36)}-${stagingSeq.toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  }

  async function stageRemote(url, scope, mediaType, digest, options = {}) {
    const { signal, onProgress } = options
    const fetchFunc = getFetch()
    if (typeof fetchFunc !== 'function') {
      throw new AssetsError('remote-fetch-failed', 'remote asset download failed')
    }
    if (signal?.aborted) throw abortErrorOf(signal)
    const staging = join(stagingRoot(), scope)
    if (mediaType) await checkCatalogFilePath(join(staging, 'asset'), deps.trustedRoot || dirname(deps.cacheFile))
    mkdirSync(staging, { recursive: true, mode: 0o700 })
    const controller = new AbortController()
    const onCallerAbort = () => controller.abort(signal.reason)
    if (signal) signal.addEventListener('abort', onCallerAbort, { once: true })
    const timer = setTimeout(() => controller.abort(), REMOTE_FETCH_TIMEOUT_MS)
    let target = ''
    try {
      const response = mediaType
        ? await fetchPublishedMedia(url, { signal: controller.signal }, deps.fetchImpl)
        : await fetchFunc(url, { signal: controller.signal })
      if (!response.ok) {
        await response.body?.cancel?.().catch(() => {})
        throw new AssetsError('remote-fetch-failed', `remote asset answered HTTP ${response.status}`)
      }
      const declared = Number(response.headers?.get?.('content-length') ?? 0)
      if (Number.isFinite(declared) && declared > MAX_REMOTE_SAVE_BYTES) {
        await response.body?.cancel?.().catch(() => {})
        throw new AssetsError('file-too-large', `remote asset exceeds ${MAX_REMOTE_SAVE_BYTES} bytes`)
      }
      const buffer = mediaType
        ? await readPublishedBody(response, MAX_REMOTE_SAVE_BYTES, { signal: controller.signal, onProgress })
        : await readBodyWithLimit(response, MAX_REMOTE_SAVE_BYTES, { signal: controller.signal, onProgress })
      if (buffer.byteLength > MAX_REMOTE_SAVE_BYTES) {
        throw new AssetsError('file-too-large', `remote asset exceeds ${MAX_REMOTE_SAVE_BYTES} bytes`)
      }
      const ext = mediaType
        ? checkPublishedMedia(buffer, mediaType, digest)
        : extensionFor(url, response.headers?.get?.('content-type') ?? '')
      target = join(staging, `${Date.now()}-${Math.random().toString(36).slice(2, 8)}${ext}`)
      writeFileAtomic(target, buffer)
      return target
    } catch (error) {
      if (target) {
        try { rmSync(target, { force: true }) } catch { /* ignore cleanup error */ }
      }
      if (isAbortError(error, signal)) throw abortErrorOf(signal, error)
      if (error instanceof AssetsError) throw error
      // 网络故障、超时与 abort 都是取用失败：可见地失败，不返回半截结果。
      throw new AssetsError('remote-fetch-failed', 'remote asset download failed')
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onCallerAbort)
    }
  }

  /**
   * Undo an asset that landed short of what the save declared, so a half asset
   * never survives as if the save had succeeded.
   * @param {{ id?: string }} asset
   */
  function rollbackAddedAsset(asset) {
    if (typeof library?.remove !== 'function' || typeof asset?.id !== 'string') return
    try {
      library.remove(asset.id)
    } catch {
      // The failure is already on its way out; a failed undo must not hide it.
    }
  }

  /**
   * Drop staged downloads after they have been copied into the library.
   *
   * With a `scope` only that save's own slice is removed — which is what keeps
   * two overlapping saves from deleting each other's staged files. Without one
   * (the call shape the route and the Host tool keep) only slices that cannot
   * belong to a running save are swept: empty ones, and ones older than
   * {@link STAGING_STALE_MS}. A slice a save is still writing to is never
   * touched, and the whole directory is never removed in one go.
   * @param {string} [scope]
   */
  function clearStaging(scope) {
    const root = stagingRoot()
    if (!existsSync(root) || !lstatSync(root).isDirectory()) return
    const wanted = typeof scope === 'string' ? scope.trim() : ''
    if (wanted !== '') {
      // A scope is a name this module minted; anything else is not a path to follow.
      if (STAGING_SCOPE_PATTERN.test(wanted)) removeDir(join(root, wanted))
    } else {
      sweepStaleSlices(root)
    }
    removeDirIfEmpty(root)
  }

  function browseRows(rows, version, seed) {
    return seed ? shuffleArray(rows, createSeededRandom(`${version}:${seed}`)) : rows
  }

  async function readBundledShard(scope, shard, pageSize, total, totalPages) {
    const file = join(catalogDir, scope, `page-${String(shard).padStart(4, '0')}.json`)
    try {
      await checkCatalogFilePath(file, catalogDir)
      const canonicalRoot = await realpath(catalogDir)
      if (await realpath(file) !== join(canonicalRoot, scope, basename(file))) {
        throw new AssetsError('catalog-unavailable', 'invalid bundled catalog shard')
      }
      const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
      try {
        const stat = await handle.stat()
        if (!stat.isFile() || stat.size > MAX_BUNDLED_PAGE_BYTES) {
          throw new AssetsError('catalog-unavailable', 'invalid bundled catalog shard')
        }
        const buffer = Buffer.allocUnsafe(stat.size)
        for (let offset = 0; offset < buffer.length;) {
          const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset)
          if (bytesRead === 0) throw new AssetsError('catalog-unavailable', 'invalid bundled catalog shard')
          offset += bytesRead
        }
        const parsed = JSON.parse(buffer.toString('utf8'))
        const expectedLength = Math.min(pageSize, total - shard * pageSize)
        if (parsed?.scope !== scope || parsed.page !== shard || parsed.pageSize !== pageSize ||
          parsed.total !== total || parsed.totalPages !== totalPages ||
          !Array.isArray(parsed.items) || parsed.items.length !== expectedLength) {
          throw new AssetsError('catalog-unavailable', 'invalid bundled catalog shard')
        }
        return parsed.items
      } finally {
        await handle.close()
      }
    } catch (error) {
      if (error instanceof AssetsError) throw error
      if (error?.code === 'ENOENT') throw new AssetsError('catalog-not-found', 'catalog page not found')
      throw new AssetsError('catalog-unavailable', 'invalid bundled catalog shard')
    }
  }

  async function bundledPage(scope, page, seed) {
    if (!loadManifest() || !manifest) throw new AssetsError('catalog-unavailable', 'bundled asset catalog is unavailable')
    const [category, subCategory] = scope.split('/')
    const section = manifest.categories?.find((item) => item.id === category)
    const total = scope === ALL_CATEGORY ? manifest.totalAssets
      : subCategory ? section?.sub_categories?.find((item) => item.id === subCategory)?.total
      : section?.total
    const { pageSize, version } = manifest
    if (!Number.isSafeInteger(total) || total < 0 || !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 200 ||
      total > 1_000_000 * pageSize) {
      throw new AssetsError('catalog-not-found', 'catalog page not found')
    }
    const totalPages = Math.max(1, Math.ceil(total / pageSize))
    if (page >= totalPages) throw new AssetsError('catalog-not-found', 'catalog page not found')
    const out = { version, scope, page, pageSize, total, totalPages, items: [] }
    if (total === 0) return out

    // Keep the short shard last while permuting complete shards and their rows.
    // A cyclic offset then lets the short shard appear anywhere. Each resulting
    // page spans at most two complete shards and, at wraparound, one short shard.
    const key = `${version}:${scope}:${seed}`
    const rng = createSeededRandom(key)
    const shards = shuffleArray(Array.from({ length: Math.floor(total / pageSize) }, (_, idx) => idx), rng)
    let cursor = (page * pageSize + Math.floor(rng() * total)) % total
    let remaining = Math.min(pageSize, total - page * pageSize)
    const parts = []
    while (remaining > 0) {
      const logicalShard = Math.floor(cursor / pageSize)
      const originalShard = shards[logicalShard] ?? logicalShard
      const start = cursor % pageSize
      const count = Math.min(remaining, pageSize - start, total - cursor)
      parts.push({ shard: originalShard, start, count })
      remaining -= count
      cursor = (cursor + count) % total
    }
    const reads = new Map()
    out.items = (await Promise.all(parts.map(async ({ shard, start, count }) => {
      if (!reads.has(shard)) {
        reads.set(shard, readBundledShard(scope, shard, pageSize, total, totalPages)
          .then((rows) => browseRows(rows, key, String(shard))))
      }
      return (await reads.get(shard)).slice(start, start + count)
    }))).flat()
    return out
  }

  function gatewayPage(scope, page, version, shuffleSeed) {
    const catalog = gateway?.current()
    if (!catalog) return null
    if (version && catalog.manifest.version !== version) {
      throw new AssetsError('catalog-version-conflict', 'asset catalog updated; load the first page again')
    }
    const rows = catalog.scopes.get(scope)
    if (!rows) throw new AssetsError('catalog-not-found', 'catalog page not found')
    const { version: activeVersion, pageSize } = catalog.manifest
    const totalPages = Math.ceil(rows.length / pageSize)
    if (page >= Math.max(1, totalPages)) throw new AssetsError('catalog-not-found', 'catalog page not found')
    return { version: activeVersion, scope, page, pageSize, total: rows.length, totalPages,
      items: browseRows(rows, activeVersion, shuffleSeed).slice(page * pageSize, (page + 1) * pageSize) }
  }

  return {
    ready,
    reload,
    getManifest,
    getRow,
    warmIndexAsync,
    search,
    filter,
    resolveMedia,
    resolveRowMedia,
    resolveCloudMedia,
    materializeShareMedia,
    readShareCacheEntry,
    readStylePrompt,
    saveToLocal,
    clearStaging,
    catalogDir,
    gatewayPage,
    bundledPage,
    gatewayRows: () => gateway?.current()?.scopes.get('all') ?? null,
    gatewayEnabled: gatewayConfigured,
    refreshGateway: () => gateway?.refresh(),
    startGateway: () => gateway?.start(),
    readyGatewayCache: () => gateway?.ready,
  }
}

function isAbortError(error, callerSignal) {
  return Boolean(callerSignal?.aborted || error?.name === 'AbortError' || error?.code === 'aborted')
}

function abortErrorOf(callerSignal, fallback) {
  if (fallback?.name === 'AbortError') return fallback
  const reason = callerSignal?.reason
  if (reason?.name === 'AbortError') return reason
  return Object.assign(new Error('download aborted'), { name: 'AbortError' })
}

async function readBodyWithLimit(response, maxBytes, options = {}) {
  const { signal, onProgress } = options
  const declared = Number(response.headers?.get?.('content-length') ?? 0)
  const total = Number.isFinite(declared) && declared > 0 ? declared : 0
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel?.().catch(() => {})
    throw new AssetsError('file-too-large', `remote asset exceeds ${maxBytes} bytes`)
  }
  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader()
    const chunks = []
    let bytes = 0
    try {
      for (;;) {
        if (signal?.aborted) throw abortErrorOf(signal)
        const { done, value } = await reader.read()
        if (done) break
        bytes += value.byteLength
        if (bytes > maxBytes) {
          await reader.cancel().catch(() => {})
          throw new AssetsError('file-too-large', `remote asset exceeds ${maxBytes} bytes`)
        }
        chunks.push(value)
        if (typeof onProgress === 'function') onProgress({ loaded: bytes, total })
      }
      return Buffer.concat(chunks, bytes)
    } catch (error) {
      if (isAbortError(error, signal)) await reader.cancel().catch(() => {})
      throw error
    } finally {
      reader.releaseLock()
    }
  }
  const buffer = Buffer.from(await response.arrayBuffer())
  if (buffer.byteLength > maxBytes) {
    throw new AssetsError('file-too-large', `remote asset exceeds ${maxBytes} bytes`)
  }
  if (typeof onProgress === 'function') onProgress({ loaded: buffer.byteLength, total: total || buffer.byteLength })
  return buffer
}

function checkPublishedMediaForShare(bytes, expected, digest) {
  try {
    return checkPublishedMedia(bytes, expected, digest)
  } catch (error) {
    if (error instanceof AssetsError && error.message.includes('not a supported media file')) {
      throw new AssetsError('unsupported-media-type', 'shared cloud asset is not a supported media type')
    }
    throw error
  }
}

// The legacy importer carries eight extensionless clips as "other". Accept a
// recognized media container there too, but never store a CDN error page.
function checkPublishedMedia(bytes, expected, digest) {
  if (digest && (!/^[0-9a-f]{64}$/.test(digest) || createHash('sha256').update(bytes).digest('hex') !== digest)) {
    throw new AssetsError('remote-fetch-failed', 'public asset failed its digest check')
  }
  const head = bytes.subarray(0, 16)
  const riff = head.subarray(0, 4).toString('ascii') === 'RIFF'
  const brand = head.subarray(8, 12).toString('ascii')
  let ext = ''
  if (expected === 'image' || expected === 'other') {
    if (head.subarray(0, 3).toString('hex') === 'ffd8ff') ext = '.jpg'
    else if (head.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') ext = '.png'
    else if (riff && brand === 'WEBP') ext = '.webp'
    else if (head.subarray(0, 6).toString('ascii') === 'GIF89a' || head.subarray(0, 6).toString('ascii') === 'GIF87a') ext = '.gif'
    else if (head.subarray(4, 8).toString('ascii') === 'ftyp' && (brand === 'avif' || brand === 'avis')) ext = '.avif'
  }
  if (!ext && (expected === 'video' || expected === 'other') && head.length >= 12) {
    if (['isom', 'iso2', 'mp41', 'mp42', 'avc1', 'qt  ', 'M4V ', 'dash'].includes(brand)
        && head.subarray(4, 8).toString('ascii') === 'ftyp') ext = brand === 'qt  ' ? '.mov' : '.mp4'
    else if (head.subarray(0, 4).toString('hex') === '1a45dfa3') ext = '.webm'
  }
  if (!ext && (expected === 'audio' || expected === 'other')) {
    if (riff && brand === 'WAVE') ext = '.wav'
    else if (head.subarray(0, 3).toString('ascii') === 'ID3' || (head[0] === 0xff && (head[1] & 0xe0) === 0xe0)) ext = '.mp3'
    else if (head.subarray(0, 4).toString('ascii') === 'OggS') ext = '.ogg'
    else if (head.subarray(0, 4).toString('ascii') === 'fLaC') ext = '.flac'
    else if (head.subarray(4, 8).toString('ascii') === 'ftyp' && brand === 'M4A ') ext = '.m4a'
  }
  if (!ext) throw new AssetsError('remote-fetch-failed', 'public asset is not a supported media file')
  return ext
}

/**
 * Localized keyword aliases for `meta.dims.region` so users can search 亚洲 /
 * 欧美 / 非洲 / 拉美 / 中东 directly in the cloud search box.
 * @type {Record<string, string[]>}
 */
const REGION_SEARCH_KEYWORDS = {
  Asia: ['asia', 'asian', '亚洲', '亚裔'],
  'Europe & America': ['europe & america', 'europe', 'america', 'western', '欧美', '欧洲', '北美'],
  Africa: ['africa', 'african', '非洲', '非裔'],
  'Latin America': ['latin america', 'latin', 'latino', '拉美', '拉丁'],
  'Middle East': ['middle east', 'arab', '中东', '阿拉伯'],
}

/** @param {unknown} region @param {string} needle */
function matchesRegionKeyword(region, needle) {
  if (typeof region !== 'string' || region === '' || needle === '') return false
  const keywords = REGION_SEARCH_KEYWORDS[region]
  if (!Array.isArray(keywords)) return false
  return keywords.some((word) => {
    if (/[^\x00-\x7f]/.test(word)) return needle === word || needle.includes(word)
    const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return needle === word || new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`).test(needle)
  })
}

/** @param {unknown} value */
function asTokenList(value) {
  if (Array.isArray(value)) {
    return value.flatMap((entry) => asTokenList(entry))
  }
  return String(value ?? '')
    .split(',')
    .map((token) => token.trim())
    .filter((token) => token !== '')
}

/**
 * Whether one row answers every wanted dimension token.
 *
 * An empty want list matches everything, which is what keeps an unfiltered
 * search reading the whole catalog. A row carrying no dimensions of its own —
 * every category but 角色 — answers no token at all, so a dimension query can
 * never reach outside 角色 through the search box.
 * @param {CatalogIndexRow} row
 * @param {string[]} wants
 */
function matchesDimensionTokens(row, wants) {
  if (wants.length === 0) return true
  const tokens = dimensionTokensOf(row)
  return wants.every((token) => tokens.includes(token))
}

/**
 * The filter tokens one catalog row answers to: every dimension value it carries,
 * slugged and prefixed. Mirrors `characterFilterKey` in the build script and in
 * the client, so all three agree on what `1general_lifestyle` means.
 * @param {CatalogIndexRow} row
 * @returns {string[]}
 */
function dimensionTokensOf(row) {
  const dims = row?.meta?.dims
  if (!dims || typeof dims !== 'object') return []
  return Object.values(dims).map(dimensionToken)
}

/** @param {unknown} value */
function dimensionToken(value) {
  const slug = String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return slug === '' ? '' : `1${slug.replace(/-/g, '_')}`
}

/** @param {string} category */
function typeForCategory(category) {
  // Preserve every valid cloud category id (built-in 12 or future gateway categories)
  // so saved cloud assets land in the matching local category instead of collapsing to custom.
  const id = String(category ?? '').trim()
  return isValidDynamicCategoryId(id) ? id : 'custom'
}

/** @param {CatalogIndexRow} row */
function descriptionFor(row) {
  const shelves = catalogShelves(row)
  const parts = [row.description]
  if (shelves.length > 0) parts.push(`云端分类：${shelves.join(' / ')}`)
  parts.push(`云端来源：${row.id}`)
  return parts.filter(Boolean).join('\n')
}

/** @param {string} url @param {string} contentType */
function extensionFor(url, contentType) {
  const fromUrl = url.split('?')[0].split('#')[0]
  const dot = fromUrl.lastIndexOf('.')
  if (dot > 0 && fromUrl.length - dot <= 6) return fromUrl.slice(dot).toLowerCase()
  const base = contentType.split(';')[0].trim().toLowerCase()
  for (const [ext, mime] of Object.entries(MIME_BY_EXT)) {
    if (mime.split(';')[0] === base) return ext
  }
  return '.bin'
}

/** Absolute path of the committed catalog directory for this install. */
export function defaultCatalogDir() {
  return DEFAULT_CATALOG_DIR
}

/**
 * Declared slots whose file is no longer on disk.
 *
 * `library.add` copies what it is handed and silently drops a path that has
 * gone away, which would turn a lost staging file into a smaller "successful"
 * save. A save must never claim a slot it did not fill.
 * @param {{ real_path: string }[]} files
 * @returns {string[]}
 */
function missingDeclaredFiles(files) {
  return files.map((file) => file.real_path).filter((path) => !existsSync(path))
}

/** @param {string} dir */
function removeDir(dir) {
  try {
    rmSync(dir, { recursive: true, force: true })
  } catch (err) {
    console.warn('[omnimux-assets/cloud-catalog] failed removing staging dir', {
      dir,
      error: err instanceof Error ? err.message : String(err),
    })
  }
}

/**
 * Remove the staging slices under `root` that cannot belong to a running save:
 * empty ones, and ones older than {@link STAGING_STALE_MS}. A slice a save is
 * still writing to is left alone, and the whole directory is never wiped.
 * @param {string} root
 */
function sweepStaleSlices(root) {
  let entries = []
  try {
    entries = readdirSync(root, { withFileTypes: true })
  } catch {
    return
  }
  const cutoff = Date.now() - STAGING_STALE_MS
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const dir = join(root, entry.name)
    if (isDirEmpty(dir) || mtimeOf(dir) < cutoff) removeDir(dir)
  }
}

/** @param {string} dir */
function removeDirIfEmpty(dir) {
  if (isDirEmpty(dir)) removeDir(dir)
}

/** @param {string} dir */
function isDirEmpty(dir) {
  try {
    return readdirSync(dir).length === 0
  } catch {
    return false
  }
}

/** @param {string} dir */
function mtimeOf(dir) {
  try {
    return statSync(dir).mtimeMs
  } catch {
    // Unreadable means unknown age, and unknown age is never old enough to sweep.
    return Number.POSITIVE_INFINITY
  }
}

/** Exported for the route layer and its tests. */
export { FILE_LOCATOR, MAX_REMOTE_SAVE_BYTES, mimeOf }
