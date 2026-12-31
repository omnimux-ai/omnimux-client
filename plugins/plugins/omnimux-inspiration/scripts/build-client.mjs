import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'
import { writePluginHostKitBundle } from '../../../packages/host-kit/scripts/bundle.mjs'
import { buildSplitClientBundles, wrapChunkFactory, wrapEntryFactory } from '../../../scripts/shared-chunk-bridge.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const outFile = join(root, 'lib', 'client.js')
const stageOutFile = join(root, 'lib', 'client.stage.js')
const exploreOutFile = join(root, 'lib', 'client.explore.js')

const sharedExternal = [
  'react',
  'react/jsx-runtime',
  'react/jsx-dev-runtime',
  'react-dom',
  'react-dom/client',
  '@deepseek-ai/cordis',
  '@deepseek-ai/dsh-client-ui-slots',
  '@deepseek-ai/dsh-client-locale',
  '@deepseek-ai/dsh-client-ui-renderer',
  '@deepseek-ai/dsh-client-ui-primitives',
]

const split = await buildSplitClientBundles({
  esbuild,
  pluginId: 'omnimux-inspiration',
  root,
  sharedOptions: {
    format: 'cjs',
    platform: 'browser',
    jsx: 'automatic',
    legalComments: 'none',
    logLevel: 'info',
    alias: {
      'dsh-ui-kit/duration-control': join(root, '../../packages/dsh-ui-kit/lib/duration-control.js'),
    },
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
    {
      name: 'client.explore.js',
      entryPoint: 'src/client/explore-chunk.js',
      options: { minify: true },
    },
  ],
})

const wrapped = wrapEntryFactory({
  pluginId: 'omnimux-inspiration',
  code: split.entry.code,
})
const stageWrapped = wrapChunkFactory({
  pluginId: 'omnimux-inspiration',
  chunk: 'client.stage.js',
  code: split.chunks[0].code,
})
const exploreWrapped = wrapChunkFactory({
  pluginId: 'omnimux-inspiration',
  chunk: 'client.explore.js',
  code: split.chunks[1].code,
})

mkdirSync(dirname(outFile), { recursive: true })
writeFileSync(outFile, wrapped)
writeFileSync(stageOutFile, stageWrapped)
writeFileSync(exploreOutFile, exploreWrapped)
console.log(`wrote ${outFile} (${Buffer.byteLength(wrapped)} bytes)`)
console.log(`wrote ${stageOutFile} (${Buffer.byteLength(stageWrapped)} bytes)`)
console.log(`wrote ${exploreOutFile} (${Buffer.byteLength(exploreWrapped)} bytes)`)

await writePluginHostKitBundle(root, { fallbackEsbuild: esbuild })
