/**
 * Read-only right-sidebar inspectors: Archive TOC viewer, SQLite Data/Schema
 * browser (Node 24 `node:sqlite`), and FontFace waterfall specimen viewer.
 * @module omnimux-viewer/sidebar/SidebarInspectors
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { formatFileSize, parseSidebarFileAddress } from './address.ts'
import type { SidebarDocumentContent } from './SidebarMediaView.tsx'

export interface SidebarInspectorProps {
  readonly resourceAddress: string
  readonly content: SidebarDocumentContent
  readonly t: (key: string) => string
}

interface ArchiveEntryDto {
  readonly path: string
  readonly isDir: boolean
  readonly size: number
  readonly compressedSize?: number
  readonly mtime?: string
  readonly encrypted?: boolean
  readonly unsafePath: boolean
}

interface ArchiveApiResponse {
  readonly ok: boolean
  readonly supported?: boolean
  readonly format?: string
  readonly bytes?: number
  readonly version?: string
  readonly entries?: readonly ArchiveEntryDto[]
  readonly totalUncompressedBytes?: number
  readonly truncated?: boolean
  readonly unsafeCount?: number
  readonly code?: string
  readonly message?: string
}

export function SidebarArchiveBody({ resourceAddress, content, t }: SidebarInspectorProps): ReactNode {
  const [loading, setLoading] = useState(true)
  const [data, setData] = useState<ArchiveApiResponse | null>(null)
  const [query, setQuery] = useState('')
  const revision = content.kind === 'renderer' ? (content.revision ?? 0) : 0
  const cbRef = useRef({ loaded: content.loaded, failed: content.failed })
  cbRef.current = { loaded: content.loaded, failed: content.failed }

  useEffect(() => {
    const parsed = parseSidebarFileAddress(resourceAddress)
    if (!parsed) {
      setLoading(false)
      setData({ ok: false, code: 'invalid-address' })
      cbRef.current.failed?.()
      return
    }
    const controller = new AbortController()
    setLoading(true)
    void fetch('/omnimux-viewer/sidebar/archive', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        sessionId: parsed.sessionId,
        path: parsed.path,
        ...(parsed.hostId ? { hostId: parsed.hostId } : {}),
      }),
      signal: controller.signal,
    })
      .then(async (resp) => (await resp.json()) as ArchiveApiResponse)
      .then((res) => {
        if (controller.signal.aborted) return
        setLoading(false)
        setData(res)
        if (res.ok && res.version) cbRef.current.loaded?.(res.version)
        else cbRef.current.failed?.()
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return
        setLoading(false)
        setData({ ok: false, code: 'network-error', message: err instanceof Error ? err.message : String(err) })
        cbRef.current.failed?.()
      })
    return () => { controller.abort() }
  }, [resourceAddress, revision])

  const filtered = useMemo(() => {
    const all = data?.entries ?? []
    const q = query.trim().toLowerCase()
    if (!q) return all
    return all.filter(entry => entry.path.toLowerCase().includes(q))
  }, [data?.entries, query])

  if (loading) {
    return <div className="omxsv-root"><div className="omxsv-meta">{t('sidebar.loading')}</div></div>
  }
  if (!data || !data.ok || !data.supported) {
    const msg = data?.code === 'inspector-unavailable'
      ? t('sidebar.archiveUnavailable')
      : (data?.message || t('sidebar.loadFailed'))
    return (
      <div className="omxsv-root" data-omxsv-state="error" data-omxsv-code={data?.code ?? 'error'}>
        <div className="omxsv-bannerErr">{msg}</div>
      </div>
    )
  }

  return (
    <div className="omxsv-root" data-omxsv-kind="archive">
      <div className="omxsv-meta">
        <span>{data.format ?? 'ARCHIVE'}</span>
        <span>{t('sidebar.archiveReadOnly')}</span>
        <span>{(data.entries?.length ?? 0)} {t('sidebar.archiveItems')}</span>
        {typeof data.totalUncompressedBytes === 'number' && <span>{formatFileSize(data.totalUncompressedBytes)}</span>}
        {data.truncated && <span className="omxsv-badgeWarn">{t('sidebar.truncated')}</span>}
        {(data.unsafeCount ?? 0) > 0 && (
          <span className="omxsv-badgeDanger">{t('sidebar.archiveUnsafeWarning')} ({data.unsafeCount})</span>
        )}
      </div>
      <input
        type="search"
        className="omxsv-search"
        value={query}
        onChange={e => setQuery(e.target.value)}
        placeholder={t('sidebar.archiveFilterPlaceholder')}
      />
      <div className="omxsv-tableWrap">
        <table className="omxsv-table">
          <thead>
            <tr>
              <th>{t('sidebar.colPath')}</th>
              <th>{t('sidebar.colSize')}</th>
              <th>{t('sidebar.colStatus')}</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((entry, idx) => (
              <tr key={`${entry.path}-${idx}`} data-omxsv-unsafe={entry.unsafePath ? 'true' : undefined}>
                <td className="omxsv-mono">{entry.path}</td>
                <td>{entry.isDir ? '-' : formatFileSize(entry.size)}</td>
                <td>
                  {entry.unsafePath
                    ? <span className="omxsv-badgeDanger">{t('sidebar.archivePathTraversal')}</span>
                    : entry.encrypted
                      ? <span className="omxsv-badgeWarn">{t('sidebar.archiveEncrypted')}</span>
                      : <span className="omxsv-badgeOk">{t('sidebar.archiveSafe')}</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

interface SqliteColumnDto {
  readonly cid: number
  readonly name: string
  readonly type: string
  readonly notNull: boolean
  readonly primaryKey: boolean
  readonly defaultValue: string | null
}

interface SqliteTableDto {
  readonly name: string
  readonly type: 'table' | 'view'
  readonly rowCount: number | null
  readonly sql: string | null
  readonly columns: readonly SqliteColumnDto[]
}

interface SqliteSchemaResponse {
  readonly ok: boolean
  readonly isSqlite?: boolean
  readonly bytes?: number
  readonly pageSize?: number | null
  readonly tables?: readonly SqliteTableDto[]
  readonly code?: string
  readonly message?: string
}

interface SqliteRowsResponse {
  readonly ok: boolean
  readonly isSqlite?: boolean
  readonly table?: string
  readonly columns?: readonly string[]
  readonly rows?: readonly (readonly unknown[])[]
  readonly offset?: number
  readonly limit?: number
  readonly totalRows?: number | null
  readonly hasMore?: boolean
  readonly message?: string
}

const PAGE_SIZE = 50

export function SidebarSqliteBody({ resourceAddress, content, t }: SidebarInspectorProps): ReactNode {
  const [schemaLoading, setSchemaLoading] = useState(true)
  const [schema, setSchema] = useState<SqliteSchemaResponse | null>(null)
  const [activeTable, setActiveTable] = useState<string>('')
  const [mode, setMode] = useState<'data' | 'schema'>('data')
  const [search, setSearch] = useState('')
  const [submittedSearch, setSubmittedSearch] = useState('')
  const [offset, setOffset] = useState(0)
  const [rowsLoading, setRowsLoading] = useState(false)
  const [rowsData, setRowsData] = useState<SqliteRowsResponse | null>(null)
  const revision = content.kind === 'renderer' ? (content.revision ?? 0) : 0
  const cbRef = useRef({ loaded: content.loaded, failed: content.failed })
  cbRef.current = { loaded: content.loaded, failed: content.failed }

  useEffect(() => {
    const parsed = parseSidebarFileAddress(resourceAddress)
    if (!parsed) {
      setSchemaLoading(false)
      setSchema({ ok: false, code: 'invalid-address' })
      cbRef.current.failed?.()
      return
    }
    const controller = new AbortController()
    setSchemaLoading(true)
    void fetch('/omnimux-viewer/sidebar/sqlite', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'schema',
        sessionId: parsed.sessionId,
        path: parsed.path,
        ...(parsed.hostId ? { hostId: parsed.hostId } : {}),
      }),
      signal: controller.signal,
    })
      .then(async (resp) => (await resp.json()) as SqliteSchemaResponse)
      .then((res) => {
        if (controller.signal.aborted) return
        setSchemaLoading(false)
        setSchema(res)
        if (res.ok && res.isSqlite) {
          const first = res.tables?.[0]?.name ?? ''
          setActiveTable(first)
          setOffset(0)
          cbRef.current.loaded?.(`${res.bytes ?? 0}:${res.tables?.length ?? 0}`)
        } else {
          cbRef.current.failed?.()
        }
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return
        setSchemaLoading(false)
        setSchema({ ok: false, code: 'network-error', message: err instanceof Error ? err.message : String(err) })
        cbRef.current.failed?.()
      })
    return () => { controller.abort() }
  }, [resourceAddress, revision])

  useEffect(() => {
    if (!activeTable || mode !== 'data') return
    const parsed = parseSidebarFileAddress(resourceAddress)
    if (!parsed) return
    const controller = new AbortController()
    setRowsLoading(true)
    void fetch('/omnimux-viewer/sidebar/sqlite', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'rows',
        table: activeTable,
        offset,
        limit: PAGE_SIZE,
        search: submittedSearch,
        sessionId: parsed.sessionId,
        path: parsed.path,
        ...(parsed.hostId ? { hostId: parsed.hostId } : {}),
      }),
      signal: controller.signal,
    })
      .then(async (resp) => (await resp.json()) as SqliteRowsResponse)
      .then((res) => {
        if (controller.signal.aborted) return
        setRowsLoading(false)
        setRowsData(res)
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return
        setRowsLoading(false)
        setRowsData({ ok: false, message: err instanceof Error ? err.message : String(err) })
      })
    return () => { controller.abort() }
  }, [resourceAddress, activeTable, mode, offset, submittedSearch])

  const selectedTableObj = useMemo(
    () => (schema?.tables ?? []).find(tb => tb.name === activeTable),
    [schema?.tables, activeTable],
  )

  if (schemaLoading) {
    return <div className="omxsv-root"><div className="omxsv-meta">{t('sidebar.loading')}</div></div>
  }
  if (!schema || !schema.ok || !schema.isSqlite) {
    const msg = schema?.code === 'not-sqlite'
      ? t('sidebar.sqliteInvalid')
      : (schema?.message || t('sidebar.loadFailed'))
    return (
      <div className="omxsv-root" data-omxsv-state="error" data-omxsv-code={schema?.code ?? 'error'}>
        <div className="omxsv-bannerErr">{msg}</div>
      </div>
    )
  }

  return (
    <div className="omxsv-root" data-omxsv-kind="sqlite">
      <div className="omxsv-toolbar">
        {(schema.tables ?? []).map(tb => (
          <button
            key={tb.name}
            type="button"
            className={`omxsv-pill${tb.name === activeTable ? ' omxsv-pillActive' : ''}`}
            onClick={() => { setActiveTable(tb.name); setOffset(0) }}
          >
            {tb.name} ({tb.rowCount ?? '?'})
          </button>
        ))}
        <span className="omxsv-spacer" />
        <button
          type="button"
          className={`omxsv-pill${mode === 'data' ? ' omxsv-pillActive' : ''}`}
          onClick={() => setMode('data')}
        >
          {t('sidebar.sqliteData')}
        </button>
        <button
          type="button"
          className={`omxsv-pill${mode === 'schema' ? ' omxsv-pillActive' : ''}`}
          onClick={() => setMode('schema')}
        >
          {t('sidebar.sqliteSchema')}
        </button>
      </div>

      {(schema.tables?.length ?? 0) === 0 ? (
        <div className="omxsv-meta">{t('sidebar.sqliteEmpty')}</div>
      ) : mode === 'schema' ? (
        <div className="omxsv-tableWrap">
          <table className="omxsv-table">
            <thead>
              <tr>
                <th>{t('sidebar.colName')}</th>
                <th>{t('sidebar.colType')}</th>
                <th>PK</th>
                <th>NOT NULL</th>
                <th>DEFAULT</th>
              </tr>
            </thead>
            <tbody>
              {(selectedTableObj?.columns ?? []).map(col => (
                <tr key={col.cid}>
                  <td className="omxsv-mono">{col.name}</td>
                  <td className="omxsv-mono">{col.type || '-'}</td>
                  <td>{col.primaryKey ? 'YES' : ''}</td>
                  <td>{col.notNull ? 'YES' : ''}</td>
                  <td className="omxsv-mono">{col.defaultValue ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <>
          <form
            className="omxsv-toolbar"
            onSubmit={(e) => {
              e.preventDefault()
              setOffset(0)
              setSubmittedSearch(search)
            }}
          >
            <input
              type="search"
              className="omxsv-search"
              style={{ flex: 1, minWidth: 120 }}
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder={t('sidebar.sqliteSearchPlaceholder')}
            />
            <button type="submit" className="omxsv-pill">{t('sidebar.search')}</button>
          </form>
          {rowsLoading ? (
            <div className="omxsv-meta">{t('sidebar.loading')}</div>
          ) : !rowsData || !rowsData.ok ? (
            <div className="omxsv-bannerErr">{rowsData?.message || t('sidebar.loadFailed')}</div>
          ) : (
            <>
              <div className="omxsv-tableWrap">
                <table className="omxsv-table">
                  <thead>
                    <tr>
                      {(rowsData.columns ?? []).map(col => <th key={col}>{col}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {(rowsData.rows ?? []).map((row, rIdx) => (
                      <tr key={rIdx}>
                        {row.map((cell, cIdx) => {
                          if (cell === null) {
                            return <td key={cIdx} className="omxsv-muted">NULL</td>
                          }
                          if (typeof cell === 'object' && cell !== null && '__blob' in cell) {
                            const bytes = (cell as { bytes?: number }).bytes ?? 0
                            return <td key={cIdx}><span className="omxsv-badgeNeutral">BLOB {formatFileSize(bytes)}</span></td>
                          }
                          return <td key={cIdx}>{String(cell)}</td>
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="omxsv-toolbar">
                <span className="omxsv-muted">
                  {t('sidebar.sqlitePageInfo')} {offset + 1}-{offset + (rowsData.rows?.length ?? 0)} / {rowsData.totalRows ?? '?'}
                </span>
                <span className="omxsv-spacer" />
                <button
                  type="button"
                  className="omxsv-pill"
                  disabled={offset === 0}
                  onClick={() => setOffset(o => Math.max(0, o - PAGE_SIZE))}
                >
                  {t('sidebar.prevPage')}
                </button>
                <button
                  type="button"
                  className="omxsv-pill"
                  disabled={!rowsData.hasMore}
                  onClick={() => setOffset(o => o + PAGE_SIZE)}
                >
                  {t('sidebar.nextPage')}
                </button>
              </div>
            </>
          )}
        </>
      )}
    </div>
  )
}

const FONT_WATERFALL_SIZES = [14, 18, 24, 36, 48] as const
const FONT_GLYPHS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'

export function SidebarFontBody({ resourceAddress, content, t }: SidebarInspectorProps): ReactNode {
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [familyName, setFamilyName] = useState<string | null>(null)
  const [sampleText, setSampleText] = useState('OmniMux 字体排版与预览样例 ABC abc 123456')
  const [meta, setMeta] = useState<{ ext?: string; bytes?: number }>({})
  const revision = content.kind === 'renderer' ? (content.revision ?? 0) : 0
  const cbRef = useRef({ loaded: content.loaded, failed: content.failed, t })
  cbRef.current = { loaded: content.loaded, failed: content.failed, t }

  useEffect(() => {
    const parsed = parseSidebarFileAddress(resourceAddress)
    if (!parsed) {
      setLoading(false)
      setError(cbRef.current.t('sidebar.loadFailed'))
      cbRef.current.failed?.()
      return
    }
    const controller = new AbortController()
    let loadedFace: FontFace | null = null
    setLoading(true)
    setError(null)
    setFamilyName(null)

    void fetch('/omnimux-viewer/sidebar/media', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        sessionId: parsed.sessionId,
        path: parsed.path,
        ...(parsed.hostId ? { hostId: parsed.hostId } : {}),
      }),
      signal: controller.signal,
    })
      .then(async (resp) => (await resp.json()) as { ok: boolean; url?: string; ext?: string; bytes?: number; version?: string; message?: string })
      .then(async (res) => {
        if (controller.signal.aborted) return
        if (!res.ok || !res.url) {
          setLoading(false)
          setError(res.message || cbRef.current.t('sidebar.loadFailed'))
          cbRef.current.failed?.()
          return
        }
        const uniqueFamily = `omxsv-font-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
        if (typeof FontFace === 'function' && typeof document !== 'undefined' && document.fonts) {
          const face = new FontFace(uniqueFamily, `url(${res.url})`)
          await face.load()
          if (controller.signal.aborted) return
          document.fonts.add(face)
          loadedFace = face
          setFamilyName(uniqueFamily)
        }
        setMeta({ ...(res.ext ? { ext: res.ext } : {}), ...(typeof res.bytes === 'number' ? { bytes: res.bytes } : {}) })
        setLoading(false)
        if (res.version) cbRef.current.loaded?.(res.version)
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return
        setLoading(false)
        setError(err instanceof Error ? err.message : cbRef.current.t('sidebar.loadFailed'))
        cbRef.current.failed?.()
      })

    return () => {
      controller.abort()
      if (loadedFace && typeof document !== 'undefined' && document.fonts) {
        document.fonts.delete(loadedFace)
      }
    }
  }, [resourceAddress, revision])

  const retryLoad = useCallback(() => {
    if (content.reload) content.reload()
  }, [content.reload])

  if (loading) {
    return <div className="omxsv-root"><div className="omxsv-meta">{t('sidebar.loading')}</div></div>
  }
  if (error) {
    return (
      <div className="omxsv-root" data-omxsv-state="error">
        <div className="omxsv-bannerErr">{error}</div>
        <div className="omxsv-toolbar">
          <button type="button" className="omxsv-pill" onClick={retryLoad}>{t('state.retry')}</button>
        </div>
      </div>
    )
  }

  const fontStyle = familyName ? { fontFamily: `"${familyName}", sans-serif` } : undefined
  return (
    <div className="omxsv-root" data-omxsv-kind="font">
      <div className="omxsv-meta">
        <span>{(meta.ext ?? 'FONT').toUpperCase()}</span>
        {typeof meta.bytes === 'number' && <span>{formatFileSize(meta.bytes)}</span>}
      </div>
      <input
        type="text"
        className="omxsv-search"
        value={sampleText}
        onChange={e => setSampleText(e.target.value)}
        placeholder={t('sidebar.fontSamplePlaceholder')}
      />
      <div>
        {FONT_WATERFALL_SIZES.map(size => (
          <div key={size} className="omxsv-waterfallRow">
            <span className="omxsv-waterfallSize">{size}px</span>
            <span className="omxsv-waterfallSample" style={{ ...fontStyle, fontSize: `${size}px` }}>
              {sampleText}
            </span>
          </div>
        ))}
      </div>
      <div className="omxsv-glyphGrid" style={fontStyle}>
        {FONT_GLYPHS.split('').map(ch => (
          <div key={ch} className="omxsv-glyphCell">{ch}</div>
        ))}
      </div>
    </div>
  )
}
