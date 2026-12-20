import { randomUUID } from 'node:crypto'
import { AUTOMATION_LIMITS } from '../constants.js'
import { SocialError } from '../errors.js'
import { readJsonFile, writeJsonFileAtomic } from '../storage/json-file.js'
import { createSerializedQueue, normalizeKeywordList } from './store-utils.js'

const VALID_DICT_CATEGORIES = Object.freeze(['warmup_keyword', 'comment_copy', 'general'])

function normalizeCategory(raw) {
  if (raw === undefined || raw === null || raw === '') return 'warmup_keyword'
  const value = String(raw).trim()
  if (!VALID_DICT_CATEGORIES.includes(value)) {
    throw new SocialError(
      'invalid-input',
      `Invalid dictionary category "${value}". Allowed: ${VALID_DICT_CATEGORIES.join(', ')}`,
    )
  }
  return value
}

function normalizeDictName(raw) {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new SocialError('invalid-input', '词库名称不能为空')
  }
  const trimmed = raw.trim()
  if (trimmed.length > 80) {
    throw new SocialError('invalid-input', '词库名称长度不能超过 80 个字符')
  }
  return trimmed
}

/**
 * Manage reusable keyword and comment dictionaries for automation scripts.
 */
export function createKeywordDictStore({
  paths,
  now = () => Date.now(),
  isDictReferenced = null,
} = {}) {
  if (!paths?.automationDictsFile) {
    throw new SocialError('invalid-input', 'paths.automationDictsFile is required')
  }

  const serialize = createSerializedQueue()

  async function readAll() {
    const data = await readJsonFile(paths.automationDictsFile, { dicts: [] })
    const list = Array.isArray(data?.dicts) ? data.dicts : []
    return list.filter((item) => item && typeof item === 'object' && typeof item.id === 'string')
  }

  async function writeAll(dicts) {
    await writeJsonFileAtomic(paths.automationDictsFile, { dicts }, 0o600)
  }

  async function list({ category } = {}) {
    const dicts = await readAll()
    const filtered = category
      ? dicts.filter((item) => item.category === normalizeCategory(category))
      : dicts
    return structuredClone(filtered)
  }

  async function getById(id) {
    if (typeof id !== 'string' || !id.trim()) {
      throw new SocialError('invalid-input', 'dictId is required')
    }
    const dicts = await readAll()
    const found = dicts.find((item) => item.id === id.trim())
    if (!found) {
      throw new SocialError('not-found', `词库不存在：${id}`, { dictId: id })
    }
    return structuredClone(found)
  }

  async function create(input = {}) {
    const name = normalizeDictName(input.name)
    const category = normalizeCategory(input.category)
    const keywords = normalizeKeywordList(input.keywords ?? [], {
      maxItems: AUTOMATION_LIMITS.MAX_DICT_ITEMS,
      fieldName: 'keywords',
    })
    const description = typeof input.description === 'string' ? input.description.trim().slice(0, 300) : ''

    return serialize(async () => {
      const dicts = await readAll()
      const duplicate = dicts.find((d) => d.name.toLowerCase() === name.toLowerCase())
      if (duplicate) {
        throw new SocialError('conflict', `词库名称已存在：${name}`, { existingId: duplicate.id })
      }
      const ts = new Date(now()).toISOString()
      const record = {
        id: `dict_${randomUUID()}`,
        name,
        category,
        keywords,
        description,
        createdAt: ts,
        updatedAt: ts,
      }
      dicts.unshift(record)
      await writeAll(dicts)
      return structuredClone(record)
    })
  }

  async function update(id, patch = {}) {
    if (typeof id !== 'string' || !id.trim()) {
      throw new SocialError('invalid-input', 'dictId is required')
    }
    return serialize(async () => {
      const dicts = await readAll()
      const idx = dicts.findIndex((item) => item.id === id.trim())
      if (idx === -1) {
        throw new SocialError('not-found', `词库不存在：${id}`, { dictId: id })
      }
      const current = dicts[idx]
      const nextName = patch.name !== undefined ? normalizeDictName(patch.name) : current.name
      if (nextName.toLowerCase() !== current.name.toLowerCase()) {
        const duplicate = dicts.find((d) => d.id !== current.id && d.name.toLowerCase() === nextName.toLowerCase())
        if (duplicate) {
          throw new SocialError('conflict', `词库名称已存在：${nextName}`, { existingId: duplicate.id })
        }
      }
      const nextCategory = patch.category !== undefined ? normalizeCategory(patch.category) : current.category
      const nextKeywords =
        patch.keywords !== undefined
          ? normalizeKeywordList(patch.keywords, {
              maxItems: AUTOMATION_LIMITS.MAX_DICT_ITEMS,
              fieldName: 'keywords',
            })
          : current.keywords
      const nextDescription =
        patch.description !== undefined
          ? String(patch.description ?? '').trim().slice(0, 300)
          : current.description

      const updated = {
        ...current,
        name: nextName,
        category: nextCategory,
        keywords: nextKeywords,
        description: nextDescription,
        updatedAt: new Date(now()).toISOString(),
      }
      dicts[idx] = updated
      await writeAll(dicts)
      return structuredClone(updated)
    })
  }

  async function remove(id, { checkReferenced } = {}) {
    if (typeof id !== 'string' || !id.trim()) {
      throw new SocialError('invalid-input', 'dictId is required')
    }
    const targetId = id.trim()
    return serialize(async () => {
      const dicts = await readAll()
      const idx = dicts.findIndex((item) => item.id === targetId)
      if (idx === -1) {
        throw new SocialError('not-found', `词库不存在：${targetId}`, { dictId: targetId })
      }
      const refChecker = typeof checkReferenced === 'function' ? checkReferenced : isDictReferenced
      if (typeof refChecker === 'function') {
        const refs = await refChecker(targetId)
        if (Array.isArray(refs) && refs.length > 0) {
          throw new SocialError('conflict', '词库正被定时计划引用，请先调整或删除关联计划后再删除词库', {
            dictId: targetId,
            planIds: refs.map((r) => (typeof r === 'string' ? r : r.id)).filter(Boolean),
          })
        }
      }
      const [removed] = dicts.splice(idx, 1)
      await writeAll(dicts)
      return { removed: true, dict: structuredClone(removed) }
    })
  }

  return {
    list,
    getById,
    create,
    update,
    remove,
  }
}
