/** Local macOS Dev cutover. All archives are written directly to the recovery share. */

import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  accessSync,
  constants,
  createReadStream,
  closeSync,
  fchmodSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readlinkSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statfsSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { list as listTar } from 'tar'
import { acquireDesktopDataOperationLock } from './desktop-data-operation-lock.ts'
import { MANAGED_GRAPH_ENTRIES } from './managed-profile.ts'

const ROOT_KEYS = ['appPath', 'homeDir', 'userDataDir'] as const
const MANAGED_ROOTS = ['homeDir', 'userDataDir'] as const
export const DEV_ACTIVE_PROFILE_FILE = 'desktop-next.json'
export const DEV_LAST_HOME_FILE = 'desktop-next-last-home.json'
const PROFILE = join('profiles', 'omnimux')
const MANAGED_FILES = {
  homeDir: [...MANAGED_GRAPH_ENTRIES.map(name => join(PROFILE, name)), DEV_ACTIVE_PROFILE_FILE],
  userDataDir: [join('home', DEV_LAST_HOME_FILE)],
}
const ARCHIVE_OPTIONS = ['--acls', '--xattrs', '--mac-metadata']
const HASH = /^[a-f0-9]{64}$/

type RootKey = (typeof ROOT_KEYS)[number]
type Phase = 'prepared' | 'switching' | 'switched' | 'recovering' | 'restored' | 'accepted'

export interface DevUpgradePaths {
  readonly appPath: string
  readonly homeDir: string
  readonly userDataDir: string
}

interface TransactionHooks {
  readonly requireNetworkMount?: (path: string) => void
  readonly verifyApp?: (path: string) => void
}

export interface DevRecoveryOptions {
  readonly paths: DevUpgradePaths
  readonly recoveryDir: string
  /** Fixtures can exercise real file I/O without a real network share or signed App. */
  readonly hooks?: TransactionHooks
}

interface DevUpgradeOptions extends DevRecoveryOptions {
  readonly fullBackup?: boolean
  readonly writeConfiguration?: () => void
  readonly candidateApp: string
  readonly profileDir: string
  readonly graph: {
    readonly candidateDir: string
    readonly entries: readonly string[]
    readonly verify: (profileDir: string) => void
  }
  readonly confirmStopped: () => void
}

interface DevRollbackOptions extends DevRecoveryOptions {
  readonly confirmStopped: () => void
}

interface ArchiveReceipt {
  readonly root: RootKey
  readonly sha256: string
  readonly content: string
}

interface Receipt {
  /** v1 restores whole roots. v2 restores only the fixed installation write set. */
  readonly version: 1 | 2
  readonly id: string
  readonly paths: DevUpgradePaths
  readonly phase: Phase
  readonly archives: readonly ArchiveReceipt[]
  readonly originalApp?: { readonly identity: string; readonly content: string }
}

interface ActiveTransaction {
  readonly id: string
  readonly recoveryDir: string
  readonly managedDigest?: string
  readonly phase?: Phase
}

interface TreeEntry {
  readonly path: string
  readonly kind: 'directory' | 'file' | 'link'
  readonly mode: number
  readonly value: string
  readonly inode: string
}

function physicalDirectory(path: string): number {
  if (!isAbsolute(path) || path !== resolve(path) || realpathSync(path) !== path) {
    throw new Error('Expected a canonical physical directory: ' + path)
  }
  const info = lstatSync(path)
  if (!info.isDirectory()) throw new Error('Expected a directory: ' + path)
  return info.dev
}

function inside(root: string, path: string): boolean {
  const tail = relative(root, path)
  return tail === '' || (tail !== '..' && !tail.startsWith('..' + sep) && !isAbsolute(tail))
}

function requireNetworkMount(path: string): void {
  const mounts = spawnSync('/sbin/mount', ['-t', 'smbfs,nfs'], { encoding: 'utf8' })
  if (mounts.status !== 0) throw new Error('Could not inspect mounted recovery volumes')
  const match = mounts.stdout.split('\n').some(line => {
    const mount = / on (.+) \((?:smbfs|nfs)(?:,|\))/.exec(line)?.[1]
    return mount !== undefined && inside(mount, path) && lstatSync(mount).dev === lstatSync(path).dev
  })
  if (!match) throw new Error('Recovery directory must be on a mounted SMB or NFS volume')
}

