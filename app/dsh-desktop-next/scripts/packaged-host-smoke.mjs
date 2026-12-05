/** Boot the real Host from one packaged Next archive and stop it; no window, no user data. */
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const BADGE_BUNDLE = '@deepseek-ai/dsh-experimental-badge-skill-bundle'
const requestedRoot = process.argv[2]
if (!requestedRoot) throw new Error('packaged-host-smoke: expected the packaged application root')
// The Host compares its entry URL with argv. Give both sides the same physical path.
const root = realpathSync.native(requestedRoot)
const underRosetta = process.argv[3] === '--rosetta'
const { NextDesktopRuntime } = await import(pathToFileURL(join(root, 'lib', 'desktop-runtime.js')).href)
const home = mkdtempSync(join(tmpdir(), 'dsh-next-packaged-smoke-'))
let failures = 0
// The payload of this CPU sits beside the archive, where the packaged shell selects it.
const runtime = new NextDesktopRuntime({ root, home, primaryRuntime: join(dirname(root), 'runtime', process.arch, 'primary-runtime'), executable: process.execPath, addresses: () => [],
  certificate: async () => { throw new Error('The packaged smoke must not request system key storage or expose a LAN listener') },
  onFailure: () => { failures += 1 }, onChange() {}, onRestart() {}, onTerminal() {}, onNotification() {},
})
try {
  runtime.initialize()
  runtime.writePreferences({ ...runtime.preferences, ...(underRosetta ? { hostStartupTimeout: 180 } : {}), port: 0 })
  runtime.profiles.ensure('desktop')
  // The Community Market bundle loads from the archive; remote control stays off because the
  // bridge shares its state directory with the user's other editions; the native computer-use
  // provider loads its library from the unpacked platform package when the Host activates it.
  runtime.profiles.finishOnboarding('desktop', { features: { market: true, remoteControl: false }, computerUse: true })
  if (!runtime.profiles.computerUseEnabled('desktop')) throw new Error('The smoke profile did not enable the native computer-use provider')
  // The badge skill bundle is off by default; enabled, the Host loads its provider from the unpacked copy through the resolver.
  // Official packages the installation offers among its optional bundles (Beta's OAR subagents) load from the archive.
  const installation = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const officialOptional = installation.dsh.optionalBundles.filter(name => name.startsWith('@deepseek-ai/'))
  const manifestPath = join(runtime.profiles.directory('desktop'), 'package.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  for (const name of [BADGE_BUNDLE, ...officialOptional]) if (!manifest.dsh.profile.bundles.includes(name)) manifest.dsh.profile.bundles.push(name)
  writeFileSync(manifestPath, `${JSON.stringify(manifest, undefined, 2)}\n`)
  await runtime.start()
  const state = runtime.state()
  if (state.phase !== 'ready' || failures !== 0) throw new Error(`Packaged Host did not reach ready: phase=${state.phase} failure=${state.failure}`)
  const auth = runtime.auth
  if (!auth) throw new Error('Packaged Host reported ready without native credentials')
  // Only the native capability passes the request gate; a bare loopback browser request is refused.
  const origin = new URL(auth.url).origin
  const response = await fetch(origin)
  if (response.status !== 403) throw new Error(`Packaged Host exposed the application to ordinary browsers: HTTP ${String(response.status)}`)
  await response.body?.cancel()
  // Every bundle the packaged installation exposes in Plugins must resolve cleanly; excluded
  // unused features (e.g. voice-input) must not linger in the packaged manifest as broken entries.
  const bundlesResponse = await fetch(`${origin}/api/pluginManager/listBundles`, {
    method: 'POST',
    headers: {
      cookie: auth.cookie,
      origin,
      'content-type': 'application/json',
      'x-dsh-desktop-renderer': auth.token,
    },
    body: JSON.stringify({ type: 'client-request', rpcId: crypto.randomUUID(), method: 'pluginManager/listBundles', payload: { args: {} } }),
  })
  if (!bundlesResponse.ok) {
    throw new Error(`Packaged Host pluginManager/listBundles HTTP ${String(bundlesResponse.status)}: ${await bundlesResponse.text()}`)
  }
  const bundlesReply = await bundlesResponse.json()
  if (!bundlesReply?.result?.ok || !Array.isArray(bundlesReply.result.value) || bundlesReply.result.value.length === 0) {
    throw new Error(`Packaged Host pluginManager/listBundles failed: ${JSON.stringify(bundlesReply)}`)
  }
  const brokenBundles = bundlesReply.result.value.filter(
    bundle => bundle.error !== undefined && bundle.error.code !== 'unsupported-platform',
  )
  if (brokenBundles.length > 0) {
    throw new Error(`Packaged Host listed broken bundles:\n${brokenBundles.map(bundle => JSON.stringify(bundle)).join('\n')}`)
  }
  const unshippedListed = bundlesReply.result.value.find(
    bundle => bundle.name === '@deepseek-ai/dsh-experimental-voice-input-bundle',
  )
  if (unshippedListed !== undefined) {
    throw new Error(`Packaged Host listed unshipped voice-input bundle: ${JSON.stringify(unshippedListed)}`)
  }
  // Diagnostics export runs a worker thread from the archive.
  const report = join(home, 'diagnostics.json')
  await runtime.diagnostics.exportTo(report, { ...state, platform: process.platform, version: 'smoke', updates: null, trayAvailable: false, notificationsAvailable: false, onboarding: false })
  if (!existsSync(report)) throw new Error('Packaged diagnostics export produced no file')
  // The loader reports optional plugins it could not activate on stderr, which the shell records.
  const inactive = runtime.diagnostics.snapshot().split('\n').filter(line => line.includes('did not activate'))
  if (inactive.length > 0) throw new Error(`Packaged Host left plugins inactive:\n${inactive.join('\n')}`)
  console.log(`Packaged Next Host booted from ${root}: profile ${state.selected}, loopback ${new URL(auth.url).origin}, diagnostics export ok`)
} finally {
  await runtime.close()
  rmSync(home, { recursive: true, force: true })
}
