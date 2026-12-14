#!/usr/bin/env node
/**
 * scripts/lib/silent-catch-core.mjs
 * 静默吞错静态扫描与豁免判定共享核心（供 verify-silent-catch.mjs 与 lib/silent-catch-delta.mjs 无环复用）。
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, extname, join, relative, resolve } from 'node:path'

const SOURCE_EXTENSIONS = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx'])

/**
 * 只扫源码：Markdown、YAML、JSON 等文档与配置不在扫描范围内。
 * 教训：现有写时钩子曾误拦 Markdown 报告。
 */
const SCAN_DIR_RE = /^plugins\/[^/]+\/src\//

/** 构建产物目录：`lib/` 由源重建，重复判定只会产生双份报告。 */
const SKIPPED_DIR_SEGMENTS = new Set(['node_modules', 'lib'])

/** 测试与夹具目录：同样的代码在测试里出现不算产品路径吞错。 */
const TEST_SEGMENTS = new Set([
  'tests',
  'test',
  '__tests__',
  'fixtures',
  '__fixtures__',
  '__mocks__',
  'e2e',
])

/** 随包第三方编辑器目录（MIT OpenReel），不得修改也不参与门禁判定。 */
export const VENDOR_PREFIXES = ['plugins/omnimux-clip/src/client/openreel/']

export const RULES = {
  SC1: 'empty-catch',
  SC2: 'comment-only-catch',
  SC3: 'untraced-catch',
}

/** 确证形态：catch 体内没有任何可执行语句。其余（SC3）为疑似形态。 */
export const DEFINITE_RULES = new Set(['SC1', 'SC2'])

export const SCOPE_NOTE = 'plugins/*/src/** 的 .js/.mjs/.cjs/.ts/.tsx/.jsx'

export const CALIBER_NOTE =
  'SC1/SC2 为确证形态（catch 体内没有任何可执行语句，含跨行）；' +
  'SC3 为疑似形态（有语句但不抛错、不记日志、不上报）。本脚本自报数为唯一基线。'

/**
 * catch 体内的「痕迹」信号：向上抛错、写日志、上报、或把错误交给回调。
 * 命中任意一条即认为该 catch 没有静默吞错。
 */
const TRACE_RE = new RegExp(
  [
    '\\bthrow\\b',
    '\\bconsole\\s*\\.',
    '\\b(?:logger|log)\\s*\\.',
    '\\b(?:warn|error|info|debug|trace|fatal)\\s*\\(',
    '\\breport\\w*\\s*\\(',
    '\\btelemetry\\b',
    '\\bemitWarning\\b',
    '\\bprocess\\s*\\.\\s*emit\\b',
    '\\bnotify\\w*\\s*\\(',
    '\\btoast\\w*\\s*\\(',
    '\\bshow\\w*(?:Error|Warning|Toast)\\b',
    '\\bhandle\\w*Error\\s*\\(',
    '\\bonError\\s*\\(',
    '\\bfail\\w*\\s*\\(',
    '\\breject\\s*\\(',
    '\\bnext\\s*\\(',
    '\\bcallback\\s*\\(',
    '\\bcb\\s*\\(',
    '\\bemit\\s*\\(',
  ].join('|'),
)

/** 正则字面量判定：这些字符之后出现的 `/` 是正则开始而不是除号。 */
const REGEX_PREFIX_CHARS = new Set([
  '(', ',', '=', ':', '[', '!', '&', '|', '?', '{', ';', '+', '-', '*', '%', '~', '^', '<', '>',
])

const REGEX_PREFIX_KEYWORDS = new Set([
  'return', 'typeof', 'instanceof', 'case', 'in', 'of', 'delete', 'void', 'new', 'do', 'else',
  'yield', 'await', 'default',
])

function hasWorkspacePackageName(packageJsonPath) {
  try {
    const parsed = JSON.parse(readFileSync(packageJsonPath, 'utf8'))
    return parsed?.name === 'omnimux-dsh'
  } catch {
    return false
  }
}

export function findRepoRoot(startDir) {
  let cur = resolve(startDir)
  for (let i = 0; i < 8; i++) {
    if (hasWorkspacePackageName(resolve(cur, 'package.json'))) return cur
    const nested = join(cur, 'plugins')
    if (hasWorkspacePackageName(resolve(nested, 'package.json'))) return nested
    const parent = dirname(cur)
    if (parent === cur) break
    cur = parent
  }
  return resolve(startDir)
}

