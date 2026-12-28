import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { runInNewContext } from 'node:vm'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import { initProfile, type ProfileContext } from '@deepseek-ai/dsh-app-boot'
import PluginManager from '@deepseek-ai/dsh-plugin-manager'
import { afterEach, expect, it, vi } from 'vitest'
import beforeBuild from '../scripts/before-build.ts'
import { nextPackagingTarget, PAYLOAD_DIR, payloadDir, verifyNextPayload } from '../scripts/packaged-payload.ts'
import { collectProductionClosure, collectProductionClosureReport, preparePayload, publishedEntries, publishedTree, SKIPPED_FEATURES_FILE } from '../scripts/prepare-payload.ts'
import { DESKTOP_RUNTIME_FILE, physicalPayload, readDesktopRuntime, verifyPayload } from '../src/runtime-tree.ts'
import { WITHHELD_OFFICIAL_BUNDLES } from '../src/upstream-family-labels.ts'
import { completeApplication, FIXTURE_RELEASE, writeApplication, writePackage } from './runtime-fixture.ts'

const roots: string[] = []
afterEach(() => {
  vi.unstubAllEnvs()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})
const unix = process.platform !== 'win32'
const target = nextPackagingTarget(process.platform, process.arch)

/**
 * A development checkout: the application with its build output and development files, the
 * installed tree with nested conflicts and leftovers, and a linked workspace package that Yarn
 * gave its own installed tree.
 */
function workspace(): { root: string; desktop: string; market: string } {
  const root = mkdtempSync(join(tmpdir(), 'desktop-prepare-'))
  roots.push(root)
  const desktop = join(root, 'dsh-desktop-next')
  writeApplication(desktop)
  completeApplication(desktop)
  const modules = join(desktop, 'node_modules')
  for (const path of ['src/main.ts', 'tests/main.spec.ts', 'README.md', '.desktop-next/home/desktop-next.json', 'build/app-icon.icns',
    'build/app-icon-dark.ico', 'build/app-icon-dark.png', 'build/classic/app-icon.ico', 'build/classic/app-icon.png', 'build/classic/app-icon-mac.png',
    'build/classic/app-icon.icns', 'build/classic/app-icon-preview.png', 'build/app-icon-preview-dark.png', 'lib/main.js.map', 'lib/main.d.ts', 'assets/.DS_Store']) {
    mkdirSync(join(desktop, path, '..'), { recursive: true })
    writeFileSync(join(desktop, path), `dev:${path}\n`)
  }
  const manifest = JSON.parse(readFileSync(join(desktop, 'package.json'), 'utf8')) as Record<string, unknown> & { dependencies: Record<string, string> }
  Object.assign(manifest, { scripts: { build: 'tsdown' }, devDependencies: { 'dev-only': '*' }, build: { asar: true },
    optionalDependencies: { 'missing-optional': '*' } })
  Object.assign(manifest.dependencies, { 'nested-user': '*', 'peer-user': '*', 'dsh-community-market': 'workspace:*', conflict: '*' })
  writeFileSync(join(desktop, 'package.json'), JSON.stringify(manifest) + '\n')
  writePackage(modules, 'dev-only')
  writePackage(modules, 'conflict', { version: '1.0.0' }, 'export const version = 1\n')
  const nestedUser = writePackage(modules, 'nested-user', { dependencies: { conflict: '2.0.0' },
    _resolved: 'https://registry.example/nested-user.tgz', bugs: { url: 'https://issues.example' }, scripts: { postinstall: 'node -e 0' } })
  writePackage(join(nestedUser, 'node_modules'), 'conflict', { version: '2.0.0' }, 'export const version = 2\n')
  writePackage(modules, 'peer-user', { peerDependencies: { '@deepseek-ai/dsh-base': '*', 'absent-peer': '*' }, peerDependenciesMeta: { 'absent-peer': { optional: true } } })
  writeFileSync(join(modules, '@deepseek-ai', 'dsh', 'index.js.map'), '{}')
  writeFileSync(join(modules, '@deepseek-ai', 'dsh', 'index.d.ts'), 'export {}\n')
  writeFileSync(join(modules, '.yarn-state.yml'), 'version: 1\n')
  writeFileSync(join(modules, 'conflict', '.DS_Store'), '')
  const market = join(root, 'dsh-community-market')
  for (const directory of ['lib', 'src', 'tests']) mkdirSync(join(market, directory), { recursive: true })
  writeFileSync(join(market, 'package.json'), JSON.stringify({ name: 'dsh-community-market', version: '0.3.0', type: 'module', main: 'lib/index.js',
    files: ['lib/**', '!lib/tests', 'cordis.patch.yml', 'docs/**'], dependencies: { '@deepseek-ai/dsh-base': '*', 'only-here': '*', conflict: '2.0.0' },
    devDependencies: { vitest: '*' } }) + '\n')
  writeFileSync(join(market, 'lib', 'index.js'), 'export {}\n')
  writeFileSync(join(market, 'lib', 'index.d.ts'), 'export {}\n')
  mkdirSync(join(market, 'lib', 'tests'), { recursive: true })
  writeFileSync(join(market, 'lib', 'tests', 'index.spec.ts'), 'export {}\n')
  writeFileSync(join(market, 'src', 'index.ts'), 'export {}\n')
  writeFileSync(join(market, 'tests', 'index.spec.ts'), 'export {}\n')
  writeFileSync(join(market, 'README.md'), '# market\n')
  writeFileSync(join(market, 'LICENSE'), 'MIT\n')
  writeFileSync(join(market, 'cordis.patch.yml'), '[]\n')
  writeFileSync(join(market, 'tsconfig.json'), '{}\n')
  const marketModules = join(market, 'node_modules')
  writePackage(marketModules, '@deepseek-ai/dsh-base', {}, 'export const copy = "market"\n')
  writePackage(marketModules, 'only-here', { version: '3.1.0' })
  writePackage(marketModules, 'conflict', { version: '2.0.0' }, 'export const version = 2\n')
  symlinkSync(market, join(modules, 'dsh-community-market'), 'junction')
  return { root, desktop, market }
}

