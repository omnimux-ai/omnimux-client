import { access, readFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { OMNIMUX_PLUGINS_CATALOG, type ProductPluginTier } from './builtin-plugins-catalog.js'
import { dshHome } from './config-store.js'
import { packageRoot as defaultPackageRoot } from './expert/paths.js'
import { isProtectedBundle } from './plugin-market.js'
import type { PluginConfig } from './types.js'

export interface ActiveProfileContext {
  ctxProfileDir?: string
  rootBaseUrl?: string
  home?: string
  pkgRoot?: string
  env?: NodeJS.ProcessEnv
  releaseChannel?: string
}

export interface InstalledProductPlugin {
  id: string
  categoryId: string
  iconKey: string
  tier: ProductPluginTier
  titleZh: string
  titleEn: string
  descZh: string
  descEn: string
  isProtected: boolean
  installed: true
  version: string | null
}

export interface InstalledProductPluginsResult {
  releaseChannel: 'development' | 'production'
  profileName: string
  items: InstalledProductPlugin[]
}

const VALID_CHANNELS = new Set(['development', 'production'])

function isAsarPath(targetPath: string): boolean {
  return /(?:^|[\\/])[^\\/]+\.asar(?:[\\/]|$)/i.test(targetPath)
}

async function pathAccessible(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath)
    return true
  } catch {
    return false
  }
}

function profileDirFromRootBaseUrl(rootBaseUrl: string | undefined): string {
  if (!rootBaseUrl || typeof rootBaseUrl !== 'string') return ''
  const trimmed = rootBaseUrl.trim()
  if (!trimmed.startsWith('file:')) return ''
  try {
    const filePath = fileURLToPath(trimmed)
    if (!filePath || isAsarPath(filePath)) return ''
    return filePath.replace(/[\\/]package\.json$/i, '').replace(/[\\/]+$/, '')
  } catch {
    return ''
  }
}

async function hasProfileManifest(dirPath: string): Promise<boolean> {
  if (!dirPath) return false
  try {
    const raw = await readFile(join(dirPath, 'package.json'), 'utf8')
    const parsed = JSON.parse(raw) as { dsh?: { profile?: unknown } }
    return Boolean(isPlainObject(parsed) && isPlainObject(parsed.dsh) && isPlainObject(parsed.dsh.profile))
  } catch {
    return false
  }
}

export async function resolveActiveProfileDirAsync(options: ActiveProfileContext = {}): Promise<string> {
  if (typeof options.ctxProfileDir === 'string' && options.ctxProfileDir.trim() !== '') {
    return options.ctxProfileDir.trim()
  }

  const fromRoot = profileDirFromRootBaseUrl(options.rootBaseUrl)
  if (fromRoot && (await hasProfileManifest(fromRoot))) {
    return fromRoot
  }

  const env = options.env ?? process.env
  if (typeof env.DSH_PROFILE_DIR === 'string' && env.DSH_PROFILE_DIR.trim() !== '') {
    return env.DSH_PROFILE_DIR.trim()
  }

  const home = typeof options.home === 'string' && options.home.trim() !== '' ? options.home.trim() : dshHome()
  if (typeof env.OMNIMUX_PLUGIN_PROFILE === 'string' && env.OMNIMUX_PLUGIN_PROFILE.trim() !== '') {
    return join(home, 'profiles', env.OMNIMUX_PLUGIN_PROFILE.trim())
  }
  if (typeof env.DSH_DESKTOP_DEFAULT_PROFILE === 'string' && env.DSH_DESKTOP_DEFAULT_PROFILE.trim() !== '') {
    return join(home, 'profiles', env.DSH_DESKTOP_DEFAULT_PROFILE.trim())
  }

  const pkgRoot = options.pkgRoot ?? defaultPackageRoot()
  if (pkgRoot && !isAsarPath(pkgRoot) && basename(dirname(pkgRoot)) === 'node_modules') {
    return dirname(dirname(pkgRoot))
  }

  const legacyOmnimux = join(home, 'profiles', 'omnimux')
  if (await pathAccessible(join(legacyOmnimux, 'package.json'))) {
    return legacyOmnimux
  }
  return join(home, 'profiles', 'desktop')
}

