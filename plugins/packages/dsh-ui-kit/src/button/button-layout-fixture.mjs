import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const HERE = dirname(fileURLToPath(import.meta.url))
const LIB_ENTRY = join(HERE, '../../lib/index.js')
const requireFromButton = createRequire(import.meta.url)

let cachedHarness = null

/**
 * Bundle built `dsh-ui-kit/lib/index.js` with stubbed host primitives and extract
 * its compiled `Button.module.css` string so tests verify actual package outputs.
 */
export async function loadBuiltButtonHarness() {
  if (cachedHarness) return cachedHarness

  const primitivesStubPlugin = {
    name: 'stub-dsh-client-ui-primitives',
    setup(build) {
      build.onResolve({ filter: /^@deepseek-ai\/dsh-client-ui-primitives$/ }, () => ({
        path: 'stub-primitives',
        namespace: 'stub-primitives',
      }))
      build.onLoad({ filter: /.*/, namespace: 'stub-primitives' }, () => ({
        contents: `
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
    entryPoints: [LIB_ENTRY],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false,
    external: ['react', 'react-dom', 'react/jsx-runtime', 'react/jsx-dev-runtime'],
    plugins: [primitivesStubPlugin],
  })

  const moduleObj = { exports: {} }
  const loader = new Function('exports', 'require', 'module', result.outputFiles[0].text)
  loader(moduleObj.exports, requireFromButton, moduleObj)

  const libSource = readFileSync(LIB_ENTRY, 'utf8')
  const cssMatch = libSource.match(/injectCss\("Button\.module\.css",\s*("(?:[^"\\]|\\.)*")\)/)
  if (!cssMatch) {
    throw new Error('Could not extract compiled Button.module.css from plugins/packages/dsh-ui-kit/lib/index.js')
  }

  cachedHarness = {
    Button: moduleObj.exports.Button,
    buttonCss: JSON.parse(cssMatch[1]),
  }
  return cachedHarness
}
