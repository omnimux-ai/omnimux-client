#!/usr/bin/env node
/**
 * Read-only specs/ lifecycle auditor.
 * Classifies markdown specs without deleting or modifying any file.
 *
 * Usage:
 *   node plugins/scripts/audit-specs-lifecycle.mjs [--dir <specsDir>] [--stale-days <n>] [--json] [--summary]
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const DEFAULT_SPECS_DIR = resolve(HERE, '../../specs')

const COMPLETED_STATUS_RE = /(?:\bstatus\s*[：:]\s*["']?(?:completed|done|merged|archived|implemented|closed|shipped|superseded|deprecated)\b|状态\s*[：:]\s*(?:已完成|已合入|已归档|已实现|已废弃|已关闭))/i
const ACTIVE_STATUS_RE = /(?:\bstatus\s*[：:]\s*["']?(?:active|living|in[-_\s]?progress|draft|proposed|open|wip)\b|状态\s*[：:]\s*(?:进行中|活跃|草案|待实施))/i
const SECTION_STATUS_RE = /##\s*(?:验收标准|目标与范围|回归验证|旧标准变更)/

export function parseArgs(argv = process.argv.slice(2)) {
  const opts = { dir: DEFAULT_SPECS_DIR, staleDays: 45, json: false, summary: false }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--json') opts.json = true
    else if (arg === '--summary') opts.summary = true
    else if (arg === '--dir') {
      const val = argv[i + 1]
      if (!val) throw new Error('--dir requires a path')
      opts.dir = resolve(val)
      i += 1
    } else if (arg === '--stale-days') {
      const raw = argv[i + 1]
      if (raw === undefined || raw.trim() === '') throw new Error('--stale-days must be a non-negative number')
      const val = Number(raw)
      if (!Number.isFinite(val) || val < 0) throw new Error('--stale-days must be a non-negative number')
      opts.staleDays = val
      i += 1
    } else {
      throw new Error(`unknown argument: ${arg}`)
    }
  }
  return opts
}

function collectBrokenLinks(markdown, fileDir) {
  const broken = []
  for (const [, rawTarget] of markdown.matchAll(/\]\(([^)\s]+)\)/g)) {
    if (/^(?:[a-z]+:|#|mailto:)/i.test(rawTarget)) continue
    const [rawPath] = rawTarget.split('#')
    if (!rawPath) continue
    let decoded = rawPath
    try {
      decoded = decodeURIComponent(rawPath)
    } catch {
      broken.push(rawTarget)
      continue
    }
    if (!existsSync(resolve(fileDir, decoded))) {
      broken.push(rawTarget)
    }
  }
  return broken
}

export function auditSpecsLifecycle({ dir = DEFAULT_SPECS_DIR, staleDays = 45, nowMs = Date.now() } = {}) {
  if (!existsSync(dir)) {
    throw new Error(`specs directory not found: ${dir}`)
  }
  const staleThresholdMs = staleDays * 24 * 60 * 60 * 1000
  const files = readdirSync(dir)
    .filter((name) => name.endsWith('.md'))
    .sort()

  const counts = {
    total: 0,
    active: 0,
    completedArchiveCandidate: 0,
    staleCandidate: 0,
    missingStatus: 0,
    withBrokenLinks: 0,
  }
  const entries = []

  for (const name of files) {
    const fullPath = join(dir, name)
    const stat = statSync(fullPath)
    if (!stat.isFile()) continue
    const content = readFileSync(fullPath, 'utf8')
    const brokenLinks = collectBrokenLinks(content, dirname(fullPath))
    const ageDays = Math.floor(Math.max(0, nowMs - stat.mtimeMs) / (24 * 60 * 60 * 1000))
    const isStale = nowMs - stat.mtimeMs >= staleThresholdMs

    let classification = 'missing-status'
    if (COMPLETED_STATUS_RE.test(content)) {
      classification = 'completed-archive-candidate'
    } else if (ACTIVE_STATUS_RE.test(content)) {
      classification = isStale ? 'stale-candidate' : 'active'
    } else if (SECTION_STATUS_RE.test(content)) {
      classification = isStale ? 'stale-candidate' : 'active'
    } else if (isStale) {
      classification = 'stale-candidate'
    }

    counts.total += 1
    if (classification === 'active') counts.active += 1
    else if (classification === 'completed-archive-candidate') counts.completedArchiveCandidate += 1
    else if (classification === 'stale-candidate') counts.staleCandidate += 1
    else counts.missingStatus += 1
    if (brokenLinks.length > 0) counts.withBrokenLinks += 1

    entries.push({
      file: name,
      classification,
      ageDays,
      brokenLinks,
    })
  }

  return {
    staleDays,
    counts,
    entries,
  }
}

export function formatSummary(report) {
  const { counts } = report
  const lines = [
    `specs lifecycle audit (staleDays=${report.staleDays})`,
    `  total: ${counts.total}`,
    `  active: ${counts.active}`,
    `  completed-archive-candidate: ${counts.completedArchiveCandidate}`,
    `  stale-candidate: ${counts.staleCandidate}`,
    `  missing-status: ${counts.missingStatus}`,
    `  with-broken-links: ${counts.withBrokenLinks}`,
  ]
  const brokenEntries = report.entries.filter((e) => e.brokenLinks.length > 0)
  if (brokenEntries.length > 0) {
    lines.push('  broken links sample:')
    for (const item of brokenEntries.slice(0, 10)) {
      lines.push(`    - ${item.file}: ${item.brokenLinks.join(', ')}`)
    }
  }
  return `${lines.join('\n')}\n`
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const opts = parseArgs(process.argv.slice(2))
  const report = auditSpecsLifecycle({ dir: opts.dir, staleDays: opts.staleDays })
  if (opts.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
  } else {
    process.stdout.write(formatSummary(report))
  }
}
