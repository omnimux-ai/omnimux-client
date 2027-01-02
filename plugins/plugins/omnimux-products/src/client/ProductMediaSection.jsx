import { useEffect, useState } from 'react'
import { Button, IconButton, InputField } from 'dsh-ui-kit'
import { assetRefKeyOf, inferMediaKind, isCoverEligibleMedia } from '../media-types.js'
import { AudioIcon, CloseIcon, FileIcon, FolderIcon, TextFileIcon, VideoIcon } from './icons.jsx'

function mediaRowKeyOf(file, index) {
  if (file?.id) return file.id
  if (file?.source === 'asset-ref' && file?.asset_ref) {
    const k = assetRefKeyOf(file.asset_ref)
    if (k) return k
  }
  return file?.real_path || `media-${index}`
}

function formatByteSize(bytes) {
  const n = Number(bytes)
  if (!Number.isFinite(n) || n < 0) return ''
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}

function kindLabelOf(kind, t) {
  switch (kind) {
    case 'directory': return t('media.kindFolder')
    case 'image': return t('media.kindImage')
    case 'video': return t('media.kindVideo')
    case 'audio': return t('media.kindAudio')
    case 'text': return t('media.kindText')
    case 'document': return t('media.kindDocument')
    default: return t('media.kindFile')
  }
}

function MediaKindIcon({ kind, size = 16 }) {
  if (kind === 'directory') return <FolderIcon size={size} />
  if (kind === 'video') return <VideoIcon size={size} />
  if (kind === 'audio') return <AudioIcon size={size} />
  if (kind === 'text') return <TextFileIcon size={size} />
  return <FileIcon size={size} />
}

export function CoverDropzone(props) {
  const { t, onAddPaths, onPick, onOpenAssetPicker } = props
  const handleDragOver = (event) => {
    event.preventDefault()
  }
  const handleDrop = (event) => {
    event.preventDefault()
    event.stopPropagation()
    const dropped = Array.from(event.dataTransfer?.files || [])
    const paths = dropped.map((file) => (typeof file.path === 'string' ? file.path : '')).filter(Boolean)
    onAddPaths(paths)
  }
  const handlePickFiles = () => {
    void onPick('file').then(onAddPaths)
  }
  const handlePickFolders = () => {
    void onPick('directory').then(onAddPaths)
  }

  return (
    <div
      className="omnimux-products-drop"
      onDragOver={handleDragOver}
      onDrop={handleDrop}
    >
      <FileIcon size={22} />
      <span>{t('add.drop')}</span>
      <div className="omnimux-products-drop-actions">
        <Button
          variant="outline"
          size="sm"
          onClick={handlePickFiles}
        >
          {t('add.pickFiles')}
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={handlePickFolders}
        >
          {t('add.pickFolders')}
        </Button>
        {typeof onOpenAssetPicker === 'function' ? (
          <Button
            variant="outline"
            size="sm"
            onClick={onOpenAssetPicker}
          >
            {t('add.linkAsset')}
          </Button>
        ) : null}
      </div>
    </div>
  )
}

/** 全屏无损大图灯箱预览 */
export function ImageLightbox(props) {
  const { src, label, onClose, t } = props

  useEffect(() => {
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose?.()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  if (!src) return null

  return (
    <div
      className="omnimux-products-lightbox-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={label || (typeof t === 'function' ? t('detail.zoomPreview') : '查看大图')}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose?.()
      }}
    >
      <div className="omnimux-products-lightbox-container">
        <img
          className="omnimux-products-lightbox-image"
          src={src}
          alt={label}
        />
        {label ? (
          <div className="omnimux-products-lightbox-caption">
            <span className="omnimux-products-lightbox-name">{label}</span>
          </div>
        ) : null}
      </div>
      <IconButton
        className="omnimux-products-lightbox-close"
        variant="ghost"
        size="md"
        aria-label={typeof t === 'function' ? t('detail.closePreview') : '关闭预览'}
        title={typeof t === 'function' ? t('detail.closePreview') : '关闭预览'}
        onClick={onClose}
      >
        <CloseIcon size={18} />
      </IconButton>
    </div>
  )
}