function validatePaths(options: DevRecoveryOptions, liveRequired: boolean): number {
  const { paths, recoveryDir } = options
  if (process.platform !== 'darwin' && !options.hooks?.requireNetworkMount) {
    throw new Error('Dev recovery is available on macOS')
  }
  const parent = dirname(recoveryDir)
  if (recoveryDir === parent || !isAbsolute(recoveryDir) || recoveryDir !== resolve(recoveryDir) ||
      basename(recoveryDir).startsWith('.')) {
    throw new Error('Recovery directory must be an absolute, named child directory')
  }
  const recoveryDevice = physicalDirectory(parent)
  const checkMount = options.hooks?.requireNetworkMount ?? requireNetworkMount
  checkMount(parent)
  const targets = ROOT_KEYS.map(key => paths[key])
  for (const [index, target] of targets.entries()) {
    const targetInfo = lstatSync(target, { throwIfNoEntry: false })
    const targetDevice = physicalDirectory(dirname(target))
    if (targetInfo !== undefined || liveRequired) physicalDirectory(target)
    if (targetInfo && targetInfo.dev !== targetDevice) throw new Error('Dev target must share its parent filesystem')
    if (!options.hooks?.requireNetworkMount && targetDevice === recoveryDevice) {
      throw new Error('Dev installation and recovery share must be on different filesystems')
    }
    if (inside(target, recoveryDir) || inside(recoveryDir, target) ||
        targets.slice(index + 1).some(other => inside(target, other) || inside(other, target))) {
      throw new Error('Dev paths and recovery directory must be independent')
    }
  }
  if (!paths.appPath.endsWith('.app')) throw new Error('Dev application path must end in .app')
  accessSync(parent, constants.W_OK | constants.X_OK)
  return recoveryDevice
}

function assertNewRecoveryDirectory(recoveryDir: string): void {
  if (lstatSync(recoveryDir, { throwIfNoEntry: false })) throw new Error('Recovery directory already exists')
}

function controlPath(paths: DevUpgradePaths): string {
  return join(dirname(paths.homeDir), basename(paths.homeDir) + '-upgrade-control')
}

function activePath(paths: DevUpgradePaths): string {
  return join(controlPath(paths), 'active.json')
}

function readJson(path: string): unknown {
  const info = lstatSync(path)
  if (realpathSync(path) !== path || !info.isFile() || info.size > 16_384) throw new Error('Unsafe transaction record')
  return JSON.parse(readFileSync(path, 'utf8')) as unknown
}

function readActive(paths: DevUpgradePaths): ActiveTransaction | undefined {
  const path = activePath(paths)
  if (!lstatSync(path, { throwIfNoEntry: false })) return undefined
  const result = readJson(path) as Partial<ActiveTransaction> | null
  if (!result || typeof result.id !== 'string' || typeof result.recoveryDir !== 'string') {
    throw new Error('Invalid Dev transaction record')
  }
  return { id: result.id, recoveryDir: result.recoveryDir, managedDigest: result.managedDigest, phase: result.phase }
}

function requireNoActiveTransaction(paths: DevUpgradePaths): void {
  if (readActive(paths)) throw new Error('An existing Dev upgrade requires acceptance or recovery')
}

function syncFile(path: string): void {
  const descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    fsyncSync(descriptor)
  } finally {
    closeSync(descriptor)
  }
}

function writeRecord(path: string, value: unknown): void {
  const temporary = join(dirname(path), '.' + randomUUID() + '.partial')
  const descriptor = openSync(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600)
  try {
    try {
      writeFileSync(descriptor, JSON.stringify(value) + '\n')
      fsyncSync(descriptor)
    } finally {
      closeSync(descriptor)
    }
    renameSync(temporary, path)
  } catch (error) {
    rmSync(temporary, { force: true })
    throw error
  }
  syncFile(dirname(path))
}

function receiptPath(options: DevRecoveryOptions): string {
  return join(options.recoveryDir, 'receipt.json')
}

function assertBatch(options: DevRecoveryOptions, device: number): void {
  const info = lstatSync(options.recoveryDir)
  if (physicalDirectory(options.recoveryDir) !== device || (info.mode & 0o077) !== 0) {
    throw new Error('Recovery directory must stay private and on its original NAS volume')
  }
}

