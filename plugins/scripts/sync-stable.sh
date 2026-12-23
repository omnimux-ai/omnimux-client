#!/bin/bash
# sync-stable.sh — 【内部实现】把已构建好的插件目录物化进目标 profile。
#
# ⚠ 日常请勿直调本脚本。统一入口：
#   cd <omnimux-client 检出目录>/app
#   yarn omnimux:sync [插件...] [--prod|--all]        # 会先 build 再调本脚本
#   yarn omnimux:restart dev                          # 需要时再重启 App
#
# 默认行为：仅物化到 ~/.omnimux-dev；可通过 --prod / --all 参数扩展到正式版环境。
# 本脚本只做 rsync 物化 + file: 依赖声明 + dsh.profile.bundles 幂等入名单 + pnpm install，**不 build**。
# 物化源固定在 profile 的 .materialize-snapshots/plugins/；node_modules 只由 pnpm 管理。
# 直调容易把陈旧 lib/client.js 推进生产（已踩过坑）。禁止手动 rsync/cp 进 profile。
#
# 规范：docs/contracts/dev-pipeline.md
set -euo pipefail

if [ "${OMNIMUX_SYNC_VIA:-}" != "sync-to-app" ] && [ "${OMNIMUX_SYNC_VIA:-}" != "internal" ]; then
  echo "⚠ sync-stable.sh 是内部实现。日常请用：yarn omnimux:sync [插件...] [--prod|--all]" >&2
  echo "  （若你确认已手动 build 且只要物化，可设 OMNIMUX_SYNC_VIA=internal 消掉本提示）" >&2
fi

SCRIPT_ROOT="$(cd "$(dirname "$0")" && pwd)"
PACKAGE_ROOT="$(cd "$SCRIPT_ROOT/.." && pwd)"
ROOT="$(git -C "$PACKAGE_ROOT" rev-parse --show-toplevel 2>/dev/null || echo "$PACKAGE_ROOT")"
PLUGINS_ROOT="${OMNIMUX_PLUGINS_DIR:-$PACKAGE_ROOT/plugins}"
MANAGED_DSH_UI_KIT_RELATIVE_PATH='.materialize-snapshots/plugins/dsh-ui-kit'
source "$SCRIPT_ROOT/resolve-omnimux-profile.sh"
source "$SCRIPT_ROOT/sync-main.sh"

ORIGINAL_ARGS=("$@")
for arg in "$@"; do
  case "$arg" in
    --managed-tarball*|--expect-*|--recover-managed-tarball*)
      echo '❌ sync-stable: --managed-tarball / --expect-* / --recover-managed-tarball 已退役；请使用常规物化流程。' >&2
      exit 2
      ;;
  esac
done
TARGET_SELECTION=()
PLUGINS=()
ALPHA_PLUGINS=()
is_non_negative_number() {
  node -e 'const s = String(process.argv[1] ?? ""); const v = Number(s); process.exit(/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(s) && Number.isFinite(v) && Number.isFinite(v * 1000) && v >= 0 ? 0 : 1)' "${1:-}" 2>/dev/null
}
DEFAULT_LOCK_WAIT_SECONDS=900
LOCK_WAIT_SECONDS=0
if [ -n "${OMNIMUX_LOCK_WAIT_SECONDS:-}" ]; then
  if is_non_negative_number "$OMNIMUX_LOCK_WAIT_SECONDS"; then
    LOCK_WAIT_SECONDS="$OMNIMUX_LOCK_WAIT_SECONDS"
  else
    echo "❌ sync-stable: OMNIMUX_LOCK_WAIT_SECONDS 必须是非负十进制数。" >&2
    exit 1
  fi
fi
if ! alpha_plugins_output="$(node "$SCRIPT_ROOT/plugin-lifecycle.mjs" list-alpha-plugins)"; then
  echo "✗ 无法读取 Alpha 插件生命周期注册表，拒绝物化。" >&2
  exit 1
fi
[ -n "$alpha_plugins_output" ] || { echo "✗ Alpha 插件生命周期注册表为空，拒绝物化。" >&2; exit 1; }
ALPHA_PLUGINS_LABEL="${alpha_plugins_output//$'\n'/ }"
while IFS= read -r plugin_name; do
  [ -n "$plugin_name" ] && ALPHA_PLUGINS+=("$plugin_name")
done <<< "$alpha_plugins_output"

is_alpha_plugin() {
  local candidate="$1"
  for alpha_plugin in "${ALPHA_PLUGINS[@]}"; do
    [ "$candidate" = "$alpha_plugin" ] && return 0
  done
  return 1
}

PROD_OPT_IN_BETA_PLUGINS=(omnimux-bots omnimux-influencer omnimux-social omnimux-tiktok-selection)

is_prod_opt_in_beta_plugin() {
  local candidate="$1"
  for beta_plugin in "${PROD_OPT_IN_BETA_PLUGINS[@]}"; do
    [ "$candidate" = "$beta_plugin" ] && return 0
  done
  return 1
}

if [ -n "${OMNIMUX_SYNC_TARGETS:-}" ]; then
  IFS=',' read -ra ENV_TARGETS <<< "$OMNIMUX_SYNC_TARGETS"
  for t in "${ENV_TARGETS[@]}"; do
    t=$(normalize_omnimux_sync_target "$t")
    [ -n "$t" ] && TARGET_SELECTION+=("$t")
  done
fi

parse_target_value() {
  local val="$1"
  IFS=',' read -ra PARTS <<< "$val"
  for p in "${PARTS[@]}"; do
    p=$(normalize_omnimux_sync_target "$p")
    [ -n "$p" ] && TARGET_SELECTION+=("$p")
  done
}

while [ $# -gt 0 ]; do
  case "$1" in
    --dev|--omnimux-dev)
      TARGET_SELECTION+=("dev")
      shift ;;
    --prod|--omnimux)
      TARGET_SELECTION+=("prod")
      shift ;;
    --dsh)
      echo "❌ --dsh 同步目标已退役（官方 DSH ~/.dsh 不再走本地受管快照物化）。可用目标：dev (~/.omnimux-dev) | prod (~/.omnimux) | all。" >&2
      exit 1 ;;
    --all|--broadcast|--all-profiles)
      TARGET_SELECTION+=("all")
      shift ;;
    --target=*|--profile=*)
      val="${1#*=}"
      parse_target_value "$val"
      shift ;;
    --target|--profile)
      if [ $# -ge 2 ]; then
        parse_target_value "$2"
        shift 2
      else
        shift
      fi ;;
    --skip-build|--force)
      shift ;;
    --no-wait)
      LOCK_WAIT_SECONDS=0
      shift ;;
    --wait)
      if [ $# -ge 2 ] && is_non_negative_number "$2"; then
        LOCK_WAIT_SECONDS="$2"
        shift 2
      else
        LOCK_WAIT_SECONDS="$DEFAULT_LOCK_WAIT_SECONDS"
        shift
      fi ;;
    --wait=*)
      _wait_val="${1#--wait=}"
      if ! is_non_negative_number "$_wait_val"; then
        echo "❌ sync-stable: --wait 秒数无效（当前: ${_wait_val}）。" >&2
        exit 1
      fi
      LOCK_WAIT_SECONDS="$_wait_val"
      shift ;;
    --*)
      # 忽略其他不认识的参数
      shift ;;
    *)
      PLUGINS+=("$1")
      shift ;;
  esac
done

