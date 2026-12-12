#!/usr/bin/env node
/**
 * scripts/verify-no-cycles.mjs
 *
 * Zero-tolerance runtime circular dependency gate across plugin & desktop source trees.
 * Parses static ESM `import` / `export ... from` statements (ignoring comments, string
 * literals, pure `import type` / `export type`, and `{ type ... }` type-only bindings),
 * builds the intra-root relative-import graph, and fails if any strongly connected
 * component has size > 1.
 *
 * Usage:
 *   node scripts/verify-no-cycles.mjs [repo-root]
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const DEFAULT_ROOTS = Object.freeze([
  'plugins/plugins',
  'plugins/packages',
  'app/dsh-desktop-next/src',
])

const SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  'lib',
  'build',
  '.git',
  '.worktrees',
  'openreel',
  'tests',
  '__tests__',
  'test-support',
  'fixtures',
])

const SOURCE_RE = /\.(js|mjs|cjs|jsx|ts|tsx)$/
const TEST_OR_DECL_RE = /\.(test|spec)\.[^.]+$|\.d\.[cm]?ts$/
const EXTENSION_CANDIDATES = ['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx']

function collectSources(dir, out = []) {
  if (!existsSync(dir)) return out
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      collectSources(full, out)
    } else if (entry.isFile() && SOURCE_RE.test(entry.name) && !TEST_OR_DECL_RE.test(entry.name)) {
      out.push(resolve(full))
    }
  }
  return out
}

/**
 * Strip comments and non-import string/template bodies while preserving
 * import/export statement structure so regex matching cannot see strings/comments.
 * @param {string} source
 * @returns {string}
 */
function stripCommentsAndMaskStrings(source) {
  let out = ''
  let i = 0
  const n = source.length
  while (i < n) {
    const ch = source[i]
    const next = source[i + 1]
    if (ch === '/' && next === '/') {
      i += 2
      while (i < n && source[i] !== '\n') i++
      out += ' '
      continue
    }
    if (ch === '/' && next === '*') {
      i += 2
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') out += '\n'
        i++
      }
      i += 2
      out += ' '
      continue
    }
    if (ch === "'" || ch === '"') {
      const quote = ch
      let body = quote
      i++
      while (i < n) {
        const c = source[i]
        body += c
        if (c === '\\' && i + 1 < n) {
          body += source[i + 1]
          i += 2
          continue
        }
        i++
        if (c === quote) break
        if (c === '\n') break
      }
      // Keep simple single-line string literals that look like module specifiers
      // intact at `import`/`export ... from` positions; mask multiline/escaped strings.
      out += body.includes('\n') ? `${quote}${quote}` : body
      continue
    }
    if (ch === '`') {
      i++
      let depth = 0
      while (i < n) {
        const c = source[i]
        if (c === '\\') { i += 2; continue }
        if (c === '$' && source[i + 1] === '{') {
          depth++
          i += 2
          continue
        }
        if (depth > 0 && c === '}') {
          depth--
          i++
          continue
        }
        if (depth === 0 && c === '`') {
          i++
          break
        }
        if (c === '\n') out += '\n'
        i++
      }
      out += '""'
      continue
    }
    out += ch
    i++
  }
  return out
}

