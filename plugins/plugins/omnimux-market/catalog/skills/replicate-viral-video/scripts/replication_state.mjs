#!/usr/bin/env node
/**
 * replication_state.mjs
 *
 * Zero-dependency async state manager for idempotent resume, reused-clip linking,
 * and user-supplied real media tracking across multi-shot video replications.
 * Never falls back to mixing original reference footage into final outputs.
 */

import { mkdir, readFile, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomBytes } from 'node:crypto'

const REAL_MATERIAL_CLASSES = new Set(['screen-capture', 'film-footage'])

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

async function atomicWriteText(destPath, content) {
  const dir = dirname(destPath)
  await mkdir(dir, { recursive: true })
  const tmpPath = `${destPath}.tmp.${process.pid}.${randomBytes(4).toString('hex')}`
  try {
    await writeFile(tmpPath, content, 'utf8')
    await rename(tmpPath, destPath)
  } catch (err) {
    await unlink(tmpPath).catch((unlinkErr) => {
      if (unlinkErr && typeof unlinkErr === 'object' && unlinkErr.code !== 'ENOENT') {
        process.stderr.write(`[replication_state] cleanup failed for ${tmpPath}: ${unlinkErr.message || String(unlinkErr)}\n`)
      }
    })
    throw err
  }
}

async function atomicWriteJson(destPath, data) {
  await atomicWriteText(destPath, `${JSON.stringify(data, null, 2)}\n`)
}

async function readJsonIfExists(filePath) {
  try {
    const raw = await readFile(filePath, 'utf8')
    return JSON.parse(raw)
  } catch (err) {
    if (err && typeof err === 'object' && err.code === 'ENOENT') return null
    throw err
  }
}

async function assertValidMediaFile(filePath, sourceLocalPath) {
  if (!nonEmptyString(filePath)) {
    throw makeError('missing-media-file', 'media file path must be a non-empty string')
  }
  const abs = resolve(filePath)
  if (nonEmptyString(sourceLocalPath) && resolve(sourceLocalPath) === abs) {
    throw makeError('reference-footage-forbidden', `refusing to record original reference footage "${abs}" as remake output`)
  }
  let info
  try {
    info = await stat(abs)
  } catch (err) {
    if (err && typeof err === 'object' && err.code === 'ENOENT') {
      throw makeError('media-file-missing', `media file does not exist: ${abs}`)
    }
    throw err
  }
  if (!info.isFile()) {
    throw makeError('media-file-invalid', `path is not a regular file: ${abs}`)
  }
  if (info.size <= 0) {
    throw makeError('media-file-empty', `media file is empty (0 bytes): ${abs}`)
  }
  const realFile = await realpath(abs)
  if (nonEmptyString(sourceLocalPath)) {
    const absSource = resolve(sourceLocalPath)
    let sourceInfo = null
    let realSource = null
    try {
      sourceInfo = await stat(absSource)
      realSource = await realpath(absSource)
    } catch (err) {
      if (!(err && typeof err === 'object' && err.code === 'ENOENT')) {
        throw err
      }
    }
    if (realSource && realFile === realSource) {
      throw makeError('reference-footage-forbidden', `refusing to record symlink/alias to original reference footage "${absSource}"`)
    }
    if (sourceInfo && info.dev === sourceInfo.dev && info.ino === sourceInfo.ino) {
      throw makeError('reference-footage-forbidden', `refusing to record hardlink to original reference footage "${absSource}"`)
    }
  }
  return { path: realFile, bytes: info.size }
}

function escapeMdCell(value) {
  return String(value ?? '').replace(/\r?\n/g, ' ').replace(/\|/g, '\\|')
}

function classifyInitialStatus(shot) {
  if (nonEmptyString(shot.sameClipAs)) return 'reused'
  if (shot.route === 'product-real' || REAL_MATERIAL_CLASSES.has(shot.productionClass)) {
    return 'blocked_need_user_media'
  }
  return 'pending'
}

