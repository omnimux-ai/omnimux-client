import { createExportJobs } from './export-jobs.js'
import { createClipDispatcher, registerClipRoutes } from './http/routes.js'
import { createClipCommandBroker } from './live/command-broker.js'
import { createClipVaultMediaProvider } from './media/clipVault.js'
import { createManagedMediaDirProvider } from '../lib/host-kit.js'
import { createMediaIndexStore, createProjectAutoIndexer } from './media/mediaIndex.js'
import { createMediaNotesStore } from './media/mediaNotes.js'
import { resolveAuthorizedMediaFile } from './media/resolveToolMedia.js'
import { createMediaTransferRegistry } from './media/mediaTransfer.js'
import { createProxyTranscodeService } from './media/proxyTranscode.js'
import { ensureClipDirs, resolveClipPaths } from './paths.js'
import { createProjectStore } from './store/projectStore.js'
import { createClipRewindProvider } from './rewindProvider.js'
import { createDefaultRecipeStore } from './recipes/store.js'
import { createRecipeBatchService } from './recipes/batch.js'
import { registerRecipeBatchActionCard } from './recipes/action-card.js'
import { createMotionClipService } from './motion/service.js'
import { setDefaultFfmpegResolverGetter } from './motion/ffmpegPipe.js'
import { createClipEditorSeam } from './seam/clipEditor.js'
import { CLIP_PROMPT, createClipTools, registerClipTools } from './tools.js'
import { registerClipSkills } from './clip-skills.js'
import { createDomainGatedPromptText } from '../lib/host-kit.js'

export const name = 'omnimux-clip'
export const inject = ['tools', 'systemPrompt']

export { ClipDomainError } from './errors.js'
export { resolveClipPaths, ensureClipDirs } from './paths.js'
export { createClipTools, objectParams } from './tools.js'
export { createProjectStore } from './store/projectStore.js'

/**
 * Cordis host entry. Mounts HTTP, clipEditor seam, and clip_* tools.
 *
 * @param {{
 *   webServer?: { register: Function },
 *   tools?: { register: Function },
 *   systemPrompt?: { section: Function },
 *   provide?: (name: string, value: unknown) => void,
 *   get?: (name: string) => unknown,
 *   effect?: (factory: () => () => void, label?: string) => void,
 *   inject?: (deps: string[], callback: (inner: object) => void) => void,
 * }} ctx
 */
