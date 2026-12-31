/**
 * scripts/guard-ui-rules.mjs
 * UI01~UI12 Detection & Target Scope Engine for PreToolUse Hook & Scanner
 * Contract: DESIGN.md (L1), docs/contracts/ui-design-guidelines.md
 */

import { relative, extname } from 'node:path'

export const FONT_SIZE_WHITELIST = [9, 10, 11, 12, 13, 14, 15, 16, 18, 20, 24, 28, 32]
export const ALLOWED_FONT_SIZES = new Set(FONT_SIZE_WHITELIST)

export const EXEMPT_PATHS = [
  'node_modules',
  'lib',
  'dist',
  'dist-harness',
  'build',
  '.dsh',
  '.workbuddy',
  'tests',
  'fixtures',
  '__tests__',
  '.test.',
  '.spec.',
  'test-mocks',
  // Vendored upstream OpenReel source tree
  'openreel',
  // React Flow / Canvas internals exemption (excluding canvas/ui)
  'src/canvas/nodes',
  'src/canvas/edges',
  'src/canvas/handles',
  'src/canvas/',
]

// 关页保活写法：display: none / open ? undefined : 'none' / active ? undefined : 'none'
export const DISPLAY_KEEPALIVE_RE =
  /^display\s*:\s*(?:['"]none['"]|(?:open|active|visible)\s*\?\s*undefined\s*:\s*['"]none['"]|!\s*open\s*\?\s*['"]none['"]\s*:\s*undefined)/

/**
 * 递归/多层括号剥离 var(...) 内容，以便检测 var(...) 外是否存在裸色
 */
export function stripCssVarFallbacks(str) {
  let result = str
  let prev
  do {
    prev = result
    result = result.replace(/var\s*\([^()]*(?:\([^()]*\)[^()]*)*\)/g, '')
  } while (result !== prev)
  return result
}

/**
 * 按顶层逗号切分 style 对象体，避开 var() / rgb() 内部逗号
 */
export function splitStyleProps(body) {
  const out = []
  let depth = 0
  let quote = null
  let buf = ''
  for (const ch of body) {
    if (quote) {
      buf += ch
      if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch
      buf += ch
      continue
    }
    if (ch === '(' || ch === '[' || ch === '{') depth += 1
    else if (ch === ')' || ch === ']' || ch === '}') depth = Math.max(0, depth - 1)
    if (ch === ',' && depth === 0) {
      out.push(buf.trim())
      buf = ''
      continue
    }
    buf += ch
  }
  if (buf.trim()) out.push(buf.trim())
  return out.filter(Boolean)
}

export function isExemptUIPath(relPath) {
  const normalized = String(relPath || '').replace(/\\/g, '/')
  const relLower = normalized.toLowerCase()
  for (const ex of EXEMPT_PATHS) {
    if (relLower.includes(ex.toLowerCase())) return true
  }
  if (/\.test[-.]|\.spec[-.]/i.test(normalized) || normalized.includes('test-mocks')) {
    return true
  }
  return false
}

// 判定目标路径是否属于 UI 客户端需要管制的代码范围
// 范围要求：plugins/<name>/src/client/** 或 packages/client-shared/src/** 下的 .tsx, .jsx, .ts, .js
// 豁免排除：node_modules, dist, dist-harness, tests, fixtures, .test., .spec., openreel, src/canvas/ 等
export function isTargetUIFile(filePath, repoRoot = process.cwd()) {
  if (!filePath || typeof filePath !== 'string') return false
  const normalized = filePath.replace(/\\/g, '/')
  const rel = repoRoot ? relative(repoRoot, normalized).replace(/\\/g, '/') : normalized

  // 1. 扩展名必须属于集合 [.tsx, .jsx, .ts, .js]
  const ext = extname(rel).toLowerCase()
  if (!['.tsx', '.jsx', '.ts', '.js'].includes(ext)) {
    return false
  }

  // 2. 必须包含 plugins/<name>/src/client/ 或 packages/client-shared/src/
  if (!/(?:^|\/)(?:plugins\/[^/]+\/src\/client|packages\/client-shared\/src)\//.test(rel)) {
    return false
  }

  // 3. 豁免与测试路径排查
  if (isExemptUIPath(rel)) {
    return false
  }

  return true
}

