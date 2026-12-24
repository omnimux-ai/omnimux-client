#!/usr/bin/env node
/**
 * replication_memory.mjs
 *
 * Zero-dependency async user-confirmed corrections and preference store for
 * video replication workflows. Writes fail closed unless explicit user
 * confirmation (`--confirmed-by-user` / `{ confirmedByUser: true }`) is passed.
 * Never auto-adjusts classification weights; exports user labels for offline eval.
 */

import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomBytes } from 'node:crypto'

export const VALID_PRODUCTION_CLASSES = new Set([
  'live-action',
  'ai-video',
  'avatar',
  'cg-3d',
  'anim-2d',
  'stop-motion',
  'film-footage',
  'code-render',
  'screen-capture',
  'still-motion',
  'static-hold',
])

function makeError(code, message) {
  const err = new Error(message)
  err.code = code
  return err
}

function isRecord(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v)
}

function nonEmptyString(v) {
  return typeof v === 'string' && v.trim().length > 0
}

export function resolveMemoryDir(explicitDir) {
  if (nonEmptyString(explicitDir)) return resolve(explicitDir)
  if (nonEmptyString(process.env.OMNIMUX_REPLICATION_MEMORY_DIR)) {
    return resolve(process.env.OMNIMUX_REPLICATION_MEMORY_DIR)
  }
  if (nonEmptyString(process.env.DSH_HOME)) {
    return join(resolve(process.env.DSH_HOME), 'video-replication', 'memory')
  }
  throw makeError('memory-dir-not-configured', 'pass --memory-dir or set OMNIMUX_REPLICATION_MEMORY_DIR / DSH_HOME')
}

async function atomicWriteText(destPath, content) {
  await mkdir(dirname(destPath), { recursive: true })
  const tmpPath = `${destPath}.tmp.${process.pid}.${randomBytes(4).toString('hex')}`
  try {
    await writeFile(tmpPath, content, 'utf8')
    await rename(tmpPath, destPath)
  } catch (err) {
    await unlink(tmpPath).catch((unlinkErr) => {
      if (unlinkErr && typeof unlinkErr === 'object' && unlinkErr.code !== 'ENOENT') {
        process.stderr.write(`[replication_memory] cleanup failed for ${tmpPath}: ${unlinkErr.message || String(unlinkErr)}\n`)
      }
    })
    throw err
  }
}

async function readTextIfExists(filePath) {
  try {
    return await readFile(filePath, 'utf8')
  } catch (err) {
    if (err && typeof err === 'object' && err.code === 'ENOENT') return ''
    throw err
  }
}

async function readCorrections(memoryDir) {
  const raw = await readTextIfExists(join(memoryDir, 'corrections.jsonl'))
  if (!raw.trim()) return []
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line))
}

async function readPrefs(memoryDir) {
  const raw = await readTextIfExists(join(memoryDir, 'prefs.json'))
  if (!raw.trim()) return { schemaVersion: 1, settings: {}, notes: [] }
  const parsed = JSON.parse(raw)
  return {
    schemaVersion: 1,
    settings: isRecord(parsed?.settings) ? parsed.settings : {},
    notes: Array.isArray(parsed?.notes) ? parsed.notes : [],
  }
}

function assertUserConfirmed(confirmedByUser) {
  if (confirmedByUser !== true) {
    throw makeError(
      'user-confirmation-required',
      'memory writes require explicit user confirmation (--confirmed-by-user / { confirmedByUser: true }); agent guesses must not be persisted',
    )
  }
}