it('follows transitive dependencies at every nested placement of a shared workspace source', () => {
  const { desktop, market } = workspace()
  const modules = join(market, 'node_modules')
  // Both the workspace and its hoisted dependency resolve the same physical conflict@2.
  // Its own child also conflicts with a package visible to the desktop.
  writePackage(modules, 'only-here', { version: '3.1.0', dependencies: { conflict: '2.0.0' } })
  writePackage(join(desktop, 'node_modules'), 'child', { version: '1.0.0' })
  const shared = writePackage(modules, 'conflict', { version: '2.0.0', dependencies: { child: '2.0.0' } })
  writePackage(join(shared, 'node_modules'), 'child', { version: '2.0.0', dependencies: { conflict: '2.0.0' } })
  const entries = collectProductionClosure(desktop).filter(pkg => pkg.name === 'child')
  expect(entries.map(pkg => pkg.destination)).toEqual([
    'dsh-community-market/node_modules/conflict/node_modules/child',
    'only-here/node_modules/conflict/node_modules/child',
  ])
  expect(entries.every(pkg => pkg.version === '2.0.0')).toBe(true)
})

it('places the production closure like an installer and copies one version once', () => {
  const { desktop, market } = workspace()
  const closure = collectProductionClosure(desktop)
  const placed = Object.fromEntries(closure.map(pkg => [pkg.destination, pkg]))
  expect(closure.map(pkg => pkg.destination)).toEqual(Object.keys(placed).sort())
  expect(placed.conflict).toMatchObject({ version: '1.0.0', workspace: false })
  expect(placed['nested-user/node_modules/conflict']).toMatchObject({ version: '2.0.0', workspace: false })
  expect(placed['dsh-community-market']).toMatchObject({ version: '0.3.0', workspace: true, source: realpathSync(market) })
  // The workspace copy of a package the root already holds at the same version is not copied again.
  expect(placed['@deepseek-ai/dsh-base']?.source).toBe(realpathSync(join(desktop, 'node_modules', '@deepseek-ai', 'dsh-base')))
  expect(placed['dsh-community-market/node_modules/@deepseek-ai/dsh-base']).toBeUndefined()
  // A dependency only the workspace tree holds is hoisted; another version of a root package nests under its dependent.
  expect(placed['only-here']).toMatchObject({ version: '3.1.0', source: realpathSync(join(market, 'node_modules', 'only-here')) })
  expect(placed['dsh-community-market/node_modules/conflict']).toMatchObject({ version: '2.0.0', source: realpathSync(join(market, 'node_modules', 'conflict')) })
  expect(closure.map(pkg => pkg.name)).not.toContain('dev-only')
  expect(closure.map(pkg => pkg.name)).not.toContain('missing-optional')
  expect(closure.map(pkg => pkg.name)).not.toContain('absent-peer')
  expect(closure.map(pkg => pkg.name)).toContain('peer-user')
})

it('resolves the peers of a workspace package to the application copies instead of its development copies', () => {
  const { desktop, market } = workspace()
  const modules = join(desktop, 'node_modules')
  const application = JSON.parse(readFileSync(join(desktop, 'package.json'), 'utf8')) as { dependencies: Record<string, string> }
  application.dependencies['@deepseek-ai/dsh-jobs'] = '1.0.0'
  writeFileSync(join(desktop, 'package.json'), JSON.stringify(application) + '\n')
  writePackage(modules, '@deepseek-ai/dsh-jobs', { version: '1.0.0' })
  // The market accepts either release as a peer and tests against the other one, whose own
  // dependency only that release's tree would install.
  const manifest = JSON.parse(readFileSync(join(market, 'package.json'), 'utf8')) as { devDependencies: Record<string, string> }
  writeFileSync(join(market, 'package.json'), JSON.stringify({ ...manifest, peerDependencies: { '@deepseek-ai/dsh-jobs': '1.0.0 || 2.0.0' },
    devDependencies: { ...manifest.devDependencies, '@deepseek-ai/dsh-jobs': '2.0.0' } }) + '\n')
  writePackage(join(market, 'node_modules'), '@deepseek-ai/dsh-jobs', { version: '2.0.0', dependencies: { '@deepseek-ai/dsh-scope': '2.0.0' } })
  const placed = Object.fromEntries(collectProductionClosure(desktop).map(pkg => [pkg.destination, pkg]))
  expect(placed['@deepseek-ai/dsh-jobs']).toMatchObject({ version: '1.0.0', source: realpathSync(join(modules, '@deepseek-ai', 'dsh-jobs')) })
  expect(placed['dsh-community-market/node_modules/@deepseek-ai/dsh-jobs']).toBeUndefined()
  expect(Object.values(placed).map(pkg => pkg.name)).not.toContain('@deepseek-ai/dsh-scope')
})

it('collects a complete production closure from the installed application for this platform', () => {
  // Packaging runs natively, and an install only carries this platform's conditional packages.
  expect(collectProductionClosure(fileURLToPath(new URL('..', import.meta.url)), target).length).toBeGreaterThan(0)
})

