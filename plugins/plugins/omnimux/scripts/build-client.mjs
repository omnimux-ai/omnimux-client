import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import * as esbuild from 'esbuild'
import { parse as parseYaml } from 'yaml'
import { writePluginGenerationCoreBundle } from '../../../packages/generation-capabilities/scripts/bundle.mjs'
import {
  writeClientSharedBundle,
  writePluginModelContractsBundle,
} from '../../../packages/client-shared/scripts/bundle-model-contracts.mjs'
import { writePluginHostKitBundle } from '../../../packages/host-kit/scripts/bundle.mjs'
import { buildSplitClientBundles, wrapChunkFactory, wrapEntryFactory } from '../../../scripts/shared-chunk-bridge.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const { values } = parseArgs({
  options: { 'package-dir': { type: 'string' }, 'release-channel': { type: 'string' } },
})
const packageDir = values['package-dir']
const channel = values['release-channel']
const destination = packageDir === undefined ? root : resolve(packageDir)
if (packageDir === undefined ? channel !== undefined : (
  destination === root || (channel !== 'development' && channel !== 'production')
)) {
  throw new Error('Pass --package-dir <staged plugin> and --release-channel <development|production> together')
}
const outFile = join(destination, 'lib', 'client.js')
const settingsOutFile = join(destination, 'lib', 'client.settings.js')
const pickersOutFile = join(destination, 'lib', 'client.pickers.js')
const releaseMarker = channel === undefined ? undefined : `${JSON.stringify({ channel }, null, 2)}\n`
const sourceMarker = join(root, 'src', 'release-channel.json')
let bundledReleaseMarker = false

// Host loads src directly; its rule facades must resolve only this packaged bundle.
await writePluginGenerationCoreBundle(destination, { fallbackEsbuild: esbuild })

const clientSharedRoot = join(root, '..', '..', 'packages', 'client-shared')
await writeClientSharedBundle(destination, {
  clientSharedRoot,
  entry: 'src/templates/featured-apps-data.js',
  sourceFiles: ['src/templates/featured-apps-data.js'],
  outName: 'featured-apps-data.js',
  fallbackEsbuild: esbuild,
  logLevel: 'info',
})
await writeClientSharedBundle(destination, {
  clientSharedRoot,
  entry: 'src/presets/catalog.js',
  sourceFiles: ['src/presets/catalog.js', 'src/presets/gxgen-presets.js'],
  outName: 'presets-catalog.js',
  fallbackEsbuild: esbuild,
  logLevel: 'info',
})
await writePluginModelContractsBundle(destination, {
  clientSharedRoot,
  fallbackEsbuild: esbuild,
  logLevel: 'info',
})

await writePluginHostKitBundle(destination, { fallbackEsbuild: esbuild })

const releasePlugin = releaseMarker === undefined ? [] : [{
  name: 'omnimux-release-channel',
  setup(build) {
    build.onLoad({ filter: /release-channel\.json$/ }, ({ path }) => {
      if (path !== sourceMarker) return
      bundledReleaseMarker = true
      return { contents: releaseMarker, loader: 'json' }
    })
  },
}]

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
  '@deepseek-ai/dsh-client-ui-settings',
  '@deepseek-ai/dsh-client-ui-primitives',
]

const split = await buildSplitClientBundles({
  esbuild,
  pluginId: 'omnimux',
  root,
  sharedOptions: {
    format: 'cjs',
    platform: 'browser',
    jsx: 'automatic',
    legalComments: 'none',
    logLevel: 'info',
    plugins: releasePlugin,
    external: sharedExternal,
  },
  entry: {
    entryPoint: 'src/client/index.js',
    options: {
      minifyWhitespace: false,
      minifySyntax: true,
    },
  },
  chunks: [
    {
      name: 'client.settings.js',
      entryPoint: 'src/client/settings-chunk.js',
      options: { minify: true },
    },
    {
      name: 'client.pickers.js',
      entryPoint: 'src/client/pickers-chunk.js',
      options: { minify: true },
    },
  ],
})

