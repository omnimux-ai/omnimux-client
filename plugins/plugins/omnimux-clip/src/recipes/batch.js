import { randomUUID } from 'node:crypto'
import * as nodeFs from 'node:fs'
import { open as openAsync } from 'node:fs/promises'
import { basename, dirname, join, parse as parseFsPath } from 'node:path'
import { ClipDomainError } from '../errors.js'
import { atomicWriteJsonSync } from '../../lib/host-kit.js'
import { inspectStagedMedia, persistToClipVault } from '../media/clipVault.js'
import { probeMediaStreams } from '../media/contactSheet.js'
import { resolveFfmpegBinAsync } from '../motion/ffmpegPipe.js'
import { assertProjectId, ensureClipDirs } from '../paths.js'
import { createNativeProject, nativeTransform } from '../store/nativeProject.js'
import { finite, isRecord, safeText } from '../timeline/nativeProjectFields.js'
import { validateRecipe } from './schema.js'

export const BATCH_STATES = Object.freeze(['queued', 'running', 'done', 'failed', 'canceled'])
export const BATCH_STATUSES = Object.freeze(['queued', 'running', 'done', 'partial', 'failed', 'canceled'])
export const BATCH_MAX_PRODUCTS = 20
export const RECIPE_BATCHES_FILE = 'recipe-batches.json'
const MAX_STORED_BATCHES = 100
const MAX_BATCH_STAGE_BYTES = 512 * 1024 * 1024

async function writeAllBytes(handle, buffer, length, signal) {
  let offset = 0
  while (offset < length) {
    signal?.throwIfAborted?.()
    const { bytesWritten } = await handle.write(buffer, offset, length - offset)
    if (!bytesWritten) {
      throw new ClipDomainError('media-write-failed', 'Short write while staging batch product media.')
    }
    offset += bytesWritten
  }
}

async function assertNoSymlinkAncestorsAsync(absPath) {
  const { root } = parseFsPath(absPath)
  let cursor = absPath
  for (;;) {
    const st = await nodeFs.promises.lstat(cursor)
    if (st.isSymbolicLink()) {
      const isMacRootAlias = process.platform === 'darwin'
        && dirname(cursor) === '/'
        && ((cursor === '/tmp' && (await nodeFs.promises.realpath(cursor)) === '/private/tmp')
          || (cursor === '/var' && (await nodeFs.promises.realpath(cursor)) === '/private/var'))
      if (!isMacRootAlias) {
        throw new ClipDomainError('path-denied', 'Symbolic links are not permitted for batch product media.')
      }
    }
    if (cursor === root || dirname(cursor) === cursor) break
    cursor = dirname(cursor)
  }
}

const ASPECT_DIMENSIONS = Object.freeze({
  '9:16': { width: 1080, height: 1920, frameRate: 30 },
  '16:9': { width: 1920, height: 1080, frameRate: 30 },
  '1:1': { width: 1080, height: 1080, frameRate: 30 },
  '3:4': { width: 1080, height: 1440, frameRate: 30 },
  '4:3': { width: 1440, height: 1080, frameRate: 30 },
})
const DEFAULT_MARKER_COLOR = '#3b82f6'
const DEFAULT_TRANSITION_PARAMS = Object.freeze({
  crossfade: { curve: 'ease' },
  dipToBlack: { curve: 'ease', holdDuration: 0.1 },
  dipToWhite: { curve: 'ease', holdDuration: 0.1 },
  wipe: { curve: 'ease', direction: 'left', softness: 0 },
  slide: { curve: 'ease', direction: 'left', pushOut: false },
  zoom: { curve: 'ease', scale: 2, center: { x: 0.5, y: 0.5 } },
  push: { curve: 'ease', direction: 'left' },
  circleReveal: { curve: 'ease', center: { x: 0.5, y: 0.5 } },
  blur: { curve: 'ease', intensity: 1 },
  whipPan: { curve: 'ease', direction: 'left', blurIntensity: 1 },
  radialWipe: { curve: 'ease', startAngle: -90, clockwise: true },
  pixelate: { curve: 'ease', maxPixelSize: 48 },
  glitch: { curve: 'ease', intensity: 0.08, slices: 12 },
  blinds: { curve: 'ease', count: 8, direction: 'vertical' },
  diamondReveal: { curve: 'ease', center: { x: 0.5, y: 0.5 } },
  spin: { curve: 'ease', rotations: 1 },
  flip: { curve: 'ease', axis: 'horizontal' },
  splitReveal: { curve: 'ease', orientation: 'horizontal' },
  flash: { curve: 'ease', intensity: 1 },
  filmBurn: { curve: 'ease', intensity: 1, warmth: 0.75 },
  mosaic: { curve: 'ease', tiles: 8, randomness: 0.85 },
  ripple: { curve: 'ease', amplitude: 0.04, waves: 3 },
  pageTurn: { curve: 'ease' },
  colorSplit: { curve: 'ease' },
})
const TRANSITION_ALIASES = Object.freeze({
  dissolve: 'crossfade',
  fade: 'crossfade',
  fadeblack: 'dipToBlack',
  fadewhite: 'dipToWhite',
  whip: 'whipPan',
})

