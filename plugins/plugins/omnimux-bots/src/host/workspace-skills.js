import { lstat, open, readdir, realpath, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { checkDirectoryOverlap, expandHome, isGuardedDataDir, realBeyond, unquote, within } from './folders.js'
import { BotError } from './state.js'

export const MAX_SKILL_DIRS = 8
export const BOT_LINKED_SKILLS_PROVIDER = 'omnimux-bot-linked-skills'
export const BOT_LINKED_SKILLS_RANK = 220

const MAX_SKILL_FILE_BYTES = 256 * 1024
const MAX_SCAN_DEPTH = 3
const MAX_SKILLS_PER_DIR = 200
const MAX_VISITED_DIRS = 400
const SKILL_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

const WORKSPACE_SKILL_ROOTS = Object.freeze([
  { rel: ['.dsh', 'skills'], source: 'project-dsh' },
  { rel: ['.agents', 'skills'], source: 'project-agents' },
  { rel: ['.claude', 'skills'], source: 'project-claude' },
])

const CASE_INSENSITIVE = process.platform === 'win32' || process.platform === 'darwin'
const foldPath = p => (CASE_INSENSITIVE ? p.toLowerCase() : p)

function stripQuotes(raw) {
  const value = String(raw ?? '').trim()
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    const inner = value.slice(1, -1)
    if (value.startsWith('"')) {
      return inner
        .replace(/\\n/g, '\n')
        .replace(/\\r/g, '\r')
        .replace(/\\t/g, '\t')
        .replace(/\\"/g, '"')
        .replace(/\\\\/g, '\\')
    }
    return inner.replace(/''/g, "'")
  }
  return value
}

function parseBool(value) {
  if (typeof value === 'boolean') return value
  const normalized = String(value ?? '').trim().toLowerCase()
  if (normalized === 'true' || normalized === 'yes' || normalized === '1') return true
  if (normalized === 'false' || normalized === 'no' || normalized === '0') return false
  return undefined
}

function splitInlineArray(raw) {
  const inner = raw.slice(1, -1).trim()
  if (!inner) return []
  const items = []
  let current = ''
  let quote = null
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i]
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < inner.length) {
        current += ch + inner[i + 1]
        i += 1
        continue
      }
      if (ch === quote) {
        if (quote === "'" && inner[i + 1] === "'") {
          current += "''"
          i += 1
          continue
        }
        quote = null
      }
      current += ch
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      current += ch
      continue
    }
    if (ch === ',') {
      const cleaned = stripQuotes(current)
      if (cleaned) items.push(cleaned)
      current = ''
      continue
    }
    current += ch
  }
  const tail = stripQuotes(current)
  if (tail) items.push(tail)
  return items
}

function stripInlineComment(raw) {
  let quote = null
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < raw.length) {
        i += 1
        continue
      }
      if (ch === quote) {
        if (quote === "'" && raw[i + 1] === "'") {
          i += 1
          continue
        }
        quote = null
      }
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch === '#' && (i === 0 || /\s/.test(raw[i - 1]))) {
      return raw.slice(0, i).trim()
    }
  }
  return raw.trim()
}

function toStringList(raw) {
  const source = Array.isArray(raw)
    ? raw
    : (typeof raw === 'string' && raw.trim() !== '' ? [raw] : [])
  const out = []
  const seen = new Set()
  for (const item of source) {
    const val = String(item ?? '').trim()
    if (!val || seen.has(val)) continue
    seen.add(val)
    out.push(val)
  }
  return out
}

function parseRequiresEnvProfile(raw) {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw === 'boolean') return raw ? true : undefined
  const text = String(raw).trim()
  if (!text) return undefined
  const lower = text.toLowerCase()
  if (lower === 'true') return true
  if (lower === 'false') return undefined
  return text
}

