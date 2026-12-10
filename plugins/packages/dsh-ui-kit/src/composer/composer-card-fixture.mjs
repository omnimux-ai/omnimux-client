import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '../..')
const libJsPath = join(root, 'lib/index.js')
const requireFromKit = createRequire(import.meta.url)

let cachedComposerCard = null

/**
 * Load built `ComposerCard` from `plugins/packages/dsh-ui-kit/lib/index.js`
 * with stubbed host primitive icons so unit tests stay free of dynamic loader patterns.
 */
export async function loadBuiltComposerCard() {
  if (cachedComposerCard) return cachedComposerCard

  const primitivesStubPlugin = {
    name: 'stub-dsh-client-ui-primitives',
    setup(build) {
      build.onResolve({ filter: /^@deepseek-ai\/dsh-client-ui-primitives$/ }, () => ({
        path: 'stub-primitives',
        namespace: 'stub-primitives',
      }))
      build.onLoad({ filter: /.*/, namespace: 'stub-primitives' }, () => ({
        contents: `
          import { createElement } from 'react';
          const Icon = (name) => ({ size = 16, className = '' }) =>
            createElement('svg', { 'data-icon': name, width: size, height: size, className });
          export const IconSendOutlineRegular = Icon('send');
          export const IconStopFillRegular = Icon('stop');
          export const IconLoadingOutlineRegular = Icon('loading');
          export const Modal = ({ children }) => children ?? null;
          export const Tooltip = ({ children }) => children ?? null;
          export const Menu = { Root: ({ children }) => children ?? null };
          export default {};
        `,
        loader: 'js',
      }))
    },
  }

  const result = await esbuild.build({
    entryPoints: [libJsPath],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false,
    external: ['react', 'react-dom', 'react/jsx-runtime', 'react/jsx-dev-runtime'],
    plugins: [primitivesStubPlugin],
  })

  const moduleObj = { exports: {} }
  const loader = new Function('exports', 'require', 'module', result.outputFiles[0].text)
  loader(moduleObj.exports, requireFromKit, moduleObj)
  cachedComposerCard = moduleObj.exports.ComposerCard
  return cachedComposerCard
}
