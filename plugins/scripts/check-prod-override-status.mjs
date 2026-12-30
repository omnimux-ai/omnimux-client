#!/usr/bin/env node
/**
 * @file check-prod-override-status.mjs
 * @description Read-only production override advisory for Desktop Next profiles.
 *
 * Compares each synced plugin version against the bundled copy inside
 * `/Applications/OmniMux.app/Contents/Resources/app.asar` (mirroring
 * `applyProfileLocalBundleOverrides` in `app/dsh-desktop-next/src/profiles.ts`)
 * so callers immediately know whether a sync takes effect on normal restart or
 * remains shadowed by production stale-override protection.
 */
import { closeSync, existsSync, fstatSync, lstatSync, openSync, readFileSync, readSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const nodeRequire = createRequire(import.meta.url)
const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
const DEFAULT_TIERS_PATH = resolve(SCRIPT_DIR, '..', '..', 'app', 'config', 'plugin-tiers.json')
const TARGET_APP_ENV = 'OMNIMUX_PREFLIGHT_TARGET_APP'
const PROD_APP_PATH = '/Applications/OmniMux.app'
const MAX_ASAR_HEADER_BYTES = 64 * 1024 * 1024
const MAX_MANIFEST_BYTES = 1024 * 1024
const UINT_STRING_RE = /^\d+$/u
const SEMVER_PATTERN =
  /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/u

function isNumeric(identifier) {
  return /^[0-9]+$/u.test(identifier)
}

function hasLeadingZero(identifier) {
  return identifier.length > 1 && identifier.startsWith('0')
}

function compareNumeric(left, right) {
  if (left.length !== right.length) return left.length < right.length ? -1 : 1
  if (left === right) return 0
  return left < right ? -1 : 1
}

function parseSemVer(input) {
  if (typeof input !== 'string') return null
  const trimmed = input.trim()
  if (trimmed === '') return null
  const version = trimmed.startsWith('v') ? trimmed.slice(1) : trimmed
  const match = SEMVER_PATTERN.exec(version)
  if (match === null) return null
  const prerelease = match[4]?.split('.') ?? []
  if (prerelease.some(id => isNumeric(id) && hasLeadingZero(id))) return null
  return {
    major: match[1],
    minor: match[2],
    patch: match[3],
    prerelease,
  }
}

/** Overflow-safe SemVer comparison matching `app/dsh-desktop-next/src/omnimux-updater/semver.ts`. */
export function compareSemVer(left, right) {
  const a = parseSemVer(left)
  const b = parseSemVer(right)
  if (a === null || b === null) return null
  for (const key of ['major', 'minor', 'patch']) {
    const cmp = compareNumeric(a[key], b[key])
    if (cmp !== 0) return cmp
  }
  if (a.prerelease.length === 0) return b.prerelease.length === 0 ? 0 : 1
  if (b.prerelease.length === 0) return -1
  const length = Math.max(a.prerelease.length, b.prerelease.length)
  for (let index = 0; index < length; index += 1) {
    const x = a.prerelease[index]
    const y = b.prerelease[index]
    if (x === undefined) return -1
    if (y === undefined) return 1
    if (x === y) continue
    const xNum = isNumeric(x)
    const yNum = isNumeric(y)
    if (xNum && yNum) return compareNumeric(x, y)
    if (xNum) return -1
    if (yNum) return 1
    return x < y ? -1 : 1
  }
  return 0
}

function packagePathSegments(name) {
  if (typeof name !== 'string' || name === '' || name.includes('\\') || name.includes('\0') || isAbsolute(name)) {
    return null
  }
  if (/[\u0000-\u001f\u007f]/u.test(name)) return null
  const segments = name.split('/')
  if (segments.length === 1) {
    const seg = segments[0]
    if (!seg || seg === '.' || seg === '..' || seg.startsWith('@')) return null
    return segments
  }
  if (segments.length === 2) {
    const [scope, pkg] = segments
    if (!scope || !pkg || !scope.startsWith('@') || scope === '@' || scope === '.' || scope === '..' || pkg === '.' || pkg === '..') {
      return null
    }
    return segments
  }
  return null
}

function isSkippedCoreBundle(name) {
  return name.startsWith('@deepseek-ai/') || name === 'dsh-desktop-next'
}

function physicalFs() {
  if (process.versions.electron) {
    try {
      const originalFs = nodeRequire('original-fs')
      return {
        closeSync: originalFs.closeSync,
        fstatSync: originalFs.fstatSync,
        openSync: originalFs.openSync,
        readSync: originalFs.readSync,
      }
    } catch {
      // Fall back to node:fs when original-fs is unavailable.
    }
  }
  return { closeSync, fstatSync, openSync, readSync }
}

function readExact(pfs, fd, length, position) {
  const buffer = Buffer.allocUnsafe(length)
  let total = 0
  while (total < length) {
    const bytesRead = pfs.readSync(fd, buffer, total, length - total, position + total)
    if (bytesRead <= 0) return null
    total += bytesRead
  }
  return buffer
}

function readJsonSafe(filePath, maxBytes = MAX_MANIFEST_BYTES) {
  try {
    const stat = lstatSync(filePath)
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > maxBytes) return null
    return JSON.parse(readFileSync(filePath, 'utf8').replace(/^\uFEFF/u, ''))
  } catch {
    return null
  }
}

