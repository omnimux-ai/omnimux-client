/** worktree 交付清理与巡检（Issues #3820、#3829）。 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'

const source = readFileSync(new URL('./worktree.sh', import.meta.url), 'utf8')

describe('worktree.sh 清理路径 (#3820)', () => {
  it('交付和失败回收都服从 Git 的普通删除检查', () => {
    assert.match(source, /worktree remove -- "\$\{wt\}"/)
    assert.match(source, /branch -d -- "\$\{branch\}"/)
    assert.doesNotMatch(source, /branch -D\b|rm -rf|--force[^\n]*--force/)

    const start = source.indexOf('\nremove_verified_task_worktree() {')
    const end = source.indexOf('\ncmd_ship() {', start)
    assert.notEqual(start, -1, '必须能定位 remove_verified_task_worktree')
    assert.notEqual(end, -1, '必须能定位 cmd_ship')
    const verifiedRemove = source.slice(start, end)
    const outsideRemove = source.slice(0, start) + source.slice(end)
    assert.doesNotMatch(outsideRemove, /worktree remove[^\n]*--force/)
    assert.match(verifiedRemove, /CLEANUP_SUBMODULE_FORCE/)
    assert.match(verifiedRemove, /worktree_is_locked "\$\{wt\}"/)
    assert.match(verifiedRemove, /worktree remove --force -- "\$\{wt\}"/)
  })
})

describe('worktree.sh audit 判定 (#3820)', () => {
  it('注册了 audit 子命令', () => {
    assert.match(source, /^\s*audit\)\s+audit_worktrees/m, 'dispatcher 必须注册 audit')
    assert.match(source, /worktree\.sh audit/, 'usage 必须列出 audit')
  })

  it('只按 ahead=0 判可清理，ahead>0 一律保留', () => {
    assert.match(source, /rev-list --count "\$\{remote_branch\}\.\.\$\{branch\}"/, '必须用 rev-list 计数判 ahead')
    assert.match(source, /\[ "\$\{ahead\}" = "0" \]/, '可清理必须要求 ahead=0')
    assert.match(source, /保留：ahead=/, 'ahead>0 必须标为保留')
  })

  it('不把当前所在 worktree 判成可清理', () => {
    assert.match(source, /这是当前所在 worktree/, '必须显式保护当前所在 worktree')
  })

  it('扫描主检出的 .worktrees 而非当前 worktree 自己的', () => {
    assert.match(source, /PRIMARY_WT_DIR/, '必须解析主检出 .worktrees 目录')
    assert.match(source, /for wt in "\$\{PRIMARY_WT_DIR\}"/, '巡检必须遍历主检出 .worktrees')
  })
})

describe('audit 不误判未提交改动 (#3829)', () => {
  it('用与清理相同的状态检查识别暂存、未跟踪和子模块改动', () => {
    assert.match(source, /status="\$\(cleanup_worktree_status "\$\{wt\}"\)"/)
    assert.match(source, /status --porcelain --untracked-files=normal --ignore-submodules=none/)
    assert.match(source, /保留：无法读取工作树状态/)
    assert.match(source, /保留：有未提交改动/)
  })
})
