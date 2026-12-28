/**
 * Capture the desktop and mobile first screens of one landing page.
 *
 * Two viewports, one browser, real overlap: both page targets are attached and
 * navigated under `Promise.allSettled`, so the wall-clock cost is the slower
 * viewport rather than the sum. The PNGs come back as in-memory buffers only —
 * persistence happens later, and only once the draft has proved usable
 * (spec §3).
 *
 * This function never rejects. Every failure — no browser, a launch error, a
 * navigation timeout, an exhausted budget — is converted into a `screenshots`
 * report carrying a reason code, leaving the caller free to answer HTTP 200
 * with the text fields and the brand strategy intact.
 *
 * Spec: `specs/digital-product-website-screenshots.spec.md` §2, §3, §4.
 */
import { crc32, inflateSync } from 'node:zlib'
import { launchBrowser, attachPage, defaultSleep, CdpError } from './cdp-client.js'
import { locateBrowser } from './chrome-locator.js'
import {
  BLANK_FRAME_HEADER_FLOOR,
  BLANK_FRAME_MAX_BYTES,
  BLANK_FRAME_MIN_DIM,
  NAV_TIMEOUT_MS,
  PNG_IHDR_HEIGHT_OFFSET,
  PNG_IHDR_WIDTH_OFFSET,
  RETRY_CAPTURE_HEADROOM_MS,
  RETRY_SETTLE_MS,
  SCREENSHOT_BUDGET_MS,
  SCREENSHOT_REASON,
  SETTLE_MS,
  VIEWPORT_ORDER,
  VIEWPORTS,
  outcomeOf,
  reportOf,
} from './screenshot-contract.js'
import { normalizeImportUrl } from './page-source-fetcher.js'

/**
 * @typedef {{ outcomes: object[], report: { status: string, viewports: object[], reason: string | null } }} CaptureResult
 */

/**
 * @param {{
 *   url: string,
 *   kind?: 'physical' | 'digital',
 *   budgetMs?: number,
 *   navTimeoutMs?: number,
 *   settleMs?: number,
 *   signal?: AbortSignal,
 *   env?: NodeJS.ProcessEnv,
 *   locate?: (env?: NodeJS.ProcessEnv, deps?: object) => string | null,
 *   locateDeps?: object,
 *   launch?: typeof launchBrowser,
 *   attach?: typeof attachPage,
 *   attachOptions?: object,
 *   launchOptions?: object,
 *   sleep?: (ms: number) => Promise<void>,
 *   log?: (message: string) => void,
 * }} [args]
 * @returns {Promise<CaptureResult>} never rejects
 */
