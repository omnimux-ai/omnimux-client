import { createProductsDispatcher, registerProductsRoutes } from './http-routes.js'
import { importProductFromUrl } from './link-importer.js'
import { createLibraryStore, listViewOf, ProductsError } from './library.js'
import { cleanupRemovedManagedMedia, copyProductMediaList } from './local-media-ingest.js'
import { moveProductToTrash, registerProductsTrashRestorer } from './trash.js'
import { createProductMediaProvider, resolveProductManagedMedia } from './media-provider.js'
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
Each product is a named sellable object (name + selling copy + optional path-referenced cover). Default context is the cover image plus copy — call products_read_media only when you need the full gallery. Do not dump every product image into context.
products_create requires a legal name. Physical goods also need selling_points or description. Digital goods (kind=digital) need link or brand_strategy or selling_points or description — do not fill SKU/price/promotion for digital; those are physical fields. Page forms can import a landing page into the form (the dialog link bar); Agent/skills may also fill link and strategy.
products_update may patch fields; rename uses the same handle rule and 409s on duplicates. Omit brand_strategy to keep the stored strategy; send null to clear it.
products_delete deletes a record (requires confirm=true) and cleans up managed media copies while leaving external user originals untouched.
Never modify, move, or delete a file under a product real_path. Do not treat the library as a workspace cwd. After creating or updating, tell the user they can see the row on the 资产库 page.`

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
        real_path: { type: 'string' },
        path: { type: 'string' },
        original_name: { type: 'string' },
      },
      additionalProperties: true,
    },
    description: 'Local file paths or virtual refs. External media is copied into managed storage; missing paths throw.',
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
  const library = createLibraryStore({ paths })
  if (typeof ctx.provide === 'function') {
    ctx.provide('productsLibrary', Object.freeze({
      list: (opts = {}) => library.list(opts).map(listViewOf),
      getView: (idOrHandle) => library.getView(idOrHandle),
      resolveManagedMedia: (refOrPath) => resolveProductManagedMedia({ library, paths }, refOrPath),
    }))
  }

  const mountMediaProvider = (mediaCtx) => {
    const resolver = mediaCtx.mediaResolver ?? mediaCtx.get?.('mediaResolver')
    if (!resolver || typeof resolver.registerProvider !== 'function') return
    const provider = createProductMediaProvider({ library, paths })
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

  async function resolveProductMediaRefs(rawMedia) {
    if (!Array.isArray(rawMedia)) return rawMedia
    const resolver = ctx.get?.('mediaResolver')
    const out = []
    for (const item of rawMedia) {
      const candidate = typeof item === 'string'
        ? item.trim()
        : (item && typeof item === 'object' ? String(item.real_path ?? item.path ?? '').trim() : '')
      if (candidate && /^(?:@|asset:|rival:|\/omnimux-workflow\/|\/omnimux\/api\/media\/file\?)/i.test(candidate)) {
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
