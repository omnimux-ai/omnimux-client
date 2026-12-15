import { useEffect, useMemo, useRef, useState } from 'react'
import { Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import { Button, ConfirmModal, CopyButton, IconButton, IconRefreshOutline14, ModalDialog } from 'dsh-ui-kit'
import { MediaPickerDialogBase } from 'dsh-ui-kit/picker-primitives'
import { isSuccessStatus, multiViewState, parseTaskMeta } from '../domain/history-helpers.js'
import { formatSlotHintText } from '../domain/media-contract.js'
import {
  IconBookmark,
  IconClapperboard,
  IconClose,
  IconDownload,
  IconGrid,
  IconMaximize,
  IconTrash,
  IconVideoFilm,
} from '../icons.jsx'

function handleCardKeyDown(e, action) {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault()
    action()
  }
}

function triggerDownload(url, filename) {
  if (!url || typeof document === 'undefined') return
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.rel = 'noopener'
  document.body.appendChild(link)
  link.click()
  link.remove()
}

function formatCreatedAt(raw) {
  if (!raw) return ''
  if (typeof raw === 'number') {
    const ms = raw < 1e12 ? raw * 1000 : raw
    const d = new Date(ms)
    if (!Number.isNaN(d.getTime())) return d.toISOString().slice(0, 19).replace('T', ' ')
  }
  const parsed = Date.parse(String(raw))
  if (!Number.isNaN(parsed)) {
    return new Date(parsed).toISOString().slice(0, 19).replace('T', ' ')
  }
  return String(raw)
}

function extractPresetChips(preset, taxonomy, t) {
  const chips = []
  if (preset?.tier) {
    const tierOpt = taxonomy?.tier_group?.options?.find((o) => o.id === preset.tier)
    if (tierOpt?.label_en) chips.push(t(tierOpt.label_en))
  }
  const sel = preset?.selection && typeof preset.selection === 'object' ? preset.selection : {}
  const catMap = new Map((taxonomy?.categories || []).map((c) => [c.id, c]))
  for (const [catId, ids] of Object.entries(sel)) {
    const cat = catMap.get(catId)
    if (!cat || !Array.isArray(ids)) continue
    for (const optId of ids) {
      if (optId === 'acc_none' || optId === 'fh_none') continue
      const opt = (cat.options || []).find((o) => o.id === optId)
      if (!opt?.label_en) continue
      const labelKey = catId === 'skin_tone' && (opt.label_en === 'Fair' || opt.label_en === 'Light')
        ? `${opt.label_en} skin`
        : opt.label_en
      chips.push(t(labelKey))
    }
  }
  return chips
}