/** Parse leading YAML frontmatter from SKILL.md without extra runtime dependencies. */
export function parseSkillFrontmatter(text) {
  const raw = String(text ?? '').replace(/^\uFEFF/, '')
  const match = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(raw)
  if (!match) return { metadata: undefined, body: raw, error: 'missing-frontmatter' }
  const block = match[1]
  const body = raw.slice(match[0].length)
  const lines = block.split(/\r?\n/)
  const metadata = {}

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (!line.trim() || /^\s*#/.test(line)) continue
    const kv = /^([A-Za-z0-9_-]+)[ \t]*:[ \t]*(.*)$/.exec(line)
    if (!kv) continue
    const key = kv[1]
    const rest = kv[2].trim()
    if (rest === '|' || rest === '|-' || rest === '|+' || rest === '>' || rest === '>-' || rest === '>+') {
      const blockLines = []
      let baseIndent = -1
      while (i + 1 < lines.length) {
        const next = lines[i + 1]
        if (next.trim() === '') {
          blockLines.push('')
          i += 1
          continue
        }
        const indentMatch = /^([ \t]+)/.exec(next)
        if (!indentMatch) break
        if (baseIndent === -1) baseIndent = indentMatch[1].length
        if (indentMatch[1].length < baseIndent) break
        blockLines.push(next.slice(baseIndent))
        i += 1
      }
      const joined = rest.startsWith('>')
        ? blockLines.map(item => item.trim()).filter(Boolean).join(' ')
        : blockLines.join('\n').trim()
      metadata[key] = joined
    } else if (rest === '') {
      const listItems = []
      let j = i + 1
      let sawList = false
      while (j < lines.length) {
        const next = lines[j]
        if (!next.trim() || /^\s*#/.test(next)) {
          j += 1
          continue
        }
        const itemMatch = /^[ \t]*-[ \t]+(.*)$/.exec(next)
        if (!itemMatch) break
        sawList = true
        const val = stripQuotes(stripInlineComment(itemMatch[1]))
        if (val) listItems.push(val)
        j += 1
      }
      if (sawList) {
        metadata[key] = listItems
        i = j - 1
      } else {
        metadata[key] = ''
      }
    } else {
      const cleanedRest = stripInlineComment(rest)
      if (cleanedRest.startsWith('[') && cleanedRest.endsWith(']')) {
        metadata[key] = splitInlineArray(cleanedRest)
      } else {
        const isQuoted = (cleanedRest.startsWith('"') && cleanedRest.endsWith('"'))
          || (cleanedRest.startsWith("'") && cleanedRest.endsWith("'"))
        const scalar = stripQuotes(cleanedRest)
        metadata[key] = !isQuoted && /^requires_|^optional_/.test(key) && scalar.includes(',')
          ? scalar.split(',').map(s => s.trim()).filter(Boolean)
          : scalar
      }
    }
  }

  return { metadata, body, error: undefined }
}

/** Validate and normalize parsed skill metadata into summary fields and invocation policy. */
export function normalizeSkillMetadata(parsed, fallbackDirName) {
  if (!parsed || parsed.error) {
    return { error: parsed?.error ?? 'missing-frontmatter' }
  }
  const meta = parsed.metadata ?? {}
  const rawName = String(meta.name ?? '').trim()
  const rawDesc = String(meta.description ?? '').replace(/\s+/g, ' ').trim()
  if (!rawName) {
    return { error: `missing required "name" field${fallbackDirName ? ` in ${fallbackDirName}` : ''}` }
  }
  if (!SKILL_NAME_RE.test(rawName)) {
    return { error: `invalid skill name "${rawName}" (must be kebab-case)` }
  }
  if (!rawDesc) {
    return { error: `missing required "description" field for skill "${rawName}"` }
  }
  const whenToUse = String(meta.when_to_use ?? meta.whenToUse ?? '').replace(/\s+/g, ' ').trim()
  const disableModel = parseBool(meta['disable-model-invocation'] ?? meta.disableModelInvocation) === true
  const userInvocableRaw = parseBool(meta['user-invocable'] ?? meta.userInvocable)
  const requiresTools = toStringList(meta.requires_tools ?? meta.requiresTools)
  const optionalTools = toStringList(meta.optional_tools ?? meta.optionalTools)
  const requiresModels = toStringList(meta.requires_models ?? meta.requiresModels)
  const optionalModels = toStringList(meta.optional_models ?? meta.optionalModels)
  const requiresEnvProfile = parseRequiresEnvProfile(meta.requires_env_profile ?? meta.requiresEnvProfile)
  const hasCapabilities = requiresTools.length > 0
    || optionalTools.length > 0
    || requiresModels.length > 0
    || optionalModels.length > 0
    || requiresEnvProfile !== undefined
  const capabilities = hasCapabilities
    ? {
        ...(requiresTools.length > 0 ? { requires_tools: requiresTools } : {}),
        ...(optionalTools.length > 0 ? { optional_tools: optionalTools } : {}),
        ...(requiresModels.length > 0 ? { requires_models: requiresModels } : {}),
        ...(optionalModels.length > 0 ? { optional_models: optionalModels } : {}),
        ...(requiresEnvProfile !== undefined ? { requires_env_profile: requiresEnvProfile } : {}),
      }
    : undefined
  return {
    name: rawName,
    description: rawDesc,
    ...(whenToUse ? { whenToUse } : {}),
    invocation: {
      modelInvocable: !disableModel,
      userInvocable: userInvocableRaw !== false,
    },
    ...(capabilities ? { capabilities } : {}),
    metadata: meta,
  }
}

function normalizeAvailableTools(availableTools) {
  if (availableTools === undefined || availableTools === null) return undefined
  const out = new Set()
  for (const entry of availableTools) {
    const name = typeof entry === 'string' ? entry.trim() : String(entry?.name ?? '').trim()
    if (name) out.add(name)
  }
  return out
}

function normalizeAvailableModels(availableModels) {
  if (availableModels === undefined || availableModels === null) return undefined
  const out = []
  const seen = new Set()
  for (const entry of availableModels) {
    if (typeof entry === 'string') {
      const ref = entry.trim()
      if (!ref || seen.has(ref)) continue
      seen.add(ref)
      out.push({ ref, id: ref, name: ref })
      continue
    }
    if (!entry || typeof entry !== 'object') continue
    const ref = String(entry.ref ?? entry.id ?? '').trim()
    if (!ref || seen.has(ref)) continue
    seen.add(ref)
    out.push({
      ref,
      id: String(entry.id ?? ref).trim(),
      name: String(entry.name ?? ref).trim(),
    })
  }
  return out
}

