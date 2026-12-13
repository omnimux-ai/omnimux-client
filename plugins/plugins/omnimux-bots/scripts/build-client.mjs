import * as esbuild from 'esbuild'
import { mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { writePluginHostKitBundle } from '../../../packages/host-kit/scripts/bundle.mjs'

const root = new URL('../', import.meta.url)
const { outputFiles } = await esbuild.build({
  absWorkingDir: fileURLToPath(root),
  entryPoints: ['src/client/index.js'],
  outfile: 'lib/client.js',
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  jsx: 'automatic',
  write: false,
  loader: { '.css': 'text' },
  external: ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client', '@deepseek-ai/dsh-client-ui-primitives'],
})
const [client] = outputFiles
await mkdir(new URL('lib/', root), { recursive: true })
await writeFile(new URL('lib/client.js', root), `window.__ModuleLoader__.load({
  id: 'omnimux-bots',
  factory: (require) => {
    const module = { exports: {} };
    const exports = module.exports;
${client.text}
    return module.exports;
  }
});\n`)

await writePluginHostKitBundle(fileURLToPath(root), { fallbackEsbuild: esbuild })
