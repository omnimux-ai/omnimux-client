/**
 * Read-only asynchronous detection for Antigravity authentication methods.
 * Checks only presence of local environment flags and ADC credential files;
 * never reads secret values and never performs synchronous filesystem I/O.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseVersion } from './updates.js'

function nonEmpty(value) {
  return typeof value === 'string' && value.trim().length > 0
}

function formatCleanVersion(rawVersion) {
  const parsed = parseVersion(rawVersion)
  return parsed ? `v${parsed.major}.${parsed.minor}.${parsed.patch}` : ''
}

async function hasAdcFile(env, home, fsPromises) {
  if (!fsPromises || typeof fsPromises.access !== 'function') return false
  const candidates = []
  if (nonEmpty(env?.GOOGLE_APPLICATION_CREDENTIALS)) {
    candidates.push(String(env.GOOGLE_APPLICATION_CREDENTIALS).trim())
  }
  if (nonEmpty(home)) {
    candidates.push(path.join(home, '.config', 'gcloud', 'application_default_credentials.json'))
  }
  for (const file of candidates) {
    try {
      await fsPromises.access(file, fs.constants.R_OK)
      if (typeof fsPromises.stat === 'function') {
        const stat = await fsPromises.stat(file)
        if (!stat?.isFile?.()) continue
      }
      return true
    } catch (error) {
      if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR' || error?.code === 'EACCES') continue
      console.debug('[omnimux:antigravity-auth] ADC access probe skipped:', error?.code || error?.name || 'error')
      continue
    }
  }
  return false
}

/**
 * Probe Antigravity sign-in method availability without exposing secret contents.
 * @param {{
 *   authState?: string,
 *   version?: string,
 *   env?: Record<string, string | undefined>,
 *   home?: string,
 *   fsPromises?: { access?: Function, stat?: Function },
 *   byokGeminiConfigured?: boolean,
 * }} [options]
 */
export async function probeAntigravityAuthMethods({
  authState = 'unknown',
  version = '',
  env = process.env,
  home = os.homedir(),
  fsPromises = fs.promises,
  byokGeminiConfigured = false,
} = {}) {
  const googleAccountDetected = authState === 'signed-in'
  const geminiEnterpriseDetected = nonEmpty(env?.GOOGLE_CLOUD_PROJECT) || nonEmpty(env?.GCLOUD_PROJECT)
  const geminiApiKeyDetected = Boolean(byokGeminiConfigured || nonEmpty(env?.GEMINI_API_KEY))
  const googleAgentPlatformDetected = await hasAdcFile(env, home, fsPromises)

  const methods = [
    { id: 'google-account', detected: googleAccountDetected },
    { id: 'gemini-enterprise', detected: geminiEnterpriseDetected },
    { id: 'gemini-api-key', detected: geminiApiKeyDetected },
    { id: 'google-agent-platform', detected: googleAgentPlatformDetected },
  ]

  const activeMethod = googleAccountDetected
    ? 'google-account'
    : (googleAgentPlatformDetected
        ? 'google-agent-platform'
        : (geminiEnterpriseDetected
            ? 'gemini-enterprise'
            : (geminiApiKeyDetected ? 'gemini-api-key' : 'google-account')))

  return {
    binaryName: 'agy',
    version: formatCleanVersion(version),
    activeMethod,
    methods,
  }
}
