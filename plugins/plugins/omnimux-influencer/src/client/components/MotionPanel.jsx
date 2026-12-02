import { useMemo, useRef, useState } from 'react'
import { Badge, Button, IconButton } from 'dsh-ui-kit'
import { styleThumbnails } from '../domain/motion-style-helpers.js'
import {
  IconChevronRight,
  IconClose,
  IconPalette,
  IconPlus,
  IconSparkle,
  IconUpload,
  IconVideoFilm,
} from '../icons.jsx'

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
  const { mode, setMode, draft, constraints, effectiveParams } = motion
  const isZh = t('Navigation') === '导航'
  const mentionLang = isZh ? 'zh' : 'en'
  const mentionPrefix = isZh ? '@图 ' : '@image '
  const recreateStageKey = ['analyzing', 'redrawing', 'composing', 'ready'].includes(motion.recreateStage)
    ? motion.recreateStage
    : 'analyzing'

  const aspectChoices = constraints.aspectRatios?.length ? constraints.aspectRatios : ['9:16', '16:9', '1:1']
  const durationChoices = constraints.durations?.length ? constraints.durations : [5, 10]
  const resChoices = constraints.resolutions?.length ? constraints.resolutions : ['720p', '1080p']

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
    if (mode === 'recreate' && draft.characterUrls.length > 0 && /(?:^|\s)@$/.test(before)) {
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
        {/* Source Mode Switcher */}
        <div className="inf-seg inf-seg-pill" role="radiogroup" aria-label={t('Motion mode')}>
          {[
            { id: 'motion', label: t('Motion transfer') },
            { id: 'replace', label: t('Object swap') },
            { id: 'recreate', label: t('Recreate') },
          ].map((item) => (
            <Button
              key={item.id}
              variant="ghost"
              size="sm"
              className="inf-seg-btn"
              data-active={mode === item.id ? 'true' : 'false'}
              role="radio"
              aria-checked={mode === item.id}
              onClick={() => setMode(item.id)}
            >
              {item.label}
            </Button>
          ))}
        </div>

        {/* Recreate vs Motion/Replace Slots */}
        {mode === 'recreate' ? (
          <div className="inf-stack-sm">
            <span className="inf-section-label">{t('Reference video')}</span>
            <Button
              variant="ghost"
              className="inf-media-slot"
              data-filled={Boolean(draft.videoUrl)}
              onClick={onOpenVideoPicker}
            >
              <span className="inf-slot-inner">
                {draft.videoUrl ? (
                  <>
                    <IconVideoFilm size={18} />
                    <span className="inf-opt-label">{t('Reference video selected')}</span>
                  </>
                ) : (
                  <>
                    <IconUpload size={16} />
                    <span>{t('Add a reference video')}</span>
                  </>
                )}
              </span>
            </Button>
            {draft.videoUrl ? (
              <div className="inf-row-between">
                <span className="inf-card-caption">{t('Video selected for AI recreation analysis')}</span>
                <Button size="xs" variant="ghost" onClick={() => motion.updateCurrent({ videoUrl: '' })}>{t('Clear')}</Button>
              </div>
            ) : null}

            <div className="inf-row-between">
              <span className="inf-section-label">{t('Character references (up to 4)')}</span>
              <Badge variant="neutral" size="sm">{draft.characterUrls.length}/4</Badge>
            </div>
            <div className="inf-cast-grid">
              {draft.characterUrls.map((url, idx) => (
                <div key={url} className="inf-cast-tile">
                  <img src={url} alt="" />
                  <span className="inf-cast-badge">{`${mentionPrefix}${idx + 1}`}</span>
                  <span className="inf-cast-remove">
                    <IconButton size="xs" variant="secondary" aria-label={t('Remove')} onClick={() => motion.removeCharacterAt(idx)}>
                      <IconClose size={11} />
                    </IconButton>
                  </span>
                </div>
              ))}
              {draft.characterUrls.length < 4 ? (
                <Button variant="ghost" className="inf-media-slot" onClick={onOpenCharPicker}>
                  <span className="inf-slot-inner">
                    <IconPlus size={16} />
                    <span>{t('Add character')}</span>
                  </span>
                </Button>
              ) : null}
            </div>
          </div>
        ) : (
          <div className="inf-slot-grid">
            <div className="inf-stack-sm">
              <Button
                variant="ghost"
                className="inf-media-slot"
                data-filled={draft.characterUrls.length > 0}
                onClick={onOpenCharPicker}
              >
                <span className="inf-slot-inner">
                  {draft.characterUrls[0] ? (
                    <img src={draft.characterUrls[0]} alt="" className="inf-slot-preview" />
                  ) : (
                    <>
                      <IconPlus size={16} />
                      <span>{mode === 'replace' ? t('Replacement') : t('Character')}</span>
                    </>
                  )}
                </span>
              </Button>
              {draft.characterUrls.length > 0 ? (
                <div className="inf-row-between">
                  <Badge variant="neutral" size="sm">{draft.characterUrls.length} {t('Selected')}</Badge>
                  <Button size="xs" variant="ghost" onClick={() => motion.removeCharacterAt(0)}>{t('Clear')}</Button>
                </div>
              ) : null}
            </div>

            <div className="inf-stack-sm">
              <Button
                variant="ghost"
                className="inf-media-slot"
                data-filled={Boolean(draft.videoUrl)}
                onClick={onOpenVideoPicker}
              >
                <span className="inf-slot-inner">
                  <IconVideoFilm size={16} />
                  <span>{draft.videoUrl ? t('Video ready') : t('Motion video')}</span>
                </span>
              </Button>
              {draft.videoUrl ? (
                <div className="inf-row-between">
                  <Badge variant="brand" size="sm">{t('Ready')}</Badge>
                  <Button size="xs" variant="ghost" onClick={() => motion.updateCurrent({ videoUrl: '' })}>{t('Clear')}</Button>
                </div>
              ) : null}
            </div>
          </div>
        )}

        {/* Style Preset Row */}
        {mode !== 'recreate' ? (
          <Button variant="ghost" className="inf-style-row" onClick={onOpenStyleModal}>
            <span className="inf-style-inner">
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
              <IconChevronRight size={14} />
            </span>
          </Button>
        ) : null}

        {/* Prompt + AI Planner Controls */}
        <div className="inf-stack-sm">
          <div className="inf-row-between">
            <span className="inf-section-label">{t('Prompt')}</span>
            <span className="inf-row-wrap">
              {mode === 'recreate' ? (
                planningBusy ? (
                  <Button size="xs" variant="danger" onClick={onCancelRecreate}>
                    {t('Cancel')} ({t(recreateStageKey)})
                  </Button>
                ) : (
                  <Button size="xs" variant="secondary" leadingIcon={<IconSparkle size={12} />} onClick={onPlanRecreate}>
                    {t('AI prompt')}
                  </Button>
                )
              ) : (
                <>
                  {mode === 'motion' && draft.videoUrl ? (
                    <Button size="xs" variant="ghost" disabled={planningBusy} onClick={() => onPlanMotion('reverse')}>
                      {t('Reverse prompt')}
                    </Button>
                  ) : null}
                  <Button size="xs" variant="secondary" disabled={planningBusy} leadingIcon={<IconSparkle size={12} />} onClick={() => onPlanMotion('rewrite')}>
                    {t('Rewrite')}
                  </Button>
                </>
              )}
            </span>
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
            <span className="inf-row-wrap">
              {mode === 'recreate' ? (
                <Button
                  size="xs"
                  variant={draft.onlyText ? 'primary' : 'outline'}
                  onClick={() => motion.updateCurrent({ onlyText: !draft.onlyText })}
                >
                  {t('Only text')}
                </Button>
              ) : null}
              {draft.prompt ? (
                <Button size="xs" variant="ghost" onClick={() => motion.updateCurrent({ prompt: '' })}>
                  {t('Clear')}
                </Button>
              ) : null}
            </span>
          </div>
          {!motion.mentionValidation.valid ? (
            <Badge variant="error" size="sm">
              {t('Reference tag exceeds attached cast count')}: {motion.mentionValidation.invalid.join(', ')}
            </Badge>
          ) : null}
        </div>

        {/* Dynamic Model-Constrained Video Parameters */}
        <div className="inf-stack-sm">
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
                {ar}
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
                {`${dur}s`}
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
      </div>

      <div className="inf-gen-bar">
        <div className="inf-gen-actions">
          <Button
            variant="primary"
            className="inf-cta-primary"
            disabled={busy || planningBusy || !motion.mentionValidation.valid}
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