function shellQuote(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`
}

export function createAsarReader(asarPath) {
  const pfs = physicalFs()
  let fd
  try {
    fd = pfs.openSync(asarPath, 'r')
    const stat = pfs.fstatSync(fd)
    const archiveSize = stat.size
    if (!stat.isFile() || !Number.isSafeInteger(archiveSize) || archiveSize < 16) {
      pfs.closeSync(fd)
      return null
    }
    const prefix = readExact(pfs, fd, 16, 0)
    if (!prefix) {
      pfs.closeSync(fd)
      return null
    }
    const pickleSize = prefix.readUInt32LE(0)
    const headerSize = prefix.readUInt32LE(4)
    const jsonSize = prefix.readUInt32LE(12)
    if (pickleSize !== 4 || headerSize < 8 || jsonSize === 0 || jsonSize > MAX_ASAR_HEADER_BYTES || headerSize < jsonSize + 4) {
      pfs.closeSync(fd)
      return null
    }
    const base = 8 + headerSize
    if (base > archiveSize || 16 + jsonSize > archiveSize) {
      pfs.closeSync(fd)
      return null
    }
    const headerBytes = readExact(pfs, fd, jsonSize, 16)
    if (!headerBytes) {
      pfs.closeSync(fd)
      return null
    }
    const header = JSON.parse(headerBytes.toString('utf8'))
    if (!header || typeof header !== 'object' || Array.isArray(header)) {
      pfs.closeSync(fd)
      return null
    }
    let closed = false
    return {
      readText(relativePath, maxBytes = MAX_MANIFEST_BYTES) {
        if (closed || typeof relativePath !== 'string' || relativePath === '') return null
        let node = header
        for (const part of relativePath.split('/').filter(Boolean)) {
          if (!node || typeof node !== 'object' || !node.files || typeof node.files !== 'object') return null
          if (!Object.hasOwn(node.files, part)) return null
          node = node.files[part]
        }
        if (!node || typeof node !== 'object' || node.files || node.unpacked === true) return null
        if (typeof node.offset !== 'string' || !UINT_STRING_RE.test(node.offset)) return null
        const offset = Number(node.offset)
        const size = node.size
        if (!Number.isSafeInteger(offset) || offset < 0) return null
        if (!Number.isSafeInteger(size) || size < 0 || size > maxBytes) return null
        if (offset > archiveSize - base || size > archiveSize - base - offset) return null
        const bytes = readExact(pfs, fd, size, base + offset)
        return bytes ? bytes.toString('utf8') : null
      },
      close() {
        if (closed) return
        closed = true
        try { pfs.closeSync(fd) } catch {}
      },
    }
  } catch {
    if (fd !== undefined) {
      try { pfs.closeSync(fd) } catch {}
    }
    return null
  }
}

export function resolveProdApp(profileDir, explicitApp = null) {
  if (explicitApp) return resolve(explicitApp)
  const fromEnv = process.env[TARGET_APP_ENV]
  if (fromEnv) return resolve(fromEnv)
  const resolvedProfile = resolve(profileDir)
  const candidates = [resolvedProfile]
  try {
    const real = realpathSync(resolvedProfile)
    if (real !== resolvedProfile) candidates.push(real)
  } catch {
    // Path may not exist yet; keep lexical candidate only.
  }
  const prodHome = join(homedir(), '.omnimux')
  for (const candidate of candidates) {
    const homeDir = dirname(dirname(candidate))
    if (basename(homeDir) === '.omnimux') return PROD_APP_PATH
    if (candidate === prodHome || candidate.startsWith(prodHome + sep)) return PROD_APP_PATH
  }
  return null
}

function readProductionAppMetadata(appPath) {
  if (!appPath || !existsSync(appPath)) return null
  const buildInfo = readJsonSafe(join(appPath, 'Contents', 'Resources', 'build-info.json'))
  if (!buildInfo || buildInfo.shell !== 'dsh-desktop-next') return null
  if (buildInfo.releaseChannel === 'development' || buildInfo.channel === 'package-dev') return null
  return {
    version: typeof buildInfo.version === 'string' ? buildInfo.version : null,
  }
}

export function readBundledProductBundles(appPath, tiersPath = DEFAULT_TIERS_PATH, asarReader = null) {
  const tiers = readJsonSafe(tiersPath)
  if (tiers?.tiers) {
    const names = [
      ...(Array.isArray(tiers.tiers.infrastructure) ? tiers.tiers.infrastructure : []),
      ...(Array.isArray(tiers.tiers.preview) ? tiers.tiers.preview : []),
      ...(Array.isArray(tiers.tiers.beta) ? tiers.tiers.beta : []),
    ].filter(item => typeof item === 'string' && item.trim() !== '')
    if (names.length > 0) return new Set(names)
  }
  const ownedReader = asarReader === null ? createAsarReader(join(appPath, 'Contents', 'Resources', 'app.asar')) : null
  const reader = asarReader ?? ownedReader
  try {
    const rawPkg = reader?.readText('package.json')
    if (!rawPkg) return new Set()
    const pkg = JSON.parse(rawPkg.replace(/^\uFEFF/u, ''))
    return new Set(Object.keys(pkg.dependencies ?? {}).filter(name => name.startsWith('omnimux')))
  } catch {
    return new Set()
  } finally {
    ownedReader?.close()
  }
}

export function readAppBundledVersion(appPath, packageName, asarReader = null) {
  const segments = packagePathSegments(packageName)
  if (!segments) return null
  const resources = join(appPath, 'Contents', 'Resources')
  const candidates = [
    join(resources, 'app.asar.unpacked', 'node_modules', ...segments, 'package.json'),
    join(resources, 'app', 'node_modules', ...segments, 'package.json'),
  ]
  for (const candidate of candidates) {
    const parsed = readJsonSafe(candidate)
    if (typeof parsed?.version === 'string' && parsed.version.trim() !== '') {
      return parsed.version.trim()
    }
  }
  const ownedReader = asarReader === null ? createAsarReader(join(resources, 'app.asar')) : null
  const reader = asarReader ?? ownedReader
  try {
    const raw = reader?.readText(`node_modules/${segments.join('/')}/package.json`)
    if (!raw) return null
    const parsed = JSON.parse(raw.replace(/^\uFEFF/u, ''))
    return typeof parsed?.version === 'string' && parsed.version.trim() !== '' ? parsed.version.trim() : null
  } catch {
    return null
  } finally {
    ownedReader?.close()
  }
}

function readLocalPluginVersion(profileDir, packageName) {
  const segments = packagePathSegments(packageName)
  if (!segments) return null
  const parsed = readJsonSafe(join(profileDir, 'node_modules', ...segments, 'package.json'))
  return typeof parsed?.version === 'string' && parsed.version.trim() !== '' ? parsed.version.trim() : null
}

function isRealDirectory(dirPath) {
  try {
    const stat = lstatSync(dirPath)
    return !stat.isSymbolicLink() && stat.isDirectory()
  } catch {
    return false
  }
}

export function evaluateProdOverrideStatus({
  profileDir,
  plugins,
  appPath,
  tiersPath = DEFAULT_TIERS_PATH,
}) {
  const appMeta = readProductionAppMetadata(appPath)
  if (!appMeta) return null
  const asarReader = createAsarReader(join(appPath, 'Contents', 'Resources', 'app.asar'))
  try {
    const protectedBundles = readBundledProductBundles(appPath, tiersPath, asarReader)
    const effective = []
    const protectedItems = []
    for (const name of plugins) {
      if (!name || !packagePathSegments(name) || isSkippedCoreBundle(name)) continue
      const localVersion = readLocalPluginVersion(profileDir, name)
      const bundledVersion = readAppBundledVersion(appPath, name, asarReader)
      const isProtected = protectedBundles.has(name)
      if (!isProtected || bundledVersion === null) {
        effective.push({ name, localVersion, bundledVersion, reason: bundledVersion === null ? 'not-bundled' : 'unprotected' })
        continue
      }
      const cmp = localVersion === null ? null : compareSemVer(localVersion, bundledVersion)
      if (cmp !== null && cmp > 0) {
        effective.push({ name, localVersion, bundledVersion, reason: 'newer-version' })
      } else {
        protectedItems.push({
          name,
          localVersion,
          bundledVersion,
          reason: cmp === null ? 'invalid-version' : cmp === 0 ? 'equal-version' : 'older-version',
        })
      }
    }
    const browserExtDist = join(profileDir, '.materialize-snapshots', 'plugins', 'omnimux-browser', 'extension', 'dist')
    const extensionDist = plugins.includes('omnimux-browser')
      && isRealDirectory(join(profileDir, '.materialize-snapshots'))
      && isRealDirectory(join(profileDir, '.materialize-snapshots', 'plugins'))
      && isRealDirectory(join(profileDir, '.materialize-snapshots', 'plugins', 'omnimux-browser'))
      && isRealDirectory(join(profileDir, '.materialize-snapshots', 'plugins', 'omnimux-browser', 'extension'))
      && isRealDirectory(browserExtDist)
      ? browserExtDist
      : null
    return {
      appPath,
      appVersion: appMeta.version,
      effective,
      protectedItems,
      extensionDist,
    }
  } finally {
    asarReader?.close()
  }
}

export function formatProdOverrideReport(report) {
  if (!report) return ''
  const appLabel = report.appVersion ? `${report.appPath} (v${report.appVersion})` : report.appPath
  const lines = ['', `== 正式版生效检查: ${appLabel} ==`]
  if (report.effective.length > 0) {
    lines.push('重启正式版 OmniMux 后直接生效:')
    for (const item of report.effective) {
      const detail = item.bundledVersion === null
        ? `本地 ${item.localVersion ?? '未知'}（应用包未内置）`
        : `本地 ${item.localVersion ?? '未知'} > 内置 ${item.bundledVersion}`
      lines.push(`  ✓ ${item.name}: ${detail}`)
    }
  }
  if (report.protectedItems.length > 0) {
    lines.push('受正式版防旧覆盖保护（直接双击打开正式版时仍使用内置副本）:')
    for (const item of report.protectedItems) {
      const relation = item.reason === 'equal-version'
        ? `本地 ${item.localVersion} = 内置 ${item.bundledVersion}`
        : item.reason === 'older-version'
          ? `本地 ${item.localVersion} < 内置 ${item.bundledVersion}`
          : `本地 ${item.localVersion ?? '未知'} 对比内置 ${item.bundledVersion}（版本号无法比较）`
      lines.push(`  ⚠ ${item.name}: ${relation}`)
    }
    lines.push('  说明: 正式版默认开启防旧覆盖保护，同版本或更低版本的本地同步不会盖住应用包内置副本。')
    lines.push('  如需立刻在正式版中实测本次本地同步，先完全退出 OmniMux，再运行:')
    lines.push(`    OMNIMUX_ALLOW_LOCAL_PLUGIN_OVERRIDE=1 open -a ${shellQuote(report.appPath)}`)
    lines.push('  如需双击图标默认生效，请递增对应插件版本号后再同步，或通过正式发版更新应用包。')
  }
  if (report.extensionDist) {
    lines.push('浏览器扩展重载提示:')
    lines.push(`  请在 chrome://extensions 刷新已加载的扩展目录: ${report.extensionDist}`)
  }
  return `${lines.join('\n')}\n`
}

