import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/** Standard precedence rank shared by bundled OmniMux plugin skills (user overrides stay higher). */
export const BUNDLED_SKILL_RANK = 600

/**
 * Resolve a packaged Electron `.asar` directory to its `.asar.unpacked` physical
 * sibling when present so bundled skills and scripts remain readable on disk.
 * @param {string} dir
 * @returns {string}
 */
export function resolvePhysicalDir(dir) {
  const unpacked = dir.replace(/(^|[\\/])([^\\/]*\.asar)(?=[\\/]|$)/iu, '$1$2.unpacked')
  return unpacked !== dir && existsSync(unpacked) ? unpacked : dir
}

/**
 * Parse a boolean scalar from YAML frontmatter (`undefined` when absent/unrecognized).
 * @param {unknown} raw
 * @returns {boolean | undefined}
 */
export function parseFrontmatterBoolean(raw) {
  if (typeof raw === 'boolean') return raw
  if (raw === undefined || raw === null) return undefined
  const value = String(raw).trim().toLowerCase()
  if (value === 'true' || value === 'yes' || value === 'on' || value === '1') return true
  if (value === 'false' || value === 'no' || value === 'off' || value === '0') return false
  return undefined
}

/**
 * Parse simple key/value YAML frontmatter headers from a bundled `SKILL.md` file.
 * @param {string} raw
 * @returns {{ metadata: Record<string, string>, body: string }}
 */
export function parseSkillFrontmatter(raw) {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/)
  if (!match) return { metadata: {}, body: raw.trim() }
  /** @type {Record<string, string>} */
  const metadata = {}
  for (const line of (match[1] ?? '').split(/\r?\n/)) {
    const idx = line.indexOf(':')
    if (idx <= 0) continue
    const key = line.slice(0, idx).trim()
    const value = line.slice(idx + 1).trim().replace(/^["']|["']$/g, '')
    if (key) metadata[key] = value
  }
  return { metadata, body: (match[2] ?? '').trim() }
}

/**
 * Resolve invocation flags (`modelInvocable`, `userInvocable`) from `SKILL.md` metadata.
 * @param {Record<string, unknown> | undefined | null} metadata
 * @returns {{ modelInvocable: boolean, userInvocable: boolean }}
 */
export function parseInvocationPolicy(metadata) {
  const disableModelInvocation = parseFrontmatterBoolean(metadata?.['disable-model-invocation'])
  const userInvocable = parseFrontmatterBoolean(metadata?.['user-invocable'])
  return {
    modelInvocable: disableModelInvocation !== true,
    userInvocable: userInvocable !== false,
  }
}

/**
 * Load bundled `<skillsRoot>/<name>/SKILL.md` entries in order, skipping missing or empty files.
 * @param {{ skillsRoot: string, names: ReadonlyArray<string> }} opts
 */
export function loadBundledSkills({ skillsRoot, names }) {
  const loaded = []
  for (const skillName of names) {
    const dir = resolvePhysicalDir(join(skillsRoot, skillName))
    const file = join(dir, 'SKILL.md')
    if (!existsSync(file)) continue
    const raw = readFileSync(file, 'utf8')
    const { metadata, body } = parseSkillFrontmatter(raw)
    if (!body) continue
    loaded.push({
      name: metadata.name || skillName,
      description: metadata.description || skillName,
      ...(metadata.whenToUse ? { whenToUse: metadata.whenToUse } : {}),
      invocation: parseInvocationPolicy(metadata),
      content: body,
      path: file,
      source: 'bundled',
      resourceBase: { kind: 'directory', path: dir },
    })
  }
  return loaded
}

/**
 * Register bundled plugin skills into DSH `ctx.skills`, preferring `registerProvider`
 * at `rank` (default 600) with fallback to `register` for minimal test registries.
 * @param {any} ctx
 * @param {{ provider: string, rank?: number, skills: ReadonlyArray<any>, bindEffectDisposer?: boolean }} opts
 */
export function registerBundledSkills(
  ctx,
  { provider, rank = BUNDLED_SKILL_RANK, skills, bindEffectDisposer = false },
) {
  if (!Array.isArray(skills) || !skills.length || !ctx) return

  const mountInto = (registry) => {
    if (!registry) return undefined
    if (typeof registry.registerProvider === 'function') {
      const byName = new Map(skills.map((entry) => [entry.name, entry]))
      const candidates = skills.map((entry) => ({
        name: entry.name,
        description: entry.description,
        ...(entry.whenToUse ? { whenToUse: entry.whenToUse } : {}),
        path: entry.path,
        invocation: entry.invocation,
        source: 'bundled',
        provider,
        rank,
        resourceBase: entry.resourceBase,
        locator: entry.name,
      }))
      return registry.registerProvider(() => ({
        name: provider,
        list: async () => candidates,
        get: async (candidate) => {
          const entry = candidate?.name ? byName.get(candidate.name) : undefined
          if (!entry) return undefined
          return {
            name: entry.name,
            description: entry.description,
            ...(entry.whenToUse ? { whenToUse: entry.whenToUse } : {}),
            path: entry.path,
            invocation: entry.invocation,
            source: 'bundled',
            provider,
            resourceBase: entry.resourceBase,
            content: entry.content,
          }
        },
      }))
    }
    if (typeof registry.register === 'function') {
      for (const entry of skills) registry.register(entry)
    }
    return undefined
  }

  if (typeof ctx.inject === 'function') {
    ctx.inject(['skills'], (subCtx) => {
      const registry = subCtx?.skills ?? subCtx?.get?.('skills')
      const dispose = mountInto(registry)
      if (bindEffectDisposer && typeof dispose === 'function' && typeof subCtx?.effect === 'function') {
        subCtx.effect(() => dispose, `${provider}: skills provider`)
      }
    })
    return
  }

  const direct = typeof ctx.get === 'function' ? ctx.get('skills') : ctx.skills
  mountInto(direct)
}
