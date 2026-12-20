#!/usr/bin/env node
/**
 * scripts/scan-ui-gates.mjs
 * UI01~UI12 Static Scanner for OmniMux UI Design Guidelines
 * Contract: DESIGN.md (L1), docs/contracts/ui-design-guidelines.md, Issue #20
 *
 * Delegates all UI01~UI12 rule evaluation to guard-ui-rules.mjs (single engine SSOT).
 * UI01~UI07, UI10, UI12 FATAL 违规导致 process.exit(1) 阻断 CI 与构建；UI08/UI09 为告警。
 */

import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  findUi12Violations,
  inspectUICode,
  isExemptUIPath,
} from './guard-ui-rules.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..')
const PLUGINS_DIR = process.env.OMNIMUX_PLUGINS_DIR || join(REPO_ROOT, 'plugins')

function isExempt(filePath) {
  const relToPlugins = process.env.OMNIMUX_PLUGINS_DIR
    ? relative(PLUGINS_DIR, filePath)
    : ''
  const rel = relToPlugins && !relToPlugins.startsWith('..')
    ? relToPlugins
    : relative(REPO_ROOT, filePath)
  return isExemptUIPath(rel)
}

function walkFiles(dir, exts = ['.jsx', '.tsx', '.js', '.ts']) {
  const results = []
  if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) return results
  const entries = readdirSync(dir, { withFileTypes: true })
  for (const entry of entries) {
    const fullPath = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'lib' || entry.name === '.git') continue
      results.push(...walkFiles(fullPath, exts))
    } else if (entry.isFile()) {
      if (exts.some((ext) => entry.name.endsWith(ext)) && !isExempt(fullPath)) {
        results.push(fullPath)
      }
    }
  }
  return results
}

const errors = []
const warnings = []

function displayRelPath(file) {
  if (process.env.OMNIMUX_PLUGINS_DIR) {
    const rel = relative(PLUGINS_DIR, file)
    if (!rel.startsWith('..')) return rel.replace(/\\/g, '/')
  }
  return relative(REPO_ROOT, file).replace(/\\/g, '/')
}

function reportError(code, file, line, msg) {
  errors.push(`[${code}] ${displayRelPath(file)}:${line} ${msg}`)
}

function reportWarn(code, file, line, msg) {
  warnings.push(`[${code}] ${displayRelPath(file)}:${line} ${msg}`)
}

/**
 * Collect UI12 violations for a single source text (delegates to guard-ui-rules.mjs SSOT).
 * @param {string} content
 * @param {string} [filePath]
 * @returns {string[]}
 */
export function collectUi12Violations(content, filePath = 'fixture.jsx') {
  return findUi12Violations(content, { requireDshUiKitImport: true })
    .map((v) => `[${v.ruleCode}] ${filePath}:${v.lineNum} ${v.message}`)
}

// 1. Collect all client files across plugins (plus shared packages when scanning repo default)
const clientFiles = []
try {
  const pluginDirs = readdirSync(PLUGINS_DIR, { withFileTypes: true })
  for (const p of pluginDirs) {
    if (!p.isDirectory()) continue
    const clientDir = join(PLUGINS_DIR, p.name, 'src', 'client')
    if (statSync(clientDir, { throwIfNoEntry: false })?.isDirectory()) {
      clientFiles.push(...walkFiles(clientDir))
    }
  }
  if (!process.env.OMNIMUX_PLUGINS_DIR) {
    const sharedClientDir = join(REPO_ROOT, 'packages', 'client-shared', 'src')
    if (statSync(sharedClientDir, { throwIfNoEntry: false })?.isDirectory()) {
      clientFiles.push(...walkFiles(sharedClientDir))
    }
  }
} catch {}

for (const file of clientFiles) {
  const content = readFileSync(file, 'utf8')
  const violations = inspectUICode(content, file, 0, {
    includeWarnings: true,
    includeUi11: false,
    requireDshUiKitImport: true,
  })
  for (const v of violations) {
    if (v.severity === 'warn') {
      reportWarn(v.ruleCode, file, v.lineNum, v.message)
    } else {
      reportError(v.ruleCode, file, v.lineNum, v.message)
    }
  }
}

const isMain = Boolean(process.argv[1]) && resolve(process.argv[1]) === fileURLToPath(import.meta.url)

// 按规则码汇总，避免 WARN 截断掩盖真实违规量
function summarize(list) {
  const byCode = new Map()
  for (const item of list) {
    const code = item.match(/^\[(UI\d+)\]/)?.[1] ?? 'OTHER'
    byCode.set(code, (byCode.get(code) ?? 0) + 1)
  }
  return [...byCode.entries()].sort((a, b) => a[0].localeCompare(b[0]))
}

if (isMain) {
  console.log('== OmniMux UI01~UI12 规范静态门禁扫描 ==')
  console.log(`扫描完成：共分析 ${clientFiles.length} 个客户端视图源文件。`)

  if (warnings.length > 0) {
    console.log(`\n⚠ 发现 ${warnings.length} 处 UI 建议项 (WARN):`)
    for (const [code, n] of summarize(warnings)) console.log(`  ${code}: ${n} 处`)
    const WARN_PREVIEW = Number(process.env.OMNIMUX_UI_WARN_PREVIEW ?? 10)
    console.log(`  --- 明细预览 (前 ${WARN_PREVIEW} 条，全量设置 OMNIMUX_UI_WARN_PREVIEW=0 关闭预览) ---`)
    warnings.slice(0, WARN_PREVIEW).forEach((w) => console.log(`    ${w}`))
  }

  if (errors.length > 0) {
    console.log(`\n✗ 发现 ${errors.length} 处严重违规 (FAIL):`)
    for (const [code, n] of summarize(errors)) console.log(`  ${code}: ${n} 处`)
    errors.forEach((e) => console.log(`    ${e}`))
    console.log('\n📖 必读文档：请阅读项目根目录 [DESIGN.md](DESIGN.md)（§2 Token 单一真源、§3 色彩与动态强调色、§4.2 L1/L2 材质分层、§5.2 八档字阶规范、§6.2 双轨圆角体系、§6.3 控件基准高）')
    console.log('👉 修复指引：原生控件改用 dsh-ui-kit，硬编码色值改用 var(--dsw-alias-*)，特化场景使用 // exempt-ui0* 显式豁免。')
    process.exit(1)
  } else {
    console.log('✓ UI01~UI12 静态扫描全部合规（0 违规拦截）。')
    process.exit(0)
  }
}