function matchesModel(requested, models) {
  const exact = models.find(item => item.ref === requested || item.id === requested)
  if (exact) return exact
  const folded = requested.toLowerCase()
  return models.find(item => (
    item.ref.toLowerCase() === folded
    || item.id.toLowerCase() === folded
    || item.name.toLowerCase() === folded
  ))
}

function sanitizeAlternative(alt, fallbackKind, fallbackRequested) {
  if (!alt || typeof alt !== 'object') return undefined
  const kind = alt.kind ?? fallbackKind
  const requested = alt.requested ?? fallbackRequested
  const modelId = typeof alt.modelId === 'string' && alt.modelId.trim()
    ? alt.modelId.trim()
    : (typeof alt.candidateModelId === 'string' && alt.candidateModelId.trim() ? alt.candidateModelId.trim() : undefined)
  if (kind === 'model') {
    if (!modelId) return undefined
    if (requested && modelId.toLowerCase() === String(requested).trim().toLowerCase()) return undefined
  }
  const label = String(alt.label ?? modelId ?? alt.id ?? '').trim()
  if (!label) return undefined
  return {
    kind,
    requested,
    ...(modelId ? { modelId } : {}),
    label,
    advisoryOnly: true,
    requiresUserApproval: true,
    mayIncurCost: true,
    reason: String(alt.reason ?? 'Advisory alternative only; requires explicit user approval before switching or incurring cost.').trim(),
  }
}

/**
 * Audit optional declarative capability requirements on scanned skills.
 * Missing required items mark a skill `blocked`; unknown availability inputs mark it `unchecked`.
 * Advisory alternatives are never auto-invoked and always carry explicit cost/approval flags.
 */