/**
 * 可预览的媒体行缩略图：
 * - 有预览地址时给出缩略图；
 * - 鼠标悬停显示放大浮窗（Hover Popover）；
 * - 点击缩略图触发 onViewLarge 打开全屏大图灯箱；
 * - 没有预览地址时退回文件图标。
 */
export function MediaThumb(props) {
  const { src, label, onViewLarge, t } = props
  if (!src) return <FileIcon size={14} />

  const handleClick = (e) => {
    e.stopPropagation()
    if (typeof onViewLarge === 'function') {
      onViewLarge(src, label)
    }
  }

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      handleClick(e)
    }
  }

  const zoomHint = typeof t === 'function' ? t('detail.zoomPreview') : '点击查看大图'

  return (
    <div className="omnimux-products-thumb-wrap">
      <div
        role="button"
        tabIndex={0}
        className="omnimux-products-thumb-button"
        onClick={handleClick}
        onKeyDown={handleKeyDown}
        aria-label={`${zoomHint}: ${label}`}
        title={zoomHint}
      >
        <img
          className="omnimux-products-media-thumb"
          src={src}
          alt={label}
          loading="lazy"
        />
      </div>
      <div className="omnimux-products-thumb-popover" aria-hidden="true">
        <img
          className="omnimux-products-popover-image"
          src={src}
          alt={label}
        />
        <div className="omnimux-products-popover-footer">
          <span className="omnimux-products-popover-hint">{zoomHint}</span>
        </div>
      </div>
    </div>
  )
}

/**
 * One material row: supports managed files/folders and live Asset Library links.
 * Cover selection is offered exclusively for live raster images.
 */
export function MediaItem(props) {
  const { t, file, index, actions, previewOf, onViewLarge } = props
  const coverId = props.coverId || null
  const isAssetRef = file?.source === 'asset-ref'
  const isMissing = file?.status === 'missing'
  const isUnavailable = file?.status === 'unavailable'
  const brokenLink = isMissing || isUnavailable
  const kind = inferMediaKind(file)
  const canBeCover = isCoverEligibleMedia(file)
  const isCover = canBeCover && (coverId ? coverId === file.id : (index === 0 && !file?.id))
  const hasUnpersistedWholeMultiFile = isAssetRef && !file?.id && !file?.asset_ref?.file_id && !file?.asset_ref?.resolved_file_id
  const canPreviewModal = !brokenLink && !hasUnpersistedWholeMultiFile && (kind === 'directory' || kind === 'video' || kind === 'audio' || kind === 'text') && typeof actions?.onPreview === 'function'
  const onSetCover = () => actions.onSetCover(file, index)
  const onRemove = () => actions.onRemove(file, index)
  const onPreview = () => {
    if (canPreviewModal) actions.onPreview(file)
  }
  const label = file.original_name || file.asset_ref?.asset_name || file.real_path || ''
  const src = (!brokenLink && kind === 'image' && typeof previewOf === 'function') ? previewOf(file) : ''

  const metaParts = []
  if (isMissing || isUnavailable) {
    if (file.asset_ref?.asset_cite) metaParts.push(file.asset_ref.asset_cite)
  } else if (kind === 'directory') {
    metaParts.push(kindLabelOf(kind, t))
    if (Number.isFinite(Number(file.entries_count))) {
      metaParts.push(t('media.folderCount').replace('{n}', String(file.entries_count)))
    }
  } else if (kind !== 'image') {
    metaParts.push(kindLabelOf(kind, t))
    const sizeText = formatByteSize(file.size)
    if (sizeText) metaParts.push(sizeText)
  } else if (isAssetRef && file.asset_ref?.asset_cite) {
    metaParts.push(file.asset_ref.asset_cite)
  }
  const metaText = metaParts.join(' ')

  const rowClass = [
    'omnimux-products-filelist-row',
    isCover ? 'is-cover' : '',
    brokenLink ? 'is-missing' : '',
  ].filter(Boolean).join(' ')

  const removeLabel = isAssetRef ? t('media.unlinkMedia') : t('detail.removeMedia')

  return (
    <li className={rowClass}>
      {kind === 'image' && !brokenLink ? (
        <MediaThumb src={src} label={label} onViewLarge={onViewLarge} t={t} />
      ) : canPreviewModal ? (
        <IconButton
          className="omnimux-products-media-kind-icon"
          variant="ghost"
          size="md"
          aria-label={`${t('media.previewItem')}: ${label}`}
          title={t('media.previewItem')}
          onClick={onPreview}
        >
          <MediaKindIcon kind={kind} size={18} />
        </IconButton>
      ) : (
        <span className="omnimux-products-media-kind-static" aria-hidden="true">
          <MediaKindIcon kind={kind} size={16} />
        </span>
      )}

      <div className="omnimux-products-filelist-main">
        <div className="omnimux-products-filelist-title-row">
          <span className="omnimux-products-filelist-name" title={label}>
            {label}
          </span>
          {isAssetRef && !brokenLink ? (
            <span className="omnimux-products-media-badge">{t('media.sourceAsset')}</span>
          ) : null}
          {brokenLink ? (
            <span className="omnimux-products-media-badge omnimux-products-media-badge-missing">
              {isMissing ? t('media.assetMissing') : t('media.assetUnavailable')}
            </span>
          ) : null}
        </div>
        {metaText ? (
          <span className="omnimux-products-filelist-meta">{metaText}</span>
        ) : null}
      </div>

      <div className="omnimux-products-filelist-actions">
        {canPreviewModal ? (
          <Button
            variant="ghost"
            size="xs"
            onClick={onPreview}
          >
            {t('media.previewItem')}
          </Button>
        ) : null}
        {canBeCover ? (
          <Button
            variant={isCover ? 'outline' : 'ghost'}
            size="xs"
            aria-pressed={isCover}
            onClick={onSetCover}
          >
            {isCover ? t('add.shots.isCover') : t('detail.primary')}
          </Button>
        ) : null}
        <IconButton
          variant="ghost"
          size="xs"
          aria-label={removeLabel}
          title={removeLabel}
          onClick={onRemove}
        >
          <CloseIcon size={12} />
        </IconButton>
      </div>
    </li>
  )
}

