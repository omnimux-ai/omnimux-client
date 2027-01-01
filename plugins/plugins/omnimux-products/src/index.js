import { randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { resolve } from 'node:path'
import {
  BRAND_STRATEGY_MODULE_KEYS,
  assertKnownBrandStrategyKeys,
  fillEmptyBrandStrategy,
  mergeBrandStrategy,
} from './brand-strategy.js'
import { createDraftMediaRegistry } from './draft-media.js'
import { createHubSeams, createProductsDispatcher, registerProductsRoutes } from './http-routes.js'
import { LinkImportError, importProductFromUrl } from './link-importer.js'
import { PRODUCT_KINDS, PRODUCT_STATUSES, createLibraryStore, listViewOf, toolListViewOf, ProductsError } from './library.js'
import { cleanupRemovedManagedMedia, copyProductMediaList, isAssetRefItem, isManagedMediaPath } from './local-media-ingest.js'
import { normalizeImportUrl } from './page-source-fetcher.js'
import { createTopicService } from './topic-service.js'
import { moveProductToTrash, registerProductsTrashRestorer } from './trash.js'
import { createProductMediaProvider, resolveProductManagedMedia } from './media-provider.js'
import { assetRefKeyOf, normalizeSubPath } from './media-types.js'
import { resolveProductsPaths } from './paths.js'
import { persistProductImages } from './product-images.js'
import { registerProductsSkills } from './products-skills.js'
import { registerProductImportActionCard } from './action-card.js'
import { captureSiteScreenshots } from './site-shots.js'
import { JSON_TOOL_OUTPUT as jsonOut, createDomainGatedPromptText, objectParams } from '../lib/host-kit.js'

export const name = 'omnimux-products'
export const inject = ['tools', 'systemPrompt']

const PRODUCTS_PROMPT = `OmniMux product library (omnimux-products).
Prefer products_search / products_list before inventing a sellable item. Cite as @产品/{name}; include selling_points. List/search return compact strategy summaries — call products_get for full brand_strategy and missing_media diagnostics.
When given a product or brand URL, call products_import_from_link first (defaults to mode="draft", returning extracted copy, 6-module brand_strategy, and screenshots or product images). Review/supplement, then save with products_create/products_update or products_import_from_link(mode="create"|"update", overrides=...). Omit url in mode="update" to retry an import_failed item.
Materials support multi-format local files/folders and zero-copy Asset Library links ({ source: 'asset-ref', asset_ref: { asset_id, file_id?, sub_path? } } or @asset/... / @角色/... refs), tracked live on read.
Physical goods need selling_points or description. Digital goods (kind=digital) need link, brand_strategy, selling_points, or description (no SKU/price/promotion).
products_update accepts id, handle, or @产品/{name}; merges brand_strategy modules by default (replace overwrites, null clears) and rejects unknown module keys. Use add_media/remove_media_ids and cover_media_id/cover_index for incremental edits.
Use the attached product_id with products_topics, never guess between namesakes. For copy, consult products_topics(list/get). For proposals use products_topics(generate); show every returned title exactly in order as "1. **title**" on its own line, then unnumbered details. Use research for public research only. Adopt only on explicit user choice, never on trial writing, copying, drafting or publishing. If numbers are ambiguous ask for an exact title in 《》. Respect offline requests. Never claim a save until list verifies it.
products_delete requires confirm=true (moves record to trash, cleans managed copies, keeps external originals and linked Asset Library items). Never modify/delete a product real_path or linked asset. After writes, point users to the 资产库 page.`

const STRATEGY_MODULES_HINT = BRAND_STRATEGY_MODULE_KEYS.join(', ')

const MEDIA_ITEM_SCHEMA = {
  type: 'object',
  properties: {
    source: { type: 'string', enum: ['managed', 'asset-ref'] },
    asset_ref: {
      type: 'object',
      properties: {
        asset_id: { type: 'string' },
        file_id: { type: 'string' },
        sub_path: { type: 'string' },
      },
      additionalProperties: false,
    },
    real_path: { type: 'string' },
    path: { type: 'string' },
    original_name: { type: 'string' },
  },
  additionalProperties: true,
}

const COPY_FIELDS = {
  kind: { type: 'string', enum: [...PRODUCT_KINDS] },
  description: { type: 'string' },
  selling_points: { type: 'string' },
  target_audience: { type: 'string' },
  brand: { type: 'string' },
  features: { type: 'string' },
  price: { type: 'string', description: 'physical' },
  sku: { type: 'string', description: 'physical' },
  promotion: { type: 'string', description: 'physical' },
  categories: { type: 'array', items: { type: 'string' }, description: 'max 5' },
  language: { type: 'string' },
  link: { type: 'string', description: 'stored URL' },
  media: { type: 'array', items: MEDIA_ITEM_SCHEMA, description: 'files/folders or asset-ref' },
  cover_media_id: { type: 'string' },
  brand_strategy: {
    oneOf: [{ type: 'object', additionalProperties: true }, { type: 'null' }],
    description: `${STRATEGY_MODULES_HINT}|null`,
  },
}

function mediaIdentityKey(entry) {
  if (isAssetRefItem(entry)) {
    return assetRefKeyOf(entry.asset_ref) || ''
  }
  return typeof entry?.real_path === 'string' && entry.real_path ? `path:${entry.real_path}` : ''
}

const IMPORT_MODES = Object.freeze(['draft', 'create', 'update'])
const MERGE_STRATEGIES = Object.freeze(['fill_empty', 'overwrite'])
const STRATEGY_MODES = Object.freeze(['merge', 'replace'])
const TEXT_PATCH_KEYS = Object.freeze([
  'description',
  'selling_points',
  'target_audience',
  'brand',
  'features',
  'price',
  'sku',
  'promotion',
  'link',
])

function stripUndefined(value) {
  if (value === undefined) return null
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) {
    const dense = []
    for (let i = 0; i < value.length; i += 1) {
      dense.push(stripUndefined(value[i]))
    }
    return dense
  }
  /** @type {Record<string, unknown>} */
  const out = {}
  for (const [k, v] of Object.entries(value)) {
    if (v !== undefined) out[k] = stripUndefined(v)
  }
  return out
}

function asPlainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null
}

/**
 * @param {{
 *   tools: { register: (tool: object) => unknown },
 *   systemPrompt?: { section: (spec: object) => unknown },
 *   provide?: (name: string, value: unknown) => void,
 *   get?: (name: string) => unknown,
 *   effect?: (fn: () => unknown, label?: string) => unknown,
 *   inject?: (deps: string[], callback: (inner: object) => void) => void,
 * }} ctx
 */
export function apply(ctx) {
  registerProductsSkills(ctx)
  const paths = resolveProductsPaths()
  const getAssetLibrary = () => ctx.get?.('assetLibrary')
  const getMediaResolver = () => ctx.get?.('mediaResolver')
  const library = createLibraryStore({ paths, getAssetLibrary })
  if (typeof ctx.provide === 'function') {
    ctx.provide('productsLibrary', Object.freeze({
      list: (opts = {}) => library.list(opts).map(listViewOf),
      getView: (idOrHandle) => library.getView(idOrHandle),
      resolveManagedMedia: (refOrPath) => resolveProductManagedMedia({ library, paths, getAssetLibrary }, refOrPath),
    }))
  }

  const mountMediaProvider = (mediaCtx) => {
    const resolver = mediaCtx.mediaResolver ?? mediaCtx.get?.('mediaResolver')
    if (!resolver || typeof resolver.registerProvider !== 'function') return
    const provider = createProductMediaProvider({
      library,
      paths,
      getAssetLibrary,
      getMediaResolver: () => mediaCtx.mediaResolver ?? getMediaResolver(),
    })
    const mount = () => resolver.registerProvider(provider)
    if (typeof mediaCtx.effect === 'function') mediaCtx.effect(mount, 'omnimux-products: media resolver provider')
    else mount()
  }
  if (typeof ctx.inject === 'function') ctx.inject(['mediaResolver'], mountMediaProvider)
  else mountMediaProvider(ctx)

  const mountTrashRestorer = (trashCtx) => {
    const assetTrash = trashCtx.assetTrash ?? trashCtx.get?.('assetTrash')
    if (!assetTrash || typeof assetTrash.registerRestorer !== 'function') return
    const mount = () => registerProductsTrashRestorer({ assetTrash, library, paths })
    if (typeof trashCtx.effect === 'function') trashCtx.effect(mount, 'omnimux-products: asset trash restorer')
    else if (typeof ctx.effect === 'function') ctx.effect(mount, 'omnimux-products: asset trash restorer')
    else mount()
  }
  if (typeof ctx.inject === 'function') ctx.inject(['assetTrash'], mountTrashRestorer)
  else mountTrashRestorer(ctx)
  // The host context rides along so the link importer can reach the hub seams
  // (`headlessSkill`, `omnimux_page_fetch`, `omnimux_social_data`) lazily, at request time.
  //
  // 两条媒体链路都只在这里接线：数字产品捕获双端首屏，实物产品下载商品图。
  // 导入器把两个 seam 都留成可选，因此没有宿主挂载时不会跑任何浏览器代码，
  // 导入单测也无需任何桩就能走降级路径。
  const drafts = createDraftMediaRegistry({ mediaDir: paths.mediaDir })
  const hub = createHubSeams(ctx)
  const runImportFromUrl = (args) => importProductFromUrl({
    ...args,
    paths,
    captureScreenshots: captureSiteScreenshots,
    persistProductImages,
  })
  const topicService = createTopicService({ library, ctx })
  const dispatcher = createProductsDispatcher({
    topicService,
    library,
    ctx,
    hub,
    draftMedia: drafts,
    getService: (name) => ctx.get?.(name),
    // 草稿媒体登记表要落在这个媒体目录内才算合法（创建态图片只读预览）。
    paths,
    importFromUrl: runImportFromUrl,
  })

  const mountHttp = (httpCtx) => {
    const webServer = httpCtx.webServer ?? httpCtx.get?.('webServer')
    if (!webServer || typeof webServer.register !== 'function') return
    const mount = () => registerProductsRoutes(webServer, dispatcher, {
      getConnection: () => httpCtx.get?.('connection') ?? ctx.get?.('connection'),
    })
    if (typeof httpCtx.effect === 'function') httpCtx.effect(mount, 'omnimux-products: http routes')
    else mount()
  }
  if (typeof ctx.inject === 'function') ctx.inject(['webServer'], mountHttp)
  else mountHttp(ctx)

  if (ctx.systemPrompt && typeof ctx.systemPrompt.section === 'function') {
    const registerPrompt = () => ctx.systemPrompt.section({
      name: 'products:ops',
      order: 70,
      text: createDomainGatedPromptText(ctx, 'products', PRODUCTS_PROMPT),
    })
    if (typeof ctx.effect === 'function') ctx.effect(registerPrompt, 'products.ops')
    else registerPrompt()
  }

  ctx.tools.register({
    name: 'products_list',
    description:
      'List products with optional query, kind, and status filters. Returns compact summaries (strategy module flags + media_count); call products_get for full details.',
    parameters: objectParams({
      query: { type: 'string', description: 'Optional case-insensitive substring' },
      kind: { type: 'string', enum: [...PRODUCT_KINDS], description: 'Filter by physical or digital' },
      status: { type: 'string', enum: [...PRODUCT_STATUSES], description: 'Filter by active, importing, or import_failed' },
    }),
    output: jsonOut,
    async execute(args) {
      const safe = asPlainObject(args) ?? {}
      const filter = {}
      if (typeof safe.query === 'string' && safe.query.trim() !== '') filter.query = safe.query.trim()
      if (typeof safe.kind === 'string' && safe.kind.trim() !== '') filter.kind = safe.kind.trim()
      if (typeof safe.status === 'string' && safe.status.trim() !== '') filter.status = safe.status.trim()
      return { products: library.list(filter).map(toolListViewOf) }
    },
  })

  ctx.tools.register({
    name: 'products_search',
    description:
      'Search products by keyword across name/handle/brand/selling_points/target_audience/sku/categories with optional kind/status filters. Returns compact summaries.',
    parameters: objectParams({
      query: { type: 'string', required: true, description: 'Case-insensitive substring' },
      kind: { type: 'string', enum: [...PRODUCT_KINDS], description: 'Filter by physical or digital' },
      status: { type: 'string', enum: [...PRODUCT_STATUSES], description: 'Filter by active, importing, or import_failed' },
    }),
    output: jsonOut,
    async execute(args) {
      const safe = asPlainObject(args) ?? {}
      const filter = { query: typeof safe.query === 'string' ? safe.query : '' }
      if (typeof safe.kind === 'string' && safe.kind.trim() !== '') filter.kind = safe.kind.trim()
      if (typeof safe.status === 'string' && safe.status.trim() !== '') filter.status = safe.status.trim()
      return { products: library.list(filter).map(toolListViewOf) }
    },
  })

  ctx.tools.register({
    name: 'products_get',
    description:
      'Get one product by id (prd_…), handle, or @产品/{name}, including copy fields, visible media, missing_media diagnostics, kind, and full brand_strategy.',
    parameters: objectParams({
      id: { type: 'string', required: true, description: 'Product id (prd_…), handle, or @产品/{name}' },
    }),
    output: jsonOut,
    async execute(args) {
      const safe = asPlainObject(args) ?? {}
      const id = typeof safe.id === 'string' ? safe.id : ''
      const product = library.getView(id)
      if (!product) throw new ProductsError('product-not-found', `no product ${id}`)
      return { product }
    },
  })

  ctx.tools.register({
    name: 'products_read_media',
    description:
      'Return the full visible media set for one product (id, handle, or @产品/{name}). Fails wholly if missing.',
    parameters: objectParams({
      id: { type: 'string', required: true, description: 'Product id (prd_…), handle, or @产品/{name}' },
    }),
    output: jsonOut,
    async execute(args) {
      const safe = asPlainObject(args) ?? {}
      const id = typeof safe.id === 'string' ? safe.id : ''
      const product = library.getView(id)
      if (!product) throw new ProductsError('product-not-found', `no product ${id}`)
      return { product, media: product.media }
    },
  })

  const ASSET_VIRTUAL_TYPE_BY_PREFIX = Object.freeze({
    '@角色/': 'character',
    '@场景/': 'scene',
    '@道具/': 'prop',
    '@特效素材/': 'material',
    '@素材/': 'material',
    '@风格/': 'style',
    '@风格包/': 'style',
    '@声音/': 'audio',
    '@服饰/': 'costume',
    '@姿势/': 'pose',
    '@配饰/': 'accessory',
    '@家具/': 'furniture',
    '@动物/': 'animal',
    '@灯光/': 'lighting',
    '@提示词/': 'knowledge',
    '@知识包/': 'knowledge',
    '@未分类/': 'custom',
    '@自定义/': 'custom',
  })
  const ASSET_VIRTUAL_PREFIXES = [
    '@asset/', '@assets/', '@materials/assets/', 'asset:',
    ...Object.keys(ASSET_VIRTUAL_TYPE_BY_PREFIX),
  ]

  function resolveAssetVirtualRef(candidate) {
    let prefix = ASSET_VIRTUAL_PREFIXES.find((p) => candidate.startsWith(p)) || ''
    let expectedType = prefix && Object.hasOwn(ASSET_VIRTUAL_TYPE_BY_PREFIX, prefix)
      ? ASSET_VIRTUAL_TYPE_BY_PREFIX[prefix]
      : ''
    const assetLib = getAssetLibrary()
    if (!prefix && candidate.startsWith('@') && candidate.includes('/') && typeof assetLib?.listCategories === 'function') {
      const categories = assetLib.listCategories()
      if (Array.isArray(categories)) {
        for (const cat of categories) {
          const label = (typeof cat?.name === 'string' && cat.name.trim())
            ? cat.name.trim()
            : (typeof cat?.zh === 'string' ? cat.zh.trim() : '')
          if (!label || !cat?.id) continue
          const dynamicPrefix = `@${label}/`
          if (candidate.startsWith(dynamicPrefix)) {
            prefix = dynamicPrefix
            expectedType = cat.id
            break
          }
        }
      }
    }
    if (!prefix) return null
    if (!assetLib || typeof assetLib.getAsset !== 'function') {
      throw new ProductsError('asset-library-unavailable', 'assetLibrary service is unavailable to link asset reference')
    }
    const rest = candidate.slice(prefix.length).trim()
    if (!rest || rest.includes('\\') || /[\x00-\x1f\x7f]/.test(rest)) {
      throw new ProductsError('media-path-invalid', 'invalid asset virtual reference')
    }
    const segments = rest.split('/')
    if (segments.some((seg) => !seg || seg === '.' || seg === '..')) {
      throw new ProductsError('media-path-invalid', 'invalid asset virtual reference')
    }
    const idOrHandle = segments[0]
    const requestedSub = segments.length > 1 ? segments.slice(1).join('/') : ''
    let asset = assetLib.getAsset(idOrHandle)
    if (asset && expectedType && asset.type !== expectedType) {
      asset = null
    }
    if (!asset && typeof assetLib.listAssets === 'function') {
      const list = assetLib.listAssets(expectedType ? { type: expectedType } : {})
      if (Array.isArray(list)) {
        asset = list.find((row) => (
          row
          && (!expectedType || row.type === expectedType)
          && (row.id === idOrHandle || row.handle === idOrHandle || row.name === idOrHandle)
        )) ?? null
      }
    }
    if (!asset) {
      throw new ProductsError('asset-not-found', `referenced asset not found: ${idOrHandle}`)
    }
    const files = Array.isArray(asset.files) ? asset.files : []
    if (!requestedSub) {
      return {
        source: 'asset-ref',
        asset_ref: { asset_id: asset.id },
        original_name: asset.name || asset.id,
      }
    }
    const head = segments[1]
    const tail = segments.length > 2 ? normalizeSubPath(segments.slice(2).join('/')) : ''
    if (tail === null) throw new ProductsError('media-path-invalid', 'invalid sub path in asset reference')
    const matched = files.find((f) => f && (f.id === head || f.original_name === head))
    if (!matched) {
      throw new ProductsError('asset-file-not-found', `referenced file not found on asset ${asset.id}: ${head}`)
    }
    return {
      source: 'asset-ref',
      asset_ref: {
        asset_id: asset.id,
        file_id: matched.id,
        ...(tail ? { sub_path: tail } : {}),
      },
      original_name: tail ? tail.split('/').pop() : (matched.original_name || head),
    }
  }

  async function resolveProductMediaRefs(rawMedia) {
    if (!Array.isArray(rawMedia)) return rawMedia
    const resolver = getMediaResolver()
    const out = []
    for (const item of rawMedia) {
      if (isAssetRefItem(item)) {
        const container = item.asset_ref && typeof item.asset_ref === 'object' ? item.asset_ref : item
        const normalizedSub = container.sub_path ? normalizeSubPath(container.sub_path) : ''
        if (normalizedSub === null) {
          throw new ProductsError('media-invalid', 'asset_ref.sub_path must be a safe relative POSIX path')
        }
        out.push({
          ...(typeof item.id === 'string' && item.id ? { id: item.id } : {}),
          source: 'asset-ref',
          asset_ref: {
            asset_id: String(container.asset_id || '').trim(),
            ...(container.file_id ? { file_id: String(container.file_id).trim() } : {}),
            ...(normalizedSub ? { sub_path: normalizedSub } : {}),
          },
          ...(typeof item.original_name === 'string' && item.original_name ? { original_name: item.original_name } : {}),
        })
        continue
      }
      const candidate = typeof item === 'string'
        ? item.trim()
        : (item && typeof item === 'object' ? String(item.real_path ?? item.path ?? '').trim() : '')
      if (candidate) {
        const linked = resolveAssetVirtualRef(candidate)
        if (linked) {
          out.push(linked)
          continue
        }
      }
      if (candidate && /^(?:@|rival:|\/omnimux-workflow\/|\/omnimux\/api\/media\/file\?)/i.test(candidate)) {
        if (!resolver || typeof resolver.resolveReference !== 'function') {
          throw new ProductsError('media-path-invalid', 'mediaResolver is unavailable to resolve virtual reference')
        }
        const res = await resolver.resolveReference(candidate)
        const resolvedPath = res?.ok && typeof res.path === 'string'
          ? res.path
          : (res?.reason === 'not-managed' && typeof res.unwrappedPath === 'string' ? res.unwrappedPath : '')
        if (!resolvedPath) {
          throw new ProductsError('media-path-unavailable', res?.message || 'failed to resolve media reference')
        }
        out.push(typeof item === 'string' ? resolvedPath : { ...item, real_path: resolvedPath, path: resolvedPath })
      } else {
        out.push(item)
      }
    }
    return out
  }

  async function copyMediaWithRollback(rawMedia) {
    const resolved = await resolveProductMediaRefs(rawMedia)
    const canonicalMediaDir = paths.mediaDir
      ? await realpath(paths.mediaDir).catch(() => resolve(paths.mediaDir))
      : ''
    const beforeManaged = new Set()
    if (Array.isArray(resolved) && paths.mediaDir) {
      for (const item of resolved) {
        if (isAssetRefItem(item)) continue
        const rawPath = typeof item === 'string'
          ? item.trim()
          : (typeof item?.real_path === 'string' ? item.real_path.trim() : (typeof item?.path === 'string' ? item.path.trim() : ''))
        if (!rawPath) continue
        if (isManagedMediaPath(rawPath, paths.mediaDir) || isManagedMediaPath(rawPath, canonicalMediaDir)) {
          beforeManaged.add(resolve(rawPath))
        }
      }
    }
    const copied = await copyProductMediaList(resolved, {
      mediaDir: paths.mediaDir,
      trustedRoot: paths.trustedRoot,
    })
    const newlyCopied = Array.isArray(copied)
      ? copied.filter((entry) => !isAssetRefItem(entry) && entry?.real_path && !beforeManaged.has(resolve(entry.real_path)))
      : []
    return { media: copied, newlyCopied }
  }

  function assertCoverMediaIdInList(coverMediaId, mediaList) {
    const targetCoverId = coverMediaId.trim()
    if (!mediaList.some((m) => m.id === targetCoverId)) {
      const validIds = mediaList.map((m) => m.id)
      throw new ProductsError(
        'cover-media-not-found',
        validIds.length === 0
          ? `cover_media_id "${targetCoverId}" not found; product has no media`
          : `cover_media_id "${targetCoverId}" not found; available ids: ${validIds.join(', ')}`,
      )
    }
    return targetCoverId
  }

  ctx.tools.register({
    name: 'products_import_from_link',
    description:
      'Parse a product/brand URL via headlessSkill, extracting copy, 6-module brand_strategy, and desktop/mobile screenshots (digital) or product images (physical). Defaults to mode="draft" (no DB write). Use mode="create" or "update" (omit url to retry import_failed id) with optional overrides.',
    parameters: objectParams({
      url: { type: 'string', description: 'http(s) URL; optional only when mode="update" retries stored link' },
      kind: { type: 'string', enum: [...PRODUCT_KINDS], description: 'physical or digital hint' },
      mode: { type: 'string', enum: [...IMPORT_MODES], description: 'draft (default), create, or update' },
      id: { type: 'string', description: 'Target id/handle/@产品/{name} for mode="update"' },
      merge_strategy: { type: 'string', enum: [...MERGE_STRATEGIES], description: 'update mode: fill_empty (default) or overwrite' },
      language: { type: 'string', description: 'Target language hint' },
      model: { type: 'string', description: 'Optional headlessSkill model override' },
      overrides: { type: 'object', additionalProperties: true, description: 'Field corrections applied before create/update' },
    }),
    output: jsonOut,
    async execute(args, exec) {
      const safe = asPlainObject(args) ?? {}
      const mode = safe.mode === undefined ? 'draft' : String(safe.mode).trim()
      if (!IMPORT_MODES.includes(mode)) {
        throw new ProductsError('mode-invalid', `mode must be one of: ${IMPORT_MODES.join(', ')}`)
      }
      if (safe.kind !== undefined && !PRODUCT_KINDS.includes(safe.kind)) {
        throw new ProductsError('kind-invalid', `kind must be one of: ${PRODUCT_KINDS.join(', ')}`)
      }
      const mergeStrategy = safe.merge_strategy === undefined ? 'fill_empty' : String(safe.merge_strategy).trim()
      if (!MERGE_STRATEGIES.includes(mergeStrategy)) {
        throw new ProductsError('merge-strategy-invalid', `merge_strategy must be one of: ${MERGE_STRATEGIES.join(', ')}`)
      }
      const overrides = safe.overrides === undefined ? {} : asPlainObject(safe.overrides)
      if (!overrides) {
        throw new ProductsError('invalid-overrides', 'overrides must be a plain object')
      }
      if (Object.prototype.hasOwnProperty.call(overrides, 'brand_strategy') && overrides.brand_strategy !== null) {
        assertKnownBrandStrategyKeys(overrides.brand_strategy)
      }

      let existing = null
      let targetUrl = typeof safe.url === 'string' ? safe.url.trim() : ''
      let targetKind = safe.kind
      if (mode === 'update') {
        const id = typeof safe.id === 'string' ? safe.id.trim() : ''
        if (!id) throw new ProductsError('id-required', 'mode="update" requires target product id, handle, or @产品/{name}')
        existing = library.get(id)
        if (!existing) throw new ProductsError('product-not-found', `no product ${id}`)
        if (!targetUrl) targetUrl = String(existing.link || '').trim()
        if (!targetKind) targetKind = existing.kind === 'digital' ? 'digital' : 'physical'
      }

      const normalizedUrl = normalizeImportUrl(targetUrl)
      if (!normalizedUrl) {
        throw new LinkImportError('invalid-url', 'url must be a valid http or https URL')
      }

      const draft = await runImportFromUrl({
        url: normalizedUrl,
        ...(targetKind ? { kind: targetKind } : {}),
        model: typeof safe.model === 'string' ? safe.model : undefined,
        language: typeof safe.language === 'string' ? safe.language : undefined,
        hub,
        signal: exec?.signal,
      })
      drafts.register(draft?.media)

      if (mode === 'draft') {
        return stripUndefined({
          mode: 'draft',
          draft,
          next_step: 'Review draft fields, brand_strategy, and media; save via products_create/products_update or re-run with mode="create"/"update" and overrides.',
        })
      }

      const parsedMedia = Array.isArray(draft?.media) ? draft.media : []
      const parsedKind = draft?.kind === 'digital' ? 'digital' : (targetKind === 'digital' ? 'digital' : 'physical')

      if (mode === 'create') {
        const nameCandidate = typeof overrides.name === 'string' && overrides.name.trim()
          ? overrides.name.trim()
          : (typeof draft?.name === 'string' && draft.name.trim() ? draft.name.trim() : '')
        /** @type {Record<string, unknown>} */
        const createInput = {
          name: nameCandidate,
          kind: overrides.kind ?? parsedKind,
          link: typeof overrides.link === 'string' && overrides.link.trim()
            ? overrides.link.trim()
            : (typeof draft?.link === 'string' && draft.link.trim() ? draft.link.trim() : normalizedUrl),
          requireContent: true,
        }
        for (const key of TEXT_PATCH_KEYS) {
          if (key === 'link') continue
          const val = overrides[key] !== undefined ? overrides[key] : draft?.[key]
          if (typeof val === 'string' && val.trim()) createInput[key] = val.trim()
        }
        if (overrides.categories !== undefined) {
          createInput.categories = overrides.categories
        } else if (Array.isArray(draft?.categories) && draft.categories.length > 0) {
          createInput.categories = draft.categories
        }
        if (overrides.language !== undefined) {
          createInput.language = overrides.language
        }
        if (Object.prototype.hasOwnProperty.call(overrides, 'brand_strategy')) {
          createInput.brand_strategy = overrides.brand_strategy === null
            ? null
            : mergeBrandStrategy(draft?.brand_strategy ?? null, overrides.brand_strategy)
        } else if (draft?.brand_strategy) {
          createInput.brand_strategy = draft.brand_strategy
        }
        const mediaSource = overrides.media !== undefined ? overrides.media : parsedMedia
        /** @type {Array<{ real_path: string }>} */
        let newlyCopied = []
        let product
        try {
          if (Array.isArray(mediaSource) && mediaSource.length > 0) {
            const copiedRes = await copyMediaWithRollback(mediaSource)
            createInput.media = copiedRes.media
            newlyCopied = copiedRes.newlyCopied
            if (typeof overrides.cover_media_id === 'string' && overrides.cover_media_id.trim()) {
              createInput.cover_media_id = assertCoverMediaIdInList(overrides.cover_media_id, createInput.media)
            } else if (overrides.media === undefined && typeof draft?.cover_media_id === 'string' && draft.cover_media_id) {
              const origIdx = parsedMedia.findIndex((m) => m?.id === draft.cover_media_id)
              if (origIdx >= 0 && createInput.media[origIdx]?.id) {
                createInput.cover_media_id = createInput.media[origIdx].id
              }
            }
          } else if (typeof overrides.cover_media_id === 'string' && overrides.cover_media_id.trim()) {
            assertCoverMediaIdInList(overrides.cover_media_id, [])
          }
          product = library.add(createInput)
        } catch (err) {
          if (newlyCopied.length > 0) {
            await cleanupRemovedManagedMedia(newlyCopied, { mediaDir: paths.mediaDir, trustedRoot: paths.trustedRoot })
          }
          throw err
        }
        return stripUndefined({
          mode: 'create',
          product,
          analysis: draft?.analysis ?? null,
          screenshots: draft?.screenshots ?? null,
        })
      }

      // mode === 'update' (also retries import_failed records)
      /** @type {Record<string, unknown>} */
      const patch = {
        status: 'active',
        import_error: '',
        import_started_at: null,
        link: typeof overrides.link === 'string' && overrides.link.trim()
          ? overrides.link.trim()
          : (typeof draft?.link === 'string' && draft.link.trim() ? draft.link.trim() : normalizedUrl),
      }
      if (typeof overrides.name === 'string' && overrides.name.trim()) {
        patch.name = overrides.name.trim()
      } else if (mergeStrategy === 'overwrite' && typeof draft?.name === 'string' && draft.name.trim()) {
        patch.name = draft.name.trim()
      }
      if (overrides.kind !== undefined) patch.kind = overrides.kind
      else if (mergeStrategy === 'overwrite' || existing.status === 'import_failed') patch.kind = parsedKind

      for (const key of TEXT_PATCH_KEYS) {
        if (key === 'link') continue
        if (overrides[key] !== undefined) {
          patch[key] = overrides[key]
        } else if (typeof draft?.[key] === 'string' && draft[key].trim()) {
          if (mergeStrategy === 'overwrite' || !String(existing[key] || '').trim()) {
            patch[key] = draft[key].trim()
          }
        }
      }
      if (overrides.categories !== undefined) {
        patch.categories = overrides.categories
      } else if (Array.isArray(draft?.categories) && draft.categories.length > 0) {
        if (mergeStrategy === 'overwrite' || !Array.isArray(existing.categories) || existing.categories.length === 0) {
          patch.categories = draft.categories
        }
      }
      if (overrides.language !== undefined) patch.language = overrides.language

      if (Object.hasOwn(overrides, 'brand_strategy')) {
        if (overrides.brand_strategy === null) {
          patch.brand_strategy = null
        } else {
          const baseStrategy = mergeStrategy === 'overwrite'
            ? (draft?.brand_strategy ?? null)
            : fillEmptyBrandStrategy(existing.brand_strategy, draft?.brand_strategy ?? null)
          patch.brand_strategy = mergeBrandStrategy(baseStrategy, overrides.brand_strategy)
        }
      } else if (draft?.brand_strategy) {
        patch.brand_strategy = mergeStrategy === 'overwrite'
          ? draft.brand_strategy
          : fillEmptyBrandStrategy(existing.brand_strategy, draft.brand_strategy)
      }

      const incomingRaw = overrides.media !== undefined ? overrides.media : parsedMedia
      /** @type {Array<{ real_path: string }>} */
      let newlyCopied = []
      let product
      try {
        const existingMedia = Array.isArray(existing.media) ? existing.media : []
        let resultingMedia = existingMedia
        if (Array.isArray(incomingRaw) && incomingRaw.length > 0) {
          const copiedRes = await copyMediaWithRollback(incomingRaw)
          const copiedIncoming = copiedRes.media
          newlyCopied = copiedRes.newlyCopied
          const seenKeys = new Set(existingMedia.map(mediaIdentityKey).filter(Boolean))
          const appended = copiedIncoming.filter((m) => {
            const key = mediaIdentityKey(m)
            if (!key || seenKeys.has(key)) return false
            seenKeys.add(key)
            return true
          })
          if (appended.length > 0) {
            patch.media = [...existingMedia, ...appended]
          }
          resultingMedia = Array.isArray(patch.media) ? patch.media : existingMedia
          if (typeof overrides.cover_media_id === 'string' && overrides.cover_media_id.trim()) {
            patch.cover_media_id = assertCoverMediaIdInList(overrides.cover_media_id, resultingMedia)
          } else if (mergeStrategy === 'overwrite' && overrides.media === undefined && typeof draft?.cover_media_id === 'string' && draft.cover_media_id) {
            const origIdx = parsedMedia.findIndex((m) => m?.id === draft.cover_media_id)
            const targetPath = origIdx >= 0 ? copiedIncoming[origIdx]?.real_path : ''
            const matched = targetPath ? resultingMedia.find((m) => m.real_path === targetPath) : null
            if (matched?.id) patch.cover_media_id = matched.id
          } else if (existing.cover_media_id && resultingMedia.some((m) => m.id === existing.cover_media_id)) {
            patch.cover_media_id = existing.cover_media_id
          }
        } else if (typeof overrides.cover_media_id === 'string' && overrides.cover_media_id.trim()) {
          patch.cover_media_id = assertCoverMediaIdInList(overrides.cover_media_id, resultingMedia)
        }
        product = library.update(existing.id, patch)
      } catch (err) {
        if (newlyCopied.length > 0) {
          await cleanupRemovedManagedMedia(newlyCopied, { mediaDir: paths.mediaDir, trustedRoot: paths.trustedRoot })
        }
        throw err
      }
      return stripUndefined({
        mode: 'update',
        product,
        analysis: draft?.analysis ?? null,
        screenshots: draft?.screenshots ?? null,
      })
    },
  })

  ctx.tools.register({
    name: 'products_create',
    description:
      'Create product (text<=4000; physical needs selling_points/description; digital needs link/brand_strategy/selling_points/description, no price/sku/promo). Use products_import_from_link to fetch URLs.',
    parameters: objectParams({
      name: { type: 'string', required: true, description: '1-40 chars, no slash' },
      ...COPY_FIELDS,
    }),
    output: jsonOut,
    async execute(args) {
      const safe = asPlainObject(args) ?? {}
      if (Object.hasOwn(safe, 'brand_strategy') && safe.brand_strategy !== null) {
        assertKnownBrandStrategyKeys(safe.brand_strategy)
      }
      /** @type {Array<{ real_path: string }>} */
      let newlyCopied = []
      let product
      try {
        let nextArgs = safe
        if (safe.media !== undefined) {
          const copiedRes = await copyMediaWithRollback(safe.media)
          newlyCopied = copiedRes.newlyCopied
          nextArgs = { ...safe, media: copiedRes.media }
        }
        product = library.add({ ...nextArgs, requireContent: true })
      } catch (err) {
        if (newlyCopied.length > 0) {
          await cleanupRemovedManagedMedia(newlyCopied, { mediaDir: paths.mediaDir, trustedRoot: paths.trustedRoot })
        }
        throw err
      }
      return { product }
    },
  })

  ctx.tools.register({
    name: 'products_update',
    description:
      'Update product by id/handle/@产品/{name}. Merges brand_strategy (replace overwrites, null clears). Supports add_media/remove_media_ids/cover_index.',
    parameters: objectParams({
      id: { type: 'string', required: true, description: 'id/handle/@产品/{name}' },
      name: { type: 'string', description: '1-40 chars, no slash' },
      ...COPY_FIELDS,
      brand_strategy_mode: { type: 'string', enum: [...STRATEGY_MODES] },
      add_media: { type: 'array', items: { type: 'object', additionalProperties: true }, description: 'same shape as media' },
      remove_media_ids: { type: 'array', items: { type: 'string' } },
      cover_index: { type: 'integer', description: '0-based' },
    }),
    output: jsonOut,
    async execute(args) {
      const safe = asPlainObject(args) ?? {}
      const id = typeof safe.id === 'string' ? safe.id : ''
      const existing = library.get(id)
      if (!existing) throw new ProductsError('product-not-found', `no product ${id}`)

      const strategyMode = safe.brand_strategy_mode === undefined ? 'merge' : String(safe.brand_strategy_mode).trim()
      if (!STRATEGY_MODES.includes(strategyMode)) {
        throw new ProductsError('brand-strategy-mode-invalid', `brand_strategy_mode must be one of: ${STRATEGY_MODES.join(', ')}`)
      }

      const hasFullMedia = safe.media !== undefined
      const hasAddMedia = safe.add_media !== undefined
      const hasRemoveMedia = safe.remove_media_ids !== undefined
      if (hasFullMedia && (hasAddMedia || hasRemoveMedia)) {
        throw new ProductsError('media-invalid', 'use either full media replacement or incremental add_media/remove_media_ids, not both')
      }
      if (safe.cover_index !== undefined && typeof safe.cover_media_id === 'string' && safe.cover_media_id.trim()) {
        throw new ProductsError('cover-invalid', 'specify either cover_media_id or cover_index, not both')
      }

      /** @type {Record<string, unknown>} */
      const patch = {}
      for (const [key, value] of Object.entries(safe)) {
        if (['id', 'brand_strategy_mode', 'add_media', 'remove_media_ids', 'cover_index'].includes(key) || value === undefined) continue
        patch[key] = value
      }

      if (Object.hasOwn(patch, 'brand_strategy')) {
        if (patch.brand_strategy === null) {
          patch.brand_strategy = null
        } else {
          assertKnownBrandStrategyKeys(patch.brand_strategy)
          if (strategyMode !== 'replace' && existing.brand_strategy) {
            patch.brand_strategy = mergeBrandStrategy(existing.brand_strategy, patch.brand_strategy)
          }
        }
      }

      /** @type {Array<{ real_path: string }>} */
      let removedMediaRows = []
      /** @type {Array<{ real_path: string }>} */
      let newlyCopied = []
      const existingMedia = Array.isArray(existing.media) ? existing.media : []
      let resultingMedia = existingMedia
      let product

      try {
        if (hasFullMedia) {
          const copiedRes = await copyMediaWithRollback(patch.media)
          const nextMedia = copiedRes.media
          newlyCopied = copiedRes.newlyCopied
          patch.media = nextMedia
          resultingMedia = nextMedia
          const nextKeys = new Set(nextMedia.map(mediaIdentityKey).filter(Boolean))
          removedMediaRows = existingMedia.filter((m) => !isAssetRefItem(m) && !nextKeys.has(mediaIdentityKey(m)))
          if (patch.cover_media_id === undefined && existing.cover_media_id && nextMedia.some((m) => m.id === existing.cover_media_id)) {
            patch.cover_media_id = existing.cover_media_id
          }
        } else if (hasAddMedia || hasRemoveMedia) {
          const removeSet = new Set(
            Array.isArray(safe.remove_media_ids)
              ? safe.remove_media_ids.filter((item) => typeof item === 'string' && item.trim()).map((item) => item.trim())
              : [],
          )
          if (hasRemoveMedia && !Array.isArray(safe.remove_media_ids)) {
            throw new ProductsError('media-invalid', 'remove_media_ids must be an array of strings')
          }
          const kept = existingMedia.filter((m) => !removeSet.has(m.id))
          removedMediaRows = existingMedia.filter((m) => removeSet.has(m.id) && !isAssetRefItem(m))
          const seenKeys = new Set(kept.map(mediaIdentityKey).filter(Boolean))
          const added = []
          if (hasAddMedia) {
            if (!Array.isArray(safe.add_media)) {
              throw new ProductsError('media-invalid', 'add_media must be an array')
            }
            const copiedRes = await copyMediaWithRollback(safe.add_media)
            newlyCopied = copiedRes.newlyCopied
            for (const item of copiedRes.media) {
              const key = mediaIdentityKey(item)
              if (!key || !seenKeys.has(key)) {
                if (key) seenKeys.add(key)
                added.push(item)
              }
            }
          }
          resultingMedia = [...kept, ...added]
          patch.media = resultingMedia
          if (patch.cover_media_id === undefined && existing.cover_media_id && resultingMedia.some((m) => m.id === existing.cover_media_id)) {
            patch.cover_media_id = existing.cover_media_id
          }
        }

        if (safe.cover_index !== undefined) {
          if (!Number.isInteger(safe.cover_index) || safe.cover_index < 0 || safe.cover_index >= resultingMedia.length) {
            throw new ProductsError(
              'cover-index-invalid',
              resultingMedia.length === 0
                ? 'product has no media; cannot set cover_index'
                : `cover_index must be an integer in 0..${resultingMedia.length - 1} (got ${String(safe.cover_index)})`,
            )
          }
          const targetEntry = resultingMedia[safe.cover_index]
          const targetId = typeof targetEntry?.id === 'string' && targetEntry.id.trim()
            ? targetEntry.id.trim()
            : `med_${randomUUID().replace(/-/g, '').slice(0, 8)}`
          if (targetEntry?.id !== targetId) {
            resultingMedia = resultingMedia.map((item, idx) => (
              idx === safe.cover_index ? { ...item, id: targetId } : item
            ))
            patch.media = resultingMedia
          }
          patch.cover_media_id = targetId
        } else if (typeof patch.cover_media_id === 'string' && patch.cover_media_id.trim()) {
          patch.cover_media_id = assertCoverMediaIdInList(patch.cover_media_id, resultingMedia)
        }

        product = library.update(existing.id, patch)
      } catch (err) {
        if (newlyCopied.length > 0) {
          await cleanupRemovedManagedMedia(newlyCopied, { mediaDir: paths.mediaDir, trustedRoot: paths.trustedRoot })
        }
        throw err
      }
      if (removedMediaRows.length > 0) {
        await cleanupRemovedManagedMedia(removedMediaRows, { mediaDir: paths.mediaDir, trustedRoot: paths.trustedRoot })
      }
      return { product }
    },
  })

  ctx.tools.register({
    name: 'products_delete',
    description:
      'Delete a product from the library and clean up its managed media copies. Destructive action requiring confirm=true.',
    parameters: objectParams({
      id: { type: 'string', required: true, description: 'Product id (prd_…), handle, or @产品/{name}' },
      confirm: {
        type: 'boolean',
        required: true,
        description: 'Must be true to confirm permanent deletion of the product record',
      },
    }),
    output: jsonOut,
    async execute(args) {
      const safe = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
      if (safe.confirm !== true) {
        throw new ProductsError('confirmation-required', 'products_delete is destructive; confirm must be explicitly true')
      }
      const id = typeof safe.id === 'string' ? safe.id : ''
      const { raw, trashedId } = await moveProductToTrash({
        assetTrash: ctx.get?.('assetTrash'),
        library,
        paths,
        id,
      })
      return { ok: true, id: raw.id, deleted: true, trashedId }
    },
  })

  ctx.tools.register({
    name: 'products_topics',
    description: 'Topics: list/get; keyword edits with revision; generate from brief (1–5); research public brief; adopt only on explicit user choice.',
    parameters: objectParams({
      id: { type: 'string', required: true },
      action: { type: 'string', enum: ['list', 'get', 'keyword', 'generate', 'research', 'adopt'], required: true },
      brief: { type: 'string' },
      count: { type: 'integer' },
      offline: { type: 'boolean' },
      offset: { type: 'integer' },
      keywordId: { type: 'string' },
      term: { type: 'string' },
      archived: { type: 'boolean' },
      topicId: { type: 'string' },
      adopted: { type: 'boolean' },
      expectedRevision: { type: 'integer' },
    }),
    output: jsonOut,
    async execute(args, exec) {
      const safe = asPlainObject(args) ?? {}
      return topicService.fromAgent(safe.id, safe, exec)
    },
  })

  registerProductImportActionCard(ctx, {
    library,
    paths,
    resolveProductMediaRefs,
  })
}

/** Test helper: the live tool names, in register order. */
export const PRODUCT_TOOL_NAMES = Object.freeze([
  'products_list',
  'products_search',
  'products_get',
  'products_read_media',
  'products_import_from_link',
  'products_create',
  'products_update',
  'products_delete',
  'products_topics',
])
