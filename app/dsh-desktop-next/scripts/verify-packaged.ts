/** Cross-check the assembled `app.asar` payload against the prepared tree before signing, without a GUI. */
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { assertWindowsArchitecture, verifyWindowsNativeTree, windowsArchitecture } from './windows-architecture.ts'
import { archivedPayload, auditNextPayload, payloadDir, preparedPackagingTarget, verifyArchiveAgainstPrepared, verifyNextPayload, verifyUpdaterManifestShim } from './packaged-payload.ts'
import { expectedNextVersion, verifyPackagedNextRuntime } from './prepare-runtime.ts'
import { DESKTOP_RUNTIME_FILE } from '../src/runtime-tree.ts'
import { packagingStepSync } from './packaging-step.ts'
import { verifyWindowsCodeUnpacked } from './windows-asar-unpack.ts'
import { pluginReleaseChannel, writeAppBuildInfo } from './build-info.mjs'
import { cuaWindowsHelperRoot, verifyCuaWindowsHelper } from './upstream-family.ts'

/** Resources directories already cross-checked by afterPack in the current packaging process. */
export const verifiedPackagedResources = new Set<string>()

interface PackContext {
  appOutDir: string
  /** electron-builder's `Arch`. */
  arch: number
  electronPlatformName: string
  packager: { projectDir: string; appInfo: { version: string; productFilename?: string } }
}

/** Names of electron-builder's `Arch` values that macOS packages use. */
const BUILDER_ARCHS: Readonly<Record<number, string>> = { 1: 'x64', 3: 'arm64', 4: 'universal' }

/**
 * Electron Builder's afterPack hook. The archive and its unpacked files are one copy of the
 * installation; the prepared tree with its sealed descriptor is another. The archive must be
 * complete and resolvable, carry nothing the Desktop file policy omits, keep native and
 * shell-executed files unpacked, embed the prepared descriptor byte for byte, and match its
 * inventory exactly; the interpreter payloads copied as extra resources must be those of the
 * payload's CPUs and no other, declaring this platform, their CPU and the product version; a
 * payload prepared for one macOS CPU must be packaged as the application for that CPU; macOS must
 * carry the manifest copy that the updaters of earlier releases read beside the archive, and
 * nothing else there. Universal macOS builds run this once per CPU and once more on the merged
 * application; all three archives come from the same prepared tree, and the merge may only have
 * re-serialized nested `Info.plist` files.
 * @param context - Electron Builder's afterPack context.
 */
