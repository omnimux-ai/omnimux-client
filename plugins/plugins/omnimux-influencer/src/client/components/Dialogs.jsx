import { useRef, useState } from 'react'
import { Badge, Button, ConfirmModal, CopyButton, ModalDialog } from 'dsh-ui-kit'
import { isSuccessStatus, multiViewState, parseTaskMeta } from '../domain/history-helpers.js'
import { IconBookmark, IconDownload, IconGrid, IconMaximize, IconUpload, IconVideoFilm } from '../icons.jsx'

export function ReferencePickerModal({
  t,
  open,
  kind = 'image',
  references,
  onClose,
  onPickUrl,
  onTriggerNativePick,
  onDirectUpload,
}) {
  const [filter, setFilter] = useState('all')
  const fileInputRef = useRef(null)
  const items = [
    ...(references?.library || []),
    ...(references?.uploaded || []),
    ...(references?.generated || []),
  ].filter((item) => item.kind === kind)
    .filter((item) => filter === 'all' || item.source === filter)

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      size="lg"
      title={kind === 'video' ? t('Add a reference video') : t('Add reference image')}
      footer={<Button variant="secondary" onClick={onClose}>{t('Close')}</Button>}
    >
      <div className="inf-stack-md">
        <div className="inf-row-between">
          <div className="inf-chips-row">
            {[
              { id: 'all', label: t('All references') },
              ...(kind === 'image' ? [{ id: 'library', label: t('Asset library characters') }] : []),
              { id: 'uploaded', label: t('Uploaded') },
              { id: 'generated', label: t('Generated') },
            ].map((tab) => (
              <Button
                key={tab.id}
                size="xs"
                variant="outline"
                className="inf-chip-btn"
                data-active={filter === tab.id ? 'true' : 'false'}
                onClick={() => setFilter(tab.id)}
              >
                {tab.label}
              </Button>
            ))}
          </div>
          <div className="inf-row-wrap">
            <Button size="sm" variant="primary" leadingIcon={<IconUpload size={14} />} onClick={() => onTriggerNativePick(kind)}>
              {t('Choose local file')}
            </Button>
            <Button size="sm" variant="secondary" leadingIcon={<IconUpload size={14} />} onClick={() => fileInputRef.current?.click()}>
              {t('Upload file')}
            </Button>
          </div>
        </div>

        <input
          ref={fileInputRef}
          className="inf-sr-only"
          tabIndex={-1}
          aria-hidden="true"
          type="file"
          accept={kind === 'video' ? 'video/mp4,video/quicktime,video/webm' : 'image/png,image/jpeg,image/webp'}
          onChange={(e) => {
            const file = e.target.files?.[0]
            if (file) onDirectUpload(file, kind)
            e.target.value = ''
          }}
        />

        <div className="inf-picker-grid">
          {items.map((item) => (
            <Button
              key={`${item.source}-${item.id}`}
              variant="ghost"
              className="inf-opt-card"
              onClick={() => {
                onPickUrl(item.url)
                onClose()
              }}
            >
              <span className="inf-opt-inner">
                <span className="inf-opt-thumb">
                  {kind === 'video' ? (
                    <video src={item.url} muted playsInline preload="metadata" />
                  ) : (
                    <img src={item.url} alt={item.title} loading="lazy" />
                  )}
                </span>
                <span className="inf-opt-label">{item.title}</span>
              </span>
            </Button>
          ))}
        </div>
      </div>
    </ModalDialog>
  )
}