function parseCliArgs(argv) {
  let profileDir = null
  let pluginsCsv = ''
  let explicitApp = null
  let positional = 0
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--app') {
      if (i + 1 >= argv.length || argv[i + 1] === '') throw new Error('--app 缺少有效应用路径参数')
      explicitApp = argv[i + 1]
      i += 1
    } else if (arg.startsWith('--app=')) {
      const value = arg.slice('--app='.length)
      if (value === '') throw new Error('--app 应用路径不能为空')
      explicitApp = value
    } else if (arg.startsWith('--')) {
      throw new Error(`未知参数: ${arg}`)
    } else if (positional === 0) {
      profileDir = arg
      positional += 1
    } else if (positional === 1) {
      pluginsCsv = arg
      positional += 1
    } else {
      throw new Error(`多余参数: ${arg}`)
    }
  }
  if (!profileDir) throw new Error('用法: node scripts/check-prod-override-status.mjs <profile-dir> <plugins-csv> [--app <app-path>]')
  return { profileDir, plugins: pluginsCsv.split(',').map(item => item.trim()).filter(Boolean), explicitApp }
}

function main() {
  let args
  try {
    args = parseCliArgs(process.argv.slice(2))
  } catch (error) {
    process.stderr.write(`❌ ${error.message}\n`)
    process.exit(2)
  }
  const appPath = resolveProdApp(args.profileDir, args.explicitApp)
  const report = evaluateProdOverrideStatus({
    profileDir: args.profileDir,
    plugins: args.plugins,
    appPath,
  })
  if (report) {
    process.stdout.write(formatProdOverrideReport(report))
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
}
