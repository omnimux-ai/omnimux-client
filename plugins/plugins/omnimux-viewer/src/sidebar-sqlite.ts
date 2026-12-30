/**
 * Read-only SQLite browser powered by Node 24 built-in `node:sqlite` (`DatabaseSync`).
 * Enforces 16-byte magic header validation, read-only open, strict table allowlist
 * against `sqlite_master`, parameterized LIKE search, and bounded cell output.
 * @module omnimux-viewer/sidebar-sqlite
 */

import { open, stat } from 'node:fs/promises'

export const SQLITE_MAGIC = Buffer.from('SQLite format 3\0', 'ascii')
export const SQLITE_MAX_ROWS_LIMIT = 100
export const SQLITE_MAX_CELL_CHARS = 4096

export interface SqliteColumnInfo {
  readonly cid: number
  readonly name: string
  readonly type: string
  readonly notNull: boolean
  readonly primaryKey: boolean
  readonly defaultValue: string | null
}

export interface SqliteTableInfo {
  readonly name: string
  readonly type: 'table' | 'view'
  readonly rowCount: number | null
  readonly sql: string | null
  readonly columns: readonly SqliteColumnInfo[]
}

export interface SqliteSchemaResult {
  readonly isSqlite: true
  readonly bytes: number
  readonly pageSize: number | null
  readonly tables: readonly SqliteTableInfo[]
}

export interface SqliteRowsResult {
  readonly isSqlite: true
  readonly table: string
  readonly columns: readonly string[]
  readonly rows: readonly (readonly unknown[])[]
  readonly offset: number
  readonly limit: number
  readonly totalRows: number | null
  readonly hasMore: boolean
}

