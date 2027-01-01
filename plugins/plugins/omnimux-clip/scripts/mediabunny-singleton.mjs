import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, parse } from 'node:path'

export const MEDIABUNNY_REGISTRY_KEY = 'omnimux-clip:mediabunny'
const WRAPPER_NAMESPACE = 'omnimux-clip-mediabunny-wrapper'
const REAL_SPECIFIER_PREFIX = 'omnimux-clip-mediabunny-real:'

function findMediabunnyVersion(entryPath) {
  let dir = dirname(entryPath)
  const { root } = parse(dir)
  while (true) {
    const manifestPath = join(dir, 'package.json')
    if (existsSync(manifestPath)) {
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
      if (manifest?.name === 'mediabunny') {
        if (typeof manifest.version !== 'string' || manifest.version.trim() === '') {
          throw new Error(`mediabunny package.json at ${manifestPath} is missing a valid version`)
        }
        return manifest.version
      }
    }
    if (dir === root) {
      throw new Error('Could not locate mediabunny package.json from resolved entry')
    }
    dir = dirname(dir)
  }
}

/**
 * Reuse one bundled Mediabunny module per package version across in-page
 * plugin reloads sharing `globalThis`. Different versions and unregistered
 * external Mediabunny loads still initialize normally so genuine conflicts
 * continue to emit Mediabunny's warning.
 */
export function createMediabunnySingletonPlugin() {
  return {
    name: 'omnimux-clip-mediabunny-singleton',
    setup(build) {
      const wrapperIdByRealPath = new Map()
      const wrapperEntries = new Map()
      const realPathBySpecifier = new Map()
      let nextId = 0

      build.onResolve({ filter: /^mediabunny$/ }, async (args) => {
        if (args.pluginData?.__omnimuxClipMediabunnyReal) return null
        if (args.namespace === WRAPPER_NAMESPACE) return null
        const resolved = await build.resolve(args.path, {
          kind: args.kind,
          resolveDir: args.resolveDir,
          importer: args.importer,
          pluginData: { ...(args.pluginData ?? {}), __omnimuxClipMediabunnyReal: true },
        })
        if (resolved.errors.length > 0 || resolved.external || resolved.namespace !== 'file') {
          return resolved
        }
        let wrapperId = wrapperIdByRealPath.get(resolved.path)
        if (!wrapperId) {
          const version = findMediabunnyVersion(resolved.path)
          const suffix = nextId === 0 ? '' : `#${nextId}`
          nextId += 1
          wrapperId = `mediabunny-singleton@${version}${suffix}`
          const realSpecifier = `${REAL_SPECIFIER_PREFIX}${version}${suffix}`
          wrapperIdByRealPath.set(resolved.path, wrapperId)
          wrapperEntries.set(wrapperId, { version, realSpecifier })
          realPathBySpecifier.set(realSpecifier, resolved.path)
        }
        return { path: wrapperId, namespace: WRAPPER_NAMESPACE }
      })

      build.onResolve({ filter: /^omnimux-clip-mediabunny-real:/ }, (args) => {
        const realPath = realPathBySpecifier.get(args.path)
        if (!realPath) {
          return { errors: [{ text: `Unregistered mediabunny real specifier: ${args.path}` }] }
        }
        return { path: realPath, namespace: 'file' }
      })

      build.onLoad({ filter: /.*/, namespace: WRAPPER_NAMESPACE }, (args) => {
        const entry = wrapperEntries.get(args.path)
        if (!entry) {
          return { errors: [{ text: `Unregistered mediabunny wrapper: ${args.path}` }] }
        }
        const contents = [
          `const registryKey = Symbol.for(${JSON.stringify(MEDIABUNNY_REGISTRY_KEY)});`,
          `const version = ${JSON.stringify(entry.version)};`,
          'const previous = Reflect.get(globalThis, registryKey);',
          'if (previous && typeof previous === "object" && previous.version === version && previous.module) {',
          '  module.exports = previous.module;',
          '} else {',
          `  const loaded = require(${JSON.stringify(entry.realSpecifier)});`,
          '  Reflect.set(globalThis, registryKey, { version, module: loaded });',
          '  module.exports = loaded;',
          '}',
        ].join('\n')
        return { contents, loader: 'js' }
      })
    },
  }
}
