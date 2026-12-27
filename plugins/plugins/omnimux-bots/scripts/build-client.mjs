import * as esbuild from 'esbuild'
import { mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { writePluginHostKitBundle } from '../../../packages/host-kit/scripts/bundle.mjs'

const root = new URL('../', import.meta.url)
const sharedExternal = ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client', '@deepseek-ai/dsh-client-ui-primitives']
const { outputFiles } = await esbuild.build({
  absWorkingDir: fileURLToPath(root),
  entryPoints: ['src/client/index.js'],
  outfile: 'lib/client.js',
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  jsx: 'automatic',
  write: false,
  minifyWhitespace: true,
  minifySyntax: true,
  legalComments: 'none',
  loader: { '.css': 'text' },
  external: sharedExternal,
})
const { outputFiles: stageOutputFiles } = await esbuild.build({
  absWorkingDir: fileURLToPath(root),
  entryPoints: ['src/client/stage-chunk.js'],
  outfile: 'lib/client.stage.js',
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  jsx: 'automatic',
  write: false,
  minify: true,
  legalComments: 'none',
  loader: { '.css': 'text' },
  external: sharedExternal,
})
const [client] = outputFiles
const [stage] = stageOutputFiles
await mkdir(new URL('lib/', root), { recursive: true })
await writeFile(new URL('lib/client.js', root), `window.__ModuleLoader__.load({
  id: 'omnimux-bots',
  factory: (require) => {
    const module = { exports: {} };
    const exports = module.exports;
    const __dshLoadChunk = (spec) => {
      if (typeof require === 'function' && typeof require.async === 'function') return require.async(spec);
      return Promise.reject(new Error('Chunk loader unavailable for ' + spec));
    };
${client.text}
    return module.exports;
  }
});\n`)
await writeFile(new URL('lib/client.stage.js', root), `window.__ModuleLoader__.load({
  id: 'omnimux-bots',
  chunk: 'client.stage.js',
  factory: (require) => {
    const module = { exports: {} };
    const exports = module.exports;
${stage.text}
    return module.exports;
  }
});\n`)

await writePluginHostKitBundle(fileURLToPath(root), { fallbackEsbuild: esbuild })