let code = split.entry.code
const settingsCode = split.chunks[0]?.code
const pickersCode = split.chunks[1]?.code
const result = { metafile: split.entry.metafile }
if (!code || !settingsCode || !pickersCode) throw new Error('esbuild produced no output')
if (releaseMarker !== undefined && !bundledReleaseMarker) {
  throw new Error('The staged OmniMux client did not bundle its release channel')
}
// Preserve the verbatim explore-menu slice markers expected by prepare-payload.spec.ts
// while stripping whitespace from the rest of the eager bundle.
const menuStartMarker = '// src/plugin-lifecycle.json\n'
const menuEndMarker = '\n// src/client/workbench/workspace-layout-store.js\n'
const hasRealMenuSources = existsSync(join(root, 'src', 'plugin-lifecycle.json'))
  && existsSync(join(root, 'src', 'client', 'workbench', 'workspace-layout-store.js'))
const menuStart = code.indexOf(menuStartMarker)
const menuEnd = menuStart >= 0 ? code.indexOf(menuEndMarker, menuStart) : -1
if (menuStart >= 0 && menuEnd > menuStart) {
  const [before, after] = await Promise.all([
    esbuild.transform(code.slice(0, menuStart), { minifyWhitespace: true, legalComments: 'none' }),
    esbuild.transform(code.slice(menuEnd + menuEndMarker.length), { minifyWhitespace: true, legalComments: 'none' }),
  ])
  code = `${before.code}\n${code.slice(menuStart, menuEnd)}${menuEndMarker}${after.code}`
} else if (hasRealMenuSources) {
  throw new Error('omnimux build-client: expected explore-menu slice markers not found in entry bundle')
}

const wrapped = wrapEntryFactory({
  pluginId: 'omnimux',
  prelude: 'if (typeof window !== "undefined") window.__dshClientRequire__ = require;',
  code,
})
const settingsWrapped = wrapChunkFactory({
  pluginId: 'omnimux',
  chunk: 'client.settings.js',
  code: settingsCode,
})
const pickersWrapped = wrapChunkFactory({
  pluginId: 'omnimux',
  chunk: 'client.pickers.js',
  code: pickersCode,
})

mkdirSync(dirname(outFile), { recursive: true })
writeFileSync(outFile, wrapped)
writeFileSync(settingsOutFile, settingsWrapped)
writeFileSync(pickersOutFile, pickersWrapped)
if (releaseMarker !== undefined) {
  mkdirSync(join(destination, 'src'), { recursive: true })
  writeFileSync(join(destination, 'src', 'release-channel.json'), releaseMarker)
} else if (result.metafile) {
  writeFileSync(join(root, 'lib', 'client.metafile.json'), JSON.stringify(result.metafile))
}
const specsDir = join(root, 'src', 'catalog', 'contract', 'specs')
if (existsSync(specsDir)) {
  const files = {}
  const names = readdirSync(specsDir)
    .filter((name) => name.endsWith('.yaml') || name.endsWith('.yml'))
    .sort((a, b) => a.localeCompare(b))
  for (const name of names) {
    const content = readFileSync(join(specsDir, name), 'utf8')
    try {
      const doc = parseYaml(content, { maxAliasCount: 100 })
      if (doc && typeof doc === 'object' && !Array.isArray(doc)) {
        files[name] = {
          sha256: createHash('sha256').update(content).digest('hex'),
          doc,
        }
      }
    } catch {
      // Leave invalid YAML uncached so runtime loadAll surfaces the exact parse error.
    }
  }
  const cacheOut = join(destination, 'lib', 'contract-specs-cache.json')
  writeFileSync(cacheOut, JSON.stringify({ version: 1, files }))
}
const wrappedBytes = Buffer.byteLength(wrapped, 'utf8')
console.log(`wrote ${outFile} (${wrappedBytes} bytes)`)
console.log(`wrote ${settingsOutFile} (${Buffer.byteLength(settingsWrapped, 'utf8')} bytes)`)
console.log(`wrote ${pickersOutFile} (${Buffer.byteLength(pickersWrapped, 'utf8')} bytes)`)
