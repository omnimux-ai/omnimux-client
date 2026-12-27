/**
 * Build the chrome bundle: src/client/index.js -> lib/client.js.
 *
 * React stays external (host runtime via ModuleLoader), matching the
 * omnimux-assets plugin convention. The chrome never mounts the
 * canvas island itself — CanvasBridge only passes a DOM container and
 * plain-data props to window.__omnimuxWorkflowCanvas.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = join(root, '../..');
const outFile = join(root, 'lib', 'client.js');
const stageOutFile = join(root, 'lib', 'client.stage.js');

// Resolve the in-repo workspace kit (packages/dsh-ui-kit) for bundling.
let kitDir = null;
for (const candidate of [
  join(root, '../../packages/dsh-ui-kit/lib/index.js'),
  join(root, 'node_modules/dsh-ui-kit/lib/index.js'),
]) {
  if (existsSync(candidate)) {
    kitDir = candidate;
    break;
  }
}
if (!kitDir) throw new Error('dsh-ui-kit not found; expected packages/dsh-ui-kit or node_modules/dsh-ui-kit')

const sharedOptions = {
  absWorkingDir: root,
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  jsx: 'automatic',
  write: false,
  legalComments: 'none',
  logLevel: 'info',
  alias: {
    'dsh-ui-kit': kitDir,
    'dsh-ui-kit/native-file-picker': join(dirname(kitDir), '../src/native-file-picker.js'),
    'dsh-ui-kit/sidebar-entry': join(dirname(kitDir), 'sidebar-entry.js'),
  },
  nodePaths: [
    join(root, 'node_modules'),
    join(repoRoot, 'node_modules/.pnpm/node_modules'),
    join(repoRoot, 'node_modules'),
  ],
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
    '@deepseek-ai/dsh-client-ui-primitives',
  ],
}

const result = await esbuild.build({
  ...sharedOptions,
  entryPoints: ['src/client/index.js'],
  minifyWhitespace: true,
  minifySyntax: true,
})

const code = result.outputFiles[0]?.text
if (!code) throw new Error('esbuild produced no output')

const wrapped = `window.__ModuleLoader__.load({
  id: "omnimux-workflow",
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
  ...sharedOptions,
  entryPoints: ['src/client/stage-chunk.js'],
  minify: true,
})

const stageCode = stageResult.outputFiles[0]?.text
if (!stageCode) throw new Error('esbuild produced no stage output')

const stageWrapped = `window.__ModuleLoader__.load({
  id: "omnimux-workflow",
  chunk: "client.stage.js",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
${stageCode}
    return module.exports;
  }
});
`

mkdirSync(dirname(outFile), { recursive: true })
writeFileSync(outFile, wrapped)
writeFileSync(stageOutFile, stageWrapped)
console.log(`wrote ${outFile} (${Buffer.byteLength(wrapped)} bytes)`)
console.log(`wrote ${stageOutFile} (${Buffer.byteLength(stageWrapped)} bytes)`)