export async function recordCorrection({
  memoryDir,
  confirmedByUser,
  sourceHash = '',
  fromClass = '',
  label,
  shots = 'all',
  note = '',
  real,
}) {
  assertUserConfirmed(confirmedByUser)
  const dir = resolveMemoryDir(memoryDir)
  if (!nonEmptyString(label) || !VALID_PRODUCTION_CLASSES.has(label.trim())) {
    throw makeError('invalid-production-class', `label must be one of: ${[...VALID_PRODUCTION_CLASSES].join(', ')}`)
  }
  const normalizedFrom = nonEmptyString(fromClass) ? fromClass.trim() : ''
  if (normalizedFrom && !VALID_PRODUCTION_CLASSES.has(normalizedFrom)) {
    throw makeError('invalid-production-class', `fromClass must be one of: ${[...VALID_PRODUCTION_CLASSES].join(', ')}`)
  }
  const entry = {
    id: `corr_${Date.now()}_${randomBytes(3).toString('hex')}`,
    createdAt: new Date().toISOString(),
    sourceHash: nonEmptyString(sourceHash) ? sourceHash.trim() : null,
    fromClass: normalizedFrom || null,
    label: label.trim(),
    shots: Array.isArray(shots) ? shots : String(shots || 'all').split(',').map((s) => s.trim()).filter(Boolean),
    real: typeof real === 'boolean' ? real : null,
    note: typeof note === 'string' ? note.trim() : '',
    confirmedByUser: true,
  }
  const existing = await readCorrections(dir)
  existing.push(entry)
  const body = `${existing.map((item) => JSON.stringify(item)).join('\n')}\n`
  await atomicWriteText(join(dir, 'corrections.jsonl'), body)
  return { ok: true, entry, correctionsFile: join(dir, 'corrections.jsonl') }
}

export async function recordPreference({
  memoryDir,
  confirmedByUser,
  key = '',
  value,
  note = '',
}) {
  assertUserConfirmed(confirmedByUser)
  const dir = resolveMemoryDir(memoryDir)
  if (!nonEmptyString(key) && !nonEmptyString(note)) {
    throw makeError('missing-preference', 'provide key/value or note to store user preference')
  }
  const prefs = await readPrefs(dir)
  if (nonEmptyString(key)) {
    prefs.settings[key.trim()] = value ?? ''
  }
  if (nonEmptyString(note)) {
    const clean = note.trim()
    if (!prefs.notes.includes(clean)) prefs.notes.push(clean)
  }
  prefs.updatedAt = new Date().toISOString()
  const prefsFile = join(dir, 'prefs.json')
  await atomicWriteText(prefsFile, `${JSON.stringify(prefs, null, 2)}\n`)
  return { ok: true, prefs, prefsFile }
}

export async function lookupMemory({ memoryDir, sourceHash = '', fromClass = '' }) {
  const dir = resolveMemoryDir(memoryDir)
  const corrections = await readCorrections(dir)
  const prefs = await readPrefs(dir)
  const hash = nonEmptyString(sourceHash) ? sourceHash.trim() : ''
  const exactCorrections = hash ? corrections.filter((c) => c.sourceHash === hash) : []

  const counts = new Map()
  for (const c of corrections) {
    if (!c.fromClass || !c.label || c.fromClass === c.label) continue
    if (nonEmptyString(fromClass) && c.fromClass !== fromClass.trim()) continue
    const pairKey = `${c.fromClass}->${c.label}`
    const prev = counts.get(pairKey) || { fromClass: c.fromClass, label: c.label, count: 0 }
    prev.count += 1
    counts.set(pairKey, prev)
  }
  const recurringPatterns = [...counts.values()]
    .filter((item) => item.count >= 2)
    .sort((a, b) => b.count - a.count)

  return {
    ok: true,
    memoryDir: dir,
    totalCorrections: corrections.length,
    exactCorrections,
    recurringPatterns,
    prefs,
  }
}

function yamlScalar(v) {
  if (v === null || v === undefined) return 'null'
  if (typeof v === 'boolean' || typeof v === 'number') return String(v)
  return JSON.stringify(String(v)).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
}

