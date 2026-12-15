#!/usr/bin/env node
/**
 * scripts/verify-decision-research.mjs
 *
 * 重大决策对标调研确定性 CI 门禁：
 * 1. 基于提交范围的路径变更、新增目录与 package.json 运行时依赖对比判定触发级别
 *    （L1 放行 / L2-Light / L2-Heavy，区分可豁免与不可豁免高危路径）；
 * 2. 校验 specs/*.md 中「开源对标与方案决策」区块的元数据、固定版本、具体证据链接、
 *    四档证据等级、备选方案基线表、证伪条件及公开仓边界，防止空话、占位符与历史复用；
 * 3. 支持 --warn-only 灰度运行模式与 merge_group 单 PR 基线切换。
 *
 * 用法：
 *   node scripts/verify-decision-research.mjs [root] [base] [--head <ref>] [--pr-title <title>] [--labels <a,b>] [--warn-only] [--json]
 */

import { execFileSync, spawnSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export const DECISION_RESEARCH_SECTION = '开源对标与方案决策'
export const NO_RESEARCH_SECTION = '免调研声明'
export const NO_RESEARCH_TRAILER = 'No-Research-Reason'
export const MIN_WAIVER_CHARS = 20
export const MIN_BOUNDARY_CHARS = 10

export const VALID_DECISION_LEVELS = ['L2-Light', 'L2-Heavy']
export const VALID_DECISION_TYPES = [
  'architecture',
  'contract',
  'dependency',
  'security',
  'ux-paradigm',
  'workflow',
]
export const VALID_EVIDENCE_GRADES = [
  'source-read',
  'local-run',
  'official-doc',
  'issue-postmortem',
]

const BENCHMARKS_SUBSECTION_ALTERNATIVES = '备选方案与权衡'
const BENCHMARKS_SUBSECTION_FALSIFIER = '证伪条件与最小验证'

const SPEC_PATH_RE = /^specs\/.*\.md$/
const FIXTURE_OR_SNAPSHOT_RE = /(?:^|\/)(?:fixtures?|mocks?|test-fixtures|__snapshots__)(?:\/|$)|\.(?:fixture|mock)\.[^/]+$/i
const BUILD_ARTIFACT_RE = /^(?:app\/[^/]+|plugins\/(?:plugins|packages)\/[^/]+)\/(?:lib|dist|build|coverage)\/|(?:^|\/)node_modules(?:\/|$)/i
const PLUGIN_BUSINESS_SRC_RE = /^plugins\/(?:plugins\/[^/]+\/(?:.*\/)?(?:extension\/)?src|packages\/[^/]+\/(?:.*\/)?src)\//

const MAJOR_LABELS = new Set(['major-decision', 'type:arch', 'architecture', 'adr-required'])
const LIGHT_LABELS = new Set(['decision:light', 'l2-light'])

const FLOATING_REF_RE = /^(?:main|master|head|latest|dev|develop|trunk|current|current-main)$/i
const PINNED_REF_RE = /(?:[0-9a-f]{7,40}|\d{4}-\d{2}-\d{2}|\bv?\d+\.\d+(?:\.\d+)*(?:-[\w.]+)?)/i
const FLOATING_GITHUB_URL_RE = /https?:\/\/github\.com\/[^/\s]+\/[^/\s]+\/(?:blob|tree)\/(?:main|master)\//i
const ANCHOR_REF_RE = /(?:https?:\/\/[^\s<>()]+|#[1-9]\d*|[^\s]+\/(?:[^\s/]+\/)*[^\s/]+\.[a-z0-9]{1,8}(?::\d+)?|[^\s/]+\/[^\s/]+\/[^\s]+|\b[a-z0-9_.-]+\.[a-z0-9]{1,8}(?::\d+)?)/i
const BASELINE_ROW_RE = /现状|基线|最小改动|保持|baseline|status\s*quo/i
const TEMPLATE_ANGLE_PLACEHOLDER_RE = /^<[^<>]{1,60}>\s*[。.]?$|<(?:说明|项目名|owner\/repo|40位|commit\s*SHA|具体|实际|明确|目标|出现|何种|推翻|最小|确认|不少于|模块|要解决|吸收|拒绝|可选|失效|如\s*MIT|填写)[^<>]*>/i
const PLACEHOLDER_RE = /^(?:todo|tbd|n\/a|(?:待|未)(?:填(?:写)?|补(?:充)?|测(?:试)?|验证|定)|不适用|无|略|说明|项目名|放弃\s*\/\s*采用)\s*[。.]?$/i
const HOME_PATH_RE = /(?<![\w./\\-])(?:file:\/\/)?(?:\/(?:Users|home)\/|[a-z]:[\\/]+Users[\\/]+)([a-z0-9_][\w.@%+\-]*)(?=[\\/"`'\s)]|$)/i

const INLINE_CODE_PATTERN = /(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)/.source
const CODE_OR_HTML_COMMENT = new RegExp(`${INLINE_CODE_PATTERN}|<!--.*?(?:-->|$)`, 'g')
const SUB_HEADING_RE = /^###\s+(.+?)\s*#*\s*$/
const FIELD_LINE_RE = /^-\s+(?:\*\*([^*]+)\*\*|([^:：]+?))\s*[:：]\s*(.*)$/

function normalizeRelPath(value) {
  return String(value ?? '').replace(/\\/g, '/').replace(/^\.\//, '')
}

function nonWhitespaceLength(text) {
  return String(text ?? '').replace(/\s+/g, '').length
}

function unformatValue(value = '') {
  return String(value ?? '').replace(/^[`*_~]+|[`*_~]+$/g, '').trim()
}

function isPlaceholderValue(value) {
  const cleaned = unformatValue(value)
  if (!cleaned || !/[\p{L}\p{N}]/u.test(cleaned)) return true
  if (TEMPLATE_ANGLE_PLACEHOLDER_RE.test(cleaned)) return true
  return PLACEHOLDER_RE.test(cleaned)
}

export function isTestFilePath(filePath) {
  const rel = normalizeRelPath(filePath)
  if (!rel || /\.md$/i.test(rel) || FIXTURE_OR_SNAPSHOT_RE.test(rel)) return false
  if (/\.(?:type-)?(?:test|spec)\.[cm]?[jt]sx?$/i.test(rel)) return true
  if (/\.(?:test|spec)\.py$/i.test(rel)) return true
  if (/(?:^|\/)(?:tests?|__tests__|e2e)\/.+\.[cm]?[jt]sx?$/i.test(rel)) return true
  if (/^(?:(?:app|plugins)\/)?scripts\/test-[^/]+\.[cm]?[jt]s$/.test(rel)) return true
  return false
}

export function isPluginBusinessSrcPath(filePath) {
  const rel = normalizeRelPath(filePath)
  if (!rel || isTestFilePath(rel) || FIXTURE_OR_SNAPSHOT_RE.test(rel) || BUILD_ARTIFACT_RE.test(rel)) {
    return false
  }
  return PLUGIN_BUSINESS_SRC_RE.test(rel)
}

function parseSemverMajor(spec) {
  const raw = String(spec ?? '').trim()
  if (!raw) return ''
  const match = /^(?:\^|~|>=?|<=?|=)?\s*v?(\d+)(?:\.(\d+)(?:\.(\d+))?)?(?:[-+].*)?$/i.exec(raw)
  if (match) {
    if (match[1] === '0' && match[2] === '0' && match[3] !== undefined) return `major:0.0.${match[3]}`
    return match[1] === '0' && match[2] !== undefined ? `major:0.${match[2]}` : `major:${match[1]}`
  }
  return `raw:${raw}`
}

/**
 * 对比 package.json 前后文本，判定运行时依赖（dependencies / peerDependencies）
 * 是否存在新增、删除、替换或跨主版本升级；忽略 scripts / devDependencies 等非运行时字段。
 */
export function detectPackageJsonRuntimeDepChange(beforeText, afterText) {
  let beforeObj = {}
  let afterObj = {}
  if (String(beforeText ?? '').trim()) {
    try {
      beforeObj = JSON.parse(beforeText)
    } catch (error) {
      return { changed: true, reasons: [`变更前 package.json 解析失败：${error.message}`] }
    }
  }
  if (String(afterText ?? '').trim()) {
    try {
      afterObj = JSON.parse(afterText)
    } catch (error) {
      return { changed: true, reasons: [`变更后 package.json 解析失败：${error.message}`] }
    }
  }

  const reasons = []
  for (const section of ['dependencies', 'peerDependencies']) {
    const prev = beforeObj?.[section] && typeof beforeObj[section] === 'object' ? beforeObj[section] : {}
    const next = afterObj?.[section] && typeof afterObj[section] === 'object' ? afterObj[section] : {}
    const names = new Set([...Object.keys(prev), ...Object.keys(next)])
    for (const pkg of [...names].sort()) {
      const hasPrev = Object.hasOwn(prev, pkg)
      const hasNext = Object.hasOwn(next, pkg)
      if (!hasPrev && hasNext) {
        reasons.push(`${section} 新增 ${pkg}@${next[pkg]}`)
      } else if (hasPrev && !hasNext) {
        reasons.push(`${section} 移除 ${pkg}`)
      } else if (parseSemverMajor(prev[pkg]) !== parseSemverMajor(next[pkg])) {
        reasons.push(`${section} 主版本或来源变更 ${pkg} (${prev[pkg]} -> ${next[pkg]})`)
      }
    }
  }
  return { changed: reasons.length > 0, reasons }
}

function hasSharedPackageExportChange(beforeText, afterText) {
  let beforeObj = {}
  let afterObj = {}
  try {
    if (String(beforeText ?? '').trim()) beforeObj = JSON.parse(beforeText)
    if (String(afterText ?? '').trim()) afterObj = JSON.parse(afterText)
  } catch (error) {
    return error instanceof SyntaxError
  }
  return ['exports', 'main', 'module', 'types', 'typings'].some(
    field => JSON.stringify(beforeObj?.[field] ?? null) !== JSON.stringify(afterObj?.[field] ?? null),
  )
}

function matchesPublicContractSrc(path) {
  if (isTestFilePath(path) || FIXTURE_OR_SNAPSHOT_RE.test(path) || BUILD_ARTIFACT_RE.test(path)) return false
  if (/^app\/(?:config|[^/]+\/docs\/schemas)\/.*\.schema\.json$/.test(path)) return true
  if (/^plugins\/packages\/[^/]+\/(?:types|src)\/.*\.d\.[cm]?ts$/.test(path)) return true
  if (/^plugins\/packages\/[^/]+\/src\/(?:.*\/)?(?:index|types?|contracts?|protocol|schemas?)(?:\.d)?\.[cm]?[jt]sx?$/.test(path)) {
    return true
  }
  if (/^plugins\/packages\/[^/]+\/src\/(?:.*[-_/])?(?:contracts?|protocol|schemas?|types?)(?=[-_.]).*(?:\.d)?\.[cm]?[jt]sx?$/.test(path)) {
    return true
  }
  if (/^(?:plugins\/plugins|app)\/[^/]+\/(?:extension\/)?src\/(?:.*\/)?contracts?\/.*(?:\.d)?\.[cm]?[jt]sx?$/.test(path)) {
    return true
  }
  return /^(?:plugins\/plugins|app)\/[^/]+\/(?:extension\/)?src\/(?:.*[-_/])?(?:protocol|ipc|preload|schemas?|contracts?)(?=[-_.]).*(?:\.d)?\.[cm]?[jt]sx?$/.test(path)
}

function matchesSecurityBoundary(path) {
  if (isTestFilePath(path) || FIXTURE_OR_SNAPSHOT_RE.test(path) || BUILD_ARTIFACT_RE.test(path)) return false
  if (/^\.github\/workflows\/[^/]+\.ya?ml$/.test(path)) return true
  if (/^scripts\/(?:verify-public-boundaries|verify-packaged-plugins|desktop-patch-audit|bundle-lock|workspace-check)\.mjs$/.test(path)) {
    return true
  }
  if (/^app\/scripts\/(?:build-plugin-index|verify-plugin-index|build-plugin-provenance|build-release-metadata|sign-release-manifest|r2-dist-sync|verify-version-advance|plugin-tiers|retired-runtime-versions|agents-anywhere-release-policy|verify-desktop-golden-policy|stage-.*|package-.*|notarize.*|release.*|prepare-.*|upload-.*)\.mjs$/.test(path)) {
    return true
  }
  if (/^app\/dsh-desktop-next\/scripts\/(?:before-build|electron-builder-environment|mac-runtime|mac-signing-probe|mac-universal|package(?:-.*)?|packaged-payload|packaging-.*|prepare-.*|release-.*|runtime-file-policy|sign-.*|verify-electron-fuses|verify-fuses|verify-mac-.*|verify-packaged.*|verify-win-installer|verify-protocol|verify-safe-cleanup|windows-.*)\.[cm]?[jt]s$/.test(path)) {
    return true
  }
  if (/^app\/dsh-community-market\/scripts\/(?:verify-package-exports|verify-client-loader|verify-client-externals|generate-contract-types)\.mjs$/.test(path)) {
    return true
  }
  if (/^plugins\/scripts\/(?:verify-decision-research|verify-fix-regression-test|guard-anti-cheat|guard-quality-loop|verify-publish-source|verify-plugin-boundaries|verify-product-baseline|authorization|publish-.*|release-.*)\.mjs$/.test(path)) {
    return true
  }
  if (path === 'plugins/scripts/agent-tools-suite/security-guard.mjs') return true
  if (!/^(?:app|plugins\/(?:plugins|packages))\/[^/]+\/(?:.*\/)?src\/.*\.[cm]?[jt]sx?$/.test(path)) return false
  return /(?:^|[-_/])(?:ssrf|url[-_]?guard|url[-_]?policy|auth|authorization|sandbox|security|security[-_]?guard|pairing[-_]?routes|request[-_]?authority)(?:[-_./]|$)/i.test(path)
}

function isRuntimePackageJsonPath(path) {
  return /^(?:package\.json|(?:plugins|app)\/package\.json|(?:app|plugins\/(?:plugins|packages))\/[^/]+(?:\/[^/]+)?\/package\.json)$/.test(path)
}

/**
 * 按触发分级矩阵判定变更集合所属的决策级别（L1 / L2-Light / L2-Heavy）及是否允许显式豁免。
 */
export function classifyDecisionTriggers({
  changes = [],
  baseDirExists = () => true,
  readBaseBlob = () => '',
  readHeadBlob = () => '',
  labels = [],
} = {}) {
  const newPackageFiles = []
  const publicContractFiles = []
  const securityCiFiles = []
  const runtimeDepFiles = []
  const runtimeDepReasons = []
  const appTouchFiles = []
  const pluginTouchFiles = []

  for (const change of changes) {
    const path = normalizeRelPath(change.path)
    const oldPath = normalizeRelPath(change.oldPath)
    const status = String(change.status ?? '')
    const candidates = status.startsWith('R') ? [path, oldPath] : [path]

    if (status !== 'D') {
      const pkgDirMatch = /^(plugins\/(?:plugins|packages)\/[^/]+)\//.exec(path)
      if (pkgDirMatch && !baseDirExists(pkgDirMatch[1])) {
        newPackageFiles.push(path)
      }
      const appDirMatch = /^(app\/[^/]+)\/(?:package\.json|src\/)/.exec(path)
      if (appDirMatch && appDirMatch[1] !== 'app/scripts' && !baseDirExists(appDirMatch[1])) {
        newPackageFiles.push(path)
      }
    }

    if (candidates.some(item => /^plugins\/docs\/contracts\//.test(item))) {
      const before = status === 'A' ? '' : readBaseBlob(oldPath)
      const after = status === 'D' ? '' : readHeadBlob(path)
      if (before.trim() !== after.trim()) publicContractFiles.push(path)
    } else if (/^plugins\/packages\/[^/]+\/package\.json$/.test(path)) {
      const before = status === 'A' ? '' : readBaseBlob(oldPath)
      const after = status === 'D' ? '' : readHeadBlob(path)
      if (hasSharedPackageExportChange(before, after)) publicContractFiles.push(path)
    } else if (candidates.some(matchesPublicContractSrc)) {
      publicContractFiles.push(path)
    }

    if (candidates.some(matchesSecurityBoundary)) {
      securityCiFiles.push(path)
    }

    if (isRuntimePackageJsonPath(path)) {
      const before = status === 'A' ? '' : readBaseBlob(oldPath)
      const after = status === 'D' ? '' : readHeadBlob(path)
      const depCheck = detectPackageJsonRuntimeDepChange(before, after)
      if (depCheck.changed) {
        runtimeDepFiles.push(path)
        runtimeDepReasons.push(...depCheck.reasons.map(reason => `${path}: ${reason}`))
      }
    }

    const activeSrcCandidate = status === 'D' ? oldPath : path
    if (!isTestFilePath(activeSrcCandidate) && !FIXTURE_OR_SNAPSHOT_RE.test(activeSrcCandidate) && !BUILD_ARTIFACT_RE.test(activeSrcCandidate)) {
      if (/^app\/(?:[^/]+\/(?:src|scripts)|scripts)\//.test(activeSrcCandidate)) appTouchFiles.push(path)
      if (/^plugins\/(?:plugins|packages)\/[^/]+\/(?:.*\/)?(?:extension\/)?src\//.test(activeSrcCandidate)) pluginTouchFiles.push(path)
    }
  }

  const triggers = []
  const unique = items => [...new Set(items)].sort()

  if (newPackageFiles.length) {
    triggers.push({
      ruleId: 'new-package-or-plugin',
      level: 'L2-Heavy',
      waivable: false,
      reason: '新增插件、共享包或应用模块目录（不可豁免）',
      files: unique(newPackageFiles),
    })
  }
  if (publicContractFiles.length) {
    triggers.push({
      ruleId: 'public-contract-or-cross-pkg-api',
      level: 'L2-Heavy',
      waivable: false,
      reason: '修改公共契约文档、共享包导出接口或协议/Schema 源码（不可豁免）',
      files: unique(publicContractFiles),
    })
  }
  if (securityCiFiles.length) {
    triggers.push({
      ruleId: 'security-ci-or-release-boundary',
      level: 'L2-Heavy',
      waivable: false,
      reason: '修改安全守卫、鉴权/SSRF 边界、打包发布或 CI 门禁工作流（不可豁免）',
      files: unique(securityCiFiles),
    })
  }
  if (runtimeDepFiles.length) {
    triggers.push({
      ruleId: 'core-runtime-dependency',
      level: 'L2-Heavy',
      waivable: true,
      reason: `变更核心运行时依赖：${runtimeDepReasons.join('；')}`,
      files: unique(runtimeDepFiles),
    })
  }
  if (appTouchFiles.length && pluginTouchFiles.length) {
    triggers.push({
      ruleId: 'cross-subsystem-app-and-plugins',
      level: 'L2-Heavy',
      waivable: true,
      reason: '跨 app/ 与 plugins/ 联动修改非测试源码',
      files: unique([...appTouchFiles, ...pluginTouchFiles]),
    })
  }

  const normalizedLabels = labels.map(item => String(item ?? '').trim().toLowerCase()).filter(Boolean)
  const matchedMajorLabels = normalizedLabels.filter(label => MAJOR_LABELS.has(label))
  if (matchedMajorLabels.length) {
    triggers.push({
      ruleId: 'explicit-major-label',
      level: 'L2-Heavy',
      waivable: true,
      reason: `PR 标签标记重大决策：${matchedMajorLabels.join(', ')}`,
      files: [],
    })
  }

  const hasHeavy = triggers.some(item => item.level === 'L2-Heavy')
  const matchedLightLabels = normalizedLabels.filter(label => LIGHT_LABELS.has(label))
  if (!hasHeavy && matchedLightLabels.length) {
    triggers.push({
      ruleId: 'explicit-light-label',
      level: 'L2-Light',
      waivable: true,
      reason: `PR 标签标记模块内选型：${matchedLightLabels.join(', ')}`,
      files: [],
    })
  }

  const requiredLevel = hasHeavy ? 'L2-Heavy' : triggers.length ? 'L2-Light' : 'L1'
  const waivable = triggers.length === 0 ? true : triggers.every(item => item.waivable)
  return { requiredLevel, triggers, waivable }
}

function* specLines(markdown, visibleOnly) {
  let openFence = ''
  let inComment = false

  for (let line of String(markdown ?? '').split(/\r?\n/)) {
    if (visibleOnly && !openFence) {
      if (inComment) {
        const end = line.indexOf('-->')
        if (end < 0) continue
        line = line.slice(end + 3)
        inComment = false
      }
      line = line.replace(CODE_OR_HTML_COMMENT, (span, codeFence) => {
        if (codeFence) return span
        inComment = !span.endsWith('-->')
        return ''
      })
    }
    const fence = /^[ \t]{0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (openFence || fence) {
      if (!openFence) openFence = fence[1]
      else if (fence && fence[1].startsWith(openFence) && !fence[2].trim()) openFence = ''
      if (!visibleOnly) yield { line, code: true }
      continue
    }
    yield { line, code: false }
  }
}

function specSections(lines, headingName) {
  const sections = []
  let current = null
  for (const { line, code } of lines) {
    const heading = !code && /^(#{1,2})\s+(.+?)\s*#*\s*$/.exec(line)
    if (heading) {
      if (current) sections.push(current.join('\n'))
      const normalized = heading[2].replace(/[:：]\s*$/, '').trim()
      current = heading[1] === '##' && normalized === headingName ? [] : null
    } else if (current) {
      current.push(line)
    }
  }
  if (current) sections.push(current.join('\n'))
  return sections
}

export function extractSpecSection(markdown, headingName = NO_RESEARCH_SECTION, { visibleOnly = false } = {}) {
  const [section = ''] = specSections(specLines(markdown, visibleOnly), headingName)
  return visibleOnly ? section : section.trim()
}

function splitMarkdownTableRow(line) {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '')
  const cells = []
  let current = ''
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]
    if (ch === '\\' && trimmed[i + 1] === '|') {
      current += '|'
      i += 1
      continue
    }
    if (ch === '|') {
      cells.push(current.trim())
      current = ''
      continue
    }
    current += ch
  }
  cells.push(current.trim())
  return cells
}

function parseAlternativesTable(lines) {
  const tableLines = lines.map(line => line.trim()).filter(line => line.startsWith('|'))
  if (tableLines.length < 3) return { present: tableLines.length > 0, headers: [], rows: [] }
  const headers = splitMarkdownTableRow(tableLines[0])
  const separator = splitMarkdownTableRow(tableLines[1])
  const isSeparator = separator.length >= 2 && separator.every(cell => /^:?-{3,}:?$/.test(cell))
  if (!isSeparator) return { present: true, headers, rows: [] }
  const rows = tableLines.slice(2).map(splitMarkdownTableRow)
  return { present: true, headers, rows }
}

function parseFieldEntry(line) {
  const match = FIELD_LINE_RE.exec(line.trim())
  if (!match) return null
  const key = (match[1] ?? match[2] ?? '').trim()
  const value = (match[3] ?? '').trim()
  return key ? { key, value } : null
}

/**
 * 从 Markdown 中解析所有可见（非代码块/注释）的「开源对标与方案决策」区块。
 */
export function parseDecisionResearchSections(markdown) {
  const visibleLines = [...specLines(markdown, true)]
  return specSections(visibleLines, DECISION_RESEARCH_SECTION).map(sectionText => {
    const metadata = new Map()
    const metadataDuplicates = []
    const benchmarks = []
    let alternatives = { present: false, headers: [], rows: [] }
    let falsifier = new Map()
    let falsifierDuplicates = []
    let falsifierPresent = false

    let mode = 'meta'
    let currentBenchmark = null
    let altLines = []

    const flushSub = () => {
      if (mode === 'alternatives') {
        alternatives = parseAlternativesTable(altLines)
        altLines = []
      }
    }

    for (const rawLine of sectionText.split(/\r?\n/)) {
      const subHeading = SUB_HEADING_RE.exec(rawLine)
      if (subHeading) {
        flushSub()
        const title = subHeading[1].replace(/[:：]\s*$/, '').trim()
        if (title === BENCHMARKS_SUBSECTION_ALTERNATIVES) {
          mode = 'alternatives'
          altLines = []
        } else if (title === BENCHMARKS_SUBSECTION_FALSIFIER) {
          mode = 'falsifier'
          falsifierPresent = true
        } else {
          mode = 'benchmark'
          currentBenchmark = { name: title, fields: new Map(), duplicates: [] }
          benchmarks.push(currentBenchmark)
        }
        continue
      }

      if (mode === 'alternatives') {
        altLines.push(rawLine)
        continue
      }

      const field = parseFieldEntry(rawLine)
      if (!field) continue

      if (mode === 'meta') {
        if (metadata.has(field.key)) metadataDuplicates.push(field.key)
        else metadata.set(field.key, field.value)
      } else if (mode === 'benchmark' && currentBenchmark) {
        if (currentBenchmark.fields.has(field.key)) currentBenchmark.duplicates.push(field.key)
        else currentBenchmark.fields.set(field.key, field.value)
      } else if (mode === 'falsifier') {
        if (falsifier.has(field.key)) falsifierDuplicates.push(field.key)
        else falsifier.set(field.key, field.value)
      }
    }
    flushSub()

    return {
      rawText: sectionText,
      metadata,
      metadataDuplicates,
      benchmarks,
      alternatives,
      falsifierPresent,
      falsifier,
      falsifierDuplicates,
    }
  })
}

function decisionRecordFingerprint(record) {
  const sortMap = map => [...map.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, unformatValue(v).replace(/\s+/g, ' ')])
  return JSON.stringify({
    meta: sortMap(record.metadata),
    benchmarks: record.benchmarks.map(b => ({ name: b.name.trim(), fields: sortMap(b.fields) })),
    alternatives: record.alternatives.rows.map(row => row.map(cell => unformatValue(cell).replace(/\s+/g, ' '))),
    falsifier: sortMap(record.falsifier),
  })
}

function validateEnumList(rawValue, validSet, fieldLabel) {
  const cleaned = unformatValue(rawValue)
  if (!cleaned || isPlaceholderValue(cleaned)) return [`须填写 ${fieldLabel}`]
  if (cleaned.includes('|')) return [`${fieldLabel} 不得保留模板管道枚举占位串`]
  const tokens = cleaned
    .split(/[,，、/]/)
    .map(item => unformatValue(item).toLowerCase())
    .filter(Boolean)
  if (tokens.length === 0) return [`须填写 ${fieldLabel}`]
  const invalid = tokens.filter(token => !validSet.has(token))
  if (invalid.length) return [`${fieldLabel} 包含无效枚举：${invalid.join(', ')}`]
  return []
}

/**
 * 校验单条「开源对标与方案决策」记录的结构与反敷衍质量。
 */
export function validateDecisionResearchRecord(record, { requiredLevel = 'L2-Heavy' } = {}) {
  const issues = []
  const meta = record.metadata
  for (const dup of record.metadataDuplicates ?? []) {
    issues.push(`顶部重复字段 ${dup}`)
  }

  const declaredLevel = unformatValue(meta.get('决策级别') ?? '')
  if (!VALID_DECISION_LEVELS.includes(declaredLevel)) {
    issues.push(`决策级别须为 ${VALID_DECISION_LEVELS.join(' 或 ')}`)
  } else if (requiredLevel === 'L2-Heavy' && declaredLevel !== 'L2-Heavy') {
    issues.push('命中 L2-Heavy 重大决策，不得降级填写 L2-Light')
  }

  const effectiveLevel = requiredLevel === 'L2-Heavy' || declaredLevel === 'L2-Heavy' ? 'L2-Heavy' : 'L2-Light'
  issues.push(...validateEnumList(meta.get('决策类型'), new Set(VALID_DECISION_TYPES), '决策类型'))

  const boundary = unformatValue(meta.get('决策边界') ?? '')
  if (isPlaceholderValue(boundary) || nonWhitespaceLength(boundary) < MIN_BOUNDARY_CHARS) {
    issues.push(`须填写有效的决策边界（至少 ${MIN_BOUNDARY_CHARS} 个非空白字符）`)
  }

  const minBenchmarks = effectiveLevel === 'L2-Heavy' ? 2 : 1
  if (record.benchmarks.length < minBenchmarks) {
    issues.push(`${effectiveLevel} 至少须包含 ${minBenchmarks} 条对标记录（当前 ${record.benchmarks.length} 条）`)
  }

  const seenRoutes = new Set()
  const validGradeSet = new Set(VALID_EVIDENCE_GRADES)
  for (const benchmark of record.benchmarks) {
    const label = benchmark.name || '未命名对标'
    for (const dup of benchmark.duplicates) issues.push(`${label} 存在重复字段 ${dup}`)

    const source = unformatValue(benchmark.fields.get('来源') ?? '')
    if (isPlaceholderValue(source)) issues.push(`${label} 缺少有效的 来源`)

    const pinnedRef = unformatValue(benchmark.fields.get('固定版本') ?? '')
    if (isPlaceholderValue(pinnedRef)) {
      issues.push(`${label} 缺少有效的 固定版本`)
    } else if (FLOATING_REF_RE.test(pinnedRef) || !PINNED_REF_RE.test(pinnedRef)) {
      issues.push(`${label} 的 固定版本 须绑定 commit SHA、版本号或核查日期，禁止浮动分支名`)
    }

    const evidenceRef = unformatValue(benchmark.fields.get('证据引用') ?? '')
    if (isPlaceholderValue(evidenceRef)) {
      issues.push(`${label} 缺少有效的 证据引用`)
    } else {
      if (FLOATING_GITHUB_URL_RE.test(evidenceRef)) {
        issues.push(`${label} 的 证据引用 禁止使用浮动 /blob/main/ 或 /tree/master/ 链接`)
      }
      if (!ANCHOR_REF_RE.test(evidenceRef)) {
        issues.push(`${label} 的 证据引用 须包含具体 URL、文件路径或 Issue/PR 编号`)
      }
    }

    for (const msg of validateEnumList(benchmark.fields.get('证据等级'), validGradeSet, `${label} 证据等级`)) {
      issues.push(msg)
    }

    if (isPlaceholderValue(benchmark.fields.get('借鉴点'))) issues.push(`${label} 缺少有效的 借鉴点`)
    if (isPlaceholderValue(benchmark.fields.get('不采用及原因'))) issues.push(`${label} 缺少有效的 不采用及原因`)

    if (effectiveLevel === 'L2-Heavy') {
      if (isPlaceholderValue(benchmark.fields.get('许可证核验'))) issues.push(`${label} 缺少有效的 许可证核验`)
      if (isPlaceholderValue(benchmark.fields.get('反面样本或已知限制'))) {
        issues.push(`${label} 缺少有效的 反面样本或已知限制`)
      }
    }

    if (source && pinnedRef) {
      const routeKey = `${source.toLowerCase()}::${pinnedRef.toLowerCase()}`
      if (seenRoutes.has(routeKey)) {
        issues.push(`对标来源与版本重复（${source}@${pinnedRef}），须覆盖不同路线项目`)
      }
      seenRoutes.add(routeKey)
    }
  }

  if (!record.alternatives.present || record.alternatives.rows.length < 2) {
    issues.push('「### 备选方案与权衡」须包含合法 Markdown 表格且至少 2 套候选方案')
  }
  if (record.alternatives.rows.length > 0) {
    let hasBaseline = false
    for (const [idx, row] of record.alternatives.rows.entries()) {
      if (row.length < 5 || row.slice(0, 5).some(isPlaceholderValue)) {
        issues.push(`备选方案第 ${idx + 1} 行须完整填写 5 列且不得留占位符`)
      }
      if (BASELINE_ROW_RE.test(row[0] ?? '')) hasBaseline = true
    }
    if (!hasBaseline) {
      issues.push('备选方案表须包含「基于现状最小改动」基线方案行')
    }
  }

  if (!record.falsifierPresent) {
    issues.push('缺少「### 证伪条件与最小验证」小节')
  } else {
    for (const dup of record.falsifierDuplicates) issues.push(`证伪条件与最小验证存在重复字段 ${dup}`)
    for (const key of ['推翻条件', '最小实验', '原创与许可证声明']) {
      if (isPlaceholderValue(record.falsifier.get(key))) {
        issues.push(`「### 证伪条件与最小验证」须填写有效的 ${key}`)
      }
    }
  }

  if (HOME_PATH_RE.test(record.rawText ?? '')) {
    issues.push('调研记录触发公开仓红线：不得包含本机绝对家目录路径')
  }

  return { level: effectiveLevel, declaredLevel, issues }
}

export function extractCommitWaivers(commits = []) {
  const waivers = []
  const pattern = new RegExp(`^\\s*${NO_RESEARCH_TRAILER}\\s*:\\s*(.+)$`, 'gim')
  for (const commit of commits) {
    const body = String(commit?.body ?? '')
    for (const match of body.matchAll(pattern)) {
      const reason = match[1].trim()
      if (!isPlaceholderValue(reason) && nonWhitespaceLength(reason) >= MIN_WAIVER_CHARS) {
        waivers.push({ source: 'commit-trailer', ref: commit.sha.slice(0, 12), reason, body: reason })
      }
    }
  }
  return waivers
}

function cleanGitEnv() {
  return {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))),
    GIT_OPTIONAL_LOCKS: '0',
  }
}

function git(root, args, encoding = 'utf8') {
  return execFileSync('git', ['--no-optional-locks', '--literal-pathspecs', '-C', root, ...args], {
    encoding,
    env: cleanGitEnv(),
    maxBuffer: 16 * 1024 * 1024,
    timeout: 15000,
  })
}

function nulFields(bytes) {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  if (text && !text.endsWith('\0')) throw new Error('truncated-git-path-list')
  return text.split('\0')
}

function regularBlobId(root, sha, path) {
  if (!path.split('/').every(part => part && part !== '.' && part !== '..')) return ''
  return /^100(?:644|755) blob ([a-f0-9]+)\t/.exec(git(root, ['ls-tree', '-z', sha, '--', path]))?.[1] ?? ''
}

function readBlob(root, sha, path) {
  return regularBlobId(root, sha, path) ? git(root, ['show', `${sha}:${path}`]) : ''
}

function readCommitDescriptions(root, revision, filters = []) {
  const raw = git(root, ['log', '--no-merges', ...filters, '--format=%H%x1f%s%x1f%b%x1e', revision])
  return raw.split('\x1e').map(entry => entry.trim()).filter(Boolean).map(entry => {
    const [sha = '', subject = '', body = ''] = entry.split('\x1f')
    return { sha: sha.trim(), subject: subject.trim(), body: body.trim() }
  })
}

function committedSpecTexts(root, revision, heading) {
  let matches
  try {
    matches = git(root, ['grep', '-z', '-l', '-F', '-e', heading, revision, '--', 'specs/'], null)
  } catch (error) {
    if (error.status === 1) return []
    throw error
  }
  return nulFields(matches)
    .map(entry => entry.slice(entry.indexOf(':') + 1))
    .filter(path => SPEC_PATH_RE.test(path))
    .map(path => readBlob(root, revision, path))
}

function readChangedSpecs(root, head, changes) {
  return changes
    .filter(change => change.status !== 'D' && SPEC_PATH_RE.test(change.path))
    .map(change => ({ ...change, after: readBlob(root, head, change.path) }))
}

function newResearchRecords(root, base, specChanges) {
  const candidates = specChanges.flatMap(({ status, oldPath, path, after }) => {
    const before = /^[AC]/.test(status) ? '' : readBlob(root, base, oldPath)
    const unchanged = parseDecisionResearchSections(before).map(decisionRecordFingerprint)
    return parseDecisionResearchSections(after).flatMap(record => {
      const idx = unchanged.indexOf(decisionRecordFingerprint(record))
      if (idx < 0) return [{ ...record, ref: path }]
      unchanged.splice(idx, 1)
      return []
    })
  })
  if (!candidates.length) return []

  const previous = committedSpecTexts(root, base, DECISION_RESEARCH_SECTION)
    .flatMap(parseDecisionResearchSections)
    .map(decisionRecordFingerprint)
  const known = new Set(previous)
  return candidates.map(record => ({
    ...record,
    historical: known.has(decisionRecordFingerprint(record)),
  }))
}

function newWaivers(root, base, specChanges, commits) {
  const claimed = []
  for (const { status, oldPath, path, after } of specChanges) {
    const before = /^[AC]/.test(status) ? '' : readBlob(root, base, oldPath)
    const prevBody = extractSpecSection(before, NO_RESEARCH_SECTION, { visibleOnly: true }).trim()
    const body = extractSpecSection(after, NO_RESEARCH_SECTION, { visibleOnly: true }).trim()
    if (body && body !== prevBody && !isPlaceholderValue(body) && nonWhitespaceLength(body) >= MIN_WAIVER_CHARS) {
      claimed.push({
        source: 'spec-section',
        ref: path,
        reason: body.split(/\r?\n/)[0].trim(),
        hasHomePath: HOME_PATH_RE.test(body),
        body,
      })
    }
  }
  for (const trailer of extractCommitWaivers(commits)) {
    claimed.push({ ...trailer, hasHomePath: HOME_PATH_RE.test(trailer.body) })
  }
  if (!claimed.length) return []

  const normalizeKey = text => unformatValue(text).replace(/\s+/g, ' ')
  const historicalSpecs = committedSpecTexts(root, base, NO_RESEARCH_SECTION)
    .map(text => extractSpecSection(text, NO_RESEARCH_SECTION, { visibleOnly: true }))
    .filter(Boolean)
  const historicalCommits = readCommitDescriptions(root, base,
    ['--fixed-strings', '--regexp-ignore-case', `--grep=${NO_RESEARCH_TRAILER}`])
  const known = new Set([
    ...historicalSpecs.map(normalizeKey),
    ...extractCommitWaivers(historicalCommits).map(item => normalizeKey(item.reason)),
  ])
  return claimed
    .filter(item => !known.has(normalizeKey(item.body)))
    .map(({ body: _body, ...rest }) => rest)
}

function resolveGitRoot(dir) {
  const real = realpathSync(dir)
  const top = spawnSync('git', ['--no-optional-locks', '-C', real, 'rev-parse', '--show-toplevel'], {
    encoding: 'utf8',
    env: cleanGitEnv(),
  })
  if (top.status !== 0 || !(top.stdout || '').trim()) {
    throw new Error(`not-a-git-repository: ${real}`)
  }
  return realpathSync(top.stdout.trim())
}

function parseLabelList(raw) {
  if (Array.isArray(raw)) return raw.map(v => String(v ?? '').trim()).filter(Boolean)
  const text = String(raw ?? '').trim()
  if (!text || text === 'null' || text === 'undefined') return []
  if (text.startsWith('[')) {
    try {
      const parsed = JSON.parse(text)
      if (Array.isArray(parsed)) return parsed.map(v => String(v?.name ?? v ?? '').trim()).filter(Boolean)
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error
    }
  }
  return text.split(',').map(v => v.trim()).filter(Boolean)
}

export function resolveCliOptions(argv = process.argv.slice(2), env = process.env) {
  const positional = []
  const options = {
    root: process.cwd(),
    base: 'origin/main',
    head: 'HEAD',
    prTitle: env?.PR_TITLE ?? '',
    labels: parseLabelList(env?.PR_LABELS ?? ''),
    warnOnly: env?.DECISION_RESEARCH_WARN_ONLY === '1',
    json: false,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--json') {
      options.json = true
      continue
    }
    if (arg === '--warn-only') {
      options.warnOnly = true
      continue
    }
    if (arg === '--head' || arg === '--pr-title' || arg === '--labels') {
      const value = argv[i + 1]
      if (value === undefined) throw new Error(`missing value for ${arg}`)
      i += 1
      if (arg === '--head') options.head = value
      else if (arg === '--pr-title') options.prTitle = value
      else if (arg === '--labels') options.labels = parseLabelList(value)
      continue
    }
    if (arg.startsWith('--')) throw new Error(`unknown option: ${arg}`)
    positional.push(arg)
  }
  if (positional.length > 2) {
    throw new Error('usage: verify-decision-research.mjs [root] [base] [--head <ref>] [--pr-title <title>] [--labels <a,b>] [--warn-only] [--json]')
  }
  if (positional[0]) options.root = positional[0]
  if (positional[1]) options.base = positional[1]
  return options
}

/**
 * 校验提交范围内的重大决策对标调研依据与显式豁免边界。
 */
export function verifyDecisionResearch({
  root,
  base = 'origin/main',
  head = 'HEAD',
  prTitle = '',
  labels = [],
  warnOnly = false,
} = {}) {
  const repoRoot = resolveGitRoot(root || process.cwd())
  const resolveCommit = ref => git(repoRoot, ['rev-parse', '--verify', `${ref}^{commit}`]).trim()
  const candidate = resolveCommit(head)
  const baseCommit = resolveCommit(base)
  const bases = git(repoRoot, ['merge-base', '--all', baseCommit, candidate]).trim().split('\n').filter(Boolean)
  if (bases.length !== 1) throw new Error('ambiguous-comparison-base')
  const comparisonBase = bases[0]

  const fields = nulFields(git(repoRoot, ['diff', '--name-status', '-z', '--find-renames', comparisonBase, candidate], null))
  const changes = []
  for (let i = 0; i < fields.length && fields[i];) {
    const status = fields[i++]
    const oldPath = fields[i++]
    const path = /^[RC]/.test(status) ? fields[i++] : oldPath
    if (!path || !oldPath) throw new Error('truncated-change-list')
    changes.push({ status, oldPath: normalizeRelPath(oldPath), path: normalizeRelPath(path) })
  }

  const baseDirCache = new Map()
  const baseDirExists = dir => {
    const normalized = normalizeRelPath(dir)
    if (baseDirCache.has(normalized)) return baseDirCache.get(normalized)
    const exists = git(repoRoot, ['ls-tree', '-d', comparisonBase, '--', normalized]).trim().length > 0
    baseDirCache.set(normalized, exists)
    return exists
  }

  const normalizedLabels = parseLabelList(labels)
  const classification = classifyDecisionTriggers({
    changes,
    baseDirExists,
    readBaseBlob: path => readBlob(repoRoot, comparisonBase, path),
    readHeadBlob: path => readBlob(repoRoot, candidate, path),
    labels: normalizedLabels,
  })

  const commits = readCommitDescriptions(repoRoot, `${comparisonBase}..${candidate}`)
  const specChanges = readChangedSpecs(repoRoot, candidate, changes)
  const records = newResearchRecords(repoRoot, comparisonBase, specChanges)
  const waivers = newWaivers(repoRoot, comparisonBase, specChanges, commits)
  const touchesPluginSrc = changes.some(change => isPluginBusinessSrcPath(change.status === 'D' ? change.oldPath : change.path))

  const baseResult = {
    root: repoRoot,
    comparisonBase,
    candidate,
    prTitle: String(prTitle ?? ''),
    mode: warnOnly ? 'warn-only' : 'strict',
    requiredLevel: classification.requiredLevel,
    waivable: classification.waivable,
    triggers: classification.triggers,
    touchesPluginSrc,
    waivers,
    records: [],
  }

  if (classification.requiredLevel === 'L1' && records.length === 0) {
    return { ...baseResult, ok: true, wouldBlock: false, status: 'not-major-decision' }
  }

  if (records.length > 0) {
    const evaluated = records.map(record => {
      const result = validateDecisionResearchRecord(record, { requiredLevel: classification.requiredLevel })
      if (record.historical) result.issues.push('沿用了基线已有的调研记录，须为本任务提供独立证据')
      return {
        ref: record.ref,
        level: result.level,
        declaredLevel: result.declaredLevel,
        benchmarkCount: record.benchmarks.length,
        issues: result.issues,
      }
    })
    const ok = evaluated.every(item => item.issues.length === 0)
    return {
      ...baseResult,
      records: evaluated,
      ok,
      wouldBlock: !ok,
      status: ok ? 'covered' : 'invalid-research-evidence',
    }
  }

  if (!classification.waivable) {
    return {
      ...baseResult,
      ok: false,
      wouldBlock: true,
      status: waivers.length ? 'waiver-disallowed-for-high-risk' : 'missing-research-evidence',
    }
  }

  const unsafeWaivers = waivers.filter(item => item.hasHomePath)
  if (unsafeWaivers.length > 0) {
    return {
      ...baseResult,
      ok: false,
      wouldBlock: true,
      status: 'invalid-research-waiver',
    }
  }

  const specWaivers = waivers.filter(item => item.source === 'spec-section')
  const trailerWaivers = waivers.filter(item => item.source === 'commit-trailer')
  if (touchesPluginSrc && specWaivers.length === 0 && trailerWaivers.length > 0) {
    return {
      ...baseResult,
      ok: false,
      wouldBlock: true,
      status: 'trailer-waiver-disallowed-for-plugin-src',
    }
  }

  if (waivers.length > 0) {
    return { ...baseResult, ok: true, wouldBlock: false, status: 'waived' }
  }

  return { ...baseResult, ok: false, wouldBlock: true, status: 'missing-research-evidence' }
}

export function formatReport(result) {
  const lines = []
  const modeTag = result.mode === 'warn-only' ? ' [warn-only]' : ''
  lines.push(`== 重大决策对标调研门禁 (${result.comparisonBase.slice(0, 12)}..${result.candidate.slice(0, 12)})${modeTag} ==`)
  lines.push(`触发级别：${result.requiredLevel}${result.requiredLevel === 'L1' ? '' : result.waivable ? '（可显式豁免）' : '（不可豁免）'}`)

  if (result.triggers.length > 0) {
    lines.push(`命中规则（${result.triggers.length}）：`)
    for (const trigger of result.triggers) {
      const filesPart = trigger.files.length ? ` [${trigger.files.slice(0, 5).join(', ')}${trigger.files.length > 5 ? ` 等 ${trigger.files.length} 项` : ''}]` : ''
      lines.push(`  - [${trigger.ruleId}] ${trigger.reason}${filesPart}`)
    }
  }

  if (result.status === 'not-major-decision') {
    lines.push('✅ 常规 L1 改动，无需重大决策对标记录。')
    return lines.join('\n')
  }

  if (result.ok) {
    if (result.status === 'covered') {
      lines.push(`✅ 已通过 ${result.records.length} 份「${DECISION_RESEARCH_SECTION}」结构校验：`)
      for (const rec of result.records) {
        lines.push(`  - ${rec.ref} [${rec.level}] 对标数=${rec.benchmarkCount}`)
      }
    } else if (result.status === 'waived') {
      lines.push('✅ 已提供合规的显式免调研声明：')
      for (const waiver of result.waivers) {
        lines.push(`  - [${waiver.source}] ${waiver.ref}: ${waiver.reason}`)
      }
    }
    return lines.join('\n')
  }

  const prefix = result.mode === 'warn-only' ? '⚠️ 灰度告警（将拦截）' : '❌ 阻断'
  lines.push('')
  if (result.status === 'missing-research-evidence') {
    lines.push(`${prefix}：命中 ${result.requiredLevel} 重大决策，但未提交「${DECISION_RESEARCH_SECTION}」或有效豁免。`)
  } else if (result.status === 'waiver-disallowed-for-high-risk') {
    lines.push(`${prefix}：命中不可豁免高危路径，禁止使用免调研声明绕过开源对标分析。`)
  } else if (result.status === 'invalid-research-waiver') {
    lines.push(`${prefix}：免调研声明触发公开仓红线，不得包含本机绝对家目录路径。`)
  } else if (result.status === 'trailer-waiver-disallowed-for-plugin-src') {
    lines.push(`${prefix}：改动涉及 plugins/ 或 packages/ 产品源码，须在 specs/*.md 中提交「## ${NO_RESEARCH_SECTION}」（不可仅用 ${NO_RESEARCH_TRAILER} trailer 替代）。`)
  } else {
    lines.push(`${prefix}：调研记录存在以下结构或反敷衍问题：`)
    for (const rec of result.records.filter(item => item.issues.length > 0)) {
      lines.push(`  - ${rec.ref} [${rec.level}]：${rec.issues.join('；')}`)
    }
  }
  lines.push('')
  lines.push(`请在 specs/*.md 中按 docs/decision-research-template.md 填写「## ${DECISION_RESEARCH_SECTION}」。`)
  if (result.waivable) {
    lines.push(`如属允许豁免的增量变更，请补充「## ${NO_RESEARCH_SECTION}」（至少 ${MIN_WAIVER_CHARS} 个非空白字符）。`)
  }
  return lines.join('\n')
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const options = resolveCliOptions(process.argv.slice(2), process.env)
    const result = verifyDecisionResearch(options)
    if (options.json) {
      process.stdout.write(JSON.stringify(result, null, 2) + '\n')
    } else {
      process.stdout.write(formatReport(result) + '\n')
      if (!result.ok && options.warnOnly && process.env.GITHUB_ACTIONS === 'true') {
        const triggerList = result.triggers.map(t => t.ruleId).join(', ')
        process.stdout.write(`::warning title=Decision Research Gate::status=${result.status}, level=${result.requiredLevel}, triggers=[${triggerList}]\n`)
      }
    }
    if (!result.ok && !options.warnOnly) process.exitCode = 1
  } catch (error) {
    console.error(`重大决策调研门禁执行失败：${error.message}`)
    process.exitCode = 1
  }
}
