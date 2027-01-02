import React, { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Button, IconButton } from 'dsh-ui-kit'
import { AssetPickerModal } from '../composer-add/AssetPickerModal.jsx'
import { ProductPickerModal } from '../composer-add/ProductPickerModal.jsx'
import { getGlobalCreativeBriefStore } from './store.js'

function CloseIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  )
}

const MAX_ATTACHMENTS = 12

function defaultT(key) {
  const table = {
    'creativeQuestion.singleSelect': '单选',
    'creativeQuestion.multiSelect': '多选',
    'creativeQuestion.previewUnavailable': '预览暂不可用',
    'creativeQuestion.zoomPreview': '放大预览',
    'creativeQuestion.closePreview': '关闭预览',
    'creativeQuestion.pickProduct': '选商品',
    'creativeQuestion.pickAsset': '选资产',
    'creativeQuestion.uploadLocal': '本地图片或视频',
    'creativeQuestion.removeAttachment': '移除附件',
    'creativeQuestion.attachmentsLabel': '参考素材',
    'creativeQuestion.customPlaceholder': '补充构图、节奏、色调或镜头要求',
    'creativeQuestion.cancel': '取消',
    'creativeQuestion.confirm': '确认方案',
    'creativeQuestion.submitting': '提交中…',
  }
  return table[key] || key
}

function toSafeTranslate(t) {
  if (typeof t !== 'function') return defaultT
  return (key, vars) => {
    const val = t(key, vars)
    return typeof val === 'string' && val && val !== key ? val : defaultT(key)
  }
}

function pickEntityName(entity, fallback) {
  if (!entity || typeof entity !== 'object') return fallback
  const candidate = entity.name || entity.title || entity.label || fallback
  return String(candidate).trim() || fallback
}

function pickEntityPreviewUrl(entity) {
  if (!entity || typeof entity !== 'object') return null
  const raw = entity.coverUrl || entity.imageUrl || entity.thumbnailUrl || entity.previewUrl || null
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  return trimmed.startsWith('/') || trimmed.startsWith('https://') ? trimmed : null
}

/**
 * Rich visual creative decision card replacing the bottom composer during an
 * active `omnimux_ask_creative_brief` prompt. Reuses `ProductPickerModal` and
 * `AssetPickerModal` without mutating the main composer attachment tray.
 */
