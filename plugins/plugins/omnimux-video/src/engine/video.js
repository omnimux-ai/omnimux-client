import { executeVideoProcess } from './job.js'

export { CAPABILITIES, SLUGS } from './capabilities/registry.js'

/**
 * Seam entry: `execute({ capability, input, dest, signal })`.
 * @param {object} req @returns {Promise<{ mode: 'live', files?: Array<{ path: string, kind: string, meta?: object }>, result?: object }>}
 */
export function execute(req) {
  return executeVideoProcess(req)
}