export function ReferencePickerModal({
  t,
  open,
  kind = 'image',
  slotContract = null,
  references,
  multiple = false,
  maxSelect = 1,
  alreadySelectedUrls = [],
  onClose,
  onPickUrl,
  onConfirmItems,
  onTriggerNativePick,
  onDirectUpload,
}) {
  const hintText = formatSlotHintText(t, slotContract, { includeBrowserNote: true })
  const acceptAttr = slotContract?.accept || (
    kind === 'video'
      ? 'video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm'
      : 'image/png,image/jpeg,image/webp,image/gif,image/bmp,image/tiff,image/heic,image/heif,.png,.jpg,.jpeg,.webp,.gif,.bmp,.tif,.tiff,.heic,.heif'
  )

  const tabs = useMemo(() => ([
    { id: 'all', label: t('All') },
    ...(kind === 'image' ? [{ id: 'library', label: t('Asset library') }] : []),
    { id: 'uploaded', label: t('Uploaded') },
    { id: 'generated', label: t('Generated') },
  ]), [kind, t])

  const alreadySet = useMemo(
    () => new Set(Array.isArray(alreadySelectedUrls) ? alreadySelectedUrls.filter(Boolean) : []),
    [alreadySelectedUrls],
  )

  const sourceLabelMap = useMemo(() => ({
    library: t('Asset library'),
    uploaded: t('Uploaded'),
    generated: t('Generated'),
  }), [t])

  const pickerItems = useMemo(() => {
    const rawItems = [
      ...(references?.library || []).map((item) => ({ item, bucket: 'library' })),
      ...(references?.uploaded || []).map((item) => ({ item, bucket: 'uploaded' })),
      ...(references?.generated || []).map((item) => ({ item, bucket: 'generated' })),
    ].filter(({ item }) => item && item.kind === kind && item.url)

    return rawItems.map(({ item, bucket }, idx) => {
      const src = item.source || bucket
      const title = item.title || item.name || item.filename || item.url
      const badgeLabel = sourceLabelMap[src] || ''
      return {
        id: `${src}:${item.id || idx}:${item.url}`,
        dedupeKey: item.url,
        title,
        badgeLabel,
        url: item.url,
        source: src,
        mediaKind: kind,
        searchText: [title, badgeLabel, item.mime].filter(Boolean).join(' '),
        alreadyAdded: Boolean(multiple && alreadySet.has(item.url)),
        mime: item.mime || '',
        sizeBytes: item.sizeBytes ?? item.size ?? undefined,
        raw: item,
      }
    })
  }, [references, kind, multiple, alreadySet, sourceLabelMap])

  const formatSelectionMeta = ({ selectedCount, remaining }) => {
    if (multiple) {
      if (Number.isFinite(remaining)) {
        return t('Selected {{count}}, {{remaining}} left')
          .replaceAll('{{count}}', String(selectedCount))
          .replaceAll('{{remaining}}', String(remaining))
      }
      return t('Selected {{count}}').replaceAll('{{count}}', String(selectedCount))
    }
    return selectedCount > 0 ? t('Selected 1 item') : t('No reference selected')
  }

  const handleConfirm = (selectedItems) => {
    if (!Array.isArray(selectedItems) || selectedItems.length === 0) return
    if (typeof onConfirmItems === 'function') {
      onConfirmItems(selectedItems)
      return
    }
    const first = selectedItems[0]
    if (first?.url) onPickUrl?.(first.url, first)
  }

  return (
    <MediaPickerDialogBase
      DialogComponent={ModalDialog}
      ButtonComponent={Button}
      open={open}
      onClose={onClose}
      title={kind === 'video' ? t('Add a reference video') : t('Add reference image')}
      tabs={tabs}
      defaultTab="all"
      items={pickerItems}
      multiple={multiple}
      {...(multiple && maxSelect != null ? { maxSelect } : {})}
      occupied={multiple ? alreadySet.size : 0}
      toolbarHint={hintText}
      searchPlaceholder={t('Search references')}
      searchAriaLabel={t('Search references')}
      emptyText={t('No references yet')}
      emptySearchText={t('No matching references')}
      showUploadCard
      uploadLabel={t('Local upload')}
      uploadDesc={t('Click or drop file')}
      accept={acceptAttr}
      alreadyLabel={t('Added')}
      missingLabel={t('File unavailable')}
      closeLabel={t('Close')}
      cancelLabel={t('Cancel')}
      confirmLabel={multiple ? t('Add selected') : t('Use selected')}
      selectionMetaFormatter={formatSelectionMeta}
      quickConfirmOnDoubleClick={!multiple}
      onUploadClick={(triggerBrowserInput) => onTriggerNativePick?.(kind, triggerBrowserInput)}
      onUploadFiles={(files) => onDirectUpload?.(files, kind)}
      onConfirm={handleConfirm}
    />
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
  onRegenerate,
  onSaveToAssetLibrary,
  onSaveLocalPreset,
  onDeleteTask,
  onFullscreen,
}) {
  const [stageTab, setStageTab] = useState('sheet')
  const taskId = task?.task_id || ''
  useEffect(() => {
    setStageTab('sheet')
  }, [taskId])

  if (!task || !open) return null
  const isVideo = ['motion', 'replace', 'recreate'].includes(task.kind)
  const meta = parseTaskMeta(task)
  const done = isSuccessStatus(task)
  const mvState = multiViewState(multiViewChild)
  const hasMvReady = Boolean(mvState === 'ready' && multiViewChild?.outputUrl)
  const showingMv = hasMvReady && stageTab === 'multiview'
  const activeUrl = showingMv ? multiViewChild.outputUrl : task.outputUrl
  const createdDisplay = formatCreatedAt(task.created_at || task.createdAt)
  const ratioDisplay = meta.aspect_ratio === 'adaptive' ? t('param.adaptive') : meta.aspect_ratio
  const rawDuration = meta.duration_sec ?? meta.duration
  const durationNum = Number(rawDuration)
  const durationDisplay = durationNum === -1
    ? t('param.autoDuration')
    : (Number.isFinite(durationNum) && durationNum > 0
      ? `${durationNum}s`
      : (rawDuration ? String(rawDuration) : ''))

  return (
    <Modal
      open={open}
      onClose={onClose}
      headless
      backdropBlur={false}
      title={t('Preview')}
      className="inf-modal-scope inf-lightbox-dialog"
    >
      <div className="inf-lightbox-split">
        <div className="inf-lightbox-stage">
          <div className="inf-lightbox-stage-bar">
            <span className="inf-row-wrap">
              {hasMvReady ? (
                <>
                  <Button
                    size="xs"
                    variant="outline"
                    className="inf-chip-btn"
                    data-active={stageTab === 'sheet' ? 'true' : 'false'}
                    onClick={() => setStageTab('sheet')}
                  >
                    {t('Character sheet')}
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    className="inf-chip-btn"
                    data-active={stageTab === 'multiview' ? 'true' : 'false'}
                    onClick={() => setStageTab('multiview')}
                  >
                    {t('Multi-view')}
                  </Button>
                </>
              ) : null}
            </span>
            {activeUrl ? (
              <IconButton size="sm" variant="secondary" aria-label={t('Fullscreen')} onClick={() => onFullscreen(activeUrl, isVideo && !showingMv)}>
                <IconMaximize size={14} />
              </IconButton>
            ) : null}
          </div>

          {activeUrl ? (
            isVideo && !showingMv ? (
              <video src={activeUrl} controls playsInline />
            ) : (
              <img src={activeUrl} alt={meta.brief || task.prompt || t('Preview')} />
            )
          ) : (
            <span className="inf-muted-text">{t('Preview unavailable')}</span>
          )}
        </div>

        <aside className="inf-lightbox-drawer">
          <div className="inf-drawer-head">
            <h3 className="inf-drawer-title">{t('Preview')}</h3>
            <IconButton size="sm" variant="ghost" aria-label={t('Close')} onClick={onClose}>
              <IconClose size={14} />
            </IconButton>
          </div>

          <div className="inf-drawer-scroll">
            <span className="inf-section-label">{t('Info')}</span>
            <div className="inf-kv-list">
              <div className="inf-kv-row">
                <span className="inf-kv-key">{t('Type')}</span>
                <span className="inf-kv-val">{t(isVideo ? 'Motion video' : 'Character')}</span>
              </div>
              <div className="inf-kv-row">
                <span className="inf-kv-key">{t('Status')}</span>
                <span className="inf-kv-val">{t(task.status || (done ? 'Success' : 'Running'))}</span>
              </div>
              {meta.resolution ? (
                <div className="inf-kv-row">
                  <span className="inf-kv-key">{t('Resolution')}</span>
                  <span className="inf-kv-val">{meta.resolution}</span>
                </div>
              ) : null}
              {ratioDisplay ? (
                <div className="inf-kv-row">
                  <span className="inf-kv-key">{t('Size')}</span>
                  <span className="inf-kv-val">{ratioDisplay}</span>
                </div>
              ) : null}
              {durationDisplay ? (
                <div className="inf-kv-row">
                  <span className="inf-kv-key">{t('Duration')}</span>
                  <span className="inf-kv-val">{durationDisplay}</span>
                </div>
              ) : null}
              {createdDisplay ? (
                <div className="inf-kv-row">
                  <span className="inf-kv-key">{t('Created At')}</span>
                  <span className="inf-kv-val">{createdDisplay}</span>
                </div>
              ) : null}
              <div className="inf-kv-row">
                <span className="inf-kv-key">{t('Model')}</span>
                <span className="inf-kv-val">{task.model || '-'}</span>
              </div>
              <div className="inf-kv-row">
                <span className="inf-kv-key">{t('Channel group')}</span>
                <span className="inf-kv-val">{task.group || t('Default group (auto)')}</span>
              </div>
            </div>

            {meta.brief || task.prompt ? (
              <div className="inf-prompt-box">
                <div className="inf-row-between">
                  <span className="inf-section-label">{t('Prompt')}</span>
                  <CopyButton text={meta.brief || task.prompt} label={t('Copy')} copiedLabel={t('Copied')} size="xs" />
                </div>
                <p className="inf-prompt-copy">{meta.brief || task.prompt}</p>
              </div>
            ) : null}

            {task.fail_reason ? (
              <p className="inf-alert-inline" role="alert">{task.fail_reason}</p>
            ) : null}
          </div>

          <div className="inf-drawer-foot">
            {done && !isVideo ? (
              <Button
                variant="primary"
                className="inf-cta-primary"
                leadingIcon={<IconVideoFilm size={14} />}
                onClick={() => {
                  onUseInMotion(task.outputUrl)
                  onClose()
                }}
              >
                {t('Turn to motion')}
              </Button>
            ) : isVideo && onRegenerate ? (
              <Button
                variant="primary"
                className="inf-cta-primary"
                leadingIcon={<IconRefreshOutline14 size={14} />}
                onClick={() => {
                  onRegenerate(task)
                  onClose()
                }}
              >
                {t('Regenerate')}
              </Button>
            ) : null}

            <div className="inf-row-wrap">
              {done && !isVideo && mvState === 'absent' ? (
                <Button size="sm" variant="outline" leadingIcon={<IconGrid size={13} />} onClick={() => onGenerateMultiView(task.task_id)}>
                  {t('Multi-view')}
                </Button>
              ) : null}
              {done && !isVideo ? (
                <>
                  <Button size="sm" variant="outline" leadingIcon={<IconBookmark size={13} />} onClick={() => onSaveToAssetLibrary(task)}>
                    {t('Save to asset library')}
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => onSaveLocalPreset(task)}>
                    {t('Save as local preset')}
                  </Button>
                </>
              ) : null}
              {activeUrl ? (
                <Button
                  size="sm"
                  variant="secondary"
                  leadingIcon={<IconDownload size={13} />}
                  onClick={() => triggerDownload(activeUrl, `${task.task_id}.${isVideo && !showingMv ? 'mp4' : 'png'}`)}
                >
                  {t('Download')}
                </Button>
              ) : null}
              <Button size="sm" variant="danger" leadingIcon={<IconTrash size={13} />} onClick={() => onDeleteTask(task.task_id)}>
                {t('Delete')}
              </Button>
            </div>
          </div>
        </aside>
      </div>
    </Modal>
  )
}

