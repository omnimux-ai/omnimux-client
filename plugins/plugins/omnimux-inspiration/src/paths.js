import { join } from 'node:path'
import { resolveDshHome } from '../lib/host-kit.js'

export { resolveDshHome }

/**
 * All local inspirations live under `<dsh home>/omnimux/inspirations/`.
 * @param {{ homeDir?: string, env?: NodeJS.ProcessEnv }} [opts]
 */
export function resolveInspirationPaths(opts = {}) {
  const home = resolveDshHome(opts.homeDir, opts.env)
  const dir = join(home, 'omnimux', 'inspirations')
  const mediaDir = join(dir, 'media')
  return {
    dir,
    libraryFile: join(dir, 'library.json'),
    mediaDir,
    coversDir: join(mediaDir, 'covers'),
    videosDir: join(mediaDir, 'videos'),
    imagesDir: join(mediaDir, 'images'),
  }
}