export function CreativeQuestionComposer({ pendingInteraction, store, t }) {
  const tr = useMemo(() => toSafeTranslate(t), [t])
  const resolvedStore = store || getGlobalCreativeBriefStore()
  const request = pendingInteraction?.request
  const requestId = request?.id || ''
  const options = Array.isArray(request?.options) ? request.options : []
  const multiSelect = Boolean(request?.multiSelect)
  const allowMaterialPick = request?.allowMaterialPick !== false
  const allowCustom = request?.allowCustom !== false

  const [selected, setSelected] = useState([])
  const [custom, setCustom] = useState('')
  const [attachments, setAttachments] = useState([])
  const [failedPreviews, setFailedPreviews] = useState(() => new Set())
  const [zoomOption, setZoomOption] = useState(null)
  const [productPickerOpen, setProductPickerOpen] = useState(false)
  const [assetPickerOpen, setAssetPickerOpen] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')

  const fileInputRef = useRef(null)
  const objectUrlsRef = useRef(new Set())

  useEffect(() => {
    setSelected([])
    setCustom('')
    setAttachments([])
    setFailedPreviews(new Set())
    setZoomOption(null)
    setProductPickerOpen(false)
    setAssetPickerOpen(false)
    setSubmitting(false)
    setError('')
    return () => {
      if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        for (const url of objectUrlsRef.current) {
          URL.revokeObjectURL(url)
        }
      }
      objectUrlsRef.current.clear()
    }
  }, [requestId])

  useEffect(() => {
    if (!zoomOption) return undefined
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setZoomOption(null)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [zoomOption])

  if (!request) return null

  const toggleOption = (optionId) => {
    setError('')
    setSelected((prev) => {
      if (multiSelect) {
        return prev.includes(optionId)
          ? prev.filter((id) => id !== optionId)
          : [...prev, optionId]
      }
      return prev.includes(optionId) ? [] : [optionId]
    })
  }

  const markPreviewFailed = (optionId) => {
    setFailedPreviews((prev) => {
      if (prev.has(optionId)) return prev
      const next = new Set(prev)
      next.add(optionId)
      return next
    })
  }

  const assetIds = attachments
    .filter((item) => item.kind === 'asset')
    .map((item) => item.id)

  const handleProductPicked = (product) => {
    setProductPickerOpen(false)
    if (!product || product.id === undefined || product.id === null) return
    const id = String(product.id)
    const entry = {
      kind: 'product',
      id,
      name: pickEntityName(product, id),
      category: typeof product.category === 'string' ? product.category : '',
      previewUrl: pickEntityPreviewUrl(product),
      refToken: `@product/${id}`,
    }
    setError('')
    setAttachments((prev) => {
      if (prev.some((item) => item.kind === 'product' && item.id === id)) return prev
      if (prev.length >= MAX_ATTACHMENTS) return prev
      return [...prev, entry]
    })
  }

  const handleAssetsPicked = (pickedAssets) => {
    setAssetPickerOpen(false)
    if (!Array.isArray(pickedAssets) || pickedAssets.length === 0) return
    setError('')
    setAttachments((prev) => {
      const next = [...prev]
      for (const asset of pickedAssets) {
        if (next.length >= MAX_ATTACHMENTS) break
        if (!asset || asset.id === undefined || asset.id === null) continue
        const id = String(asset.id)
        if (next.some((item) => item.kind === 'asset' && item.id === id)) continue
        next.push({
          kind: 'asset',
          id,
          name: pickEntityName(asset, id),
          category: typeof asset.category === 'string' ? asset.category : '',
          previewUrl: pickEntityPreviewUrl(asset),
          refToken: `@asset/${id}`,
        })
      }
      return next
    })
  }

  const handleLocalFiles = (event) => {
    const files = Array.from(event.target?.files || [])
    if (event.target) event.target.value = ''
    if (files.length === 0) return
    setError('')
    setAttachments((prev) => {
      const next = [...prev]
      for (let i = 0; i < files.length; i += 1) {
        if (next.length >= MAX_ATTACHMENTS) break
        const file = files[i]
        if (!file || typeof file.name !== 'string') continue
        let localThumbUrl = null
        if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' && String(file.type || '').startsWith('image/')) {
          localThumbUrl = URL.createObjectURL(file)
          objectUrlsRef.current.add(localThumbUrl)
        }
        next.push({
          kind: 'local-file',
          id: `local_${Date.now()}_${next.length}_${i}`,
          name: file.name,
          mimeType: typeof file.type === 'string' ? file.type : '',
          size: typeof file.size === 'number' && Number.isFinite(file.size) ? file.size : 0,
          previewUrl: null,
          localThumbUrl,
        })
      }
      return next
    })
  }

  const removeAttachment = (target) => {
    if (target.localThumbUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(target.localThumbUrl)
      objectUrlsRef.current.delete(target.localThumbUrl)
    }
    setAttachments((prev) => prev.filter((item) => !(item.kind === target.kind && item.id === target.id)))
  }

  const trimmedCustom = custom.trim()
  const canSubmit = !submitting && (selected.length > 0 || trimmedCustom.length > 0 || attachments.length > 0)

  const handleSubmit = async () => {
    if (!canSubmit || !resolvedStore?.resolveBrief) return
    setSubmitting(true)
    setError('')
    const wireAttachments = attachments.map((item) => ({
      kind: item.kind,
      id: item.id,
      name: item.name,
      ...(item.category ? { category: item.category } : {}),
      ...(item.refToken ? { refToken: item.refToken } : {}),
      ...(item.mimeType ? { mimeType: item.mimeType } : {}),
      ...(typeof item.size === 'number' ? { size: item.size } : {}),
      ...(item.previewUrl ? { previewUrl: item.previewUrl } : {}),
    }))
    const res = await resolvedStore.resolveBrief(requestId, {
      selected,
      custom: trimmedCustom,
      attachments: wireAttachments,
      cancelled: false,
    })
    setSubmitting(false)
    if (!res?.ok) {
      setError(res?.error || '提交失败，请重试')
    }
  }

  const handleCancel = async () => {
    if (submitting || !resolvedStore?.resolveBrief) return
    setSubmitting(true)
    setError('')
    const res = await resolvedStore.resolveBrief(requestId, {
      selected: [],
      custom: '',
      attachments: [],
      cancelled: true,
    })
    setSubmitting(false)
    if (!res?.ok) {
      setError(res?.error || '取消失败，请重试')
    }
  }

  const hasAnyPreview = options.some((opt) => opt.previewUrl || opt.previewStatus === 'unavailable')

  const lightbox = zoomOption && typeof document !== 'undefined'
    ? createPortal(
        <div
          className="omx-cq-lightbox-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={zoomOption.label}
          onClick={(event) => {
            if (event.target === event.currentTarget) setZoomOption(null)
          }}
        >
          <div className="omx-cq-lightbox">
            <div className="omx-cq-lightbox-head">
              <div className="omx-cq-lightbox-title">{zoomOption.label}</div>
              <IconButton
                variant="ghost"
                size="sm"
                className="omx-cq-lightbox-close"
                aria-label={tr('creativeQuestion.closePreview')}
                onClick={() => setZoomOption(null)}
              >
                <CloseIcon />
              </IconButton>
            </div>
            <div className="omx-cq-lightbox-body">
              <img src={zoomOption.previewUrl} alt={zoomOption.label} className="omx-cq-lightbox-img" />
              {zoomOption.description ? (
                <p className="omx-cq-lightbox-desc">{zoomOption.description}</p>
              ) : null}
            </div>
          </div>
        </div>,
        document.body,
      )
    : null

  return (
    <section
      className="omx-cq-card"
      data-question-card={requestId}
      data-omnimux-composer-card="creative-brief"
      tabIndex={-1}
      aria-label={request.question}
    >
      <header className="omx-cq-head">
        <div className="omx-cq-head-main">
          <h3 className="omx-cq-title">{request.question}</h3>
          {request.subtitle ? <p className="omx-cq-subtitle">{request.subtitle}</p> : null}
        </div>
        <span className="omx-cq-mode-pill">
          {multiSelect ? tr('creativeQuestion.multiSelect') : tr('creativeQuestion.singleSelect')}
        </span>
      </header>

      <div className="omx-cq-body">
        <div className={`omx-cq-grid${hasAnyPreview ? ' has-preview' : ''}`} role={multiSelect ? 'group' : 'radiogroup'}>
        {options.map((opt) => {
          const isSelected = selected.includes(opt.id)
          const showUnavailable = opt.previewStatus === 'unavailable' || (opt.previewUrl && failedPreviews.has(opt.id))
          const showImage = Boolean(opt.previewUrl && !failedPreviews.has(opt.id))
          return (
            <div
              key={opt.id}
              className={`omx-cq-option${isSelected ? ' is-selected' : ''}`}
              role={multiSelect ? 'checkbox' : 'radio'}
              aria-checked={isSelected}
              tabIndex={0}
              data-cq-option={opt.id}
              onClick={() => toggleOption(opt.id)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  toggleOption(opt.id)
                }
              }}
            >
              {showImage || showUnavailable ? (
                <div className="omx-cq-thumb">
                  {showImage ? (
                    <>
                      <img
                        src={opt.previewUrl}
                        alt={opt.label}
                        className="omx-cq-thumb-img"
                        onError={() => markPreviewFailed(opt.id)}
                      />
                      <Button
                        variant="secondary"
                        size="sm"
                        className="omx-cq-zoom-btn"
                        data-cq-zoom={opt.id}
                        aria-label={tr('creativeQuestion.zoomPreview')}
                        onClick={(event) => {
                          event.stopPropagation()
                          setZoomOption(opt)
                        }}
                      >
                        {tr('creativeQuestion.zoomPreview')}
                      </Button>
                    </>
                  ) : (
                    <span className="omx-cq-thumb-fallback" data-cq-preview-fallback={opt.id}>
                      {tr('creativeQuestion.previewUnavailable')}
                    </span>
                  )}
                </div>
              ) : null}
              <div className="omx-cq-option-body">
                <div className="omx-cq-option-top">
                  <span className="omx-cq-option-label">{opt.label}</span>
                  {opt.tag ? <span className="omx-cq-option-tag">{opt.tag}</span> : null}
                </div>
                {opt.description ? <p className="omx-cq-option-desc">{opt.description}</p> : null}
              </div>
            </div>
          )
        })}
      </div>

      {allowMaterialPick ? (
        <div className="omx-cq-materials">
          <div className="omx-cq-material-actions">
            <span className="omx-cq-material-label">{tr('creativeQuestion.attachmentsLabel')}</span>
            <Button
              variant="secondary"
              size="sm"
              className="omx-cq-chip-btn"
              data-cq-pick="product"
              disabled={attachments.length >= MAX_ATTACHMENTS || submitting}
              onClick={() => setProductPickerOpen(true)}
            >
              {tr('creativeQuestion.pickProduct')}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              className="omx-cq-chip-btn"
              data-cq-pick="asset"
              disabled={attachments.length >= MAX_ATTACHMENTS || submitting}
              onClick={() => setAssetPickerOpen(true)}
            >
              {tr('creativeQuestion.pickAsset')}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              className="omx-cq-chip-btn"
              data-cq-pick="local"
              disabled={attachments.length >= MAX_ATTACHMENTS || submitting}
              onClick={() => fileInputRef.current?.click()}
            >
              {tr('creativeQuestion.uploadLocal')}
            </Button>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*,video/*"
              multiple
              hidden
              data-cq-file-input="true"
              onChange={handleLocalFiles}
            />
          </div>
          {attachments.length > 0 ? (
            <div className="omx-cq-attachment-list">
              {attachments.map((item) => {
                const thumbSrc = item.localThumbUrl || item.previewUrl
                return (
                  <span key={`${item.kind}:${item.id}`} className="omx-cq-attachment-pill" data-cq-attachment={`${item.kind}:${item.id}`}>
                    {thumbSrc ? <img src={thumbSrc} alt="" className="omx-cq-attachment-thumb" /> : null}
                    <span className="omx-cq-attachment-name">{item.name}</span>
                    <IconButton
                      variant="ghost"
                      size="sm"
                      className="omx-cq-attachment-remove"
                      aria-label={`${tr('creativeQuestion.removeAttachment')} ${item.name}`}
                      onClick={() => removeAttachment(item)}
                    >
                      <CloseIcon />
                    </IconButton>
                  </span>
                )
              })}
            </div>
          ) : null}
        </div>
      ) : null}

      {allowCustom ? (
        <div className="omx-cq-custom">
          <textarea
            className="omx-cq-textarea"
            rows={2}
            value={custom}
            placeholder={request.customPlaceholder || tr('creativeQuestion.customPlaceholder')}
            aria-label={tr('creativeQuestion.customPlaceholder')}
            onChange={(event) => {
              setError('')
              setCustom(event.target.value)
            }}
          />
        </div>
      ) : null}
      </div>

      {error ? (
        <div className="omx-cq-error" role="alert">
          {error}
        </div>
      ) : null}

      <footer className="omx-cq-footer">
        <Button variant="ghost" disabled={submitting} onClick={handleCancel}>
          {tr('creativeQuestion.cancel')}
        </Button>
        <Button variant="primary" disabled={!canSubmit} onClick={handleSubmit}>
          {submitting ? tr('creativeQuestion.submitting') : tr('creativeQuestion.confirm')}
        </Button>
      </footer>

      {allowMaterialPick && productPickerOpen ? (
        <ProductPickerModal
          open={productPickerOpen}
          onClose={() => setProductPickerOpen(false)}
          t={tr}
          onConfirm={handleProductPicked}
        />
      ) : null}
      {allowMaterialPick && assetPickerOpen ? (
        <AssetPickerModal
          open={assetPickerOpen}
          onClose={() => setAssetPickerOpen(false)}
          t={tr}
          occupied={attachments.length}
          alreadyIds={assetIds}
          onConfirm={handleAssetsPicked}
        />
      ) : null}
      {lightbox}
    </section>
  )
}
