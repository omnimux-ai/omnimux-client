import { join } from 'node:path'
import { createAssetsDispatcher, registerAssetsRoutes } from './http-routes.js'
import { createImportSources } from './import-sources.js'
import { createArtifactPromoter } from './artifact-promotion.js'
import { createArtifactStore } from './artifacts.js'
import { createCloudCatalog } from './cloud-catalog.js'
import { createLibraryStore } from './library.js'
import { createQuickPromptsStore } from './quick-prompts/store.js'
import { createTextVersionStore } from './text-versions.js'
import { moveLocalAssetToTrash, registerAssetsTrashRestorer } from './trash.js'
import { createMappingStore, AssetsError } from './mappings.js'
import { resolveAssetsPaths } from './paths.js'
import { formatAssetUri, isAssetUri, parseAssetUri, resolveAssetUri, toAssetUri } from './protocol.js'
import { mountGenerationIngest } from './generation-ingest.js'
import { createImageIngest } from './image-ingest.js'
import { createLibraryMediaProvider } from './media-provider.js'
import { resolveAssetLocalVideo, resolveAssetManagedMedia } from './resolve-local-video.js'
import { JSON_TOOL_OUTPUT as jsonOut, createDomainGatedPromptText, objectParams, sanitizeLosslessJson } from '../lib/host-kit.js'

export { formatAssetUri, isAssetUri, parseAssetUri, resolveAssetUri, toAssetUri, createFallbackDefineTool }

export const name = 'omnimux-assets'
export const inject = ['tools', 'systemPrompt']

const ASSETS_PROMPT = `This workspace may use the OmniMux creative asset library (omnimux-assets).
Use assets_list (scope "assets") and assets_search to query both local assets and bundled/cloud public assets (characters, scenes, props, effects, styles, audio, outfits, poses, accessories, furniture, animals, lighting, prompts, and custom categories) unless include_cloud is false.
Use assets_manage_categories to list, create, rename, or delete custom categories (deleting moves assets to uncategorized without deleting files).
For cloud/public assets referenced by cloud id, use assets_cloud_save to download them into the local library.
Each asset is a reusable creative object (name + type + description + materialized files). Cite it as @类型/名称 (example: @角色/林晓, @风格/胶片, @提示词/复刻配方). Missing managed copies are omitted from files.
assets_upload reports produced files; it does not create a typed asset.
Never modify, move, or delete the user's original desktop file.`

/**
 * Lightweight fallback for defineTool when @deepseek-ai/dsh-tools is not available
 * (e.g. offline unit testing in isolated test environments).
 */
function createFallbackDefineTool() {
  class ToolArgsError extends Error {
    constructor(violations) {
      super(`invalid arguments: ${violations.join('; ')}`)
      this.name = 'ToolArgsError'
      this.code = 'INVALID_ARGS'
      this.violations = violations
    }
  }

  return function fallbackDefineTool(options) {
    const { name, description, parameters: rawParams, output, execute } = options
    const parameters = objectParams(rawParams)

    return {
      name,
      description,
      parameters,
      output: {
        schema: output?.schema,
        render: output?.render,
      },
      async execute(args, exec) {
        if (rawParams && typeof rawParams === 'object') {
          const violations = []
          if (args == null || typeof args !== 'object' || Array.isArray(args)) {
            violations.push('arguments must be an object')
          } else {
            for (const key of Object.keys(args)) {
              if (!Object.prototype.hasOwnProperty.call(rawParams, key)) {
                violations.push(`unexpected extra property "${key}"`)
              }
            }
          }
          for (const [key, spec] of Object.entries(rawParams)) {
            if (spec.required && (args == null || typeof args !== 'object' || Array.isArray(args) || args[key] === undefined)) {
              violations.push(`missing required property "${key}"`)
            } else if (args && typeof args === 'object' && !Array.isArray(args) && args[key] !== undefined) {
              const val = args[key]
              if (spec.enum && !spec.enum.includes(val)) {
                violations.push(`"${key}" must be one of: ${spec.enum.join(', ')}`)
              } else if (spec.type === 'string' && typeof val !== 'string') {
                violations.push(`"${key}" must be a string`)
              } else if (spec.type === 'number' && (typeof val !== 'number' || !Number.isFinite(val))) {
                violations.push(`"${key}" must be a number`)
              } else if (spec.type === 'integer' && !Number.isSafeInteger(val)) {
                violations.push(`"${key}" must be an integer`)
              } else if (spec.type === 'boolean' && typeof val !== 'boolean') {
                violations.push(`"${key}" must be a boolean`)
              } else if (spec.type === 'array' && !Array.isArray(val)) {
                violations.push(`"${key}" must be an array`)
              } else if (spec.type === 'object' && (!val || typeof val !== 'object' || Array.isArray(val))) {
                violations.push(`"${key}" must be an object`)
              }
            }
          }
          if (violations.length > 0) {
            throw new ToolArgsError(violations)
          }
        }
        return execute(args, exec)
      },
    }
  }
}