export function apply(ctx) {
  const paths = ensureClipDirs(resolveClipPaths())
  const store = createProjectStore({ paths })
  const getHubEvents = () => ctx.get?.('hubEvents')
  const getWorkflowClip = () => ctx.get?.('workflowClip')
  const getMediaResolver = () => ctx.get?.('mediaResolver')
  const getAssetLibrary = () => ctx.get?.('assetLibrary')
  const getInspirationLibrary = () => ctx.get?.('inspirationLibrary')
  const getProductsLibrary = () => ctx.get?.('productsLibrary')
  const getFfmpegResolver = () => ctx.get?.('ffmpegResolver')
  setDefaultFfmpegResolverGetter(getFfmpegResolver)
  const mediaTransfers = createMediaTransferRegistry()
  const broker = createClipCommandBroker({ getHubEvents, getWorkflowClip })
  const exportJobs = createExportJobs({ paths, getWorkflowClip, getFfmpegResolver, getHubEvents })
  const recipeStore = createDefaultRecipeStore({ getAssetLibrary })
  const recipeBatch = createRecipeBatchService({ paths, store, recipeStore, getProductsLibrary, getMediaResolver, getHubEvents })
  const motionService = createMotionClipService({ paths, getMediaResolver, getAssetLibrary, getWorkflowClip, getFfmpegResolver })
  const mediaNotes = createMediaNotesStore({ paths })
  const mediaIndex = createMediaIndexStore({ paths })
  const proxyService = createProxyTranscodeService({ paths })
  const autoIndexer = createProjectAutoIndexer({
    paths,
    indexStore: mediaIndex,
    resolveMedia: (job, signal) => resolveAuthorizedMediaFile(
      { projectId: job.projectId, mediaId: job.mediaId },
      {
        store,
        paths,
        sessionId: job.sessionId,
        getMediaResolver,
        getWorkflowClip,
        getAssetLibrary,
        getInspirationLibrary,
        getProductsLibrary,
        getMotionService: () => motionService,
        signal,
      },
    ),
  })
  const dispatcher = createClipDispatcher({
    paths,
    store,
    broker,
    exportJobs,
    getWorkflowClip,
    getMediaResolver,
    getAssetLibrary,
    getInspirationLibrary,
    getProductsLibrary,
    getHubEvents,
    recipeBatch,
    motionService,
    mediaTransfers,
    mediaNotes,
    mediaIndex,
    autoIndexer,
    proxyService,
  })
  const tools = createClipTools({
    store,
    broker,
    exportJobs,
    getWorkflowClip,
    getMediaResolver,
    getAssetLibrary,
    getInspirationLibrary,
    getProductsLibrary,
    recipeBatch,
    motionService,
    mediaTransfers,
    mediaNotes,
    mediaIndex,
    autoIndexer,
    getFfmpegResolver,
    getAttachments: () => ctx.get?.('attachments'),
  })
  ctx.effect?.(() => () => { setDefaultFfmpegResolverGetter(null); broker.dispose(); mediaTransfers.clear(); recipeBatch.dispose(); motionService.dispose(); autoIndexer.dispose(); proxyService.dispose() }, 'omnimux-clip: live commands')

  if (typeof ctx.provide === 'function') {
    ctx.provide('clipEditor', createClipEditorSeam({ store }))
  }

  const registerPromptOn = (c) => {
    if (c?.systemPrompt && typeof c.systemPrompt.section === 'function') {
      const registerPrompt = () => c.systemPrompt.section({
        name: 'clip:ops',
        order: 55,
        text: createDomainGatedPromptText(c, 'clip', CLIP_PROMPT),
      })
      if (typeof c.effect === 'function') c.effect(registerPrompt, 'omnimux-clip: prompt')
      else registerPrompt()
    }
  }

  // systemPrompt is a declared inject (strict cordis): read it directly,
  // mirroring omnimux-assets / omnimux-products. Guarded for test fakes that
  // omit the service.
  registerPromptOn(ctx)

  registerClipTools(ctx, tools)
  registerClipSkills(ctx)

  // Mount routes with the canonical guarded pattern used by omnimux-assets /
  // omnimux-products / omnimux-inspiration: the nested inject callback may hand
  // us an incompletely-proxied context, so resolve webServer defensively and
  // only touch .register when it is a real function. Wrap in effect so the
  // mount is lifecycle-reversible.
  const mountHttp = (httpCtx) => {
    const webServer = httpCtx.webServer ?? httpCtx.get?.('webServer')
    if (!webServer || typeof webServer.register !== 'function') return
    const mount = () => registerClipRoutes(webServer, dispatcher, {
      paths,
      getConnection: () => httpCtx.get?.('connection') ?? httpCtx.connection,
      getHubEvents,
    })
    if (typeof httpCtx.effect === 'function') httpCtx.effect(mount, 'omnimux-clip: http routes')
    else mount()
  }
  if (typeof ctx.inject === 'function') ctx.inject(['webServer', 'connection'], mountHttp)
  else mountHttp(ctx)

  const mountVaultProvider = (mediaCtx) => {
    const resolver = mediaCtx.mediaResolver ?? mediaCtx.get?.('mediaResolver')
    if (!resolver || typeof resolver.registerProvider !== 'function') return
    const vaultProvider = createClipVaultMediaProvider({ paths })
    const outputProvider = createManagedMediaDirProvider({
      scope: 'clip-output',
      buckets: { exports: paths.exportsDir, snapshots: paths.snapshotsDir },
      bucketField: 'category',
    })
    const mount = () => {
      const disposeVault = resolver.registerProvider(vaultProvider)
      const disposeOutput = resolver.registerProvider(outputProvider)
      return () => {
        disposeOutput?.()
        disposeVault?.()
      }
    }
    if (typeof mediaCtx.effect === 'function') mediaCtx.effect(mount, 'omnimux-clip: media providers')
    else mount()
  }
  if (typeof ctx.inject === 'function') ctx.inject(['mediaResolver'], mountVaultProvider)
  else mountVaultProvider(ctx)

  const mountRewindProvider = (rwCtx) => {
    const registry = rwCtx.rewindCheckpoints ?? rwCtx.get?.('rewindCheckpoints')
    if (!registry || typeof registry.registerProvider !== 'function') return
    const mount = () => {
      const disposeProvider = registry.registerProvider(createClipRewindProvider({
        store,
        getHubEvents,
      }))
      return () => {
        disposeProvider?.()
      }
    }
    if (typeof rwCtx.effect === 'function') rwCtx.effect(mount, 'omnimux-clip: rewind checkpoint provider')
    else mount()
  }
  if (typeof ctx.inject === 'function') ctx.inject(['rewindCheckpoints'], mountRewindProvider)
  else mountRewindProvider(ctx)

  registerRecipeBatchActionCard(ctx, { recipeBatch })
}
