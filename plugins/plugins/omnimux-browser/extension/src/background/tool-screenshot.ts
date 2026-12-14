/**
 * Viewport screenshot capture and dimension decoding for `browser_screenshot`.
 *
 * @module
 */

import {
  cancelled,
  findTab,
  isCancelled,
  targetChanged,
  unavailable,
  type ToolAnswer,
  type ToolCall,
} from './tool-protocol.ts'

function screenshotCaptureOptions(call: ToolCall): { format: 'png' | 'jpeg'; quality: number } | ToolAnswer {
  const format = call.args.format === undefined ? 'png' : call.args.format
  if (format !== 'png' && format !== 'jpeg') {
    return { ok: false, error: { code: 'action-failed', message: 'format must be "png" or "jpeg".' } }
  }
  const quality = call.args.quality === undefined ? 85 : call.args.quality
  if (typeof quality !== 'number' || !Number.isInteger(quality) || quality < 1 || quality > 100) {
    return { ok: false, error: { code: 'action-failed', message: 'quality must be an integer between 1 and 100.' } }
  }
  return { format, quality }
}

function decodeCaptureDataUrl(dataUrl: string): { data: string; mediaType: string } | undefined {
  const comma = dataUrl.indexOf(',')
  if (comma === -1) return undefined
  const header = /^data:([^;,]+);base64$/.exec(dataUrl.slice(0, comma))
  if (header === null) return undefined
  const data = dataUrl.slice(comma + 1)
  return data === '' ? undefined : { data, mediaType: header[1] ?? '' }
}

async function measureImageBytes(data: string, mediaType: string): Promise<{ width: number; height: number } | undefined> {
  try {
    const binary = atob(data)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
    const bitmap = await createImageBitmap(new Blob([bytes as BlobPart], { type: mediaType }))
    try {
      return { width: bitmap.width, height: bitmap.height }
    } finally {
      bitmap.close()
    }
  } catch {
    return undefined
  }
}

export async function dispatchScreenshot(
  tab: Pick<chrome.tabs.Tab, 'id' | 'url'> & { active?: boolean; windowId?: number },
  call: ToolCall,
  signal?: AbortSignal,
  targetStillAllowed?: () => boolean,
): Promise<ToolAnswer> {
  if (isCancelled(call, signal)) return cancelled()
  if (targetStillAllowed?.() === false) return targetChanged()
  const options = screenshotCaptureOptions(call)
  if ('ok' in options) return options
  let active = tab.active
  let windowId = tab.windowId
  if (active === undefined || windowId === undefined) {
    const fresh = await findTab(tab.id!)
    if (fresh === undefined) return unavailable('The controlled tab closed before the screenshot was captured.')
    active = fresh.active
    windowId = fresh.windowId
  }
  if (isCancelled(call, signal)) return cancelled()
  if (targetStillAllowed?.() === false) return targetChanged()
  if (active !== true) {
    return unavailable('The controlled tab is not the active tab of its window, so its viewport cannot be captured. Activate the tab first, then retry.')
  }
  if (windowId === undefined) {
    return unavailable('The controlled tab has no window, so its viewport cannot be captured.')
  }
  const windowsApi = (globalThis as {
    chrome?: { windows?: { get?: (id: number) => Promise<{ focused?: boolean }> } }
  }).chrome?.windows
  if (typeof windowsApi?.get === 'function') {
    try {
      const win = await windowsApi.get(windowId)
      if (win.focused === false) {
        return unavailable('The browser window is not focused, so a captured frame could be stale. Bring it to the front (browser_follow_tab { activate: true }) and retry.')
      }
    } catch {
      // Closed window will be reported by captureVisibleTab below.
    }
  }
  let dataUrl: string
  try {
    dataUrl = await chrome.tabs.captureVisibleTab(windowId, {
      format: options.format,
      ...(options.format === 'jpeg' ? { quality: options.quality } : {}),
    })
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error)
    return unavailable(`The screenshot could not be captured: ${detail}`)
  }
  if (isCancelled(call, signal)) return cancelled()
  if (targetStillAllowed?.() === false) return targetChanged()
  const captured = decodeCaptureDataUrl(dataUrl)
  if (captured === undefined) return unavailable('The browser returned the screenshot in an unsupported format.')
  const dimensions = await measureImageBytes(captured.data, captured.mediaType)
  return {
    ok: true,
    result: {
      image: {
        data: captured.data,
        mediaType: captured.mediaType,
        ...dimensions === undefined ? {} : dimensions,
      },
    },
  }
}
