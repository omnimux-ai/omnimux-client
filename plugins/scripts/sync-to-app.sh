#!/bin/bash
# sync-to-app.sh — 合并后同步：先构建产物，再物化进目标 profile。
#
# 默认行为：仅物化到开发版 ~/.omnimux-dev（安全隔离，避免污染生产环境）。
# 可选参数：可通过 --prod / --all 或 --target 指定同步到其他受管环境。
# 规范：docs/contracts/dev-pipeline.md
#
# 用法：
#   plugins/scripts/sync-to-app.sh                     # 默认：构建并同步全部清单插件到 ~/.omnimux-dev
#   plugins/scripts/sync-to-app.sh omnimux-assets       # 默认：只同步一个插件到 ~/.omnimux-dev
#   plugins/scripts/sync-to-app.sh --isolated omnimux   # 从最新 origin/main 临时 detached worktree 隔离物化（不依赖主检出状态）
#   plugins/scripts/sync-to-app.sh --isolated --wait omnimux  # 遇锁自动排队等待（默认 900s，可用 --wait=<秒> 指定）；目标已覆盖则跳过
#   plugins/scripts/sync-to-app.sh --force omnimux      # 忽略来源 SHA 幂等跳过，强制重新物化
#   plugins/scripts/sync-to-app.sh --prod               # 同步到正式版 ~/.omnimux
#   plugins/scripts/sync-to-app.sh --all                # 广播同步到全部受管 Profile (~/.omnimux-dev, ~/.omnimux)
#   plugins/scripts/sync-to-app.sh --target=dev,prod    # 自定义多目标同步
#   plugins/scripts/sync-to-app.sh --skip-build omnimux-assets
#
# 主入口（推荐）：在仓根运行
#   cd plugins && pnpm sync [插件...] [--isolated] [--prod|--all]
set -euo pipefail

SCRIPT_ROOT="$(cd "$(dirname "$0")" && pwd)"
# The directory that owns scripts/ and plugins/: the product root in the old
# single-product checkout, or the pnpm workspace root (plugins/) in the
# omnimux-client monorepo.
PACKAGE_ROOT="$(cd "$SCRIPT_ROOT/.." && pwd)"
# Git identity always belongs to the whole repository. In the monorepo that is
# the parent of the plugin workspace, so the clean/main gate must inspect it
# instead of assuming PACKAGE_ROOT itself is a Git root.
# Inherited GIT_DIR / GIT_WORK_TREE must never redirect ROOT or --isolated worktree ops.
for variable in ${!GIT_@}; do unset "$variable"; done
export GIT_NO_REPLACE_OBJECTS=1
ROOT="$(git -C "$PACKAGE_ROOT" rev-parse --show-toplevel 2>/dev/null || echo "$PACKAGE_ROOT")"
PLUGINS_ROOT="${OMNIMUX_PLUGINS_DIR:-$PACKAGE_ROOT/plugins}"
ORIGINAL_ARGS=("$@")

usage() {
  sed -n '2,18p' "$0"
  exit 1
}

is_non_negative_number() {
  node -e 'const s = String(process.argv[1] ?? ""); const v = Number(s); process.exit(/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(s) && Number.isFinite(v) && Number.isFinite(v * 1000) && v >= 0 ? 0 : 1)' "${1:-}" 2>/dev/null
}

DEFAULT_LOCK_WAIT_SECONDS=900
LOCK_WAIT_SECONDS=0
if [ -n "${OMNIMUX_LOCK_WAIT_SECONDS:-}" ]; then
  if ! is_non_negative_number "$OMNIMUX_LOCK_WAIT_SECONDS"; then
    echo "❌ sync: OMNIMUX_LOCK_WAIT_SECONDS 必须是非负十进制数（当前: ${OMNIMUX_LOCK_WAIT_SECONDS}）。" >&2
    exit 1
  fi
  LOCK_WAIT_SECONDS="$OMNIMUX_LOCK_WAIT_SECONDS"
fi
SYNC_FORCE=0
if [ "${OMNIMUX_SYNC_FORCE:-0}" = "1" ]; then
  SYNC_FORCE=1
fi

# Build JSON payload for profile-lock-archive.py check-sync-source / record-sync-source.
sync_source_payload_json() {
  local repo_root="$1" source_sha="$2" allow_unmerged="$3" explicit_scope="$4"
  shift 4
  python3 - "$repo_root" "$source_sha" "$allow_unmerged" "$explicit_scope" "$@" <<'PY'
import json, sys
repo_root, source_sha, allow_unmerged, explicit_scope = sys.argv[1:5]
args = sys.argv[5:]
split = args.index("--")
profiles = []
for entry in args[:split]:
    prof, channel, plugins_csv = entry.split("\t", 2)
    plugins = [p for p in plugins_csv.split(",") if p]
    profiles.append({
        "profile": prof,
        "releaseChannel": channel,
        "plugins": plugins,
        "fullScope": explicit_scope == "0",
    })
print(json.dumps({
    "repoRoot": repo_root,
    "sourceSha": source_sha,
    "allowUnmerged": bool(allow_unmerged),
    "profiles": profiles,
}))
PY
}

# Compute per-profile effective plugin list (mirrors production Alpha/opt-in filtering).
build_profile_provenance_specs() {
  local explicit_scope="$1" alpha_csv="$2" requested_csv="$3"
  shift 3
  local prof channel effective
  PROFILE_PROVENANCE_SPECS=()
  for prof in "$@"; do
    channel="$(resolve_omnimux_release_channel "$prof")"
    effective="$(python3 - "$channel" "$explicit_scope" "$alpha_csv" "$requested_csv" <<'PY'
import sys
channel, explicit_scope, alpha_csv, requested_csv = sys.argv[1:5]
alpha = set(p for p in alpha_csv.split(",") if p)
requested = [p for p in requested_csv.split(",") if p]
opt_in = {"omnimux-bots", "omnimux-influencer", "omnimux-social", "omnimux-tiktok-selection"}
out = []
for name in requested:
    if channel == "production":
        if name in alpha:
            continue
        if explicit_scope == "0" and name in opt_in:
            continue
    out.append(name)
print(",".join(out))
PY
)"
    PROFILE_PROVENANCE_SPECS+=("${prof}"$'\t'"${channel}"$'\t'"${effective}")
  done
}

