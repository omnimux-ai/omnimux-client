import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)

function readPackageVersion() {
  try {
    const pkg = require('../package.json')
    return typeof pkg?.version === 'string' && pkg.version.trim() ? pkg.version.trim() : '0.0.0'
  } catch (err) {
    console.warn('[omnimux-client-version] failed to read package.json:', err instanceof Error ? err.message : String(err))
    return '0.0.0'
  }
}

export const OMNIMUX_CLIENT_NAME = 'omnimux-hub'
export const OMNIMUX_CLIENT_VERSION = readPackageVersion()

/**
 * 标准官方请求协议版本头，便于网关按最低版本策略显式提示升级（BYOK 外站不透传）。
 * @returns {{ 'x-omnimux-client': string, 'x-omnimux-client-version': string }}
 */
export function officialClientHeaders() {
  return {
    'x-omnimux-client': OMNIMUX_CLIENT_NAME,
    'x-omnimux-client-version': OMNIMUX_CLIENT_VERSION,
  }
}
