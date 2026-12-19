export class SocialError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {object} [details]
   */
  constructor(code, message, details = undefined) {
    super(message)
    this.name = 'SocialError'
    this.code = code
    if (details !== undefined) this.details = details
  }
}

const CODE_HTTP_STATUS = Object.freeze({
  'invalid-input': 400,
  'invalid-json': 400,
  'invalid-path': 400,
  'media-invalid': 400,
  'platform-unsupported': 400,
  'confirmation-required': 400,
  'unsupported-platform': 400,
  'provider-unavailable': 400,
  'agent-not-installed': 400,
  'checksum-mismatch': 400,
  unauthorized: 401,
  'totp-required': 401,
  'account-permission-owner-only': 403,
  'account-not-usable': 403,
  'permission-denied': 403,
  'gatekeeper-blocked': 403,
  forbidden: 403,
  'not-local': 403,
  'not-found': 404,
  'payload-too-large': 413,
  'media-unsupported': 415,
  'media-import-unsupported': 422,
  'capability-unsupported': 422,
  conflict: 409,
  'stream-fallback-snapshot': 409,
  'profile-locked': 409,
  'device-busy': 409,
  'device-in-maintenance': 409,
  'proxy-in-use': 409,
  'rollback-detected': 409,
  'exit-ip-busy': 409,
  'uncertain-locked': 409,
  'needs-human-auth': 409,
  'team-locked': 423,
  'risk-blocked': 429,
  'circuit-open': 429,
  'quota-exceeded': 429,
  'download-cancelled': 499,
  'insecure-socket': 500,
  'install-failed': 500,
  'ipc-error': 502,
  'team-error': 502,
  'sidecar-not-running': 503,
  'sidecar-offline': 503,
  'core-not-installed': 503,
  'runtime-unavailable': 503,
  'device-offline': 503,
  'wda-unavailable': 503,
  'team-offline': 503,
  'ipc-timeout': 504,
})

/**
 * @param {unknown} err
 * @returns {number}
 */
export function httpStatusForError(err) {
  if (err instanceof SocialError && typeof err.details?.status === 'number') {
    return err.details.status
  }
  if (err instanceof SocialError && Object.hasOwn(CODE_HTTP_STATUS, err.code)) {
    return CODE_HTTP_STATUS[err.code]
  }
  return 500
}

/**
 * Normalize raw Core launch errors into structured domain errors or remediation text.
 * @param {unknown} errOrMsg
 * @returns {SocialError | string}
 */
export function normalizeCoreLaunchError(errOrMsg) {
  if (errOrMsg instanceof SocialError && isSidecarOfflineError(errOrMsg)) {
    return errOrMsg
  }
  const details = errOrMsg instanceof SocialError ? errOrMsg.details : undefined
  const text = errOrMsg instanceof Error ? errOrMsg.message : String(errOrMsg || '')
  if (/no core binary|ENOENT|core.*not found|chromium.*missing|executable/i.test(text)) {
    return new SocialError(
      'core-not-installed',
      `未找到可用 Chromium 内核，请在「运行环境」下载 Core 或在 UI 中指定合法内核路径 (${text})`,
      { ...(details || {}), upstreamMessage: text },
    )
  }
  if (/widevine/i.test(text)) {
    const mappedMsg = `Chromium 启动提示 Widevine 组件异常（插件不捆绑 DRM 组件，不影响标准社媒环境）：${text}`
    return errOrMsg instanceof SocialError
      ? new SocialError(errOrMsg.code, mappedMsg, details)
      : mappedMsg
  }
  if (errOrMsg instanceof SocialError) return errOrMsg
  return text || '启动浏览器容器失败'
}

/**
 * Return true when an error indicates the `fury-agent` sidecar IPC socket is offline.
 * @param {unknown} err
 * @returns {boolean}
 */
export function isSidecarOfflineError(err) {
  return err instanceof SocialError && (err.code === 'sidecar-offline' || err.code === 'sidecar-not-running')
}
