/**
 * Build the chrome bundle: src/client/index.js -> lib/client.js.
 *
 * React stays external (host runtime via ModuleLoader), matching the
 * omnimux-assets plugin convention. The chrome never mounts the
 * canvas island itself — CanvasBridge only passes a DOM container and
 * plain-data props to window.__omnimuxWorkflowCanvas.
 */
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'
import { buildPluginClientBundle } from '../../../packages/host-kit/scripts/client-bundle.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = join(root, '../..')

let kitDir = null
for (const candidate of [
  join(root, '../../packages/dsh-ui-kit/lib/index.js'),
  join(root, 'node_modules/dsh-ui-kit/lib/index.js'),
]) {
  if (existsSync(candidate)) {
    kitDir = candidate
    break
  }
}
if (!kitDir) throw new Error('dsh-ui-kit not found; expected packages/dsh-ui-kit or node_modules/dsh-ui-kit')

await buildPluginClientBundle({
  root,
  id: 'omnimux-workflow',
  esbuild,
  alias: {
    'dsh-ui-kit': kitDir,
    'dsh-ui-kit/native-file-picker': join(dirname(kitDir), '../src/native-file-picker.js'),
  },
  nodePaths: [
    join(root, 'node_modules'),
    join(repoRoot, 'node_modules/.pnpm/node_modules'),
    join(repoRoot, 'node_modules'),
  ],
})
