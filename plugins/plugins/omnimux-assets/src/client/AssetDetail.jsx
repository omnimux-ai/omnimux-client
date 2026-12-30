import { useEffect, useMemo, useState } from 'react'
import { Button, DropdownSelect, InputField, ModalDialog } from 'dsh-ui-kit'
import { PlusIcon } from './icons.jsx'
import { DEFAULT_LOCAL_CATEGORIES, resolveCategoryLabel } from './local-categories.js'

/**
 * Asset detail modal dialog: displays and edits asset metadata (name, type, description, citation)
 * without displaying related media files, adhering to shared UI kit standards.
 *
 * @param {{
 *   open?: boolean,
 *   t: (key: string) => string,
 *   asset: any,
 *   categories?: any[],
 *   onCreateCategory?: (name: string) => Promise<{ ok: boolean, category?: any, error?: string }>,
 *   busy: boolean,
 *   error?: string,
 *   onClose: () => void,
 *   onSave: (patch: { name: string, type: string, description: string }) => void,
 * }} props
 */
export function AssetDetail({ open = true, t, asset, categories, onCreateCategory, busy, error = '', onClose, onSave }) {
  const [extraCategories, setExtraCategories] = useState([])
  const categoryList = useMemo(() => {
    const base = Array.isArray(categories) && categories.length > 0 ? categories : DEFAULT_LOCAL_CATEGORIES
    if (extraCategories.length === 0) return base
    const seen = new Set(base.map((row) => row?.id))
    const merged = [...base]
    for (const row of extraCategories) {
      if (row?.id && !seen.has(row.id)) {
        seen.add(row.id)
        merged.push(row)
      }
    }
    return merged
  }, [categories, extraCategories])
  const [name, setName] = useState(asset?.name || '')
  const [type, setType] = useState(asset?.type || 'character')
  const [description, setDescription] = useState(asset?.description || '')
  const [addingCat, setAddingCat] = useState(false)
  const [catDraft, setCatDraft] = useState('')
  const [catBusy, setCatBusy] = useState(false)
  const [catError, setCatError] = useState('')

  useEffect(() => {
    if (asset) {
      setName(asset.name || '')
      setType(asset.type || 'character')
      setDescription(asset.description || '')
      setAddingCat(false)
      setCatDraft('')
      setCatError('')
    }
  }, [asset?.id, asset?.name, asset?.type, asset?.description])

  const typeOptions = useMemo(() => {
    const opts = categoryList.map((row) => ({
      value: row.id,
      label: resolveCategoryLabel(row.id, categoryList, t),
    }))
    if (type === 'custom' && !opts.some((row) => row.value === 'custom')) {
      opts.push({ value: 'custom', label: t('type.custom') })
    } else if (type && !opts.some((row) => row.value === type)) {
      opts.push({ value: type, label: resolveCategoryLabel(type, categoryList, t) })
    }
    return opts
  }, [categoryList, t, type])

  if (!asset) return null

  const canSave = name.trim() !== '' && !busy
  const typeLabel = resolveCategoryLabel(type, categoryList, t) || type
  const citePreview = asset.cite && asset.name === name.trim() && asset.type === type
    ? asset.cite
    : `@${typeLabel}/${name.trim() || asset.name}`

  const submitInlineCategory = async () => {
    if (!onCreateCategory || catBusy) return
    setCatBusy(true)
    setCatError('')
    try {
      const res = await onCreateCategory(catDraft)
      if (!res?.ok || !res?.category?.id) {
        setCatError(res?.error || t('customCategory.errorInvalid'))
        return
      }
      setExtraCategories((prev) => (prev.some((row) => row?.id === res.category.id) ? prev : [...prev, res.category]))
      setType(res.category.id)
      setCatDraft('')
      setAddingCat(false)
    } finally {
      setCatBusy(false)
    }
  }

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title={t('detail.title')}
      closeLabel={t('detail.close')}
      size="md"
      footer={(
        <>
          <Button variant="outline" disabled={busy} onClick={onClose}>
            {t('detail.cancel')}
          </Button>
          <Button
            variant="primary"
            disabled={!canSave}
            loading={busy}
            onClick={() => {
              onSave({ name: name.trim(), type, description })
            }}
          >
            {t('detail.save')}
          </Button>
        </>
      )}
    >
      <div className="omnimux-assets-detail-dialog-body">
        {error ? <p className="omnimux-assets-error" role="alert">{error}</p> : null}
        <div className="omnimux-assets-detail-field">
          <InputField
            label={t('detail.name')}
            value={name}
            disabled={busy}
            onChange={(event) => { setName(event.target.value) }}
          />
        </div>
        <div className="omnimux-assets-detail-field">
          <div className="omnimux-assets-detail-type-row">
            <DropdownSelect
              value={type}
              aria-label={t('detail.type')}
              disabled={busy}
              options={typeOptions}
              onChange={setType}
            />
            {onCreateCategory ? (
              <Button
                variant="ghost"
                size="sm"
                className="omnimux-assets-inline-cat-btn"
                leadingIcon={<PlusIcon size={12} />}
                disabled={busy || catBusy}
                onClick={() => {
                  setCatError('')
                  setAddingCat((prev) => !prev)
                }}
              >
                {t('local.nav.addCustom')}
              </Button>
            ) : null}
          </div>
          {addingCat && onCreateCategory ? (
            <div className="omnimux-assets-inline-cat-row">
              <InputField
                value={catDraft}
                placeholder={t('customCategory.namePlaceholder')}
                disabled={catBusy}
                onChange={(event) => { setCatDraft(event.target.value) }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    void submitInlineCategory()
                  }
                }}
              />
              <Button variant="primary" size="sm" loading={catBusy} onClick={() => { void submitInlineCategory() }}>
                {t('customCategory.createConfirm')}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={catBusy}
                onClick={() => {
                  setAddingCat(false)
                  setCatDraft('')
                  setCatError('')
                }}
              >
                {t('customCategory.cancel')}
              </Button>
              {catError ? <p className="omnimux-assets-error">{catError}</p> : null}
            </div>
          ) : null}
        </div>
        <div className="omnimux-assets-detail-field">
          <label>
            <div className="omnimux-assets-muted">{t('detail.description')}</div>
            <textarea
              className="omnimux-assets-textarea"
              value={description}
              rows={6}
              disabled={busy}
              onChange={(event) => { setDescription(event.target.value) }}
            />
          </label>
        </div>
        <div className="omnimux-assets-detail-field">
          <div className="omnimux-assets-muted">{t('detail.cite')}</div>
          <code className="omnimux-assets-cite">{citePreview}</code>
        </div>
      </div>
    </ModalDialog>
  )
}

export const AssetDetailDialog = AssetDetail