export async function captureSiteScreenshots(args = {}) {
  const rawUrl = typeof args.url === 'string' ? args.url.trim() : ''
  const kind = args.kind === 'digital' ? 'digital' : 'physical'
  const signal = args.signal

  // L4 — a physical listing never enters this chain at all.
  if (kind !== 'digital') return degraded(SCREENSHOT_REASON.NOT_DIGITAL)
  if (signal?.aborted) return degraded(SCREENSHOT_REASON.CAPTURE_FAILED)

  // Ensure the target URL carries an http(s) scheme for Chrome navigation, while
  // preserving the caller's full path, query, and hash parameters.
  let url = rawUrl
  if (url.startsWith('//')) {
    url = `https:${url}`
  } else if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) {
    url = `https://${url}`
  }
  // Reuse the importer's own SSRF guard: never a second copy of the rule. The
  // guard rejects non-http(s) schemes, embedded credentials and every private
  // host, so no socket is opened for a link that cannot legally be captured.
  try {
    normalizeImportUrl(url)
  } catch {
    return degraded(SCREENSHOT_REASON.UNSAFE_URL)
  }

  const locate = args.locate ?? locateBrowser
  const launch = args.launch ?? launchBrowser
  const budgetMs = Number.isFinite(args.budgetMs) ? Number(args.budgetMs) : SCREENSHOT_BUDGET_MS
  const nowMs = typeof args.now === 'function'
    ? args.now
    : () => (typeof performance?.now === 'function' ? performance.now() : Date.now())
  const runDeadline = nowMs() + budgetMs
  const remainingBudget = () => Math.max(0, runDeadline - nowMs())
  const navTimeoutMs = Number.isFinite(args.navTimeoutMs) ? Number(args.navTimeoutMs) : NAV_TIMEOUT_MS
  const settleMs = Number.isFinite(args.settleMs) ? Number(args.settleMs) : SETTLE_MS
  const retrySettleMs = Number.isFinite(args.retrySettleMs) ? Number(args.retrySettleMs) : RETRY_SETTLE_MS

  const runController = typeof AbortController === 'function' ? new AbortController() : null
  const onParentAbort = () => { runController?.abort() }
  if (runController && signal) {
    if (signal.aborted) runController.abort()
    else signal.addEventListener?.('abort', onParentAbort, { once: true })
  }
  const runSignal = runController?.signal ?? signal

  /** @type {{ dispose?: () => Promise<void> } | null} */
  let handle = null
  let disposePromise = null
  let launchPromise = null
  let expired = false
  let expireReason = null
  // Teardown runs on every exit — success, failure and the budget path alike.
  // A browser that outlives its request is a leaked process, not a fast path.
  const disposeHandle = async () => {
    if (!handle) return
    if (!disposePromise) {
      disposePromise = (async () => {
        try {
          if (typeof handle.dispose === 'function') await handle.dispose()
        } catch (error) {
          console.warn('[omnimux-products] screenshot browser dispose failed:', error?.message || error)
        }
      })()
    }
    await disposePromise
  }
  const onExpire = async (reason = SCREENSHOT_REASON.CAPTURE_FAILED) => {
    expired = true
    if (!expireReason) expireReason = reason
    if (runController && !runController.signal.aborted) runController.abort()
    if (launchPromise && !handle) {
      const waitLaunch = launchPromise.then(
        (resolvedHandle) => {
          if (!handle && resolvedHandle) handle = resolvedHandle
        },
        (error) => {
          console.warn('[omnimux-products] browser launch stopped on abort/budget:', reasonOf(error, SCREENSHOT_REASON.LAUNCH_FAILED))
        },
      )
      if (launch === launchBrowser) {
        await waitLaunch
      } else {
        let graceTimer = null
        try {
          await Promise.race([
            waitLaunch,
            new Promise((resolve) => {
              graceTimer = setTimeout(resolve, 1000)
              if (typeof graceTimer.unref === 'function') graceTimer.unref()
            }),
          ])
        } finally {
          clearTimeout(graceTimer)
        }
      }
    }
    await disposeHandle()
  }

  const exceededResult = () => {
    if (expireReason) return degraded(expireReason)
    if (signal?.aborted) return degraded(SCREENSHOT_REASON.CAPTURE_FAILED)
    if (expired || nowMs() >= runDeadline) return degraded(SCREENSHOT_REASON.BUDGET_EXCEEDED)
    if (runSignal?.aborted) return degraded(SCREENSHOT_REASON.CAPTURE_FAILED)
    return null
  }

  const work = (async () => {
    const earlyExit = exceededResult()
    if (earlyExit) return earlyExit
    const binary = locate(args.env ?? process.env, args.locateDeps ?? {})
    const postLocateExit = exceededResult()
    if (postLocateExit) return postLocateExit
    if (!binary) return degraded(SCREENSHOT_REASON.NO_BROWSER)

    try {
      launchPromise = Promise.resolve().then(() => launch(binary, {
        budgetMs: args.launchOptions?.budgetMs,
        allowHttpsSyntheticProxy: true,
        proxyEnv: args.env ?? process.env,
        ...(args.resolver ? { resolver: args.resolver } : {}),
        ...(args.launchOptions ?? {}),
        ...(runSignal ? { signal: runSignal } : {}),
      }))
      handle = await launchPromise
    } catch (error) {
      if (expired || signal?.aborted || nowMs() >= runDeadline) {
        return exceededResult()
      }
      return degraded(reasonOf(error, SCREENSHOT_REASON.LAUNCH_FAILED))
    }

    const postLaunchExit = exceededResult()
    if (postLaunchExit) {
      await disposeHandle()
      return postLaunchExit
    }

    const attach = args.attach ?? attachPage
    const sleep = args.sleep ?? defaultSleep
    const deadline = Date.now() + Math.max(0, runDeadline - nowMs())
    try {
      const attachOptions = {
        allowHttpsSyntheticProxy: true,
        proxyEnv: args.env ?? process.env,
        ...(args.attachOptions ?? {}),
        ...(args.resolver ? { resolver: args.resolver } : {}),
      }
      const settled = await Promise.allSettled(VIEWPORT_ORDER.map((key) => captureViewport(
        handle,
        VIEWPORTS[key],
        {
          url,
          navTimeoutMs,
          settleMs,
          retrySettleMs,
          deadline,
          remainingBudgetMs: remainingBudget,
          attach,
          sleep,
          signal: runSignal,
          log: args.log,
          attachOptions,
        },
      )))

      await disposeHandle()

      const postDisposeExit = exceededResult()
      if (postDisposeExit) {
        return postDisposeExit
      }

      const outcomes = settled.map((row, index) => (row.status === 'fulfilled'
        ? row.value
        : outcomeOf(VIEWPORT_ORDER[index], false, {}, 0, reasonOf(row.reason, SCREENSHOT_REASON.CAPTURE_FAILED))))

      return { outcomes, report: reportOf(outcomes, null) }
    } finally {
      await disposeHandle()
    }
  })()

  try {
    const remainingBudgetMs = Math.max(0, runDeadline - nowMs())
    return await withBudget(work, remainingBudgetMs, onExpire, runSignal)
  } finally {
    if (signal) signal.removeEventListener?.('abort', onParentAbort)
  }
}

