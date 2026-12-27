/**
 * Build the host bundle: src/index.ts (TS) -> dist/index.js (single file).
 *
 * platform node, format esm, everything bundled (zod included) so the
 * installed runtime has zero third-party requires — copy-directory install.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { writePluginGenerationCoreBundle } from '../../../packages/generation-capabilities/scripts/bundle.mjs';
import { writePluginModelContractsBundle } from '../../../packages/client-shared/scripts/bundle-model-contracts.mjs';
import { writePluginHostKitBundle } from '../../../packages/host-kit/scripts/bundle.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = join(root, '../..');
const outFile = join(root, 'dist', 'index.js');

await writePluginHostKitBundle(root, { fallbackEsbuild: esbuild });
await writePluginGenerationCoreBundle(root, { fallbackEsbuild: esbuild });
await writePluginModelContractsBundle(root, { fallbackEsbuild: esbuild });

const result = await esbuild.build({
  absWorkingDir: root,
  entryPoints: ['src/index.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node18',
  nodePaths: [
    join(root, 'node_modules'),
    join(repoRoot, 'node_modules/.pnpm/node_modules'),
    join(repoRoot, 'node_modules'),
  ],
  write: false,
  minify: true,
  define: { 'process.env.NODE_ENV': '"production"' },
  logLevel: 'info',
  legalComments: 'none',
});

const code = result.outputFiles[0]?.text;
if (!code) throw new Error('esbuild produced no output');

mkdirSync(dirname(outFile), { recursive: true });
writeFileSync(outFile, code);
console.log(`wrote ${outFile} (${code.length} bytes)`);