ISOLATED_REQUESTED=0
ISOLATED_SKIP_BUILD=0
MANAGED_REQUESTED=0
ISOLATED_FORWARD_ARGS=()
ISO_TARGET_SELECTION=()
ISO_PLUGINS=()
if [ "$#" -gt 0 ]; then
  _iso_args=("$@")
  _iso_len="${#_iso_args[@]}"
  _i=0
  while [ "$_i" -lt "$_iso_len" ]; do
    arg="${_iso_args[$_i]}"
    case "$arg" in
      -h|--help) usage ;;
      --isolated) ISOLATED_REQUESTED=1 ;;
      --no-wait)
        LOCK_WAIT_SECONDS=0
        ISOLATED_FORWARD_ARGS+=("$arg")
        ;;
      --wait)
        _next_i=$((_i + 1))
        if [ "$_next_i" -lt "$_iso_len" ] && is_non_negative_number "${_iso_args[$_next_i]}"; then
          LOCK_WAIT_SECONDS="${_iso_args[$_next_i]}"
          ISOLATED_FORWARD_ARGS+=("$arg" "${_iso_args[$_next_i]}")
          _i="$_next_i"
        else
          LOCK_WAIT_SECONDS="$DEFAULT_LOCK_WAIT_SECONDS"
          ISOLATED_FORWARD_ARGS+=("$arg")
        fi
        ;;
      --wait=*)
        _wait_val="${arg#--wait=}"
        if ! is_non_negative_number "$_wait_val"; then
          echo "❌ sync: --wait 秒数无效（当前: ${_wait_val}）。" >&2
          exit 1
        fi
        LOCK_WAIT_SECONDS="$_wait_val"
        ISOLATED_FORWARD_ARGS+=("$arg")
        ;;
      --force)
        SYNC_FORCE=1
        ISOLATED_FORWARD_ARGS+=("$arg")
        ;;
      --managed-tarball*|--expect-*|--recover-managed-tarball*)
        MANAGED_REQUESTED=1
        ISOLATED_FORWARD_ARGS+=("$arg")
        ;;
      --skip-build)
        ISOLATED_SKIP_BUILD=1
        ISOLATED_FORWARD_ARGS+=("$arg")
        ;;
      --dev|--omnimux-dev)
        ISO_TARGET_SELECTION+=("dev")
        ISOLATED_FORWARD_ARGS+=("$arg")
        ;;
      --prod|--omnimux)
        ISO_TARGET_SELECTION+=("prod")
        ISOLATED_FORWARD_ARGS+=("$arg")
        ;;
      --all|--broadcast|--all-profiles)
        ISO_TARGET_SELECTION+=("all")
        ISOLATED_FORWARD_ARGS+=("$arg")
        ;;
      --target=*|--profile=*)
        IFS=',' read -ra _iso_parts <<< "${arg#*=}"
        for _p in ${_iso_parts[@]+"${_iso_parts[@]}"}; do
          [ -n "$_p" ] && ISO_TARGET_SELECTION+=("$_p")
        done
        ISOLATED_FORWARD_ARGS+=("$arg")
        ;;
      --target|--profile)
        _next_i=$((_i + 1))
        ISOLATED_FORWARD_ARGS+=("$arg")
        if [ "$_next_i" -lt "$_iso_len" ]; then
          IFS=',' read -ra _iso_parts <<< "${_iso_args[$_next_i]}"
          for _p in ${_iso_parts[@]+"${_iso_parts[@]}"}; do
            [ -n "$_p" ] && ISO_TARGET_SELECTION+=("$_p")
          done
          ISOLATED_FORWARD_ARGS+=("${_iso_args[$_next_i]}")
          _i="$_next_i"
        fi
        ;;
      --*) ISOLATED_FORWARD_ARGS+=("$arg") ;;
      *)
        ISO_PLUGINS+=("$arg")
        ISOLATED_FORWARD_ARGS+=("$arg")
        ;;
    esac
    _i=$((_i + 1))
  done
fi

if [ "$ISOLATED_REQUESTED" -eq 1 ] && [ "$MANAGED_REQUESTED" -eq 1 ]; then
  echo '❌ sync: --isolated 不能与 --managed-tarball / --expect-* / --recover-managed-tarball 混用。' >&2
  exit 1
fi

if [ "$ISOLATED_REQUESTED" -eq 1 ] && [ "${OMNIMUX_SYNC_ISOLATED_ACTIVE:-0}" = "1" ]; then
  echo '❌ sync: 禁止嵌套或携带 OMNIMUX_SYNC_ISOLATED_ACTIVE=1 调用 --isolated。' >&2
  exit 1
fi

# Managed tarball mode is retired; fail loudly before build, kit or preset writes.
if [ "$MANAGED_REQUESTED" -eq 1 ]; then
  echo '❌ sync: --managed-tarball / --expect-* / --recover-managed-tarball 已退役；请使用常规物化流程。' >&2
  exit 2
fi

