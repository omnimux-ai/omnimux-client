import { useEffect, useMemo, useRef, useState } from 'react'
import { Badge, Button, IconButton, IconCloseOutline16, InputField } from 'dsh-ui-kit/controls'
import {
  IconAgentPresetOutlineRegular,
  IconSearchOutlineRegular,
  Modal,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { parseAvatarShape } from '../avatar.js'
import {
  BOT_TEMPLATE_CATEGORIES,
  BOT_TEMPLATES,
  filterBotTemplates,
  isEnglishLang,
  localizeTemplate,
} from '../templates.js'
import { isImeComposing } from './a11y-helpers.js'
import { BotAvatar } from './avatar-art.jsx'

function categoryLabel(cat, lang) {
  return isEnglishLang(lang) ? cat.labelEn : cat.labelZh
}

function templatePreviewBot(tpl) {
  return {
    id: `tpl:${tpl.id}`,
    color: tpl.color,
    avatar: { shape: tpl.avatar },
  }
}

export function BotTemplatesDialog({
  open = true,
  onSelectTemplate,
  onCreateBlank,
  onClose,
  t,
  lang,
}) {
  const activeLang = lang ?? (typeof document !== 'undefined' ? document.documentElement?.lang : 'zh')
  const [category, setCategory] = useState('all')
  const [query, setQuery] = useState('')
  const [selectedId, setSelectedId] = useState(BOT_TEMPLATES[0]?.id ?? '')
  const [mobileDetail, setMobileDetail] = useState(false)
  const [detailScrolled, setDetailScrolled] = useState(false)

  const searchWrapRef = useRef(null)
  const detailScrollRef = useRef(null)
  const rowRefs = useRef(new Map())

  const filtered = useMemo(
    () => filterBotTemplates({ category, query, lang: activeLang }),
    [category, query, activeLang],
  )

  useEffect(() => {
    if (filtered.length > 0 && !filtered.some(item => item.id === selectedId)) {
      setSelectedId(filtered[0].id)
    }
  }, [filtered, selectedId])

  useEffect(() => {
    if (!open) return undefined
    let rafId = null
    if (typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(() => searchWrapRef.current?.querySelector?.('input')?.focus?.())
    } else {
      searchWrapRef.current?.querySelector?.('input')?.focus?.()
    }
    return () => {
      if (rafId !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId)
    }
  }, [open])

  const selectedRaw = useMemo(
    () => filtered.find(item => item.id === selectedId) ?? filtered[0] ?? null,
    [filtered, selectedId],
  )
  const selected = selectedRaw ? localizeTemplate(selectedRaw, activeLang) : null
  const selectedCategoryObj = selectedRaw
    ? BOT_TEMPLATE_CATEGORIES.find(cat => cat.id === selectedRaw.category)
    : null

  useEffect(() => {
    setDetailScrolled(false)
    if (detailScrollRef.current) detailScrollRef.current.scrollTop = 0
  }, [selectedRaw?.id])

  const grouped = useMemo(() => {
    const groups = []
    for (const cat of BOT_TEMPLATE_CATEGORIES) {
      const items = filtered.filter(item => item.category === cat.id)
      if (items.length > 0) groups.push({ cat, items })
    }
    return groups
  }, [filtered])

  function clearFilters() {
    setCategory('all')
    setQuery('')
    searchWrapRef.current?.querySelector?.('input')?.focus?.()
  }

  function handleKeyDownCapture(event) {
    if (isImeComposing(event)) return
    if (event.metaKey || event.ctrlKey || event.altKey) return
    const target = event.target
    const searchInput = searchWrapRef.current?.querySelector?.('input')
    const inSearch = Boolean(searchInput && target === searchInput)
    const inList = Boolean(target?.closest?.('.omx-tpl-list'))
    const isButton = Boolean(target?.closest?.('button'))

    if (event.key === '/' && !inSearch) {
      event.preventDefault()
      searchInput?.focus?.()
      return
    }
    if (event.key === 'Escape' && !event.shiftKey && query) {
      event.preventDefault()
      event.stopPropagation()
      setQuery('')
      searchInput?.focus?.()
      return
    }
    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && (inSearch || inList) && filtered.length > 0) {
      event.preventDefault()
      const idx = filtered.findIndex(item => item.id === selectedRaw?.id)
      const delta = event.key === 'ArrowDown' ? 1 : -1
      const next = filtered[Math.max(0, Math.min(filtered.length - 1, idx + delta))]
      if (next) {
        setSelectedId(next.id)
        const nextRow = rowRefs.current.get(next.id)
        nextRow?.scrollIntoView?.({ block: 'nearest' })
        if (!inSearch) nextRow?.focus?.()
      }
      return
    }
    if (event.key === 'Enter' && selectedRaw && !isButton) {
      event.preventDefault()
      onSelectTemplate?.(selectedRaw)
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('templatesDialogTitle')}
      className="omx-tpl-dialog"
      headless
    >
      <div className="omx-tpl-modal-frame" onKeyDownCapture={handleKeyDownCapture}>
        <div className="omx-tpl-header">
          <h2 className="omx-tpl-dialog-title">
            <span className="omx-tpl-dialog-title-icon" aria-hidden="true">
              <IconAgentPresetOutlineRegular size={16} />
            </span>
            {t('templatesDialogTitle')}
          </h2>
          <Button size="xs" variant="outline" onClick={() => onCreateBlank?.()}>
            {t('templatesBlankCreate')}
          </Button>
          <span className="omx-tpl-header-divider" aria-hidden="true" />
          <IconButton size="sm" variant="ghost" aria-label={t('close')} onClick={onClose}>
            <IconCloseOutline16 size={14} />
          </IconButton>
        </div>

        <div className="omx-tpl-shell" data-drill={mobileDetail ? 'detail' : 'list'}>
          <div className="omx-tpl-list-col">
            <div className="omx-tpl-toolbar">
              <div ref={searchWrapRef} className="omx-tpl-search-wrap">
                <IconSearchOutlineRegular size={14} className="omx-tpl-search-icon" aria-hidden="true" />
                <InputField
                  className="omx-tpl-search-input"
                  type="search"
                  data-modal-autofocus=""
                  aria-label={t('templatesSearchPlaceholder')}
                  placeholder={t('templatesSearchPlaceholder')}
                  value={query}
                  onChange={event => setQuery(event.target.value)}
                />
              </div>
              <div className="omx-tpl-chips" role="group" aria-label={t('templatesDialogTitle')}>
                <Button
                  size="xs"
                  variant={category === 'all' ? 'secondary' : 'ghost'}
                  className="omx-tpl-chip"
                  data-tpl-category="all"
                  aria-pressed={category === 'all'}
                  onClick={() => setCategory('all')}
                >
                  {t('templatesCategoryAll')}
                </Button>
                {BOT_TEMPLATE_CATEGORIES.map(cat => {
                  const active = category === cat.id
                  return (
                    <Button
                      key={cat.id}
                      size="xs"
                      variant={active ? 'secondary' : 'ghost'}
                      className="omx-tpl-chip"
                      data-tpl-category={cat.id}
                      aria-pressed={active}
                      onClick={() => setCategory(cat.id)}
                    >
                      {categoryLabel(cat, activeLang)}
                    </Button>
                  )
                })}
              </div>
            </div>

            <div className="omx-tpl-list" role="listbox" aria-label={t('templatesDialogTitle')}>
              {grouped.length === 0 ? (
                <div className="omx-tpl-empty" role="status">
                  <span className="omx-tpl-empty-text">{t('templatesEmptyTitle')}</span>
                  <Button size="xs" variant="outline" onClick={clearFilters}>
                    {t('templatesClearFilter')}
                  </Button>
                </div>
              ) : (
                grouped.map(({ cat, items }) => (
                  <div key={cat.id} className="omx-tpl-group">
                    <div className="omx-tpl-cat-heading">{categoryLabel(cat, activeLang)}</div>
                    {items.map(raw => {
                      const tpl = localizeTemplate(raw, activeLang)
                      const active = raw.id === selectedRaw?.id
                      const dna = parseAvatarShape(raw.avatar) ?? undefined
                      return (
                        <div
                          key={raw.id}
                          className="omx-tpl-row-shell"
                          data-selected={active ? 'true' : 'false'}
                          data-tpl-shell={raw.id}
                        >
                          <div
                            ref={el => {
                              if (el) rowRefs.current.set(raw.id, el)
                              else rowRefs.current.delete(raw.id)
                            }}
                            role="option"
                            tabIndex={active ? 0 : -1}
                            className="omx-tpl-row"
                            data-tpl-id={raw.id}
                            aria-selected={active}
                            onClick={() => {
                              setSelectedId(raw.id)
                              setMobileDetail(true)
                            }}
                            onDoubleClick={() => onSelectTemplate?.(raw)}
                          >
                            <span className="omx-bot-avatar-tile omx-tpl-avatar-tile" data-color={raw.color}>
                              <BotAvatar bot={templatePreviewBot(raw)} dna={dna} size={26} />
                            </span>
                            <span className="omx-tpl-row-text">
                              <span className="omx-tpl-row-name">{tpl.name}</span>
                              <span className="omx-tpl-row-line">{tpl.line}</span>
                            </span>
                          </div>
                          <Button
                            size="xs"
                            variant="outline"
                            className="omx-tpl-row-use"
                            tabIndex={active ? 0 : -1}
                            aria-label={`${t('templatesQuickUse')} ${tpl.name}`}
                            onClick={event => {
                              event.stopPropagation()
                              onSelectTemplate?.(raw)
                            }}
                          >
                            {t('templatesQuickUse')}
                          </Button>
                        </div>
                      )
                    })}
                  </div>
                ))
              )}
            </div>
          </div>

          <aside className="omx-tpl-detail-col" aria-label={selected?.name ?? t('templatesDialogTitle')}>
            <Button
              size="xs"
              variant="ghost"
              className="omx-tpl-back-btn"
              leadingIcon={
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M15 18l-6-6 6-6" />
                </svg>
              }
              onClick={() => setMobileDetail(false)}
            >
              {t('templatesBackToList')}
            </Button>

            {selected ? (
              <div className="omx-tpl-detail-inner">
                <div className="omx-tpl-detail-head" data-scrolled={detailScrolled ? 'true' : 'false'}>
                  <div className="omx-tpl-hero">
                    <span className="omx-bot-avatar-tile omx-tpl-hero-avatar" data-color={selectedRaw.color}>
                      <BotAvatar
                        bot={templatePreviewBot(selectedRaw)}
                        dna={parseAvatarShape(selectedRaw.avatar) ?? undefined}
                        size={36}
                      />
                    </span>
                    <div className="omx-tpl-hero-meta">
                      <div className="omx-tpl-hero-title-row">
                        <h3 className="omx-tpl-hero-title">{selected.name}</h3>
                        <Badge size="sm" variant="neutral">{selected.role}</Badge>
                      </div>
                      {selectedCategoryObj && (
                        <p className="omx-tpl-hero-category">{categoryLabel(selectedCategoryObj, activeLang)}</p>
                      )}
                    </div>
                  </div>
                  <p className="omx-tpl-hero-line">{selected.line}</p>
                  <div className="omx-tpl-hero-cta">
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={!selectedRaw}
                      onClick={() => selectedRaw && onSelectTemplate?.(selectedRaw)}
                    >
                      {t('templatesUseThis')}
                    </Button>
                  </div>
                </div>

                <div
                  ref={detailScrollRef}
                  className="omx-tpl-detail-scroll"
                  onScroll={event => setDetailScrolled(event.currentTarget.scrollTop > 0)}
                >
                  <div className="omx-tpl-mini-chat">
                    <div className="omx-tpl-mini-chat-head">
                      <span className="omx-bot-avatar-tile omx-tpl-mini-avatar" data-color={selectedRaw.color}>
                        <BotAvatar
                          bot={templatePreviewBot(selectedRaw)}
                          dna={parseAvatarShape(selectedRaw.avatar) ?? undefined}
                          size={14}
                        />
                      </span>
                      <strong className="omx-tpl-mini-name">{selected.name}</strong>
                      <span>{t('templatesInChatLabel')}</span>
                    </div>
                    {(selected.example ?? []).slice(0, 2).map((line, idx) => (
                      <p key={idx} className="omx-tpl-example-line">{line}</p>
                    ))}
                  </div>

                  <div className="omx-tpl-preview-block">
                    <span className="omx-tpl-section-label">{t('templatesFirstChatLabel')}</span>
                    <p className="omx-tpl-first-chat">{selected.firstChat}</p>
                  </div>

                  <div className="omx-tpl-preview-block">
                    <span className="omx-tpl-section-label">{t('templatesSummaryLabel')}</span>
                    <dl className="omx-tpl-spec-list">
                      <dt>{t('templatesWatches')}</dt>
                      <dd>{selected.watches}</dd>
                      <dt>{t('templatesDoes')}</dt>
                      <dd>{selected.does}</dd>
                      <dt>{t('templatesReports')}</dt>
                      <dd>{selected.reports}</dd>
                    </dl>
                  </div>

                  <p className="omx-tpl-readonly-note" role="note">
                    {t('templatesReadOnlyNotice')}
                  </p>
                </div>
              </div>
            ) : (
              <div className="omx-tpl-empty">
                <span className="omx-tpl-empty-text">{t('templatesEmptyTitle')}</span>
                <Button size="sm" variant="primary" onClick={() => onCreateBlank?.()}>
                  {t('templatesBlankCreate')}
                </Button>
              </div>
            )}
          </aside>
        </div>
      </div>
    </Modal>
  )
}
