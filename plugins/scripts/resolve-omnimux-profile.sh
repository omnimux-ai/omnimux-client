#!/usr/bin/env bash
# Shared target-home → profile resolver for sync-to-app.sh, sync-stable.sh, and dev-doctor.sh.
# Mirrors NextProfiles.active (app/dsh-desktop-next/src/profiles.ts) while staying
# backward compatible with legacy profiles/omnimux layouts.

normalize_omnimux_sync_target() {
  local target="$1"
  case "$target" in
    /*|"~"|"~/"*)
      printf '%s\n' "$target"
      ;;
    *)
      printf '%s\n' "$target" | tr '[:upper:]' '[:lower:]' | xargs
      ;;
  esac
}

expand_omnimux_sync_target_home() {
  local target="$1"
  case "$target" in
    '~')
      printf '%s\n' "$HOME"
      ;;
    '~/'*)
      printf '%s/%s\n' "$HOME" "${target:2}"
      ;;
    /*)
      printf '%s\n' "$target"
      ;;
    *)
      echo "❌ sync target [$target] 必须是绝对路径或 ~/ 开头。" >&2
      return 1
      ;;
  esac
}

# Compare filesystem identity so aliases cannot turn a production write into
# development policy. Missing profile directories resolve through their parent.
resolve_omnimux_release_channel() {
  node - "$1" "$HOME/.omnimux" <<'EOF'
const fs = require('node:fs')
const path = require('node:path')
function canonical(candidate) {
  const suffix = []
  for (;;) {
    try { return path.resolve(fs.realpathSync.native(candidate), ...suffix) }
    catch (error) {
      if (error.code !== 'ENOENT') throw error
      const parent = path.dirname(candidate)
      if (parent === candidate) throw error
      suffix.unshift(path.basename(candidate))
      candidate = parent
    }
  }
}
const [target, prodHome] = process.argv.slice(2)
const canonicalTarget = canonical(target)
const canonicalProdHome = canonical(prodHome)
const rel = path.relative(canonicalProdHome, canonicalTarget)
const isProd = canonicalTarget === canonicalProdHome
  || (rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))
process.stdout.write(isProd ? 'production\n' : 'development\n')
EOF
}

resolve_omnimux_profile_dir() {
  local home_dir="$1"
  node - "$home_dir" <<'EOF'
const fs = require('node:fs')
const path = require('node:path')

const homeDir = process.argv[2]
const PROFILE_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/u
const RESERVED_NAME_RE = /^(?:node_modules|con|prn|aux|nul|com[1-9]|lpt[1-9])$/iu
const MAX_JSON_BYTES = 1024 * 1024
const REQUIRED_WEB_BUNDLES = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']

function fail(message) {
  process.stderr.write(`❌ ${message}\n`)
  process.exit(1)
}

function lstatSafe(target) {
  try {
    return fs.lstatSync(target)
  } catch (error) {
    if (error && error.code === 'ENOENT') return null
    fail(`无法读取路径状态: ${target}（${error?.code || error?.message || String(error)}）`)
  }
}

function assertRealDirectoryIfPresent(target, label) {
  const stat = lstatSafe(target)
  if (stat !== null && (stat.isSymbolicLink() || !stat.isDirectory())) {
    fail(`${label} 必须是真实目录且不得为软链: ${target}`)
  }
  return stat
}

function readBoundedJson(filePath, label, { strict = false } = {}) {
  const stat = lstatSafe(filePath)
  if (stat === null) return null
  if (stat.isSymbolicLink() || !stat.isFile()) {
    if (strict) fail(`${label} 必须是普通文件且不得为软链: ${filePath}`)
    return null
  }
  if (stat.size > MAX_JSON_BYTES) {
    if (strict) fail(`${label} 超出大小上限 (${MAX_JSON_BYTES} bytes): ${filePath}`)
    return null
  }
  let raw
  try {
    raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/u, '')
  } catch (error) {
    if (strict) fail(`无法读取 ${label}: ${filePath}（${error?.code || error?.message || String(error)}）`)
    return null
  }
  try {
    return JSON.parse(raw)
  } catch (error) {
    if (strict) fail(`${label} 不是合法 JSON: ${filePath}（${error?.message || String(error)}）`)
    return null
  }
}

function isValidProfileName(value) {
  return typeof value === 'string' && PROFILE_NAME_RE.test(value) && !RESERVED_NAME_RE.test(value)
}

function isSelectableLegacyOmnimux() {
  const legacyDir = path.join(profilesRoot, 'omnimux')
  if (assertRealDirectoryIfPresent(legacyDir, 'profiles/omnimux 目录') === null) return false
  const parsed = readBoundedJson(path.join(legacyDir, 'package.json'), 'profiles/omnimux/package.json')
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return false
  const bundles = parsed?.dsh?.profile?.bundles
  return Array.isArray(bundles)
    && bundles.every(item => typeof item === 'string')
    && REQUIRED_WEB_BUNDLES.every(bundle => bundles.includes(bundle))
}

function hasRegularDesktopProfile() {
  const desktopDir = path.join(profilesRoot, 'desktop')
  if (assertRealDirectoryIfPresent(desktopDir, 'profiles/desktop 目录') === null) return false
  const manifestPath = path.join(desktopDir, 'package.json')
  const stat = lstatSafe(manifestPath)
  return stat !== null && !stat.isSymbolicLink() && stat.isFile()
}

const profilesRoot = path.join(homeDir, 'profiles')
assertRealDirectoryIfPresent(profilesRoot, 'profiles 目录')

const configPath = path.join(homeDir, 'desktop-next.json')
const configStat = lstatSafe(configPath)
if (configStat !== null) {
  const parsed = readBoundedJson(configPath, 'desktop-next.json', { strict: true })
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed) || !isValidProfileName(parsed.active)) {
    fail(`desktop-next.json 的 active 字段无效: ${configPath}`)
  }
  const activeDir = path.join(profilesRoot, parsed.active)
  assertRealDirectoryIfPresent(activeDir, '目标 Profile 目录')
  process.stdout.write(`${activeDir}\n`)
  process.exit(0)
}

if (isSelectableLegacyOmnimux()) {
  process.stdout.write(`${path.join(profilesRoot, 'omnimux')}\n`)
  process.exit(0)
}
if (hasRegularDesktopProfile()) {
  process.stdout.write(`${path.join(profilesRoot, 'desktop')}\n`)
  process.exit(0)
}
const fallbackDir = path.join(profilesRoot, 'omnimux')
assertRealDirectoryIfPresent(fallbackDir, 'profiles/omnimux 目录')
process.stdout.write(`${fallbackDir}\n`)
EOF
}

# Returns 0 iff profileDir is an initialized Desktop Next profile with no
# materialized/installed/declared dsh-ui-kit yet (safe for first-time bootstrap).
is_desktop_next_clean_profile() {
  local profile_dir="$1"
  node - "$profile_dir" <<'EOF'
const fs = require('node:fs')
const path = require('node:path')
const profileDir = process.argv[2]
const manifestPath = path.join(profileDir, 'package.json')

function lstatOptional(target) {
  try {
    return fs.lstatSync(target)
  } catch (error) {
    if (error && error.code === 'ENOENT') return null
    process.exit(1)
  }
}

function assertOptionalRealDir(target) {
  const stat = lstatOptional(target)
  if (stat !== null && (stat.isSymbolicLink() || !stat.isDirectory())) {
    process.exit(1)
  }
}

try {
  const stat = lstatOptional(manifestPath)
  if (stat === null || stat.isSymbolicLink() || !stat.isFile()) process.exit(1)
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8').replace(/^\uFEFF/u, ''))
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) process.exit(1)
  if (!manifest.dsh?.desktopNextPlugins) process.exit(1)
  const snapshotsDir = path.join(profileDir, '.materialize-snapshots')
  const pluginsDir = path.join(snapshotsDir, 'plugins')
  assertOptionalRealDir(snapshotsDir)
  assertOptionalRealDir(pluginsDir)
  if (lstatOptional(path.join(pluginsDir, 'dsh-ui-kit')) !== null) process.exit(1)
  if (lstatOptional(path.join(profileDir, 'node_modules', 'dsh-ui-kit')) !== null) process.exit(1)
  if (manifest.dependencies && Object.hasOwn(manifest.dependencies, 'dsh-ui-kit')) process.exit(1)
  process.exit(0)
} catch {
  process.exit(1)
}
EOF
}

# Returns 0 iff the profile already carries a materialized/installed/declared Hub
# (or is a legacy non-Desktop-Next profile whose bundles list includes omnimux).
profile_has_materialized_hub() {
  local profile_dir="$1"
  node - "$profile_dir" <<'EOF'
const fs = require('node:fs')
const path = require('node:path')
const profileDir = process.argv[2]
function existsEntry(target) {
  try {
    fs.lstatSync(target)
    return true
  } catch (error) {
    if (error && error.code === 'ENOENT') return false
    return true
  }
}
if (existsEntry(path.join(profileDir, '.materialize-snapshots', 'plugins', 'omnimux', 'package.json'))) {
  process.exit(0)
}
if (existsEntry(path.join(profileDir, 'node_modules', 'omnimux'))) {
  process.exit(0)
}
try {
  const manifestPath = path.join(profileDir, 'package.json')
  const stat = fs.lstatSync(manifestPath)
  if (stat.isSymbolicLink() || !stat.isFile()) process.exit(1)
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8').replace(/^\uFEFF/u, ''))
  if (manifest?.dependencies?.omnimux) process.exit(0)
  if (!manifest?.dsh?.desktopNextPlugins
    && Array.isArray(manifest?.dsh?.profile?.bundles)
    && manifest.dsh.profile.bundles.includes('omnimux')) {
    process.exit(0)
  }
} catch {
  process.exit(1)
}
process.exit(1)
EOF
}
