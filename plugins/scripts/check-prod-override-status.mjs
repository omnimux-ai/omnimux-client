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
import { existsSync, lstatSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const nodeRequire = createRequire(import.meta.url)
const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
const DEFAULT_TIERS_PATH = resolve(SCRIPT_DIR, '..', '..', 'app', 'config', 'plugin-tiers.json')
const TARGET_APP_ENV = 'OMNIMUX_PREFLIGHT_TARGET_APP'
const PROD_APP_PATH = '/Applications/OmniMux.app'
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

function physicalFs() {
  if (process.versions.electron) {
    try {
      const originalFs = nodeRequire('original-fs')
      return { existsSync: originalFs.existsSync, readFileSync: originalFs.readFileSync }
    } catch {
      // Fall back to node:fs when original-fs is unavailable.
    }
  }
  return { existsSync, readFileSync }
}

function readJsonSafe(filePath) {
  try {
    const stat = lstatSync(filePath)
    if (stat.isSymbolicLink() || !stat.isFile()) return null
    return JSON.parse(readFileSync(filePath, 'utf8'))
  } catch {
    return null
  }
}

function createAsarReader(asarPath) {
  const pfs = physicalFs()
  if (!pfs.existsSync(asarPath)) return null
  let raw
  let header
  let base
  try {
    raw = pfs.readFileSync(asarPath)
    const headerSize = raw.readUInt32LE(4)
    const jsonSize = raw.readUInt32LE(12)
    header = JSON.parse(raw.subarray(16, 16 + jsonSize).toString('utf8'))
    base = 8 + headerSize
  } catch {
    return null
  }
  return {
    readText(relativePath) {
      let node = header
      for (const part of relativePath.split('/').filter(Boolean)) {
        node = node?.files?.[part]
        if (!node) return null
      }
      if (!node || node.files) return null
      const start = base + Number(node.offset)
      return raw.subarray(start, start + Number(node.size)).toString('utf8')
    },
  }
}

export function resolveProdApp(profileDir, explicitApp = null) {
  if (explicitApp) return resolve(explicitApp)
  const fromEnv = process.env[TARGET_APP_ENV]
  if (fromEnv) return resolve(fromEnv)
  const homeDir = dirname(dirname(resolve(profileDir)))
  if (basename(homeDir) === '.omnimux') return PROD_APP_PATH
  const prodHome = join(homedir(), '.omnimux')
  const resolvedProfile = resolve(profileDir)
  if (resolvedProfile === prodHome || resolvedProfile.startsWith(prodHome + sep)) return PROD_APP_PATH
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
  const reader = asarReader ?? createAsarReader(join(appPath, 'Contents', 'Resources', 'app.asar'))
  const rawPkg = reader?.readText('package.json')
  if (!rawPkg) return new Set()
  try {
    const pkg = JSON.parse(rawPkg)
    return new Set(Object.keys(pkg.dependencies ?? {}).filter(name => name.startsWith('omnimux')))
  } catch {
    return new Set()
  }
}

export function readAppBundledVersion(appPath, packageName, asarReader = null) {
  const resources = join(appPath, 'Contents', 'Resources')
  const candidates = [
    join(resources, 'app.asar.unpacked', 'node_modules', ...packageName.split('/'), 'package.json'),
    join(resources, 'app', 'node_modules', ...packageName.split('/'), 'package.json'),
  ]
  for (const candidate of candidates) {
    const parsed = readJsonSafe(candidate)
    if (typeof parsed?.version === 'string' && parsed.version.trim() !== '') {
      return parsed.version.trim()
    }
  }
  const reader = asarReader ?? createAsarReader(join(resources, 'app.asar'))
  const raw = reader?.readText(`node_modules/${packageName}/package.json`)
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw)
    return typeof parsed?.version === 'string' && parsed.version.trim() !== '' ? parsed.version.trim() : null
  } catch {
    return null
  }
}

function readLocalPluginVersion(profileDir, packageName) {
  const candidates = [
    join(profileDir, 'node_modules', ...packageName.split('/'), 'package.json'),
    join(profileDir, '.materialize-snapshots', 'plugins', ...packageName.split('/'), 'package.json'),
  ]
  for (const candidate of candidates) {
    const parsed = readJsonSafe(candidate)
    if (typeof parsed?.version === 'string' && parsed.version.trim() !== '') {
      return parsed.version.trim()
    }
  }
  return null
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
  const protectedBundles = readBundledProductBundles(appPath, tiersPath, asarReader)
  const effective = []
  const protectedItems = []
  for (const name of plugins) {
    if (!name) continue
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
  const extensionDist = plugins.includes('omnimux-browser') && existsSync(browserExtDist) ? browserExtDist : null
  return {
    appPath,
    appVersion: appMeta.version,
    effective,
    protectedItems,
    extensionDist,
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
    lines.push(`    OMNIMUX_ALLOW_LOCAL_PLUGIN_OVERRIDE=1 open -a "${report.appPath}"`)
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
      if (i + 1 >= argv.length) throw new Error('--app 缺少应用路径参数')
      explicitApp = argv[i + 1]
      i += 1
    } else if (arg.startsWith('--app=')) {
      explicitApp = arg.slice('--app='.length)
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
