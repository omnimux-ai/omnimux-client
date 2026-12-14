#!/usr/bin/env node
/**
 * scripts/verify-silent-catch.mjs
 * 静默吞错存量扫描与增量阻断门禁（Issue #3233 / #875）
 *
 * 合同：docs/contracts/hub.md § channels、docs/contracts/anti-agent-fake-completion-guard.md
 * 规格：specs/silent-catch-gate-3233.spec.md
 *
 * 口径（本脚本自报数即唯一基线）：
 *   SC1 empty-catch        catch 体内没有任何语句、也没有注释（确证形态，含跨行）
 *   SC2 comment-only-catch catch 体内只有注释、没有任何可执行语句（确证形态）
 *   SC3 untraced-catch     catch 体内有语句，但不抛错、不记日志、不上报（疑似形态）
 *
 * 用法：
 *   node scripts/verify-silent-catch.mjs                           全量存量扫描（告警档）
 *   node scripts/verify-silent-catch.mjs --json                    全量机器可读输出
 *   node scripts/verify-silent-catch.mjs --quiet                   全量仅统计摘要
 *   node scripts/verify-silent-catch.mjs --diff --base <ref> [--head <ref>] [--json] [--quiet]
 *
 * 退出码：
 *   全量模式：0 告警档（含发现存量吞错）｜1 僵尸豁免条目｜2 豁免清单配置错误
 *   --diff 模式：0 零新增确证 SC1/SC2 且无僵尸豁免｜1 新增确证 SC1/SC2 或僵尸豁免｜2 参数/Git/豁免清单配置错误
 */

import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import {
  ALLOWLIST_FILENAME,
  CALIBER_NOTE,
  DEFINITE_RULES,
  RULES,
  SCOPE_NOTE,
  VENDOR_PREFIXES,
  evaluate,
  findCatchClauses,
  findRepoRoot,
  isScannableSource,
  listScanTargets,
  loadAllowlist,
  maskSource,
  pluginOf,
  scanContent,
} from './lib/silent-catch-core.mjs'
import { newSilentCatchHits } from './lib/silent-catch-delta.mjs'

export {
  ALLOWLIST_FILENAME,
  CALIBER_NOTE,
  DEFINITE_RULES,
  RULES,
  SCOPE_NOTE,
  evaluate,
  findCatchClauses,
  findRepoRoot,
  isScannableSource,
  listScanTargets,
  loadAllowlist,
  maskSource,
  pluginOf,
  scanContent,
}

/* ------------------------------------------------------------------ 报告 */