/**
 * Detect whether a captured frame looks like an unrendered or blank/solid-color placeholder.
 *
 * Full-viewport PNGs (1440×900 or 780×1688) with actual layout, text, and graphics
 * are typically 25KB~300KB+. When a page has only rendered its dark/blank background
 * layer, Deflate compression collapses it to under 15KB (e.g. 5KB~8KB pure black).
 * Small test fixture buffers (<24 bytes) are ignored to avoid triggering in unit tests.
 *
 * @param {Buffer} buffer
 * @returns {boolean}
 */
function paethPredictor(a, b, c) {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  if (pb <= pc) return b
  return c
}

const PNG_COLOR_SPECS = Object.freeze({
  0: Object.freeze({ channels: 1, depths: Object.freeze([1, 2, 4, 8, 16]) }),
  2: Object.freeze({ channels: 3, depths: Object.freeze([8, 16]) }),
  3: Object.freeze({ channels: 1, depths: Object.freeze([1, 2, 4, 8]) }),
  4: Object.freeze({ channels: 2, depths: Object.freeze([8, 16]) }),
  6: Object.freeze({ channels: 4, depths: Object.freeze([8, 16]) }),
})

const SINGLE_PASS = Object.freeze([Object.freeze({ xStart: 0, xStep: 1, yStart: 0, yStep: 1 })])
const ADAM7_PASSES = Object.freeze([
  Object.freeze({ xStart: 0, xStep: 8, yStart: 0, yStep: 8 }),
  Object.freeze({ xStart: 4, xStep: 8, yStart: 0, yStep: 8 }),
  Object.freeze({ xStart: 0, xStep: 4, yStart: 4, yStep: 8 }),
  Object.freeze({ xStart: 2, xStep: 4, yStart: 0, yStep: 4 }),
  Object.freeze({ xStart: 0, xStep: 2, yStart: 2, yStep: 4 }),
  Object.freeze({ xStart: 1, xStep: 2, yStart: 0, yStep: 2 }),
  Object.freeze({ xStart: 0, xStep: 1, yStart: 1, yStep: 2 }),
])

const BLANK_PNG_INFLATE_CAP_BYTES = 64 * 1024 * 1024