it.each([
  { buildChannel: undefined, hostChannel: 'production', alphaEntries: [] },
  { buildChannel: 'package-dev', hostChannel: 'development', alphaEntries: ['analytics'] },
])('keeps the Host and More menu on the same channel for $hostChannel', async ({ buildChannel, hostChannel, alphaEntries }) => {
  const { root, desktop } = workspace()
  const hubSource = fileURLToPath(new URL('../../../plugins/plugins/omnimux/', import.meta.url))
  const hub = writePackage(join(desktop, 'node_modules'), 'omnimux')
  const marker = 'src/release-channel.json'
  const client = 'lib/client.js'
  for (const path of [marker, client]) {
    mkdirSync(join(hub, path, '..'), { recursive: true })
    copyFileSync(join(hubSource, path), join(hub, path))
  }
  const compilerEnvironment = join(root, 'compiler-environment.txt')
  const builder = pathToFileURL(join(hubSource, 'scripts/build-client.mjs')).href
  mkdirSync(join(hub, 'scripts'))
  writeFileSync(join(hub, 'scripts/build-client.mjs'), [
    "import { writeFileSync } from 'node:fs'",
    `writeFileSync(${JSON.stringify(compilerEnvironment)}, String(Object.hasOwn(process.env, 'APPLE_KEYCHAIN_PROFILE')))`,
    `await import(${JSON.stringify(builder)})`,
  ].join('\n'))
  vi.stubEnv('APPLE_KEYCHAIN_PROFILE', 'fixture-not-a-credential')
  const manifestPath = join(desktop, 'package.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  manifest.dependencies.omnimux = '*'
  writeFileSync(manifestPath, JSON.stringify(manifest))

  const output = join(root, 'payload')
  await preparePayload({ desktopRoot: desktop, output, target, electronVersion: '44.0.0', buildChannel })
  expect(readFileSync(compilerEnvironment, 'utf8')).toBe('false')
  const preparedHub = join(output, 'node_modules', 'omnimux')
  const bundle = readFileSync(join(preparedHub, client), 'utf8')
  // Evaluate the packaged menu with an empty registration list, before any profile overrides.
  const menu = bundle.match(/^\/\/ src\/plugin-lifecycle\.json\n[\s\S]+?(?=^\/\/ src\/client\/workbench\/workspace-layout-store\.js$)/m)
  expect(menu).not.toBeNull()
  const entries = runInNewContext([
    menu![0],
    "const builtinAlpha = resolveExploreMenuItems().filter(isAlphaExploreItem).map(item => item.pluginId);",
    "registerExploreItemRecord({ id: 'analytics', label: '数据分析', iconSvg: '<svg></svg>', tabId: 'omnimux-analytics:library' });",
    "const runtimeAlpha = resolveExploreMenuItems().filter(isAlphaExploreItem).map(item => item.id);",
    "JSON.stringify({ channel: RELEASE_CHANNEL, builtinAlpha, runtimeAlpha });",
  ].join('\n'))
  const parsed = JSON.parse(entries) as { channel: string; builtinAlpha: string[]; runtimeAlpha: string[] }
  expect(parsed.channel).toBe(hostChannel)
  expect(parsed.builtinAlpha).toEqual([])
  expect(parsed.runtimeAlpha).toEqual(alphaEntries)
  expect(JSON.parse(readFileSync(join(preparedHub, marker), 'utf8')).channel).toBe(hostChannel)
  expect(JSON.parse(readFileSync(join(hub, marker), 'utf8')).channel).toBe('development')
  expect(readFileSync(join(hub, client), 'utf8')).toBe(readFileSync(join(hubSource, client), 'utf8'))
})

it('materializes, cleans and seals the payload the archive is later checked against', async () => {
  const { root, desktop } = workspace()
  const output = join(root, 'payload')
  const log: string[] = []
  const descriptor = await preparePayload({ desktopRoot: desktop, output, target, electronVersion: '44.0.0',
    extraMetadata: { version: '2.0.1-next' }, log: message => log.push(message) })
  expect(readdirSync(output).sort()).toEqual(['assets', 'build', 'cordis.patch.yml', DESKTOP_RUNTIME_FILE, 'host.cordis.patch.yml', 'lib', 'node_modules', 'package.json', 'scripts'])
  for (const absent of ['src', 'tests', 'README.md', '.desktop-next', 'build/app-icon.icns',
    'build/app-icon-dark.ico', 'build/app-icon-dark.png', 'build/classic', 'assets/classic',
    'build/classic/app-icon.icns', 'build/classic/app-icon-preview.png', 'build/app-icon-preview-dark.png',
    'lib/main.js.map', 'lib/main.d.ts', 'assets/.DS_Store',
    'node_modules/dev-only', 'node_modules/.yarn-state.yml', 'node_modules/conflict/.DS_Store',
    'node_modules/@deepseek-ai/dsh/index.js.map', 'node_modules/@deepseek-ai/dsh/index.d.ts',
    'node_modules/dsh-community-market/src', 'node_modules/dsh-community-market/tests', 'node_modules/dsh-community-market/tsconfig.json',
    'node_modules/dsh-community-market/lib/index.d.ts', 'node_modules/dsh-community-market/lib/tests', 'node_modules/dsh-community-market/node_modules/@deepseek-ai',
    'node_modules/dsh-community-market/node_modules/only-here']) {
    expect(existsSync(join(output, ...absent.split('/'))), absent).toBe(false)
  }
  for (const present of ['lib/main.js', 'lib/native-ui/index.html', 'build/app-icon.ico', 'build/app-icon.png', 'build/app-icon-mac.png',
    'scripts/node-bin/node', 'assets/tray-icon-blue.png', 'assets/tray-iconTemplate.png',
    'node_modules/@deepseek-ai/dsh-web-frontend/dist/index.html', 'node_modules/nested-user/node_modules/conflict/index.js',
    'node_modules/dsh-community-market/lib/index.js', 'node_modules/dsh-community-market/README.md', 'node_modules/dsh-community-market/LICENSE',
    'node_modules/dsh-community-market/cordis.patch.yml', 'node_modules/dsh-community-market/node_modules/conflict/index.js', 'node_modules/only-here/index.js']) {
    expect(existsSync(join(output, ...present.split('/'))), present).toBe(true)
  }
  expect(readFileSync(join(output, 'node_modules', 'conflict', 'index.js'), 'utf8')).toBe('export const version = 1\n')
  expect(readFileSync(join(output, 'node_modules', 'dsh-community-market', 'node_modules', 'conflict', 'index.js'), 'utf8')).toBe('export const version = 2\n')
  expect(readFileSync(join(output, 'node_modules', '@deepseek-ai', 'dsh-base', 'index.js'), 'utf8')).toBe('export const identity = {}\n')
  expect(lstatSync(join(output, 'node_modules', 'dsh-community-market')).isSymbolicLink()).toBe(false)
  if (unix) expect(lstatSync(join(output, 'scripts', 'node-bin', 'node')).mode & 0o111).not.toBe(0)
  // Manifests as electron-builder would transform them: the drill version applied, build-only fields gone.
  const main = JSON.parse(readFileSync(join(output, 'package.json'), 'utf8')) as Record<string, unknown>
  expect(main.version).toBe('2.0.1-next')
  for (const field of ['scripts', 'devDependencies', 'build']) expect(main).not.toHaveProperty(field)
  expect(main).toHaveProperty('optionalDependencies')
  expect(JSON.parse(readFileSync(join(output, 'node_modules', 'nested-user', 'package.json'), 'utf8')))
    .toEqual({ name: 'nested-user', version: '1.0.0', type: 'module', exports: './index.js', dependencies: { conflict: '2.0.0' } })
  expect(JSON.parse(readFileSync(join(output, 'node_modules', 'dsh-community-market', 'package.json'), 'utf8'))).toHaveProperty('devDependencies')
  // The descriptor sits inside the tree, records every direct dependency and verifies against a fresh listing.
  expect(descriptor.release).toEqual({ ...FIXTURE_RELEASE, version: '2.0.1-next' })
  expect(descriptor.platform).toBe(target.platform)
  expect(descriptor.sharedPackages.map(entry => entry.name)).toEqual(Object.keys(main.dependencies as object).sort())
  expect(readDesktopRuntime(join(output, DESKTOP_RUNTIME_FILE))).toEqual(descriptor)
  expect(verifyPayload(physicalPayload(output), descriptor, '2.0.1-next', target)).toEqual(descriptor)
  expect(() => verifyNextPayload(physicalPayload(output))).not.toThrow()
  expect(log).toEqual([expect.stringMatching(/^Materialized \d+ packages for /u),
    ...(target.platform === 'win32' ? [expect.stringMatching(/^Discovered \d+ Windows PE files while hashing the payload$/u)] : []),
    expect.stringMatching(new RegExp(`^Sealed the prepared payload: \\d+ files; OmniMux 2\\.0\\.1-next, dsh 1\\.0\\.0, Electron 44\\.0\\.0, pnpm ${FIXTURE_RELEASE.pnpmVersion.replaceAll('.', '\\.')}$`, 'u'))])
  // Preparing again starts from an empty directory and, without a drill version, keeps the manifest version.
  writeFileSync(join(output, 'stale'), '')
  await preparePayload({ desktopRoot: desktop, output, target, electronVersion: '44.0.0' })
  expect(existsSync(join(output, 'stale'))).toBe(false)
  expect((JSON.parse(readFileSync(join(output, 'package.json'), 'utf8')) as { version: string }).version).toBe(FIXTURE_RELEASE.version)
})

it('stops on a missing required dependency and on publish patterns it cannot honour', () => {
  const { desktop, market } = workspace()
  expect(publishedEntries(market)).toEqual(['LICENSE', 'README.md', 'cordis.patch.yml', 'lib', 'package.json'])
  // A negated `files` entry withholds a subtree while the published top entry stays whole.
  expect(publishedTree(market).excluded).toEqual(['lib/tests'])
  writeFileSync(join(market, 'package.json'), JSON.stringify({ name: 'dsh-community-market', version: '0.3.0', files: ['lib/*.js'] }))
  expect(() => publishedEntries(market)).toThrow(/unsupported files pattern "lib\/\*\.js" in dsh-community-market/u)
  rmSync(join(desktop, 'node_modules', 'peer-user'), { recursive: true })
  expect(() => collectProductionClosure(desktop)).toThrow(/dependency peer-user required by dsh-desktop-next is not installed/u)
})

it('accepts the bundled Bots package files and omits its test sources', () => {
  const bots = fileURLToPath(new URL('../../../plugins/plugins/omnimux-bots/', import.meta.url))
  const { entries, excluded, excludedExtensionFilters } = publishedTree(bots)
  expect(entries).toEqual(expect.arrayContaining(['src', 'cordis.patch.yml', 'dsh.manifest.json', 'NOTICE']))
  expect(excluded).toEqual(['src/host/local-agents/fixtures'])
  expect(excludedExtensionFilters).toEqual([{ directory: 'src', extensions: ['.test.js'] }])
  const tests = readdirSync(join(bots, 'src'), { encoding: 'utf8', recursive: true }).filter(path => path.endsWith('.test.js'))
  expect(tests.length).toBeGreaterThan(0)
  for (const rel of tests) {
    const packagePath = `src/${rel.replaceAll('\\', '/')}`
    const name = packagePath.slice(packagePath.lastIndexOf('/') + 1)
    expect(excludedExtensionFilters.some(filter => packagePath.startsWith(`${filter.directory}/`)
      && filter.extensions.some(ext => name.endsWith(ext)))).toBe(true)
  }
})

it('excludes negated nested extension globs and still rejects unsupported negated globs', async () => {
  const { root, desktop } = workspace()
  const pkgDir = join(root, 'negated-glob')
  mkdirSync(join(pkgDir, 'src', 'nested'), { recursive: true })
  writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({
    name: 'negated-glob', version: '1.0.0', type: 'module', main: 'src/index.js',
    files: ['src', '!src/**/*.test.js'],
  }) + '\n')
  for (const file of ['src/index.js', 'src/a.test.js', 'src/nested/keep.js', 'src/nested/b.test.js']) {
    writeFileSync(join(pkgDir, ...file.split('/')), `export const f = ${JSON.stringify(file)}\n`)
  }
  const manifest = JSON.parse(readFileSync(join(desktop, 'package.json'), 'utf8')) as { dependencies: Record<string, string> }
  manifest.dependencies['negated-glob'] = '*'
  writeFileSync(join(desktop, 'package.json'), JSON.stringify(manifest) + '\n')
  symlinkSync(pkgDir, join(desktop, 'node_modules', 'negated-glob'), 'junction')

  const output = join(root, 'payload')
  await preparePayload({ desktopRoot: desktop, output, target, electronVersion: '44.0.0' })
  expect(existsSync(join(output, 'node_modules', 'negated-glob', 'src', 'index.js'))).toBe(true)
  expect(existsSync(join(output, 'node_modules', 'negated-glob', 'src', 'nested', 'keep.js'))).toBe(true)
  expect(existsSync(join(output, 'node_modules', 'negated-glob', 'src', 'a.test.js'))).toBe(false)
  expect(existsSync(join(output, 'node_modules', 'negated-glob', 'src', 'nested', 'b.test.js'))).toBe(false)
  expect(() => verifyNextPayload(physicalPayload(output))).not.toThrow()

  writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({
    name: 'negated-glob', version: '1.0.0', files: ['src', '!src/*.test.js'],
  }) + '\n')
  expect(() => publishedTree(pkgDir)).toThrow(/unsupported files pattern "!src\/\*\.test\.js" in negated-glob/u)
})

