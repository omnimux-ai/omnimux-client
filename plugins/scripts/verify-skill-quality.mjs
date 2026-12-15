#!/usr/bin/env node
/**
 * OmniMux Skill 套件静态质量门禁（零外部 npm 依赖，CI 无 node_modules 环境可直接运行）。
 *
 * 检查六个质量维度：
 * - Q1：YAML frontmatter 合法性、目录名与 name 一致性、禁用历史驼峰键与空 description。
 * - Q2：入口 `SKILL.md` 渐进式披露长度预算（<= 140 行 且 <= 11,000 字节）。
 * - Q3：`SKILL.md` 与 `references` 内相对链接、`#anchor` 与随附资产路径可达性，以及 `scripts/*.{js,mjs}`、`schemas/*.json` 语法有效性。
 * - Q4：`SKILL.md` 与 `references` 内 Markdown 引用的 OmniMux 工具名必须真实存在于插件运行时工具真源（复用 `verify-skill-hygiene.mjs`）。
 * - Q5：非显式外部向导（`hypit-setup`）不得残留外部运行态契约与本机绝对路径；`SKILL.md` 中文正文中点仅作非阻断 warning。
 * - Q6：`DEFAULT_MARKET_EXPERTS` 专家声明的 `toolDomains` 完整覆盖其挂载 `skills[]` 所引用的受管工具域。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  CONCRETE_TOOL_REF_RE,
  NON_TOOL_IDENTIFIERS,
  collectRegisteredRuntimeTools,
} from './verify-skill-hygiene.mjs'

export const MAX_SKILL_LINES = 140
export const MAX_SKILL_BYTES = 11_000
export const MIN_PARSED_EXPERT_DOMAINS = 15

export const FORBIDDEN_QUALITY_FRONTMATTER_KEYS = new Set([
  'disableModelInvocation',
  'modelInvocable',
  'userInvocable',
  'model-invocable',
])

const MIDDLE_DOT = '\u00b7'
const EXTERNAL_LEAK_RE = /(?:\bhypit\b|\.svml\b|\.svs\b|\.svrun\b|\/Users\/|~\/\.claude|~\/\.codex|C:\\Users\\)/i
const RUNTIME_TOKEN_RE = /\b([a-z][a-z0-9_]+)\b/g
const MARKDOWN_LINK_RE = /\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g
const INLINE_ASSET_PATH_RE = /`((?:references|schemas|scripts|templates|assets)\/[^`\s*{}<>]+)`/g

/**
 * 解析 `SKILL.md` 顶部 YAML frontmatter 的顶层键与值（纯字符串实现，避免引入外部依赖）。
 * @param {string} raw
 * @returns {{ hasFrontmatter: boolean; keys: string[]; metadata: Record<string, string>; body: string }}
 */
