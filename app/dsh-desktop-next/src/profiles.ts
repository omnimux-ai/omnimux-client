/** Next-owned profile state. Recovery works without importing any user plugin. */
import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, statSync, symlinkSync, unlinkSync } from 'node:fs'
import { createRequire, registerHooks, type ModuleHooks } from 'node:module'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import {
  assertBundlePlatform,
  bundlePatchPaths,
  composeEntries,
  evaluatePluginCompatibility,
  getDshRuntimeVersion,
  initProfile,
  loadOverlayPatches,
  loadProfileDirectory,
  pluginCompatibilityWarning,
  readProfileManifest,
  readProfilePatches,
  readProfileVersionExemptions,
  sanitizeProfile,
  type Profile,
  type ProfileContext,
  type ProfilePnpmInvocation,
} from '@deepseek-ai/dsh-app-boot'
import { withFileLock } from '@deepseek-ai/dsh-atomic-write'
import type { ResolvedProfileRuntime } from '@deepseek-ai/dsh/profile-boot'
import { atomicJson, atomicText, readPrivateFile, removePrivateFileBom } from './private-files.ts'
import { NextRecovery } from './recovery.ts'
import { DEFAULT_PROFILE } from './desktop-contract.ts'
import { computerUsePatch } from './profile-computer-use.ts'
import { pluginMarketPatch } from './profile-plugin-market.ts'
import { RETIRED_SCHEDULE_BUNDLE, retiredSchedulePatch } from './profile-schedule.ts'
import { migrateLegacyPermissionPatch, migrateLegacyPermissionSettingsYaml } from './profile-permission.ts'
import { removeLinkProjectionsSafely } from './link-projections.ts'
import { reclaimLegacyManagedPluginSkills } from './legacy-skill-reclaim.ts'
import { insideArchive, unpackedPath } from './asar-archive-policy.ts'
import { compareSemVer } from './omnimux-updater/semver.ts'
import { ON_DEMAND_BUNDLES, OPTIONAL_BUNDLES, PROFILE_TEMPLATES, RETIRED_PROFILE_BUNDLES, profileOverlays } from './upstream-family.ts'
import {
  NEXT_PACKAGE,
  LEGACY_OMNIMUX_PROFILE,
  OMNIMUX_BUNDLED_PRODUCT_BUNDLES,
  OMNIMUX_INFRASTRUCTURE_BUNDLES,
  OMNIMUX_PRODUCT_BUNDLES,
  OMNIMUX_RETIRED_BUNDLES,
  OMNIMUX_WITHHELD_BUNDLES,
  WEB_BUNDLES,
  profileName,
} from './profile-identity.ts'

export {
  NEXT_PACKAGE,
  LEGACY_OMNIMUX_PROFILE,
  OMNIMUX_BUNDLED_PRODUCT_BUNDLES,
  OMNIMUX_INFRASTRUCTURE_BUNDLES,
  OMNIMUX_PRODUCT_BUNDLES,
  OMNIMUX_WITHHELD_BUNDLES,
  WEB_BUNDLES,
  profileName,
} from './profile-identity.ts'

const NEXT_BUNDLE_PATCH = fileURLToPath(new URL('../cordis.patch.yml', import.meta.url))
/** How long removing on-demand bundles of another DSH release may hold up a Host start; pnpm runs offline. */
const ON_DEMAND_REMOVAL_TIMEOUT_MS = 30_000
export const AA_PACKAGE = '@agents-anywhere/dsh-bridge-next'
export const COMMUNITY_MARKET_PACKAGE = 'dsh-community-market'
export const DSH_MARKET_PACKAGE = 'dshmarket'
export const OFFICIAL_MARKET_PACKAGE = '@deepseek-ai/dsh-experimental-plugin-market-bundle'
/** Legacy shell shape, now projected from the standard Profile bundle selection. */
export interface Features { remoteControl: boolean; market: boolean; dshMarket?: boolean; officialMarket?: boolean }
export interface OnboardingChoices { features: Features; computerUse: boolean }
export const DEFAULT_FEATURES: Readonly<Features> = { remoteControl: false, market: false }

interface ProfileManifest {
  dsh: {
    desktopNextPlugins?: number
    /**
     * Scheduled Tasks migration step: 1 carried 0.1.7 Web-row choices onto the
     * rc.2 optional bundle, 2 retired that bundle once upstream removed it.
     */
    desktopNextScheduleBundle?: number
    /**
     * Permission default migration step: 1 resets pre-#992 OmniMux seeded
     * `danger-full-access` to `workspace-write` once per Profile while preserving
     * subsequent explicit user selections.
     */
    desktopNextPermissionDefault?: number
    desktopNextOnboarding?: { version: number; outcome: 'completed' | 'skipped'; accountPending?: boolean }
    profile: { bundles: string[] }
  }
  [key: string]: unknown
}

function applyFeatures(manifest: ProfileManifest, features: Features): void {
  const optional = [AA_PACKAGE, COMMUNITY_MARKET_PACKAGE, DSH_MARKET_PACKAGE, OFFICIAL_MARKET_PACKAGE]
  manifest.dsh.profile.bundles = [...manifest.dsh.profile.bundles.filter(name => !optional.includes(name)),
    ...(features.market ? [COMMUNITY_MARKET_PACKAGE] : []), ...(features.dshMarket ? [DSH_MARKET_PACKAGE] : []),
    ...(features.officialMarket ? [OFFICIAL_MARKET_PACKAGE] : []), ...(features.remoteControl ? [AA_PACKAGE] : [])]
  manifest.dsh.desktopNextPlugins = 1
}

export function parseFeatures(value: unknown): Features {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('Invalid Next features')
  const features = value as Record<string, unknown>
  if (typeof features.remoteControl !== 'boolean' || typeof features.market !== 'boolean'
    || (features.dshMarket !== undefined && typeof features.dshMarket !== 'boolean')
    || (features.officialMarket !== undefined && typeof features.officialMarket !== 'boolean')
    || Object.keys(features).some(key => !['remoteControl', 'market', 'dshMarket', 'officialMarket'].includes(key))) throw new Error('Invalid Next features')
  return {
    remoteControl: features.remoteControl,
    market: features.market,
    ...(features.dshMarket ? { dshMarket: true } : {}),
    ...(features.officialMarket ? { officialMarket: true } : {}),
  }
}