it('copies only the declared extension from a nested files glob', async () => {
  const { root, desktop } = workspace()
  const globbed = join(root, 'globbed')
  for (const path of ['lib/types/nested']) mkdirSync(join(globbed, path), { recursive: true })
  writeFileSync(join(globbed, 'package.json'), JSON.stringify({
    name: 'globbed', version: '1.0.0', type: 'module', main: 'lib/index.js',
    files: ['lib/index.js', 'lib/types/**/*.d.ts'],
  }) + '\n')
  for (const file of ['lib/index.js', 'lib/types/a.d.ts', 'lib/types/a.js', 'lib/types/a.d.ts.map',
    'lib/types/nested/b.d.ts', 'lib/types/nested/b.js']) {
    writeFileSync(join(globbed, ...file.split('/')), `source:${file}\n`)
  }
  const manifest = JSON.parse(readFileSync(join(desktop, 'package.json'), 'utf8')) as { dependencies: Record<string, string> }
  manifest.dependencies.globbed = '*'
  writeFileSync(join(desktop, 'package.json'), JSON.stringify(manifest) + '\n')
  symlinkSync(globbed, join(desktop, 'node_modules', 'globbed'), 'junction')

  expect(publishedTree(globbed).extensionFilters).toEqual([{ directory: 'lib/types', extensions: ['.d.ts'] }])
  expect(publishedEntries(globbed)).toEqual(['lib/index.js', 'lib/types', 'package.json'])

  const output = join(root, 'payload')
  await preparePayload({ desktopRoot: desktop, output, target, electronVersion: '44.0.0' })
  expect(existsSync(join(output, 'node_modules', 'globbed', 'lib', 'index.js'))).toBe(true)
  expect(existsSync(join(output, 'node_modules', 'globbed', 'lib', 'types', 'a.d.ts'))).toBe(true)
  expect(existsSync(join(output, 'node_modules', 'globbed', 'lib', 'types', 'a.js'))).toBe(false)
  expect(existsSync(join(output, 'node_modules', 'globbed', 'lib', 'types', 'a.d.ts.map'))).toBe(false)
  expect(existsSync(join(output, 'node_modules', 'globbed', 'lib', 'types', 'nested', 'b.d.ts'))).toBe(true)
  expect(existsSync(join(output, 'node_modules', 'globbed', 'lib', 'types', 'nested', 'b.js'))).toBe(false)
  expect(() => verifyNextPayload(physicalPayload(output))).not.toThrow()
})