export function formatReport(result, { scannedFiles, quiet }) {
  const { violations, allowed, staleEntries, byRule, byPlugin, byPluginRule, byCaliber, byBinding, total } =
    result
  const lines = []

  lines.push('🔎 verify-silent-catch：静默吞错存量扫描（告警档，恒以成功状态退出，不阻断交付）')
  lines.push(`   口径：${CALIBER_NOTE}`)
  lines.push(
    `   范围：${SCOPE_NOTE}；已排除 node_modules、lib、测试与夹具目录、${VENDOR_PREFIXES[0]}**`,
  )

  if (scannedFiles === 0) {
    lines.push('   ⚠️ 本次没有扫描到任何文件（范围为空），不能据此认为通过。')
  }

  const definite = (byRule.SC1 || 0) + (byRule.SC2 || 0)
  const suspected = byRule.SC3 || 0
  lines.push(
    `   扫描 ${scannedFiles} 个文件，命中 ${total} 处（确证 SC1+SC2 ${definite} 处 ｜ 疑似 SC3 ${suspected} 处）`,
  )
  lines.push(
    `   其中 SC1 空 catch ${byRule.SC1 || 0} 处 ｜ SC2 仅注释 catch ${byRule.SC2 || 0} 处 ｜ SC3 有语句无痕迹 ${suspected} 处`,
  )
  lines.push(
    `   口径对照·单行（catch 与收尾 } 同行）：SC1 空 catch ${byCaliber.singleLineSc1} 处 ｜ 确证 SC1+SC2 ${byCaliber.singleLineDefinite} 处 ｜ ` +
      `全部 ${byCaliber.singleLine} 处；跨行 ${byCaliber.multiLine} 处（本脚本含跨行，历史基线 279 处为单行口径）`,
  )
  lines.push(
    `   绑定形态：catch {}（可选绑定）${byBinding.withoutBinding} 处 ｜ catch (e) {}（带括号）${byBinding.withBinding} 处`,
  )

  const plugins = Object.keys(byPlugin).sort()
  if (plugins.length > 0) {
    lines.push('   按插件统计（合计 ｜ 确证 SC1+SC2 ｜ 疑似 SC3）：')
    for (const plugin of plugins) {
      const per = byPluginRule[plugin] || {}
      const def = (per.SC1 || 0) + (per.SC2 || 0)
      lines.push(`     ${plugin.padEnd(26)} ${String(byPlugin[plugin]).padStart(5)} ｜ ${String(def).padStart(4)} ｜ ${String(per.SC3 || 0).padStart(4)}`)
    }
  }

  if (staleEntries.length > 0) {
    lines.push(`❌ 僵尸豁免 ${staleEntries.length} 条（对应代码已修好或已不存在，必须删除）：`)
    for (const { entry } of staleEntries) {
      lines.push(`   · ${entry.rule} ${entry.path}:${entry.line}`)
    }
  }

  if (allowed.length > 0) {
    lines.push(`ℹ️ 已豁免 ${allowed.length} 处（每条须带理由，修好后必须删除豁免，否则门禁报僵尸豁免）：`)
    for (const a of allowed) {
      lines.push(`   · [${a.rule} ${RULES[a.rule]}] ${a.path}:${a.line} ← ${a.reason}`)
    }
  }

  if (violations.length > 0 && !quiet) {
    lines.push(`   清单（${violations.length} 处，按插件、按行号；{rule, path, line}）：`)
    for (const plugin of plugins) {
      const rows = violations
        .filter((v) => pluginOf(v.path) === plugin)
        .sort((a, b) => (a.path === b.path ? a.line - b.line : a.path < b.path ? -1 : 1))
      if (rows.length === 0) continue
      lines.push(`   ## ${plugin}（${rows.length} 处）`)
      for (const v of rows) {
        lines.push(`   · [${v.rule} ${RULES[v.rule]}] ${v.path}:${v.line}  ${v.detail}`)
      }
    }
  } else if (violations.length > 0) {
    lines.push(`   已发现 ${violations.length} 处存量吞错点（--quiet：不打印逐条清单）`)
  }

  if (total === 0 && staleEntries.length === 0) {
    lines.push('✅ verify-silent-catch：扫描范围内没有发现吞错点')
  } else if (staleEntries.length === 0) {
    lines.push(
      '   ⚠️ 告警档：以上为存量吞错点，不阻塞交付。治理方向是「先测量、后阻断」——' +
        '修好的位置必须同步删除豁免条目，基线数字只能下降。',
    )
  }
  return lines.join('\n')
}

/* ------------------------------------------------------------------ Diff 模式 */

function parseCliArgs(argv) {
  const opts = { json: false, quiet: false, diff: false, base: '', head: '', error: null }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--json') {
      opts.json = true
    } else if (arg === '--quiet') {
      opts.quiet = true
    } else if (arg === '--diff') {
      opts.diff = true
    } else if (arg === '--base') {
      const val = argv[++i]
      if (!val || val.startsWith('-')) {
        opts.error = 'missing value for --base'
        return opts
      }
      opts.base = val
    } else if (arg.startsWith('--base=')) {
      opts.base = arg.slice('--base='.length)
      if (!opts.base) {
        opts.error = 'missing value for --base'
        return opts
      }
    } else if (arg === '--head') {
      const val = argv[++i]
      if (!val || val.startsWith('-')) {
        opts.error = 'missing value for --head'
        return opts
      }
      opts.head = val
    } else if (arg.startsWith('--head=')) {
      opts.head = arg.slice('--head='.length)
      if (!opts.head) {
        opts.error = 'missing value for --head'
        return opts
      }
    } else if (arg.startsWith('-')) {
      opts.error = `unknown option: ${arg}`
      return opts
    }
  }
  if (opts.diff && !opts.base) {
    opts.error = '--diff requires --base <ref>'
  }
  return opts
}

function runGit(root, args) {
  const result = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
  if (result.error) {
    return { ok: false, stdout: '', message: result.error.message }
  }
  if (result.status !== 0) {
    return { ok: false, stdout: '', message: (result.stderr || '').trim() || `git ${args[0]} failed` }
  }
  return { ok: true, stdout: String(result.stdout || ''), message: '' }
}