function unfilterPngScanline(filterType, inflated, rowDataOffset, currRow, prevRow, rowBytes, filterBpp) {
  if (filterType === 0) {
    inflated.copy(currRow, 0, rowDataOffset, rowDataOffset + rowBytes)
    return true
  }
  if (filterType > 4) return false
  for (let x = 0; x < rowBytes; x += 1) {
    const raw = inflated[rowDataOffset + x]
    const a = x >= filterBpp ? currRow[x - filterBpp] : 0
    const b = prevRow[x]
    const c = x >= filterBpp ? prevRow[x - filterBpp] : 0
    let recon
    if (filterType === 1) recon = (raw + a) & 0xff
    else if (filterType === 2) recon = (raw + b) & 0xff
    else if (filterType === 3) recon = (raw + ((a + b) >> 1)) & 0xff
    else recon = (raw + paethPredictor(a, b, c)) & 0xff
    currRow[x] = recon
  }
  return true
}

function readSubByteSample(row, pixelIndex, bitDepth) {
  const bitOffset = pixelIndex * bitDepth
  const byteVal = row[bitOffset >> 3]
  const shift = 8 - bitDepth - (bitOffset & 7)
  const mask = (1 << bitDepth) - 1
  return (byteVal >> shift) & mask
}

/**
 * Confirm whether a PNG buffer decodes to a uniform solid-color (blank) canvas
 * or is structurally malformed/truncated, across standard PNG bit depths, color
 * types (0, 2, 3, 4, 6), and interlaced/non-interlaced frames.
 *
 * @param {Buffer} buffer
 * @returns {boolean}
 */