export function HistoryPreviewDialog({
  t,
  open,
  task,
  multiViewChild,
  onClose,
  onGenerateMultiView,
  onUseInMotion,
  onSaveToAssetLibrary,
  onSaveLocalPreset,
  onDeleteTask,
  onFullscreen,
}) {
  if (!task) return null
  const isVideo = ['motion', 'replace', 'recreate'].includes(task.kind)
  const meta = parseTaskMeta(task)
  const done = isSuccessStatus(task)
  const mvState = multiViewState(multiViewChild)

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      size="lg"
      title={t(isVideo ? 'Motion video' : 'Character')}
      footer={(
        <div className="inf-row-wrap">
          {done && !isVideo ? (
            <>
              <Button variant="secondary" leadingIcon={<IconBookmark size={14} />} onClick={() => onSaveToAssetLibrary(task)}>
                {t('Save to asset library')}
              </Button>
              <Button variant="outline" onClick={() => onSaveLocalPreset(task)}>
                {t('Save as local preset')}
              </Button>
              {mvState === 'absent' ? (
                <Button variant="outline" leadingIcon={<IconGrid size={14} />} onClick={() => onGenerateMultiView(task.task_id)}>
                  {t('Multi-view')}
                </Button>
              ) : null}
              <Button variant="primary" leadingIcon={<IconVideoFilm size={14} />} onClick={() => { onUseInMotion(task.outputUrl); onClose() }}>
                {t('Motion video')}
              </Button>
            </>
          ) : null}
          <Button variant="danger" onClick={() => onDeleteTask(task.task_id)}>
            {t('Delete')}
          </Button>
        </div>
      )}
    >
      <div className="inf-preview-layout">
        <div className="inf-preview-media-box">
          {task.outputUrl ? (
            isVideo ? (
              <video src={task.outputUrl} controls playsInline />
            ) : (
              <img src={task.outputUrl} alt="" />
            )
          ) : (
            <span className="inf-muted-text">{t('Preview unavailable')}</span>
          )}
        </div>
        <div className="inf-preview-meta">
          {task.outputUrl ? (
            <div className="inf-row-wrap">
              <Button size="sm" variant="outline" leadingIcon={<IconMaximize size={13} />} onClick={() => onFullscreen(task.outputUrl, isVideo)}>
                {t('Fullscreen')}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                leadingIcon={<IconDownload size={13} />}
                onClick={() => {
                  if (!task.outputUrl || typeof document === 'undefined') return
                  const link = document.createElement('a')
                  link.href = task.outputUrl
                  link.download = `${task.task_id}.${isVideo ? 'mp4' : 'png'}`
                  link.rel = 'noopener'
                  document.body.appendChild(link)
                  link.click()
                  link.remove()
                }}
              >
                {t('Download')}
              </Button>
            </div>
          ) : null}
          <div className="inf-stack-sm">
            <div className="inf-row-between">
              <span className="inf-section-label">{t('Direction')}</span>
              {task.prompt ? <CopyButton value={task.prompt} size="sm" /> : null}
            </div>
            <p className="inf-muted-text">{meta.brief || task.prompt || ''}</p>
          </div>
          <div className="inf-info-grid">
            <div className="inf-info-item">
              <div className="inf-info-key">{t('Model')}</div>
              <div>{task.model || '-'}</div>
            </div>
            <div className="inf-info-item">
              <div className="inf-info-key">{t('Channel group')}</div>
              <div>{task.group || t('Default group (auto)')}</div>
            </div>
            {meta.aspect_ratio ? (
              <div className="inf-info-item">
                <div className="inf-info-key">{t('Aspect ratio')}</div>
                <div>{meta.aspect_ratio}</div>
              </div>
            ) : null}
            {meta.resolution ? (
              <div className="inf-info-item">
                <div className="inf-info-key">{t('Resolution')}</div>
                <div>{meta.resolution}</div>
              </div>
            ) : null}
          </div>
          {task.fail_reason ? (
            <Badge variant="error" size="sm">{task.fail_reason}</Badge>
          ) : null}
        </div>
      </div>
    </ModalDialog>
  )
}

export function PresetPreviewDialog({ t, open, preset, onClose, onApply }) {
  if (!preset) return null
  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      size="md"
      title={t(preset.name)}
      footer={(
        <div className="inf-row-wrap">
          <Button variant="secondary" onClick={onClose}>{t('Close')}</Button>
          <Button variant="primary" onClick={() => { onApply(preset); onClose() }}>
            {t('Apply character settings')}
          </Button>
        </div>
      )}
    >
      <div className="inf-stack-md">
        {preset.sheet?.path || preset.preview?.path ? (
          <div className="inf-preview-media-box">
            <img src={preset.sheet?.path || preset.preview?.path} alt={t(preset.name)} />
          </div>
        ) : null}
        {preset.brief ? <p className="inf-muted-text">{preset.brief}</p> : null}
      </div>
    </ModalDialog>
  )
}