function setPhase(options: DevRecoveryOptions, device: number, receipt: Receipt, phase: Phase): Receipt {
  const next: Receipt = { ...receipt, phase }
  assertBatch(options, device)
  // During preparation the NAS must have a readable receipt before we bind
  // the local record to it. After cutover the local decision takes precedence.
  const preparing = phase === 'prepared' || phase === 'switching'
  if (preparing) writeRecord(receiptPath(options), next)
  if (receipt.version === 2) {
    writeRecord(activePath(options.paths), {
      id: receipt.id, recoveryDir: options.recoveryDir, managedDigest: managedDigest(receipt), phase,
    })
  }
  if (!preparing) writeRecord(receiptPath(options), next)
  return next
}

function readReceipt(options: DevRecoveryOptions, device: number): Receipt {
  assertBatch(options, device)
  const result = readJson(receiptPath(options)) as Partial<Receipt> | null
  const noArchives = result?.version === 2 && (result.phase === 'prepared' || result.phase === 'restored') &&
    result.archives?.length === 0
  const expected = noArchives ? [] : result?.version === 2 ? MANAGED_ROOTS : ROOT_KEYS
  if (!result || (result.version !== 1 && result.version !== 2) || typeof result.id !== 'string' || !result.paths ||
      (result.version === 2 && (!/^[0-9a-f-]{36}$/.test(result.id) || !result.originalApp ||
        !HASH.test(result.originalApp.content) || typeof result.originalApp.identity !== 'string')) ||
      !result.phase || !['prepared', 'switching', 'switched', 'recovering', 'restored', 'accepted'].includes(result.phase) ||
      ROOT_KEYS.some(key => result.paths?.[key] !== options.paths[key]) || !Array.isArray(result.archives) ||
      result.archives.length !== expected.length || expected.some(key => !result.archives?.some((entry: ArchiveReceipt) =>
        entry?.root === key && HASH.test(entry.sha256) && HASH.test(entry.content)))) {
    throw new Error('Invalid recovery receipt or Dev target mismatch')
  }
  return result as Receipt
}

// Bind the restore scope and the archive checksums to the local transaction.
// Existing full-backup transactions have no managed digest.
function managedDigest(receipt: Receipt): string | undefined {
  if (receipt.version === 1) return undefined
  return createHash('sha256').update(JSON.stringify([receipt.originalApp, receipt.archives])).digest('hex')
}

function requireActiveBatch(options: DevRecoveryOptions, receipt: Receipt): Phase {
  const current = readActive(options.paths)
  // The verified checksums may have reached the NAS just before the local
  // switch record. The prepared record may only cancel, never restore data.
  const bound = current?.phase === 'prepared' ? { ...receipt, archives: [] } : receipt
  if (current?.id !== receipt.id || current.recoveryDir !== options.recoveryDir ||
      current.managedDigest !== managedDigest(bound)) {
    throw new Error('Recovery batch is not the active Dev upgrade')
  }
  if (receipt.version === 1) return receipt.phase
  if (!current.phase || (['accepted', 'restored'].includes(receipt.phase) && current.phase !== receipt.phase)) {
    throw new Error('Recovery decision differs from the active Dev upgrade')
  }
  return current.phase
}

function run(command: string, args: readonly string[]): void {
  const result = spawnSync(command, args, { stdio: 'ignore' })
  if (result.status !== 0) throw new Error(basename(command) + ' failed', { cause: result.error })
}

function verifyApp(path: string): void {
  run('/usr/bin/codesign', ['--verify', '--deep', '--strict', path])
}

function readPhysicalFile(path: string) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  return createReadStream(path, { fd })
}

async function fileHash(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const bytes of readPhysicalFile(path)) hash.update(bytes as Buffer)
  return hash.digest('hex')
}

// An absent member is intentional: rollback must remove the file created by the
// upgrade. Parent links must never redirect a scoped read or replacement.
function existingMembers(root: string, members: readonly string[]): string[] {
  const device = physicalDirectory(root)
  return members.filter(name => {
    const path = join(root, name)
    const parent = dirname(path)
    if (!lstatSync(parent, { throwIfNoEntry: false })) return false
    if (physicalDirectory(parent) !== device) throw new Error('Managed directory crosses a filesystem boundary')
    const info = lstatSync(path, { throwIfNoEntry: false })
    if (!info) return false
    const directory = basename(name) === 'node_modules' || basename(name) === '.materialize-snapshots'
    if (info.dev !== device || (directory ? !info.isDirectory() : !info.isFile())) {
      throw new Error('Expected a physical managed entry: ' + name)
    }
    return true
  })
}

