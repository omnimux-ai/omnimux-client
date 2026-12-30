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

function hasRegularManifest(profileName) {
  const manifestPath = path.join(homeDir, 'profiles', profileName, 'package.json')
  const stat = lstatSafe(manifestPath)
  return stat !== null && !stat.isSymbolicLink() && stat.isFile()
}

function isValidProfileName(value) {
  return typeof value === 'string' && PROFILE_NAME_RE.test(value) && !RESERVED_NAME_RE.test(value)
}

const configPath = path.join(homeDir, 'desktop-next.json')
const configStat = lstatSafe(configPath)
if (configStat !== null) {
  if (configStat.isSymbolicLink() || !configStat.isFile()) {
    fail(`desktop-next.json 必须是普通文件且不得为软链: ${configPath}`)
  }
  let parsed
  try {
    parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'))
  } catch (error) {
    fail(`desktop-next.json 不是合法 JSON: ${configPath}（${error?.message || String(error)}）`)
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed) || !isValidProfileName(parsed.active)) {
    fail(`desktop-next.json 的 active 字段无效: ${configPath}`)
  }
  process.stdout.write(`${path.join(homeDir, 'profiles', parsed.active)}\n`)
  process.exit(0)
}

if (hasRegularManifest('omnimux')) {
  process.stdout.write(`${path.join(homeDir, 'profiles', 'omnimux')}\n`)
  process.exit(0)
}
if (hasRegularManifest('desktop')) {
  process.stdout.write(`${path.join(homeDir, 'profiles', 'desktop')}\n`)
  process.exit(0)
}
process.stdout.write(`${path.join(homeDir, 'profiles', 'omnimux')}\n`)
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
function existsEntry(target) {
  try {
    fs.lstatSync(target)
    return true
  } catch {
    return false
  }
}
try {
  const stat = fs.lstatSync(manifestPath)
  if (stat.isSymbolicLink() || !stat.isFile()) process.exit(1)
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) process.exit(1)
  if (!manifest.dsh?.desktopNextPlugins) process.exit(1)
  if (existsEntry(path.join(profileDir, '.materialize-snapshots', 'plugins', 'dsh-ui-kit'))) process.exit(1)
  if (existsEntry(path.join(profileDir, 'node_modules', 'dsh-ui-kit'))) process.exit(1)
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
  } catch {
    return false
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
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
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