export function MotionPresetDialog({ t, open, item, onClose, onApplyMotion, onApplyRecreate }) {
  if (!item) return null
  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      size="md"
      title={t(item.title)}
      footer={(
        <div className="inf-row-wrap">
          <Button variant="secondary" onClick={onClose}>{t('Close')}</Button>
          <Button variant="outline" onClick={() => { onApplyRecreate(item); onClose() }}>
            {t('Recreate')}
          </Button>
          <Button variant="primary" onClick={() => { onApplyMotion(item); onClose() }}>
            {item.mode === 'replace' ? t('Object swap') : t('Motion transfer')}
          </Button>
        </div>
      )}
    >
      <div className="inf-stack-md">
        <div className="inf-preview-media-box">
          {item.videoUrl ? (
            <video src={item.videoUrl} poster={item.thumbPath} controls playsInline />
          ) : item.thumbPath ? (
            <img src={item.thumbPath} alt={t(item.title)} />
          ) : null}
        </div>
        <p className="inf-muted-text">{t(item.description || '')}</p>
      </div>
    </ModalDialog>
  )
}

export function MotionStyleDialog({ t, open, styles = [], selectedId = '', onClose, onSelect }) {
  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      size="lg"
      title={t('Style preset')}
      footer={(
        <div className="inf-row-wrap">
          <Button variant="secondary" onClick={() => { onSelect(''); onClose() }}>{t('No style preset')}</Button>
          <Button variant="primary" onClick={onClose}>{t('Close')}</Button>
        </div>
      )}
    >
      <div className="inf-picker-grid">
        {styles.map((style) => {
          const active = style.id === selectedId
          return (
            <Button
              key={style.id}
              variant="ghost"
              className="inf-opt-card"
              data-selected={active ? 'true' : 'false'}
              onClick={() => {
                onSelect(style.id)
                onClose()
              }}
            >
              <span className="inf-opt-inner">
                <span className="inf-opt-thumb">
                  {style.previewImageUrl ? <img src={style.previewImageUrl} alt="" loading="lazy" /> : null}
                </span>
                <span className="inf-opt-label">{t(style.nameKey)}</span>
              </span>
            </Button>
          )
        })}
      </div>
    </ModalDialog>
  )
}

export function MultiViewDialog({ t, open, parentTask, childTask, busy, onClose, onGenerate, onUseInMotion, onSaveToAssetLibrary }) {
  if (!parentTask) return null
  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      size="lg"
      title={t('Multi-view')}
      footer={(
        <div className="inf-row-wrap">
          {childTask?.outputUrl ? (
            <>
              <Button variant="secondary" leadingIcon={<IconBookmark size={14} />} onClick={() => onSaveToAssetLibrary(parentTask)}>
                {t('Save to asset library')}
              </Button>
              <Button variant="primary" leadingIcon={<IconVideoFilm size={14} />} onClick={() => { onUseInMotion(childTask.outputUrl); onClose() }}>
                {t('Motion video')}
              </Button>
            </>
          ) : (
            <Button variant="primary" loading={busy} onClick={() => onGenerate(parentTask.task_id)}>
              {t('Generate multi-view')}
            </Button>
          )}
        </div>
      )}
    >
      <div className="inf-preview-media-box">
        {childTask?.outputUrl ? (
          <img src={childTask.outputUrl} alt="" />
        ) : (
          <span className="inf-muted-text">
            {childTask ? `${t(childTask.status || 'QUEUED')} (${childTask.progress || '0%'})` : t('Generate a 16:9 turnaround sheet for this character')}
          </span>
        )}
      </div>
    </ModalDialog>
  )
}

export function DeleteConfirmDialog({ t, taskId, busy, onClose, onConfirm }) {
  return (
    <ConfirmModal
      open={Boolean(taskId)}
      onClose={onClose}
      title={t('Delete')}
      message={t('Delete this generated task record? This action cannot be undone.')}
      confirmLabel={t('Delete')}
      cancelLabel={t('Cancel')}
      confirmVariant="danger"
      confirmLoading={busy}
      onConfirm={() => onConfirm(taskId)}
    />
  )
}

export function FullscreenPreviewDialog({ open, media, onClose, t }) {
  if (!open || !media?.url) return null
  return (
    <ModalDialog open={open} onClose={onClose} size="lg" title={t('Fullscreen')}>
      <div className="inf-preview-media-box">
        {media.video ? <video src={media.url} controls autoPlay playsInline /> : <img src={media.url} alt="" />}
      </div>
    </ModalDialog>
  )
}
