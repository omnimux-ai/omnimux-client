/**
 * Link importer: one landing-page URL in, one canonical product draft out.
 *
 * Two tracks, one answer. The page is read twice over: the hub's Jina Reader
 * (`omnimux_page_fetch`) returns clean Markdown for the model, and the vertical's
 * own guarded GET keeps the structured extraction exact — `<title>`, meta,
 * OpenGraph, Twitter card, JSON-LD (`Product` / `Offer` / `BreadcrumbList`) and
 * the list items / body copy the page renders. Either read may fail on its own;
 * the draft is assembled from whatever came back.
 *
 * The model then reads that text through the Hub `headlessSkill` seam, using the
 * Hub's routed default model unless overridden: a digital / brand site runs the
 * bundled `products-brand-strategy` skill with strict JSON Schema validation into
 * six strategy modules, while a physical listing runs `products-physical-import`.
 * Without a hub, or when the model fails, the draft falls back to the local
 * extraction above and says so — the request is never turned into an error by a
 * missing model.
 *
 * The draft includes extracted fields and discovered images. Digital offerings
 * omit price, SKU and promotion, which the library reserves for physical products.
 *
 * Server-side only, and self-contained by contract: this vertical opens no
 * OmniMux HTTP client and reads no `OMNIMUX_*` credential — the hub holds the key
 * and does the call ([hub contract](../../../../docs/contracts/hub.md)).
 *
 * @typedef {import('./link-html-parser.js').ParsedPage} ParsedPage
 * @typedef {import('./product-field-builder.js').ImportedProduct} ImportedProduct
 */
export { isPrivateHost, normalizeHostname } from './public-host.js'
export {
  cleanText,
  cleanTitle,
  decodeEntities,
  extractEcommerceGalleryImages,
  extractJsonLdNodes,
  extractMarkdownImages,
  extractMetaTags,
  isNavigationText,
  isNoiseImageUrl,
  parseHtmlDocument,
} from './link-html-parser.js'
export {
  buildProductFields,
  extractCategories,
  extractPrice,
  isUsableImport,
  promotionFromText,
} from './product-field-builder.js'
export {
  DEFAULT_TIMEOUT_MS,
  LinkImportError,
  normalizeImportUrl,
} from './page-source-fetcher.js'

import { NAME_MAX, capText, dedupe } from './link-html-parser.js'
import { CATEGORIES_MAX, IMAGES_MAX, buildProductFields, isUsableImport } from './product-field-builder.js'
import {
  CLOUD_UNAVAILABLE_CODES,
  DEFAULT_TIMEOUT_MS,
  LINK_IMPORT_FAILURE_REASONS,
  LinkImportError,
  classifyFetchFailure,
  normalizeImportUrl,
  readPageSource,
  throwIfAborted,
} from './page-source-fetcher.js'
import { publicFetch } from './public-fetch.js'
import {
  fetchTikTokShopProductViaHub,
  isTikTokShopCdnHost,
  isTikTokShopProductUrl,
} from './tiktok-shop-import.js'
import {
  ANALYSIS_MODES,
  analyzeDigitalBasics,
  analyzeLandingPage,
  isDigitalLandingPage,
  normalizeHub,
} from './ai-analysis.js'
import { ensureSafeMediaDir, captureOwnedMediaTarget, removeOwnedMediaFile } from './media-fs.js'
import { mediaDirOf } from './paths.js'
import {
  downloadProductImages,
  persistDownloadedProductImages,
  persistProductImages,
} from './product-images.js'
import { persistSiteScreenshots } from './site-shots-store.js'
import {
  SCREENSHOT_BUDGET_MS,
  SCREENSHOT_REASON,
  SCREENSHOT_STATUS,
  reportOf,
} from './screenshot-contract.js'

/** Canonical import field order — the draft shape this module always returns. */
export const IMPORT_FIELD_KEYS = Object.freeze([
  'name',
  'selling_points',
  'features',
  'target_audience',
  'brand',
  'price',
  'sku',
  'promotion',
  'link',
  'categories',
  'images',
])

/**
 * The three keys that carry local media. `media` and `cover_media_id` are the
 * draft's gallery and its lead image for **both** kinds — for a physical listing
 * they hold the product images the page carried, for a digital one the two
 * first screens. `screenshots` is the digital-only capture report.
 */