export function toPosix(p) {
  return p.replace(/\\/g, '/')
}

export function isScannableSource(relPath) {
  const rel = toPosix(relPath)
  if (!SCAN_DIR_RE.test(rel)) return false
  if (!SOURCE_EXTENSIONS.has(extname(rel))) return false
  if (VENDOR_PREFIXES.some((p) => rel.startsWith(p))) return false
  const segments = rel.split('/')
  if (segments.some((s) => SKIPPED_DIR_SEGMENTS.has(s) || TEST_SEGMENTS.has(s))) return false
  const base = segments[segments.length - 1]
  if (/\.(?:test|spec)\.[^.]+$/.test(base)) return false
  if (/^(?:test|spec)-/.test(base)) return false
  return true
}

export function pluginOf(relPath) {
  const segments = toPosix(relPath).split('/')
  return segments[0] === 'plugins' ? segments[1] : ''
}

function walk(dir, acc, root) {
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return acc
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules') continue
      walk(full, acc, root)
    } else if (entry.isFile()) {
      const rel = toPosix(relative(root, full))
      if (isScannableSource(rel)) acc.push(rel)
    }
  }
  return acc
}

/** @returns {string[]} 仓库相对（POSIX）的待扫描文件清单，已排序。 */
export function listScanTargets(root) {
  const abs = join(root, 'plugins')
  if (!existsSync(abs) || !statSync(abs).isDirectory()) return []
  return walk(abs, [], root).sort()
}

/** 判断 src[i] 处的 `/` 是否开启一个正则字面量（需要前一显著字符/标识符）。 */
function startsRegex(prevChar, prevWord) {
  if (!prevChar) return true
  if (REGEX_PREFIX_CHARS.has(prevChar)) return true
  return REGEX_PREFIX_KEYWORDS.has(prevWord)
}

/** 正则字面量的收尾下标；同一行内找不到收尾则返回 -1（说明其实是除号）。 */
function regexEnd(src, start) {
  let i = start + 1
  let inClass = false
  while (i < src.length) {
    const c = src[i]
    if (c === '\n') return -1
    if (c === '\\') {
      i += 2
      continue
    }
    if (c === '[') inClass = true
    else if (c === ']') inClass = false
    else if (c === '/' && !inClass) return i
    i++
  }
  return -1
}

/**
 * 把注释、字符串、模板字面量与正则字面量替换成空格（保留长度与换行）。
 * 这样后续的括号配对与关键字匹配不会被字符串内容或注释误导。
 */
export function maskSource(src) {
  const out = src.split('')
  const blank = (i) => {
    if (i < src.length && src[i] !== '\n') out[i] = ' '
  }
  let prevChar = ''
  let prevWord = ''
  let i = 0
  while (i < src.length) {
    const c = src[i]
    const n = src[i + 1]

    if (c === '/' && n === '/') {
      while (i < src.length && src[i] !== '\n') {
        out[i] = ' '
        i++
      }
      continue
    }

    if (c === '/' && n === '*') {
      out[i] = ' '
      out[i + 1] = ' '
      i += 2
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) {
        blank(i)
        i++
      }
      if (i < src.length) {
        out[i] = ' '
        out[i + 1] = ' '
        i += 2
      }
      continue
    }

    if (c === '"' || c === "'" || c === '`') {
      const quote = c
      out[i] = ' '
      i++
      while (i < src.length) {
        if (src[i] === '\\') {
          blank(i)
          blank(i + 1)
          i += 2
          continue
        }
        if (src[i] === quote) {
          out[i] = ' '
          i++
          break
        }
        blank(i)
        i++
      }
      prevChar = 'x'
      prevWord = ''
      continue
    }

    if (c === '/' && startsRegex(prevChar, prevWord)) {
      const end = regexEnd(src, i)
      if (end >= 0) {
        for (let k = i; k <= end; k++) blank(k)
        i = end + 1
        prevChar = 'x'
        prevWord = ''
        continue
      }
    }

    if (/\s/.test(c)) {
      i++
      continue
    }

    if (/[A-Za-z0-9_$]/.test(c)) {
      prevWord = /[A-Za-z0-9_$]/.test(prevChar) ? prevWord + c : c
      prevChar = c
    } else {
      prevChar = c
      prevWord = ''
    }
    i++
  }
  return out.join('')
}

