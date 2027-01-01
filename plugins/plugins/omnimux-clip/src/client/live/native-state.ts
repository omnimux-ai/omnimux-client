import type { MediaItem, Project } from '@openreel/core'
import { canvasWorkspaceMediaUrl, mediaContentDigest, normalizeMediaHandle, reconnectMediaUrl, workspaceMediaDigest } from '../../timeline/nativeProjectFields.js'
import { nativeProjectView } from '../../timeline/nativeProjectView.js'
import { calculateProjectDuration } from '../openreel/core/timeline/project-duration'
import { isNewlyCreatedProject, useProjectStore } from '../openreel/web/stores/project-store'
import { useTimelineStore } from '../openreel/web/stores/timeline-store'
import { useUIStore } from '../openreel/web/stores/ui-store'
import { useEngineStore } from '../openreel/web/stores/engine-store'
import { loadEngineModules } from '../openreel/web/services/lazy-engines'
import { saveMediaBlob } from '../openreel/web/services/media-storage'
import { getOpenReelRoute, resetOpenReelRouter } from '../openreel/web/hooks/use-router'
import { createMissingMediaItem, restoreMediaItem } from '../openreel/web/utils/media-recovery'
import { fetchHostMediaBlob, hasAuthenticatedClipHost } from './host-media'
import { clearLiveShadowDrafts } from './live-shadow-drafts'
import { mediaDigest, verifiedMediaBlob } from './media-source'
import { createStoredMediaRecovery } from './media-recovery'

interface LocalSnapshot {
  project: Project
  media: Record<string, Blob>
  binding?: { workspaceId: string; nodeId?: string; projectId?: string }
}

let loadGeneration = 0

function capture(): (LocalSnapshot & { fingerprint: string }) | null {
  const state = useProjectStore.getState()
  if (!state.hasOpenProject) return null
  const project = state.getFullProject()
  const media: Record<string, Blob> = Object.create(null)
  const items = project.mediaLibrary.items.map(item => {
    if (item.blob instanceof Blob && item.blob.size) media[item.id] = item.blob
    const ready = !item.isPlaceholder && Boolean(media[item.id] || item.fileHandle || item.nativeSource)
    const sourceRef = ready ? { ...item.sourceRef, kind: 'indexeddb' as const, key: item.id } : item.sourceRef
    return { ...item, sourceRef, missing: !ready, blob: null, fileHandle: null, thumbnailUrl: null, waveformData: null, filmstripThumbnails: undefined }
  })
  const serializable = JSON.stringify({
    ...project,
    timeline: { ...project.timeline, duration: calculateProjectDuration(project) },
    mediaLibrary: { ...project.mediaLibrary, items },
  }, (_key, value: unknown) => value instanceof Blob ? null : value)
  return { project: JSON.parse(serializable) as Project, fingerprint: serializable, media }
}

function suspend() {
  useTimelineStore.getState().pause()
  useUIStore.getState().closeModal()
}

function resetView() {
  const timeline = useTimelineStore.getState()
  timeline.stop()
  timeline.clearLoopRange()
  timeline.setScrollX(0)
  timeline.setScrollY(0)
  useUIStore.getState().clearSelection()
  useTimelineStore.setState({ trackHeights: {} })
}

