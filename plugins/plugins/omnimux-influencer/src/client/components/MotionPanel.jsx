import { useMemo, useRef, useState } from 'react'
import { Badge, Button, IconButton } from 'dsh-ui-kit'
import { styleThumbnails } from '../domain/motion-style-helpers.js'
import { formatContractErrorMessage, formatSlotHintText, resolveListSeparator } from '../domain/media-contract.js'
import {
  IconChevronRight,
  IconClose,
  IconCube,
  IconFilmReel,
  IconPalette,
  IconPlus,
  IconShirt,
  IconShuffle,
  IconSparkle,
  IconUserFace,
  IconVideoFilm,
} from '../icons.jsx'

const MODE_BANNERS = {
  motion: {
    image: '/omnimux/influencer/static/motion-transfer-preview.webp',
    titleKey: 'Motion Transfer',
    descKey: 'Motion Transfer desc',
  },
  replace: {
    image: '/omnimux/influencer/static/object-swap-preview.webp',
    titleKey: 'Object Replace',
    descKey: 'Object Replace desc',
  },
  recreate: {
    image: '/omnimux/influencer/static/recreate-preview.webp',
    titleKey: 'Viral Recreate',
    descKey: 'Viral Recreate desc',
  },
}

function handleBoxKeyDown(e, action) {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault()
    action()
  }
}

function formatT(t, key, vars = {}) {
  let out = String(t(key) || key)
  for (const [k, v] of Object.entries(vars)) {
    out = out.replaceAll(`{{${k}}}`, String(v))
  }
  return out
}

function formatAspectLabel(ar, t) {
  return ar === 'adaptive' ? t('param.adaptive') : String(ar || '')
}

function formatDurationLabel(dur, t) {
  return Number(dur) === -1 ? t('param.autoDuration') : `${dur}s`
}