const CATCH_RE = /(?<![\w$.])catch\s*(?:\(([^)]*)\))?\s*\{/g

/**
 * catch 子句必须紧跟在 `try { ... }` 的收尾 `}` 之后。
 * 这条约束排除 `.catch(...)` 调用与 class/object 里名为 catch 的方法。
 */
function precededByTryBlock(masked, start) {
  let i = start - 1
  while (i >= 0 && /\s/.test(masked[i])) i--
  if (i < 0 || masked[i] !== '}') return false
  let depth = 0
  for (; i >= 0; i--) {
    if (masked[i] === '}') depth++
    else if (masked[i] === '{') {
      depth--
      if (depth === 0) break
    }
  }
  if (i < 0) return false
  let j = i - 1
  while (j >= 0 && /\s/.test(masked[j])) j--
  if (j < 2) return false
  if (masked.slice(j - 2, j + 1) !== 'try') return false
  // 词边界：排除以 "try" 结尾的标识符（entry 一类）。
  return j - 3 < 0 || !/[A-Za-z0-9_$]/.test(masked[j - 3])
}

function matchBrace(masked, openIndex) {
  let depth = 0
  for (let i = openIndex; i < masked.length; i++) {
    if (masked[i] === '{') depth++
    else if (masked[i] === '}') {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

export function findCatchClauses(masked) {
  const clauses = []
  CATCH_RE.lastIndex = 0
  let m
  while ((m = CATCH_RE.exec(masked)) !== null) {
    const start = m.index
    if (!precededByTryBlock(masked, start)) continue
    const bodyStart = start + m[0].length - 1
    const bodyEnd = matchBrace(masked, bodyStart)
    if (bodyEnd < 0) continue
    clauses.push({ start, bodyStart, bodyEnd, hasBinding: Boolean(m[1]) })
    // 故意不跳过 body：catch 体内嵌套的 try/catch 同样要计入存量。
  }
  return clauses
}

function lineOf(text, index) {
  let line = 1
  for (let i = 0; i < index && i < text.length; i++) {
    if (text[i] === '\n') line++
  }
  return line
}

function oneLine(text, max = 120) {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max)}…` : flat
}

/**
 * 扫描单个文件内容，返回命中列表（未做豁免过滤）。
 * bodyKey 是 catch 体的归一化摘要：用于跨版本增量比对（行号漂移不影响判定），
 * 见 scripts/lib/silent-catch-delta.mjs。它不改变任何现有规则口径。
 * @returns {{rule: string, line: number, form: string, detail: string, bodyKey: string}[]}
 */
export function scanContent(relPath, content) {
  if (!isScannableSource(relPath)) return []
  const masked = maskSource(content)
  const hits = []
  for (const clause of findCatchClauses(masked)) {
    const rawBody = content.slice(clause.bodyStart + 1, clause.bodyEnd)
    const codeBody = masked.slice(clause.bodyStart + 1, clause.bodyEnd)
    const line = lineOf(masked, clause.start)
    const detail = oneLine(content.slice(clause.start, clause.bodyEnd + 1))
    const bodyKey = createHash('sha1').update(codeBody.replace(/\s+/g, ' ').trim()).digest('hex').slice(0, 16)
    // 单行口径：catch 关键字与收尾 `}` 在同一行。历史基线（279 处）就是这个口径。
    const singleLine = !content.slice(clause.start, clause.bodyEnd + 1).includes('\n')
    if (codeBody.trim() === '') {
      const bare = rawBody.trim() === ''
      hits.push({
        rule: bare ? 'SC1' : 'SC2',
        line,
        form: bare ? 'bare-empty' : 'comment-only',
        singleLine,
        hasBinding: clause.hasBinding,
        detail,
        bodyKey,
      })
      continue
    }
    if (!TRACE_RE.test(codeBody)) {
      hits.push({
        rule: 'SC3',
        line,
        form: 'untraced',
        singleLine,
        hasBinding: clause.hasBinding,
        detail,
        bodyKey,
      })
    }
  }
  return hits
}

export const ALLOWLIST_FILENAME = 'scripts/silent-catch-allowlist.json'

export function loadAllowlist(root) {
  const abs = join(root, ALLOWLIST_FILENAME)
  if (!existsSync(abs)) return { entries: [], errors: [] }
  let doc
  try {
    doc = JSON.parse(readFileSync(abs, 'utf8'))
  } catch (err) {
    return { entries: [], errors: [`${ALLOWLIST_FILENAME} 不是合法 JSON：${err.message}`] }
  }
  const entries = Array.isArray(doc?.entries) ? doc.entries : []
  const errors = []
  entries.forEach((entry, idx) => {
    const where = `${ALLOWLIST_FILENAME} entries[${idx}]`
    if (!entry || typeof entry !== 'object') {
      errors.push(`${where} 必须是对象`)
      return
    }
    if (!Object.prototype.hasOwnProperty.call(RULES, entry.rule)) {
      errors.push(`${where} 的 rule 必须是 ${Object.keys(RULES).join(' / ')} 之一`)
    }
    if (typeof entry.path !== 'string' || entry.path.trim() === '') {
      errors.push(`${where} 缺少 path`)
    }
    if (!Number.isInteger(entry.line) || entry.line < 1) {
      errors.push(`${where} 缺少 line（正整数；行号绑定使修好后必然变成僵尸条目）`)
    }
    if (typeof entry.reason !== 'string' || entry.reason.trim().length < 8) {
      errors.push(`${where} 缺少有意义的 reason（≥8 字），无理由的豁免不予接受`)
    }
  })
  return { entries, errors }
}

function entryMatches(entry, rel, hit) {
  if (toPosix(entry.path) !== rel) return false
  if (entry.rule !== hit.rule) return false
  return entry.line === hit.line
}

/**
 * @returns {{violations: object[], allowed: object[], staleEntries: object[],
 *            byRule: Record<string, number>, byPlugin: Record<string, number>,
 *            byPluginRule: Record<string, Record<string, number>>, total: number}}
 */
export function evaluate(files, allowlist) {
  const violations = []
  const allowed = []
  const matchedAllowlist = new Set()
  const byRule = { SC1: 0, SC2: 0, SC3: 0 }
  const byPlugin = {}
  const byPluginRule = {}
  /** 口径对照：单行 = catch 关键字与收尾 `}` 同行（历史基线 279 处用的就是这个口径）。 */
  const byCaliber = { singleLine: 0, multiLine: 0, singleLineSc1: 0, singleLineDefinite: 0, singleLineSuspected: 0 }
  /** 绑定形态：`catch {}`（可选绑定）vs `catch (e) {}`。 */
  const byBinding = { withBinding: 0, withoutBinding: 0 }
  let total = 0

  for (const file of files) {
    const { rel, content } = file
    const plugin = pluginOf(rel)
    for (const hit of scanContent(rel, content)) {
      total++
      byRule[hit.rule] = (byRule[hit.rule] || 0) + 1
      byPlugin[plugin] = (byPlugin[plugin] || 0) + 1
      byPluginRule[plugin] = byPluginRule[plugin] || { SC1: 0, SC2: 0, SC3: 0 }
      byPluginRule[plugin][hit.rule] = (byPluginRule[plugin][hit.rule] || 0) + 1

      if (hit.hasBinding) byBinding.withBinding++
      else byBinding.withoutBinding++

      if (hit.singleLine) {
        byCaliber.singleLine++
        if (hit.rule === 'SC1') byCaliber.singleLineSc1++
        if (DEFINITE_RULES.has(hit.rule)) byCaliber.singleLineDefinite++
        else byCaliber.singleLineSuspected++
      } else {
        byCaliber.multiLine++
      }

      const idx = allowlist.entries.findIndex((entry) => entryMatches(entry, rel, hit))
      if (idx >= 0) {
        matchedAllowlist.add(idx)
        allowed.push({ path: rel, ...hit, reason: allowlist.entries[idx].reason })
        continue
      }
      violations.push({ path: rel, ...hit })
    }
  }

  const staleEntries = allowlist.entries
    .map((entry, idx) => ({ entry, idx }))
    .filter(({ idx }) => !matchedAllowlist.has(idx))

  return { violations, allowed, staleEntries, byRule, byPlugin, byPluginRule, byCaliber, byBinding, total }
}
