#!/usr/bin/env node
/**
 * scripts/verify-fix-regression-test.mjs
 *
 * CI 侧「一坑一测试」门禁：
 * 当变更被识别为 fix（PR 标题 / 标签 / 非合并提交主题命中 fix/bugfix/hotfix 或 bug/regression 标签）
 * 且修改了产品源码或运行脚本时，检查 specs/*.md 中本次新增或更新的「回归验证」记录。
 * 属性记录引用实质新增或强化的测试及撤回、恢复证据。保留原回归时，检查修复前后的测试文件和覆盖边界。
 * 无可保留的回归用例时，沿用已提交的显式豁免，并记录输入范围、性质和覆盖边界。
 *
 * 用法：
 *   node scripts/verify-fix-regression-test.mjs [root] [base] [--head <ref>] [--pr-title <title>] [--labels <a,b>] [--json]
 *   也支持通过环境变量 PR_TITLE / PR_LABELS 传入 PR 元数据（推荐在 GitHub Actions 中通过 env 传参）。
 */

import { execFileSync, spawnSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export const NO_REGRESSION_TEST_SECTION = '无回归测试声明'
export const NO_REGRESSION_TEST_TRAILER = 'No-Regression-Test'
export const MIN_WAIVER_CHARS = 20
export const REGRESSION_EVIDENCE_SECTION = '回归验证'

const FIX_SUBJECT_RE = /^\s*(?:fix|bugfix|hotfix)(?:\([^)]*\))?!?\s*:/i
const FIX_LABEL_RE = /^(?:bug|type:bug|kind\/bug|regression)$/i

const FIXTURE_OR_SNAPSHOT_RE = /(?:^|\/)(?:fixtures?|mocks?|test-fixtures|__snapshots__)(?:\/|$)|\.(?:fixture|mock)\.[^/]+$/i
const BUILD_ARTIFACT_RE = /(?:^|\/)(?:lib|dist|build|coverage|node_modules)(?:\/|$)/i
const CODE_EXT_RE = /\.(?:[cm]?[jt]sx?|css|sh|py)$/i

const PRODUCT_SOURCE_ROOTS = [
  /^plugins\/(?:plugins|packages)\/[^/]+\/(?:src|scripts)\//,
  /^plugins\/plugins\/omnimux-browser\/extension\/(?:src|scripts)\//,
  /^app\/[^/]+\/(?:src|scripts)\//,
  /^(?:app\/|plugins\/)?scripts\//,
]

function normalizeRelPath(value) {
  return String(value ?? '').replace(/\\/g, '/').replace(/^\.\//, '')
}

export function isFixSubject(text) {
  return FIX_SUBJECT_RE.test(String(text ?? ''))
}

export function isFixLabel(label) {
  return FIX_LABEL_RE.test(String(label ?? '').trim())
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

export function isProductCodePath(filePath) {
  const rel = normalizeRelPath(filePath)
  if (!rel || !CODE_EXT_RE.test(rel)) return false
  if (isTestFilePath(rel) || FIXTURE_OR_SNAPSHOT_RE.test(rel) || BUILD_ARTIFACT_RE.test(rel)) return false
  return PRODUCT_SOURCE_ROOTS.some(pattern => pattern.test(rel))
}

/**
 * 判断单文件 unified diff 中是否包含至少一行非空、非纯注释的新增代码。
 */
export function hasMeaningfulAddedCode(diffText) {
  let inBlockComment = false
  for (const rawLine of String(diffText ?? '').split(/\r?\n/)) {
    if (!rawLine.startsWith('+') || rawLine.startsWith('+++')) continue
    let line = rawLine.slice(1).trim()
    if (!line) continue

    while (line) {
      if (inBlockComment) {
        const end = line.indexOf('*/')
        if (end === -1) {
          line = ''
          break
        }
        inBlockComment = false
        line = line.slice(end + 2).trim()
        continue
      }
      if (line.startsWith('/*')) {
        const end = line.indexOf('*/', 2)
        if (end === -1) {
          inBlockComment = true
          line = ''
          break
        }
        line = line.slice(end + 2).trim()
        continue
      }
      if (line.startsWith('//') || line.startsWith('#') || line.startsWith('*')) {
        line = ''
        break
      }
      return true
    }
  }
  return false
}

const INLINE_CODE_PATTERN = /(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)/.source
const CODE_OR_HTML_COMMENT = new RegExp(`${INLINE_CODE_PATTERN}|<!--.*?(?:-->|$)`, 'g')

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
      current = heading[1] === '##' && heading[2].trim() === headingName ? [] : null
    } else if (current) {
      current.push(line)
    }
  }
  if (current) sections.push(current.join('\n'))
  return sections
}