export const IMPORT_SCREENSHOT_KEYS = Object.freeze(['media', 'cover_media_id', 'screenshots'])

/** The capture report exists only for a digital draft; the media pair is universal. */
export const IMPORT_SCREENSHOT_REPORT_KEYS = Object.freeze(['screenshots'])

/**
 * Keys `importProductFromUrl` adds on top of the canonical field set: the kind
 * the page turned out to be, the six-module strategy an all-model digital import
 * produced, how the draft was read, and the local media the draft leads with.
 */
export const IMPORT_DRAFT_EXTRA_KEYS = Object.freeze([
  'kind',
  'brand_strategy',
  'analysis',
  ...IMPORT_SCREENSHOT_KEYS,
])

/**
 * @param {unknown} value
 * @returns {string}
 */
function asText(value) {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}

/**
 * Model fields land on top of the local extraction: what the model named wins,
 * what it left empty keeps the value the document itself gave. A strategy turns
 * the draft into a digital one.
 *
 * @param {ImportedProduct} fields
 * @param {{ mode?: string, model?: string | null, reason?: string | null, kind?: string, brand_strategy?: object | null, fields?: object | null }} analysis
 * @param {{ url: string, kind: 'physical' | 'digital' }} input
 * @returns {ImportedProduct & { kind: string, brand_strategy: object | null, analysis: { mode: string, model: string | null, reason: string | null } }}
 */
export function mergeAnalysisDraft(fields, analysis, input) {
  const out = { ...fields }
  const draft = analysis?.fields && typeof analysis.fields === 'object'
    ? /** @type {Record<string, unknown>} */ (analysis.fields)
    : null

  if (draft) {
    for (const key of ['name', 'selling_points', 'features', 'target_audience', 'brand', 'price', 'sku', 'promotion']) {
      const value = asText(draft[key])
      if (value) out[key] = value
    }
    const categories = Array.isArray(draft.categories) ? draft.categories.map(asText).filter(Boolean) : []
    if (categories.length > 0) out.categories = dedupe(categories).slice(0, CATEGORIES_MAX)
  }

  out.name = capText(out.name, NAME_MAX)
  out.selling_points = capText(out.selling_points, 400)
  out.features = capText(out.features, 1000)
  out.target_audience = capText(out.target_audience, 200)
  out.brand = capText(out.brand, NAME_MAX)
  out.sku = capText(out.sku, 64)
  out.promotion = capText(out.promotion, 200)
  out.link = input.url

  return {
    ...out,
    kind: analysis?.kind === 'digital' ? 'digital' : input.kind,
    brand_strategy: analysis?.brand_strategy ?? null,
    analysis: {
      mode: analysis?.mode ?? ANALYSIS_MODES.HEURISTIC,
      model: analysis?.model ?? null,
      reason: analysis?.reason ?? null,
    },
  }
}

/**
 * Roll back media entries written during an aborted or rejected import,
 * verifying ownership so unowned or external files are never unlinked.
 *
 * @param {ReadonlyArray<{ real_path?: string }>} entries
 * @param {{ mediaDir?: string, libraryFile?: string, trustedRoot?: string } | null | undefined} paths
 */
async function rollbackPersistedMediaEntries(entries, paths) {
  if (!Array.isArray(entries) || entries.length === 0) return
  const dir = mediaDirOf(paths)
  if (!dir) return
  const trustedRoot = paths?.trustedRoot
  let verifiedDir = null
  try {
    verifiedDir = await ensureSafeMediaDir(dir, { trustedRoot })
  } catch (error) {
    console.warn('[link-importer] rollback directory check failed:', error instanceof Error ? error.message : String(error))
    return
  }
  for (const entry of entries) {
    const realPath = typeof entry?.real_path === 'string' ? entry.real_path : ''
    if (!realPath) continue
    try {
      const target = await captureOwnedMediaTarget(realPath, {
        dirPath: dir,
        expectedDirIdentity: { dev: verifiedDir.dev, ino: verifiedDir.ino },
        trustedRoot,
      })
      if (target) await removeOwnedMediaFile(target)
    } catch (error) {
      console.warn('[link-importer] rollback media entry failed:', error instanceof Error ? error.message : String(error))
    }
  }
}