let loadedDefineTool = null
const hostToolsPath = typeof process.env.DSH_TOOLS_PATH === 'string' ? process.env.DSH_TOOLS_PATH.trim() : ''
try {
  const dshTools = await import('@deepseek-ai/dsh-tools')
  loadedDefineTool = dshTools.defineTool
} catch {
  if (hostToolsPath) {
    try {
      const dshTools = await import(hostToolsPath)
      loadedDefineTool = dshTools.defineTool
    } catch {
      // Isolated environment fallback
    }
  }
}

const defaultDefineTool = loadedDefineTool ?? createFallbackDefineTool()

/**
 * @param {{
 *   tools: { register: (tool: object) => unknown },
 *   systemPrompt?: { section: (spec: object) => unknown },
 *   effect?: (fn: () => unknown, label?: string) => unknown,
 *   inject?: (deps: string[], callback: (inner: object) => void) => void,
 * }} ctx
 * @param {{ catalogDir?: string, catalogGatewayUrl?: string, defineTool?: (spec: object) => object }} [config] `catalogDir` points the cloud
 *   catalog at another directory (tests stage in a private copy); unset keeps
 *   the shipped `cloud-catalog/` path.
 */
const VIRTUAL_ASSET_INPUT_RE = /^(?:@|asset:|rival:|\/omnimux-workflow\/|\/omnimux\/api\/media\/file\?)/i

async function resolveSingleAssetInput(raw, ctx) {
  const candidate = typeof raw === 'string' ? raw.trim() : ''
  if (!candidate || !VIRTUAL_ASSET_INPUT_RE.test(candidate)) return raw
  const resolver = ctx.get?.('mediaResolver')
  if (!resolver || typeof resolver.resolveReference !== 'function') {
    if (candidate.startsWith('@')) {
      throw new AssetsError('invalid-ref', 'mediaResolver is unavailable to resolve virtual reference')
    }
    return raw
  }
  const res = await resolver.resolveReference(candidate)
  if (res?.ok && typeof res.path === 'string' && res.path) return res.path
  if (res?.reason === 'not-managed' && typeof res.unwrappedPath === 'string' && res.unwrappedPath) return res.unwrappedPath
  throw new AssetsError('invalid-ref', res?.message || 'failed to resolve virtual asset reference')
}

async function resolveAssetInputFiles(files, ctx) {
  const out = []
  for (const item of files) {
    if (typeof item === 'string') {
      out.push(await resolveSingleAssetInput(item, ctx))
    } else if (item && typeof item === 'object') {
      const target = item.real_path ?? item.path
      if (typeof target === 'string' && VIRTUAL_ASSET_INPUT_RE.test(target.trim())) {
        const resolved = await resolveSingleAssetInput(target, ctx)
        out.push({ ...item, real_path: resolved, path: resolved })
      } else {
        out.push(item)
      }
    } else {
      out.push(item)
    }
  }
  return out
}

