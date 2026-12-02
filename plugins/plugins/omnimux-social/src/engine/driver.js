import { SocialError } from '../errors.js'

export const REQUIRED_DRIVER_METHODS = Object.freeze([
  'getPlatformSupport',
  'getRuntimeStatus',
  'startSidecar',
  'stopSidecar',
  'restartSidecar',
  'installRuntime',
  'cancelInstall',
  'downloadCore',
  'clearCache',
  'listProfiles',
  'listPersonas',
  'upsertProfile',
  'batchCreateProfiles',
  'launchProfile',
  'stopProfile',
  'cloneProfile',
  'randomizeFingerprint',
  'resetFingerprint',
  'listTrash',
  'trashProfile',
  'restoreTrash',
  'purgeTrash',
  'checkFingerprint',
  'listProxies',
  'upsertProxy',
  'importProxies',
  'deleteProxy',
  'checkProxy',
  'listBlocklists',
  'getBlocklist',
  'saveBlocklist',
  'bindBlocklist',
  'deleteBlocklist',
  'listExtensions',
  'installExtension',
  'removeExtension',
  'getMirrorStatus',
  'startMirror',
  'stopMirror',
  'probeMcp',
  'reconnectMcp',
  'dispose',
])

/**
 * Abstract contract for browser isolation drivers (Stage 1 defaults to PiBrowseDriver).
 * @param {object} driver
 */
export function assertBrowserEngineDriver(driver) {
  if (!driver || typeof driver !== 'object') {
    throw new SocialError('runtime-unavailable', 'BrowserEngineDriver instance is required')
  }
  for (const method of REQUIRED_DRIVER_METHODS) {
    if (typeof driver[method] !== 'function') {
      throw new SocialError('runtime-unavailable', `BrowserEngineDriver missing method: ${method}`)
    }
  }
  return driver
}
