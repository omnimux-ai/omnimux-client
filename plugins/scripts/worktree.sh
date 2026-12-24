#!/usr/bin/env bash
# ==============================================================================
# worktree.sh — Universal Git worktree lifecycle management tool.
# Enhanced for OmniMux DSH Plugin & Multi-Agent Collaboration.
#
# Implements standardized worktree contracts:
#   1. Primary checkout stays clean on default branch (main/master/omnimux).
#   2. Task work lives strictly in <repo>/.worktrees/<task>.
#   3. Remove task worktrees only after merge and applicable acceptance, using Git's normal deletion checks.
#   4. Worktrees MUST NOT be created as repository siblings or long-lived in /tmp.
#   5. Task naming strictly conforms to ASCII kebab-case (^[a-z0-9][a-z0-9-]*$).
#
# Enhanced Features:
#   - Full worktree-ops compatibility (init, new, list, ship, remove, clean, prune).
#   - GitHub Issue & PR integration (--issue <id>, --pr <number>, auto-new <id>).
#   - Safe PR-First guard (verifies PR MERGED before destruction).
#   - Backward-compatible detection for legacy sibling worktrees (../*-wt-*).
# ==============================================================================

set -euo pipefail

_WORKTREE_SRC="${BASH_SOURCE[0]}"
while [ -L "${_WORKTREE_SRC}" ]; do
  _WORKTREE_DIR="$(cd -P "$(dirname "${_WORKTREE_SRC}")" >/dev/null 2>&1 && pwd -P)"
  _WORKTREE_TARGET="$(readlink "${_WORKTREE_SRC}")"
  case "${_WORKTREE_TARGET}" in
    /*) _WORKTREE_SRC="${_WORKTREE_TARGET}" ;;
    *) _WORKTREE_SRC="${_WORKTREE_DIR}/${_WORKTREE_TARGET}" ;;
  esac
done
SCRIPT_DIR="$(cd -P "$(dirname "${_WORKTREE_SRC}")" >/dev/null 2>&1 && pwd -P)"
unset _WORKTREE_SRC _WORKTREE_DIR _WORKTREE_TARGET
# 主检出洁净度口径与物化门禁同源：直接复用 sync-main.sh 的判定函数，
# 避免两边各写一份 allowlist 后漂移（子模块指针 / 演示证据草稿的放行规则必须一致）。
if [ -f "${SCRIPT_DIR}/sync-main.sh" ]; then
  # shellcheck source=sync-main.sh
  source "${SCRIPT_DIR}/sync-main.sh"
  for fn in omnimux_primary_tracked_changes omnimux_primary_blocking_untracked omnimux_primary_is_clean; do
    declare -F "$fn" >/dev/null || {
      echo "worktree.sh: ❌ scripts/sync-main.sh 缺少 ${fn}（契约过期），拒绝在口径不明时收尾。" >&2
      exit 2
    }
  done
else
  # 只有 worktree.sh 的裸拷贝/外部检出没有契约文件。这里保留同一口径的最小实现，
  # 确保收尾入口不会退回旧判定；仓库内始终走上图的同源实现。两份判定的一致性由
  # worktree-primary-cleanliness.test.mjs 的「有无契约文件」对照用例守护。
  OMNIMUX_PRIMARY_ALLOWED_UNTRACKED_RE='^(specs|docs|ui-demo|tmp|\.tmp|\.workbuddy|\.agent-backups|\.worktrees|\.agent-reports|plugins/(docs/evidence|\.agent-reports))/'

  omnimux_primary_tracked_changes() {
    local root="${1:-}"
    [ -n "$root" ] || return 2
    GIT_OPTIONAL_LOCKS=0 git --no-optional-locks -C "$root" -c core.quotepath=false status --porcelain --untracked-files=no --ignore-submodules=all 2>/dev/null
  }

  omnimux_primary_blocking_untracked() {
    local root="${1:-}" untracked
    [ -n "$root" ] || return 2
    untracked=$(GIT_OPTIONAL_LOCKS=0 git --no-optional-locks -C "$root" -c core.quotepath=false ls-files --others --exclude-standard 2>/dev/null) || return 2
    [ -n "$untracked" ] || return 0
    local status=0
    printf '%s\n' "$untracked" | grep -Ev "$OMNIMUX_PRIMARY_ALLOWED_UNTRACKED_RE" || status=$?
    [ "$status" -le 1 ] || return 2
  }

  omnimux_primary_is_clean() {
    local root="${1:-}" tracked blocking
    tracked=$(omnimux_primary_tracked_changes "$root") || return 2
    blocking=$(omnimux_primary_blocking_untracked "$root") || return 2
    [ -z "$tracked" ] && [ -z "$blocking" ]
  }
fi
ROOT="$(git rev-parse --show-toplevel 2>/dev/null || true)"
if [ -z "${ROOT}" ]; then
  echo "worktree.sh: not inside a git work tree" >&2
  exit 2
fi

# 主检出根：从任意 worktree 里调用时，--show-toplevel 返回的是那个 worktree 自己，
# 而巡检必须看主检出的 .worktrees/。git-common-dir 在所有 worktree 里都指向同一份 .git。
GIT_COMMON_DIR="$(git -C "${ROOT}" rev-parse --git-common-dir 2>/dev/null || echo "${ROOT}/.git")"
case "${GIT_COMMON_DIR}" in
  /*) : ;;
  *) GIT_COMMON_DIR="${ROOT}/${GIT_COMMON_DIR}" ;;
esac
PRIMARY_ROOT="$(cd "$(dirname "${GIT_COMMON_DIR}")" 2>/dev/null && pwd || echo "${ROOT}")"

WT_DIR="${ROOT}/.worktrees"
PRIMARY_WT_DIR="${PRIMARY_ROOT}/.worktrees"
TASK_RE='^[a-z0-9][a-z0-9-]*$'
EPHEMERAL_BUILD_RE='^(release-build|dev-build|smoke-build)-[a-z0-9][a-z0-9-]*$'

die() { echo "worktree.sh: ❌ $*" >&2; exit 1; }
say() { echo "==> $*"; }

# -----------------------------------------------------------------------------
# 可选：SAG 语义索引随任务工作树清理（#4060）
# -----------------------------------------------------------------------------
# 本仓的开发都在 .worktrees/<task> 里进行，而 SAG 的根是「父目录吸收子目录」，
# 且以仓根为根扫描时会硬跳过点开头目录（.sagignore 写 !.worktrees/ 也救不回来）。
# 所以工作树不能并入共享知识库，而是由 sag-worktree 各自持有隔离的 SAG_DATA_DIR，
# 索引按需在第一次 search 时惰性建立（本脚本不在建树时同步索引，否则建树要等几分钟）。
#
# 这里只负责收尾：工作树被删掉时停掉并清掉它那份索引，否则孤儿索引会一直占着磁盘。
# 全部 best-effort：本机没有 sag-worktree 就静默跳过；失败只警告，绝不影响交付。
SAG_CMD=()

# 解析顺序：显式 SAG_WORKTREE_BIN > 仓内 scripts/sag-worktree.mjs > PATH 里的 sag-worktree。
# 仓内实现把数据目录命名成「文件夹名 + 路径哈希」，不会和别的仓同名任务撞车（#4068）；
# 家目录里的旧脚本仍可作为兜底，但不再是默认依赖。
sag_available() {
  [ "${OMNIMUX_SAG_INDEX:-1}" = "0" ] && return 1
  if [ -n "${SAG_WORKTREE_BIN:-}" ]; then
    command -v "${SAG_WORKTREE_BIN}" >/dev/null 2>&1 || return 1
    SAG_CMD=("${SAG_WORKTREE_BIN}")
    return 0
  fi
  if [ -f "${SCRIPT_DIR}/sag-worktree.mjs" ] && command -v node >/dev/null 2>&1; then
    SAG_CMD=(node "${SCRIPT_DIR}/sag-worktree.mjs")
    return 0
  fi
  command -v sag-worktree >/dev/null 2>&1 || return 1
  SAG_CMD=(sag-worktree)
  return 0
}

sag_forget_worktree() {
  local wt="$1" status=0
  sag_available || return 0
  "${SAG_CMD[@]}" remove "${wt}" >/dev/null 2>&1 || status=$?
  case "${status}" in
    0) say "SAG: 已清理该工作树的隔离索引 ${wt#${ROOT}/}" ;;
    # 2 = 该数据目录记的是另一个同名路径，工具拒绝删除。这既不是成功也不是失败：
    # 照旧报「已清理」就是假成功，报失败又会在每次无关任务上刷警告。
    2) say "SAG: 跳过清理 ${wt#${ROOT}/}（本机同名索引不属于该路径）" ;;
    # 3 = 本机没有安装 sag。这属于「能力不存在」而不是「清理出错」，按静默跳过处理：
    # 没有索引可清，就不该在每次删工作树时刷一行警告。
    3) : ;;
    *) echo "worktree.sh: ⚠️  SAG 索引清理失败（退出码 ${status}，不影响工作树）：${SAG_CMD[*]} remove ${wt}" >&2 ;;
  esac
  return 0
}

sag_collect_orphans() {
  # gc 会跨本机所有工作树删除孤儿索引（全局且不可逆），默认不跑：交付收尾不该
  # 顺手动到别的任务的数据。需要时显式 OMNIMUX_SAG_GC=1 打开。
  [ "${OMNIMUX_SAG_GC:-0}" = "1" ] || return 0
  sag_available || return 0
  if ! "${SAG_CMD[@]}" gc >/dev/null 2>&1; then
    # 与清理同一条原则：失败要能看见，但不能把交付带崩。
    echo "worktree.sh: ⚠️  SAG 孤儿索引回收失败（不影响交付）：${SAG_CMD[*]} gc" >&2
  fi
  return 0
}

# List worktrees whose branch is fully merged and has no unmerged commits, so a human
# can clean them without guessing. Also reports detached HEAD worktrees, squash-merged
# PR worktrees (via gh unless --offline), external registered worktrees, and disk usage
# across .worktrees/, .git/worktrees/, .tmp/, dist/, and .desktop-build/.
# Read-only: never removes anything.
audit_github_repo_optional() {
  local urls url repository
  urls=$(GIT_OPTIONAL_LOCKS=0 git --no-optional-locks -C "${PRIMARY_ROOT}" config --get-all "remote.${REMOTE}.url" 2>/dev/null || true)
  [ -n "${urls}" ] || return 1
  url="${urls%%$'\n'*}"
  case "${url}" in
    https://*) repository="${url#https://}" ;;
    ssh://git@ssh.github.com:443/*) repository="github.com/${url#ssh://git@ssh.github.com:443/}" ;;
    ssh://git@*) repository="${url#ssh://git@}" ;;
    git@*:*) url="${url#git@}"; repository="${url%%:*}/${url#*:}" ;;
    *) return 1 ;;
  esac
  repository="${repository%/}"
  repository="${repository%.git}"
  [[ "${repository}" =~ ^[a-zA-Z0-9.-]+/[a-zA-Z0-9_.-]+/[a-zA-Z0-9_.-]+$ ]] || return 1
  printf '%s\n' "${repository}"
}

audit_find_merged_pr() {
  local repository="$1" branch="$2" head="$3" records="" exact_number="" any_number=""
  [ -n "${repository}" ] && [ -n "${branch}" ] && [ -n "${head}" ] || return 0
  records=$(gh pr list --repo "${repository}" --state merged --base "${DEFAULT_BRANCH}" --head "${branch}" \
    --limit 100 --json headRefOid,number --jq '.[] | [.headRefOid, .number] | @tsv' 2>/dev/null || true)
  [ -n "${records}" ] || return 0
  exact_number=$(awk -F '\t' -v head="${head}" '$1 == head {print $2}' <<< "${records}" | head -n 1)
  if [[ "${exact_number}" =~ ^[1-9][0-9]*$ ]]; then
    local exact_count
    exact_count=$(awk -F '\t' -v head="${head}" '$1 == head {print $2}' <<< "${records}" | wc -l | tr -d ' ')
    if [ "${exact_count}" = "1" ]; then
      printf 'exact\t%s\n' "${exact_number}"
      return 0
    fi
  fi
  any_number=$(awk -F '\t' 'NR == 1 {print $2}' <<< "${records}")
  if [[ "${any_number}" =~ ^[1-9][0-9]*$ ]]; then
    printf 'mismatch\t%s\n' "${any_number}"
  fi
}

audit_worktrees() {
  local offline=0
  while [ $# -gt 0 ]; do
    case "$1" in
      --offline) offline=1 ;;
      *) die "unknown flag for audit: $1 (allowed: --offline)" ;;
    esac
    shift
  done

  local remote_branch="${REMOTE}/${DEFAULT_BRANCH}"
  say "巡检 worktree（基线 ${remote_branch}）"
  local audit_github_repo=""
  if [ "${offline}" -eq 0 ] && command -v gh >/dev/null 2>&1; then
    audit_github_repo="$(audit_github_repo_optional || true)"
  fi

  local canon_primary canon_root canon_wt_dir tmp_wt_list tmp_canon_reg
  canon_primary="$(canonicalize_existing_or_parent "${PRIMARY_ROOT}" || echo "${PRIMARY_ROOT}")"
  canon_root="$(canonicalize_existing_or_parent "${ROOT}" || echo "${ROOT}")"
  canon_wt_dir="$(canonicalize_existing_or_parent "${PRIMARY_WT_DIR}" || echo "${PRIMARY_WT_DIR}")"

  tmp_wt_list="$(mktemp "${TMPDIR:-/tmp}/omnimux-audit-list.XXXXXXXX")" || die "cannot allocate temporary file"
  tmp_canon_reg="$(mktemp "${TMPDIR:-/tmp}/omnimux-audit-reg.XXXXXXXX")" || {
    rm -f -- "${tmp_wt_list}"
    die "cannot allocate temporary file"
  }
  _AUDIT_TMP_LIST="${tmp_wt_list}"
  _AUDIT_TMP_REG="${tmp_canon_reg}"
  trap 'rm -f -- "${_AUDIT_TMP_LIST:-}" "${_AUDIT_TMP_REG:-}"' EXIT
  if ! git -C "${PRIMARY_ROOT}" worktree list --porcelain -z > "${tmp_wt_list}" 2>/dev/null; then
    rm -f -- "${tmp_wt_list}" "${tmp_canon_reg}"
    trap - EXIT
    die "cannot list registered worktrees"
  fi
  local entry reg_canon
  while IFS= read -r -d '' entry; do
    case "${entry}" in
      worktree\ *)
        reg_canon="$(canonicalize_existing_or_parent "${entry#worktree }" || echo "${entry#worktree }")"
        printf '%s\0' "${reg_canon}" >> "${tmp_canon_reg}"
        ;;
    esac
  done < "${tmp_wt_list}"

  local name wt canon_wt branch ahead det_short det_head det_ahead status verdict size_kib size_h
  local wt_total_kib=0 wt_count=0 detached_count=0 ephemeral_cleanable_count=0 squash_merged_cleanable_count=0 orphan_count=0
  if [ -d "${PRIMARY_WT_DIR}" ]; then
    for wt in "${PRIMARY_WT_DIR}"/*; do
      [ -e "${wt}" ] || [ -L "${wt}" ] || continue
      name=$(basename "${wt}")
      [ "${name}" != ".DS_Store" ] || continue
      if [ -L "${wt}" ]; then
        orphan_count=$((orphan_count + 1))
        wt_count=$((wt_count + 1))
        printf '%-42s %-8s %-42s %s\n' "${name}" "-" "(symlink)" "孤儿软链：未在 git worktree 登记"
        continue
      fi
      if [ ! -d "${wt}" ]; then
        orphan_count=$((orphan_count + 1))
        wt_count=$((wt_count + 1))
        size_kib=$(dir_size_kib "${wt}")
        wt_total_kib=$((wt_total_kib + size_kib))
        size_h=$(format_kib_human "${size_kib}")
        printf '%-42s %-8s %-42s %s\n' "${name}" "${size_h}" "(file)" "孤儿文件：未在 git worktree 登记"
        continue
      fi
      wt_count=$((wt_count + 1))
      size_kib=$(dir_size_kib "${wt}")
      wt_total_kib=$((wt_total_kib + size_kib))
      size_h=$(format_kib_human "${size_kib}")
      canon_wt="$(canonicalize_existing_or_parent "${wt}" || echo "${wt}")"

      if ! audit_path_in_nul_list "${canon_wt}" "${tmp_canon_reg}"; then
        orphan_count=$((orphan_count + 1))
        printf '%-42s %-8s %-42s %s\n' "${name}" "${size_h}" "(orphan)" "孤儿目录：未在 git worktree 登记"
        continue
      fi

      branch=$(git -C "${wt}" rev-parse --abbrev-ref HEAD 2>/dev/null || true)
      if [ -z "${branch}" ]; then
        printf '%-42s %-8s %-42s %s\n' "${name}" "${size_h}" "(unknown)" "保留：无法读取工作树状态"
        continue
      fi

      local display_branch="${branch}" clean_cmd=""
      if [ "${branch}" = "${DEFAULT_BRANCH}" ]; then
        verdict="保留：分支是 ${DEFAULT_BRANCH}，需人工判断"
      elif [ "${wt}" = "${ROOT}" ] || [ "${canon_wt}" = "${canon_root}" ]; then
        verdict="保留：这是当前所在 worktree"
      elif [ "${branch}" = "HEAD" ]; then
        detached_count=$((detached_count + 1))
        det_short=$(git -C "${wt}" rev-parse --short HEAD 2>/dev/null || echo "?")
        det_head=$(git -C "${wt}" rev-parse --verify HEAD 2>/dev/null || true)
        display_branch="HEAD@${det_short}"
        if ! status="$(cleanup_worktree_status "${wt}")"; then
          verdict="保留：无法读取工作树状态"
        elif [ -n "${status}" ]; then
          verdict="保留：游离 HEAD，有未提交改动"
        elif [ -z "${det_head}" ]; then
          verdict="保留：无法读取工作树状态"
        else
          det_ahead=$(git -C "${PRIMARY_ROOT}" rev-list --count "${remote_branch}..${det_head}" 2>/dev/null || echo "?")
          if [ "${det_ahead}" = "0" ] && is_ephemeral_build_task "${name}"; then
            ephemeral_cleanable_count=$((ephemeral_cleanable_count + 1))
            verdict="游离构建树：已落入 ${remote_branch}，可清理"
            clean_cmd="    清理: bash plugins/scripts/worktree.sh remove ${name} --ephemeral"
          elif [ "${det_ahead}" = "0" ]; then
            verdict="保留：分离 HEAD（已落入 ${remote_branch}），需要本次合入的 PR"
            clean_cmd="    清理: bash plugins/scripts/worktree.sh remove ${name} --pr <n>"
          else
            verdict="保留：分离 HEAD（ahead=${det_ahead}）"
          fi
        fi
      elif ! status="$(cleanup_worktree_status "${wt}")"; then
        verdict="保留：无法读取工作树状态"
      elif [ -n "${status}" ]; then
        verdict="保留：有未提交改动"
      else
        ahead=$(GIT_OPTIONAL_LOCKS=0 git --no-optional-locks -C "${PRIMARY_ROOT}" rev-list --count "${remote_branch}..${branch}" 2>/dev/null || echo "?")
        if [ "${ahead}" = "0" ]; then
          verdict="待核对合入 PR"
          clean_cmd="    清理: bash plugins/scripts/worktree.sh remove ${name} --pr <n>"
        else
          local pr_match="" pr_kind="" pr_num="" branch_head=""
          if [ -n "${audit_github_repo}" ]; then
            branch_head=$(GIT_OPTIONAL_LOCKS=0 git --no-optional-locks -C "${wt}" rev-parse --verify HEAD 2>/dev/null || true)
            pr_match=$(audit_find_merged_pr "${audit_github_repo}" "${branch}" "${branch_head}")
            IFS=$'\t' read -r pr_kind pr_num <<< "${pr_match}"
          fi
          if [ "${pr_kind}" = "exact" ] && [[ "${pr_num}" =~ ^[1-9][0-9]*$ ]]; then
            squash_merged_cleanable_count=$((squash_merged_cleanable_count + 1))
            verdict="已压缩合并 PR #${pr_num}，可清理"
            clean_cmd="    清理: bash plugins/scripts/worktree.sh remove ${name} --pr ${pr_num}"
          elif [ "${pr_kind}" = "mismatch" ] && [[ "${pr_num}" =~ ^[1-9][0-9]*$ ]]; then
            verdict="保留：ahead=${ahead}（同名 PR #${pr_num} 已合入，但本地 HEAD 不一致）"
          else
            verdict="保留：ahead=${ahead}"
          fi
        fi
      fi
      printf '%-42s %-8s %-42s %s\n' "${name}" "${size_h}" "${display_branch}" "${verdict}"
      if [ -n "${clean_cmd}" ]; then
        printf '%s\n' "${clean_cmd}"
      fi
    done
  fi
  local missing_wt="" missing_canon=""
  while IFS= read -r -d '' entry; do
    case "${entry}" in
      worktree\ *)
        missing_wt="${entry#worktree }"
        missing_canon="$(canonicalize_existing_or_parent "${missing_wt}" || echo "${missing_wt}")"
        if audit_is_direct_child "${missing_canon}" "${canon_wt_dir}" && [ ! -e "${missing_wt}" ] && [ ! -L "${missing_wt}" ]; then
          wt_count=$((wt_count + 1))
          printf '%-42s %-8s %-42s %s\n' "$(basename "${missing_wt}")" "-" "(missing)" "缺失目录（可运行 worktree.sh prune 清理登记）"
        fi
        ;;
    esac
  done < "${tmp_wt_list}"

  echo
  say "外置工作树（不在 .worktrees/ 下）"
  local ext_wt="" ext_head="" ext_branch="" ext_detached=0 ext_canon=""
  local external_count=0 ext_total_kib=0 ext_kib=0 ext_h="" ext_display="" ext_verdict="" ext_ahead=""
  while IFS= read -r -d '' entry; do
    if [ -z "${entry}" ]; then
      if [ -n "${ext_wt}" ]; then
        ext_canon="$(canonicalize_existing_or_parent "${ext_wt}" || echo "${ext_wt}")"
        if [ "${ext_canon}" != "${canon_primary}" ] && ! audit_is_direct_child "${ext_canon}" "${canon_wt_dir}"; then
          external_count=$((external_count + 1))
          if [ ! -d "${ext_wt}" ]; then
            printf '  %-52s %-8s %-32s %s\n' "${ext_wt}" "-" "(missing)" "缺失目录（可运行 worktree.sh prune 清理登记）"
          else
            ext_kib=$(dir_size_kib "${ext_wt}")
            ext_total_kib=$((ext_total_kib + ext_kib))
            ext_h=$(format_kib_human "${ext_kib}")
            if [ "${ext_detached}" -eq 1 ]; then
              ext_display="HEAD@${ext_head:0:7}"
            else
              ext_display="${ext_branch:-unknown}"
            fi
            if [ "${ext_canon}" = "${canon_root}" ]; then
              ext_verdict="保留：这是当前所在 worktree"
            elif ! status="$(cleanup_worktree_status "${ext_wt}")"; then
              ext_verdict="保留：无法读取工作树状态"
            elif [ -n "${status}" ]; then
              ext_verdict="保留：有未提交改动"
            elif [ "${ext_detached}" -eq 1 ]; then
              if [ -n "${ext_head}" ]; then
                ext_ahead=$(git -C "${PRIMARY_ROOT}" rev-list --count "${remote_branch}..${ext_head}" 2>/dev/null || echo "?")
              else
                ext_ahead="?"
              fi
              ext_verdict="外置游离 HEAD（ahead=${ext_ahead}）"
            elif [ -z "${ext_branch}" ]; then
              ext_verdict="保留：无法读取外置工作树分支"
            else
              ext_ahead=$(git -C "${PRIMARY_ROOT}" rev-list --count "${remote_branch}..${ext_branch}" 2>/dev/null || echo "?")
              ext_verdict="外置分支（ahead=${ext_ahead}）"
            fi
            printf '  %-52s %-8s %-32s %s\n' "${ext_wt}" "${ext_h}" "${ext_display}" "${ext_verdict}"
          fi
        fi
      fi
      ext_wt=""
      ext_head=""
      ext_branch=""
      ext_detached=0
    else
      case "${entry}" in
        worktree\ *) ext_wt="${entry#worktree }" ;;
        HEAD\ *)     ext_head="${entry#HEAD }" ;;
        branch\ refs/heads/*) ext_branch="${entry#branch refs/heads/}" ;;
        branch\ *)   ext_branch="${entry#branch }" ;;
        detached)    ext_detached=1 ;;
      esac
    fi
  done < "${tmp_wt_list}"
  if [ "${external_count}" -eq 0 ]; then
    echo "  (无)"
  fi
  rm -f -- "${tmp_wt_list}" "${tmp_canon_reg}"
  trap - EXIT
  unset _AUDIT_TMP_LIST _AUDIT_TMP_REG

  echo
  say "磁盘占用汇总"
  local git_wt_meta_kib=0 root_tmp_kib=0 plugins_tmp_kib=0 dist_kib=0 desktop_build_kib=0
  if [ -d "${GIT_COMMON_DIR}/worktrees" ]; then
    git_wt_meta_kib=$(dir_size_kib "${GIT_COMMON_DIR}/worktrees")
  fi
  local squash_summary=""
  if [ "${squash_merged_cleanable_count}" -gt 0 ]; then
    squash_summary="，已压缩合并可清理 ${squash_merged_cleanable_count} 个"
  fi
  echo "  .worktrees/ 总占用: $(format_kib_human "${wt_total_kib}")（共 ${wt_count} 个；游离 HEAD ${detached_count} 个，可清理临时构建树 ${ephemeral_cleanable_count} 个，孤儿 ${orphan_count} 个${squash_summary}）"
  echo "  .git/worktrees 元数据占用: $(format_kib_human "${git_wt_meta_kib}")"
  if [ "${external_count}" -gt 0 ]; then
    echo "  外置工作树总占用: $(format_kib_human "${ext_total_kib}")（共 ${external_count} 个）"
  fi
  if [ -d "${PRIMARY_ROOT}/.tmp" ]; then
    root_tmp_kib=$(dir_size_kib "${PRIMARY_ROOT}/.tmp")
  fi
  if [ -d "${PRIMARY_ROOT}/plugins/.tmp" ]; then
    plugins_tmp_kib=$(dir_size_kib "${PRIMARY_ROOT}/plugins/.tmp")
  fi
  if [ -d "${PRIMARY_ROOT}/app/dsh-desktop-next/dist" ]; then
    dist_kib=$(dir_size_kib "${PRIMARY_ROOT}/app/dsh-desktop-next/dist")
  fi
  if [ -d "${PRIMARY_ROOT}/app/dsh-desktop-next/.desktop-build" ]; then
    desktop_build_kib=$(dir_size_kib "${PRIMARY_ROOT}/app/dsh-desktop-next/.desktop-build")
  fi
  if [ "$((root_tmp_kib + plugins_tmp_kib + dist_kib + desktop_build_kib))" -gt 0 ]; then
    echo "  主目录产物占用: .tmp=$(format_kib_human "${root_tmp_kib}"), plugins/.tmp=$(format_kib_human "${plugins_tmp_kib}"), desktop dist=$(format_kib_human "${dist_kib}"), .desktop-build=$(format_kib_human "${desktop_build_kib}")"
    echo "  提示：运行 node plugins/scripts/clean-tmp.mjs --stale --dry-run 预览超期（>7 天）临时与旧版构建产物。"
  fi
}

is_ephemeral_build_task() {
  local task="${1:-}"
  [ "${#task}" -le 60 ] || return 1
  printf '%s' "${task}" | grep -Eq "${EPHEMERAL_BUILD_RE}"
}

dir_size_kib() {
  local target="${1:-}" raw
  if [ ! -e "${target}" ]; then
    echo "0"
    return 0
  fi
  raw="$(du -sk "${target}" 2>/dev/null | awk 'NR==1 {print $1}' || true)"
  case "${raw}" in
    ""|*[!0-9]*) echo "0" ;;
    *) echo "${raw}" ;;
  esac
}

format_kib_human() {
  local kib="${1:-0}"
  awk -v k="${kib}" 'BEGIN {
    if (k < 1024) { printf "%dK", k }
    else if (k < 1048576) { printf "%.1fM", k / 1024 }
    else { printf "%.1fG", k / 1048576 }
  }'
}

audit_path_in_nul_list() {
  local target="$1" list_file="$2" item
  while IFS= read -r -d '' item; do
    if [ "${item}" = "${target}" ]; then
      return 0
    fi
  done < "${list_file}"
  return 1
}

audit_is_direct_child() {
  local candidate="$1" parent="$2" rel
  case "${candidate}" in
    "${parent}/"*)
      rel="${candidate#${parent}/}"
      [ -n "${rel}" ] && [ "${rel#*/}" = "${rel}" ]
      ;;
    *) return 1 ;;
  esac
}

