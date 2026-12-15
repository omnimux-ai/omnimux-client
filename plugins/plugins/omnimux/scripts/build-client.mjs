import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import * as esbuild from 'esbuild'
import { writePluginGenerationCoreBundle } from '../../../packages/generation-capabilities/scripts/bundle.mjs'
import {
  writeClientSharedBundle,
  writePluginModelContractsBundle,
} from '../../../packages/client-shared/scripts/bundle-model-contracts.mjs'
import { writePluginHostKitBundle } from '../../../packages/host-kit/scripts/bundle.mjs'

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

const result = await esbuild.build({
  absWorkingDir: root,
  entryPoints: ['src/client/index.js'],
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  jsx: 'automatic',
  write: false,
  logLevel: 'info',
  metafile: true,
  plugins: releaseMarker === undefined ? [] : [{
    name: 'omnimux-release-channel',
    setup(build) {
      build.onLoad({ filter: /release-channel\.json$/ }, ({ path }) => {
        if (path !== sourceMarker) return
        bundledReleaseMarker = true
        return { contents: releaseMarker, loader: 'json' }
      })
    },
  }],
  external: [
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
  ],
})

const code = result.outputFiles[0]?.text
if (!code) throw new Error('esbuild produced no output')
if (releaseMarker !== undefined && !bundledReleaseMarker) {
  throw new Error('The staged OmniMux client did not bundle its release channel')
}

const wrapped = `window.__ModuleLoader__.load({
  id: "omnimux",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    if (typeof window !== "undefined") window.__dshClientRequire__ = require;
${code}
    return module.exports;
  }
});
`

mkdirSync(dirname(outFile), { recursive: true })
writeFileSync(outFile, wrapped)
if (releaseMarker !== undefined) {
  mkdirSync(join(destination, 'src'), { recursive: true })
  writeFileSync(join(destination, 'src', 'release-channel.json'), releaseMarker)
} else if (result.metafile) {
  writeFileSync(join(root, 'lib', 'client.metafile.json'), JSON.stringify(result.metafile))
}
const wrappedBytes = Buffer.byteLength(wrapped, 'utf8')
console.log(`wrote ${outFile} (${wrappedBytes} bytes)`)
