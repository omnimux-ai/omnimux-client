#!/usr/bin/env node
import { readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const APP_ROOT = fileURLToPath(new URL('../', import.meta.url))
const SHELL = 'dsh-desktop-next'
const E2E_ROOT = join(APP_ROOT, SHELL, 'e2e')
const HARNESS = 'support/electron-harness.ts'
const HISTORICAL_SPEC = 'golden/legacy-profile-upgrade.spec.ts'
const HISTORICAL_MODE = 'historical-upgrade'
const CONFIG = 'vitest.golden.config.ts'
const require = createRequire(new URL('../dsh-desktop-next/package.json', import.meta.url))
const ts = require('typescript')

const BRIDGES = new Set([
  'desktopNext', 'dshDesktop', 'dshDesktopBoot', 'dshDesktopSetup', 'dshOnboarding',
  'dshPlatform', '__DSH_DIRECTORY_PICKER__', '__DSH_HOST_PATHS__', '__DSH_LOCALE__',
])
const RENDERER_INJECTION = new Set(['addInitScript', 'exposeBinding', 'exposeFunction', 'routeFromHAR'])
const TEST_FUNCTIONS = new Set(['test', 'it', 'describe', 'suite'])
const TEST_SELECTION = new Set(['only', 'skip', 'todo', 'fails'])
const TEST_MODIFIERS = new Set([...TEST_SELECTION, 'skipIf', 'runIf'])
const SAFE_CASE_OPTIONS = new Set(['timeout', 'concurrent', 'sequential', 'shuffle', 'meta'])
const CONFIG_FALSE_OPTIONS = ['allowOnly', 'passWithNoTests', 'fileParallelism']
const CONFIG_NUMERIC_OPTIONS = ['maxConcurrency', 'testTimeout', 'hookTimeout']
const CONFIG_TEST_OPTIONS = new Set(['include', 'retry', ...CONFIG_FALSE_OPTIONS, ...CONFIG_NUMERIC_OPTIONS])
const DESTRUCTIVE_ARRAY_METHODS = new Set(['copyWithin', 'fill', 'pop', 'shift', 'splice'])

function unwrap(node) {
  while (node && (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node)
    || ts.isTypeAssertionExpression(node) || ts.isSatisfiesExpression(node))) node = node.expression
  return node
}

function keyName(node) {
  if (node && (ts.isIdentifier(node) || ts.isStringLiteralLike(node))) return node.text
  if (node && ts.isComputedPropertyName(node) && ts.isStringLiteralLike(node.expression)) return node.expression.text
}

function memberName(node) {
  if (ts.isPropertyAccessExpression(node)) return node.name.text
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
    return node.argumentExpression.text
  }
}

function accessPath(node) {
  const value = unwrap(node)
  if (!value) return []
  if (ts.isIdentifier(value)) return [value.text]
  const name = memberName(value)
  if (name === undefined) return []
  const target = accessPath(value.expression)
  return target.length > 0 ? [...target, name] : []
}

function hasLiteralAssignments(object) {
  if (!object || !ts.isObjectLiteralExpression(object)) return false
  const names = new Set()
  for (const property of object.properties) {
    if (!ts.isPropertyAssignment(property)) return false
    const name = keyName(property.name)
    if (name === undefined || name === '__proto__' || names.has(name)) return false
    names.add(name)
  }
  return true
}

