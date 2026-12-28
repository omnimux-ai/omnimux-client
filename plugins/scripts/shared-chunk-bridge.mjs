/**
 * Build-time bridge so lazy package-local chunks (`client.<name>.js`) reuse
 * the exact module instances already bundled into the plugin's entry
 * (`lib/client.js`) instead of duplicating singletons across esbuild builds.
 */
import { existsSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

export const SHARED_ENTRY_PRELUDE =
  'var __dshSharedRegistry = null; var __dshRegisterShared = function(m) { __dshSharedRegistry = m; };'

export const SHARED_ENTRY_EPILOGUE =
  'if (__dshSharedRegistry) Object.defineProperty(module.exports, "__dshShared", { value: __dshSharedRegistry, enumerable: false, configurable: true });'

const STATEFUL_MODULE_RE =
  /^(?:export\s+)?(?:let|var)\s+|new\s+(?:Map|Set|WeakMap|WeakSet)\s*\(|createContext\s*\(|export\s+const\s+[A-Za-z_$][\w$]*\s*=\s*\{/m

function canonicalizePath(filePath) {
  try {
    return realpathSync(filePath)
  } catch {
    return resolve(filePath)
  }
}

function toPosix(relPath) {
  return relPath.split(sep).join('/')
}

function isInsideRoot(absPath, rootReal) {
  const rel = relative(rootReal, absPath)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

function isNodeModulesPath(absPath) {
  return absPath.split(sep).includes('node_modules')
}

function collectLocalInputs(metafile, root, rootReal, excludedAbsPaths) {
  const result = new Set()
  if (!metafile?.inputs) return result
  for (const inputKey of Object.keys(metafile.inputs)) {
    if (inputKey.includes(':')) continue
    const abs = canonicalizePath(resolve(root, inputKey))
    if (!isInsideRoot(abs, rootReal)) continue
    if (isNodeModulesPath(abs)) continue
    if (excludedAbsPaths.has(abs)) continue
    result.add(abs)
  }
  return result
}

function toImportSpecifier(fromDir, targetAbs) {
  const rel = toPosix(relative(fromDir, targetAbs))
  return rel.startsWith('.') ? rel : `./${rel}`
}

function createSharedEntryPlugin({ root, entryAbs, sharedFiles }) {
  const virtualId = '__dsh_shared_entry__.js'
  const lines = [
    `export * from ${JSON.stringify(toImportSpecifier(root, entryAbs))};`,
    ...sharedFiles.map((file, idx) =>
      `import * as __dshS${idx} from ${JSON.stringify(toImportSpecifier(root, file.abs))};`,
    ),
    'function __dshWrapShared(ns) {',
    '  var out = Object.create(null);',
    '  Object.defineProperty(out, "__esModule", { value: true, enumerable: false, configurable: true });',
    '  var keys = Object.getOwnPropertyNames(ns);',
    '  for (var i = 0; i < keys.length; i++) {',
    '    var k = keys[i];',
    '    if (k === "__esModule") continue;',
    '    var desc = Object.getOwnPropertyDescriptor(ns, k);',
    '    if (desc) Object.defineProperty(out, k, desc);',
    '  }',
    '  return out;',
    '}',
    '__dshRegisterShared({',
    ...sharedFiles.map((file, idx) => `  ${JSON.stringify(file.key)}: __dshWrapShared(__dshS${idx}),`),
    '});',
  ]
  const contents = lines.join('\n')
  return {
    name: 'dsh-shared-entry',
    setup(build) {
      build.onResolve({ filter: /^__dsh_shared_entry__\.js$/ }, () => ({
        path: virtualId,
        namespace: 'dsh-shared-entry',
      }))
      build.onLoad({ filter: /.*/, namespace: 'dsh-shared-entry' }, () => ({
        loader: 'js',
        resolveDir: root,
        contents,
      }))
    },
  }
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function createSharedChunkPlugin({ pluginId, sharedByAbsPath }) {
  const pluginIdRe = new RegExp(`^${escapeRegExp(pluginId)}$`)
  return {
    name: 'dsh-shared-chunk-bridge',
    setup(build) {
      build.onResolve({ filter: pluginIdRe }, () => ({
        path: pluginId,
        external: true,
      }))
      build.onResolve({ filter: /^(?:\.\.?\/|\/)/ }, async (args) => {
        if (args.pluginData?.__dshSharedBypass) return null
        if (args.namespace !== 'file' && args.namespace !== '') return null
        const resolved = await build.resolve(args.path, {
          kind: args.kind,
          resolveDir: args.resolveDir,
          importer: args.importer,
          pluginData: { ...(args.pluginData ?? {}), __dshSharedBypass: true },
        })
        if (resolved.errors.length > 0 || resolved.external || resolved.namespace !== 'file') {
          return null
        }
        const abs = canonicalizePath(resolved.path)
        const key = sharedByAbsPath.get(abs)
        if (!key) return null
        return { path: key, namespace: 'dsh-shared-bridge' }
      })
      build.onLoad({ filter: /.*/, namespace: 'dsh-shared-bridge' }, (args) => {
        const key = args.path
        const msg = `${pluginId}: missing shared module ${key}`
        return {
          loader: 'js',
          contents: [
            `var __o = require(${JSON.stringify(pluginId)});`,
            `var __m = __o && __o.__dshShared && __o.__dshShared[${JSON.stringify(key)}];`,
            `if (!__m) throw new Error(${JSON.stringify(msg)});`,
            'module.exports = __m;',
          ].join('\n'),
        }
      })
    },
  }
}

function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')
}

/**
 * Build an entry bundle and one or more lazy chunk bundles while bridging any
 * shared local source module through the entry bundle's non-enumerable
 * `__dshShared` registry.
 *
 * Only exclude identical stateless modules via `excludeShared`. If an entry
 * transform plugin diverges a module from chunks (such as slimming a catalog
 * JSON), list every transitive shared importer of that module in
 * `excludeShared` as well so chunks retain their full copy.
 */
export async function buildSplitClientBundles({
  esbuild,
  pluginId,
  root,
  entry,
  chunks,
  sharedOptions = {},
  excludeShared = [],
  readFileText,
}) {
  const rootAbs = resolve(root)
  const rootReal = canonicalizePath(rootAbs)
  const resolvedEntryPoint = entry.entryPoint ?? entry.entryPoints?.[0]
  if (!resolvedEntryPoint) {
    throw new Error(`${pluginId}: buildSplitClientBundles requires entry.entryPoint or entry.entryPoints[0]`)
  }
  const entryAbs = canonicalizePath(resolve(rootAbs, resolvedEntryPoint))
  const chunkEntryAbsSet = new Set(chunks.map((c) => canonicalizePath(resolve(rootAbs, c.entryPoint))))
  const excludedAbsPaths = new Set([
    entryAbs,
    ...chunkEntryAbsSet,
    ...excludeShared.map((rel) => canonicalizePath(resolve(rootAbs, rel))),
  ])

  const entryOpts = {
    ...sharedOptions,
    ...(entry.options ?? {}),
    absWorkingDir: rootAbs,
    entryPoints: [resolvedEntryPoint],
    bundle: true,
    write: false,
    metafile: true,
    plugins: [...(sharedOptions.plugins ?? []), ...(entry.options?.plugins ?? [])],
  }
  const chunkOptsList = chunks.map((chunk) => ({
    ...sharedOptions,
    ...(chunk.options ?? {}),
    absWorkingDir: rootAbs,
    entryPoints: [chunk.entryPoint],
    bundle: true,
    write: false,
    metafile: true,
    plugins: [...(sharedOptions.plugins ?? []), ...(chunk.options?.plugins ?? [])],
  }))

  // Pass 1: discover real bundled local module overlap using esbuild metafiles.
  const [pass1Entry, ...pass1Chunks] = await Promise.all([
    esbuild.build(entryOpts),
    ...chunkOptsList.map((opts) => esbuild.build(opts)),
  ])

  const fsMod = readFileText ? null : await import('node:fs')
  const readText = readFileText ?? ((p) => fsMod.readFileSync(p, 'utf8'))

  const entrySource = existsSync(entryAbs) ? stripComments(readText(entryAbs)) : ''
  const entryOutputExports = Object.values(pass1Entry.metafile?.outputs ?? {})[0]?.exports ?? []
  if (
    entryOutputExports.includes('default')
    || /\bexport\s+(?:default\b|\{[^}]*\bas\s+default\b)/.test(entrySource)
  ) {
    throw new Error(`${pluginId}: entry ${resolvedEntryPoint} has a default export; shared-chunk-bridge only forwards named exports`)
  }

  const entryInputs = collectLocalInputs(pass1Entry.metafile, rootAbs, rootReal, excludedAbsPaths)
  const chunksInputs = chunks.map((chunk, idx) => ({
    name: chunk.name ?? chunk.entryPoint,
    inputs: collectLocalInputs(pass1Chunks[idx].metafile, rootAbs, rootReal, excludedAbsPaths),
  }))

  // Reject sibling-chunk-only shared stateful modules that would fork state outside entry.
  const siblingOffenders = []
  const siblingMap = new Map()
  for (const chunk of chunksInputs) {
    for (const abs of chunk.inputs) {
      if (entryInputs.has(abs)) continue
      if (!siblingMap.has(abs)) siblingMap.set(abs, [])
      siblingMap.get(abs).push(chunk.name)
    }
  }
  if (siblingMap.size > 0) {
    for (const [abs, chunkNames] of siblingMap.entries()) {
      if (chunkNames.length < 2 || !existsSync(abs)) continue
      if (/\.(?:json|css|svg|png|jpg|jpeg|webp|woff2?)$/i.test(abs)) continue
      const text = readText(abs)
      if (STATEFUL_MODULE_RE.test(text)) {
        siblingOffenders.push(`${toPosix(relative(rootReal, abs))} (${chunkNames.join(', ')})`)
      }
    }
  }
  if (siblingOffenders.length > 0) {
    throw new Error(
      `${pluginId}: sibling chunks share stateful module(s) not present in entry: ${siblingOffenders.join('; ')}. `
      + 'Move them to the entry or re-export from entry so state is not forked.',
    )
  }

  const sharedAbsSet = new Set()
  for (const chunk of chunksInputs) {
    for (const abs of chunk.inputs) {
      if (entryInputs.has(abs)) sharedAbsSet.add(abs)
    }
  }

  const sharedFiles = [...sharedAbsSet]
    .map((abs) => ({ abs, key: toPosix(relative(rootReal, abs)) }))
    .sort((a, b) => a.key.localeCompare(b.key))

  if (sharedFiles.length === 0) {
    return {
      sharedKeys: [],
      entry: {
        code: pass1Entry.outputFiles[0]?.text ?? '',
        metafile: pass1Entry.metafile,
      },
      chunks: chunks.map((chunk, idx) => ({
        name: chunk.name ?? chunk.entryPoint,
        code: pass1Chunks[idx].outputFiles[0]?.text ?? '',
        metafile: pass1Chunks[idx].metafile,
      })),
    }
  }

  const sharedByAbsPath = new Map(sharedFiles.map((file) => [file.abs, file.key]))

  // Pass 2: rebuild entry with non-enumerable __dshShared registry and rebuild
  // chunks to resolve shared modules synchronously via require(pluginId).__dshShared.
  const entryPlugin = createSharedEntryPlugin({ root: rootAbs, entryAbs, sharedFiles })
  const chunkPlugin = createSharedChunkPlugin({ pluginId, sharedByAbsPath })

  const [pass2Entry, ...pass2Chunks] = await Promise.all([
    esbuild.build({
      ...entryOpts,
      entryPoints: ['__dsh_shared_entry__.js'],
      plugins: [entryPlugin, ...entryOpts.plugins],
    }),
    ...chunkOptsList.map((opts) =>
      esbuild.build({
        ...opts,
        plugins: [chunkPlugin, ...opts.plugins],
      }),
    ),
  ])

  const entryCode = pass2Entry.outputFiles[0]?.text
  if (!entryCode) throw new Error(`${pluginId}: esbuild produced no bridged entry output`)

  return {
    sharedKeys: sharedFiles.map((f) => f.key),
    entry: {
      code: entryCode,
      metafile: pass2Entry.metafile,
    },
    chunks: chunks.map((chunk, idx) => {
      const code = pass2Chunks[idx].outputFiles[0]?.text
      if (!code) throw new Error(`${pluginId}: esbuild produced no bridged output for ${chunk.name ?? chunk.entryPoint}`)
      return {
        name: chunk.name ?? chunk.entryPoint,
        code,
        metafile: pass2Chunks[idx].metafile,
      }
    }),
  }
}

export function wrapEntryFactory({ pluginId, code, prelude = '' }) {
  return `window.__ModuleLoader__.load({
  id: ${JSON.stringify(pluginId)},
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    ${prelude ? `${prelude}\n    ` : ''}${SHARED_ENTRY_PRELUDE}
    var __dshLoadChunk = (spec) => {
      if (typeof require === "function" && typeof require.async === "function") return require.async(spec);
      return Promise.reject(new Error("Chunk loader unavailable for " + spec));
    };
${code}
    ${SHARED_ENTRY_EPILOGUE}
    return module.exports;
  }
});
`
}

export function wrapChunkFactory({ pluginId, chunk, code }) {
  return `window.__ModuleLoader__.load({
  id: ${JSON.stringify(pluginId)},
  chunk: ${JSON.stringify(chunk)},
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
${code}
    return module.exports;
  }
});
`
}