export function MediaList(props) {
  const { t, media, coverId, previewOf, actions } = props
  const [activeLightbox, setActiveLightbox] = useState(null)

  const handleViewLarge = (src, label) => {
    setActiveLightbox({ src, label })
  }

  const handleCloseLightbox = () => {
    setActiveLightbox(null)
  }

  return (
    <>
      <ul className="omnimux-products-filelist">
        {media.map((file, index) => (
          <MediaItem
            key={mediaRowKeyOf(file, index)}
            t={t}
            file={file}
            index={index}
            coverId={coverId}
            previewOf={previewOf}
            onViewLarge={handleViewLarge}
            actions={actions}
          />
        ))}
      </ul>
      {activeLightbox ? (
        <ImageLightbox
          src={activeLightbox.src}
          label={activeLightbox.label}
          onClose={handleCloseLightbox}
          t={t}
        />
      ) : null}
    </>
  )
}

export function CategoriesEditor(props) {
  const { t, categories, tagDraft, disabled = false, actions } = props
  const handleKeyDown = (event) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      actions.onAddTag()
    }
  }

  return (
    <div className="omnimux-products-categories">
      <div className="omnimux-products-tags">
        {categories.map((tag) => (
          <span key={tag} className="omnimux-products-tag">
            {tag}
            <IconButton
              className="omnimux-products-tag-remove"
              variant="ghost"
              size="xs"
              aria-label={t('detail.removeTag').replace('{name}', tag)}
              title={t('detail.removeTag').replace('{name}', tag)}
              disabled={disabled}
              onClick={() => actions.onRemoveTag(tag)}
            >
              <CloseIcon size={10} />
            </IconButton>
          </span>
        ))}
      </div>
      <InputField
        value={tagDraft}
        placeholder={t('add.categoriesPlaceholder')}
        aria-label={t('add.categoriesPlaceholder')}
        disabled={disabled}
        onChange={actions.onDraftChange}
        onKeyDown={handleKeyDown}
      />
    </div>
  )
}
