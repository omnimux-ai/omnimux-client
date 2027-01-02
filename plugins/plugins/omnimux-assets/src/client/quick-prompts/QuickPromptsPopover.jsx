import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { shouldOpenComposerMenuBelow } from '@omnimux/client-shared/composer-geometry'
import { Button, IconButton, createPortalSafe } from 'dsh-ui-kit'
import { ArrowDownIcon, ArrowUpIcon, PlusIcon, SearchIcon, StarIcon } from './icons.jsx'
import { insertPromptIntoComposer, resolveSessionComposerCard } from './insert.js'

const LIST_PAGE_SIZE = 60

function formatPreviewText(content) {
  return String(content || '').trim().replace(/\s*\n+\s*/g, ' ').trim()
}

function getGroupStats(items) {
  const counts = new Map()
  for (const item of items) {
    const g = item.group || '通用'
    counts.set(g, (counts.get(g) || 0) + 1)
  }
  return counts
}

function filterAndRankPrompts(items, activeGroup, query) {
  const byGroup = activeGroup === '全部'
    ? items
    : items.filter((item) => (item.group || '通用') === activeGroup)
  const q = String(query || '').trim().toLowerCase()
  if (!q) return byGroup
  const terms = q.split(/\s+/).filter(Boolean)
  if (terms.length === 0) return byGroup

  const tiers = [[], [], [], []]
  for (const item of byGroup) {
    const titleLower = String(item.title || '').toLowerCase()
    const groupLower = String(item.group || '').toLowerCase()
    const idLower = String(item.id || '').toLowerCase()
    const contentLower = String(item.content || '').toLowerCase()
    const haystack = `${titleLower} ${groupLower} ${idLower} ${contentLower}`
    if (!terms.every((term) => haystack.includes(term))) continue
    if (titleLower === q || titleLower.startsWith(q)) tiers[0].push(item)
    else if (terms.every((term) => titleLower.includes(term))) tiers[1].push(item)
    else if (terms.every((term) => titleLower.includes(term) || groupLower.includes(term) || idLower.includes(term))) tiers[2].push(item)
    else tiers[3].push(item)
  }
  return [...tiers[0], ...tiers[1], ...tiers[2], ...tiers[3]]
}

function parseImportPreview(rawText) {
  const text = String(rawText || '').trim()
  if (!text) return { ok: false, empty: true, error: '' }
  let parsed
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch (error) {
    return { ok: false, empty: false, error: `JSON 解析失败：${error instanceof Error ? error.message : String(error)}` }
  }
  const arr = Array.isArray(parsed)
    ? parsed
    : (parsed && typeof parsed === 'object' && Array.isArray(parsed.items) ? parsed.items : null)
  if (!arr) {
    return { ok: false, empty: false, error: '需为提示词数组或包含 items 数组的对象' }
  }
  const validGroups = new Set()
  let validCount = 0
  let skippedCount = 0
  for (const row of arr) {
    if (row && typeof row === 'object' && typeof row.title === 'string' && row.title.trim() && typeof row.content === 'string' && row.content.trim()) {
      validCount += 1
      validGroups.add(typeof row.group === 'string' && row.group.trim() ? row.group.trim() : '通用')
    } else {
      skippedCount += 1
    }
  }
  return {
    ok: validCount > 0,
    empty: false,
    data: parsed,
    validCount,
    groupCount: validGroups.size,
    skippedCount,
    error: validCount === 0 ? '未解析出有效提示词条目' : '',
  }
}

