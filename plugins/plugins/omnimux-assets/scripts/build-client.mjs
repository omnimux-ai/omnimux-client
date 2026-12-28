import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'
import { writePluginHostKitBundle } from '../../../packages/host-kit/scripts/bundle.mjs'
import { buildPluginClientBundle } from '../../../packages/host-kit/scripts/client-bundle.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

await buildPluginClientBundle({
  root,
  id: 'omnimux-assets',
  esbuild,
  minify: true,
})

await writePluginHostKitBundle(root, { fallbackEsbuild: esbuild })