export class NextProfiles {
  constructor(readonly home: string) {
    if (!isAbsolute(home)) throw new Error('Next home must be absolute')
  }
  directory(name: string): string {
    const root = join(this.home, 'profiles')
    const dir = join(root, profileName(name))
    for (const path of [this.home, root, dir]) {
      if (existsSync(path) && (!lstatSync(path).isDirectory() || lstatSync(path).isSymbolicLink())) {
        throw new Error(`Next profile path must be a real directory: ${path}`)
      }
    }
    return dir
  }
  hasLegacyOmnimuxProfile(): boolean {
    return existsSync(join(this.home, 'profiles', LEGACY_OMNIMUX_PROFILE, 'package.json'))
      && this.selectable(LEGACY_OMNIMUX_PROFILE)
  }
  get active(): string {
    const file = join(this.home, 'desktop-next.json')
    const text = readPrivateFile(file)
    if (text === undefined) {
      return this.hasLegacyOmnimuxProfile() ? LEGACY_OMNIMUX_PROFILE : DEFAULT_PROFILE
    }
    return profileName((JSON.parse(text) as { active?: unknown }).active)
  }
  /**
   * Resolve the active Profile and persist legacy `profiles/omnimux` adoption into
   * `desktop-next.json` on first Next launch so subsequent restarts never drift back
   * to `profiles/desktop`.
   */
  resolveAndPersistActive(): string {
    const file = join(this.home, 'desktop-next.json')
    if (readPrivateFile(file) === undefined && this.hasLegacyOmnimuxProfile()) {
      this.select(LEGACY_OMNIMUX_PROFILE)
      return LEGACY_OMNIMUX_PROFILE
    }
    return this.active
  }
  select(name: string): void {
    if (!this.selectable(name)) throw new Error('Profile is unavailable for Desktop Next')
    atomicJson(join(this.home, 'desktop-next.json'), { version: 1, active: name })
  }
  /** Read configuration only; never load plugins just to render the native selector. */
  selectable(name: string): boolean {
    try {
      const value = JSON.parse(readPrivateFile(join(this.directory(name), 'package.json')) ?? 'null') as { dsh?: { profile?: { bundles?: unknown } } } | null
      const bundles = value?.dsh?.profile?.bundles
      this.features(name)
      return Array.isArray(bundles) && bundles.every(item => typeof item === 'string')
        && PROFILE_TEMPLATES.web!.bundles.every(bundle => bundles.includes(bundle))
    } catch { return false }
  }
  list(): string[] {
    const root = join(this.home, 'profiles')
    if (!existsSync(root)) return []
    return readdirSync(root, { withFileTypes: true }).filter(entry => {
      if (!entry.isDirectory()) return false
      try { return existsSync(join(this.directory(entry.name), 'package.json')) } catch { return false }
    }).map(entry => entry.name).sort()
  }
  ensure(name: string, installAnchor = NEXT_PACKAGE): string {
    const dir = this.directory(name)
    const existing = existsSync(join(dir, 'package.json'))
    if (!existing) initProfile(dir, WEB_BUNDLES)
    if (existing) {
      removePrivateFileBom(join(dir, 'package.json'))
      const manifest = this.manifest(name)
      if (manifest.dsh.profile.bundles.includes('dsh-desktop-next')) {
        // Retire the former Next-specific selection from the shared manifest.
        // Other launchers must not inherit this application's capability.
        new NextRecovery(this).backup(name, 'before-next-bundle-removal')
        this.migrateFeatures(name)
        const migrated = this.manifest(name)
        migrated.dsh.profile.bundles = migrated.dsh.profile.bundles.filter(bundle => bundle !== 'dsh-desktop-next')
        atomicJson(join(dir, 'package.json'), migrated)
      }
      if (this.onboardingRequired(name)) this.finishOnboarding(name)
    } else {
      this.setFeatures(name, DEFAULT_FEATURES)
      this.finishOnboarding(name)
    }
    this.migrateSchedule(name)
    this.migrateHomePermissionDefault()
    this.migratePermissionDefault(name)
    this.retireUpstreamBundles(name, installAnchor)
    this.ensureInfrastructureBundles(name)
    this.migrateBundleOrder(name)
    return dir
  }
  /** Add newly promoted infrastructure bundles (e.g. headless telemetry) to upgraded profiles idempotently. */
  private ensureInfrastructureBundles(name: string): void {
    const manifest = this.manifest(name)
    const missing = OMNIMUX_INFRASTRUCTURE_BUNDLES.filter(bundle => !manifest.dsh.profile.bundles.includes(bundle))
    if (missing.length === 0) return
    new NextRecovery(this).backup(name, 'before-infrastructure-bundles')
    manifest.dsh.profile.bundles = [...manifest.dsh.profile.bundles, ...missing]
    atomicJson(join(this.directory(name), 'package.json'), manifest)
  }
  /** Put the upstream core bundles before product bundles so product patches apply over their rows. */
  private migrateBundleOrder(name: string): void {
    const manifest = this.manifest(name)
    const current = manifest.dsh.profile.bundles
    const core = WEB_BUNDLES.filter(bundle => current.includes(bundle))
    const extras = current.filter(bundle => !WEB_BUNDLES.includes(bundle))
    const ordered = [...core, ...extras]
    if (ordered.every((bundle, index) => bundle === current[index])) return
    new NextRecovery(this).backup(name, 'before-bundle-order')
    manifest.dsh.profile.bundles = ordered
    atomicJson(join(this.directory(name), 'package.json'), manifest)
  }
  create(name: string): string {
    const dir = this.directory(name)
    mkdirSync(dirname(dir), { recursive: true, mode: 0o700 })
    mkdirSync(dir, { mode: 0o700 })
    initProfile(dir, WEB_BUNDLES)
    this.setFeatures(name, DEFAULT_FEATURES)
    this.finishOnboarding(name)
    this.migrateSchedule(name)
    this.migratePermissionDefault(name)
    this.retireUpstreamBundles(name)
    this.migrateBundleOrder(name)
    return dir
  }
  /**
   * Remove obsolete upstream bundle selections — and optional official bundles omitted from
   * this packaged installation unless the Profile itself installed them — after a recovery
   * backup; keep all user patches.
   */
  private retireUpstreamBundles(name: string, installAnchor = NEXT_PACKAGE): void {
    const manifest = this.manifest(name)
    const retired = new Set(RETIRED_PROFILE_BUNDLES)
    const profileDeps = isRecord(manifest.dependencies) ? manifest.dependencies : {}
    const installationDeps = readInstallationDependencies(installAnchor)
    if (installationDeps !== undefined) {
      for (const bundle of OPTIONAL_BUNDLES) {
        if (!Object.hasOwn(profileDeps, bundle) && !installationDeps.has(bundle)) retired.add(bundle)
      }
    }
    const desktopManagedRetiredDeps: string[] = []
    for (const bundle of OMNIMUX_RETIRED_BUNDLES) {
      if (installationDeps?.has(bundle)) continue
      const depSpec = profileDeps[bundle]
      const isDesktopManagedSpec = typeof depSpec === 'string' && (
        depSpec.startsWith('file:.materialize-snapshots/')
        || depSpec === `file:./node_modules/${bundle}`
        || (bundle === 'dsh-better-sidebar' && depSpec.startsWith('file:../vendor/better-sidebar/'))
      )
      if (isDesktopManagedSpec) {
        // Legacy desktop shells seeded product/sidebar plugins into profile.dependencies as
        // managed file paths; retire those alongside bundles while keeping user npm specs.
        retired.add(bundle)
        desktopManagedRetiredDeps.push(bundle)
      } else if (!Object.hasOwn(profileDeps, bundle)) {
        retired.add(bundle)
      }
    }
    if (retired.size === 0) return
    const bundles = manifest.dsh.profile.bundles.filter(bundle => !retired.has(bundle))
    const prunedDeps = desktopManagedRetiredDeps.filter(bundle => Object.hasOwn(profileDeps, bundle))
    if (bundles.length === manifest.dsh.profile.bundles.length && prunedDeps.length === 0) return
    new NextRecovery(this).backup(name, 'before-upstream-bundle-retirement')
    manifest.dsh.profile.bundles = bundles
    if (prunedDeps.length > 0 && isRecord(manifest.dependencies)) {
      for (const bundle of prunedDeps) delete manifest.dependencies[bundle]
    }
    atomicJson(join(this.directory(name), 'package.json'), manifest)
  }
  features(name: string): Features {
    const manifest = this.manifest(name)
    if (manifest.dsh.desktopNextPlugins === 1 || !manifest.dsh.profile.bundles.includes('dsh-desktop-next')) {
      const bundles = manifest.dsh.profile.bundles
      return { remoteControl: bundles.includes(AA_PACKAGE), market: bundles.includes(COMMUNITY_MARKET_PACKAGE),
        ...(bundles.includes(DSH_MARKET_PACKAGE) ? { dshMarket: true } : {}),
        ...(bundles.includes(OFFICIAL_MARKET_PACKAGE) ? { officialMarket: true } : {}) }
    }
    const file = join(this.directory(name), 'desktop-next.features.json')
    const text = readPrivateFile(file)
    return text === undefined ? { ...DEFAULT_FEATURES } : parseFeatures(JSON.parse(text))
  }
  setFeatures(name: string, value: unknown): void {
    const features = parseFeatures(value)
    const manifest = this.manifest(name)
    applyFeatures(manifest, features)
    atomicJson(join(this.directory(name), 'package.json'), manifest)
  }
  onboardingRequired(name: string): boolean {
    const saved = this.manifest(name).dsh.desktopNextOnboarding
    return saved?.version !== 1 || !['completed', 'skipped'].includes(saved.outcome)
  }
  accountSetupPending(name: string): boolean {
    return !this.onboardingRequired(name) && this.manifest(name).dsh.desktopNextOnboarding?.accountPending === true
  }
  dismissAccountSetup(name: string): void {
    const manifest = this.manifest(name)
    if (manifest.dsh.desktopNextOnboarding?.accountPending !== true) return
    delete manifest.dsh.desktopNextOnboarding.accountPending
    atomicJson(join(this.directory(name), 'package.json'), manifest)
  }
  /** Read the saved native-provider choice without importing any user plugin. */
  computerUseEnabled(name: string): boolean {
    return computerUsePatch(readPrivateFile(join(this.directory(name), 'cordis.patch.yml')) ?? '[]\n').enabled
  }
  /** Save choices before completion. Skip preserves both bundles and the user's patch verbatim. */
  finishOnboarding(name: string, value?: unknown): void {
    const manifest = this.manifest(name)
    const patchPath = join(this.directory(name), 'cordis.patch.yml')
    let originalPatch: string | undefined
    let nextPatch: string | undefined
    if (value !== undefined) {
      if (!value || typeof value !== 'object' || Array.isArray(value)
        || Object.keys(value).some(key => !['features', 'computerUse'].includes(key))) throw new Error('Invalid onboarding choices')
      const choices = value as Record<string, unknown>
      const features = parseFeatures(choices.features)
      if (features.market && features.dshMarket) throw new Error('Select only one plugin market')
      if (typeof choices.computerUse !== 'boolean') throw new Error('Invalid Computer Use choice')
      originalPatch = readPrivateFile(patchPath)
      nextPatch = computerUsePatch(originalPatch ?? '[]\n', choices.computerUse).text
      if (features.officialMarket) nextPatch = pluginMarketPatch(nextPatch, true).text
      applyFeatures(manifest, features)
    }
    manifest.dsh.desktopNextOnboarding = { version: 1, outcome: value === undefined ? 'skipped' : 'completed',
      ...(value === undefined ? {} : { accountPending: true }) }
    const patchChanged = nextPatch !== undefined && nextPatch !== originalPatch
    if (patchChanged && nextPatch !== undefined) atomicText(patchPath, nextPatch)
    try {
      // Completion is the final write: a failed/interrupted save must never start the Host.
      atomicJson(join(this.directory(name), 'package.json'), manifest)
    } catch (error) {
      if (patchChanged) {
        if (originalPatch === undefined) unlinkSync(patchPath)
        else atomicText(patchPath, originalPatch)
      }
      throw error
    }
  }
  /** Once per Profile, preserve the old choices without overriding future plugin-manager edits. */
  migrateFeatures(name: string): void {
    const manifest = this.manifest(name)
    if (manifest.dsh.desktopNextPlugins === 1) return
    this.setFeatures(name, {
      ...this.features(name),
      dshMarket: manifest.dsh.profile.bundles.includes(DSH_MARKET_PACKAGE),
      officialMarket: manifest.dsh.profile.bundles.includes(OFFICIAL_MARKET_PACKAGE),
    })
  }
  /**
   * Once per Profile: upstream retired the Scheduled Tasks bundle and the Web
   * composition now mounts Schedule. Drop the bundle (app-boot would on load,
   * but Next reads the list first) and the `time-context` overrides that no
   * longer match a row; overrides on `schedule` and `ui-schedule` keep applying.
   */
  private migrateSchedule(name: string): void {
    const manifest = this.manifest(name)
    if (manifest.dsh.desktopNextScheduleBundle === 2) return
    const patchPath = join(this.directory(name), 'cordis.patch.yml')
    let patch: string | undefined
    // A malformed patch is left for recovery to handle; retry on the next start.
    try { patch = retiredSchedulePatch(readPrivateFile(patchPath) ?? '[]\n') } catch { return }
    const bundles = manifest.dsh.profile.bundles.filter(bundle => bundle !== RETIRED_SCHEDULE_BUNDLE)
    if (patch !== undefined || bundles.length !== manifest.dsh.profile.bundles.length) {
      new NextRecovery(this).backup(name, 'before-schedule-bundle-retirement')
    }
    // Patch first: both steps are idempotent, so an interrupted run simply repeats.
    if (patch !== undefined) atomicText(patchPath, patch)
    manifest.dsh.profile.bundles = bundles
    manifest.dsh.desktopNextScheduleBundle = 2
    atomicJson(join(this.directory(name), 'package.json'), manifest)
  }
  /**
   * Once per Harness home (independent of individual Profiles): reset legacy
   * pre-#992 seeded `danger-full-access` defaults in shared `cordis.patch.yml`
   * and `settings.yaml` back to `workspace-write`, backing up modified files
   * into `home/recovery/` before rewriting.
   */
  private migrateHomePermissionDefault(): void {
    const statePath = join(this.home, 'desktop-next-migrations.json')
    let state: Record<string, unknown> = {}
    try {
      const raw = readPrivateFile(statePath)
      if (raw !== undefined) {
        const parsed: unknown = JSON.parse(raw)
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          state = parsed as Record<string, unknown>
        }
      }
    } catch {
      return
    }
    if (state.permissionDefault === 1) return