function roundSec(value) {
  return Number(Math.max(0, value).toFixed(3))
}

function truncateUtf16(raw, maxUnits) {
  let out = ''
  for (const ch of String(raw ?? '')) {
    if (out.length + ch.length > maxUnits) break
    out += ch
  }
  return out.trim()
}

function isWideCodePoint(cp) {
  return (
    (cp >= 0x1100 && cp <= 0x115f)
    || (cp >= 0x2e80 && cp <= 0x303e)
    || (cp >= 0x3040 && cp <= 0xa4cf)
    || (cp >= 0xac00 && cp <= 0xd7af)
    || (cp >= 0xf900 && cp <= 0xfaff)
    || (cp >= 0xfe10 && cp <= 0xfe6f)
    || (cp >= 0xff01 && cp <= 0xff60)
    || (cp >= 0xffe0 && cp <= 0xffe6)
    || (cp >= 0x20000 && cp <= 0x3ffff)
  )
}

/**
 * 按视觉等宽单元截断（中文/全角记 1.0，英文/数字/半角空格记 0.55），避免英文过早腰斩或中文越界。
 * @param {unknown} raw
 * @param {number} maxUnits
 * @returns {string}
 */
export function truncateVisualWidth(raw, maxUnits) {
  if (!Number.isFinite(maxUnits) || maxUnits <= 0) return ''
  let out = ''
  let used = 0
  for (const ch of String(raw ?? '')) {
    const cp = ch.codePointAt(0) ?? 0
    const w = isWideCodePoint(cp) ? 1 : 0.55
    if (used + w > maxUnits + 1e-6) break
    used += w
    out += ch
  }
  return out.trim()
}

async function probeProductMediaBestEffort(filePath, probeMedia) {
  try {
    if (typeof probeMedia === 'function') {
      return await probeMedia(filePath)
    }
    const bin = await resolveFfmpegBinAsync()
    if (!bin || bin.missing || !bin.ffprobe) return null
    return await probeMediaStreams({ bin, filePath })
  } catch (err) {
    console.warn('[omnimux-clip] recipe batch media probe skipped:', err instanceof Error ? err.message : String(err))
    return null
  }
}

function resolveCanvasSettings(aspect, warnings) {
  const key = typeof aspect === 'string' ? aspect.trim() : ''
  if (Object.hasOwn(ASPECT_DIMENSIONS, key)) return { ...ASPECT_DIMENSIONS[key] }
  warnings.push(`未识别配方画幅「${key || 'unknown'}」，已回退为 1080×1920（9:16）工程设置。`)
  return { ...ASPECT_DIMENSIONS['9:16'] }
}

function interpolateCopy(template, product, fallback, maxChars) {
  const fields = {
    name: safeText(product?.name, 120) || '',
    brand: safeText(product?.brand, 120) || '',
    selling_points: safeText(product?.selling_points, 600) || '',
    features: safeText(product?.features, 600) || '',
    price: safeText(product?.price, 80) || '',
    promotion: safeText(product?.promotion, 240) || '',
    target_audience: safeText(product?.target_audience, 240) || '',
    description: safeText(product?.description, 600) || '',
  }
  const raw = typeof template === 'string' ? template : ''
  const replaced = raw.replace(/\{\{\s*(?:product\.)?([a-z_]+)\s*\}\}/gi, (_match, rawKey) => {
    const k = String(rawKey || '').toLowerCase()
    return Object.hasOwn(fields, k) ? fields[k] : ''
  }).replace(/\s+/g, ' ').trim()

  let chosen = replaced
  if (!chosen) {
    chosen = [fields.selling_points, fields.features, safeText(fallback, 240), fields.name].find(Boolean) || '商品亮点展示'
  }
  const cap = Number.isInteger(maxChars) && maxChars > 0 ? Math.min(maxChars, 200) : 200
  return truncateVisualWidth(chosen, cap) || fields.name || '商品展示'
}