export function renderStatusMarkdown(state) {
  const shots = Array.isArray(state?.shots) ? state.shots : []
  const byStatus = new Map()
  for (const s of shots) {
    byStatus.set(s.status, (byStatus.get(s.status) || 0) + 1)
  }
  const lines = [
    '# 视频复刻进度状态（status.md）',
    '',
    `- 计划文件: \`${state?.planPath || '(unknown)'}\``,
    `- 更新时间: \`${state?.updatedAt || ''}\``,
    `- 统计: 总计 ${shots.length} 镜 | generated=${byStatus.get('generated') || 0} | user_provided=${byStatus.get('user_provided') || 0} | reused=${byStatus.get('reused') || 0} | pending=${byStatus.get('pending') || 0} | blocked_need_user_media=${byStatus.get('blocked_need_user_media') || 0}`,
    '',
    '| 镜头 | 时段 | 路由 | 类别 | 状态 | 文件 / 复用来源 | 备注 |',
    '| --- | --- | --- | --- | --- | --- | --- |',
  ]
  for (const s of shots) {
    const span = `${s.startSec}-${s.endSec}s`
    const target = s.status === 'reused'
      ? `reuses ${s.reusesShotId}${s.file ? ` (${s.file})` : ''}`
      : (s.file || '-')
    lines.push(`| ${escapeMdCell(s.id)} | ${span} | ${escapeMdCell(s.route || '-')} | ${escapeMdCell(s.productionClass || '-')} | ${escapeMdCell(s.status)} | ${escapeMdCell(target)} | ${escapeMdCell(s.note || '-')} |`)
  }
  lines.push('')
  lines.push('> 严禁将原片片段作为缺失镜头占位混入成片；处于 `blocked_need_user_media` 的镜头须等待用户补齐真实素材后执行 `record-user-clip`。')
  return `${lines.join('\n')}\n`
}

function syncReusedShots(state) {
  const byId = new Map(state.shots.map((s) => [s.id, s]))
  for (const s of state.shots) {
    if (nonEmptyString(s.reusesShotId)) {
      const origin = byId.get(s.reusesShotId)
      s.status = 'reused'
      s.file = origin && nonEmptyString(origin.file) ? origin.file : null
      s.bytes = origin && Number.isInteger(origin.bytes) ? origin.bytes : null
      s.waitingOn = s.file ? null : s.reusesShotId
    }
  }
}

async function persistState(stateDir, state, userClips) {
  state.updatedAt = new Date().toISOString()
  syncReusedShots(state)
  const statePath = join(stateDir, 'state.json')
  const userClipsPath = join(stateDir, 'user-clips.json')
  const statusMdPath = join(stateDir, 'status.md')
  await atomicWriteJson(statePath, state)
  if (userClips !== undefined) {
    await atomicWriteJson(userClipsPath, userClips)
  }
  await atomicWriteText(statusMdPath, renderStatusMarkdown(state))
  return { statePath, userClipsPath, statusMdPath }
}

/**
 * Initialize or idempotently refresh `state.json`, `user-clips.json`, and `status.md`.
 * Existing completed entries are preserved unless `reset: true`.
 */
