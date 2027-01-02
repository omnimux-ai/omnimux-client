import { spawnSync } from 'node:child_process'
import { chmodSync, closeSync, cpSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readlinkSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync, writeSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, test } from 'vitest'
import { acceptDevUpgrade, inspectDevUpgrade, recoverDevFromArchive, upgradeDevWithRecovery } from '../../src/dev-upgrade-transaction.ts'
import { MANAGED_GRAPH_ENTRIES } from '../../src/managed-profile.ts'

const disposable: string[] = []
afterEach(() => {
  for (const root of disposable.splice(0)) rmSync(root, { recursive: true, force: true })
})

function makeFixture() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'omnimux-nas-test-'))
  disposable.push(root)
  const paths = {
    appPath: join(root, 'OmniMux Dev.app'),
    homeDir: join(root, '.dev-home'),
    userDataDir: join(root, 'OmniMux Dev User Data'),
  }
  const profileDir = join(paths.homeDir, 'profiles', 'omnimux')
  const candidateApp = join(root, 'Test New Dev.app')
  const candidateDir = join(root, '.graph-candidate')
  const share = join(root, 'remote recovery')
  const recoveryDir = join(share, 'unique-batch')
  for (const directory of [paths.appPath, profileDir, paths.userDataDir, candidateApp, candidateDir, share]) {
    mkdirSync(directory, { recursive: true })
  }
  writeFileSync(join(paths.appPath, 'binary'), 'old-app')
  writeFileSync(join(candidateApp, 'binary'), 'new-app')
  writeFileSync(join(paths.homeDir, 'conversation'), 'original session')
  writeFileSync(join(paths.userDataDir, 'preferences'), 'original preferences')
  const packageFile = join(candidateDir, 'package.json')
  for (const location of [profileDir, candidateDir]) {
    for (const entry of MANAGED_GRAPH_ENTRIES) {
      const path = join(location, entry)
      if (entry === 'node_modules' || entry === '.materialize-snapshots') mkdirSync(path)
      else writeFileSync(path, location === profileDir ? 'old-graph' : 'new-graph')
    }
  }
  const hooks = {
    requireNetworkMount: (path: string) => expect(path).toBe(share),
    verifyApp: (path: string) => expect(existsSync(join(path, 'binary'))).toBe(true),
  }
  const graph = { candidateDir, entries: MANAGED_GRAPH_ENTRIES, verify: () => undefined as void }
  return {
    root, packageFile, paths, candidateApp, recoveryDir, profileDir, graph, hooks,
    confirmStopped: () => undefined as void,
  }
}