async function readTree(root: string, members?: readonly string[], rootName = basename(root)): Promise<Map<string, TreeEntry>> {
  const entries = new Map<string, TreeEntry>()
  const files = new Map<string, string>()
  async function visit(path: string, name: string): Promise<void> {
    const info = lstatSync(path)
    const mode = info.mode & 0o7777
    const inode = String(info.dev) + ':' + String(info.ino)
    if (info.isDirectory()) {
      entries.set(name, { path: name, kind: 'directory', mode, value: '', inode })
      for (const child of readdirSync(path).sort()) await visit(join(path, child), name + '/' + child)
    } else if (info.isSymbolicLink()) {
      entries.set(name, { path: name, kind: 'link', mode, value: readlinkSync(path), inode })
    } else if (info.isFile()) {
      const value = files.get(inode) ?? await fileHash(path)
      if (info.nlink > 1) files.set(inode, value)
      entries.set(name, { path: name, kind: 'file', mode, value, inode })
    } else {
      throw new Error('Dev data contains a file type that cannot be restored')
    }
  }
  if (members) {
    for (const name of existingMembers(root, members)) await visit(join(root, name), name)
  } else {
    await visit(root, rootName)
  }
  return entries
}

function treeHash(entries: Map<string, TreeEntry>): string {
  const hash = createHash('sha256')
  for (const path of [...entries.keys()].sort()) {
    const entry = entries.get(path)!
    hash.update(JSON.stringify([entry.path, entry.kind, entry.mode, entry.value]) + '\n')
  }
  return hash.digest('hex')
}

function archivePath(options: DevRecoveryOptions, root: RootKey): string {
  return join(options.recoveryDir, root + '.tar')
}

async function verifyArchive(path: string, tree: Map<string, TreeEntry>): Promise<string> {
  // A first installation can have neither launch record. node-tar rejects
  // archives without a header, so check the empty tar end markers directly.
  if (!tree.size) {
    const hash = createHash('sha256')
    let size = 0
    for await (const chunk of readPhysicalFile(path)) {
      const block = chunk as Buffer
      if (block.some(byte => byte !== 0)) throw new Error('Unexpected data in an empty recovery archive')
      hash.update(block)
      size += block.length
    }
    if (size < 1024 || size % 512 !== 0) throw new Error('Incomplete empty recovery archive')
    return hash.digest('hex')
  }
  const seen = new Set<string>()
  const metadata = new Set<string>()
  const archiveHash = createHash('sha256')
  await new Promise<void>((resolveArchive, reject) => {
    const input = readPhysicalFile(path)
    const failVerification = (error: Error) => {
      reject(error)
      input.destroy()
    }
    const parser = listTar({
      strict: true,
      onReadEntry: entry => {
        const name = entry.path.replace(/\/$/, '')
        const expected = tree.get(name)
        if (!expected && entry.type === 'File' && basename(name).startsWith('._')) {
          const base = basename(name).slice(2)
          const target = dirname(name) === '.' ? base : dirname(name) + '/' + base
          if (tree.has(target) && !metadata.has(name)) {
            metadata.add(name)
            return
          }
        }
        if (!expected || seen.has(name) || entry.mode === undefined || (entry.mode & 0o7777) !== expected.mode) {
          failVerification(new Error('Recovery archive path or permissions do not match the Dev installation'))
          return
        }
        seen.add(name)
        if (expected.kind === 'directory' && entry.type === 'Directory') return
        if (expected.kind === 'link' && entry.type === 'SymbolicLink' && entry.linkpath === expected.value) return
        if (expected.kind === 'file' && entry.type === 'Link' && entry.linkpath &&
            tree.get(entry.linkpath)?.inode === expected.inode) return
        if (expected.kind === 'file' && entry.type === 'File') {
          const hash = createHash('sha256')
          entry.on('data', (bytes: Buffer) => hash.update(bytes))
          entry.on('end', () => {
            if (hash.digest('hex') !== expected.value) failVerification(new Error('Recovery archive file verification failed'))
          })
          return
        }
        failVerification(new Error('Recovery archive entry type does not match the Dev installation'))
      },
    })
    input.on('data', bytes => archiveHash.update(bytes))
    input.once('error', reject)
    parser.once('error', failVerification)
    parser.once('end', () => {
      if (seen.size !== tree.size) reject(new Error('Recovery archive is incomplete'))
      else resolveArchive()
    })
    input.pipe(parser)
  })
  return archiveHash.digest('hex')
}

