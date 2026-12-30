import { useEffect, useMemo, useState } from 'react'
import { Badge, Button, InputField, ModalDialog } from 'dsh-ui-kit/controls'
import { IconAgentPresetOutlineRegular, IconSearchOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { parseAvatarShape } from '../avatar.js'
import {
  BOT_TEMPLATE_CATEGORIES,
  BOT_TEMPLATES,
  filterBotTemplates,
  isEnglishLang,
  localizeTemplate,
} from '../templates.js'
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
  existingBots = [],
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

  const filtered = useMemo(
    () => filterBotTemplates({ category, query, lang: activeLang }),
    [category, query, activeLang],
  )

  useEffect(() => {
    if (filtered.length > 0 && !filtered.some(item => item.id === selectedId)) {
      setSelectedId(filtered[0].id)
    }
  }, [filtered, selectedId])

  const selectedRaw = useMemo(
    () => filtered.find(item => item.id === selectedId) ?? filtered[0] ?? null,
    [filtered, selectedId],
  )
  const selected = selectedRaw ? localizeTemplate(selectedRaw, activeLang) : null

  const grouped = useMemo(() => {
    const groups = []
    for (const cat of BOT_TEMPLATE_CATEGORIES) {
      const items = filtered.filter(item => item.category === cat.id)
      if (items.length > 0) groups.push({ cat, items })
    }
    return groups
  }, [filtered])

  const existingNames = useMemo(
    () => new Set((existingBots ?? []).map(b => String(b?.name ?? '').trim().toLowerCase()).filter(Boolean)),
    [existingBots],
  )

  function clearFilters() {
    setCategory('all')
    setQuery('')
  }

  return (
    <ModalDialog
      open={open}
      size="lg"
      className="omx-tpl-dialog"
      contentClassName="omx-tpl-dialog-content"
      title={t('templatesDialogTitle')}
      titleIcon={<IconAgentPresetOutlineRegular size={16} />}
      onClose={onClose}
      closeLabel={t('close')}
      footer={
        <div className="omx-tpl-footer">
          <Button size="sm" variant="outline" onClick={() => onCreateBlank?.()}>
            {t('templatesBlankCreate')}
          </Button>
          <div className="omx-tpl-footer-right">
            <Button size="sm" variant="ghost" onClick={onClose}>
              {t('cancel')}
            </Button>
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
      }
    >
      <div className="omx-tpl-shell" data-drill={mobileDetail ? 'detail' : 'list'}>
        <div className="omx-tpl-list-col">
          <div className="omx-tpl-toolbar">
            <div className="omx-tpl-search-wrap">
              <IconSearchOutlineRegular size={14} className="omx-tpl-search-icon" aria-hidden="true" />
              <InputField
                className="omx-tpl-search-input"
                type="search"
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
                      <Button
                        key={raw.id}
                        size="sm"
                        variant="ghost"
                        role="option"
                        className="omx-tpl-row"
                        data-tpl-id={raw.id}
                        aria-selected={active}
                        onClick={() => {
                          setSelectedId(raw.id)
                          setMobileDetail(true)
                        }}
                      >
                        <span className="omx-tpl-row-inner">
                          <span className="omx-bot-avatar-tile omx-tpl-avatar-tile" data-color={raw.color}>
                            <BotAvatar bot={templatePreviewBot(raw)} dna={dna} size={28} />
                          </span>
                          <span className="omx-tpl-row-text">
                            <span className="omx-tpl-row-head">
                              <span className="omx-tpl-row-name">{tpl.name}</span>
                              <Badge size="sm" variant="neutral">{tpl.role}</Badge>
                            </span>
                            <span className="omx-tpl-row-line">{tpl.line}</span>
                          </span>
                        </span>
                      </Button>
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
            <div className="omx-tpl-detail-body">
              <div className="omx-tpl-hero">
                <span className="omx-bot-avatar-tile omx-tpl-hero-avatar" data-color={selectedRaw.color}>
                  <BotAvatar
                    bot={templatePreviewBot(selectedRaw)}
                    dna={parseAvatarShape(selectedRaw.avatar) ?? undefined}
                    size={38}
                  />
                </span>
                <div className="omx-tpl-hero-meta">
                  <div className="omx-tpl-hero-title-row">
                    <h3 className="omx-tpl-hero-title">{selected.name}</h3>
                    <Badge size="sm" variant="neutral">{selected.role}</Badge>
                  </div>
                  <p className="omx-tpl-hero-line">{selected.line}</p>
                </div>
              </div>

              <dl className="omx-tpl-spec-list">
                <dt>{t('templatesWatches')}</dt>
                <dd>{selected.watches}</dd>
                <dt>{t('templatesDoes')}</dt>
                <dd>{selected.does}</dd>
                <dt>{t('templatesReports')}</dt>
                <dd>{selected.reports}</dd>
              </dl>

              <div className="omx-tpl-preview-block">
                <span className="omx-tpl-section-label">{t('templatesExampleLabel')}</span>
                <div className="omx-tpl-example">
                  {(selected.example ?? []).slice(0, 2).map((line, idx) => (
                    <p key={idx} className="omx-tpl-example-line">{line}</p>
                  ))}
                </div>
              </div>

              <div className="omx-tpl-preview-block">
                <span className="omx-tpl-section-label">{t('templatesFirstChatLabel')}</span>
                <p className="omx-tpl-first-chat">{selected.firstChat}</p>
              </div>

              <p className="omx-tpl-readonly-note" role="note">
                {t('templatesReadOnlyNotice')}
              </p>

              {existingNames.has(String(selected.name).trim().toLowerCase()) && (
                <p className="omx-bot-caption">
                  {t('duplicateBotNameHint', { name: selected.name })}
                </p>
              )}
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
    </ModalDialog>
  )
}
