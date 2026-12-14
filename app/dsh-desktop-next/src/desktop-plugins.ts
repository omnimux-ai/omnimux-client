/** Desktop-owned inventory and persistent disable state for direct profile bundles. */

import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
} from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { resolveProfileDir } from '@deepseek-ai/dsh-app-boot'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { PROFILE_TEMPLATES } from './upstream-family.ts'
import { assertDesktopProfileName } from './profile-manager.ts'
import {
  DESKTOP_PACKAGE_NAME,
  DESKTOP_PACKAGE_NAMES,
} from './product-identity.ts'

const BIN_NAME = DESKTOP_PACKAGE_NAME
const STATE_VERSION = 1
const STATE_FILE_MODE = 0o600
const MAX_STATE_BYTES = 64 * 1024
const MAX_PROFILE_MANIFEST_BYTES = 1024 * 1024
const MAX_PROFILES = 64
const MAX_DISABLED_BUNDLES = 512
const MAX_DIRECT_BUNDLES = 1024
const PACKAGE_NAME_PATTERN = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/u

/**
 * Manifest key recording which direct dependencies Desktop removed from
 * `dsh.profile.bundles`. It is a UI ledger, never a policy: profile composition
 * derives what loads from `dsh.profile.bundles` alone and must never read this.
 */
const DESELECTED_BUNDLES_KEY = 'desktopDeselectedBundles'
const IMMUTABLE_BUNDLES = new Set([
  ...(PROFILE_TEMPLATES.web?.bundles ?? []),
  '@deepseek-ai/dsh-desktop-app',
  ...DESKTOP_PACKAGE_NAMES,
  'dsh-community-market',
  'dshmarket',
  '@agents-anywhere/dsh-bridge-next',
])

interface ProfileBundleState {
  readonly profileName: string
  readonly disabledBundles: readonly string[]
}

interface DesktopPluginStateV1 {
  readonly version: 1
  readonly profiles: readonly ProfileBundleState[]
}

/** Path-only inputs shared by the recovery controller and bundle inventory helpers. */
export interface DesktopPluginStateBootstrap {
  /** Active profile name for this generation. */
  readonly profileName: string
  /** Harness home containing the active profile. */
  readonly homeDir: string
  /** Desktop-private state file outside the user's profile manifests. */
  readonly statePath: string
}

/** One strictly parsed direct bundle without any resolved patch or filesystem path. */
export interface DesktopProfileManifestBundle {
  readonly packageName: string
  readonly status: 'active' | 'disabled'
  readonly mutable: boolean
  /** Whether the package is a direct Profile dependency removable by `dsh plugin remove`. */
  readonly uninstallable: boolean
}

/** One direct bundle as the pre-Host recovery assistant sees it. */
export interface DesktopRecoveryBundle extends DesktopProfileManifestBundle {
  /**
   * Whether Desktop removed this name from `dsh.profile.bundles`, which is the
   * only disabled state recovery can undo. A bundle marked disabled by the
   * community market's provider-gated state file is not deselected.
   */
  readonly deselected: boolean
}

function emptyState(): DesktopPluginStateV1 {
  return { version: STATE_VERSION, profiles: [] }
}

function safePackageName(value: unknown): value is string {
  return typeof value === 'string'
    && value.length <= 214
    && PACKAGE_NAME_PATTERN.test(value)
}

function assertStateBootstrap(bootstrap: DesktopPluginStateBootstrap): void {
  assertDesktopProfileName(bootstrap.profileName)
  for (const [label, value] of [
    ['Harness home', bootstrap.homeDir],
    ['state path', bootstrap.statePath],
  ] as const) {
    if (!isAbsolute(value) || value.includes('\0')) {
      throw new Error(`${BIN_NAME}: desktop plugins ${label} must be an absolute path without NUL`)
    }
  }
}

