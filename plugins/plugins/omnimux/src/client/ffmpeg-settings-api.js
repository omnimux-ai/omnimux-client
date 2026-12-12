import { requestFilePicker } from 'dsh-ui-kit/native-file-picker'

const CONFIG_ENDPOINT = '/omnimux/ffmpeg/config'
const DETECT_ENDPOINT = '/omnimux/ffmpeg/detect'
const PICK_ENDPOINT = '/omnimux/ffmpeg/pick'

async function readJsonResponse(response, fallbackMessage) {
  let payload
  try {
    payload = await response.json()
  } catch {
    throw new Error(fallbackMessage)
  }
  if (!response.ok) {
    throw new Error(typeof payload?.error === 'string' && payload.error ? payload.error : fallbackMessage)
  }
  return payload
}

/** Read persisted `ffmpegPath`, current settings revision, and detected binary status. */
export async function readFfmpegSettings(fetcher = fetch) {
  const response = await fetcher(CONFIG_ENDPOINT, { cache: 'no-store' })
  return readJsonResponse(response, '未能读取 FFmpeg 设置，请刷新后重试')
}

/** Save updated `ffmpegPath` with revision concurrency guard and refresh detected status. */
export async function saveFfmpegSettings(value, fetcher = fetch) {
  const response = await fetcher(CONFIG_ENDPOINT, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(value),
    cache: 'no-store',
  })
  return readJsonResponse(response, '未能保存 FFmpeg 设置，请重试')
}

/** Probe a candidate `ffmpegPath` (or automatic lookup when empty) without saving. */
export async function detectFfmpegPath(ffmpegPath = '', fetcher = fetch) {
  const response = await fetcher(DETECT_ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ffmpegPath }),
    cache: 'no-store',
  })
  return readJsonResponse(response, 'FFmpeg 探测失败，请稍后重试')
}

/** Choose a local FFmpeg executable using desktop native picker or Web HTTP fallback. */
export async function pickFfmpegFile(options = {}, fetcher = fetch, desktop = globalThis.dshDesktop) {
  const pickerOptions = {
    kind: 'file',
    multiple: false,
    prompt: options.prompt || '选择 FFmpeg 可执行文件',
  }
  return requestFilePicker(
    pickerOptions,
    async () => {
      const response = await fetcher(PICK_ENDPOINT, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
        cache: 'no-store',
      })
      const body = await readJsonResponse(response, '未能打开文件选择器，请直接粘贴路径')
      return { ok: true, status: 200, body }
    },
    desktop,
  )
}