function vitestTestReferences(ast) {
  const names = new Set(TEST_FUNCTIONS)
  const namespaces = new Set()
  for (const statement of ast.statements) {
    if (!ts.isImportDeclaration(statement) || statement.moduleSpecifier.text !== 'vitest') continue
    const bindings = statement.importClause?.namedBindings
    if (bindings && ts.isNamespaceImport(bindings)) namespaces.add(bindings.name.text)
    else if (bindings && ts.isNamedImports(bindings)) {
      for (const binding of bindings.elements) {
        if (TEST_FUNCTIONS.has(binding.propertyName?.text ?? binding.name.text)) names.add(binding.name.text)
      }
    }
  }
  function referenceLength(path) {
    if (names.has(path[0])) return 1
    if (namespaces.has(path[0]) && TEST_FUNCTIONS.has(path[1])) return 2
    return 0
  }

  // Track direct declaration aliases, without evaluating helper code.
  function collect(node) {
    if (ts.isVariableDeclaration(node)) {
      const path = accessPath(node.initializer)
      if (ts.isIdentifier(node.name) && path.length > 0 && path.length === referenceLength(path)) {
        names.add(node.name.text)
      } else if (ts.isObjectBindingPattern(node.name) && path.length === 1 && namespaces.has(path[0])) {
        for (const binding of node.name.elements) {
          if (ts.isIdentifier(binding.name) && TEST_FUNCTIONS.has(keyName(binding.propertyName ?? binding.name))) {
            names.add(binding.name.text)
          }
        }
      }
    }
    ts.forEachChild(node, collect)
  }
  collect(ast)
  return referenceLength
}

function propertyValue(object, name) {
  const value = unwrap(object)
  if (!value || !ts.isObjectLiteralExpression(value)) return undefined
  // A later spread or dynamic property might override the explicit policy.
  for (const property of [...value.properties].reverse()) {
    if (ts.isSpreadAssignment(property)) return undefined
    const key = keyName(property.name)
    if (property.name && ts.isComputedPropertyName(property.name) && key === undefined) return undefined
    if (key === name) return ts.isPropertyAssignment(property) ? unwrap(property.initializer) : undefined
  }
}

function isInlineCallback(node) {
  return node && (ts.isArrowFunction(node) || ts.isFunctionExpression(node))
}

function isCallbackReference(node) {
  return isInlineCallback(node) || accessPath(node).length > 0
}

function safeCaseOptions(object) {
  return object.properties.every(property => {
    if (!ts.isPropertyAssignment(property)) return false
    const key = keyName(property.name)
    const value = unwrap(property.initializer)
    if (TEST_SELECTION.has(key)) return value.kind === ts.SyntaxKind.FalseKeyword
    if (key === 'retry') return ts.isNumericLiteral(value) && Number(value.text) === 0
    return SAFE_CASE_OPTIONS.has(key)
  })
}

function validCaseRegistration(args) {
  const first = unwrap(args[1])
  const second = unwrap(args[2])
  if (!first || args.length > 3) return false
  if (second && ts.isNumericLiteral(second)) return isCallbackReference(first)
  if (ts.isObjectLiteralExpression(first)) return safeCaseOptions(first) && isCallbackReference(second)
  // Without a literal options object or timeout, a bare identifier could be
  // Vitest's options overload rather than a callback.
  return second === undefined && isInlineCallback(first)
}

function trueBridge(path) {
  return (path[0] === 'globalThis' || path[0] === 'window' || path[0] === 'self') && BRIDGES.has(path[1])
}

function preservesExtraBundle(file, node) {
  if (file !== 'support/bots-m1-flow.ts') return false
  let parent = node.parent
  while (parent && !ts.isFunctionLike(parent)) parent = parent.parent
  return parent?.name?.text === 'enableBundleInProfileManifest'
    && accessPath(node.left).join('.') === 'profile.bundles'
    && ts.isIdentifier(node.right) && node.right.text === 'bundles'
}

function isHistoricalUpgradeOption(node, file) {
  if (file !== HISTORICAL_SPEC || !ts.isPropertyAssignment(node)) return false
  const value = unwrap(node.initializer)
  const call = node.parent.parent
  return ts.isCallExpression(call) && call.arguments[1] === node.parent
    && accessPath(call.expression).join('.') === 'launchGoldenElectron'
    && ts.isStringLiteralLike(value) && value.text === HISTORICAL_MODE
}

function callsProfileCheck(statement, check, stage) {
  if (!statement || !ts.isExpressionStatement(statement)) return false
  const expression = statement.expression
  const call = ts.isAwaitExpression(expression) ? expression.expression : expression
  if (!ts.isCallExpression(call) || accessPath(call.expression).join('.') !== check) return false
  if (stage === undefined) return ts.isAwaitExpression(expression) && call.arguments.length === 0
  const [sandbox, timing] = call.arguments
  return sandbox && timing && call.arguments.length === 2 && accessPath(sandbox).join('.') === 'sandbox'
    && ts.isStringLiteralLike(timing) && timing.text === stage
}