it('skips a workspace package node_modules self-reference instead of following it', async () => {
  const { root, desktop, market } = workspace()
  // pnpm gives a workspace package's devDependency on itself a link back to the package root.
  mkdirSync(join(market, 'extension', 'node_modules'), { recursive: true })
  writeFileSync(join(market, 'extension', 'background.js'), 'export {}\n')
  const self = join(market, 'extension', 'node_modules', 'dsh-community-market')
  if (process.platform === 'win32') symlinkSync(market, self, 'junction')
  else symlinkSync(join('..', '..'), self, 'dir')
  const manifest = JSON.parse(readFileSync(join(market, 'package.json'), 'utf8')) as { files: string[] }
  manifest.files.push('extension')
  writeFileSync(join(market, 'package.json'), JSON.stringify(manifest) + '\n')

  const output = join(root, 'payload')
  await preparePayload({ desktopRoot: desktop, output, target, electronVersion: '44.0.0' })
  expect(existsSync(join(output, 'node_modules', 'dsh-community-market', 'extension', 'background.js'))).toBe(true)
  expect(existsSync(join(output, 'node_modules', 'dsh-community-market', 'extension', 'node_modules'))).toBe(false)
  expect(() => verifyNextPayload(physicalPayload(output))).not.toThrow()
})