function readProfileManifestBytes(path: string): Buffer {
  const directory = dirname(path)
  const directoryInfo = lstatSync(directory)
  if (!directoryInfo.isDirectory() || directoryInfo.isSymbolicLink()) {
    throw new Error(`${BIN_NAME}: active profile directory must be a real directory`)
  }
  const pathInfo = lstatSync(path)
  if (!pathInfo.isFile() || pathInfo.isSymbolicLink()) {
    throw new Error(`${BIN_NAME}: active profile manifest must be a regular file`)
  }
  if (pathInfo.size > MAX_PROFILE_MANIFEST_BYTES) {
    throw new Error(`${BIN_NAME}: active profile manifest is too large`)
  }
  const descriptor = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const openedInfo = fstatSync(descriptor)
    if (!openedInfo.isFile() || openedInfo.size > MAX_PROFILE_MANIFEST_BYTES) {
      throw new Error(openedInfo.size > MAX_PROFILE_MANIFEST_BYTES
        ? `${BIN_NAME}: active profile manifest is too large`
        : `${BIN_NAME}: active profile manifest must be a regular file`)
    }
    const bytes = readFileSync(descriptor)
    if (bytes.byteLength > MAX_PROFILE_MANIFEST_BYTES) {
      throw new Error(`${BIN_NAME}: active profile manifest is too large`)
    }
    return bytes
  } finally {
    closeSync(descriptor)
  }
}

interface DesktopProfileManifestInventory {
  readonly bundleNames: readonly string[]
  readonly dependencyNames: ReadonlySet<string>
  /** Raw {@link DESELECTED_BUNDLES_KEY} entries, before reconciliation. */
  readonly deselectedNames: readonly string[]
}

function readDeselectedBundles(dsh: Record<string, unknown>): readonly string[] {
  const deselected = dsh[DESELECTED_BUNDLES_KEY]
  if (deselected === undefined) return []
  if (!Array.isArray(deselected)
    || deselected.length > MAX_DISABLED_BUNDLES
    || deselected.some(name => !safePackageName(name))) {
    throw new Error(`${BIN_NAME}: active profile manifest dsh.${DESELECTED_BUNDLES_KEY} is invalid`)
  }
  return deselected as string[]
}

