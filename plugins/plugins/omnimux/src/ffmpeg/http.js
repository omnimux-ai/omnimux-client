import { readJsonBody, sendJson } from '../auth/http-routes.js'
import { requestRejection } from '../host/request-authorization.js'
import { detectFfmpegSettings, readFfmpegSettings, saveFfmpegSettings } from './config.js'

/**
 * Same-origin protected settings HTTP surface for FFmpeg configuration & native picking.
 * @param {{ register: Function }} server
 * @param {{
 *   getSettings?: () => any,
 *   getFfmpegResolver?: () => any,
 *   getNativeFilePicker?: () => any,
 *   getConnection?: () => any,
 *   platform?: string,
 * }} deps
 */
export function registerFfmpegRoutes(server, deps) {
  const withAuth = (req, res, peer) => {
    res.setHeader('Cache-Control', 'private, no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    const rejected = requestRejection(req, deps.getConnection, peer)
    if (rejected !== undefined) {
      sendJson(res, rejected, { error: '访问未获授权', code: 'request-denied' })
      return false
    }
    return true
  }

  const mapConfigError = (res, error, fallbackCode) => {
    const code = typeof error?.code === 'string' ? error.code : fallbackCode
    const status = code === 'SETTINGS_CONFLICT' ? 409
      : code === 'request_too_large' ? 413
      : code === 'ffmpeg-config-invalid' ? 400
      : 503
    const message = status === 409 ? '设置已被更新，请刷新后重试'
      : status === 400 ? (error instanceof Error && error.message ? error.message : '请检查 FFmpeg 路径格式')
      : status === 413 ? '请求内容过大'
      : 'FFmpeg 设置暂不可用，请刷新后重试'
    return sendJson(res, status, { error: message, code })
  }

  const stopConfig = server.register({
    kind: 'exact',
    path: '/omnimux/ffmpeg/config',
    auth: 'required',
    async handler(req, res, peer) {
      if (!withAuth(req, res, peer)) return
      const method = (req.method || 'GET').toUpperCase()
      if (!['GET', 'PUT'].includes(method)) {
        return sendJson(res, 405, { error: '不支持此操作', code: 'method-not-allowed' })
      }
      try {
        const services = {
          settings: deps.getSettings?.(),
          readConfig: deps.readConfig,
          ffmpegResolver: deps.getFfmpegResolver?.(),
          platform: deps.platform ?? process.platform,
        }
        if (method === 'GET') {
          return sendJson(res, 200, await readFfmpegSettings(services))
        }
        const body = await readJsonBody(req, 16384)
        return sendJson(res, 200, await saveFfmpegSettings(services, body))
      } catch (error) {
        return mapConfigError(res, error, 'ffmpeg-save-failed')
      }
    },
  })

  const stopDetect = server.register({
    kind: 'exact',
    path: '/omnimux/ffmpeg/detect',
    auth: 'required',
    async handler(req, res, peer) {
      if (!withAuth(req, res, peer)) return
      if ((req.method || 'GET').toUpperCase() !== 'POST') {
        return sendJson(res, 405, { error: '不支持此操作', code: 'method-not-allowed' })
      }
      try {
        const body = await readJsonBody(req, 16384)
        return sendJson(res, 200, await detectFfmpegSettings({
          ffmpegResolver: deps.getFfmpegResolver?.(),
          platform: deps.platform ?? process.platform,
        }, body))
      } catch (error) {
        return mapConfigError(res, error, 'ffmpeg-detect-failed')
      }
    },
  })

  const stopPick = server.register({
    kind: 'exact',
    path: '/omnimux/ffmpeg/pick',
    auth: 'required',
    async handler(req, res, peer) {
      if (!withAuth(req, res, peer)) return
      if ((req.method || 'GET').toUpperCase() !== 'POST') {
        return sendJson(res, 405, { error: '不支持此操作', code: 'method-not-allowed' })
      }
      const picker = deps.getNativeFilePicker?.()
      if (!picker || typeof picker.pick !== 'function') {
        return sendJson(res, 503, { error: '当前环境不支持本机文件选择器，请直接粘贴路径', code: 'picker-unsupported' })
      }
      try {
        const picked = await picker.pick('file', { prompt: '选择 FFmpeg 可执行文件', multiple: false })
        return sendJson(res, 200, { path: picked?.path ?? null, paths: Array.isArray(picked?.paths) ? picked.paths : [] })
      } catch (error) {
        const code = typeof error?.code === 'string' ? error.code : 'picker-failed'
        const status = code === 'picker-unsupported' ? 503 : code === 'picker-invalid-kind' ? 400 : 500
        const message = code === 'picker-unsupported'
          ? '当前环境不支持系统文件选择器，请直接粘贴 FFmpeg 路径'
          : '未能打开系统文件选择器，请直接粘贴路径'
        return sendJson(res, status, { error: message, code })
      }
    },
  })

  return () => {
    stopConfig()
    stopDetect()
    stopPick()
  }
}
