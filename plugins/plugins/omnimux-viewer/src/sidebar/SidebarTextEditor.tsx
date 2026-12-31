/**
 * Safe in-place text/code/Markdown/JSON/CSV/TSV editor for the right sidebar.
 * Registered as a secondary `builtin` renderer (after DSH built-in read-only
 * renderers) AND launched from the one-click header `编辑` action button.
 * Enforces optimistic concurrency (`expectedHash` -> 409 Conflict banner),
 * atomic saves inside the workspace root, and safe Markdown preview with zero
 * raw HTML injection.
 * @module omnimux-viewer/sidebar/SidebarTextEditor
 */

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  formatFileSize,
  isCsvOrTsvPath,
  isEditableTextPath,
  isJsonPath,
  isMarkdownPath,
  parseSidebarFileAddress,
} from './address.ts'
import { parseDelimited, serializeDelimited, type ParsedDelimitedTable } from './csv.ts'
import type { SidebarDocumentContent } from './SidebarMediaView.tsx'
import { resolveDocumentTabContext } from './SidebarPreviewPinAction.tsx'

export interface SidebarEditorBodyProps {
  readonly resourceAddress: string
  readonly content: SidebarDocumentContent
  readonly ownerTabId?: string
  readonly t: (key: string) => string
}

interface ReadTextResponse {
  readonly ok: boolean
  readonly content?: string
  readonly hash?: string
  readonly bytes?: number
  readonly version?: string
  readonly writable?: boolean
  readonly code?: string
  readonly message?: string
}

interface WriteTextResponse {
  readonly ok: boolean
  readonly hash?: string
  readonly bytes?: number
  readonly version?: string
  readonly code?: string
  readonly message?: string
  readonly currentHash?: string
  readonly currentVersion?: string
  readonly currentContent?: string
}

