import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const INFLUENCER_SKILL_NAMES = Object.freeze([
  'influencer-motion-reverse',
  'influencer-motion-rewrite',
  'influencer-object-swap',
  'influencer-recreate-analysis',
  'influencer-recreate-image',
  'influencer-recreate-compose',
])

export const BUNDLED_SKILL_RANK = 600
export const PROVIDER_NAME = 'omnimux-influencer'

const here = dirname(fileURLToPath(import.meta.url))
const skillsRoot = join(here, '..', 'skills')

function resolvePhysicalDir(dir) {
  const unpacked = dir.replace(/(^|[\\/])([^\\/]*\.asar)(?=[\\/]|$)/iu, '$1$2.unpacked')
  return unpacked !== dir && existsSync(unpacked) ? unpacked : dir
}

function parseFrontmatterBoolean(raw) {
  if (typeof raw === 'boolean') return raw
  if (raw === undefined || raw === null) return undefined
  const value = String(raw).trim().toLowerCase()
  if (['true', 'yes', 'on', '1'].includes(value)) return true
  if (['false', 'no', 'off', '0'].includes(value)) return false
  return undefined
}

function parseFrontmatter(raw) {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/)
  if (!match) return { metadata: {}, body: raw.trim() }
  const metadata = {}
  for (const line of match[1].split(/\r?\n/)) {
    const idx = line.indexOf(':')
    if (idx <= 0) continue
    const key = line.slice(0, idx).trim()
    const value = line.slice(idx + 1).trim().replace(/^["']|["']$/g, '')
    if (key) metadata[key] = value
  }
  return { metadata, body: match[2].trim() }
}

function parseInvocationPolicy(metadata) {
  const disableModelInvocation = parseFrontmatterBoolean(metadata['disable-model-invocation'])
  const userInvocable = parseFrontmatterBoolean(metadata['user-invocable'])
  return {
    modelInvocable: disableModelInvocation !== true,
    userInvocable: userInvocable !== false,
  }
}

export function loadBundledInfluencerSkills(rootDir = skillsRoot) {
  const loaded = []
  for (const skillName of INFLUENCER_SKILL_NAMES) {
    const dir = resolvePhysicalDir(join(rootDir, skillName))
    const file = join(dir, 'SKILL.md')
    if (!existsSync(file)) continue
    const raw = readFileSync(file, 'utf8')
    const { metadata, body } = parseFrontmatter(raw)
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

export function registerInfluencerSkills(ctx) {
  const skills = loadBundledInfluencerSkills()
  if (!skills.length || !ctx) return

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
        provider: PROVIDER_NAME,
        rank: BUNDLED_SKILL_RANK,
        resourceBase: entry.resourceBase,
        locator: entry.name,
      }))
      return registry.registerProvider(() => ({
        name: PROVIDER_NAME,
        list: async () => candidates,
        get: async (candidate) => {
          const entry = byName.get(candidate?.name)
          if (!entry) return undefined
          return {
            name: entry.name,
            description: entry.description,
            ...(entry.whenToUse ? { whenToUse: entry.whenToUse } : {}),
            path: entry.path,
            invocation: entry.invocation,
            source: 'bundled',
            provider: PROVIDER_NAME,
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
      if (typeof dispose === 'function' && typeof subCtx.effect === 'function') {
        subCtx.effect(() => dispose, 'omnimux-influencer: skills provider')
      }
    })
    return
  }

  const direct = typeof ctx.get === 'function' ? ctx.get('skills') : ctx.skills
  mountInto(direct)
}
