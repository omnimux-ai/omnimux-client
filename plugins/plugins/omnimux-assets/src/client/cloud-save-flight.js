export const CLOUD_SOURCE_PREFIX = 'cloud:'

export function cloudSaveKey(asset, variant = asset?.defaultVariant ?? '') {
  const id = String(asset?.id ?? '').trim()
  if (id === '' || !asset?.revision) return id
  return `${id}:${asset.revision}:${variant}`
}

export function isCloudAssetSaved(ids, asset, variant = asset?.defaultVariant ?? '') {
  if (ids.has(cloudSaveKey(asset, variant))) return true
  for (const alias of asset?.aliases ?? []) {
    if (ids.has(cloudSaveKey({ ...asset, id: alias }, variant))) return true
  }
  if (variant !== (asset?.defaultVariant ?? '')) return false
  return [asset?.id, ...(asset?.aliases ?? [])].some((id) => ids.has(id))
}


/**
 * 从本地资产列表中提取来源于公共素材库的云端 ID 集合。
 * 用于页面初始化回显与删除本地资产后自动恢复可收藏状态。
 * @param {any[]} localAssets
 * @returns {Set<string>}
 */
export function extractSavedCloudIds(localAssets) {
  const ids = new Set()
  if (!Array.isArray(localAssets)) return ids
  for (const asset of localAssets) {
    const source = typeof asset?.source === 'string' ? asset.source : ''
    if (!source.startsWith(CLOUD_SOURCE_PREFIX)) continue
    const cloudId = source.slice(CLOUD_SOURCE_PREFIX.length).trim()
    if (cloudId !== '') ids.add(cloudId)
  }
  return ids
}

/**
 * 保存飞行的纯策略：按 asset id 单飞 + 已保存去重。
 *
 * 与 React 无关，因此可在 node --test 下行为化验证（见 cloud-save-flight.test.js）。
 * `admit` 原子地判并占位，`settle` 原子地释放并按结果落库——
 * 单线程事件循环下无需额外锁，且不变量 savedIds ∩ savingIds = ∅ 由构造保证。
 *
 * 按 id 判定而非全局布尔：A 卡片在途不影响 B 卡片开始自己的保存。
 *
 * @returns {{
 *   savedIds: Set<string>,
 *   savingIds: Set<string>,
 *   admit: (id: string) => 'accept' | 'invalid' | 'in-flight' | 'saved',
 *   settle: (id: string, ok: boolean) => void,
 *   syncSaved: (persistedIds: Iterable<string>) => boolean,
 *   reset: () => void,
 * }}
 */
export function createCloudSaveFlight() {
  const savedIds = new Set()
  const savingIds = new Set()

  return {
    savedIds,
    savingIds,
    /** @param {string} id */
    admit(id) {
      if (id === '') return 'invalid'
      if (savingIds.has(id)) return 'in-flight'
      if (savedIds.has(id)) return 'saved'
      savingIds.add(id)
      return 'accept'
    },
    /** @param {string} id @param {boolean} ok */
    settle(id, ok) {
      savingIds.delete(id)
      if (ok === true) savedIds.add(id)
    },
    /**
     * 与本地资产库真实持久集合对齐，同时保留 savingIds 互斥不变量。
     * @param {Iterable<string>} persistedIds
     * @returns {boolean} savedIds 是否发生变更
     */
    syncSaved(persistedIds) {
      const next = new Set()
      for (const raw of persistedIds ?? []) {
        const id = String(raw ?? '').trim()
        if (id !== '' && !savingIds.has(id)) next.add(id)
      }
      if (next.size === savedIds.size && [...next].every((id) => savedIds.has(id))) {
        return false
      }
      savedIds.clear()
      for (const id of next) savedIds.add(id)
      return true
    },
    reset() {
      savedIds.clear()
      savingIds.clear()
    },
  }
}