async function stageProductMediaToVault({ fs, paths, productView, now, warnings, probeMedia, getMediaResolver, signal }) {
  ensureClipDirs(paths, fs)
  const rawMedia = Array.isArray(productView?.media) ? productView.media : []
  const candidates = rawMedia.filter((row) => {
    const kind = row?.kind ?? row?.bucket
    return row && typeof row.real_path === 'string' && row.real_path.trim() !== ''
      && (kind === 'image' || kind === 'video')
  })
  candidates.sort((a, b) => {
    const aCover = a.id && a.id === productView?.cover_media_id ? 0 : 1
    const bCover = b.id && b.id === productView?.cover_media_id ? 0 : 1
    return aCover - bCover
  })

  const vaulted = []
  const seenPaths = new Set()
  const resolver = getMediaResolver?.()
  for (let i = 0; i < candidates.length; i += 1) {
    const item = candidates[i]
    if (seenPaths.has(item.real_path)) continue
    seenPaths.add(item.real_path)

    const safeBase = truncateUtf16(basename(item.original_name || item.real_path) || `product_${i + 1}`, 120)
    const stagedTmp = join(paths.tmpDir, `batch-stage-${randomUUID()}-${safeBase.replace(/[^A-Za-z0-9._-]/g, '_')}`)
    try {
      if (resolver && typeof resolver.open === 'function' && item.id && productView?.id) {
        const opened = await resolver.open(
          { v: 1, scope: 'product-media', productId: productView.id, mediaId: item.id },
          {},
          signal,
        )
        if (!Number.isFinite(opened?.size) || opened.size <= 0 || opened.size > MAX_BATCH_STAGE_BYTES) {
          throw new ClipDomainError('media-too-large', 'Batch product media exceeds allowed size bounds.')
        }
        const out = await openAsync(stagedTmp, nodeFs.constants.O_WRONLY | nodeFs.constants.O_CREAT | nodeFs.constants.O_TRUNC | (nodeFs.constants.O_NOFOLLOW ?? 0), 0o600)
        try {
          let written = 0
          for await (const chunk of opened.openRange(0, opened.size - 1, signal)) {
            signal?.throwIfAborted?.()
            written += chunk.length
            if (written > MAX_BATCH_STAGE_BYTES) {
              throw new ClipDomainError('media-too-large', 'Batch product media exceeded allowed size bounds while streaming.')
            }
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
            await writeAllBytes(out, buf, buf.length, signal)
          }
        } finally {
          await out.close()
        }
      } else {
        await assertNoSymlinkAncestorsAsync(item.real_path)
        const flags = nodeFs.constants.O_RDONLY | (nodeFs.constants.O_NOFOLLOW ?? 0)
        const src = await openAsync(item.real_path, flags)
        try {
          const st = await src.stat()
          if (!st.isFile() || st.size <= 0 || st.size > MAX_BATCH_STAGE_BYTES) {
            throw new ClipDomainError('media-too-large', 'Batch product media exceeds allowed size bounds.')
          }
          const out = await openAsync(stagedTmp, nodeFs.constants.O_WRONLY | nodeFs.constants.O_CREAT | nodeFs.constants.O_TRUNC | (nodeFs.constants.O_NOFOLLOW ?? 0), 0o600)
          try {
            const buf = Buffer.allocUnsafe(256 * 1024)
            let total = 0
            for (;;) {
              signal?.throwIfAborted?.()
              const { bytesRead } = await src.read(buf, 0, buf.length, null)
              if (bytesRead === 0) break
              total += bytesRead
              if (total > MAX_BATCH_STAGE_BYTES) {
                throw new ClipDomainError('media-too-large', 'Batch product media exceeded allowed size bounds while reading.')
              }
              await writeAllBytes(out, buf, bytesRead, signal)
            }
          } finally {
            await out.close()
          }
        } finally {
          await src.close()
        }
      }
      const inspected = await inspectStagedMedia({
        paths,
        tempPath: stagedTmp,
        fileName: safeBase,
      })
      const probed = await probeProductMediaBestEffort(inspected.stagedPath, probeMedia)
      const persisted = await persistToClipVault({
        paths,
        stagedPath: inspected.stagedPath,
        sha256: inspected.sha256,
        size: inspected.size,
        mimeType: inspected.mimeType,
      })
      const mediaType = inspected.mimeType.startsWith('video/') ? 'video' : 'image'
      const mediaId = `med_prod_${i + 1}_${persisted.sha256.slice(0, 8)}`
      const probedDuration = Number.isFinite(Number(probed?.durationSec)) && Number(probed.durationSec) > 0
        ? roundSec(Number(probed.durationSec))
        : 0
      const probedWidth = Number.isFinite(Number(probed?.width)) && Number(probed.width) > 0
        ? Math.floor(Number(probed.width))
        : 0
      const probedHeight = Number.isFinite(Number(probed?.height)) && Number(probed.height) > 0
        ? Math.floor(Number(probed.height))
        : 0
      const probedFps = Number.isFinite(Number(probed?.fps)) && Number(probed.fps) > 0
        ? Number(probed.fps)
        : 30
      vaulted.push({
        mediaItem: {
          id: mediaId,
          name: inspected.fileName,
          type: mediaType,
          metadata: {
            duration: probedDuration,
            width: probedWidth,
            height: probedHeight,
            frameRate: probedFps,
            codec: typeof probed?.codec === 'string' ? probed.codec : '',
            sampleRate: 0,
            channels: 0,
            fileSize: persisted.size,
          },
          sourceFile: {
            name: inspected.fileName,
            size: persisted.size,
            lastModified: now,
          },
          omnimuxSource: {
            id: mediaId,
            version: `sha256:${persisted.sha256}`,
            digest: persisted.sha256,
            handle: persisted.handle,
          },
          sourceRef: {
            kind: 'indexeddb',
            key: mediaId,
            digest: persisted.sha256,
          },
          missing: false,
          isPlaceholder: false,
        },
        mediaId,
        mediaType,
        sha256: persisted.sha256,
      })
    } catch (error) {
      console.warn('[omnimux-clip] Skipping unreadable product media in batch assembly:', safeBase, error)
      warnings.push(`商品素材「${safeBase}」未入库（${error?.code || error?.message || 'unreadable'}），已自动跳过。`)
    } finally {
      fs.rmSync(stagedTmp, { force: true })
    }
  }
  return vaulted
}