function usesHistoricalFlag(statement) {
  return ts.isIfStatement(statement) && accessPath(statement.expression).join('.') === 'historicalUpgrade'
}

function declaresHistoricalFlag(statement) {
  return ts.isVariableStatement(statement) && Boolean(statement.declarationList.flags & ts.NodeFlags.Const)
    && statement.declarationList.declarations.some(declaration => {
      const value = declaration.initializer
      return ts.isIdentifier(declaration.name) && declaration.name.text === 'historicalUpgrade'
        && value && ts.isBinaryExpression(value) && value.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken
        && accessPath(value.left).join('.') === 'options.profileMode'
        && ts.isStringLiteralLike(value.right) && value.right.text === HISTORICAL_MODE
    })
}

function importsNamed(ast, specifier, names) {
  return ast.statements.some(statement => ts.isImportDeclaration(statement)
    && statement.moduleSpecifier.text === specifier
    && statement.importClause?.namedBindings && ts.isNamedImports(statement.importClause.namedBindings)
    && names.every(name => statement.importClause.namedBindings.elements.some(
      element => element.name.text === name && (element.propertyName?.text ?? name) === name,
    )))
}

function sourcePolicyErrors(file, text) {
  const ast = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  if (ast.parseDiagnostics.length) return [`${file}: unable to parse Golden source`]
  const errors = []
  const testReferenceLength = vitestTestReferences(ast)
  function fail(node, message) {
    const { line } = ast.getLineAndCharacterOfPosition(node.getStart(ast))
    errors.push(`${file}:${line + 1}: ${message}`)
  }

  function visit(node) {
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const path = accessPath(node)
      const registrationSize = testReferenceLength(path)
      const dynamic = ts.isElementAccessExpression(node) && !ts.isStringLiteralLike(node.argumentExpression)
        && testReferenceLength(accessPath(node.expression)) > 0
      if (dynamic || (registrationSize > 0 && path.slice(registrationSize).some(method => TEST_MODIFIERS.has(method)))) {
        fail(node, 'Golden E2E cases must run without selection or expected failures')
      }
    }

    if (ts.isVariableDeclaration(node) && ts.isObjectBindingPattern(node.name)
      && testReferenceLength(accessPath(node.initializer)) > 0
      && node.name.elements.some(binding => TEST_MODIFIERS.has(keyName(binding.propertyName ?? binding.name)))) {
      fail(node, 'Golden E2E cases must run without selection or expected failures')
    }

    if (ts.isCallExpression(node)) {
      const path = accessPath(node.expression)
      const target = path.slice(0, -1)
      const method = memberName(unwrap(node.expression)) ?? path.at(-1)
      if (method === 'launchGoldenElectron') {
        const options = node.arguments[1]
        const inline = options && ts.isObjectLiteralExpression(options)
        if (options && (!inline || options.properties.some(property => ts.isSpreadAssignment(property)
          || property.name && ts.isComputedPropertyName(property.name)))) {
          fail(node, 'Golden launch options must be an inline object without spread or computed keys')
        }
        if (file === HISTORICAL_SPEC && (!inline || options.properties.filter(
          property => keyName(property.name) === 'profileMode' && isHistoricalUpgradeOption(property, file),
        ).length !== 1)) {
          fail(node, 'the legacy profile scenario requires the explicit historical-upgrade mode')
        }
      }
      if (RENDERER_INJECTION.has(method) || method === 'exposeInMainWorld') {
        fail(node, 'renderer injection is outside the Golden E2E contract; use the real preload and scripted gateway')
      }
      if (target.join('.') === 'Object' && ['assign', 'defineProperty', 'defineProperties'].includes(method)) {
        const owner = accessPath(node.arguments[0])
        const properties = unwrap(node.arguments[1])
        const overwritesBridge = properties && (ts.isStringLiteralLike(properties) && BRIDGES.has(properties.text)
          || ts.isObjectLiteralExpression(properties) && properties.properties.some(property => BRIDGES.has(keyName(property.name))))
        if (trueBridge(owner) || owner.length === 1 && ['window', 'globalThis', 'self'].includes(owner[0]) && overwritesBridge) {
          fail(node, 'Golden E2E must not replace desktop preload bridges')
        }
      }
      if (['vi', 'vitest', 'jest'].includes(path[0]) && ['mock', 'doMock', 'stubGlobal'].includes(method)) {
        fail(node, 'Golden E2E must run real desktop imports and globals')
      }
      if (DESTRUCTIVE_ARRAY_METHODS.has(method)
        && (target.at(-1) === 'bundles' || target.at(-1) === 'OMNIMUX_PRODUCT_BUNDLES')) {
        fail(node, 'Golden E2E must preserve the full product bundle set')
      }
      if (testReferenceLength(path) > 0 && !validCaseRegistration(node.arguments)) {
        fail(node, 'Golden E2E cases must use an inline callback, explicit safe options, or a callback with a literal timeout')
      }
    }

    if (file !== HARNESS && ts.isObjectLiteralExpression(node)) {
      for (const property of node.properties) {
        if (keyName(property.name) === 'profileMode' && !isHistoricalUpgradeOption(property, file)) {
          fail(property, 'historical profile mode is reserved for the legacy profile upgrade spec')
        }
      }
    }

    if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment
      && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) {
      const path = accessPath(node.left)
      if (trueBridge(path)) fail(node, 'Golden E2E must not replace desktop preload bridges')
      if ((path.includes('bundles') || path.includes('OMNIMUX_PRODUCT_BUNDLES')) && !preservesExtraBundle(file, node)) {
        fail(node, 'Golden E2E must preserve the full product bundle set')
      }
    }

    ts.forEachChild(node, visit)
  }

  visit(ast)
  if (file === HARNESS) {
    const launcher = ast.statements.find(statement => ts.isFunctionDeclaration(statement) && statement.name?.text === 'launchGoldenElectron')
    const launch = launcher?.body?.statements.find(statement => ts.isVariableStatement(statement)
      && statement.declarationList.declarations.some(declaration => {
        const init = declaration.initializer
        return init && ts.isAwaitExpression(init) && ts.isCallExpression(init.expression)
          && accessPath(init.expression.expression).join('.') === '_electron.launch'
      }))
    const flag = launcher?.body?.statements.find(declaresHistoricalFlag)
    const preflight = launcher?.body?.statements.find(statement => usesHistoricalFlag(statement)
      && callsProfileCheck(statement.thenStatement, 'assertHistoricalProfile', 'before'))
    const check = launcher?.body?.statements.find(statement => ts.isTryStatement(statement)
      && statement.tryBlock.statements.some(item => usesHistoricalFlag(item)
        && callsProfileCheck(item.thenStatement, 'assertHistoricalProfile', 'after')
        && callsProfileCheck(item.elseStatement, 'assertAllProductBundlesPresent')))
    const session = launcher?.body?.statements.find(statement => ts.isReturnStatement(statement))
    if (!importsNamed(ast, 'playwright', ['_electron'])
      || !importsNamed(ast, './legacy-profile-fixture.ts', ['SUPPORTED_LEGACY_BUNDLES', 'RETIRED_LEGACY_BUNDLES'])
      || !flag || !preflight || !launch || !check || !session
      || flag.pos >= preflight.pos || preflight.pos >= launch.pos || launch.pos >= check.pos || check.pos >= session.pos) {
      errors.push(`${file}: the real Electron launcher must validate historical and full product bundles before returning the session`)
    }
  }
  return errors
}