export async function initState({ planPath, stateDir, reset = false }) {
  if (!nonEmptyString(planPath)) throw makeError('missing-arg', '--plan <path> is required')
  const absPlanPath = resolve(planPath)
  const dir = resolve(nonEmptyString(stateDir) ? stateDir : dirname(absPlanPath))
  const plan = JSON.parse(await readFile(absPlanPath, 'utf8'))
  if (!isRecord(plan) || !Array.isArray(plan.shots) || plan.shots.length === 0) {
    throw makeError('invalid-plan', 'plan must contain a non-empty shots array')
  }

  const planShotsById = new Map()
  const planShotOrder = new Map()
  for (let i = 0; i < plan.shots.length; i += 1) {
    const shot = plan.shots[i]
    if (!isRecord(shot) || !nonEmptyString(shot.id)) {
      throw makeError('invalid-plan', `shots[${i}] must be an object with a non-empty id`)
    }
    if (planShotsById.has(shot.id)) {
      throw makeError('duplicate-shot-id', `duplicate shot id "${shot.id}"`)
    }
    planShotsById.set(shot.id, shot)
    planShotOrder.set(shot.id, i)
  }
  for (let i = 0; i < plan.shots.length; i += 1) {
    const shot = plan.shots[i]
    if (shot.sameClipAs === undefined) continue
    if (!nonEmptyString(shot.sameClipAs)) {
      throw makeError('same-clip-unknown-target', `shot "${shot.id}" has empty sameClipAs target`)
    }
    const targetId = shot.sameClipAs.trim()
    if (targetId === shot.id) {
      throw makeError('same-clip-self-ref', `shot "${shot.id}" cannot reuse itself via sameClipAs`)
    }
    if (!planShotsById.has(targetId)) {
      throw makeError('same-clip-unknown-target', `shot "${shot.id}" references unknown sameClipAs target "${targetId}"`)
    }
    if (planShotOrder.get(targetId) >= i) {
      throw makeError('same-clip-forward-ref', `shot "${shot.id}" must reference a strictly earlier shot than "${targetId}"`)
    }
    if (nonEmptyString(planShotsById.get(targetId)?.sameClipAs)) {
      throw makeError('same-clip-chain', `shot "${shot.id}" chains through reused shot "${targetId}"`)
    }
  }

  const existing = reset ? null : await readJsonIfExists(join(dir, 'state.json'))
  const existingUserClips = reset ? null : await readJsonIfExists(join(dir, 'user-clips.json'))
  const prevById = new Map(
    existing && Array.isArray(existing.shots)
      ? existing.shots.filter(isRecord).map((s) => [s.id, s])
      : [],
  )

  const shots = plan.shots.map((shot) => {
    const prev = prevById.get(shot.id)
    const initialStatus = classifyInitialStatus(shot)
    const reusesShotId = nonEmptyString(shot.sameClipAs) ? shot.sameClipAs.trim() : null
    if (prev && !reusesShotId && (prev.status === 'generated' || prev.status === 'user_provided') && nonEmptyString(prev.file)) {
      return {
        id: shot.id,
        startSec: shot.startSec,
        endSec: shot.endSec,
        route: shot.route,
        productionClass: shot.productionClass || null,
        reusesShotId: null,
        waitingOn: null,
        status: prev.status,
        file: prev.file,
        bytes: prev.bytes ?? null,
        note: prev.note || '',
      }
    }
    return {
      id: shot.id,
      startSec: shot.startSec,
      endSec: shot.endSec,
      route: shot.route,
      productionClass: shot.productionClass || null,
      reusesShotId,
      waitingOn: reusesShotId,
      status: initialStatus,
      file: null,
      bytes: null,
      note: prev?.note || '',
    }
  })

  const state = {
    schemaVersion: 1,
    planPath: absPlanPath,
    sourceLocalPath: nonEmptyString(plan.source?.localPath) ? resolve(dirname(absPlanPath), plan.source.localPath) : null,
    createdAt: existing?.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    shots,
  }
  const userClips = isRecord(existingUserClips) ? existingUserClips : { schemaVersion: 1, clips: {} }
  if (!isRecord(userClips.clips)) userClips.clips = {}
  const paths = await persistState(dir, state, userClips)
  return { ok: true, state, ...paths }
}

export async function loadState(stateDir) {
  if (!nonEmptyString(stateDir)) throw makeError('missing-arg', '--state-dir <path> is required')
  const dir = resolve(stateDir)
  const state = await readJsonIfExists(join(dir, 'state.json'))
  if (!isRecord(state) || !Array.isArray(state.shots)) {
    throw makeError('state-not-found', `state.json not found in ${dir}; run init first`)
  }
  const userClips = (await readJsonIfExists(join(dir, 'user-clips.json'))) || { schemaVersion: 1, clips: {} }
  if (!isRecord(userClips.clips)) userClips.clips = {}
  return { dir, state, userClips }
}