export function auditSkillCapabilities(skills, {
  availableTools,
  availableModels,
  toolAvailabilityError,
  modelAvailabilityError,
  envProfiles,
  boundEnvProfileIds,
  alternatives,
} = {}) {
  const toolSet = normalizeAvailableTools(availableTools)
  const modelList = normalizeAvailableModels(availableModels)
  const profilesMap = envProfiles && typeof envProfiles === 'object' ? envProfiles : undefined
  const boundSet = Array.isArray(boundEnvProfileIds)
    ? new Set(boundEnvProfileIds.map(id => String(id ?? '').trim()).filter(Boolean))
    : undefined

  const lookupExplicitAlternatives = (kind, requested) => {
    if (!alternatives) return []
    const rawList = Array.isArray(alternatives)
      ? alternatives.filter(item => item && (!item.requested || item.requested === requested))
      : (Array.isArray(alternatives[requested]) ? alternatives[requested] : [])
    return rawList.map(item => sanitizeAlternative(item, kind, requested)).filter(Boolean)
  }

  const results = []
  let blockedCount = 0
  let uncheckedCount = 0
  let degradedCount = 0
  let readyCount = 0
  let declaredCount = 0

  for (const skill of skills ?? []) {
    const caps = skill?.capabilities
    if (!caps || typeof caps !== 'object') {
      readyCount += 1
      results.push({
        name: skill?.name ?? '',
        ...(skill?.path ? { path: skill.path } : {}),
        status: 'ready',
        declared: false,
        checks: [],
        missingRequired: [],
        missingOptional: [],
        unchecked: [],
        alternatives: [],
      })
      continue
    }

    declaredCount += 1
    const checks = []
    const missingRequired = []
    const missingOptional = []
    const unchecked = []
    const skillAlternatives = []
    const seenAltKeys = new Set()

    const pushAlternative = (alt) => {
      if (!alt) return
      const key = `${alt.kind}:${alt.requested}:${alt.modelId ?? alt.label}`
      if (seenAltKeys.has(key)) return
      seenAltKeys.add(key)
      skillAlternatives.push(alt)
    }

    const checkToolList = (items, required) => {
      for (const name of items ?? []) {
        if (!toolSet) {
          const entry = {
            kind: 'tool',
            name,
            required,
            status: 'unchecked',
            reason: toolAvailabilityError ? 'tool-availability-error' : 'tool-availability-unavailable',
            ...(toolAvailabilityError ? { error: toolAvailabilityError } : {}),
          }
          checks.push(entry)
          unchecked.push(entry)
          continue
        }
        if (toolSet.has(name)) {
          checks.push({ kind: 'tool', name, required, status: 'available' })
          continue
        }
        const status = required ? 'missing_required' : 'missing_optional'
        const entry = { kind: 'tool', name, required, status }
        checks.push(entry)
        if (required) missingRequired.push(entry)
        else missingOptional.push(entry)
        for (const alt of lookupExplicitAlternatives('tool', name)) pushAlternative(alt)
      }
    }

    const checkModelList = (items, required) => {
      for (const name of items ?? []) {
        if (!modelList) {
          const entry = {
            kind: 'model',
            name,
            required,
            status: 'unchecked',
            reason: modelAvailabilityError ? 'model-availability-error' : 'model-availability-unavailable',
            ...(modelAvailabilityError ? { error: modelAvailabilityError } : {}),
          }
          checks.push(entry)
          unchecked.push(entry)
          continue
        }
        const matched = matchesModel(name, modelList)
        if (matched) {
          checks.push({ kind: 'model', name, required, status: 'available', modelId: matched.ref })
          continue
        }
        const status = required ? 'missing_required' : 'missing_optional'
        const entry = { kind: 'model', name, required, status }
        checks.push(entry)
        if (required) missingRequired.push(entry)
        else missingOptional.push(entry)
        const explicit = lookupExplicitAlternatives('model', name)
        if (explicit.length > 0) {
          for (const alt of explicit) pushAlternative(alt)
        } else {
          for (const candidate of modelList.slice(0, 3)) {
            pushAlternative(sanitizeAlternative({
              kind: 'model',
              requested: name,
              modelId: candidate.ref,
              label: candidate.name || candidate.ref,
              reason: `Requested model "${name}" is unavailable; "${candidate.ref}" is an advisory selectable alternative only and requires user approval before use or incurring cost.`,
            }, 'model', name))
          }
        }
      }
    }

    checkToolList(caps.requires_tools, true)
    checkToolList(caps.optional_tools, false)
    checkModelList(caps.requires_models, true)
    checkModelList(caps.optional_models, false)

    if (caps.requires_env_profile !== undefined) {
      const req = caps.requires_env_profile
      if (!profilesMap) {
        const entry = { kind: 'env_profile', name: req === true ? '*' : req, required: true, status: 'unchecked', reason: 'env-profiles-unavailable' }
        checks.push(entry)
        unchecked.push(entry)
      } else if (req === true) {
        const candidates = boundSet
          ? [...boundSet].map(id => profilesMap[id]).filter(Boolean)
          : Object.values(profilesMap).filter(Boolean)
        const effectiveStatusOf = p => p.overrideStatus ?? p.lastCheck?.status ?? 'unchecked'
        if (candidates.length === 0) {
          const entry = { kind: 'env_profile', name: '*', required: true, status: 'missing_required', reason: 'no-bound-env-profile' }
          checks.push(entry)
          missingRequired.push(entry)
        } else if (candidates.some(p => effectiveStatusOf(p) === 'ready')) {
          checks.push({ kind: 'env_profile', name: '*', required: true, status: 'available' })
        } else if (candidates.some(p => effectiveStatusOf(p) === 'unchecked')) {
          const entry = { kind: 'env_profile', name: '*', required: true, status: 'unchecked', reason: 'env-profile-unchecked' }
          checks.push(entry)
          unchecked.push(entry)
        } else {
          const entry = { kind: 'env_profile', name: '*', required: true, status: 'missing_required', reason: 'env-profile-failed' }
          checks.push(entry)
          missingRequired.push(entry)
        }
      } else {
        const target = Object.hasOwn(profilesMap, req)
          ? profilesMap[req]
          : Object.values(profilesMap).find(p => p && String(p.name ?? '').trim().toLowerCase() === req.toLowerCase())
        if (!target) {
          const entry = { kind: 'env_profile', name: req, required: true, status: 'missing_required', reason: 'env-profile-not-found' }
          checks.push(entry)
          missingRequired.push(entry)
        } else if (boundSet && !boundSet.has(target.id)) {
          const entry = { kind: 'env_profile', name: req, required: true, status: 'missing_required', reason: 'env-profile-not-bound', profileId: target.id }
          checks.push(entry)
          missingRequired.push(entry)
        } else {
          const eff = target.overrideStatus ?? target.lastCheck?.status ?? 'unchecked'
          if (eff === 'ready') {
            checks.push({ kind: 'env_profile', name: req, required: true, status: 'available', profileId: target.id })
          } else if (eff === 'failed') {
            const entry = { kind: 'env_profile', name: req, required: true, status: 'missing_required', reason: 'env-profile-failed', profileId: target.id }
            checks.push(entry)
            missingRequired.push(entry)
          } else {
            const entry = { kind: 'env_profile', name: req, required: true, status: 'unchecked', reason: 'env-profile-unchecked', profileId: target.id }
            checks.push(entry)
            unchecked.push(entry)
          }
        }
      }
    }

    let status = 'ready'
    if (missingRequired.length > 0) {
      status = 'blocked'
      blockedCount += 1
    } else if (unchecked.length > 0) {
      status = 'unchecked'
      uncheckedCount += 1
    } else if (missingOptional.length > 0) {
      status = 'degraded'
      degradedCount += 1
    } else {
      readyCount += 1
    }

    results.push({
      name: skill.name,
      ...(skill.path ? { path: skill.path } : {}),
      status,
      declared: true,
      checks,
      missingRequired,
      missingOptional,
      unchecked,
      alternatives: skillAlternatives,
    })
  }

  return {
    skills: results,
    declaredCount,
    readyCount,
    degradedCount,
    uncheckedCount,
    blockedCount,
    hasBlocked: blockedCount > 0,
  }
}