export function PresetPreviewDialog({ t, taxonomy, open, preset, onClose, onApply, onRemoveLocal }) {
  const [showAllChips, setShowAllChips] = useState(false)
  const presetId = preset?.id || ''
  useEffect(() => {
    setShowAllChips(false)
  }, [presetId])

  const allChips = useMemo(() => extractPresetChips(preset, taxonomy, t), [preset, taxonomy, t])
  if (!preset || !open) return null

  const visibleChips = showAllChips ? allChips : allChips.slice(0, 12)
  const imgUrl = preset.sheet?.path || preset.preview?.path || preset.previewUrl || ''

  return (
    <Modal
      open={open}
      onClose={onClose}
      headless
      backdropBlur={false}
      title={t(preset.name)}
      className="inf-modal-scope inf-lightbox-dialog"
    >
      <div className="inf-lightbox-split">
        <div className="inf-lightbox-stage">
          {imgUrl ? (
            <img src={imgUrl} alt={t(preset.name)} />
          ) : (
            <span className="inf-muted-text">{t('Preview unavailable')}</span>
          )}
        </div>

        <aside className="inf-lightbox-drawer">
          <div className="inf-drawer-head">
            <h3 className="inf-drawer-title">{t(preset.name)}</h3>
            <IconButton size="sm" variant="ghost" aria-label={t('Close')} onClick={onClose}>
              <IconClose size={14} />
            </IconButton>
          </div>

          <div className="inf-drawer-scroll">
            {allChips.length > 0 ? (
              <div className="inf-stack-sm">
                <div className="inf-row-between">
                  <span className="inf-section-label">{t('Character parameters')}</span>
                  {allChips.length > 12 ? (
                    <Button size="xs" variant="ghost" onClick={() => setShowAllChips((v) => !v)}>
                      {showAllChips ? t('Show less') : t('See all')}
                    </Button>
                  ) : null}
                </div>
                <div className="inf-chips-row">
                  {visibleChips.map((label, idx) => (
                    <span key={`${label}-${idx}`} className="inf-drawer-chip">{label}</span>
                  ))}
                </div>
              </div>
            ) : (
              <span className="inf-muted-text">{t('No traits selected')}</span>
            )}
          </div>

          <div className="inf-drawer-foot">
            <Button
              variant="primary"
              className="inf-cta-primary"
              onClick={() => {
                onApply(preset)
                onClose()
              }}
            >
              {t('Use this character')}
            </Button>
            {preset.isLocal && onRemoveLocal ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  onRemoveLocal(preset.id)
                  onClose()
                }}
              >
                {t('Remove')}
              </Button>
            ) : null}
          </div>
        </aside>
      </div>
    </Modal>
  )
}