function readDesktopProfileManifestInventory(
  bootstrap: DesktopPluginStateBootstrap,
): DesktopProfileManifestInventory {
  assertStateBootstrap(bootstrap)
  const profileDir = resolveProfileDir(bootstrap.profileName, bootstrap.homeDir)
  const bytes = readProfileManifestBytes(join(profileDir, 'package.json'))
  let parsed: unknown
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown
  } catch (cause) {
    throw new Error(
      `${BIN_NAME}: invalid active profile manifest: ${cause instanceof Error ? cause.message : String(cause)}`,
    )
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${BIN_NAME}: active profile manifest must hold a JSON object`)
  }
  const root = parsed as Record<string, unknown>
  const rawDependencies = root.dependencies
  if (rawDependencies !== undefined && (
    rawDependencies === null
    || typeof rawDependencies !== 'object'
    || Array.isArray(rawDependencies)
  )) {
    throw new Error(`${BIN_NAME}: active profile manifest dependencies must be an object`)
  }
  const dependencies = rawDependencies as Record<string, unknown> | undefined
  const dependencyNames = Object.keys(dependencies ?? {})
  if (dependencyNames.length > MAX_DIRECT_BUNDLES || dependencyNames.some(name => !safePackageName(name))) {
    throw new Error(`${BIN_NAME}: active profile manifest dependencies are invalid`)
  }
  const empty = { bundleNames: [], dependencyNames: new Set(dependencyNames), deselectedNames: [] } as const
  const dsh = root.dsh
  if (dsh === undefined) return empty
  if (dsh === null || typeof dsh !== 'object' || Array.isArray(dsh)) {
    throw new Error(`${BIN_NAME}: active profile manifest dsh field must be an object`)
  }
  const deselectedNames = readDeselectedBundles(dsh as Record<string, unknown>)
  const profile = (dsh as Record<string, unknown>).profile
  if (profile === undefined) return { ...empty, deselectedNames }
  if (profile === null || typeof profile !== 'object' || Array.isArray(profile)) {
    throw new Error(`${BIN_NAME}: active profile manifest dsh.profile field must be an object`)
  }
  const bundles = (profile as Record<string, unknown>).bundles
  if (bundles === undefined) return { ...empty, deselectedNames }
  if (!Array.isArray(bundles)
    || bundles.length > MAX_DIRECT_BUNDLES
    || bundles.some(bundle => !safePackageName(bundle))) {
    throw new Error(`${BIN_NAME}: active profile manifest dsh.profile.bundles is invalid`)
  }
  return {
    bundleNames: bundles as string[],
    dependencyNames: new Set(dependencyNames),
    deselectedNames,
  }
}

/**
 * Names Desktop itself deselected that are still worth showing as disabled.
 *
 * The ledger is advisory and self-healing: a name selected again by any writer
 * is active, a name no longer declared as a direct dependency is forgotten, and
 * a name that became a product bundle is forgotten. Nothing outside the recovery
 * UI may consult it — profile composition reads `dsh.profile.bundles` alone.
 */
function reconcileDeselectedBundles(
  inventory: DesktopProfileManifestInventory,
  bundleNames: readonly string[] = inventory.bundleNames,
): readonly string[] {
  const selected = new Set(bundleNames)
  return [...new Set(inventory.deselectedNames)]
    .filter(name => !selected.has(name)
      && inventory.dependencyNames.has(name)
      && desktopPluginBundleMutable(name))
    .sort(stableCompare)
}

function stableCompare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function parseState(value: unknown): DesktopPluginStateV1 {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('state root must be an object')
  }
  const root = value as Record<string, unknown>
  if (root.version !== STATE_VERSION || !Array.isArray(root.profiles)) {
    throw new Error('state version or profiles list is invalid')
  }
  if (root.profiles.length > MAX_PROFILES) throw new Error('state contains too many profiles')
  const profileNames = new Set<string>()
  const profiles: ProfileBundleState[] = []
  for (const rawProfile of root.profiles) {
    if (rawProfile === null || typeof rawProfile !== 'object' || Array.isArray(rawProfile)) {
      throw new Error('profile state must be an object')
    }
    const profile = rawProfile as Record<string, unknown>
    const profileName = profile.profileName
    if (typeof profileName !== 'string') throw new Error('profile state name is invalid')
    assertDesktopProfileName(profileName)
    if (profileNames.has(profileName)) throw new Error(`duplicate profile state ${JSON.stringify(profileName)}`)
    profileNames.add(profileName)
    const disabled = profile.disabledBundles
    if (!Array.isArray(disabled) || disabled.length > MAX_DISABLED_BUNDLES
      || disabled.some(name => !safePackageName(name))) {
      throw new Error(`disabledBundles for profile ${JSON.stringify(profileName)} is invalid`)
    }
    profiles.push({
      profileName,
      disabledBundles: [...new Set(disabled as string[])]
        .sort(stableCompare),
    })
  }
  profiles.sort((left, right) => stableCompare(left.profileName, right.profileName))
  return { version: STATE_VERSION, profiles }
}

function readState(statePath: string): DesktopPluginStateV1 {
  const directory = dirname(statePath)
  try {
    const directoryStat = lstatSync(directory)
    if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink()) {
      throw new Error(`${BIN_NAME}: plugin-management state directory is not private`)
    }
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return emptyState()
    throw cause
  }
  let stat
  try {
    stat = lstatSync(statePath)
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return emptyState()
    throw cause
  }
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new Error(`${BIN_NAME}: plugin-management state must be a regular file`)
  }
  if (stat.size > MAX_STATE_BYTES) {
    throw new Error(`${BIN_NAME}: plugin-management state is too large`)
  }
  let parsed: unknown
  try {
    const content = readFileSync(statePath, 'utf8')
    if (Buffer.byteLength(content, 'utf8') > MAX_STATE_BYTES) {
      throw new Error('plugin-management state is too large')
    }
    parsed = JSON.parse(content) as unknown
    return parseState(parsed)
  } catch (cause) {
    throw new Error(
      `${BIN_NAME}: invalid plugin-management state at ${statePath}: ${cause instanceof Error ? cause.message : String(cause)}`,
    )
  }
}

/** Read disabled package names without changing Desktop-owned state. */
function readDesktopDisabledBundles(
  statePath: string,
  profileName: string,
): ReadonlySet<string> {
  assertDesktopProfileName(profileName)
  const profile = readState(statePath).profiles.find(candidate => candidate.profileName === profileName)
  return new Set(profile?.disabledBundles ?? [])
}

/**
 * Recovery-only inventory: every selected direct bundle plus the direct
 * dependencies Desktop itself deselected. It resolves, reads and parses no
 * bundle package, so it remains answerable when a bundle is exactly what
 * prevents startup. The deselected rows come from the manifest ledger rather
 * than from `dependencies ∖ bundles`, so an ordinary direct dependency that
 * was never a bundle can never be mistaken for a disabled plugin.
 */
export function readDesktopRecoveryBundleInventory(
  bootstrap: DesktopPluginStateBootstrap,
): readonly DesktopRecoveryBundle[] {
  const manifest = readDesktopProfileManifestInventory(bootstrap)
  const disabled = new Set(readDesktopDisabledBundles(bootstrap.statePath, bootstrap.profileName))
  const seen = new Set<string>()
  const bundles: DesktopRecoveryBundle[] = []
  for (const packageName of manifest.bundleNames) {
    if (seen.has(packageName)) continue
    seen.add(packageName)
    const mutable = desktopPluginBundleMutable(packageName)
    bundles.push({
      packageName,
      status: mutable && disabled.has(packageName) ? 'disabled' : 'active',
      mutable,
      uninstallable: mutable && manifest.dependencyNames.has(packageName),
      deselected: false,
    })
  }
  for (const packageName of reconcileDeselectedBundles(manifest)) {
    if (seen.has(packageName)) continue
    seen.add(packageName)
    bundles.push({
      packageName,
      status: 'disabled',
      mutable: true,
      uninstallable: true,
      deselected: true,
    })
  }
  return bundles
}

/** Reason one Profile bundle selection change was refused. */
export type DesktopProfileSelectionErrorCode =
  | 'invalid-target'
  | 'immutable-target'
  | 'manifest-unavailable'

/** Error whose code the recovery controller maps onto its own codes. */
export class DesktopProfileSelectionError extends Error {
  constructor(readonly code: DesktopProfileSelectionErrorCode, message: string) {
    super(message)
    this.name = 'DesktopProfileSelectionError'
  }
}

/** Result of one persisted selection change. */
export interface DesktopProfileSelectionResult {
  readonly packageName: string
  readonly status: 'active' | 'disabled'
}

function selectionInventory(
  bootstrap: DesktopPluginStateBootstrap,
): DesktopProfileManifestInventory {
  try {
    return readDesktopProfileManifestInventory(bootstrap)
  } catch (cause) {
    throw new DesktopProfileSelectionError(
      'manifest-unavailable',
      `${BIN_NAME}: cannot read the active profile manifest: ${cause instanceof Error ? cause.message : String(cause)}`,
    )
  }
}

/**
 * Select or deselect one mutable direct dependency in `dsh.profile.bundles`.
 *
 * Deselection is the upstream disable semantic: the name leaves the selected
 * array while its `dependencies` entry, its installed files and its
 * configuration all stay untouched, so nothing is deleted and the change is
 * reversible. Every unrelated manifest field is preserved by structural share
 * rather than rebuilt from a schema.
 *
 * `authorize` runs while the manifest lock is held, immediately before the
 * manifest is re-read and re-validated; its error is rethrown verbatim and
 * nothing is written.
 */
export async function setDesktopProfileBundleSelected(
  bootstrap: DesktopPluginStateBootstrap,
  packageName: string,
  selected: boolean,
  authorize: () => void | Promise<void> = () => {},
): Promise<DesktopProfileSelectionResult> {
  assertStateBootstrap(bootstrap)
  if (!safePackageName(packageName)) {
    throw new DesktopProfileSelectionError('invalid-target', `${BIN_NAME}: bundle package name is invalid`)
  }
  if (!desktopPluginBundleMutable(packageName)) {
    throw new DesktopProfileSelectionError(
      'immutable-target',
      `${BIN_NAME}: bundle ${JSON.stringify(packageName)} belongs to DSH Desktop and cannot be changed`,
    )
  }
  const manifestPath = join(resolveProfileDir(bootstrap.profileName, bootstrap.homeDir), 'package.json')
  await withFileLock(manifestPath, async () => {
    await authorize()
    const inventory = selectionInventory(bootstrap)
    if (!inventory.dependencyNames.has(packageName)) {
      throw new DesktopProfileSelectionError(
        'invalid-target',
        `${BIN_NAME}: bundle ${JSON.stringify(packageName)} is not a direct profile dependency`,
      )
    }
    if (inventory.bundleNames.includes(packageName) === selected) {
      throw new DesktopProfileSelectionError(
        'invalid-target',
        `${BIN_NAME}: bundle ${JSON.stringify(packageName)} is already ${selected ? 'active' : 'disabled'}`,
      )
    }
    const bundleNames = selected
      ? [...inventory.bundleNames, packageName]
      : inventory.bundleNames.filter(name => name !== packageName)
    const reconciled = reconcileDeselectedBundles(inventory, bundleNames)
    const ledger = selected
      ? reconciled.filter(name => name !== packageName)
      : [...new Set([...reconciled, packageName])].sort(stableCompare)
    // Structural share, never a schema rebuild: `name`, `version`, `pnpm`,
    // `packageManager` and any sibling `dsh.*` key keep their value and position.
    let root: Record<string, unknown>
    try {
      root = JSON.parse(new TextDecoder('utf-8', { fatal: true })
        .decode(readProfileManifestBytes(manifestPath))) as Record<string, unknown>
    } catch (cause) {
      throw new DesktopProfileSelectionError(
        'manifest-unavailable',
        `${BIN_NAME}: cannot read the active profile manifest: ${cause instanceof Error ? cause.message : String(cause)}`,
      )
    }
    const dsh = { ...(root.dsh as Record<string, unknown> | undefined) }
    dsh.profile = { ...(dsh.profile as Record<string, unknown> | undefined), bundles: bundleNames }
    if (ledger.length === 0) delete dsh[DESELECTED_BUNDLES_KEY]
    else dsh[DESELECTED_BUNDLES_KEY] = ledger
    const rendered = `${JSON.stringify({ ...root, dsh }, undefined, 2)}\n`
    if (Buffer.byteLength(rendered, 'utf8') > MAX_PROFILE_MANIFEST_BYTES) {
      throw new DesktopProfileSelectionError(
        'manifest-unavailable',
        `${BIN_NAME}: active profile manifest is too large`,
      )
    }
    await writeFileAtomic(manifestPath, rendered, { mode: STATE_FILE_MODE })
  })
  return { packageName, status: selected ? 'active' : 'disabled' }
}

/** Only explicit product bundles are immutable; every other resolved direct layer is user-disableable. */
function desktopPluginBundleMutable(packageName: string): boolean {
  return safePackageName(packageName) && !IMMUTABLE_BUNDLES.has(packageName)
}