async function readFileCapped(filePath, maxBytes = MAX_SKILL_FILE_BYTES) {
  // Stat before opening so a symlink pointing at a FIFO or device cannot block the host.
  const preInfo = await stat(filePath).catch(() => undefined)
  if (!preInfo?.isFile()) return undefined
  const handle = await open(filePath, 'r')
  try {
    const info = await handle.stat()
    if (!info.isFile()) return undefined
    const size = Math.min(info.size, maxBytes)
    const buffer = Buffer.alloc(size)
    const { bytesRead } = await handle.read(buffer, 0, size, 0)
    return {
      text: buffer.toString('utf8', 0, bytesRead),
      truncated: info.size > maxBytes,
    }
  } finally {
    await handle.close()
  }
}

/** Validate and normalize a list of skill source directories against host safety boundaries. */
export async function cleanSkillDirs(input, {
  teamDir,
  dataRoots,
  bots,
  rooms,
  privateArchives,
  isPrivate = false,
  excludeBotId,
  resolveWorkspacePath,
  requireExists = false,
} = {}) {
  if (input !== undefined && input !== null && !Array.isArray(input) && typeof input !== 'string') {
    throw new BotError('invalid', 'skillDirs must be an array of absolute folder paths.')
  }
  const rawItems = Array.isArray(input) ? input : (typeof input === 'string' ? input.split(/\r?\n/) : [])
  const out = []
  for (const rawItem of rawItems) {
    const text = unquote(String(rawItem ?? ''))
    if (!text) continue
    const expanded = expandHome(text)
    if (!isAbsolute(expanded)) {
      throw new BotError('invalid', `Give the full absolute path for skill directory, not ${text}`)
    }
    let canonical
    if (requireExists) {
      try {
        canonical = await realpath(expanded)
      } catch {
        throw new BotError('not-found', `Skill directory does not exist: ${text}`)
      }
      const info = await stat(canonical).catch(() => undefined)
      if (!info?.isDirectory()) {
        throw new BotError('invalid', `Skill path is not a folder: ${text}`)
      }
    } else {
      canonical = await realBeyond(expanded)
    }
    if (await isGuardedDataDir(canonical, { dataRoots, teamDir })) {
      throw new BotError('forbidden', `${canonical} holds DeepSeek Harness data and cannot be bound as a skill source.`)
    }
    if (bots || rooms || privateArchives) {
      await checkDirectoryOverlap({
        dir: canonical,
        isPrivate,
        teamDir,
        bots,
        rooms,
        privateArchives,
        excludeBotId,
        resolveWorkspacePath,
      })
    }
    if (!out.some(existing => foldPath(existing) === foldPath(canonical))) {
      out.push(canonical)
    }
  }
  if (out.length > MAX_SKILL_DIRS) {
    throw new BotError('limit', `At most ${MAX_SKILL_DIRS} skill directories can be bound.`)
  }
  return out
}

async function isPathAllowed(candidatePath, { teamDir, dataRoots, bots, rooms, privateArchives, isPrivate = false, excludeBotId, resolveWorkspacePath }) {
  if (await isGuardedDataDir(candidatePath, { dataRoots, teamDir })) {
    return { ok: false, reason: 'guarded-data-dir' }
  }
  if (bots || rooms || privateArchives) {
    try {
      await checkDirectoryOverlap({
        dir: candidatePath,
        isPrivate,
        teamDir,
        bots,
        rooms,
        privateArchives,
        excludeBotId,
        resolveWorkspacePath,
      })
    } catch {
      return { ok: false, reason: 'private-overlap' }
    }
  }
  return { ok: true }
}

/** Collect effective skill directories bound directly to a Bot and its active room. */
export function resolveEffectiveBotSkillDirs(bot, room) {
  if (!bot) return []
  const botDirs = Array.isArray(bot.skillDirs) ? bot.skillDirs : []
  const roomDirs = bot.private === true ? [] : (Array.isArray(room?.skillDirs) ? room.skillDirs : [])
  const merged = []
  for (const dir of [...botDirs, ...roomDirs]) {
    if (typeof dir !== 'string' || !dir.trim()) continue
    const clean = resolve(expandHome(dir.trim()))
    if (!merged.some(existing => foldPath(existing) === foldPath(clean))) {
      merged.push(clean)
    }
  }
  return merged.slice(0, MAX_SKILL_DIRS)
}