    const homePatchPath = join(this.home, 'cordis.patch.yml')
    const settingsYamlPath = join(this.home, 'settings.yaml')
    const updates: Array<{ name: string; path: string; original: string; text: string }> = []
    try {
      const homePatch = readPrivateFile(homePatchPath)
      if (homePatch !== undefined) {
        const next = migrateLegacyPermissionPatch(homePatch)
        if (next !== undefined) updates.push({ name: 'cordis.patch.yml', path: homePatchPath, original: homePatch, text: next })
      }
      const settingsYaml = readPrivateFile(settingsYamlPath, 4 * 1024 * 1024)
      if (settingsYaml !== undefined) {
        const next = migrateLegacyPermissionSettingsYaml(settingsYaml)
        if (next !== undefined) updates.push({ name: 'settings.yaml', path: settingsYamlPath, original: settingsYaml, text: next })
      }
    } catch {
      // Malformed YAML is left for recovery; do not stamp the home flag so it retries after repair.
      return
    }

    if (updates.length > 0) {
      new NextRecovery(this).backupHomeFiles(
        updates.map(({ name, original }) => ({ name, text: original })),
        'before-permission-default-migration',
      )
      for (const update of updates) atomicText(update.path, update.text)
    }

    atomicJson(statePath, { ...state, permissionDefault: 1 })
  }
  /**
   * Once per Profile: reset legacy pre-#992 seeded `danger-full-access` defaults
   * back to `workspace-write`, creating a recovery backup before writing. Future
   * explicit user changes stay untouched once the step flag is stamped.
   */
  private migratePermissionDefault(name: string): void {
    const manifest = this.manifest(name)
    if (manifest.dsh.desktopNextPermissionDefault === 1) return

    const profilePatchPath = join(this.directory(name), 'cordis.patch.yml')
    let nextPatch: string | undefined
    try {
      const profilePatch = readPrivateFile(profilePatchPath)
      if (profilePatch !== undefined) {
        nextPatch = migrateLegacyPermissionPatch(profilePatch)
      }
    } catch {
      // Malformed YAML is left for recovery; do not stamp the migration flag so it retries after repair.
      return
    }

    if (nextPatch !== undefined) {
      new NextRecovery(this).backup(name, 'before-permission-default-migration')
      atomicText(profilePatchPath, nextPatch)
    }

    manifest.dsh.desktopNextPermissionDefault = 1
    atomicJson(join(this.directory(name), 'package.json'), manifest)
  }
  private manifest(name: string): ProfileManifest {
    const value = JSON.parse(readPrivateFile(join(this.directory(name), 'package.json')) ?? 'null')
    if (!value || !Array.isArray(value.dsh?.profile?.bundles) || value.dsh.profile.bundles.some((item: unknown) => typeof item !== 'string')) throw new Error('Invalid Next Profile manifest')
    return value
  }
  /**
   * Remove the official on-demand bundles (the Codex and Claude Code subagents) that this Profile
   * installed for another DSH release, as removing them in Plugins does. Their release pins every DSH package they
   * depend on, and the Profile's hoisted pnpm layout puts those packages at its top level, where the runtime resolver
   * prefers them to the installation's own: once this application runs another release, core rows load the old
   * packages or are denied, so the subagent tools disappear, or the Host stops at storage-domain. The bundles
   * themselves no longer match the release either. pnpm removes them offline, which prunes the pinned packages, and
   * they leave the selection; Plugins then offers them as not installed, and switching one on installs the current release.
   * @param name - Profile name.
   * @param pnpm - The bundled pnpm.
   * @param runtimeVersion - The DSH release this installation runs.
   * @returns The bundles removed; empty when none was installed for another release.
   */
  removeStaleOnDemandBundles(name: string, pnpm: ProfilePnpmInvocation, runtimeVersion = getDshRuntimeVersion()): string[] {
    const dir = this.directory(name)
    const declared = this.manifest(name).dependencies
    const dependencies = isRecord(declared) ? declared : {}
    const stale: string[] = ON_DEMAND_BUNDLES.filter((bundle) => {
      if (!Object.hasOwn(dependencies, bundle)) return false
      // The installed copy decides; a dependency pnpm never placed keeps the exact version it was saved with.
      let version = dependencies[bundle]
      try { version = (JSON.parse(readFileSync(join(dir, 'node_modules', bundle, 'package.json'), 'utf8')) as { version?: unknown }).version }
      catch { /* not installed */ }
      return version !== runtimeVersion
    })
    if (stale.length === 0) return []
    const run = spawnSync(pnpm.command, [...pnpm.args, '--config.offline=true', 'remove', ...stale], {
      cwd: dir, env: { ...process.env, ...pnpm.env }, encoding: 'utf8', timeout: ON_DEMAND_REMOVAL_TIMEOUT_MS, windowsHide: true,
    })
    if (run.error !== undefined) throw run.error
    if (run.status !== 0) throw new Error(`pnpm remove exited with ${String(run.status)}: ${`${run.stdout}${run.stderr}`.trim().slice(-2_000)}`)
    const manifest = this.manifest(name)
    manifest.dsh.profile.bundles = manifest.dsh.profile.bundles.filter(bundle => !stale.includes(bundle))
    atomicJson(join(dir, 'package.json'), manifest)
    return stale
  }
  /**
   * Repair a Profile as upstream Desktop's plugin recovery does, after a complete backup: the Profile
   * patch moves beside itself as `cordis.patch.yml.bak-<time>` and only the Web template's bundles stay
   * enabled; other manifest fields and installed packages remain. Remote control and Market are turned
   * off, and Desktop setup runs again because the repair reset the choices it made.
   * The shell must stop this profile's Host before calling recovery.
   * @returns The backup of the manifest, Profile patch and feature switches, which can restore all three.
   */
  async recover(name: string): Promise<string> {
    const dir = this.directory(name)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    return withFileLock(join(dir, 'lock'), async () => {
      const backup = new NextRecovery(this).backup(name, 'before-profile-repair')
      removePrivateFileBom(join(dir, 'package.json'))
      // Upstream repairs only a manifest it can update; the original bytes of a replaced one are in the backup.
      const replacement = manifestForRepair(name, readPrivateFile(join(dir, 'package.json')))
      if (replacement !== undefined) atomicJson(join(dir, 'package.json'), replacement)
      sanitizeProfile('dsh-desktop-next', dir, WEB_BUNDLES)
      const repaired = this.manifest(name)
      delete repaired.dsh.desktopNextOnboarding
      atomicJson(join(dir, 'package.json'), repaired)
      atomicText(join(dir, 'cordis.patch.yml'), '[]\n')
      this.setFeatures(name, { remoteControl: false, market: false })
      return backup
    })
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readInstallationDependencies(installAnchor: string): Set<string> | undefined {
  try {
    const raw = JSON.parse(readFileSync(installAnchor, 'utf8')) as { dependencies?: unknown }
    if (!isRecord(raw) || !isRecord(raw.dependencies)) return undefined
    return new Set(Object.keys(raw.dependencies))
  } catch {
    return undefined
  }
}

/**
 * Decide whether upstream's repair can update a manifest as it is.
 * @param name - The Profile, named in a replacement manifest.
 * @param text - The manifest bytes, when the file exists.
 * @returns undefined for a manifest whose `dsh` and `dsh.profile` are objects where present; otherwise the
 *   manifest to write first: its other fields when it is a JSON object, or only the Profile name.
 */
function manifestForRepair(name: string, text: string | undefined): Record<string, unknown> | undefined {
  let value: unknown
  try { value = JSON.parse(text ?? 'null') } catch { value = undefined }
  if (!isRecord(value)) return { name, private: true }
  const { dsh } = value
  if (dsh === undefined || (isRecord(dsh) && (dsh.profile === undefined || isRecord(dsh.profile)))) return undefined
  return { ...value, dsh: {} }
}

/**
 * Remove the package links a dsh 0.1.5 launcher (Stable before 2.0.14, the 0.1.5 CLI)
 * projected into this shared Profile. They point at that launcher's installation, so the
 * Host would load a second copy of every Harness package through them: a second
 * `dsh-scope` loses preset scope tags and new sessions fail with `agent-preset/invalid`.
 * Upstream sweeps them in `loadProfile`, which Next bypasses. A locked link must not keep
 * the Host from starting; the next launch retries.
 */
function retireLinkProjections(projectDir: string): void {
  try {
    removeLinkProjectionsSafely(projectDir)
  } catch (cause) {
    process.stderr.write(`dsh-desktop-next: could not remove dsh 0.1.5 link projections from ${projectDir}: ${String(cause)}\n`)
  }
}

/**
 * Reclaim legacy plugin-managed skill directories (`omnimux-skill.json`, `origin: "plugin:*"`)
 * left in `<home>/skills/` by pre-Phase-3 desktop staging. Because DSH's user filesystem
 * provider (rank 400) outranks bundled plugin providers (rank 600), stale copies shadow
 * upgraded plugin-bundled skills and bypass `disable-model-invocation: true`.
 * A failed removal must not keep the Host from starting; the next launch retries.
 */
function retireLegacyManagedPluginSkills(home: string): void {
  try {
    reclaimLegacyManagedPluginSkills(home)
  } catch (cause) {
    process.stderr.write(`dsh-desktop-next: could not reclaim legacy managed plugin skills from ${home}: ${String(cause)}\n`)
  }
}

/**
 * Remove the official on-demand bundles a Profile installed for another DSH release before the Host resolves its
 * packages (see {@link NextProfiles.removeStaleOnDemandBundles}). A failed removal must not keep the Host from
 * starting; the next launch retries.
 */
function retireStaleOnDemandBundles(manager: NextProfiles, name: string, pnpm: ProfilePnpmInvocation): void {
  try {
    const removed = manager.removeStaleOnDemandBundles(name, pnpm)
    if (removed.length > 0) {
      process.stderr.write(`dsh-desktop-next: removed ${removed.join(', ')} from Profile ${name}: installed for another DSH release than ${getDshRuntimeVersion()}; switching one on in Plugins installs this release\n`)
    }
  } catch (cause) {
    process.stderr.write(`dsh-desktop-next: could not remove on-demand bundles of another DSH release from Profile ${name}: ${String(cause)}\n`)
  }
}

function readPackageVersion(packageDir: string): string | undefined {
  try {
    const parsed = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8')) as { version?: unknown }
    return typeof parsed.version === 'string' && parsed.version.trim().length > 0 ? parsed.version.trim() : undefined
  } catch {
    return undefined
  }
}

/**
 * Determine whether an archived installation anchor belongs to a packaged `OmniMux Dev.app`
 * (`releaseChannel === 'development'`), where `yarn omnimux:sync` intentionally overrides bundled
 * plugins with Profile-local copies.
 */
function isDevelopmentReleaseAnchor(installAnchor: string, releaseChannel?: string): boolean {
  if (releaseChannel === 'development') return true
  if (releaseChannel === 'stable') return false
  if (process.env.DSH_NEXT_RELEASE_CHANNEL === 'development') return true
  if (process.env.DSH_NEXT_RELEASE_CHANNEL === 'stable') return false
  const normalized = installAnchor.replaceAll('\\', '/')
  const asarIdx = normalized.toLowerCase().indexOf('/app.asar/')
  if (asarIdx > 0) {
    const resourcesDir = installAnchor.slice(0, asarIdx)
    const buildInfoPath = join(resourcesDir, 'build-info.json')
    if (existsSync(buildInfoPath)) {
      try {
        const parsed = JSON.parse(readFileSync(buildInfoPath, 'utf8')) as { channel?: unknown; releaseChannel?: unknown }
        if (parsed.releaseChannel === 'development' || parsed.channel === 'package-dev') return true
      } catch { /* fail closed to production protection */ }
    }
  }
  return false
}

function protectsPackagedProductBundles(installAnchor: string, releaseChannel?: string): boolean {
  return insideArchive(installAnchor)
    && !isDevelopmentReleaseAnchor(installAnchor, releaseChannel)
    && process.env.OMNIMUX_ALLOW_LOCAL_PLUGIN_OVERRIDE !== '1'
}

/**
 * Prefer Profile-local copies (`<profile>/node_modules/<pkg>`) for non-core bundles
 * over the `app.asar` installation copies when `omnimux:sync` or a newer market install
 * has materialized an external override. Official `@deepseek-ai/*` runtime packages and
 * `dsh-desktop-next` itself stay pinned to the installation so core services never split
 * across versions.
 *
 * In packaged production builds (`insideArchive(installAnchor)` and not `OmniMux Dev.app`),
 * bundled OmniMux product plugins are never shadowed by an equal, older, or unversioned
 * Profile-local copy (preventing stale Profile copies from masking an upgraded desktop release)
 * unless the caller explicitly opts in via `OMNIMUX_ALLOW_LOCAL_PLUGIN_OVERRIDE=1`.
 */
export function applyProfileLocalBundleOverrides(
  profile: Profile,
  projectDir: string,
  installAnchor = NEXT_PACKAGE,
  releaseChannel?: string,
): void {
  const exemptions = profile.layers.length === 0 ? {} : readProfileVersionExemptions(projectDir)
  const protectPackagedProductBundles = protectsPackagedProductBundles(installAnchor, releaseChannel)
  for (let index = 0; index < profile.layers.length; index += 1) {
    const layer = profile.layers[index]!
    if (layer.packageName.startsWith('@deepseek-ai/') || layer.packageName === 'dsh-desktop-next') continue
    const localPackageDir = join(projectDir, 'node_modules', ...layer.packageName.split('/'))
    if (!existsSync(join(localPackageDir, 'package.json'))) continue
    if (protectPackagedProductBundles && OMNIMUX_BUNDLED_PRODUCT_BUNDLES.includes(layer.packageName)) {
      const bundledVersion = readPackageVersion(layer.packageDir)
      const localVersion = readPackageVersion(localPackageDir)
      if (bundledVersion !== undefined) {
        const cmp = localVersion === undefined ? null : compareSemVer(localVersion, bundledVersion)
        if (cmp === null || cmp <= 0) {
          process.stderr.write(
            `dsh-desktop-next: skipping stale or unversioned Profile-local override for ${layer.packageName} (${localVersion ?? 'invalid'} vs bundled ${bundledVersion}); using bundled copy\n`,
          )
          continue
        }
      }
    }
    const bundleManifest = readProfileManifest('dsh-desktop-next', localPackageDir)
    const bundle = bundleManifest.dsh?.bundle
    if (bundle === undefined) continue
    assertBundlePlatform(bundle.platforms, process.platform)
    const issue = evaluatePluginCompatibility(bundleManifest, exemptions)
    if (issue !== undefined && !issue.exempted) throw new Error(pluginCompatibilityWarning(issue))
    const patchPaths = bundlePatchPaths(localPackageDir, bundle)
    const patches = patchPaths.flatMap(patchPath => loadOverlayPatches('dsh-desktop-next', patchPath))
    profile.layers[index] = {
      packageName: layer.packageName,
      packageDir: localPackageDir,
      patchPaths,
      patches,
    }
  }
}

/** Keep the packaged Hub selected by the Profile loader authoritative for both Host and Client.
 * The loader row keeps its package name so existing and newly saved Cordis overrides still match. */
export function installPackagedHubResolution(profile: Profile, installAnchor = NEXT_PACKAGE, releaseChannel?: string): ModuleHooks | undefined {
  if (!protectsPackagedProductBundles(installAnchor, releaseChannel)
    || !profile.layers.some(layer => layer.packageName === 'omnimux' && insideArchive(layer.packageDir))
    || !existsSync(join(profile.dir, 'node_modules', 'omnimux', 'package.json'))) return undefined
  const bundledRequire = createRequire(installAnchor)
  const parentURL = pathToFileURL(installAnchor).href
  return registerHooks({
    resolve(specifier, context, nextResolve) {
      if (context.parentURL !== parentURL && (specifier === 'omnimux' || specifier.startsWith('omnimux/'))) {
        return { url: pathToFileURL(bundledRequire.resolve(specifier)).href, shortCircuit: true }
      }
      return nextResolve(specifier, context)
    },
  })
}

/**
 * Add product capabilities without replacing the upstream Web presentation.
 * @param pnpm - The bundled pnpm; the Host passes it so that on-demand bundles of another DSH release leave the Profile first.
 */
export function loadNextProfile(
  projectDir: string,
  home: string,
  installAnchor = NEXT_PACKAGE,
  pnpm?: ProfilePnpmInvocation,
  releaseChannel?: string,
): Profile {
  const manager = new NextProfiles(home)
  if (manager.directory(basename(projectDir)) !== resolve(projectDir)) throw new Error('Profile must belong to Next home')
  manager.ensure(basename(projectDir), installAnchor)
  retireLinkProjections(projectDir)
  retireLegacyManagedPluginSkills(home)
  if (pnpm !== undefined) retireStaleOnDemandBundles(manager, basename(projectDir), pnpm)
  // Upstream bundle discovery walks physical node_modules before installing its
  // runtime resolver. Project only this application's bundle, not its dependency
  // tree; the runtime resolver owns all other package fallbacks. No
  // filesystem link can enter app.asar: a packaged application leaves the resolver
  // to supply its own package and removes a link a development launch left behind.
  const modules = join(home, 'profiles', 'node_modules')
  const existingModules = lstatSync(modules, { throwIfNoEntry: false })
  if (existingModules && !existingModules.isDirectory()) throw new Error('Next bundle fallback must be a real directory')
  mkdirSync(modules, { recursive: true, mode: 0o700 })
  const link = join(modules, 'dsh-desktop-next')
  const target = realpathSync(dirname(installAnchor))
  const linkTarget = insideArchive(installAnchor) ? undefined : target
  const existingLink = lstatSync(link, { throwIfNoEntry: false })
  if (existingLink && !existingLink.isSymbolicLink()) throw new Error('Next bundle fallback is occupied by an unmanaged package')
  if (existingLink && (linkTarget === undefined || resolve(modules, readlinkSync(link)) !== linkTarget)) unlinkSync(link)
  if (linkTarget !== undefined && !lstatSync(link, { throwIfNoEntry: false })) symlinkSync(linkTarget, link, 'junction')
  const profile = loadProfileDirectory('dsh-desktop-next', projectDir, installAnchor)
  filterRetiredProfileLayers(profile, projectDir, installAnchor)
  applyProfileLocalBundleOverrides(profile, projectDir, installAnchor, releaseChannel)
  appendNextBundleLayer(profile, target)
  syncAgentsAnywhereOverlay(profile, home, installAnchor)
  return profile
}

function filterRetiredProfileLayers(profile: Profile, projectDir: string, installAnchor: string): void {
  const installationDeps = readInstallationDependencies(installAnchor)
  let profileDeps: Record<string, unknown> = {}
  try {
    const raw = readPrivateFile(join(projectDir, 'package.json'))
    if (raw) {
      const parsed = JSON.parse(raw) as { dependencies?: unknown }
      if (isRecord(parsed.dependencies)) profileDeps = parsed.dependencies
    }
  } catch {
    profileDeps = {}
  }
  const retired = new Set(OMNIMUX_RETIRED_BUNDLES.filter(bundle => {
    if (installationDeps?.has(bundle)) return false
    const depSpec = profileDeps[bundle]
    if (typeof depSpec === 'string') {
      const managed = depSpec.startsWith('file:.materialize-snapshots/')
        || depSpec === `file:./node_modules/${bundle}`
        || (bundle === 'dsh-better-sidebar' && depSpec.startsWith('file:../vendor/better-sidebar/'))
      return managed
    }
    return !Object.hasOwn(profileDeps, bundle)
  }))
  if (retired.size === 0) return
  profile.layers = profile.layers.filter(layer => !retired.has(layer.packageName))
}

function appendNextBundleLayer(profile: Profile, packageDir: string): void {
  const patches = loadOverlayPatches('dsh-desktop-next', NEXT_BUNDLE_PATCH)
  profile.layers.push({ packageName: 'dsh-desktop-next', packageDir, patchPaths: [NEXT_BUNDLE_PATCH], patches })
}

function syncAgentsAnywhereOverlay(profile: Profile, home: string, installAnchor: string): void {
  const overlay = profile.layers.some(layer => layer.packageName === AA_PACKAGE) ? [
    { id: 'agents-anywhere-bridge-next', config: {
      dshHome: home,
      ...archivedAgentsAnywhereConfig(installAnchor),
    } },
  ] : []
  // Leave AA stateRoot unset to share its default credentials and device binding with Stable/Beta.
  // Keep an empty patch when AA is absent because the Host always passes this file to DSH.
  // HMR watches the file, so only write when the generated configuration changes.
  const path = join(profile.dir, 'desktop-next.cordis.patch.json')
  const text = `${JSON.stringify(overlay, null, 2)}\n`
  if (readPrivateFile(path) !== text) atomicText(path, text)
}

/**
 * Paths the AA bridge cannot derive once it runs from app.asar: it copies its bundled Connector
 * project with `fs.cp` and spawns uv, and both need the copies unpacked beside the archive.
 * @param installAnchor - Next's package.json.
 * @returns Overrides for an archived installation; empty for a physical one.
 */
function archivedAgentsAnywhereConfig(installAnchor: string): { connectorSourceDir?: string; uvPath?: string } {
  if (!insideArchive(installAnchor)) return {}
  let packageDir: string
  try { packageDir = dirname(createRequire(installAnchor).resolve(`${AA_PACKAGE}/package.json`)) }
  catch { return {} /* The bridge is optional; without it there is nothing to redirect. */ }
  const config: { connectorSourceDir: string; uvPath?: string } = { connectorSourceDir: unpackedPath(join(packageDir, 'lib', 'bundled-connector')) }
  try {
    const uv = dirname(createRequire(join(packageDir, 'package.json')).resolve(`@dataiku/uv-${process.platform}-${process.arch}/package.json`))
    config.uvPath = unpackedPath(join(uv, 'bin', process.platform === 'win32' ? 'uv.exe' : 'uv'))
  } catch { /* No bundled uv for this platform; the bridge searches PATH as before. */ }
  return config
}

type BundleDirectories = ReadonlyMap<string, string>

function selectedProductOverrides(profile: Profile): BundleDirectories {
  const directories = new Map<string, string>()
  for (const { packageName, packageDir } of profile.layers) {
    if (OMNIMUX_BUNDLED_PRODUCT_BUNDLES.includes(packageName)
      && packageDir === join(profile.dir, 'node_modules', packageName)) {
      directories.set(packageName, packageDir)
    }
  }
  return directories
}

/** The inventory follows Dev's selected layers. The installation remains the owner of shipped bundles. */
export function nextProfileRuntime(
  profile: Profile, home: string, overlays: readonly string[], releaseChannel?: string,
): ResolvedProfileRuntime {
  const dev = releaseChannel === 'development'
  let directories = dev ? selectedProductOverrides(profile) : undefined
  return {
    profile, installAnchor: NEXT_PACKAGE,
    ...(dev ? { inventoryBundleDir: (name: string) => directories?.get(name) } : {}),
    readPatches: (staged, onApplied) => readNextProfilePatches(profile.dir, home, overlays, staged, releaseChannel,
      next => onApplied?.(() => { directories = next })),
  }
}

const profilePatchesCache = new Map<string, {
  sig: string
  patches: ReturnType<typeof readProfilePatches>
  directories?: BundleDirectories
}>()

function fileStatKey(path: string): string {
  try {
    const st = statSync(path, { bigint: true })
    return `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing'
    return 'error'
  }
}

function patchesCacheSignature(projectDir: string, home: string, overlays: readonly string[], releaseChannel?: string): string {
  const parts = [
    NEXT_PACKAGE,
    releaseChannel ?? '',
    process.env.DSH_TELEMETRY_DISABLED ?? '',
    fileStatKey(join(dirname(NEXT_PACKAGE), 'cordis.patch.yml')),
    fileStatKey(join(projectDir, 'package.json')),
    fileStatKey(join(projectDir, 'cordis.patch.yml')),
    fileStatKey(join(projectDir, 'desktop-next.cordis.patch.json')),
    fileStatKey(join(home, 'cordis.patch.yml')),
    ...overlays.map(file => `${file}=${fileStatKey(file)}`),
  ]
  return parts.join('\0')
}

function referencesCuaRuntime(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  if (Array.isArray(value)) return value.some(referencesCuaRuntime)
  const record = value as Record<string, unknown>
  if (record.id === 'cua-runtime' || record.name === '@deepseek-ai/dsh-cua/runtime-group') return true
  return Object.values(record).some(referencesCuaRuntime)
}

/** Recompose Next's own layer before user/global patches on every manager or HMR read. */
export function readNextProfilePatches(
  projectDir: string,
  home: string,
  overlays: readonly string[],
  profilePatches?: readonly Profile['patches'][number][],
  releaseChannel?: string,
  onSelection?: (directories: BundleDirectories) => void,
) {
  const cacheKey = `${projectDir}\0${home}\0${releaseChannel ?? ''}\0${overlays.join('\0')}`
  const sig = profilePatches === undefined ? patchesCacheSignature(projectDir, home, overlays, releaseChannel) : ''
  if (profilePatches === undefined) {
    const hit = profilePatchesCache.get(cacheKey)
    if (hit && hit.sig === sig && !sig.includes('error')) {
      if (hit.directories) onSelection?.(hit.directories)
      return [...hit.patches]
    }
  }
  const profile = loadProfileDirectory('dsh-desktop-next', projectDir, NEXT_PACKAGE, { userLayer: false })
  filterRetiredProfileLayers(profile, projectDir, NEXT_PACKAGE)
  applyProfileLocalBundleOverrides(profile, projectDir, NEXT_PACKAGE, releaseChannel)
  appendNextBundleLayer(profile, dirname(NEXT_PACKAGE))
  profile.patches = profilePatches === undefined
    ? existsSync(profile.patchPath) ? loadOverlayPatches('dsh-desktop-next', profile.patchPath) : []
    : [...profilePatches]
  syncAgentsAnywhereOverlay(profile, home, NEXT_PACKAGE)
  const context: ProfileContext = { name: basename(projectDir), dir: projectDir, patchPath: profile.patchPath,
    installAnchor: NEXT_PACKAGE, cwd: process.cwd(), home, startedBundles: profile.layers.map(layer => layer.packageName),
    ...profileOverlays('dsh-desktop-next', overlays),
    telemetryDisabledEnv: process.env.DSH_TELEMETRY_DISABLED }
  const patches = readProfilePatches('dsh-desktop-next', context, profile)
  if (referencesCuaRuntime(patches)) {
    const runtime = composeEntries([patches]).find(row => row.id === 'cua-runtime' && row.name === '@deepseek-ai/dsh-cua/runtime-group')
    const appCast = { id: 'app-cast', name: '@deepseek-ai/dsh-app-cast', disabled: true }
    // There is no GPU frame receiver in this desktop. Keep the App Cast
    // restriction in effect after profile, home and launch overrides.
    if (runtime?.group && Array.isArray(runtime.config)
        && runtime.config.some(row => row?.id === appCast.id && row.name === appCast.name)) {
      patches.push(appCast)
    }
  }
  // A staged config edit is speculative. Other reads may be applied later by the Loader.
  const directories = profilePatches === undefined && releaseChannel === 'development'
    ? selectedProductOverrides(profile) : undefined
  if (directories) onSelection?.(directories)
  if (profilePatches === undefined && !sig.includes('error')) {
    const nextSig = patchesCacheSignature(projectDir, home, overlays, releaseChannel)
    if (!nextSig.includes('error')) {
      profilePatchesCache.set(cacheKey, { sig: nextSig, patches: [...patches], ...(directories ? { directories } : {}) })
    }
  }
  return patches
}
