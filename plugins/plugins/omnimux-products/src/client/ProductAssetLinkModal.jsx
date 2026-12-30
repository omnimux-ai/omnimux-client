import { useCallback, useEffect, useMemo, useState } from 'react'
import { Badge, Button, EmptyState, ModalDialog, SearchField } from 'dsh-ui-kit'
import { assetRefKeyOf, bucketOf, extOf, inferMediaKind } from '../media-types.js'
import { assetLibraryPreviewUrl, fetchAssetLibrary, listAssetLibraryFiles } from './api.js'
import { AudioIcon, BackIcon, CheckIcon, ChevronRightIcon, FileIcon, FolderIcon, TextFileIcon, VideoIcon } from './icons.jsx'

const ASSET_CATEGORIES = Object.freeze([
  { id: 'all', labelKey: 'assetPicker.catAll' },
  { id: 'character', labelKey: 'assetPicker.catCharacter' },
  { id: 'scene', labelKey: 'assetPicker.catScene' },
  { id: 'prop', labelKey: 'assetPicker.catProp' },
  { id: 'material', labelKey: 'assetPicker.catMaterial' },
  { id: 'style', labelKey: 'assetPicker.catStyle' },
  { id: 'audio', labelKey: 'assetPicker.catAudio' },
  { id: 'costume', labelKey: 'assetPicker.catCostume' },
  { id: 'pose', labelKey: 'assetPicker.catPose' },
  { id: 'accessory', labelKey: 'assetPicker.catAccessory' },
  { id: 'furniture', labelKey: 'assetPicker.catFurniture' },
  { id: 'animal', labelKey: 'assetPicker.catAnimal' },
  { id: 'lighting', labelKey: 'assetPicker.catLighting' },
  { id: 'knowledge', labelKey: 'assetPicker.catKnowledge' },
])

const TYPE_LABEL_KEY = Object.freeze({
  character: 'assetPicker.catCharacter',
  scene: 'assetPicker.catScene',
  prop: 'assetPicker.catProp',
  material: 'assetPicker.catMaterial',
  style: 'assetPicker.catStyle',
  audio: 'assetPicker.catAudio',
  costume: 'assetPicker.catCostume',
  pose: 'assetPicker.catPose',
  accessory: 'assetPicker.catAccessory',
  furniture: 'assetPicker.catFurniture',
  animal: 'assetPicker.catAnimal',
  lighting: 'assetPicker.catLighting',
  knowledge: 'assetPicker.catKnowledge',
  custom: 'assetPicker.catCustom',
})

function formatSize(bytes) {
  const n = Number(bytes)
  if (!Number.isFinite(n) || n <= 0) return ''
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}

function PickerThumb({ kind, src }) {
  const [broken, setBroken] = useState(false)
  useEffect(() => { setBroken(false) }, [src])
  if (kind === 'image' && src && !broken) {
    return (
      <img
        className="omnimux-products-asset-picker-thumb-img"
        src={src}
        alt=""
        loading="lazy"
        onError={() => setBroken(true)}
      />
    )
  }
  return (
    <span className="omnimux-products-asset-picker-thumb-icon" aria-hidden="true">
      {kind === 'directory' ? <FolderIcon size={18} />
        : kind === 'video' ? <VideoIcon size={18} />
        : kind === 'audio' ? <AudioIcon size={18} />
        : kind === 'text' ? <TextFileIcon size={18} />
        : <FileIcon size={18} />}
    </span>
  )
}

/**
 * Modal picker for linking existing local Asset Library items (whole asset,
 * individual file/folder, or nested folder child) as live reference indexes.
 */
