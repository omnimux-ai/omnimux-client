import { realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { MAX_EXTRA_DIRS } from '../protocol.js'
import { BotError } from './state.js'

const CASE_INSENSITIVE = process.platform === 'win32' || process.platform === 'darwin'
const foldPath = p => (CASE_INSENSITIVE ? p.toLowerCase() : p)

export const within = (inner, outer) => {
  if (typeof inner !== 'string' || typeof outer !== 'string' || inner === '' || outer === '') return false
  const a = foldPath(inner)
  const b = foldPath(outer)
  return a === b || a.startsWith(b.endsWith(sep) ? b : b + sep)
}

export const unquote = text => String(text ?? '').trim().replace(/^["'“”「『《]+|["'“”」』》]+$/g, '').trim()

export const expandHome = text => (text === '~'
  ? homedir()
  : /^~[\\/]/.test(text) ? join(homedir(), text.slice(2)) : text)

export const dshHomeOf = value => resolve(expandHome(value?.trim() ? value : join(homedir(), '.dsh')))

export const isFolder = path => stat(path).then(info => info.isDirectory(), () => false)

export const real = path => realpath(path).catch(() => resolve(path))

/** Canonicalize path by resolving symlinks on the deepest existing ancestor. */
export async function realBeyond(targetPath) {
  const abs = resolve(expandHome(String(targetPath ?? '')))
  const rest = []
  for (let at = abs; ; at = dirname(at)) {
    const found = await realpath(at).catch(() => undefined)
    if (found !== undefined) return join(found, ...rest)
    if (dirname(at) === at) return abs
    rest.unshift(basename(at))
  }
}

export async function isRootOrHome(targetPath) {
  if (typeof targetPath !== 'string' || targetPath === '') return true
  const canonical = await realBeyond(targetPath)
  if (dirname(canonical) === canonical) return true
  const home = await realBeyond(homedir())
  return within(home, canonical)
}

export async function isGuardedDataDir(targetPath, { dataRoots = [], teamDir } = {}) {
  const canonical = await realBeyond(targetPath)
  if (dirname(canonical) === canonical) return true
  const canonicalTeam = teamDir ? await realBeyond(teamDir) : undefined
  const roots = dataRoots.length > 0 ? dataRoots : [dshHomeOf(process.env.DSH_HOME)]
  for (const root of roots) {
    if (!root) continue
    const data = await realBeyond(root)
    if (within(data, canonical)) return true
    if (
      within(canonical, data)
      && !(canonicalTeam !== undefined && within(canonical, canonicalTeam) && canonicalTeam !== data && within(canonicalTeam, data))
    ) {
      return true
    }
  }
  return false
}

export async function cleanWorkDir(input, { teamDir, dataRoots, requireExists = true } = {}) {
  const text = unquote(input)
  if (text === '') return undefined
  const expanded = expandHome(text)
  if (!isAbsolute(expanded)) {
    throw new BotError('invalid', `Give the full path of the folder, not ${text}`)
  }
  let canonical
  if (requireExists) {
    try {
      canonical = await realpath(expanded)
    } catch {
      throw new BotError('not-found', `There is no folder at ${text}`)
    }
    if (!(await isFolder(canonical))) {
      throw new BotError('invalid', `${text} is a file, not a folder`)
    }
  } else {
    canonical = await realBeyond(expanded)
  }
  if (await isGuardedDataDir(canonical, { dataRoots, teamDir })) {
    throw new BotError('forbidden', `${canonical} holds DeepSeek Harness data, so Bots cannot work there`)
  }
  const canonicalTeam = teamDir ? await realBeyond(teamDir) : undefined
  return canonicalTeam && foldPath(canonical) === foldPath(canonicalTeam) ? undefined : canonical
}

export async function cleanExtraDirs(input, { teamDir, dataRoots, requireExists = true } = {}) {
  const items = Array.isArray(input) ? input : typeof input === 'string' ? input.split(/\r?\n/) : []
  const paths = []
  for (const item of items) {
    const text = unquote(String(item ?? ''))
    if (text === '') continue
    const cleaned = await cleanWorkDir(text, { teamDir, dataRoots, requireExists })
    const effective = cleaned ?? (teamDir ? await realBeyond(teamDir) : undefined)
    if (effective !== undefined && !paths.some(existing => foldPath(existing) === foldPath(effective))) {
      paths.push(effective)
    }
  }
  if (paths.length > MAX_EXTRA_DIRS) {
    throw new BotError('limit', `A Bot or a group can have at most ${MAX_EXTRA_DIRS} extra folders`)
  }
  return paths
}

/**
 * Bidirectional directory overlap check against active `private` Bots AND `privateArchives`.
 * - Non-private candidate (`isPrivate = false`) MUST NOT overlap any `private` Bot dir or any `privateArchives` entry.
 * - Private candidate (`isPrivate = true`) MUST NOT overlap ANY other Bot's dir (`workDir`/`extraDirs`), any room dir, or any `privateArchives` entry.
 */
export async function checkDirectoryOverlap({
  dir,
  isPrivate = false,
  teamDir,
  bots = {},
  rooms = {},
  privateArchives = [],
  excludeBotId,
  resolveWorkspacePath,
} = {}) {
  if (typeof dir !== 'string' || dir.trim() === '') return
  const candidate = await realBeyond(dir)
  const overlaps = (a, b) => within(a, b) || within(b, a)

  if (isPrivate && typeof teamDir === 'string' && teamDir.trim() !== '') {
    const canonicalTeam = await realBeyond(teamDir)
    if (overlaps(candidate, canonicalTeam)) {
      throw new BotError('conflict', `Private folder ${candidate} cannot overlap team folder (${canonicalTeam})`)
    }
  }

  for (const bot of Object.values(bots ?? {})) {
    if (!bot || bot.id === excludeBotId) continue
    const botIsPrivate = bot.private === true
    if (!isPrivate && !botIsPrivate) continue
    const wsDir = !bot.workDir && bot.workspaceId && typeof resolveWorkspacePath === 'function'
      ? resolveWorkspacePath(bot.workspaceId)
      : undefined
    const botDirs = [bot.workDir, wsDir, ...(bot.extraDirs ?? [])].filter(Boolean)
    for (const rawDir of botDirs) {
      const existing = await realBeyond(rawDir)
      if (overlaps(candidate, existing)) {
        if (botIsPrivate) {
          throw new BotError('conflict', `${candidate} overlaps the private folder of ${bot.name}`)
        }
        throw new BotError('conflict', `Private folder ${candidate} cannot overlap ${bot.name}'s folder (${existing})`)
      }
    }
  }

  if (isPrivate) {
    for (const room of Object.values(rooms ?? {})) {
      if (!room) continue
      const memberDirs = room.memberDirs && typeof room.memberDirs === 'object'
        ? Object.values(room.memberDirs).filter(d => typeof d === 'string' && d.trim() !== '')
        : []
      const roomDirs = [room.workDir, ...(room.extraDirs ?? []), ...memberDirs].filter(Boolean)
      for (const rawDir of roomDirs) {
        const existing = await realBeyond(rawDir)
        if (overlaps(candidate, existing)) {
          throw new BotError('conflict', `Private folder ${candidate} cannot overlap group "${room.name}" folder (${existing})`)
        }
      }
    }
  }

  for (const archive of privateArchives ?? []) {
    if (!archive) continue
    const archiveDirs = [archive.workDir, archive.archivePath, ...(archive.extraDirs ?? [])].filter(Boolean)
    for (const rawDir of archiveDirs) {
      const existing = await realBeyond(rawDir)
      if (overlaps(candidate, existing)) {
        throw new BotError('conflict', `${candidate} is protected by archived private Bot ${archive.name}`)
      }
    }
  }
}