# -----------------------------------------------------------------------------
# Remote & Branch Detection
# -----------------------------------------------------------------------------

detect_remote() {
  if [ -n "${WORKTREE_REMOTE:-}" ]; then
    echo "${WORKTREE_REMOTE}"
    return 0
  fi
  # Priority: origin (standard), then fork (if present)
  if git remote 2>/dev/null | grep -qx "origin"; then
    echo "origin"
    return 0
  fi
  if git remote 2>/dev/null | grep -qx "fork"; then
    echo "fork"
    return 0
  fi
  local first_remote
  first_remote="$(git remote 2>/dev/null | head -n 1 || true)"
  if [ -n "${first_remote}" ]; then
    echo "${first_remote}"
    return 0
  fi
  echo "origin"
}

REMOTE="$(detect_remote)"

detect_default_branch() {
  if [ -n "${WORKTREE_DEFAULT_BRANCH:-}" ]; then
    echo "${WORKTREE_DEFAULT_BRANCH}"
    return 0
  fi

  local current_branch
  current_branch="$(git -C "${ROOT}" symbolic-ref --short HEAD 2>/dev/null || true)"

  # 1. Detect symbolic ref of remote HEAD
  local remote_head
  remote_head="$(git symbolic-ref --short "refs/remotes/${REMOTE}/HEAD" 2>/dev/null || true)"
  if [ -n "${remote_head}" ]; then
    local target="${remote_head#"${REMOTE}/"}"
    if [ -n "${target}" ]; then
      echo "${target}"
      return 0
    fi
  fi

  # 2. Common branches: main -> master -> omnimux
  for b in "main" "master" "omnimux"; do
    if [ "${current_branch}" = "${b}" ] || \
       git show-ref --verify --quiet "refs/heads/${b}" || \
       git show-ref --verify --quiet "refs/remotes/${REMOTE}/${b}"; then
      echo "${b}"
      return 0
    fi
  done

  echo "main"
}

DEFAULT_BRANCH="$(detect_default_branch)"

# -----------------------------------------------------------------------------
# Input Validation & Resolvers
# -----------------------------------------------------------------------------

validate_task() {
  local task="$1"
  if [ -z "${task}" ]; then
    die "missing <task> (kebab-case, e.g. fix-node-runtime)"
  fi
  case "${task}" in
    main | master | omnimux | origin | fork | upstream | "${REMOTE}" | feat | fix | chore | agent | codex | merge | .git | .worktrees)
      die "reserved name: ${task}" ;;
  esac
  if ! printf '%s' "${task}" | grep -Eq "${TASK_RE}"; then
    die "task must be ASCII kebab-case (^[a-z0-9][a-z0-9-]*$): ${task}"
  fi
  if [ "${#task}" -gt 60 ]; then
    die "task too long (max 60 chars): ${task}"
  fi
}

resolve_worktree_dir() {
  local task="$1"
  if [ -d "${PRIMARY_WT_DIR}/${task}" ]; then
    echo "${PRIMARY_WT_DIR}/${task}"
    return 0
  fi

  local parent_dir="$(dirname "${PRIMARY_ROOT}")"
  local sibling_dir="${parent_dir}/$(basename "${PRIMARY_ROOT}")-wt-${task}"
  if [ -d "${sibling_dir}" ]; then
    echo "${sibling_dir}"
    return 0
  fi

  die "no worktree found for task: ${task}"
}

# -----------------------------------------------------------------------------
# Commands
# -----------------------------------------------------------------------------

cmd_init() {
  say "initializing worktree infrastructure in ${ROOT}"
  mkdir -p "${WT_DIR}"
  local gi="${ROOT}/.gitignore"
  local git_common_dir
  git_common_dir="$(git rev-parse --git-common-dir 2>/dev/null || echo "${ROOT}/.git")"
  case "${git_common_dir}" in
    /*) ;;
    *) git_common_dir="${ROOT}/${git_common_dir}" ;;
  esac
  local exclude="${git_common_dir}/info/exclude"

  # Ensure .worktrees/ is in .gitignore
  if [ ! -f "${gi}" ]; then
    echo ".worktrees/" > "${gi}"
    say "created .gitignore with .worktrees/"
  elif ! grep -q "^\.worktrees/\{0,1\}$" "${gi}" 2>/dev/null; then
    printf '\n# Git worktrees isolation directory\n.worktrees/\n' >> "${gi}"
    say "appended .worktrees/ to .gitignore"
  else
    say ".gitignore already ignores .worktrees/"
  fi

  # Defensive: ensure in .git/info/exclude
  if [ -f "${exclude}" ]; then
    if ! grep -q "^\.worktrees/\{0,1\}$" "${exclude}" 2>/dev/null; then
      printf '\n.worktrees/\n' >> "${exclude}"
    fi
    if ! grep -q "^node_modules/\{0,1\}$" "${exclude}" 2>/dev/null; then
      printf '\nnode_modules\n' >> "${exclude}"
    fi
  fi

  echo "✓ Initialization complete. Default remote: ${REMOTE}, default branch: ${DEFAULT_BRANCH}"
}

print_wt() {
  local wt="$1" branch="$2" rel dirty
  case "${wt}" in
    "${ROOT}") rel="(primary)" ;;
    "${ROOT}"/*) rel="${wt#${ROOT}/}" ;;
    *) rel="${wt} (legacy sibling)" ;;
  esac
  if [ -d "${wt}" ]; then
    dirty="$(GIT_OPTIONAL_LOCKS=0 git --no-optional-locks -C "${wt}" status --porcelain 2>/dev/null | wc -l | tr -d ' ')"
  else
    dirty="missing"
  fi
  printf '  %-52s %-45s dirty:%s\n' "${rel}" "${branch}" "${dirty}"
}

cmd_new() {
  local task="" base="" btype="feat" issue_id=""
  
  while [ $# -gt 0 ]; do
    case "$1" in
      --type)
        shift
        [ $# -gt 0 ] || die "missing argument for --type (feat|fix|chore|agent)"
        btype="$1"
        ;;
      --issue)
        shift
        [ $# -gt 0 ] || die "missing argument for --issue"
        issue_id="$1"
        ;;
      *)
        if [ -z "${task}" ]; then
          task="$1"
        else
          base="$1"
        fi
        ;;
    esac
    shift
  done

  if [ -z "${task}" ] && [ -n "${issue_id}" ]; then
    task="issue-${issue_id}"
  fi

  validate_task "${task}"

  if ! printf '%s' "${btype}" | grep -Eq '^[a-z0-9_-]+$'; then
    die "invalid branch type: ${btype}"
  fi

  if [ -z "${base}" ]; then
    base="${REMOTE}/${DEFAULT_BRANCH}"
  fi

  local branch="${btype}/${task}"
  if [ -n "${issue_id}" ] && [[ "${task}" != *"issue-"* ]]; then
    branch="${btype}/${task}-issue-${issue_id}"
  fi

  local wt="${WT_DIR}/${task}"

  [ -e "${wt}" ] && die "worktree already exists: ${wt#${ROOT}/}"
  if git show-ref --verify --quiet "refs/heads/${branch}"; then
    die "branch already exists: ${branch}"
  fi

  cmd_init >/dev/null 2>&1 || true

  say "fetch ${REMOTE} (refresh tracking refs)"
  git fetch "${REMOTE}" --prune 2>/dev/null || say "warning: git fetch ${REMOTE} failed, using local refs"

  if ! git rev-parse --verify --quiet "${base}^{commit}" >/dev/null 2>&1; then
    if git rev-parse --verify --quiet "${DEFAULT_BRANCH}^{commit}" >/dev/null 2>&1; then
      say "base ref '${base}' not found, falling back to local '${DEFAULT_BRANCH}'"
      base="${DEFAULT_BRANCH}"
    else
      die "unknown base ref: ${base}"
    fi
  fi

  say "creating worktree in .worktrees/${task} based on ${base}"
  git worktree add -b "${branch}" "${wt}" "${base}" || die "git worktree add failed"

  echo
  echo "✅ Worktree Created Successfully:"
  echo "    Path:   ${wt#${ROOT}/}"
  echo "    Branch: ${branch}"
  echo "    Base:   ${base}"
  echo "    Next:   cd ${wt#${ROOT}/}"
}

cmd_auto_new() {
  local issue_id="${1:-}"
  [ -n "${issue_id}" ] || die "usage: worktree.sh auto-new <issue_id>"

  command -v gh >/dev/null 2>&1 || die "gh CLI is required for auto-new"

  say "fetching issue #${issue_id} metadata via gh..."
  local issue_json
  issue_json=$(gh issue view "${issue_id}" --json title,labels 2>/dev/null) || die "failed to fetch issue #${issue_id}"

  local title
  title=$(echo "${issue_json}" | python3 -c "import sys, json; print(json.load(sys.stdin).get('title', ''))" 2>/dev/null || true)
  
  # Extract clean topic from title
  local topic
  topic=$(echo "${title}" | sed -E 's/^[a-zA-Z]+(\([^)]+\))?:[[:space:]]*//' | tr '[:upper:]' '[:lower:]' | tr -cs 'a-z0-9' '-' | sed -E 's/^-+|-+$//g' | cut -c 1-35)
  [ -n "${topic}" ] || topic="task"

  local btype="agent"
  if echo "${title}" | grep -qiE "^fix"; then
    btype="fix"
  elif echo "${title}" | grep -qiE "^feat"; then
    btype="feat"
  elif echo "${title}" | grep -qiE "^docs"; then
    btype="chore"
  fi

  local full_task="${topic}-${issue_id}"
  cmd_new "${full_task}" --type "${btype}" --issue "${issue_id}"
}

cmd_list() {
  echo "== Active Worktrees in $(basename "${ROOT}") (Standard: <repo>/.worktrees/<task>) =="
  echo
  local wt="" branch=""
  while IFS= read -r line; do
    case "${line}" in
      worktree*)
        if [ -n "${wt}" ]; then print_wt "${wt}" "${branch}"; fi
        wt="${line#worktree }"
        branch=""
        ;;
      branch*)
        branch="${line#branch refs/heads/}"
        ;;
      detached)
        branch="(detached)"
        ;;
    esac
  done < <(git worktree list --porcelain)
  if [ -n "${wt}" ]; then print_wt "${wt}" "${branch}"; fi
  echo
}

