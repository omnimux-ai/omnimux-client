#!/usr/bin/env node

/**
 * OmniMux i18n & Copywriting Quality Gate Linter
 *
 * Enforces:
 * 1. Forbidden terms (colloquialisms, exposed technical internals, buzzwords) across all plugin locale files and manifests.
 * 2. Mandatory i18n key parity between zh and en across `locale/{zh,en}.json` and client/shared/canvas bilingual dictionaries.
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parse as parseAcorn } from 'acorn'
import { transformSync } from 'esbuild'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_ROOT_DIR = path.resolve(__dirname, '..')

export const FORBIDDEN_PATTERNS = [
  { pattern: /要卖的货/, reason: 'Forbidden colloquialism: use "商品标品" or "数字产品"' },
  { pattern: /(?<!替)换一个/, reason: 'Forbidden colloquialism: use "重新生成" or "改选其他"' },
  { pattern: /下一刀再接/, reason: 'Forbidden internal slang: use "后续版本支持"' },
  { pattern: /这一期讲什么/, reason: 'Forbidden colloquialism: use "选题策划"' },
  { pattern: /1\s*秒防抖/, reason: 'Forbidden technical detail: use "实时自动保存"' },
  { pattern: /只存不抓/, reason: 'Forbidden technical detail: use "仅存 URL"' },
  { pattern: /后写胜/, reason: 'Forbidden technical detail: use "强制覆盖" or "覆盖提交"' },
  { pattern: /正在抓取、落盘并拆解/, reason: 'Forbidden technical detail: use "正在解析并生成拆解报告"' },
  { pattern: /一键(安装|发布|生成|填写|初始化|抢评)/, reason: 'Forbidden marketing slop: use "安装", "发布", "生成", "填写", "初始化", "跟评"' },
  { pattern: /已对上\s*\{n\}\s*条/, reason: 'Forbidden colloquialism: use "已同步 {n} 条数据"' },
  { pattern: /我已完成/, reason: 'Forbidden 1st-person pronoun in action button: use "完成授权" or "已完成支付"' },
]

export const ALLOWED_MIDDOT_PROPER_NOUNS = /韦斯·安德森/g

function sanitizeLineForMiddotCheck(line) {
  if (line.trimStart().startsWith('//')) return ''
  return line.replace(ALLOWED_MIDDOT_PROPER_NOUNS, '')
}

function flattenJsonKeys(obj, prefix = '', out = new Set()) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return out
  for (const [key, value] of Object.entries(obj)) {
    const fullKey = prefix ? `${prefix}.${key}` : key
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      flattenJsonKeys(value, fullKey, out)
    } else {
      out.add(fullKey)
    }
  }
  return out
}

function parseFileAst(filePath) {
  const source = fs.readFileSync(filePath, 'utf8')
  const ext = path.extname(filePath).toLowerCase()
  const code = (ext === '.ts' || ext === '.tsx')
    ? transformSync(source, { loader: ext.slice(1), format: 'esm', target: 'esnext' }).code
    : source
  return parseAcorn(code, { ecmaVersion: 'latest', sourceType: 'module' })
}

function readPropKey(prop) {
  if (!prop || prop.type !== 'Property') return null
  if (!prop.computed && prop.key.type === 'Identifier') return prop.key.name
  if (prop.key.type === 'Literal' && (typeof prop.key.value === 'string' || typeof prop.key.value === 'number')) {
    return String(prop.key.value)
  }
  if (prop.key.type === 'TemplateLiteral' && prop.key.expressions.length === 0) {
    return prop.key.quasis[0]?.value?.cooked ?? null
  }
  return null
}

function unwrapExpr(node) {
  let cur = node
  while (cur && (cur.type === 'TSAsExpression' || cur.type === 'TSTypeAssertion' || cur.type === 'ParenthesizedExpression')) {
    cur = cur.expression
  }
  return cur
}

function indexModuleBindings(ast) {
  const locals = new Map()
  const imports = new Map()
  const exportsMap = new Map()

  for (const stmt of ast.body) {
    if (stmt.type === 'ImportDeclaration') {
      const source = stmt.source?.value
      for (const spec of stmt.specifiers || []) {
        if (spec.type === 'ImportSpecifier') {
          imports.set(spec.local.name, { source, imported: spec.imported.name })
        } else if (spec.type === 'ImportDefaultSpecifier') {
          imports.set(spec.local.name, { source, imported: 'default' })
        }
      }
      continue
    }
    if (stmt.type === 'VariableDeclaration') {
      for (const decl of stmt.declarations) {
        if (decl.id?.type === 'Identifier' && decl.init) {
          locals.set(decl.id.name, unwrapExpr(decl.init))
        }
      }
      continue
    }
    if (stmt.type === 'ExportNamedDeclaration') {
      if (stmt.declaration?.type === 'VariableDeclaration') {
        for (const decl of stmt.declaration.declarations) {
          if (decl.id?.type === 'Identifier' && decl.init) {
            const init = unwrapExpr(decl.init)
            locals.set(decl.id.name, init)
            exportsMap.set(decl.id.name, { kind: 'expr', expr: init })
          }
        }
      } else if (stmt.specifiers?.length) {
        const reexportSource = stmt.source?.value || null
        for (const spec of stmt.specifiers) {
          const exportedName = spec.exported.name
          const localName = spec.local.name
          if (reexportSource) {
            exportsMap.set(exportedName, { kind: 'import', source: reexportSource, imported: localName })
          } else {
            exportsMap.set(exportedName, { kind: 'local', name: localName })
          }
        }
      }
      continue
    }
    if (stmt.type === 'ExportDefaultDeclaration') {
      exportsMap.set('default', { kind: 'expr', expr: unwrapExpr(stmt.declaration) })
    }
  }

  return { locals, imports, exportsMap }
}

function resolveFileImport(fromFile, specifier) {
  if (!specifier || !specifier.startsWith('.')) return null
  const base = path.resolve(path.dirname(fromFile), specifier)
  const candidates = [base, `${base}.js`, `${base}.ts`, `${base}.mjs`]
  for (const cand of candidates) {
    if (fs.existsSync(cand) && fs.statSync(cand).isFile()) return cand
  }
  return null
}

function collectObjectKeys(filePath, targetName, { allowLocalFallback = false, errors = null, label = filePath } = {}, visited = new Set()) {
  const visitKey = `${path.resolve(filePath)}::${targetName}::${allowLocalFallback ? 'local' : 'export'}`
  if (visited.has(visitKey)) return null
  visited.add(visitKey)

  let ast
  try {
    ast = parseFileAst(filePath)
  } catch (err) {
    if (Array.isArray(errors)) {
      errors.push(`[Key Parity] ${label}: failed to parse (${err.message})`)
    }
    return null
  }
  const { locals, imports, exportsMap } = indexModuleBindings(ast)

  function extractFromExpr(expr) {
    const node = unwrapExpr(expr)
    if (!node) return null
    if (node.type === 'Identifier') {
      if (locals.has(node.name)) return extractFromExpr(locals.get(node.name))
      if (imports.has(node.name)) {
        const imp = imports.get(node.name)
        const importedFile = resolveFileImport(filePath, imp.source)
        if (!importedFile) return null
        return collectObjectKeys(importedFile, imp.imported, { allowLocalFallback: false, errors, label }, visited)
      }
      return null
    }
    if (node.type !== 'ObjectExpression') return null
    const keys = new Set()
    for (const prop of node.properties) {
      if (prop.type === 'SpreadElement') {
        const spreadKeys = extractFromExpr(prop.argument)
        if (!spreadKeys) return null
        for (const k of spreadKeys) keys.add(k)
      } else if (prop.type === 'Property') {
        const key = readPropKey(prop)
        if (key === null) return null
        const val = unwrapExpr(prop.value)
        if (val?.type === 'ObjectExpression') {
          const nested = extractFromExpr(val)
          if (!nested) return null
          for (const sub of nested) keys.add(`${key}.${sub}`)
        } else {
          keys.add(key)
        }
      }
    }
    return keys
  }

  const exp = exportsMap.get(targetName)
  if (exp) {
    if (exp.kind === 'expr') return extractFromExpr(exp.expr)
    if (exp.kind === 'local') {
      if (imports.has(exp.name)) {
        const imp = imports.get(exp.name)
        const importedFile = resolveFileImport(filePath, imp.source)
        return importedFile ? collectObjectKeys(importedFile, imp.imported, { allowLocalFallback: false, errors, label }, visited) : null
      }
      if (locals.has(exp.name)) return extractFromExpr(locals.get(exp.name))
    }
    if (exp.kind === 'import') {
      const importedFile = resolveFileImport(filePath, exp.source)
      return importedFile ? collectObjectKeys(importedFile, exp.imported, { allowLocalFallback: false, errors, label }, visited) : null
    }
  }

  if (allowLocalFallback && locals.has(targetName)) {
    return extractFromExpr(locals.get(targetName))
  }
  return null
}

function compareKeySets(label, zhKeys, enKeys, errors) {
  const onlyZh = [...zhKeys].filter((k) => !enKeys.has(k)).sort()
  const onlyEn = [...enKeys].filter((k) => !zhKeys.has(k)).sort()
  if (onlyZh.length > 0 || onlyEn.length > 0) {
    const details = []
    if (onlyZh.length > 0) {
      details.push(`missing in en (${onlyZh.length}): ${onlyZh.slice(0, 10).join(', ')}`)
    }
    if (onlyEn.length > 0) {
      details.push(`missing in zh (${onlyEn.length}): ${onlyEn.slice(0, 10).join(', ')}`)
    }
    errors.push(`[Key Parity] ${label}: ${details.join('; ')}`)
  }
}

function collectReferencedLocaleFiles(entryFile, outSet) {
  const resolved = path.resolve(entryFile)
  if (outSet.has(resolved)) return
  outSet.add(resolved)
  if (path.extname(resolved).toLowerCase() === '.json') return

  let ast
  try {
    ast = parseFileAst(resolved)
  } catch {
    // Syntax errors are reported by the parity pass so malformed files are not double-counted or fatal here.
    return
  }

  for (const stmt of ast.body) {
    let specifier = null
    if (stmt.type === 'ImportDeclaration') {
      specifier = stmt.source?.value ?? null
    } else if (stmt.type === 'ExportNamedDeclaration' && stmt.source) {
      specifier = stmt.source.value ?? null
    } else if (stmt.type === 'ExportAllDeclaration') {
      specifier = stmt.source?.value ?? null
    }
    if (!specifier || !specifier.startsWith('.')) continue
    const target = resolveFileImport(resolved, specifier)
    if (target) collectReferencedLocaleFiles(target, outSet)
  }
}

export function lintI18n(rootDir = DEFAULT_ROOT_DIR) {
  const pluginsDir = path.join(rootDir, 'plugins')
  const errors = []
  const pluginEntries = fs.existsSync(pluginsDir)
    ? fs.readdirSync(pluginsDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
        .sort((a, b) => a.name.localeCompare(b.name))
    : []

  const forbiddenLocaleFiles = new Set()
  const manifestFiles = []
  let checkedParityPairs = 0

  for (const entry of pluginEntries) {
    const pDir = path.join(pluginsDir, entry.name)
    const localeRelPaths = [
      'src/client/locales.js',
      'src/client/locales.ts',
      'src/shared/locales-data.js',
      'src/client/collection-locales.js',
      'src/client/i18n.js',
      'src/client/i18n.ts',
      'src/canvas/i18n/dict.zh.ts',
      'src/canvas/i18n/dict.en.ts',
      'locale/zh.json',
      'locale/en.json',
      'extension/_locales/zh_CN/messages.json',
      'extension/_locales/zh_TW/messages.json',
      'extension/_locales/en/messages.json',
      'extension/src/panel/strings.ts',
    ]
    for (const rel of localeRelPaths) {
      const full = path.join(pDir, rel)
      if (fs.existsSync(full)) collectReferencedLocaleFiles(full, forbiddenLocaleFiles)
    }

    const manifest = path.join(pDir, 'dsh.manifest.json')
    if (fs.existsSync(manifest)) manifestFiles.push(manifest)

    // Parity 1: locale/zh.json <-> locale/en.json
    const jsonZhPath = path.join(pDir, 'locale/zh.json')
    const jsonEnPath = path.join(pDir, 'locale/en.json')
    if (fs.existsSync(jsonZhPath) || fs.existsSync(jsonEnPath)) {
      checkedParityPairs += 1
      if (!fs.existsSync(jsonZhPath) || !fs.existsSync(jsonEnPath)) {
        errors.push(`[Key Parity] ${entry.name}/locale/*.json: both zh.json and en.json must exist`)
      } else {
        try {
          const zhObj = JSON.parse(fs.readFileSync(jsonZhPath, 'utf8'))
          const enObj = JSON.parse(fs.readFileSync(jsonEnPath, 'utf8'))
          compareKeySets(`${entry.name}/locale/*.json`, flattenJsonKeys(zhObj), flattenJsonKeys(enObj), errors)
        } catch (err) {
          errors.push(`[Key Parity] ${entry.name}/locale/*.json: failed to parse JSON (${err.message})`)
        }
      }
    }

    // Parity 2: src/client/locales.{js,ts}
    for (const rel of ['src/client/locales.js', 'src/client/locales.ts']) {
      const modPath = path.join(pDir, rel)
      if (!fs.existsSync(modPath)) continue
      checkedParityPairs += 1
      const label = path.relative(rootDir, modPath)
      const parseErrs = []
      const zhKeys = collectObjectKeys(modPath, 'zh', { errors: parseErrs, label })
      const enKeys = parseErrs.length === 0 ? collectObjectKeys(modPath, 'en', { errors: parseErrs, label }) : null
      if (parseErrs.length > 0) {
        errors.push(...parseErrs)
      } else if (!zhKeys || !enKeys) {
        errors.push(`[Key Parity] ${label}: unable to statically extract zh/en keys`)
      } else {
        compareKeySets(label, zhKeys, enKeys, errors)
      }
    }

    // Parity 3: src/client/collection-locales.js
    const collectionPath = path.join(pDir, 'src/client/collection-locales.js')
    if (fs.existsSync(collectionPath)) {
      checkedParityPairs += 1
      const label = path.relative(rootDir, collectionPath)
      const parseErrs = []
      const zhKeys = collectObjectKeys(collectionPath, 'collectionZh', { errors: parseErrs, label })
      const enKeys = parseErrs.length === 0 ? collectObjectKeys(collectionPath, 'collectionEn', { errors: parseErrs, label }) : null
      if (parseErrs.length > 0) {
        errors.push(...parseErrs)
      } else if (!zhKeys || !enKeys) {
        errors.push(`[Key Parity] ${label}: unable to extract collectionZh/collectionEn keys`)
      } else {
        compareKeySets(label, zhKeys, enKeys, errors)
      }
    }

    // Parity 4: src/client/i18n.{js,ts} (exports { ZH, EN })
    for (const rel of ['src/client/i18n.js', 'src/client/i18n.ts']) {
      const i18nPath = path.join(pDir, rel)
      if (!fs.existsSync(i18nPath)) continue
      checkedParityPairs += 1
      const label = path.relative(rootDir, i18nPath)
      const parseErrs = []
      const zhKeys = collectObjectKeys(i18nPath, 'ZH', { allowLocalFallback: true, errors: parseErrs, label })
      const enKeys = parseErrs.length === 0 ? collectObjectKeys(i18nPath, 'EN', { allowLocalFallback: true, errors: parseErrs, label }) : null
      if (parseErrs.length > 0) {
        errors.push(...parseErrs)
      } else if (!zhKeys || !enKeys) {
        errors.push(`[Key Parity] ${label}: unable to extract ZH/EN keys`)
      } else {
        compareKeySets(label, zhKeys, enKeys, errors)
      }
    }

    // Parity 5: src/canvas/i18n/dict.{zh,en}.ts
    const canvasZhPath = path.join(pDir, 'src/canvas/i18n/dict.zh.ts')
    const canvasEnPath = path.join(pDir, 'src/canvas/i18n/dict.en.ts')
    if (fs.existsSync(canvasZhPath) || fs.existsSync(canvasEnPath)) {
      checkedParityPairs += 1
      if (!fs.existsSync(canvasZhPath) || !fs.existsSync(canvasEnPath)) {
        errors.push(`[Key Parity] ${entry.name}/src/canvas/i18n: both dict.zh.ts and dict.en.ts must exist`)
      } else {
        const label = `${entry.name}/src/canvas/i18n/dict.{zh,en}.ts`
        const parseErrs = []
        const zhKeys = collectObjectKeys(canvasZhPath, 'default', { allowLocalFallback: true, errors: parseErrs, label })
          || (parseErrs.length === 0 ? collectObjectKeys(canvasZhPath, 'zh', { allowLocalFallback: true, errors: parseErrs, label }) : null)
        const enKeys = parseErrs.length === 0
          ? (collectObjectKeys(canvasEnPath, 'default', { allowLocalFallback: true, errors: parseErrs, label })
            || (parseErrs.length === 0 ? collectObjectKeys(canvasEnPath, 'en', { allowLocalFallback: true, errors: parseErrs, label }) : null))
          : null
        if (parseErrs.length > 0) {
          errors.push(...parseErrs)
        } else if (!zhKeys || !enKeys) {
          errors.push(`[Key Parity] ${entry.name}/src/canvas/i18n: unable to extract zh/en keys`)
        } else {
          compareKeySets(label, zhKeys, enKeys, errors)
        }
      }
    }
  }

  for (const file of forbiddenLocaleFiles) {
    const relPath = path.relative(rootDir, file)
    const lines = fs.readFileSync(file, 'utf8').split('\n')
    lines.forEach((line, idx) => {
      for (const rule of FORBIDDEN_PATTERNS) {
        if (rule.pattern.test(line)) {
          errors.push(`[Forbidden Term] ${relPath}:${idx + 1} (${rule.reason}) -> ${line.trim()}`)
        }
      }
      if (/\u00b7/.test(sanitizeLineForMiddotCheck(line))) {
        errors.push(`[Forbidden Middot] ${relPath}:${idx + 1} (Forbidden UI middot separator "\u00b7": use space or restructure) -> ${line.trim()}`)
      }
    })
  }

  for (const manifest of manifestFiles) {
    const relPath = path.relative(rootDir, manifest)
    const content = fs.readFileSync(manifest, 'utf8')
    for (const rule of FORBIDDEN_PATTERNS) {
      if (rule.pattern.test(content)) {
        errors.push(`[Manifest Term Issue] ${relPath}: contains forbidden pattern ${rule.pattern} (${rule.reason})`)
      }
    }
    content.split('\n').forEach((line, idx) => {
      if (/\u00b7/.test(line.replace(ALLOWED_MIDDOT_PROPER_NOUNS, ''))) {
        errors.push(`[Manifest Middot Issue] ${relPath}:${idx + 1}: contains forbidden UI middot "\u00b7" -> ${line.trim()}`)
      }
    })
  }

  if (checkedParityPairs === 0) {
    errors.push('[Key Parity] zero bilingual dictionary pairs discovered; check plugins directory layout')
  }

  return {
    errors,
    scannedFiles: forbiddenLocaleFiles.size,
    scannedManifests: manifestFiles.length,
    checkedParityPairs,
  }
}

const isMain = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href

if (isMain) {
  console.log('🔍 [i18n-lint] Starting OmniMux UI Copy & Quality Gate Audit...\n')
  const result = lintI18n(DEFAULT_ROOT_DIR)
  if (result.errors.length === 0) {
    console.log(
      `✅ [i18n-lint] 100% Quality Gate Passed! (${result.scannedFiles} locale files, ${result.scannedManifests} manifests, ${result.checkedParityPairs} zh/en parity pairs scanned)`,
    )
    process.exit(0)
  } else {
    for (const err of result.errors) console.error(`❌ ${err}`)
    console.error(`\n💥 [i18n-lint] Audit failed with ${result.errors.length} error(s).`)
    process.exit(1)
  }
}