export function QuickPromptsPopover({
  open,
  state,
  store,
  inputActions,
  captureSpan,
  triggerRef,
  onClose,
  t,
}) {
  const tr = useCallback((key, fallback) => {
    if (typeof t === 'function') {
      const value = t(key)
      if (value && value !== key) return value
    }
    return fallback
  }, [t])

  const popoverRef = useRef(null)
  const searchRef = useRef(null)
  const titleRef = useRef(null)
  const fileInputRef = useRef(null)
  const deleteTimerRef = useRef(null)
  const noticeTimerRef = useRef(null)

  const [mode, setMode] = useState('list') // 'list' | 'edit' | 'import'
  const [searchQuery, setSearchQuery] = useState('')
  const [activeGroup, setActiveGroup] = useState('全部')
  const [activeIndex, setActiveIndex] = useState(0)
  const [renderLimit, setRenderLimit] = useState(LIST_PAGE_SIZE)
  const [confirmDeleteId, setConfirmDeleteId] = useState('')
  const [editing, setEditing] = useState(null)
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState('')
  const [importText, setImportText] = useState('')
  const [importMode, setImportMode] = useState('merge')
  const [importing, setImporting] = useState(false)
  const [statusNotice, setStatusNotice] = useState('')

  const showNotice = useCallback((msg) => {
    setStatusNotice(msg)
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current)
    noticeTimerRef.current = setTimeout(() => setStatusNotice(''), 2800)
  }, [])

  const resetDeleteConfirm = useCallback(() => {
    setConfirmDeleteId('')
    if (deleteTimerRef.current) {
      clearTimeout(deleteTimerRef.current)
      deleteTimerRef.current = null
    }
  }, [])

  const updatePopoverPosition = useCallback(() => {
    const pop = popoverRef.current
    if (!pop || typeof window === 'undefined') return
    const triggerEl = triggerRef?.current
    const card = resolveSessionComposerCard(triggerEl)
    const seat = triggerEl?.closest?.('[data-composer-seat], [data-phase]')
    const floatRow = seat?.querySelector?.('[data-omx-qp-float-row="true"]') ?? null
    const cardRect = card?.getBoundingClientRect?.() ?? triggerEl?.getBoundingClientRect?.()
    if (!cardRect) return
    const floatRect = floatRow && floatRow.getClientRects?.().length > 0 ? floatRow.getBoundingClientRect() : null
    let topAnchor = floatRect ? Math.min(cardRect.top, floatRect.top) : cardRect.top
    const dockSlot = seat?.querySelector?.('[data-slot="conversation.input.dock"]') ?? null
    if (dockSlot) {
      for (const node of dockSlot.children) {
        const candidates = node.hasAttribute?.('data-slot-item') ? [...node.children] : [node]
        for (const el of candidates) {
          if (!el || el.getClientRects?.().length === 0) continue
          const rect = el.getBoundingClientRect?.()
          if (rect && rect.height > 0 && rect.top < cardRect.top) {
            topAnchor = Math.min(topAnchor, rect.top)
          }
        }
      }
    }
    const btnRect = triggerEl?.getBoundingClientRect?.() ?? cardRect
    const popWidth = Math.min(500, window.innerWidth - 24)
    const idealLeft = btnRect.right - popWidth + 24
    const left = Math.max(12, Math.min(idealLeft, window.innerWidth - popWidth - 12))
    pop.style.setProperty('--omnimux-qp-width', `${Math.round(popWidth)}px`)
    pop.style.setProperty('--omnimux-qp-left', `${Math.round(left)}px`)
    const openBelow = shouldOpenComposerMenuBelow(card || triggerEl, window)
    if (openBelow) {
      // Reserve at least 160px popover height + 12px bottom margin without overlapping card bottom border.
      const maxTop = Math.max(12, window.innerHeight - 172)
      const topOffset = Math.max(12, Math.min(maxTop, Math.round(cardRect.bottom + 8)))
      pop.setAttribute('data-placement', 'bottom')
      pop.style.setProperty('--omnimux-qp-top', `${topOffset}px`)
      pop.style.removeProperty('--omnimux-qp-bottom')
      return
    }
    const maxBottom = Math.max(12, window.innerHeight - 220)
    const bottomOffset = Math.max(12, Math.min(maxBottom, window.innerHeight - topAnchor + 8))
    pop.setAttribute('data-placement', 'top')
    pop.style.removeProperty('--omnimux-qp-top')
    pop.style.setProperty('--omnimux-qp-bottom', `${Math.round(bottomOffset)}px`)
  }, [triggerRef])

  useEffect(() => {
    if (!open) return undefined
    setMode('list')
    setEditing(null)
    setFormError('')
    setSearchQuery('')
    setActiveIndex(0)
    setRenderLimit(LIST_PAGE_SIZE)
    setImportText('')
    setImportMode('merge')
    resetDeleteConfirm()
    const raf = requestAnimationFrame(() => {
      updatePopoverPosition()
      searchRef.current?.focus?.()
    })
    window.addEventListener('resize', updatePopoverPosition)
    window.addEventListener('scroll', updatePopoverPosition, true)
    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('resize', updatePopoverPosition)
      window.removeEventListener('scroll', updatePopoverPosition, true)
      resetDeleteConfirm()
    }
  }, [open, resetDeleteConfirm, updatePopoverPosition])

  useEffect(() => () => {
    if (deleteTimerRef.current) clearTimeout(deleteTimerRef.current)
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current)
  }, [])

  useEffect(() => {
    if (!open) return undefined
    const raf = requestAnimationFrame(() => {
      updatePopoverPosition()
      if (mode === 'edit') titleRef.current?.focus?.()
      else if (mode === 'list') searchRef.current?.focus?.()
    })
    return () => cancelAnimationFrame(raf)
  }, [open, mode, state.ui?.collapsed, state.items.length, updatePopoverPosition])

  useEffect(() => {
    if (!open) return undefined
    const onDocMouseDown = (event) => {
      const target = event.target
      if (popoverRef.current?.contains(target)) return
      if (triggerRef?.current?.contains(target)) return
      onClose({ focusEditor: false })
    }
    const onDocKeyDown = (event) => {
      if (event.isComposing || event.keyCode === 229) return
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        if (mode !== 'list') {
          setMode('list')
          setEditing(null)
          setFormError('')
        } else {
          onClose({ focusEditor: true })
        }
      }
    }
    document.addEventListener('mousedown', onDocMouseDown, true)
    document.addEventListener('keydown', onDocKeyDown, true)
    return () => {
      document.removeEventListener('mousedown', onDocMouseDown, true)
      document.removeEventListener('keydown', onDocKeyDown, true)
    }
  }, [open, mode, onClose, triggerRef])

  const groupStats = useMemo(() => getGroupStats(state.items), [state.items])
  const groups = useMemo(() => [...groupStats.keys()], [groupStats])

  useEffect(() => {
    if (activeGroup !== '全部' && !groupStats.has(activeGroup)) {
      setActiveGroup('全部')
    }
  }, [activeGroup, groupStats])

  const filtered = useMemo(
    () => filterAndRankPrompts(state.items, activeGroup, searchQuery),
    [state.items, activeGroup, searchQuery],
  )

  useEffect(() => {
    if (activeIndex >= filtered.length) {
      setActiveIndex(Math.max(0, filtered.length - 1))
    }
  }, [activeIndex, filtered.length])

  const importPreview = useMemo(() => parseImportPreview(importText), [importText])

  if (!open) return null

  const canReorder = !searchQuery.trim() && activeGroup === '全部'
  const visibleCount = Math.min(filtered.length, Math.max(renderLimit, activeIndex + 1))
  const visibleRows = filtered.slice(0, visibleCount)

  const handleInsert = (content) => {
    if (!content) return
    const ok = insertPromptIntoComposer(content, {
      inputActions,
      span: captureSpan,
      anchorEl: triggerRef?.current,
    })
    if (ok) onClose({ focusEditor: true })
  }

  const openNewForm = () => {
    setEditing({
      isNew: true,
      id: '',
      title: '',
      group: activeGroup === '全部' ? '通用' : activeGroup,
      pinned: true,
      content: '',
    })
    setFormError('')
    setMode('edit')
  }

  const openEditForm = (item) => {
    setEditing({
      isNew: false,
      id: item.id,
      title: item.title,
      group: item.group || '通用',
      pinned: Boolean(item.pinned),
      content: item.content,
    })
    setFormError('')
    setMode('edit')
  }

  const handleSaveEdit = async () => {
    if (!editing || saving) return
    const title = String(editing.title || '').trim()
    const content = String(editing.content || '').trim()
    if (!title || !content) {
      setFormError(tr('quickPrompts.errorRequired', '标题和提示词正文不能为空'))
      return
    }
    setSaving(true)
    setFormError('')
    try {
      const res = await store.upsert({
        id: editing.isNew ? undefined : editing.id,
        title,
        group: String(editing.group || '通用').trim() || '通用',
        pinned: Boolean(editing.pinned),
        content: editing.content,
      })
      if (!res.ok) {
        setFormError(res.error || tr('quickPrompts.saveFailed', '保存失败'))
        return
      }
      setEditing(null)
      setMode('list')
    } finally {
      setSaving(false)
    }
  }

  const handleExport = async () => {
    try {
      const res = await store.exportJson()
      if (!res?.ok) {
        showNotice(res?.body?.message || tr('quickPrompts.exportFailed', '导出失败'))
        return
      }
      const jsonText = `${JSON.stringify(res.body, null, 2)}\n`
      const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      const stamp = new Date().toISOString().slice(0, 10)
      a.href = url
      a.download = `omnimux-quick-prompts-${stamp}.json`
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
      showNotice(tr('quickPrompts.exported', '已导出 JSON'))
    } catch (error) {
      showNotice(error instanceof Error ? error.message : tr('quickPrompts.exportFailed', '导出失败'))
    }
  }

  const handlePickFile = async (event) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    try {
      const text = await file.text()
      setImportText(text)
      setFormError('')
    } catch (error) {
      setFormError(error instanceof Error ? error.message : tr('quickPrompts.readFileFailed', '读取文件失败'))
    }
  }

  const handleConfirmImport = async () => {
    if (!importPreview.ok || importing) return
    setImporting(true)
    setFormError('')
    try {
      const res = await store.importJson(importPreview.data, importMode)
      if (!res.ok) {
        setFormError(res.error || tr('quickPrompts.importFailed', '导入失败'))
        return
      }
      const imported = Number(res.body?.imported) || 0
      const updated = Number(res.body?.updated) || 0
      setMode('list')
      setImportText('')
      showNotice(`已导入 ${imported} 条，更新 ${updated} 条`)
    } finally {
      setImporting(false)
    }
  }

  const handleDeleteClick = async (event, item) => {
    event.stopPropagation()
    if (confirmDeleteId !== item.id) {
      resetDeleteConfirm()
      setConfirmDeleteId(item.id)
      deleteTimerRef.current = setTimeout(() => {
        resetDeleteConfirm()
      }, 3000)
      return
    }
    resetDeleteConfirm()
    const res = await store.remove(item.id)
    if (!res.ok) showNotice(res.error || tr('quickPrompts.deleteFailed', '删除失败'))
  }

  const footerCountText = filtered.length === state.items.length
    ? `共 ${state.items.length} 条`
    : `显示 ${filtered.length} / 共 ${state.items.length} 条`

  const dialog = (
    <div
      ref={popoverRef}
      className="omx-qp-popover"
      data-omx-qp-popover="true"
      data-testid="omx-qp-popover"
      role="dialog"
      aria-label={tr('quickPrompts.title', '常用提示词')}
    >
      {mode === 'edit' && editing ? (
        <>
          <div className="omx-qp-pop-header">
            <span className="omx-qp-pop-title">
              {editing.isNew ? tr('quickPrompts.newTitle', '新建提示词') : tr('quickPrompts.editTitle', '编辑提示词')}
            </span>
            <Button
              variant="ghost"
              size="xs"
              className="omx-qp-mini-btn"
              onClick={() => {
                setEditing(null)
                setFormError('')
                setMode('list')
              }}
            >
              {tr('quickPrompts.backToList', '返回列表')}
            </Button>
          </div>
          <div className="omx-qp-form">
            <div className="omx-qp-form-row">
              <div className="omx-qp-field">
                <label className="omx-qp-label" htmlFor="omx-qp-title-input">{tr('quickPrompts.fieldTitle', '标题')}</label>
                <input
                  id="omx-qp-title-input"
                  ref={titleRef}
                  type="text"
                  className="omx-qp-input"
                  maxLength={48}
                  placeholder={tr('quickPrompts.titlePlaceholder', '简短标题（例如：先分析别改代码）')}
                  value={editing.title}
                  onChange={(e) => setEditing((cur) => ({ ...cur, title: e.target.value }))}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                      e.preventDefault()
                      void handleSaveEdit()
                    }
                  }}
                />
              </div>
              <div className="omx-qp-field">
                <label className="omx-qp-label" htmlFor="omx-qp-group-input">{tr('quickPrompts.fieldGroup', '分组')}</label>
                <input
                  id="omx-qp-group-input"
                  type="text"
                  className="omx-qp-input"
                  maxLength={32}
                  list="omx-qp-group-datalist"
                  placeholder={tr('quickPrompts.groupPlaceholder', '分组（默认：通用）')}
                  value={editing.group}
                  onChange={(e) => setEditing((cur) => ({ ...cur, group: e.target.value }))}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                      e.preventDefault()
                      void handleSaveEdit()
                    }
                  }}
                />
                <datalist id="omx-qp-group-datalist">
                  {groups.map((g) => <option key={g} value={g} />)}
                </datalist>
              </div>
            </div>
            <div className="omx-qp-field">
              <label className="omx-qp-label" htmlFor="omx-qp-content-input">{tr('quickPrompts.fieldContent', '提示词内容')}</label>
              <textarea
                id="omx-qp-content-input"
                className="omx-qp-textarea"
                placeholder={tr('quickPrompts.contentPlaceholder', '输入要插入输入框的完整提示词内容（Cmd/Ctrl + Enter 保存）')}
                value={editing.content}
                onChange={(e) => setEditing((cur) => ({ ...cur, content: e.target.value }))}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                    e.preventDefault()
                    void handleSaveEdit()
                  }
                }}
              />
            </div>
            <label className="omx-qp-checkbox-row">
              <input
                type="checkbox"
                checked={editing.pinned}
                onChange={(e) => setEditing((cur) => ({ ...cur, pinned: Boolean(e.target.checked) }))}
              />
              <span>{tr('quickPrompts.pinLabel', '置顶优先显示')}</span>
            </label>
            {formError ? <div className="omx-qp-error" role="alert">{formError}</div> : null}
            <div className="omx-qp-form-actions">
              {(!editing.isNew || String(editing.content || '').trim()) ? (
                <Button
                  variant="ghost"
                  size="xs"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => handleInsert(editing.content)}
                >
                  {tr('quickPrompts.insertComposer', '插入输入框')}
                </Button>
              ) : null}
              <Button
                variant="outline"
                size="xs"
                onClick={() => {
                  setEditing(null)
                  setFormError('')
                  setMode('list')
                }}
              >
                {tr('quickPrompts.cancel', '取消')}
              </Button>
              <Button
                variant="primary"
                size="xs"
                loading={saving}
                onClick={() => { void handleSaveEdit() }}
              >
                {tr('quickPrompts.save', '保存')}
              </Button>
            </div>
          </div>
        </>
      ) : mode === 'import' ? (
        <>
          <div className="omx-qp-pop-header">
            <span className="omx-qp-pop-title">{tr('quickPrompts.importTitle', '导入提示词 JSON')}</span>
            <Button
              variant="ghost"
              size="xs"
              className="omx-qp-mini-btn"
              onClick={() => {
                setFormError('')
                setMode('list')
              }}
            >
              {tr('quickPrompts.backToList', '返回列表')}
            </Button>
          </div>
          <div className="omx-qp-form">
            <div className="omx-qp-import-toolbar">
              <span className="omx-qp-label">{tr('quickPrompts.importHint', '支持 prompts.json 或纯数组')}</span>
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                hidden
                onChange={(e) => { void handlePickFile(e) }}
              />
              <Button
                variant="outline"
                size="xs"
                onClick={() => fileInputRef.current?.click()}
              >
                {tr('quickPrompts.pickJsonFile', '选择 JSON 文件')}
              </Button>
            </div>
            <textarea
              className="omx-qp-textarea"
              aria-label={tr('quickPrompts.importTitle', '导入提示词 JSON')}
              placeholder={tr('quickPrompts.importPlaceholder', '选择本地 JSON 文件，或在此粘贴 JSON 内容')}
              value={importText}
              onChange={(e) => {
                setImportText(e.target.value)
                setFormError('')
              }}
            />
            <div className="omx-qp-radio-row">
              <label className="omx-qp-checkbox-row">
                <input
                  type="radio"
                  name="omx-qp-import-mode"
                  checked={importMode === 'merge'}
                  onChange={() => setImportMode('merge')}
                />
                <span>{tr('quickPrompts.importMerge', '合并导入（保留现有，同 ID 或同分类同名更新）')}</span>
              </label>
              <label className="omx-qp-checkbox-row">
                <input
                  type="radio"
                  name="omx-qp-import-mode"
                  checked={importMode === 'replace'}
                  onChange={() => setImportMode('replace')}
                />
                <span>{tr('quickPrompts.importReplace', '覆盖导入（替换为导入列表）')}</span>
              </label>
            </div>
            {importPreview.ok ? (
              <div className="omx-qp-import-summary">
                {`已解析 ${importPreview.validCount} 条提示词，${importPreview.groupCount} 个分类${importPreview.skippedCount > 0 ? `（跳过 ${importPreview.skippedCount} 条无效项）` : ''}`}
              </div>
            ) : null}
            {!importPreview.empty && importPreview.error ? (
              <div className="omx-qp-error" role="alert">{importPreview.error}</div>
            ) : null}
            {formError ? <div className="omx-qp-error" role="alert">{formError}</div> : null}
            <div className="omx-qp-form-actions">
              <Button
                variant="outline"
                size="xs"
                onClick={() => {
                  setFormError('')
                  setMode('list')
                }}
              >
                {tr('quickPrompts.cancel', '取消')}
              </Button>
              <Button
                variant="primary"
                size="xs"
                disabled={!importPreview.ok}
                loading={importing}
                onClick={() => { void handleConfirmImport() }}
              >
                {tr('quickPrompts.importConfirm', '确认导入')}
              </Button>
            </div>
          </div>
        </>
      ) : (
        <>
          <div className="omx-qp-search-bar">
            <span className="omx-qp-search-icon"><SearchIcon size={14} /></span>
            <input
              ref={searchRef}
              type="text"
              className="omx-qp-search-input"
              placeholder={tr('quickPrompts.searchPlaceholder', '搜索常用提示词…')}
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value)
                setActiveIndex(0)
                setRenderLimit(LIST_PAGE_SIZE)
              }}
              onKeyDown={(e) => {
                if (e.isComposing || e.keyCode === 229) return
                if (e.key === 'ArrowDown') {
                  e.preventDefault()
                  if (filtered.length > 0) setActiveIndex((idx) => (idx + 1) % filtered.length)
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault()
                  if (filtered.length > 0) setActiveIndex((idx) => (idx - 1 + filtered.length) % filtered.length)
                } else if (e.key === 'Enter') {
                  e.preventDefault()
                  if (filtered[activeIndex]) handleInsert(filtered[activeIndex].content)
                } else if (!searchQuery && /^[1-9]$/.test(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey) {
                  const target = filtered[Number(e.key) - 1]
                  if (target) {
                    e.preventDefault()
                    handleInsert(target.content)
                  }
                }
              }}
            />
            <span className="omx-qp-kbd">Alt+P</span>
            <Button
              variant="ghost"
              size="xs"
              className="omx-qp-mini-btn"
              leadingIcon={<PlusIcon size={12} />}
              onClick={openNewForm}
            >
              {tr('quickPrompts.newButton', '新建')}
            </Button>
          </div>

          {groups.length >= 2 ? (
            <div className="omx-qp-groups" role="tablist" aria-label={tr('quickPrompts.groupsLabel', '提示词分类')}>
              {[['全部', state.items.length], ...groups.map((g) => [g, groupStats.get(g)])].map(([g, count]) => (
                <Button
                  key={g}
                  variant="ghost"
                  size="xs"
                  role="tab"
                  aria-selected={activeGroup === g}
                  className="omx-qp-group-pill"
                  data-active={activeGroup === g ? 'true' : 'false'}
                  title={`${g}（${count} 条）`}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    setActiveGroup(g)
                    setActiveIndex(0)
                    setRenderLimit(LIST_PAGE_SIZE)
                  }}
                >
                  {g}
                </Button>
              ))}
            </div>
          ) : null}

          <div
            className="omx-qp-list"
            data-omx-qp-list="true"
            onScroll={(e) => {
              const listEl = e.currentTarget
              if (renderLimit < filtered.length && listEl.scrollTop + listEl.clientHeight >= listEl.scrollHeight - 80) {
                setRenderLimit((cur) => Math.min(filtered.length, cur + LIST_PAGE_SIZE))
              }
            }}
          >
            {!state.loaded && state.loading ? (
              <div className="omx-qp-empty" role="status">
                {tr('quickPrompts.loading', '正在加载常用提示词…')}
              </div>
            ) : state.error && state.items.length === 0 ? (
              <div className="omx-qp-error-state" role="alert">
                <span>{`${tr('quickPrompts.loadFailed', '加载常用提示词失败')}：${state.error}`}</span>
                <Button
                  variant="outline"
                  size="xs"
                  onClick={() => { void store.load({ force: true }) }}
                >
                  {tr('quickPrompts.retry', '重试')}
                </Button>
              </div>
            ) : visibleRows.length === 0 ? (
              <div className="omx-qp-empty">
                {searchQuery.trim()
                  ? tr('quickPrompts.emptySearch', '没有匹配的提示词')
                  : tr('quickPrompts.emptyList', '暂无常用提示词，点击右上角新建添加')}
              </div>
            ) : (
              visibleRows.map((item, idx) => {
                const isConfirming = confirmDeleteId === item.id
                return (
                  <div
                    key={item.id}
                    className="omx-qp-row"
                    data-selected={idx === activeIndex ? 'true' : 'false'}
                    data-confirming={isConfirming ? 'true' : 'false'}
                    data-row-index={String(idx)}
                    onMouseEnter={() => {
                      if (activeIndex !== idx) setActiveIndex(idx)
                    }}
                    onMouseDown={(e) => {
                      if (!e.target.closest('button')) e.preventDefault()
                    }}
                    onClick={(e) => {
                      if (e.target.closest('button')) return
                      handleInsert(item.content)
                    }}
                  >
                    <div className="omx-qp-row-main">
                      <div className="omx-qp-row-head">
                        {item.pinned ? (
                          <span className="omx-qp-pin-icon" title={tr('quickPrompts.pinnedHint', '已置顶')}>
                            <StarIcon size={11} filled />
                          </span>
                        ) : null}
                        <span className="omx-qp-row-title">{item.title}</span>
                        {activeGroup === '全部' ? (
                          <span className="omx-qp-group-tag">{item.group || '通用'}</span>
                        ) : null}
                      </div>
                      <div className="omx-qp-row-preview">{formatPreviewText(item.content)}</div>
                    </div>
                    <div className="omx-qp-row-right">
                      {idx < 9 ? <span className="omx-qp-kbd omx-qp-row-kbd">{idx + 1}</span> : null}
                      <div className="omx-qp-row-actions">
                        <IconButton
                          variant="ghost"
                          size="xs"
                          className="omx-qp-mini-btn"
                          data-pinned={item.pinned ? 'true' : 'false'}
                          aria-label={item.pinned ? tr('quickPrompts.unpin', '取消置顶') : tr('quickPrompts.pin', '置顶优先显示')}
                          title={item.pinned ? tr('quickPrompts.unpin', '取消置顶') : tr('quickPrompts.pin', '置顶优先显示')}
                          onClick={(e) => {
                            e.stopPropagation()
                            void store.togglePin(item.id).then((res) => {
                              if (!res.ok) showNotice(res.error || tr('quickPrompts.actionFailed', '操作失败'))
                            })
                          }}
                        >
                          <StarIcon size={13} filled={item.pinned} />
                        </IconButton>
                        {canReorder ? (
                          <>
                            <IconButton
                              variant="ghost"
                              size="xs"
                              className="omx-qp-mini-btn"
                              disabled={idx === 0}
                              aria-label={tr('quickPrompts.moveUp', '上移')}
                              title={tr('quickPrompts.moveUp', '上移')}
                              onClick={(e) => {
                                e.stopPropagation()
                                void store.move(item.id, 'up').then((res) => {
                                  if (!res.ok) showNotice(res.error || tr('quickPrompts.actionFailed', '操作失败'))
                                })
                              }}
                            >
                              <ArrowUpIcon size={13} />
                            </IconButton>
                            <IconButton
                              variant="ghost"
                              size="xs"
                              className="omx-qp-mini-btn"
                              disabled={idx === filtered.length - 1}
                              aria-label={tr('quickPrompts.moveDown', '下移')}
                              title={tr('quickPrompts.moveDown', '下移')}
                              onClick={(e) => {
                                e.stopPropagation()
                                void store.move(item.id, 'down').then((res) => {
                                  if (!res.ok) showNotice(res.error || tr('quickPrompts.actionFailed', '操作失败'))
                                })
                              }}
                            >
                              <ArrowDownIcon size={13} />
                            </IconButton>
                          </>
                        ) : null}
                        <Button
                          variant="ghost"
                          size="xs"
                          className="omx-qp-mini-btn"
                          onClick={(e) => {
                            e.stopPropagation()
                            openEditForm(item)
                          }}
                        >
                          {tr('quickPrompts.edit', '编辑')}
                        </Button>
                        <Button
                          variant="ghost"
                          size="xs"
                          className="omx-qp-mini-btn"
                          data-danger="true"
                          data-confirm={isConfirming ? 'true' : 'false'}
                          onClick={(e) => { void handleDeleteClick(e, item) }}
                        >
                          {isConfirming ? tr('quickPrompts.confirmDelete', '确认删?') : tr('quickPrompts.delete', '删')}
                        </Button>
                      </div>
                    </div>
                  </div>
                )
              })
            )}
            {visibleCount < filtered.length ? (
              <Button
                variant="ghost"
                size="xs"
                className="omx-qp-more-btn"
                onMouseDown={(e) => e.preventDefault()}
                onClick={(e) => {
                  e.stopPropagation()
                  setRenderLimit((cur) => Math.min(filtered.length, cur + LIST_PAGE_SIZE))
                }}
              >
                {`显示更多（已显示 ${visibleCount} / ${filtered.length}）`}
              </Button>
            ) : null}
          </div>

          <div className="omx-qp-footer">
            <label className="omx-qp-checkbox-row">
              <input
                type="checkbox"
                data-omx-qp-float-toggle="true"
                checked={!state.ui?.collapsed}
                onChange={(e) => {
                  void store.setUi({ collapsed: !e.target.checked }).then((res) => {
                    if (!res.ok) showNotice(res.error || tr('quickPrompts.actionFailed', '操作失败'))
                  })
                }}
              />
              <span>{tr('quickPrompts.showFloatRow', '输入框上方悬浮显示置顶项')}</span>
            </label>
            <div className="omx-qp-footer-right">
              {statusNotice ? <span className="omx-qp-import-summary">{statusNotice}</span> : null}
              <Button
                variant="ghost"
                size="xs"
                className="omx-qp-mini-btn"
                onClick={() => {
                  setFormError('')
                  setMode('import')
                }}
              >
                {tr('quickPrompts.import', '导入')}
              </Button>
              <Button
                variant="ghost"
                size="xs"
                className="omx-qp-mini-btn"
                onClick={() => { void handleExport() }}
              >
                {tr('quickPrompts.export', '导出')}
              </Button>
              <span className="omx-qp-footer-count" data-omx-qp-count="true">{footerCountText}</span>
            </div>
          </div>
        </>
      )}
    </div>
  )

  return typeof document !== 'undefined' ? createPortalSafe(dialog, document.body) : dialog
}