function configPolicyErrors(text) {
  const ast = ts.createSourceFile(CONFIG, text, ts.ScriptTarget.Latest, true)
  const result = ast.statements.find(statement => ts.isExportAssignment(statement) && !statement.isExportEquals)
  const call = unwrap(result?.expression)
  const options = call && ts.isCallExpression(call) && call.arguments.length === 1
    && accessPath(call.expression).join('.') === 'defineConfig'
    ? unwrap(call.arguments[0]) : undefined
  const test = propertyValue(options, 'test')
  const retry = propertyValue(test, 'retry')
  const errors = []
  if (ast.statements.length !== 2 || !importsNamed(ast, 'vitest/config', ['defineConfig'])
    || !hasLiteralAssignments(options) || !hasLiteralAssignments(test)) {
    errors.push(`${CONFIG}: Golden configuration must use Vitest defineConfig with unique literal options and no extra module code`)
  } else {
    for (const property of options.properties) {
      const key = keyName(property.name)
      if (key !== 'test') errors.push(`${CONFIG}: ${key} is outside the Golden root config allowlist`)
    }
    for (const property of test.properties) {
      const key = keyName(property.name)
      if (!CONFIG_TEST_OPTIONS.has(key)) {
        errors.push(`${CONFIG}: ${key} must not select, replace or disable Golden cases or suppress runtime failures (outside the allowed options)`)
      }
    }
  }
  for (const option of CONFIG_NUMERIC_OPTIONS) {
    const value = propertyValue(test, option)
    if (value === undefined) continue
    const number = ts.isNumericLiteral(value) ? Number(value.text) : NaN
    if (!Number.isFinite(number) || number < 0
      || (option === 'maxConcurrency' && (!Number.isInteger(number) || number === 0))) {
      errors.push(`${CONFIG}: set ${option} to a valid numeric literal`)
    }
  }
  const include = propertyValue(test, 'include')
  if (!include || !ts.isArrayLiteralExpression(include) || include.elements.length !== 1
    || !ts.isStringLiteralLike(include.elements[0]) || include.elements[0].text !== 'e2e/golden/**/*.spec.ts') {
    errors.push(`${CONFIG}: Golden test discovery must use e2e/golden/**/*.spec.ts`)
  }
  if (ast.parseDiagnostics.length || !retry || !ts.isNumericLiteral(retry) || Number(retry.text) !== 0) {
    errors.push(`${CONFIG}: set the effective Golden retry to literal 0`)
  }
  for (const option of CONFIG_FALSE_OPTIONS) {
    if (propertyValue(test, option)?.kind !== ts.SyntaxKind.FalseKeyword) errors.push(`${CONFIG}: set ${option} to literal false`)
  }
  return errors
}