cmd_run_build() {
  local name="${1:-}"
  shift || true
  [ -n "${name}" ] || die "usage: worktree.sh run-build <name> [--ref <git-ref>] [--keep] -- <command...>"
  validate_task "${name}"
  is_ephemeral_build_task "${name}" || die "ephemeral build name must match release-build-*, dev-build-*, or smoke-build-*: ${name}"

  local ref="" ref_explicit=0 keep=0 saw_sep=0
  while [ $# -gt 0 ]; do
    case "$1" in
      --)
        shift
        saw_sep=1
        break
        ;;
      --ref)
        shift
        [ $# -gt 0 ] && [ -n "$1" ] || die "missing argument for --ref"
        ref="$1"
        ref_explicit=1
        ;;
      --ref=*)
        ref="${1#--ref=}"
        [ -n "${ref}" ] || die "missing argument for --ref"
        ref_explicit=1
        ;;
      --keep)
        keep=1
        ;;
      --discard | --force | --abandon)
        die "${1} is not supported; ephemeral build cleanup uses verified git worktree removal"
        ;;
      *)
        die "unknown flag before --: $1 (usage: worktree.sh run-build <name> [--ref <git-ref>] [--keep] -- <command...>)"
        ;;
    esac
    shift
  done

  [ "${saw_sep}" -eq 1 ] && [ $# -ge 1 ] || die "run-build requires -- <command...>"

  local commit=""
  if [ "${ref_explicit}" -eq 1 ]; then
    commit=$(git -C "${PRIMARY_ROOT}" rev-parse --verify "${ref}^{commit}" 2>/dev/null) \
      || die "cannot resolve ref: ${ref}"
  else
    ref="${REMOTE}/${DEFAULT_BRANCH}"
    if ! commit=$(git -C "${PRIMARY_ROOT}" rev-parse --verify "${ref}^{commit}" 2>/dev/null); then
      if commit=$(git -C "${PRIMARY_ROOT}" rev-parse --verify "${DEFAULT_BRANCH}^{commit}" 2>/dev/null); then
        ref="${DEFAULT_BRANCH}"
      else
        die "cannot resolve default ref (${REMOTE}/${DEFAULT_BRANCH} or ${DEFAULT_BRANCH})"
      fi
    fi
  fi

  mkdir -p "${PRIMARY_WT_DIR}"
  local wt="${PRIMARY_WT_DIR}/${name}"
  if [ -e "${wt}" ] || [ -L "${wt}" ]; then
    die "ephemeral build worktree already exists: ${wt#${PRIMARY_ROOT}/}"
  fi

  say "creating detached ephemeral build worktree ${wt#${PRIMARY_ROOT}/} at ${ref} (${commit:0:12})"
  git -C "${PRIMARY_ROOT}" worktree add --detach -- "${wt}" "${commit}" || die "git worktree add --detach failed"

  local cmd_status=0
  (
    cd "${wt}" || exit 126
    OMNIMUX_BUILD_WORKTREE="${wt}" OMNIMUX_BUILD_NAME="${name}" "$@"
  ) || cmd_status=$?

  if [ "${cmd_status}" -ne 0 ]; then
    echo "worktree.sh: build command failed (exit ${cmd_status}); retained ephemeral worktree ${wt#${PRIMARY_ROOT}/} for inspection" >&2
    return "${cmd_status}"
  fi
  if [ "${keep}" -eq 1 ]; then
    say "build succeeded; retained ephemeral worktree (--keep): ${wt#${PRIMARY_ROOT}/}"
    return 0
  fi

  if remove_verified_task_worktree "${wt}" "" "" "${commit}" ephemeral-build; then
    say "done: ephemeral build worktree ${name} auto-removed"
    return 0
  fi
  echo "worktree.sh: build succeeded, but ephemeral worktree ${wt#${PRIMARY_ROOT}/} was retained because post-build safety checks failed" >&2
  return 1
}

# ---------------------------------------------------------------------------
# 自动物化与实机热重载辅助函数（Post-Merge Auto-Materialize & Live Reload）
# 合并一旦确认，改到已安装插件的提交必须装进开发版。两条收尾都走这里：
# ship 在快进之后，remove 在删除之后（正式版本已拉齐时也要补上这一次）。
# ---------------------------------------------------------------------------

# 插件根目录文档（AGENTS.md / README*.md 等）、docs/、测试目录与测试脚本不进开发版运行时，
# 兼容单仓（plugins/plugins/<name>/...）与隔离夹具扁平布局（plugins/<name>/...）。
# skills/、catalog/ 等运行时读取的 Markdown 不在此列。
WORKTREE_NON_RUNTIME_PLUGIN_PATH_RE='^(plugins/plugins/[^/]+|plugins/[^/]+)/scripts/run-tests\.mjs$|^(plugins/plugins/[^/]+|plugins/[^/]+)/[^/]+\.md$|^(plugins/plugins/[^/]+|plugins/[^/]+)/(docs|tests?|test-support|__tests__)/|\.(test|spec)\.(js|mjs|ts|jsx|tsx|cjs)$'

is_non_runtime_plugin_path() {
  printf '%s\n' "$1" | grep -qE "${WORKTREE_NON_RUNTIME_PLUGIN_PATH_RE}"
}

plugin_repo_prefix() {
  local plugin="$1"
  if [ -d "${ROOT}/plugins/plugins" ]; then
    printf 'plugins/plugins/%s\n' "${plugin}"
  else
    printf 'plugins/%s\n' "${plugin}"
  fi
}

dev_snapshot_path_matches() {
  local prefix="$1" dev_root="$2" target_ref="$3" repo_path="$4"
  case "${repo_path}" in
    "${prefix}/"*) ;;
    *) return 0 ;;
  esac
  local src="${repo_path#${prefix}/}"
  [ -n "${src}" ] || return 1
  local dest="${dev_root}/${src}"
  if git -C "${ROOT}" cat-file -e "${target_ref}:${repo_path}" 2>/dev/null; then
    [ -f "${dest}" ] || return 1
    git -C "${ROOT}" show "${target_ref}:${repo_path}" 2>/dev/null | cmp -s - "${dest}" || return 1
  else
    # 目标提交里已删除的文件，开发版里也不该还在（含悬空软链）。
    if [ -e "${dest}" ] || [ -L "${dest}" ]; then
      return 1
    fi
  fi
  return 0
}

# 开发版里这个插件是否已经包含给定范围的最终内容。
# 范围可能跨过多次提交：必须拿目标提交的每个改动文件去比，不能只看最新一次。
# 列不出文件、对不上内容，都算未一致，交给安装。一致才跳过。
dev_plugin_matches_range() {
  local plugin="$1" base_ref="$2" target_ref="$3"
  local dev_root="${OMNIMUX_DEV_SNAPSHOT:-${HOME}/.omnimux-dev/profiles/omnimux/.materialize-snapshots/plugins/${plugin}}"
  [ -d "${dev_root}" ] || return 1
  local prefix
  prefix="$(plugin_repo_prefix "${plugin}")"
  # 逐次提交看，不能只看两端净差：同一范围里删了又加回来的文件，
  # 净差是空的，开发版却还留着旧内容。
  local commits
  commits="$(git -C "${ROOT}" rev-list --reverse "${base_ref}..${target_ref}" 2>/dev/null || true)"
  [ -n "${commits}" ] || return 1
  local commit status field1 field2 old_path new_path touched=0
  while IFS= read -r commit; do
    [ -n "${commit}" ] || continue
    local changes
    changes="$(git -C "${ROOT}" diff-tree --no-commit-id --name-status --find-renames -r -m --first-parent "${commit}" -- "${prefix}" 2>/dev/null || true)"
    [ -n "${changes}" ] || continue
    while IFS=$'\t' read -r status field1 field2; do
      [ -n "${status}" ] || continue
      old_path=""
      new_path=""
      case "${status}" in
        R[0-9]*)
          [ -n "${field1}" ] && [ -n "${field2}" ] || return 1
          old_path="${field1}"
          new_path="${field2}"
          ;;
        C[0-9]*)
          [ -n "${field1}" ] && [ -n "${field2}" ] || return 1
          new_path="${field2}"
          ;;
        *)
          [ -n "${field1}" ] || return 1
          new_path="${field1}"
          ;;
      esac
      if [ -n "${old_path}" ] && ! is_non_runtime_plugin_path "${old_path}"; then
        case "${old_path}" in
          "${prefix}/"*)
            touched=1
            dev_snapshot_path_matches "${prefix}" "${dev_root}" "${target_ref}" "${old_path}" || return 1
            ;;
        esac
      fi
      if [ -n "${new_path}" ] && ! is_non_runtime_plugin_path "${new_path}"; then
        case "${new_path}" in
          "${prefix}/"*)
            touched=1
            dev_snapshot_path_matches "${prefix}" "${dev_root}" "${target_ref}" "${new_path}" || return 1
            ;;
        esac
      fi
    done <<< "${changes}"
  done <<< "${commits}"
  [ "${touched}" -eq 1 ] || return 1
  return 0
}

# Dev 物化结果。收尾横幅只能复述这里的事实，不得无条件宣称「已物化」。
# 取值：ok | already-current | not-needed | failed | unknown
MATERIALIZE_STATUS="unknown"

# 把 MATERIALIZE_STATUS 翻译成横幅里的开发版分句。
materialize_dev_state() {
  case "${MATERIALIZE_STATUS}" in
    ok) echo "开发版已物化" ;;
    already-current) echo "开发版已是最新（本次无需重复安装）" ;;
    not-needed) echo "开发版无需物化（本次合入未包含插件源码变更）" ;;
    failed) echo "开发版未更新（物化失败，见上方提示）" ;;
    pipeline-absent) echo "开发版未更新（本检出没有安装脚本，不属于本仓交付管线）" ;;
    *) echo "开发版物化状态未知" ;;
  esac
}

auto_materialize_and_reload() {
  local base_ref="${1:-HEAD~1}"
  local target_ref="${2:-HEAD}"
  # 只有 ship 允许「刷新 shared kit 后重试」；remove 是清理动作，不额外做全量同步与重启。
  local kit_refresh_allowed="${3:-0}"

  if [ ! -f "${SCRIPT_DIR}/sync-to-app.sh" ]; then
    # 本检出没有交付管线（外来/不完整检出）：开发版不会更新，但也没有「本仓管线失败」可言，
    # 因此不套用退出码 3；横幅按 pipeline-absent 如实说明。
    MATERIALIZE_STATUS="pipeline-absent"
    say "⚠️ 缺少安装脚本，开发版未更新。请在主检出运行: plugins/scripts/sync-to-app.sh"
    return 0
  fi

  # 只认插件目录。文档、流程、脚本、测试夹具不进开发版。
  # 逐次提交收集：同一范围里先改后还原的文件，两端净差是空的，不能因此跳过。
  local changed_paths changed_plugins=() pending=()
  changed_paths="$(git -C "${ROOT}" log --no-renames --name-only --diff-merges=first-parent --pretty=format: "${base_ref}..${target_ref}" -- plugins pnpm-lock.yaml 2>/dev/null | grep -E '^(plugins/|pnpm-lock\.yaml$)' | sort -u || true)"
  # 插件根目录的 *.md（AGENTS.md / README*.md / PRD.md …）与 plugins/<name>/docs/ 只给人和 Agent 读，
  # 运行时不加载；测试文件（*.test.* 与 tests/、test/、test-support/、__tests__/）同样不进开发版运行时，
  # 两类改动都不物化也不触发重启。skills/、catalog/ 等运行时读取的 Markdown 不在此列。
  local source_paths
  source_paths="$(printf '%s\n' "${changed_paths}" | grep -vE "${WORKTREE_NON_RUNTIME_PLUGIN_PATH_RE}" || true)"
  if [ -n "${changed_paths}" ] && [ -z "${source_paths}" ]; then
    MATERIALIZE_STATUS="not-needed"
    say "ℹ️ 本次合入只改了插件文档或测试文件，无需物化。"
    return 0
  fi
  changed_paths="${source_paths}"
  # 只有 plugins/plugins/<name>/ 下的路径才是可物化插件。plugins/ 根下的 package.json、
  # scripts/、packages/、docs/、presets/ 与 plugins.registry.json 属于工作区/工具链，不能
  # 被当成插件名（否则会去同步 plugins/plugins/package.json 这类不存在的目录）。
  # 共享包（plugins/packages/*）改动无法按单插件增量安装，必须走完整同步重建 kit。
  local full_sync=0
  if printf '%s\n' "${changed_paths}" | grep -qE '^plugins/packages/|^plugins/package\.json$|^pnpm-lock\.yaml$'; then
    full_sync=1
  fi
  while IFS= read -r p; do
    [ -n "${p}" ] || continue
    case "${p}" in
      scripts|packages|docs|presets|node_modules|plugins|tests|test-support|fixtures|.*) continue ;;
    esac
    # 单仓真实布局是 plugins/plugins/<name>；只认带 package.json 的插件包，避免把
    # plugins/.agents、plugins/.dsh、plugins/fixtures 这类工作区目录当成插件。
    if [ -d "${ROOT}/plugins/plugins" ]; then
      [ -f "${ROOT}/plugins/plugins/${p}/package.json" ] || continue
    else
      # 隔离夹具/扁平布局是 plugins/<name>。
      [ -d "${ROOT}/plugins/${p}" ] || continue
    fi
    changed_plugins+=("${p}")
  done < <(printf '%s\n' "${changed_paths}" | sed -n -e 's|^plugins/plugins/\([^/]*\)/.*|\1|p' -e 's|^plugins/\([^/]*\)/.*|\1|p' | sort -u)

  if [ "${#changed_plugins[@]}" -eq 0 ] && [ "${full_sync}" -eq 0 ]; then
    MATERIALIZE_STATUS="not-needed"
    say "ℹ️ 本次合入未包含可物化的插件源码变更，无需物化。"
    return 0
  fi

  if [ "${full_sync}" -eq 0 ]; then
    # 开发版已经包含整段范围的插件不再装第二遍。
    local plugin
    for plugin in "${changed_plugins[@]}"; do
      if dev_plugin_matches_range "${plugin}" "${base_ref}" "${target_ref}"; then
        say "ℹ️ ${plugin} 已包含 ${base_ref}..${target_ref}，跳过重复安装。"
      else
        pending+=("${plugin}")
      fi
    done
    if [ "${#pending[@]}" -eq 0 ]; then
      MATERIALIZE_STATUS="already-current"
      say "✅ 开发版已包含本次合入，无需重复安装。"
      return 0
    fi
    changed_plugins=("${pending[@]}")
  fi

  # Client 产物由 Web 服务按请求从磁盘读取，刷新页面即取得新版；其余插件文件（宿主路由、
  # 清单、构建期入口）只有宿主进程重新加载后才生效，必须走受控重启，否则会留下新旧混装。
  local needs_restart=0
  if printf '%s\n' "${changed_paths}" | grep -qvE '^(plugins/plugins/[^/]+|plugins/[^/]+)/src/client/'; then
    needs_restart=1
  fi

  if [ "${full_sync}" -eq 1 ]; then
    say "🔄 自动物化：合并已确认，共享依赖改动需要完整同步 (~/.omnimux-dev)，不写正式版..."
  else
    say "🔄 自动物化：合并已确认，变更插件 [${changed_plugins[*]}] 开始装进开发版 (~/.omnimux-dev)，不写正式版..."
  fi
  # 单插件同步拒绝覆盖 shared kit（避免共享依赖被单个插件顺带改掉）。失败后的兜底必须是
  # 「先刷新 shared kit，再重试本次插件」：只跑无参数完整同步会漏掉不在默认清单里的插件
  # （omnimux-studio / device / intercept 等），那会造出「本次插件没进开发版却报成功」的新假闭环。
  local sync_ok=0 sync_mode="incremental"
  if [ "${full_sync}" -eq 1 ]; then
    sync_mode="full"
    if (cd "${ROOT}" && bash "${SCRIPT_DIR}/sync-to-app.sh"); then
      sync_ok=1
      if [ "${#changed_plugins[@]}" -gt 0 ]; then
        # 完整同步只覆盖默认插件清单；同一范围里的具名插件（含不在默认清单的新插件）必须再装一次。
        sync_mode="full+named"
        if ! (cd "${ROOT}" && bash "${SCRIPT_DIR}/sync-to-app.sh" "${changed_plugins[@]}"); then
          sync_ok=0
          say "⚠️ 完整同步成功，但本次插件 [${changed_plugins[*]}] 安装失败。"
        fi
      fi
    fi
  elif (cd "${ROOT}" && bash "${SCRIPT_DIR}/sync-to-app.sh" "${changed_plugins[@]}"); then
    sync_ok=1
  elif [ "${kit_refresh_allowed}" -eq 1 ] && [ "${OMNIMUX_SHIP_NO_FULL_SYNC:-0}" != "1" ]; then
    say "⚠️ 增量物化失败（常见原因：shared kit 漂移）。先刷新 shared kit，再重试本次插件..."
    if (cd "${ROOT}" && bash "${SCRIPT_DIR}/sync-to-app.sh"); then
      sync_mode="kit-refresh+retry"
      if (cd "${ROOT}" && bash "${SCRIPT_DIR}/sync-to-app.sh" "${changed_plugins[@]}"); then
        sync_ok=1
      else
        say "⚠️ shared kit 已刷新，但本次插件仍安装失败。"
      fi
    else
      say "⚠️ 刷新 shared kit 的完整同步也失败。"
    fi
  else
    say "⚠️ 增量物化失败（OMNIMUX_SHIP_NO_FULL_SYNC=1，不做 shared kit 刷新与重试）。"
  fi
  if [ "${sync_ok}" -eq 1 ]; then
    MATERIALIZE_STATUS="ok"
    if [ "${sync_mode}" = "kit-refresh+retry" ]; then
      say "✅ 物化成功（本次增量先失败，刷新 shared kit 后重试成功）。"
      # shared kit 刷新属于宿主侧变更，需要受控重启。
      needs_restart=1
    elif [ "${sync_mode}" = "full" ]; then
      say "✅ 物化成功（完整同步已完成）。"
      # 工作区/共享包变更属于宿主侧改动，需要受控重启。
      needs_restart=1
    elif [ "${sync_mode}" = "full+named" ]; then
      say "✅ 物化成功（完整同步 + 具名插件已完成）。"
      needs_restart=1
    else
      say "✅ 增量物化成功！"
    fi
    # 自动探测 Dev App：宿主侧变更受控重启，纯 Client 变更刷新页面
    if [ -f "${SCRIPT_DIR}/reload-dev-app.mjs" ]; then
      if [ "${needs_restart}" -eq 1 ]; then
        node "${SCRIPT_DIR}/reload-dev-app.mjs" --restart 2>/dev/null || true
      else
        node "${SCRIPT_DIR}/reload-dev-app.mjs" 2>/dev/null || true
      fi
    fi
    # 物化后冒烟：验证 Dev 窗口可达 + 版本生效；失败/待重启如实报告，不阻断 ship。
    if [ -f "${SCRIPT_DIR}/dev-smoke.mjs" ]; then
      local plugins_csv=""
      if [ "${#changed_plugins[@]}" -gt 0 ]; then
        plugins_csv="$(IFS=,; echo "${changed_plugins[*]}")"
      fi
      if [ -n "${plugins_csv}" ]; then
        if ! node "${SCRIPT_DIR}/dev-smoke.mjs" --plugins "${plugins_csv}" ${needs_restart:+--expect-restart}; then
          say "⚠️ dev-smoke 未通过：请查看 ${ROOT}/.workbuddy/evidence/dev-smoke/dev-smoke-report.json"
        fi
      elif ! node "${SCRIPT_DIR}/dev-smoke.mjs" ${needs_restart:+--expect-restart}; then
        say "⚠️ dev-smoke 未通过：请查看 ${ROOT}/.workbuddy/evidence/dev-smoke/dev-smoke-report.json"
      fi
    fi
  else
    MATERIALIZE_STATUS="failed"
    if [ "${sync_mode}" = "full+named" ]; then
      say "⚠️ 自动物化未成功（完整同步成功，但具名插件安装失败）。"
    elif [ "${sync_mode}" = "full" ]; then
      say "⚠️ 自动物化未成功（完整同步失败）。"
    else
      say "⚠️ 自动物化未成功（增量与完整同步都失败）。"
    fi
    say "   补救：在主检出运行 plugins/scripts/sync-to-app.sh（无插件参数=完整同步，可覆盖 shared kit），完成后自行确认开发版版本。"
  fi
}

cleanup_worktree_status() {
  GIT_OPTIONAL_LOCKS=0 git --no-optional-locks -C "$1" status --porcelain --untracked-files=normal --ignore-submodules=none
}

git_dir_operation() {
  local git_dir="$1" sentinel
  [ -r "${git_dir}" ] && [ -x "${git_dir}" ] || return 1
  # Git may leave REBASE_HEAD behind after a finished rebase; active or paused rebases own rebase-merge or rebase-apply.
  for sentinel in MERGE_HEAD MERGE_AUTOSTASH CHERRY_PICK_HEAD REVERT_HEAD \
      SQUASH_MSG BISECT_START BISECT_LOG rebase-merge rebase-apply sequencer index.lock \
      NOTES_MERGE_WORKTREE NOTES_MERGE_PARTIAL NOTES_MERGE_REF NOTES_EDITMSG; do
    if [ -e "${git_dir}/${sentinel}" ] || [ -L "${git_dir}/${sentinel}" ]; then
      printf '%s\n' "${sentinel}"
      return 0
    fi
  done
}

worktree_git_operation() {
  local git_dir
  git_dir=$(git -C "$1" rev-parse --absolute-git-dir) || return 1
  git_dir_operation "${git_dir}"
}

check_cleanup_registration() {
  local wt="$1" phase="$2" entry registered=0
  while IFS= read -r -d '' entry; do
    case "${entry}" in
      "worktree ${wt}") registered=1 ;;
      "worktree ${wt}/"*)
        [ "${phase}" = "remove" ] || continue
        printf 'worktree.sh: %s contains a registered worktree: %s\n' "${wt}" "${entry#worktree }" >&2
        return 1
        ;;
    esac
  done
  [ "${registered}" -eq 1 ]
}

