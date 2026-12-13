/**
 * Canonical DSH home directory resolution shared by host-side plugins.
 */
import { homedir } from 'node:os'
import { join } from 'node:path'

/**
 * Resolve DSH home directory (`homeDir` -> `env.DSH_HOME` -> `~/.dsh`).
 *
 * @param {string | undefined | null} [homeDir]
 * @param {{ DSH_HOME?: string }} [env]
 * @returns {string}
 */
export function resolveDshHome(homeDir, env = process.env) {
  if (typeof homeDir === 'string' && homeDir.trim() !== '') {
    return homeDir.trim()
  }
  if (typeof env?.DSH_HOME === 'string' && env.DSH_HOME.trim() !== '') {
    return env.DSH_HOME.trim()
  }
  return join(homedir(), '.dsh')
}