function archiveIdentity(path: string): string {
  // SMB refreshes cached modification times when a closed write is next opened for reading.
  const descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const info = fstatSync(descriptor, { bigint: true })
    if (!info.isFile()) throw new Error('Recovery archive is not a physical file')
    return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':')
  } finally {
    closeSync(descriptor)
  }
}

function scopedMembers(version: Receipt['version'], root: RootKey): readonly string[] | undefined {
  return version === 2 && root !== 'appPath' ? MANAGED_FILES[root] : undefined
}

async function capture(options: DevRecoveryOptions, device: number, root: RootKey, version: Receipt['version']): Promise<ArchiveReceipt> {
  assertBatch(options, device)
  const source = options.paths[root]
  const members = scopedMembers(version, root)
  const names = members ? existingMembers(source, members) : [basename(source)]
  const archive = archivePath(options, root)
  const temporary = archive + '.partial'
  const descriptor = openSync(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600)
  try {
    if (fstatSync(descriptor).dev !== device) throw new Error('Recovery archive is outside its NAS volume')
    // Archive logical file bytes. The streaming verifier expects ordinary PAX
    // members, while libarchive otherwise substitutes GNU sparse paths.
    const tar = spawnSync('/usr/bin/tar', [
      '-c', '--format=pax', '--no-read-sparse', ...ARCHIVE_OPTIONS, '-f', '-',
      '-C', members ? source : dirname(source), ...(names.length ? ['--', ...names] : ['-T', '/dev/null']),
    ], {
      stdio: ['ignore', descriptor, 'ignore'],
    })
    if (tar.status !== 0) throw new Error(`Could not archive stopped Dev on NAS (${root}, ${tar.signal ?? tar.status})`, { cause: tar.error })
    fchmodSync(descriptor, 0o600)
    fsyncSync(descriptor)
  } finally {
    closeSync(descriptor)
  }
  const tree = await readTree(source, members)
  const original = archiveIdentity(temporary)
  const sha256 = await verifyArchive(temporary, tree)
  if (archiveIdentity(temporary) !== original) throw new Error('Recovery archive changed during verification')
  assertBatch(options, device)
  renameSync(temporary, archive)
  syncFile(options.recoveryDir)
  return { root, sha256, content: treeHash(tree) }
}

function acquireUpgradeLock(paths: DevUpgradePaths, operation: string) {
  const directory = controlPath(paths)
  if (lstatSync(directory, { throwIfNoEntry: false })) physicalDirectory(directory)
  return acquireDesktopDataOperationLock(directory, operation)
}

function lock<T>(paths: DevUpgradePaths, operation: string, task: () => T): T {
  const lease = acquireUpgradeLock(paths, operation)
  try {
    return task()
  } finally {
    lease.release()
  }
}

async function lockAsync<T>(paths: DevUpgradePaths, operation: string, task: () => Promise<T>): Promise<T> {
  const lease = acquireUpgradeLock(paths, operation)
  try {
    return await task()
  } finally {
    lease.release()
  }
}

function ensureProfileGraph(options: DevUpgradeOptions): void {
  const { paths, profileDir, graph } = options
  if (profileDir !== join(paths.homeDir, 'profiles', 'omnimux') || graph.entries.length !== MANAGED_GRAPH_ENTRIES.length ||
      MANAGED_GRAPH_ENTRIES.some(name => !graph.entries.includes(name)) ||
      ROOT_KEYS.some(key => inside(paths[key], graph.candidateDir) || inside(graph.candidateDir, paths[key]))) {
    throw new Error('Refused an unsupported Dev dependency graph')
  }
  if (physicalDirectory(profileDir) !== physicalDirectory(graph.candidateDir)) {
    throw new Error('Candidate graph must be staged on the Dev Profile filesystem')
  }
  for (const entry of MANAGED_GRAPH_ENTRIES) {
    const info = lstatSync(join(graph.candidateDir, entry))
    const directory = entry === 'node_modules' || entry === '.materialize-snapshots'
    if (directory ? !info.isDirectory() : !info.isFile()) throw new Error('Candidate graph is incomplete')
  }
}

