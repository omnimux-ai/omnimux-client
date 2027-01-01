#!/usr/bin/env node
/**
 * Static dual-shell selector parity gate for plugins/plugins/omnimux/src/client/.
 *
 * Ensures legacy desktop shell selectors (.dshDesktopFrame, .dshDesktopConversationSurface,
 * .dshDesktopRightbarSurface, .dshDesktopSidebarSurface, body[data-dsh-desktop-platform="darwin"])
 * are never introduced without their Next shell (DSH 0.2.2-rc.5 AppFrame) twins unless
 * explicitly marked with `legacy-shell-only: <reason>`.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const PLUGINS_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const DEFAULT_SCAN_ROOT = join(PLUGINS_ROOT, 'plugins', 'omnimux', 'src', 'client')

const EXEMPT_RE = /legacy-shell-only\s*:/i
const CROSS_REGION_EXEMPT_RE = /cross-region-intentional\s*:/i

export const BASE_CROSS_REGION_SIDEBAR_CLASSES = Object.freeze([
  'iconButton',
  'moreAnchor',
  'moreMenu',
  'session',
])

const PORTALED_CROSS_REGION_CLASSES = new Set(['moreMenu'])
const PORTALED_DISCRIMINATOR_RE = /data-match-anchor-width|data-anchor-align|data-omnimux-guide-more-item|GUIDE_MORE_ITEM_ATTR|data-sidebar-right-/
const IN_TREE_DISCRIMINATOR_RE = /data-pane\s*=\s*["']sidebar["']|sidebarCol|panelList|SIDEBAR_SCOPE|SIDEBAR_COLUMN_SELECTOR|data-sidebar-right-|data-rightbar-col|rightbarCol|data-omnimux-nav-rail|NAV_RAIL_SELECTOR|data-match-anchor-width|data-anchor-align|data-omnimux-guide-more-item|GUIDE_MORE_ITEM_ATTR/

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function buildClassAttrRe(cls) {
  return new RegExp(`\\[class\\*=\\s*(?:\\\\?["'])?\\s*${escapeRegExp(cls)}(?:(?=[_\\-\\s"'\\\\\\]])|$)`)
}

function stripCssCommentsAndStrings(source) {
  return source.replace(/\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'/g, (tok) => (
    tok.replace(/[^\n]/g, ' ')
  ))
}

function collectCssModuleClasses(dir, out = new Set()) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'lib') continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      collectCssModuleClasses(full, out)
    } else if (entry.isFile() && entry.name.endsWith('.module.css')) {
      const content = stripCssCommentsAndStrings(readFileSync(full, 'utf8'))
      for (const match of content.matchAll(/\.([a-zA-Z][a-zA-Z0-9_-]{3,})\b/g)) {
        out.add(match[1])
      }
    }
  }
  return out
}

/**
 * Collect CSS Module class names shared by DSH `ui-sidebar` and `ui-sidebar-right`.
 * Falls back to `BASE_CROSS_REGION_SIDEBAR_CLASSES` when the submodule is absent.
 * @param {string} [repoRoot]
 * @returns {string[]}
 */
export function collectSharedSidebarClasses(repoRoot = resolve(PLUGINS_ROOT, '..')) {
  const leftDir = join(repoRoot, 'app/deepseek-harness/packages/client/ui-sidebar')
  const rightDir = join(repoRoot, 'app/deepseek-harness/packages/client/ui-sidebar-right')
  if (!existsSync(leftDir) || !existsSync(rightDir)) {
    return [...BASE_CROSS_REGION_SIDEBAR_CLASSES]
  }
  const left = collectCssModuleClasses(leftDir)
  const right = collectCssModuleClasses(rightDir)
  const shared = new Set(BASE_CROSS_REGION_SIDEBAR_CLASSES)
  for (const cls of left) {
    if (right.has(cls)) shared.add(cls)
  }
  return [...shared].sort()
}

const DEFAULT_SHARED_SIDEBAR_CLASSES = collectSharedSidebarClasses()