check_cleanup_index_entries() {
  local wt="$1" sparse="$2" entry path
  while IFS= read -r -d '' entry; do
    case "${entry}" in
      [a-z]' '*) : ;; # Git reports assume-unchanged entries with lowercase tags.
      'S '*)
        path="${wt}/${entry:2}"
        if [ "${sparse}" = true ] && [ ! -e "${path}" ] && [ ! -L "${path}" ]; then
          printf '%s\0' "${entry:2}"
          continue
        fi
        ;;
      *) continue ;;
    esac
    printf 'worktree.sh: index flag prevents checking %s\n' "${entry:2}" >&2
    return 1
  done
}

list_cleanup_sparse_matches() (
  local wt="$1" rules cone ignore_case git_env key scratch blob path entry
  if git -C "${wt}" sparse-checkout check-rules -z </dev/null >/dev/null 2>&1; then
    git -C "${wt}" sparse-checkout check-rules -z
    return $?
  fi

  # Older Git can apply the same rules to an isolated index of empty blobs.
  # Feed it only the missing paths. The task's index and files stay in place.
  rules=$(git -C "${wt}" rev-parse --path-format=absolute --git-path info/sparse-checkout) || return 1
  cone=$(git -C "${wt}" config --bool --default=false --get core.sparseCheckoutCone) || return 1
  ignore_case=$(git -C "${wt}" config --bool --default=false --get core.ignoreCase) || return 1
  git_env=$(git -C "${wt}" rev-parse --local-env-vars) || return 1
  for key in ${git_env}; do unset "${key}"; done
  export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_ATTR_NOSYSTEM=1

  scratch=$(mktemp -d "${TMPDIR:-/tmp}/omnimux-sparse-check.XXXXXXXX") || return 1
  trap 'rm -r -- "${scratch}"' EXIT
  git -C "${scratch}" init --quiet --template= || return 1
  mkdir -p "${scratch}/.git/info" && cp "${rules}" "${scratch}/.git/info/sparse-checkout" || return 1
  blob=$(git -C "${scratch}" hash-object -w --stdin </dev/null) || return 1
  while IFS= read -r -d '' path; do
    printf '100644 %s\t%s\0' "${blob}" "${path}"
  done | git -C "${scratch}" update-index -z --index-info || return 1

  git -C "${scratch}" -c core.sparseCheckout=true -c "core.sparseCheckoutCone=${cone}" \
    -c "core.ignoreCase=${ignore_case}" sparse-checkout reapply || return 1
  git -C "${scratch}" ls-files -v -z | while IFS= read -r -d '' entry; do
    case "${entry}" in 'H '*) printf '%s\0' "${entry:2}" ;; esac
  done
)

check_cleanup_sparse_omissions() {
  local wt="$1" path
  IFS= read -r -d '' path || return 0
  # Only omissions outside the checkout's active sparse rules are intentional.
  { printf '%s\0' "${path}"; cat; } | list_cleanup_sparse_matches "${wt}" |
    while IFS= read -r -d '' path; do
      printf 'worktree.sh: sparse rules include the missing index path %s\n' "${path}" >&2
      return 1
    done
}

require_clean_task_worktree() {
  local wt="$1" phase="${2:-verify}" status
  if [ "${wt}" = "${ROOT}" ] || [ "${wt}" = "${PRIMARY_ROOT}" ]; then
    echo "worktree.sh: cannot remove the current or primary checkout" >&2
    return 1
  fi
  if ! git -C "${PRIMARY_ROOT}" worktree list --porcelain -z | check_cleanup_registration "${wt}" "${phase}"; then
    echo "worktree.sh: cannot verify the task registration for ${wt}; worktree and branch retained" >&2
    return 1
  fi
  if ! status=$(cleanup_worktree_status "${wt}"); then
    echo "worktree.sh: cannot read worktree status; worktree and branch retained" >&2
    return 1
  fi
  if [ -n "${status}" ]; then
    echo "worktree.sh: worktree has uncommitted changes; save them before cleanup" >&2
    return 1
  fi
}

fetch_cleanup_target() {
  local ref="refs/remotes/${REMOTE}/${DEFAULT_BRANCH}"
  # Keep the task's existing tracking ref for Git's branch -d check after a squash.
  # Automatic maintenance may prune the registration of an unavailable worktree.
  git -C "${PRIMARY_ROOT}" fetch --no-prune --no-auto-maintenance -- "${REMOTE}" "refs/heads/${DEFAULT_BRANCH}:${ref}" >&2 \
    || die "cannot refresh ${REMOTE}/${DEFAULT_BRANCH}; worktree and branch retained"
  git -C "${PRIMARY_ROOT}" rev-parse --verify "${ref}^{commit}" \
    || die "cannot resolve ${REMOTE}/${DEFAULT_BRANCH}; worktree and branch retained"
}

sync_cleanup_primary() {
  local target="$1"
  if ! git -C "${ROOT}" -c maintenance.auto=false merge --ff-only "${target}"; then
    if [ -e "${GIT_COMMON_DIR}/index.lock" ] || [ -L "${GIT_COMMON_DIR}/index.lock" ]; then
      say "ℹ️ 主检出存在 .git/index.lock；若确认已无活跃 Git 进程，可运行: bash plugins/scripts/worktree.sh unlock-stale-lock"
    fi
    die "primary checkout could not align with the verified target; worktree and branch retained"
  fi
  [ "$(git -C "${ROOT}" rev-parse --verify HEAD)" = "${target}" ] \
    || die "primary checkout could not align with the verified target; worktree and branch retained"
}

cleanup_github_repository() {
  local urls url repository
  # Git fetch uses the first configured URL. Keep its repository identity even
  # when insteadOf rewrites the transport to an SSH endpoint or a mirror.
  urls=$(git -C "${PRIMARY_ROOT}" config --get-all "remote.${REMOTE}.url") \
    || die "cannot identify the GitHub repository for remote ${REMOTE}"
  url="${urls%%$'\n'*}"
  case "${url}" in
    https://*) repository="${url#https://}" ;;
    ssh://git@ssh.github.com:443/*) repository="github.com/${url#ssh://git@ssh.github.com:443/}" ;;
    ssh://git@*) repository="${url#ssh://git@}" ;;
    git@*:*) url="${url#git@}"; repository="${url%%:*}/${url#*:}" ;;
    *) die "remote ${REMOTE} needs a GitHub URL to verify merged PRs" ;;
  esac
  repository="${repository%/}"
  repository="${repository%.git}"
  [[ "${repository}" =~ ^[a-zA-Z0-9.-]+/[a-zA-Z0-9_.-]+/[a-zA-Z0-9_.-]+$ ]] \
    || die "cannot identify the GitHub repository for remote ${REMOTE}"
  printf '%s\n' "${repository}"
}

find_merged_cleanup_pr() {
  local repository="$1" branch="$2" head="$3" records number
  records=$(gh pr list --repo "${repository}" --state merged --base "${DEFAULT_BRANCH}" --head "${branch}" \
    --limit 100 --json headRefOid,number --jq '.[] | [.headRefOid, .number] | @tsv') || {
    echo "worktree.sh: cannot discover merged PR for ${branch}; worktree and branch retained" >&2
    return 1
  }
  number=$(awk -F '\t' -v head="${head}" '$1 == head {print $2}' <<< "${records}")
  if ! [[ "${number}" =~ ^[1-9][0-9]*$ ]]; then
    echo "worktree.sh: no unique merged PR matches ${branch} at ${head}; supply --pr for an explicit check" >&2
    return 2
  fi
  printf '%s\n' "${number}"
}

verified_pr_checkout() {
  local wt="$1" task="$2" number="$3" repository="$4"
  local info state branch head base merge checkout attached branch_tip
  command -v gh >/dev/null 2>&1 || die "gh is required to verify PR #${number}; worktree and branch retained"
  say "verifying GitHub PR #${number} merge state and task revision..." >&2
  info=$(gh pr view "${number}" --repo "${repository}" --json state,headRefName,headRefOid,baseRefName,mergeCommit \
    --jq '[.state, .headRefName, .headRefOid, .baseRefName, (.mergeCommit.oid // "")] | @tsv') \
    || die "cannot read PR #${number}; worktree and branch retained"
  IFS=$'\t' read -r state branch head base merge <<< "${info}"
  [ "${state}" = "MERGED" ] || die "PR #${number} is [${state}], not MERGED"
  [ "${base}" = "${DEFAULT_BRANCH}" ] || die "PR #${number} does not target ${DEFAULT_BRANCH}"
  [[ "${head}" =~ ^[0-9a-f]{40}$ && "${merge}" =~ ^[0-9a-f]{40}$ ]] \
    || die "PR #${number} has no valid head or merge commit; worktree and branch retained"
  [ -n "${branch}" ] && [ "${branch}" != "${DEFAULT_BRANCH}" ] \
    || die "PR #${number} has no task branch"

  branch_tip=$(git -C "${PRIMARY_ROOT}" rev-parse --verify "refs/heads/${branch}^{commit}") \
    || die "cannot resolve local PR branch ${branch}"
  checkout=$(git -C "${wt}" rev-parse --verify HEAD) || die "cannot read task checkout"
  attached=$(git -C "${wt}" symbolic-ref --quiet --short HEAD) || attached=""
  [ "${branch_tip}" = "${head}" ] || die "local branch ${branch} does not match the final head of PR #${number}"
  if [ -n "${attached}" ]; then
    [ "${attached}" = "${branch}" ] && [ "${checkout}" = "${head}" ] \
      || die "PR #${number} does not match this task branch and checkout"
  else
    local task_branch="^${task}(-issue-[0-9]+)?$"
    [[ "${branch##*/}" =~ ${task_branch} ]] && { [ "${checkout}" = "${head}" ] || [ "${checkout}" = "${merge}" ]; } \
      || die "PR #${number} does not match this detached task checkout"
  fi
  printf '%s\t%s\t%s\t%s\n' "${branch}" "${head}" "${merge}" "${checkout}"
}

verify_cleanup_landing() {
  local number="$1" head="$2" merge="$3" target="$4" github_repo="$5"
  local head_tree landed_tree parent replay base history next_on_target graft_file configured_grafts="${GIT_GRAFT_FILE:-}"
  graft_file=$(git -C "${PRIMARY_ROOT}" rev-parse --path-format=absolute --git-path info/grafts) \
    || die "cannot locate the Git graft file"
  case "${configured_grafts}" in
    "" | /*) : ;;
    *) configured_grafts="${PRIMARY_ROOT}/${configured_grafts}" ;;
  esac
  if [ -s "${graft_file}" ] || [ -s "${configured_grafts}" ]; then
    die "local Git grafts prevent verification of the landing history; worktree and branch retained"
  fi

  git -C "${PRIMARY_ROOT}" merge-base --is-ancestor "${merge}" "${target}" \
    || die "merge commit ${merge} of PR #${number} is not in ${REMOTE}/${DEFAULT_BRANCH}; worktree and branch retained"
  if [ "${merge}" != "${target}" ]; then
    next_on_target=$(git -C "${PRIMARY_ROOT}" rev-list --first-parent --reverse "${merge}..${target}" | sed -n '1p') \
      || die "cannot verify the target history of PR #${number}"
    [ -n "${next_on_target}" ] && [ "$(git -C "${PRIMARY_ROOT}" rev-parse --verify "${next_on_target}^1")" = "${merge}" ] \
      || die "merge commit ${merge} is outside the target first-parent history; worktree and branch retained"
  fi
  head_tree=$(git -C "${PRIMARY_ROOT}" rev-parse --verify "${head}^{tree}") || die "cannot read PR head tree"
  landed_tree=$(git -C "${PRIMARY_ROOT}" rev-parse --verify "${merge}^{tree}") || die "cannot read landed tree"
  if [ "${head_tree}" = "${landed_tree}" ]; then
    say "PR #${number}: task and landed tree IDs match"
    return 0
  fi

  parent=$(git -C "${PRIMARY_ROOT}" rev-parse --verify "${merge}^1") || die "cannot read first parent of ${merge}"
  replay=$(git -C "${PRIMARY_ROOT}" merge-tree --write-tree "${parent}" "${head}") \
    || die "cannot replay PR #${number} without conflicts on its landed first parent; worktree and branch retained"
  [ "${replay}" = "${landed_tree}" ] \
    || die "PR #${number} landed tree does not match its replay; worktree and branch retained"
  base=$(git -C "${PRIMARY_ROOT}" merge-base --all "${head}" "${parent}") \
    || die "cannot determine the common base of PR #${number}"
  [[ "${base}" =~ ^[0-9a-f]{40}$ ]] || die "PR #${number} has no unique common base"

  # The replay proves the task delta. Attribute every first-parent commit between
  # its base and the landed parent to a merged PR in the same target repository.
  history=$(git -C "${PRIMARY_ROOT}" rev-list --first-parent --reverse "${base}..${parent}") \
    || die "cannot read the first-parent history for PR #${number}"
  local previous="${base}" commit first matches response
  if [ -n "${history}" ]; then
    local host="${github_repo%%/*}" repository="${github_repo#*/}"
    while IFS= read -r commit; do
      first=$(git -C "${PRIMARY_ROOT}" rev-parse --verify "${commit}^1") \
        || die "cannot verify first parent of ${commit}"
      [ "${first}" = "${previous}" ] || die "common base is outside the target first-parent chain"
      response=$(gh api --hostname "${host}" --paginate "repos/${repository}/commits/${commit}/pulls" \
        --jq '.[] | select(.merged_at != null) | [.merge_commit_sha, .base.repo.full_name, .base.ref, .number] | @tsv') \
        || die "cannot verify merged parallel PR for ${commit}; worktree and branch retained"
      matches=$(awk -F '\t' -v commit="${commit}" -v repo="${repository}" -v base="${DEFAULT_BRANCH}" \
        '$1 == commit && tolower($2) == tolower(repo) && $3 == base {print $4}' <<< "${response}")
      [[ "${matches}" =~ ^[1-9][0-9]*$ ]] \
        || die "cannot attribute first-parent commit ${commit} to one merged PR targeting ${DEFAULT_BRANCH}; worktree and branch retained"
      say "parallel PR #${matches} accounts for ${commit}"
      previous="${commit}"
    done <<< "${history}"
  fi
  [ "${previous}" = "${parent}" ] || die "incomplete first-parent history for PR #${number}"
  say "PR #${number}: replay matches the landed tree and the target history is verified"
}

CLEANUP_SUBMODULE_FORCE=0
CLEANUP_VERIFIED_SUBMODULES=""

worktree_is_locked() {
  local wt="$1" tmp_list entry in_record=0 found=0 locked=1
  tmp_list="$(mktemp "${TMPDIR:-/tmp}/omnimux-wt-list.XXXXXXXX")" || return 2
  if ! git -C "${PRIMARY_ROOT}" worktree list --porcelain -z > "${tmp_list}" 2>/dev/null; then
    rm -f -- "${tmp_list}"
    return 2
  fi
  while IFS= read -r -d '' entry; do
    if [ -z "${entry}" ]; then
      in_record=0
    elif [ "${entry}" = "worktree ${wt}" ]; then
      in_record=1
      found=1
    elif [ "${in_record}" -eq 1 ]; then
      case "${entry}" in
        locked|"locked "*) locked=0 ;;
      esac
    fi
  done < "${tmp_list}"
  rm -f -- "${tmp_list}"
  [ "${found}" -eq 1 ] || return 2
  return "${locked}"
}

canonicalize_existing_or_parent() {
  local p="$1" tail="" dir resolved
  if [ -d "${p}" ]; then
    (cd -P "${p}" 2>/dev/null && pwd -P) && return 0
    return 1
  fi
  dir="${p}"
  while [ "${dir}" != "/" ] && [ "${dir}" != "." ]; do
    if [ -d "${dir}" ]; then
      resolved="$(cd -P "${dir}" 2>/dev/null && pwd -P)" || return 1
      if [ -n "${tail}" ]; then
        printf '%s/%s\n' "${resolved%/}" "${tail}"
      else
        printf '%s\n' "${resolved}"
      fi
      return 0
    fi
    if [ -n "${tail}" ]; then
      tail="$(basename "${dir}")/${tail}"
    else
      tail="$(basename "${dir}")"
    fi
    dir="$(dirname "${dir}")"
  done
  printf '%s\n' "${p}"
}