function removeActive(paths: DevUpgradePaths): void {
  rmSync(activePath(paths))
  syncFile(controlPath(paths))
}

// Never enumerate or recursively delete a recovery share. Only the temporary
// installation archives in the batch owned by this transaction are disposable.
function releaseArchives(options: DevRecoveryOptions, device: number): void {
  assertBatch(options, device)
  for (const root of MANAGED_ROOTS) {
    const path = archivePath(options, root)
    rmSync(path, { force: true })
    rmSync(path + '.partial', { force: true })
  }
  syncFile(options.recoveryDir)
}

// Keep the installed bundle on its original filesystem until acceptance.
// macOS can refuse to launch an ad-hoc build after extracting it from a share.
function cutoverPath(paths: DevUpgradePaths, receipt: Receipt): string {
  return join(dirname(paths.appPath), '.omnimux-dev-cutover-' + receipt.id)
}

function appIdentity(path: string): string {
  physicalDirectory(path)
  const info = lstatSync(path, { bigint: true })
  return String(info.dev) + ':' + String(info.ino)
}

function assertOriginal(path: string, receipt: Receipt): void {
  if (appIdentity(path) !== receipt.originalApp?.identity) throw new Error('Original Dev App directory changed')
}

function finish(options: DevRecoveryOptions, device: number, receipt: Receipt, phase: 'accepted' | 'restored'): void {
  const previous = cutoverPath(options.paths, receipt)
  const disposeApp = receipt.version === 2 && phase === 'accepted'
  if (disposeApp && lstatSync(previous, { throwIfNoEntry: false })) assertOriginal(previous, receipt)
  setPhase(options, device, receipt, phase)
  if (receipt.version === 2) releaseArchives(options, device)
  if (disposeApp) {
    if (lstatSync(previous, { throwIfNoEntry: false })) {
      assertOriginal(previous, receipt)
      rmSync(previous, { recursive: true })
    }
    syncFile(dirname(previous))
  }
  removeActive(options.paths)
}

async function beginCutover(options: DevUpgradeOptions, device: number): Promise<Receipt> {
  const { paths, recoveryDir } = options
  const version = options.fullBackup ? 1 : 2
  if (version === 2) {
    existingMembers(paths.homeDir, MANAGED_FILES.homeDir)
    existingMembers(paths.userDataDir, MANAGED_FILES.userDataDir)
  }
  try {
    mkdirSync(recoveryDir, { mode: 0o700 })
  } catch (cause) {
    throw new Error('Could not reserve a new NAS recovery directory', { cause })
  }
  assertBatch(options, device)
  const batch = lstatSync(recoveryDir, { bigint: true })
  const id = randomUUID()
  try {
    const archives: ArchiveReceipt[] = []
    const identities = new Map<RootKey, string>()
    const originalApp = version === 2 ? {
      identity: appIdentity(paths.appPath), content: treeHash(await readTree(paths.appPath)),
    } : undefined
    const receipt: Receipt = { version, id, paths, phase: 'prepared', archives, originalApp }
    // Record ownership before the first large write, even if the process
    // terminates without running the cleanup handler.
    if (version === 2) setPhase(options, device, receipt, 'prepared')
    for (const root of version === 2 ? MANAGED_ROOTS : ROOT_KEYS) {
      archives.push(await capture(options, device, root, version))
      identities.set(root, archiveIdentity(archivePath(options, root)))
    }
    if (version === 1) setPhase(options, device, receipt, 'prepared')
    options.confirmStopped()
    ensureProfileGraph(options)
    if (validatePaths(options, true) !== device) throw new Error('Recovery share changed before cutover')
    assertBatch(options, device)
    if (archives.some(({ root }) => archiveIdentity(archivePath(options, root)) !== identities.get(root))) {
      throw new Error('Recovery archive changed before cutover')
    }
    setPhase(options, device, receipt, 'switching')
    // A Dock launch can race a slow network flush without taking our lock.
    options.confirmStopped()
    // The first live mutation is the last fallible step in the preparation
    // scope. From here on an interruption must preserve the rollback material.
    if (version === 2) {
      assertOriginal(paths.appPath, receipt)
      const previous = cutoverPath(paths, receipt)
      if (lstatSync(previous, { throwIfNoEntry: false })) throw new Error('Dev cutover path already exists')
      renameSync(paths.appPath, previous)
    } else {
      // A full restore replaces user data. Only activate it once the last
      // process check has passed and we are ready to mutate the installation.
      writeRecord(activePath(paths), { id, recoveryDir })
    }
    return receipt
  } catch (error) {
    try {
      if (version === 2) {
        if (lstatSync(recoveryDir, { bigint: true }).ino !== batch.ino) throw new Error('Recovery batch changed')
        releaseArchives(options, device)
      }
      if (lstatSync(activePath(paths), { throwIfNoEntry: false })?.isFile() && readActive(paths)?.id === id) {
        removeActive(paths)
      }
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'Dev archive preparation failed and cleanup was incomplete', { cause: error })
    }
    throw error
  }
}

