/** Exercise the official bundles Desktop lists although their release hides them: LiveShare, Ralph and session search. Also check Web’s built-in Computer Use. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

// 0.2.2 ships these bundles with `dsh.bundle.listedByDefault: false`, which keeps them off both plugin manager lists
// until a profile enables them. Desktop lists them like its other optional bundles.
const LISTED_BUNDLES = [
  '@deepseek-ai/dsh-experimental-liveshare',
  '@deepseek-ai/dsh-experimental-ralph-bundle',
  '@deepseek-ai/dsh-experimental-session-search',
]
const LIVESHARE = '@deepseek-ai/dsh-experimental-liveshare'
const notInstalled = 'runtime dependencies are not installed; run corepack yarn install'

function installed(require, specifier) {
  try {
    return require.resolve(specifier)
  } catch (error) {
    // check:layout also runs in CI jobs that do not install runtime dependencies.
    if (error?.code === 'MODULE_NOT_FOUND' && String(error.message).includes(`'${specifier}'`)) return undefined
    throw error
  }
}

const typescript = installed(createRequire(resolve('dsh-desktop-next/package.json')), 'typescript')
const ts = typescript === undefined ? undefined : createRequire(import.meta.url)(typescript)

/**
 * Read the installed `TunnelWorker.start()`, which launches LiveShare's owner gateway worker, and the module-level
 * `workerNodeModeEnv()` it calls to hand the Host's Electron Node mode to the worker (dsh 0.2.2-rc.4).
 * @param entry - the installed LiveShare host module.
 * @returns the source text of the method and of the helper.
 */
function gatewayStart(entry) {
  const file = ts.createSourceFile(entry, readFileSync(entry, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
  const methods = []
  const helpers = []
  const visit = node => {
    const worker = ts.isClassDeclaration(node) && node.name?.text === 'TunnelWorker' ? node
      : ts.isVariableDeclaration(node) && node.name.getText(file) === 'TunnelWorker' && node.initializer !== undefined
        && ts.isClassExpression(node.initializer) ? node.initializer : undefined
    if (worker !== undefined) methods.push(...worker.members.filter(member => ts.isMethodDeclaration(member) && member.name.getText(file) === 'start'))
    if (ts.isFunctionDeclaration(node) && node.name?.text === 'workerNodeModeEnv') helpers.push(node)
    ts.forEachChild(node, visit)
  }
  visit(file)
  assert.equal(methods.length, 1, 'Expected one official TunnelWorker.start()')
  assert.equal(helpers.length, 1, 'Expected one official workerNodeModeEnv()')
  return { method: methods[0].getText(file), helper: helpers[0].getText(file) }
}

/**
 * Run the installed `start()` against stand-ins for its process, file and spawn calls.
 * @param start - the source text of the method and of its helper.
 * @param env - the Host's environment besides `NODE_ENV`.
 * @returns the environment the gateway worker is started with.
 */
function gatewayEnvironment(start, env) {
  const launches = []
  const worker = runInNewContext(`${start.helper}\n({ ${start.method} })`, {
    process: { env: { NODE_ENV: 'production', ...env } },
    tmpdir: () => 'tmp',
    join: (...parts) => parts.join('/'),
    mkdtempSync: prefix => `${prefix}0`,
    createWriteStream: () => ({}),
    workerTransportEnv: () => ({}),
    clearTimeout: () => {},
    spawn: (_executable, _args, options) => {
      launches.push(options)
      return { stdout: { pipe() {} }, stderr: { pipe() {} }, on() {} }
    },
  })
  worker.options = { command: { executable: 'dsh-desktop', args: ['owner-gateway/cli.js'] } }
  worker.start()
  assert.equal(launches.length, 1)
  return launches[0].env
}

for (const workspace of ['dsh-desktop-next']) {
  const manifest = JSON.parse(readFileSync(resolve(workspace, 'package.json'), 'utf8'))
  const require = createRequire(resolve(workspace, 'package.json'))
  const webPath = installed(require, '@deepseek-ai/dsh-web-app/package.json')
  test(`${workspace}: Computer Use is built into the Web profile, with no retired installer`, { skip: webPath === undefined && notInstalled }, () => {
    assert.equal(Object.hasOwn(manifest.dependencies, '@deepseek-ai/dsh-cua-bundle'), false)
    const web = JSON.parse(readFileSync(webPath, 'utf8'))
    assert.ok(web.dsh.bundle.patch.includes('./cua.patch.yml'))
    assert.equal(web.dependencies['@deepseek-ai/dsh-cua'], manifest.dependencies['@deepseek-ai/dsh-web-app'])
    assert.match(readFileSync(join(dirname(webPath), 'cua.patch.yml'), 'utf8'), /id: ui-cua/u)
  })
  for (const name of LISTED_BUNDLES.filter(name => Object.hasOwn(manifest.dependencies, name))) {
    const bundleManifest = installed(require, `${name}/package.json`)
    test(`${workspace}: the plugin manager lists ${name}`, { skip: bundleManifest === undefined && notInstalled }, () => {
      const bundle = JSON.parse(readFileSync(bundleManifest, 'utf8'))
      assert.equal(bundle.version, manifest.dependencies[name])
      assert.notEqual(bundle.dsh?.bundle?.listedByDefault, false)
    })
    if (name !== LIVESHARE) continue
    // Desktop runs the Host on its Electron executable with ELECTRON_RUN_AS_NODE set (`desktopNodeEnvironment`), and the
    // worker runs the same executable: without the mode it would start a second Electron application.
    test(`${workspace}: LiveShare starts its gateway worker in the Host's Electron Node mode`, {
      skip: (bundleManifest === undefined && notInstalled) || (ts === undefined && 'typescript is not installed; run corepack yarn install'),
    }, () => {
      const start = gatewayStart(join(dirname(bundleManifest), 'lib', 'index.js'))
      const desktop = gatewayEnvironment(start, { ELECTRON_RUN_AS_NODE: '1' })
      assert.equal(desktop.ELECTRON_RUN_AS_NODE, '1')
      assert.equal(desktop.LIVESHARE_TUNNEL_MODE, 'gateway')
      assert.equal(Object.hasOwn(gatewayEnvironment(start, {}), 'ELECTRON_RUN_AS_NODE'), false)
    })
  }
}
