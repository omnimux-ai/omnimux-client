import { useEffect, useRef, useState } from 'react'
import { Button, ModalDialog } from 'dsh-ui-kit'
import {
  COVER_ASPECT_PRESETS,
  computeInitialCropRect,
  cropRectToPixels,
  moveCropRect,
  resizeCropRect,
} from './cover-crop-math.js'
import { cropImageToFile } from './video-frame-capture.js'

const PRESET_LABEL_KEY = {
  free: 'pubCropPresetFree',
  '3:4': 'pubCropPreset34',
  '4:3': 'pubCropPreset43',
  '16:9': 'pubCropPreset169',
  '1:1': 'pubCropPreset11',
}

export function CoverCropModal({
  open,
  imageSrc,
  fileName = 'cover-cropped.jpg',
  busy = false,
  onClose,
  onApplyCrop,
  onError,
  t,
}) {
  const imgRef = useRef(null)
  const dragRef = useRef(null)
  const [naturalSize, setNaturalSize] = useState({ width: 0, height: 0 })
  const [presetId, setPresetId] = useState('3:4')
  const [cropRect, setCropRect] = useState({ x: 0.15, y: 0.05, w: 0.7, h: 0.9 })
  const [applying, setApplying] = useState(false)

  const activePreset = COVER_ASPECT_PRESETS.find((p) => p.id === presetId) || COVER_ASPECT_PRESETS[0]

  useEffect(() => {
    if (!open) {
      dragRef.current = null
      setApplying(false)
      return
    }
    setPresetId('3:4')
    setNaturalSize({ width: 0, height: 0 })
    setCropRect({ x: 0.15, y: 0.05, w: 0.7, h: 0.9 })
  }, [open, imageSrc])

  const handleImageLoad = (e) => {
    const nw = Number(e.currentTarget.naturalWidth) || 0
    const nh = Number(e.currentTarget.naturalHeight) || 0
    setNaturalSize({ width: nw, height: nh })
    if (nw > 0 && nh > 0) {
      setCropRect(computeInitialCropRect(nw, nh, activePreset.ratio))
    }
  }

  const handleSelectPreset = (nextId) => {
    setPresetId(nextId)
    const nextPreset = COVER_ASPECT_PRESETS.find((p) => p.id === nextId) || COVER_ASPECT_PRESETS[0]
    if (naturalSize.width > 0 && naturalSize.height > 0) {
      setCropRect(computeInitialCropRect(naturalSize.width, naturalSize.height, nextPreset.ratio))
    }
  }

  const handleReset = () => {
    if (naturalSize.width > 0 && naturalSize.height > 0) {
      setCropRect(computeInitialCropRect(naturalSize.width, naturalSize.height, activePreset.ratio))
    }
  }

  const startDrag = (e, mode, handle = '') => {
    const imgEl = imgRef.current
    if (!imgEl) return
    const rect = imgEl.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return
    e.preventDefault()
    e.stopPropagation()
    e.currentTarget.setPointerCapture?.(e.pointerId)
    dragRef.current = {
      pointerId: e.pointerId,
      mode,
      handle,
      startX: e.clientX,
      startY: e.clientY,
      stageW: rect.width,
      stageH: rect.height,
      initialRect: cropRect,
    }
  }

  const handlePointerMove = (e) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== e.pointerId) return
    const dx = (e.clientX - drag.startX) / drag.stageW
    const dy = (e.clientY - drag.startY) / drag.stageH
    if (drag.mode === 'move') {
      setCropRect(moveCropRect(drag.initialRect, dx, dy))
    } else if (drag.mode === 'resize') {
      setCropRect(
        resizeCropRect(
          drag.initialRect,
          drag.handle,
          dx,
          dy,
          activePreset.ratio,
          naturalSize.width || drag.stageW,
          naturalSize.height || drag.stageH,
        ),
      )
    }
  }

  const stopDrag = (e) => {
    if (dragRef.current && dragRef.current.pointerId === e.pointerId) {
      dragRef.current = null
    }
  }

  const pixels = naturalSize.width > 0 && naturalSize.height > 0
    ? cropRectToPixels(cropRect, naturalSize.width, naturalSize.height)
    : null

  const isBusy = Boolean(busy || applying)

  const handleConfirm = async () => {
    const imgEl = imgRef.current
    if (!imgEl || !naturalSize.width || !naturalSize.height || isBusy) return
    setApplying(true)
    try {
      const result = await cropImageToFile(imgEl, cropRect, { fileName })
      const ok = await onApplyCrop?.(result)
      if (ok !== false) onClose?.()
    } catch (err) {
      onError?.(err instanceof Error ? err.message : t('errorOperation'))
    } finally {
      setApplying(false)
    }
  }

  return (
    <ModalDialog
      open={Boolean(open)}
      onClose={() => { if (!isBusy) onClose?.() }}
      title={t('pubCropModalTitle')}
      size="md"
      closeLabel={t('close')}
      footer={
        <div className="omnimux-social-crop-footer">
          <Button variant="ghost" size="sm" disabled={isBusy || !pixels} onClick={handleReset}>
            {t('pubCropReset')}
          </Button>
          <div className="omnimux-social-row">
            <Button variant="secondary" disabled={isBusy} onClick={onClose}>
              {t('cancel')}
            </Button>
            <Button
              variant="primary"
              data-crop-apply="true"
              loading={isBusy}
              disabled={!pixels || isBusy}
              onClick={() => void handleConfirm()}
            >
              {t('pubCropApply')}
            </Button>
          </div>
        </div>
      }
    >
      <div className="omnimux-social-crop-modal-body" data-cover-crop-modal="true">
        <div className="omnimux-social-crop-toolbar">
          <div className="omnimux-social-crop-presets" role="group" aria-label={t('pubCropAspectLabel')}>
            {COVER_ASPECT_PRESETS.map((preset) => (
              <Button
                key={preset.id}
                variant="ghost"
                size="xs"
                staticScale
                className="omnimux-social-seg-btn"
                data-crop-preset={preset.id}
                data-active={presetId === preset.id ? 'true' : 'false'}
                aria-pressed={presetId === preset.id}
                onClick={() => handleSelectPreset(preset.id)}
              >
                {t(PRESET_LABEL_KEY[preset.id] || 'pubCropPresetFree')}
              </Button>
            ))}
          </div>
          {pixels && (
            <span className="omnimux-social-char-count" data-crop-dimensions="true">
              {`${pixels.outW} x ${pixels.outH}`}
            </span>
          )}
        </div>

        <div className="omnimux-social-crop-stage">
          {imageSrc ? (
            <div className="omnimux-social-crop-canvas">
              <img
                ref={imgRef}
                src={imageSrc}
                alt={t('pubFieldCover')}
                className="omnimux-social-crop-img"
                onLoad={handleImageLoad}
                draggable={false}
              />
              {pixels && (
                <div
                  className="omnimux-social-crop-box"
                  style={{
                    '--crop-left': `${(cropRect.x * 100).toFixed(3)}%`,
                    '--crop-top': `${(cropRect.y * 100).toFixed(3)}%`,
                    '--crop-width': `${(cropRect.w * 100).toFixed(3)}%`,
                    '--crop-height': `${(cropRect.h * 100).toFixed(3)}%`,
                  }}
                  onPointerDown={(e) => startDrag(e, 'move')}
                  onPointerMove={handlePointerMove}
                  onPointerUp={stopDrag}
                  onPointerCancel={stopDrag}
                >
                  {['nw', 'ne', 'sw', 'se'].map((handle) => (
                    <span
                      key={handle}
                      className={`omnimux-social-crop-handle omnimux-social-crop-handle--${handle}`}
                      data-crop-handle={handle}
                      onPointerDown={(e) => startDrag(e, 'resize', handle)}
                      onPointerMove={handlePointerMove}
                      onPointerUp={stopDrag}
                      onPointerCancel={stopDrag}
                    />
                  ))}
                </div>
              )}
            </div>
          ) : null}
        </div>
      </div>
    </ModalDialog>
  )
}