/** 提取第一节匹配的二级标题正文，跳过代码块内的标题。 */
export function extractSpecSection(markdown, headingName = NO_REGRESSION_TEST_SECTION, { visibleOnly = false } = {}) {
  const [section = ''] = specSections(specLines(markdown, visibleOnly), headingName)
  return visibleOnly ? section : section.trim()
}

function nonWhitespaceLength(text) {
  return String(text ?? '').replace(/\s+/g, '').length
}

const EVIDENCE_FIELD_RE = /^-\s+(输入范围|性质|属性用例|撤回后失败|恢复后通过|原回归|覆盖边界)\s*[:：]\s*(.*)$/
const CASE_HEADING_RE = /^###\s+(.+?)\s*#*\s*$/
const RUN_EVIDENCE_FIELDS = ['撤回后失败', '恢复后通过']
const PROPERTY_FIELDS = ['属性用例', ...RUN_EVIDENCE_FIELDS]
const PLACEHOLDER_RE = /^(?:todo|tbd|n\/a|(?:待|未)(?:填(?:写)?|补(?:充)?|测(?:试)?|验证|定)|不适用|无|通过|失败|pass(?:ed)?|fail(?:ed)?|<[^<>]*>)\s*[。.]?$/i
const REFERENCE_DEFINITION_RE = /^[ \t]{0,3}\[([^\]\r\n]+)\]:[ \t]*(?:<([^>\r\n]+)>|(\S+))/
const CODE_OR_REFERENCE_LINK = new RegExp(INLINE_CODE_PATTERN + String.raw`|(?<!\\)\[([^\]\r\n]+)\](?:\[([^\]\r\n]*)\]|(?![\[(]))`, 'g')

function referenceLabel(label) {
  return label.trim().replace(/\s+/g, ' ').toLowerCase()
}

function readReferenceLinks(lines) {
  const links = new Map()
  for (const { line } of lines) {
    const match = REFERENCE_DEFINITION_RE.exec(line)
    if (!match) continue
    const [, label, angleUrl, bareUrl] = match
    const key = referenceLabel(label)
    if (!links.has(key)) links.set(key, angleUrl ?? bareUrl)
  }
  return links
}

function resolveRunLinks(value, links) {
  return value.replace(CODE_OR_REFERENCE_LINK, (span, codeFence, label, reference) => {
    if (codeFence) return span
    const target = links.get(referenceLabel(reference || label))
    return target ? `[${label}](${target})` : span
  })
}

function readRegressionCases(section, links) {
  const cases = []
  let current
  for (const line of section.split(/\r?\n/)) {
    const heading = CASE_HEADING_RE.exec(line)
    const field = EVIDENCE_FIELD_RE.exec(line)
    if (heading || (!current && field)) {
      current = { name: heading?.[1] ?? REGRESSION_EVIDENCE_SECTION, fields: new Map(), duplicates: [] }
      cases.push(current)
    }
    if (!field) continue
    const [, key, value] = field
    if (current.fields.has(key)) current.duplicates.push(key)
    else current.fields.set(key, RUN_EVIDENCE_FIELDS.includes(key) ? resolveRunLinks(value, links).trim() : value.trim())
  }
  return cases
}