function resolveComparisonBase(root, base, head) {
  if (!runGit(root, ['rev-parse', '--verify', `${base}^{commit}`]).ok) {
    return { ok: false, sha: '', error: `invalid base ref: ${base}` }
  }
  const target = head || 'HEAD'
  if (!runGit(root, ['rev-parse', '--verify', `${target}^{commit}`]).ok) {
    return { ok: false, sha: '', error: `invalid ${head ? 'head' : 'HEAD'} ref: ${target}` }
  }
  const mergeBase = runGit(root, ['merge-base', base, target])
  if (!mergeBase.ok || !mergeBase.stdout.trim()) {
    return { ok: false, sha: '', error: `cannot resolve merge-base between ${base} and ${target}` }
  }
  return { ok: true, sha: mergeBase.stdout.trim(), error: null }
}

function collectDiffChangedFiles(root, comparisonBase, head) {
  if (head) {
    const diff = runGit(root, ['diff', '--name-only', '--diff-filter=ACMR', comparisonBase, head])
    if (!diff.ok) return { ok: false, files: [], error: diff.message }
    return {
      ok: true,
      files: diff.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean),
      error: null,
    }
  }
  const diff = runGit(root, ['diff', '--name-only', '--diff-filter=ACMR', comparisonBase])
  if (!diff.ok) return { ok: false, files: [], error: diff.message }
  const untracked = runGit(root, ['ls-files', '--others', '--exclude-standard'])
  if (!untracked.ok) return { ok: false, files: [], error: untracked.message }
  const combined = [
    ...diff.stdout.split(/\r?\n/),
    ...untracked.stdout.split(/\r?\n/),
  ].map((line) => line.trim()).filter(Boolean)
  return { ok: true, files: [...new Set(combined)], error: null }
}

function runDiffMode(root, opts, allowlist, hasPlugins) {
  const resolved = resolveComparisonBase(root, opts.base, opts.head)
  const changed = resolved.ok
    ? collectDiffChangedFiles(root, resolved.sha, opts.head)
    : { ok: false, files: [], error: resolved.error }
  if (!changed.ok) {
    if (opts.json) {
      process.stdout.write(
        `${JSON.stringify({ mode: 'diff', baseRef: opts.base, headRef: opts.head || null, scanned: 0, hits: [], suspected: [], staleEntries: [], error: changed.error }, null, 2)}\n`,
      )
    } else {
      process.stderr.write(`❌ verify-silent-catch --diff：${changed.error}\n`)
    }
    return 2
  }

  const delta = newSilentCatchHits(root, {
    baseRef: resolved.sha,
    headRef: opts.head || undefined,
    changedFiles: changed.files,
    maxFiles: Number.POSITIVE_INFINITY,
  })
  if (delta.error) {
    if (opts.json) {
      process.stdout.write(
        `${JSON.stringify({ mode: 'diff', baseRef: delta.baseRef, headRef: opts.head || null, scanned: delta.scanned, hits: delta.hits, suspected: delta.suspected, staleEntries: [], error: delta.error }, null, 2)}\n`,
      )
    } else {
      process.stderr.write(`❌ verify-silent-catch --diff：${delta.error}\n`)
    }
    return 2
  }

  let staleEntries = []
  if (hasPlugins) {
    const files = readSources(root, listScanTargets(root))
    staleEntries = evaluate(files, allowlist).staleEntries.map((s) => s.entry)
  }

  const baseLabel = delta.baseRef === opts.base
    ? opts.base
    : `${delta.baseRef.slice(0, 12)} (merge-base of ${opts.base})`

  if (opts.json) {
    process.stdout.write(
      `${JSON.stringify(
        {
          mode: 'diff',
          baseRef: delta.baseRef,
          headRef: opts.head || null,
          scanned: delta.scanned,
          hits: delta.hits,
          suspected: delta.suspected,
          staleEntries,
          error: null,
        },
        null,
        2,
      )}\n`,
    )
  } else {
    const lines = []
    if (delta.hits.length > 0) {
      lines.push(`❌ verify-silent-catch --diff：发现 ${delta.hits.length} 处净新增确证静默吞错（基线 ${baseLabel}）：`)
      for (const hit of delta.hits) {
        lines.push(`   · [${hit.rule} ${RULES[hit.rule]}] ${hit.path}:${hit.line}  ${hit.detail}`)
      }
      lines.push(`   请补齐错误处理/日志上报，或在 ${ALLOWLIST_FILENAME} 登记有理由的逐行豁免。`)
    }
    if (staleEntries.length > 0) {
      lines.push(`❌ 僵尸豁免 ${staleEntries.length} 条（对应代码已修好或已不存在，必须删除）：`)
      for (const entry of staleEntries) {
        lines.push(`   · ${entry.rule} ${entry.path}:${entry.line}`)
      }
    }
    if (!opts.quiet && delta.suspected.length > 0) {
      lines.push(`⚠️ verify-silent-catch --diff：发现 ${delta.suspected.length} 处疑似未追踪 SC3 catch（不阻断，建议核对日志）：`)
      for (const item of delta.suspected) {
        lines.push(`   · [${item.rule} ${RULES[item.rule]}] ${item.path}:${item.line}  ${item.detail}`)
      }
    } else if (opts.quiet && delta.suspected.length > 0) {
      lines.push(`⚠️ verify-silent-catch --diff：新增疑似 SC3 ${delta.suspected.length} 处（仅告警，不阻断）`)
    }
    if (delta.hits.length === 0 && staleEntries.length === 0) {
      lines.push(`✅ verify-silent-catch --diff：0 新增确证静默吞错（扫描 ${delta.scanned} 个改动文件，基线 ${baseLabel}）`)
    }
    process.stdout.write(`${lines.join('\n')}\n`)
  }

  if (delta.hits.length > 0 || staleEntries.length > 0) return 1
  return 0
}