it('keeps a nested node_modules directory of an installed package', async () => {
  const { root, desktop } = workspace()
  // pnpm ships its private native build tools below dist/node_modules; that directory is part of the package.
  const pnpm = join(desktop, 'node_modules', 'pnpm')
  mkdirSync(join(pnpm, 'dist', 'node_modules', 'node-gyp-bin'), { recursive: true })
  writeFileSync(join(pnpm, 'dist', 'node_modules', 'node-gyp-bin', 'node-gyp'), '#!/usr/bin/env node\n')

  const output = join(root, 'payload')
  await preparePayload({ desktopRoot: desktop, output, target, electronVersion: '44.0.0' })
  expect(existsSync(join(output, 'node_modules', 'pnpm', 'dist', 'node_modules', 'node-gyp-bin', 'node-gyp'))).toBe(true)
  expect(() => verifyNextPayload(physicalPayload(output))).not.toThrow()
})

it('prunes only incompatible optional packages and their exclusive dependencies before copying and sealing', async () => {
  const { root, desktop } = workspace()
  const modules = join(desktop, 'node_modules')
  const manifest = JSON.parse(readFileSync(join(desktop, 'package.json'), 'utf8')) as {
    dependencies: Record<string, string>; optionalDependencies: Record<string, string>
  }
  const natives = [
    ['windows-x64', 'win32', 'x64'], ['windows-arm64', 'win32', 'arm64'],
    ['darwin-x64', 'darwin', 'x64'], ['darwin-arm64', 'darwin', 'arm64'],
    ['linux-x64', 'linux', 'x64'], ['linux-arm64', 'linux', 'arm64'],
  ] as const
  for (const [name, os, cpu] of natives) {
    manifest.optionalDependencies[`@fixture/${name}`] = '*'
    writePackage(modules, `@fixture/${name}`, { os: [os], cpu: [cpu], dependencies: { [`${name}-helper`]: '*' } })
    writePackage(modules, `${name}-helper`)
  }
  // An optional declaration overrides the same dependency, as it does in an installed manifest.
  manifest.dependencies['@fixture/windows-arm64'] = '*'
  manifest.optionalDependencies['assets-arm64'] = '*'
  writePackage(modules, 'assets-arm64')
  manifest.optionalDependencies['neutral.d.ts'] = '*'
  writePackage(modules, 'neutral.d.ts')
  writeFileSync(join(desktop, 'package.json'), JSON.stringify(manifest))
  const nested = writePackage(join(modules, 'nested-user', 'node_modules'), '@fixture/nested-arm64', { os: ['win32'], cpu: ['arm64'] })
  const nestedManifest = join(modules, 'nested-user', 'package.json')
  const data = JSON.parse(readFileSync(nestedManifest, 'utf8')) as Record<string, unknown>
  writeFileSync(nestedManifest, JSON.stringify({ ...data, optionalDependencies: { '@fixture/nested-arm64': '*' } }))
  for (const platform of ['win32', 'darwin', 'linux'] as const) {
    const release = nextPackagingTarget(platform, 'arm64')
    const names = collectProductionClosure(desktop, release).map(pkg => pkg.name)
    for (const [name, os, cpu] of natives) {
      const keep = os === platform && release.archs.includes(cpu)
      expect(names.includes(`@fixture/${name}`), `${platform}: ${name}`).toBe(keep)
      expect(names.includes(`${name}-helper`), `${platform}: ${name}-helper`).toBe(keep)
    }
    expect(names).toContain('assets-arm64')
    expect(names).toContain('neutral.d.ts')
    expect(names).not.toContain('@fixture/nested-arm64')
  }
  const output = join(root, 'payload')
  const release = nextPackagingTarget('win32')
  const descriptor = await preparePayload({ desktopRoot: desktop, output, target: release, electronVersion: '44.0.0' })
  expect(existsSync(join(output, 'node_modules', '@fixture', 'windows-x64', 'package.json'))).toBe(true)
  expect(existsSync(join(output, 'node_modules', '@fixture', 'windows-arm64'))).toBe(false)
  expect(existsSync(join(output, 'node_modules', 'nested-user', 'node_modules', '@fixture', 'nested-arm64'))).toBe(false)
  expect(descriptor.files.some(file => file.path.includes('@fixture/windows-arm64/'))).toBe(false)
  expect(() => verifyNextPayload(physicalPayload(output))).not.toThrow()
  // The development installation is untouched, and a required edge cannot silently disappear.
  expect(existsSync(join(nested, 'package.json'))).toBe(true)
  writePackage(modules, 'required-native-user', { peerDependencies: { '@fixture/windows-arm64': '*' } })
  manifest.dependencies['required-native-user'] = '*'
  writeFileSync(join(desktop, 'package.json'), JSON.stringify(manifest))
  expect(() => collectProductionClosure(desktop, release)).toThrow(/windows-arm64 required by required-native-user cannot be packaged/u)
})

