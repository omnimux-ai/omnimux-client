import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SocialError } from '../errors.js'
import { OBSERVE_EXCLUDED_ATTRIBUTES, extractElementList } from './ios-element-list.js'
import { SCREEN_TRUST, planBatchExecution } from './ios-screen-trust.js'

function waitMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function isJpegMagic(buf) {
  return Boolean(buf && buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff)
}

export function normalizeScreenSize(info) {
  if (!info || typeof info !== 'object') return null
  const nested = info.screenSize && typeof info.screenSize === 'object' ? info.screenSize : info
  const width = Number(info.width ?? nested.width)
  const height = Number(info.height ?? nested.height)
  if (Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0) {
    return { width: Math.round(width), height: Math.round(height) }
  }
  return null
}

/**
 * Create composite observation (compact ElementList + 1x JPEG screenshot) and ScreenTrust
 * batched action executor backed by an existing WDA client and device driver primitives.
 */
export function createIosObserveAndBatch({
  devicesStore,
  platform = process.platform,
  execFileImpl,
  ensureUsbTunnels,
  clientFor,
  getScreenshot,
  performAction,
  launchPlatformApp,
  logger,
} = {}) {
  const lastObservations = new Map()
  const cachedScreens = new Map()
  let obsSeq = 0

  async function compressPngToJpeg1x(pngBuffer, targetWidth = 390, quality = 55) {
    if (platform !== 'darwin' || typeof execFileImpl !== 'function' || !pngBuffer?.length) {
      return null
    }
    const safeWidth = Math.max(320, Math.min(600, Math.round(Number(targetWidth) || 390)))
    const safeQuality = Math.max(20, Math.min(90, Math.round(Number(quality) || 55)))
    const tmpDir = await mkdtemp(join(tmpdir(), 'omx-ios-obs-'))
    const inPath = join(tmpDir, 'screen.png')
    const outPath = join(tmpDir, 'screen.jpg')
    try {
      await writeFile(inPath, pngBuffer)
      await execFileImpl(
        '/usr/bin/sips',
        [
          '-s',
          'format',
          'jpeg',
          '-s',
          'formatOptions',
          String(safeQuality),
          '--resampleWidth',
          String(safeWidth),
          inPath,
          '--out',
          outPath,
        ],
        { timeout: 5000 },
      )
      const jpg = await readFile(outPath)
      if (!isJpegMagic(jpg)) {
        logger?.warn?.('omnimux-social: sips output lacked JPEG magic bytes; keeping PNG screenshot')
        return null
      }
      return { buffer: jpg, mimeType: 'image/jpeg', compressed: true }
    } catch (err) {
      logger?.warn?.('omnimux-social: sips JPEG compression failed; falling back to PNG', {
        error: err instanceof Error ? err.message : String(err),
      })
      return null
    } finally {
      await rm(tmpDir, { recursive: true, force: true }).catch((rmErr) => {
        logger?.warn?.('omnimux-social: observe temp dir cleanup warning', { error: rmErr?.message })
      })
    }
  }

  async function observe(deviceId, options = {}) {
    const device = await devicesStore.getById(deviceId)
    if (device.transport === 'usb') {
      await ensureUsbTunnels(device).catch((err) => {
        logger?.warn?.('omnimux-social: usb tunnel ensure warning on observe', { error: err?.message })
      })
    }
    const client = clientFor(device)
    const includeImage = options.includeImage !== false
    const compressImage = options.compressImage !== false
    const maxElements = options.maxElements ?? 200
    const imageQuality = options.imageQuality ?? 55

    const cachedScreen = cachedScreens.get(device.id) || null
    const [pageSource, activeApp, screenInfo, rawShot] = await Promise.all([
      client.getPageSource({ excludedAttributes: OBSERVE_EXCLUDED_ATTRIBUTES }),
      client.getActiveApp().catch((err) => {
        logger?.warn?.('omnimux-social: observe activeApp fallback', { deviceId: device.id, error: err?.message })
        return null
      }),
      cachedScreen
        ? Promise.resolve(cachedScreen)
        : client.getScreenInfo().catch((err) => {
            logger?.warn?.('omnimux-social: observe screenInfo fallback', { deviceId: device.id, error: err?.message })
            return null
          }),
      includeImage ? getScreenshot(device.id) : Promise.resolve(null),
    ])

    const normalizedScreen = normalizeScreenSize(screenInfo)
    if (normalizedScreen) {
      cachedScreens.set(device.id, normalizedScreen)
    }

    const extracted = extractElementList(pageSource, {
      screen: normalizedScreen,
      maxElements,
    })
    if (!normalizedScreen && extracted.screen?.width > 0 && extracted.screen?.height > 0) {
      cachedScreens.set(device.id, extracted.screen)
    }

    let imageOut = null
    if (includeImage && rawShot?.buffer) {
      let finalBuf = rawShot.buffer
      let finalMime = rawShot.mimeType || 'image/png'
      let compressed = false
      if (compressImage && finalMime === 'image/png') {
        const downscaled = await compressPngToJpeg1x(rawShot.buffer, extracted.screen.width, imageQuality)
        if (downscaled) {
          finalBuf = downscaled.buffer
          finalMime = downscaled.mimeType
          compressed = true
        }
      }
      imageOut = {
        mimeType: finalMime,
        base64: finalBuf.toString('base64'),
        bytes: finalBuf.length,
        compressed,
        via: rawShot.via || 'wda',
      }
    }

    obsSeq += 1
    const observationId = `obs_${obsSeq}`
    const capturedAt = new Date().toISOString()
    const appBundleId = String(activeApp?.bundleId || activeApp?.bundleID || '')

    const cachedEntry = {
      observationId,
      deviceId: device.id,
      capturedAt,
      screen: extracted.screen,
      appBundleId,
      keyboardVisible: extracted.keyboardVisible,
      focusedElement: extracted.focusedElement,
      elements: extracted.elements,
    }
    lastObservations.set(device.id, cachedEntry)

    return {
      ok: true,
      deviceId: device.id,
      observationId,
      capturedAt,
      screen: extracted.screen,
      appBundleId,
      keyboardVisible: extracted.keyboardVisible,
      focusedElement: extracted.focusedElement,
      elementCount: extracted.elements.length,
      truncated: extracted.truncated,
      elements: extracted.elements,
      elementSummary: extracted.elementSummary,
      image: imageOut,
    }
  }

  function resolveElementTap(deviceId, elementIndex, observationId = null) {
    const cached = lastObservations.get(deviceId) || null
    if (!cached) {
      throw new SocialError('conflict', 'No cached observation is available; call observe first before tapping by elementIndex', {
        reason: 'missing-observation',
      })
    }
    if (observationId && cached.observationId !== observationId) {
      throw new SocialError(
        'conflict',
        `Observation "${observationId}" is stale (latest is "${cached.observationId}"); call observe again`,
        { reason: 'stale-observation', latestObservationId: cached.observationId },
      )
    }
    const idx = Number(elementIndex)
    const el = cached.elements.find((item) => item.index === idx) || null
    if (!el) {
      throw new SocialError('invalid-input', `Element #${elementIndex} was not found in observation "${cached.observationId}"`)
    }
    return {
      x: el.centerX,
      y: el.centerY,
      element: el,
      bounds: { x: el.x, y: el.y, width: el.width, height: el.height },
      observationId: cached.observationId,
    }
  }

  async function performBatchActions(deviceId, params = {}) {
    const device = await devicesStore.getById(deviceId)
    if (device.transport === 'usb') {
      await ensureUsbTunnels(device).catch((err) => {
        logger?.warn?.('omnimux-social: usb tunnel ensure warning on batch_actions', { error: err?.message })
      })
    }

    const cachedObs = lastObservations.get(device.id) || null
    if (params.observationId) {
      if (!cachedObs || cachedObs.observationId !== params.observationId) {
        throw new SocialError(
          'conflict',
          `Observation "${params.observationId}" is stale or unavailable; call observe again`,
          { reason: 'stale-observation', latestObservationId: cachedObs?.observationId || null },
        )
      }
    }

    const plan = planBatchExecution(params.actions, cachedObs, {
      maxActions: 16,
      maxTapsTogether: params.maxTapsTogether ?? 8,
    })

    const client = clientFor(device)
    const humanize = params.humanize !== false
    const stepsOut = []
    let tapBatchesUsed = 0

    for (const chunk of plan.chunks) {
      if (chunk.kind === 'tap_group') {
        const points = chunk.items.map((item) => ({
          x: item.target.x,
          y: item.target.y,
          bounds: item.target.bounds,
          gapMs: item.step.gapMs,
        }))
        let tapResult
        if (points.length > 1 || (humanize && points[0].bounds)) {
          tapResult = await client.tapPoints({ points, humanize })
          tapBatchesUsed += 1
        } else {
          tapResult = await client.tap({ x: points[0].x, y: points[0].y })
          tapBatchesUsed += 1
        }
        for (let k = 0; k < chunk.items.length; k += 1) {
          const item = chunk.items[k]
          const landed = tapResult?.points?.[k] || { x: item.target.x, y: item.target.y }
          stepsOut.push({
            index: item.index,
            action: 'tap',
            ok: true,
            elementIndex: item.target.elementIndex,
            label: item.target.element?.label || '',
            x: landed.x,
            y: landed.y,
            coalesced: points.length > 1,
          })
        }
        continue
      }

      const { index, step } = chunk
      switch (step.action) {
        case 'type':
        case 'pasteboard':
        case 'enter':
        case 'swipe':
        case 'home': {
          const res = await performAction(device.id, step)
          stepsOut.push({ index, action: step.action, ok: true, result: res })
          break
        }
        case 'wait':
          if (step.durationMs > 0) await waitMs(step.durationMs)
          stepsOut.push({ index, action: 'wait', ok: true, durationMs: step.durationMs })
          break
        case 'launch_app': {
          const res = await launchPlatformApp(device.id, step.platform, step.bundleId)
          stepsOut.push({ index, action: 'launch_app', ok: true, result: res })
          break
        }
        default:
          throw new SocialError('invalid-input', `Unsupported batch action "${step.action}"`)
      }
    }

    if (plan.finalTrust !== SCREEN_TRUST.AS_OBSERVED) {
      lastObservations.delete(device.id)
    }

    const observation = params.observeAfter === true
      ? await observe(device.id, {
          includeImage: params.includeImage !== false,
          compressImage: params.compressImage !== false,
          maxElements: params.maxElements,
          imageQuality: params.imageQuality,
        })
      : null

    return {
      ok: true,
      deviceId: device.id,
      observationId: cachedObs?.observationId || null,
      executedCount: plan.plannedCount,
      skippedCount: plan.skippedCount,
      finalTrust: plan.finalTrust,
      stopReason: plan.stopReason,
      stoppedAtIndex: plan.stoppedAtIndex,
      tapBatchesUsed,
      steps: stepsOut,
      observation,
    }
  }

  function getCachedObservation(deviceId) {
    return lastObservations.get(deviceId) || null
  }

  function clearDeviceState(deviceId) {
    lastObservations.delete(deviceId)
    cachedScreens.delete(deviceId)
  }

  function clearAll() {
    lastObservations.clear()
    cachedScreens.clear()
  }

  return {
    observe,
    performBatchActions,
    resolveElementTap,
    getCachedObservation,
    clearDeviceState,
    clearAll,
  }
}