async function recoverMedia(
  item: MediaItem, record: LocalSnapshot, isCurrent: () => boolean,
  readStored: ReturnType<typeof createStoredMediaRecovery>,
) {
  const workspaceId = record.binding?.workspaceId
  const legacyUrl = item.sourceRef?.kind === 'legacy' ? canvasWorkspaceMediaUrl(item.sourceRef.url, workspaceId) : undefined
  const handle = normalizeMediaHandle(item.omnimuxSource?.handle, workspaceId)
  const expectedDigest = mediaContentDigest(item) ?? workspaceMediaDigest(legacyUrl, workspaceId)
  const inline = record.media?.[item.id]
  // Only the selected snapshot's own bytes can be reused without a digest.
  // A migrated legacy timeline never contained inline bytes.
  let blob = expectedDigest ? await verifiedMediaBlob(inline, expectedDigest)
    : item.sourceRef?.kind !== 'legacy' && inline instanceof Blob && inline.size > 0 ? inline : undefined
  if (!blob && expectedDigest) blob = await readStored(item, expectedDigest)
  if (!isCurrent()) return item
  if (!blob && !expectedDigest && item.sourceRef?.kind !== 'legacy' && item.nativeSource && !item.isPlaceholder) {
    return { ...item, missing: false }
  }
  let resolvedDigest = expectedDigest
  const canUseHostStream = Boolean(
    handle && expectedDigest
    && (handle.scope === 'library-file' || handle.scope === 'inspiration-media' || handle.scope === 'product-media' || handle.scope === 'clip-vault' || hasAuthenticatedClipHost()),
  )
  if (!blob && canUseHostStream) {
    try {
      const fetched = await fetchHostMediaBlob(record.project.id, item.id, { expectedDigest, timeoutMs: 30_000 })
      if (!isCurrent()) return item
      if (fetched.ok && fetched.blob) {
        blob = fetched.blob
        resolvedDigest = fetched.digest ?? expectedDigest
        void saveMediaBlob(record.project.id, item.id, blob, item.metadata).catch((error: unknown) => {
          console.debug('[Clip] Could not backfill L1 media cache.', (error as Error)?.name)
        })
      } else if (fetched.status === 409) {
        // Disk bytes drifted from expected SHA-256: never silently substitute.
        return { ...createMissingMediaItem(item), missing: true }
      }
    } catch (error) {
      console.warn('[Clip] Host media stream recovery failed.', (error as Error)?.name)
    }
  }
  const url = !blob && expectedDigest && reconnectMediaUrl(item.omnimuxSource?.url, workspaceId)
  if (url && expectedDigest) {
    const response = await fetch(url, {
      redirect: 'error', mode: 'same-origin', credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(12_000),
    })
    if (response.ok && isCurrent()) blob = await verifiedMediaBlob(await response.blob(), expectedDigest)
  }
  if (!isCurrent()) return item
  if (!blob) return { ...createMissingMediaItem(item), missing: true }
  const digest = resolvedDigest ?? await mediaDigest(blob)
  const sourceRef = { ...item.sourceRef, kind: 'indexeddb' as const, key: item.id, digest }
  const omnimuxSource = item.omnimuxSource
    ? { ...item.omnimuxSource, digest, ...(handle ? { handle: { ...handle, sha256: digest } } : {}) }
    : (legacyUrl ? {
      id: item.sourceRef?.fingerprint ?? await mediaDigest(legacyUrl), version: digest, url: legacyUrl, digest,
      ...(handle ? { handle: { ...handle, sha256: digest } } : {}),
    } : undefined)
  if (!isCurrent()) return item
  const restored = await restoreMediaItem({ ...item, blob: null, sourceRef, omnimuxSource }, blob)
  return { ...restored, missing: restored.isPlaceholder === true }
}

async function waitForSharedRenderer() {
  const { waitForNativeExportRender } = await import('./native-export')
  await waitForNativeExportRender()
}