TARGET_HOMES=()
add_target_home() {
  local h="$1"
  if [ "${#TARGET_HOMES[@]}" -gt 0 ]; then
    for existing in "${TARGET_HOMES[@]}"; do
      [ "$existing" = "$h" ] && return 0
    done
  fi
  TARGET_HOMES+=("$h")
}

if [ ${#TARGET_SELECTION[@]} -eq 0 ]; then
  add_target_home "$HOME/.omnimux-dev"
else
  for item in "${TARGET_SELECTION[@]}"; do
    case "$item" in
      all|broadcast)
        add_target_home "$HOME/.omnimux-dev"
        add_target_home "$HOME/.omnimux"
        ;;
      dev|omnimux-dev)
        add_target_home "$HOME/.omnimux-dev"
        ;;
      prod|omnimux|omnimux-prod)
        add_target_home "$HOME/.omnimux"
        ;;
      dsh|dsh-desktop)
        echo "❌ 同步目标 [$item] 已退役（官方 DSH ~/.dsh 不再走本地受管快照物化）。可用目标：dev | prod | all。" >&2
        exit 1
        ;;
      /*|"~"|"~/"*)
        expanded_path=$(expand_omnimux_sync_target_home "$item") || exit 1
        add_target_home "$expanded_path"
        ;;
      *)
        ;;
    esac
  done
fi

assert_omnimux_sync_main "$ROOT"
assert_omnimux_sync_plugins "$PACKAGE_ROOT" "$PLUGINS_ROOT"

PROFILES=()
for home_candidate in "${TARGET_HOMES[@]}"; do
  prof_dir=$(resolve_omnimux_profile_dir "$home_candidate") || exit 1
  if [ -d "$prof_dir" ] || [ -d "$home_candidate" ]; then
    already=0
    if [ "${#PROFILES[@]}" -gt 0 ]; then
      for p in "${PROFILES[@]}"; do
        if [ "$p" = "$prof_dir" ]; then
          already=1
          break
        fi
      done
    fi
    if [ "$already" -eq 0 ]; then
      PROFILES+=("$prof_dir")
    fi
  fi
done

LOCK_WAIT_ARGS=()
if node -e 'const v = Number(process.argv[1]); process.exit(Number.isFinite(v) && v > 0 ? 0 : 1)' "$LOCK_WAIT_SECONDS" 2>/dev/null; then
  LOCK_WAIT_ARGS=(--wait "$LOCK_WAIT_SECONDS")
fi
if [ "${#PROFILES[@]}" -gt 0 ]; then
  lock_status=0
  python3 "$SCRIPT_ROOT/profile-lock-archive.py" check-locks ${LOCK_WAIT_ARGS[@]+"${LOCK_WAIT_ARGS[@]}"} "${PROFILES[@]}" || lock_status=$?
  if [ "$lock_status" -eq 10 ]; then
    exec python3 "$SCRIPT_ROOT/profile-lock-archive.py" lock ${LOCK_WAIT_ARGS[@]+"${LOCK_WAIT_ARGS[@]}"} "${PROFILES[@]}" -- bash "$0" ${ORIGINAL_ARGS[@]+"${ORIGINAL_ARGS[@]}"}
  elif [ "$lock_status" -ne 0 ]; then
    exit 4
  fi
fi

# 产品树垂直（含产品库 / 插件市场 / 剪辑）+ omnimux-video + omnimux-analytics（埋点）+ omnimux-social（统一社媒运营）
ALL_PLUGINS=(omnimux omnimux-analytics omnimux-assets omnimux-clip omnimux-influencer omnimux-inspiration omnimux-market omnimux-products omnimux-social omnimux-tiktok-selection omnimux-video omnimux-workflow)
# 按需显式选中的可选产品插件（默认全量 sync 不主动安装，但若已安装则必须受同等级快照预检与复检保护）
OPT_IN_PLUGINS=(omnimux-bots)
PRODUCT_PLUGINS=("${ALL_PLUGINS[@]}" "${OPT_IN_PLUGINS[@]}")

EXPLICIT_PLUGIN_SCOPE=0
if [ ${#PLUGINS[@]} -gt 0 ]; then
  TARGET_PLUGINS=("${PLUGINS[@]}")
  EXPLICIT_PLUGIN_SCOPE=1
else
  TARGET_PLUGINS=("${ALL_PLUGINS[@]}")
fi
if [ "${OMNIMUX_SYNC_VIA:-}" = "sync-to-app" ] && [ -n "${OMNIMUX_SYNC_EXPLICIT_SCOPE:-}" ]; then
  EXPLICIT_PLUGIN_SCOPE="${OMNIMUX_SYNC_EXPLICIT_SCOPE}"
fi

for PROFILE in "${PROFILES[@]}"; do
  echo "== 同步目标 Profile: $PROFILE =="
  # 支持包身份预检（Issue #3835）：profile 用 file: 依赖指向受管快照，pnpm install 只会按
  # 快照里的版本安装 node_modules。快照一旦被旧构建覆盖，下面的写入就已经把运行时降级了，
  # 事后再回滚也只是回到旧快照。因此在任何写入之前先按身份声明核对快照与已装版本，
  # 漂移即指名失败，绝不静默降级。
  if ! node "$SCRIPT_ROOT/verify-profile-dependency-snapshots.mjs" --support-only "$PROFILE"; then
    echo "✗ 支持包身份预检失败：$PROFILE 的 dsh-better-sidebar 受管快照/已装版本与 scripts/sidebar-support-identity.json 不一致；未做任何写入。请使用与当前检出匹配的 Dev 安装包重建受管快照。" >&2
    exit 1
  fi
  MANAGED_SOURCE_ROOT="$PROFILE/.materialize-snapshots/plugins"
  MANAGED_KIT_SOURCE="$PROFILE/$MANAGED_DSH_UI_KIT_RELATIVE_PATH"
  MANAGED_PLUGINS=()
  MANAGES_KIT=0
  LEGACY_KIT_SELF_REFERENCE=0
  RELEASE_CHANNEL=$(resolve_omnimux_release_channel "$PROFILE")
  PROFILE_TARGET_PLUGINS=()
  for name in "${TARGET_PLUGINS[@]}"; do
    if [ "$RELEASE_CHANNEL" = "production" ]; then
      is_alpha_plugin "$name" && continue
      if [ "$EXPLICIT_PLUGIN_SCOPE" -eq 0 ] && is_prod_opt_in_beta_plugin "$name"; then
        continue
      fi
    fi
    PROFILE_TARGET_PLUGINS+=("$name")
  done
  profile_has_hub() {
    [ -f "$MANAGED_SOURCE_ROOT/omnimux/package.json" ] && return 0
    [ -e "$PROFILE/node_modules/omnimux" ] && return 0
    node -e "const fs=require('fs');try{const p=JSON.parse(fs.readFileSync(process.argv[1],'utf8'));process.exit(p.dependencies?.omnimux||p.dsh?.profile?.bundles?.includes('omnimux')?0:1)}catch{process.exit(1)}" "$PROFILE/package.json"
  }
  if [ "$RELEASE_CHANNEL" = "production" ]; then
    has_hub=0
    for name in "${PROFILE_TARGET_PLUGINS[@]-}"; do
      [ "$name" = "omnimux" ] && has_hub=1
    done
    if [ "$has_hub" -eq 0 ] && profile_has_hub; then
      PROFILE_TARGET_PLUGINS+=(omnimux)
    fi
    echo "  · production channel: Alpha 插件将被剔除 (${ALPHA_PLUGINS_LABEL})"
    if [ "$EXPLICIT_PLUGIN_SCOPE" -eq 0 ]; then
      echo "  · production channel: 未显式指定的 Beta 插件保持默认关闭 (${PROD_OPT_IN_BETA_PLUGINS[*]})"
    fi
  fi

  contains_managed_plugin() {
    local candidate="$1"
    for existing in "${MANAGED_PLUGINS[@]-}"; do
      [ "$existing" = "$candidate" ] && return 0
    done
    return 1
  }

  add_managed_plugin() {
    local candidate="$1"
    contains_managed_plugin "$candidate" || MANAGED_PLUGINS+=("$candidate")
  }

  targets_plugin() {
    local candidate="$1"
    for selected in "${PROFILE_TARGET_PLUGINS[@]}"; do
      [ "$selected" = "$candidate" ] && return 0
    done
    return 1
  }

  is_product_plugin() {
    local candidate="$1"
    for known in "${PRODUCT_PLUGINS[@]}"; do
      [ "$known" = "$candidate" ] && return 0
    done
    return 1
  }

  syncs_all_plugins=1
  for name in "${ALL_PLUGINS[@]}"; do
    if [ "$RELEASE_CHANNEL" = "production" ] && is_alpha_plugin "$name"; then
      continue
    fi
    if [ "$RELEASE_CHANNEL" = "production" ] && [ "$EXPLICIT_PLUGIN_SCOPE" -eq 0 ] && is_prod_opt_in_beta_plugin "$name"; then
      continue
    fi
    targets_plugin "$name" || syncs_all_plugins=0
  done

  # pnpm removes every self-reference from node_modules before resolving the
  # selected packages. We can rebuild only product packages and the verified
  # profile-local kit below; reject every other old profile entry before any
  # source, manifest, or node_modules write.
  while IFS=$'\t' read -r dependency_name dependency_spec; do
    [ -n "$dependency_name" ] || continue
    case "$dependency_spec" in
      "file:node_modules/$dependency_name"|"file:./node_modules/$dependency_name")
        if [ "$dependency_name" = "dsh-ui-kit" ]; then
          LEGACY_KIT_SELF_REFERENCE=1
        fi
        if [ "$dependency_name" != "dsh-ui-kit" ] && ! is_product_plugin "$dependency_name"; then
          echo "✗ 检测到非产品旧自引用 $dependency_name = ${dependency_spec}；sync-stable 无法重建该依赖，请先通过官方完整 profile 安装建立它。" >&2
          exit 1
        fi
        ;;
    esac
  done < <(node -e "const fs=require('fs');try{const m=JSON.parse(fs.readFileSync(process.argv[1],'utf8'));for(const [n,s] of Object.entries(m.dependencies||{}))if(typeof s==='string')process.stdout.write(n+'\\t'+s+'\\n')}catch{}" "$PROFILE/package.json")

  # `file:node_modules/<name>` is an obsolete self-reference, not a source
  # we can preserve. A sync can establish the new layout only when its caller
  # explicitly selected every still-legacy package from the current source.
  for name in "${PRODUCT_PLUGINS[@]}"; do
    if [ "$RELEASE_CHANNEL" = "production" ] && is_alpha_plugin "$name"; then
      continue
    fi
    if [ "$RELEASE_CHANNEL" = "production" ] && [ "$EXPLICIT_PLUGIN_SCOPE" -eq 0 ] && is_prod_opt_in_beta_plugin "$name" && ! targets_plugin "$name"; then
      dependency_spec=$(node -e "const fs=require('fs');const p=process.argv[1];const n=process.argv[2];try{const m=JSON.parse(fs.readFileSync(p,'utf8'));process.stdout.write(m.dependencies?.[n]||'')}catch{}" "$PROFILE/package.json" "$name")
      if [ "$dependency_spec" = "file:.materialize-snapshots/plugins/$name" ] && [ -f "$MANAGED_SOURCE_ROOT/$name/package.json" ]; then
        add_managed_plugin "$name"
      fi
      continue
    fi
    dependency_spec=$(node -e "const fs=require('fs');const p=process.argv[1];const n=process.argv[2];try{const m=JSON.parse(fs.readFileSync(p,'utf8'));process.stdout.write(m.dependencies?.[n]||'')}catch{}" "$PROFILE/package.json" "$name")
    case "$dependency_spec" in
      "file:node_modules/$name"|"file:./node_modules/$name")
        if ! targets_plugin "$name"; then
          echo "✗ 检测到未选中的旧物化依赖 $name = ${dependency_spec}；请用包含所有旧依赖的完整 sync 建立受管源。" >&2
          exit 1
        fi
        ;;
      "file:.materialize-snapshots/plugins/$name")
        if [ ! -f "$MANAGED_SOURCE_ROOT/$name/package.json" ]; then
          echo "✗ 受管物化源缺失: $MANAGED_SOURCE_ROOT/$name" >&2
          exit 1
        fi
        add_managed_plugin "$name"
        ;;
      "")
        ;;
      *)
        if ! targets_plugin "$name"; then
          echo "✗ 检测到未选中的非受管依赖 $name = ${dependency_spec}；请用包含该依赖的完整 sync 建立受管源。" >&2
          exit 1
        fi
        ;;
    esac
  done
  while IFS= read -r retained_name; do
    [ -n "$retained_name" ] || continue
    if [ "$retained_name" = "dsh-ui-kit" ] || is_product_plugin "$retained_name"; then
      continue
    fi
    if [ "$RELEASE_CHANNEL" = "production" ] && is_alpha_plugin "$retained_name"; then
      continue
    fi
    if [ ! -f "$PLUGINS_ROOT/$retained_name/package.json" ]; then
      continue
    fi
    if [ ! -f "$MANAGED_SOURCE_ROOT/$retained_name/package.json" ]; then
      echo "✗ 受管物化源缺失: $MANAGED_SOURCE_ROOT/$retained_name" >&2
      exit 1
    fi
    add_managed_plugin "$retained_name"
  done < <(node -e "const fs=require('fs');try{const m=JSON.parse(fs.readFileSync(process.argv[1],'utf8'));for(const [n,s] of Object.entries(m.dependencies||{}))if(s==='file:.materialize-snapshots/plugins/'+n)process.stdout.write(n+'\\n')}catch{}" "$PROFILE/package.json")

  ensure_managed_kit() {
    if [ ! -f "$MANAGED_KIT_SOURCE/package.json" ]; then
      echo "✗ 缺少受管 dsh-ui-kit: ${MANAGED_KIT_SOURCE}；请先通过官方完整 profile rebuild 建立稳定源。" >&2
      exit 1
    fi
    local kit_name
    kit_name=$(node -e "const fs=require('fs');process.stdout.write(JSON.parse(fs.readFileSync(process.argv[1],'utf8')).name||'')" "$MANAGED_KIT_SOURCE/package.json")
    if [ "$kit_name" != "dsh-ui-kit" ]; then
      echo "✗ 受管 dsh-ui-kit 身份错误: $MANAGED_KIT_SOURCE" >&2
      exit 1
    fi
    MANAGES_KIT=1
    echo "✓ 使用受管 dsh-ui-kit → $MANAGED_KIT_SOURCE"
  }

  source_declares_dsh_ui_kit() {
    node - "$1" "${2:-}" <<'EOF'
const fs = require('node:fs')
const path = require('node:path')
const { createRequire } = require('node:module')
const [manifestPath, packageRoot] = process.argv.slice(2)
const pkg = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) {
  throw new Error(`Invalid package manifest: ${manifestPath}`)
}
const deps = pkg.dependencies
if (deps === undefined) {
  process.stdout.write('0')
  process.exit(0)
}
if (!deps || typeof deps !== 'object' || Array.isArray(deps)) {
  throw new Error(`Invalid dependencies field in ${manifestPath}`)
}
if (!Object.hasOwn(deps, 'dsh-ui-kit')) {
  process.stdout.write('0')
  process.exit(0)
}
const spec = deps['dsh-ui-kit']
if (typeof spec !== 'string' || spec.length === 0 || spec !== spec.trim()) {
  throw new Error(`Invalid dsh-ui-kit dependency spec in ${manifestPath}`)
}
function isValidFileSpec(raw) {
  if (!raw.startsWith('file:')) return false
  const target = raw.slice(5)
  return target.length > 0 && !/[\s\0]/.test(target)
}
function loadSemver() {
  if (!packageRoot) return null
  for (const candidate of [path.join(packageRoot, 'package.json'), path.join(packageRoot, '..', 'package.json')]) {
    if (!fs.existsSync(candidate)) continue
    try {
      return createRequire(candidate)('semver')
    } catch {}
  }
  return null
}
function isWildcardToken(part) {
  return part === '*' || part === 'x' || part === 'X'
}
function isNumericPart(part) {
  return /^(?:0|[1-9]\d*)$/.test(part) && part.length <= 16 && Number.isSafeInteger(Number(part))
}
function isPartialVersion(raw) {
  if (!raw) return false
  const normalized = raw.startsWith('v') || raw.startsWith('V') ? raw.slice(1) : raw
  if (!normalized || normalized.startsWith('=')) return false
  const plusIdx = normalized.indexOf('+')
  const withoutBuild = plusIdx >= 0 ? normalized.slice(0, plusIdx) : normalized
  const build = plusIdx >= 0 ? normalized.slice(plusIdx + 1) : null
  if (build !== null && !/^[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*$/.test(build)) return false
  const dashIdx = withoutBuild.indexOf('-')
  const core = dashIdx >= 0 ? withoutBuild.slice(0, dashIdx) : withoutBuild
  const pre = dashIdx >= 0 ? withoutBuild.slice(dashIdx + 1) : null
  const parts = core.split('.')
  if (parts.length < 1 || parts.length > 3) return false
  let wildcardSeen = false
  for (const part of parts) {
    if (wildcardSeen) {
      if (!isWildcardToken(part)) return false
    } else if (isWildcardToken(part)) {
      wildcardSeen = true
    } else if (!isNumericPart(part)) {
      return false
    }
  }
  if (pre !== null) {
    if (wildcardSeen || parts.length !== 3) return false
    for (const id of pre.split('.')) {
      if (!id || !/^[0-9A-Za-z-]+$/.test(id)) return false
      if (/^\d+$/.test(id) && id.length > 1 && id.startsWith('0')) return false
    }
  }
  return true
}
function isComparator(token) {
  const match = /^(<=|>=|<|>|=|\^|~>|~)?(.+)$/.exec(token)
  return Boolean(match && isPartialVersion(match[2]))
}
function isValidSemverRange(raw) {
  if (raw.length > 256) return false
  if (raw === '*') return true
  const branches = raw.split('||')
  if (branches.length === 0) return false
  for (const rawBranch of branches) {
    const branch = rawBranch.trim().replace(/(<=|>=|<|>|=|\^|~>|~)\s+(?=[^\s<>=^~|-])/g, '$1')
    if (!branch) return false
    const hyphenParts = branch.split(/\s+-\s+/)
    if (hyphenParts.length === 2) {
      if (!isPartialVersion(hyphenParts[0].trim()) || !isPartialVersion(hyphenParts[1].trim())) return false
      continue
    }
    if (hyphenParts.length > 2) return false
    for (const token of branch.split(/\s+/)) {
      if (!isComparator(token)) return false
    }
  }
  return true
}
const semverLib = loadSemver()
const isValidSemver = semverLib ? semverLib.validRange(spec) !== null : isValidSemverRange(spec)
if (!isValidFileSpec(spec) && !isValidSemver) {
  throw new Error(`Invalid dsh-ui-kit dependency spec in ${manifestPath}: ${JSON.stringify(spec)}`)
}
process.stdout.write('1')
EOF
  }

  requires_managed_kit="$LEGACY_KIT_SELF_REFERENCE"
  managed_kit_spec=$(node -e "const fs=require('fs');const p=JSON.parse(fs.readFileSync(process.argv[1],'utf8'));process.stdout.write(p.dependencies?.['dsh-ui-kit']||'')" "$PROFILE/package.json")
  if [ "$managed_kit_spec" = "file:$MANAGED_DSH_UI_KIT_RELATIVE_PATH" ]; then
    requires_managed_kit=1
  fi
  for name in "${MANAGED_PLUGINS[@]-}"; do
    [ -n "$name" ] || continue
    if ! targets_plugin "$name"; then
      retained_needs_kit=$(source_declares_dsh_ui_kit "$MANAGED_SOURCE_ROOT/$name/package.json" "$PACKAGE_ROOT")
      if [ "$retained_needs_kit" = "1" ]; then
        requires_managed_kit=1
      fi
    fi
  done
  if [ "$requires_managed_kit" -eq 1 ]; then
    ensure_managed_kit
  fi
  for name in "${MANAGED_PLUGINS[@]-}"; do
    [ -n "$name" ] || continue
    if ! targets_plugin "$name"; then
      retained_kit_spec=$(node -e "const fs=require('fs');const p=JSON.parse(fs.readFileSync(process.argv[1],'utf8'));const deps=p.dependencies;if(deps&&Object.hasOwn(deps,'dsh-ui-kit'))process.stdout.write(String(deps['dsh-ui-kit']))" "$MANAGED_SOURCE_ROOT/$name/package.json")
      if [ -n "$retained_kit_spec" ] && [ "$retained_kit_spec" != "file:../dsh-ui-kit" ]; then
        echo "✗ 检测到未选中的受管快照 ${name} 仍使用非受管 dsh-ui-kit 依赖（${retained_kit_spec}）；请显式选中 ${name} 或运行完整 sync 重建受管快照。" >&2
        exit 1
      fi
    fi
  done

  # Validate every selected source and its stable-kit prerequisite before
  # materializing the first one, so a missing kit cannot leave a partial sync.
  for name in "${PROFILE_TARGET_PLUGINS[@]}"; do
    src="$PLUGINS_ROOT/$name"
    if [ ! -f "$src/package.json" ]; then
      echo "✗ 源码缺失: $src" >&2
      exit 1
    fi
    needs_kit=$(source_declares_dsh_ui_kit "$src/package.json" "$PACKAGE_ROOT")
    if [ "$needs_kit" = "1" ]; then
      ensure_managed_kit
    fi
  done

  # Reject external installation links before pnpm can write through them.
  node - "$PROFILE" <<'EOF'
const fs = require('node:fs')
const path = require('node:path')
const profile = process.argv[2]
const modules = path.join(profile, 'node_modules')
const manifest = JSON.parse(fs.readFileSync(path.join(profile, 'package.json'), 'utf8'))
for (const [name, spec] of Object.entries(manifest.dependencies || {})) {
  if (typeof spec === 'string' && spec.startsWith('link:')) throw new Error(`不允许外部安装 link: ${name}`)
  const installed = path.join(modules, name)
  if (!fs.lstatSync(installed, { throwIfNoEntry: false })?.isSymbolicLink()) continue
  const relative = path.relative(fs.realpathSync(modules), fs.realpathSync(installed))
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error(`已安装包解析到 profile 外部: ${name}`)
  }
}
EOF

  mkdir -p "$PROFILE/node_modules" "$MANAGED_SOURCE_ROOT"

  materialize_plugin_source() {
    local name="$1" src="$2" dst="$MANAGED_SOURCE_ROOT/$1"
    local needs_kit
    needs_kit=$(source_declares_dsh_ui_kit "$src/package.json" "$PACKAGE_ROOT")
    (
      staged_release=""
      rsync_filters=(--exclude node_modules --exclude '*.test.js' --exclude '*.spec.js')
      trap 'if [ -n "$staged_release" ]; then rm -rf -- "$staged_release"; fi' EXIT
      if [ "$name" = "omnimux" ] && [ "$RELEASE_CHANNEL" = "production" ] && [ -f "$src/lib/client.js" ]; then
        staged_release="$(mktemp -d)"
        node "$src/scripts/build-client.mjs" --package-dir "$staged_release" --release-channel "$RELEASE_CHANNEL"
        rsync_filters+=(--exclude '/lib/client.js' --exclude '/lib/featured-apps-data.js' --exclude '/lib/generation-core.js' --exclude '/lib/host-kit.js' --exclude '/lib/presets-catalog.js' --exclude '/src/release-channel.json')
      fi
      mkdir -p "$dst"
      rsync -aL --delete "${rsync_filters[@]}" "$src/" "$dst/"
      if [ -n "$staged_release" ]; then
        rsync -r --ignore-times "$staged_release/" "$dst/"
      elif [ "$name" = "omnimux" ]; then
        mkdir -p "$dst/src"
        node - "$dst/src/release-channel.json" "$RELEASE_CHANNEL" <<'EOF'
const fs = require('fs')
const [file, channel] = process.argv.slice(2)
if (!['development', 'production'].includes(channel)) throw new Error(`invalid release channel: ${channel}`)
fs.writeFileSync(file, JSON.stringify({ channel }, null, 2) + '\n', 'utf8')
EOF
      fi
    )
    if [ "$needs_kit" = "1" ]; then
      node - "$dst/package.json" <<'EOF'
const fs = require('fs')
const file = process.argv[2]
const manifest = JSON.parse(fs.readFileSync(file, 'utf8'))
manifest.dependencies['dsh-ui-kit'] = 'file:../dsh-ui-kit'
fs.writeFileSync(file, JSON.stringify(manifest, null, 2) + '\n', 'utf8')
EOF
    fi
    add_managed_plugin "$name"
  }

  for name in "${PROFILE_TARGET_PLUGINS[@]}"; do
    src="$PLUGINS_ROOT/$name"
    materialize_plugin_source "$name" "$src"
    echo "✓ $name 已物化进 $MANAGED_SOURCE_ROOT"
  done

  managed_plugins_csv=""
  if [ "${#MANAGED_PLUGINS[@]}" -gt 0 ]; then
    managed_plugins_csv=$(IFS=,; printf '%s' "${MANAGED_PLUGINS[*]}")
  fi

  # 依赖声明统一回 profile 外的受管 file: 源；声明了 dsh.bundle 的插件幂等写入加载名单。
  alpha_plugins_csv=$(IFS=,; printf '%s' "${ALPHA_PLUGINS[*]}")
  node - "$PROFILE" "$MANAGED_SOURCE_ROOT" "$syncs_all_plugins" "$MANAGES_KIT" "$managed_plugins_csv" "$RELEASE_CHANNEL" "$alpha_plugins_csv" "$ROOT" <<'EOF'
const fs = require('fs')
const path = require('path')
const [profile, managedRoot, pruneLegacy, managesKit, pluginsCsv, releaseChannel, alphaPluginsCsv, repoRoot] = process.argv.slice(2)
const isProduction = releaseChannel === 'production'
const alphaPlugins = alphaPluginsCsv ? alphaPluginsCsv.split(',') : []
const plugins = pluginsCsv ? pluginsCsv.split(',') : []
const file = path.join(profile, 'package.json')
if (!fs.existsSync(file)) {
  process.exit(0)
}
const manifest = JSON.parse(fs.readFileSync(file, 'utf8'))
if (!manifest.dependencies) manifest.dependencies = {}
if (!manifest.dsh) manifest.dsh = {}
if (!manifest.dsh.profile) manifest.dsh.profile = {}
if (!Array.isArray(manifest.dsh.profile.bundles)) manifest.dsh.profile.bundles = []
const bundles = manifest.dsh.profile.bundles
let depChanged = false
let bundleChanged = false

function declaresBundle(name) {
  const pkgFile = path.join(managedRoot, name, 'package.json')
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'))
    return pkg?.dsh?.bundle != null
  } catch {
    return false
  }
}

function readRetiredTierPlugins(rootDir) {
  if (!rootDir) return []
  const tiersFile = path.join(rootDir, 'app', 'config', 'plugin-tiers.json')
  if (!fs.existsSync(tiersFile)) return []
  try {
    const parsed = JSON.parse(fs.readFileSync(tiersFile, 'utf8'))
    return Array.isArray(parsed?.tiers?.retired)
      ? parsed.tiers.retired.filter((item) => typeof item === 'string' && item.trim())
      : []
  } catch {
    return []
  }
}

// 清理已知历史废弃/更名前的包名，以及 plugin-tiers.json 中的 retired 插件，
// 避免已退役插件（如 omnimux-pibrowse / omnimux-accounts / omnimux-publish）残留继续被加载。
const BASE_LEGACY_PRUNE_NAMES = ['dsh-video', 'dsh-omnimux', 'dsh-drama', 'dsh-publish', '@crosery/dsh-viewer']
const LEGACY_PRUNE_NAMES = pruneLegacy === '1'
  ? [...new Set([...BASE_LEGACY_PRUNE_NAMES, ...readRetiredTierPlugins(repoRoot)])]
  : []
for (const legacy of LEGACY_PRUNE_NAMES) {
  if (manifest.dependencies[legacy]) {
    delete manifest.dependencies[legacy]
    depChanged = true
  }
  let idx
  while ((idx = bundles.indexOf(legacy)) >= 0) {
    bundles.splice(idx, 1)
    bundleChanged = true
  }
  const legacyDir = path.join(profile, 'node_modules', legacy)
  if (fs.existsSync(legacyDir)) {
    fs.rmSync(legacyDir, { recursive: true, force: true })
    console.log(`  - 已清理历史残留/已退役包目录: ${legacy}`)
  }
  fs.rmSync(path.join(managedRoot, legacy), { recursive: true, force: true })
  const virtualStore = path.join(profile, 'node_modules', '.pnpm')
  if (fs.existsSync(virtualStore)) {
    const pnpmPrefix = legacy.replace('/', '+')
    for (const entry of fs.readdirSync(virtualStore)) {
      if (entry === pnpmPrefix || entry.startsWith(`${pnpmPrefix}@`)) {
        fs.rmSync(path.join(virtualStore, entry), { recursive: true, force: true })
      }
    }
  }
}

if (isProduction) {
  for (const excluded of alphaPlugins) {
    if (manifest.dependencies[excluded]) {
      delete manifest.dependencies[excluded]
      depChanged = true
    }
    let idx
    while ((idx = bundles.indexOf(excluded)) >= 0) {
      bundles.splice(idx, 1)
      bundleChanged = true
    }
    const excludedDir = path.join(profile, 'node_modules', excluded)
    if (fs.existsSync(excludedDir)) {
      fs.rmSync(excludedDir, { recursive: true, force: true })
      console.log(`  - [production] 已清理 Alpha 运行时包目录: ${excluded}`)
    }
    fs.rmSync(path.join(managedRoot, excluded), { recursive: true, force: true })
    const virtualStore = path.join(profile, 'node_modules', '.pnpm')
    if (fs.existsSync(virtualStore)) {
      for (const entry of fs.readdirSync(virtualStore)) {
        if (entry === excluded || entry.startsWith(`${excluded}@`)) {
          fs.rmSync(path.join(virtualStore, entry), { recursive: true, force: true })
        }
      }
    }
  }
}

if (managesKit === '1') {
  manifest.dependencies['dsh-ui-kit'] = 'file:.materialize-snapshots/plugins/dsh-ui-kit'
  depChanged = true
}

for (const name of plugins) {
  const targetSpec = `file:.materialize-snapshots/plugins/${name}`
  if (manifest.dependencies[name] !== targetSpec) {
    manifest.dependencies[name] = targetSpec
    depChanged = true
  }
  const pluginPkgPath = path.join(managedRoot, name, 'package.json')
  if (fs.existsSync(pluginPkgPath)) {
    try {
      const pluginPkg = JSON.parse(fs.readFileSync(pluginPkgPath, 'utf8'))
      for (const [dep, ver] of Object.entries(pluginPkg.dependencies || {})) {
        if (!dep.startsWith('file:') && typeof ver === 'string' && !ver.startsWith('file:') && !manifest.dependencies[dep]) {
          manifest.dependencies[dep] = ver
          depChanged = true
        }
      }
    } catch {}
  }
  if (declaresBundle(name)) {
    if (!bundles.includes(name)) {
      bundles.push(name)
      bundleChanged = true
    }
  } else {
    const idx = bundles.indexOf(name)
    if (idx >= 0) {
      bundles.splice(idx, 1)
      bundleChanged = true
    }
  }
}

// Bundle patch order is load order. dsh-base inserts the shared rows
// (including `llm-pi-ai`); product plugins like omnimux patch those rows by
// id. If omnimux is listed before dsh-base, the loader logs
// `patch: entry llm-pi-ai not found`, the omnimux LLM route never registers,
// and workflow textComplete fails with NO_ADAPTER for provider "omnimux".
const CORE_BUNDLE_PREFIX = [
  '@deepseek-ai/dsh-base',
  '@deepseek-ai/dsh-web-app',
]
function normalizeBundleOrder(list) {
  const seen = new Set()
  const ordered = []
  for (const name of CORE_BUNDLE_PREFIX) {
    if (list.includes(name) && !seen.has(name)) {
      ordered.push(name)
      seen.add(name)
    }
  }
  for (const name of list) {
    if (!seen.has(name)) {
      ordered.push(name)
      seen.add(name)
    }
  }
  return ordered
}
const normalized = normalizeBundleOrder(bundles)
if (normalized.length !== bundles.length || normalized.some((name, i) => name !== bundles[i])) {
  manifest.dsh.profile.bundles = normalized
  bundleChanged = true
  console.log('  ✓ 纠正 bundles 顺序：核心包 (@deepseek-ai/dsh-base …) 必须先于 omnimux')
}

if (depChanged || bundleChanged) {
  fs.writeFileSync(file, JSON.stringify(manifest, null, 2) + '\n', 'utf8')
  console.log(`  ✓ 更新 ${file} (dependencies/bundles)`)
}
EOF

  # pnpm 11 对同版本 directory file: 依赖会保留现有安装入口，即使受管 source
  # 已由本轮 rsync 替换。暂存范围必须覆盖下方核验会检查的每一个受管 file: 入口
  # （MANAGED_PLUGINS），否则「本轮未选中、但内容已变」的受管包仍以旧副本存在，
  # 核验会以指纹不匹配中止整批物化。并上本轮选中项以覆盖尚未进入 manifest 的新包；
  # 两者都仍要求 manifest 精确声明为受管 file:。失败时恢复原安装入口。
  REFRESH_FILE_PACKAGES=()
  add_refresh_file_package() {
    local candidate="$1" existing
    for existing in "${REFRESH_FILE_PACKAGES[@]-}"; do
      [ "$existing" = "$candidate" ] && return 0
    done
    REFRESH_FILE_PACKAGES+=("$candidate")
  }
  for name in "${MANAGED_PLUGINS[@]-}" "${PROFILE_TARGET_PLUGINS[@]-}"; do
    [ -n "$name" ] || continue
    dependency_spec=$(node -e "const fs=require('fs');const p=JSON.parse(fs.readFileSync(process.argv[1],'utf8'));process.stdout.write(p.dependencies?.[process.argv[2]]||'')" "$PROFILE/package.json" "$name")
    if [ "$dependency_spec" = "file:.materialize-snapshots/plugins/$name" ]; then
      add_refresh_file_package "$name"
    fi
  done
  if [ "$syncs_all_plugins" -eq 1 ] && [ "$MANAGES_KIT" -eq 1 ]; then
    dependency_spec=$(node -e "const fs=require('fs');const p=JSON.parse(fs.readFileSync(process.argv[1],'utf8'));process.stdout.write(p.dependencies?.['dsh-ui-kit']||'')" "$PROFILE/package.json")
    if [ "$dependency_spec" = "file:.materialize-snapshots/plugins/dsh-ui-kit" ]; then
      add_refresh_file_package "dsh-ui-kit"
    fi
  fi

  REFRESH_BACKUP_DIR=""
  REFRESH_BACKED_UP=()
  WORKSPACE_BACKUP_FILE=""
  LOCKFILE_BACKUP_FILE=""
  backup_refresh_entry() {
    local package_name="$1" installed existing
    for existing in ${REFRESH_BACKED_UP[@]+"${REFRESH_BACKED_UP[@]}"}; do
      [ "$existing" = "$package_name" ] && return 0
    done
    installed="$PROFILE/node_modules/$package_name"
    if [ -e "$installed" ] || [ -L "$installed" ]; then
      mkdir -p "$REFRESH_BACKUP_DIR/$(dirname "$package_name")"
      mv "$installed" "$REFRESH_BACKUP_DIR/$package_name" || return 1
      REFRESH_BACKED_UP+=("$package_name")
    fi
  }
  restore_refresh_entries() {
    local package_name installed backup
    [ -n "$REFRESH_BACKUP_DIR" ] || return 0
    if [ -n "$WORKSPACE_BACKUP_FILE" ] && [ -e "$WORKSPACE_BACKUP_FILE" ]; then
      mv "$WORKSPACE_BACKUP_FILE" "$PROFILE/pnpm-workspace.yaml"
    fi
    if [ -n "$LOCKFILE_BACKUP_FILE" ] && [ -e "$LOCKFILE_BACKUP_FILE" ]; then
      mv "$LOCKFILE_BACKUP_FILE" "$PROFILE/pnpm-lock.yaml"
    fi
    for package_name in ${REFRESH_BACKED_UP[@]+"${REFRESH_BACKED_UP[@]}"}; do
      [ -n "$package_name" ] || continue
      installed="$PROFILE/node_modules/$package_name"
      backup="$REFRESH_BACKUP_DIR/$package_name"
      if [ -e "$backup" ] || [ -L "$backup" ]; then
        if [ -e "$installed" ] || [ -L "$installed" ]; then
          rm -rf "$installed"
        fi
        mkdir -p "$(dirname "$installed")"
        mv "$backup" "$installed"
        # 若 pnpm 切换 linker 清除了 .pnpm/，恢复回来的原 isolated 软链会变为悬空链接；
        # 清理悬空软链，避免下次运行 sync-stable.sh 在 realpathSync 处直接报错。
        if [ -L "$installed" ] && [ ! -e "$installed" ]; then
          rm -f "$installed"
        fi
      fi
    done
    if [ -n "$WORKSPACE_BACKUP_FILE" ] && [ -d "$PROFILE/node_modules" ]; then
      local dangling_entry
      for dangling_entry in "$PROFILE/node_modules"/* "$PROFILE/node_modules"/@*/*; do
        if [ -L "$dangling_entry" ] && [ ! -e "$dangling_entry" ]; then
          rm -f "$dangling_entry"
        fi
      done
    fi
    rm -rf "$REFRESH_BACKUP_DIR"
    REFRESH_BACKUP_DIR=""
    WORKSPACE_BACKUP_FILE=""
    LOCKFILE_BACKUP_FILE=""
  }
  if [ "${#REFRESH_FILE_PACKAGES[@]}" -gt 0 ]; then
    if ! REFRESH_BACKUP_DIR="$(mktemp -d "$PROFILE/.pnpm-file-refresh.XXXXXX")"; then
      echo "✗ 无法创建 profile-local file: 刷新备份目录: ${PROFILE}" >&2
      exit 1
    fi
    for name in "${REFRESH_FILE_PACKAGES[@]}"; do
      if ! backup_refresh_entry "$name"; then
        restore_refresh_entries
        echo "✗ 无法暂存受管 file: 安装入口: $PROFILE/node_modules/$name" >&2
        exit 1
      fi
    done
    echo "  → 刷新本轮受管 file: 入口 (${REFRESH_FILE_PACKAGES[*]})"
  fi

  # 旧版 profile 迁移若写下了裸 `packages: []`，pnpm 11 会退回 isolated + autoInstallPeers=true
  # 并把宿主 peer 依赖（@deepseek-ai/*）装进 profile，引发代际漂移。仅在确认只含裸 `packages: []` 时
  # 按 DSH 规范补齐 nodeLinker/autoInstallPeers，并纳入事务回滚目录。
  if [ -L "$PROFILE/pnpm-workspace.yaml" ]; then
    restore_refresh_entries
    echo "✗ 不允许符号链接形式的 profile pnpm-workspace.yaml: $PROFILE/pnpm-workspace.yaml" >&2
    exit 1
  fi
  if [ -f "$PROFILE/pnpm-workspace.yaml" ]; then
    if ! should_repair_workspace="$(node -e '
