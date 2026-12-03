const SEARCH_MAX = 20
const TERMS_MAX = 8
const QUERY_MAX = 200

function lineOf(record) {
  if (record === undefined || record.event !== undefined || record.kind !== undefined) return undefined
  if (record.passed === true) return undefined
  if (typeof record.text !== 'string' || record.text.trim() === '') return undefined
  const time = record.ts ?? record.time
  const botId = record.from ?? record.botId
  const name = record.fromName ?? record.who
  const line = { seq: record.seq, ...(time !== undefined ? { time } : {}), text: record.text }
  if (botId !== undefined) line.botId = botId
  if (name !== undefined) line.name = name
  return line
}

function neighborOf(records, start, step) {
  for (let i = start; i >= 0 && i < records.length; i += step) {
    const line = lineOf(records[i])
    if (line !== undefined) return line
  }
  return undefined
}

export function searchGroupBook(records, query, options = {}) {
  const terms = [...new Set(
    String(query ?? '').toLowerCase().slice(0, QUERY_MAX).split(/\s+/).filter(Boolean),
  )].slice(0, TERMS_MAX)
  if (terms.length === 0) return { results: [], hasMore: false }

  const list = Array.isArray(records) ? records : []
  const offset = Number.isInteger(options.offset) && options.offset > 0 ? options.offset : 0
  const before = Number.isInteger(options.before) ? options.before : undefined
  const limit = Number.isInteger(options.limit) && options.limit > 0 ? Math.min(options.limit, 200) : SEARCH_MAX
  const results = []
  let skipped = 0
  let hasMore = false

  for (let at = list.length - 1; at >= 0; at -= 1) {
    const record = list[at]
    if (before !== undefined && !(Number.isInteger(record?.seq) && record.seq < before)) continue
    const hit = lineOf(record)
    if (hit === undefined) continue
    const lower = record.text.toLowerCase()
    if (!terms.every(term => lower.includes(term))) continue
    if (skipped < offset) {
      skipped += 1
      continue
    }
    if (results.length === limit) {
      hasMore = true
      break
    }
    results.push({
      ...hit,
      before: neighborOf(list, at - 1, -1),
      after: neighborOf(list, at + 1, 1),
    })
  }
  return { results, hasMore }
}
