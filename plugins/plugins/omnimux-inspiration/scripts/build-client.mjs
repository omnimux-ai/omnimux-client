import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'
import { writePluginHostKitBundle } from '../../../packages/host-kit/scripts/bundle.mjs'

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

const result = await esbuild.build({
  absWorkingDir: root,
  entryPoints: ['src/client/index.js'],
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  jsx: 'automatic',
  write: false,
  minifyWhitespace: true,
  minifySyntax: true,
  legalComments: 'none',
  logLevel: 'info',
  external: sharedExternal,
})

const code = result.outputFiles[0]?.text
if (!code) throw new Error('esbuild produced no output')

const wrapped = `window.__ModuleLoader__.load({
  id: "omnimux-inspiration",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    var __dshLoadChunk = (spec) => {
      if (typeof require === "function" && typeof require.async === "function") return require.async(spec);
      return Promise.reject(new Error("Chunk loader unavailable for " + spec));
    };
${code}
    return module.exports;
  }
});
`

const stageResult = await esbuild.build({
  absWorkingDir: root,
  entryPoints: ['src/client/stage-chunk.js'],
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  jsx: 'automatic',
  write: false,
  minify: true,
  legalComments: 'none',
  logLevel: 'info',
  external: sharedExternal,
})

const stageCode = stageResult.outputFiles[0]?.text
if (!stageCode) throw new Error('esbuild produced no stage output')

const stageWrapped = `window.__ModuleLoader__.load({
  id: "omnimux-inspiration",
  chunk: "client.stage.js",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
${stageCode}
    return module.exports;
  }
});
`

const exploreResult = await esbuild.build({
  absWorkingDir: root,
  entryPoints: ['src/client/explore-chunk.js'],
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  jsx: 'automatic',
  write: false,
  minify: true,
  legalComments: 'none',
  logLevel: 'info',
  external: sharedExternal,
})

const exploreCode = exploreResult.outputFiles[0]?.text
if (!exploreCode) throw new Error('esbuild produced no explore output')

const exploreWrapped = `window.__ModuleLoader__.load({
  id: "omnimux-inspiration",
  chunk: "client.explore.js",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
${exploreCode}
    return module.exports;
  }
});
`

mkdirSync(dirname(outFile), { recursive: true })
writeFileSync(outFile, wrapped)
writeFileSync(stageOutFile, stageWrapped)
writeFileSync(exploreOutFile, exploreWrapped)
console.log(`wrote ${outFile} (${Buffer.byteLength(wrapped)} bytes)`)
console.log(`wrote ${stageOutFile} (${Buffer.byteLength(stageWrapped)} bytes)`)
console.log(`wrote ${exploreOutFile} (${Buffer.byteLength(exploreWrapped)} bytes)`)

await writePluginHostKitBundle(root, { fallbackEsbuild: esbuild })
