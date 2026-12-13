import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import * as esbuild from 'esbuild'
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
const coreRoot = join(root, '..', '..', 'packages', 'generation-capabilities')
const coreSources = ['package.json', 'src/assets.js', 'src/candidate.js', 'src/codes.js', 'src/index.js', 'src/parameters.js', 'src/units.js', 'types/index.d.ts']
const sourceHash = createHash('sha256')
for (const file of coreSources) {
  sourceHash.update(file).update('\0').update(readFileSync(join(coreRoot, file))).update('\0')
}
const coreResult = await esbuild.build({
  absWorkingDir: coreRoot,
  entryPoints: ['src/index.js'],
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  target: 'es2022',
  write: false,
  metafile: true,
  logLevel: 'info',
  banner: { js: `// Generated from @omnimux/generation-capabilities; source-sha256: ${sourceHash.digest('hex')}` },
})
if (Object.values(coreResult.metafile.outputs).some((output) => output.imports.length > 0)) {
  throw new Error('generation core bundle contains external runtime imports')
}
const coreCode = coreResult.outputFiles[0]?.text
if (!coreCode) throw new Error('esbuild produced no generation core output')
const coreFile = join(destination, 'lib', 'generation-core.js')
mkdirSync(dirname(coreFile), { recursive: true })
writeFileSync(coreFile, coreCode)
console.log(`wrote ${coreFile} (${Buffer.byteLength(coreCode, 'utf8')} bytes)`)

async function writeClientSharedHostBundle({ clientSharedRoot, destination, entry, sourceFiles, outName }) {
  const sourceHash = createHash('sha256')
  for (const file of sourceFiles) {
    sourceHash.update(file).update('\0').update(readFileSync(join(clientSharedRoot, file))).update('\0')
  }
  const bundleResult = await esbuild.build({
    absWorkingDir: clientSharedRoot,
    entryPoints: [entry],
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    target: 'es2022',
    write: false,
    metafile: true,
    logLevel: 'info',
    banner: { js: `// Generated from @omnimux/client-shared; source-sha256: ${sourceHash.digest('hex')}` },
  })
  if (Object.values(bundleResult.metafile.outputs).some((output) => output.imports.length > 0)) {
    throw new Error(`${outName} host bundle contains external runtime imports`)
  }
  const bundleCode = bundleResult.outputFiles[0]?.text
  if (!bundleCode) throw new Error(`esbuild produced no ${outName} host bundle output`)
  const outPath = join(destination, 'lib', outName)
  mkdirSync(dirname(outPath), { recursive: true })
  writeFileSync(outPath, bundleCode)
  console.log(`wrote ${outPath} (${Buffer.byteLength(bundleCode, 'utf8')} bytes)`)
}

const clientSharedRoot = join(root, '..', '..', 'packages', 'client-shared')
await writeClientSharedHostBundle({
  clientSharedRoot,
  destination,
  entry: 'src/templates/featured-apps-data.js',
  sourceFiles: ['src/templates/featured-apps-data.js'],
  outName: 'featured-apps-data.js',
})
await writeClientSharedHostBundle({
  clientSharedRoot,
  destination,
  entry: 'src/presets/catalog.js',
  sourceFiles: ['src/presets/catalog.js', 'src/presets/gxgen-presets.js'],
  outName: 'presets-catalog.js',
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