describe.skipIf(process.platform !== 'darwin')('macOS Dev archive cutover', () => {
  test('preflight is read-only and rejects a local recovery directory', () => {
    const fixture = makeFixture()
    expect(inspectDevUpgrade(fixture).recoveryDir).toBe(fixture.recoveryDir)
    expect(existsSync(fixture.recoveryDir)).toBe(false)
    expect(readdirSync(fixture.root).some(name => name.endsWith('-upgrade-control'))).toBe(false)
    expect(() => inspectDevUpgrade({ paths: fixture.paths, recoveryDir: fixture.recoveryDir })).toThrow(/mounted SMB or NFS/)
    expect(readFileSync(join(fixture.paths.appPath, 'binary'), 'utf8')).toBe('old-app')
  })

  test('keeps an accepted archive without allowing it to replace subsequent Dev work', async () => {
    const fixture = makeFixture()
    const fullBackup = { ...fixture, fullBackup: true }
    await upgradeDevWithRecovery(fullBackup)
    expect(readFileSync(join(fixture.paths.appPath, 'binary'), 'utf8')).toBe('new-app')
    expect(readFileSync(join(fixture.profileDir, 'package.json'), 'utf8')).toBe('new-graph')
    expect(readFileSync(join(fixture.paths.homeDir, 'conversation'), 'utf8')).toBe('original session')
    expect(readdirSync(fixture.root).some(name => name.startsWith('.omnimux-dev-candidate'))).toBe(false)
    expect(() => inspectDevUpgrade({ ...fixture, recoveryDir: fixture.recoveryDir + '-new' })).toThrow(/existing Dev upgrade/)
    acceptDevUpgrade(fixture)
    expect(existsSync(join(fixture.recoveryDir, 'appPath.tar'))).toBe(true)
    expect(() => inspectDevUpgrade(fixture)).toThrow(/already exists/)
    await expect(recoverDevFromArchive(fixture)).rejects.toThrow(/not the active Dev upgrade/)
  })

  test('restores interrupted publication, including files, permissions, hard links, symlinks, and xattrs', async () => {
    const fixture = makeFixture()
    const fullBackup = { ...fixture, fullBackup: true }
    const project = join(fixture.paths.homeDir, 'project')
    writeFileSync(project, 'original project')
    chmodSync(project, 0o751)
    symlinkSync('project', join(fixture.paths.homeDir, 'project-alias'))
    linkSync(project, join(fixture.paths.homeDir, 'project-hardlink'))
    expect(spawnSync('/usr/bin/xattr', ['-w', 'com.omnimux.test', 'metadata', project]).status).toBe(0)
    fixture.graph.verify = () => {
      expect(existsSync(fixture.paths.appPath)).toBe(false)
      throw new Error('injected publication failure')
    }
    await expect(upgradeDevWithRecovery(fullBackup)).rejects.toThrow(/injected publication failure/)

    rmSync(fixture.candidateApp, { recursive: true })
    writeFileSync(join(fixture.paths.userDataDir, 'preferences'), 'failed launch changed settings')
    let recoveryChecks = 0
    await recoverDevFromArchive({
      ...fixture,
      confirmStopped: () => {
        recoveryChecks++
        if (recoveryChecks === 3) {
          expect(existsSync(fixture.paths.appPath)).toBe(false)
          expect(readFileSync(join(fixture.profileDir, 'package.json'), 'utf8')).toBe('old-graph')
        }
      },
    })
    expect(recoveryChecks).toBe(3)
    await recoverDevFromArchive(fixture)
    expect(readFileSync(join(fixture.paths.appPath, 'binary'), 'utf8')).toBe('old-app')
    expect(readFileSync(join(fixture.profileDir, 'package.json'), 'utf8')).toBe('old-graph')
    expect(readFileSync(join(fixture.paths.userDataDir, 'preferences'), 'utf8')).toBe('original preferences')
    expect(lstatSync(project).mode & 0o777).toBe(0o751)
    expect(readlinkSync(join(fixture.paths.homeDir, 'project-alias'))).toBe('project')
    expect(lstatSync(join(fixture.paths.homeDir, 'project-hardlink')).ino).toBe(lstatSync(project).ino)
    expect(spawnSync('/usr/bin/xattr', ['-p', 'com.omnimux.test', project], { encoding: 'utf8' }).stdout.trim()).toBe('metadata')
  })

  test('leaves live state alone when NAS is unavailable before cutover', async () => {
    const fixture = makeFixture()
    const hooks = { ...fixture.hooks, requireNetworkMount: () => { throw new Error('synthetic NAS unavailable') } }
    await expect(upgradeDevWithRecovery({ ...fixture, hooks })).rejects.toThrow(/synthetic NAS unavailable/)
    expect(existsSync(fixture.recoveryDir)).toBe(false)
    expect(readFileSync(join(fixture.paths.appPath, 'binary'), 'utf8')).toBe('old-app')
    expect(readFileSync(join(fixture.profileDir, 'package.json'), 'utf8')).toBe('old-graph')
  })

  test('verifies and recovers sparse Chromium cache files', async () => {
    const fixture = makeFixture()
    const fullBackup = { ...fixture, fullBackup: true }
    const path = join(fixture.paths.userDataDir, 'chromium-cache')
    const offset = 2 * 1024 * 1024
    const tail = Buffer.from('cache payload')
    const descriptor = openSync(path, 'wx', 0o600)
    try {
      writeSync(descriptor, tail, 0, tail.length, offset)
    } finally {
      closeSync(descriptor)
    }
    const original = readFileSync(path)
    expect(original.length).toBe(offset + tail.length)
    await upgradeDevWithRecovery(fullBackup)
    writeFileSync(path, 'changed by the new process')
    await recoverDevFromArchive(fixture)
    expect(readFileSync(path).equals(original)).toBe(true)
    expect(lstatSync(path).mode & 0o777).toBe(0o600)
  })

  test.each([
    { archive: 'appPath.tar', fullBackup: true },
    { archive: 'homeDir.tar', fullBackup: false },
  ])('rejects a changed NAS $archive before replacing any live path', async ({ archive, fullBackup }) => {
    const fixture = makeFixture()
    let checks = 0
    const confirmStopped = () => {
      checks++
      if (checks === 3) writeFileSync(join(fixture.recoveryDir, archive), 'changed verified archive')
    }
    await expect(upgradeDevWithRecovery({ ...fixture, confirmStopped, fullBackup })).rejects.toThrow(/archive changed before cutover/)
    expect(readFileSync(join(fixture.paths.appPath, 'binary'), 'utf8')).toBe('old-app')
    expect(readFileSync(join(fixture.profileDir, 'package.json'), 'utf8')).toBe('old-graph')
  })

  test('rejects a corrupted archive before restoring any live path', async () => {
    const fixture = makeFixture()
    const fullBackup = { ...fixture, fullBackup: true }
    await upgradeDevWithRecovery(fullBackup)
    writeFileSync(join(fixture.recoveryDir, 'userDataDir.tar'), 'unreadable archive')
    await expect(recoverDevFromArchive(fixture)).rejects.toThrow(/archive checksum/)
    expect(readFileSync(join(fixture.paths.appPath, 'binary'), 'utf8')).toBe('new-app')
    expect(readFileSync(join(fixture.profileDir, 'package.json'), 'utf8')).toBe('new-graph')
  })

  test('a relaunch before full cutover cannot authorize a whole-profile restore', async () => {
    const fixture = makeFixture()
    const receipt = join(fixture.recoveryDir, 'receipt.json')
    await expect(upgradeDevWithRecovery({
      ...fixture,
      fullBackup: true,
      confirmStopped: () => {
        if (existsSync(receipt) && JSON.parse(readFileSync(receipt, 'utf8')).phase === 'switching') {
          throw new Error('Dev relaunched before full cutover')
        }
      },
    })).rejects.toThrow(/relaunched/)
    const project = join(fixture.paths.homeDir, 'later-project')
    writeFileSync(project, 'work after aborted full upgrade')
    await expect(recoverDevFromArchive(fixture)).rejects.toThrow(/not the active Dev upgrade/)
    expect(readFileSync(project, 'utf8')).toBe('work after aborted full upgrade')
    expect(readFileSync(join(fixture.paths.appPath, 'binary'), 'utf8')).toBe('old-app')
    expect(readFileSync(join(fixture.profileDir, 'package.json'), 'utf8')).toBe('old-graph')
    expect(existsSync(join(fixture.recoveryDir, 'appPath.tar'))).toBe(true)
    expect(inspectDevUpgrade({ ...fixture, recoveryDir: fixture.recoveryDir + '-next' }).recoveryDir)
      .toBe(fixture.recoveryDir + '-next')
  })
})