export function apply(ctx, config) {
  const defineTool = typeof config?.defineTool === 'function' ? config.defineTool : defaultDefineTool
  const paths = resolveAssetsPaths()
  const mappings = createMappingStore({ paths })
  const artifacts = createArtifactStore({ paths })
  const textVersions = createTextVersionStore({ paths })
  /** @type {ReturnType<typeof createCloudCatalog> | null} */
  let cloud = null
  const getCloudCategories = () => {
    if (!cloud) return null
    try {
      const manifest = cloud.getManifest()
      return manifest && typeof manifest === 'object'
        ? {
            source: typeof manifest.source === 'string' ? manifest.source : 'bundled',
            categories: Array.isArray(manifest.categories) ? manifest.categories : [],
          }
        : null
    } catch (error) {
      if (error instanceof AssetsError && error.code === 'catalog-unavailable') return null
      throw error
    }
  }
  const library = createLibraryStore({
    paths,
    getCloudCategories,
    onRemoveAsset: (assetId) => textVersions.recycleAssetSnapshots(assetId),
  })
  library.migrateMappings(mappings)
  cloud = createCloudCatalog({
    library,
    catalogDir: typeof config?.catalogDir === 'string' ? config.catalogDir : undefined,
    gateway: config?.catalogGatewayUrl ?? (config?.catalogDir ? '' : process.env.OMNIMUX_SITE_URL || 'https://omnimux.ai'),
    trustedRoot: paths.trustedRoot,
    warn: (message, details) => {
      if (typeof ctx.logger?.warn === 'function') ctx.logger.warn(message, details)
      else console.warn('[omnimux-assets] ' + message, details)
    },
    cacheFile: config?.catalogDir ? undefined : join(paths.dir, 'public-catalog.json'),
  })
  // changed 事件的唯一出口：lrev/arev 取自同一对活跃 store，op 区分新建与追加，
  // 载荷形态与 assets_create / assets_update 工具保持一致。
  /**
   * @param {'create' | 'update' | 'delete'} op
   * @param {{ id: string, type?: string }} asset
   */
  const emitChanged = (op, asset) => {
    ctx.get?.('hubEvents')?.emit({
      type: 'omnimux:assets:changed',
      payload: {
        lrev: library.revision(),
        arev: artifacts.revision(),
        op,
        ids: [asset.id],
        assetType: asset?.type || 'custom',
        at: Date.now(),
      },
    })
  }

  const promoter = createArtifactPromoter({
    artifacts,
    library,
    paths,
    onAssetChanged: emitChanged,
  })

  const importSources = createImportSources({ paths, getService: name => ctx.get?.(name) })
  const quickPrompts = createQuickPromptsStore({
    library,
    paths,
    emitChanged,
  })
  const dispatcher = createAssetsDispatcher({
    importSources,
    mappings,
    artifacts,
    library,
    quickPrompts,
    textVersions,
    cloud,
    paths,
    promoter,
    onAssetChanged: emitChanged,
    getService: (name) => ctx.get?.(name),
  })

  // 浏览器图片真实入库的宿主内窄服务（#3052）：同一个活跃 library 实例
  // 持有物化/登记/changed 事件的唯一所有权。omnimux-browser 只经
  // ctx.get('assetLibrary') 调用 ingestDownloadedImage，不触碰私有实现；
  // 服务缺失时调用方必须返回 unavailable，而不是另起一个库。
  const imageIngest = createImageIngest({
    library,
    vaultRoot: paths.dir,
    emitChanged: (asset) => emitChanged('create', asset),
  })
  const searchAssets = async (args = {}) => {
    const safeArgs = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
    const query = typeof safeArgs.query === 'string' ? safeArgs.query : ''
    const type = typeof safeArgs.type === 'string' && safeArgs.type.trim() !== '' ? safeArgs.type.trim() : ''
    const subCategory = typeof safeArgs.sub_category === 'string' && safeArgs.sub_category.trim() !== '' ? safeArgs.sub_category.trim() : ''
    const mediaType = typeof safeArgs.media_type === 'string' && safeArgs.media_type.trim() !== '' ? safeArgs.media_type.trim() : ''
    const limit = Math.min(50, Math.max(1, Number(safeArgs.limit) || 10))
    const offset = Math.max(0, Number(safeArgs.offset) || 0)
    const includeFacets = safeArgs.include_facets === true
    const hasCloudOnlyFilter = Boolean(subCategory) || Boolean(mediaType)
    const localAssets = hasCloudOnlyFilter
      ? []
      : library.list({ query, ...(type && type !== 'all' ? { type } : {}) })
    let cloudAssets = []
    let cloudTotal = 0
    let cloudFacets
    let cloudSearched = false
    let cloudError = ''
    const wantCloud = safeArgs.include_cloud !== false
      && typeof cloud?.search === 'function'
      && (safeArgs.include_cloud === true || hasCloudOnlyFilter || includeFacets || localAssets.length < limit)
    if (wantCloud) {
      cloudSearched = true
      try {
        await cloud.readyGatewayCache()
        const cloudRes = cloud.search({
          q: query,
          category: type || undefined,
          subCategory: subCategory || undefined,
          mediaType: mediaType || undefined,
          includeFacets,
          autoFacetsOnEmpty: localAssets.length === 0 && query.trim() !== '',
          limit,
          offset,
        })
        cloudAssets = Array.isArray(cloudRes?.items) ? cloudRes.items : []
        cloudTotal = Number(cloudRes?.total) || 0
        cloudFacets = cloudRes?.facets
      } catch (error) {
        console.debug?.('[omnimux-assets] cloud search failed:', error?.message || error)
        cloudError = error instanceof Error ? error.message : String(error)
      }
    }
    return sanitizeLosslessJson({
      assets: localAssets,
      ...(cloudAssets.length > 0 ? { cloud_assets: cloudAssets } : {}),
      ...(cloudSearched ? { cloud_total: cloudTotal } : {}),
      ...(cloudFacets ? { cloud_facets: cloudFacets } : {}),
      ...(cloudError ? { cloud_error: cloudError } : {}),
    })
  }

  if (typeof ctx.provide === 'function') {
    // 资产库窄写入面：浏览器图片入库（#3052）+ 带类型保存 / 追加文件 / 按来源
    // 查重（#3176）。调用方只经 ctx.get('assetLibrary') 使用，不触碰私有实现，
    // 也不另起一个库；服务缺失时调用方必须返回 unavailable。
    ctx.provide('assetImportSources', importSources)
    ctx.provide('assetLibrary', {
      getAsset: (id) => library.getView(id),
      listAssets: (filter) => library.list(filter),
      listCategories: () => library.listCategories(),
      listCustomCategories: () => library.listCustomCategories(),
      searchAssets,
      listFileEntries: (assetId, fileId, subPath = '') => library.listFileEntries(assetId, fileId, subPath),
      resolveEntryPath: (assetId, fileId, subPath = '') => library.resolveEntryPath(assetId, fileId, subPath),
      resolvePreview: (assetId, fileId, subPath = '') => library.resolvePreview(assetId, fileId, subPath),
      resolveLocalVideo: (ref) => resolveAssetLocalVideo({ library, paths }, ref),
      resolveManagedMedia: (refOrPath) => resolveAssetManagedMedia({ library, artifacts, paths }, refOrPath),
      resolveCloudMedia: async (id, which = 'media', variant = '', revision = '') => {
        await cloud.readyGatewayCache()
        return cloud.resolveCloudMedia(id, which, variant, revision)
      },
      readTextFile: (assetId, fileId, subPath) => library.readTextFile(assetId, fileId, subPath),
      // 受管文本写入：必须携带 expectedEtag 才做乐观锁；窄服务面刻意不透传 force，
      // 调用方无法绕过冲突检查（HTTP 编辑器仍可用自己的 force 路径）。
      writeTextFile: async (assetId, fileId, subPath, input = {}) => {
        if (typeof input.expectedEtag !== 'string' || input.expectedEtag.trim() === '') {
          throw new AssetsError('etag-required', 'expectedEtag is required for service writes; read the file first')
        }
        const result = await library.writeTextFile(assetId, fileId, subPath ?? '', {
          content: input.content,
          expectedEtag: input.expectedEtag,
        })
        emitChanged('update', result.asset)
        return result
      },
      ingestDownloadedImage: (input) => imageIngest.ingestDownloadedImage(input),
      saveTypedAsset: async (input) => {
        const asset = await library.add({
          name: input.name,
          type: input.type,
          description: input.description,
          tags: input.tags,
          files: input.files,
          source: input.source,
        }, input.source === 'workflow-canvas'
          ? { prepareFiles: files => importSources.prepare(files, null), requireFiles: true }
          : {})
        emitChanged('create', asset)
        return { asset }
      },
      attachFiles: async ({ assetId, files, targetFileId }) => {
        const asset = await library.appendFiles(assetId, files, targetFileId)
        emitChanged('update', asset)
        return { asset }
      },
      findBySource: (source, opts) => library.findBySource(source, opts),
    })
  }

  const unmountIngest = mountGenerationIngest(ctx, { artifacts })
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => unmountIngest, 'omnimux-assets: generation ingest')
  }

  const mountTrashRestorer = (trashCtx) => {
    const assetTrash = trashCtx.assetTrash ?? trashCtx.get?.('assetTrash')
    if (!assetTrash || typeof assetTrash.registerRestorer !== 'function') return
    const mount = () => registerAssetsTrashRestorer({
      assetTrash,
      library,
      paths,
      onRestored: (restored) => emitChanged('create', restored),
    })
    if (typeof trashCtx.effect === 'function') trashCtx.effect(mount, 'omnimux-assets: asset trash restorer')
    else if (typeof ctx.effect === 'function') ctx.effect(mount, 'omnimux-assets: asset trash restorer')
    else mount()
  }
  if (typeof ctx.inject === 'function') ctx.inject(['assetTrash'], mountTrashRestorer)
  else mountTrashRestorer(ctx)

  const mountHttp = (httpCtx, runtime = false) => {
    const webServer = httpCtx.webServer ?? httpCtx.get?.('webServer')
    if (!webServer || typeof webServer.register !== 'function') return
    const mount = () => registerAssetsRoutes(webServer, dispatcher, {
      getConnection: () => httpCtx.get?.('connection') ?? ctx.get?.('connection'),
    })
    if (typeof httpCtx.effect === 'function') {
      httpCtx.effect(mount, 'omnimux-assets: http routes')
      if (runtime || config?.catalogGatewayUrl) {
        httpCtx.effect(() => cloud.startGateway(), 'omnimux-assets: public catalog refresh')
      }
    } else {
      mount()
    }
  }
  if (typeof ctx.inject === 'function') ctx.inject(['webServer'], (inner) => mountHttp(inner, true))
  else mountHttp(ctx)

  const mountMediaProvider = (mediaCtx) => {
    const resolver = mediaCtx.mediaResolver ?? mediaCtx.get?.('mediaResolver')
    if (!resolver || typeof resolver.registerProvider !== 'function') return
    const provider = createLibraryMediaProvider({ library, artifacts, paths })
    const mount = () => resolver.registerProvider(provider)
    if (typeof mediaCtx.effect === 'function') mediaCtx.effect(mount, 'omnimux-assets: media resolver provider')
    else mount()
  }
  if (typeof ctx.inject === 'function') ctx.inject(['mediaResolver'], mountMediaProvider)
  else mountMediaProvider(ctx)

  if (ctx.systemPrompt && typeof ctx.systemPrompt.section === 'function') {
    const registerPrompt = () => ctx.systemPrompt.section({
      name: 'assets:ops',
      order: 50,
      text: createDomainGatedPromptText(ctx, 'assets', ASSETS_PROMPT),
    })
    if (typeof ctx.effect === 'function') ctx.effect(registerPrompt, 'assets.ops')
    else registerPrompt()
  }

  ctx.tools.register({
    name: 'assets_list',
    description:
      'Read the OmniMux asset library. Prefer scope "assets" (optional type matching synced cloud, knowledge/prompts, custom, or cat_* IDs). Legacy scopes remain. Read-only.',
    parameters: objectParams({
      scope: {
        type: 'string',
        required: true,
        enum: ['assets', 'mappings', 'mapping_files', 'artifacts'],
        description: 'assets (preferred), mappings, mapping_files, or artifacts',
      },
      mapping_id: { type: 'string', description: 'Required for mapping_files' },
      type: { type: 'string', description: 'Optional category id filter' },
    }),
    output: jsonOut,
    async execute(args) {
      const safeArgs = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
      const scope = safeArgs.scope
      if (scope === 'assets') {
        const type = typeof safeArgs.type === 'string' && safeArgs.type.trim() !== '' ? safeArgs.type.trim() : ''
        return sanitizeLosslessJson({ assets: library.list(type ? { type } : {}) })
      }
      if (scope === 'mappings') {
        return sanitizeLosslessJson({ mappings: mappings.list() })
      }
      if (scope === 'mapping_files') {
        const id = typeof safeArgs.mapping_id === 'string' ? safeArgs.mapping_id : ''
        if (!id) throw new AssetsError('mapping-not-found', 'mapping_id is required when scope is mapping_files')
        const mapping = mappings.get(id)
        if (!mapping) throw new AssetsError('mapping-not-found', `no mapping ${id}`)
        const files = mappings.readScan(id) ?? []
        return sanitizeLosslessJson({ mapping: mappings.getView(id), files })
      }
      if (scope === 'artifacts') {
        const type = typeof safeArgs.type === 'string' && safeArgs.type.trim() !== '' ? safeArgs.type.trim() : ''
        return sanitizeLosslessJson({ artifacts: artifacts.list(type ? { type } : {}) })
      }
      throw new AssetsError('invalid-scope', `unknown scope ${String(scope)}; expected one of: assets, mappings, mapping_files, artifacts`)
    },
  })

  ctx.tools.register({
    name: 'assets_search',
    description:
      'Search local and cloud assets by keyword, category, sub_category, media_type, or facets. Empty query browses categories. Pass cloud_assets[].id to assets_cloud_save before assets_get.',
    parameters: objectParams({
      query: { type: 'string', description: 'Optional substring query' },
      type: { type: 'string', description: 'Category id (cloud/local/knowledge/custom/cat_* or all)' },
      sub_category: { type: 'string', description: 'Optional cloud sub-category shelf' },
      media_type: { type: 'string', enum: ['image', 'video', 'audio', 'other'], description: 'Cloud media type filter' },
      include_cloud: { type: 'boolean', description: 'Include cloud matches (default true while local < limit)' },
      limit: { type: 'number', description: 'Max cloud items (1-50, default 10)' },
      offset: { type: 'number', description: 'Cloud pagination offset' },
      include_facets: { type: 'boolean', description: 'Include cloud category counts' },
    }),
    output: jsonOut,
    async execute(args) {
      return searchAssets(args)
    },
  })

  ctx.tools.register({
    name: 'assets_cloud_save',
    description:
      'Download a cloud asset by id into the local library (preserves cloud category by default).',
    parameters: objectParams({
      id: { type: 'string', required: true, description: 'Cloud asset id' },
      variant: { type: 'string', description: 'Optional variant key' },
      revision: { type: 'string', description: 'Optional catalog revision' },
      name: { type: 'string', description: 'Optional custom local name' },
      type: {
        type: 'string',
        description: 'Optional local category id (synced cloud, knowledge, custom, or cat_*)',
      },
    }),
    output: jsonOut,
    async execute(args) {
      const safeArgs = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
      const id = typeof safeArgs.id === 'string' ? safeArgs.id.trim() : ''
      if (!id) throw new AssetsError('invalid-argument', 'id is required')
      if (!cloud) throw new AssetsError('catalog-unavailable', 'cloud catalog is not mounted')
      let refusedForPurpose = false
      try {
        await cloud.readyGatewayCache()
        const asset = await cloud.saveToLocal(id, { name: safeArgs.name, type: safeArgs.type, variant: safeArgs.variant, revision: safeArgs.revision })
        const hubEvents = ctx.get?.('hubEvents')
        hubEvents?.emit({
          type: 'omnimux:assets:changed',
          payload: {
            lrev: library.revision(),
            arev: artifacts.revision(),
            op: 'create',
            ids: [asset.id],
            assetType: asset.type,
            at: Date.now(),
          },
        })
        return sanitizeLosslessJson({ ok: true, asset })
      } catch (error) {
        // 用途拒绝发生在任何暂存动作之前：此时再跑一遍清扫毫无意义，而且会把
        // 别的在途或过期暂存切片当成「崩溃残留」扫掉——调用方已批准 0 磁盘变更。
        if (error instanceof AssetsError && (error.code === 'voice-preview-only' || error.code === 'catalog-purpose-denied')) refusedForPurpose = true
        throw error
      } finally {
        if (!refusedForPurpose) {
          // The save already dropped its own staging slice; this bare sweep only
          // collects what a crashed save left behind and never touches a live slice.
          cloud.clearStaging()
        }
      }
    },
  })

  ctx.tools.register(
    defineTool({
      name: 'assets_get',
      description: 'Get one asset by id or handle with description and visible file refs.',
      parameters: {
        id: { type: 'string', required: true, description: 'Asset id (ast_…) or handle' },
      },
      output: jsonOut,
      async execute(args) {
        const id = typeof args.id === 'string' ? args.id : ''
        const asset = library.getView(id)
        if (!asset) throw new AssetsError('asset-not-found', `no asset ${id}`)
        return sanitizeLosslessJson({ asset })
      },
    })
  )

  ctx.tools.register({
    name: 'assets_create',
    description:
      'Create an asset (character/scene/prop/material/style/audio/costume/pose/accessory/furniture/animal/lighting/knowledge/custom/cat_*) or promote artifact_id.',
    parameters: objectParams({
      name: { type: 'string', description: 'Display name (required unless artifact_id; 1-40 chars)' },
      type: {
        type: 'string',
        description: 'Category id (defaults to custom)',
      },
      description: { type: 'string', description: 'Description (max 4000 chars)' },
      tags: {
        type: 'array',
        items: { type: 'string' },
        description: 'Tags (max 20)',
      },
      files: {
        type: 'array',
        items: { type: 'string' },
        description: 'Local file paths to ingest into vault',
      },
      artifact_id: {
        type: 'string',
        description: 'Artifact id (art_…) to promote idempotently',
      },
    }),
    output: jsonOut,
    async execute(args) {
      const safeArgs = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
      if (Object.hasOwn(safeArgs, 'artifact_id') && safeArgs.artifact_id !== undefined) {
        const promoted = await promoter.promoteArtifact({
          artifact_id: safeArgs.artifact_id,
          name: safeArgs.name,
          type: safeArgs.type,
          description: safeArgs.description,
          tags: safeArgs.tags,
        })
        return sanitizeLosslessJson({
          ok: true,
          asset: promoted.asset,
          ...(promoted.alreadyPromoted ? { already_promoted: true } : {}),
        })
      }
      const name = typeof safeArgs.name === 'string' ? safeArgs.name : ''
      const type = typeof safeArgs.type === 'string' ? safeArgs.type : 'custom'
      const description = typeof safeArgs.description === 'string' ? safeArgs.description : ''
      const tags = Array.isArray(safeArgs.tags) ? safeArgs.tags : []
      const files = Array.isArray(safeArgs.files) ? await resolveAssetInputFiles(safeArgs.files, ctx) : []
      const asset = await library.add({ name, type, description, tags, files })
      emitChanged('create', asset)
      return sanitizeLosslessJson({ ok: true, asset })
    },
  })

  ctx.tools.register({
    name: 'assets_update',
    description: 'Update an asset (name, type, description, tags, or replace files).',
    parameters: objectParams({
      id: { type: 'string', required: true, description: 'Asset id (ast_…) or handle' },
      name: { type: 'string', description: 'Updated name (1-40 chars)' },
      type: {
        type: 'string',
        description: 'Updated category id (cloud, knowledge, custom, or cat_*)',
      },
      description: { type: 'string', description: 'Updated description (max 4000 chars)' },
      tags: {
        type: 'array',
        items: { type: 'string' },
        description: 'Replacement tags (max 20)',
      },
      files: {
        type: 'array',
        items: { type: 'string' },
        description: 'Replacement file paths',
      },
    }),
    output: jsonOut,
    async execute(args) {
      const safeArgs = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
      const id = typeof safeArgs.id === 'string' ? safeArgs.id : ''
      const existing = library.get(id)
      if (!existing) throw new AssetsError('asset-not-found', `no asset ${id}`)
      const patch = {}
      if (typeof safeArgs.name === 'string') patch.name = safeArgs.name
      if (typeof safeArgs.type === 'string') patch.type = safeArgs.type
      if (typeof safeArgs.description === 'string') patch.description = safeArgs.description
      if (Array.isArray(safeArgs.tags)) patch.tags = safeArgs.tags
      if (Array.isArray(safeArgs.files)) patch.files = await resolveAssetInputFiles(safeArgs.files, ctx)
      const asset = await library.update(existing.id, patch)
      const hubEvents = ctx.get?.('hubEvents')
      hubEvents?.emit({
        type: 'omnimux:assets:changed',
        payload: {
          lrev: library.revision(),
          arev: artifacts.revision(),
          op: 'update',
          ids: [asset.id],
          assetType: asset.type,
          at: Date.now(),
        },
      })
      return sanitizeLosslessJson({ ok: true, asset })
    },
  })

  ctx.tools.register({
    name: 'assets_manage_categories',
    description:
      'List all local asset categories (synced cloud, prompts/knowledge, custom) or create/rename/delete user custom categories. Delete reassigns assets to uncategorized and requires confirm=true.',
    parameters: objectParams({
      action: { type: 'string', required: true, enum: ['list', 'create', 'rename', 'delete'], description: 'Category operation' },
      id: { type: 'string', description: 'Custom category id (cat_…) for rename/delete' },
      name: { type: 'string', description: 'Category name (1-20 chars) for create/rename' },
      confirm: { type: 'boolean', description: 'Must be true for delete' },
    }),
    output: jsonOut,
    async execute(args) {
      const safeArgs = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
      const action = safeArgs.action
      if (action === 'list') {
        return sanitizeLosslessJson({
          categories: library.listCategories(),
          custom_categories: library.listCustomCategories(),
        })
      }
      if (action === 'create') {
        const category = library.addCustomCategory(safeArgs.name)
        emitChanged('update', { id: category.id, type: category.id })
        return sanitizeLosslessJson({
          ok: true,
          category,
          categories: library.listCategories(),
          custom_categories: library.listCustomCategories(),
        })
      }
      if (action === 'rename') {
        const category = library.renameCustomCategory(safeArgs.id, safeArgs.name)
        emitChanged('update', { id: category.id, type: category.id })
        return sanitizeLosslessJson({
          ok: true,
          category,
          categories: library.listCategories(),
          custom_categories: library.listCustomCategories(),
        })
      }
      if (action === 'delete') {
        if (safeArgs.confirm !== true) {
          throw new AssetsError('confirmation-required', 'assets_manage_categories delete requires confirm=true')
        }
        const deleted = library.removeCustomCategory(safeArgs.id)
        emitChanged('update', { id: deleted.id, type: 'custom' })
        return sanitizeLosslessJson({
          ok: true,
          ...deleted,
          categories: library.listCategories(),
          custom_categories: library.listCustomCategories(),
        })
      }
      throw new AssetsError('invalid-action', `unknown action ${String(action)}; expected one of: list, create, rename, delete`)
    },
  })

  ctx.tools.register({
    name: 'assets_quick_prompts',
    description:
      'Manage quick prompts stored as standalone .md files under local knowledge (提示词) folders. Actions: list/get/upsert/delete/toggle_pin/move/set_ui/import/export. delete and replace-mode import require confirm=true.',
    parameters: objectParams({
      action: {
        type: 'string',
        required: true,
        enum: ['list', 'get', 'upsert', 'delete', 'toggle_pin', 'move', 'set_ui', 'import', 'export'],
        description: 'Prompt operation',
      },
      id: { type: 'string', description: 'Prompt id' },
      title: { type: 'string', description: 'Prompt title (1-48 chars)' },
      group: { type: 'string', description: 'Category folder (1-32 chars)' },
      pinned: { type: 'boolean', description: 'Pin in composer bar' },
      content: { type: 'string', description: 'Markdown content' },
      query: { type: 'string', description: 'Filter keyword for list' },
      pinned_only: { type: 'boolean', description: 'Filter pinned items' },
      include_content: { type: 'boolean', description: 'Include full content in list' },
      direction: { type: 'string', enum: ['up', 'down'], description: 'Reorder step' },
      collapsed: { type: 'boolean', description: 'Hide floating bar' },
      data: { description: 'Import JSON ({items} or array)' },
      mode: { type: 'string', enum: ['merge', 'replace'], description: 'Import mode' },
      confirm: { type: 'boolean', description: 'Required true for delete/replace' },
    }),
    output: jsonOut,
    async execute(args) {
      const safeArgs = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
      const action = safeArgs.action
      if (action === 'list') {
        const data = await quickPrompts.load()
        const group = typeof safeArgs.group === 'string' ? safeArgs.group.trim() : ''
        const query = typeof safeArgs.query === 'string' ? safeArgs.query.trim().toLowerCase() : ''
        const pinnedOnly = safeArgs.pinned_only === true
        const includeContent = safeArgs.include_content === true
        const filtered = data.items.filter((item) => {
          if (group && item.group !== group) return false
          if (pinnedOnly && !item.pinned) return false
          if (query) {
            const hay = `${item.title} ${item.group} ${item.id} ${item.content}`.toLowerCase()
            if (!query.split(/\s+/).filter(Boolean).every((t) => hay.includes(t))) return false
          }
          return true
        })
        return sanitizeLosslessJson({
          rev: data.rev,
          ui: data.ui,
          total: data.items.length,
          items: filtered.map((item) => ({
            id: item.id,
            title: item.title,
            group: item.group,
            pinned: item.pinned,
            assetId: item.assetId,
            fileName: item.fileName,
            ...(includeContent ? { content: item.content } : { preview: item.content.replace(/\s+/g, ' ').trim().slice(0, 120) }),
          })),
        })
      }
      if (action === 'get') {
        const data = await quickPrompts.load()
        const id = typeof safeArgs.id === 'string' ? safeArgs.id.trim() : ''
        const found = data.items.find((item) => item.id === id)
        if (!found) throw new AssetsError('prompt-not-found', `prompt ${id || '(empty)'} not found`)
        return sanitizeLosslessJson({ item: found })
      }
      if (action === 'upsert') {
        const res = await quickPrompts.upsertItem({
          id: safeArgs.id,
          title: safeArgs.title,
          group: safeArgs.group,
          pinned: safeArgs.pinned,
          content: safeArgs.content,
        })
        return sanitizeLosslessJson({ ok: true, item: res.item, total: res.data.items.length })
      }
      if (action === 'delete') {
        if (safeArgs.confirm !== true) {
          throw new AssetsError('confirmation-required', 'assets_quick_prompts delete requires confirm=true')
        }
        const res = await quickPrompts.deleteItem(safeArgs.id)
        return sanitizeLosslessJson({ ok: true, id: res.id, deleted: true, total: res.data.items.length })
      }
      if (action === 'toggle_pin') {
        const res = await quickPrompts.togglePin(safeArgs.id, safeArgs.pinned)
        return sanitizeLosslessJson({ ok: true, item: res.item })
      }
      if (action === 'move') {
        const res = await quickPrompts.moveItem(safeArgs.id, safeArgs.direction)
        return sanitizeLosslessJson({ ok: true, total: res.data.items.length })
      }
      if (action === 'set_ui') {
        const res = await quickPrompts.setUiState({ collapsed: safeArgs.collapsed })
        return sanitizeLosslessJson({ ok: true, ui: res.data.ui })
      }
      if (action === 'export') {
        return sanitizeLosslessJson(await quickPrompts.exportData())
      }
      if (action === 'import') {
        const mode = safeArgs.mode === 'replace' ? 'replace' : 'merge'
        if (mode === 'replace' && safeArgs.confirm !== true) {
          throw new AssetsError('confirmation-required', 'assets_quick_prompts replace import requires confirm=true')
        }
        const res = await quickPrompts.importData(safeArgs.data, { mode })
        return sanitizeLosslessJson({
          ok: true,
          mode: res.mode,
          imported: res.imported,
          updated: res.updated,
          skipped: res.skipped,
          total: res.total,
        })
      }
      throw new AssetsError('invalid-action', `unknown action ${String(action)}`)
    },
  })

  ctx.tools.register({
    name: 'assets_delete',
    description: 'Delete an asset and recycle its managed vault copy. Requires confirm=true.',
    parameters: objectParams({
      id: { type: 'string', required: true, description: 'Asset id (ast_…) or handle' },
      confirm: { type: 'boolean', required: true, description: 'Must be true to confirm deletion' },
    }),
    output: jsonOut,
    async execute(args) {
      const safeArgs = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
      if (safeArgs.confirm !== true) {
        throw new AssetsError('confirmation-required', 'assets_delete is destructive; confirm must be explicitly true')
      }
      const id = typeof safeArgs.id === 'string' ? safeArgs.id : ''
      const { raw, trashedId } = await moveLocalAssetToTrash({
        assetTrash: ctx.get?.('assetTrash'),
        library,
        paths,
        id,
      })
      library.remove(raw.id)
      promoter.notifyAssetDeleted(raw.id)
      const hubEvents = ctx.get?.('hubEvents')
      hubEvents?.emit({
        type: 'omnimux:assets:changed',
        payload: {
          lrev: library.revision(),
          arev: artifacts.revision(),
          op: 'delete',
          ids: [raw.id],
          assetType: raw.type,
          at: Date.now(),
        },
      })
      return sanitizeLosslessJson({ ok: true, id: raw.id, deleted: true, trashedId })
    },
  })

  ctx.tools.register({
    name: 'assets_upload',
    description: 'Report a produced file as a content-addressed artifact under $DSH_HOME/omnimux/assets/artifacts without altering the source file.',
    parameters: objectParams({
      path: { type: 'string', required: true, description: 'Absolute source file path' },
      title: { type: 'string', description: 'Optional display title' },
      agent: { type: 'string', required: true, description: 'Producing agent name' },
      run_id: { type: 'string', description: 'Optional run id' },
      model: { type: 'string', description: 'Optional model id' },
      prompt_hash: { type: 'string', description: 'Optional sha256 prompt digest' },
    }),
    output: jsonOut,
    async execute(args) {
      const safeArgs = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
      const resolvedPath = await resolveSingleAssetInput(safeArgs.path, ctx)
      const diskPath = resolveAssetUri(resolvedPath)
      const artifact = artifacts.report(diskPath, {
        agent: safeArgs.agent,
        run_id: safeArgs.run_id,
        model: safeArgs.model,
        prompt_hash: safeArgs.prompt_hash,
      }, safeArgs.title)
      const hubEvents = ctx.get?.('hubEvents')
      hubEvents?.emit({
        type: 'omnimux:assets:changed',
        payload: {
          lrev: library.revision(),
          arev: artifacts.revision(),
          op: 'create',
          ids: [artifact.id],
          assetType: 'artifact',
          at: Date.now(),
        },
      })
      return sanitizeLosslessJson({ artifact })
    },
  })
}