export function isConfirmedBlankPng(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 33) return true
  if (
    buffer[0] !== 0x89 || buffer[1] !== 0x50 || buffer[2] !== 0x4e || buffer[3] !== 0x47
    || buffer[4] !== 0x0d || buffer[5] !== 0x0a || buffer[6] !== 0x1a || buffer[7] !== 0x0a
  ) {
    return true
  }

  let ihdr = null
  let plte = null
  let trns = null
  const idatChunks = []
  let seenIdat = false
  let endedIdat = false
  let seenIend = false
  let offset = 8

  while (offset + 12 <= buffer.length) {
    const len = buffer.readUInt32BE(offset)
    if (len > 0x7fffffff || len > buffer.length - offset - 12) return true
    const typeStart = offset + 4
    const dataStart = offset + 8
    const dataEnd = dataStart + len
    const crcEnd = dataEnd + 4
    if (crcEnd > buffer.length) return true
    const b0 = buffer[typeStart]
    const b1 = buffer[typeStart + 1]
    const b2 = buffer[typeStart + 2]
    const b3 = buffer[typeStart + 3]
    const isAsciiLetter = (b) => (b >= 0x41 && b <= 0x5a) || (b >= 0x61 && b <= 0x7a)
    if (!isAsciiLetter(b0) || !isAsciiLetter(b1) || !isAsciiLetter(b2) || !isAsciiLetter(b3)) return true
    const type = String.fromCharCode(b0, b1, b2, b3)
    const expectedCrc = crc32(buffer.subarray(typeStart, dataEnd)) >>> 0
    const storedCrc = buffer.readUInt32BE(dataEnd)
    if (expectedCrc !== storedCrc) return true

    if (offset === 8 && type !== 'IHDR') return true
    if (type === 'IHDR') {
      if (len !== 13 || ihdr !== null) return true
      ihdr = {
        width: buffer.readUInt32BE(dataStart),
        height: buffer.readUInt32BE(dataStart + 4),
        bitDepth: buffer[dataStart + 8],
        colorType: buffer[dataStart + 9],
        compression: buffer[dataStart + 10],
        filter: buffer[dataStart + 11],
        interlace: buffer[dataStart + 12],
      }
    } else if (type === 'PLTE') {
      if (seenIdat || plte !== null || len === 0 || len > 768 || len % 3 !== 0) return true
      if (ihdr && (ihdr.colorType === 0 || ihdr.colorType === 4)) return true
      if (ihdr && ihdr.colorType === 3 && trns !== null) return true
      plte = buffer.subarray(dataStart, dataEnd)
    } else if (type === 'tRNS') {
      if (seenIdat || trns !== null) return true
      if (ihdr && (ihdr.colorType === 4 || ihdr.colorType === 6)) return true
      if (ihdr && ihdr.colorType === 3 && plte === null) return true
      trns = buffer.subarray(dataStart, dataEnd)
    } else if (type === 'IDAT') {
      if (endedIdat) return true
      seenIdat = true
      idatChunks.push(buffer.subarray(dataStart, dataEnd))
    } else if (type === 'IEND') {
      if (len !== 0) return true
      seenIend = true
      offset = crcEnd
      break
    } else {
      if ((buffer[typeStart] & 0x20) === 0) return true
      if (seenIdat) endedIdat = true
    }
    offset = crcEnd
  }

  if (!seenIend || offset !== buffer.length || !ihdr || ihdr.width <= 0 || ihdr.height <= 0 || !seenIdat) {
    return true
  }
  if (ihdr.compression !== 0 || ihdr.filter !== 0 || (ihdr.interlace !== 0 && ihdr.interlace !== 1)) {
    return true
  }
  const colorSpec = Object.hasOwn(PNG_COLOR_SPECS, ihdr.colorType) ? PNG_COLOR_SPECS[ihdr.colorType] : null
  if (!colorSpec || !colorSpec.depths.includes(ihdr.bitDepth)) {
    return true
  }

  let paletteEntries = 0
  if (ihdr.colorType === 3) {
    if (!plte) return true
    paletteEntries = plte.length / 3
    if (paletteEntries > (1 << ihdr.bitDepth)) return true
    if (trns && trns.length > paletteEntries) return true
  } else if (ihdr.colorType === 0 && trns && trns.length !== 2) {
    return true
  } else if (ihdr.colorType === 2 && trns && trns.length !== 6) {
    return true
  }

  const passSpecs = ihdr.interlace === 1 ? ADAM7_PASSES : SINGLE_PASS
  const activePasses = []
  let expectedLen = 0
  for (const pass of passSpecs) {
    const passW = ihdr.width <= pass.xStart ? 0 : Math.ceil((ihdr.width - pass.xStart) / pass.xStep)
    const passH = ihdr.height <= pass.yStart ? 0 : Math.ceil((ihdr.height - pass.yStart) / pass.yStep)
    if (passW === 0 || passH === 0) continue
    const rowBytes = Math.ceil((passW * colorSpec.channels * ihdr.bitDepth) / 8)
    expectedLen += passH * (1 + rowBytes)
    if (expectedLen > BLANK_PNG_INFLATE_CAP_BYTES) return true
    activePasses.push({ passW, passH, rowBytes })
  }
  if (activePasses.length === 0 || expectedLen <= 0) return true

  let inflated
  try {
    inflated = inflateSync(Buffer.concat(idatChunks), { maxOutputLength: BLANK_PNG_INFLATE_CAP_BYTES })
  } catch (err) {
    console.warn('[omnimux-products] png blank-frame inflate failed:', err?.code || err?.name || 'error')
    return true
  }
  if (!Buffer.isBuffer(inflated) || inflated.length !== expectedLen) return true

  const filterBpp = Math.max(1, Math.ceil((colorSpec.channels * ihdr.bitDepth) / 8))
  const pixelByteLen = ihdr.bitDepth >= 8 ? colorSpec.channels * (ihdr.bitDepth >> 3) : 1
  let firstPixel = null
  let hasVariance = false
  let inflatedOffset = 0

  for (const pass of activePasses) {
    const prevRow = Buffer.alloc(pass.rowBytes)
    const currRow = Buffer.alloc(pass.rowBytes)
    const needScanPixels = !hasVariance || ihdr.colorType === 3

    for (let y = 0; y < pass.passH; y += 1) {
      const filterType = inflated[inflatedOffset]
      if (filterType > 4) return true
      const rowDataOffset = inflatedOffset + 1
      inflatedOffset += 1 + pass.rowBytes

      if (!needScanPixels && hasVariance) continue
      if (!unfilterPngScanline(filterType, inflated, rowDataOffset, currRow, prevRow, pass.rowBytes, filterBpp)) {
        return true
      }

      for (let px = 0; px < pass.passW; px += 1) {
        if (ihdr.colorType === 3) {
          const idx = ihdr.bitDepth < 8 ? readSubByteSample(currRow, px, ihdr.bitDepth) : currRow[px]
          if (idx >= paletteEntries) return true
          if (hasVariance) continue
          const r = plte[idx * 3]
          const g = plte[idx * 3 + 1]
          const b = plte[idx * 3 + 2]
          const a = trns && idx < trns.length ? trns[idx] : 255
          if (firstPixel === null) {
            firstPixel = Buffer.from([r, g, b, a])
          } else if (firstPixel[0] !== r || firstPixel[1] !== g || firstPixel[2] !== b || firstPixel[3] !== a) {
            hasVariance = true
          }
        } else if (ihdr.bitDepth < 8) {
          const sample = readSubByteSample(currRow, px, ihdr.bitDepth)
          if (firstPixel === null) {
            firstPixel = Buffer.from([sample])
          } else if (firstPixel[0] !== sample) {
            hasVariance = true
            break
          }
        } else {
          const off = px * pixelByteLen
          if (firstPixel === null) {
            firstPixel = Buffer.from(currRow.subarray(off, off + pixelByteLen))
          } else {
            for (let k = 0; k < pixelByteLen; k += 1) {
              if (currRow[off + k] !== firstPixel[k]) {
                hasVariance = true
                break
              }
            }
            if (hasVariance) break
          }
        }
      }
      if (hasVariance && ihdr.colorType !== 3) {
        // Remaining rows only need scanline filter-type validation.
        continue
      }
      currRow.copy(prevRow)
    }
  }

  return !hasVariance
}