declared_submodule_records() {
  local wt="$1" cfg_status=0 tmp_cfg entry key subpath name tree_line meta oid tree_path
  if ! git -C "${wt}" cat-file -e HEAD:.gitmodules 2>/dev/null; then
    return 0
  fi
  tmp_cfg="$(mktemp "${TMPDIR:-/tmp}/omnimux-gitmodules.XXXXXXXX")" || return 1
  git -C "${wt}" config --blob HEAD:.gitmodules --null --get-regexp '^submodule\..*\.path$' > "${tmp_cfg}" 2>/dev/null || cfg_status=$?
  if [ "${cfg_status}" -eq 1 ]; then
    rm -f -- "${tmp_cfg}"
    return 0
  elif [ "${cfg_status}" -ne 0 ]; then
    rm -f -- "${tmp_cfg}"
    echo "worktree.sh: cannot read HEAD:.gitmodules in ${wt}; worktree and branch retained" >&2
    return 1
  fi
  while IFS= read -r -d '' entry; do
    [ -n "${entry}" ] || continue
    key="${entry%%$'\n'*}"
    subpath="${entry#*$'\n'}"
    [ "${key}" != "${entry}" ] || continue
    name="${key#submodule.}"
    name="${name%.path}"
    if [ -z "${name}" ] || [ -z "${subpath}" ]; then
      rm -f -- "${tmp_cfg}"
      echo "worktree.sh: invalid submodule declaration in ${wt}/.gitmodules; worktree and branch retained" >&2
      return 1
    fi
    case "${name}" in
      *[$'\t'$'\n']*)
        rm -f -- "${tmp_cfg}"
        echo "worktree.sh: unsafe declared submodule name in ${wt}; worktree and branch retained" >&2
        return 1
        ;;
    esac
    case "${subpath}" in
      /*|*/|..|../*|*/..|*/../*|*[$'\t'$'\n']*)
        rm -f -- "${tmp_cfg}"
        echo "worktree.sh: unsafe declared submodule path '${subpath}' in ${wt}; worktree and branch retained" >&2
        return 1
        ;;
    esac
    tree_line=""
    IFS= read -r -d '' tree_line < <(git -C "${wt}" ls-tree --full-tree -z HEAD -- "${subpath}" 2>/dev/null) || true
    case "${tree_line}" in
      "160000 commit "*)
        meta="${tree_line%%$'\t'*}"
        tree_path="${tree_line#*$'\t'}"
        oid="${meta#160000 commit }"
        if [ "${tree_path}" = "${subpath}" ] && [[ "${oid}" =~ ^[0-9a-f]{40}$ ]]; then
          printf '%s\t%s\t%s\n' "${name}" "${subpath}" "${oid}"
        fi
        ;;
    esac
  done < "${tmp_cfg}"
  rm -f -- "${tmp_cfg}"
}

check_submodule_alternates_dependents() {
  local wt="$1" git_dir="$2" common_dir canon_git_dir canon_wt sib canon_sib alt_file obj_dir alt_line resolved_alt canon_alt
  common_dir="$(git -C "${PRIMARY_ROOT}" rev-parse --git-common-dir 2>/dev/null || echo "${PRIMARY_ROOT}/.git")"
  case "${common_dir}" in
    /*) ;;
    *) common_dir="${PRIMARY_ROOT}/${common_dir}" ;;
  esac
  canon_git_dir="$(canonicalize_existing_or_parent "${git_dir}")" || {
    echo "worktree.sh: cannot resolve canonical Git directory for ${wt}; worktree and branch retained" >&2
    return 1
  }
  canon_wt="$(canonicalize_existing_or_parent "${wt}")" || {
    echo "worktree.sh: cannot resolve canonical path for ${wt}; worktree and branch retained" >&2
    return 1
  }

  check_alternates_in_dir() {
    local scan_dir="$1" tmp_alt
    [ -d "${scan_dir}" ] || return 0
    tmp_alt="$(mktemp "${TMPDIR:-/tmp}/omnimux-alternates.XXXXXXXX")" || return 1
    if ! find "${scan_dir}" -name alternates \( -type f -o -type l \) -print0 > "${tmp_alt}" 2>/dev/null; then
      rm -f -- "${tmp_alt}"
      printf 'worktree.sh: cannot scan alternates in %s; worktree and branch retained\n' "${scan_dir}" >&2
      return 1
    fi
    while IFS= read -r -d '' alt_file; do
      [ -r "${alt_file}" ] || {
        rm -f -- "${tmp_alt}"
        printf 'worktree.sh: cannot inspect alternates at %s; worktree and branch retained\n' "${alt_file}" >&2
        return 1
      }
      # Per gitrepository-layout(5), objects/info/alternates paths resolve relative to objects/.
      obj_dir="$(dirname "$(dirname "${alt_file}")")"
      while IFS= read -r alt_line || [ -n "${alt_line}" ]; do
        alt_line="${alt_line%$'\r'}"
        case "${alt_line}" in
          ""|\#*) continue ;;
        esac
        case "${alt_line}" in
          /*) resolved_alt="${alt_line}" ;;
          *) resolved_alt="${obj_dir}/${alt_line}" ;;
        esac
        canon_alt="$(canonicalize_existing_or_parent "${resolved_alt}")" || {
          rm -f -- "${tmp_alt}"
          printf 'worktree.sh: cannot resolve alternate target %s from %s; worktree and branch retained\n' "${resolved_alt}" "${alt_file}" >&2
          return 1
        }
        case "${canon_alt}" in
          "${canon_git_dir}"|"${canon_git_dir}"/*|"${canon_wt}"|"${canon_wt}"/*)
            rm -f -- "${tmp_alt}"
            printf 'worktree.sh: %s alternates depends on %s; worktree and branch retained\n' "${alt_file}" "${wt}" >&2
            return 1
            ;;
        esac
      done < "${alt_file}"
    done < "${tmp_alt}"
    rm -f -- "${tmp_alt}"
  }

  check_alternates_in_dir "${common_dir}/modules" || return 1
  if [ -d "${common_dir}/worktrees" ]; then
    for sib in "${common_dir}/worktrees"/*; do
      [ -e "${sib}" ] || [ -L "${sib}" ] || continue
      [ -d "${sib}" ] || continue
      canon_sib="$(canonicalize_existing_or_parent "${sib}")" || {
        printf 'worktree.sh: cannot resolve sibling worktree gitdir %s; worktree and branch retained\n' "${sib}" >&2
        return 1
      }
      [ "${canon_sib}" != "${canon_git_dir}" ] || continue
      check_alternates_in_dir "${sib}" || return 1
    done
  fi
}

verify_clean_declared_submodule() {
  local wt="$1" subpath="$2" expected_oid="$3" expected_name="$4" git_dir="$5"
  local sub_wt="${wt}/${subpath}" sub_op sub_status sub_sparse sub_head sm_status
  local sub_git_dir canon_sub_git_dir canon_expected_mod_dir
  if [ -L "${sub_wt}" ] || [ ! -d "${sub_wt}" ]; then
    echo "worktree.sh: declared submodule ${subpath} in ${wt} is not a directory; worktree and branch retained" >&2
    return 1
  fi
  if [ -L "${sub_wt}/.git" ] || [ ! -f "${sub_wt}/.git" ]; then
    echo "worktree.sh: declared submodule ${subpath}/.git in ${wt} must be a regular gitfile; worktree and branch retained" >&2
    return 1
  fi
  if ! sub_git_dir="$(git -C "${sub_wt}" rev-parse --absolute-git-dir 2>/dev/null)" ||
     ! canon_sub_git_dir="$(canonicalize_existing_or_parent "${sub_git_dir}")" ||
     ! canon_expected_mod_dir="$(canonicalize_existing_or_parent "${git_dir}/modules/${expected_name}")" ||
     [ "${canon_sub_git_dir}" != "${canon_expected_mod_dir}" ]; then
    echo "worktree.sh: declared submodule ${subpath} gitdir in ${wt} does not point to this worktree's module metadata; worktree and branch retained" >&2
    return 1
  fi
  if ! sub_op="$(worktree_git_operation "${sub_wt}")"; then
    echo "worktree.sh: cannot inspect Git operation state for submodule ${subpath} in ${wt}; worktree and branch retained" >&2
    return 1
  fi
  if [ -n "${sub_op}" ]; then
    echo "worktree.sh: submodule ${subpath} in ${wt} has an in-progress git operation (${sub_op}); worktree and branch retained" >&2
    return 1
  fi
  if ! sub_status="$(cleanup_worktree_status "${sub_wt}")"; then
    echo "worktree.sh: cannot read status of submodule ${subpath} in ${wt}; worktree and branch retained" >&2
    return 1
  fi
  if [ -n "${sub_status}" ]; then
    echo "worktree.sh: submodule ${subpath} in ${wt} has uncommitted changes; worktree and branch retained" >&2
    return 1
  fi
  if ! sub_sparse="$(git -C "${sub_wt}" config --bool --default=false --get core.sparseCheckout)" ||
     ! git -C "${sub_wt}" ls-files -v -z | check_cleanup_index_entries "${sub_wt}" "${sub_sparse}" |
          check_cleanup_sparse_omissions "${sub_wt}"; then
    echo "worktree.sh: cannot verify the Git index for submodule ${subpath} in ${wt}; worktree and branch retained" >&2
    return 1
  fi
  if ! sub_head="$(git -C "${sub_wt}" rev-parse --verify HEAD 2>/dev/null)" || [ "${sub_head}" != "${expected_oid}" ]; then
    echo "worktree.sh: submodule ${subpath} HEAD in ${wt} does not match committed gitlink; worktree and branch retained" >&2
    return 1
  fi
  if ! sm_status="$(git -C "${wt}" submodule status -- "${subpath}" 2>/dev/null)"; then
    echo "worktree.sh: cannot read submodule status for ${subpath} in ${wt}; worktree and branch retained" >&2
    return 1
  fi
  case "${sm_status}" in
    " ${expected_oid} ${subpath}"|" ${expected_oid} ${subpath} ("*) : ;;
    *)
      echo "worktree.sh: submodule ${subpath} status in ${wt} is not clean (${sm_status}); worktree and branch retained" >&2
      return 1
      ;;
  esac
}

verify_declared_modules_tree() {
  local dir="$1" modules_root="$2" declared="$3" entry rel is_exact is_prefix d_name d_path d_oid tmp_mod_git mod_op
  [ -r "${dir}" ] && [ -x "${dir}" ] || {
    echo "worktree.sh: cannot inspect submodule metadata directory ${dir}; worktree and branch retained" >&2
    return 1
  }
  for entry in "${dir}"/* "${dir}"/.[!.]* "${dir}"/..?*; do
    [ -e "${entry}" ] || [ -L "${entry}" ] || continue
    rel="${entry#${modules_root}/}"
    is_exact=0
    is_prefix=0
    while IFS=$'\t' read -r d_name d_path d_oid; do
      [ -n "${d_name}" ] || continue
      if [ "${d_name}" = "${rel}" ]; then
        is_exact=1
        break
      fi
      case "${d_name}" in
        "${rel}/"*) is_prefix=1 ;;
      esac
    done <<< "${declared}"

    if [ "${is_exact}" -eq 1 ]; then
      if [ -L "${entry}" ] || [ ! -d "${entry}" ] ||
         [ -L "${entry}/HEAD" ] || [ ! -f "${entry}/HEAD" ] ||
         [ -L "${entry}/objects" ] || [ ! -d "${entry}/objects" ] ||
         [ -L "${entry}/refs" ] || [ ! -d "${entry}/refs" ]; then
        echo "worktree.sh: ${entry} is not a valid submodule gitdir; worktree and branch retained" >&2
        return 1
      fi
      if [ -e "${entry}/modules" ] || [ -L "${entry}/modules" ]; then
        echo "worktree.sh: ${entry} contains nested submodule metadata; worktree and branch retained" >&2
        return 1
      fi
      tmp_mod_git="$(mktemp "${TMPDIR:-/tmp}/omnimux-mod-git.XXXXXXXX")" || return 1
      if ! find "${entry}" -name .git -print0 > "${tmp_mod_git}" 2>/dev/null; then
        rm -f -- "${tmp_mod_git}"
        echo "worktree.sh: cannot scan submodule metadata ${entry}; worktree and branch retained" >&2
        return 1
      fi
      if [ -s "${tmp_mod_git}" ]; then
        rm -f -- "${tmp_mod_git}"
        echo "worktree.sh: unexpected nested Git metadata in ${entry}; worktree and branch retained" >&2
        return 1
      fi
      rm -f -- "${tmp_mod_git}"
      if ! mod_op="$(git_dir_operation "${entry}")"; then
        echo "worktree.sh: cannot inspect submodule metadata state for ${rel}; worktree and branch retained" >&2
        return 1
      fi
      if [ -n "${mod_op}" ]; then
        echo "worktree.sh: submodule ${rel} has an in-progress git operation (${mod_op}); worktree and branch retained" >&2
        return 1
      fi
    elif [ "${is_prefix}" -eq 1 ]; then
      if [ -L "${entry}" ] || [ ! -d "${entry}" ]; then
        echo "worktree.sh: unexpected file or symlink in submodule metadata path ${entry}; worktree and branch retained" >&2
        return 1
      fi
      verify_declared_modules_tree "${entry}" "${modules_root}" "${declared}" || return 1
    else
      echo "worktree.sh: undeclared submodule metadata entry ${entry}; worktree and branch retained" >&2
      return 1
    fi
  done
}

inspect_nested_git_and_submodules() {
  local wt="$1" git_dir declared entry rel matched_oid matched_name d_name d_path d_oid has_verified_sub=0
  local tmp_nested
  CLEANUP_SUBMODULE_FORCE=0
  CLEANUP_VERIFIED_SUBMODULES=""

  git_dir=$(git -C "${wt}" rev-parse --absolute-git-dir) || {
    echo "worktree.sh: cannot inspect Git directory for ${wt}; worktree and branch retained" >&2
    return 1
  }
  declared="$(declared_submodule_records "${wt}")" || return 1

  tmp_nested="$(mktemp "${TMPDIR:-/tmp}/omnimux-nested-git.XXXXXXXX")" || return 1
  if ! find "${wt}" -mindepth 2 -name .git -print0 > "${tmp_nested}" 2>/dev/null; then
    rm -f -- "${tmp_nested}"
    echo "worktree.sh: cannot check ${wt} for nested Git checkouts; worktree and branch retained" >&2
    return 1
  fi
  while IFS= read -r -d '' entry; do
    [ -n "${entry}" ] || continue
    rel="${entry#${wt}/}"
    rel="${rel%/.git}"
    matched_oid=""
    matched_name=""
    if [ -n "${declared}" ]; then
      while IFS=$'\t' read -r d_name d_path d_oid; do
        if [ "${d_path}" = "${rel}" ]; then
          matched_name="${d_name}"
          matched_oid="${d_oid}"
          break
        fi
      done <<< "${declared}"
    fi
    if [ -z "${matched_oid}" ]; then
      rm -f -- "${tmp_nested}"
      printf 'worktree.sh: %s contains a nested Git checkout at %s; worktree and branch retained\n' "${wt}" "${entry%/.git}" >&2
      return 1
    fi
    if ! verify_clean_declared_submodule "${wt}" "${rel}" "${matched_oid}" "${matched_name}" "${git_dir}"; then
      rm -f -- "${tmp_nested}"
      return 1
    fi
    if [ -n "${CLEANUP_VERIFIED_SUBMODULES}" ]; then
      CLEANUP_VERIFIED_SUBMODULES="${CLEANUP_VERIFIED_SUBMODULES}"$'\n'"${rel}"$'\t'"${matched_oid}"$'\t'"${matched_name}"$'\t'"${git_dir}"
    else
      CLEANUP_VERIFIED_SUBMODULES="${rel}"$'\t'"${matched_oid}"$'\t'"${matched_name}"$'\t'"${git_dir}"
    fi
    has_verified_sub=1
  done < "${tmp_nested}"
  rm -f -- "${tmp_nested}"

  if [ -L "${git_dir}/modules" ]; then
    echo "worktree.sh: ${wt} has symlinked submodule metadata at ${git_dir}/modules; worktree and branch retained" >&2
    return 1
  fi
  if [ -d "${git_dir}/modules" ]; then
    if [ -z "${declared}" ]; then
      echo "worktree.sh: ${wt} has undeclared submodule metadata in ${git_dir}/modules; worktree and branch retained" >&2
      return 1
    fi
    verify_declared_modules_tree "${git_dir}/modules" "${git_dir}/modules" "${declared}" || return 1
    has_verified_sub=1
  fi

  if [ "${has_verified_sub}" -eq 1 ]; then
    check_submodule_alternates_dependents "${wt}" "${git_dir}" || return 1
    CLEANUP_SUBMODULE_FORCE=1
  fi
}

remove_verified_task_worktree() {
  local wt="$1" branch="$2" head="$3" checkout="$4" mode="${5:-task}" observed attached registered sparse operation
  local use_force=0 lock_status=0 sm_entry sm_path sm_oid sm_name sm_git_dir
  if [ "${mode}" = "ephemeral-build" ]; then
    if [ -n "${branch}" ] || [ -n "${head}" ] || [ -z "${checkout}" ]; then
      echo "worktree.sh: invalid ephemeral build cleanup arguments for ${wt}; worktree retained" >&2
      return 1
    fi
  elif [ "${mode}" != "task" ]; then
    echo "worktree.sh: unknown cleanup mode ${mode}; worktree retained" >&2
    return 1
  fi
  require_clean_task_worktree "${wt}" remove || return 1
  if ! sparse=$(git -C "${wt}" config --bool --default=false --get core.sparseCheckout) ||
     ! git -C "${wt}" ls-files -v -z | check_cleanup_index_entries "${wt}" "${sparse}" |
          check_cleanup_sparse_omissions "${wt}"; then
    echo "worktree.sh: cannot verify the Git index for ${wt}; worktree and branch retained" >&2
    return 1
  fi
  # Git can remove ignored directories recursively, including another repo's checkout.
  inspect_nested_git_and_submodules "${wt}" || return 1
  observed=$(git -C "${wt}" rev-parse --verify HEAD) || return 1
  attached=$(git -C "${wt}" symbolic-ref --quiet --short HEAD) || attached=""
  if [ "${mode}" = "ephemeral-build" ]; then
    if [ "${observed}" != "${checkout}" ] || [ -n "${attached}" ]; then
      echo "worktree.sh: ephemeral build checkout moved or attached a branch after verification; worktree retained" >&2
      return 1
    fi
  else
    if [ "${observed}" != "${checkout}" ] || { [ -n "${attached}" ] && [ "${attached}" != "${branch}" ]; } ||
       [ "$(git -C "${PRIMARY_ROOT}" show-ref --verify --hash "refs/heads/${branch}")" != "${head}" ]; then
      echo "worktree.sh: task revisions changed after verification; worktree and branch retained" >&2
      return 1
    fi
    if [ -z "${attached}" ]; then
      if ! registered=$(git -C "${PRIMARY_ROOT}" worktree list --porcelain) ||
         grep -Fxq "branch refs/heads/${branch}" <<< "${registered}"; then
        echo "worktree.sh: cannot confirm the detached task owns ${branch}; worktree and branch retained" >&2
        return 1
      fi
    fi
  fi

  if [ "${CLEANUP_SUBMODULE_FORCE:-0}" -eq 1 ]; then
    worktree_is_locked "${wt}" || lock_status=$?
    if [ "${lock_status}" -eq 1 ]; then
      require_clean_task_worktree "${wt}" remove || return 1
      if [ -n "${CLEANUP_VERIFIED_SUBMODULES:-}" ]; then
        while IFS= read -r sm_entry; do
          [ -n "${sm_entry}" ] || continue
          IFS=$'\t' read -r sm_path sm_oid sm_name sm_git_dir <<< "${sm_entry}"
          verify_clean_declared_submodule "${wt}" "${sm_path}" "${sm_oid}" "${sm_name}" "${sm_git_dir}" || return 1
        done <<< "${CLEANUP_VERIFIED_SUBMODULES}"
      fi
      use_force=1
    fi
  fi

  # The scan can take time. Inspect private Git state immediately before removing it.
  if ! operation=$(worktree_git_operation "${wt}"); then
    echo "worktree.sh: cannot inspect Git operation state for ${wt}; worktree and branch retained" >&2
    return 1
  fi
  if [ -n "${operation}" ]; then
    echo "worktree.sh: ${wt} has an in-progress git operation (${operation}); worktree and branch retained" >&2
    return 1
  fi
  if [ "${use_force}" -eq 1 ]; then
    say "git worktree remove --force ${wt} (verified clean declared submodule)"
    if ! git -C "${PRIMARY_ROOT}" worktree remove --force -- "${wt}"; then
      echo "worktree.sh: Git could not remove ${wt}${branch:+; retained branch ${branch}}" >&2
      return 1
    fi
  else
    say "git worktree remove ${wt}"
    if ! git -C "${PRIMARY_ROOT}" worktree remove -- "${wt}"; then
      echo "worktree.sh: Git could not remove ${wt}${branch:+; retained branch ${branch}}" >&2
      return 1
    fi
  fi
  if [ -e "${wt}" ] || ! registered=$(git -C "${PRIMARY_ROOT}" worktree list --porcelain) ||
     grep -Fxq "worktree ${wt}" <<< "${registered}"; then
    echo "worktree.sh: cannot confirm worktree removal${branch:+; retained branch ${branch}}" >&2
    return 1
  fi
  sag_forget_worktree "${wt}"
  if [ "${mode}" = "ephemeral-build" ]; then
    return 0
  fi
  if [ "$(git -C "${PRIMARY_ROOT}" show-ref --verify --hash "refs/heads/${branch}")" != "${head}" ] ||
     ! git -C "${PRIMARY_ROOT}" branch -d -- "${branch}"; then
    echo "worktree.sh: removed worktree; retained branch ${branch}" >&2
    return 1
  fi
}

cmd_ship() {
  local -x GIT_NO_REPLACE_OBJECTS=1
  local task="$1"
  shift || true
  local pr_number="" keep_worktree=0
  while [ $# -gt 0 ]; do
    case "$1" in
      --pr) [ $# -ge 2 ] || die "missing argument for --pr"; shift; pr_number="$1" ;;
      --keep-worktree) keep_worktree=1 ;;
      *) die "unknown flag: $1" ;;
    esac
    shift
  done
  [[ "${pr_number}" =~ ^[1-9][0-9]*$ ]] || die "ship requires --pr <merged-pr-number>; merge through GitHub Merge Queue first"
  validate_task "${task}"

  local wt
  wt="$(resolve_worktree_dir "${task}")" || exit 1
  require_clean_task_worktree "${wt}" || exit 1

  # Primary checkout check
  local primary_branch
  primary_branch="$(git -C "${ROOT}" symbolic-ref --short HEAD 2>/dev/null || true)"
  if [ "${primary_branch}" != "${DEFAULT_BRANCH}" ]; then
    die "primary checkout is not on default branch (${DEFAULT_BRANCH}); got: ${primary_branch}"
  fi
  # 与物化门禁同一口径：子模块指针漂移、demo/证据草稿不阻塞；真正会进产物的
  # 已跟踪改动与未跟踪文件在这里提前拦住，避免走到 sync-to-app.sh 才失败。
  local primary_state=0
  omnimux_primary_is_clean "${ROOT}" || primary_state=$?
  if [ "${primary_state}" -eq 2 ]; then
    die "cannot read primary checkout status; refusing to ship"
  fi
  if [ "${primary_state}" -ne 0 ]; then
    { omnimux_primary_tracked_changes "${ROOT}"; omnimux_primary_blocking_untracked "${ROOT}"; } | sed 's/^/    /' >&2 || true
    die "primary checkout is not clean for materialization (paths above); run: bash plugins/scripts/worktree.sh rescue-primary to move them into an isolated worktree before shipping"
  fi

  local record branch pr_head pr_merge checkout github_repo target
  github_repo=$(cleanup_github_repository) || exit 1
  record=$(verified_pr_checkout "${wt}" "${task}" "${pr_number}" "${github_repo}") || exit 1
  IFS=$'\t' read -r branch pr_head pr_merge checkout <<< "${record}"
  target=$(fetch_cleanup_target) || exit 1
  verify_cleanup_landing "${pr_number}" "${pr_head}" "${pr_merge}" "${target}" "${github_repo}"
  sync_cleanup_primary "${target}"

  # 物化范围必须跟随本 PR 的合并提交，且只取相对第一父提交的差异：同一次 Merge
  # Queue 批次可能合入多个 PR，后 ship 较早的 PR 时 HEAD~1..HEAD 只剩最后一个 PR，
  # 会漏掉本次的插件改动/删除；而 merge-base(^1,^2) 会把分叉后 main 上其他 PR 的
  # 改动也纳入。squash 提交与 merge 提交的 ^1..merge 都恰好是本 PR 的增量。
  auto_materialize_and_reload "${pr_merge}^1" "${pr_merge}" 1

  if [ "${MATERIALIZE_STATUS}" = "failed" ]; then
    say "⚠️ 交付未闭环：PR 已合入、主干已同步，工作树和分支保留在 ${wt}，$(materialize_dev_state)。[materialize=failed]"
    say "⚠️ 开发版仍是旧版本：请按上面的补救命令同步后自行确认版本；退出码 3 = 已合入但未物化（1 = 硬失败）。"
    exit 3
  fi
  if [ "${keep_worktree}" -eq 1 ]; then
    say "PR MERGED; Dev materialization status: ${MATERIALIZE_STATUS} ($(materialize_dev_state)). Worktree retained (--keep-worktree): ${wt}"
  else
    remove_verified_task_worktree "${wt}" "${branch}" "${pr_head}" "${checkout}" || exit 1
    say "✅ 交付全链路闭环完成：PR 已合入、主干已同步、$(materialize_dev_state)、临时工作树 [${task}] 与分支已清理。[materialize=${MATERIALIZE_STATUS}]"
  fi
}

cmd_remove() {
  local -x GIT_NO_REPLACE_OBJECTS=1
  local task="$1"
  shift || true
  local pr_number="" sync_dev=0 ephemeral=0

  while [ $# -gt 0 ]; do
    case "$1" in
      --discard | --abandon | --force) die "${1} is not supported; cleanup uses Git's normal deletion checks" ;;
      --ephemeral)
        ephemeral=1
        ;;
      --pr)
        shift
        [[ "${1:-}" =~ ^[1-9][0-9]*$ ]] || die "--pr requires a merged PR number"
        pr_number="$1"
        sync_dev=1
        ;;
      *) die "unknown flag: $1" ;;
    esac
    shift
  done

  if [ "${ephemeral}" -eq 1 ]; then
    [ -z "${pr_number}" ] || die "--ephemeral cannot be combined with --pr"
    validate_task "${task}"
    is_ephemeral_build_task "${task}" || die "--ephemeral only allows release-build-*, dev-build-*, or smoke-build-* worktrees: ${task}"
    local wt="${PRIMARY_WT_DIR}/${task}" canon_wt canon_primary canon_root checkout target
    [ -d "${wt}" ] && [ ! -L "${wt}" ] || die "ephemeral build worktree not found in .worktrees/: ${task}"
    canon_wt="$(canonicalize_existing_or_parent "${wt}" || echo "${wt}")"
    canon_primary="$(canonicalize_existing_or_parent "${PRIMARY_ROOT}" || echo "${PRIMARY_ROOT}")"
    canon_root="$(canonicalize_existing_or_parent "${ROOT}" || echo "${ROOT}")"
    if [ "${canon_wt}" = "${canon_primary}" ] || [ "${canon_wt}" = "${canon_root}" ]; then
      die "cannot remove the current or primary checkout"
    fi
    if git -C "${wt}" symbolic-ref --quiet HEAD >/dev/null 2>&1; then
      die "ephemeral worktree ${task} is attached to a branch; use normal PR removal instead"
    fi
    checkout=$(git -C "${wt}" rev-parse --verify HEAD) || die "cannot read detached checkout for ${task}"
    target=$(fetch_cleanup_target) || exit 1
    git -C "${PRIMARY_ROOT}" merge-base --is-ancestor "${checkout}" "${target}" \
      || die "detached commit ${checkout} is not merged into ${REMOTE}/${DEFAULT_BRANCH}; worktree retained"
    remove_verified_task_worktree "${wt}" "" "" "${checkout}" ephemeral-build || exit 1
    say "done: ephemeral build worktree ${task} removed"
    return 0
  fi

  local wt branch pr_head pr_merge checkout github_repo target record
  validate_task "${task}"
  wt="$(resolve_worktree_dir "${task}")" || exit 1
  require_clean_task_worktree "${wt}" || exit 1
  github_repo=$(cleanup_github_repository) || exit 1
  target=$(fetch_cleanup_target) || exit 1
  if [ -z "${pr_number}" ]; then
    branch=$(git -C "${wt}" symbolic-ref --quiet --short HEAD) \
      || die "a detached worktree requires --pr <merged-pr-number>"
    [ "${branch}" != "${DEFAULT_BRANCH}" ] || die "cannot remove the default branch"
    pr_head=$(git -C "${wt}" rev-parse --verify HEAD) || die "cannot read task checkout"
    pr_number=$(find_merged_cleanup_pr "${github_repo}" "${branch}" "${pr_head}") || exit 1
  fi
  record=$(verified_pr_checkout "${wt}" "${task}" "${pr_number}" "${github_repo}") || exit 1
  IFS=$'\t' read -r branch pr_head pr_merge checkout <<< "${record}"
  verify_cleanup_landing "${pr_number}" "${pr_head}" "${pr_merge}" "${target}" "${github_repo}"

  # 同步先于删除，让 Git 用已快进的主分支判断 branch -d。主检出与
  # 物化门禁使用同一洁净度口径，不覆盖主检出已有改动。
  local primary_state=2
  if [ "${sync_dev}" -eq 1 ]; then
    primary_state=0
    omnimux_primary_is_clean "${ROOT}" || primary_state=$?
    if [ "${primary_state}" -eq 2 ]; then
      say "ℹ️ 无法读取主检出状态，跳过自动物化；请手动运行: plugins/scripts/sync-to-app.sh"
    elif [ "${primary_state}" -ne 0 ]; then
      say "ℹ️ 主检出存在未提交改动或未跟踪产物，跳过自动物化；可运行 worktree.sh rescue-primary 迁出并疏通后，再运行: plugins/scripts/sync-to-app.sh"
      { omnimux_primary_tracked_changes "${ROOT}"; omnimux_primary_blocking_untracked "${ROOT}"; } | sed 's/^/    /' >&2 || true
    fi
  fi
  if [ "${primary_state}" -eq 0 ]; then
    local cur_branch
    cur_branch="$(git -C "${ROOT}" symbolic-ref --short HEAD 2>/dev/null || true)"
    if [ "${cur_branch}" = "${DEFAULT_BRANCH}" ]; then
      local local_head
      local_head=$(git -C "${ROOT}" rev-parse --verify HEAD) || die "cannot read primary HEAD"
      if [ "${local_head}" != "${target}" ]; then
        say "🔄 自动同步：主工作区落后于远端主干，正在快进并物化..."
        sync_cleanup_primary "${target}"
        auto_materialize_and_reload "${local_head}" "${target}"
      else
        auto_materialize_and_reload "${pr_merge}^1" "${pr_merge}"
      fi
      if [ "${MATERIALIZE_STATUS}" = "failed" ]; then
        say "⚠️ 开发版物化失败，保留工作树和分支。[materialize=failed]"
        exit 3
      fi
    fi
  fi
  remove_verified_task_worktree "${wt}" "${branch}" "${pr_head}" "${checkout}" || exit 1
  say "done: ${task} removed"
}

cmd_prune() {
  say "git worktree prune"
  git worktree prune
  sag_collect_orphans
  echo
  echo "local branches reachable from ${DEFAULT_BRANCH} (verify their merged PRs before deletion):"
  if git rev-parse --verify --quiet "${DEFAULT_BRANCH}" >/dev/null 2>&1; then
    git for-each-ref --merged="${DEFAULT_BRANCH}" --format='%(refname:short)' \
      refs/heads/feat refs/heads/fix refs/heads/chore refs/heads/agent refs/heads/codex 2>/dev/null \
      | sed 's/^/  - /' || echo "  (none)"
  fi
  echo
  cmd_list
}

cmd_clean() {
  local -x GIT_NO_REPLACE_OBJECTS=1
  [ $# -eq 0 ] || die "clean takes no flags; use remove <task> --pr <num> to verify a squash merge"

  say "fetch ${REMOTE} (sweep against default branch: ${DEFAULT_BRANCH})"
  local github_repo target listed failures=0
  github_repo=$(cleanup_github_repository) || exit 1
  target=$(fetch_cleanup_target) || exit 1
  listed=$(git -C "${PRIMARY_ROOT}" worktree list --porcelain) || die "cannot list registered worktrees"

  local wt="" branch=""
  while IFS= read -r line; do
    case "${line}" in
      worktree*)
        if [ -n "${wt}" ]; then clean_one "${wt}" "${branch}" "${target}" "${github_repo}" || failures=$((failures+1)); fi
        wt="${line#worktree }"
        branch=""
        ;;
      branch*)
        branch="${line#branch refs/heads/}"
        ;;
      detached)
        branch=""
        ;;
    esac
  done <<< "${listed}"
  if [ -n "${wt}" ]; then clean_one "${wt}" "${branch}" "${target}" "${github_repo}" || failures=$((failures+1)); fi

  # Check orphans in .worktrees
  local registered="" orphans=0
  if [ -d "${PRIMARY_WT_DIR}" ]; then
    while IFS= read -r line; do
      case "${line}" in
        worktree*) registered="${registered}${line#worktree }
" ;;
      esac
    done < <(git worktree list --porcelain)
    for d in "${PRIMARY_WT_DIR}"/*; do
      [ -e "${d}" ] || continue
      if ! printf '%s\n' "${registered}" | grep -Fqx "${d}"; then
        echo "  - orphan directory: ${d#${ROOT}/}"
        orphans=$((orphans+1))
      fi
    done
  fi

  # Removed worktrees unregister themselves. A global prune here could discard
  # a temporarily unavailable worktree's index even after its cleanup failed.
  if [ "${failures}" -eq 0 ]; then sag_collect_orphans; fi
  say "clean sweep finished. Incomplete removals: ${failures}. Orphan directories: ${orphans}"
  [ "${failures}" -eq 0 ]
}

clean_one() {
  local wt="$1" branch="$2" target="$3" github_repo="$4" head status legacy_prefix
  if [ "${wt}" = "${ROOT}" ] || [ "${wt}" = "${PRIMARY_ROOT}" ]; then return 0; fi

  # An unavailable checkout can still own an index, even in detached HEAD.
  if [ ! -d "${wt}" ]; then
    echo "worktree.sh: cannot read ${wt}; registered worktree and its indexes retained" >&2
    return 1
  fi

  # Limit the sweep to immediate task directories. A child of a retained task
  # must never be picked up as a separate batch cleanup candidate.
  legacy_prefix="$(dirname "${PRIMARY_ROOT}")/$(basename "${PRIMARY_ROOT}")-wt-"
  case "${wt}" in
    "${PRIMARY_WT_DIR}"/*/* | "${legacy_prefix}"*/*) return 0 ;;
    "${PRIMARY_WT_DIR}"/* | "${legacy_prefix}"*) : ;;
    *) return 0 ;;
  esac

  if [ -z "${branch}" ]; then
    local task_name canon_wt canon_wt_dir
    task_name="$(basename "${wt}")"
    canon_wt="$(canonicalize_existing_or_parent "${wt}" || echo "${wt}")"
    canon_wt_dir="$(canonicalize_existing_or_parent "${PRIMARY_WT_DIR}" || echo "${PRIMARY_WT_DIR}")"
    if audit_is_direct_child "${canon_wt}" "${canon_wt_dir}" && is_ephemeral_build_task "${task_name}"; then
      if ! status=$(cleanup_worktree_status "${wt}"); then
        echo "worktree.sh: cannot read ${wt}; worktree retained" >&2
        return 1
      fi
      if [ -n "${status}" ]; then
        say "skip ${wt}: uncommitted changes"
        return 0
      fi
      local checkout
      checkout=$(GIT_OPTIONAL_LOCKS=0 git --no-optional-locks -C "${wt}" rev-parse --verify HEAD) || return 1
      if ! GIT_OPTIONAL_LOCKS=0 git --no-optional-locks -C "${PRIMARY_ROOT}" merge-base --is-ancestor "${checkout}" "${target}" 2>/dev/null; then
        say "skip ${wt}: detached build commit not merged into ${REMOTE}/${DEFAULT_BRANCH}"
        return 0
      fi
      remove_verified_task_worktree "${wt}" "" "" "${checkout}" ephemeral-build
      return $?
    fi
    return 0
  fi
  if [ "${branch}" = "${DEFAULT_BRANCH}" ]; then return 0; fi

  if ! status=$(cleanup_worktree_status "${wt}"); then
    echo "worktree.sh: cannot read ${wt}; worktree and branch retained" >&2
    return 1
  fi
  if [ -n "${status}" ]; then
    say "skip ${wt}: uncommitted changes"
    return 0
  fi

  local number discovery_status=0 record verified_branch pr_head pr_merge checkout
  head=$(git -C "${PRIMARY_ROOT}" rev-parse --verify "refs/heads/${branch}^{commit}") || return 1
  number=$(find_merged_cleanup_pr "${github_repo}" "${branch}" "${head}") || discovery_status=$?
  case "${discovery_status}" in
    0) : ;;
    2) return 0 ;;
    *) return 1 ;;
  esac
  record=$(verified_pr_checkout "${wt}" "$(basename "${wt}")" "${number}" "${github_repo}") || return 1
  IFS=$'\t' read -r verified_branch pr_head pr_merge checkout <<< "${record}"
  (verify_cleanup_landing "${number}" "${pr_head}" "${pr_merge}" "${target}" "${github_repo}") || return 1
  remove_verified_task_worktree "${wt}" "${verified_branch}" "${pr_head}" "${checkout}"
}

cmd_rescue_primary() {
  local task="" do_sync=1
  while [ $# -gt 0 ]; do
    case "$1" in
      --task)
        shift
        [ $# -gt 0 ] || die "missing argument for --task"
        task="$1"
        ;;
      --task=*)
        task="${1#--task=}"
        [ -n "${task}" ] || die "missing argument for --task"
        ;;
      --no-sync)
        do_sync=0
        ;;
      --discard | --force | --abandon)
        die "rescue-primary never drops changes; refusing destructive flag: $1"
        ;;
      *)
        die "unknown flag for rescue-primary: $1"
        ;;
    esac
    shift
  done

  command -v node >/dev/null 2>&1 || die "node is required for rescue-primary"

  # 清洗可能污染主检出判断的环境变量（与 sync-main.sh 口径一致），并拒绝通过
  # WORKTREE_REMOTE / WORKTREE_DEFAULT_BRANCH / BASH_ENV / ENV / NODE_OPTIONS 绕过或劫持执行。
  local _git_var
  for _git_var in $(env | awk -F= '/^GIT_[A-Za-z0-9_]*=/{print $1}'); do
    unset "${_git_var}"
  done
  unset WORKTREE_REMOTE WORKTREE_DEFAULT_BRANCH BASH_ENV ENV NODE_OPTIONS

  local rescue_root rescue_git_common rescue_primary_root rescue_wt_dir
  rescue_root="$(git rev-parse --show-toplevel 2>/dev/null || true)"
  [ -n "${rescue_root}" ] || die "rescue-primary must run inside a git work tree"
  rescue_git_common="$(git -C "${rescue_root}" rev-parse --git-common-dir 2>/dev/null || echo "${rescue_root}/.git")"
  case "${rescue_git_common}" in
    /*) : ;;
    *) rescue_git_common="${rescue_root}/${rescue_git_common}" ;;
  esac
  rescue_primary_root="$(cd -P "$(dirname "${rescue_git_common}")" 2>/dev/null && pwd -P || echo "${rescue_root}")"
  rescue_wt_dir="${rescue_primary_root}/.worktrees"

  local rescue_remote rescue_default_branch
  rescue_remote="$(cd "${rescue_primary_root}" && detect_remote)"
  rescue_default_branch="$(cd "${rescue_primary_root}" && REMOTE="${rescue_remote}" ROOT="${rescue_primary_root}" detect_default_branch)"

  local primary_branch
  primary_branch="$(git -C "${rescue_primary_root}" symbolic-ref --short HEAD 2>/dev/null || true)"
  if [ "${primary_branch}" != "${rescue_default_branch}" ]; then
    die "primary checkout must be on default branch (${rescue_default_branch}) for rescue-primary; got: ${primary_branch:-detached}"
  fi

  local operation
  operation=$(worktree_git_operation "${rescue_primary_root}") || die "cannot inspect primary Git operation state"
  if [ "${operation}" = "index.lock" ]; then
    say "ℹ️ 主检出存在 .git/index.lock；若确认已无活跃 Git 进程，可先运行: bash plugins/scripts/worktree.sh unlock-stale-lock"
  fi
  [ -z "${operation}" ] || die "primary checkout has an in-progress git operation (${operation}); resolve manually before rescuing"

  if [ -n "$(git -C "${rescue_primary_root}" ls-files -u 2>/dev/null || true)" ]; then
    die "primary checkout has unmerged conflict entries; resolve manually before rescuing"
  fi

  local has_remote=0
  if git -C "${rescue_primary_root}" remote 2>/dev/null | grep -Fqx "${rescue_remote}"; then
    has_remote=1
    if ! git -C "${rescue_primary_root}" fetch --no-tags "${rescue_remote}" "${rescue_default_branch}" 2>/dev/null; then
      if [ "${do_sync}" -eq 1 ]; then
        die "cannot fetch ${rescue_remote}/${rescue_default_branch}; refusing to rescue and sync primary checkout"
      fi
      say "warning: git fetch ${rescue_remote} ${rescue_default_branch} failed; continuing with --no-sync"
    fi
  fi

  if [ "${has_remote}" -eq 1 ] && git -C "${rescue_primary_root}" rev-parse --verify --quiet "refs/remotes/${rescue_remote}/${rescue_default_branch}^{commit}" >/dev/null 2>&1; then
    local ahead_count
    ahead_count="$(git -C "${rescue_primary_root}" rev-list --count "refs/remotes/${rescue_remote}/${rescue_default_branch}..HEAD" 2>/dev/null || echo "")"
    if [ -z "${ahead_count}" ]; then
      die "cannot determine ahead commit count against ${rescue_remote}/${rescue_default_branch}; refusing to touch primary"
    fi
    if [ "${ahead_count}" -gt 0 ]; then
      die "primary checkout has ${ahead_count} unpushed local commit(s) ahead of ${rescue_remote}/${rescue_default_branch}; refusing to rescue"
    fi
  fi

  local primary_state=0
  omnimux_primary_is_clean "${rescue_primary_root}" || primary_state=$?
  if [ "${primary_state}" -eq 2 ]; then
    die "cannot read primary checkout status; refusing to rescue"
  fi
  if [ "${primary_state}" -eq 0 ]; then
    if [ "${do_sync}" -eq 1 ] && [ "${has_remote}" -eq 1 ] && git -C "${rescue_primary_root}" rev-parse --verify --quiet "refs/remotes/${rescue_remote}/${rescue_default_branch}^{commit}" >/dev/null 2>&1; then
      git -C "${rescue_primary_root}" merge --ff-only "refs/remotes/${rescue_remote}/${rescue_default_branch}"
    fi
    local clean_head
    clean_head="$(git -C "${rescue_primary_root}" rev-parse HEAD)"
    say "primary checkout is already clean (no blocking dirty changes to rescue)."
    echo "RESCUE_STATUS=already-clean"
    echo "PRIMARY_HEAD=${clean_head}"
    return 0
  fi

  if [ -z "${task}" ]; then
    local stamp suffix=0 candidate
    stamp="rescue-primary-$(date +%Y%m%d-%H%M%S)"
    candidate="${stamp}"
    while [ -e "${rescue_wt_dir}/${candidate}" ] || git -C "${rescue_primary_root}" show-ref --verify --quiet "refs/heads/chore/${candidate}"; do
      suffix=$((suffix + 1))
      candidate="${stamp}-${suffix}"
      [ "${suffix}" -lt 100 ] || die "cannot allocate unique rescue task name for ${stamp}"
    done
    task="${candidate}"
  fi
  validate_task "${task}"

  local branch="chore/${task}"
  local wt="${rescue_wt_dir}/${task}"
  [ -e "${wt}" ] && die "rescue worktree already exists: ${wt#${rescue_primary_root}/}"
  if git -C "${rescue_primary_root}" show-ref --verify --quiet "refs/heads/${branch}"; then
    die "rescue branch already exists: ${branch}"
  fi

  local primary_head
  primary_head="$(git -C "${rescue_primary_root}" rev-parse HEAD)"
  mkdir -p "${rescue_wt_dir}"

  say "creating isolated rescue worktree .worktrees/${task} from primary HEAD (${primary_head:0:8})"
  git -C "${rescue_primary_root}" worktree add -b "${branch}" "${wt}" "${primary_head}" || die "git worktree add failed for rescue-primary"

  local rescue_meta=""
  if ! rescue_meta="$(OMNIMUX_PRIMARY_ALLOWED_UNTRACKED_RE="${OMNIMUX_PRIMARY_ALLOWED_UNTRACKED_RE}" node -e '
    const { execFileSync } = require("node:child_process")
    const { createHash } = require("node:crypto")
    const {
      copyFileSync,
      lstatSync,
      mkdirSync,
      readdirSync,
      readFileSync,
      readlinkSync,
      rmSync,
      rmdirSync,
      symlinkSync,
      unlinkSync,
      writeFileSync,
      chmodSync,
    } = require("node:fs")
    const { dirname, join, resolve, sep } = require("node:path")

    const [primaryRoot, wtRoot, primaryHead] = process.argv.slice(1)
    const allowedUntrackedRe = new RegExp(process.env.OMNIMUX_PRIMARY_ALLOWED_UNTRACKED_RE || "^$")

    function cleanGitEnv(baseEnv = process.env) {
      const env = {}
      for (const [k, v] of Object.entries(baseEnv)) {
        if (k.startsWith("GIT_")) continue
        env[k] = v
      }
      return env
    }

    function git(cwd, args, opts = {}) {
      return execFileSync("git", ["-C", cwd, ...args], {
        encoding: opts.buffer ? undefined : "utf8",
        maxBuffer: 64 * 1024 * 1024,
        stdio: ["ignore", "pipe", "pipe"],
        env: opts.env || cleanGitEnv(),
      })
    }

    function gitOk(cwd, args) {
      try {
        execFileSync("git", ["-C", cwd, ...args], {
          stdio: "ignore",
          env: cleanGitEnv(),
        })
        return true
      } catch {
        return false
      }
    }

    function safeTargetPath(baseDir, relPath) {
      const rootAbs = resolve(baseDir)
      const abs = resolve(rootAbs, relPath)
      if (!abs.startsWith(rootAbs + sep)) {
        throw new Error(`unsafe relative path escaping worktree root: ${relPath}`)
      }
      return { rootAbs, abs }
    }

    function collectDirtyState() {
      const readOnlyEnv = { ...cleanGitEnv(), GIT_OPTIONAL_LOCKS: "0" }
      const statusRaw = git(primaryRoot, [
        "--no-optional-locks",
        "-c", "core.quotepath=false",
        "status", "--porcelain=v1", "-z",
        "--untracked-files=no",
        "--ignore-submodules=all",
      ], { buffer: true, env: readOnlyEnv })

      const entries = statusRaw.toString("utf8").split("\0")
      const trackedSet = new Set()
      const stagedEntries = []
      let hasStaged = false
      let hasUnstaged = false

      for (let i = 0; i < entries.length; i += 1) {
        const rec = entries[i]
        if (!rec) continue
        const x = rec[0] || " "
        const y = rec[1] || " "
        const p1 = rec.slice(3)
        if (!p1) continue
        if (x === "U" || y === "U" || (x === "A" && y === "A") || (x === "D" && y === "D")) {
          throw new Error(`unmerged conflict entry detected: ${p1}`)
        }
        let p2 = null
        if (x === "R" || x === "C" || y === "R" || y === "C") {
          p2 = entries[i + 1] || ""
          i += 1
        }
        trackedSet.add(p1)
        if (p2) trackedSet.add(p2)
        if (x !== " " && x !== "?") {
          hasStaged = true
          stagedEntries.push({ x, y, p1, p2 })
        }
        if (y !== " " && y !== "?") {
          hasUnstaged = true
        }
      }

      const untrackedRaw = git(primaryRoot, [
        "--no-optional-locks",
        "-c", "core.quotepath=false",
        "ls-files", "--others", "--exclude-standard", "-z",
      ], { buffer: true, env: readOnlyEnv })
      const blockingUntrackedSet = new Set()
      for (const rel of untrackedRaw.toString("utf8").split("\0")) {
        if (!rel) continue
        if (allowedUntrackedRe.test(rel)) continue
        blockingUntrackedSet.add(rel)
      }

      const indexRaw = git(primaryRoot, [
        "--no-optional-locks",
        "diff", "--cached", "--raw", "-z", "--ignore-submodules=all",
      ], { buffer: true, env: readOnlyEnv })
      const indexHash = createHash("sha256").update(indexRaw).digest("hex")

      const allPaths = Array.from(new Set([...trackedSet, ...blockingUntrackedSet])).sort()
      return {
        trackedPaths: Array.from(trackedSet).sort(),
        blockingUntrackedPaths: Array.from(blockingUntrackedSet).sort(),
        allPaths,
        stagedEntries,
        hasStaged,
        hasUnstaged,
        indexHash,
      }
    }

    function inspectReplacedDirectoryTree(baseDir, dirRel, knownPathSet, enforceNoUnrescuedFiles) {
      const { abs: startAbs } = safeTargetPath(baseDir, dirRel)
      const stack = [{ abs: startAbs, rel: dirRel }]
      while (stack.length > 0) {
        const { abs, rel } = stack.pop()
        for (const name of readdirSync(abs)) {
          if (name === ".git") {
            throw new Error(`refusing to rescue directory entry containing nested git repo: ${rel}/${name}`)
          }
          const childRel = `${rel}/${name}`
          const childAbs = join(abs, name)
          const st = lstatSync(childAbs)
          if (st.isDirectory()) {
            stack.push({ abs: childAbs, rel: childRel })
          } else if (enforceNoUnrescuedFiles && (!knownPathSet || !knownPathSet.has(childRel))) {
            throw new Error(`refusing to rescue file-to-dir replacement containing uncollected path: ${childRel}`)
          }
        }
      }
    }

    function fingerprintPath(baseDir, relPath, { allowReplacedByDir = false, knownPathSet = null, enforceNoUnrescuedFiles = false } = {}) {
      const { abs } = safeTargetPath(baseDir, relPath)
      let st
      try {
        st = lstatSync(abs)
      } catch (err) {
        if (err && (err.code === "ENOENT" || err.code === "ENOTDIR")) return { kind: "absent" }
        throw err
      }
      if (st.isSymbolicLink()) {
        return { kind: "symlink", target: readlinkSync(abs) }
      }
      if (st.isDirectory()) {
        // When a previously tracked file was replaced by a regular directory (file -> dir swap),
        // recursively verify zero nested .git markers and zero uncollected files (such as .gitignore
        // secrets/logs or allowed drafts) before treating the old file path as absent.
        if (allowReplacedByDir) {
          inspectReplacedDirectoryTree(baseDir, relPath, knownPathSet, enforceNoUnrescuedFiles)
          return { kind: "absent" }
        }
        throw new Error(`refusing to rescue directory entry directly (possible nested repo): ${relPath}`)
      }
      if (!st.isFile()) {
        throw new Error(`unsupported special file type at: ${relPath}`)
      }
      const data = readFileSync(abs)
      const sha256 = createHash("sha256").update(data).digest("hex")
      const execBit = (st.mode & 0o100) !== 0 ? 1 : 0
      return { kind: "file", execBit, sha256 }
    }

    function snapshotPaths(baseDir, paths, trackedPathSet, { knownPathSet = null, enforceNoUnrescuedFiles = false } = {}) {
      const map = {}
      for (const rel of paths) {
        map[rel] = fingerprintPath(baseDir, rel, {
          allowReplacedByDir: trackedPathSet ? trackedPathSet.has(rel) : false,
          knownPathSet,
          enforceNoUnrescuedFiles,
        })
      }
      return map
    }

    function snapshotsEqual(a, b, paths) {
      for (const rel of paths) {
        const fa = a[rel]
        const fb = b[rel]
        if (!fa || !fb || fa.kind !== fb.kind) return false
        if (fa.kind === "symlink" && fa.target !== fb.target) return false
        if (fa.kind === "file" && (fa.execBit !== fb.execBit || fa.sha256 !== fb.sha256)) return false
      }
      return true
    }

    function removeEmptyDirTreeBottomUp(dirAbs, rootAbs) {
      if (dirAbs === rootAbs || !dirAbs.startsWith(rootAbs + sep)) return
      let st
      try {
        st = lstatSync(dirAbs)
      } catch (err) {
        if (err && (err.code === "ENOENT" || err.code === "ENOTDIR")) return
        throw err
      }
      if (!st.isDirectory()) return
      for (const name of readdirSync(dirAbs)) {
        const childAbs = join(dirAbs, name)
        const childSt = lstatSync(childAbs)
        if (!childSt.isDirectory()) {
          throw new Error(`refusing to remove non-empty directory containing file on primary checkout: ${childAbs}`)
        }
        removeEmptyDirTreeBottomUp(childAbs, rootAbs)
      }
      rmdirSync(dirAbs)
    }

    function removeFileAndEmptyParents(baseDir, relPath, { allowRecursiveDir = false } = {}) {
      const { rootAbs, abs } = safeTargetPath(baseDir, relPath)
      try {
        const st = lstatSync(abs)
        if (st.isDirectory()) {
          if (allowRecursiveDir) {
            rmSync(abs, { recursive: true, force: true })
          } else {
            removeEmptyDirTreeBottomUp(abs, rootAbs)
          }
        } else {
          unlinkSync(abs)
        }
      } catch (err) {
        if (!err || (err.code !== "ENOENT" && err.code !== "ENOTDIR")) throw err
      }
      let dir = dirname(abs)
      while (dir !== rootAbs && dir.startsWith(rootAbs + sep)) {
        try {
          if (readdirSync(dir).length === 0) {
            rmdirSync(dir)
            dir = dirname(dir)
          } else {
            break
          }
        } catch {
          break
        }
      }
    }

    function prepareWriteTarget(baseDir, relPath) {
      const { rootAbs, abs } = safeTargetPath(baseDir, relPath)
      // If any ancestor component is currently a regular file or symlink (file -> dir replacement), remove it first.
      const parts = relPath.split("/").filter(Boolean)
      let cur = rootAbs
      for (let i = 0; i < parts.length - 1; i += 1) {
        cur = join(cur, parts[i])
        try {
          const st = lstatSync(cur)
          if (!st.isDirectory()) unlinkSync(cur)
        } catch (err) {
          if (!err || (err.code !== "ENOENT" && err.code !== "ENOTDIR")) throw err
        }
      }
      mkdirSync(dirname(abs), { recursive: true })
      try {
        const st = lstatSync(abs)
        if (st.isDirectory()) {
          rmSync(abs, { recursive: true, force: true })
        } else {
          unlinkSync(abs)
        }
      } catch (err) {
        if (!err || (err.code !== "ENOENT" && err.code !== "ENOTDIR")) throw err
      }
      return abs
    }

    function writeFileFromPrimary(relPath) {
      const { abs: src } = safeTargetPath(primaryRoot, relPath)
      const st = lstatSync(src)
      const dst = prepareWriteTarget(wtRoot, relPath)
      if (st.isSymbolicLink()) {
        symlinkSync(readlinkSync(src), dst)
      } else {
        copyFileSync(src, dst)
        chmodSync(dst, (st.mode & 0o100) !== 0 ? 0o755 : 0o644)
      }
    }

    function commitEnvFor(cwd) {
      const env = cleanGitEnv()
      const hasName = gitOk(cwd, ["config", "--get", "user.name"])
      const hasEmail = gitOk(cwd, ["config", "--get", "user.email"])
      if (!hasName) {
        env.GIT_AUTHOR_NAME = env.GIT_AUTHOR_NAME || "omnimux-rescue"
        env.GIT_COMMITTER_NAME = env.GIT_COMMITTER_NAME || "omnimux-rescue"
      }
      if (!hasEmail) {
        env.GIT_AUTHOR_EMAIL = env.GIT_AUTHOR_EMAIL || "rescue@omnimux.local"
        env.GIT_COMMITTER_EMAIL = env.GIT_COMMITTER_EMAIL || "rescue@omnimux.local"
      }
      return env
    }

    function stageAndCommitIfNeeded(paths, message) {
      if (paths.length === 0) return false
      const actionPaths = paths.filter((rel) => {
        try {
          lstatSync(safeTargetPath(wtRoot, rel).abs)
          return true
        } catch {
          return gitOk(wtRoot, ["--literal-pathspecs", "ls-files", "--error-unmatch", "--", rel])
        }
      })
      if (actionPaths.length === 0) return false
      git(wtRoot, ["--literal-pathspecs", "add", "-f", "-A", "--", ...actionPaths])
      const hasCached = !gitOk(wtRoot, ["--no-optional-locks", "diff", "--cached", "--quiet", "--ignore-submodules=all"])
      if (!hasCached) return false
      git(wtRoot, [
        "-c", "commit.gpgsign=false",
        "-c", "core.hooksPath=/dev/null",
        "commit", "--no-verify", "-m", message,
      ], { env: commitEnvFor(wtRoot) })
      return true
    }

    const initial = collectDirtyState()
    if (initial.allPaths.length === 0) {
      throw new Error("no blocking dirty paths found during rescue snapshot")
    }
    const trackedPathSet = new Set(initial.trackedPaths)
    const allPathSet = new Set(initial.allPaths)
    const snap1 = snapshotPaths(primaryRoot, initial.allPaths, trackedPathSet, {
      knownPathSet: allPathSet,
      enforceNoUnrescuedFiles: true,
    })

    let commitCount = 0
    // Always capture staged index state first whenever any staged entry exists.
    // Two-pass replay (deletions then writes) avoids chained-rename collisions and file<->dir EISDIR.
    // If working tree matches index identically, the second commit step becomes a no-op (1 commit total).
    if (initial.hasStaged) {
      const stagedPaths = new Set()
      for (const entry of initial.stagedEntries) {
        stagedPaths.add(entry.p1)
        if (entry.p2) stagedPaths.add(entry.p2)
      }
      // Pass 1: deletions (D entries and R source paths) — recursive dir deletion is allowed only in wtRoot
      for (const entry of initial.stagedEntries) {
        if (entry.p2 && entry.x === "R") {
          removeFileAndEmptyParents(wtRoot, entry.p2, { allowRecursiveDir: true })
        }
        if (entry.x === "D") {
          removeFileAndEmptyParents(wtRoot, entry.p1, { allowRecursiveDir: true })
        }
      }
      // Pass 2: writes from primary index (:0:<path>)
      for (const entry of initial.stagedEntries) {
        if (entry.x === "D") continue
        const lsOut = git(primaryRoot, ["--literal-pathspecs", "ls-files", "--stage", "--", entry.p1]).trim()
        const firstLine = lsOut.split("\n")[0] || ""
        const mode = firstLine.split(/\s+/)[0] || "100644"
        const blob = git(primaryRoot, ["show", `:0:${entry.p1}`], { buffer: true })
        const dst = prepareWriteTarget(wtRoot, entry.p1)
        if (mode === "120000") {
          symlinkSync(blob.toString("utf8"), dst)
        } else {
          writeFileSync(dst, blob)
          chmodSync(dst, mode === "100755" ? 0o755 : 0o644)
        }
      }
      if (stageAndCommitIfNeeded(Array.from(stagedPaths).sort(), "chore(rescue): capture staged primary checkout changes")) {
        commitCount += 1
      }
    }

    // Two-pass working-tree replay: Pass 1 deletions (wtRoot only), Pass 2 writes.
    for (const rel of initial.allPaths) {
      if (snap1[rel].kind === "absent") {
        removeFileAndEmptyParents(wtRoot, rel, { allowRecursiveDir: true })
      }
    }
    for (const rel of initial.allPaths) {
      if (snap1[rel].kind !== "absent") {
        writeFileFromPrimary(rel)
      }
    }
    if (stageAndCommitIfNeeded(initial.allPaths, commitCount > 0
      ? "chore(rescue): capture working-tree primary checkout changes"
      : "chore(rescue): capture uncommitted primary checkout changes")) {
      commitCount += 1
    }

    if (commitCount === 0) {
      throw new Error("rescue worktree produced zero commits; refusing to clean primary checkout")
    }

    // Verification 1: rescued worktree matches Snapshot 1 byte-for-byte (including mode & symlink)
    const wtSnap = snapshotPaths(wtRoot, initial.allPaths, trackedPathSet, {
      knownPathSet: allPathSet,
      enforceNoUnrescuedFiles: false,
    })
    if (!snapshotsEqual(snap1, wtSnap, initial.allPaths)) {
      throw new Error("post-copy checksum mismatch between primary snapshot and rescue worktree; aborting cleanup")
    }

    // Verification 2: rescued worktree has zero uncommitted/untracked remnants
    const wtStatus = git(wtRoot, ["--no-optional-locks", "status", "--porcelain", "--untracked-files=all", "--ignore-submodules=all"]).trim()
    if (wtStatus) {
      throw new Error(`rescue worktree is not clean after commit (${wtStatus}); aborting cleanup`)
    }

    // Verification 3: primary checkout had zero concurrent HEAD, index, or file edits during rescue
    const currentHead = git(primaryRoot, ["rev-parse", "HEAD"]).trim()
    if (currentHead !== primaryHead) {
      throw new Error(`primary checkout HEAD moved concurrently (${primaryHead} -> ${currentHead}); aborting cleanup`)
    }
    const after = collectDirtyState()
    if (after.indexHash !== initial.indexHash) {
      throw new Error("primary checkout staged index changed concurrently during rescue; aborting cleanup")
    }
    if (
      after.allPaths.length !== initial.allPaths.length ||
      after.allPaths.some((p, idx) => p !== initial.allPaths[idx])
    ) {
      throw new Error("primary checkout dirty file set changed concurrently during rescue; aborting cleanup")
    }
    const snap2 = snapshotPaths(primaryRoot, initial.allPaths, trackedPathSet, {
      knownPathSet: allPathSet,
      enforceNoUnrescuedFiles: true,
    })
    if (!snapshotsEqual(snap1, snap2, initial.allPaths)) {
      throw new Error("primary checkout file contents changed concurrently during rescue; aborting cleanup")
    }

    // Cleanup primary checkout strictly for the verified rescued paths (NEVER recursive rmSync on primaryRoot).
    // 1. Reset index entries and remove blocking untracked child files first so replaced directories become empty.
    // 2. Remove notInHead files and strictly-empty replaced directory shells bottom-up.
    // 3. Checkout HEAD for inHead tracked paths.
    const inHead = []
    const notInHead = []
    if (initial.trackedPaths.length > 0) {
      git(primaryRoot, ["--literal-pathspecs", "reset", "-q", "HEAD", "--", ...initial.trackedPaths])
      for (const rel of initial.trackedPaths) {
        if (gitOk(primaryRoot, ["cat-file", "-e", `${primaryHead}:${rel}`])) {
          inHead.push(rel)
        } else {
          notInHead.push(rel)
        }
      }
    }
    for (const rel of initial.blockingUntrackedPaths) {
      if (trackedPathSet.has(rel)) continue
      removeFileAndEmptyParents(primaryRoot, rel)
    }
    for (const rel of notInHead) {
      removeFileAndEmptyParents(primaryRoot, rel)
    }
    for (const rel of inHead) {
      const { rootAbs, abs } = safeTargetPath(primaryRoot, rel)
      try {
        if (lstatSync(abs).isDirectory()) {
          removeEmptyDirTreeBottomUp(abs, rootAbs)
        }
      } catch (err) {
        if (!err || (err.code !== "ENOENT" && err.code !== "ENOTDIR")) throw err
      }
    }
    if (inHead.length > 0) {
      git(primaryRoot, ["--literal-pathspecs", "checkout", "-q", "HEAD", "--", ...inHead])
    }

    const rescueCommit = git(wtRoot, ["rev-parse", "HEAD"]).trim()
    process.stdout.write(JSON.stringify({
      rescueCommit,
      commitCount,
      files: initial.allPaths,
    }))
  ' "${rescue_primary_root}" "${wt}" "${primary_head}")"; then
    # If aborted before producing any rescue commit and worktree is empty, remove the empty shell cleanly.
    if [ -d "${wt}" ]; then
      local wt_head wt_dirty
      if wt_head="$(git -C "${wt}" rev-parse --verify HEAD)" && [ "${wt_head}" = "${primary_head}" ] &&
         wt_dirty="$(cleanup_worktree_status "${wt}")" && [ -z "${wt_dirty}" ]; then
        if git -C "${rescue_primary_root}" worktree remove -- "${wt}"; then
          git -C "${rescue_primary_root}" branch -d -- "${branch}" \
            || die "rescue-primary removed the empty shell but retained branch ${branch}"
          die "rescue-primary aborted before cleaning primary checkout (cleaned empty shell worktree)"
        fi
      fi
    fi
    die "rescue-primary aborted before cleaning primary checkout; inspect preserved worktree at ${wt#${rescue_primary_root}/}"
  fi

  local post_state=0
  omnimux_primary_is_clean "${rescue_primary_root}" || post_state=$?
  if [ "${post_state}" -ne 0 ]; then
    die "primary checkout is still not clean after rescue-primary cleanup; inspect ${rescue_primary_root} and ${wt#${rescue_primary_root}/}"
  fi

  local sync_status=0
  if [ "${do_sync}" -eq 1 ] && [ "${has_remote}" -eq 1 ] && git -C "${rescue_primary_root}" rev-parse --verify --quiet "refs/remotes/${rescue_remote}/${rescue_default_branch}^{commit}" >/dev/null 2>&1; then
    say "fast-forwarding primary ${rescue_default_branch} to ${rescue_remote}/${rescue_default_branch}..."
    git -C "${rescue_primary_root}" merge --ff-only "refs/remotes/${rescue_remote}/${rescue_default_branch}" || sync_status=$?
  fi

  local new_primary_head
  new_primary_head="$(git -C "${rescue_primary_root}" rev-parse HEAD)"

  local summary
  summary="$(node -e '
    const { execFileSync } = require("node:child_process")
    const [primaryRoot, remoteRef, metaJson] = process.argv.slice(1)
    const meta = JSON.parse(metaJson)
    let triageHint = "inspect-required"
    if (remoteRef && meta.commitCount === 1) {
      try {
        execFileSync("git", ["--no-optional-locks", "-C", primaryRoot, "rev-parse", "--verify", "--quiet", `${remoteRef}^{commit}`], { stdio: "ignore" })
        try {
          execFileSync("git", ["--no-optional-locks", "-C", primaryRoot, "--literal-pathspecs", "diff", "--quiet", meta.rescueCommit, remoteRef, "--", ...meta.files], { stdio: "ignore" })
          triageHint = "type-0-identical-to-origin-main"
        } catch {
          triageHint = "inspect-required"
        }
      } catch {
        triageHint = "inspect-required"
      }
    }
    console.log(`RESCUE_COMMIT=${meta.rescueCommit}`)
    console.log(`RESCUE_COMMITS=${meta.commitCount}`)
    console.log(`RESCUE_FILES=${meta.files.length}`)
    console.log(`TRIAGE_HINT=${triageHint}`)
    for (const f of meta.files) console.log(`RESCUE_FILE=${f}`)
  ' "${rescue_primary_root}" "$([ "${has_remote}" -eq 1 ] && echo "refs/remotes/${rescue_remote}/${rescue_default_branch}" || echo "")" "${rescue_meta}")"

  if [ "${sync_status}" -ne 0 ]; then
    say "⚠️ 主检出脏改动已安全迁出并清理，但 ff-only 同步失败（可能存在未跟踪草稿与远端新增文件碰撞）；迁出结果如下："
  else
    say "✅ 主检出阻断性脏改动已原子迁出并校验一致，主目录已清理并恢复干净。"
  fi
  echo "RESCUE_STATUS=$([ "${sync_status}" -eq 0 ] && echo "rescued" || echo "rescued-sync-failed")"
  echo "RESCUE_WORKTREE=.worktrees/${task}"
  echo "RESCUE_BRANCH=${branch}"
  echo "RESCUE_BASE=${primary_head}"
  echo "PRIMARY_HEAD=${new_primary_head}"
  printf '%s\n' "${summary}"
  [ "${sync_status}" -eq 0 ] || return "${sync_status}"
}

cmd_unlock_stale_lock() {
  local dry_run=0
  while [ $# -gt 0 ]; do
    case "$1" in
      --dry-run)
        dry_run=1
        ;;
      --force | --discard | --abandon | --min-age | --min-age=*)
        die "unlock-stale-lock refuses unsafe override flag: $1"
        ;;
      *)
        die "unknown argument for unlock-stale-lock: $1 (only --dry-run is allowed)"
        ;;
    esac
    shift
  done

  command -v node >/dev/null 2>&1 || die "node is required for unlock-stale-lock"

  # 清洗可能劫持执行或伪造仓库路径的环境变量（与 rescue-primary 同口径）。
  local _git_var
  for _git_var in $(env | awk -F= '/^GIT_[A-Za-z0-9_]*=/{print $1}'); do
    unset "${_git_var}"
  done
  unset WORKTREE_REMOTE WORKTREE_DEFAULT_BRANCH BASH_ENV ENV NODE_OPTIONS

  local unlock_root unlock_git_common unlock_primary_root
  unlock_root="$(GIT_OPTIONAL_LOCKS=0 git --no-optional-locks rev-parse --show-toplevel 2>/dev/null || true)"
  [ -n "${unlock_root}" ] || die "unlock-stale-lock must run inside a git work tree"
  unlock_git_common="$(GIT_OPTIONAL_LOCKS=0 git --no-optional-locks -C "${unlock_root}" rev-parse --git-common-dir 2>/dev/null || echo "${unlock_root}/.git")"
  case "${unlock_git_common}" in
    /*) : ;;
    *) unlock_git_common="${unlock_root}/${unlock_git_common}" ;;
  esac
  [ -d "${unlock_git_common}" ] && [ ! -L "${unlock_git_common}" ] \
    || die "primary git directory is missing or symlinked: ${unlock_git_common}"
  unlock_git_common="$(cd -P "${unlock_git_common}" 2>/dev/null && pwd -P)" \
    || die "cannot canonicalize primary git directory: ${unlock_git_common}"
  [ "$(basename "${unlock_git_common}")" = ".git" ] \
    || die "unlock-stale-lock requires a standard primary .git directory: ${unlock_git_common}"
  unlock_primary_root="$(cd -P "$(dirname "${unlock_git_common}")" 2>/dev/null && pwd -P)" \
    || die "cannot resolve primary checkout root from ${unlock_git_common}"

  # 若存在任何其他进行中 Git 操作哨兵（merge/rebase/cherry-pick/bisect 等），保守拒绝清理。
  local sentinel
  for sentinel in MERGE_HEAD MERGE_AUTOSTASH CHERRY_PICK_HEAD REVERT_HEAD \
      SQUASH_MSG BISECT_START BISECT_LOG rebase-merge rebase-apply sequencer \
      NOTES_MERGE_WORKTREE NOTES_MERGE_PARTIAL NOTES_MERGE_REF NOTES_EDITMSG; do
    if [ -e "${unlock_git_common}/${sentinel}" ] || [ -L "${unlock_git_common}/${sentinel}" ]; then
      die "primary checkout has an in-progress git operation (${sentinel}); refusing to remove index.lock"
    fi
  done

  node - "${unlock_primary_root}" "${unlock_git_common}" "${dry_run}" <<'NODE'
const { spawnSync } = require("node:child_process")
const { lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync, unlinkSync } = require("node:fs")
const { basename, join } = require("node:path")

const [primaryRoot, gitCommon, dryRunFlag] = process.argv.slice(2)
const dryRun = dryRunFlag === "1"
const MIN_AGE_SEC = 60
const lockPath = join(gitCommon, "index.lock")

function fail(msg) {
  process.stderr.write(`worktree.sh: ❌ ${msg}\n`)
  process.exit(1)
}

function safeRealpath(p) {
  try {
    return realpathSync(p)
  } catch {
    return p
  }
}

let st1
try {
  st1 = lstatSync(lockPath)
} catch (err) {
  if (err && err.code === "ENOENT") {
    process.stdout.write(`UNLOCK_STATUS=no-lock\nLOCK_PATH=${lockPath}\n`)
    process.exit(0)
  }
  fail(`cannot stat ${lockPath}: ${err.message}`)
}

if (st1.isSymbolicLink() || !st1.isFile()) {
  fail(`refusing to remove non-regular or symlinked index.lock: ${lockPath}`)
}

if (st1.size !== 0) {
  fail(`refusing to remove non-empty index.lock (${st1.size} bytes): ${lockPath}`)
}

const nowMs = Date.now()
const ageMs = nowMs - st1.mtimeMs
if (!Number.isFinite(ageMs) || ageMs < MIN_AGE_SEC * 1000) {
  const shownAge = Number.isFinite(ageMs) ? Math.floor(ageMs / 1000) : -1
  fail(`refusing to remove recent index.lock (age=${shownAge}s < ${MIN_AGE_SEC}s): ${lockPath}`)
}
const ageSec = Math.floor(ageMs / 1000)

// Check open file descriptor holders on lockPath.
// Allow read-only ('r') non-git directory/file watchers (e.g. IDE language servers),
// while refusing ANY write/update holder or ANY git process holder.
function checkLockFdHolders() {
  const lsofRes = spawnSync("lsof", ["-F", "pcfan", "--", lockPath], { encoding: "utf8", timeout: 5000 })
  if (!lsofRes.error) {
    if (lsofRes.status !== 0 && lsofRes.status !== 1) {
      fail(`lsof failed inspecting ${lockPath} (exit ${lsofRes.status}); refusing to remove index.lock`)
    }
    const out = String(lsofRes.stdout || "")
    if (out.trim()) {
      let curPid = ""
      let curComm = ""
      let curAccess = ""
      let curFd = ""
      const evaluateRecord = () => {
        if (!curPid || !curFd) return
        if (Number(curPid) === process.pid) return
        const isGit = /^git(?:$|-)/i.test(curComm)
        if (isGit) {
          fail(`active git process (${curComm} pid=${curPid} fd=${curFd} access=${curAccess || "?"}) holds index.lock; refusing to remove`)
        }
        if (curAccess !== "r") {
          fail(`active process (${curComm || "unknown"} pid=${curPid} fd=${curFd} access=${curAccess || "?"}) holds non-readonly handle on index.lock; refusing to remove`)
        }
      }
      for (const line of out.split("\n")) {
        if (!line) continue
        const tag = line[0]
        const val = line.slice(1)
        if (tag === "p") {
          evaluateRecord()
          curPid = val
          curComm = ""
          curFd = ""
          curAccess = ""
        } else if (tag === "c") {
          curComm = val
        } else if (tag === "f") {
          evaluateRecord()
          curFd = val
          curAccess = ""
        } else if (tag === "a") {
          curAccess = val
        }
      }
      evaluateRecord()
    }
    return true
  }

  if (lsofRes.error.code !== "ENOENT") {
    fail(`lsof invocation error inspecting ${lockPath}: ${lsofRes.error.message}`)
  }

  // Fallback on Linux when lsof is not installed: inspect /proc/<pid>/fd + fdinfo.
  if (process.platform === "linux") {
    const targetReal = safeRealpath(lockPath)
    let pids = []
    try {
      pids = readdirSync("/proc").filter((d) => /^\d+$/.test(d))
    } catch (err) {
      fail(`cannot inspect /proc without lsof: ${err.message}`)
    }
    for (const pid of pids) {
      if (Number(pid) === process.pid) continue
      let fds = []
      try {
        fds = readdirSync(`/proc/${pid}/fd`)
      } catch {
        continue
      }
      for (const fd of fds) {
        let linkTarget = ""
        try {
          linkTarget = readlinkSync(`/proc/${pid}/fd/${fd}`)
        } catch {
          continue
        }
        if (linkTarget !== lockPath && safeRealpath(linkTarget) !== targetReal) continue
        let comm = ""
        try {
          comm = readFileSync(`/proc/${pid}/comm`, "utf8").trim()
        } catch {}
        if (/^git(?:$|-)/i.test(comm)) {
          fail(`active git process (${comm} pid=${pid} fd=${fd}) holds index.lock; refusing to remove`)
        }
        let flagsOctal = null
        try {
          const info = readFileSync(`/proc/${pid}/fdinfo/${fd}`, "utf8")
          const m = /^flags:\s*([0-7]+)/m.exec(info)
          if (m) flagsOctal = parseInt(m[1], 8)
        } catch {}
        // O_RDONLY is 0; O_WRONLY is 1; O_RDWR is 2. Fail closed if flags unreadable or non-readonly.
        if (flagsOctal === null || (flagsOctal & 3) !== 0) {
          fail(`active process (${comm || "unknown"} pid=${pid} fd=${fd}) holds non-readonly handle on index.lock; refusing to remove`)
        }
      }
    }
    return false
  }

  fail("neither lsof nor Linux /proc is available to verify index.lock holders; refusing to remove")
}

const hasLsof = checkLockFdHolders()

// Check for active git processes operating on the primary checkout (excluding read-only --no-optional-locks probes
// and excluding git processes isolated inside linked .worktrees/* subdirectories).
function getProcessCwd(pid) {
  if (process.platform === "linux") {
    try {
      return safeRealpath(readlinkSync(`/proc/${pid}/cwd`))
    } catch {
      return ""
    }
  }
  if (hasLsof) {
    const res = spawnSync("lsof", ["-a", "-d", "cwd", "-Fn", "-p", String(pid)], { encoding: "utf8", timeout: 2000 })
    if (!res.error && res.status === 0) {
      for (const line of String(res.stdout || "").split("\n")) {
        if (line.startsWith("n")) return safeRealpath(line.slice(1))
      }
    }
  }
  return ""
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

const psRes = spawnSync("ps", ["-ww", "-eo", "pid=,args="], { encoding: "utf8", timeout: 5000 })
if (psRes.error || psRes.status !== 0) {
  fail(`ps failed while checking active git processes: ${psRes.error ? psRes.error.message : `exit ${psRes.status}`}`)
}
const canonPrimary = safeRealpath(primaryRoot)
const canonGitCommon = safeRealpath(gitCommon)
const primaryCandidates = [...new Set([canonPrimary, primaryRoot].filter(Boolean))]
const gitCommonCandidates = [...new Set([canonGitCommon, gitCommon].filter(Boolean))]
const wtSubdirPrefix = `${canonPrimary}/.worktrees/`
const scrubPatterns = [
  ...primaryCandidates.map((p) => new RegExp(`${escapeRegExp(p)}/\\.worktrees(?:/[^\\s'"]*)?`, "g")),
  ...gitCommonCandidates.map((p) => new RegExp(`${escapeRegExp(p)}/worktrees(?:/[^\\s'"]*)?`, "g")),
]

for (const rawLine of String(psRes.stdout || "").split("\n")) {
  const line = rawLine.trim()
  if (!line) continue
  const m = /^(\d+)\s+(.*)$/.exec(line)
  if (!m) continue
  const pid = Number(m[1])
  if (pid === process.pid || pid === process.ppid) continue
  const args = m[2] || ""
  const firstToken = args.split(/\s+/)[0] || ""
  const commBase = basename(firstToken)
  if (!/^git(?:$|-)/i.test(commBase)) continue
  if (
    /(?:^|\s)--no-optional-locks(?:\s|$)/.test(args) &&
    /\b(?:status|diff|ls-files|rev-parse|symbolic-ref|rev-list|show|merge-base|worktree\s+list)\b/.test(args)
  ) continue

  let scrubbedArgs = args
  for (const re of scrubPatterns) scrubbedArgs = scrubbedArgs.replace(re, "")
  if (
    primaryCandidates.some((p) => scrubbedArgs.includes(p)) ||
    gitCommonCandidates.some((p) => scrubbedArgs.includes(p))
  ) {
    fail(`active git process (pid=${pid}) targets primary checkout; refusing to remove index.lock`)
  }
  const procCwd = getProcessCwd(pid)
  if (procCwd && (procCwd === canonPrimary || (procCwd.startsWith(`${canonPrimary}/`) && !procCwd.startsWith(wtSubdirPrefix)))) {
    fail(`active git process (pid=${pid}, cwd=${procCwd}) is running in primary checkout; refusing to remove index.lock`)
  }
}

// Re-verify lock identity right before unlink to defend against TOCTOU races.
let st2
try {
  st2 = lstatSync(lockPath)
} catch (err) {
  if (err && err.code === "ENOENT") {
    process.stdout.write(`UNLOCK_STATUS=no-lock\nLOCK_PATH=${lockPath}\n`)
    process.exit(0)
  }
  fail(`cannot re-stat ${lockPath}: ${err.message}`)
}
if (
  st2.isSymbolicLink() ||
  !st2.isFile() ||
  st2.dev !== st1.dev ||
  st2.ino !== st1.ino ||
  st2.size !== 0 ||
  st2.mtimeMs !== st1.mtimeMs
) {
  fail(`index.lock changed during verification; refusing to remove: ${lockPath}`)
}

if (dryRun) {
  process.stdout.write(`UNLOCK_STATUS=would-remove\nLOCK_PATH=${lockPath}\nLOCK_AGE_SEC=${ageSec}\nLOCK_INODE=${st2.ino}\n`)
  process.exit(0)
}

unlinkSync(lockPath)
process.stdout.write(`UNLOCK_STATUS=removed\nLOCK_PATH=${lockPath}\nLOCK_AGE_SEC=${ageSec}\nLOCK_INODE=${st2.ino}\n`)
NODE
}

usage() {
  cat <<EOF
worktree.sh — Universal Git worktree lifecycle management.
Enhanced for OmniMux DSH Plugin & Multi-Agent Collaboration.

Remote:         ${REMOTE}
Default Branch: ${DEFAULT_BRANCH}

Usage:
  worktree.sh init                           create .worktrees/ and configure .gitignore
  worktree.sh new <task> [base] [--type ...] create .worktrees/<task>
  worktree.sh auto-new <issue_id>            fetch GitHub Issue and create worktree automatically
  worktree.sh list                           show active worktrees and dirty counts
  worktree.sh audit [--offline]              list merged/detached/external worktrees & disk usage (read-only)
  worktree.sh run-build <name> [--ref <ref>] [--keep] -- <cmd...>
                                             run build/smoke in detached .worktrees/<name> and auto-remove on exit 0
  worktree.sh rescue-primary [--task <name>] [--no-sync] atomically move blocking primary dirty changes into an isolated worktree, verify, clean primary, and ff-only sync
  worktree.sh unlock-stale-lock [--dry-run]  safely remove a verified stale 0-byte primary .git/index.lock (>= 60s old, no active git/write holder)
  worktree.sh ship <task> --pr <num> [--keep-worktree] verify matching PR MERGED, sync ${DEFAULT_BRANCH}, materialize Dev, and clean worktree
  worktree.sh remove <task> [--pr <num>|--ephemeral]     safely remove a merged worktree (or detached ephemeral build worktree)
  worktree.sh prune                          drop stale worktree records & list safe-to-delete branches
  worktree.sh clean                         batch clean verified merged PR and ephemeral build worktrees
  worktree.sh help

Flags (run-build):
  --ref <git-ref>  detached commit/branch/tag to build (default: ${REMOTE}/${DEFAULT_BRANCH})
  --keep           preserve ephemeral build worktree even if command succeeds

Flags (rescue-primary):
  --task <name>    explicit ASCII kebab-case task name for .worktrees/<name>
  --no-sync        skip trailing git pull --ff-only after rescuing and cleaning primary

Flags (ship):
  --keep-worktree  preserve worktree directory and branch after successful merge and materialization

Flags (remove):
  --pr <num>       verify the specified merged PR (required for detached task worktrees)
  --ephemeral      safely remove a clean detached release-build-*/dev-build-*/smoke-build-* worktree whose HEAD is in ${REMOTE}/${DEFAULT_BRANCH}