function hasRuntimeSpecifier(clause) {
  const withoutFrom = clause.replace(/^import\s+/, '').replace(/^export\s+/, '').trim()
  if (!withoutFrom) return false
  // Pure `import type ...` or `export type ...`
  if (/^type(?:\s|\{|\*)/.test(withoutFrom)) return false
  // `import * as ns ...` or `export * ...`
  if (/^\*/.test(withoutFrom)) return true
  // Default binding before `{ ... }`: `import Foo, { type Bar }` still executes Foo!
  const braceIdx = withoutFrom.indexOf('{')
  if (braceIdx === -1) return true
  if (braceIdx > 0) return true
  const closeIdx = withoutFrom.lastIndexOf('}')
  if (closeIdx === -1) return true
  const inner = withoutFrom.slice(braceIdx + 1, closeIdx).trim()
  if (!inner) return false
  const items = inner.split(',').map(part => part.trim()).filter(Boolean)
  // Runtime edge exists iff at least one named specifier does NOT start with `type `.
  return items.some(item => !/^type\s+/.test(item))
}

/**
 * Extract relative static runtime ESM import/re-export specifiers from source text.
 * @param {string} source
 * @returns {string[]}
 */
export function extractRuntimeImports(source) {
  const masked = stripCommentsAndMaskStrings(source)
  const specifiers = []
  const sideEffectRe = /(?:^|[;\n}])\s*import\s+(['"])([^'"]+)\1/gm
  const importFromRe = /(?:^|[;\n}])\s*import\s+((?:type\s+)?(?:\*\s+as\s+[\w$]+|[\w$]+(?:\s*,\s*(?:\*\s+as\s+[\w$]+|\{[^};=]*\}))?|\{[^};=]*\}))\s+from\s+(['"])([^'"]+)\2/gm
  const exportFromRe = /(?:^|[;\n}])\s*export\s+((?:type\s+)?(?:\*(?:\s+as\s+[\w$]+)?|\{[^};=]*\}))\s+from\s+(['"])([^'"]+)\2/gm
  let match
  while ((match = sideEffectRe.exec(masked))) {
    const spec = match[2]
    if (spec && spec.startsWith('.')) specifiers.push(spec)
  }
  while ((match = importFromRe.exec(masked))) {
    const clause = match[1]
    const spec = match[3]
    if (spec && spec.startsWith('.') && clause && hasRuntimeSpecifier(`import ${clause}`)) {
      specifiers.push(spec)
    }
  }
  while ((match = exportFromRe.exec(masked))) {
    const clause = match[1]
    const spec = match[3]
    if (spec && spec.startsWith('.') && clause && hasRuntimeSpecifier(`export ${clause}`)) {
      specifiers.push(spec)
    }
  }
  return specifiers
}

function resolveImportTarget(fromFile, spec, fileSet) {
  const base = resolve(dirname(fromFile), spec)
  const candidates = [base]
  if (/\.js$/.test(base)) {
    candidates.push(base.replace(/\.js$/, '.ts'), base.replace(/\.js$/, '.tsx'), base.replace(/\.js$/, '.jsx'))
  } else if (/\.jsx$/.test(base)) {
    candidates.push(base.replace(/\.jsx$/, '.tsx'))
  } else if (/\.mjs$/.test(base)) {
    candidates.push(base.replace(/\.mjs$/, '.mts'))
  }
  for (const ext of EXTENSION_CANDIDATES) candidates.push(`${base}${ext}`)
  for (const ext of EXTENSION_CANDIDATES) candidates.push(join(base, `index${ext}`))
  for (const candidate of candidates) {
    if (fileSet.has(candidate) && candidate !== fromFile) return candidate
  }
  return null
}

function findSccs(graph) {
  let nextIndex = 0
  const indices = new Map()
  const lowlink = new Map()
  const onStack = new Set()
  const stack = []
  const sccs = []

  function strongConnect(node) {
    indices.set(node, nextIndex)
    lowlink.set(node, nextIndex)
    nextIndex++
    stack.push(node)
    onStack.add(node)

    for (const neighbor of graph.get(node) ?? []) {
      if (!indices.has(neighbor)) {
        strongConnect(neighbor)
        lowlink.set(node, Math.min(lowlink.get(node), lowlink.get(neighbor)))
      } else if (onStack.has(neighbor)) {
        lowlink.set(node, Math.min(lowlink.get(node), indices.get(neighbor)))
      }
    }

    if (lowlink.get(node) === indices.get(node)) {
      const component = []
      while (true) {
        const w = stack.pop()
        onStack.delete(w)
        component.push(w)
        if (w === node) break
      }
      if (component.length > 1) sccs.push(component.sort())
    }
  }

  for (const node of [...graph.keys()].sort()) {
    if (!indices.has(node)) strongConnect(node)
  }
  return sccs
}

/**
 * Scan source trees under `repoRoot` and detect all runtime circular dependency SCCs.
 * @param {{ repoRoot: string, roots?: readonly string[] }} options
 */
export function findRuntimeCycles({ repoRoot, roots = DEFAULT_ROOTS }) {
  const absRoot = resolve(repoRoot)
  const files = roots.flatMap(relRoot => collectSources(join(absRoot, relRoot)))
  const uniqueFiles = [...new Set(files)].sort()
  const fileSet = new Set(uniqueFiles)
  const graph = new Map()

  for (const absFile of uniqueFiles) {
    const content = readFileSync(absFile, 'utf8')
    const edges = new Set()
    for (const spec of extractRuntimeImports(content)) {
      const target = resolveImportTarget(absFile, spec, fileSet)
      if (target) edges.add(target)
    }
    graph.set(absFile, [...edges].sort())
  }

  const sccs = findSccs(graph)
  const cycles = sccs.map((component) => {
    const members = new Set(component)
    const nodes = component.map(absFile => ({
      file: relative(absRoot, absFile).split(sep).join('/'),
      imports: (graph.get(absFile) ?? [])
        .filter(target => members.has(target))
        .map(target => relative(absRoot, target).split(sep).join('/')),
    }))
    nodes.sort((a, b) => a.file.localeCompare(b.file))
    return { size: nodes.length, nodes }
  })
  cycles.sort((a, b) => a.nodes[0].file.localeCompare(b.nodes[0].file))

  return {
    scannedFiles: uniqueFiles.length,
    cycles,
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const defaultRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
  const [rootArg, ...extra] = process.argv.slice(2)
  if (extra.length) {
    console.error('Usage: node scripts/verify-no-cycles.mjs [repo-root]')
    process.exit(1)
  }
  const repoRoot = rootArg ? resolve(rootArg) : defaultRoot
  const { scannedFiles, cycles } = findRuntimeCycles({ repoRoot })
  if (cycles.length === 0) {
    console.log(`✅ verify-no-cycles: scanned ${scannedFiles} source files — 0 runtime circular dependencies.`)
  } else {
    console.error(`❌ verify-no-cycles: detected ${cycles.length} runtime circular dependency SCC(s) across ${scannedFiles} source files:`)
    for (const [i, cycle] of cycles.entries()) {
      console.error(`  SCC #${i + 1} (${cycle.size} files):`)
      for (const node of cycle.nodes) {
        console.error(`    ${node.file} -> ${node.imports.join(', ')}`)
      }
    }
    process.exitCode = 1
  }
}
