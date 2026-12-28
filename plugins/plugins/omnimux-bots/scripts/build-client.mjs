import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'
import { writePluginHostKitBundle } from '../../../packages/host-kit/scripts/bundle.mjs'
import { buildPluginClientBundle } from '../../../packages/host-kit/scripts/client-bundle.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))

await buildPluginClientBundle({
  root,
  id: 'omnimux-bots',
  esbuild,
  logLevel: 'silent',
  loader: { '.css': 'text' },
  external: ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client', '@deepseek-ai/dsh-client-ui-primitives'],
  quote: "'",
  moduleVarKind: 'const',
})

await writePluginHostKitBundle(root, { fallbackEsbuild: esbuild })