/**
 * Deterministically assemble a native OpenReel project from a validated replication recipe
 * and one product view. Reads usable product files read-only into `clip-vault`; falls back
 * to a subtitle + marker scaffold with explicit warnings when a product has no visual media.
 */
export async function buildProjectFromRecipeAndProduct({
  recipe,
  productView,
  paths,
  fs = nodeFs,
  projectId,
  projectName,
  projectNamePrefix,
  now = Date.now(),
  probeMedia,
  getMediaResolver,
  signal,
}) {
  const checked = validateRecipe(recipe)
  if (!checked.ok) {
    throw new ClipDomainError('recipe-invalid', `The recipe is invalid: ${checked.errors.slice(0, 5).join('; ')}`, {
      errors: checked.errors,
      warnings: checked.warnings,
    })
  }
  if (!isRecord(productView) || typeof productView.name !== 'string' || !productView.name.trim()) {
    throw new ClipDomainError('batch-invalid', 'Product record must have a valid display name.')
  }

  const validRecipe = checked.recipe
  const warnings = [...checked.warnings]
  const resolvedId = assertProjectId(projectId || `clip_${randomUUID()}`)
  const defaultTitle = projectNamePrefix
    ? `${String(projectNamePrefix).trim()} - ${productView.name.trim()}`
    : `${validRecipe.name} - ${productView.name.trim()}`
  const resolvedName = truncateUtf16(projectName || defaultTitle, 120) || resolvedId

  const settings = resolveCanvasSettings(validRecipe.scope.aspect, warnings)
  const project = createNativeProject(resolvedId, resolvedName, now)
  project.settings = { ...project.settings, ...settings }

  const vaulted = await stageProductMediaToVault({ fs, paths, productView, now, warnings, probeMedia, getMediaResolver, signal })
  project.mediaLibrary.items = vaulted.map((entry) => entry.mediaItem)

  const videoTrack = {
    id: 'tr_video_main',
    name: '主视觉轨',
    type: 'video',
    clips: [],
    transitions: [],
    locked: false,
    hidden: false,
    muted: false,
    solo: false,
  }
  const textTrack = {
    id: 'tr_text_main',
    name: '字幕轨',
    type: 'text',
    clips: [],
    transitions: [],
    locked: false,
    hidden: false,
    muted: false,
    solo: false,
  }

  if (vaulted.length === 0) {
    warnings.push(`商品「${productView.name.trim()}」缺少可用的实拍图片或视频素材，已生成含分段与字幕结构的工程脚手架。`)
  }

  const slotMap = new Map(validRecipe.slots.map((s) => [s.id, s]))
  const createdClipIds = []
  let cursor = 0

  validRecipe.segments.forEach((seg, index) => {
    const startSec = roundSec(cursor)
    const durSec = roundSec(Math.max(0.05, finite(seg.durationSec, 1)))
    const firstSlot = slotMap.get(seg.slots?.[0])
    const copyText = interpolateCopy(seg.copy?.template, productView, firstSlot?.fallback || seg.role, seg.copy?.maxChars)

    if (vaulted.length > 0) {
      const chosen = vaulted[index % vaulted.length]
      const clipId = `clip_seg_${index + 1}`
      const meta = chosen.mediaItem.metadata
      let clipOutPoint = durSec
      if (chosen.mediaType === 'video' && meta.duration > 0 && durSec > meta.duration + 0.05) {
        clipOutPoint = meta.duration
        warnings.push(`片段「${seg.role || clipId}」需求时长 ${durSec}s 超过视频素材「${chosen.mediaItem.name}」实测时长 ${meta.duration}s，已将 outPoint 限制为 ${clipOutPoint}s。`)
      }
      if (meta.width > 0 && meta.height > 0 && settings.height > 0) {
        const srcRatio = meta.width / meta.height
        const dstRatio = settings.width / settings.height
        const retainedShare = Math.min(srcRatio / dstRatio, dstRatio / srcRatio)
        if (retainedShare < 0.8) {
          const lossPct = Math.round((1 - retainedShare) * 100)
          warnings.push(`素材「${chosen.mediaItem.name}」（${meta.width}x${meta.height}）在 ${settings.width}x${settings.height} cover 模式下约裁切 ${lossPct}% 画面区域，请抽检主体是否居中。`)
        }
      }
      videoTrack.clips.push({
        id: clipId,
        trackId: videoTrack.id,
        mediaId: chosen.mediaId,
        name: truncateUtf16(seg.role || `片段 ${index + 1}`, 80) || `片段 ${index + 1}`,
        startTime: startSec,
        duration: durSec,
        inPoint: 0,
        outPoint: clipOutPoint,
        volume: 1,
        transform: nativeTransform({ fitMode: 'cover' }),
      })
      createdClipIds.push({ index, clipId, duration: durSec, transitionOut: seg.transitionOut })
    }

    project.timeline.subtitles.push({
      id: `sub_${index + 1}`,
      trackId: textTrack.id,
      text: copyText,
      startTime: startSec,
      endTime: roundSec(startSec + durSec),
    })

    project.timeline.markers.push({
      id: `mk_${index + 1}`,
      time: startSec,
      timeSec: startSec,
      label: truncateUtf16(seg.role || seg.id || `片段 ${index + 1}`, 40) || `片段 ${index + 1}`,
      color: DEFAULT_MARKER_COLOR,
    })

    cursor = roundSec(cursor + durSec)
  })

  for (let i = 0; i < createdClipIds.length - 1; i += 1) {
    const current = createdClipIds[i]
    const next = createdClipIds[i + 1]
    const rawType = typeof current.transitionOut?.type === 'string' ? current.transitionOut.type.trim() : ''
    if (rawType && rawType !== 'cut' && rawType !== 'none') {
      const canonicalType = TRANSITION_ALIASES[rawType]
        ?? (Object.hasOwn(DEFAULT_TRANSITION_PARAMS, rawType) ? rawType : 'crossfade')
      const maxDur = Math.max(0.05, Math.min(current.duration, next.duration))
      const requestedDur = finite(current.transitionOut.durationSec, 0.35)
      const trDuration = roundSec(Math.min(maxDur, Math.max(0.05, requestedDur)))
      videoTrack.transitions.push({
        id: `tr_seg_${current.index + 1}`,
        clipAId: current.clipId,
        clipBId: next.clipId,
        type: canonicalType,
        duration: trDuration,
        params: { ...DEFAULT_TRANSITION_PARAMS[canonicalType] },
      })
    }
  }

  project.timeline.tracks = [videoTrack, textTrack]
  project.timeline.duration = cursor

  return {
    project,
    summary: {
      projectId: resolvedId,
      projectName: resolvedName,
      aspect: validRecipe.scope.aspect,
      durationSec: cursor,
      segmentCount: validRecipe.segments.length,
      clipCount: videoTrack.clips.length,
      subtitleCount: project.timeline.subtitles.length,
      mediaCount: project.mediaLibrary.items.length,
    },
    warnings: [...new Set(warnings)],
  }
}