EOF
}

# -----------------------------------------------------------------------------
# Dispatcher
# -----------------------------------------------------------------------------

cmd="${1:-}"
shift || true
case "${cmd}" in
  init)           cmd_init ;;
  new)            [ "$#" -ge 1 ] || die "usage: worktree.sh new <task> [base] [--type feat|fix|chore|agent] [--issue <id>]"; cmd_new "$@" ;;
  auto-new)       [ "$#" -ge 1 ] || die "usage: worktree.sh auto-new <issue_id>"; cmd_auto_new "$@" ;;
  list)           cmd_list ;;
  audit)          audit_worktrees "$@" ;;
  run-build)      [ "$#" -ge 3 ] || die "usage: worktree.sh run-build <name> [--ref <git-ref>] [--keep] -- <command...>"; cmd_run_build "$@" ;;
  rescue-primary)    cmd_rescue_primary "$@" ;;
  unlock-stale-lock) cmd_unlock_stale_lock "$@" ;;
  ship)           [ "$#" -ge 1 ] || die "usage: worktree.sh ship <task> --pr <num> [--keep-worktree]"; cmd_ship "$@" ;;
  finish)         [ "$#" -ge 1 ] || die "usage: worktree.sh ship <task> --pr <num> [--keep-worktree]"; cmd_ship "$@" ;;
  remove)         [ "$#" -ge 1 ] || die "usage: worktree.sh remove <task> [--pr <num>|--ephemeral]"; cmd_remove "$@" ;;
  prune)          cmd_prune ;;
  clean)          cmd_clean "$@" ;;
  help | -h | --help) usage ;;
  "")             usage; exit 1 ;;
  *)              die "unknown command: ${cmd} (see: worktree.sh help)" ;;
esac
