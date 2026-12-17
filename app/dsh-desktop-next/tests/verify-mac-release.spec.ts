import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { smokeMacAppEnvironment } from '../scripts/smoke-mac-app.ts'
import { expectedMacDmgs } from '../scripts/verify-mac-release.ts'
import { DATA_LOCATION_ROOT_VARIABLE, dataDirectoryChange, dataDirectoryLocationRoot, rememberDataDirectory } from '../src/data-directory.ts'

const dmgs = ['/dist/DSH-NEXT-2.0.22-next-arm64.dmg', '/dist/DSH-NEXT-2.0.22-next-x64.dmg',
  '/dist/DSH-NEXT-2.0.22-next-universal.dmg']

it('verifies each DMG as the package its name declares, in the order they were found', () => {
  expect(expectedMacDmgs(dmgs, ['arm64', 'x64', 'universal'])).toEqual([['arm64', dmgs[0]], ['x64', dmgs[1]], ['universal', dmgs[2]]])
  expect(expectedMacDmgs([dmgs[2]!], ['universal'])).toEqual([['universal', dmgs[2]]])
})

it('requires exactly one DMG for each package the build was asked for', () => {
  expect(() => expectedMacDmgs(dmgs.slice(0, 2), ['arm64', 'x64', 'universal'])).toThrow('Expected one macOS DMG each for arm64, x64, universal; found arm64, x64')
  expect(() => expectedMacDmgs(dmgs, ['arm64'])).toThrow('found arm64, universal, x64')
  expect(() => expectedMacDmgs([], ['arm64'])).toThrow('found none')
  expect(() => expectedMacDmgs(['/dist/DSH-NEXT-2.0.22-next.dmg'], ['universal'])).toThrow('must end in -arm64, -x64 or -universal: DSH-NEXT-2.0.22-next.dmg')
})

const smokeRoots: string[] = []
afterEach(() => { for (const root of smokeRoots.splice(0)) rmSync(root, { recursive: true, force: true }) })

it('isolates DSH_DESKTOP_NEXT_LOCATION_ROOT from host Application Support history across consecutive smokes', () => {
  const hostRoot = mkdtempSync(join(tmpdir(), 'omnimux-host-appdata-'))
  const smokeRoot1 = mkdtempSync(join(tmpdir(), 'omnimux-smoke-1-'))
  const smokeRoot2 = mkdtempSync(join(tmpdir(), 'omnimux-smoke-2-'))
  smokeRoots.push(hostRoot, smokeRoot1, smokeRoot2)

  // Seed a host Application Support last-home record pointing to an existing Next data directory.
  const hostPrevHome = join(hostRoot, 'prev-next-home')
  mkdirSync(hostPrevHome, { recursive: true })
  writeFileSync(join(hostPrevHome, 'desktop-next.json'), '{"selected":"omnimux"}\n')
  const hostAppData = join(hostRoot, 'Application Support')
  const hostLocationRoot = dataDirectoryLocationRoot(true, () => hostAppData, '/app', 'OmniMux')
  mkdirSync(hostLocationRoot, { recursive: true })
  rememberDataDirectory(hostLocationRoot, hostPrevHome)

  // Confirm that without DATA_LOCATION_ROOT_VARIABLE, a packaged launch sees the host directory mismatch.
  const unisolatedHome = join(smokeRoot1, 'home')
  mkdirSync(unisolatedHome, { recursive: true })
  expect(dataDirectoryChange(hostLocationRoot, unisolatedHome, unisolatedHome)).toEqual({
    previous: hostPrevHome,
    reachable: true,
  })

  expect(DATA_LOCATION_ROOT_VARIABLE).toBe('DSH_DESKTOP_NEXT_LOCATION_ROOT')

  // First smoke launch (e.g. Rosetta warmup): overrides host appData and any inherited env override.
  const run1 = smokeMacAppEnvironment(smokeRoot1, {
    DSH_DESKTOP_NEXT_LOCATION_ROOT: hostLocationRoot,
    ELECTRON_RUN_AS_NODE: '1',
  })
  expect(run1.env.DSH_DESKTOP_NEXT_LOCATION_ROOT).toBe(join(smokeRoot1, 'location-root'))
  expect(run1.env.DSH_DESKTOP_NEXT_HOME).toBe(run1.home)
  expect(run1.env.ELECTRON_RUN_AS_NODE).toBeUndefined()
  const resolvedRoot1 = dataDirectoryLocationRoot(true, () => hostAppData, '/app', 'OmniMux', run1.env.DSH_DESKTOP_NEXT_LOCATION_ROOT)
  mkdirSync(resolvedRoot1, { recursive: true })
  mkdirSync(run1.home, { recursive: true })
  writeFileSync(join(run1.home, 'desktop-next.json'), '{"selected":"omnimux"}\n')
  expect(dataDirectoryChange(resolvedRoot1, run1.home, run1.env.DSH_DESKTOP_NEXT_HOME)).toBeUndefined()
  rememberDataDirectory(resolvedRoot1, run1.home)

  // Second consecutive smoke launch (warm smoke after deleting run1): still never prompts.
  rmSync(smokeRoot1, { recursive: true, force: true })
  const run2 = smokeMacAppEnvironment(smokeRoot2, { DSH_DESKTOP_NEXT_LOCATION_ROOT: hostLocationRoot })
  const resolvedRoot2 = dataDirectoryLocationRoot(true, () => hostAppData, '/app', 'OmniMux', run2.env.DSH_DESKTOP_NEXT_LOCATION_ROOT)
  mkdirSync(resolvedRoot2, { recursive: true })
  expect(dataDirectoryChange(resolvedRoot2, run2.home, run2.env.DSH_DESKTOP_NEXT_HOME)).toBeUndefined()
  expect(readFileSync(join(hostLocationRoot, 'desktop-next-last-home.json'), 'utf8')).toContain(hostPrevHome)
})

it('resolves a relative smoke root so DSH_DESKTOP_NEXT_LOCATION_ROOT stays absolute and honors override', () => {
  const hostRoot = mkdtempSync(join(tmpdir(), 'omnimux-host-rel-appdata-'))
  const smokeRoot = mkdtempSync(join(tmpdir(), 'omnimux-smoke-rel-'))
  smokeRoots.push(hostRoot, smokeRoot)

  const relativeRoot = relative(process.cwd(), smokeRoot)
  expect(isAbsolute(relativeRoot)).toBe(false)

  const hostAppData = join(hostRoot, 'Application Support')
  const expectedRoot = resolve(relativeRoot)
  const isolated = smokeMacAppEnvironment(relativeRoot, {
    DSH_DESKTOP_NEXT_LOCATION_ROOT: join(hostAppData, 'OmniMux', 'home'),
  })

  expect(isolated.home).toBe(join(expectedRoot, 'home'))
  expect(isolated.dshHome).toBe(join(expectedRoot, 'dsh-home'))
  expect(isolated.locationRoot).toBe(join(expectedRoot, 'location-root'))
  expect(isolated.tmp).toBe(join(expectedRoot, 'tmp'))
  expect(isAbsolute(isolated.locationRoot)).toBe(true)
  expect(isolated.env.DSH_DESKTOP_NEXT_LOCATION_ROOT).toBe(isolated.locationRoot)
  expect(
    dataDirectoryLocationRoot(true, () => hostAppData, '/app', 'OmniMux', isolated.env.DSH_DESKTOP_NEXT_LOCATION_ROOT),
  ).toBe(isolated.locationRoot)
})