/**
 * Start the screenshot chain without ever letting it reach the caller.
 *
 * A physical request never starts the chain at all — not "started and refused
 * later", but never touches `capture`. The caller already said which form it is
 * filling in, and the two first screens are a digital-only artifact; skipping
 * them is what turns a physical import from tens of seconds into a page read
 * plus a handful of image downloads.
 *
 * A missing seam is not an error: it answers the same in-band report a browser-less
 * host does, so existing callers and tests keep the degraded path with no stubbing.
 * An injected seam that throws is swallowed the same way.
 *
 * @param {Function | null | undefined} capture
 * @param {{ url: string, kind: string, requestedKind?: 'physical' | 'digital', env?: Record<string, string | undefined>, signal?: AbortSignal }} input
 * @returns {Promise<{ outcomes: object[], report: object }>}
 */
function startScreenshotCapture(capture, input) {
  if (input.signal?.aborted) {
    return Promise.resolve({ outcomes: [], report: reportOf([], SCREENSHOT_REASON.CAPTURE_FAILED) })
  }
  if (input.requestedKind === 'physical') {
    return Promise.resolve({ outcomes: [], report: reportOf([], SCREENSHOT_REASON.NOT_DIGITAL) })
  }
  if (input.kind !== 'digital' || typeof capture !== 'function') {
    return Promise.resolve({ outcomes: [], report: reportOf([], SCREENSHOT_REASON.NO_BROWSER) })
  }
  let started = null
  try {
    started = capture({
      url: input.url,
      kind: 'digital',
      budgetMs: SCREENSHOT_BUDGET_MS,
      ...(input.env !== undefined ? { env: input.env } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
    })
  } catch (error) {
    return Promise.resolve({ outcomes: [], report: reportOf([], SCREENSHOT_REASON.CAPTURE_FAILED) })
  }
  return Promise.resolve(started).then(
    (result) => (result && typeof result === 'object'
      ? { outcomes: Array.isArray(result.outcomes) ? result.outcomes : [], report: result.report ?? reportOf([]) }
      : { outcomes: [], report: reportOf([], SCREENSHOT_REASON.CAPTURE_FAILED) }),
    () => ({ outcomes: [], report: reportOf([], SCREENSHOT_REASON.CAPTURE_FAILED) }),
  )
}

/**
 * Turn an in-memory capture result into the draft's three screenshot keys.
 *
 * Persistence happens here and nowhere earlier: by the time this runs the draft
 * has already passed `isUsableImport`, so a rejected import never leaves an
 * orphan PNG on disk (spec §2.2 invariant 5).
 *
 * @param {{ outcomes: object[], report: object }} capture
 * @param {{ url: string, persist?: Function, paths?: object, signal?: AbortSignal }} input
 * @returns {Promise<{ media: object[], cover_media_id: string | null, screenshots: object }>}
 */
async function assembleScreenshotDraft(capture, input) {
  throwIfAborted(input.signal)
  const frames = capture.outcomes.filter((row) => row?.ok === true && row?.buffer)
  const persist = input.persist ?? persistSiteScreenshots
  /** @type {object[]} */
  let media = []
  if (frames.length > 0 && typeof persist === 'function') {
    try {
      const written = await persist({
        outcomes: frames,
        url: input.url,
        paths: input.paths,
        signal: input.signal,
      })
      media = Array.isArray(written) ? written : []
    } catch (error) {
      console.debug('[link-importer] screenshot persist degraded:', error instanceof Error ? error.message : String(error))
      media = []
    }
  }
  throwIfAborted(input.signal)
  // Frames were captured but nothing reached the disk: report the loss in-band
  // rather than claiming a success the media list cannot back up.
  const screenshots = frames.length > 0 && media.length === 0
    ? { ...capture.report, status: SCREENSHOT_STATUS.FAILED, reason: SCREENSHOT_REASON.CAPTURE_FAILED }
    : capture.report
  return {
    media,
    cover_media_id: media.length > 0 ? media[0].id : null,
    screenshots,
  }
}

/**
 * Turn the product images a listing carried into the draft's media pair.
 *
 * Same discipline as the screenshot chain: nothing is written before the draft
 * has passed `isUsableImport`, so a rejected import never leaves an orphan file
 * behind. The seam is optional — without it (or when it fails) the draft still
 * answers, just with an empty gallery.
 *
 * @param {string[]} images
 * @param {{ url: string, paths?: object, fetcher?: Function | null, persist?: Function, host?: string, signal?: AbortSignal }} input
 * @returns {Promise<{ media: object[], cover_media_id: string | null }>}
 */
export async function assembleProductImageDraft(images, input) {
  throwIfAborted(input.signal)
  const urls = Array.isArray(images) ? images : []
  const persist = input.persist ?? persistProductImages
  /** @type {object[]} */
  let media = []
  if (urls.length > 0 && typeof persist === 'function') {
    try {
      const written = await persist({
        images: urls,
        url: input.url,
        host: input.host,
        paths: input.paths,
        fetcher: input.fetcher,
        signal: input.signal,
      })
      media = Array.isArray(written) ? written : []
    } catch (error) {
      console.debug('[link-importer] product image persist degraded:', error instanceof Error ? error.message : String(error))
      media = []
    }
  }
  throwIfAborted(input.signal)
  return { media, cover_media_id: media.length > 0 ? media[0].id : null }
}

/**
 * Import a product draft from one landing-page link.
 *
 * Two routes, chosen by the requested kind:
 * - a **physical** listing reads the page and downloads the product images it
 *   carried — no browser is started at all;
 * - a **digital** offer additionally has the browser capture both first screens,
 *   overlapping with the model call so the capture cost is absorbed rather than
 *   added.
 *
 * @param {{
 *   url: unknown,
 *   kind?: 'physical' | 'digital',
 *   model?: string,
 *   language?: string,
 *   signal?: AbortSignal,
 *   hub?: { headlessSkill?: { run: Function }, pageFetch?: Function, socialData?: Function } | null,
 *   fetcher?: typeof fetch,
 *   timeoutMs?: number,
 *   readerTimeoutMs?: number,
 *   hubGraceMs?: number,
 *   localGraceMs?: number,
 *   onStage?: (stage: 'fetching' | 'extracting' | 'capturing' | 'downloading-media' | 'analyzing-strategy') => void,
 *   onPatch?: (patch: Record<string, unknown>, phase: 'heuristic' | 'media' | 'basics' | 'strategy') => void,
 *   captureScreenshots?: Function,
 *   persistScreenshots?: Function,
 *   persistProductImages?: Function,
 *   paths?: { mediaDir?: string, libraryFile?: string },
 * }} args
 * @returns {Promise<ImportedProduct & { kind: string, brand_strategy: object | null, analysis: object }>}
 * @throws {LinkImportError}
 */
export async function importProductFromUrl(args) {
  const signal = args?.signal
  throwIfAborted(signal)
  const url = normalizeImportUrl(args?.url)
  const requestedKind = args?.kind === 'digital' ? 'digital' : 'physical'
  // What the caller actually asked for, or `null` when it left the question open
  // (the Agent tools and the older single-form callers do). Only an explicit
  // `physical` switches the browser off; an open question is still answered by
  // the page itself.
  const explicitKind = args?.kind === 'digital' || args?.kind === 'physical' ? requestedKind : null
  const onStage = typeof args?.onStage === 'function' ? args.onStage : null
  const onPatch = typeof args?.onPatch === 'function' ? args.onPatch : null
  const streaming = onPatch !== null
  const extraPublicFetchDeps = args?.publicFetchDeps && typeof args.publicFetchDeps === 'object'
    ? args.publicFetchDeps
    : {}
  const fetcher = args?.fetcher ?? ((target, init) => publicFetch(target, init, {
    ...extraPublicFetchDeps,
    allowHttpsSyntheticProxy: true,
    allowEnvProxy: !extraPublicFetchDeps.request,
    ...(args?.env !== undefined ? { proxyEnv: args.env } : {}),
  }))
  const timeoutMs = Number.isFinite(args?.timeoutMs) ? Number(args.timeoutMs) : DEFAULT_TIMEOUT_MS
  const hub = normalizeHub(args?.hub)

  const emitStage = (stage) => {
    if (!onStage || signal?.aborted) return
    onStage(stage)
  }
  const emitPatch = (patch, phase) => {
    if (!onPatch || signal?.aborted) return
    onPatch(patch, phase)
  }

  // TikTok Shop physical listings: prefer official social-data models over HTML/Jina.
  if (requestedKind === 'physical' && isTikTokShopProductUrl(url) && hub && typeof hub.socialData === 'function') {
    try {
      emitStage('fetching')
      throwIfAborted(signal)
      const shop = await fetchTikTokShopProductViaHub({ url, socialData: hub.socialData, signal })
      throwIfAborted(signal)
      const fields = buildProductFields({
        url,
        kind: 'physical',
        page: {
          title: shop.fields.title || shop.fields.name || '',
          canonical: url,
          meta: {},
          nodes: [],
          images: Array.isArray(shop.fields.images) ? shop.fields.images : [],
          bullets: String(shop.fields.selling_points || '')
            .split('\n')
            .map((s) => s.trim())
            .filter(Boolean),
          text: shop.fields.text || shop.fields.name || '',
        },
      })
      // Overlay structured shop fields (price/brand/sku/promotion/images),
      // clearing title-derived brand fallback first so dashed selling points never leak into brand.
      fields.brand = ''
      for (const key of ['name', 'brand', 'price', 'sku', 'promotion', 'selling_points', 'features']) {
        const v = typeof shop.fields[key] === 'string' ? shop.fields[key].trim() : ''
        if (v) fields[key] = v
      }
      if (Array.isArray(shop.fields.images) && shop.fields.images.length) fields.images = shop.fields.images.slice(0, IMAGES_MAX)
      if (Array.isArray(shop.fields.categories) && shop.fields.categories.length) {
        fields.categories = shop.fields.categories.slice(0, CATEGORIES_MAX)
      }
      fields.link = url
      const analysis = {
        mode: ANALYSIS_MODES.MODEL,
        model: shop.model || 'tiktok-shop-product-v3',
        reason: 'tiktok-shop-social-data',
        kind: 'physical',
        brand_strategy: null,
        fields: null,
      }
      const draft = mergeAnalysisDraft(fields, analysis, { url, kind: 'physical' })
      if (!isUsableImport(draft)) {
        throw new LinkImportError('link-import-empty', 'no product information was found on the page')
      }
      emitPatch({ ...draft, media: [], cover_media_id: null }, 'heuristic')
      emitStage('downloading-media')
      const paths = args?.paths ?? null
      const shopImageFetcher = args?.fetcher
        ? fetcher
        : (target, init) => publicFetch(target, init, {
            ...extraPublicFetchDeps,
            allowSyntheticProxyForHostname: isTikTokShopCdnHost,
            allowEnvProxy: !extraPublicFetchDeps.request,
            ...(args?.env !== undefined ? { proxyEnv: args.env } : {}),
          })
      const gallery = await assembleProductImageDraft(draft.images, {
        url,
        paths,
        fetcher: shopImageFetcher,
        persist: args?.persistProductImages,
        signal,
      })
      return { ...draft, ...gallery }
    } catch (error) {
      throwIfAborted(signal)
      if (error instanceof LinkImportError) throw error
      const errCode = typeof (/** @type {any} */ (error)?.code) === 'string' ? String(/** @type {any} */ (error).code) : ''
      if (errCode === 'link-import-empty') {
        throw new LinkImportError('link-import-empty', error.message || 'no product information was found on the page')
      }
      const reason = CLOUD_UNAVAILABLE_CODES.has(errCode)
        ? LINK_IMPORT_FAILURE_REASONS.CLOUD_UNAVAILABLE
        : classifyFetchFailure(error)
      throw new LinkImportError(
        'link-import-failed',
        error instanceof Error ? error.message : 'TikTok Shop product import failed',
        reason,
      )
    }
  }

  emitStage('fetching')
  // For an explicit digital form import, launch screenshot capture at T=0 so
  // browser startup overlaps the page fetch instead of waiting for HTML first.
  const earlyShotsController = typeof AbortController === 'function' ? new AbortController() : null
  const onParentAbort = () => {
    if (earlyShotsController && !earlyShotsController.signal.aborted) {
      earlyShotsController.abort(signal?.reason)
    }
  }
  if (earlyShotsController && signal) {
    if (signal.aborted) earlyShotsController.abort(signal.reason)
    else signal.addEventListener?.('abort', onParentAbort, { once: true })
  }

  const earlyShots = explicitKind === 'digital'
    ? startScreenshotCapture(args?.captureScreenshots, {
        url,
        kind: 'digital',
        requestedKind: 'digital',
        env: args?.env,
        signal: earlyShotsController?.signal ?? signal,
      })
    : null

  let source
  try {
    source = await readPageSource({
      url,
      fetcher,
      timeoutMs,
      hub,
      signal,
      readerTimeoutMs: args?.readerTimeoutMs,
      hubGraceMs: args?.hubGraceMs,
      localGraceMs: args?.localGraceMs,
    })
  } catch (error) {
    if (earlyShotsController && !earlyShotsController.signal.aborted) {
      earlyShotsController.abort(error)
    }
    if (earlyShots) {
      earlyShots.catch((shotErr) => {
        console.debug('[link-importer] cancelled early screenshot capture:', shotErr instanceof Error ? shotErr.message : String(shotErr))
      })
    }
    if (earlyShotsController && signal) {
      signal.removeEventListener?.('abort', onParentAbort)
    }
    throw error
  }

  try {
    throwIfAborted(signal)
    // A page that advertises no goods at all is a brand / software site, even when
    // the form was left on the physical default.
    const kind = isDigitalLandingPage({ kind: requestedKind, page: source.page, url }) ? 'digital' : 'physical'
    const fields = buildProductFields({ url, kind, page: source.page })
    const paths = args?.paths ?? null
    const heuristicUsable = isUsableImport(fields)

    if (streaming && heuristicUsable) {
      emitPatch({
        ...fields,
        kind,
        brand_strategy: null,
        analysis: { mode: ANALYSIS_MODES.HEURISTIC, model: null, reason: null },
        media: [],
        cover_media_id: null,
      }, 'heuristic')
    }

    if (kind === 'digital') {
      const shots = earlyShots ?? startScreenshotCapture(args?.captureScreenshots, {
        url,
        kind,
        requestedKind: explicitKind,
        env: args?.env,
        signal: earlyShotsController?.signal ?? signal,
      })
      emitStage('extracting')

      if (!streaming) {
        const [analysis, capture] = await Promise.all([
          analyzeLandingPage({
            hub,
            kind,
            url,
            page: source.page,
            markdown: source.markdown,
            title: source.title,
            model: args?.model,
            language: args?.language,
            signal,
          }),
          shots,
        ])
        throwIfAborted(signal)
        const draft = mergeAnalysisDraft(fields, analysis, { url, kind })
        if (!isUsableImport(draft)) {
          throw new LinkImportError('link-import-empty', 'no product information was found on the page')
        }
        const screenshots = await assembleScreenshotDraft(capture, {
          url,
          paths,
          persist: args?.persistScreenshots,
          signal,
        })
        return { ...draft, ...screenshots }
      }

      let persistedScreenshots = null
      let strategyDone = false
      const streamedShotMedia = []
      const shotsTask = shots.then(async (capture) => {
        if (!heuristicUsable || signal?.aborted) return capture
        const assembled = await assembleScreenshotDraft(capture, {
          url,
          paths,
          persist: args?.persistScreenshots,
          signal,
        })
        if (signal?.aborted) {
          await rollbackPersistedMediaEntries(assembled.media, paths)
          throwIfAborted(signal)
        }
        streamedShotMedia.push(...assembled.media)
        persistedScreenshots = assembled
        emitPatch(assembled, 'media')
        return capture
      })
      const basicsTask = analyzeDigitalBasics({
        hub,
        url,
        page: source.page,
        markdown: source.markdown,
        title: source.title,
        model: args?.model,
        language: args?.language,
        signal,
      }).then((basics) => {
        if (basics.mode === ANALYSIS_MODES.MODEL && basics.fields && !signal?.aborted) {
          const basicsDraft = mergeAnalysisDraft(fields, basics, { url, kind: 'digital' })
          emitPatch({
            name: basicsDraft.name,
            brand: basicsDraft.brand,
            selling_points: basicsDraft.selling_points,
            target_audience: basicsDraft.target_audience,
            categories: basicsDraft.categories,
            link: basicsDraft.link,
            kind: 'digital',
          }, 'basics')
        }
        if (!strategyDone && !signal?.aborted) emitStage('analyzing-strategy')
        return basics
      })
      const strategyTask = analyzeLandingPage({
        hub,
        kind: 'digital',
        url,
        page: source.page,
        markdown: source.markdown,
        title: source.title,
        model: args?.model,
        language: args?.language,
        signal,
      }).finally(() => { strategyDone = true })

      let analysis
      let basics
      let capture
      try {
        ;[analysis, basics, capture] = await Promise.all([strategyTask, basicsTask, shotsTask])
        throwIfAborted(signal)
      } catch (err) {
        await Promise.allSettled([strategyTask, basicsTask, shotsTask])
        await rollbackPersistedMediaEntries(streamedShotMedia, paths)
        throw err
      }

      // Overlay fast basics beneath the full strategy so a degraded strategy still keeps AI basics.
      const baseWithBasics = basics?.mode === ANALYSIS_MODES.MODEL && basics.fields
        ? mergeAnalysisDraft(fields, basics, { url, kind: 'digital' })
        : fields
      const draft = mergeAnalysisDraft(baseWithBasics, analysis, { url, kind: 'digital' })
      if (!isUsableImport(draft)) {
        await rollbackPersistedMediaEntries(streamedShotMedia, paths)
        throw new LinkImportError('link-import-empty', 'no product information was found on the page')
      }
      const screenshots = persistedScreenshots ?? await assembleScreenshotDraft(capture, {
        url,
        paths,
        persist: args?.persistScreenshots,
        signal,
      })
      if (signal?.aborted) {
        await rollbackPersistedMediaEntries(streamedShotMedia, paths)
        if (!persistedScreenshots) await rollbackPersistedMediaEntries(screenshots.media, paths)
        throwIfAborted(signal)
      }
      return { ...draft, ...screenshots }
    }

    // Physical listing: download product images concurrently in parallel with LLM extraction.
    if (earlyShotsController && !earlyShotsController.signal.aborted) {
      earlyShotsController.abort()
    }
    if (earlyShots) {
      earlyShots.catch((shotErr) => {
        console.debug('[link-importer] discarded early shots for physical listing:', shotErr instanceof Error ? shotErr.message : String(shotErr))
      })
    }
    emitStage('extracting')

    const useConcurrentPreload = (!args?.persistProductImages || args.persistProductImages === persistProductImages)
      && Boolean(paths)
      && fields.images.length > 0
    let persistedGallery = null
    const streamedGalleryMedia = []
    const analysisTask = analyzeLandingPage({
      hub,
      kind: 'physical',
      url,
      page: source.page,
      markdown: source.markdown,
      title: source.title,
      model: args?.model,
      language: args?.language,
      signal,
    })

    const preloadTask = useConcurrentPreload
      ? downloadProductImages({ images: fields.images, fetcher, signal }).then(async (downloaded) => {
          if (!streaming || !heuristicUsable || signal?.aborted || downloaded.length === 0) {
            return downloaded
          }
          const media = await persistDownloadedProductImages({
            downloaded,
            url,
            paths,
            signal,
          })
          if (signal?.aborted) {
            await rollbackPersistedMediaEntries(media, paths)
            throwIfAborted(signal)
          }
          streamedGalleryMedia.push(...media)
          persistedGallery = { media, cover_media_id: media.length > 0 ? media[0].id : null }
          emitPatch(persistedGallery, 'media')
          return downloaded
        })
      : Promise.resolve(null)

    let analysis
    let downloaded
    try {
      ;[analysis, downloaded] = await Promise.all([analysisTask, preloadTask])
      throwIfAborted(signal)
    } catch (err) {
      await Promise.allSettled([analysisTask, preloadTask])
      await rollbackPersistedMediaEntries(streamedGalleryMedia, paths)
      throw err
    }

    const draft = mergeAnalysisDraft(fields, analysis, { url, kind: 'physical' })
    if (!isUsableImport(draft)) {
      await rollbackPersistedMediaEntries(streamedGalleryMedia, paths)
      throw new LinkImportError('link-import-empty', 'no product information was found on the page')
    }

    if (persistedGallery) {
      return { ...draft, ...persistedGallery }
    }
    if (useConcurrentPreload && Array.isArray(downloaded)) {
      const media = await persistDownloadedProductImages({
        downloaded,
        url,
        paths,
        signal,
      })
      if (signal?.aborted) {
        await rollbackPersistedMediaEntries(media, paths)
        throwIfAborted(signal)
      }
      return { ...draft, media, cover_media_id: media.length > 0 ? media[0].id : null }
    }
    const gallery = await assembleProductImageDraft(draft.images, {
      url,
      paths,
      fetcher,
      persist: args?.persistProductImages,
      signal,
    })
    return { ...draft, ...gallery }
  } finally {
    if (earlyShotsController && signal) {
      signal.removeEventListener?.('abort', onParentAbort)
    }
  }
}