export function inspectDevUpgrade(options: DevRecoveryOptions): { recoveryDir: string; availableBytes: string } {
  validatePaths(options, true)
  requireNoActiveTransaction(options.paths)
  assertNewRecoveryDirectory(options.recoveryDir)
  const volume = statfsSync(dirname(options.recoveryDir), { bigint: true })
  return { recoveryDir: options.recoveryDir, availableBytes: String(volume.bsize * volume.bavail) }
}

export async function upgradeDevWithRecovery(options: DevUpgradeOptions): Promise<void> {
  validatePaths(options, true)
  await lockAsync(options.paths, 'Dev profile upgrade', async () => {
    inspectDevUpgrade(options)
    options.confirmStopped()
    ensureProfileGraph(options)
    const { paths, candidateApp, profileDir, graph } = options
    const checkApp = options.hooks?.verifyApp ?? verifyApp
    physicalDirectory(candidateApp)
    if (!candidateApp.endsWith('.app') || ROOT_KEYS.some(key => inside(paths[key], candidateApp) || inside(candidateApp, paths[key]))) {
      throw new Error('Candidate application must be an independent .app bundle')
    }
    checkApp(paths.appPath)
    const scratch = mkdtempSync(join(dirname(paths.appPath), '.omnimux-dev-candidate-'))
    try {
      const stagedApp = join(scratch, basename(paths.appPath))
      run('/usr/bin/ditto', [candidateApp, stagedApp])
      checkApp(stagedApp)
      options.confirmStopped()
      const device = validatePaths(options, true)
      const captured = await beginCutover(options, device)
      // Leave the shared App path absent throughout publication. A Dock launch must not
      // open either shell against a hybrid Profile.
      if (captured.version === 1) rmSync(paths.appPath, { recursive: true })
      syncFile(dirname(paths.appPath))
      options.confirmStopped()
      for (const name of MANAGED_GRAPH_ENTRIES) {
        const target = join(profileDir, name)
        rmSync(target, { recursive: true, force: true })
        renameSync(join(graph.candidateDir, name), target)
      }
      syncFile(profileDir)
      graph.verify(profileDir)
      if (options.writeConfiguration) {
        options.writeConfiguration()
        syncFile(paths.homeDir)
        syncFile(join(paths.userDataDir, 'home'))
        syncFile(paths.userDataDir)
      }
      options.confirmStopped()
      assertBatch(options, device)
      renameSync(stagedApp, paths.appPath)
      syncFile(dirname(paths.appPath))
      checkApp(paths.appPath)
      setPhase(options, device, captured, 'switched')
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  })
}

function restoreMembers(source: string, target: string, members: readonly string[]): void {
  const saved = new Set(existingMembers(source, members))
  const current = new Set(existingMembers(target, members))
  const changed = new Set<string>()
  for (const member of members) {
    const path = join(target, member)
    if (!current.has(member) && !saved.has(member)) continue
    const parent = dirname(path)
    if (!lstatSync(parent, { throwIfNoEntry: false })) {
      mkdirSync(parent, { mode: 0o700 })
      syncFile(dirname(parent))
    }
    if (physicalDirectory(parent) !== physicalDirectory(target)) throw new Error('Managed directory changed')
    if (current.has(member)) rmSync(path, { recursive: true })
    if (saved.has(member)) renameSync(join(source, member), path)
    changed.add(parent)
  }
  for (const parent of changed) syncFile(parent)
}

export async function recoverDevFromArchive(options: DevRollbackOptions): Promise<void> {
  const device = validatePaths(options, false)
  await lockAsync(options.paths, 'Dev profile recovery', async () => {
    const receipt = readReceipt(options, device)
    if (receipt.phase === 'restored' && !readActive(options.paths)) return
    const phase = requireActiveBatch(options, receipt)
    options.confirmStopped()

    if (receipt.version === 1 && (phase === 'prepared' || phase === 'restored')) {
      finish(options, device, receipt, 'restored')
      return
    }
    if (phase === 'accepted') throw new Error('An accepted upgrade cannot be rolled back automatically')

    const { appPath } = options.paths
    const checkApp = options.hooks?.verifyApp ?? verifyApp
    const verifyOriginal = async (path: string) => {
      assertOriginal(path, receipt)
      if (treeHash(await readTree(path, undefined, basename(appPath))) !== receipt.originalApp?.content) {
        throw new Error('Original Dev App content changed')
      }
      checkApp(path)
    }
    const previous = cutoverPath(options.paths, receipt)
    if (receipt.version === 2 && (phase === 'prepared' || phase === 'restored' ||
        !lstatSync(previous, { throwIfNoEntry: false }))) {
      // Interruption immediately before the first rename or after the last one.
      // Only the exact original in its live position proves there is no work left.
      if (phase === 'switched') throw new Error('Missing original Dev App')
      await verifyOriginal(appPath)
      finish(options, device, receipt, 'restored')
      return
    }
    const staging: { scratch: string; source: string; target: string; members?: readonly string[] }[] = []
    try {
      for (const { root, sha256, content } of receipt.archives) {
        assertBatch(options, device)
        const archive = archivePath(options, root)
        const identity = archiveIdentity(archive)
        if (await fileHash(archive) !== sha256) throw new Error('NAS archive checksum differs from its receipt')
        const target = options.paths[root]
        const scratch = mkdtempSync(join(dirname(target), '.omnimux-dev-restore-'))
        const members = scopedMembers(receipt.version, root)
        const source = members ? scratch : join(scratch, basename(target))
        staging.push({ scratch, source, target, members })
        run('/usr/bin/tar', ['-x', '-p', '-S', ...ARCHIVE_OPTIONS, '-f', archive, '-C', scratch])
        if (archiveIdentity(archive) !== identity) throw new Error('Recovery archive changed during restore')
        if (treeHash(await readTree(source, members)) !== content) throw new Error('Restored Dev data differs from the NAS archive')
        if (root === 'appPath') checkApp(source)
      }
      if (receipt.version === 2) await verifyOriginal(previous)
      if (validatePaths(options, false) !== device) throw new Error('Recovery share changed before restore')
      if (receipt.version === 2) physicalDirectory(join(options.paths.homeDir, PROFILE))
      for (const { target, members } of staging) {
        if (members) existingMembers(target, members)
      }
      setPhase(options, device, receipt, 'recovering')
      options.confirmStopped()
      rmSync(appPath, { recursive: true, force: true })
      syncFile(dirname(appPath))
      if (receipt.version === 2) options.confirmStopped()
      for (const { source, target, members } of staging) {
        if (target === appPath) continue
        if (members) {
          restoreMembers(source, target, members)
          continue
        }
        rmSync(target, { recursive: true, force: true })
        renameSync(source, target)
        syncFile(dirname(target))
      }
      assertBatch(options, device)
      options.confirmStopped()
      if (receipt.version === 2) assertOriginal(previous, receipt)
      const original = receipt.version === 2 ? previous : staging.find(({ target }) => target === appPath)!.source
      renameSync(original, appPath)
      syncFile(dirname(appPath))
      finish(options, device, receipt, 'restored')
    } finally {
      for (const { scratch } of staging) rmSync(scratch, { recursive: true, force: true })
    }
  })
}

export function acceptDevUpgrade(options: DevRecoveryOptions): void {
  const device = validatePaths(options, true)
  lock(options.paths, 'Dev profile upgrade acceptance', () => {
    const receipt = readReceipt(options, device)
    if (receipt.phase === 'accepted' && !readActive(options.paths)) return
    const phase = requireActiveBatch(options, receipt)
    if (phase !== 'switched' && phase !== 'accepted') throw new Error('Dev upgrade has not completed its cutover')
    finish(options, device, receipt, 'accepted')
  })
}