export function isSuspectedBlankFrame(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < BLANK_FRAME_HEADER_FLOOR) return false
  if (buffer[0] !== 0x89 || buffer[1] !== 0x50 || buffer[2] !== 0x4e || buffer[3] !== 0x47) return false
  const width = buffer.readUInt32BE(PNG_IHDR_WIDTH_OFFSET)
  const height = buffer.readUInt32BE(PNG_IHDR_HEIGHT_OFFSET)
  return width >= BLANK_FRAME_MIN_DIM && height >= BLANK_FRAME_MIN_DIM && buffer.length < BLANK_FRAME_MAX_BYTES
}

/**
 * @param {{ webSocketDebuggerUrl?: string, port?: number }} handle
 * @param {{ kind: string, width: number, height: number, deviceScaleFactor: number, isMobile: boolean, hasTouch: boolean }} spec
 * @param {{ url: string, navTimeoutMs: number, settleMs: number, attach: Function, sleep: (ms: number) => Promise<void>, signal?: AbortSignal, attachOptions: object, retrySettleMs?: number, deadline?: number }} opts
 * @returns {Promise<object>}
 */
async function captureViewport(handle, spec, opts) {
  if (opts.signal?.aborted) {
    return outcomeOf(spec.kind, false, {}, 0, SCREENSHOT_REASON.CAPTURE_FAILED)
  }
  let page = null
  try {
    page = await opts.attach(handle, spec, { timeoutMs: opts.navTimeoutMs, ...opts.attachOptions })
    if (opts.signal?.aborted) {
      return outcomeOf(spec.kind, false, {}, 0, SCREENSHOT_REASON.CAPTURE_FAILED)
    }
    await page.navigate(opts.url, opts.navTimeoutMs)
    if (opts.signal?.aborted) {
      return outcomeOf(spec.kind, false, {}, 0, SCREENSHOT_REASON.CAPTURE_FAILED)
    }
    if (opts.settleMs > 0) await opts.sleep(opts.settleMs)
    if (opts.signal?.aborted) {
      return outcomeOf(spec.kind, false, {}, 0, SCREENSHOT_REASON.CAPTURE_FAILED)
    }
    let buffer = await page.capture()
    if (!buffer || buffer.length === 0) {
      return outcomeOf(spec.kind, false, {}, 0, SCREENSHOT_REASON.CAPTURE_FAILED)
    }

    const initialInvalidOrBlank = isConfirmedBlankPng(buffer)
    if (isSuspectedBlankFrame(buffer) || initialInvalidOrBlank) {
      if (opts.signal?.aborted) {
        return outcomeOf(spec.kind, false, {}, 0, SCREENSHOT_REASON.CAPTURE_FAILED)
      }
      const retryWaitMs = Number.isFinite(opts.retrySettleMs) ? Number(opts.retrySettleMs) : RETRY_SETTLE_MS
      const remainingMs = typeof opts.remainingBudgetMs === 'function'
        ? opts.remainingBudgetMs()
        : (Number.isFinite(opts.deadline) ? opts.deadline - Date.now() : Infinity)
      if (retryWaitMs > 0 && remainingMs > retryWaitMs + RETRY_CAPTURE_HEADROOM_MS && typeof opts.sleep === 'function') {
        await opts.sleep(retryWaitMs)
        if (opts.signal?.aborted) {
          return outcomeOf(spec.kind, false, {}, 0, SCREENSHOT_REASON.CAPTURE_FAILED)
        }
        try {
          const retriedBuffer = await page.capture()
          if (retriedBuffer && retriedBuffer.length > 0 && !isConfirmedBlankPng(retriedBuffer)) {
            if (initialInvalidOrBlank || !isSuspectedBlankFrame(retriedBuffer) || retriedBuffer.length > buffer.length) {
              buffer = retriedBuffer
            }
          }
        } catch (error) {
          if (typeof opts.log === 'function') {
            opts.log(`[site-shots] blank-frame retry capture failed: ${String(error?.message ?? error)}`)
          }
        }
      }
    }

    if (isConfirmedBlankPng(buffer)) {
      return outcomeOf(spec.kind, false, {}, 0, SCREENSHOT_REASON.CAPTURE_FAILED)
    }

    return outcomeOf(spec.kind, true, { width: spec.width, height: spec.height }, buffer.length, null, buffer)
  } catch (error) {
    return outcomeOf(spec.kind, false, {}, 0, reasonOf(error, SCREENSHOT_REASON.NAV_FAILED))
  } finally {
    try {
      if (page && typeof page.close === 'function') await page.close()
    } catch {
      // Teardown failures never change the outcome.
    }
  }
}