export function MotionPresetDialog({ t, open, item, onClose, onApplyMotion, onApplyRecreate }) {
  const [expandPrompt, setExpandPrompt] = useState(false)
  const itemId = item?.id || ''
  useEffect(() => {
    setExpandPrompt(false)
  }, [itemId])

  if (!item || !open) return null
  const promptText = item.prompt || t(item.description || '')
  const modeLabel = item.mode === 'replace'
    ? t('Object swap')
    : item.mode === 'recreate'
      ? t('Viral Recreate')
      : t('Motion transfer')

  return (
    <Modal
      open={open}
      onClose={onClose}
      headless
      backdropBlur={false}
      title={t(item.title)}
      className="inf-modal-scope inf-lightbox-dialog"
    >
      <div className="inf-lightbox-split">
        <div className="inf-lightbox-stage">
          {item.videoUrl ? (
            <video src={item.videoUrl} poster={item.thumbPath} controls playsInline autoPlay muted loop />
          ) : item.thumbPath ? (
            <img src={item.thumbPath} alt={t(item.title)} />
          ) : (
            <span className="inf-muted-text">{t('Preview unavailable')}</span>
          )}
        </div>

        <aside className="inf-lightbox-drawer">
          <div className="inf-drawer-head">
            <h3 className="inf-drawer-title">{t(item.title)}</h3>
            <IconButton size="sm" variant="ghost" aria-label={t('Close')} onClick={onClose}>
              <IconClose size={14} />
            </IconButton>
          </div>

          <div className="inf-drawer-scroll">
            {promptText ? (
              <div className="inf-prompt-box">
                <div className="inf-row-between">
                  <span className="inf-section-label">{t('Prompt')}</span>
                  <span className="inf-row-wrap">
                    <CopyButton text={promptText} label={t('Copy')} copiedLabel={t('Copied')} size="xs" />
                    {promptText.length > 90 ? (
                      <Button size="xs" variant="ghost" onClick={() => setExpandPrompt((v) => !v)}>
                        {expandPrompt ? t('Show less') : t('See all')}
                      </Button>
                    ) : null}
                  </span>
                </div>
                <p className="inf-prompt-copy">
                  {expandPrompt || promptText.length <= 90 ? promptText : `${promptText.slice(0, 90)}...`}
                </p>
              </div>
            ) : null}

            <span className="inf-section-label">{t('Details')}</span>
            <div className="inf-kv-list">
              <div className="inf-kv-row">
                <span className="inf-kv-key">{t('Mode')}</span>
                <span className="inf-kv-val">{modeLabel}</span>
              </div>
              {item.durationSec ? (
                <div className="inf-kv-row">
                  <span className="inf-kv-key">{t('Video duration')}</span>
                  <span className="inf-kv-val">
                    {Number(item.durationSec) === -1 ? t('param.autoDuration') : `${item.durationSec} ${t('seconds')}`}
                  </span>
                </div>
              ) : null}
            </div>
          </div>

          <div className="inf-drawer-foot">
            <Button
              variant="primary"
              className="inf-cta-primary"
              onClick={() => {
                onApplyMotion(item)
                onClose()
              }}
            >
              {t('Use this motion')}
            </Button>
            <div className="inf-row-wrap">
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  onApplyRecreate(item)
                  onClose()
                }}
              >
                {t('Viral Recreate')}
              </Button>
              {item.videoUrl || item.thumbPath ? (
                <Button
                  size="sm"
                  variant="secondary"
                  leadingIcon={<IconDownload size={13} />}
                  onClick={() => triggerDownload(item.videoUrl || item.thumbPath, `${item.id || 'motion'}.${item.videoUrl ? 'mp4' : 'webp'}`)}
                >
                  {t('Download')}
                </Button>
              ) : null}
            </div>
          </div>
        </aside>
      </div>
    </Modal>
  )
}