export function isCanvasUIFile(filePath, repoRoot = process.cwd()) {
  if (!filePath || typeof filePath !== 'string') return false
  const normalized = filePath.replace(/\\/g, '/')
  const rel = repoRoot ? relative(repoRoot, normalized).replace(/\\/g, '/') : normalized
  const ext = extname(rel).toLowerCase()
  if (!['.tsx', '.jsx'].includes(ext)) return false
  if (!/(?:^|\/)plugins\/omnimux-workflow\/src\/canvas\//.test(rel)) return false
  if (/(?:^|\/)(?:__tests__|tests|fixtures|test-mocks|lib|dist|dist-harness|node_modules)(?:\/|$)/.test(rel)) return false
  if (/\.(?:test|spec)\.[^/]+$/i.test(rel)) return false
  return true
}

export function inspectCanvasNativeSelect(codeContent, filePath = '', lineOffset = 0) {
  const violations = []
  if (!codeContent || typeof codeContent !== 'string') return violations
  const lines = codeContent.split('\n')
  lines.forEach((lineText, idx) => {
    const trimmed = lineText.trim()
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*')) return
    if (lineText.includes('exempt-ui01')) return
    if (/<select\b/.test(lineText)) {
      violations.push({
        ruleCode: 'UI01',
        ruleName: '画布禁用原生 <select>',
        severity: 'error',
        lineNum: idx + 1 + lineOffset,
        lineText,
        message: '检测到画布原生 `<select>` 控件，请改用 `CustomSelect`（`src/canvas/ui`）',
        fix: '替换为 `CustomSelect`（`src/canvas/ui`），遵循 32px 高 / 12px 圆角 / 13px 字号 / L2 不透明浮层契约',
        designSection: '[DESIGN.md](DESIGN.md) §6.2 & §6.3',
      })
    }
  })
  return violations
}

/**
 * 核心规则审查引擎：检查代码文本行，产出违规项列表（PreToolUse Hook 与静态扫描门禁唯一真源）
 * @param {string} codeContent 待检查的代码字符串（write 的 content 或 edit 的 new_string）
 * @param {string} filePath 目标文件路径
 * @param {number} [lineOffset=0] 起始物理行号偏移量
 * @param {{ includeWarnings?: boolean, includeUi11?: boolean, requireDshUiKitImport?: boolean }} [options]
 * @returns {Array<Object>} violations
 */
export function inspectUICode(codeContent, filePath = '', lineOffset = 0, options = {}) {
  const violations = []
  if (!codeContent || typeof codeContent !== 'string') return violations

  const {
    includeWarnings = false,
    includeUi11 = true,
    requireDshUiKitImport = false,
  } = options

  const lines = codeContent.split('\n')
  const isSvgFile = filePath.endsWith('.svg')
  const isStageOrPageFile = /Stage\.jsx$|Stage\.tsx$|Page\.jsx$|Page\.tsx$/.test(filePath)
  const consumesKitHeader = isStageOrPageFile
    && /import\s+[^;]*\bPageHeader\b[^;]*from\s+['"]dsh-ui-kit['"]/.test(codeContent)

  lines.forEach((lineText, idx) => {
    const lineNum = idx + 1 + lineOffset
    const trimmed = lineText.trim()

    // 跳过整行注释
    if (trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*')) return

    // ─────────────────────────────────────────────────────────────
    // UI01: 原生控件禁止 (<button, <select)
    // ─────────────────────────────────────────────────────────────
    if (/<button\b/.test(lineText)) {
      if (!lineText.includes('exempt-ui01')) {
        violations.push({
          ruleCode: 'UI01',
          ruleName: '严禁裸用原生控件',
          severity: 'error',
          lineNum,
          lineText,
          message: '使用了原生 <button> 控件，必须使用 dsh-ui-kit (Button/IconButton) 替代',
          fix: "改用 `dsh-ui-kit` 的 `<Button>` 或 `<IconButton>`",
          designSection: '[DESIGN.md](DESIGN.md) §6.3 (32px 控件高基准) & §8.2 (关键组件引用表)',
        })
      }
    }
    if (/<select\b/.test(lineText)) {
      if (!lineText.includes('exempt-ui01')) {
        violations.push({
          ruleCode: 'UI01',
          ruleName: '严禁裸用原生控件',
          severity: 'error',
          lineNum,
          lineText,
          message: '使用了原生 <select> 控件，必须使用 dsh-ui-kit (DropdownSelect) 替代',
          fix: "改用 `dsh-ui-kit` 的 `<DropdownSelect>`",
          designSection: '[DESIGN.md](DESIGN.md) §8.2 (下拉选择菜单规范) & §10 (严禁裸用原生控件)',
        })
      }
    }

    // ─────────────────────────────────────────────────────────────
    // UI02: 内联业务样式禁止 (style={{ ... }})
    // ─────────────────────────────────────────────────────────────
    const styleMatch = lineText.match(/style=\{\{([^}]+)\}\}/)
    if (styleMatch) {
      if (!lineText.includes('exempt-ui02')) {
        const styleBody = styleMatch[1]
        for (const p of splitStyleProps(styleBody)) {
          if (!p) continue
          if (/^['"]?--[A-Za-z0-9-]+['"]?\s*:/.test(p)) continue
          if (DISPLAY_KEEPALIVE_RE.test(p)) continue
          if (p.includes('exempt-ui02')) continue

          violations.push({
            ruleCode: 'UI02',
            ruleName: '禁止内联业务样式',
            severity: 'error',
            lineNum,
            lineText,
            message: `禁止在 JSX 中使用内联业务样式属性 [${p}]，仅允许 CSS 变量 (--stage-*) 与关页保活 display:none`,
            fix: "将业务样式移至样式表/CSS Modules，或仅通过 CSS 变量传参",
            designSection: '[DESIGN.md](DESIGN.md) §2 (Token 规范) & §10 (严禁内联业务样式)',
          })
        }
      }
    }

    // ─────────────────────────────────────────────────────────────
    // UI03: 裸色硬编码禁止 (#hex, rgb(), rgba())
    // ─────────────────────────────────────────────────────────────
    if (!isSvgFile) {
      const isSvgElementLine = /<svg|<path|<circle|<rect|<line|<polygon|xmlns=/i.test(lineText)
      const isThemeTokenLine = filePath.includes('styles.js') && /--[A-Za-z0-9-]+\s*:/.test(lineText)
      const isConstantsFile = filePath.includes('constants')

      if (!isSvgElementLine && !isThemeTokenLine && !isConstantsFile && !lineText.includes('exempt-ui03')) {
        // 先剥离所有 var(...) 回退值内部的内容
        const stripped = stripCssVarFallbacks(lineText)
        const bareHexMatches = stripped.match(/#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b/g)
        const bareRgbMatches = stripped.match(/\brgba?\s*\([^)]*\)/gi)

        const detected = []
        if (bareHexMatches) detected.push(...bareHexMatches)
        if (bareRgbMatches) detected.push(...bareRgbMatches)

        if (detected.length > 0) {
          violations.push({
            ruleCode: 'UI03',
            ruleName: '禁止硬编码裸色',
            severity: 'error',
            lineNum,
            lineText,
            message: `存在未经 CSS 变量封装的裸色硬编码 [${detected.join(', ')}]，必须使用官方 --dsw-alias-* Token`,
            fix: "使用官方语义 Token 包装，例如 `var(--dsw-alias-bg-base)`、`var(--dsw-alias-label-primary)`",
            designSection: '[DESIGN.md](DESIGN.md) §2 (Token 单一真源) & §3 (色彩系统与动态强调色)',
          })
        }
      }
    }

    // ─────────────────────────────────────────────────────────────
    // UI04: 严禁使用 Emoji / 字符充当图标 (DESIGN.md §10, ui-design-guidelines.md §2)
    // ─────────────────────────────────────────────────────────────
    const isExcludedDataFile = filePath.includes('presets/catalog') || filePath.includes('locales.')
    if (!isExcludedDataFile && !lineText.includes('exempt-ui04')) {
      const emojiMatch = lineText.match(/\p{Extended_Pictographic}/u)
      const symbolIconMatch = lineText.match(/(?:>[ \t]*[×✕↑↓↗↘▶⏸⏹✓✔][ \t]*<|['"][×✕↑↓↗↘▶⏸⏹✓✔]['"]|^[ \t]*[×✕↑↓↗↘▶⏸⏹✓✔][ \t]*$)/)

      if (emojiMatch || symbolIconMatch) {
        const detected = emojiMatch ? emojiMatch[0] : symbolIconMatch[0].trim()
        violations.push({
          ruleCode: 'UI04',
          ruleName: '严禁使用 Emoji / 字符充当图标',
          severity: 'error',
          lineNum,
          lineText,
          message: `检测到使用 Emoji 表情或 Unicode 字符 [${detected}] 充当图标/状态，必须统一使用矢量 SVG 图标`,
          fix: "改用 `@deepseek-ai/dsh-client-ui-primitives` 原生图标（如 `IconCloseOutline16`）或 `lucide-react` 矢量 SVG 组件",
          designSection: '[DESIGN.md](DESIGN.md) §10 (单图标家族与禁用字符图标) & [docs/contracts/icon-design-standards.md](docs/contracts/icon-design-standards.md)',
        })
      }
    }

    // ─────────────────────────────────────────────────────────────
    // UI05: 侧边栏协调器浮层禁止 backdrop-filter 伪毛玻璃
    // ─────────────────────────────────────────────────────────────
    if (filePath.includes('sidebar-coordinator.js') && /backdrop-filter/i.test(lineText)) {
      violations.push({
        ruleCode: 'UI05',
        ruleName: '浮层禁止透明或模糊穿透',
        severity: 'error',
        lineNum,
        lineText,
        message: '侧边栏协调器浮层严禁使用 backdrop-filter 伪毛玻璃滤镜，避免透出底层内容',
        fix: '使用不透明 --dsw-alias-bg-layer-2（配 --dsw-alias-bg-base 回退）或 rgb(from ... r g b / 1)，严禁裸用半透明 --dsw-specific-menu / --dsw-menu-surface-fill，并移除 backdrop-filter',
        designSection: '[DESIGN.md](DESIGN.md) §4.2 (L1/L2 材质分层与浮层防透底规范)',
      })
    }

    // ─────────────────────────────────────────────────────────────
    // UI07: 侧边栏导航条目禁止非幂等 stage.toggle()
    // ─────────────────────────────────────────────────────────────
    if (filePath.includes('sidebar-entry') && /stage\.toggle\s*\(/i.test(lineText)) {
      violations.push({
        ruleCode: 'UI07',
        ruleName: '侧边栏导航必须幂等激活',
        severity: 'error',
        lineNum,
        lineText,
        message: '侧边栏条目严禁使用 stage.toggle() 非幂等反选，必须使用 stageStore.open() 保证幂等激活',
        fix: '改用 stageStore.open() 或 createWorkbenchSidebarEntry',
        designSection: '[DESIGN.md](DESIGN.md) §10 & [AGENTS.md](AGENTS.md) (侧边栏导航幂等规范)',
      })
    }

    // ─────────────────────────────────────────────────────────────
    // UI08: 禁止私建 Stage 页头样式类 (WARN in static scanner)
    // ─────────────────────────────────────────────────────────────
    if (includeWarnings) {
      const stageHeaderClassMatch = lineText.match(
        /\.[A-Za-z][A-Za-z0-9_-]*-(?:stage|page)-(?:title|header|heading|subtitle)\b/,
      )
      if (stageHeaderClassMatch && !lineText.includes('exempt-ui08')) {
        violations.push({
          ruleCode: 'UI08',
          ruleName: '禁止私建 Stage 页头样式类',
          severity: 'warn',
          lineNum,
          lineText,
          message: `禁止私建 Stage 页头样式类 [${stageHeaderClassMatch[0]}]，必须消费 dsh-ui-kit 的 PageHeader 统一排版`,
          fix: "移除私有页头样式类，改用 `dsh-ui-kit` 的 `<PageHeader>`",
          designSection: '[DESIGN.md](DESIGN.md) §8.2 (PageHeader 单一真源)',
        })
      }
    }

    // ─────────────────────────────────────────────────────────────
    // UI09: 一级 Stage 页面必须消费 dsh-ui-kit 共享页头 (WARN in static scanner)
    // ─────────────────────────────────────────────────────────────
    if (includeWarnings && isStageOrPageFile && !consumesKitHeader) {
      if (/<h1\b/.test(lineText) && !lineText.includes('exempt-ui09')) {
        violations.push({
          ruleCode: 'UI09',
          ruleName: '一级 Stage 必须消费共享页头',
          severity: 'warn',
          lineNum,
          lineText,
          message: `一级 Stage 页面禁止直接手写 <h1> 页头，必须从 'dsh-ui-kit' 导入 PageHeader`,
          fix: "从 'dsh-ui-kit' 导入 `<PageHeader>` 替代裸 `<h1>`",
          designSection: '[DESIGN.md](DESIGN.md) §8.2 (PageHeader 单一真源)',
        })
      }
    }

    // ─────────────────────────────────────────────────────────────
    // UI10: 合规字阶白名单校验
    // ─────────────────────────────────────────────────────────────
    if (!lineText.includes('exempt-ui10')) {
      const cssFontMatch = lineText.match(/font-size\s*:\s*([0-9]+(?:\.[0-9]+)?)px/i)
      const jsFontMatch = lineText.match(/\bfontSize\s*:\s*['"]?([0-9]+(?:\.[0-9]+)?)(?:px)?['"]?/i)
      const matchedSize = cssFontMatch ? Number(cssFontMatch[1]) : jsFontMatch ? Number(jsFontMatch[1]) : null

      if (matchedSize !== null && !ALLOWED_FONT_SIZES.has(matchedSize)) {
        violations.push({
          ruleCode: 'UI10',
          ruleName: '遵循合规字阶白名单',
          severity: 'error',
          lineNum,
          lineText,
          message: `非标字号 [${matchedSize}px]，合规字阶白名单为 [${FONT_SIZE_WHITELIST.join(', ')}]px`,
          fix: `调整为标准字阶（如 Display 20px, Title 16px, Body 13px, Caption 12px）`,
          designSection: '[DESIGN.md](DESIGN.md) §5.2 (八档字阶规范)',
        })
      }
    }

    // ─────────────────────────────────────────────────────────────
    // UI11: 新会话输入框全链路锁定 680px 紧凑黄金宽度 (防擅自改宽)
    // ─────────────────────────────────────────────────────────────
    if (
      includeUi11 && (
        filePath.includes('session-guide/styles.js')
        || filePath.includes('session-guide/useComposerDocking.js')
      )
    ) {
      // 拦截试图将卡片最大宽度写成 780px、952px、none 或 100% 的行为
      const bannedWidthMatch = lineText.match(/max-width\s*:\s*(?:[^;]*(?:780px|952px|none|100%)[^;]*)/i)
      // 拦截试图修改 DOCK_MAX_WIDTH 为非 680 的行为
      const bannedConstMatch = lineText.match(/DOCK_MAX_WIDTH\s*=\s*(?!680\b)[0-9]+/i)

      if (bannedWidthMatch || bannedConstMatch) {
        const detected = bannedWidthMatch ? bannedWidthMatch[0] : bannedConstMatch[0]
        violations.push({
          ruleCode: 'UI11',
          ruleName: '新会话输入框 680px 宽度铁律',
          severity: 'error',
          lineNum,
          lineText,
          message: `检测到试图破坏输入框 680px 紧凑黄金宽度的非法声明 [${detected}]`,
          fix: '新会话顶部未吸底态与滚动吸底态输入框必须严格锁定为 680px（max-width: min(680px, calc(100% - 24px))!important），严禁擅自拉宽至 780px、952px 或 100%',
          designSection: '[DESIGN.md](DESIGN.md) §6.3 (新会话欢迎页输入框 680px 宽度铁律) & Issue #2830',
        })
      }
    }
  })

  for (const v of findUi12Violations(codeContent, { lineOffset, requireDshUiKitImport })) {
    violations.push({ severity: 'error', ...v })
  }

  return violations
}

/**
 * UI12 Detection Engine (single source of truth for Hook & static scanner):
 * - UI12a: Forbid nested block `<div>` elements inside dsh-ui-kit `<Button>...</Button>`.
 * - UI12b: Forbid `.hidden` / `setAttribute('hidden', ...)` paired with explicit CSS
 *   `display: flex|inline-flex|grid|inline-grid|block` unless protected by `[hidden] { display: none }` or `:not([hidden])`.
 * @param {string} content
 * @param {{ lineOffset?: number, requireDshUiKitImport?: boolean }} [options]
 * @returns {Array<Object>}
 */
export function findUi12Violations(content, { lineOffset = 0, requireDshUiKitImport = false } = {}) {
  const violations = []
  if (!content || typeof content !== 'string') return violations
  const lines = content.split('\n')

  // UI12a: Composite <Button> nested <div> check
  if (/\bButton\b/.test(content) && (!requireDshUiKitImport || content.includes('dsh-ui-kit'))) {
    let idx = 0
    while ((idx = content.indexOf('<Button', idx)) !== -1) {
      const nextCh = content[idx + 7]
      if (nextCh && /[A-Za-z0-9_]/.test(nextCh)) {
        idx += 7
        continue
      }
      let i = idx + 7
      let brace = 0
      let quote = null
      while (i < content.length) {
        const ch = content[i]
        if (quote) {
          if (ch === '\\') {
            i += 2
            continue
          }
          if (ch === quote) quote = null
        } else {
          if (ch === '"' || ch === "'" || ch === '`') quote = ch
          else if (ch === '{') brace += 1
          else if (ch === '}') brace = Math.max(0, brace - 1)
          else if (ch === '>' && brace === 0) break
        }
        i += 1
      }
      if (i >= content.length) break
      const attrs = content.slice(idx + 7, i)
      if (attrs.trim().endsWith('/')) {
        idx = i + 1
        continue
      }
      const closeIdx = content.indexOf('</Button>', i + 1)
      if (closeIdx === -1) break
      const body = content.slice(i + 1, closeIdx)
      const bodyStartLine = content.slice(0, i + 1).split('\n').length
      const bodyLines = body.split('\n')
      for (let offset = 0; offset < bodyLines.length; offset += 1) {
        const lineText = bodyLines[offset]
        const sourceLine = lines[bodyStartLine + offset - 1] ?? lineText
        if (/<div\b/.test(lineText) && !sourceLine.includes('exempt-ui12')) {
          violations.push({
            ruleCode: 'UI12',
            ruleName: '复合按钮禁嵌 div 与 [hidden] 防覆写',
            lineNum: bodyStartLine + offset + lineOffset,
            lineText,
            message: '禁止在 dsh-ui-kit <Button> 内嵌套 <div>，应改用 phrasing 元素（<span>）或结构组件（SelectableTile）',
            fix: '将 <Button> 内部的 <div> 改为 <span>（或改用 SelectableTile），多元素布局由 dsh-ui-kit Button 自动展开',
            designSection: '[DESIGN.md](DESIGN.md) §8.2 & §10 (Issue #538)',
          })
        }
      }
      idx = closeIdx + 9
    }
  }

  // UI12b: `.hidden` paired with author `display` layout without `[hidden] { display: none; }`
  if (/\.hidden\s*=|setAttribute\s*\(\s*['"]hidden['"]/.test(content)) {
    const constStrings = new Map()
    for (const m of content.matchAll(/\bconst\s+([A-Z0-9_]+)\s*=\s*['"]([^'"]+)['"]/g)) {
      constStrings.set(m[1], m[2])
    }
    const resolveValue = (expr) => {
      const trimmed = expr.trim()
      const strMatch = trimmed.match(/^['"]([^'"]+)['"]$/)
      if (strMatch) return strMatch[1]
      if (constStrings.has(trimmed)) return constStrings.get(trimmed)
      return null
    }

    const hiddenVars = new Map()
    lines.forEach((lineText, idx) => {
      if (lineText.includes('exempt-ui12')) return
      const m1 = lineText.match(/\b([A-Za-z_$][\w$]*)\.hidden\s*=/)
      if (m1 && !hiddenVars.has(m1[1])) hiddenVars.set(m1[1], idx + 1)
      const m2 = lineText.match(/\b([A-Za-z_$][\w$]*)\.setAttribute\s*\(\s*['"]hidden['"]/)
      if (m2 && !hiddenVars.has(m2[1])) hiddenVars.set(m2[1], idx + 1)
    })

    if (hiddenVars.size > 0) {
      const targetSelectors = new Map()
      for (const [varName, rawLineNum] of hiddenVars.entries()) {
        const escaped = varName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        for (const m of content.matchAll(new RegExp(`\\b${escaped}\\.id\\s*=\\s*([^;\\n]+)`, 'g'))) {
          const idVal = resolveValue(m[1])
          if (idVal) targetSelectors.set(`#${idVal}`, rawLineNum)
        }
        for (const m of content.matchAll(new RegExp(`\\b${escaped}\\.className\\s*=\\s*(['"\`])([^'"\`]+)\\1`, 'g'))) {
          for (const cls of m[2].trim().split(/\s+/).filter(Boolean)) {
            targetSelectors.set(`.${cls}`, rawLineNum)
          }
        }
        for (const m of content.matchAll(new RegExp(`\\b${escaped}\\.classList\\.add\\s*\\(([^)]+)\\)`, 'g'))) {
          for (const part of m[1].split(',')) {
            const cls = resolveValue(part)
            if (cls) targetSelectors.set(`.${cls}`, rawLineNum)
          }
        }
      }

      if (targetSelectors.size > 0) {
        const resolvedContent = content
          .replace(/\$\{([A-Z0-9_]+)\}/g, (full, name) => constStrings.get(name) ?? full)
          .replace(/\/\*[\s\S]*?\*\//g, '')
        const cssRules = []
        for (const m of resolvedContent.matchAll(/([^{};`]+?)\{([^{}]+)\}/g)) {
          const selectorText = m[1].trim()
          const bodyText = m[2]
          if (!selectorText || /\b(?:function|return|const|let|var|if|for|while|export|import)\b/.test(selectorText)) continue
          if (!/\bdisplay\s*:/i.test(bodyText)) continue
          cssRules.push({ selectorText, bodyText })
        }

        for (const [token, rawLineNum] of targetSelectors.entries()) {
          const escapedToken = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
          const compoundRe = new RegExp(`(?:^|[\\s>+~])${escapedToken}(?=$|[.:\\[#])`)
          const matchesTargetBranch = (selectorText) => selectorText
            .split(',')
            .map((branch) => branch.trim())
            .filter(Boolean)
            .some((branch) => compoundRe.test(branch.split(/[\s>+~]+/).pop() || ''))

          const hasAuthorDisplay = cssRules.some(({ selectorText, bodyText }) => (
            matchesTargetBranch(selectorText)
            && !selectorText.includes(':not([hidden])')
            && !selectorText.includes('[hidden]')
            && /\bdisplay\s*:\s*(?:flex|inline-flex|grid|inline-grid|block)\b/i.test(bodyText)
          ))
          if (!hasAuthorDisplay) continue

          const hasHiddenDisplayNone = cssRules.some(({ selectorText, bodyText }) => (
            matchesTargetBranch(selectorText)
            && selectorText.includes('[hidden]')
            && !selectorText.includes(':not([hidden])')
            && /\bdisplay\s*:\s*none\b/i.test(bodyText)
          ))
          if (!hasHiddenDisplayNone) {
            violations.push({
              ruleCode: 'UI12',
              ruleName: '复合按钮禁嵌 div 与 [hidden] 防覆写',
              lineNum: rawLineNum + lineOffset,
              lineText: lines[rawLineNum - 1] ?? '',
              message: `目标 [${token}] 同时使用 .hidden 显隐与显式 display 布局，但缺少 ${token}[hidden] { display: none; } 守卫，会导致隐藏元素子内容仍绘制在视口内`,
              fix: `补充 ${token}[hidden] { display: none; }，或将显式布局选择器改写为 ${token}:not([hidden]) { display: ... }`,
              designSection: '[DESIGN.md](DESIGN.md) §9 & §10 (Issue #538)',
            })
          }
        }
      }
    }
  }

  return violations
}
