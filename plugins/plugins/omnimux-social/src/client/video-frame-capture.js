import { cropRectToPixels } from './cover-crop-math.js'

function canvasToJpegFile(canvas, fileName, quality = 0.92) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error('Failed to encode cover image'))
          return
        }
        const file = typeof File === 'function'
          ? new File([blob], fileName, { type: 'image/jpeg' })
          : Object.assign(blob, { name: fileName })
        resolve(file)
      },
      'image/jpeg',
      quality,
    )
  })
}

/**
 * Draw the current frame of an HTMLVideoElement onto an offscreen canvas and return a JPEG File.
 */
export async function captureFrameFromVideoElement(videoEl, {
  maxEdge = 1920,
  quality = 0.92,
  fileName = 'video-cover.jpg',
} = {}) {
  const vw = Number(videoEl?.videoWidth) || 0
  const vh = Number(videoEl?.videoHeight) || 0
  if (vw <= 0 || vh <= 0) {
    throw new Error('Video dimensions are unavailable for frame capture')
  }
  const scale = Math.min(1, maxEdge / Math.max(vw, vh))
  const width = Math.max(1, Math.round(vw * scale))
  const height = Math.max(1, Math.round(vh * scale))

  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    throw new Error('2D canvas context is unavailable')
  }
  ctx.drawImage(videoEl, 0, 0, width, height)
  const file = await canvasToJpegFile(canvas, fileName, quality)
  return { file, width, height }
}

/**
 * Extract the initial frame from a same-origin video URL using a detached `<video>` element.
 */
export async function extractFirstFrameFromVideoUrl(videoUrl, {
  signal,
  timeoutMs = 15_000,
  maxEdge = 1920,
  quality = 0.92,
  fileName = 'video-first-frame.jpg',
} = {}) {
  if (!videoUrl) {
    throw new Error('Missing video URL for first-frame extraction')
  }
  if (signal?.aborted) {
    const err = new Error('First-frame extraction aborted')
    err.name = 'AbortError'
    throw err
  }

  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.preload = 'auto'
  video.crossOrigin = 'anonymous'

  try {
    await new Promise((resolve, reject) => {
      let settled = false
      let timerId = null

      const finish = (err) => {
        if (settled) return
        settled = true
        if (timerId !== null) clearTimeout(timerId)
        video.removeEventListener('loadeddata', onLoadedData)
        video.removeEventListener('seeked', onSeeked)
        video.removeEventListener('error', onError)
        signal?.removeEventListener?.('abort', onAbort)
        if (err) reject(err)
        else resolve()
      }

      const onAbort = () => {
        const err = new Error('First-frame extraction aborted')
        err.name = 'AbortError'
        finish(err)
      }

      const onError = () => {
        finish(new Error('Unable to decode video stream for cover extraction'))
      }

      const onSeeked = () => {
        if (video.videoWidth > 0 && video.videoHeight > 0) {
          finish()
        }
      }

      const onLoadedData = () => {
        const duration = Number(video.duration)
        const target = Number.isFinite(duration) && duration > 0.2 ? 0.1 : 0
        if (target > 0 && Math.abs(video.currentTime - target) > 0.02) {
          try {
            video.currentTime = target
            return
          } catch {
            // Fall through to capture current ready frame
          }
        }
        if (video.videoWidth > 0 && video.videoHeight > 0) {
          finish()
        }
      }

      timerId = setTimeout(() => {
        finish(new Error('Timed out extracting video first frame'))
      }, timeoutMs)

      signal?.addEventListener?.('abort', onAbort, { once: true })
      video.addEventListener('loadeddata', onLoadedData)
      video.addEventListener('seeked', onSeeked)
      video.addEventListener('error', onError)
      video.src = videoUrl
      video.load()
    })

    if (signal?.aborted) {
      const err = new Error('First-frame extraction aborted')
      err.name = 'AbortError'
      throw err
    }

    return await captureFrameFromVideoElement(video, { maxEdge, quality, fileName })
  } finally {
    try {
      video.pause?.()
      video.removeAttribute('src')
      video.load?.()
    } catch {
      // Ignore cleanup errors on detached element
    }
  }
}

/**
 * Crop a loaded HTMLImageElement using normalized crop coordinates and encode to JPEG File.
 */
export async function cropImageToFile(imageEl, cropRect, {
  maxEdge = 1920,
  quality = 0.92,
  fileName = 'cover-cropped.jpg',
} = {}) {
  const natW = Number(imageEl?.naturalWidth) || 0
  const natH = Number(imageEl?.naturalHeight) || 0
  if (natW <= 0 || natH <= 0) {
    throw new Error('Cover image dimensions are unavailable for cropping')
  }
  const { sx, sy, sw, sh, outW, outH } = cropRectToPixels(cropRect, natW, natH, maxEdge)
  const canvas = document.createElement('canvas')
  canvas.width = outW
  canvas.height = outH
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    throw new Error('2D canvas context is unavailable')
  }
  ctx.drawImage(imageEl, sx, sy, sw, sh, 0, 0, outW, outH)
  const file = await canvasToJpegFile(canvas, fileName, quality)
  return { file, width: outW, height: outH }
}