const CSS_TWIN_RULES = [
  {
    name: 'legacy-frame-missing-next-twin',
    legacyRe: /\.dshDesktopFrame\b/,
    nextRe: /\[class\*=["']frame["']\]/,
    hint: 'Add [class*="frame"] twin alongside .dshDesktopFrame',
  },
  {
    name: 'legacy-conversation-surface-missing-next-twin',
    legacyRe: /\.dshDesktopConversationSurface\b/,
    nextRe: /\[class\*=["']centerCol["']\]/,
    hint: 'Add [class*="centerCol"] twin alongside .dshDesktopConversationSurface',
  },
  {
    name: 'legacy-rightbar-surface-missing-next-twin',
    legacyRe: /\.dshDesktopRightbarSurface\b/,
    nextRe: /\[data-rightbar-col\]|\[class\*=["']rightbarCol["']\]/,
    hint: 'Add [data-rightbar-col] / [class*="rightbarCol"] twin alongside .dshDesktopRightbarSurface',
  },
  {
    name: 'legacy-sidebar-surface-missing-next-twin',
    legacyRe: /\.dshDesktopSidebarSurface\b/,
    nextRe: /\[class\*=["']sidebarCol["']\]|\[data-pane=["']sidebar["']\]/,
    hint: 'Add [class*="sidebarCol"] or [data-pane="sidebar"] twin alongside .dshDesktopSidebarSurface',
  },
  {
    name: 'legacy-darwin-platform-missing-next-twin',
    legacyRe: /body\[data-dsh-desktop-platform=["']darwin["']\]/,
    nextRe: /html\[data-platform=["']darwin["']\]|\[data-platform=["']darwin["']\]/,
    hint: 'Add html[data-platform="darwin"] twin alongside body[data-dsh-desktop-platform="darwin"]',
  },
]

const JS_QUERY_TWIN_RULES = [
  {
    name: 'js-legacy-frame-query-missing-next-twin',
    legacyRe: /\.dshDesktopFrame\b/,
    nextRe: /\[class\*=["']frame["']\]|class\*=\\"frame\\"/,
    hint: 'Pair .dshDesktopFrame DOM lookup with [class*="frame"]',
  },
  {
    name: 'js-legacy-conversation-query-missing-next-twin',
    legacyRe: /\.dshDesktopConversationSurface\b/,
    nextRe: /\[class\*=["']centerCol["']\]|centerCol/,
    hint: 'Pair .dshDesktopConversationSurface DOM lookup with [class*="centerCol"]',
  },
  {
    name: 'js-legacy-rightbar-query-missing-next-twin',
    legacyRe: /\.dshDesktopRightbarSurface\b/,
    nextRe: /\[data-rightbar-col\]|rightbarCol/,
    hint: 'Pair .dshDesktopRightbarSurface DOM lookup with [data-rightbar-col] / [class*="rightbarCol"]',
  },
  {
    name: 'js-legacy-sidebar-query-missing-next-twin',
    legacyRe: /\.dshDesktopSidebarSurface\b/,
    nextRe: /sidebarCol|\[data-pane=["']sidebar["']\]/,
    hint: 'Pair .dshDesktopSidebarSurface DOM lookup with [class*="sidebarCol"] / [data-pane="sidebar"]',
  },
  {
    name: 'js-legacy-darwin-platform-query-missing-next-twin',
    legacyRe: /data-dsh-desktop-platform=["']darwin["']/,
    nextRe: /data-platform(?:=["']darwin["'])?|dataset\??\.platform/,
    hint: 'Pair data-dsh-desktop-platform="darwin" DOM lookup with html[data-platform="darwin"] / dataset.platform',
  },
]

function lineNumberAt(text, offset) {
  let line = 1
  for (let i = 0; i < offset && i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) line += 1
  }
  return line
}

function stripBlockComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, ' '))
}

/**
 * Advance past a JS string literal (`'...'` or `"..."`), returning the index
 * immediately after the closing quote (or line end / EOF).
 */
function skipQuotedString(source, start) {
  const quote = source[start]
  let i = start + 1
  while (i < source.length) {
    if (source[i] === '\\') {
      i += 2
      continue
    }
    if (source[i] === quote) return i + 1
    if (source[i] === '\n') return i
    i += 1
  }
  return i
}

/**
 * Advance past a JS template literal starting at the opening backtick,
 * respecting escapes, nested `${...}` expressions, and comments/strings inside `${...}`.
 * Returns `{ start, end }` (the body bounds exclusive of backticks) and `nextIndex`.
 */
function scanTemplateLiteral(source, openIndex) {
  const start = openIndex + 1
  let i = start
  let depth = 0
  while (i < source.length) {
    const ch = source[i]
    if (depth === 0) {
      if (ch === '\\') {
        i += 2
        continue
      }
      if (ch === '$' && source[i + 1] === '{') {
        depth = 1
        i += 2
        continue
      }
      if (ch === '`') {
        return { start, end: i, nextIndex: i + 1 }
      }
      i += 1
      continue
    }
    // Inside `${ ... }` expression: skip comments, strings, nested templates, and track braces.
    if (ch === '/' && source[i + 1] === '/') {
      const nl = source.indexOf('\n', i + 2)
      i = nl === -1 ? source.length : nl + 1
      continue
    }
    if (ch === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2)
      i = end === -1 ? source.length : end + 2
      continue
    }
    if (ch === '\'' || ch === '"') {
      i = skipQuotedString(source, i)
      continue
    }
    if (ch === '`') {
      const nested = scanTemplateLiteral(source, i)
      i = nested.nextIndex
      continue
    }
    if (ch === '{') {
      depth += 1
      i += 1
      continue
    }
    if (ch === '}') {
      depth -= 1
      i += 1
      continue
    }
    i += 1
  }
  return { start, end: i, nextIndex: i }
}

function looksLikeCssTemplate(body) {
  const stripped = stripBlockComments(body.replace(/\$\{[^}]*\}/g, (m) => m.replace(/[^\n]/g, '_')))
  if (!/\{[^{}]*:[^}]*\}/.test(stripped)) return false
  if (/\.dshDesktop|data-dsh-desktop-platform/.test(stripped)) return true
  if (/\b(?:querySelector(?:All)?|document\.|const\s+\w+\s*=|let\s+\w+\s*=|return\s+)\b|=>/.test(stripped)) {
    return false
  }
  return /\[class\*=/.test(stripped)
    && /(?:^|[\n;{}])\s*(?:[.#:\[*@]|(?:html|body)(?![\w-]))[^{};]*\{[^{}]*:[^}]*\}/.test(stripped)
}

/**
 * Strip JS line/block comments outside string and template literals while
 * preserving exact character offsets and newlines, and collect CSS template ranges.
 */
function scanJsSource(source) {
  const cssRanges = []
  let codeChars = ''
  let i = 0
  while (i < source.length) {
    const ch = source[i]
    const next = source[i + 1]
    if (ch === '/' && next === '/') {
      const nl = source.indexOf('\n', i + 2)
      const end = nl === -1 ? source.length : nl
      codeChars += ' '.repeat(end - i)
      i = end
      continue
    }
    if (ch === '/' && next === '*') {
      const close = source.indexOf('*/', i + 2)
      const end = close === -1 ? source.length : close + 2
      codeChars += source.slice(i, end).replace(/[^\n]/g, ' ')
      i = end
      continue
    }
    if (ch === '\'' || ch === '"') {
      const end = skipQuotedString(source, i)
      codeChars += source.slice(i, end)
      i = end
      continue
    }
    if (ch === '`') {
      const tpl = scanTemplateLiteral(source, i)
      const body = source.slice(tpl.start, tpl.end)
      if (looksLikeCssTemplate(body)) {
        cssRanges.push({ start: tpl.start, end: tpl.end, body })
        // Blank CSS template body in JS code view so JS audit doesn't double-report CSS rules.
        codeChars += source.slice(i, tpl.nextIndex).replace(/[^\n]/g, ' ')
      } else {
        codeChars += source.slice(i, tpl.nextIndex)
      }
      i = tpl.nextIndex
      continue
    }
    codeChars += ch
    i += 1
  }
  return { cssRanges, codeWithoutComments: codeChars }
}

function splitTopLevelCommas(selector) {
  const parts = []
  let start = 0
  let parenDepth = 0
  let bracketDepth = 0
  for (let i = 0; i < selector.length; i += 1) {
    const ch = selector[i]
    if (ch === '\\') {
      i += 1
      continue
    }
    if (ch === '\'' || ch === '"') {
      i = skipQuotedString(selector, i) - 1
      continue
    }
    if (ch === '(') parenDepth += 1
    else if (ch === ')' && parenDepth > 0) parenDepth -= 1
    else if (ch === '[') bracketDepth += 1
    else if (ch === ']' && bracketDepth > 0) bracketDepth -= 1
    else if (ch === ',' && parenDepth === 0 && bracketDepth === 0) {
      parts.push(selector.slice(start, i).trim())
      start = i + 1
    }
  }
  const tail = selector.slice(start).trim()
  if (tail) parts.push(tail)
  return parts
}

function auditCssBlock(cssBody, baseOffset, fullSource, filePath, violations, sharedSidebarClasses) {
  // Replace ${...} interpolations with safe placeholders of equal newline count
  const scrubbed = cssBody.replace(/\$\{[^}]*\}/g, (m) => m.replace(/[^\n]/g, '_'))
  // Scan CSS rule headers before each top-level `{ ... }`
  const ruleRe = /((?:\/\*[\s\S]*?\*\/|\s)*)([^{}@;][^{}]*?)\{([^{}]*)\}/g
  let match
  while ((match = ruleRe.exec(scrubbed))) {
    const leadingTrivia = match[1] || ''
    const rawSelector = match[2] || ''
    const selectorLocalStart = match.index + leadingTrivia.length
    const selectorLocalEnd = selectorLocalStart + rawSelector.length
    const rawSelectorOriginal = cssBody.slice(selectorLocalStart, selectorLocalEnd)
    const selectorOffset = baseOffset + selectorLocalStart
    const cleanSelector = stripBlockComments(rawSelector).trim()
    if (!cleanSelector || cleanSelector.startsWith('@')) continue
    // Check exempt comment in leading trivia or inside selector text
    if (!EXEMPT_RE.test(leadingTrivia) && !EXEMPT_RE.test(rawSelector)) {
      for (const rule of CSS_TWIN_RULES) {
        if (!rule.legacyRe.test(cleanSelector)) continue
        if (rule.nextRe.test(cleanSelector)) continue
        violations.push({
          file: filePath,
          line: lineNumberAt(fullSource, selectorOffset),
          rule: rule.name,
          selector: cleanSelector.replace(/\s+/g, ' ').slice(0, 180),
          hint: rule.hint,
        })
      }
    }

    if (CROSS_REGION_EXEMPT_RE.test(leadingTrivia) || CROSS_REGION_EXEMPT_RE.test(rawSelectorOriginal)) {
      continue
    }
    const rawClean = stripBlockComments(rawSelectorOriginal).trim()
    if (!rawClean || !rawClean.includes('[class*=')) continue
    for (const branch of splitTopLevelCommas(rawClean)) {
      for (const cls of sharedSidebarClasses) {
        if (!buildClassAttrRe(cls).test(branch)) continue
        const discriminatorRe = PORTALED_CROSS_REGION_CLASSES.has(cls)
          ? PORTALED_DISCRIMINATOR_RE
          : IN_TREE_DISCRIMINATOR_RE
        if (discriminatorRe.test(branch)) continue
        violations.push({
          file: filePath,
          line: lineNumberAt(fullSource, selectorOffset),
          rule: 'css-cross-region-selector-unscoped',
          selector: branch.replace(/\s+/g, ' ').slice(0, 180),
          hint: `Class "${cls}" collides between DSH ui-sidebar and ui-sidebar-right; add a region scope/discriminator or /* cross-region-intentional: <reason> */`,
        })
      }
    }
  }
}

function findMatchingDelimiter(source, openIndex, openChar, closeChar) {
  let depth = 0
  let i = openIndex
  while (i < source.length) {
    const ch = source[i]
    if (ch === '\'' || ch === '"') {
      i = skipQuotedString(source, i)
      continue
    }
    if (ch === '`') {
      i = scanTemplateLiteral(source, i).nextIndex
      continue
    }
    if (ch === openChar) depth += 1
    else if (ch === closeChar) {
      depth -= 1
      if (depth === 0) return i
    }
    i += 1
  }
  return source.length
}

/**
 * Strip static text inside string/template literals while keeping `${...}` expressions
 * so identifier checks (e.g. short tracked selector constants) do not match literal text.
 */
function stripStaticLiteralText(source) {
  let out = ''
  let i = 0
  while (i < source.length) {
    const ch = source[i]
    if (ch === '\'' || ch === '"') {
      const end = skipQuotedString(source, i)
      out += source.slice(i, end).replace(/[^\n]/g, ' ')
      i = end
      continue
    }
    if (ch === '`') {
      const tpl = scanTemplateLiteral(source, i)
      const body = source.slice(tpl.start, tpl.end)
      let j = 0
      out += ' '
      while (j < body.length) {
        if (body[j] === '\\') {
          out += '  '
          j += 2
          continue
        }
        if (body[j] === '$' && body[j + 1] === '{') {
          const closeBrace = findMatchingDelimiter(body, j + 1, '{', '}')
          out += `  ${stripStaticLiteralText(body.slice(j + 2, closeBrace))} `
          j = closeBrace + 1
          continue
        }
        out += body[j] === '\n' ? '\n' : ' '
        j += 1
      }
      out += ' '
      i = tpl.nextIndex
      continue
    }
    out += ch
    i += 1
  }
  return out
}

function collectStringLiteralsWithOffsets(source) {
  const literals = []
  let i = 0
  while (i < source.length) {
    const ch = source[i]
    if (ch === '\'' || ch === '"') {
      const end = skipQuotedString(source, i)
      literals.push({ start: i, end, text: source.slice(i + 1, Math.max(i + 1, end - 1)) })
      i = end
      continue
    }
    if (ch === '`') {
      const tpl = scanTemplateLiteral(source, i)
      literals.push({ start: i, end: tpl.nextIndex, text: source.slice(tpl.start, tpl.end) })
      i = tpl.nextIndex
      continue
    }
    i += 1
  }
  return literals
}

function extractImmediateFilterContext(codeWithoutComments, callStart, callClose) {
  const chunks = []
  // Case 1: immediate chained `.find(...)` (optionally wrapped once by `Array.from(...)`).
  let cursor = callClose + 1
  while (cursor < codeWithoutComments.length && /\s/.test(codeWithoutComments[cursor])) cursor += 1
  if (codeWithoutComments[cursor] === ')') {
    cursor += 1
    while (cursor < codeWithoutComments.length && /\s/.test(codeWithoutComments[cursor])) cursor += 1
  }
  if (codeWithoutComments.startsWith('.find(', cursor)) {
    const findOpen = cursor + 5
    const findClose = findMatchingDelimiter(codeWithoutComments, findOpen, '(', ')')
    chunks.push(codeWithoutComments.slice(findOpen + 1, findClose))
  }

  // Case 2: assigned to a local variable (`const candidates = ...querySelectorAll(...)`)
  // immediately followed by a `for (const ... of candidates) { ... }` filter loop.
  const lineStart = codeWithoutComments.lastIndexOf('\n', callStart - 1) + 1
  const prefix = codeWithoutComments.slice(lineStart, callStart)
  const assignMatch = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=[^;]*$/.exec(prefix)
  if (assignMatch) {
    const varName = assignMatch[1]
    const stmtEnd = codeWithoutComments.indexOf('\n', callClose)
    if (stmtEnd !== -1) {
      let nextPos = stmtEnd + 1
      while (nextPos < codeWithoutComments.length && /[ \t\r\n]/.test(codeWithoutComments[nextPos])) nextPos += 1
      const forHeader = /^for\s*\(/.exec(codeWithoutComments.slice(nextPos))
      if (forHeader) {
        const forOpen = codeWithoutComments.indexOf('(', nextPos)
        const forClose = findMatchingDelimiter(codeWithoutComments, forOpen, '(', ')')
        const headerText = codeWithoutComments.slice(forOpen + 1, forClose)
        if (new RegExp(`\\bof\\s+${escapeRegExp(varName)}\\b`).test(headerText)) {
          let bodyStart = forClose + 1
          while (bodyStart < codeWithoutComments.length && /\s/.test(codeWithoutComments[bodyStart])) bodyStart += 1
          if (codeWithoutComments[bodyStart] === '{') {
            const bodyClose = findMatchingDelimiter(codeWithoutComments, bodyStart, '{', '}')
            chunks.push(codeWithoutComments.slice(bodyStart + 1, bodyClose))
          } else {
            const nextNl = codeWithoutComments.indexOf('\n', bodyStart)
            chunks.push(codeWithoutComments.slice(bodyStart, nextNl === -1 ? codeWithoutComments.length : nextNl))
          }
        }
      }
    }
  }
  return chunks.join('\n')
}

function isCrossRegionExempt(origLines, lineNum) {
  const idx = lineNum - 1
  const exemptWindow = origLines.slice(Math.max(0, idx - 2), idx + 1).join('\n')
  return CROSS_REGION_EXEMPT_RE.test(exemptWindow)
}

function auditJsQueries(originalSource, codeWithoutComments, filePath, violations, sharedSidebarClasses) {
  const origLines = originalSource.split('\n')
  const codeLines = codeWithoutComments.split('\n')

  // Legacy desktop shell twin rules (unchanged semantics).
  for (let idx = 0; idx < codeLines.length; idx += 1) {
    const codeLine = codeLines[idx]
    if (!codeLine.trim()) continue
    if (!/\.dshDesktop|data-dsh-desktop-platform/.test(codeLine)) continue
    const exemptWindow = origLines.slice(Math.max(0, idx - 2), idx + 1).join('\n')
    if (EXEMPT_RE.test(exemptWindow)) continue
    const windowText = codeLines.slice(Math.max(0, idx - 3), Math.min(codeLines.length, idx + 4)).join('\n')
    if (!/(?:querySelector(?:All)?|matches|closest|getAttribute|hasAttribute)\s*\(|(?:SELECTOR|SELECTORS)\s*=|['"`][^'"`]*(?:\.dshDesktop|data-dsh-desktop-platform)/.test(windowText)) {
      continue
    }
    for (const rule of JS_QUERY_TWIN_RULES) {
      if (!rule.legacyRe.test(codeLine)) continue
      if (rule.nextRe.test(windowText)) continue
      violations.push({
        file: filePath,
        line: idx + 1,
        rule: rule.name,
        selector: origLines[idx].trim().slice(0, 180),
        hint: rule.hint,
      })
    }
  }

  const inTreeClasses = sharedSidebarClasses.filter((cls) => !PORTALED_CROSS_REGION_CLASSES.has(cls))
  const portaledClasses = sharedSidebarClasses.filter((cls) => PORTALED_CROSS_REGION_CLASSES.has(cls))

  // Track string constants referencing in-tree shared sidebar classes (any valid JS identifier, escaped quotes supported).
  const trackedInTreeConsts = new Map()
  const constRe = /(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(['"`])((?:\\.|(?!\2)[\s\S])*)\2/g
  let constMatch
  while ((constMatch = constRe.exec(codeWithoutComments))) {
    const [, constName, , literal] = constMatch
    for (const cls of inTreeClasses) {
      if (buildClassAttrRe(cls).test(literal)) {
        trackedInTreeConsts.set(constName, cls)
        break
      }
    }
  }

  // Portaled shared classes (e.g. moreMenu): inspect each top-level comma branch of each literal
  // so nearby unrelated lines or a discriminated sibling branch cannot mask an unscoped branch.
  for (const lit of collectStringLiteralsWithOffsets(codeWithoutComments)) {
    for (const cls of portaledClasses) {
      const clsRe = buildClassAttrRe(cls)
      if (!clsRe.test(lit.text)) continue
      const lineNum = lineNumberAt(originalSource, lit.start)
      if (isCrossRegionExempt(origLines, lineNum)) continue
      const unscopedBranch = splitTopLevelCommas(lit.text).find(
        (branch) => clsRe.test(branch) && !PORTALED_DISCRIMINATOR_RE.test(branch),
      )
      if (!unscopedBranch) continue
      violations.push({
        file: filePath,
        line: lineNum,
        rule: 'js-cross-region-portaled-selector-unscoped',
        selector: unscopedBranch.replace(/\s+/g, ' ').slice(0, 180),
        hint: `Portaled class "${cls}" collides between DSH ui-sidebar and ui-sidebar-right; add a discriminator (data-match-anchor-width / data-anchor-align / data-omnimux-guide-more-item) or // cross-region-intentional: <reason>`,
      })
    }
  }

  // In-tree shared classes (e.g. moreAnchor, iconButton, session): inspect each balanced DOM query call
  // plus only its immediate `.find(...)` or `for (... of candidates)` filter body.
  const domCallRe = /\b(?:querySelector(?:All)?|matches|closest)\s*(?:\?\.)?\s*\(/g
  let callMatch
  while ((callMatch = domCallRe.exec(codeWithoutComments))) {
    const callStart = callMatch.index
    const openParen = callStart + callMatch[0].length - 1
    const closeParen = findMatchingDelimiter(codeWithoutComments, openParen, '(', ')')
    const argSource = codeWithoutComments.slice(openParen + 1, closeParen)
    const lineNum = lineNumberAt(originalSource, callStart)
    if (isCrossRegionExempt(origLines, lineNum)) continue

    let matchedCls = null
    for (const cls of inTreeClasses) {
      if (buildClassAttrRe(cls).test(argSource)) {
        matchedCls = cls
        break
      }
    }
    if (!matchedCls && trackedInTreeConsts.size > 0) {
      const argCodeOnly = stripStaticLiteralText(argSource)
      for (const [constName, cls] of trackedInTreeConsts.entries()) {
        if (new RegExp(`\\b${escapeRegExp(constName)}\\b`).test(argCodeOnly)) {
          matchedCls = cls
          break
        }
      }
    }
    if (!matchedCls) continue

    const immediateFilter = extractImmediateFilterContext(codeWithoutComments, callStart, closeParen)
    if (immediateFilter && IN_TREE_DISCRIMINATOR_RE.test(immediateFilter)) continue

    const argLiterals = collectStringLiteralsWithOffsets(argSource)
    if (argLiterals.length === 1) {
      const branches = splitTopLevelCommas(argLiterals[0].text)
      const allBranchesScoped = branches.every((branch) => (
        !buildClassAttrRe(matchedCls).test(branch) || IN_TREE_DISCRIMINATOR_RE.test(branch)
      ))
      if (allBranchesScoped && IN_TREE_DISCRIMINATOR_RE.test(argSource)) continue
    } else if (IN_TREE_DISCRIMINATOR_RE.test(argSource)) {
      continue
    }

    violations.push({
      file: filePath,
      line: lineNum,
      rule: 'js-cross-region-selector-unscoped',
      selector: (origLines[lineNum - 1] || '').trim().slice(0, 180),
      hint: `Class "${matchedCls}" collides between DSH ui-sidebar and ui-sidebar-right; scope DOM lookup to its region or exclude sibling containers (or add // cross-region-intentional: <reason>)`,
    })
  }
}

/**
 * Audit a single JS/TS/CSS source file for un-paired legacy desktop shell selectors
 * and unscoped cross-region DSH sidebar selectors.
 * @param {string} source
 * @param {string} filePath
 * @param {{ sharedSidebarClasses?: string[] }} [options]
 */
export function auditSource(source, filePath = '<memory>', { sharedSidebarClasses = DEFAULT_SHARED_SIDEBAR_CLASSES } = {}) {
  const violations = []
  if (filePath.endsWith('.css')) {
    auditCssBlock(source, 0, source, filePath, violations, sharedSidebarClasses)
    return violations
  }
  const { cssRanges, codeWithoutComments } = scanJsSource(source)
  for (const range of cssRanges) {
    auditCssBlock(range.body, range.start, source, filePath, violations, sharedSidebarClasses)
  }
  auditJsQueries(source, codeWithoutComments, filePath, violations, sharedSidebarClasses)
  return violations
}

function collectSourceFiles(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'lib') continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      collectSourceFiles(full, out)
    } else if (
      entry.isFile()
      && /\.(?:js|jsx|mjs|ts|tsx|css)$/.test(entry.name)
      && !/\.test\./.test(entry.name)
    ) {
      out.push(full)
    }
  }
  return out
}

export function auditDirectory(scanRoot = DEFAULT_SCAN_ROOT, options = {}) {
  const files = collectSourceFiles(scanRoot)
  const violations = []
  for (const file of files) {
    const rel = relative(PLUGINS_ROOT, file)
    const content = readFileSync(file, 'utf8')
    violations.push(...auditSource(content, rel, options))
  }
  return { filesScanned: files.length, violations }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(__filename)) {
  const target = process.argv[2] ? resolve(process.argv[2]) : DEFAULT_SCAN_ROOT
  const { filesScanned, violations } = auditDirectory(target)
  if (violations.length > 0) {
    console.error(`verify-next-shell-selectors: FAIL — ${violations.length} selector violation(s):`)
    for (const v of violations) {
      console.error(`  ${v.file}:${v.line} [${v.rule}] ${v.hint}`)
      console.error(`    ${v.selector}`)
    }
    process.exit(1)
  }
  console.log(`verify-next-shell-selectors: OK — ${filesScanned} files scanned, 0 unpaired legacy or unscoped cross-region selectors`)
}