function writeDevHomeConfig(fixture: ReturnType<typeof makeFixture>) {
  const activeConfig = join(fixture.paths.homeDir, 'desktop-next.json')
  const homeLocation = join(fixture.paths.userDataDir, 'home')
  const lastHomeConfig = join(homeLocation, 'desktop-next-last-home.json')
  mkdirSync(homeLocation, { recursive: true })
  writeFileSync(activeConfig, '{"version":1,"active":"original"}', { mode: 0o600 })
  writeFileSync(lastHomeConfig, '{"home":"original dev home"}', { mode: 0o600 })
  return { activeConfig, homeLocation, lastHomeConfig }
}

function listArchiveMembers(batch: string, name: string) {
  const result = spawnSync('/usr/bin/tar', ['-t', '-f', join(batch, name)], { encoding: 'utf8' })
  expect(result.status, result.stderr).toBe(0)
  return result.stdout.trim().split('\n').map(member => member.replace(/\/$/, ''))
}

function expectOnlyReceipt(batch: string) {
  expect(readdirSync(batch)).toEqual(['receipt.json'])
}

function stagedApp(fixture: ReturnType<typeof makeFixture>) {
  const { id } = JSON.parse(readFileSync(join(fixture.recoveryDir, 'receipt.json'), 'utf8'))
  return join(fixture.root, '.omnimux-dev-cutover-' + id)
}