/* ------------------------------------------------------------------ 主流程 */

function readSources(root, rels) {
  const files = []
  for (const rel of rels) {
    const abs = join(root, rel)
    if (!existsSync(abs)) continue
    files.push({ rel, content: readFileSync(abs, 'utf8') })
  }
  return files
}

export function main(argv = process.argv.slice(2)) {
  const opts = parseCliArgs(argv)
  if (opts.error) {
    process.stderr.write(`❌ verify-silent-catch：${opts.error}\n`)
    return 2
  }

  const root = findRepoRoot(process.cwd())

  // 豁免清单先校验：配置坏了必须在任何早退之前报出来。
  const allowlist = loadAllowlist(root)
  if (allowlist.errors.length > 0) {
    process.stderr.write(
      `❌ ${ALLOWLIST_FILENAME} 配置错误：\n${allowlist.errors.map((e) => `   · ${e}`).join('\n')}\n`,
    )
    return 2
  }

  const pluginsDir = join(root, 'plugins')
  const hasPlugins = existsSync(pluginsDir) && statSync(pluginsDir).isDirectory()

  if (opts.diff) {
    return runDiffMode(root, opts, allowlist, hasPlugins)
  }

  if (!hasPlugins) {
    // 缺少 plugins/ 目录：以成功状态退出并说明未扫描，不谎报 PASS。
    const message = `ℹ️ verify-silent-catch：未发现 ${join(root, 'plugins')}，本次未扫描（这不代表通过）。`
    if (opts.json) {
      process.stdout.write(`${JSON.stringify({ scanned: 0, skipped: 'plugins/ 目录不存在', total: 0 }, null, 2)}\n`)
    } else {
      process.stdout.write(`${message}\n`)
    }
    return 0
  }

  const rels = listScanTargets(root)
  const files = readSources(root, rels)
  const result = evaluate(files, allowlist)

  if (opts.json) {
    process.stdout.write(
      `${JSON.stringify(
        {
          scope: SCOPE_NOTE,
          caliber: CALIBER_NOTE,
          scanned: files.length,
          total: result.total,
          byRule: result.byRule,
          byCaliber: result.byCaliber,
          byBinding: result.byBinding,
          byPlugin: result.byPlugin,
          byPluginRule: result.byPluginRule,
          violations: result.violations,
          allowed: result.allowed,
          staleEntries: result.staleEntries.map((s) => s.entry),
        },
        null,
        2,
      )}\n`,
    )
  } else {
    process.stdout.write(`${formatReport(result, { scannedFiles: files.length, quiet: opts.quiet })}\n`)
  }

  if (result.staleEntries.length > 0) return 1
  return 0
}

const isMain = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(resolve(process.argv[1])).href

if (isMain) {
  process.exitCode = main()
}