export const nativeEditorState = {
  capture,
  suspend,
  adoptMediaReconcile(projectId: string, hostItems: MediaItem[]) {
    const state = useProjectStore.getState()
    if (!state.hasOpenProject || state.project.id !== projectId) return
    const pending = new Map(hostItems.map(item => [item.id, item]))
    const items = state.project.mediaLibrary.items.map(item => {
      const hostItem = pending.get(item.id)
      if (!hostItem) return item
      pending.delete(item.id)
      const digest = mediaContentDigest(hostItem)
      const updated = { ...item, omnimuxSource: hostItem.omnimuxSource, sourceRef: hostItem.sourceRef }
      if (digest && mediaContentDigest(item) === digest) return updated
      return createMissingMediaItem({
        ...updated, missing: true, thumbnailUrl: null, nativeSource: undefined, proxy: undefined,
        sourceFile: undefined, originalUrl: undefined,
      })
    })
    for (const item of pending.values()) items.push(createMissingMediaItem({ ...item, missing: true }))
    useProjectStore.setState({ project: { ...state.project, mediaLibrary: { ...state.project.mediaLibrary, items } } })
  },
  attachMediaHandle(projectId: string, mediaId: string, omnimuxSource: NonNullable<MediaItem['omnimuxSource']>) {
    const state = useProjectStore.getState()
    if (!state.hasOpenProject || state.project.id !== projectId) return false
    const target = state.project.mediaLibrary.items.find(item => item.id === mediaId)
    if (!target || target.omnimuxSource?.handle) return false
    const digest = omnimuxSource.digest ?? target.sourceRef?.digest
    useProjectStore.setState(current => {
      if (!current.hasOpenProject || current.project.id !== projectId) return current
      const items = current.project.mediaLibrary.items.map(item => item.id === mediaId && !item.omnimuxSource?.handle
        ? {
          ...item,
          omnimuxSource,
          sourceRef: { ...item.sourceRef, kind: 'indexeddb' as const, key: item.id, ...(digest ? { digest } : {}) },
        }
        : item)
      return { project: { ...current.project, mediaLibrary: { ...current.project.mediaLibrary, items } } }
    })
    return true
  },
  projectId: () => {
    const state = useProjectStore.getState()
    return state.hasOpenProject ? state.project.id : null
  },
  subscribe(callback: (newlyCreated: boolean) => void) {
    return useProjectStore.subscribe((next, old) => {
      const changedProject = next.project !== old.project
      if (changedProject || next.hasOpenProject !== old.hasOpenProject) {
        callback(changedProject && isNewlyCreatedProject(next.project))
      }
    })
  },
  subscribeContext(callback: () => void) {
    const timeline = useTimelineStore.subscribe((next, old) => {
      if (next.playheadPosition !== old.playheadPosition || next.playbackState !== old.playbackState
        || next.loopEnabled !== old.loopEnabled || next.loopStart !== old.loopStart || next.loopEnd !== old.loopEnd) callback()
    })
    const selection = useUIStore.subscribe((next, old) => {
      if (next.selectedItems !== old.selectedItems) callback()
    })
    const engine = useEngineStore.subscribe((next, old) => {
      if (next.initialized !== old.initialized) callback()
    })
    return () => { timeline(); selection(); engine() }
  },
  async welcome(stillCurrent: () => boolean) {
    if (!stillCurrent()) return
    const generation = ++loadGeneration
    await waitForSharedRenderer()
    if (generation !== loadGeneration || !stillCurrent()) return
    clearLiveShadowDrafts()
    suspend()
    useProjectStore.setState({ hasOpenProject: false })
    resetOpenReelRouter()
  },
  async load(record: LocalSnapshot, stillCurrent: () => boolean) {
    if (!stillCurrent()) return
    const generation = ++loadGeneration
    const isCurrent = () => generation === loadGeneration && stillCurrent()
    await loadEngineModules()
    if (!isCurrent()) return
    clearLiveShadowDrafts()
    const readStored = createStoredMediaRecovery(record.project.id, record.binding, isCurrent)
    const sourceItems = record.project.mediaLibrary.items
    const items: MediaItem[] = []
    const stagedThumbnails = new Set<string>()
    let cursor = 0
    let committed = false
    const restoreNext = async () => {
      while (isCurrent() && cursor < sourceItems.length) {
        const index = cursor++
        const item = sourceItems[index]
        let restored
        try {
          restored = await recoverMedia(item, record, isCurrent, readStored)
        } catch (error) {
          console.warn('[Clip] Media recovery failed.', (error as Error)?.name)
          restored = { ...createMissingMediaItem(item), missing: true }
        }
        const url = restored.thumbnailUrl
        if (url?.startsWith('blob:') && url !== item.thumbnailUrl) stagedThumbnails.add(url)
        items[index] = restored
      }
    }
    try {
      await Promise.all(Array.from({ length: Math.min(2, sourceItems.length) }, restoreNext))
      await waitForSharedRenderer()
      if (!isCurrent()) return
      suspend()
      resetView()
      useProjectStore.getState().loadProject({
        ...record.project,
        mediaLibrary: { ...record.project.mediaLibrary, items },
      })
      committed = true
      resetOpenReelRouter({ route: 'editor', params: {} })
    } finally {
      if (!committed) for (const url of stagedThumbnails) URL.revokeObjectURL(url)
    }
  },
  isEditorReady: () => getOpenReelRoute().route === 'editor' && useEngineStore.getState().initialized,
  clearShadowDrafts: clearLiveShadowDrafts,
  projection(revision: number) {
    const project = useProjectStore.getState().getFullProject()
    const timelineState = useTimelineStore.getState()
    const playheadSec = timelineState.playheadPosition
    const selectedClipIds = useUIStore.getState().selectedItems.map(item => item.id)
    const { projectId, title, selectedClips, inOut: projectInOut } = nativeProjectView({ project, projectId: project.id, revision }, { selectedClipIds })
    const inOut = activeInOut(projectInOut, timelineState)
    return {
      projectId, title, revision, playheadSec, durationSec: calculateProjectDuration(project),
      ...(inOut ? { inOut } : {}),
      selectedClips,
    }
  },
  mentionCatalog(revision: number) {
    const project = useProjectStore.getState().getFullProject()
    const timelineState = useTimelineStore.getState()
    const playheadSec = timelineState.playheadPosition
    const selectedClipIds = useUIStore.getState().selectedItems.map(item => item.id)
    const snapshot = nativeProjectView(
      { project: { ...project, timeline: { ...project.timeline, duration: calculateProjectDuration(project) } }, projectId: project.id, revision },
      { view: 'full', playheadSec, selectedClipIds },
    )
    const inOut = activeInOut(snapshot.inOut, timelineState)
    const trackMeta = new Map((snapshot.tracks || []).map(track => [track.id, track]))
    return {
      projectId: snapshot.projectId,
      title: snapshot.title,
      revision: snapshot.revision,
      playheadSec: snapshot.playheadSec,
      durationSec: snapshot.durationSec,
      ...(inOut ? { inOut } : {}),
      selectedClips: snapshot.selectedClips || [],
      clips: (snapshot.clips || []).slice(0, 24).map(clip => {
        const track = trackMeta.get(clip.trackId)
        return {
          id: clip.id,
          name: clip.name || clip.id,
          trackId: clip.trackId,
          ...(track?.name ? { trackName: track.name } : {}),
          trackType: clip.trackType || track?.type || 'video',
          kind: clip.kind || 'media',
          startSec: clip.startSec,
          endSec: clip.endSec,
        }
      }),
      media: (snapshot.media || []).slice(0, 12).map(item => ({
        id: item.id,
        name: item.name || item.id,
        type: item.type,
        ...(item.durationSec !== undefined ? { durationSec: item.durationSec } : {}),
        missing: item.missing === true,
      })),
      tracks: (snapshot.tracks || []).slice(0, 8).map(track => ({
        id: track.id,
        name: track.name || track.id,
        type: track.type,
        index: track.index,
        clipCount: track.clipCount,
      })),
      markers: (snapshot.markers || []).slice(0, 12).map(marker => ({
        id: marker.id,
        label: marker.label || marker.id,
        timeSec: marker.timeSec,
      })),
    }
  },
}

function activeInOut(
  projectInOut: { inSec: number; outSec: number } | undefined,
  timelineState: { loopEnabled?: boolean; loopStart?: number; loopEnd?: number },
): { inSec: number; outSec: number } | undefined {
  if (
    timelineState.loopEnabled
    && typeof timelineState.loopStart === 'number' && Number.isFinite(timelineState.loopStart) && timelineState.loopStart >= 0
    && typeof timelineState.loopEnd === 'number' && Number.isFinite(timelineState.loopEnd) && timelineState.loopEnd > timelineState.loopStart
  ) {
    return { inSec: timelineState.loopStart, outSec: timelineState.loopEnd }
  }
  if (
    projectInOut
    && Number.isFinite(projectInOut.inSec) && projectInOut.inSec >= 0
    && Number.isFinite(projectInOut.outSec) && projectInOut.outSec > projectInOut.inSec
  ) {
    return { inSec: projectInOut.inSec, outSec: projectInOut.outSec }
  }
  return undefined
}
