import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

/**
 * Standard host-provided externals shared by OmniMux plugin client bundles.
 */
export const STANDARD_CLIENT_EXTERNALS = Object.freeze([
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
])

/**
 * Wrap a CJS bundle inside the DSH `window.__ModuleLoader__.load(...)` envelope.
 *
 * @param {string} id Plugin ID passed to `__ModuleLoader__.load`.
 * @param {string} code Bundled CommonJS source text.
 * @param {{ moduleVarKind?: 'var' | 'const', quote?: '"' | "'" }} [opts]
 * @returns {string}
 */
export function wrapModuleLoaderBundle(id, code, opts = {}) {
  const quote = opts.quote === "'" ? "'" : '"'
  const varKind = opts.moduleVarKind === 'const' ? 'const' : 'var'
  const escapedId = quote === "'" ? JSON.stringify(id).slice(1, -1).replace(/'/g, "\\'") : JSON.stringify(id).slice(1, -1)
  return `window.__ModuleLoader__.load({
  id: ${quote}${escapedId}${quote},
  factory: (require) => {
    ${varKind} module = { exports: {} };
    ${varKind} exports = module.exports;
${code}
    return module.exports;
  }
});
`
}

/**
 * Build a plugin's browser client bundle (`lib/client.js` by default) via esbuild
 * and wrap it for `window.__ModuleLoader__.load(...)`.
 *
 * Callers that bundle `@omnimux/host-kit` must still invoke `writePluginHostKitBundle`
 * explicitly in their own build script so static bundle-wiring checks see it directly.
 *
 * @param {{
 *   root: string,
 *   id: string,
 *   esbuild: typeof import('esbuild'),
 *   entryPoint?: string,
 *   outFile?: string,
 *   minify?: boolean,
 *   logLevel?: import('esbuild').LogLevel,
 *   loader?: import('esbuild').BuildOptions['loader'],
 *   alias?: Record<string, string>,
 *   nodePaths?: string[],
 *   external?: readonly string[],
 *   moduleVarKind?: 'var' | 'const',
 *   quote?: '"' | "'",
 * }} opts
 * @returns {Promise<{ outFile: string, bytes: number }>}
 */
export async function buildPluginClientBundle(opts) {
  const root = resolve(opts.root)
  const outFile = opts.outFile ? resolve(root, opts.outFile) : join(root, 'lib', 'client.js')
  const entryPoint = opts.entryPoint ?? 'src/client/index.js'
  const buildOpts = {
    absWorkingDir: root,
    entryPoints: [entryPoint],
    bundle: true,
    format: 'cjs',
    platform: 'browser',
    jsx: 'automatic',
    write: false,
    logLevel: opts.logLevel ?? 'info',
    external: [...(opts.external ?? STANDARD_CLIENT_EXTERNALS)],
  }
  if (opts.minify !== undefined) buildOpts.minify = opts.minify
  if (opts.loader) buildOpts.loader = opts.loader
  if (opts.alias) buildOpts.alias = opts.alias
  if (opts.nodePaths) buildOpts.nodePaths = opts.nodePaths

  const result = await opts.esbuild.build(buildOpts)
  const code = result.outputFiles?.[0]?.text
  if (!code) throw new Error(`esbuild produced no output for ${opts.id}`)

  const wrapped = wrapModuleLoaderBundle(opts.id, code, {
    moduleVarKind: opts.moduleVarKind,
    quote: opts.quote,
  })
  mkdirSync(dirname(outFile), { recursive: true })
  writeFileSync(outFile, wrapped)
  const bytes = wrapped.length
  console.log(`wrote ${outFile} (${bytes} bytes)`)
  return { outFile, bytes }
}