if [ "$ISOLATED_REQUESTED" -eq 1 ]; then
  source "$SCRIPT_ROOT/resolve-omnimux-profile.sh"
  ISO_TARGET_HOMES=()
  _iso_add_home() {
    local h="$1" existing
    if [ "${#ISO_TARGET_HOMES[@]}" -gt 0 ]; then
      for existing in "${ISO_TARGET_HOMES[@]}"; do
        [ "$existing" = "$h" ] && return 0
      done
    fi
    ISO_TARGET_HOMES+=("$h")
  }
  if [ -n "${OMNIMUX_SYNC_TARGETS:-}" ]; then
    _iso_cli_targets=(${ISO_TARGET_SELECTION[@]+"${ISO_TARGET_SELECTION[@]}"})
    ISO_TARGET_SELECTION=()
    IFS=',' read -ra _iso_env_targets <<< "$OMNIMUX_SYNC_TARGETS"
    for _t in ${_iso_env_targets[@]+"${_iso_env_targets[@]}"}; do
      _t="$(normalize_omnimux_sync_target "$_t")"
      [ -n "$_t" ] && ISO_TARGET_SELECTION+=("$_t")
    done
    if [ "${#_iso_cli_targets[@]}" -gt 0 ]; then
      ISO_TARGET_SELECTION+=("${_iso_cli_targets[@]}")
    fi
  fi
  if [ "${#ISO_TARGET_SELECTION[@]}" -eq 0 ]; then
    _iso_add_home "$HOME/.omnimux-dev"
  else
    for _item in "${ISO_TARGET_SELECTION[@]}"; do
      _item="$(normalize_omnimux_sync_target "$_item")"
      case "$_item" in
        all|broadcast)
          _iso_add_home "$HOME/.omnimux-dev"
          _iso_add_home "$HOME/.omnimux"
          ;;
        dev|omnimux-dev) _iso_add_home "$HOME/.omnimux-dev" ;;
        prod|omnimux|omnimux-prod) _iso_add_home "$HOME/.omnimux" ;;
        /*|"~"|"~/"*)
          _exp="$(expand_omnimux_sync_target_home "$_item")" || exit 1
          _iso_add_home "$_exp"
          ;;
      esac
    done
  fi
  ISO_TARGET_PROFILES=()
  if [ "${#ISO_TARGET_HOMES[@]}" -gt 0 ]; then
    for _home in "${ISO_TARGET_HOMES[@]}"; do
      _prof="$(resolve_omnimux_profile_dir "$_home")" || exit 1
      if [ -d "$_prof" ] || [ -d "$_home" ]; then
        _dup=0
        if [ "${#ISO_TARGET_PROFILES[@]}" -gt 0 ]; then
          for _ep in "${ISO_TARGET_PROFILES[@]}"; do
            [ "$_ep" = "$_prof" ] && { _dup=1; break; }
          done
        fi
        [ "$_dup" -eq 0 ] && ISO_TARGET_PROFILES+=("$_prof")
      fi
    done
  fi
  ISO_LOCK_WAIT_ARGS=()
  ISO_LEASE_WAIT_ARGS=(--no-wait)
  if node -e 'const v = Number(process.argv[1]); process.exit(Number.isFinite(v) && v > 0 ? 0 : 1)' "$LOCK_WAIT_SECONDS" 2>/dev/null; then
    ISO_LOCK_WAIT_ARGS=(--wait "$LOCK_WAIT_SECONDS")
    ISO_LEASE_WAIT_ARGS=(--wait "$LOCK_WAIT_SECONDS")
  fi
  if [ -f "$SCRIPT_ROOT/dev-runtime-lease.mjs" ]; then
    _iso_is_dev_home() {
      node - "$1" "$HOME/.omnimux-dev" <<'EOF'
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
const [target, devHome] = process.argv.slice(2)
process.exit(canonical(target) === canonical(devHome) ? 0 : 1)
EOF
    }
    for _home in "${ISO_TARGET_HOMES[@]-}"; do
      if _iso_is_dev_home "$_home"; then
        if [ -n "${OMNIMUX_DEV_RUNTIME_LEASE_ID:-}" ] && node "$SCRIPT_ROOT/dev-runtime-lease.mjs" --verify-inherited "$OMNIMUX_DEV_RUNTIME_LEASE_ID" --home "$HOME/.omnimux-dev" >/dev/null 2>&1; then
          break
        fi
        if [ "${#ISO_LOCK_WAIT_ARGS[@]}" -gt 0 ]; then
          exec env -u OMNIMUX_DEV_RUNTIME_LEASE_ID OMNIMUX_LOCK_WAIT_SECONDS="$LOCK_WAIT_SECONDS" node "$SCRIPT_ROOT/dev-runtime-lease.mjs" --exec --operation sync --owner sync-to-app-isolated --home "$HOME/.omnimux-dev" --wait "$LOCK_WAIT_SECONDS" -- bash "$0" ${ORIGINAL_ARGS[@]+"${ORIGINAL_ARGS[@]}"}
        fi
        exec env -u OMNIMUX_DEV_RUNTIME_LEASE_ID -u OMNIMUX_LOCK_WAIT_SECONDS node "$SCRIPT_ROOT/dev-runtime-lease.mjs" --exec --operation sync --owner sync-to-app-isolated --home "$HOME/.omnimux-dev" --no-wait -- bash "$0" ${ORIGINAL_ARGS[@]+"${ORIGINAL_ARGS[@]}"}
      fi
    done
  fi
  if [ "${#ISO_TARGET_PROFILES[@]}" -gt 0 ] && [ -f "$SCRIPT_ROOT/profile-lock-archive.py" ]; then
    _iso_lock_status=0
    python3 "$SCRIPT_ROOT/profile-lock-archive.py" check-locks ${ISO_LOCK_WAIT_ARGS[@]+"${ISO_LOCK_WAIT_ARGS[@]}"} "${ISO_TARGET_PROFILES[@]}" || _iso_lock_status=$?
    if [ "$_iso_lock_status" -eq 10 ]; then
      exec python3 "$SCRIPT_ROOT/profile-lock-archive.py" lock ${ISO_LOCK_WAIT_ARGS[@]+"${ISO_LOCK_WAIT_ARGS[@]}"} "${ISO_TARGET_PROFILES[@]}" -- bash "$0" ${ORIGINAL_ARGS[@]+"${ORIGINAL_ARGS[@]}"}
    elif [ "$_iso_lock_status" -ne 0 ]; then
      exit 4
    fi
  fi

  if ! git -C "$ROOT" remote 2>/dev/null | grep -qx 'origin'; then
    echo '❌ sync --isolated: 无法找到 origin 远端，拒绝隔离物化。' >&2
    exit 1
  fi
  if ! fetch_err="$(git -C "$ROOT" fetch --no-tags origin '+refs/heads/main:refs/remotes/origin/main' 2>&1)"; then
    echo "❌ sync --isolated: 无法 fetch 最新 origin/main，拒绝隔离物化。${fetch_err:+ ($fetch_err)}" >&2
    exit 1
  fi
  target_commit="$(git -C "$ROOT" rev-parse --verify 'refs/remotes/origin/main^{commit}' 2>/dev/null)" || {
    echo '❌ sync --isolated: 无法解析 origin/main 提交，拒绝隔离物化。' >&2
    exit 1
  }

  # Idempotent skip before creating temp worktree / pnpm install when target already covers origin/main.
  if [ "$SYNC_FORCE" -eq 0 ] && [ "$ISOLATED_SKIP_BUILD" -eq 0 ] && [ -z "${OMNIMUX_ALLOW_UNMERGED_TARGET:-}" ] && [ "${#ISO_TARGET_PROFILES[@]}" -gt 0 ] && [ -f "$SCRIPT_ROOT/profile-lock-archive.py" ]; then
    _iso_alpha_csv=""
    if _iso_alpha_out="$(node "$SCRIPT_ROOT/plugin-lifecycle.mjs" list-alpha-plugins 2>/dev/null)" && [ -n "$_iso_alpha_out" ]; then
      _iso_alpha_csv="$(printf '%s' "$_iso_alpha_out" | paste -sd, -)"
      _iso_explicit=0
      if [ "${#ISO_PLUGINS[@]}" -gt 0 ]; then
        _iso_explicit=1
        _iso_req_csv="$(IFS=,; printf '%s' "${ISO_PLUGINS[*]}")"
      else
        _iso_req_csv="omnimux,omnimux-analytics,omnimux-assets,omnimux-clip,omnimux-influencer,omnimux-inspiration,omnimux-market,omnimux-products,omnimux-social,omnimux-tiktok-selection,omnimux-video,omnimux-workflow"
      fi
      build_profile_provenance_specs "$_iso_explicit" "$_iso_alpha_csv" "$_iso_req_csv" "${ISO_TARGET_PROFILES[@]}"
      _iso_payload="$(sync_source_payload_json "$ROOT" "$target_commit" "" "$_iso_explicit" "${PROFILE_PROVENANCE_SPECS[@]}" --)"
      if _iso_check="$(printf '%s' "$_iso_payload" | python3 "$SCRIPT_ROOT/profile-lock-archive.py" check-sync-source 2>/dev/null)"; then
        if printf '%s' "$_iso_check" | node -e 'const fs=require("fs");const d=JSON.parse(fs.readFileSync(0,"utf8"));process.exit(d.covered===true?0:1)'; then
          echo "✓ 跳过重复物化：目标 Profile 已包含 ${target_commit:0:12}（跳过隔离工作树与构建；如需强刷请加 --force）"
          exit 0
        fi
      fi
    fi
  fi

  iso_parent="$(mktemp -d "${TMPDIR:-/tmp}/omnimux-sync-isolated.XXXXXX")"
  iso_dir="$iso_parent/wt"
  _ISO_CLEANED=0
  cleanup_isolated_sync() {
    [ "$_ISO_CLEANED" -eq 1 ] && return 0
    _ISO_CLEANED=1
    git -C "$ROOT" worktree remove --force "$iso_dir" >/dev/null 2>&1 || true
    rm -rf "$iso_parent"
    git -C "$ROOT" worktree prune >/dev/null 2>&1 || true
  }
  trap cleanup_isolated_sync EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  trap 'exit 129' HUP

  echo "== sync --isolated: 签出最新 origin/main (${target_commit:0:12}) 至临时工作树 =="
  git -C "$ROOT" worktree add --detach --quiet "$iso_dir" "$target_commit"

  if [ -f "$iso_dir/plugins/scripts/sync-to-app.sh" ]; then
    iso_script="$iso_dir/plugins/scripts/sync-to-app.sh"
  elif [ -f "$iso_dir/scripts/sync-to-app.sh" ]; then
    iso_script="$iso_dir/scripts/sync-to-app.sh"
  else
    echo "❌ sync --isolated: 临时工作树中未找到 sync-to-app.sh（$iso_dir）。" >&2
    exit 1
  fi

  if [ "$ISOLATED_SKIP_BUILD" -eq 0 ] && [ "${OMNIMUX_SYNC_ISOLATED_SKIP_INSTALL:-0}" != "1" ] && [ -f "$iso_dir/pnpm-lock.yaml" ]; then
    echo "== sync --isolated: 准备临时工作树依赖（frozen lockfile） =="
    if ! (cd "$iso_dir" && corepack pnpm install --frozen-lockfile --ignore-scripts --offline >/dev/null 2>&1); then
      (cd "$iso_dir" && corepack pnpm install --frozen-lockfile --ignore-scripts)
    fi
  fi

  # Clear caller checkout overrides (e.g. from omnimux.mjs wrappers) so the isolated
  # worktree resolves its own plugins/ and dsh-ui-kit sources cleanly.
  unset OMNIMUX_PLUGINS_DIR OMNIMUX_PRODUCT_DIR OMNIMUX_DSH_UI_KIT_DIR
  OMNIMUX_SYNC_ISOLATED_ACTIVE=1 bash "$iso_script" ${ISOLATED_FORWARD_ARGS[@]+"${ISOLATED_FORWARD_ARGS[@]}"}
  exit $?
fi

source "$SCRIPT_ROOT/resolve-omnimux-profile.sh"
SKIP_BUILD=0
PLUGINS=()
TARGET_SELECTION=()
TARGET_FLAGS=()
EXPLICIT_PLUGIN_SCOPE=0
ALPHA_PLUGINS=()
if ! alpha_plugins_output="$(node "$SCRIPT_ROOT/plugin-lifecycle.mjs" list-alpha-plugins)"; then
  echo "❌ 无法读取 Alpha 插件生命周期注册表，拒绝物化。" >&2
  exit 1
fi
[ -n "$alpha_plugins_output" ] || { echo "❌ Alpha 插件生命周期注册表为空，拒绝物化。" >&2; exit 1; }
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

# ---------------------------------------------------------------------------
# 目标 Profiles 解析与参数处理
# ---------------------------------------------------------------------------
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
    -h|--help) usage ;;
    --isolated) shift ;;
    --skip-build) SKIP_BUILD=1; shift ;;
    --no-wait) LOCK_WAIT_SECONDS=0; shift ;;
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
        echo "❌ sync: --wait 秒数无效（当前: ${_wait_val}）。" >&2
        exit 1
      fi
      LOCK_WAIT_SECONDS="$_wait_val"
      shift ;;
    --force) SYNC_FORCE=1; shift ;;
    --dev|--omnimux-dev)
      TARGET_SELECTION+=("dev")
      TARGET_FLAGS+=("$1")
      shift ;;
    --prod|--omnimux)
      TARGET_SELECTION+=("prod")
      TARGET_FLAGS+=("$1")
      shift ;;
    --dsh)
      echo "❌ --dsh 同步目标已退役（官方 DSH ~/.dsh 不再走本地受管快照物化）。可用目标：dev (~/.omnimux-dev) | prod (~/.omnimux) | all。" >&2
      exit 1 ;;
    --all|--broadcast|--all-profiles)
      TARGET_SELECTION+=("all")
      TARGET_FLAGS+=("$1")
      shift ;;
    --target=*|--profile=*)
      val="${1#*=}"
      parse_target_value "$val"
      TARGET_FLAGS+=("$1")
      shift ;;
    --target|--profile)
      if [ $# -lt 2 ]; then
        echo "❌ $1 需要提供参数值 (dev | prod | all)" >&2
        exit 1
      fi
      parse_target_value "$2"
      TARGET_FLAGS+=("$1" "$2")
      shift 2 ;;
    --*) echo "未知参数: $1" >&2; usage ;;
    *) PLUGINS+=("$1"); shift ;;
  esac
done

if [ ${#PLUGINS[@]} -gt 0 ]; then
  EXPLICIT_PLUGIN_SCOPE=1
fi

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
  # 默认只给 .omnimux-dev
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
        echo "⚠ 未知同步目标 [$item]，忽略。可选值: dev | prod | all" >&2
        ;;
    esac
  done
fi

TARGET_PROFILES=()


# —— 未合并物化旁路安全门禁 ——
unmerged_target="${OMNIMUX_ALLOW_UNMERGED_TARGET:-}"
if [ "${OMNIMUX_ALLOW_UNMERGED_MATERIALIZE:-0}" = "1" ] && [ -z "$unmerged_target" ]; then
  echo "❌ sync: OMNIMUX_ALLOW_UNMERGED_MATERIALIZE 已废弃：未合并物化必须同时设置 OMNIMUX_ALLOW_UNMERGED_TARGET=<~/.dsh-dev/tasks/... 前缀>，未提交代码禁止物化。" >&2
  exit 1
fi
if [ -n "$unmerged_target" ]; then
  tasks_prefix="$HOME/.dsh-dev/tasks"
  case "$unmerged_target" in
    "$tasks_prefix"|"$tasks_prefix"/*) ;;
    *)
      echo "❌ sync: OMNIMUX_ALLOW_UNMERGED_TARGET 必须以 ${tasks_prefix}/ 开头（当前: ${unmerged_target}）。未提交代码禁止物化。" >&2
      exit 1
      ;;
  esac
  if [ "${#TARGET_HOMES[@]}" -gt 0 ]; then
    for h in "${TARGET_HOMES[@]}"; do
      case "$h" in
        "$unmerged_target"|"$unmerged_target"/*) ;;
        *)
          echo "❌ sync: 未合并物化目标 [$h] 不在允许前缀 [$unmerged_target] 内，未提交代码禁止物化。" >&2
          exit 1
          ;;
      esac
    done
  fi
fi

source "$SCRIPT_ROOT/sync-main.sh"
assert_omnimux_sync_main "$ROOT"
assert_omnimux_sync_plugins "$PACKAGE_ROOT" "$PLUGINS_ROOT"

for home_dir in "${TARGET_HOMES[@]}"; do
  prof_dir="$(resolve_omnimux_profile_dir "$home_dir")" || exit 1
  if [ -d "$prof_dir" ] || [ -d "$home_dir" ]; then
    already=0
    if [ "${#TARGET_PROFILES[@]}" -gt 0 ]; then
      for p in "${TARGET_PROFILES[@]}"; do
        if [ "$p" = "$prof_dir" ]; then
          already=1
          break
        fi
      done
    fi
    if [ "$already" -eq 0 ]; then
      TARGET_PROFILES+=("$prof_dir")
    fi
  fi
done

LOCK_WAIT_ARGS=()
LEASE_WAIT_ARGS=(--no-wait)
if node -e 'const v = Number(process.argv[1]); process.exit(Number.isFinite(v) && v > 0 ? 0 : 1)' "$LOCK_WAIT_SECONDS" 2>/dev/null; then
  LOCK_WAIT_ARGS=(--wait "$LOCK_WAIT_SECONDS")
  LEASE_WAIT_ARGS=(--wait "$LOCK_WAIT_SECONDS")
fi
if [ -f "$SCRIPT_ROOT/dev-runtime-lease.mjs" ]; then
  _sync_is_dev_home() {
    node - "$1" "$HOME/.omnimux-dev" <<'EOF'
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
const [target, devHome] = process.argv.slice(2)
process.exit(canonical(target) === canonical(devHome) ? 0 : 1)
EOF
  }
  for _home in "${TARGET_HOMES[@]-}"; do
    if _sync_is_dev_home "$_home"; then
      if [ -n "${OMNIMUX_DEV_RUNTIME_LEASE_ID:-}" ] && node "$SCRIPT_ROOT/dev-runtime-lease.mjs" --verify-inherited "$OMNIMUX_DEV_RUNTIME_LEASE_ID" --home "$HOME/.omnimux-dev" >/dev/null 2>&1; then
        break
      fi
      if [ "${#LOCK_WAIT_ARGS[@]}" -gt 0 ]; then
        exec env -u OMNIMUX_DEV_RUNTIME_LEASE_ID OMNIMUX_LOCK_WAIT_SECONDS="$LOCK_WAIT_SECONDS" node "$SCRIPT_ROOT/dev-runtime-lease.mjs" --exec --operation sync --owner sync-to-app --home "$HOME/.omnimux-dev" --wait "$LOCK_WAIT_SECONDS" -- bash "$0" ${ORIGINAL_ARGS[@]+"${ORIGINAL_ARGS[@]}"}
      fi
      exec env -u OMNIMUX_DEV_RUNTIME_LEASE_ID -u OMNIMUX_LOCK_WAIT_SECONDS node "$SCRIPT_ROOT/dev-runtime-lease.mjs" --exec --operation sync --owner sync-to-app --home "$HOME/.omnimux-dev" --no-wait -- bash "$0" ${ORIGINAL_ARGS[@]+"${ORIGINAL_ARGS[@]}"}
    fi
  done
fi
if [ "${#TARGET_PROFILES[@]}" -gt 0 ]; then
  lock_status=0
  python3 "$SCRIPT_ROOT/profile-lock-archive.py" check-locks ${LOCK_WAIT_ARGS[@]+"${LOCK_WAIT_ARGS[@]}"} "${TARGET_PROFILES[@]}" || lock_status=$?
  if [ "$lock_status" -eq 10 ]; then
    exec python3 "$SCRIPT_ROOT/profile-lock-archive.py" lock ${LOCK_WAIT_ARGS[@]+"${LOCK_WAIT_ARGS[@]}"} "${TARGET_PROFILES[@]}" -- bash "$0" ${ORIGINAL_ARGS[@]+"${ORIGINAL_ARGS[@]}"}
  elif [ "$lock_status" -ne 0 ]; then
    exit 4
  fi
fi

DEFAULT_PLUGINS=(omnimux omnimux-analytics omnimux-assets omnimux-clip omnimux-influencer omnimux-inspiration omnimux-market omnimux-products omnimux-social omnimux-tiktok-selection omnimux-video omnimux-workflow)
if [ ${#PLUGINS[@]} -eq 0 ]; then
  PLUGINS=("${DEFAULT_PLUGINS[@]}")
fi
SYNC_PLUGINS=("${PLUGINS[@]}")
BUILD_PLUGINS=("${SYNC_PLUGINS[@]}")

# Production policy applies to the target, including named-plugin syncs. A
# mixed dev+prod run keeps Alpha in Dev while sync-stable filters Prod.
HAS_PRODUCTION_TARGET=0
HAS_NON_PRODUCTION_TARGET=0
for home_dir in "${TARGET_HOMES[@]}"; do
  release_channel=$(resolve_omnimux_release_channel "$(resolve_omnimux_profile_dir "$home_dir")")
  if [ "$release_channel" = "production" ]; then
    HAS_PRODUCTION_TARGET=1
  else
    HAS_NON_PRODUCTION_TARGET=1
  fi
done
if [ "$HAS_PRODUCTION_TARGET" -eq 1 ]; then
  has_hub=0
  for plugin_name in "${BUILD_PLUGINS[@]}"; do
    [ "$plugin_name" = "omnimux" ] && has_hub=1
  done
  if [ "$has_hub" -eq 0 ]; then
    if [ "$EXPLICIT_PLUGIN_SCOPE" -eq 0 ]; then
      BUILD_PLUGINS+=(omnimux)
    else
      for prof_dir in "${TARGET_PROFILES[@]-}"; do
        [ -n "$prof_dir" ] || continue
        if [ "$(resolve_omnimux_release_channel "$prof_dir")" = "production" ] && profile_has_materialized_hub "$prof_dir"; then
          BUILD_PLUGINS+=(omnimux)
          break
        fi
      done
    fi
  fi
fi
if [ "$HAS_PRODUCTION_TARGET" -eq 1 ] && [ "$HAS_NON_PRODUCTION_TARGET" -eq 0 ]; then
  RELEASE_PLUGINS=()
  for plugin_name in "${BUILD_PLUGINS[@]}"; do
    is_alpha_plugin "$plugin_name" && continue
    if [ "$EXPLICIT_PLUGIN_SCOPE" -eq 0 ]; then
      case "$plugin_name" in
        omnimux-bots|omnimux-influencer|omnimux-social|omnimux-tiktok-selection) continue ;;
      esac
    fi
    RELEASE_PLUGINS+=("$plugin_name")
  done
  BUILD_PLUGINS=(${RELEASE_PLUGINS[@]+"${RELEASE_PLUGINS[@]}"})
fi

# ---------------------------------------------------------------------------
# dsh-ui-kit 版本漂移防护 (Issue #200)
#
# 策略：node_modules 只由 stable 的 pnpm 输出。完整同步只更新既有受管 kit
# snapshot；官方完整 Profile rebuild 负责首次建立该 snapshot。
# ---------------------------------------------------------------------------
MANAGED_DSH_UI_KIT_RELATIVE_PATH='.materialize-snapshots/plugins/dsh-ui-kit'

# 权威 dsh-ui-kit 自 2026-10 起固定在仓内 packages/dsh-ui-kit（Issue #2891：
# 仓库外 file: 依赖让 CI 与干净检出无法安装）。旧的个人目录路径不再作为候选；
# 需要临时覆盖时用 OMNIMUX_DSH_UI_KIT_DIR 显式指定。
if [ -z "${OMNIMUX_DSH_UI_KIT_DIR:-}" ]; then
  DSH_UI_KIT_DIR="$PACKAGE_ROOT/packages/dsh-ui-kit"
else
  DSH_UI_KIT_DIR="$OMNIMUX_DSH_UI_KIT_DIR"
fi

managed_dsh_ui_kit_dir() {
  local PROFILE="$1"
  local MANAGED_KIT_SOURCE="${PROFILE}/${MANAGED_DSH_UI_KIT_RELATIVE_PATH}"
  printf '%s\n' "$MANAGED_KIT_SOURCE"
}

assert_managed_dsh_ui_kit_is_ready() {
  local PROFILE MANAGED_KIT_SOURCE
  for PROFILE in "${TARGET_PROFILES[@]}"; do
    MANAGED_KIT_SOURCE="${PROFILE}/${MANAGED_DSH_UI_KIT_RELATIVE_PATH}"
    if [ ! -f "$MANAGED_KIT_SOURCE/package.json" ] || [ ! -f "$MANAGED_KIT_SOURCE/lib/index.js" ]; then
      if [ ! -e "$MANAGED_KIT_SOURCE" ] && [ ! -L "$MANAGED_KIT_SOURCE" ]; then
        if [ -L "$PROFILE/package.json" ] || [ ! -f "$PROFILE/package.json" ]; then
          echo "✗ 目标 Profile 缺少 package.json: ${PROFILE}（请先启动一次对应版本的 OmniMux 初始化该 Profile）" >&2
          return 1
        fi
        if is_desktop_next_clean_profile "$PROFILE"; then
          continue
        fi
      fi
      echo "✗ 缺少受管 dsh-ui-kit: ${MANAGED_KIT_SOURCE}；请先通过官方完整 profile rebuild 建立稳定源。" >&2
      return 1
    fi
  done
}

# 构建产物在版本控制里，而构建工具链是浮动的（`tsdown: ^0.22.14`），因此每次
# `corepack pnpm build` 都会把 `lib/` 重写成与入库版本不同的字节——差异是注释
# 与格式化风格，语义等价，但 `assert_omnimux_sync_main` 看到「已跟踪文件改动」
# 就会拒绝下一次物化，形成自我污染循环（Issue #3887）。
#
# 构建产物已经复制进各 profile，这里把仓库里的 `lib/` 恢复到 HEAD，让工作区回到
# 干净状态。**只**作用于构建产物目录：开发者自己改的源码永远不在此列，门禁对
# 真实源码改动的拦截保持原样。
restore_built_kit_artifacts() {
  local dir="$DSH_UI_KIT_DIR/lib"
  [ -d "$dir" ] || return 0
  # 只在确有改动时才动 git，避免无谓的索引写入。
  if [ -z "$(GIT_OPTIONAL_LOCKS=0 git --no-optional-locks -C "$ROOT" status --porcelain --untracked-files=no -- "$dir" 2>/dev/null)" ]; then
    return 0
  fi
  if git -C "$ROOT" checkout -- "$dir" 2>/dev/null; then
    echo "· 已把 dsh-ui-kit 构建产物恢复到 HEAD（工具链版本差异，语义等价）"
  else
    # 恢复失败不中断物化：产物已进 profile，只是工作区会留一点脏。
    echo "⚠️ 无法恢复 dsh-ui-kit 构建产物，工作区可能留下未提交改动。" >&2
  fi
}

materialize_authoritative_dsh_ui_kit() {
  local profile="$1" managed_kit parent snapshots_root temporary backup=''
  managed_kit="$(managed_dsh_ui_kit_dir "$profile")"
  parent="$(dirname "$managed_kit")"
  snapshots_root="$(dirname "$parent")"
  if [ -L "$snapshots_root" ] || { [ -e "$snapshots_root" ] && [ ! -d "$snapshots_root" ]; }; then
    echo "❌ 受管快照目录不得为软链或非目录：${snapshots_root}。" >&2
    return 1
  fi
  if [ -L "$parent" ] || { [ -e "$parent" ] && [ ! -d "$parent" ]; }; then
    echo "❌ 受管快照目录不得为软链或非目录：${parent}。" >&2
    return 1
  fi
  if ! mkdir -p "$parent"; then
    echo "❌ 无法创建受管 dsh-ui-kit 父目录：${parent}。" >&2
    return 1
  fi
  if ! node -e '
const fs = require("node:fs")
const path = require("node:path")
const [profile, parent] = process.argv.slice(1)
const profileReal = fs.realpathSync(profile)
const parentReal = fs.realpathSync(parent)
const rel = path.relative(profileReal, parentReal)
if (!rel || rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel)) process.exit(1)
' "$profile" "$parent"; then
    echo "❌ 受管 dsh-ui-kit 父目录越界或含软链：${parent}。" >&2
    return 1
  fi
  if ! temporary="$(mktemp -d "$parent/.dsh-ui-kit.next.XXXXXX")"; then
    echo "❌ 无法创建受管 dsh-ui-kit 临时目录：${parent}。" >&2
    return 1
  fi
  if [ -z "$temporary" ] || [ "$temporary" = / ] || [ ! -d "$temporary" ] || [ "$(dirname "$temporary")" != "$parent" ]; then
    echo "❌ 非法受管 dsh-ui-kit 临时目录，拒绝物化。" >&2
    return 1
  fi

  # 受管 Profile 的启动校验拒绝任何软链，产物里出现一个就足以让应用起不来。开发目录
  # （.worktrees/.git/.agent-backups）里常有 node_modules 软链，必须整体排除；排除规则
  # 也不带尾斜杠——带尾斜杠只匹配目录，匹配不到同名软链。
  if ! rsync -a --delete \
    --exclude 'node_modules' \
    --exclude '.worktrees/' \
    --exclude '.git/' \
    --exclude '.agent-backups/' \
    "$DSH_UI_KIT_DIR/" "$temporary/"; then
    rm -rf "$temporary"
    echo "❌ 无法物化权威 dsh-ui-kit 到 ${managed_kit}。" >&2
    return 1
  fi
  # 兜底门禁：rsync 的排除规则是「尽力而为」，这里对产物做一次硬检查，宁可物化失败，
  # 也不要把一个带软链的快照留给下一次启动去踩。
  if [ -n "$(find "$temporary" -type l -print -quit 2>/dev/null)" ]; then
    rm -rf "$temporary"
    echo "❌ 权威 dsh-ui-kit 的物化产物含软链，受管 Profile 拒绝加载，已中止物化。" >&2
    return 1
  fi
  if [ ! -f "$temporary/package.json" ] || [ ! -f "$temporary/lib/index.js" ]; then
    rm -rf "$temporary"
    echo "❌ 权威 dsh-ui-kit 不完整：需要 package.json 与 lib/index.js。" >&2
    return 1
  fi
  # Refresh key file timestamps because rsync -a preserves older source mtimes.
  touch "$temporary/package.json" "$temporary/lib/index.js"

  if [ -e "$managed_kit" ] || [ -L "$managed_kit" ]; then
    backup="$parent/.dsh-ui-kit.previous.$$"
    if ! mv "$managed_kit" "$backup"; then
      rm -rf "$temporary"
      echo "❌ 无法备份受管 dsh-ui-kit：${managed_kit}。" >&2
      return 1
    fi
    if mv "$temporary" "$managed_kit"; then
      rm -rf "$backup"
      echo "  ✓ 已物化权威 dsh-ui-kit → ${managed_kit}"
      return 0
    fi
    if ! mv "$backup" "$managed_kit"; then
      echo "❌ 无法恢复受管 dsh-ui-kit：${managed_kit}。" >&2
    fi
    rm -rf "$temporary"
    echo "❌ 无法替换受管 dsh-ui-kit：${managed_kit}。" >&2
    return 1
  fi

  if mv "$temporary" "$managed_kit"; then
    echo "  ✓ 已初始化受管 dsh-ui-kit → ${managed_kit}"
    return 0
  fi
  rm -rf "$temporary"
  echo "❌ 无法初始化受管 dsh-ui-kit：${managed_kit}。" >&2
  return 1
}

ensure_dsh_ui_kit_fresh() {
  assert_managed_dsh_ui_kit_is_ready || exit 1
  if [ ! -f "$DSH_UI_KIT_DIR/package.json" ] || [ ! -f "$DSH_UI_KIT_DIR/lib/index.js" ]; then
    echo "❌ 权威 dsh-ui-kit 不完整：${DSH_UI_KIT_DIR}。" >&2
    echo "   请修复权威 source；完整同步不会从已安装 kit 回退。" >&2
    exit 1
  fi
  if [ "${OMNIMUX_SKIP_KIT_BUILD:-0}" = "1" ]; then
    echo "· OMNIMUX_SKIP_KIT_BUILD=1，跳过权威 kit 构建"
  else
    echo "== kit 构建: dsh-ui-kit =="
    if ! (cd "$DSH_UI_KIT_DIR" && corepack pnpm build >/dev/null 2>&1); then
      echo "❌ dsh-ui-kit 构建失败，禁止物化（否则插件会消费到残缺 kit）。" >&2
      echo "   请先在 $DSH_UI_KIT_DIR 修复构建。" >&2
      exit 1
    fi
  fi

  local profile
  for profile in "${TARGET_PROFILES[@]}"; do
    materialize_authoritative_dsh_ui_kit "$profile" || exit 1
  done

  # 产物已复制进每个 profile，此时再把仓库里的构建产物恢复回 HEAD：
  # 早于物化会让 profile 拿到旧产物，晚于此处则工作区已被下一次门禁判脏。
  if [ "${OMNIMUX_SKIP_KIT_BUILD:-0}" != "1" ]; then
    restore_built_kit_artifacts
  fi
}

plugin_declares_dsh_ui_kit() {
  local package_file="$1"
  node --input-type=commonjs - "$package_file" <<'EOF'
const fs = require('fs')
const packageFile = process.argv[2]
try {
  const pkg = JSON.parse(fs.readFileSync(packageFile, 'utf8'))
  process.exit(pkg.dependencies?.['dsh-ui-kit'] ? 0 : 1)
} catch {
  process.exit(1)
}
EOF
}

dsh_ui_kit_matches_source() {
  local source_dir="$1"
  local target_dir="$2"
  node --input-type=commonjs - "$source_dir" "$target_dir" <<'EOF'
const fs = require('node:fs')
const path = require('node:path')

const [sourceDir, targetDir] = process.argv.slice(2)

function normalizeRelPath(raw) {
  if (typeof raw !== 'string' || raw.length === 0 || path.isAbsolute(raw)) {
    throw new Error(`Invalid relative target: ${raw}`)
  }
  return raw.startsWith('./') ? raw : `./${raw}`
}

function resolveContained(rootDir, relPath) {
  const normalized = normalizeRelPath(relPath)
  const rootResolved = path.resolve(rootDir)
  const fileResolved = path.resolve(rootResolved, normalized)
  const rel = path.relative(rootResolved, fileResolved)
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error(`Target escapes package root: ${relPath}`)
  }
  return { normalized, fileResolved }
}

function assertRealDirectory(dirPath) {
  const resolved = path.resolve(dirPath)
  const stat = fs.lstatSync(resolved)
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`Real directory required: ${dirPath}`)
  }
}

function assertNoSymlinkPath(rootDir, relPath) {
  const { normalized, fileResolved } = resolveContained(rootDir, relPath)
  if (fs.lstatSync(fileResolved).isSymbolicLink()) {
    throw new Error(`Symlink rejected: ${relPath}`)
  }
  const rootReal = fs.realpathSync(rootDir)
  const expectedReal = path.resolve(rootReal, normalized)
  if (fs.realpathSync(fileResolved) !== expectedReal) {
    throw new Error(`Symlinked ancestor rejected: ${relPath}`)
  }
  return fileResolved
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function stripTopLevelVersion(pkg) {
  if (!isPlainObject(pkg)) {
    throw new Error('package.json must be a JSON object')
  }
  const out = Object.create(null)
  for (const key of Object.keys(pkg)) {
    if (key === 'version') continue
    const desc = Object.getOwnPropertyDescriptor(pkg, key)
    Object.defineProperty(out, key, {
      value: desc.value,
      enumerable: true,
      writable: true,
      configurable: true,
    })
  }
  return out
}

function deepEqualOrdered(a, b) {
  if (Object.is(a, b)) return true
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    return false
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqualOrdered(a[i], b[i])) return false
    }
    return true
  }
  const aKeys = Object.keys(a)
  const bKeys = Object.keys(b)
  if (aKeys.length !== bKeys.length) return false
  for (let i = 0; i < aKeys.length; i += 1) {
    const key = aKeys[i]
    if (key !== bKeys[i]) return false
    const aVal = Object.getOwnPropertyDescriptor(a, key).value
    const bVal = Object.getOwnPropertyDescriptor(b, key).value
    if (!deepEqualOrdered(aVal, bVal)) return false
  }
  return true
}

function addTarget(raw, files) {
  if (typeof raw !== 'string' || raw.includes('*')) return
  const normalized = normalizeRelPath(raw)
  if (normalized !== './package.json') {
    files.add(normalized)
  }
}

function collectExportFiles(exportsValue, files) {
  if (typeof exportsValue === 'string') {
    addTarget(exportsValue, files)
    return
  }
  if (Array.isArray(exportsValue)) {
    for (const item of exportsValue) collectExportFiles(item, files)
    return
  }
  if (isPlainObject(exportsValue)) {
    for (const value of Object.values(exportsValue)) collectExportFiles(value, files)
  }
}

try {
  assertRealDirectory(sourceDir)
  assertRealDirectory(targetDir)
  const sourcePkgPath = assertNoSymlinkPath(sourceDir, './package.json')
  const targetPkgPath = assertNoSymlinkPath(targetDir, './package.json')
  const sourcePkg = JSON.parse(fs.readFileSync(sourcePkgPath, 'utf8'))
  const targetPkg = JSON.parse(fs.readFileSync(targetPkgPath, 'utf8'))

  if (!deepEqualOrdered(stripTopLevelVersion(sourcePkg), stripTopLevelVersion(targetPkg))) {
    process.exit(1)
  }

  const files = new Set(['./lib/index.js'])
  addTarget(sourcePkg.main, files)
  addTarget(sourcePkg.module, files)
  collectExportFiles(sourcePkg.exports, files)

  for (const relPath of files) {
    const srcFile = assertNoSymlinkPath(sourceDir, relPath)
    const dstFile = assertNoSymlinkPath(targetDir, relPath)
    const srcBytes = fs.readFileSync(srcFile)
    const dstBytes = fs.readFileSync(dstFile)
    if (!srcBytes.equals(dstBytes)) {
      process.exit(1)
    }
  }
} catch {
  process.exit(1)
}
EOF
}

assert_dsh_ui_kit_scope_is_ready() {
  local name package_file requires_kit=0
  for name in ${BUILD_PLUGINS[@]+"${BUILD_PLUGINS[@]}"}; do
    package_file="$PLUGINS_ROOT/$name/package.json"
    if plugin_declares_dsh_ui_kit "$package_file"; then
      requires_kit=1
      break
    fi
  done

  if [ "$requires_kit" -eq 0 ]; then
    echo "· 命名插件不声明 dsh-ui-kit，跳过 shared kit 校验"
    return 0
  fi

  assert_managed_dsh_ui_kit_is_ready || exit 1

  local source_kit_pkg="$DSH_UI_KIT_DIR/package.json"
  local source_kit_index="$DSH_UI_KIT_DIR/lib/index.js"
  if [ ! -f "$source_kit_pkg" ] || [ ! -f "$source_kit_index" ]; then
    echo "❌ 命名插件依赖 dsh-ui-kit，但无法读取 ${DSH_UI_KIT_DIR}。" >&2
    echo "   单插件同步不会重建 shared kit；请先修复 kit 构建，或执行无插件参数的完整 yarn omnimux:sync。" >&2
    exit 1
  fi

  local profile managed_kit
  local bootstrap_profiles=()
  for profile in "${TARGET_PROFILES[@]}"; do
    managed_kit="$(managed_dsh_ui_kit_dir "$profile")"
    if [ ! -e "$managed_kit" ] && [ ! -L "$managed_kit" ] && is_desktop_next_clean_profile "$profile"; then
      bootstrap_profiles+=("$profile")
      continue
    fi
    if ! dsh_ui_kit_matches_source "$DSH_UI_KIT_DIR" "$managed_kit"; then
      echo "❌ dsh-ui-kit 漂移: ${profile}。" >&2
      echo "   单插件同步不会覆盖 shared kit；请执行无插件参数的完整 yarn omnimux:sync。" >&2
      exit 1
    fi
  done
  if [ "${#bootstrap_profiles[@]}" -gt 0 ]; then
    if [ "${OMNIMUX_SKIP_KIT_BUILD:-0}" = "1" ]; then
      echo "· OMNIMUX_SKIP_KIT_BUILD=1，跳过权威 kit 构建"
    else
      echo "== kit 初始化构建: dsh-ui-kit =="
      if ! (cd "$DSH_UI_KIT_DIR" && corepack pnpm build >/dev/null 2>&1); then
        echo "❌ dsh-ui-kit 构建失败，禁止初始化受管快照。" >&2
        exit 1
      fi
    fi
    for profile in "${bootstrap_profiles[@]}"; do
      materialize_authoritative_dsh_ui_kit "$profile" || exit 1
    done
    if [ "${OMNIMUX_SKIP_KIT_BUILD:-0}" != "1" ]; then
      restore_built_kit_artifacts
    fi
  fi
  echo "  ✓ 命名插件所需受管 dsh-ui-kit 已就绪（未覆写既有 shared kit）"
}

SYNC_SOURCE_SHA="$(git -C "$ROOT" rev-parse --verify 'HEAD^{commit}' 2>/dev/null || true)"
ALPHA_PLUGINS_CSV="${ALPHA_PLUGINS_LABEL// /,}"
SYNC_PLUGINS_CSV="$(IFS=,; printf '%s' "${SYNC_PLUGINS[*]}")"
if [ "$SYNC_FORCE" -eq 0 ] && [ "$SKIP_BUILD" -eq 0 ] && [ -z "$unmerged_target" ] && [ "${#TARGET_PROFILES[@]}" -gt 0 ] && [ -n "$SYNC_SOURCE_SHA" ] && [ -f "$SCRIPT_ROOT/profile-lock-archive.py" ]; then
  build_profile_provenance_specs "$EXPLICIT_PLUGIN_SCOPE" "$ALPHA_PLUGINS_CSV" "$SYNC_PLUGINS_CSV" "${TARGET_PROFILES[@]}"
  _sync_payload="$(sync_source_payload_json "$ROOT" "$SYNC_SOURCE_SHA" "" "$EXPLICIT_PLUGIN_SCOPE" "${PROFILE_PROVENANCE_SPECS[@]}" --)"
  if _sync_check="$(printf '%s' "$_sync_payload" | python3 "$SCRIPT_ROOT/profile-lock-archive.py" check-sync-source 2>/dev/null)"; then
    if printf '%s' "$_sync_check" | node -e 'const fs=require("fs");const d=JSON.parse(fs.readFileSync(0,"utf8"));process.exit(d.covered===true?0:1)'; then
      echo "✓ 跳过重复物化：目标 Profile 已包含 ${SYNC_SOURCE_SHA:0:12}（如需强刷请加 --force）"
      exit 0
    fi
  fi
fi

if [ "$EXPLICIT_PLUGIN_SCOPE" -eq 1 ]; then
  assert_dsh_ui_kit_scope_is_ready
else
  ensure_dsh_ui_kit_fresh
fi

build_one() {
  local name="$1"
  local dir="$PLUGINS_ROOT/$name"
  if [ ! -f "$dir/package.json" ]; then
    echo "✗ 源码缺失: $dir" >&2
    exit 1
  fi

  case "$name" in
    omnimux)
      echo "→ build $name (package)"
      (cd "$dir" && npm run build --silent)
      ;;
    omnimux-assets|omnimux-products|omnimux-inspiration|omnimux-influencer|omnimux-clip|omnimux-analytics|omnimux-social|omnimux-tiktok-selection|omnimux-video)
      # 插件可以没有客户端面（纯服务端插件）：没有构建脚本就跳过，口径与 build:all 的
      # resolvePluginBuildTask 一致，不能凭空假设脚本存在。
      if [ -f "$dir/scripts/build-client.mjs" ]; then
        echo "→ build $name (client)"
        (cd "$dir" && node scripts/build-client.mjs)
      elif node --input-type=commonjs -e "const p=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')); process.exit(typeof p.scripts?.build === 'string' && p.scripts.build.trim() ? 0 : 1)" "$dir/package.json" 2>/dev/null; then
        echo "→ build $name (package)"
        (cd "$dir" && npm run build --silent)
      else
        echo "· $name 无客户端构建脚本，跳过 build"
      fi
      ;;
    omnimux-workflow)
      echo "→ build $name (host + client + canvas + director)"
      (cd "$dir" && node scripts/build-host.mjs && node scripts/build-client.mjs && node scripts/build-canvas.mjs && node scripts/build-director.mjs)
      ;;
    omnimux-apps)
      echo "→ build $name (host + client)"
      (cd "$dir" && node scripts/build-host.mjs && node scripts/build-client.mjs)
      ;;
    omnimux-market)
      echo "→ build $name (tsc + concat-client)"
      (cd "$dir" && npm run build --silent)
      ;;
    *)
      if [ -f "$dir/scripts/build-host.mjs" ] && [ -f "$dir/scripts/build-client.mjs" ]; then
        echo "→ build $name (host + client, 推断)"
        (cd "$dir" && node scripts/build-host.mjs && node scripts/build-client.mjs)
      elif [ -f "$dir/scripts/build-client.mjs" ]; then
        echo "→ build $name (client, 推断)"
        (cd "$dir" && node scripts/build-client.mjs)
      elif node --input-type=commonjs -e "const fs=require('fs');const p=JSON.parse(fs.readFileSync(process.argv[1],'utf8'));process.exit(p.scripts&&p.scripts.build?0:1)" "$dir/package.json" >/dev/null 2>&1; then
        echo "→ build $name (package.json scripts.build)"
        (cd "$dir" && npm run build --silent)
      else
        echo "· $name 无已知构建步骤，跳过 build"
      fi
      ;;
  esac
}

echo "== sync-to-app: 目标 Profile = [${TARGET_HOMES[*]}] | 请求插件 = [${SYNC_PLUGINS[*]}] =="
if [ "$SKIP_BUILD" -eq 0 ]; then
  echo "== 1/3 build =="
  for name in ${BUILD_PLUGINS[@]+"${BUILD_PLUGINS[@]}"}; do
    build_one "$name"
  done
else
  echo "== 1/3 build 跳过 (--skip-build) =="
fi

echo "== 2/3 物化进 Profile 目录 =="
SYNC_STABLE_ARGS=()
if [ "${#TARGET_FLAGS[@]}" -gt 0 ]; then
  SYNC_STABLE_ARGS+=("${TARGET_FLAGS[@]}")
fi
SYNC_STABLE_ARGS+=("${SYNC_PLUGINS[@]}")
OMNIMUX_SYNC_VIA=sync-to-app OMNIMUX_SYNC_EXPLICIT_SCOPE="$EXPLICIT_PLUGIN_SCOPE" "$SCRIPT_ROOT/sync-stable.sh" "${SYNC_STABLE_ARGS[@]}"

if [ "$EXPLICIT_PLUGIN_SCOPE" -eq 1 ]; then
  echo "== 3/3 跳过 Agent Presets（命名插件同步不修改预设或应用包）=="
else
  echo "== 3/3 物化出厂 Agent Presets =="
  "$SCRIPT_ROOT/sync-agent-presets.sh" ${TARGET_FLAGS[@]+"${TARGET_FLAGS[@]}"}
fi

if [ "$SKIP_BUILD" -eq 0 ] && [ -z "$unmerged_target" ] && [ "${#TARGET_PROFILES[@]}" -gt 0 ] && [ -n "$SYNC_SOURCE_SHA" ] && [ -f "$SCRIPT_ROOT/profile-lock-archive.py" ]; then
  build_profile_provenance_specs "$EXPLICIT_PLUGIN_SCOPE" "$ALPHA_PLUGINS_CSV" "$SYNC_PLUGINS_CSV" "${TARGET_PROFILES[@]}"
  _record_payload="$(sync_source_payload_json "$ROOT" "$SYNC_SOURCE_SHA" "" "$EXPLICIT_PLUGIN_SCOPE" "${PROFILE_PROVENANCE_SPECS[@]}" --)"
  if ! printf '%s' "$_record_payload" | python3 "$SCRIPT_ROOT/profile-lock-archive.py" record-sync-source >/dev/null; then
    echo "⚠️ 无法写入物化来源记录 .materialize-source.json（物化本身已完成）。" >&2
  fi
fi

cat <<EOF

✓ 已完成物化到目标 Profile（零副作用，未重启任何进程）。
  【同步目标】: ${TARGET_HOMES[*]}
  【发布策略】: Dev 保留 Alpha；正式版自动剔除 Alpha (${ALPHA_PLUGINS_LABEL})
EOF
if [ "$HAS_PRODUCTION_TARGET" -eq 0 ]; then
  cat <<'EOF'
  【提示】默认仅同步开发版 (~/.omnimux-dev)。指定其他目标可用参数：
    - 同步正式版: ./scripts/sync-to-app.sh --prod
    - 广播全同步: ./scripts/sync-to-app.sh --all
EOF
else
  echo "  【正式版说明】如上方输出「正式版生效检查」，请据此确认哪些插件重启即生效、哪些受防旧覆盖保护。"
fi
cat <<'EOF'
  【多 Agent 并发与生效规则】
  - 前端 Client 修改：在浏览器或已打开的客户端窗口中刷新（Cmd+R）即可加载最新 bundle。
  - 后端 Host/插件扩展修改：产物已静默就绪，在应用下次自然启动或用户闲时手动重启后生效。
  - 【安全红线】不得强杀不明进程；App 重启须先核实目标、授权和使用冲突。
EOF

if [ "$EXPLICIT_PLUGIN_SCOPE" -eq 1 ]; then
  echo "  - 会话预设下拉：本次命名插件同步未更新预设或应用包。"
else
  echo "  - 会话预设下拉：已同步并收敛为「OmniMux（omni-agent） / 创建Agent（cordis）」，随桌面包分发并需重启 Host 后生效。"
fi