function readRegressionEvidence(markdown) {
  const lines = [...specLines(markdown, true)]
  const links = readReferenceLinks(lines)
  return specSections(lines, REGRESSION_EVIDENCE_SECTION).flatMap(section => readRegressionCases(section, links))
}

function unformattedValue(value = '') {
  return value.replace(/^[`*_~]+|[`*_~]+$/g, '').trim()
}

function evidenceMode(fields) {
  if (PROPERTY_FIELDS.some(key => fields.has(key))) return 'property'
  return fields.has('原回归') ? 'retained' : 'waived'
}

function evidenceTestPath(fields, key) {
  return normalizeRelPath(fields.get(key)?.replace(/^`([^`]+)`$/, '$1'))
}

function evidenceResultKey(value) {
  return unformattedValue(value).replace(/\[[^\]]+\]\(([^)]+)\)/g, '($1)').replace(/\s+/g, ' ')
}

function evidenceRunKeys(fields, field, path = evidenceTestPath(fields, '属性用例')) {
  const value = evidenceResultKey(fields.get(field))
  const references = new Set()
  for (const raw of value.match(/https?:\/\/[^\s<>()\[\]`"'，。；、！？）]+/gi) ?? []) {
    const url = raw.replace(/[.,;!?]+$/, '')
    if (!URL.canParse(url)) continue
    const reference = new URL(url)
    reference.hash = ''
    references.add(reference.href)
  }
  return references.size
    ? [...references].map(reference => JSON.stringify([reference]))
    : [JSON.stringify([path, field, value])]
}

function evidenceFingerprint({ fields, duplicates }) {
  const normalized = [...fields].sort().map(([key, value]) => {
    if (key === '属性用例' || key === '原回归') return [key, evidenceTestPath(fields, key)]
    if (RUN_EVIDENCE_FIELDS.includes(key)) return [key, evidenceResultKey(value)]
    return [key, unformattedValue(value).replace(/\s+/g, ' ')]
  })
  return JSON.stringify([normalized, [...duplicates].sort()])
}

function checkedEvidence(record, { qualifiedTests, retainsTest, hasWaiver }) {
  const { fields, ref, name, duplicates, reusedRuns = [] } = record
  const mode = evidenceMode(fields)
  const issues = duplicates.map(key => `重复字段 ${key}`)
  if (record.historical && mode !== 'property') issues.push('沿用了基线已有的回归记录')
  const requireFields = (...keys) => {
    for (const key of keys) {
      const value = unformattedValue(fields.get(key)).replace(/^\[([^\]]+)\]\([^)]+\)$/, '$1').trim()
      if (!/[\p{L}\p{N}]/u.test(value) || PLACEHOLDER_RE.test(value)) issues.push(`须填写 ${key}`)
    }
  }
  requireFields('输入范围', '性质')

  if (mode === 'property') {
    requireFields(...RUN_EVIDENCE_FIELDS)
    issues.push(...reusedRuns.map(field => `${field}仍引用基线已有的运行证据`))
    if (fields.has('原回归')) issues.push('属性用例和原回归请分开记录')
    const path = evidenceTestPath(fields, '属性用例')
    if (!qualifiedTests.includes(path)) issues.push('属性用例须引用本次新增或强化的测试文件')
    return { ref, name, mode, path, issues }
  }

  requireFields('覆盖边界')
  if (mode === 'retained') {
    const path = evidenceTestPath(fields, '原回归')
    if (!retainsTest(path)) issues.push('原回归须引用修复前后都保留的测试文件')
    return { ref, name, mode, path, issues }
  }

  if (!hasWaiver) issues.push('须为本缺陷提交无回归测试声明')
  return { ref, name, mode, issues }
}

function readSpecWaivers(markdown) {
  const section = extractSpecSection(markdown, NO_REGRESSION_TEST_SECTION, { visibleOnly: true })
  const waivers = []
  let caseName = ''
  let lines = []
  const flush = () => {
    const body = lines.join('\n').trim()
    if (nonWhitespaceLength(body) >= MIN_WAIVER_CHARS) waivers.push({ caseName, body })
  }
  for (const line of section.split(/\r?\n/)) {
    const heading = CASE_HEADING_RE.exec(line)
    if (!heading) {
      lines.push(line)
      continue
    }
    flush()
    caseName = heading[1]
    lines = []
  }
  flush()
  return waivers
}

