import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'
import { writePluginHostKitBundle } from '../../../packages/host-kit/scripts/bundle.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const outFile = join(root, 'lib', 'client.js')
const stageOutFile = join(root, 'lib', 'client.stage.js')
const quickPromptsOutFile = join(root, 'lib', 'client.quick-prompts.js')
const external = [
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

const [shellRes, stageRes, quickPromptsRes] = await Promise.all([
  esbuild.build({
    absWorkingDir: root,
    entryPoints: ['src/client/index.js'],
    bundle: true,
    minifyWhitespace: true,
    minifySyntax: true,
    legalComments: 'none',
    format: 'cjs',
    platform: 'browser',
    jsx: 'automatic',
    write: false,
    logLevel: 'info',
    external,
  }),
  esbuild.build({
    absWorkingDir: root,
    entryPoints: ['src/client/stage-chunk.js'],
    bundle: true,
    minify: true,
    legalComments: 'none',
    format: 'cjs',
    platform: 'browser',
    jsx: 'automatic',
    write: false,
    logLevel: 'info',
    external,
  }),
  esbuild.build({
    absWorkingDir: root,
    entryPoints: ['src/client/quick-prompts-chunk.js'],
    bundle: true,
    minify: true,
    legalComments: 'none',
    format: 'cjs',
    platform: 'browser',
    jsx: 'automatic',
    write: false,
    logLevel: 'info',
    external,
  }),
])

const shellCode = shellRes.outputFiles[0]?.text
const stageCode = stageRes.outputFiles[0]?.text
const quickPromptsCode = quickPromptsRes.outputFiles[0]?.text
if (!shellCode || !stageCode || !quickPromptsCode) throw new Error('esbuild produced no output')

const wrapped = `window.__ModuleLoader__.load({
  id: "omnimux-assets",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    var __dshLoadChunk = (spec) => {
      if (typeof require === "function" && typeof require.async === "function") return require.async(spec);
      return Promise.reject(new Error("Chunk loader unavailable for " + spec));
    };
${shellCode}
    return module.exports;
  }
});
`
const stageWrapped = `window.__ModuleLoader__.load({
  id: "omnimux-assets",
  chunk: "client.stage.js",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
${stageCode}
    return module.exports;
  }
});
`
const quickPromptsWrapped = `window.__ModuleLoader__.load({
  id: "omnimux-assets",
  chunk: "client.quick-prompts.js",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
${quickPromptsCode}
    return module.exports;
  }
});
`

mkdirSync(dirname(outFile), { recursive: true })
writeFileSync(outFile, wrapped)
writeFileSync(stageOutFile, stageWrapped)
writeFileSync(quickPromptsOutFile, quickPromptsWrapped)

await writePluginHostKitBundle(root, { fallbackEsbuild: esbuild })
console.log(`wrote ${outFile} (${Buffer.byteLength(wrapped)} bytes) + client.stage.js (${Buffer.byteLength(stageWrapped)} bytes) + client.quick-prompts.js (${Buffer.byteLength(quickPromptsWrapped)} bytes)`)
