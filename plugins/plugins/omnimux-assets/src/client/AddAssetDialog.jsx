import { useEffect, useMemo, useRef, useState } from 'react'
import { Badge, Button, DropdownSelect, IconButton, InputField, ModalDialog } from 'dsh-ui-kit'
import { ChevronDownIcon, ChevronRightIcon, CloseIcon, FileIcon, FolderIcon, PlusIcon } from './icons.jsx'
import { clampUtf16Safe } from './format.js'
import { ASSET_TYPE_KEYS, DEFAULT_LOCAL_CATEGORIES, resolveCategoryLabel } from './local-categories.js'

export { ASSET_TYPE_KEYS }
const ASSET_NAME_MAX = 40

/**
 * Create-asset sheet: name + type + description + path refs + optional tags.
 * @param {{
 *   t: (key: string) => string,
 *   busy: boolean,
 *   presetType?: string,
 *   categories?: any[],
 *   onCreateCategory?: (name: string) => Promise<{ ok: boolean, category?: any, error?: string }>,
 *   error?: string,
 *   onCancel: () => void,
 *   onPick: (kind: 'file' | 'directory') => Promise<string[]>,
 *   onSubmit: (payload: { name: string, type: string, description: string, tags: string[], files: { real_path: string }[] }) => void,
 * }} props
 */