/**
 * Race the chain against its hard budget and optional caller AbortSignal. The
 * browser is killed by either branch even when the chain itself never settles,
 * so a hung process cannot outlive the request.
 *
 * @param {Promise<CaptureResult>} work
 * @param {number} budgetMs
 * @param {(reason: string) => Promise<void>} onExpire
 * @param {AbortSignal} [signal]
 * @returns {Promise<CaptureResult>}
 */
async function withBudget(work, budgetMs, onExpire, signal) {
  if (signal?.aborted) {
    try {
      await onExpire(SCREENSHOT_REASON.CAPTURE_FAILED)
    } catch (error) {
      console.warn('[omnimux-products] screenshot teardown failed on abort:', error?.message || error)
    }
    return degraded(SCREENSHOT_REASON.CAPTURE_FAILED)
  }
  let timer = null
  let onAbort = null
  let settled = false
  const budget = new Promise((resolve) => {
    const settle = (reason) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (onAbort && signal) signal.removeEventListener?.('abort', onAbort)
      void (async () => {
        try {
          await onExpire(reason)
        } catch (error) {
          console.warn('[omnimux-products] screenshot teardown failed:', error?.message || error)
        }
        resolve(degraded(reason))
      })()
    }
    timer = setTimeout(() => { settle(SCREENSHOT_REASON.BUDGET_EXCEEDED) }, budgetMs)
    if (typeof timer.unref === 'function') timer.unref()
    if (signal) {
      onAbort = () => { settle(SCREENSHOT_REASON.CAPTURE_FAILED) }
      signal.addEventListener?.('abort', onAbort, { once: true })
    }
  })
  try {
    return await Promise.race([work, budget])
  } catch (error) {
    return degraded(reasonOf(error, SCREENSHOT_REASON.CAPTURE_FAILED))
  } finally {
    clearTimeout(timer)
    if (onAbort && signal) signal.removeEventListener?.('abort', onAbort)
  }
}

/**
 * @param {string | null} reason
 * @returns {CaptureResult}
 */
function degraded(reason) {
  return { outcomes: [], report: reportOf([], reason) }
}

/**
 * @param {unknown} error
 * @param {string} fallback
 * @returns {string}
 */
function reasonOf(error, fallback) {
  if (error instanceof CdpError && typeof error.reason === 'string') return error.reason
  const reason = /** @type {{ reason?: unknown }} */ (error)?.reason
  return typeof reason === 'string' && reason ? reason : fallback
}
