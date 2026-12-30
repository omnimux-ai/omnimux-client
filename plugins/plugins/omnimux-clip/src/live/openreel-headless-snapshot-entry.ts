import { ClipDomainError } from '../errors.js'
import { assertMotionPlaybackSafe, projectWithMotionCodeDisabled } from '../client/live/native-motion'
import { syncSpeedEngineForProject } from '../client/live/speed-sync'
import type { Project } from '../client/openreel/core/types/project'
import { getSpeedEngine } from '../client/openreel/core/video/speed-engine'
import { VideoEngine } from '../client/openreel/core/video/video-engine'

interface SnapshotPayload {
  project: Project
  mediaUrls: Record<string, string>
  times: number[]
  requestedTimes?: number[]
}

interface SnapshotFrameOutput {
  timeSec: number
  requestedTimeSec?: number
  width: number
  height: number
  base64: string
}

declare global {
  interface Window {
    __OMNIMUX_SNAPSHOT__?: {
      captureFromUrl: (payloadUrl: string) => Promise<{ frames?: SnapshotFrameOutput[]; error?: { code: string; message: string } }>
    }
  }
}

async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  const chunkSize = 0x8000
  const chunks: string[] = []
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const slice = bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length))
    chunks.push(String.fromCharCode(...slice))
  }
  return btoa(chunks.join(''))
}

async function encodeImageToPngBase64(image: ImageBitmap, width: number, height: number): Promise<string> {
  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(width, height)
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Could not acquire 2D context for snapshot capture.')
    ctx.drawImage(image, 0, 0, width, height)
    const blob = await canvas.convertToBlob({ type: 'image/png' })
    if (blob.type !== 'image/png' || blob.size <= 0) {
      throw new Error('Snapshot PNG encoding returned empty output.')
    }
    return blobToBase64(blob)
  }
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Could not acquire fallback 2D context for snapshot capture.')
  ctx.drawImage(image, 0, 0, width, height)
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
  if (!blob || blob.type !== 'image/png' || blob.size <= 0) {
    throw new Error('Fallback snapshot PNG encoding returned empty output.')
  }
  return blobToBase64(blob)
}

window.__OMNIMUX_SNAPSHOT__ = {
  async captureFromUrl(payloadUrl: string) {
    try {
      const res = await fetch(payloadUrl)
      if (!res.ok) {
        throw new Error(`Failed to fetch snapshot payload (${res.status}).`)
      }
      const payload = (await res.json()) as SnapshotPayload
      const project = structuredClone(payload.project)
      const mediaUrlEntries = Object.entries(payload.mediaUrls ?? {})
      const mediaMap = new Map(mediaUrlEntries)

      for (const item of project.mediaLibrary.items) {
        const url = mediaMap.get(item.id)
        if (!url) continue
        const mediaRes = await fetch(url)
        if (!mediaRes.ok) {
          throw new Error(`Failed to fetch staged media "${item.id}" (${mediaRes.status}).`)
        }
        const blob = await mediaRes.blob()
        item.blob = blob
        item.missing = false
        item.isPlaceholder = false
      }

      if (document.fonts?.ready) {
        await document.fonts.ready.catch(() => undefined)
      }

      syncSpeedEngineForProject(project, getSpeedEngine())
      const renderProject = projectWithMotionCodeDisabled(project)
      const { width, height } = renderProject.settings
      if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 2 || height < 2) {
        throw ClipDomainError.previewNotReady('A valid project resolution is required for frame capture')
      }

      const engine = new VideoEngine({ maxFrames: 16 })
      engine.setParallelDecoding(false)
      await engine.initialize()
      try {
        const frames: SnapshotFrameOutput[] = []
        const times = Array.isArray(payload.times) ? payload.times : []
        const requestedTimes = Array.isArray(payload.requestedTimes) ? payload.requestedTimes : times
        for (let i = 0; i < times.length; i += 1) {
          const time = times[i]
          const requested = requestedTimes[i] ?? time
          assertMotionPlaybackSafe(project, time)
          const rendered = await engine.renderFrame(renderProject, time, width, height, {
            overlaysFromProject: true,
          })
          try {
            if (rendered.width !== width || rendered.height !== height) {
              throw new Error(`Rendered frame size ${rendered.width}x${rendered.height} did not match ${width}x${height}.`)
            }
            const base64 = await encodeImageToPngBase64(rendered.image, rendered.width, rendered.height)
            frames.push({
              timeSec: time,
              ...(requested !== time ? { requestedTimeSec: requested } : {}),
              width: rendered.width,
              height: rendered.height,
              base64,
            })
          } finally {
            rendered.image.close()
          }
        }
        return { frames }
      } finally {
        engine.dispose()
      }
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string') {
        const coded = error as { code: string; message?: unknown }
        return { error: { code: coded.code, message: String(coded.message ?? 'Snapshot failed') } }
      }
      throw error
    }
  },
}
