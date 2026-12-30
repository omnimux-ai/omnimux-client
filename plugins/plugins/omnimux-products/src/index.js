import { createProductsDispatcher, registerProductsRoutes } from './http-routes.js'
import { importProductFromUrl } from './link-importer.js'
import { createLibraryStore, listViewOf, ProductsError } from './library.js'
import { cleanupRemovedManagedMedia, copyProductMediaList, isAssetRefItem } from './local-media-ingest.js'
import { moveProductToTrash, registerProductsTrashRestorer } from './trash.js'
import { createProductMediaProvider, resolveProductManagedMedia } from './media-provider.js'
import { normalizeSubPath } from './media-types.js'
import { resolveProductsPaths } from './paths.js'
import { persistProductImages } from './product-images.js'
import { registerProductsSkills } from './products-skills.js'
import { registerProductImportActionCard } from './action-card.js'
import { captureSiteScreenshots } from './site-shots.js'
import { JSON_TOOL_OUTPUT as jsonOut, createDomainGatedPromptText, objectParams } from '../lib/host-kit.js'

export const name = 'omnimux-products'
export const inject = ['tools', 'systemPrompt']

const PRODUCTS_PROMPT = `This workspace may use the OmniMux product library (omnimux-products).
Prefer products_search / products_list before inventing a sellable item. Cite as @产品/{name} (example: @产品/某防晒). Include selling_points when you mention a product.
Each product is a named sellable object (name + selling copy + optional cover and multi-format materials: files, folders, text, image, video, audio, documents). Product media supports linking local Asset Library items via reference index ({ source: 'asset-ref', asset_ref: { asset_id, file_id?, sub_path? } } or @asset/... / @角色/... refs) without copying files — reading a product tracks linked assets live. Default context is the cover image plus copy — call products_read_media only when you need the full gallery or linked asset folder entries. Do not dump every product image into context.
products_create requires a legal name. Physical goods also need selling_points or description. Digital goods (kind=digital) need link or brand_strategy or selling_points or description — do not fill SKU/price/promotion for digital; those are physical fields. Page forms can import a landing page into the form (the dialog link bar); Agent/skills may also fill link and strategy.
products_update may patch fields; rename uses the same handle rule and 409s on duplicates. Omit brand_strategy to keep the stored strategy; send null to clear it.
products_delete deletes a record (requires confirm=true) and cleans up managed media copies while leaving external user originals and linked Asset Library items untouched.
Never modify, move, or delete a file under a product real_path or linked asset. Do not treat the library as a workspace cwd. After creating or updating, tell the user they can see the row on the 资产库 page.`