function formatEvalYaml(samples) {
  if (samples.length === 0) return 'samples: []\n'
  const lines = ['samples:']
  for (const s of samples) {
    lines.push(`  - id: ${yamlScalar(s.id)}`)
    lines.push(`    source_hash: ${yamlScalar(s.sourceHash)}`)
    lines.push(`    from_class: ${yamlScalar(s.fromClass)}`)
    lines.push(`    label: ${yamlScalar(s.label)}`)
    lines.push(`    shots: [${(Array.isArray(s.shots) ? s.shots : []).map(yamlScalar).join(', ')}]`)
    lines.push(`    real: ${yamlScalar(s.real)}`)
    lines.push(`    note: ${yamlScalar(s.note)}`)
  }
  return `${lines.join('\n')}\n`
}

export async function exportEvalSamples({ memoryDir, format = 'json', destPath = '' }) {
  const dir = resolveMemoryDir(memoryDir)
  const corrections = await readCorrections(dir)
  const normalizedFormat = String(format || 'json').toLowerCase()
  if (normalizedFormat !== 'json' && normalizedFormat !== 'yaml') {
    throw makeError('invalid-format', 'format must be json or yaml')
  }
  const payload = normalizedFormat === 'yaml'
    ? formatEvalYaml(corrections)
    : `${JSON.stringify({ schemaVersion: 1, exportedAt: new Date().toISOString(), samples: corrections }, null, 2)}\n`
  if (nonEmptyString(destPath)) {
    const absDest = resolve(destPath)
    await atomicWriteText(absDest, payload)
    return { ok: true, format: normalizedFormat, count: corrections.length, destPath: absDest }
  }
  return { ok: true, format: normalizedFormat, count: corrections.length, content: payload }
}

function parseFlags(argv) {
  const cmd = argv[0] || ''
  const flags = {}
  for (let i = 1; i < argv.length; i += 1) {
    const token = argv[i]
    if (!token.startsWith('--')) continue
    const eq = token.indexOf('=')
    if (eq !== -1) {
      flags[token.slice(2, eq)] = token.slice(eq + 1)
    } else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
      flags[token.slice(2)] = argv[++i]
    } else {
      flags[token.slice(2)] = true
    }
  }
  return { cmd, flags }
}

async function main() {
  const { cmd, flags } = parseFlags(process.argv.slice(2))
  const confirmedByUser = flags['confirmed-by-user'] === true || flags['confirmed-by-user'] === 'true'
  try {
    let result
    if (cmd === 'correct') {
      const realFlag = flags.real === 'yes' || flags.real === 'true'
        ? true
        : (flags.real === 'no' || flags.real === 'false' ? false : undefined)
      result = await recordCorrection({
        memoryDir: flags['memory-dir'],
        confirmedByUser,
        sourceHash: typeof flags['source-hash'] === 'string' ? flags['source-hash'] : '',
        fromClass: typeof flags.from === 'string' ? flags.from : '',
        label: flags.label,
        shots: typeof flags.shots === 'string' ? flags.shots : 'all',
        note: typeof flags.note === 'string' ? flags.note : '',
        real: realFlag,
      })
    } else if (cmd === 'prefs') {
      result = await recordPreference({
        memoryDir: flags['memory-dir'],
        confirmedByUser,
        key: typeof flags.key === 'string' ? flags.key : '',
        value: flags.value,
        note: typeof flags.note === 'string' ? flags.note : '',
      })
    } else if (cmd === 'lookup') {
      result = await lookupMemory({
        memoryDir: flags['memory-dir'],
        sourceHash: typeof flags['source-hash'] === 'string' ? flags['source-hash'] : '',
        fromClass: typeof flags.from === 'string' ? flags.from : '',
      })
    } else if (cmd === 'export-eval') {
      result = await exportEvalSamples({
        memoryDir: flags['memory-dir'],
        format: typeof flags.format === 'string' ? flags.format : 'json',
        destPath: typeof flags.dest === 'string' ? flags.dest : '',
      })
    } else {
      throw makeError('unknown-command', `unsupported command "${cmd}"; use correct | prefs | lookup | export-eval`)
    }
    console.log(JSON.stringify(result, null, 2))
  } catch (err) {
    console.error(JSON.stringify({ ok: false, error: { code: err?.code || 'memory-error', message: err instanceof Error ? err.message : String(err) } }))
    process.exit(1)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  main()
}