function hasScopedWaiver(record, untested, waivers) {
  const sameSpec = untested.filter(item => item.ref === record.ref)
  return waivers.some(waiver => {
    if (waiver.source === 'commit-trailer') return untested.length === 1
    if (waiver.ref !== record.ref) return false
    if (!waiver.caseName) return sameSpec.length === 1
    return waiver.caseName === record.name && sameSpec.filter(item => item.name === record.name).length === 1
  })
}

/**
 * 提取提交正文中的 `No-Regression-Test:` 豁免声明。
 */
export function extractCommitWaivers(commits) {
  const waivers = []
  const pattern = new RegExp(`^\\s*${NO_REGRESSION_TEST_TRAILER}\\s*:\\s*(.+)$`, 'gim')
  for (const commit of commits) {
    const body = String(commit?.body ?? '')
    for (const match of body.matchAll(pattern)) {
      const reason = match[1].trim()
      if (nonWhitespaceLength(reason) >= MIN_WAIVER_CHARS) {
        waivers.push({ source: 'commit-trailer', ref: commit.sha.slice(0, 12), reason })
      }
    }
  }
  return waivers
}

function git(root, args, encoding = 'utf8') {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')))
  return execFileSync('git', ['--no-optional-locks', '--literal-pathspecs', '-C', root, ...args], {
    encoding,
    env: { ...env, GIT_OPTIONAL_LOCKS: '0' },
    maxBuffer: 16 * 1024 * 1024,
    timeout: 15000,
  })
}

function nulFields(bytes) {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  if (text && !text.endsWith('\0')) throw new Error('truncated-git-path-list')
  return text.split('\0')
}

const SPEC_PATH_RE = /^specs\/.*\.md$/

function regularBlobId(root, sha, path) {
  if (!path.split('/').every(part => part && part !== '.' && part !== '..')) return ''
  return /^100(?:644|755) blob ([a-f0-9]+)\t/.exec(git(root, ['ls-tree', '-z', sha, '--', path]))?.[1] ?? ''
}

function isRegularBlob(root, sha, path) {
  return Boolean(regularBlobId(root, sha, path))
}

function testBlobs(root, sha) {
  const entries = nulFields(git(root, ['ls-tree', '-r', '-z', '--full-tree', sha], null))
  const blobs = new Set()
  for (const entry of entries) {
    const match = /^100(?:644|755) blob ([a-f0-9]+)\t([\s\S]+)$/.exec(entry)
    if (match && isTestFilePath(match[2])) blobs.add(match[1])
  }
  return blobs
}

function readBlob(root, sha, path) {
  return isRegularBlob(root, sha, path) ? git(root, ['show', `${sha}:${path}`]) : ''
}