it('excludes withheld optional bundles that the embedded CLI requires in development', async () => {
  const { root, desktop } = workspace()
  const modules = join(desktop, 'node_modules')
  const cli = '@deepseek-ai/dsh'
  const runtimeDependency = '@deepseek-ai/dsh-base'
  const dependencies = Object.fromEntries([runtimeDependency, ...WITHHELD_OFFICIAL_BUNDLES].map(name => [name, '*']))
  const source = join(modules, cli, 'package.json')
  const original = JSON.stringify({
    ...JSON.parse(readFileSync(source, 'utf8')),
    dependencies,
    dsh: { optionalBundles: WITHHELD_OFFICIAL_BUNDLES },
  })
  writeFileSync(source, original)
  for (const name of WITHHELD_OFFICIAL_BUNDLES) writePackage(modules, name)

  const { packages, skipped } = collectProductionClosureReport(desktop, target)
  for (const name of WITHHELD_OFFICIAL_BUNDLES) {
    expect(packages.some(pkg => pkg.name === name), name).toBe(false)
    expect(skipped).toContainEqual({ name, requiredBy: [cli], reason: 'Optional feature is outside this Desktop release' })
  }

  const output = join(root, 'payload')
  await preparePayload({ desktopRoot: desktop, output, target, electronVersion: '44.0.0' })
  const packaged = JSON.parse(readFileSync(join(output, 'node_modules', cli, 'package.json'), 'utf8'))
  expect(packaged.dependencies).toEqual({ [runtimeDependency]: '*' })
  expect(packaged.dsh.optionalBundles).toEqual([])
  expect(readFileSync(source, 'utf8')).toEqual(original)
  expect(() => verifyNextPayload(physicalPayload(output))).not.toThrow()
})

it('skips a required unused-feature package, records why, and still seals a resolvable payload', async () => {
  const { root, desktop } = workspace()
  const modules = join(desktop, 'node_modules')
  const manifest = JSON.parse(readFileSync(join(desktop, 'package.json'), 'utf8')) as { dependencies: Record<string, string> }
  // The shape the real tree has: the shell and the official runtime both require Office and voice packages
  // whose cordis rows the Next profile disables, and the Office skill pulls the LibreOffice runtime.
  manifest.dependencies['@deepseek-ai/dsh-skill-office'] = '*'
  manifest.dependencies['@deepseek-ai/dsh-experimental-voice-input-bundle'] = '*'
  writeFileSync(join(desktop, 'package.json'), JSON.stringify(manifest))
  writePackage(modules, '@deepseek-ai/dsh-skill-office', { dependencies: { '@deepseek-ai/libreoffice-kit': '*' } })
  writePackage(modules, '@deepseek-ai/libreoffice-kit')
  writePackage(modules, '@deepseek-ai/dsh-experimental-voice-input-bundle')
  writePackage(modules, 'bridge-user', { dependencies: { '@dataiku/uv': '*' } })
  writePackage(modules, '@dataiku/uv')
  const peerManifest = join(modules, 'peer-user', 'package.json')
  const peer = JSON.parse(readFileSync(peerManifest, 'utf8')) as Record<string, unknown>
  writeFileSync(peerManifest, JSON.stringify({ ...peer, dependencies: { '@deepseek-ai/dsh-skill-office': '*', 'bridge-user': '*' } }))
  const names = collectProductionClosure(desktop, target).map(pkg => pkg.name)
  for (const name of ['@deepseek-ai/dsh-skill-office', '@deepseek-ai/libreoffice-kit', '@deepseek-ai/dsh-experimental-voice-input-bundle', '@dataiku/uv']) {
    expect(names, name).not.toContain(name)
  }
  expect(names).toContain('bridge-user')
  const { packages, skipped } = collectProductionClosureReport(desktop, target)
  expect(packages.map(pkg => pkg.name)).toEqual(names)
  expect(skipped).toEqual([
    { name: '@dataiku/uv', requiredBy: ['bridge-user'], reason: 'Python runtime for the unshipped Agents Anywhere bridge' },
    { name: '@deepseek-ai/dsh-experimental-voice-input-bundle', requiredBy: ['dsh-desktop-next'], reason: 'Voice input is not shipped' },
    { name: '@deepseek-ai/dsh-skill-office', requiredBy: ['dsh-desktop-next', 'peer-user'], reason: 'Office skill is not shipped' },
  ])
  const output = join(root, 'payload')
  const log: string[] = []
  const descriptor = await preparePayload({ desktopRoot: desktop, output, target, electronVersion: '44.0.0', log: message => log.push(message) })
  expect(existsSync(join(output, 'node_modules', '@deepseek-ai', 'dsh-skill-office'))).toBe(false)
  expect(existsSync(join(output, 'node_modules', '@deepseek-ai', 'libreoffice-kit'))).toBe(false)
  expect(existsSync(join(output, 'node_modules', '@dataiku', 'uv'))).toBe(false)
  // The packaged manifest drops skipped unused-feature packages so PluginManager never surfaces them as missing/problem.
  const preparedManifest = JSON.parse(readFileSync(join(output, 'package.json'), 'utf8')) as {
    dependencies?: Record<string, string>
  }
  expect(preparedManifest.dependencies?.['@deepseek-ai/dsh-skill-office']).toBeUndefined()
  expect(preparedManifest.dependencies?.['@deepseek-ai/dsh-experimental-voice-input-bundle']).toBeUndefined()
  // The source manifest remains untouched for development checks and audit reporting.
  const sourceManifest = JSON.parse(readFileSync(join(desktop, 'package.json'), 'utf8')) as {
    dependencies?: Record<string, string>
  }
  expect(sourceManifest.dependencies?.['@deepseek-ai/dsh-experimental-voice-input-bundle']).toBe('*')
  // A shared package the payload does not carry cannot be recorded, and the dependency check accepts the deliberate gap.
  expect(descriptor.sharedPackages.map(entry => entry.name)).not.toContain('@deepseek-ai/dsh-skill-office')
  expect(descriptor.sharedPackages.map(entry => entry.name)).not.toContain('@deepseek-ai/dsh-experimental-voice-input-bundle')
  expect(() => verifyNextPayload(physicalPayload(output))).not.toThrow()
  expect(log).toEqual(expect.arrayContaining([
    'Skipped unused feature @deepseek-ai/dsh-skill-office (required by dsh-desktop-next, peer-user): Office skill is not shipped',
    'Skipped unused feature @dataiku/uv (required by bridge-user): Python runtime for the unshipped Agents Anywhere bridge',
  ]))
  // The record survives the run beside the sealed payload, so the omission is auditable after packaging.
  expect(JSON.parse(readFileSync(join(root, SKIPPED_FEATURES_FILE), 'utf8'))).toEqual({ target: JSON.parse(JSON.stringify(target)), skipped })
  // A required package that is wrong for the target platform still stops the build.
  writePackage(modules, '@fixture/other-os', { os: [target.platform === 'win32' ? 'darwin' : 'win32'] })
  manifest.dependencies['@fixture/other-os'] = '*'
  writeFileSync(join(desktop, 'package.json'), JSON.stringify(manifest))
  expect(() => collectProductionClosure(desktop, target)).toThrow(/@fixture\/other-os required by dsh-desktop-next cannot be packaged: package OS does not match target/u)
})