function isWithinDir(parentDir: string, childPath: string): boolean {
  const rel = relative(resolve(parentDir), resolve(childPath))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

async function readMarkerChannelAsync(filePath: string): Promise<'development' | 'production' | undefined> {
  let raw: string
  try {
    raw = await readFile(filePath, 'utf8')
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') return undefined
    return 'production'
  }
  try {
    const parsed = JSON.parse(raw) as { channel?: unknown }
    if (typeof parsed?.channel === 'string' && VALID_CHANNELS.has(parsed.channel)) {
      return parsed.channel as 'development' | 'production'
    }
    return 'production'
  } catch (error: unknown) {
    console.warn(`[omnimux-market] invalid release-channel marker at ${filePath}: ${error instanceof Error ? error.message : String(error)}`)
    return 'production'
  }
}

export async function resolveRuntimeReleaseChannelAsync(
  options: ActiveProfileContext & { profileDir?: string } = {},
): Promise<'development' | 'production'> {
  if (options.releaseChannel !== undefined && options.releaseChannel !== 'development') {
    return 'production'
  }
  const env = options.env ?? process.env
  if (env.OMNIMUX_RELEASE_CHANNEL !== undefined && env.OMNIMUX_RELEASE_CHANNEL !== 'development') {
    return 'production'
  }

  const home = typeof options.home === 'string' && options.home.trim() !== '' ? options.home.trim() : dshHome()
  const pkgRoot = options.pkgRoot ?? defaultPackageRoot()
  const candidates: string[] = []
  if (pkgRoot && !isAsarPath(pkgRoot) && (!options.profileDir || isWithinDir(options.profileDir, pkgRoot))) {
    const parent = dirname(pkgRoot)
    candidates.push(join(parent, 'omnimux', 'src', 'release-channel.json'))
    candidates.push(join(parent, '..', '.materialize-snapshots', 'plugins', 'omnimux', 'src', 'release-channel.json'))
  }
  if (options.profileDir && !isAsarPath(options.profileDir)) {
    candidates.push(join(options.profileDir, '.materialize-snapshots', 'plugins', 'omnimux', 'src', 'release-channel.json'))
    candidates.push(join(options.profileDir, 'node_modules', 'omnimux', 'src', 'release-channel.json'))
  }
  if (!options.profileDir || resolve(options.profileDir) === resolve(home, 'profiles', 'omnimux')) {
    candidates.push(join(home, 'profiles', 'omnimux', '.materialize-snapshots', 'plugins', 'omnimux', 'src', 'release-channel.json'))
    candidates.push(join(home, 'profiles', 'omnimux', 'node_modules', 'omnimux', 'src', 'release-channel.json'))
  }

  let sawDev = false
  for (const filePath of [...new Set(candidates)]) {
    const channel = await readMarkerChannelAsync(filePath)
    if (channel === 'production') return 'production'
    if (channel === 'development') sawDev = true
  }

  if (sawDev || (!options.profileDir && (options.releaseChannel === 'development' || env.OMNIMUX_RELEASE_CHANNEL === 'development'))) {
    return 'development'
  }
  return 'production'
}

async function readInstalledPackageVersionAsync(profileDir: string, id: string): Promise<string | null> {
  const candidates = [
    join(profileDir, 'node_modules', id, 'package.json'),
    join(profileDir, '.materialize-snapshots', 'plugins', id, 'package.json'),
  ]
  for (const manifestPath of candidates) {
    try {
      const parsed = JSON.parse(await readFile(manifestPath, 'utf8')) as { version?: unknown }
      if (typeof parsed?.version === 'string' && parsed.version.trim() !== '') {
        return parsed.version.trim()
      }
    } catch (error: unknown) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code
      if (code !== 'ENOENT') {
        console.warn(`[omnimux-market] failed to read plugin version at ${manifestPath}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }
  return null
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function collectInstalledIds(manifest: unknown): Set<string> {
  if (!isPlainObject(manifest)) {
    throw new Error('Invalid profile package manifest')
  }
  const hasDsh = Object.hasOwn(manifest, 'dsh') && manifest.dsh !== undefined
  if (hasDsh && !isPlainObject(manifest.dsh)) {
    throw new Error('Invalid profile manifest: dsh must be an object')
  }
  const dshObj = hasDsh ? (manifest.dsh as Record<string, unknown>) : undefined
  const hasProfile = Boolean(dshObj && Object.hasOwn(dshObj, 'profile') && dshObj.profile !== undefined)
  if (hasProfile && !isPlainObject(dshObj!.profile)) {
    throw new Error('Invalid profile manifest: dsh.profile must be an object')
  }
  const profileObj = hasProfile ? (dshObj!.profile as Record<string, unknown>) : undefined
  const hasBundles = Boolean(profileObj && Object.hasOwn(profileObj, 'bundles') && profileObj.bundles !== undefined)
  if (hasBundles && !Array.isArray(profileObj!.bundles)) {
    throw new Error('Invalid profile manifest: dsh.profile.bundles must be an array')
  }

  const hasDeps = Object.hasOwn(manifest, 'dependencies') && manifest.dependencies !== undefined
  if (hasDeps && !isPlainObject(manifest.dependencies)) {
    throw new Error('Invalid profile manifest: dependencies must be an object')
  }

  if (!hasBundles && !hasDeps) {
    throw new Error('Invalid profile manifest: missing dsh.profile.bundles and dependencies')
  }

  const installedIds = new Set<string>()
  if (hasBundles) {
    for (const bundleId of profileObj!.bundles as unknown[]) {
      if (typeof bundleId !== 'string' || bundleId.trim() === '') {
        throw new Error('Invalid profile manifest: dsh.profile.bundles entries must be non-empty strings')
      }
      installedIds.add(bundleId.trim())
    }
  }
  if (hasDeps) {
    for (const [depName, spec] of Object.entries(manifest.dependencies as Record<string, unknown>)) {
      if (depName.trim() === '' || typeof spec !== 'string' || spec.trim() === '') {
        throw new Error('Invalid profile manifest: dependencies entries must be non-empty string specs')
      }
      installedIds.add(depName)
    }
  }
  return installedIds
}

export async function listInstalledProductPlugins(
  cfg: Pick<PluginConfig, 'protectedBundlesExtra'>,
  options: ActiveProfileContext = {},
): Promise<InstalledProductPluginsResult> {
  const profileDir = await resolveActiveProfileDirAsync(options)
  const manifestPath = join(profileDir, 'package.json')
  const rawManifest = await readFile(manifestPath, 'utf8')
  const parsedManifest = JSON.parse(rawManifest) as unknown
  const installedIds = collectInstalledIds(parsedManifest)
  const releaseChannel = await resolveRuntimeReleaseChannelAsync({ ...options, profileDir })

  const visibleEntries = OMNIMUX_PLUGINS_CATALOG.filter((entry) => {
    if (!installedIds.has(entry.id)) return false
    if (releaseChannel === 'production' && entry.tier === 'alpha') return false
    return true
  })

  const versions = await Promise.all(
    visibleEntries.map((entry) => readInstalledPackageVersionAsync(profileDir, entry.id)),
  )

  const items: InstalledProductPlugin[] = visibleEntries.map((entry, idx) => ({
    id: entry.id,
    categoryId: entry.categoryId,
    iconKey: entry.iconKey,
    tier: entry.tier,
    titleZh: entry.titleZh,
    titleEn: entry.titleEn,
    descZh: entry.descZh,
    descEn: entry.descEn,
    isProtected: Boolean(entry.isProtected || isProtectedBundle(entry.id, cfg.protectedBundlesExtra)),
    installed: true,
    version: versions[idx] ?? null,
  }))

  return {
    releaseChannel,
    profileName: basename(profileDir) || 'desktop',
    items,
  }
}