export default async function afterPack(context: PackContext): Promise<void> {
  const resources = context.electronPlatformName === 'darwin' ? join(context.appOutDir, 'OmniMux.app/Contents/Resources') : join(context.appOutDir, 'resources')
  if (!existsSync(join(resources, 'app.asar'))) throw new Error('Next must package its application into app.asar like upstream Desktop')
  if (context.electronPlatformName === 'darwin' && /-(?:x64|arm64)-temp$/u.test(context.appOutDir)) {
    // electron-builder's universal packager immediately merges the two temporary per-CPU bundles
    // into mac-universal, deletes both staging directories, and invokes afterPack on the merged app.
    return
  }
  const platform = context.electronPlatformName as NodeJS.Platform
  const target = preparedPackagingTarget(context.packager.projectDir, platform)
  if (target.platform !== platform) throw new Error(`Next payload was prepared for ${target.platform}, not for the ${platform} package being built`)
  if (platform === 'darwin' && target.archs.length === 1 && BUILDER_ARCHS[context.arch] !== target.archs[0]) {
    throw new Error(`Next payload was prepared for ${target.archs[0]!}, but electron-builder packaged ${BUILDER_ARCHS[context.arch] ?? `architecture ${String(context.arch)}`}`)
  }
  if (platform === 'darwin') {
    const appPath = join(context.appOutDir, `${context.packager.appInfo.productFilename ?? 'OmniMux'}.app`)
    const info = writeAppBuildInfo(appPath, process.env.DSH_BUILD_CHANNEL ?? 'package-dir', {
      packageDir: 'dsh-desktop-next',
    })
    if (process.env.DSH_RELEASE_BUILD === '1' && info.repo.dirty) {
      throw new Error('release build must come from a clean git worktree')
    }
  }
  if (platform === 'win32') {
    const arch = windowsArchitecture()
    assertWindowsArchitecture(join(context.appOutDir, 'OmniMux.exe'), arch)
    const unpacked = join(resources, 'app.asar.unpacked')
    // The official Computer Use helper runs as a .NET process of its own and is checked on its own terms.
    const helperRoot = cuaWindowsHelperRoot(unpacked)
    const nativeFiles = verifyWindowsNativeTree(unpacked, arch, path => path === helperRoot)
    console.log(`Verified ${nativeFiles} native Windows ${arch} addons and DLLs`)
    const helperFiles = packagingStepSync('archive:verify-cua-helper', () => verifyCuaWindowsHelper(unpacked, arch, context.packager.projectDir))
    if (helperFiles !== undefined) console.log(`Verified and started the official Computer Use helper: ${String(helperFiles)} Windows ${arch} or architecture-neutral executables and libraries`)
  }
  const source = packagingStepSync('archive:open', () => archivedPayload(resources))
  try {
    const expectedChannel = pluginReleaseChannel(process.env.DSH_BUILD_CHANNEL)
    const marker = source.entry('node_modules/omnimux/src/release-channel.json')
    if (marker === undefined || JSON.parse(marker.read().toString('utf8'))?.channel !== expectedChannel) {
      throw new Error(`Next payload: packaged OmniMux release channel must be ${expectedChannel}`)
    }
    packagingStepSync('archive:verify-updater-shim', () => verifyUpdaterManifestShim(resources, source, platform, context.packager.appInfo.version))
    packagingStepSync('archive:verify-dependencies', () => verifyNextPayload(source))
    const problems = packagingStepSync('archive:audit', () => auditNextPayload(source, target))
    if (problems.length > 0) throw new Error(`Next payload audit failed:\n${problems.join('\n')}`)
    const dir = payloadDir(platform)
    const prepared = join(context.packager.projectDir, ...dir.split('/'), DESKTOP_RUNTIME_FILE)
    const { descriptor, rewrittenPlists } = packagingStepSync('archive:verify-bytes', () => verifyArchiveAgainstPrepared(source, prepared, context.packager.appInfo.version, target))
    if (platform === 'win32') packagingStepSync('archive:verify-pe-unpack', () => verifyWindowsCodeUnpacked(source, join(context.packager.projectDir, ...dir.split('/'))))
    const unpacked = source.list().filter(entry => entry.unpacked).length
    const { release } = descriptor
    console.log(`Verified the archive against the prepared Next payload: ${String(descriptor.files.length)} files (${String(unpacked)} unpacked) for ${descriptor.platform} ${descriptor.archs.join('/')}; `
      + `OmniMux ${release.version}, dsh ${release.dshVersion}, Electron ${release.electronVersion}, pnpm ${release.pnpmVersion}`
      + (rewrittenPlists.length === 0 ? '' : `; the universal merge rewrote ${rewrittenPlists.join(', ')}`))
  } finally { source.close() }
  const runtimes = packagingStepSync('runtime:verify-packaged', () => verifyPackagedNextRuntime(join(resources, 'runtime'), platform, expectedNextVersion(context.packager.projectDir), target.archs))
  for (const runtime of runtimes) console.log(`Verified the ${runtime.arch} primary runtime: Python ${runtime.manifest.python}, Node ${runtime.manifest.node}, pnpm ${runtime.manifest.pnpm}`)
  // Thin any universal (fat) Mach-O binaries to the target architecture.
  // Upstream deps (@trycua, lxml, etc.) ship universal binaries that trigger
  // Gatekeeper's Rosetta warning on Apple Silicon when only arm64 is needed.
  if (platform === 'darwin' && target.archs.length === 1) {
    const targetArch = target.archs[0] === 'arm64' ? 'arm64' : 'x86_64'
    const thinned = packagingStepSync('thin:universal-binaries', () => thinUniversalBinaries(resources, targetArch))
    if (thinned.length > 0) console.log(`Thinned ${thinned.length} universal binary(ies) to ${targetArch}: ${thinned.join(', ')}`)
  }
  verifiedPackagedResources.add(resolve(resources))
  await Promise.resolve()
}

/**
 * Scan `app.asar.unpacked` and `runtime/` for universal Mach-O binaries and
 * `lipo -thin` them to the target architecture.  A universal binary contains
 * both x86_64 and arm64 slices; on a single-arch package it triggers a
 * Gatekeeper "install Rosetta" prompt.  Returns the relative paths thinned.
 * @param resources - `Contents/Resources` inside the staged .app bundle.
 * @param targetArch - `arm64` or `x86_64` matching `context.appOutDir`.
 */
function thinUniversalBinaries(resources: string, targetArch: 'arm64' | 'x86_64'): string[] {
  const thinned: string[] = []
  const dirs = [join(resources, 'app.asar.unpacked'), join(resources, 'runtime')]
  for (const dir of dirs) {
    if (!existsSync(dir)) continue
    for (const entry of walkExecutables(dir)) {
      const file = join(dir, entry)
      if (!isUniversalMachO(file)) continue
      execFileSync('lipo', [file, '-thin', targetArch, '-output', file])
      thinned.push(entry)
    }
  }
  return thinned
}

/** Recursively collect executable files under a directory, relative to it. */
function walkExecutables(dir: string): string[] {
  const entries: string[] = []
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    const stat = statSync(full)
    if (stat.isDirectory()) entries.push(...walkExecutables(full).map(e => `${name}/${e}`))
    else if ((stat.mode & 0o111) !== 0) entries.push(name)
  }
  return entries
}

/** Check whether a file is a universal Mach-O binary (contains both x86_64 and arm64). */
function isUniversalMachO(file: string): boolean {
  // `lipo -info` echoes the full path, so a `dist/mac-arm64` parent makes
  // substring matching report thin binaries as universal. `file -b` names the
  // container itself, which is what the release SOP filters on before `-thin`.
  try {
    const out = execFileSync('file', ['-b', file], { encoding: 'utf8' })
    return out.includes('Mach-O universal binary') || out.includes('universal binary')
  } catch { return false }
}