const COPY_FIELDS = {
  kind: {
    type: 'string',
    enum: ['physical', 'digital'],
    description: 'Product kind. Omit on create to default to physical.',
  },
  description: { type: 'string', description: 'Longer product description (max 4000 chars)' },
  selling_points: { type: 'string', description: 'How to sell this product (max 4000 chars)' },
  target_audience: { type: 'string', description: 'Who this is for (max 4000 chars)' },
  brand: { type: 'string', description: 'Brand name (max 4000 chars)' },
  features: { type: 'string', description: 'Feature copy (max 4000 chars)' },
  price: { type: 'string', description: 'Free-text price (max 4000 chars)' },
  sku: { type: 'string', description: 'SKU / item code (max 4000 chars)' },
  promotion: { type: 'string', description: 'Promo copy (max 4000 chars)' },
  categories: {
    type: 'array',
    items: { type: 'string' },
    description: 'Up to 5 free tags',
  },
  language: { type: 'string', description: 'Language hint; default auto' },
  link: { type: 'string', description: 'Store URL; stored, never fetched in P0' },
  media: {
    type: 'array',
    items: {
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
        asset_id: { type: 'string' },
        file_id: { type: 'string' },
        sub_path: { type: 'string' },
        real_path: { type: 'string' },
        path: { type: 'string' },
        original_name: { type: 'string' },
      },
      additionalProperties: true,
    },
    description: 'Local files/folders (text, image, video, audio, documents) copied to managed storage, or Asset Library reference indexes ({ source: "asset-ref", asset_ref: { asset_id, file_id?, sub_path? } }, asset_id, or @asset/... / @角色/... virtual refs) stored without copying and tracked live on read.',
  },
  cover_media_id: { type: 'string', description: 'Visible media id to use as cover' },
  brand_strategy: {
    oneOf: [
      { type: 'object', additionalProperties: true },
      { type: 'null' },
    ],
    description: 'Optional brand strategy object. Null clears. Unknown keys are dropped. Empty object stores null.',
  },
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
  const dispatcher = createProductsDispatcher({
    library,
    ctx,
    getService: (name) => ctx.get?.(name),
    // 草稿媒体登记表要落在这个媒体目录内才算合法（创建态图片只读预览）。
    paths,
    importFromUrl: (args) => importProductFromUrl({
      ...args,
      paths,
      captureScreenshots: captureSiteScreenshots,
      persistProductImages,
    }),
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
      'List OmniMux products. Optional search over name/handle/brand/selling_points/sku. Returns cover path + media_count, not the full gallery. Read-only. Data lives under $DSH_HOME/omnimux/products.',
    parameters: objectParams({
      query: { type: 'string', description: 'Optional case-insensitive substring' },
    }),
    output: jsonOut,
    async execute(args) {
      const safe = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
      const query = typeof safe.query === 'string' && safe.query.trim() !== '' ? safe.query.trim() : ''
      return { products: library.list(query ? { query } : {}).map(listViewOf) }
    },
  })

  ctx.tools.register({
    name: 'products_search',
    description:
      'Search products by name, handle, brand, selling_points, target_audience, sku, or categories. Missing disk paths are omitted from cover/media.',
    parameters: objectParams({
      query: { type: 'string', required: true, description: 'Case-insensitive substring' },
    }),
    output: jsonOut,
    async execute(args) {
      const safe = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
      const query = typeof safe.query === 'string' ? safe.query : ''
      return { products: library.list({ query }).map(listViewOf) }
    },
  })

  ctx.tools.register({
    name: 'products_get',
    description:
      'Get one product by id (prd_…) or handle, including copy fields, currently visible media, kind, and brand_strategy when persisted.',
    parameters: objectParams({
      id: { type: 'string', required: true, description: 'Product id (prd_…) or handle' },
    }),
    output: jsonOut,
    async execute(args) {
      const safe = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
      const id = typeof safe.id === 'string' ? safe.id : ''
      const product = library.getView(id)
      if (!product) throw new ProductsError('product-not-found', `no product ${id}`)
      return { product }
    },
  })

  ctx.tools.register({
    name: 'products_read_media',
    description:
      'Return the full visible media set for one product (id or handle). Fails wholly if the product is missing — never returns a half package.',
    parameters: objectParams({
      id: { type: 'string', required: true, description: 'Product id (prd_…) or handle' },
    }),
    output: jsonOut,
    async execute(args) {
      const safe = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
      const id = typeof safe.id === 'string' ? safe.id : ''
      const product = library.getView(id)
      if (!product) throw new ProductsError('product-not-found', `no product ${id}`)
      return { product, media: product.media }
    },
  })

  const ASSET_VIRTUAL_TYPE_BY_PREFIX = Object.freeze({
    '@角色/': 'character',
    '@场景/': 'scene',
    '@风格包/': 'style',
    '@道具/': 'prop',
    '@知识包/': 'knowledge',
    '@自定义/': 'custom',
  })
  const ASSET_VIRTUAL_PREFIXES = [
    '@asset/', '@assets/', '@materials/assets/', 'asset:',
    ...Object.keys(ASSET_VIRTUAL_TYPE_BY_PREFIX),
  ]

  function resolveAssetVirtualRef(candidate) {
    const prefix = ASSET_VIRTUAL_PREFIXES.find((p) => candidate.startsWith(p))
    if (!prefix) return null
    const expectedType = ASSET_VIRTUAL_TYPE_BY_PREFIX[prefix] || ''
    const assetLib = getAssetLibrary()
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

  ctx.tools.register({
    name: 'products_create',
    description:
      'Create a product in library.json. Physical: name + selling_points/description. Digital: name + link/brand_strategy/selling_points/description (no SKU/price/promotion). source=manual. Duplicate handle -> name-conflict. Copies external media into managed storage.',
    parameters: objectParams({
      name: { type: 'string', required: true, description: 'Display name, 1–40 characters, no slash' },
      ...COPY_FIELDS,
    }),
    output: jsonOut,
    async execute(args) {
      const safe = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
      const nextArgs = safe.media !== undefined
        ? { ...safe, media: await copyProductMediaList(await resolveProductMediaRefs(safe.media), { mediaDir: paths.mediaDir, trustedRoot: paths.trustedRoot }) }
        : safe
      const product = library.add({ ...nextArgs, requireContent: true })
      return { product }
    },
  })

  ctx.tools.register({
    name: 'products_update',
    description:
      'Partial-update a product by id or handle. Rename uses handle rule (409 on conflict). Copies new external media into managed storage.',
    parameters: objectParams({
      id: { type: 'string', required: true, description: 'Product id (prd_…) or handle' },
      name: { type: 'string', description: 'New display name (1-40 chars, no slash)' },
      ...COPY_FIELDS,
    }),
    output: jsonOut,
    async execute(args) {
      const safe = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
      const id = typeof safe.id === 'string' ? safe.id : ''
      /** @type {Record<string, unknown>} */
      const patch = {}
      for (const [key, value] of Object.entries(safe)) {
        if (key === 'id' || value === undefined) continue
        patch[key] = value
      }
      if (patch.media !== undefined) {
        patch.media = await copyProductMediaList(await resolveProductMediaRefs(patch.media), { mediaDir: paths.mediaDir, trustedRoot: paths.trustedRoot })
      }
      const product = library.update(id, patch)
      return { product }
    },
  })

  ctx.tools.register({
    name: 'products_delete',
    description:
      'Delete a product from the library and clean up its managed media copies. Destructive action requiring confirm=true.',
    parameters: objectParams({
      id: { type: 'string', required: true, description: 'Product id (prd_…) or handle' },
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
      library.remove(raw.id)
      if (raw.media?.length) {
        await cleanupRemovedManagedMedia(raw.media, { mediaDir: paths.mediaDir, trustedRoot: paths.trustedRoot })
      }
      return { ok: true, id: raw.id, deleted: true, trashedId }
    },
  })

  registerProductImportActionCard(ctx, {
    library,
    paths,
    resolveProductMediaRefs,
  })
}

/** Test helper: the seven live tool names, in register order. */
export const PRODUCT_TOOL_NAMES = Object.freeze([
  'products_list',
  'products_search',
  'products_get',
  'products_read_media',
  'products_create',
  'products_update',
  'products_delete',
])