function computeBatchStatus(items) {
  if (items.some((item) => item.status === 'running')) return 'running'
  if (items.some((item) => item.status === 'queued')) return 'queued'
  if (items.length > 0 && items.every((item) => item.status === 'canceled')) return 'canceled'
  const doneCount = items.filter((item) => item.status === 'done').length
  const failedOrCanceled = items.filter((item) => item.status === 'failed' || item.status === 'canceled').length
  if (doneCount > 0 && failedOrCanceled > 0) return 'partial'
  if (failedOrCanceled > 0) return 'failed'
  return 'done'
}

function summarizeCounts(items) {
  return {
    total: items.length,
    queued: items.filter((i) => i.status === 'queued').length,
    running: items.filter((i) => i.status === 'running').length,
    done: items.filter((i) => i.status === 'done').length,
    failed: items.filter((i) => i.status === 'failed').length,
    canceled: items.filter((i) => i.status === 'canceled').length,
  }
}

function toPublicItem(item) {
  return {
    productId: item.productId,
    productName: item.productName,
    status: item.status,
    ...(item.projectId ? { projectId: item.projectId } : {}),
    ...(item.projectName ? { projectName: item.projectName } : {}),
    ...(item.aspect ? { aspect: item.aspect } : {}),
    ...(item.durationSec !== undefined ? { durationSec: item.durationSec } : {}),
    ...(item.clipCount !== undefined ? { clipCount: item.clipCount } : {}),
    ...(item.subtitleCount !== undefined ? { subtitleCount: item.subtitleCount } : {}),
    ...(item.mediaCount !== undefined ? { mediaCount: item.mediaCount } : {}),
    ...(Array.isArray(item.warnings) && item.warnings.length > 0 ? { warnings: item.warnings } : {}),
    ...(item.errorCode ? { errorCode: item.errorCode } : {}),
    ...(item.errorMessage ? { errorMessage: item.errorMessage } : {}),
    ...(item.startedAt ? { startedAt: item.startedAt } : {}),
    ...(item.finishedAt ? { finishedAt: item.finishedAt } : {}),
  }
}

function toPublicBatch(batch) {
  return {
    batchId: batch.batchId,
    recipeAssetId: batch.recipeAssetId,
    recipeName: batch.recipeName,
    ...(batch.projectNamePrefix ? { projectNamePrefix: batch.projectNamePrefix } : {}),
    status: batch.status,
    counts: summarizeCounts(batch.items),
    items: batch.items.map(toPublicItem),
    createdAt: batch.createdAt,
    updatedAt: batch.updatedAt,
  }
}

/**
 * Persistent sequential batch replication service.
 * Writes `<clipDir>/recipe-batches.json` atomically at every state transition and recovers
 * interrupted `running` items to `failed` (`batch-interrupted`) on host startup.
 */
