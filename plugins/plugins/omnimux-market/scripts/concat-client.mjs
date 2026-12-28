#!/usr/bin/env node
/**
 * Bundle src/client/apply.js (standard ES modules) into one ModuleLoader factory.
 * Official client loaders only accept a single factory file.
 * dsh-ui-kit is bundled; react / react-dom / primitives stay external.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'
import { buildSplitClientBundles, wrapChunkFactory, wrapEntryFactory } from '../../../scripts/shared-chunk-bridge.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const outFile = join(root, 'lib', 'client.js')
const stageOutFile = join(root, 'lib', 'client.stage.js')

const sharedExternal = [
  'react',
  'react/jsx-runtime',
  'react/jsx-dev-runtime',
  'react-dom',
  'react-dom/client',
  '@deepseek-ai/dsh-client-ui-primitives',
]

const catalogPath = join(root, 'catalog', 'index.json')
const catalogSlimPlugin = {
  name: 'omnimux-market-catalog-slim-shell',
  setup(build) {
    build.onLoad({ filter: /catalog[\\/]index\.json$/ }, ({ path }) => {
      if (path !== catalogPath) return null
      const full = JSON.parse(readFileSync(path, 'utf8'))
      const items = (Array.isArray(full?.items) ? full.items : [])
        .filter((item) => item && item.kind === 'skill' && (!item.source || item.source.type === 'bundled' || item.source.type === 'plugin') && item.skill)
        .map((item) => ({ kind: 'skill', skill: item.skill, source: { type: 'bundled' } }))
      return { contents: JSON.stringify({ items }), loader: 'json' }
    })
  },
}

const split = await buildSplitClientBundles({
  esbuild,
  pluginId: 'omnimux-market',
  root,
  excludeShared: [
    'catalog/index.json',
    'catalog/preset-skills.json',
    'catalog/bundled-skills.json',
    'catalog/skill-recommendations.json',
    'dsh.manifest.json',
    'src/client/skill-picker-logic.js',
    'src/client/plaza/plazaUtils.js',
  ],
  sharedOptions: {
    format: 'cjs',
    platform: 'browser',
    charset: 'utf8',
    legalComments: 'none',
    logLevel: 'info',
    external: sharedExternal,
  },
  entry: {
    entryPoints: ['src/client/apply.js'],
    options: {
      minifyWhitespace: true,
      minifySyntax: true,
      plugins: [catalogSlimPlugin],
    },
  },
  chunks: [
    {
      name: 'client.stage.js',
      entryPoint: 'src/client/stage-chunk.js',
      options: { minify: true },
    },
  ],
})

const wrapped = wrapEntryFactory({
  pluginId: 'omnimux-market',
  code: split.entry.code,
})
const stageWrapped = wrapChunkFactory({
  pluginId: 'omnimux-market',
  chunk: 'client.stage.js',
  code: split.chunks[0].code,
})

mkdirSync(dirname(outFile), { recursive: true })
writeFileSync(outFile, wrapped)
writeFileSync(stageOutFile, stageWrapped)
console.log(`wrote ${outFile} (${Buffer.byteLength(wrapped)} bytes, esbuild entry src/client/apply.js)`)
console.log(`wrote ${stageOutFile} (${Buffer.byteLength(stageWrapped)} bytes, esbuild entry src/client/stage-chunk.js)`)
