import * as esbuild from 'esbuild'
import { mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { writePluginHostKitBundle } from '../../../packages/host-kit/scripts/bundle.mjs'
import { buildSplitClientBundles, wrapChunkFactory, wrapEntryFactory } from '../../../scripts/shared-chunk-bridge.mjs'
import { syncWoolAssets } from './sync-wool-assets.mjs'

const root = new URL('../', import.meta.url)
await syncWoolAssets(fileURLToPath(root))
const sharedExternal = ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client', '@deepseek-ai/dsh-client-ui-primitives']
const split = await buildSplitClientBundles({
  esbuild,
  pluginId: 'omnimux-bots',
  root: fileURLToPath(root),
  sharedOptions: {
    format: 'cjs',
    platform: 'browser',
    jsx: 'automatic',
    legalComments: 'none',
    loader: { '.css': 'text' },
    external: sharedExternal,
  },
  entry: {
    entryPoint: 'src/client/index.js',
    options: { minifyWhitespace: true, minifySyntax: true },
  },
  chunks: [
    {
      name: 'client.stage.js',
      entryPoint: 'src/client/stage-chunk.js',
      options: { minify: true },
    },
  ],
})
await mkdir(new URL('lib/', root), { recursive: true })
await writeFile(new URL('lib/client.js', root), wrapEntryFactory({
  pluginId: 'omnimux-bots',
  code: split.entry.code,
}))
await writeFile(new URL('lib/client.stage.js', root), wrapChunkFactory({
  pluginId: 'omnimux-bots',
  chunk: 'client.stage.js',
  code: split.chunks[0].code,
}))

await writePluginHostKitBundle(fileURLToPath(root), { fallbackEsbuild: esbuild })