export interface SqliteFailureResult {
  readonly isSqlite: false
  readonly code: 'not-sqlite' | 'sqlite-unavailable' | 'invalid-table' | 'query-failed'
  readonly message: string
}

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`
}

function escapeLike(term: string): string {
  return `%${term.replace(/[\\%_]/g, '\\$&')}%`
}

function normalizeCell(value: unknown): unknown {
  if (value === null || value === undefined) return null
  if (value instanceof Uint8Array || Buffer.isBuffer(value)) {
    return { __blob: true, bytes: value.byteLength }
  }
  if (typeof value === 'bigint') return value.toString()
  if (typeof value === 'string') {
    return value.length > SQLITE_MAX_CELL_CHARS
      ? `${value.slice(0, SQLITE_MAX_CELL_CHARS)}…`
      : value
  }
  return value
}

async function hasSqliteMagic(filePath: string): Promise<boolean> {
  const handle = await open(filePath, 'r')
  try {
    const head = Buffer.alloc(16)
    const { bytesRead } = await handle.read(head, 0, 16, 0)
    return bytesRead === 16 && head.equals(SQLITE_MAGIC)
  } finally {
    await handle.close().catch(() => {})
  }
}

interface SqliteDbLike {
  prepare(sql: string): {
    all(...params: unknown[]): Record<string, unknown>[]
    get(...params: unknown[]): Record<string, unknown> | undefined
  }
  close(): void
}

async function openReadOnlyDb(filePath: string): Promise<{ db: SqliteDbLike } | SqliteFailureResult> {
  if (!(await hasSqliteMagic(filePath))) {
    return { isSqlite: false, code: 'not-sqlite', message: 'File is not a SQLite 3 database' }
  }
  let DatabaseSyncCtor: (new (path: string, opts: { readOnly: boolean }) => SqliteDbLike) | undefined
  try {
    const mod = await import('node:sqlite')
    DatabaseSyncCtor = (mod as unknown as { DatabaseSync?: typeof DatabaseSyncCtor }).DatabaseSync
  } catch (err) {
    return {
      isSqlite: false,
      code: 'sqlite-unavailable',
      message: err instanceof Error ? err.message : 'node:sqlite unavailable',
    }
  }
  if (typeof DatabaseSyncCtor !== 'function') {
    return { isSqlite: false, code: 'sqlite-unavailable', message: 'DatabaseSync unavailable' }
  }
  try {
    const db = new DatabaseSyncCtor(filePath, { readOnly: true })
    return { db }
  } catch (err) {
    return {
      isSqlite: false,
      code: 'query-failed',
      message: err instanceof Error ? err.message : 'Failed to open SQLite database',
    }
  }
}

function listMasterObjects(db: SqliteDbLike): { name: string; type: 'table' | 'view'; sql: string | null }[] {
  const rows = db.prepare(
    "SELECT name, type, sql FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY type, name",
  ).all()
  return rows
    .filter(r => typeof r.name === 'string' && (r.type === 'table' || r.type === 'view'))
    .map(r => ({
      name: String(r.name),
      type: r.type as 'table' | 'view',
      sql: typeof r.sql === 'string' ? r.sql : null,
    }))
}

export async function inspectSqliteSchema(filePath: string): Promise<SqliteSchemaResult | SqliteFailureResult> {
  const opened = await openReadOnlyDb(filePath)
  if (!('db' in opened)) return opened
  const { db } = opened
  try {
    const fileInfo = await stat(filePath)
    let pageSize: number | null = null
    try {
      const psRow = db.prepare('PRAGMA page_size').get()
      if (psRow && typeof psRow.page_size === 'number') pageSize = psRow.page_size
    } catch {
      pageSize = null
    }
    const objects = listMasterObjects(db)
    const tables: SqliteTableInfo[] = []
    for (const obj of objects) {
      const quoted = quoteIdent(obj.name)
      const colRows = db.prepare(`PRAGMA table_info(${quoted})`).all()
      const columns: SqliteColumnInfo[] = colRows.map(c => ({
        cid: Number(c.cid ?? 0),
        name: String(c.name ?? ''),
        type: String(c.type ?? ''),
        notNull: Number(c.notnull ?? 0) !== 0,
        primaryKey: Number(c.pk ?? 0) !== 0,
        defaultValue: c.dflt_value === null || c.dflt_value === undefined ? null : String(c.dflt_value),
      }))
      let rowCount: number | null = null
      try {
        const countRow = db.prepare(`SELECT COUNT(*) AS cnt FROM ${quoted}`).get()
        if (countRow && (typeof countRow.cnt === 'number' || typeof countRow.cnt === 'bigint')) {
          rowCount = Number(countRow.cnt)
        }
      } catch {
        rowCount = null
      }
      tables.push({ name: obj.name, type: obj.type, rowCount, sql: obj.sql, columns })
    }
    return { isSqlite: true, bytes: fileInfo.size, pageSize, tables }
  } catch (err) {
    return {
      isSqlite: false,
      code: 'query-failed',
      message: err instanceof Error ? err.message : 'Failed to inspect SQLite schema',
    }
  } finally {
    db.close()
  }
}

export interface SqliteQueryOptions {
  readonly table: string
  readonly offset?: number
  readonly limit?: number
  readonly search?: string
}

export async function querySqliteRows(
  filePath: string,
  options: SqliteQueryOptions,
): Promise<SqliteRowsResult | SqliteFailureResult> {
  const opened = await openReadOnlyDb(filePath)
  if (!('db' in opened)) return opened
  const { db } = opened
  try {
    const allowed = listMasterObjects(db).map(o => o.name)
    if (!allowed.includes(options.table)) {
      return { isSqlite: false, code: 'invalid-table', message: `Table not found: ${options.table}` }
    }
    const quoted = quoteIdent(options.table)
    const offset = Number.isSafeInteger(options.offset) && (options.offset ?? 0) >= 0 ? Number(options.offset) : 0
    const rawLimit = Number.isSafeInteger(options.limit) ? Number(options.limit) : 50
    const limit = Math.min(Math.max(rawLimit, 1), SQLITE_MAX_ROWS_LIMIT)
    const colRows = db.prepare(`PRAGMA table_info(${quoted})`).all()
    const columns = colRows.map(c => String(c.name ?? ''))
    const search = typeof options.search === 'string' ? options.search.trim() : ''

    let whereClause = ''
    let params: unknown[] = []
    if (search.length > 0 && columns.length > 0) {
      const pattern = escapeLike(search)
      whereClause = `WHERE ${columns.map(col => `CAST(${quoteIdent(col)} AS TEXT) LIKE ? ESCAPE '\\'`).join(' OR ')}`
      params = columns.map(() => pattern)
    }

    let totalRows: number | null = null
    try {
      const countRow = db.prepare(`SELECT COUNT(*) AS cnt FROM ${quoted} ${whereClause}`).get(...params)
      if (countRow && (typeof countRow.cnt === 'number' || typeof countRow.cnt === 'bigint')) {
        totalRows = Number(countRow.cnt)
      }
    } catch {
      totalRows = null
    }

    const rowObjs = db.prepare(`SELECT * FROM ${quoted} ${whereClause} LIMIT ? OFFSET ?`).all(...params, limit + 1, offset)
    const hasMore = rowObjs.length > limit
    const slice = hasMore ? rowObjs.slice(0, limit) : rowObjs
    const rows = slice.map(row => columns.map(col => normalizeCell(row[col])))
    return {
      isSqlite: true,
      table: options.table,
      columns,
      rows,
      offset,
      limit,
      totalRows,
      hasMore,
    }
  } catch (err) {
    return {
      isSqlite: false,
      code: 'query-failed',
      message: err instanceof Error ? err.message : 'Failed to query SQLite rows',
    }
  } finally {
    db.close()
  }
}
