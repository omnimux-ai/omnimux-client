#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { dirname, posix, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(new URL('../plugins/package.json', import.meta.url))
const { parse } = require('acorn')
const { transformSync } = require('esbuild')
const ROOT = fileURLToPath(new URL('../', import.meta.url))
const SOURCE_PATHSPEC = ':(glob)plugins/plugins/*/src/**/*'
const SOURCE_EXTENSION = /\.(?:[cm]?[jt]s|[jt]sx)$/
const TEST_EXTENSION = /\.(?:test|spec)\.[cm]?[jt]sx?$/
const BROWSER_ENTRY = 'plugins/plugins/omnimux-browser/src/index.ts'
const BROWSER_PAIRING = 'plugins/plugins/omnimux-browser/src/pairing-routes.ts'
const AUTH_MODES = new Set(['required', 'deny', 'anonymous'])

function git(root, args, optionalMatch = false) {
  try {
    return execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch (error) {
    if (optionalMatch && error.status === 1 && !error.stderr) return ''
    throw new Error(`git ${args[0]} failed while inspecting the index`)
  }
}

function absoluteLinkTarget(target) {
  return posix.isAbsolute(target) || /^[a-z]:/i.test(target)
}

export function isOutsideLink(file, target, trackedLinks = new Map()) {
  const rootToParent = file.split('/').slice(0, -1)
  const pending = []
  let expanded = 0
  function prependTarget(raw) {
    const portable = raw.replaceAll('\\', '/')
    if (absoluteLinkTarget(portable)) return false
    for (const segment of portable.split('/').reverse()) pending.push(segment)
    return true
  }

  if (!prependTarget(target)) return true
  while (pending.length) {
    const part = pending.pop()
    if (part === '' || part === '.') continue
    if (part === '..') {
      if (rootToParent.length === 0) return true
      rootToParent.pop()
      continue
    }
    rootToParent.push(part)
    const link = trackedLinks.get(rootToParent.join('/'))
    if (link === undefined) continue
    // Bound cycles and resolve each component before applying later "..".
    if (++expanded > 40 || !prependTarget(link)) return true
    rootToParent.pop()
  }
  return false
}

// POSIX and Windows home literals. Git's coarse candidate search stays broad;
// the full pattern adds a literal boundary so app routes and public URLs pass.
const HOME_CANDIDATES = String.raw`/(Users|home)/|[A-Za-z]:[\\/]+Users[\\/]+`
const HOME_PATH = /(?<![\w./\\-])(?:file:\/\/)?(?:\/(?:Users|home)\/|[a-z]:[\\/]+Users[\\/]+)([a-z0-9_][\w.@%+\-]*)(?=[\\/"`'\s)]|$)/gi
const FIXTURE_USERS = new Set(['alice', 'demo', 'dev', 'dsh', 'example', 'local', 'me', 'omnimux', 'someone', 'test', 'tester', 'user'])

// Fingerprints of the account component in existing synthetic literals.
// Each exception also binds to the exact file and the value is never logged.
const LEGACY_FIXTURE_USERS = new Map([
  ['app/dsh-desktop-next/tests/program-directory.spec.ts', ['8ece232c']],
  ['app/dsh-desktop-next/tests/sandbox-launch.spec.ts', ['8ece232c']],
  ['app/dsh-desktop-next/tests/system-proxy.spec.ts', ['e9cbb022']],
  ['app/dsh-desktop-next/tests/windows-elevation.spec.ts', ['8ece232c']],
  ['app/patches/dsh-client-ui-plugin-manager@0.4.0-rc.1.patch', ['82a3537f']],
  ['plugins/plugins/omnimux-inspiration/src/client/rival-add-to-chat.test.js', ['0bfe935e']],
  ['plugins/plugins/omnimux/src/plugins/http-routes.test.js', ['d52fd337']],
])

export function hasOperatorHome(file, line) {
  for (const match of line.matchAll(HOME_PATH)) {
    const user = match[1].toLowerCase()
    if (TEST_EXTENSION.test(file) && FIXTURE_USERS.has(user)) continue
    if (file === 'app/dsh-desktop-next/scripts/verify-frontend.mjs' && user === 'me') continue
    const fixture = LEGACY_FIXTURE_USERS.get(file)
    const fingerprint = createHash('sha256').update(user).digest('hex').slice(0, 8)
    if (fixture?.includes(fingerprint)) continue
    return true
  }
  return false
}

function walk(node, visit, ancestors = []) {
  if (!node || typeof node.type !== 'string') return
  visit(node, ancestors)
  ancestors.push(node)
  for (const child of Object.values(node)) {
    if (Array.isArray(child)) {
      for (const entry of child) walk(entry, visit, ancestors)
    } else {
      walk(child, visit, ancestors)
    }
  }
  ancestors.pop()
}

function keyName(key, computed) {
  if (key.type === 'Identifier' && !computed) return key.name
  if (key.type === 'Literal' && typeof key.value === 'string') return key.value
}

function memberName(node) {
  return node?.type === 'MemberExpression' ? keyName(node.property, node.computed) : undefined
}

function authDeclared(descriptor) {
  if (descriptor?.type !== 'ObjectExpression') return false
  // The final auth property is authoritative. Later spreads or computed keys
  // can override it, so write those before the declaration.
  for (const property of descriptor.properties.toReversed()) {
    if (property.type === 'SpreadElement') return false
    const name = keyName(property.key, property.computed)
    if (property.computed && name === undefined) return false
    if (name === 'auth') {
      if (property.kind !== 'init') return false
      const value = property.value
      return value.type === 'Literal' ? AUTH_MODES.has(value.value)
        : !value.async && !value.generator && ['ArrowFunctionExpression', 'FunctionExpression'].includes(value.type)
    }
  }
  return false
}

function parseModule(file, source) {
  const extension = file.split('.').at(-1)
  let javascript = source
  if (extension !== 'js' && extension !== 'mjs' && extension !== 'cjs') {
    const loader = extension === 'jsx' || extension === 'tsx' ? extension : 'ts'
    javascript = transformSync(source, { loader, target: 'esnext', logLevel: 'silent' }).code
  }
  return parse(javascript, { ecmaVersion: 'latest', sourceType: 'module', locations: extension === 'js' || extension === 'mjs' || extension === 'cjs' })
}

function blockConst(block, name, before = Infinity) {
  for (const statement of block.body) {
    if (statement.start >= before) break
    if (statement.type !== 'VariableDeclaration' || statement.kind !== 'const') continue
    const declaration = statement.declarations.find(candidate => candidate.id.name === name)
    if (declaration) return declaration.init
  }
}

function factoryAuth(ast, name) {
  const factory = ast?.body.find(statement => (
    statement.type === 'ExportNamedDeclaration'
    && statement.declaration?.type === 'FunctionDeclaration'
    && statement.declaration.id?.name === name
  ))?.declaration
  if (!factory) return false
  const result = factory.body.body.at(-1)
  if (result?.type !== 'ReturnStatement') return false
  let hasEarlyReturn = false
  walk(factory.body, (node, ancestors) => {
    if (node.type === 'ReturnStatement' && node !== result
      && !ancestors.some(ancestor => ['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'].includes(ancestor.type))) {
      hasEarlyReturn = true
    }
  })
  if (hasEarlyReturn) return false
  if (name === 'createBridgeStatusRoute') return authDeclared(result.argument)
  return result.argument?.type === 'ArrayExpression'
    && result.argument.elements.length > 0
    && result.argument.elements.every(element => element?.type === 'Identifier'
      && authDeclared(blockConst(factory.body, element.name, result.start)))
}

function browserRouteAuth(argument, site, ancestors, module, pairingModule) {
  if (argument?.type !== 'Identifier') return false
  const loop = ancestors.findLast(node => node.type === 'ForOfStatement')
  const binding = loop?.left.declarations?.[0]
  const pairingFactory = 'createPairingRoutes'
  if (binding?.id.name === argument.name && loop.right.type === 'CallExpression' && loop.right.callee.name === pairingFactory) {
    return importedFactory(module, pairingFactory) && factoryAuth(pairingModule, pairingFactory)
  }
  for (const scope of ancestors.toReversed()) {
    if (scope.type !== 'BlockStatement') continue
    const declaration = blockConst(scope, argument.name, site.start)
    if (!declaration) continue
    if (authDeclared(declaration)) return true
    const name = 'createBridgeStatusRoute'
    return declaration.type === 'CallExpression' && declaration.callee.name === name
      && importedFactory(module, name) && factoryAuth(pairingModule, name)
  }
  return false
}

function importedFactory(module, name) {
  return module.body.some(statement => statement.type === 'ImportDeclaration'
    && statement.source.value === './pairing-routes.ts'
    && statement.specifiers.some(specifier => specifier.imported?.name === name && specifier.local.name === name))
}

export function routeAuthErrors(file, source, pairingSource, displayPath = /[\r\n]/.test(file) ? JSON.stringify(file) : file) {
  const errors = []
  let ast
  let pairingModule
  try {
    ast = parseModule(file, source)
    if (file === BROWSER_ENTRY && pairingSource !== undefined) pairingModule = parseModule(BROWSER_PAIRING, pairingSource)
  } catch {
    return [`${displayPath}: cannot parse route source`]
  }
  walk(ast, (node, ancestors) => {
    if (node.type !== 'CallExpression' || memberName(node.callee) !== 'register') return
    const receiver = node.callee.object
    if (receiver.name !== 'webServer' && memberName(receiver) !== 'webServer') return
    const descriptor = node.arguments[0]
    if (authDeclared(descriptor)) return
    if (file === BROWSER_ENTRY && browserRouteAuth(descriptor, node, ancestors, ast, pairingModule)) return
    const location = node.loc ? `${displayPath}:${node.loc.start.line}` : displayPath
    errors.push(`${location}: webServer.register requires explicit auth (required, deny, anonymous, or a synchronous policy callback)`)
  })
  return errors
}

export function verifyPublicBoundaries(root = ROOT, { staged = false } = {}) {
  const errors = []
  const SELF_BOUNDARY_EXEMPT = new Set([
    'scripts/verify-public-boundaries.mjs',
    'scripts/verify-public-boundaries.test.mjs',
    'scripts/check-pr-body.mjs',
    'scripts/check-pr-body.test.mjs',
  ])
  const BUNDLED_CATALOG_SURFACE_RE =
    /^plugins\/plugins\/omnimux\/src\/(?:catalog\/(?:cloud\/bundled\/pricing\.json|contract\/(?:auto-serving-manifest|dispositions|adapter-profiles)\.json|specs\/[^/]+\.yaml)|media\/mount\.js)$/
  const SYNTHETIC_TEAM_IDS = new Set(['EXAMPLE123', 'TEAM123456', 'TEAMID1234', 'ABC1234567'])
  const APPLE_SIGNING_ID_RE =
    /(?:Developer ID Application:\s*[^\n"']*?|CSC_NAME\s*[:=]\s*['"][^$'"]+)\(([A-Z0-9]{10})\)/g
  const GLOBAL_PRIVATE_RE =
    /omnimux-(?:ops|(?:[a-z0-9]+-)*infra)|railway-verify=[0-9a-f]{32,}|\/Volumes\/[^/\s]+\/[^/\s]+\/backups\/|omnimux\/(?:production|staging)\/[A-Za-z0-9_.-]+|cloudflare\/omnimux-[A-Za-z0-9_.-]+|omnimux-cloudflare-[A-Za-z0-9_.-]+|\b\d+%\s*(?:approved\s+)?margin\b|margin\s+pricing|(?<!产品)毛利率?\s*[:：]?\s*\d+%|上游参考成本|上游成本\s*[:：=]?\s*[$¥￥]?\s*\d+|采购底价/i
  const BUNDLED_HYGIENE_RE =
    /\b(?:pidoi|weijinapi|weijin|apikeyfun|evolink|apimart|goeasyapi|runninghub|tikhub|tokens-flow|muse2api|geelark|autodl)\b|渠道\s*\d+|scripts\/ops\/(?:config-baseline|pricing-ledger|model-audit-ledger)/i

  function restrictedPath(file) {
    return GLOBAL_PRIVATE_RE.test(file)
      || hasOperatorHome(file, file)
      || file.search(APPLE_SIGNING_ID_RE) !== -1
      || (BUNDLED_CATALOG_SURFACE_RE.test(file) && BUNDLED_HYGIENE_RE.test(file))
  }

  function location(file) {
    return restrictedPath(file) ? '[restricted path]' : JSON.stringify(file)
  }

  const stagedSet = staged
    ? new Set(
        git(root, ['diff', '--cached', '--diff-filter=ACMR', '--name-only', '-z'])
          .split('\0')
          .filter(Boolean),
      )
    : null

  const entries = git(root, ['ls-files', '--stage', '-z']).split('\0').filter(Boolean)
  const trackedSources = new Map()
  const trackedLinks = new Map()
  const allEntries = new Map()
  for (const entry of entries) {
    const tab = entry.indexOf('\t')
    const [mode, oid, stage] = entry.slice(0, tab).split(' ')
    const file = entry.slice(tab + 1)
    if (stage !== '0') {
      errors.push(`${location(file)}: unresolved index entry`)
      continue
    }
    if ((!stagedSet || stagedSet.has(file)) && restrictedPath(file)) {
      errors.push('[restricted path]: public-boundary violation (file name)')
    }
    allEntries.set(file, { mode, oid })
    if (mode === '120000') trackedLinks.set(file, git(root, ['cat-file', 'blob', oid]))
    if (mode.startsWith('100') && SOURCE_EXTENSION.test(file) && !TEST_EXTENSION.test(file)) {
      trackedSources.set(file, oid)
    }
  }

  for (const [file, target] of trackedLinks) {
    if (stagedSet && !stagedSet.has(file)) continue
    if (isOutsideLink(file, target, trackedLinks)) {
      errors.push(`${location(file)}: tracked symlink points outside the repository or cannot be resolved`)
    }
  }

  const homeHits = git(root, ['grep', '--cached', '--no-recurse-submodules', '-I', '-n', '-z', '-Ei', '-e', HOME_CANDIDATES], true)
  for (const [, file, line, body] of homeHits.matchAll(/([^\0]+)\0(\d+)\0([^\n]*)\n/g)) {
    if (stagedSet && !stagedSet.has(file)) continue
    if (hasOperatorHome(file, body)) errors.push(`${location(file)}:${line}: operator home path in tracked text`)
  }

  const candidateFiles = git(root, ['grep', '--cached', '--no-recurse-submodules', '-I', '-l', '-z', '-F', '-e', 'webServer', '--', SOURCE_PATHSPEC], true)
  for (const file of candidateFiles.split('\0')) {
    if (stagedSet && !stagedSet.has(file)) continue
    const oid = trackedSources.get(file)
    if (!oid) continue
    const pairingOid = file === BROWSER_ENTRY ? trackedSources.get(BROWSER_PAIRING) : undefined
    const pairingSource = pairingOid ? git(root, ['cat-file', 'blob', pairingOid]) : undefined
    const displayPath = restrictedPath(file) ? '[restricted path]' : undefined
    errors.push(...routeAuthErrors(file, git(root, ['cat-file', 'blob', oid]), pairingSource, displayPath))
  }

  const globalGrepPattern =
    'omnimux-(ops|([a-z0-9]+-)*infra)|railway-verify=|/Volumes/|Developer ID Application:|CSC_NAME|omnimux/production/|omnimux/staging/|cloudflare/omnimux-|omnimux-cloudflare-|approved[[:space:]]+margin|margin[[:space:]]+pricing|毛利|采购底价|上游参考成本|上游成本'
  const globalHitFiles = git(root, ['grep', '--cached', '--no-recurse-submodules', '-I', '-l', '-z', '-Ei', '-e', globalGrepPattern], true)
  for (const file of globalHitFiles.split('\0')) {
    if (!file || SELF_BOUNDARY_EXEMPT.has(file)) continue
    if (stagedSet && !stagedSet.has(file)) continue
    const entry = allEntries.get(file)
    if (!entry) continue
    const content = git(root, ['cat-file', 'blob', entry.oid])
    const lines = content.split('\n')
    for (let i = 0; i < lines.length; i += 1) {
      if (GLOBAL_PRIVATE_RE.test(lines[i])) {
        errors.push(`${location(file)}:${i + 1}: public-boundary violation (restricted text)`)
      }
      APPLE_SIGNING_ID_RE.lastIndex = 0
      for (const sm of lines[i].matchAll(APPLE_SIGNING_ID_RE)) {
        if (TEST_EXTENSION.test(file) && SYNTHETIC_TEAM_IDS.has(sm[1])) continue
        errors.push(`${location(file)}:${i + 1}: public-boundary violation (Apple signing identity / Team ID)`)
      }
    }
  }

  for (const [file, entry] of allEntries) {
    if (stagedSet && !stagedSet.has(file)) continue
    if (!BUNDLED_CATALOG_SURFACE_RE.test(file)) continue
    const content = git(root, ['cat-file', 'blob', entry.oid])
    const lines = content.split('\n')
    for (let i = 0; i < lines.length; i += 1) {
      const scrubbed = lines[i].replaceAll('/v1/tasks/autodl', '<route>')
      if (BUNDLED_HYGIENE_RE.test(scrubbed)) {
        errors.push(`${location(file)}:${i + 1}: bundled catalog/schema boundary violation`)
      }
    }
  }

  return errors
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const staged = process.argv.includes('--staged')
  let errors
  try {
    errors = verifyPublicBoundaries(ROOT, { staged })
  } catch (error) {
    errors = [error.message]
  }
  for (const error of errors) console.error(`verify-public-boundaries: ${error}`)
  if (errors.length) process.exitCode = 1
  else console.log(`verify-public-boundaries: OK (${staged ? 'staged' : 'tracked'}) — explicit plugin route auth and public path boundaries`)
}
