/**
 * Deterministic table sorter where nullish values always sink to the bottom
 * in both ascending and descending directions.
 */

function isNullish(v) {
  return v === null || v === undefined || (typeof v === 'number' && Number.isNaN(v))
}

export function sortRows(rows = [], { key, dir = 'desc' } = {}) {
  if (!Array.isArray(rows) || !key) return Array.isArray(rows) ? [...rows] : []
  const factor = dir === 'asc' ? 1 : -1
  return rows
    .map((item, idx) => ({ item, idx }))
    .sort((a, b) => {
      const av = a.item?.[key]
      const bv = b.item?.[key]
      const aNull = isNullish(av)
      const bNull = isNullish(bv)
      if (aNull && bNull) return a.idx - b.idx
      if (aNull) return 1
      if (bNull) return -1
      if (typeof av === 'number' && typeof bv === 'number') {
        if (av === bv) return a.idx - b.idx
        return (av - bv) * factor
      }
      const as = String(av).toLowerCase()
      const bs = String(bv).toLowerCase()
      const cmp = as.localeCompare(bs)
      if (cmp !== 0) return cmp * factor
      return a.idx - b.idx
    })
    .map((entry) => entry.item)
}

export function nextSortState(current, colKey) {
  if (current?.key === colKey) {
    return { key: colKey, dir: current.dir === 'desc' ? 'asc' : 'desc' }
  }
  return { key: colKey, dir: 'desc' }
}