it('prevents real PluginManager.listBundles() from reporting excluded optional voice-input as missing/problem', async () => {
  const { root, desktop } = workspace()
  const modules = join(desktop, 'node_modules')
  const manifest = JSON.parse(readFileSync(join(desktop, 'package.json'), 'utf8')) as {
    dependencies: Record<string, string>
    dsh?: { optionalBundles?: string[] }
  }
  manifest.dependencies['@deepseek-ai/dsh-experimental-voice-input-bundle'] = '0.2.2-rc.5'
  manifest.dsh = { optionalBundles: ['@deepseek-ai/dsh-experimental-voice-input-bundle'] }
  writeFileSync(join(desktop, 'package.json'), JSON.stringify(manifest))
  writePackage(modules, '@deepseek-ai/dsh-experimental-voice-input-bundle', { version: '0.2.2-rc.5' })

  const output = join(root, 'payload')
  await preparePayload({ desktopRoot: desktop, output, target, electronVersion: '44.0.0' })
  const preparedManifest = JSON.parse(readFileSync(join(output, 'package.json'), 'utf8')) as {
    dependencies?: Record<string, string>
    dsh?: { optionalBundles?: string[] }
  }
  expect(preparedManifest.dsh?.optionalBundles).toEqual([])

  const profileHome = join(root, 'profile-home')
  const profileDir = join(profileHome, 'profiles', 'desktop')
  initProfile(profileDir, [])
  const ctx = new Context()
  try {
    await ctx.plugin(Loader)
    const profileContext: ProfileContext = {
      name: 'desktop',
      dir: profileDir,
      patchPath: join(profileDir, 'cordis.patch.yml'),
      installAnchor: join(output, 'package.json'),
      cwd: profileHome,
      home: profileHome,
      startedBundles: [],
      overlayPaths: [],
      telemetryDisabledEnv: undefined,
    }
    ctx.provide('profileContext', profileContext)
    await ctx.plugin(PluginManager, {})
    const bundles = await ctx.pluginManager.listBundles()
    expect(bundles.length).toBeGreaterThan(0)
    expect(bundles.find(bundle => bundle.name === '@deepseek-ai/dsh-experimental-voice-input-bundle')).toBeUndefined()
    expect(bundles.filter(bundle => bundle.error !== undefined)).toEqual([])
  } finally {
    await ctx.fiber.dispose()
  }
})

it('isolates single-architecture payloads while preserving the legacy universal and Windows layout', () => {
  expect(payloadDir('darwin', { DSH_MAC_RELEASE_ARCH: 'arm64' })).toBe('.desktop-build/targets/arm64/payload')
  expect(payloadDir('darwin', { DSH_MAC_RELEASE_ARCH: 'x64' })).toBe('.desktop-build/targets/x64/payload')
  expect(payloadDir('darwin', {})).toBe(PAYLOAD_DIR)
  expect(payloadDir('win32', {})).toBe(PAYLOAD_DIR)
  expect(payloadDir('darwin', { DSH_NEXT_PAYLOAD_DIR: 'custom/payload' })).toBe('custom/payload')
})

it('declines electron-builder dependency handling once a matching payload is prepared', async () => {
  const { desktop } = workspace()
  const context = { appDir: desktop, electronVersion: '44.0.0', platform: { nodeName: process.platform }, arch: process.arch }
  await expect(beforeBuild(context)).rejects.toThrow(/no prepared payload at \.desktop-build\/payload/u)
  await preparePayload({ desktopRoot: desktop, output: join(desktop, ...PAYLOAD_DIR.split('/')), target, electronVersion: '44.0.0' })
  const logged = vi.spyOn(console, 'log').mockImplementation(() => {})
  try {
    await expect(beforeBuild(context)).resolves.toBe(false)
    expect(logged).toHaveBeenCalledWith(expect.stringMatching(/^Packaging the prepared Next payload: \d+ files for /u))
    await expect(beforeBuild({ ...context, electronVersion: '45.0.0' })).rejects.toThrow(/declares Electron 44\.0\.0, but 45\.0\.0 is being packaged/u)
    await expect(beforeBuild({ ...context, platform: { nodeName: 'aix' } })).rejects.toThrow(/targets \w+, not aix/u)
  } finally { logged.mockRestore() }
})
