import { join } from 'node:path'
import { resolveDshHome } from '../lib/host-kit.js'

export { resolveDshHome }

/**
 * All assets state lives under `<dsh home>/omnimux/assets/`.
 * This directory is the only disk area this plugin may write.
 * @param {{ homeDir?: string, env?: NodeJS.ProcessEnv }} [opts]
 */
export function resolveAssetsPaths(opts = {}) {
  const home = resolveDshHome(opts.homeDir, opts.env)
  const dir = join(home, 'omnimux', 'assets')
  return {
    trustedRoot: home,
    dir,
    mappingsFile: join(dir, 'mappings.json'),
    libraryFile: join(dir, 'library.json'),
    quickPromptsFile: join(dir, 'quick-prompts.json'),
    artifactsFile: join(dir, 'artifacts.json'),
    scansDir: join(dir, 'scans'),
    artifactsDir: join(dir, 'artifacts'),
    filesDir: join(dir, 'data', 'files'),
    textVersionsDir: join(dir, 'data', 'text-versions'),
  }
}