export function AddAssetDialog({ t, busy, presetType = 'character', categories, onCreateCategory, error, onCancel, onPick, onSubmit }) {
  const nameRef = useRef(null)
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
  const validPreset = categoryList.some((row) => row?.id === presetType) || presetType === 'custom'
    ? presetType
    : (categoryList[0]?.id || 'character')
  const [name, setName] = useState('')
  const [type, setType] = useState(validPreset)
  const [description, setDescription] = useState('')
  const [tagsOpen, setTagsOpen] = useState(false)
  const [tagDraft, setTagDraft] = useState('')
  const [tags, setTags] = useState([])
  const [files, setFiles] = useState([])
  const [addingCat, setAddingCat] = useState(false)
  const [catDraft, setCatDraft] = useState('')
  const [catBusy, setCatBusy] = useState(false)
  const [catError, setCatError] = useState('')

  useEffect(() => {
    nameRef.current?.focus()
  }, [])

  const addTag = () => {
    const next = tagDraft.trim()
    if (!next) return
    if (tags.some((tag) => tag.toLowerCase() === next.toLowerCase())) {
      setTagDraft('')
      return
    }
    setTags([...tags, next])
    setTagDraft('')
  }

  const looksLikeFolder = (path) => typeof path === 'string' && /\/$/.test(path)
  const isFolderFile = (file) => file?.kind === 'directory' || looksLikeFolder(file?.real_path)
  const fileDisplayName = (path) => {
    const cleaned = String(path ?? '').replace(/\/+$/, '')
    const parts = cleaned.split(/[/\\]/)
    return parts[parts.length - 1] || cleaned
  }
  const stripExtForName = (path, isDirectory = looksLikeFolder(path)) => {
    const base = fileDisplayName(path)
    if (!base) return ''
    const raw = isDirectory
      ? base
      : (() => {
          const dot = base.lastIndexOf('.')
          return dot > 0 ? base.slice(0, dot) : base
        })()
    return clampUtf16Safe(raw.replace(/[/\\:\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').trim(), ASSET_NAME_MAX).trim()
  }

  const addPaths = (paths, pickedKind) => {
    const next = Array.isArray(paths) ? paths.filter((path) => typeof path === 'string' && path !== '') : []
    if (next.length === 0) return
    const firstIsDir = pickedKind === 'directory' || looksLikeFolder(next[0])
    setFiles((current) => {
      const seen = new Set(current.map((file) => file.real_path))
      const extra = []
      for (const path of next) {
        if (seen.has(path)) continue
        seen.add(path)
        const isDir = pickedKind === 'directory' || looksLikeFolder(path)
        extra.push({ real_path: path, kind: isDir ? 'directory' : 'file' })
      }
      return extra.length === 0 ? current : [...current, ...extra]
    })
    const autoName = stripExtForName(next[0], firstIsDir)
    if (autoName) {
      setName((current) => (current.trim() === '' ? autoName : current))
    }
  }
  const canSubmit = name.trim() !== '' && !busy
  const typeOptions = useMemo(() => {
    const opts = categoryList.map((row) => ({
      value: row.id,
      label: resolveCategoryLabel(row.id, categoryList, t),
    }))
    if (type === 'custom' && !opts.some((o) => o.value === 'custom')) {
      opts.push({ value: 'custom', label: t('type.custom') })
    }
    return opts
  }, [categoryList, t, type])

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
      open
      onClose={onCancel}
      title={t('add.title')}
      closeLabel={t('stage.close')}
      size="lg"
      footer={(
        <>
          <Button variant="outline" disabled={busy} onClick={onCancel}>
            {t('add.cancel')}
          </Button>
          <Button
            variant="primary"
            disabled={!canSubmit}
            loading={busy}
          onClick={() => {
            onSubmit({
              name: name.trim(),
              type,
              description,
              tags,
              files: files.map(({ real_path }) => ({ real_path })),
            })
          }}
        >
          {t('add.submit')}
        </Button>
        </>
      )}
    >
      <div className="omnimux-assets-form">
        <div className="omnimux-assets-name-row">
          <span className="omnimux-assets-at" aria-hidden="true">@</span>
          <InputField
            ref={nameRef}
            className="omnimux-assets-name-field"
            value={name}
            placeholder={t('add.namePlaceholder')}
            disabled={busy}
            onChange={(event) => { setName(event.target.value) }}
          />
        </div>
        <div className="omnimux-assets-type-row">
          <DropdownSelect
            value={type}
            options={typeOptions}
            aria-label={t('detail.type')}
            disabled={busy}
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
          <span className="omnimux-assets-type-sep" aria-hidden="true" />
          <InputField
            className="omnimux-assets-desc-field"
            value={description}
            placeholder={t('add.descriptionPlaceholder')}
            disabled={busy}
            onChange={(event) => { setDescription(event.target.value) }}
          />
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
        <div
          className="omnimux-assets-drop"
          onDragOver={(event) => { event.preventDefault() }}
          onDrop={(event) => {
            event.preventDefault()
            const dropped = Array.from(event.dataTransfer?.files ?? [])
            addPaths(dropped.map((file) => (typeof file.path === 'string' ? file.path : '')).filter(Boolean))
          }}
        >
          <FileIcon size={22} />
          {t('add.drop')}
          <div className="omnimux-assets-drop-actions">
            <Button variant="outline" size="sm" disabled={busy} onClick={() => { void onPick('file').then((paths) => addPaths(paths, 'file')) }}>
              {t('add.pickFiles')}
            </Button>
            <Button variant="outline" size="sm" disabled={busy} onClick={() => { void onPick('directory').then((paths) => addPaths(paths, 'directory')) }}>
              {t('add.pickFolders')}
            </Button>
          </div>
        </div>
        {files.length > 0 ? (
          <ul className="omnimux-assets-filelist">
            {files.map((file) => (
              <li key={file.real_path}>
                {isFolderFile(file) ? <FolderIcon size={14} /> : <FileIcon size={14} />}
                <span className="omnimux-assets-filelist-name" title={file.real_path}>{fileDisplayName(file.real_path)}</span>
                <IconButton
                  variant="ghost"
                  size="xs"
                  aria-label={t('mapping.remove')}
                  onClick={() => { setFiles((current) => current.filter((row) => row.real_path !== file.real_path)) }}
                >
                  <CloseIcon size={12} />
                </IconButton>
              </li>
            ))}
          </ul>
        ) : null}
        <div>
          <Button variant="ghost" size="sm" onClick={() => { setTagsOpen(!tagsOpen) }}>
            {tagsOpen ? <ChevronDownIcon size={14} /> : <ChevronRightIcon size={14} />}
            {' '}
            {t('add.tags')}
          </Button>
          {tagsOpen ? (
            <div>
              <div className="omnimux-assets-tags">
                {tags.map((tag) => (
                  <Badge key={tag} size="sm" shape="capsule" variant="neutral" className="omnimux-assets-tag">
                    {tag}
                    <IconButton
                      variant="ghost"
                      size="xs"
                      aria-label={t('mapping.remove')}
                      onClick={() => { setTags(tags.filter((item) => item !== tag)) }}
                    >
                      <CloseIcon size={12} />
                    </IconButton>
                  </Badge>
                ))}
              </div>
              <InputField
                value={tagDraft}
                placeholder={t('add.tagsPlaceholder')}
                disabled={busy}
                onChange={(event) => { setTagDraft(event.target.value) }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    addTag()
                  }
                }}
              />
            </div>
          ) : null}
        </div>
        {error ? <p className="omnimux-assets-error">{error}</p> : null}
      </div>
    </ModalDialog>
  )
}