function renderSafeMarkdownBlocks(text: string): ReactNode[] {
  const lines = text.split(/\r?\n/)
  const nodes: ReactNode[] = []
  let i = 0
  let key = 0

  while (i < lines.length) {
    const line = lines[i]!
    if (line.startsWith('```')) {
      const codeLines: string[] = []
      i++
      while (i < lines.length && !lines[i]!.startsWith('```')) {
        codeLines.push(lines[i]!)
        i++
      }
      i++
      nodes.push(<pre key={key++}><code>{codeLines.join('\n')}</code></pre>)
      continue
    }
    if (/^###\s+/.test(line)) {
      nodes.push(<h3 key={key++}>{line.replace(/^###\s+/, '')}</h3>)
      i++
      continue
    }
    if (/^##\s+/.test(line)) {
      nodes.push(<h2 key={key++}>{line.replace(/^##\s+/, '')}</h2>)
      i++
      continue
    }
    if (/^#\s+/.test(line)) {
      nodes.push(<h1 key={key++}>{line.replace(/^#\s+/, '')}</h1>)
      i++
      continue
    }
    if (/^>\s?/.test(line)) {
      nodes.push(<blockquote key={key++}>{line.replace(/^>\s?/, '')}</blockquote>)
      i++
      continue
    }
    if (/^[-*]\s+/.test(line)) {
      const items: string[] = []
      while (i < lines.length && /^[-*]\s+/.test(lines[i]!)) {
        items.push(lines[i]!.replace(/^[-*]\s+/, ''))
        i++
      }
      nodes.push(
        <ul key={key++}>
          {items.map((item, idx) => <li key={idx}>{item}</li>)}
        </ul>,
      )
      continue
    }
    if (line.trim() === '') {
      i++
      continue
    }
    nodes.push(<p key={key++}>{line}</p>)
    i++
  }
  return nodes
}

export function SidebarTextEditorBody({ resourceAddress, content, ownerTabId, t }: SidebarEditorBodyProps): ReactNode {
  const parsed = useMemo(() => parseSidebarFileAddress(resourceAddress), [resourceAddress])
  const filePath = parsed?.path ?? ''
  const isMd = isMarkdownPath(filePath)
  const isJson = isJsonPath(filePath)
  const csvKind = isCsvOrTsvPath(filePath)

  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [originalText, setOriginalText] = useState('')
  const [draft, setDraft] = useState('')
  const [baseHash, setBaseHash] = useState<string | undefined>(undefined)
  const [writable, setWritable] = useState(false)
  const [bytes, setBytes] = useState(0)
  const [saving, setSaving] = useState(false)
  const [saveNotice, setSaveNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)
  const [conflict, setConflict] = useState<{ hash: string; content: string } | null>(null)
  const [mdMode, setMdMode] = useState<'edit' | 'split' | 'preview'>(isMd ? 'split' : 'edit')
  const [csvMode, setCsvMode] = useState<'grid' | 'source'>(csvKind ? 'grid' : 'source')
  const [csvTable, setCsvTable] = useState<ParsedDelimitedTable | null>(null)
  const [csvError, setCsvError] = useState<string | null>(null)

  const rootRef = useRef<HTMLDivElement | null>(null)
  const revision = content.kind === 'renderer' ? (content.revision ?? 0) : 0
  const cbRef = useRef({ loaded: content.loaded, failed: content.failed, t })
  cbRef.current = { loaded: content.loaded, failed: content.failed, t }

  const autoPinCurrentTab = useCallback(() => {
    const resolved = resolveDocumentTabContext(rootRef.current, parsed?.sessionId, ownerTabId)
    if (!resolved.sessionId || !resolved.tabId) return
    const wb = typeof window !== 'undefined'
      ? (window as { __omnimuxWorkbench?: { pinPreviewTab?: (sid: string, tid: string) => boolean } }).__omnimuxWorkbench
      : undefined
    wb?.pinPreviewTab?.(resolved.sessionId, resolved.tabId)
  }, [parsed?.sessionId, ownerTabId])

  const dirty = draft !== originalText

  const hydrateFromText = useCallback((nextText: string, nextHash: string | undefined, nextBytes: number, nextWritable: boolean) => {
    setOriginalText(nextText)
    setDraft(nextText)
    setBaseHash(nextHash)
    setBytes(nextBytes)
    setWritable(nextWritable)
    setConflict(null)
    setSaveNotice(null)
    if (csvKind) {
      try {
        setCsvTable(parseDelimited(nextText, csvKind === 'tsv' ? '\t' : ','))
        setCsvError(null)
      } catch (err) {
        setCsvTable(null)
        setCsvError(err instanceof Error ? err.message : 'Invalid delimited file')
        setCsvMode('source')
      }
    }
  }, [csvKind])

  useEffect(() => {
    setMdMode(isMd ? 'split' : 'edit')
    setCsvMode(csvKind ? 'grid' : 'source')
    if (!csvKind) {
      setCsvTable(null)
      setCsvError(null)
    }
  }, [resourceAddress, isMd, csvKind])

  useEffect(() => {
    if (!parsed) {
      setLoading(false)
      setLoadError(cbRef.current.t('sidebar.loadFailed'))
      cbRef.current.failed?.()
      return
    }
    const controller = new AbortController()
    setLoading(true)
    setLoadError(null)
    void fetch('/omnimux-viewer/sidebar/read-text', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        sessionId: parsed.sessionId,
        path: parsed.path,
        ...(parsed.hostId ? { hostId: parsed.hostId } : {}),
      }),
      signal: controller.signal,
    })
      .then(async (resp) => (await resp.json()) as ReadTextResponse)
      .then((res) => {
        if (controller.signal.aborted) return
        setLoading(false)
        if (!res.ok || typeof res.content !== 'string') {
          setLoadError(res.message || cbRef.current.t('sidebar.loadFailed'))
          cbRef.current.failed?.()
          return
        }
        hydrateFromText(res.content, res.hash, res.bytes ?? new TextEncoder().encode(res.content).byteLength, res.writable === true)
        if (res.version) cbRef.current.loaded?.(res.version)
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return
        setLoading(false)
        setLoadError(err instanceof Error ? err.message : cbRef.current.t('sidebar.loadFailed'))
        cbRef.current.failed?.()
      })
    return () => { controller.abort() }
  }, [parsed, revision, hydrateFromText])

  const jsonStatus = useMemo(() => {
    if (!isJson) return null
    try {
      JSON.parse(draft)
      return { valid: true, message: t('sidebar.jsonValid') }
    } catch (err) {
      return { valid: false, message: err instanceof Error ? err.message : t('sidebar.jsonInvalid') }
    }
  }, [isJson, draft, t])

  const performSave = useCallback(async (force: boolean) => {
    if (!parsed || !writable || saving) return
    autoPinCurrentTab()
    setSaving(true)
    setSaveNotice(null)
    try {
      const resp = await fetch('/omnimux-viewer/sidebar/write-text', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          sessionId: parsed.sessionId,
          path: parsed.path,
          ...(parsed.hostId ? { hostId: parsed.hostId } : {}),
          content: draft,
          ...(baseHash ? { expectedHash: baseHash } : {}),
          ...(force ? { force: true } : {}),
        }),
      })
      const res = (await resp.json()) as WriteTextResponse
      if (resp.status === 409 && res.code === 'version-conflict') {
        setConflict({
          hash: res.currentHash ?? '',
          content: res.currentContent ?? '',
        })
        setSaveNotice(null)
        return
      }
      if (!resp.ok || !res.ok) {
        setSaveNotice({ kind: 'err', text: res.message || t('sidebar.editorSaveFailed') })
        return
      }
      setOriginalText(draft)
      setBaseHash(res.hash)
      setBytes(res.bytes ?? new TextEncoder().encode(draft).byteLength)
      setConflict(null)
      setSaveNotice({ kind: 'ok', text: t('sidebar.editorSaved') })
      if (res.version) cbRef.current.loaded?.(res.version)
    } catch (err) {
      setSaveNotice({ kind: 'err', text: err instanceof Error ? err.message : t('sidebar.editorSaveFailed') })
    } finally {
      setSaving(false)
    }
  }, [parsed, writable, saving, draft, baseHash, t, autoPinCurrentTab])

  const handleTextareaKeyDown = useCallback((e: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
      e.preventDefault()
      void performSave(false)
      return
    }
    if (e.key === 'Tab') {
      e.preventDefault()
      autoPinCurrentTab()
      const el = e.currentTarget
      const start = el.selectionStart
      const end = el.selectionEnd
      const next = `${draft.slice(0, start)}  ${draft.slice(end)}`
      setDraft(next)
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => {
          el.selectionStart = start + 2
          el.selectionEnd = start + 2
        })
      }
    }
  }, [draft, performSave, autoPinCurrentTab])

  const updateCsvCell = useCallback((rIdx: number, cIdx: number, value: string) => {
    autoPinCurrentTab()
    setCsvTable((prev) => {
      if (!prev) return prev
      const rows = prev.rows.map((row, r) => (r === rIdx ? row.map((cell, c) => (c === cIdx ? value : cell)) : row))
      const updated = { ...prev, rows }
      setDraft(serializeDelimited(updated))
      return updated
    })
  }, [autoPinCurrentTab])

  const addCsvRow = useCallback(() => {
    autoPinCurrentTab()
    setCsvTable((prev) => {
      if (!prev) return prev
      const cols = prev.rows[0]?.length ?? 1
      const rows = [...prev.rows, Array.from({ length: cols }, () => '')]
      const updated = { ...prev, rows }
      setDraft(serializeDelimited(updated))
      return updated
    })
  }, [autoPinCurrentTab])

  const addCsvCol = useCallback(() => {
    autoPinCurrentTab()
    setCsvTable((prev) => {
      if (!prev) return prev
      const rows = prev.rows.map((row, r) => [...row, r === 0 ? `col_${row.length + 1}` : ''])
      const updated = { ...prev, rows }
      setDraft(serializeDelimited(updated))
      return updated
    })
  }, [autoPinCurrentTab])

  const deleteCsvRow = useCallback((rIdx: number) => {
    autoPinCurrentTab()
    setCsvTable((prev) => {
      if (!prev || prev.rows.length <= 1) return prev
      const rows = prev.rows.filter((_row, r) => r !== rIdx)
      const updated = { ...prev, rows }
      setDraft(serializeDelimited(updated))
      return updated
    })
  }, [autoPinCurrentTab])

  const lineNumbers = useMemo(() => {
    const count = Math.max(1, draft.split('\n').length)
    return Array.from({ length: count }, (_, idx) => idx + 1).join('\n')
  }, [draft])

  const mdNodes = useMemo(() => (isMd && mdMode !== 'edit' ? renderSafeMarkdownBlocks(draft) : []), [isMd, mdMode, draft])

  if (loading) {
    return <div className="omxsv-root"><div className="omxsv-meta">{t('sidebar.loading')}</div></div>
  }
  if (loadError) {
    return (
      <div className="omxsv-root" data-omxsv-state="error">
        <div className="omxsv-bannerErr">{loadError}</div>
      </div>
    )
  }

  return (
    <div ref={rootRef} className="omxsv-root" data-omxsv-kind="editor" data-omxsv-dirty={dirty ? 'true' : 'false'}>
      <div className="omxsv-toolbar">
        {dirty && <span className="omxsv-dirtyDot" title={t('sidebar.editorDirty')} />}
        {isMd && (
          <>
            <button type="button" className={`omxsv-pill${mdMode === 'edit' ? ' omxsv-pillActive' : ''}`} onClick={() => setMdMode('edit')}>
              {t('sidebar.editorModeEdit')}
            </button>
            <button type="button" className={`omxsv-pill${mdMode === 'split' ? ' omxsv-pillActive' : ''}`} onClick={() => setMdMode('split')}>
              {t('sidebar.editorModeSplit')}
            </button>
            <button type="button" className={`omxsv-pill${mdMode === 'preview' ? ' omxsv-pillActive' : ''}`} onClick={() => setMdMode('preview')}>
              {t('sidebar.editorModePreview')}
            </button>
          </>
        )}
        {csvKind && (
          <>
            <button
              type="button"
              className={`omxsv-pill${csvMode === 'grid' ? ' omxsv-pillActive' : ''}`}
              onClick={() => {
                try {
                  setCsvTable(parseDelimited(draft, csvKind === 'tsv' ? '\t' : ','))
                  setCsvError(null)
                  setCsvMode('grid')
                } catch (err) {
                  setCsvError(err instanceof Error ? err.message : 'Invalid delimited file')
                }
              }}
            >
              {t('sidebar.csvGrid')}
            </button>
            <button
              type="button"
              className={`omxsv-pill${csvMode === 'source' ? ' omxsv-pillActive' : ''}`}
              onClick={() => setCsvMode('source')}
            >
              {t('sidebar.csvSource')}
            </button>
            {csvMode === 'grid' && csvTable && writable && (
              <>
                <button type="button" className="omxsv-pill" onClick={addCsvRow}>{t('sidebar.csvAddRow')}</button>
                <button type="button" className="omxsv-pill" onClick={addCsvCol}>{t('sidebar.csvAddCol')}</button>
              </>
            )}
          </>
        )}
        <span className="omxsv-badgeNeutral">UTF-8</span>
        <span>{formatFileSize(bytes)}</span>
        {jsonStatus && (
          <span className={jsonStatus.valid ? 'omxsv-badgeOk' : 'omxsv-badgeDanger'} title={jsonStatus.message}>
            {jsonStatus.valid ? t('sidebar.jsonValid') : t('sidebar.jsonInvalid')}
          </span>
        )}
        {saveNotice && (
          <span className={saveNotice.kind === 'ok' ? 'omxsv-badgeOk' : 'omxsv-badgeDanger'} data-omxsv-save-notice={saveNotice.kind}>
            {saveNotice.text}
          </span>
        )}
        <span className="omxsv-spacer" />
        <button
          type="button"
          className="omxsv-pill"
          disabled={!dirty}
          onClick={() => hydrateFromText(originalText, baseHash, bytes, writable)}
        >
          {t('sidebar.editorRevert')}
        </button>
        <button
          type="button"
          className="omxsv-btnPrimary"
          disabled={!writable || !dirty || saving}
          data-omxsv-save="true"
          onClick={() => void performSave(false)}
        >
          {saving ? t('sidebar.editorSaving') : t('sidebar.editorSave')}
        </button>
      </div>

      {!writable && (
        <div className="omxsv-bannerWarn" data-omxsv-readonly="true">{t('sidebar.editorReadOnly')}</div>
      )}

      {csvError && (
        <div className="omxsv-bannerWarn">{csvError}</div>
      )}

      {conflict && (
        <div className="omxsv-bannerWarn" data-omxsv-conflict="true">
          <span>{t('sidebar.editorConflict')}</span>
          <button
            type="button"
            className="omxsv-pill"
            onClick={() => hydrateFromText(conflict.content, conflict.hash, new TextEncoder().encode(conflict.content).byteLength, writable)}
          >
            {t('sidebar.editorLoadLatest')}
          </button>
          <button
            type="button"
            className="omxsv-pill"
            onClick={() => void performSave(true)}
          >
            {t('sidebar.editorOverwrite')}
          </button>
        </div>
      )}

      {csvKind && csvMode === 'grid' && csvTable ? (
        <div className="omxsv-tableWrap" data-omxsv-csv-grid="true">
          <table className="omxsv-table">
            <tbody>
              {csvTable.rows.map((row, rIdx) => (
                <tr key={rIdx}>
                  <td className="omxsv-muted">{rIdx + 1}</td>
                  {row.map((cell, cIdx) => (
                    <td key={cIdx}>
                      <input
                        className="omxsv-cellInput"
                        value={cell}
                        readOnly={!writable}
                        aria-label={`r${rIdx + 1}c${cIdx + 1}`}
                        onChange={e => updateCsvCell(rIdx, cIdx, e.target.value)}
                      />
                    </td>
                  ))}
                  {writable && (
                    <td>
                      <button
                        type="button"
                        className="omxsv-pill"
                        disabled={csvTable.rows.length <= 1}
                        onClick={() => deleteCsvRow(rIdx)}
                      >
                        {t('sidebar.csvDeleteRow')}
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className={`omxsv-editorLayout${isMd && mdMode === 'split' ? ' omxsv-editorSplit' : ''}`}>
          {(!isMd || mdMode !== 'preview') && (
            <div className="omxsv-editorPane">
              <pre className="omxsv-lineNums" aria-hidden="true">{lineNumbers}</pre>
              <textarea
                className="omxsv-textarea"
                value={draft}
                readOnly={!writable}
                spellCheck={false}
                data-omxsv-editor-textarea="true"
                onChange={e => { autoPinCurrentTab(); setDraft(e.target.value); setSaveNotice(null) }}
                onKeyDown={handleTextareaKeyDown}
              />
            </div>
          )}
          {isMd && mdMode !== 'edit' && (
            <div className="omxsv-mdPreview" data-omxsv-md-preview="true">
              {mdNodes}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

export interface SidebarEditHeaderActionProps {
  readonly absolutePath: string
  readonly hostId?: string
  readonly sessionId?: string
  readonly t: (key: string) => string
}

export function SidebarEditHeaderAction({ absolutePath, hostId, sessionId, t }: SidebarEditHeaderActionProps): ReactNode {
  const [open, setOpen] = useState(false)
  const [ownerTabId, setOwnerTabId] = useState<string | undefined>(undefined)
  const btnRef = useRef<HTMLButtonElement | null>(null)

  useEffect(() => {
    if (!open) return undefined
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setOpen(false)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => { window.removeEventListener('keydown', onKey, true) }
  }, [open])

  if (hostId !== undefined || !absolutePath || !isEditableTextPath(absolutePath)) {
    return null
  }

  let resolvedSessionId = sessionId
  if (!resolvedSessionId && typeof window !== 'undefined') {
    const wb = (window as { __omnimuxWorkbench?: { getCurrentSessionId?: () => string | undefined } }).__omnimuxWorkbench
    try {
      resolvedSessionId = wb?.getCurrentSessionId?.()
    } catch {
      resolvedSessionId = undefined
    }
  }
  if (!resolvedSessionId) return null

  const encodedPath = absolutePath.split('/').map(seg => encodeURIComponent(seg)).join('/')
  const resourceAddress = `dsh-resource://file/session/${encodeURIComponent(resolvedSessionId)}/${encodedPath}`

  const overlay = open ? (
    <div className="omxsv-overlay" role="dialog" aria-modal="true" aria-label={t('sidebar.editorTitle')}>
      <div className="omxsv-overlayCard">
        <div className="omxsv-overlayHead">
          <span className="omxsv-overlayPath" title={absolutePath}>{absolutePath}</span>
          <button type="button" className="omxsv-pill" onClick={() => setOpen(false)}>
            {t('action.close')}
          </button>
        </div>
        <SidebarTextEditorBody resourceAddress={resourceAddress} content={{ kind: 'renderer', revision: 1 }} ownerTabId={ownerTabId} t={t} />
      </div>
    </div>
  ) : null

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className="omxsv-headerBtn"
        data-omxsv-open-editor="true"
        onClick={() => {
          const resolved = resolveDocumentTabContext(btnRef.current, resolvedSessionId)
          setOwnerTabId(resolved.tabId)
          if (resolved.sessionId && resolved.tabId && typeof window !== 'undefined') {
            const wb = (window as { __omnimuxWorkbench?: { pinPreviewTab?: (sid: string, tid: string) => boolean } }).__omnimuxWorkbench
            wb?.pinPreviewTab?.(resolved.sessionId, resolved.tabId)
          }
          setOpen(true)
        }}
      >
        {t('sidebar.editorOpen')}
      </button>
      {overlay && typeof document !== 'undefined' && document.body ? createPortal(overlay, document.body) : overlay}
    </>
  )
}