async function resolveScanTargets(rootPath, warnings, signal) {
  const canonicalRoot = await realpath(rootPath).catch(() => undefined)
  if (!canonicalRoot) {
    warnings.push({ kind: 'missing-root', path: rootPath, message: `Directory not found: ${rootPath}` })
    return []
  }
  const rootStat = await stat(canonicalRoot).catch(() => undefined)
  if (!rootStat?.isDirectory()) {
    warnings.push({ kind: 'invalid-root', path: rootPath, message: `Path is not a directory: ${rootPath}` })
    return []
  }

  const found = []
  let sawKnownEntry = false
  for (const spec of WORKSPACE_SKILL_ROOTS) {
    signal?.throwIfAborted?.()
    const candidate = join(canonicalRoot, ...spec.rel)
    const linkInfo = await lstat(candidate).catch(() => undefined)
    if (!linkInfo) continue
    sawKnownEntry = true
    const realTarget = await realpath(candidate).catch(() => undefined)
    if (!realTarget) {
      warnings.push({ kind: 'broken-symlink', path: candidate, message: `Broken symlink skill root: ${candidate}` })
      continue
    }
    const targetStat = await stat(realTarget).catch(() => undefined)
    if (!targetStat?.isDirectory()) {
      warnings.push({ kind: 'invalid-root', path: candidate, message: `Skill root is not a directory: ${candidate}` })
      continue
    }
    found.push({ path: candidate, realPath: realTarget, source: spec.source })
  }

  if (!sawKnownEntry && found.length === 0) {
    found.push({ path: canonicalRoot, realPath: canonicalRoot, source: 'bot-linked' })
  }
  return found
}

/**
 * Scan one workspace or direct skill root for SKILL.md entries without blocking the event loop.
 * Detects broken symlinks, symlink loops, invalid frontmatter, and guarded/private targets.
 */
export async function scanWorkspaceSkills(rootPath, {
  signal,
  teamDir,
  dataRoots,
  bots,
  rooms,
  privateArchives,
  isPrivate = false,
  excludeBotId,
  resolveWorkspacePath,
} = {}) {
  const skills = []
  const warnings = []
  const raw = unquote(String(rootPath ?? ''))
  if (!raw || !isAbsolute(expandHome(raw))) {
    return {
      root: raw,
      resolvedRoot: undefined,
      scannedRoots: [],
      skills: [],
      warnings: [{ kind: 'invalid-root', path: raw, message: 'Skill root must be an absolute path.' }],
    }
  }

  const expanded = expandHome(raw)
  const accessCheck = await isPathAllowed(expanded, {
    teamDir, dataRoots, bots, rooms, privateArchives, isPrivate, excludeBotId, resolveWorkspacePath,
  })
  if (!accessCheck.ok) {
    return {
      root: expanded,
      resolvedRoot: undefined,
      scannedRoots: [],
      skills: [],
      warnings: [{
        kind: accessCheck.reason,
        path: expanded,
        message: accessCheck.reason === 'guarded-data-dir'
          ? 'Path is inside a protected data directory and was skipped.'
          : 'Path overlaps a private Bot or archive directory and was skipped.',
      }],
    }
  }

  const targets = await resolveScanTargets(expanded, warnings, signal)
  const seenSkillKeys = new Map()
  const seenRealFiles = new Set()
  const visitedDirs = new Set()
  const ancestorDirs = new Set()
  const scannedRoots = []

  async function walkDir(dirPath, realDir, sourceLabel, depth) {
    signal?.throwIfAborted?.()
    if (skills.length >= MAX_SKILLS_PER_DIR) {
      warnings.push({ kind: 'truncated', path: dirPath, message: `Stopped after ${MAX_SKILLS_PER_DIR} skills in ${expanded}.` })
      return
    }
    const dirKey = foldPath(realDir)
    if (visitedDirs.has(dirKey)) {
      return
    }
    if (visitedDirs.size >= MAX_VISITED_DIRS) {
      warnings.push({ kind: 'truncated', path: dirPath, message: `Stopped after scanning ${MAX_VISITED_DIRS} directories in ${expanded}.` })
      return
    }
    visitedDirs.add(dirKey)
    ancestorDirs.add(dirKey)

    try {
      const entries = await readdir(dirPath, { withFileTypes: true }).catch((err) => {
        warnings.push({ kind: 'unreadable', path: dirPath, message: `Cannot read directory: ${err?.code ?? err?.message ?? 'error'}` })
        return []
      })
      entries.sort((a, b) => a.name.localeCompare(b.name))

      for (const entry of entries) {
        signal?.throwIfAborted?.()
        if (skills.length >= MAX_SKILLS_PER_DIR) break
        if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === '.system') continue
        const childPath = join(dirPath, entry.name)

        if (entry.name === 'SKILL.md') {
          const realFile = await realpath(childPath).catch(() => undefined)
          if (!realFile) {
            warnings.push({ kind: 'broken-symlink', path: childPath, message: `Broken SKILL.md symlink: ${childPath}` })
            continue
          }
          const fileAccess = await isPathAllowed(realFile, {
            teamDir, dataRoots, bots, rooms, privateArchives, isPrivate, excludeBotId, resolveWorkspacePath,
          })
          if (!fileAccess.ok) {
            warnings.push({
              kind: fileAccess.reason,
              path: childPath,
              message: `Skipped SKILL.md pointing to protected location: ${childPath}`,
            })
            continue
          }
          const fileKey = foldPath(realFile)
          if (seenRealFiles.has(fileKey)) continue
          seenRealFiles.add(fileKey)

          let readFailed = false
          const fileContent = await readFileCapped(realFile).catch((err) => {
            readFailed = true
            warnings.push({ kind: 'unreadable', path: childPath, message: `Failed to read SKILL.md: ${err?.code ?? err?.message ?? 'error'}` })
            return undefined
          })
          if (!fileContent) {
            if (!readFailed) {
              warnings.push({ kind: 'invalid-frontmatter', path: childPath, message: `SKILL.md is not a readable regular file: ${childPath}` })
            }
            continue
          }
          if (fileContent.truncated) {
            warnings.push({ kind: 'truncated', path: childPath, message: `SKILL.md exceeded ${MAX_SKILL_FILE_BYTES} bytes and was truncated.` })
          }
          const parsed = parseSkillFrontmatter(fileContent.text)
          const normalized = normalizeSkillMetadata(parsed, basename(dirPath))
          if (normalized.error) {
            warnings.push({ kind: 'invalid-frontmatter', path: childPath, message: `${childPath}: ${normalized.error}` })
            continue
          }
          const existing = seenSkillKeys.get(normalized.name)
          if (existing) {
            warnings.push({
              kind: 'duplicate-name',
              path: childPath,
              message: `Duplicate skill "${normalized.name}" skipped (kept ${existing}).`,
            })
            continue
          }
          seenSkillKeys.set(normalized.name, realFile)
          skills.push({
            name: normalized.name,
            description: normalized.description,
            ...(normalized.whenToUse ? { whenToUse: normalized.whenToUse } : {}),
            invocation: normalized.invocation,
            ...(normalized.capabilities ? { capabilities: normalized.capabilities } : {}),
            metadata: normalized.metadata,
            source: sourceLabel,
            path: realFile,
            locatorPath: childPath,
            directory: realDir,
            symlinked: foldPath(childPath) !== foldPath(realFile) || entry.isSymbolicLink(),
          })
          continue
        }

        if (depth >= MAX_SCAN_DEPTH) continue
        const isDirLike = entry.isDirectory() || entry.isSymbolicLink()
        if (!isDirLike) continue
        const realChild = await realpath(childPath).catch(() => undefined)
        if (!realChild) {
          if (entry.isSymbolicLink()) {
            warnings.push({ kind: 'broken-symlink', path: childPath, message: `Broken symlink: ${childPath}` })
          }
          continue
        }
        const childStat = await stat(realChild).catch(() => undefined)
        if (!childStat?.isDirectory()) continue
        const childKey = foldPath(realChild)
        if (ancestorDirs.has(childKey) || within(realDir, realChild)) {
          if (entry.isSymbolicLink()) {
            warnings.push({ kind: 'symlink-loop', path: childPath, message: `Skipped symlink loop: ${childPath}` })
          }
          continue
        }
        if (visitedDirs.has(childKey)) {
          continue
        }
        const childAccess = await isPathAllowed(realChild, {
          teamDir, dataRoots, bots, rooms, privateArchives, isPrivate, excludeBotId, resolveWorkspacePath,
        })
        if (!childAccess.ok) {
          warnings.push({
            kind: childAccess.reason,
            path: childPath,
            message: `Skipped skill folder pointing to protected location: ${childPath}`,
          })
          continue
        }
        await walkDir(childPath, realChild, sourceLabel, depth + 1)
      }
    } finally {
      ancestorDirs.delete(dirKey)
    }
  }

  for (const target of targets) {
    const allowed = await isPathAllowed(target.realPath, {
      teamDir, dataRoots, bots, rooms, privateArchives, isPrivate, excludeBotId, resolveWorkspacePath,
    })
    if (!allowed.ok) {
      warnings.push({
        kind: allowed.reason,
        path: target.path,
        message: `Skipped protected skill root: ${target.path}`,
      })
      continue
    }
    scannedRoots.push({ path: target.realPath, source: target.source })
    await walkDir(target.path, target.realPath, target.source, 0)
  }

  skills.sort((a, b) => a.name.localeCompare(b.name))
  const resolvedRoot = await realpath(expanded).catch(() => undefined)
  return { root: expanded, resolvedRoot, scannedRoots, skills, warnings }
}