describe.skipIf(process.platform !== 'darwin')('macOS Dev scoped recovery', () => {
  test.each(['switching', 'recovering'])('blocks a relaunch during the last network write before %s', async phase => {
    const fixture = makeFixture()
    const receipt = join(fixture.recoveryDir, 'receipt.json')
    const confirmStopped = () => {
      if (existsSync(receipt) && JSON.parse(readFileSync(receipt, 'utf8')).phase === phase) {
        throw new Error('Dev relaunched during receipt write')
      }
    }
    if (phase === 'switching') {
      await expect(upgradeDevWithRecovery({ ...fixture, confirmStopped })).rejects.toThrow(/relaunched/)
      expect(readFileSync(join(fixture.paths.appPath, 'binary'), 'utf8')).toBe('old-app')
      expect(readFileSync(join(fixture.profileDir, 'package.json'), 'utf8')).toBe('old-graph')
      expectOnlyReceipt(fixture.recoveryDir)
    } else {
      await upgradeDevWithRecovery(fixture)
      await expect(recoverDevFromArchive({ ...fixture, confirmStopped })).rejects.toThrow(/relaunched/)
      expect(readFileSync(join(fixture.paths.appPath, 'binary'), 'utf8')).toBe('new-app')
      expect(readFileSync(join(fixture.profileDir, 'package.json'), 'utf8')).toBe('new-graph')
      await recoverDevFromArchive(fixture)
      expect(readFileSync(join(fixture.paths.appPath, 'binary'), 'utf8')).toBe('old-app')
      expectOnlyReceipt(fixture.recoveryDir)
    }
  })

  test('keeps the original App inode and archives only the managed data until acceptance', async () => {
    const fixture = makeFixture()
    const { homeLocation } = writeDevHomeConfig(fixture)
    writeFileSync(join(fixture.paths.homeDir, 'project'), 'project contents')
    writeFileSync(join(fixture.profileDir, 'cordis.patch.yml'), 'user plugin preferences')
    writeFileSync(join(fixture.paths.userDataDir, 'chromium-cache'), 'browser cache')
    writeFileSync(join(homeLocation, 'custom.json'), 'non-upgrade setting')
    writeFileSync(join(fixture.profileDir, 'node_modules', 'managed-file'), 'managed package')

    const { dev, ino } = lstatSync(fixture.paths.appPath)
    const binaryInode = lstatSync(join(fixture.paths.appPath, 'binary')).ino
    await upgradeDevWithRecovery(fixture)

    const previousApp = stagedApp(fixture)
    expect(lstatSync(previousApp)).toMatchObject({ dev, ino })
    expect(lstatSync(join(previousApp, 'binary')).ino).toBe(binaryInode)
    expect(readFileSync(join(previousApp, 'binary'), 'utf8')).toBe('old-app')
    expect(readFileSync(join(fixture.paths.appPath, 'binary'), 'utf8')).toBe('new-app')
    expect(readdirSync(fixture.recoveryDir).sort()).toEqual(['homeDir.tar', 'receipt.json', 'userDataDir.tar'])
    expect(listArchiveMembers(fixture.recoveryDir, 'homeDir.tar').sort()).toEqual([
      'desktop-next.json',
      ...MANAGED_GRAPH_ENTRIES.map(entry => 'profiles/omnimux/' + entry),
      'profiles/omnimux/node_modules/managed-file',
    ].sort())
    expect(listArchiveMembers(fixture.recoveryDir, 'userDataDir.tar')).toEqual(['home/desktop-next-last-home.json'])
    const receipt = JSON.parse(readFileSync(join(fixture.recoveryDir, 'receipt.json'), 'utf8'))
    expect(receipt).toMatchObject({ version: 2, phase: 'switched' })

    acceptDevUpgrade(fixture)
    expectOnlyReceipt(fixture.recoveryDir)
    expect(existsSync(previousApp)).toBe(false)
    expect(JSON.parse(readFileSync(join(fixture.recoveryDir, 'receipt.json'), 'utf8'))).toMatchObject({ phase: 'accepted' })
    acceptDevUpgrade(fixture)
    await expect(recoverDevFromArchive(fixture)).rejects.toThrow()
    expect(readFileSync(join(fixture.paths.appPath, 'binary'), 'utf8')).toBe('new-app')
  })

  test('restores scoped paths after publication while keeping later user data and unrelated settings', async () => {
    const fixture = makeFixture()
    const originalApp = lstatSync(fixture.paths.appPath)
    const { activeConfig, lastHomeConfig } = writeDevHomeConfig(fixture)
    const project = join(fixture.paths.homeDir, 'project')
    const preference = join(fixture.paths.userDataDir, 'preferences')
    const session = join(fixture.paths.homeDir, 'conversation')
    const patch = join(fixture.profileDir, 'cordis.patch.yml')
    const oldModule = join(fixture.profileDir, 'node_modules', 'old-module')
    const newModule = join(fixture.profileDir, 'node_modules', 'new-module')
    writeFileSync(oldModule, 'old module')
    writeFileSync(join(fixture.graph.candidateDir, 'node_modules', 'new-module'), 'new module')
    writeFileSync(project, 'old project')
    writeFileSync(patch, 'original patch')

    const upgrade = {
      ...fixture,
      writeConfiguration: () => {
        expect(existsSync(fixture.paths.appPath)).toBe(false)
        writeFileSync(activeConfig, '{"version":1,"active":"changed"}')
        writeFileSync(lastHomeConfig, '{"home":"new dev home"}')
      },
    }
    await upgradeDevWithRecovery(upgrade)
    expect(existsSync(newModule)).toBe(true)
    expect(readFileSync(activeConfig, 'utf8')).toBe('{"version":1,"active":"changed"}')
    expect(readFileSync(lastHomeConfig, 'utf8')).toBe('{"home":"new dev home"}')
    writeFileSync(project, 'latest project')
    writeFileSync(session, 'latest conversation')
    writeFileSync(preference, 'latest preferences')
    writeFileSync(patch, 'later patch')

    const previousApp = stagedApp(fixture)
    expect(lstatSync(previousApp).ino).toBe(originalApp.ino)

    await recoverDevFromArchive(fixture)
    expect(lstatSync(fixture.paths.appPath)).toMatchObject({ dev: originalApp.dev, ino: originalApp.ino })
    expect(existsSync(previousApp)).toBe(false)
    expect(readFileSync(join(fixture.paths.appPath, 'binary'), 'utf8')).toBe('old-app')
    expect(readFileSync(join(fixture.profileDir, 'package.json'), 'utf8')).toBe('old-graph')
    expect(readFileSync(oldModule, 'utf8')).toBe('old module')
    expect(existsSync(newModule)).toBe(false)
    expect(readFileSync(activeConfig, 'utf8')).toBe('{"version":1,"active":"original"}')
    expect(readFileSync(lastHomeConfig, 'utf8')).toBe('{"home":"original dev home"}')
    expect(readFileSync(project, 'utf8')).toBe('latest project')
    expect(readFileSync(session, 'utf8')).toBe('latest conversation')
    expect(readFileSync(preference, 'utf8')).toBe('latest preferences')
    expect(readFileSync(patch, 'utf8')).toBe('later patch')
    expectOnlyReceipt(fixture.recoveryDir)
    expect(JSON.parse(readFileSync(join(fixture.recoveryDir, 'receipt.json'), 'utf8'))).toMatchObject({ phase: 'restored' })
    await recoverDevFromArchive(fixture)
  })

  test('restores interruptions and removes managed paths that were originally absent', async () => {
    const fixture = makeFixture()
    const originalApp = lstatSync(fixture.paths.appPath)
    const packagePath = join(fixture.profileDir, 'package.json')
    const activeConfig = join(fixture.paths.homeDir, 'desktop-next.json')
    const location = join(fixture.paths.userDataDir, 'home')
    const lastHomeConfig = join(location, 'desktop-next-last-home.json')
    rmSync(packagePath)
    const upgrade = {
      ...fixture,
      writeConfiguration: () => {
        expect(existsSync(fixture.paths.appPath)).toBe(false)
        expect(readFileSync(packagePath, 'utf8')).toBe('new-graph')
        mkdirSync(location, { recursive: true })
        writeFileSync(lastHomeConfig, '{"home":"new dev home"}', { mode: 0o600 })
        writeFileSync(activeConfig, '{"version":1,"active":"new"}', { mode: 0o600 })
        throw new Error('injected configuration publication failure')
      },
    }
    await expect(upgradeDevWithRecovery(upgrade)).rejects.toThrow(/injected configuration publication failure/)
    expect(existsSync(fixture.paths.appPath)).toBe(false)
    const laterSetting = join(location, 'later.json')
    writeFileSync(laterSetting, '{"changed":true}')

    const previousApp = stagedApp(fixture)
    expect(lstatSync(previousApp).ino).toBe(originalApp.ino)

    await recoverDevFromArchive(fixture)
    expect(lstatSync(fixture.paths.appPath)).toMatchObject({ dev: originalApp.dev, ino: originalApp.ino })
    expect(existsSync(previousApp)).toBe(false)
    expect(existsSync(activeConfig)).toBe(false)
    expect(existsSync(lastHomeConfig)).toBe(false)
    expect(existsSync(packagePath)).toBe(false)
    expect(readFileSync(laterSetting, 'utf8')).toBe('{"changed":true}')
    expect(readFileSync(join(fixture.paths.appPath, 'binary'), 'utf8')).toBe('old-app')
    expectOnlyReceipt(fixture.recoveryDir)
  })

  test('cleans scoped archives when validation fails before the first live change', async () => {
    const fixture = makeFixture()
    const archive = join(fixture.recoveryDir, 'homeDir.tar')
    await expect(upgradeDevWithRecovery({
      ...fixture,
      confirmStopped: () => {
        if (existsSync(archive)) throw new Error('injected before cutover')
      },
    })).rejects.toThrow(/injected before cutover/)
    expect(existsSync(fixture.recoveryDir) ? readdirSync(fixture.recoveryDir).filter(name => name !== 'receipt.json') : []).toEqual([])
    expect(readdirSync(fixture.root).filter(name => name.startsWith('.omnimux-dev-cutover-'))).toEqual([])
    expect(readFileSync(join(fixture.paths.appPath, 'binary'), 'utf8')).toBe('old-app')
    expect(readFileSync(join(fixture.profileDir, 'package.json'), 'utf8')).toBe('old-graph')
    expect(inspectDevUpgrade({ ...fixture, recoveryDir: fixture.recoveryDir + '-next' }).recoveryDir)
      .toBe(fixture.recoveryDir + '-next')
  })

  test('refuses a symlinked configuration parent before upgrading or recovering', async () => {
    const fixture = makeFixture()
    const location = join(fixture.paths.userDataDir, 'home')
    const external = join(fixture.root, 'outside-user-data')
    const externalFile = join(external, 'desktop-next-last-home.json')
    mkdirSync(external)
    writeFileSync(externalFile, '{"home":"outside data"}', { mode: 0o600 })
    symlinkSync(external, location)

    await expect(upgradeDevWithRecovery(fixture)).rejects.toThrow()
    expect(existsSync(join(fixture.recoveryDir, 'homeDir.tar'))).toBe(false)
    expect(readFileSync(join(fixture.paths.appPath, 'binary'), 'utf8')).toBe('old-app')
    expect(readFileSync(externalFile, 'utf8')).toBe('{"home":"outside data"}')
    rmSync(location)
    await upgradeDevWithRecovery(fixture)

    symlinkSync(external, location)
    await expect(recoverDevFromArchive(fixture)).rejects.toThrow()
    expect(readFileSync(join(fixture.paths.appPath, 'binary'), 'utf8')).toBe('new-app')
    expect(readFileSync(join(fixture.profileDir, 'package.json'), 'utf8')).toBe('new-graph')
    expect(readFileSync(externalFile, 'utf8')).toBe('{"home":"outside data"}')
  })

  test('cleans both scoped archives if publishing the local transaction record fails', async () => {
    const fixture = makeFixture()
    const control = fixture.paths.homeDir + '-upgrade-control'
    const blocked = join(control, 'active.json')
    await expect(upgradeDevWithRecovery({
      ...fixture,
      confirmStopped: () => {
        if (existsSync(join(fixture.recoveryDir, 'homeDir.tar'))) {
          rmSync(blocked, { force: true })
          mkdirSync(blocked)
        }
      },
    })).rejects.toThrow()
    expectOnlyReceipt(fixture.recoveryDir)
    expect(lstatSync(blocked).isDirectory()).toBe(true)
    expect(readdirSync(control).filter(name => name.endsWith('.partial'))).toEqual([])
    expect(readFileSync(join(fixture.paths.appPath, 'binary'), 'utf8')).toBe('old-app')
    expect(readFileSync(join(fixture.profileDir, 'package.json'), 'utf8')).toBe('old-graph')
  })

  test('leaves the new installation untouched when a scoped archive is corrupted', async () => {
    const fixture = makeFixture()
    const { activeConfig } = writeDevHomeConfig(fixture)
    await upgradeDevWithRecovery(fixture)
    const archive = join(fixture.recoveryDir, 'homeDir.tar')
    const archiveBytes = readFileSync(archive)
    writeFileSync(archive, 'corrupted archive')
    writeFileSync(activeConfig, '{"version":1,"active":"later"}')

    await expect(recoverDevFromArchive(fixture)).rejects.toThrow(/archive checksum/)
    expect(readFileSync(join(fixture.paths.appPath, 'binary'), 'utf8')).toBe('new-app')
    expect(readFileSync(join(fixture.profileDir, 'package.json'), 'utf8')).toBe('new-graph')
    expect(readFileSync(activeConfig, 'utf8')).toBe('{"version":1,"active":"later"}')
    writeFileSync(archive, archiveBytes)

    await recoverDevFromArchive(fixture)
    expect(readFileSync(activeConfig, 'utf8')).toBe('{"version":1,"active":"original"}')
  })

  test.each(['damaged', 'substituted'])('refuses a %s staged App before modifying the new installation', async damage => {
    const fixture = makeFixture()
    writeDevHomeConfig(fixture)
    await upgradeDevWithRecovery(fixture)
    const previousApp = stagedApp(fixture)
    const originalApp = lstatSync(previousApp)
    const newApp = lstatSync(fixture.paths.appPath)
    const movedApp = join(fixture.root, 'moved-original')
    const binary = join(previousApp, 'binary')

    if (damage === 'damaged') {
      writeFileSync(binary, 'bad-app')
      expect(lstatSync(previousApp).ino).toBe(originalApp.ino)
    } else {
      renameSync(previousApp, movedApp)
      cpSync(movedApp, previousApp, { recursive: true, preserveTimestamps: true })
      expect(readFileSync(binary, 'utf8')).toBe('old-app')
      expect(lstatSync(previousApp).ino).not.toBe(originalApp.ino)
    }

    await expect(recoverDevFromArchive(fixture)).rejects.toThrow()
    expect(lstatSync(fixture.paths.appPath).ino).toBe(newApp.ino)
    expect(readFileSync(join(fixture.paths.appPath, 'binary'), 'utf8')).toBe('new-app')
    expect(readFileSync(join(fixture.profileDir, 'package.json'), 'utf8')).toBe('new-graph')
    expect(existsSync(join(fixture.recoveryDir, 'homeDir.tar'))).toBe(true)

    if (damage === 'damaged') {
      writeFileSync(binary, 'old-app')
    } else {
      rmSync(previousApp, { recursive: true })
      renameSync(movedApp, previousApp)
    }
    await recoverDevFromArchive(fixture)
    expect(lstatSync(fixture.paths.appPath).ino).toBe(originalApp.ino)
    expect(existsSync(previousApp)).toBe(false)
    expectOnlyReceipt(fixture.recoveryDir)
  })

  test('refuses to treat a scoped archive as a full backup', async () => {
    const fixture = makeFixture()
    writeDevHomeConfig(fixture)
    const receiptFile = join(fixture.recoveryDir, 'receipt.json')
    await upgradeDevWithRecovery(fixture)
    const rawReceipt = readFileSync(receiptFile, 'utf8')
    const receipt = JSON.parse(rawReceipt)
    expect(receipt.version).toBe(2)
    writeFileSync(receiptFile, JSON.stringify({ ...receipt, version: 1 }))
    writeFileSync(join(fixture.paths.homeDir, 'conversation'), 'later session')

    await expect(recoverDevFromArchive(fixture)).rejects.toThrow()
    expect(readFileSync(join(fixture.paths.appPath, 'binary'), 'utf8')).toBe('new-app')
    expect(readFileSync(join(fixture.paths.homeDir, 'conversation'), 'utf8')).toBe('later session')
    writeFileSync(receiptFile, rawReceipt)
    await recoverDevFromArchive(fixture)
    expect(readFileSync(join(fixture.paths.homeDir, 'conversation'), 'utf8')).toBe('later session')
  })

  test('refuses a forged completion before releasing the active rollback files', async () => {
    const fixture = makeFixture()
    await upgradeDevWithRecovery(fixture)
    const receiptFile = join(fixture.recoveryDir, 'receipt.json')
    const rawReceipt = readFileSync(receiptFile, 'utf8')
    const receipt = JSON.parse(rawReceipt)
    writeFileSync(receiptFile, JSON.stringify({ ...receipt, phase: 'restored' }))
    await expect(recoverDevFromArchive(fixture)).rejects.toThrow()
    expect(existsSync(join(fixture.recoveryDir, 'homeDir.tar'))).toBe(true)
    expect(readFileSync(join(fixture.paths.appPath, 'binary'), 'utf8')).toBe('new-app')
    writeFileSync(receiptFile, rawReceipt)
    await recoverDevFromArchive(fixture)
    expect(readFileSync(join(fixture.paths.appPath, 'binary'), 'utf8')).toBe('old-app')
    expectOnlyReceipt(fixture.recoveryDir)
  })

  test('allows cleanup after termination during preparation without replacing live files', async () => {
    const fixture = makeFixture()
    const active = join(fixture.paths.homeDir + '-upgrade-control', 'active.json')
    const receipt = join(fixture.recoveryDir, 'receipt.json')
    let pending = ''
    let record = ''
    await expect(upgradeDevWithRecovery({
      ...fixture,
      confirmStopped: () => {
        if (existsSync(join(fixture.recoveryDir, 'homeDir.tar'))) {
          pending = readFileSync(active, 'utf8')
          record = readFileSync(receipt, 'utf8')
          throw new Error('simulated archive interruption')
        }
      },
    })).rejects.toThrow(/simulated archive interruption/)
    // Replay the durable state left when the process cannot run its exception handler.
    expect(JSON.parse(pending).phase).toBe('prepared')
    writeFileSync(active, pending)
    writeFileSync(receipt, record)
    writeFileSync(join(fixture.recoveryDir, 'homeDir.tar'), 'one complete archive')
    writeFileSync(join(fixture.recoveryDir, 'userDataDir.tar.partial'), 'interrupted')
    const profile = join(fixture.profileDir, 'package.json')
    const original = lstatSync(profile)
    await recoverDevFromArchive(fixture)
    expect(lstatSync(profile).ino).toBe(original.ino)
    expect(readFileSync(join(fixture.paths.appPath, 'binary'), 'utf8')).toBe('old-app')
    expect(existsSync(active)).toBe(false)
    expectOnlyReceipt(fixture.recoveryDir)
    await recoverDevFromArchive(fixture)
  })

  test.each(['recovering', 'restored'])('checks original contents after the final App rename while %s', async phase => {
    const fixture = makeFixture()
    await upgradeDevWithRecovery(fixture)
    const previous = stagedApp(fixture)
    await expect(recoverDevFromArchive({
      ...fixture,
      confirmStopped: () => {
        if (!existsSync(fixture.paths.appPath) && readFileSync(join(fixture.profileDir, 'package.json'), 'utf8') === 'old-graph') {
          throw new Error('interrupted recovery')
        }
      },
    })).rejects.toThrow(/interrupted recovery/)
    renameSync(previous, fixture.paths.appPath)
    const active = join(fixture.paths.homeDir + '-upgrade-control', 'active.json')
    const local = JSON.parse(readFileSync(active, 'utf8'))
    expect(local.phase).toBe('recovering')
    if (phase === 'restored') writeFileSync(active, JSON.stringify({ ...local, phase }))
    const binary = join(fixture.paths.appPath, 'binary')
    writeFileSync(binary, 'modified')
    await expect(recoverDevFromArchive(fixture)).rejects.toThrow(/content changed/)
    expect(existsSync(join(fixture.recoveryDir, 'homeDir.tar'))).toBe(true)
    writeFileSync(binary, 'old-app')
    await recoverDevFromArchive(fixture)
    expectOnlyReceipt(fixture.recoveryDir)
  })
})
