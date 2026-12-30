/**
 * Lightweight built-in Bot templates browser modal.
 * Copyright (C) OmniMux contributors — Licensed under AGPL-3.0-or-later.
 */
import { useMemo, useState } from 'react'
import { Button, ModalDialog } from 'dsh-ui-kit/controls'
import { BotAvatar } from './avatar-art.jsx'
import { BOT_TEMPLATES, BOT_TEMPLATE_CATEGORIES } from './bot-templates.js'

function pickLang(entry, t) {
  // Detect English locale cleanly without requiring extra props
  const label = t('createBot')
  return label === 'New bot' ? entry.en : entry.zh
}

export function BotTemplatesModal({ open, onClose, onApply, t }) {
  const [category, setCategory] = useState('all')
  const [selectedId, setSelectedId] = useState(BOT_TEMPLATES[0].id)

  const visible = useMemo(() => {
    if (category === 'all') return BOT_TEMPLATES
    return BOT_TEMPLATES.filter(item => item.category === category)
  }, [category])

  const selected = useMemo(
    () => visible.find(item => item.id === selectedId) ?? visible[0] ?? BOT_TEMPLATES[0],
    [visible, selectedId],
  )
  const selectedCopy = pickLang(selected, t)

  return (
    <ModalDialog
      open={open}
      size="lg"
      className="omx-templates-dialog"
      title={t('templatesTitle')}
      onClose={onClose}
      closeLabel={t('close')}
      footer={(
        <div className="omx-bot-form-actions">
          <Button type="button" variant="outline" onClick={onClose}>{t('cancel')}</Button>
          <Button
            type="button"
            variant="primary"
            onClick={() => {
              onApply?.({
                id: selected.id,
                name: selectedCopy.name,
                role: selectedCopy.role,
                instructions: selectedCopy.instructions,
                color: selected.color,
                dna: { ...selected.dna },
              })
            }}
          >
            {t('useTemplate')}
          </Button>
        </div>
      )}
    >
      <div className="omx-templates-cats" role="group" aria-label={t('templatesCategories')}>
        {BOT_TEMPLATE_CATEGORIES.map(cat => (
          <Button
            key={cat.id}
            type="button"
            size="xs"
            variant="ghost"
            className="omx-templates-cat-pill"
            aria-pressed={category === cat.id}
            onClick={() => {
              setCategory(cat.id)
              const first = cat.id === 'all' ? BOT_TEMPLATES[0] : BOT_TEMPLATES.find(item => item.category === cat.id)
              if (first) setSelectedId(first.id)
            }}
          >
            {t(cat.labelKey)}
          </Button>
        ))}
      </div>

      <div className="omx-templates-body">
        <div className="omx-templates-list" role="listbox" aria-label={t('templatesTitle')}>
          {visible.map(item => {
            const copy = pickLang(item, t)
            const active = selected.id === item.id
            return (
              <Button
                key={item.id}
                type="button"
                variant="ghost"
                staticScale
                role="option"
                aria-selected={active}
                className="omx-templates-item"
                onClick={() => setSelectedId(item.id)}
              >
                <BotAvatar bot={{ color: item.color }} dna={item.dna} size={30} className="omx-templates-item-av" />
                <span className="omx-templates-item-copy">
                  <span className="omx-templates-item-name">{copy.name}</span>
                  <span className="omx-templates-item-summary">{copy.summary}</span>
                </span>
              </Button>
            )
          })}
        </div>

        <div className="omx-templates-detail">
          <div className="omx-templates-detail-head">
            <BotAvatar bot={{ color: selected.color }} dna={selected.dna} size={46} className="omx-templates-detail-av" />
            <div className="omx-templates-detail-meta">
              <h3 className="omx-templates-detail-name">{selectedCopy.name}</h3>
              <span className="omx-bot-caption">{selectedCopy.role}</span>
            </div>
          </div>
          <p className="omx-templates-detail-desc">{selectedCopy.instructions}</p>
          <div className="omx-templates-sample">
            <span className="omx-bot-field-label">{t('templateSampleOutput')}</span>
            <p className="omx-templates-sample-text">{selectedCopy.sample}</p>
          </div>
        </div>
      </div>
    </ModalDialog>
  )
}