export function goldenPolicyErrors({ config, sources, appCommand, workspaceCommand }) {
  const errors = configPolicyErrors(config)
  if (appCommand !== 'yarn workspace dsh-desktop-next e2e:golden' || workspaceCommand !== 'vitest run -c e2e/vitest.golden.config.ts') {
    errors.push('e2e:golden must invoke the dedicated Golden configuration without option overrides')
  }
  if (!sources.has(HARNESS)) errors.push(`${HARNESS}: Golden Electron launcher is required`)
  for (const [file, text] of sources) errors.push(...sourcePolicyErrors(file, text))
  return errors
}

function readGoldenSources(root) {
  const sources = new Map()
  function visit(directory) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) visit(path)
      if (entry.isFile() && /\.(?:[cm]?[jt]s|[jt]sx)$/u.test(entry.name)) {
        sources.set(relative(root, path).replaceAll('\\', '/'), readFileSync(path, 'utf8'))
      }
    }
  }
  visit(join(root, 'golden'))
  visit(join(root, 'support'))
  return sources
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const command = file => JSON.parse(readFileSync(join(APP_ROOT, file), 'utf8')).scripts?.['e2e:golden']
  const errors = goldenPolicyErrors({
    config: readFileSync(join(E2E_ROOT, CONFIG), 'utf8'),
    sources: readGoldenSources(E2E_ROOT),
    appCommand: command('package.json'),
    workspaceCommand: command(`${SHELL}/package.json`),
  })
  for (const error of errors) console.error(`verify-desktop-golden-policy: ${error}`)
  if (errors.length > 0) process.exitCode = 1
  else console.log('verify-desktop-golden-policy: OK')
}