export function ProductAssetLinkModal(props) {
  const {
    open,
    t,
    existingMedia = [],
    onClose,
    onConfirm,
    loadAssets = fetchAssetLibrary,
    loadFolderEntries = listAssetLibraryFiles,
  } = props

  const [assets, setAssets] = useState([])
  const [serverCategories, setServerCategories] = useState([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [category, setCategory] = useState('all')
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState(() => new Map())
  const [reloadNonce, setReloadNonce] = useState(0)

  // Drill-down stack: null = top-level assets; { asset, file?, subPath } = inside asset/folder.
  const [drill, setDrill] = useState(null)
  const [drillEntries, setDrillEntries] = useState([])
  const [drillLoading, setDrillLoading] = useState(false)
  const [drillError, setDrillError] = useState('')

  const alreadyKeys = useMemo(() => {
    const keys = new Set()
    for (const row of Array.isArray(existingMedia) ? existingMedia : []) {
      if (row?.source === 'asset-ref' && row?.asset_ref) {
        const key = assetRefKeyOf(row.asset_ref)
        if (key) keys.add(key)
      }
    }
    return keys
  }, [existingMedia])

  useEffect(() => {
    if (!open) return undefined
    setCategory('all')
    setQuery('')
    setSelected(new Map())
    setDrill(null)
    setDrillEntries([])
    setDrillError('')
    let cancelled = false
    setLoading(true)
    setError('')
    Promise.resolve()
      .then(() => loadAssets())
      .then((res) => {
        if (cancelled) return
        if (res?.ok && Array.isArray(res.body?.assets)) {
          setAssets(res.body.assets)
          setServerCategories(Array.isArray(res.body?.categories) ? res.body.categories : [])
        } else if (Array.isArray(res)) {
          setAssets(res)
          setServerCategories([])
        } else {
          setAssets([])
          setServerCategories([])
          setError(res?.body?.message || res?.body?.error || t('assetPicker.loadFailed'))
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setAssets([])
          setError(err instanceof Error ? err.message : t('assetPicker.loadFailed'))
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => { cancelled = true }
  }, [open, reloadNonce, loadAssets, t])

  useEffect(() => {
    if (!open || !drill || !drill.file) return undefined
    let cancelled = false
    setDrillLoading(true)
    setDrillError('')
    Promise.resolve()
      .then(() => loadFolderEntries(drill.asset.id, drill.file.id, drill.subPath || ''))
      .then((res) => {
        if (cancelled) return
        if (res?.ok && Array.isArray(res.body?.entries)) {
          setDrillEntries(res.body.entries)
        } else {
          setDrillEntries([])
          setDrillError(res?.body?.message || res?.body?.error || t('previewModal.folderLoadFailed'))
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setDrillEntries([])
          setDrillError(err instanceof Error ? err.message : t('previewModal.folderLoadFailed'))
        }
      })
      .finally(() => {
        if (!cancelled) setDrillLoading(false)
      })
    return () => { cancelled = true }
  }, [open, drill, loadFolderEntries, t])

  const filteredAssets = useMemo(() => {
    const kw = query.trim().toLowerCase()
    return assets.filter((asset) => {
      if (!asset || !asset.id) return false
      if (category !== 'all' && asset.type !== category) return false
      if (!kw) return true
      const fileNames = (Array.isArray(asset.files) ? asset.files : []).map((f) => f?.original_name || '').join(' ')
      const tags = (Array.isArray(asset.tags) ? asset.tags : []).join(' ')
      const hay = `${asset.name || ''} ${asset.description || ''} ${tags} ${fileNames}`.toLowerCase()
      return hay.includes(kw)
    })
  }, [assets, category, query])

  const isEn = t('assetPicker.catAll') === 'All'

  const categoryTabs = useMemo(() => {
    if (serverCategories.length === 0) return ASSET_CATEGORIES
    return [
      { id: 'all', labelKey: 'assetPicker.catAll', label: t('assetPicker.catAll') },
      ...serverCategories.map((cat) => {
        const key = Object.hasOwn(TYPE_LABEL_KEY, cat.id) ? TYPE_LABEL_KEY[cat.id] : ''
        const translated = key ? t(key) : ''
        const localizedFallback = isEn ? (cat.en || cat.zh || cat.id) : (cat.zh || cat.en || cat.id)
        const label = cat.kind === 'custom'
          ? (cat.name || cat.zh || cat.id)
          : (translated && translated !== key ? translated : localizedFallback)
        return { id: cat.id, label }
      }),
    ]
  }, [serverCategories, t, isEn])

  const labelForType = useCallback((typeId) => {
    const serverMatch = serverCategories.find((cat) => cat.id === typeId)
    if (serverMatch?.kind === 'custom') return serverMatch.name || serverMatch.zh || typeId
    const key = Object.hasOwn(TYPE_LABEL_KEY, typeId) ? TYPE_LABEL_KEY[typeId] : ''
    if (key) {
      const translated = t(key)
      if (translated && translated !== key) return translated
    }
    if (serverMatch) return isEn ? (serverMatch.en || serverMatch.zh || typeId) : (serverMatch.zh || serverMatch.en || typeId)
    return t('assetPicker.catCustom')
  }, [serverCategories, t, isEn])

  const toggleSelection = useCallback((entry) => {
    const key = assetRefKeyOf(entry.asset_ref)
    if (!key || alreadyKeys.has(key)) return
    setSelected((prev) => {
      const next = new Map(prev)
      if (next.has(key)) next.delete(key)
      else next.set(key, entry)
      return next
    })
  }, [alreadyKeys])

  const handleConfirm = () => {
    const picked = [...selected.values()]
    if (picked.length === 0) return
    onConfirm?.(picked)
    onClose?.()
  }

  const handleDrillBack = () => {
    if (!drill) return
    if (!drill.file) {
      setDrill(null)
      return
    }
    const parts = String(drill.subPath || '').split('/').filter(Boolean)
    if (parts.length > 0) {
      setDrill({ asset: drill.asset, file: drill.file, subPath: parts.slice(0, -1).join('/') })
      return
    }
    const files = Array.isArray(drill.asset.files) ? drill.asset.files : []
    if (files.length > 1) {
      setDrill({ asset: drill.asset, file: null, subPath: '' })
    } else {
      setDrill(null)
    }
  }

  const openAssetContents = (asset) => {
    const files = Array.isArray(asset.files) ? asset.files : []
    if (files.length === 1 && (files[0].kind === 'directory' || files[0].is_dir === true)) {
      setDrill({ asset, file: files[0], subPath: '' })
      return
    }
    setDrill({ asset, file: null, subPath: '' })
  }

  const footer = (
    <div className="omnimux-products-asset-picker-footer">
      <span className="omnimux-products-asset-picker-count">
        {t('assetPicker.selectedCount').replace('{n}', String(selected.size))}
      </span>
      <div className="omnimux-products-asset-picker-footer-actions">
        <Button variant="ghost" size="sm" onClick={onClose}>
          {t('assetPicker.cancel')}
        </Button>
        <Button
          variant="primary"
          size="sm"
          disabled={selected.size === 0}
          onClick={handleConfirm}
        >
          {t('assetPicker.confirm')}
        </Button>
      </div>
    </div>
  )

  const renderTopLevel = () => {
    if (loading) return <p className="omnimux-products-asset-picker-status">{t('assetPicker.loading')}</p>
    if (error) {
      return (
        <div className="omnimux-products-asset-picker-error">
          <p>{error}</p>
          <Button variant="outline" size="sm" onClick={() => setReloadNonce((n) => n + 1)}>
            {t('assetPicker.retry')}
          </Button>
        </div>
      )
    }
    if (filteredAssets.length === 0) {
      return (
        <EmptyState
          compact
          title={query.trim() ? t('assetPicker.emptySearch') : t('assetPicker.empty')}
        />
      )
    }
    return (
      <div className="omnimux-products-asset-picker-list">
        {filteredAssets.map((asset) => {
          const files = Array.isArray(asset.files) ? asset.files : []
          const single = files.length === 1 ? files[0] : null
          const isFolderPack = files.length > 1 || (single && (single.kind === 'directory' || single.is_dir === true))
          const kind = isFolderPack ? 'directory' : (single ? inferMediaKind(single) : 'other')
          const thumbSrc = (kind === 'image' && single?.id) ? assetLibraryPreviewUrl(asset.id, single.id) : ''
          const entry = {
            source: 'asset-ref',
            status: 'linked',
            asset_ref: {
              asset_id: asset.id,
              asset_name: asset.name,
              asset_type: asset.type || 'custom',
              asset_cite: asset.cite || '',
              ...(single?.id ? { resolved_file_id: single.id } : {}),
            },
            original_name: asset.name,
            kind,
            is_dir: isFolderPack,
            size: single && !isFolderPack ? (Number(single.size) || null) : null,
            ...(isFolderPack ? { entries_count: files.length > 1 ? files.length : undefined } : {}),
          }
          const key = assetRefKeyOf(entry.asset_ref)
          const already = alreadyKeys.has(key)
          const isSelected = selected.has(key)
          const canDrill = files.length > 1 || (single && (single.kind === 'directory' || single.is_dir === true))
          const catLabel = labelForType(asset.type)

          return (
            <div
              key={asset.id}
              className={`omnimux-products-asset-picker-row${isSelected ? ' is-selected' : ''}${already ? ' is-linked' : ''}`}
              role="checkbox"
              tabIndex={already ? -1 : 0}
              aria-checked={isSelected || already}
              aria-disabled={already}
              onClick={() => toggleSelection(entry)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  toggleSelection(entry)
                }
              }}
            >
              <span className="omnimux-products-asset-picker-check" aria-hidden="true">
                {isSelected || already ? <CheckIcon size={12} /> : null}
              </span>
              <div className="omnimux-products-asset-picker-thumb">
                <PickerThumb kind={kind} src={thumbSrc} />
              </div>
              <div className="omnimux-products-asset-picker-info">
                <div className="omnimux-products-asset-picker-name-line">
                  <span className="omnimux-products-asset-picker-name" title={asset.name}>{asset.name}</span>
                  <Badge size="sm" shape="capsule" variant="neutral">{catLabel}</Badge>
                  {already ? (
                    <Badge size="sm" shape="capsule" variant="neutral">{t('assetPicker.alreadyLinked')}</Badge>
                  ) : null}
                </div>
                <span className="omnimux-products-asset-picker-meta">
                  {t('assetPicker.fileCount').replace('{n}', String(files.length))}
                </span>
              </div>
              {canDrill ? (
                <Button
                  variant="outline"
                  size="xs"
                  trailingIcon={<ChevronRightIcon size={12} />}
                  onClick={(e) => {
                    e.stopPropagation()
                    openAssetContents(asset)
                  }}
                >
                  {t('assetPicker.openFolder')}
                </Button>
              ) : null}
            </div>
          )
        })}
      </div>
    )
  }

  const renderDrill = () => {
    const asset = drill.asset
    const crumbLabel = [asset.name, drill.file?.original_name, ...(drill.subPath ? drill.subPath.split('/') : [])]
      .filter(Boolean)
      .join(' / ')

    const renderFileList = (rows, isFolderEntries) => {
      if (drillLoading) return <p className="omnimux-products-asset-picker-status">{t('assetPicker.loading')}</p>
      if (drillError) return <p className="omnimux-products-asset-picker-error">{drillError}</p>
      if (rows.length === 0) return <EmptyState compact title={t('previewModal.emptyFolder')} />
      return (
        <div className="omnimux-products-asset-picker-list">
          {rows.map((row) => {
            const isDir = isFolderEntries ? Boolean(row.is_dir) : (row.kind === 'directory' || row.is_dir === true)
            const displayName = isFolderEntries ? row.name : (row.original_name || row.name || row.id)
            const kind = isDir ? 'directory' : (isFolderEntries ? bucketOf(extOf(displayName)) : inferMediaKind(row))
            const fileId = isFolderEntries ? drill.file.id : row.id
            const subPath = isFolderEntries ? (row.relative_path || [drill.subPath, row.name].filter(Boolean).join('/')) : ''
            const thumbSrc = kind === 'image' ? assetLibraryPreviewUrl(asset.id, fileId, subPath) : ''
            const entry = {
              source: 'asset-ref',
              status: 'linked',
              asset_ref: {
                asset_id: asset.id,
                file_id: fileId,
                ...(subPath ? { sub_path: subPath } : {}),
                asset_name: asset.name,
                asset_type: asset.type || 'custom',
                asset_cite: asset.cite || '',
              },
              original_name: displayName,
              kind,
              is_dir: isDir,
              size: isDir ? null : (Number(row.size) || null),
            }
            const key = assetRefKeyOf(entry.asset_ref)
            const already = alreadyKeys.has(key)
            const isSelected = selected.has(key)

            return (
              <div
                key={key}
                className={`omnimux-products-asset-picker-row${isSelected ? ' is-selected' : ''}${already ? ' is-linked' : ''}`}
                role="checkbox"
                tabIndex={already ? -1 : 0}
                aria-checked={isSelected || already}
                aria-disabled={already}
                onClick={() => toggleSelection(entry)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    toggleSelection(entry)
                  }
                }}
              >
                <span className="omnimux-products-asset-picker-check" aria-hidden="true">
                  {isSelected || already ? <CheckIcon size={12} /> : null}
                </span>
                <div className="omnimux-products-asset-picker-thumb">
                  <PickerThumb kind={kind} src={thumbSrc} />
                </div>
                <div className="omnimux-products-asset-picker-info">
                  <div className="omnimux-products-asset-picker-name-line">
                    <span className="omnimux-products-asset-picker-name" title={displayName}>{displayName}</span>
                    {already ? (
                      <Badge size="sm" shape="capsule" variant="neutral">{t('assetPicker.alreadyLinked')}</Badge>
                    ) : null}
                  </div>
                  <span className="omnimux-products-asset-picker-meta">
                    {isDir ? t('media.kindFolder') : formatSize(row.size)}
                  </span>
                </div>
                {isDir ? (
                  <Button
                    variant="outline"
                    size="xs"
                    trailingIcon={<ChevronRightIcon size={12} />}
                    onClick={(e) => {
                      e.stopPropagation()
                      setDrill({
                        asset,
                        file: isFolderEntries ? drill.file : row,
                        subPath: isFolderEntries ? subPath : '',
                      })
                    }}
                  >
                    {t('assetPicker.openFolder')}
                  </Button>
                ) : null}
              </div>
            )
          })}
        </div>
      )
    }

    return (
      <div className="omnimux-products-asset-picker-drill">
        <div className="omnimux-products-asset-picker-crumb">
          <Button variant="ghost" size="xs" leadingIcon={<BackIcon size={12} />} onClick={handleDrillBack}>
            {t('assetPicker.back')}
          </Button>
          <span className="omnimux-products-asset-picker-crumb-text" title={crumbLabel}>{crumbLabel}</span>
        </div>
        {drill.file
          ? renderFileList(drillEntries, true)
          : renderFileList(Array.isArray(asset.files) ? asset.files : [], false)}
      </div>
    )
  }

  return (
    <ModalDialog
      open={Boolean(open)}
      onClose={onClose}
      title={t('assetPicker.title')}
      closeLabel={t('assetPicker.close')}
      size="lg"
      className="omnimux-products-asset-picker-modal"
      footer={footer}
    >
      <div className="omnimux-products-asset-picker-body">
        {!drill ? (
          <div className="omnimux-products-asset-picker-toolbar">
            <div className="omnimux-products-asset-picker-chips" role="group" aria-label={t('assetPicker.title')}>
              {categoryTabs.map((cat) => (
                <Button
                  key={cat.id}
                  variant="ghost"
                  size="xs"
                  className={`omnimux-products-asset-picker-chip${category === cat.id ? ' is-active' : ''}`}
                  aria-pressed={category === cat.id}
                  onClick={() => setCategory(cat.id)}
                >
                  {cat.label || t(cat.labelKey)}
                </Button>
              ))}
            </div>
            <div className="omnimux-products-asset-picker-search-row">
              <SearchField
                value={query}
                placeholder={t('assetPicker.searchPlaceholder')}
                onValueChange={setQuery}
                onClear={() => setQuery('')}
                stretch
              />
            </div>
          </div>
        ) : null}
        <div className="omnimux-products-asset-picker-scroll">
          {drill ? renderDrill() : renderTopLevel()}
        </div>
      </div>
    </ModalDialog>
  )
}
