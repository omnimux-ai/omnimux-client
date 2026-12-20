import { useEffect, useId, useState } from 'react'
import { Button, ConfirmModal, DropdownSelect, EmptyState, InputField, ModalDialog } from 'dsh-ui-kit'
import { api } from '../api.js'
import { findNonEnglishKeywords, parseKeywordLines } from './auto-utils.js'

export function KeywordDictModal({
  open,
  onClose,
  dicts = [],
  onChanged,
  notify,
  t,
}) {
  const baseId = useId()
  const [editingId, setEditingId] = useState(null)
  const [name, setName] = useState('')
  const [category, setCategory] = useState('warmup_keyword')
  const [keywordsText, setKeywordsText] = useState('')
  const [busy, setBusy] = useState(false)
  const [errorMsg, setErrorMsg] = useState('')
  const [deleteTarget, setDeleteTarget] = useState(null)

  useEffect(() => {
    if (!open) return
    setEditingId(null)
    setName('')
    setCategory('warmup_keyword')
    setKeywordsText('')
    setErrorMsg('')
  }, [open])

  const parsedKeywords = parseKeywordLines(keywordsText)
  const nonEnglish = category === 'warmup_keyword' ? findNonEnglishKeywords(parsedKeywords) : []

  const startEdit = (dict) => {
    setEditingId(dict.id)
    setName(dict.name || '')
    setCategory(dict.category || 'warmup_keyword')
    setKeywordsText((dict.keywords || []).join('\n'))
    setErrorMsg('')
  }

  const resetForm = () => {
    setEditingId(null)
    setName('')
    setCategory('warmup_keyword')
    setKeywordsText('')
    setErrorMsg('')
  }

  const handleSave = async () => {
    if (!name.trim()) {
      setErrorMsg(t('autoDictNameLabel'))
      return
    }
    if (parsedKeywords.length > 500) {
      setErrorMsg(t('autoDictCountText').replace('{n}', String(parsedKeywords.length)))
      return
    }
    setBusy(true)
    setErrorMsg('')
    try {
      if (editingId) {
        await api.updateAutoDict(editingId, {
          name: name.trim(),
          category,
          keywords: parsedKeywords,
        })
      } else {
        await api.createAutoDict({
          name: name.trim(),
          category,
          keywords: parsedKeywords,
        })
      }
      resetForm()
      await onChanged?.()
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('errorOperation')
      setErrorMsg(msg)
      notify?.(msg, true)
    } finally {
      setBusy(false)
    }
  }

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return
    setBusy(true)
    setErrorMsg('')
    try {
      await api.deleteAutoDict(deleteTarget.id, true)
      if (editingId === deleteTarget.id) resetForm()
      setDeleteTarget(null)
      await onChanged?.()
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('errorOperation')
      setErrorMsg(msg)
      notify?.(msg, true)
      setDeleteTarget(null)
    } finally {
      setBusy(false)
    }
  }

  const categoryOptions = [
    { value: 'warmup_keyword', label: t('autoDictCatWarmup') },
    { value: 'comment_copy', label: t('autoDictCatComment') },
    { value: 'general', label: t('autoDictCatGeneral') },
  ]

  return (
    <>
      <ModalDialog
        open={open}
        onClose={onClose}
        title={t('autoDictModalTitle')}
        size="lg"
        footer={
          <div className="omnimux-social-auto-actions-row">
            {editingId && (
              <Button variant="ghost" size="sm" disabled={busy} onClick={resetForm}>
                {t('autoDictNewBtn')}
              </Button>
            )}
            <Button variant="secondary" size="sm" disabled={busy} onClick={onClose}>
              {t('close')}
            </Button>
            <Button variant="primary" size="sm" loading={busy} onClick={() => void handleSave()}>
              {t('autoDictSaveBtn')}
            </Button>
          </div>
        }
      >
        <div className="omnimux-social-auto-wrap">
          {errorMsg && (
            <div className="omnimux-social-auto-callout" data-tone="error" role="alert">
              {errorMsg}
            </div>
          )}

          {dicts.length === 0 ? (
            <EmptyState title={t('autoDictEmpty')} />
          ) : (
            <div className="omnimux-social-auto-dict-list">
              {dicts.map((dict) => (
                <div key={dict.id} className="omnimux-social-auto-dict-row" data-dict-id={dict.id}>
                  <div className="omnimux-social-auto-dict-meta">
                    <span className="omnimux-social-auto-dict-name">{dict.name}</span>
                    <span className="omnimux-social-auto-mono">
                      {t('autoDictCountText').replace('{n}', String((dict.keywords || []).length))}
                    </span>
                  </div>
                  <div className="omnimux-social-auto-row-actions">
                    <Button variant="secondary" size="xs" disabled={busy} onClick={() => startEdit(dict)}>
                      {t('autoDictEditBtn')}
                    </Button>
                    <Button variant="ghost" size="xs" disabled={busy} onClick={() => setDeleteTarget(dict)}>
                      {t('autoDictDeleteBtn')}
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="omnimux-social-auto-form-grid">
            <div className="omnimux-social-field-group">
              <label className="omnimux-social-field-label" htmlFor={`${baseId}-dict-name`}>
                {t('autoDictNameLabel')}
              </label>
              <InputField
                id={`${baseId}-dict-name`}
                value={name}
                placeholder={t('autoDictNamePlaceholder')}
                disabled={busy}
                onChange={(e) => setName(e.target.value)}
                aria-label={t('autoDictNameLabel')}
              />
            </div>
            <div className="omnimux-social-field-group">
              <label className="omnimux-social-field-label">{t('autoDictCategoryLabel')}</label>
              <DropdownSelect
                aria-label={t('autoDictCategoryLabel')}
                value={category}
                options={categoryOptions}
                onChange={setCategory}
              />
            </div>
          </div>

          <div className="omnimux-social-field-group">
            <div className="omnimux-social-auto-slider-head">
              <label className="omnimux-social-field-label" htmlFor={`${baseId}-dict-kw`}>
                {t('autoDictKeywordsLabel')}
              </label>
              <span>{t('autoDictCountText').replace('{n}', String(parsedKeywords.length))}</span>
            </div>
            <textarea
              id={`${baseId}-dict-kw`}
              className="omnimux-social-auto-textarea"
              value={keywordsText}
              disabled={busy}
              placeholder={t('autoDictKeywordsPlaceholder')}
              onChange={(e) => setKeywordsText(e.target.value)}
            />
            {nonEnglish.length > 0 && (
              <div className="omnimux-social-auto-callout" data-tone="warn" role="status">
                {t('autoWarmupNonEnglishWarn')}
              </div>
            )}
          </div>
        </div>
      </ModalDialog>

      <ConfirmModal
        open={Boolean(deleteTarget)}
        title={t('autoDictDeleteTitle')}
        message={t('autoDictDeleteDesc').replace('{name}', deleteTarget?.name || '')}
        confirmLabel={t('autoDictDeleteBtn')}
        confirmVariant="danger"
        onConfirm={() => void handleConfirmDelete()}
        onClose={() => setDeleteTarget(null)}
      />
    </>
  )
}