function readChangedSpecs(root, head, changes) {
  return changes.filter(change => change.status !== 'D' && SPEC_PATH_RE.test(change.path))
    .map(change => ({ ...change, after: readBlob(root, head, change.path) }))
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

function newRegressionRecords(root, base, specChanges, previousTestPaths = new Map()) {
  const records = specChanges.flatMap(({ status, oldPath, path, after }) => {
    const before = /^[AC]/.test(status) ? '' : readBlob(root, base, oldPath)
    const unchanged = readRegressionEvidence(before).map(evidenceFingerprint)
    return readRegressionEvidence(after).flatMap(record => {
      const index = unchanged.indexOf(evidenceFingerprint(record))
      if (index < 0) return [{ ...record, ref: path }]
      unchanged.splice(index, 1)
      return []
    })
  })
  if (!records.length) return []

  // File-local equality only skips unchanged records. Reuse is checked on each actual change.
  const previous = committedSpecTexts(root, base, REGRESSION_EVIDENCE_SECTION).flatMap(readRegressionEvidence)
  const known = new Set(previous.map(evidenceFingerprint))
  const knownRuns = new Set(previous.filter(record => evidenceMode(record.fields) === 'property')
    .flatMap(({ fields }) => RUN_EVIDENCE_FIELDS.filter(field => fields.get(field))
      .flatMap(field => evidenceRunKeys(fields, field))))
  return records.map(record => {
    if (evidenceMode(record.fields) !== 'property') {
      return { ...record, historical: known.has(evidenceFingerprint(record)) }
    }
    const path = evidenceTestPath(record.fields, '属性用例')
    const paths = [path, previousTestPaths.get(path) ?? path]
    const reusedRuns = RUN_EVIDENCE_FIELDS.filter(field =>
      record.fields.get(field) && paths.some(testPath =>
        evidenceRunKeys(record.fields, field, testPath).some(key => knownRuns.has(key))))
    return { ...record, reusedRuns }
  })
}

function readCommitDescriptions(root, revision, filters = []) {
  const raw = git(root, ['log', '--no-merges', ...filters, '--format=%H%x1f%s%x1f%b%x1e', revision])
  return raw.split('\x1e').map(entry => entry.trim()).filter(Boolean).map(entry => {
    const [sha = '', subject = '', body = ''] = entry.split('\x1f')
    return { sha: sha.trim(), subject: subject.trim(), body: body.trim() }
  })
}

function newWaivers(root, base, specChanges, commits) {
  const claimed = specChanges.flatMap(({ path, after }) => readSpecWaivers(after).map(({ caseName, body }) =>
    ({ source: 'spec-section', ref: path, caseName, body })))
  claimed.push(...extractCommitWaivers(commits).map(item => ({ ...item, body: item.reason })))
  if (!claimed.length) return []

  const historicalSpecs = committedSpecTexts(root, base, NO_REGRESSION_TEST_SECTION).flatMap(readSpecWaivers)
  const historicalCommits = readCommitDescriptions(root, base,
    ['--fixed-strings', '--regexp-ignore-case', `--grep=${NO_REGRESSION_TEST_TRAILER}`])
  const known = new Set([
    ...historicalSpecs.map(item => evidenceResultKey(item.body)),
    ...extractCommitWaivers(historicalCommits).map(item => evidenceResultKey(item.reason)),
  ])
  return claimed.filter(item => !known.has(evidenceResultKey(item.body)))
    .map(({ body, ...item }) => ({ ...item, reason: body.split(/\r?\n/)[0].trim() }))
}

function retainsTest(root, base, head, changes, path) {
  const renamed = changes.find(change => change.path === path && change.status.startsWith('R'))
  const previous = renamed?.oldPath ?? path
  return isTestFilePath(path) && isTestFilePath(previous) &&
    isRegularBlob(root, head, path) && isRegularBlob(root, base, previous)
}

/** An existing test with newly documented limits is also coverage for the historical lessons digest. */
export function hasRetainedRegressionEvidence({ root, base, head, changes }) {
  const context = { qualifiedTests: [], retainsTest: path => retainsTest(root, base, head, changes, path), hasWaiver: false }
  return newRegressionRecords(root, base, readChangedSpecs(root, head, changes))
    .some(record => record.fields.has('原回归') && checkedEvidence(record, context).issues.length === 0)
}

function resolveGitRoot(dir) {
  const real = realpathSync(dir)
  const top = spawnSync('git', ['-C', real, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' })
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
    } catch { /* fall back to comma split */ }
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
    json: false,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--json') {
      options.json = true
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
    throw new Error('usage: verify-fix-regression-test.mjs [root] [base] [--head <ref>] [--pr-title <title>] [--labels <a,b>] [--json]')
  }
  if (positional[0]) options.root = positional[0]
  if (positional[1]) options.base = positional[1]
  return options
}

/**
 * 校验 fix 变更已提交的回归记录和所引用的测试文件。
 */
export function verifyFixRegressionTest({
  root,
  base = 'origin/main',
  head = 'HEAD',
  prTitle = '',
  labels = [],
} = {}) {
  const repoRoot = resolveGitRoot(root || process.cwd())
  const resolveCommit = ref => git(repoRoot, ['rev-parse', '--verify', `${ref}^{commit}`]).trim()
  const candidate = resolveCommit(head)
  const baseCommit = resolveCommit(base)
  const bases = git(repoRoot, ['merge-base', '--all', baseCommit, candidate]).trim().split('\n').filter(Boolean)
  if (bases.length !== 1) throw new Error('ambiguous-comparison-base')
  const comparisonBase = bases[0]

  const commits = readCommitDescriptions(repoRoot, `${comparisonBase}..${candidate}`)

  const normalizedLabels = parseLabelList(labels)
  const fixReasons = []
  if (isFixSubject(prTitle)) fixReasons.push(`PR 标题命中 fix 前缀：${prTitle.trim()}`)
  for (const label of normalizedLabels) {
    if (isFixLabel(label)) fixReasons.push(`PR 标签命中缺陷类：${label}`)
  }
  for (const commit of commits) {
    if (isFixSubject(commit.subject)) {
      fixReasons.push(`提交 ${commit.sha.slice(0, 12)} 主题命中 fix 前缀：${commit.subject}`)
    }
  }

  const baseResult = {
    root: repoRoot,
    comparisonBase,
    candidate,
    isFix: fixReasons.length > 0,
    fixReasons,
    productFiles: [],
    qualifiedTests: [],
    ignoredTestTouches: [],
    waivers: [],
    evidence: [],
  }

  if (!baseResult.isFix) {
    return { ...baseResult, ok: true, status: 'not-a-fix' }
  }

  const fields = nulFields(git(repoRoot, ['diff', '--name-status', '-z', '--find-renames', comparisonBase, candidate], null))
  const changes = []
  for (let i = 0; i < fields.length && fields[i];) {
    const status = fields[i++]
    const oldPath = fields[i++]
    const path = /^[RC]/.test(status) ? fields[i++] : oldPath
    if (!path || !oldPath) throw new Error('truncated-change-list')
    changes.push({ status, oldPath: normalizeRelPath(oldPath), path: normalizeRelPath(path) })
  }

  const productFiles = []
  const candidateTests = new Map()
  for (const change of changes) {
    if (isProductCodePath(change.path) || isProductCodePath(change.oldPath)) {
      productFiles.push(change.path)
    }
    if (change.status !== 'D' && isTestFilePath(change.path)) {
      candidateTests.set(change.path, change.oldPath)
    }
  }

  baseResult.productFiles = [...new Set(productFiles)].sort()
  if (baseResult.productFiles.length === 0) {
    return { ...baseResult, ok: true, status: 'no-product-code-changed' }
  }

  const qualifiedTests = []
  const ignoredTestTouches = []
  const previousTestBlobs = candidateTests.size ? testBlobs(repoRoot, comparisonBase) : new Set()
  for (const testPath of [...candidateTests.keys()].sort()) {
    const paths = new Set([candidateTests.get(testPath), testPath])
    const diff = git(repoRoot, ['diff', '--find-renames', '-U0', comparisonBase, candidate, '--', ...paths])
    const blob = regularBlobId(repoRoot, candidate, testPath)
    if (hasMeaningfulAddedCode(diff) && blob && !previousTestBlobs.has(blob)) qualifiedTests.push(testPath)
    else ignoredTestTouches.push(testPath)
  }
  baseResult.qualifiedTests = qualifiedTests
  baseResult.ignoredTestTouches = ignoredTestTouches

  const specChanges = readChangedSpecs(repoRoot, candidate, changes)
  const waivers = newWaivers(repoRoot, comparisonBase, specChanges, commits)
  baseResult.waivers = waivers

  const records = newRegressionRecords(repoRoot, comparisonBase, specChanges, candidateTests)
  if (records.length === 0) {
    const status = qualifiedTests.length || waivers.length ? 'missing-regression-evidence' : 'missing-regression-test'
    return { ...baseResult, ok: false, status }
  }

  const untested = records.filter(record => evidenceMode(record.fields) === 'waived')
  const evidence = records.map(record => checkedEvidence(record, {
    qualifiedTests,
    retainsTest: path => retainsTest(repoRoot, comparisonBase, candidate, changes, path),
    hasWaiver: hasScopedWaiver(record, untested, waivers),
  }))
  if (evidence.some(item => item.issues.length)) {
    return { ...baseResult, evidence, ok: false, status: 'invalid-regression-evidence' }
  }
  const modes = new Set(evidence.map(item => item.mode))
  const status = modes.has('property') ? 'covered' : modes.has('retained') ? 'retained' : 'waived'
  return { ...baseResult, evidence, ok: true, status }
}

export function formatReport(result) {
  const lines = []
  lines.push(`== fix 回归测试门禁 (${result.comparisonBase.slice(0, 12)}..${result.candidate.slice(0, 12)}) ==`)
  if (result.status === 'not-a-fix') {
    lines.push('✅ 非 fix 类变更，跳过回归测试存在性要求。')
    return lines.join('\n')
  }
  lines.push(`触发原因：${result.fixReasons.join('；')}`)
  if (result.status === 'no-product-code-changed') {
    lines.push('✅ 未修改产品源码或运行脚本，放行。')
    return lines.join('\n')
  }
  lines.push(`改动的产品源码/脚本（${result.productFiles.length}）：`)
  for (const file of result.productFiles) lines.push(`  - ${file}`)

  if (result.ok) {
    const labels = { property: '属性用例', retained: '保留原回归', waived: '显式豁免' }
    const prefix = result.status === 'covered' ? '已包含有效回归测试文件，' : ''
    lines.push(`✅ ${prefix}回归记录通过结构校验：`)
    for (const item of result.evidence) {
      lines.push(`  - ${item.ref} / ${item.name} [${labels[item.mode]}]${item.path ? ` ${item.path}` : ''}`)
    }
    lines.push('请评审核对用例、实跑证据及覆盖边界。')
    return lines.join('\n')
  }

  lines.push('')
  if (result.status === 'missing-regression-test') {
    lines.push('❌ 阻断：缺少有效回归测试或已提交的回归记录。')
  } else if (result.status === 'missing-regression-evidence') {
    lines.push(`❌ 阻断：缺少本次新增或更新的「${REGRESSION_EVIDENCE_SECTION}」记录。`)
  } else {
    lines.push('❌ 阻断：以下回归记录缺少可核对的信息。')
    for (const item of result.evidence.filter(item => item.issues.length)) {
      lines.push(`  - ${item.ref} / ${item.name}：${item.issues.join('、')}`)
    }
  }
  if (result.ignoredTestTouches.length > 0) {
    lines.push('   以下测试文件虽有改动，但未新增有效代码行（仅空行、注释或删除不算回归测试）：')
    for (const file of result.ignoredTestTouches) lines.push(`   - ${file}`)
  }
  lines.push('')
  lines.push(`在 specs/*.md 提交 \`## ${REGRESSION_EVIDENCE_SECTION}\`，写清输入范围、性质以及撤回和恢复的实跑结果。`)
  lines.push('无法稳定生成时，保留原回归并填写覆盖边界。无用例可保留时，补交现有显式豁免。')
  lines.push('参考规范：AGENTS.md#一坑一测试、docs/fix-regression-evidence.md')
  return lines.join('\n')
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const options = resolveCliOptions(process.argv.slice(2), process.env)
    const result = verifyFixRegressionTest(options)
    if (options.json) {
      process.stdout.write(JSON.stringify(result, null, 2) + '\n')
    } else {
      process.stdout.write(formatReport(result) + '\n')
    }
    if (!result.ok) process.exitCode = 1
  } catch (error) {
    console.error(`fix 回归测试门禁执行失败：${error.message}`)
    process.exitCode = 1
  }
}