export async function recordGenerated({ stateDir, shotId, filePath, note = '' }) {
  const { dir, state, userClips } = await loadState(stateDir)
  const shot = state.shots.find((s) => s.id === shotId)
  if (!shot) throw makeError('unknown-shot', `unknown shot id: ${shotId}`)
  if (nonEmptyString(shot.reusesShotId)) {
    throw makeError('cannot-overwrite-reused-shot', `shot "${shotId}" reuses "${shot.reusesShotId}"; record on the root shot instead`)
  }
  const checked = await assertValidMediaFile(filePath, state.sourceLocalPath)
  shot.status = 'generated'
  shot.file = checked.path
  shot.bytes = checked.bytes
  shot.waitingOn = null
  if (note) shot.note = note
  const paths = await persistState(dir, state, userClips)
  return { ok: true, shot, state, ...paths }
}

export async function recordUserClip({ stateDir, shotId, filePath, note = '' }) {
  const { dir, state, userClips } = await loadState(stateDir)
  const shot = state.shots.find((s) => s.id === shotId)
  if (!shot) throw makeError('unknown-shot', `unknown shot id: ${shotId}`)
  if (nonEmptyString(shot.reusesShotId)) {
    throw makeError('cannot-overwrite-reused-shot', `shot "${shotId}" reuses "${shot.reusesShotId}"; record on the root shot instead`)
  }
  const checked = await assertValidMediaFile(filePath, state.sourceLocalPath)
  shot.status = 'user_provided'
  shot.file = checked.path
  shot.bytes = checked.bytes
  shot.waitingOn = null
  if (note) shot.note = note
  userClips.clips[shotId] = {
    path: checked.path,
    bytes: checked.bytes,
    note,
    recordedAt: new Date().toISOString(),
  }
  const paths = await persistState(dir, state, userClips)
  return { ok: true, shot, state, userClips, ...paths }
}

export function getNextPending(state) {
  const shots = Array.isArray(state?.shots) ? state.shots : []
  return {
    pendingGeneration: shots.filter((s) => s.status === 'pending').map((s) => s.id),
    blockedNeedUserMedia: shots.filter((s) => s.status === 'blocked_need_user_media').map((s) => s.id),
    reused: shots.filter((s) => s.status === 'reused').map((s) => ({ id: s.id, reusesShotId: s.reusesShotId, ready: Boolean(s.file) })),
    ready: shots.filter((s) => s.status === 'generated' || s.status === 'user_provided' || (s.status === 'reused' && Boolean(s.file))).map((s) => s.id),
  }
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
  try {
    let result
    if (cmd === 'init') {
      result = await initState({
        planPath: flags.plan,
        stateDir: flags['state-dir'],
        reset: flags.reset === true || flags.reset === 'true',
      })
    } else if (cmd === 'record-generated') {
      result = await recordGenerated({
        stateDir: flags['state-dir'],
        shotId: flags.shot,
        filePath: flags.file,
        note: typeof flags.note === 'string' ? flags.note : '',
      })
    } else if (cmd === 'record-user-clip') {
      result = await recordUserClip({
        stateDir: flags['state-dir'],
        shotId: flags.shot,
        filePath: flags.file,
        note: typeof flags.note === 'string' ? flags.note : '',
      })
    } else if (cmd === 'next') {
      const { state } = await loadState(flags['state-dir'])
      result = { ok: true, ...getNextPending(state) }
    } else if (cmd === 'status') {
      const { dir, state } = await loadState(flags['state-dir'])
      await atomicWriteText(join(dir, 'status.md'), renderStatusMarkdown(state))
      result = { ok: true, statusMdPath: join(dir, 'status.md'), ...getNextPending(state), shots: state.shots }
    } else {
      throw makeError('unknown-command', `unsupported command "${cmd}"; use init | record-generated | record-user-clip | next | status`)
    }
    console.log(JSON.stringify(result, null, 2))
  } catch (err) {
    console.error(JSON.stringify({ ok: false, error: { code: err?.code || 'state-error', message: err instanceof Error ? err.message : String(err) } }))
    process.exit(1)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  main()
}