export function MotionStyleDialog({ t, open, styles = [], selectedId = '', onClose, onSelect }) {
  const [draftId, setDraftId] = useState(selectedId || '')
  useEffect(() => {
    if (open) setDraftId(selectedId || '')
  }, [open, selectedId])

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      size="lg"
      className="inf-modal-scope inf-style-dialog"
      contentClassName="inf-style-dialog-body"
      title={t('Choose a style')}
      footer={(
        <div className="inf-row-wrap">
          <Button variant="secondary" onClick={onClose}>{t('Cancel')}</Button>
          <Button
            variant="primary"
            className="inf-pill-cta"
            onClick={() => {
              onSelect(draftId)
              onClose()
            }}
          >
            {t('Apply style')}
          </Button>
        </div>
      )}
    >
      <div className="inf-style-modal-grid">
        <div
          role="button"
          tabIndex={0}
          className="inf-style-card"
          data-style-id=""
          data-selected={!draftId ? 'true' : 'false'}
          aria-pressed={!draftId}
          onClick={() => setDraftId('')}
          onKeyDown={(e) => handleCardKeyDown(e, () => setDraftId(''))}
        >
          <div className="inf-style-preview-169">
            <IconClapperboard size={24} />
          </div>
          <div className="inf-style-card-meta">
            <span className="inf-style-card-title">{t('No style')}</span>
          </div>
        </div>

        {styles.map((style) => {
          const active = draftId === style.id
          return (
            <div
              key={style.id}
              role="button"
              tabIndex={0}
              className="inf-style-card"
              data-style-id={style.id}
              data-selected={active ? 'true' : 'false'}
              aria-pressed={active}
              onClick={() => setDraftId(style.id)}
              onKeyDown={(e) => handleCardKeyDown(e, () => setDraftId(style.id))}
            >
              <div className="inf-style-preview-169">
                {style.previewImageUrl ? (
                  <img src={style.previewImageUrl} alt={t(style.nameKey)} loading="lazy" />
                ) : (
                  <IconClapperboard size={22} />
                )}
              </div>
              <div className="inf-style-card-meta">
                <span className="inf-style-card-title">{t(style.nameKey)}</span>
                {style.summaryKey ? (
                  <span className="inf-style-card-sub">{t(style.summaryKey)}</span>
                ) : null}
              </div>
            </div>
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
      className="inf-modal-scope"
      title={t('Multi-view')}
      footer={(
        <div className="inf-row-wrap">
          {childTask?.outputUrl ? (
            <>
              <Button variant="secondary" leadingIcon={<IconBookmark size={14} />} onClick={() => onSaveToAssetLibrary(parentTask)}>
                {t('Save to asset library')}
              </Button>
              <Button variant="primary" leadingIcon={<IconVideoFilm size={14} />} onClick={() => { onUseInMotion(childTask.outputUrl); onClose() }}>
                {t('Turn to motion')}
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
      className="inf-modal-scope"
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
    <ModalDialog open={open} onClose={onClose} size="lg" className="inf-modal-scope" title={t('Fullscreen')}>
      <div className="inf-preview-media-box">
        {media.video ? <video src={media.url} controls autoPlay playsInline /> : <img src={media.url} alt="" />}
      </div>
    </ModalDialog>
  )
}