const fs = require("fs");
const lines = fs.readFileSync(process.argv[1], "utf8")
  .split(/\r?\n/)
  .map((line) => line.replace(/#.*$/, "").trim())
  .filter(Boolean);
process.stdout.write(lines.length === 1 && /^packages:\s*\[\s*\]$/.test(lines[0]) ? "1" : "0");
' "$PROFILE/pnpm-workspace.yaml")"; then
      restore_refresh_entries
      echo "✗ 无法检查 profile pnpm-workspace.yaml: $PROFILE/pnpm-workspace.yaml" >&2
      exit 1
    fi
    if [ "$should_repair_workspace" = "1" ]; then
      if [ -z "$REFRESH_BACKUP_DIR" ]; then
        if ! REFRESH_BACKUP_DIR="$(mktemp -d "$PROFILE/.pnpm-file-refresh.XXXXXX")"; then
          echo "✗ 无法创建 profile-local file: 刷新备份目录: ${PROFILE}" >&2
          exit 1
        fi
      fi
      workspace_backup_target="$REFRESH_BACKUP_DIR/.pnpm-workspace.yaml.orig"
      if ! cp "$PROFILE/pnpm-workspace.yaml" "$workspace_backup_target"; then
        rm -f "$workspace_backup_target"
        restore_refresh_entries
        echo "✗ 无法备份 profile pnpm-workspace.yaml: $PROFILE/pnpm-workspace.yaml" >&2
        exit 1
      fi
      WORKSPACE_BACKUP_FILE="$workspace_backup_target"
      if [ -L "$PROFILE/pnpm-lock.yaml" ]; then
        restore_refresh_entries
        echo "✗ 不允许符号链接形式的 profile pnpm-lock.yaml: $PROFILE/pnpm-lock.yaml" >&2
        exit 1
      elif [ -f "$PROFILE/pnpm-lock.yaml" ]; then
        lockfile_backup_target="$REFRESH_BACKUP_DIR/.pnpm-lock.yaml.orig"
        if ! cp "$PROFILE/pnpm-lock.yaml" "$lockfile_backup_target"; then
          rm -f "$lockfile_backup_target"
          restore_refresh_entries
          echo "✗ 无法备份 profile pnpm-lock.yaml: $PROFILE/pnpm-lock.yaml" >&2
          exit 1
        fi
        LOCKFILE_BACKUP_FILE="$lockfile_backup_target"
      fi
      if ! (printf '%s\n' \
        'packages:' \
        '  - .' \
        '' \
        'nodeLinker: hoisted' \
        'autoInstallPeers: false' \
        > "$PROFILE/pnpm-workspace.yaml"); then
        restore_refresh_entries
        echo "✗ 无法更新 profile pnpm-workspace.yaml: $PROFILE/pnpm-workspace.yaml" >&2
        exit 1
      fi
      echo "  ✓ 修复 profile pnpm-workspace.yaml（补齐 nodeLinker: hoisted 与 autoInstallPeers: false）"
    fi
  fi

  # 写入后由 pnpm 构造 profile 下的 node_modules 符号拓扑。安装失败恢复被暂存的
  # 入口，避免留下缺包；成功后仍由下方的全内容 fingerprint 校验最终结果。
  echo "  → 刷新 profile 依赖 (corepack pnpm install)..."
  # The selected entries were moved above; workspace freshness cannot prove they exist.
  if ! (cd "$PROFILE" && pnpm_config_frozen_lockfile=false pnpm_config_optimistic_repeat_install=false pnpm_config_minimum_release_age=0 pnpm_config_confirm_modules_purge=false corepack pnpm install); then
    restore_refresh_entries
    echo "✗ pnpm 刷新 profile 依赖失败；已恢复本轮暂存的 file: 安装入口。" >&2
    exit 1
  fi
  # 安装后同时核验 package 身份、声明入口和内容指纹；不能只相信 pnpm 退出码。
  if ! node - "$PROFILE" "$MANAGED_SOURCE_ROOT" "$MANAGES_KIT" "$managed_plugins_csv" "$RELEASE_CHANNEL" "$alpha_plugins_csv" <<'EOF'
const crypto = require('crypto')
const { spawnSync } = require('child_process')
const fs = require('fs')
const path = require('path')
const [profile, managedRoot, managesKit, pluginsCsv, releaseChannel, alphaPluginsCsv] = process.argv.slice(2)
const plugins = pluginsCsv ? pluginsCsv.split(',') : []
const alphaPlugins = alphaPluginsCsv ? alphaPluginsCsv.split(',') : []
const manifest = JSON.parse(fs.readFileSync(path.join(profile, 'package.json'), 'utf8'))
const fingerprint = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
const packedFiles = root => {
  // npm runs `prepare` even for `npm pack --dry-run --ignore-scripts`, and a
  // managed plugin's prepare needs devDependencies the packaged source tree does
  // not carry (omnimux builds its client with esbuild), so the verification
  // failed on every Profile. pnpm's pack honours --config.ignore-scripts.
  const result = spawnSync('corepack', ['pnpm', '--config.ignore-scripts=true', 'pack', '--dry-run', '--json'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  })
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || '').trim() || `exit ${result.status}`
    throw new Error(`pnpm pack 物化核验失败: ${root}: ${detail}`)
  }
  const records = JSON.parse(result.stdout)
  // npm returns an array of records; pnpm returns one record object.
  const entries = Array.isArray(records) ? records.flatMap(record => record?.files || []) : (records?.files || [])
  return entries.map(item => typeof item === 'string' ? item : item?.path).filter(item => typeof item === 'string')
}
const isFile = file => {
  try {
    return fs.statSync(file).isFile()
  } catch {
    return false
  }
}
const inside = (root, file) => {
  const rel = path.relative(root, file)
  return rel && !rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel)
}
const verifyPackedFiles = (name, sourceRoot, installedRoot) => {
  for (const rel of packedFiles(sourceRoot)) {
    const sourceFile = path.resolve(sourceRoot, rel)
    const installedFile = path.resolve(installedRoot, rel)
    if (!inside(sourceRoot, sourceFile) || !inside(installedRoot, installedFile) || !isFile(sourceFile) || !isFile(installedFile)) {
      throw new Error(`已安装包打包文件缺失: ${name} → ${rel}`)
    }
    if (fingerprint(sourceFile) !== fingerprint(installedFile)) {
      throw new Error(`已安装包打包文件指纹不匹配: ${name} → ${rel}`)
    }
  }
}
const profileModules = fs.realpathSync(path.join(profile, 'node_modules'))
if (releaseChannel === 'production') {
  const bundles = Array.isArray(manifest.dsh?.profile?.bundles) ? manifest.dsh.profile.bundles : []
  const virtualStore = path.join(profileModules, '.pnpm')
  const virtualEntries = fs.existsSync(virtualStore) ? fs.readdirSync(virtualStore) : []
  for (const name of alphaPlugins) {
    if (manifest.dependencies?.[name] || bundles.includes(name)) throw new Error(`production manifest retains Alpha plugin: ${name}`)
    if (fs.existsSync(path.join(managedRoot, name))) throw new Error(`production snapshot retains Alpha plugin: ${name}`)
    if (fs.existsSync(path.join(profileModules, name))) throw new Error(`production node_modules retains Alpha plugin: ${name}`)
    if (virtualEntries.some(entry => entry === name || entry.startsWith(`${name}@`))) {
      throw new Error(`production pnpm store retains Alpha plugin: ${name}`)
    }
  }
}
if (managesKit === '1') {
  const kitSource = path.join(managedRoot, 'dsh-ui-kit')
  const kitInstalled = path.join(profile, 'node_modules', 'dsh-ui-kit')
  if (manifest.dependencies?.['dsh-ui-kit'] !== 'file:.materialize-snapshots/plugins/dsh-ui-kit') {
    throw new Error('受管 dsh-ui-kit 依赖声明错误')
  }
  if (!inside(profileModules, fs.realpathSync(kitInstalled))) {
    throw new Error('已安装 dsh-ui-kit 解析到 profile 外部')
  }
  verifyPackedFiles('dsh-ui-kit', kitSource, kitInstalled)
}
for (const name of plugins) {
  const expectedSpec = `file:.materialize-snapshots/plugins/${name}`
  if (manifest.dependencies?.[name] !== expectedSpec) {
    throw new Error(`受管依赖声明错误: ${name} = ${manifest.dependencies?.[name] ?? '(missing)'}`)
  }
  const sourceRoot = path.join(managedRoot, name)
  const installedRoot = path.join(profile, 'node_modules', name)
  if (!inside(profileModules, fs.realpathSync(installedRoot))) {
    throw new Error(`已安装包解析到 profile 外部: ${name}`)
  }
  const sourcePackage = JSON.parse(fs.readFileSync(path.join(sourceRoot, 'package.json'), 'utf8'))
  const installedPackage = JSON.parse(fs.readFileSync(path.join(installedRoot, 'package.json'), 'utf8'))
  if (installedPackage.name !== sourcePackage.name || installedPackage.version !== sourcePackage.version) {
    throw new Error(`已安装包身份不匹配: ${name}`)
  }
  const entry = typeof sourcePackage.main === 'string' ? sourcePackage.main : 'index.js'
  const sourceEntry = path.resolve(sourceRoot, entry)
  const installedEntry = path.resolve(installedRoot, entry)
  if (!inside(sourceRoot, sourceEntry) || !inside(installedRoot, installedEntry) || !isFile(sourceEntry) || !isFile(installedEntry)) {
    throw new Error(`已安装包入口缺失: ${name} → ${entry}`)
  }
  const packed = packedFiles(sourceRoot)
  verifyPackedFiles(name, sourceRoot, installedRoot)
  if (sourcePackage.dependencies && Object.hasOwn(sourcePackage.dependencies, 'dsh-ui-kit')) {
    if (sourcePackage.dependencies['dsh-ui-kit'] !== 'file:../dsh-ui-kit') {
      throw new Error(`受管快照 dsh-ui-kit 依赖未规范化: ${name}`)
    }
    const resolvedKitPackage = require.resolve('dsh-ui-kit/package.json', { paths: [installedRoot] })
    const managedKitDir = path.join(managedRoot, 'dsh-ui-kit')
    const resolvedKitRoot = path.dirname(resolvedKitPackage)
    if (!inside(profileModules, fs.realpathSync(resolvedKitPackage)) || fingerprint(resolvedKitPackage) !== fingerprint(path.join(managedKitDir, 'package.json'))) {
      throw new Error(`已安装包 dsh-ui-kit 解析错误: ${name}`)
    }
    const profileKitDir = path.join(profile, 'node_modules', 'dsh-ui-kit')
    if (!isFile(path.join(profileKitDir, 'package.json')) || fs.realpathSync(resolvedKitRoot) !== fs.realpathSync(profileKitDir)) {
      verifyPackedFiles('dsh-ui-kit', managedKitDir, resolvedKitRoot)
    }
  }
  console.log(`  ✓ 已核验 ${name}@${sourcePackage.version} ${entry} + ${packed.length} 个打包文件`)
}
EOF
  then
    restore_refresh_entries
    echo "✗ profile 依赖刷新后的物化核验失败；已恢复本轮暂存的 file: 安装入口。" >&2
    exit 1
  fi

  # 物化后依赖快照校验（Issue #3761）：新版宿主启动断言 preset owned 依赖必须指向受管快照；
  # 这里提前指名失败（缺快照 / 悬空插件清单条目），避免只能等 App 启动才发现。
  if ! node "$SCRIPT_ROOT/verify-profile-dependency-snapshots.mjs" "$PROFILE"; then
    restore_refresh_entries
    echo "✗ Profile 依赖快照校验失败（存在未快照化的 owned 依赖或悬空插件清单条目）；已恢复暂存的安装入口，中止物化。" >&2
    exit 1
  fi

  # 执行物化后启动演练预检（Materialize Pre-flight / Dry Run）：模拟真实 apply(ctx) 执行与工具契约校验
  if ! node "$SCRIPT_ROOT/verify-profile-preflight.mjs" "$PROFILE"; then
    restore_refresh_entries
    echo "✗ Profile 启动预检演练失败（apply(ctx) 抛错或工具契约不合规）；已恢复暂存的安装入口，中止物化。" >&2
    exit 1
  fi

  if [ -n "$REFRESH_BACKUP_DIR" ]; then
    rm -rf "$REFRESH_BACKUP_DIR"
    REFRESH_BACKUP_DIR=""
    WORKSPACE_BACKUP_FILE=""
    LOCKFILE_BACKUP_FILE=""
  fi
done

echo "✅ 插件物化完成。"