/** Scan multiple workspace or direct skill roots and merge deduplicated skills plus diagnostics. */
export async function scanMultipleSkillDirs(dirs, options = {}) {
  const roots = []
  const skills = []
  const warnings = []
  const seenNames = new Map()
  for (const dir of dirs ?? []) {
    options.signal?.throwIfAborted?.()
    const result = await scanWorkspaceSkills(dir, options)
    roots.push({
      root: result.root,
      resolvedRoot: result.resolvedRoot,
      scannedRoots: result.scannedRoots,
      skillCount: result.skills.length,
      warningCount: result.warnings.length,
    })
    warnings.push(...result.warnings)
    for (const skill of result.skills) {
      if (seenNames.has(skill.name)) {
        warnings.push({
          kind: 'duplicate-name',
          path: skill.path,
          message: `Duplicate skill "${skill.name}" across bound roots skipped (kept ${seenNames.get(skill.name)}).`,
        })
        continue
      }
      seenNames.set(skill.name, skill.path)
      skills.push({ ...skill, rootPath: result.root })
    }
  }
  skills.sort((a, b) => a.name.localeCompare(b.name))
  return { roots, skills, warnings }
}

/**
 * Create a per-agent DSH SkillProvider factory bound to one live Bot/room session.
 * Returns candidates ranked between project-agents (200) and custom (300).
 */