export function createRecipeBatchService({
  paths,
  fs = nodeFs,
  store,
  recipeStore,
  getProductsLibrary,
  getMediaResolver,
  getHubEvents,
  now = () => Date.now(),
  onItemStep,
}) {
  ensureClipDirs(paths, fs)
  const persistFile = join(paths.dir, RECIPE_BATCHES_FILE)
  const activeWorkers = new Map()
  const canceledIds = new Set()
  const emittedBatchIds = new Set()
  let disposed = false

  function emitBatchFunnelIfTerminal(batch) {
    if (typeof getHubEvents !== 'function') return
    if (!['done', 'partial', 'failed', 'canceled'].includes(batch.status)) return
    if (emittedBatchIds.has(batch.batchId)) return
    emittedBatchIds.add(batch.batchId)
    try {
      const bus = getHubEvents()
      if (!bus || typeof bus.emit !== 'function') return
      const counts = summarizeCounts(batch.items)
      const firstErrorCode = batch.items.find((item) => item.errorCode)?.errorCode
      const durationMs = typeof batch.createdAt === 'number' ? Math.max(0, now() - batch.createdAt) : undefined
      bus.emit({
        type: 'omnimux:funnel',
        payload: {
          event: 'funnel-clip-export',
          mode: 'recipe_batch',
          status: batch.status,
          itemCount: counts.total,
          succeededCount: counts.done,
          failedCount: counts.failed,
          ...(durationMs !== undefined ? { durationMs } : {}),
          ...(firstErrorCode ? { errorCode: firstErrorCode } : {}),
        },
      })
    } catch (error) {
      console.debug('[omnimux-clip] recipe batch funnel emit failed:', error instanceof Error ? error.message : String(error))
    }
  }

  function writeAtomicJson(data) {
    atomicWriteJsonSync(persistFile, data, {
      ...(fs !== nodeFs ? { fs } : {}),
      mode: 0o600,
      fsync: true,
    })
  }

  function loadAndRecover() {
    if (!fs.existsSync(persistFile)) return []
    let parsed
    try {
      parsed = JSON.parse(fs.readFileSync(persistFile, 'utf8'))
    } catch (error) {
      const backup = `${persistFile}.corrupt-${now()}`
      try { fs.renameSync(persistFile, backup) } catch (err) {
        console.warn('[omnimux-clip] Failed rotating corrupt batch state file:', err)
      }
      console.warn('[omnimux-clip] Resetting unreadable recipe-batches state:', error)
      return []
    }
    const list = Array.isArray(parsed?.batches) ? parsed.batches : []
    let mutated = false
    const ts = now()
    for (const batch of list) {
      if (!Array.isArray(batch?.items)) continue
      for (const item of batch.items) {
        if (item.status === 'running' || item.status === 'queued') {
          item.status = 'failed'
          item.errorCode = 'batch-interrupted'
          item.errorMessage = 'Batch execution was interrupted before completion. Retry to resume.'
          item.finishedAt = ts
          mutated = true
        }
      }
      const nextStatus = computeBatchStatus(batch.items)
      if (batch.status !== nextStatus) {
        batch.status = nextStatus
        batch.updatedAt = ts
        mutated = true
      }
    }
    if (mutated) writeAtomicJson({ version: 1, batches: list })
    return list
  }

  let batches = loadAndRecover()

  function saveState() {
    if (batches.length > MAX_STORED_BATCHES) batches = batches.slice(0, MAX_STORED_BATCHES)
    writeAtomicJson({ version: 1, batches })
  }

  function findBatch(batchId) {
    if (typeof batchId !== 'string' || !batchId.trim()) {
      throw new ClipDomainError('batch-invalid', 'batchId is required.')
    }
    const found = batches.find((b) => b.batchId === batchId)
    if (!found) throw new ClipDomainError('batch-not-found', `No recipe batch found with id ${batchId}.`)
    return found
  }

  async function processBatch(batchId) {
    const batch = batches.find((b) => b.batchId === batchId)
    if (!batch) return
    while (!disposed && !canceledIds.has(batchId)) {
      const nextItem = batch.items.find((item) => item.status === 'queued')
      if (!nextItem) break

      nextItem.status = 'running'
      nextItem.startedAt = now()
      delete nextItem.finishedAt
      delete nextItem.errorCode
      delete nextItem.errorMessage
      batch.status = computeBatchStatus(batch.items)
      batch.updatedAt = now()
      saveState()

      if (typeof onItemStep === 'function') {
        await onItemStep('running', batch, nextItem)
      }

      if (disposed) {
        const stopTs = now()
        nextItem.status = 'failed'
        nextItem.errorCode = 'batch-interrupted'
        nextItem.errorMessage = 'Batch service stopped before completion.'
        nextItem.finishedAt = stopTs
        for (const rem of batch.items) {
          if (rem.status === 'queued') {
            rem.status = 'failed'
            rem.errorCode = 'batch-interrupted'
            rem.errorMessage = 'Batch service stopped before completion.'
            rem.finishedAt = stopTs
          }
        }
        batch.status = computeBatchStatus(batch.items)
        batch.updatedAt = stopTs
        saveState()
        break
      }

      if (canceledIds.has(batchId)) {
        nextItem.status = 'canceled'
        nextItem.finishedAt = now()
        for (const rem of batch.items) {
          if (rem.status === 'queued') rem.status = 'canceled'
        }
        batch.status = computeBatchStatus(batch.items)
        batch.updatedAt = now()
        saveState()
        break
      }

      try {
        const lib = getProductsLibrary?.()
        if (!lib || typeof lib.getView !== 'function') {
          throw new ClipDomainError('products-library-unavailable', 'The products library service is not mounted.')
        }
        const productView = lib.getView(nextItem.productId)
        if (!productView) {
          throw new ClipDomainError('product-not-found', `Product ${nextItem.productId} was not found in the products library.`)
        }
        nextItem.productName = productView.name
        const recipe = batch.recipeSnapshot ?? (await recipeStore.get(batch.recipeAssetId)).recipe
        const built = await buildProjectFromRecipeAndProduct({
          recipe,
          productView,
          paths,
          fs,
          projectNamePrefix: batch.projectNamePrefix,
          now: now(),
          getMediaResolver,
        })
        if (disposed) {
          const stopTs = now()
          nextItem.status = 'failed'
          nextItem.errorCode = 'batch-interrupted'
          nextItem.errorMessage = 'Batch service stopped before completion.'
          nextItem.finishedAt = stopTs
          for (const rem of batch.items) {
            if (rem.status === 'queued') {
              rem.status = 'failed'
              rem.errorCode = 'batch-interrupted'
              rem.errorMessage = 'Batch service stopped before completion.'
              rem.finishedAt = stopTs
            }
          }
        } else if (canceledIds.has(batchId)) {
          nextItem.status = 'canceled'
          nextItem.finishedAt = now()
        } else {
          store.save(built.project.id, built.project, { expectedRevision: 0, revision: 1 })
          nextItem.status = 'done'
          nextItem.projectId = built.summary.projectId
          nextItem.projectName = built.summary.projectName
          nextItem.aspect = built.summary.aspect
          nextItem.durationSec = built.summary.durationSec
          nextItem.clipCount = built.summary.clipCount
          nextItem.subtitleCount = built.summary.subtitleCount
          nextItem.mediaCount = built.summary.mediaCount
          nextItem.warnings = built.warnings
          nextItem.finishedAt = now()
        }
      } catch (error) {
        if (canceledIds.has(batchId)) {
          nextItem.status = 'canceled'
        } else {
          console.warn('[omnimux-clip] Batch item assembly failed:', nextItem.productId, error)
          nextItem.status = 'failed'
          nextItem.errorCode = typeof error?.code === 'string' ? error.code : 'batch-item-failed'
          nextItem.errorMessage = safeText(String(error?.message || 'Batch item failed.'), 300) || 'Batch item failed.'
        }
        nextItem.finishedAt = now()
      }

      batch.status = computeBatchStatus(batch.items)
      batch.updatedAt = now()
      saveState()
    }
    emitBatchFunnelIfTerminal(batch)
  }

  function startWorker(batchId) {
    if (disposed || activeWorkers.has(batchId)) return activeWorkers.get(batchId)
    const promise = (async () => {
      await Promise.resolve()
      await processBatch(batchId)
    })().finally(() => {
      activeWorkers.delete(batchId)
    })
    activeWorkers.set(batchId, promise)
    return promise
  }

  async function create({ recipeAssetId, productIds, projectNamePrefix } = {}) {
    if (typeof recipeAssetId !== 'string' || !recipeAssetId.trim()) {
      throw new ClipDomainError('batch-invalid', 'recipeAssetId is required.')
    }
    if (!Array.isArray(productIds) || productIds.length === 0) {
      throw new ClipDomainError('batch-invalid', 'productIds must be a non-empty array of product IDs or handles.')
    }
    const cleanIds = []
    const seen = new Set()
    for (const rawId of productIds) {
      let pid = typeof rawId === 'string' ? rawId.trim() : ''
      for (const prefix of ['@product/', '@products/', '@产品/', '@materials/products/']) {
        if (pid.startsWith(prefix)) {
          pid = pid.slice(prefix.length).split('/')[0] || ''
          if (pid.toLowerCase().endsWith('.json') || pid.toLowerCase().endsWith('.prd')) {
            pid = pid.slice(0, pid.lastIndexOf('.'))
          }
          pid = pid.trim()
          break
        }
      }
      if (!pid) throw new ClipDomainError('batch-invalid', 'productIds cannot contain empty values.')
      if (!seen.has(pid)) {
        seen.add(pid)
        cleanIds.push(pid)
      }
    }
    if (cleanIds.length > BATCH_MAX_PRODUCTS) {
      throw new ClipDomainError('batch-invalid', `productIds cannot exceed ${BATCH_MAX_PRODUCTS} products per batch.`)
    }

    const lib = getProductsLibrary?.()
    if (!lib || typeof lib.getView !== 'function') {
      throw new ClipDomainError('products-library-unavailable', 'The products library service is not mounted.')
    }

    const loaded = await recipeStore.get(recipeAssetId.trim())
    if (!loaded.valid || !loaded.recipe) {
      throw new ClipDomainError('recipe-invalid', 'Cannot run batch replication with an invalid recipe.', {
        errors: loaded.errors,
        warnings: loaded.warnings,
      })
    }

    const ts = now()
    const prefix = typeof projectNamePrefix === 'string' && projectNamePrefix.trim()
      ? truncateUtf16(projectNamePrefix.trim(), 40)
      : undefined
    const batch = {
      batchId: `batch_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
      recipeAssetId: loaded.assetId,
      recipeName: loaded.name,
      ...(prefix ? { projectNamePrefix: prefix } : {}),
      recipeSnapshot: loaded.recipe,
      status: 'queued',
      items: cleanIds.map((pid) => {
        const view = lib.getView(pid)
        return {
          productId: pid,
          productName: view?.name || pid,
          status: 'queued',
        }
      }),
      createdAt: ts,
      updatedAt: ts,
    }
    batches.unshift(batch)
    saveState()
    startWorker(batch.batchId)
    return toPublicBatch(batch)
  }

  function list({ recipeAssetId, limit = 30 } = {}) {
    const cleanLimit = Number.isInteger(limit) ? Math.min(Math.max(limit, 1), 100) : 30
    const filtered = typeof recipeAssetId === 'string' && recipeAssetId.trim()
      ? batches.filter((b) => b.recipeAssetId === recipeAssetId.trim())
      : batches
    const out = filtered.slice(0, cleanLimit).map(toPublicBatch)
    return { count: out.length, batches: out }
  }

  function get(batchId) {
    return toPublicBatch(findBatch(batchId))
  }

  function cancel(batchId) {
    const batch = findBatch(batchId)
    const hasActive = batch.items.some((item) => item.status === 'queued' || item.status === 'running')
    if (!hasActive) {
      throw new ClipDomainError('batch-conflict', 'Batch has no queued or running items to cancel.')
    }
    canceledIds.add(batchId)
    const ts = now()
    for (const item of batch.items) {
      if (item.status === 'queued') {
        item.status = 'canceled'
        item.finishedAt = ts
      }
    }
    batch.status = computeBatchStatus(batch.items)
    batch.updatedAt = ts
    saveState()
    emitBatchFunnelIfTerminal(batch)
    return toPublicBatch(batch)
  }

  async function retry(batchId, { productIds } = {}) {
    const batch = findBatch(batchId)
    if (activeWorkers.has(batchId) || batch.items.some((item) => item.status === 'running')) {
      throw new ClipDomainError('batch-conflict', 'Cannot retry while batch items are still running.')
    }
    let targetSet = null
    if (productIds !== undefined) {
      if (!Array.isArray(productIds) || productIds.length === 0) {
        throw new ClipDomainError('batch-invalid', 'productIds must be a non-empty array of product IDs or handles.')
      }
      targetSet = new Set()
      for (const rawId of productIds) {
        const pid = typeof rawId === 'string' ? rawId.trim() : ''
        if (!pid) throw new ClipDomainError('batch-invalid', 'productIds cannot contain empty values.')
        targetSet.add(pid)
      }
    }
    const retryable = batch.items.filter((item) => (
      (item.status === 'failed' || item.status === 'canceled')
      && (!targetSet || targetSet.has(item.productId))
    ))
    if (retryable.length === 0) {
      throw new ClipDomainError('batch-conflict', 'No failed or canceled items are available to retry.')
    }
    const ts = now()
    for (const item of retryable) {
      item.status = 'queued'
      delete item.errorCode
      delete item.errorMessage
      delete item.startedAt
      delete item.finishedAt
      delete item.projectId
      delete item.projectName
      delete item.aspect
      delete item.durationSec
      delete item.clipCount
      delete item.subtitleCount
      delete item.mediaCount
      delete item.warnings
    }
    canceledIds.delete(batchId)
    emittedBatchIds.delete(batchId)
    batch.status = computeBatchStatus(batch.items)
    batch.updatedAt = ts
    saveState()
    startWorker(batchId)
    return toPublicBatch(batch)
  }

  async function waitForIdle(batchId) {
    const worker = activeWorkers.get(batchId)
    if (worker) await worker
    return get(batchId)
  }

  function dispose() {
    disposed = true
  }

  return { create, list, get, cancel, retry, waitForIdle, dispose }
}

/**
 * Shared domain entry behind HTTP `/recipe-batches*` and Agent tool `clip_recipe_batch`.
 */
export async function runRecipeBatch(service, args = {}) {
  const action = args.action ?? 'list'
  if (action === 'list') {
    return service.list({ recipeAssetId: args.recipeAssetId, limit: args.limit })
  }
  if (action === 'get') {
    return service.get(args.batchId)
  }
  if (action === 'create') {
    const created = await service.create({
      recipeAssetId: args.recipeAssetId,
      productIds: args.productIds,
      projectNamePrefix: args.projectNamePrefix,
    })
    return args.wait === true ? service.waitForIdle(created.batchId) : created
  }
  if (action === 'cancel') {
    return service.cancel(args.batchId)
  }
  if (action === 'retry') {
    const retried = await service.retry(args.batchId, { productIds: args.productIds })
    return args.wait === true ? service.waitForIdle(retried.batchId) : retried
  }
  throw new ClipDomainError('batch-invalid', 'action must be create, list, get, cancel or retry.')
}
