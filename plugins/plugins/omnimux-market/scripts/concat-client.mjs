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

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const entryFile = join(root, 'src', 'client', 'apply.js')
const stageEntryFile = join(root, 'src', 'client', 'stage-chunk.js')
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

const result = await esbuild.build({
  absWorkingDir: root,
  entryPoints: [entryFile],
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  charset: 'utf8',
  write: false,
  minifyWhitespace: true,
  minifySyntax: true,
  legalComments: 'none',
  logLevel: 'info',
  plugins: [catalogSlimPlugin],
  external: sharedExternal,
})

const code = result.outputFiles[0]?.text
if (!code) throw new Error('esbuild produced no output')

const wrapped = `window.__ModuleLoader__.load({
  id: "omnimux-market",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    var __dshLoadChunk = (spec) => {
      if (typeof require === "function" && typeof require.async === "function") return require.async(spec);
      return Promise.reject(new Error("Chunk loader unavailable for " + spec));
    };
${code}
    return module.exports;
  },
});
`

const stageResult = await esbuild.build({
  absWorkingDir: root,
  entryPoints: [stageEntryFile],
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  charset: 'utf8',
  write: false,
  minify: true,
  legalComments: 'none',
  logLevel: 'info',
  external: sharedExternal,
})

const stageCode = stageResult.outputFiles[0]?.text
if (!stageCode) throw new Error('esbuild produced no stage output')

const stageWrapped = `window.__ModuleLoader__.load({
  id: "omnimux-market",
  chunk: "client.stage.js",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
${stageCode}
    return module.exports;
  },
});
`

mkdirSync(dirname(outFile), { recursive: true })
writeFileSync(outFile, wrapped)
writeFileSync(stageOutFile, stageWrapped)
console.log(`wrote ${outFile} (${Buffer.byteLength(wrapped)} bytes, esbuild entry src/client/apply.js)`)
console.log(`wrote ${stageOutFile} (${Buffer.byteLength(stageWrapped)} bytes, esbuild entry src/client/stage-chunk.js)`)