export function createBotSkillProvider(sessionId, {
  ownerOf,
  getState,
  getTeamDir,
  getDataRoots,
  resolveWorkspacePath,
  logger,
} = {}) {
  return (control) => ({
    name: BOT_LINKED_SKILLS_PROVIDER,
    async list(options = {}) {
      if (control?.signal?.aborted || options.signal?.aborted) return { candidates: [], complete: false }
      const owner = ownerOf?.(sessionId)
      if (!owner || owner.blocked || !owner.bot) return []
      const state = getState?.() ?? {}
      const bot = state.bots?.[owner.bot.id] ?? owner.bot
      const room = owner.room?.id ? (state.rooms?.[owner.room.id] ?? owner.room) : undefined
      const dirs = resolveEffectiveBotSkillDirs(bot, room)
      if (dirs.length === 0) return []
      const merged = await scanMultipleSkillDirs(dirs, {
        signal: options.signal ?? control?.signal,
        teamDir: getTeamDir?.(),
        dataRoots: getDataRoots?.(),
        bots: state.bots,
        rooms: state.rooms,
        privateArchives: state.privateArchives,
        isPrivate: bot.private === true,
        excludeBotId: bot.id,
        resolveWorkspacePath,
      })
      if (merged.warnings.length > 0) {
        logger?.debug?.(`omnimux-bots: skill scan warnings for ${bot.id}: ${merged.warnings.length}`)
      }
      return merged.skills.map(skill => ({
        name: skill.name,
        description: skill.description,
        ...(skill.whenToUse ? { whenToUse: skill.whenToUse } : {}),
        invocation: skill.invocation,
        ...(skill.capabilities ? { capabilities: skill.capabilities } : {}),
        source: 'bot-linked',
        provider: BOT_LINKED_SKILLS_PROVIDER,
        rank: BOT_LINKED_SKILLS_RANK,
        path: skill.path,
        resourceBase: { kind: 'directory', path: skill.directory },
        locator: {
          rootPath: skill.rootPath,
          locatorPath: skill.locatorPath,
          path: skill.path,
          directory: skill.directory,
          name: skill.name,
          description: skill.description,
          whenToUse: skill.whenToUse,
          invocation: skill.invocation,
          ...(skill.capabilities ? { capabilities: skill.capabilities } : {}),
          metadata: skill.metadata,
        },
        ...(skill.metadata ? { metadata: skill.metadata } : {}),
      }))
    },
    async get(candidate, options = {}) {
      if (control?.signal?.aborted || options.signal?.aborted) return undefined
      const owner = ownerOf?.(sessionId)
      if (!owner || owner.blocked || !owner.bot) return undefined
      const locator = candidate?.locator
      if (
        !locator
        || typeof locator.path !== 'string'
        || typeof locator.rootPath !== 'string'
        || typeof locator.locatorPath !== 'string'
      ) {
        return undefined
      }
      const state = getState?.() ?? {}
      const bot = state.bots?.[owner.bot.id] ?? owner.bot
      const room = owner.room?.id ? (state.rooms?.[owner.room.id] ?? owner.room) : undefined
      const effectiveDirs = resolveEffectiveBotSkillDirs(bot, room)
      const rootKey = foldPath(resolve(locator.rootPath))
      if (!effectiveDirs.some(dir => foldPath(resolve(dir)) === rootKey)) {
        return undefined
      }
      const realRoot = await realpath(locator.rootPath).catch(() => undefined)
      if (!realRoot || !within(locator.locatorPath, realRoot)) {
        return undefined
      }
      const realFile = await realpath(locator.locatorPath).catch(() => undefined)
      if (!realFile || foldPath(realFile) !== foldPath(locator.path)) {
        return undefined
      }
      const allowed = await isPathAllowed(realFile, {
        teamDir: getTeamDir?.(),
        dataRoots: getDataRoots?.(),
        bots: state.bots,
        rooms: state.rooms,
        privateArchives: state.privateArchives,
        isPrivate: bot.private === true,
        excludeBotId: bot.id,
        resolveWorkspacePath,
      })
      if (!allowed.ok) return undefined
      const fileContent = await readFileCapped(realFile).catch(() => undefined)
      if (!fileContent) return undefined
      const parsed = parseSkillFrontmatter(fileContent.text)
      const normalized = normalizeSkillMetadata(parsed, basename(dirname(realFile)))
      if (normalized.error || (candidate?.name && normalized.name !== candidate.name)) return undefined
      return {
        name: normalized.name,
        description: normalized.description,
        ...(normalized.whenToUse ? { whenToUse: normalized.whenToUse } : {}),
        invocation: normalized.invocation,
        ...(normalized.capabilities ? { capabilities: normalized.capabilities } : {}),
        source: 'bot-linked',
        provider: BOT_LINKED_SKILLS_PROVIDER,
        path: realFile,
        resourceBase: { kind: 'directory', path: dirname(realFile) },
        content: parsed.body.trimStart(),
        ...(normalized.metadata ? { metadata: normalized.metadata } : {}),
      }
    },
  })
}
