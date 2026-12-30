/**
 * Pure RFC-4180 CSV/TSV parser and serializer supporting quoted fields,
 * escaped double quotes, embedded newlines, and original line-ending preservation.
 * @module omnimux-viewer/sidebar/csv
 */

export interface ParsedDelimitedTable {
  readonly rows: string[][]
  readonly delimiter: ',' | '\t'
  readonly lineEnding: '\n' | '\r\n'
  readonly trailingNewline: boolean
}

export function parseDelimited(text: string, delimiter: ',' | '\t'): ParsedDelimitedTable {
  const lineEnding: '\n' | '\r\n' = text.includes('\r\n') ? '\r\n' : '\n'
  const trailingNewline = text.endsWith('\n') || text.endsWith('\r\n')
  if (text.length === 0) {
    return { rows: [['']], delimiter, lineEnding, trailingNewline: false }
  }

  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false
  let i = 0

  while (i < text.length) {
    const ch = text[i]!
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i += 2
          continue
        }
        inQuotes = false
        i++
        continue
      }
      field += ch
      i++
      continue
    }
    if (ch === '"' && field.length === 0) {
      inQuotes = true
      i++
      continue
    }
    if (ch === delimiter) {
      row.push(field)
      field = ''
      i++
      continue
    }
    if (ch === '\r' && text[i + 1] === '\n') {
      row.push(field)
      rows.push(row)
      row = []
      field = ''
      i += 2
      continue
    }
    if (ch === '\n') {
      row.push(field)
      rows.push(row)
      row = []
      field = ''
      i++
      continue
    }
    field += ch
    i++
  }

  if (inQuotes) {
    throw new Error('Malformed quoted field in delimited text')
  }
  if (field.length > 0 || row.length > 0 || !trailingNewline) {
    row.push(field)
    rows.push(row)
  }

  const maxCols = rows.reduce((max, r) => Math.max(max, r.length), 1)
  for (const r of rows) {
    while (r.length < maxCols) r.push('')
  }
  return { rows, delimiter, lineEnding, trailingNewline }
}

function escapeField(value: string, delimiter: ',' | '\t'): string {
  const mustQuote = value.includes(delimiter) || value.includes('"') || value.includes('\n') || value.includes('\r')
  if (!mustQuote) return value
  return `"${value.replace(/"/g, '""')}"`
}

export function serializeDelimited(table: ParsedDelimitedTable): string {
  const lines = table.rows.map(row => row.map(cell => escapeField(cell, table.delimiter)).join(table.delimiter))
  const joined = lines.join(table.lineEnding)
  return table.trailingNewline && joined.length > 0 ? `${joined}${table.lineEnding}` : joined
}