export function parseSkillFrontmatter(raw) {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/)
  if (!match) {
    return { hasFrontmatter: false, keys: [], metadata: {}, body: raw.trim() }
  }
  const keys = []
  /** @type {Record<string, string>} */
  const metadata = {}
  for (const line of match[1].split(/\r?\n/)) {
    if (!line || /^\s/.test(line) || line.startsWith('#')) continue
    const idx = line.indexOf(':')
    if (idx <= 0) continue
    const key = line.slice(0, idx).trim()
    if (!key) continue
    const value = line.slice(idx + 1).trim().replace(/^["']|["']$/g, '')
    keys.push(key)
    metadata[key] = value
  }
  return { hasFrontmatter: true, keys, metadata, body: match[2].trim() }
}

/**
 * 将 Markdown 围栏代码块内容置空并保留原始行号映射，避免代码块内示例触发链接检查。
 * @param {string} raw
 * @returns {string}
 */
export function stripFencedCodeBlocks(raw) {
  const lines = raw.split(/\r?\n/)
  /** @type {string[]} */
  const out = []
  let activeFenceChar = ''
  let activeFenceLen = 0
  for (const line of lines) {
    const m = line.match(/^\s*(`{3,}|~{3,})(.*)$/)
    if (!activeFenceChar && m) {
      activeFenceChar = m[1][0]
      activeFenceLen = m[1].length
      out.push('')
      continue
    }
    if (activeFenceChar && m && m[1][0] === activeFenceChar && m[1].length >= activeFenceLen && !m[2].trim()) {
      activeFenceChar = ''
      activeFenceLen = 0
      out.push('')
      continue
    }
    out.push(activeFenceChar ? '' : line)
  }
  return out.join('\n')
}

/**
 * 按 GitHub 标题锚点口径生成 heading slug，并保留重复计数后缀规则。
 * @param {string} heading
 * @returns {string}
 */
export function slugifyHeading(heading) {
  return heading
    .replace(/\s+#+\s*$/, '')
    .replace(/`([^`]+)`/g, '$1')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s+/g, '-')
}

/**
 * 收集 Markdown 文档（非围栏代码部分）的全部合法标题锚点。
 * @param {string} rawMarkdown
 * @returns {Set<string>}
 */
function collectMarkdownAnchors(rawMarkdown) {
  const stripped = stripFencedCodeBlocks(rawMarkdown)
  const anchors = new Set()
  /** @type {Map<string, number>} */
  const seenCount = new Map()
  for (const match of stripped.matchAll(/^#{1,6}\s+(.+)$/gm)) {
    const base = slugifyHeading(match[1])
    if (!base) continue
    const prev = seenCount.get(base) || 0
    seenCount.set(base, prev + 1)
    anchors.add(prev === 0 ? base : `${base}-${prev}`)
  }
  return anchors
}

/**
 * 递归收集目录下的匹配文件，按字典序返回。
 * @param {string} rootDir
 * @param {(absPath: string, name: string) => boolean} predicate
 * @returns {string[]}
 */
function walkFiles(rootDir, predicate) {
  if (!existsSync(rootDir)) return []
  /** @type {string[]} */
  const results = []
  function visit(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name.startsWith('.') || entry.name === '__pycache__' || entry.name === 'node_modules') continue
      const fullPath = join(dir, entry.name)
      if (entry.isDirectory()) {
        visit(fullPath)
      } else if (entry.isFile() && predicate(fullPath, entry.name)) {
        results.push(fullPath)
      }
    }
  }
  visit(rootDir)
  return results
}

function isInside(parentDir, childPath) {
  const rel = relative(resolve(parentDir), resolve(childPath))
  return rel === '' || (!rel.startsWith('..') && !rel.startsWith('/') && !rel.includes('..\\'))
}

/**
 * 发现随产品分发的全部 Skill（插件内建、市场目录 Skill、随包专家技能）。
 * @param {string} pluginsWorkspaceRoot
 * @returns {Array<{ kind: 'plugin' | 'catalog' | 'expert'; slug: string; pluginName: string; skillDir: string; entryFile: string; relDir: string }>}
 */
export function discoverShippedSkills(pluginsWorkspaceRoot) {
  const packagesDir = join(pluginsWorkspaceRoot, 'plugins')
  /** @type {Array<{ kind: 'plugin' | 'catalog' | 'expert'; slug: string; pluginName: string; skillDir: string; entryFile: string; relDir: string }>} */
  const discovered = []
  if (!existsSync(packagesDir)) return discovered

  for (const pluginEntry of readdirSync(packagesDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!pluginEntry.isDirectory() || pluginEntry.name.startsWith('.')) continue
    const pluginSkillsDir = join(packagesDir, pluginEntry.name, 'skills')
    if (existsSync(pluginSkillsDir) && lstatSync(pluginSkillsDir).isDirectory()) {
      for (const skillEntry of readdirSync(pluginSkillsDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        if (!skillEntry.isDirectory() || skillEntry.name.startsWith('.')) continue
        const skillDir = join(pluginSkillsDir, skillEntry.name)
        const entryFile = join(skillDir, 'SKILL.md')
        if (existsSync(entryFile)) {
          discovered.push({
            kind: 'plugin',
            slug: skillEntry.name,
            pluginName: pluginEntry.name,
            skillDir,
            entryFile,
            relDir: relative(pluginsWorkspaceRoot, skillDir).replace(/\\/g, '/'),
          })
        }
      }
    }
  }

  const catalogSkillsDir = join(packagesDir, 'omnimux-market', 'catalog', 'skills')
  if (existsSync(catalogSkillsDir) && lstatSync(catalogSkillsDir).isDirectory()) {
    for (const skillEntry of readdirSync(catalogSkillsDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!skillEntry.isDirectory() || skillEntry.name.startsWith('.')) continue
      const skillDir = join(catalogSkillsDir, skillEntry.name)
      const entryFile = join(skillDir, 'SKILL.md')
      if (existsSync(entryFile)) {
        discovered.push({
          kind: 'catalog',
          slug: skillEntry.name,
          pluginName: 'omnimux-market',
          skillDir,
          entryFile,
          relDir: relative(pluginsWorkspaceRoot, skillDir).replace(/\\/g, '/'),
        })
      }
    }
  }

  const catalogExpertsDir = join(packagesDir, 'omnimux-market', 'catalog', 'experts')
  if (existsSync(catalogExpertsDir) && lstatSync(catalogExpertsDir).isDirectory()) {
    for (const expertEntry of readdirSync(catalogExpertsDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!expertEntry.isDirectory() || expertEntry.name.startsWith('.')) continue
      const expertSkillsDir = join(catalogExpertsDir, expertEntry.name, 'skills')
      if (!existsSync(expertSkillsDir) || !lstatSync(expertSkillsDir).isDirectory()) continue
      for (const skillEntry of readdirSync(expertSkillsDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        if (!skillEntry.isDirectory() || skillEntry.name.startsWith('.')) continue
        const skillDir = join(expertSkillsDir, skillEntry.name)
        const entryFile = join(skillDir, 'SKILL.md')
        if (existsSync(entryFile)) {
          discovered.push({
            kind: 'expert',
            slug: skillEntry.name,
            pluginName: `omnimux-market/${expertEntry.name}`,
            skillDir,
            entryFile,
            relDir: relative(pluginsWorkspaceRoot, skillDir).replace(/\\/g, '/'),
          })
        }
      }
    }
  }

  return discovered
}

/**
 * 从字符串文本字面量中按均衡括号切割顶层 `{ ... }` 对象字面量，忽略字符串与注释内花括号。
 * @param {string} source
 * @param {number} arrayStartIndex 指向 `[` 的下标
 * @returns {string[]}
 */
function extractTopLevelObjectBlocks(source, arrayStartIndex) {
  /** @type {string[]} */
  const blocks = []
  let depth = 0
  let inQuote = ''
  let escaped = false
  let inLineComment = false
  let inBlockComment = false
  let objStart = -1

  for (let i = arrayStartIndex; i < source.length; i += 1) {
    const ch = source[i]
    const next = source[i + 1] || ''
    if (inLineComment) {
      if (ch === '\n') inLineComment = false
      continue
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false
        i += 1
      }
      continue
    }
    if (inQuote) {
      if (escaped) {
        escaped = false
        continue
      }
      if (ch === '\\') {
        escaped = true
        continue
      }
      if (ch === inQuote) inQuote = ''
      continue
    }
    if (ch === '/' && next === '/') {
      inLineComment = true
      i += 1
      continue
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true
      i += 1
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      inQuote = ch
      continue
    }
    if (ch === '[' && depth === 0) {
      depth = 1
      continue
    }
    if (ch === ']' && depth === 1) break
    if (ch === '{') {
      if (depth === 1) objStart = i
      depth += 1
    } else if (ch === '}') {
      depth -= 1
      if (depth === 1 && objStart !== -1) {
        blocks.push(source.slice(objStart, i + 1))
        objStart = -1
      }
    }
  }

  return blocks
}

function extractStringArrayLiterals(fragment) {
  return [...fragment.matchAll(/(['"])([^'"]+)\1/g)].map((m) => m[2])
}

/**
 * 从 `expert-tool-domains.ts` 解析 `MANAGED_DOMAIN_RULES`。
 * @param {string} source
 * @returns {Record<string, { prefixes: string[]; exact: string[] }>}
 */
export function parseManagedDomainRules(source) {
  const anchor = source.indexOf('MANAGED_DOMAIN_RULES')
  if (anchor === -1) return {}
  const eqIndex = source.indexOf('=', anchor)
  if (eqIndex === -1) return {}
  const openBrace = source.indexOf('{', eqIndex)
  if (openBrace === -1) return {}

  // 查找匹配的闭合大括号
  let depth = 0
  let inQuote = ''
  let escaped = false
  let closeBrace = -1
  for (let i = openBrace; i < source.length; i += 1) {
    const ch = source[i]
    if (inQuote) {
      if (escaped) {
        escaped = false
        continue
      }
      if (ch === '\\') {
        escaped = true
        continue
      }
      if (ch === inQuote) inQuote = ''
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      inQuote = ch
      continue
    }
    if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) {
        closeBrace = i
        break
      }
    }
  }
  if (closeBrace === -1) return {}

  const body = source.slice(openBrace + 1, closeBrace)
  /** @type {Record<string, { prefixes: string[]; exact: string[] }>} */
  const rules = {}
  for (const match of body.matchAll(/^\s*([a-z][a-z0-9_]*)\s*:\s*Object\.freeze\(\{([\s\S]*?)^\s*\}\),?/gm)) {
    const domain = match[1]
    const ruleText = match[2]
    const prefixesMatch = ruleText.match(/prefixes\s*:\s*Object\.freeze\(\[([^\]]*)\]\)/)
    const exactMatch = ruleText.match(/exact\s*:\s*Object\.freeze\(\[([^\]]*)\]\)/)
    rules[domain] = {
      prefixes: prefixesMatch ? extractStringArrayLiterals(prefixesMatch[1]) : [],
      exact: exactMatch ? extractStringArrayLiterals(exactMatch[1]) : [],
    }
  }
  return rules
}

/**
 * 根据解析出的域规则判定工具所属受管域，未纳管的共享 Hub 工具返回 null。
 * @param {string} toolName
 * @param {Record<string, { prefixes: string[]; exact: string[] }>} rules
 * @returns {string | null}
 */
export function resolveManagedDomain(toolName, rules) {
  for (const [domain, rule] of Object.entries(rules)) {
    if (rule.exact.includes(toolName)) return domain
    if (rule.prefixes.some((prefix) => toolName.startsWith(prefix))) return domain
  }
  return null
}

/**
 * 从 `expert-market.ts` 解析 `DEFAULT_MARKET_EXPERTS` 顶层专家条目。
 * @param {string} source
 * @returns {Array<{ id: string; skills: string[]; toolDomains: string[] }>}
 */
export function parseDefaultMarketExperts(source) {
  const anchor = source.indexOf('DEFAULT_MARKET_EXPERTS')
  if (anchor === -1) return []
  const eqIndex = source.indexOf('=', anchor)
  if (eqIndex === -1) return []
  const arrayStart = source.indexOf('[', eqIndex)
  if (arrayStart === -1) return []

  const blocks = extractTopLevelObjectBlocks(source, arrayStart)
  /** @type {Array<{ id: string; skills: string[]; toolDomains: string[] }>} */
  const experts = []
  for (const block of blocks) {
    const idMatch = block.match(/^\{\s*(?:\/\/[^\n]*\n\s*)?id\s*:\s*(['"])([^'"]+)\1/)
    if (!idMatch) continue
    const skillsMatch = block.match(/\bskills\s*:\s*\[([^\]]*)\]/)
    const domainsMatch = block.match(/\btoolDomains\s*:\s*\[([^\]]*)\]/)
    experts.push({
      id: idMatch[2],
      skills: skillsMatch ? extractStringArrayLiterals(skillsMatch[1]) : [],
      toolDomains: domainsMatch ? extractStringArrayLiterals(domainsMatch[1]) : [],
    })
  }
  return experts
}

/**
 * 执行 Q1–Q5 单技能检查并将问题写入 `issues`。
 */
function inspectSingleSkill({ skill, pluginsWorkspaceRoot, registeredTools, issues, counters }) {
  const entryRel = relative(pluginsWorkspaceRoot, skill.entryFile).replace(/\\/g, '/')
  const rawEntry = readFileSync(skill.entryFile, 'utf8')
  const { hasFrontmatter, keys, metadata } = parseSkillFrontmatter(rawEntry)

  // Q1: YAML frontmatter 与 slug 一致性
  if (!hasFrontmatter) {
    issues.push({
      code: 'missing-frontmatter',
      severity: 'error',
      path: entryRel,
      message: `${entryRel} 缺少合法的顶部 YAML frontmatter (--- ... ---)`,
    })
  } else {
    for (const key of keys) {
      if (FORBIDDEN_QUALITY_FRONTMATTER_KEYS.has(key)) {
        issues.push({
          code: 'forbidden-frontmatter-key',
          severity: 'error',
          path: entryRel,
          message: `${entryRel} 使用了禁止的 frontmatter 键 "${key}"`,
        })
      }
    }
    const declaredName = String(metadata.name || '').trim()
    if (declaredName !== skill.slug) {
      issues.push({
        code: 'skill-slug-mismatch',
        severity: 'error',
        path: entryRel,
        message: `${entryRel} 的 frontmatter name (${declaredName || 'empty'}) 与目录 slug (${skill.slug}) 不一致`,
      })
    }
    if (!String(metadata.description || '').trim()) {
      issues.push({
        code: 'missing-skill-description',
        severity: 'error',
        path: entryRel,
        message: `${entryRel} 缺少非空 description`,
      })
    }
  }

  // Q2: 入口 SKILL.md 体积预算
  const lineCount = rawEntry.split(/\r?\n/).length
  const byteLength = Buffer.byteLength(rawEntry, 'utf8')
  if (lineCount > MAX_SKILL_LINES || byteLength > MAX_SKILL_BYTES) {
    issues.push({
      code: 'skill-entry-oversized',
      severity: 'error',
      path: entryRel,
      message: `${entryRel} 超出渐进式披露入口预算 (${lineCount} 行 / ${byteLength} B，上限 ${MAX_SKILL_LINES} 行 / ${MAX_SKILL_BYTES} B)`,
    })
  }

  // Q5 (非阻断风格提示): SKILL.md 中的中文中点
  if (rawEntry.includes(MIDDLE_DOT)) {
    issues.push({
      code: 'middle-dot-in-skill-prose',
      severity: 'warning',
      path: entryRel,
      message: `${entryRel} 含有中文中点字符，建议改用冒号、顿号或空格`,
    })
  }

  // 收集当前 Skill 下的所有 Markdown 文件（SKILL.md + references/**/*.md）
  const referenceMds = walkFiles(join(skill.skillDir, 'references'), (_p, name) => name.endsWith('.md'))
  counters.referenceFileCount += referenceMds.length
  const markdownFiles = [skill.entryFile, ...referenceMds]

  /** @type {Map<string, Set<string>>} */
  const anchorCache = new Map()
  const getAnchors = (targetFile) => {
    if (!anchorCache.has(targetFile)) {
      anchorCache.set(targetFile, collectMarkdownAnchors(readFileSync(targetFile, 'utf8')))
    }
    return anchorCache.get(targetFile)
  }

  const repoRootGuess = resolve(pluginsWorkspaceRoot, '..')

  for (const mdFile of markdownFiles) {
    const mdRaw = readFileSync(mdFile, 'utf8')
    const mdRel = relative(pluginsWorkspaceRoot, mdFile).replace(/\\/g, '/')
    const strippedForLinks = stripFencedCodeBlocks(mdRaw)
    // 移除行内反引号片段再匹配 Markdown 链接，避免示例文本误报
    const strippedMarkdownText = strippedForLinks.replace(/`[^`\n]+`/g, '')

    // Q3a: 相对 Markdown 链接与 #anchor
    for (const match of strippedMarkdownText.matchAll(MARKDOWN_LINK_RE)) {
      const target = match[1].trim()
      if (!target || /^(?:https?:|mailto:|tel:|data:)/i.test(target)) continue
      if (target.includes('{') || target.includes('<') || target.includes('*')) continue
      const [filePart, anchorPart] = target.split('#')
      const resolvedTarget = filePart ? resolve(dirname(mdFile), filePart) : mdFile
      if (!isInside(repoRootGuess, resolvedTarget)) {
        issues.push({
          code: 'broken-skill-relative-link',
          severity: 'error',
          path: mdRel,
          message: `${mdRel} 存在越界相对链接: ${target}`,
        })
        continue
      }
      if (!existsSync(resolvedTarget)) {
        issues.push({
          code: 'broken-skill-relative-link',
          severity: 'error',
          path: mdRel,
          message: `${mdRel} 链接目标不存在: ${target}`,
        })
        continue
      }
      if (anchorPart) {
        let decodedAnchor = anchorPart
        try {
          decodedAnchor = decodeURIComponent(anchorPart)
        } catch {
          // 保留原始锚点文本以便匹配报错
        }
        const anchors = getAnchors(resolvedTarget)
        if (!anchors.has(decodedAnchor.toLowerCase())) {
          issues.push({
            code: 'broken-skill-anchor-link',
            severity: 'error',
            path: mdRel,
            message: `${mdRel} 链接锚点不存在: ${target}`,
          })
        }
      }
    }

    // Q3b: 行内反引号相对资产路径
    for (const match of strippedForLinks.matchAll(INLINE_ASSET_PATH_RE)) {
      const assetRel = match[1].replace(/[),.:;]+$/, '')
      if (!assetRel || assetRel.endsWith('/')) continue
      const resolvedAsset = resolve(skill.skillDir, assetRel)
      if (!isInside(skill.skillDir, resolvedAsset) || !existsSync(resolvedAsset)) {
        issues.push({
          code: 'broken-skill-inline-asset-path',
          severity: 'error',
          path: mdRel,
          message: `${mdRel} 引用的随附资产不存在: ${assetRel}`,
        })
      }
    }

    // Q4: 工具引用真源一致性（覆盖 SKILL.md 与 references/**/*.md）
    const seenUnknown = new Set()
    for (const match of mdRaw.matchAll(CONCRETE_TOOL_REF_RE)) {
      const toolName = match[1]
      if (toolName.endsWith('_') && mdRaw.charAt((match.index ?? 0) + toolName.length) === '*') continue
      if (NON_TOOL_IDENTIFIERS.has(toolName)) continue
      if (!registeredTools.has(toolName) && !seenUnknown.has(toolName)) {
        seenUnknown.add(toolName)
        issues.push({
          code: 'unregistered-skill-tool-reference',
          severity: 'error',
          path: mdRel,
          message: `${mdRel} 引用了未注册的运行时工具: ${toolName}`,
        })
      }
    }

    // Q5: 外部体系运行态残留或本机路径硬编码（显式外部安装向导 hypit-setup 除外）
    if (skill.slug !== 'hypit-setup') {
      const lines = mdRaw.split(/\r?\n/)
      for (let i = 0; i < lines.length; i += 1) {
        if (EXTERNAL_LEAK_RE.test(lines[i])) {
          issues.push({
            code: 'external-runtime-or-host-path-leak',
            severity: 'error',
            path: mdRel,
            message: `${mdRel}:${i + 1} 存在外部运行态残留或本机路径硬编码`,
          })
        }
      }
    }
  }

  // Q3c: scripts/*.mjs / *.js 语法检查
  const scriptFiles = walkFiles(join(skill.skillDir, 'scripts'), (_p, name) => /\.(?:mjs|js)$/.test(name))
  for (const scriptFile of scriptFiles) {
    counters.scriptCount += 1
    const check = spawnSync(process.execPath, ['--check', scriptFile], { encoding: 'utf8' })
    if (check.error || check.status !== 0) {
      const scriptRel = relative(pluginsWorkspaceRoot, scriptFile).replace(/\\/g, '/')
      issues.push({
        code: 'invalid-skill-script-syntax',
        severity: 'error',
        path: scriptRel,
        message: `${scriptRel} Node 语法检查失败: ${(check.stderr || check.error?.message || '').trim()}`,
      })
    }
  }

  // Q3d: schemas/*.json 与 templates/*.json 合法 JSON 检查
  for (const jsonDirName of ['schemas', 'templates']) {
    const jsonFiles = walkFiles(join(skill.skillDir, jsonDirName), (_p, name) => name.endsWith('.json'))
    for (const jsonFile of jsonFiles) {
      counters.schemaCount += 1
      try {
        JSON.parse(readFileSync(jsonFile, 'utf8'))
      } catch (err) {
        const jsonRel = relative(pluginsWorkspaceRoot, jsonFile).replace(/\\/g, '/')
        issues.push({
          code: 'invalid-skill-json',
          severity: 'error',
          path: jsonRel,
          message: `${jsonRel} JSON 解析失败: ${err instanceof Error ? err.message : String(err)}`,
        })
      }
    }
  }
}

/**
 * Q6: 校验内置市场专家声明的 toolDomains 是否覆盖其挂载 skills 引用到的全部受管工具域。
 */
function verifyExpertToolDomainParity({ pluginsWorkspaceRoot, skills, registeredTools, issues }) {
  const marketSrcDir = join(pluginsWorkspaceRoot, 'plugins', 'omnimux-market', 'src')
  const domainsFile = join(marketSrcDir, 'expert-tool-domains.ts')
  const expertsFile = join(marketSrcDir, 'expert-market.ts')
  if (!existsSync(domainsFile) || !existsSync(expertsFile)) {
    issues.push({
      code: 'missing-expert-domain-source',
      severity: 'error',
      path: 'plugins/omnimux-market/src',
      message: '缺少 expert-tool-domains.ts 或 expert-market.ts，无法完成专家工具域对账',
    })
    return { expertCount: 0, domainCount: 0 }
  }

  const domainRules = parseManagedDomainRules(readFileSync(domainsFile, 'utf8'))
  const domainCount = Object.keys(domainRules).length
  if (domainCount < MIN_PARSED_EXPERT_DOMAINS) {
    issues.push({
      code: 'vacuous-expert-domain-parse',
      severity: 'error',
      path: 'plugins/omnimux-market/src/expert-tool-domains.ts',
      message: `解析到的受管工具域数量异常偏少 (${domainCount} < ${MIN_PARSED_EXPERT_DOMAINS})`,
    })
  }

  const experts = parseDefaultMarketExperts(readFileSync(expertsFile, 'utf8'))
  if (experts.length === 0) {
    issues.push({
      code: 'vacuous-expert-market-parse',
      severity: 'error',
      path: 'plugins/omnimux-market/src/expert-market.ts',
      message: '未能解析到任何 DEFAULT_MARKET_EXPERTS 专家条目',
    })
    return { expertCount: 0, domainCount }
  }

  const skillBySlug = new Map(skills.map((s) => [s.slug, s]))
  for (const expert of experts) {
    const allowedDomains = new Set(expert.toolDomains)
    for (const slug of expert.skills) {
      const skill = skillBySlug.get(slug)
      if (!skill) {
        issues.push({
          code: 'expert-missing-skill',
          severity: 'error',
          path: 'plugins/omnimux-market/src/expert-market.ts',
          message: `专家 ${expert.id} 引用了不存在的技能 ${slug}`,
        })
        continue
      }
      const mdFiles = [
        skill.entryFile,
        ...walkFiles(join(skill.skillDir, 'references'), (_p, name) => name.endsWith('.md')),
      ]
      const reportedGap = new Set()
      for (const mdFile of mdFiles) {
        const text = readFileSync(mdFile, 'utf8')
        const mdRel = relative(pluginsWorkspaceRoot, mdFile).replace(/\\/g, '/')
        for (const match of text.matchAll(RUNTIME_TOKEN_RE)) {
          const token = match[1]
          if (!registeredTools.has(token)) continue
          const requiredDomain = resolveManagedDomain(token, domainRules)
          if (requiredDomain && !allowedDomains.has(requiredDomain)) {
            const gapKey = `${slug}:${token}:${requiredDomain}`
            if (reportedGap.has(gapKey)) continue
            reportedGap.add(gapKey)
            issues.push({
              code: 'expert-skill-tool-domain-gap',
              severity: 'error',
              path: 'plugins/omnimux-market/src/expert-market.ts',
              message: `专家 ${expert.id} 挂载技能 ${slug} (${mdRel}) 引用了工具 ${token}，但 toolDomains 缺少 ${requiredDomain}`,
            })
          }
        }
      }
    }
  }

  return { expertCount: experts.length, domainCount }
}

/**
 * 在指定工作区 `plugins/` 根目录运行完整 Skill 套件质量门禁。
 * @param {{ pluginsRoot?: string }} [options]
 */
export function verifySkillQuality(options = {}) {
  const defaultPluginsRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const pluginsWorkspaceRoot = resolve(options.pluginsRoot || defaultPluginsRoot)
  const packagesDir = join(pluginsWorkspaceRoot, 'plugins')

  /** @type {Array<{ code: string; severity: 'error' | 'warning'; path: string; message: string }>} */
  const issues = []
  const counters = {
    referenceFileCount: 0,
    scriptCount: 0,
    schemaCount: 0,
  }

  const skills = discoverShippedSkills(pluginsWorkspaceRoot)
  if (skills.length === 0) {
    issues.push({
      code: 'vacuous-skill-discovery',
      severity: 'error',
      path: relative(pluginsWorkspaceRoot, packagesDir) || 'plugins',
      message: '未发现任何随包分发的 Skill（防空转阻断）',
    })
  }

  const registeredTools = collectRegisteredRuntimeTools(packagesDir)
  if (registeredTools.size === 0) {
    issues.push({
      code: 'vacuous-runtime-tool-discovery',
      severity: 'error',
      path: relative(pluginsWorkspaceRoot, packagesDir) || 'plugins',
      message: '未扫描到任何已注册的插件运行时工具（防空转阻断）',
    })
  }

  for (const skill of skills) {
    inspectSingleSkill({
      skill,
      pluginsWorkspaceRoot,
      registeredTools,
      issues,
      counters,
    })
  }

  const { expertCount, domainCount } = verifyExpertToolDomainParity({
    pluginsWorkspaceRoot,
    skills,
    registeredTools,
    issues,
  })

  const errors = issues.filter((item) => item.severity === 'error')
  const warnings = issues.filter((item) => item.severity === 'warning')

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    issues,
    summary: {
      skillCount: skills.length,
      referenceFileCount: counters.referenceFileCount,
      scriptCount: counters.scriptCount,
      schemaCount: counters.schemaCount,
      registeredToolCount: registeredTools.size,
      expertCount,
      domainCount,
    },
  }
}

function parseCliArgs(argv) {
  let json = false
  let pluginsRoot = ''
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--json') {
      json = true
    } else if (arg.startsWith('--plugins-root=')) {
      pluginsRoot = arg.slice('--plugins-root='.length)
    } else if (arg === '--plugins-root') {
      if (i + 1 >= argv.length) {
        console.error('verify-skill-quality: --plugins-root 缺少路径参数')
        process.exit(1)
      }
      pluginsRoot = argv[i + 1]
      i += 1
    } else {
      console.error(`verify-skill-quality: 未知参数 ${arg}`)
      process.exit(1)
    }
  }
  return { json, pluginsRoot: pluginsRoot || undefined }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href

if (isMain) {
  const cli = parseCliArgs(process.argv.slice(2))
  const result = verifySkillQuality({ pluginsRoot: cli.pluginsRoot })
  if (cli.json) {
    console.log(JSON.stringify(result, null, 2))
  } else if (result.ok) {
    console.log(
      `✅ verify-skill-quality 通过：检查 ${result.summary.skillCount} 个 Skill、${result.summary.referenceFileCount} 份参考文档、${result.summary.scriptCount} 个脚本、${result.summary.schemaCount} 份 Schema/模板、${result.summary.expertCount} 位内置专家（${result.summary.domainCount} 个受管工具域 / ${result.summary.registeredToolCount} 个已注册工具），0 错误，${result.warnings.length} 条风格提醒。`,
    )
    for (const w of result.warnings) {
      console.warn(`⚠️  [${w.code}] ${w.message}`)
    }
  } else {
    console.error(`❌ verify-skill-quality 失败：发现 ${result.errors.length} 个错误，${result.warnings.length} 条提醒：`)
    for (const issue of result.issues) {
      const tag = issue.severity === 'error' ? 'ERROR' : 'WARN'
      console.error(`- [${tag}:${issue.code}] ${issue.message}`)
    }
  }
  process.exit(result.ok ? 0 : 1)
}