export function MotionPanel({
  t,
  motion,
  busy,
  planningBusy,
  onOpenCharPicker,
  onOpenVideoPicker,
  onOpenStyleModal,
  onPlanMotion,
  onPlanRecreate,
  onCancelRecreate,
  onGenerateMotion,
}) {
  const textareaRef = useRef(null)
  const [mentionOpen, setMentionOpen] = useState(false)
  const [promptOpen, setPromptOpen] = useState(false)
  const { mode, setMode, draft, constraints, effectiveParams } = motion
  const isZh = t('Navigation') === '导航'
  const mentionLang = isZh ? 'zh' : 'en'
  const mentionPrefix = isZh ? '@图 ' : '@image '
  const recreateStageKey = ['analyzing', 'redrawing', 'composing', 'ready'].includes(motion.recreateStage)
    ? motion.recreateStage
    : 'analyzing'

  const imgContract = motion.surfaceContract?.image
  const vidContract = motion.surfaceContract?.video
  const mediaValidation = motion.mediaValidation || {
    valid: true,
    errors: [],
    imageErrors: [],
    videoErrors: [],
    exceededImageIndices: [],
  }
  const imgSupported = imgContract ? Boolean(imgContract.supported) : true
  const vidSupported = vidContract ? Boolean(vidContract.supported) : true
  const maxImages = !imgSupported
    ? 0
    : (imgContract ? imgContract.max : (constraints.maxReferenceImages ?? null))
  const canAddMoreImages = imgSupported && (maxImages == null || draft.characterUrls.length < maxImages)
  const vidHint = vidSupported ? formatSlotHintText(t, vidContract, { includeBrowserNote: true }) : ''
  const imgHint = imgSupported ? formatSlotHintText(t, imgContract) : ''
  const listSep = resolveListSeparator(t)
  const imgCapLabel = !imgSupported
    ? t('Reference image unsupported by model')
    : (maxImages != null
        ? formatT(t, 'Up to {{n}} reference images', { n: maxImages })
        : t('Unlimited reference images'))
  const imgBadgeLabel = !imgSupported
    ? t('Unsupported')
    : (maxImages != null ? `${draft.characterUrls.length}/${maxImages}` : String(draft.characterUrls.length))

  const aspectChoices = constraints.aspectRatios?.length ? constraints.aspectRatios : ['9:16', '16:9', '1:1']
  const durationChoices = constraints.durations?.length ? constraints.durations : [5, 10]
  const resChoices = constraints.resolutions?.length ? constraints.resolutions : ['720p', '1080p']

  const banner = MODE_BANNERS[mode] || MODE_BANNERS.motion
  const promptExpanded = Boolean(promptOpen || draft.prompt?.trim() || planningBusy || !motion.mentionValidation.valid)

  const styleThumbs = useMemo(
    () => styleThumbnails(
      motion.selectedStyle
        ? [motion.selectedStyle, ...motion.allStyles.filter((s) => s.id !== motion.selectedStyle.id)]
        : motion.allStyles,
      3,
    ),
    [motion.selectedStyle, motion.allStyles],
  )

  const handlePromptChange = (e) => {
    const val = e.target.value.slice(0, 4000)
    motion.updateCurrent({ prompt: val })
    const pos = e.target.selectionStart ?? val.length
    const before = val.slice(0, pos)
    if (draft.characterUrls.length > 0 && /(?:^|\s)@$/.test(before)) {
      setMentionOpen(true)
    } else if (mentionOpen && !before.endsWith('@')) {
      setMentionOpen(false)
    }
  }

  const pickMentionIndex = (idx) => {
    const el = textareaRef.current
    const cursor = el?.selectionStart ?? draft.prompt.length
    motion.insertMention(idx, cursor, mentionLang)
    setMentionOpen(false)
  }

  return (
    <div className="inf-side-body">
      <div className="inf-side-scroll">
        {/* Mode Preview Hero Banner */}
        <section className="inf-mode-banner" data-mode={mode}>
          <div className="inf-mode-banner-media">
            <img src={banner.image} alt={t(banner.titleKey)} />
          </div>
          <div className="inf-mode-banner-copy">
            <div className="inf-mode-banner-title">{t(banner.titleKey)}</div>
            <div className="inf-mode-banner-desc">{t(banner.descKey)}</div>
          </div>
        </section>

        {/* 3 Mode Sub-Tabs */}
        <div className="inf-motion-tabs" role="radiogroup" aria-label={t('Motion mode')}>
          {[
            { id: 'motion', label: t('Motion transfer'), icon: <IconShuffle size={12} /> },
            { id: 'replace', label: t('Object swap'), icon: <IconCube size={12} /> },
            { id: 'recreate', label: t('Viral Recreate'), icon: <IconSparkle size={12} /> },
          ].map((item) => (
            <Button
              key={item.id}
              variant="ghost"
              size="xs"
              className="inf-motion-tab-btn"
              data-active={mode === item.id ? 'true' : 'false'}
              role="radio"
              aria-checked={mode === item.id}
              onClick={() => setMode(item.id)}
            >
              <span>{item.icon}</span>
              <span>{item.label}</span>
            </Button>
          ))}
        </div>

        {/* Assets Container */}
        <section className="inf-motion-card">
          <div className="inf-row-between">
            <span className="inf-row-wrap inf-section-label">
              <IconFilmReel size={14} />
              <span>{t('Assets')}</span>
            </span>
          </div>

          {/* Reference Video Slot */}
          {draft.videoUrl ? (
            <div className="inf-video-attached-box" data-error={mediaValidation.videoErrors.length > 0 ? 'true' : 'false'}>
              <span className="inf-row-wrap">
                <IconVideoFilm size={16} />
                <span className="inf-upload-box-title">
                  {mode === 'recreate' ? t('Video selected for AI recreation analysis') : t('Reference video selected')}
                </span>
              </span>
              <span className="inf-row-wrap">
                <Button size="xs" variant="ghost" disabled={!vidSupported} onClick={onOpenVideoPicker}>{t('Change')}</Button>
                <IconButton size="xs" variant="ghost" aria-label={t('Clear')} onClick={() => motion.updateCurrent({ videoUrl: '' })}>
                  <IconClose size={12} />
                </IconButton>
              </span>
            </div>
          ) : (
            <div
              role="button"
              tabIndex={vidSupported ? 0 : -1}
              aria-disabled={!vidSupported}
              className="inf-upload-box-dashed"
              data-filled="false"
              data-disabled={!vidSupported ? 'true' : 'false'}
              data-slot="video"
              aria-label={vidSupported
                ? (mode === 'recreate' ? t('Add a reference video') : t('Add reference video to extract motion'))
                : t('Reference video unsupported by model')}
              onClick={() => { if (vidSupported) onOpenVideoPicker() }}
              onKeyDown={(e) => { if (vidSupported) handleBoxKeyDown(e, onOpenVideoPicker) }}
            >
              <IconVideoFilm size={18} />
              <span className="inf-upload-box-title">
                {!vidSupported
                  ? t('Reference video unsupported by model')
                  : (mode === 'recreate' ? t('Add a reference video') : t('Add reference video to extract motion'))}
              </span>
              {vidHint ? <span className="inf-upload-box-hint">{vidHint}</span> : null}
            </div>
          )}

          {/* Reference Images Slot */}
          {draft.characterUrls.length > 0 ? (
            <div className="inf-stack-sm">
              <div className="inf-cast-grid">
                {draft.characterUrls.map((url, idx) => (
                  <div
                    key={url}
                    className="inf-cast-tile"
                    data-exceeded={mediaValidation.exceededImageIndices.includes(idx) ? 'true' : 'false'}
                  >
                    <img src={url} alt="" />
                    <span className="inf-cast-badge">{`${mentionPrefix}${idx + 1}`}</span>
                    <span className="inf-cast-remove">
                      <IconButton size="xs" variant="secondary" aria-label={t('Remove')} onClick={() => motion.removeCharacterAt(idx)}>
                        <IconClose size={11} />
                      </IconButton>
                    </span>
                  </div>
                ))}
                {canAddMoreImages ? (
                  <Button variant="ghost" className="inf-upload-box-dashed" onClick={onOpenCharPicker} aria-label={t('Add character')}>
                    <span className="inf-row-wrap">
                      <IconPlus size={15} />
                    </span>
                  </Button>
                ) : null}
              </div>
              <div className="inf-row-between">
                <span className="inf-card-caption">
                  {imgHint ? `${imgCapLabel}${listSep}${imgHint}` : imgCapLabel}
                </span>
                <Badge variant={mediaValidation.imageErrors.length > 0 ? 'error' : 'neutral'} size="sm">{imgBadgeLabel}</Badge>
              </div>
            </div>
          ) : (
            <div
              role="button"
              tabIndex={imgSupported ? 0 : -1}
              aria-disabled={!imgSupported}
              className="inf-upload-box-dashed"
              data-filled="false"
              data-disabled={!imgSupported ? 'true' : 'false'}
              data-slot="image"
              aria-label={imgSupported
                ? (mode === 'recreate' ? t('Add reference images') : t('Add character, product or clothing images'))
                : t('Reference image unsupported by model')}
              onClick={() => { if (imgSupported) onOpenCharPicker() }}
              onKeyDown={(e) => { if (imgSupported) handleBoxKeyDown(e, onOpenCharPicker) }}
            >
              <span className="inf-trio-icons" aria-hidden="true">
                <span className="inf-trio-dot"><IconUserFace size={12} /></span>
                <span className="inf-trio-dot"><IconCube size={12} /></span>
                <span className="inf-trio-dot"><IconShirt size={12} /></span>
              </span>
              <span className="inf-upload-box-title">
                {!imgSupported
                  ? t('Reference image unsupported by model')
                  : (mode === 'recreate' ? t('Add reference images') : t('Add character, product or clothing images'))}
              </span>
              <span className="inf-upload-box-hint">
                {imgHint ? `${imgCapLabel}${listSep}${imgHint}` : imgCapLabel}
              </span>
            </div>
          )}

          {!mediaValidation.valid ? (
            <div className="inf-contract-error" role="alert">
              {mediaValidation.errors.map((err, idx) => (
                <div key={`${err.code}-${idx}`}>{formatContractErrorMessage(t, err)}</div>
              ))}
            </div>
          ) : null}
        </section>

        {/* Style Container (Motion & Replace modes) */}
        {mode !== 'recreate' ? (
          <section className="inf-motion-card">
            <div className="inf-row-between">
              <span className="inf-row-wrap inf-section-label">
                <IconPalette size={14} />
                <span>{t('Style preset')}</span>
              </span>
            </div>
            <Button variant="ghost" className="inf-style-row" onClick={onOpenStyleModal}>
              <span className="inf-style-inner">
                <span className="inf-style-left">
                  <span className="inf-style-thumbs">
                    {styleThumbs.length > 0 ? (
                      styleThumbs.map((s) => <img key={s.id} src={s.thumbUrl} alt="" className="inf-style-thumb" />)
                    ) : (
                      <IconPalette size={15} />
                    )}
                  </span>
                  <span className="inf-acc-title">
                    {motion.selectedStyle ? t(motion.selectedStyle.nameKey) : t('Style preset')}
                  </span>
                </span>
                <span className="inf-style-action">
                  <span>{motion.selectedStyle ? t('Change') : t('Apply style')}</span>
                  <IconChevronRight size={13} />
                </span>
              </span>
            </Button>
          </section>
        ) : null}

        {/* Collapsible Prompt & Hub Params Card */}
        <section className="inf-motion-card">
          <div className="inf-row-between">
            <span className="inf-row-wrap inf-section-label">
              <IconSparkle size={14} />
              <span>{t('Prompt')}</span>
            </span>
            <div
              role="switch"
              tabIndex={0}
              aria-checked={promptExpanded}
              aria-label={t('Prompt')}
              className="inf-switch"
              onClick={() => setPromptOpen((v) => !v)}
              onKeyDown={(e) => handleBoxKeyDown(e, () => setPromptOpen((v) => !v))}
            >
              <span className="inf-switch-thumb" />
            </div>
          </div>

          {promptExpanded ? (
            <div className="inf-stack-sm">
              <div className="inf-row-between">
                <span className="inf-row-wrap">
                  {mode === 'recreate' ? (
                    planningBusy ? (
                      <Button size="xs" variant="danger" onClick={onCancelRecreate}>
                        {t('Cancel')} ({t(recreateStageKey)})
                      </Button>
                    ) : (
                      <Button
                        size="xs"
                        variant="secondary"
                        disabled={!mediaValidation.valid}
                        leadingIcon={<IconSparkle size={12} />}
                        onClick={onPlanRecreate}
                      >
                        {t('AI prompt')}
                      </Button>
                    )
                  ) : (
                    <>
                      {mode === 'motion' && draft.videoUrl ? (
                        <Button size="xs" variant="ghost" disabled={planningBusy || !mediaValidation.valid} onClick={() => onPlanMotion('reverse')}>
                          {t('Reverse prompt')}
                        </Button>
                      ) : null}
                      <Button size="xs" variant="secondary" disabled={planningBusy || !mediaValidation.valid} leadingIcon={<IconSparkle size={12} />} onClick={() => onPlanMotion('rewrite')}>
                        {t('Rewrite')}
                      </Button>
                    </>
                  )}
                </span>
                {mode === 'recreate' ? (
                  <Button
                    size="xs"
                    variant={draft.onlyText ? 'primary' : 'outline'}
                    onClick={() => motion.updateCurrent({ onlyText: !draft.onlyText })}
                  >
                    {t('Only text')}
                  </Button>
                ) : null}
              </div>

              <div className="inf-mention-wrap">
                {mentionOpen && draft.characterUrls.length > 0 ? (
                  <div className="inf-mention-popover" role="listbox">
                    {draft.characterUrls.map((url, idx) => (
                      <Button key={url} size="xs" variant="ghost" onClick={() => pickMentionIndex(idx + 1)}>
                        {`${mentionPrefix}${idx + 1}`}
                      </Button>
                    ))}
                  </div>
                ) : null}
                <textarea
                  ref={textareaRef}
                  className="inf-textarea"
                  value={draft.prompt}
                  onChange={handlePromptChange}
                  placeholder={mode === 'recreate'
                    ? t('Describe motion and camera action, type @ to tag character reference')
                    : t('Describe motion, camera angle, or scene details')}
                />
              </div>

              <div className="inf-row-between">
                <span className="inf-card-caption">{draft.prompt.length}/4000</span>
                {draft.prompt ? (
                  <Button size="xs" variant="ghost" onClick={() => motion.updateCurrent({ prompt: '' })}>
                    {t('Clear')}
                  </Button>
                ) : null}
              </div>

              {!motion.mentionValidation.valid ? (
                <Badge variant="error" size="sm">
                  {t('Reference tag exceeds attached cast count')}: {motion.mentionValidation.invalid.join(', ')}
                </Badge>
              ) : null}

              {/* Hub-Constrained Video Parameters (localized) */}
              <div className="inf-chips-row">
                {aspectChoices.map((ar) => (
                  <Button
                    key={ar}
                    size="xs"
                    variant="outline"
                    className="inf-chip-btn"
                    data-active={effectiveParams.aspectRatio === ar ? 'true' : 'false'}
                    onClick={() => motion.updateCurrent({ aspectRatio: ar })}
                  >
                    {formatAspectLabel(ar, t)}
                  </Button>
                ))}
              </div>
              <div className="inf-chips-row">
                {durationChoices.map((dur) => (
                  <Button
                    key={dur}
                    size="xs"
                    variant="outline"
                    className="inf-chip-btn"
                    data-active={effectiveParams.durationSec === dur ? 'true' : 'false'}
                    onClick={() => motion.updateCurrent({ durationSec: dur })}
                  >
                    {formatDurationLabel(dur, t)}
                  </Button>
                ))}
                {resChoices.map((res) => (
                  <Button
                    key={res}
                    size="xs"
                    variant="outline"
                    className="inf-chip-btn"
                    data-active={effectiveParams.resolution === res ? 'true' : 'false'}
                    onClick={() => motion.updateCurrent({ resolution: res })}
                  >
                    {res}
                  </Button>
                ))}
                {constraints.supportsSound !== false ? (
                  <Button
                    size="xs"
                    variant="outline"
                    className="inf-chip-btn"
                    data-active={effectiveParams.sound ? 'true' : 'false'}
                    onClick={() => motion.updateCurrent({ sound: !effectiveParams.sound })}
                  >
                    {effectiveParams.sound ? t('Sound On') : t('Sound Off')}
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null}
        </section>
      </div>

      <div className="inf-gen-bar">
        <div className="inf-gen-actions">
          <Button
            variant="primary"
            className="inf-cta-primary"
            disabled={busy || planningBusy || !motion.mentionValidation.valid || !mediaValidation.valid}
            loading={busy}
            onClick={onGenerateMotion}
          >
            {t('Generate video')}
          </Button>
        </div>
      </div>
    </div>
  )
}
