import { useEffect, useRef, useState } from 'react'
import { Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import { Badge, Button, IconCheckOutline16, IconChevronDownOutline14, IconRefreshOutline16 } from 'dsh-ui-kit'
import {
  TIKTOK_BRANDED_CONTENT_URL,
  TIKTOK_MUSIC_USAGE_URL,
  normalizeOfficialTikTokOptions,
} from '../official/tiktok-options.js'

const PRIVACY_LABEL_KEYS = {
  PUBLIC_TO_EVERYONE: 'ttPrivacyPublic',
  MUTUAL_FOLLOW_FRIENDS: 'ttPrivacyFriends',
  FOLLOWER_OF_CREATOR: 'ttPrivacyFollowers',
  SELF_ONLY: 'ttPrivacyPrivate',
}

function formatDurationBadge(sec) {
  if (typeof sec !== 'number' || !Number.isFinite(sec) || sec <= 0) return ''
  const total = Math.round(sec)
  if (total < 60) return `${total}s`
  const mins = Math.floor(total / 60)
  const rem = total % 60
  return rem === 0 ? `${mins}m` : `${mins}m ${rem}s`
}

function OptionalTooltip({ label, side, delayMs, portal, children }) {
  if (!label) return children
  return (
    <Tooltip label={label} side={side} delayMs={delayMs} portal={portal}>
      {children}
    </Tooltip>
  )
}

function isSafeHttpsUrl(raw) {
  return typeof raw === 'string' && /^https:\/\//i.test(raw.trim())
}

function CheckGlyph() {
  return (
    <svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2.2 6.2 4.8 8.8 9.8 3.2" />
    </svg>
  )
}

function CustomCheckbox({ checked, disabled, label, onToggle, testId }) {
  return (
    <button /* exempt-ui01: TikTok 合规自定义复选框控件 (role=checkbox) */
      type="button"
      role="checkbox"
      aria-checked={Boolean(checked)}
      aria-disabled={disabled ? 'true' : undefined}
      disabled={disabled}
      data-tt-check={testId}
      className="omnimux-social-tt-check"
      data-checked={checked ? 'true' : 'false'}
      onClick={() => {
        if (!disabled) onToggle?.(!checked)
      }}
    >
      <span className="omnimux-social-tt-check-box" aria-hidden="true">
        {checked ? <CheckGlyph /> : null}
      </span>
      <span>{label}</span>
    </button>
  )
}

function CustomSwitch({ checked, disabled, label, onToggle, testId }) {
  return (
    <button /* exempt-ui01: TikTok 合规开关控件 (role=switch) */
      type="button"
      role="switch"
      aria-checked={Boolean(checked)}
      aria-label={label}
      disabled={disabled}
      data-tt-switch={testId}
      className="omnimux-social-switch"
      onClick={() => {
        if (!disabled) onToggle?.(!checked)
      }}
    >
      <span className="omnimux-social-switch-thumb" />
    </button>
  )
}

/**
 * TikTok Official API compliance controls aligned with TikTok Direct Post UX Guidelines:
 * live creator_info strip, empty-default privacy selector with non-occluding right-side
 * Branded content conflict tooltip, unchecked interaction toggles, commercial content
 * disclosure, AI-generated content toggle, dynamic consent declaration, and inline
 * 4-step publish progress stepper.
 */
export function OfficialTikTokOptions({
  account,
  mode = 'video',
  creatorInfo = null,
  creatorLoading = false,
  creatorError = '',
  creatorRequiresReconnect = false,
  onRefreshCreatorInfo,
  onReconnectAccount,
  tiktokOptions,
  onPatchOptions,
  isAigc = false,
  onToggleAigc,
  suggestAigc = false,
  videoDurationSec = null,
  activeOfficialTask = null,
  onPublishAnother,
  t,
}) {
  const opts = normalizeOfficialTikTokOptions(tiktokOptions)
  const isDirectPost = account?.capabilities?.publish_direct === true
  const isPhoto = mode === 'image'
  const [privacyOpen, setPrivacyOpen] = useState(false)
  const privacyAnchorRef = useRef(null)

  useEffect(() => {
    if (!privacyOpen || typeof document === 'undefined') return undefined
    const handlePointerDown = (event) => {
      if (privacyAnchorRef.current && !privacyAnchorRef.current.contains(event.target)) {
        setPrivacyOpen(false)
      }
    }
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') setPrivacyOpen(false)
    }
    document.addEventListener('mousedown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [privacyOpen])

  const privacyLevels = Array.isArray(creatorInfo?.privacy_level_options)
    ? creatorInfo.privacy_level_options
    : []
  const overDuration = Boolean(
    mode === 'video' &&
    creatorInfo?.max_video_post_duration_sec &&
    typeof videoDurationSec === 'number' &&
    videoDurationSec > creatorInfo.max_video_post_duration_sec,
  )
  const brandedPrivateConflict = opts.branded_content && opts.privacy_level === 'SELF_ONLY'
  const commercialIncomplete = opts.commercial_content && !opts.your_brand && !opts.branded_content
  const disclosureText = opts.branded_content && opts.your_brand
    ? t(isPhoto ? 'ttLabelBothPhoto' : 'ttLabelBothVideo')
    : opts.branded_content
      ? t(isPhoto ? 'ttLabelPaidPhoto' : 'ttLabelPaidVideo')
      : opts.your_brand
        ? t(isPhoto ? 'ttLabelPromoPhoto' : 'ttLabelPromoVideo')
        : ''

  const selectedPrivacyLabel = opts.privacy_level
    ? t(PRIVACY_LABEL_KEYS[opts.privacy_level] || 'ttPrivacySelectPlaceholder')
    : t('ttPrivacySelectPlaceholder')

  const officialStage = activeOfficialTask?.officialStage || null
  const stepIndex = officialStage === 'upload'
    ? 0
    : officialStage === 'submit'
      ? 1
      : officialStage === 'processing'
        ? 2
        : officialStage === 'published' || officialStage === 'draft_sent'
          ? 3
          : -1

  return (
    <div className="omnimux-social-tt-panel" data-official-tiktok-options="true">
      {/* Live Creator Info Strip */}
      <div className="omnimux-social-tt-creator-bar" data-tt-creator-bar="true">
        <div className="omnimux-social-tt-creator-id">
          <span className="omnimux-social-tt-creator-name">
            {creatorLoading
              ? t('ttCreatorLoading')
              : creatorInfo?.creator_nickname || account?.displayName || account?.handle}
          </span>
          {!creatorLoading && (creatorInfo?.creator_username || account?.handle) && (
            <span className="omnimux-social-subline">
              {`@${String(creatorInfo?.creator_username || account?.handle || '').replace(/^@/, '')}`}
            </span>
          )}
          {!creatorLoading && creatorInfo?.max_video_post_duration_sec && mode === 'video' && (
            <Badge variant="neutral">
              {t('ttMaxDurationBadge').replace('{d}', formatDurationBadge(creatorInfo.max_video_post_duration_sec))}
            </Badge>
          )}
        </div>
        <div className="omnimux-social-row">
          <Button
            variant="ghost"
            size="xs"
            leadingIcon={<IconRefreshOutline16 size={13} />}
            loading={creatorLoading}
            onClick={onRefreshCreatorInfo}
            data-tt-refresh-creator="true"
          >
            {t('refresh')}
          </Button>
        </div>
      </div>

      {/* Token expired / error / cannot_post / over-duration alerts */}
      {(creatorError || creatorInfo?.can_post === false || account?.loginState === 'expired') && (
        <div className="omnimux-social-notice" data-tone="error" role="alert" data-tt-error-banner="true">
          <div className="omnimux-social-notice-col">
            <span>
              {creatorError || creatorInfo?.cannot_post_reason || t('ttTokenExpiredDesc')}
            </span>
          </div>
          {(creatorRequiresReconnect || account?.loginState === 'expired') && onReconnectAccount && (
            <Button variant="primary" size="xs" onClick={onReconnectAccount} data-tt-reconnect-btn="true">
              {t('ttReconnectBtn')}
            </Button>
          )}
        </div>
      )}

      {overDuration && (
        <div className="omnimux-social-notice" data-tone="error" role="alert" data-tt-over-duration="true">
          <span>
            {t('ttVideoTooLongError')
              .replace('{actual}', `${Math.ceil(videoDurationSec)}s`)
              .replace('{max}', `${creatorInfo.max_video_post_duration_sec}s`)}
          </span>
        </div>
      )}

      {/* Draft-only fallback */}
      {!isDirectPost ? (
        <div className="omnimux-social-notice" data-tone="info" role="status" data-tt-draft-only-banner="true">
          <span>{t('ttDraftOnlyNotice')}</span>
        </div>
      ) : (
        <>
          <div className="omnimux-social-tt-grid-2">
          {/* Privacy Level Dropdown (empty default, strictly from creator_info) */}
          <div className="omnimux-social-field-group">
            <div className="omnimux-social-field-head">
              <span className="omnimux-social-field-label">{t('ttPrivacyLabel')}</span>
              {!opts.privacy_level && (
                <span className="omnimux-social-muted-tag">{t('ttPrivacyRequiredHint')}</span>
              )}
            </div>
            <div className="omnimux-social-tt-select-wrap" ref={privacyAnchorRef}>
              <button /* exempt-ui01: TikTok 隐私下拉触发器 (aria-haspopup=listbox) */
                type="button"
                data-tt-privacy-trigger="true"
                aria-haspopup="listbox"
                aria-expanded={privacyOpen}
                className="omnimux-social-tt-select-trigger"
                data-empty={!opts.privacy_level ? 'true' : 'false'}
                disabled={creatorLoading || privacyLevels.length === 0}
                onClick={() => setPrivacyOpen((prev) => !prev)}
              >
                <span>{selectedPrivacyLabel}</span>
                <IconChevronDownOutline14 size={12} />
              </button>
              {privacyOpen && (
                <div className="omnimux-social-tt-select-menu" role="listbox" aria-label={t('ttPrivacyLabel')}>
                  {privacyLevels.map((level) => {
                    const isSelfOnly = level === 'SELF_ONLY'
                    const blockedByBranded = isSelfOnly && opts.branded_content
                    const label = t(PRIVACY_LABEL_KEYS[level] || level)
                    const selected = opts.privacy_level === level
                    const optionNode = (
                      <button /* exempt-ui01: TikTok 隐私下拉选项 (role=option，支持禁用项独立右侧 Tooltip) */
                        key={level}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        aria-disabled={blockedByBranded ? 'true' : undefined}
                        disabled={blockedByBranded}
                        data-tt-privacy-option={level}
                        className="omnimux-social-tt-select-option"
                        data-selected={selected ? 'true' : 'false'}
                        data-disabled={blockedByBranded ? 'true' : 'false'}
                        onClick={() => {
                          if (blockedByBranded) return
                          onPatchOptions?.({ privacy_level: level })
                          setPrivacyOpen(false)
                        }}
                      >
                        <span>{label}</span>
                        {selected ? <IconCheckOutline16 size={13} /> : null}
                      </button>
                    )
                    if (blockedByBranded) {
                      return (
                        <Tooltip
                          key={level}
                          label={t('ttBrandedPrivateConflict')}
                          side="right"
                          delayMs={0}
                          portal
                        >
                          <div className="omnimux-social-tt-option-tip-wrap" data-tt-branded-tip-anchor="true">
                            {optionNode}
                          </div>
                        </Tooltip>
                      )
                    }
                    return optionNode
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Interactions (unchecked by default; creator-disabled items greyed out) */}
          <div className="omnimux-social-field-group">
            <span className="omnimux-social-field-label">{t('ttInteractionsLabel')}</span>
            <div className="omnimux-social-tt-check-row">
              <OptionalTooltip
                label={creatorInfo?.comment_disabled ? t('ttDisabledByCreatorHint') : ''}
                side="top"
                portal
              >
                <span>
                  <CustomCheckbox
                    checked={creatorInfo?.comment_disabled ? false : opts.allow_comment}
                    disabled={Boolean(creatorInfo?.comment_disabled)}
                    label={t('ttAllowComment')}
                    testId="comment"
                    onToggle={(checked) => onPatchOptions?.({ allow_comment: checked })}
                  />
                </span>
              </OptionalTooltip>
              {!isPhoto && (
                <>
                  <OptionalTooltip
                    label={creatorInfo?.duet_disabled ? t('ttDisabledByCreatorHint') : ''}
                    side="top"
                    portal
                  >
                    <span>
                      <CustomCheckbox
                        checked={creatorInfo?.duet_disabled ? false : opts.allow_duet}
                        disabled={Boolean(creatorInfo?.duet_disabled)}
                        label={t('ttAllowDuet')}
                        testId="duet"
                        onToggle={(checked) => onPatchOptions?.({ allow_duet: checked })}
                      />
                    </span>
                  </OptionalTooltip>
                  <OptionalTooltip
                    label={creatorInfo?.stitch_disabled ? t('ttDisabledByCreatorHint') : ''}
                    side="top"
                    portal
                  >
                    <span>
                      <CustomCheckbox
                        checked={creatorInfo?.stitch_disabled ? false : opts.allow_stitch}
                        disabled={Boolean(creatorInfo?.stitch_disabled)}
                        label={t('ttAllowStitch')}
                        testId="stitch"
                        onToggle={(checked) => onPatchOptions?.({ allow_stitch: checked })}
                      />
                    </span>
                  </OptionalTooltip>
                </>
              )}
            </div>
          </div>
          </div>

          {/* Commercial Content Disclosure */}
          <div className="omnimux-social-field-group">
            <div className="omnimux-social-tt-switch-line">
              <div className="omnimux-social-tt-switch-copy">
                <span className="omnimux-social-field-label">{t('ttCommercialTitle')}</span>
                <span className="omnimux-social-subline">{t('ttCommercialDesc')}</span>
              </div>
              <CustomSwitch
                checked={opts.commercial_content}
                label={t('ttCommercialTitle')}
                testId="commercial"
                onToggle={(next) =>
                  onPatchOptions?.({
                    commercial_content: next,
                    ...(next ? {} : { your_brand: false, branded_content: false }),
                  })
                }
              />
            </div>

            {opts.commercial_content && (
              <div className="omnimux-social-tt-disclosure-box" data-tt-disclosure-box="true">
                <div className="omnimux-social-tt-check-row">
                  <CustomCheckbox
                    checked={opts.your_brand}
                    label={t('ttYourBrand')}
                    testId="your-brand"
                    onToggle={(checked) => onPatchOptions?.({ your_brand: checked })}
                  />
                  <OptionalTooltip
                    label={opts.privacy_level === 'SELF_ONLY' ? t('ttBrandedPrivateConflict') : ''}
                    side="right"
                    portal
                  >
                    <span>
                      <CustomCheckbox
                        checked={opts.branded_content}
                        disabled={opts.privacy_level === 'SELF_ONLY'}
                        label={t('ttBrandedContent')}
                        testId="branded-content"
                        onToggle={(checked) => onPatchOptions?.({ branded_content: checked })}
                      />
                    </span>
                  </OptionalTooltip>
                </div>
                {disclosureText && (
                  <div className="omnimux-social-subline" data-tt-disclosure-label="true">
                    {disclosureText}
                  </div>
                )}
                {commercialIncomplete && (
                  <div className="omnimux-social-field-error" data-tt-disclosure-incomplete="true">
                    {t('ttCommercialRequiredHint')}
                  </div>
                )}
                {brandedPrivateConflict && (
                  <div className="omnimux-social-field-error" data-tt-branded-conflict="true">
                    {t('ttBrandedPrivateConflict')}
                  </div>
                )}
              </div>
            )}
          </div>
        </>
      )}

      {/* AI-Generated Content (optional toggle, off by default) */}
      <div className="omnimux-social-tt-switch-line">
        <div className="omnimux-social-tt-switch-copy">
          <div className="omnimux-social-row">
            <span className="omnimux-social-field-label">{t('ttAigcLabel')}</span>
            {suggestAigc && (
              <Badge variant="info">{t('ttAigcSuggestedBadge')}</Badge>
            )}
          </div>
          <span className="omnimux-social-subline">{t('ttAigcDesc')}</span>
        </div>
        <CustomSwitch
          checked={isAigc}
          label={t('ttAigcLabel')}
          testId="aigc"
          onToggle={(next) => onToggleAigc?.(next)}
        />
      </div>

      {/* Dynamic Consent Declaration */}
      <div className="omnimux-social-tt-consent" data-tt-consent="true">
        <span className="omnimux-social-subline">
          {opts.branded_content ? (
            <>
              {t('ttConsentPrefix')}
              {' '}
              <a
                href={TIKTOK_BRANDED_CONTENT_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="omnimux-social-tt-link"
              >
                {t('ttBrandedPolicyLink')}
              </a>
              {' '}
              {t('ttConsentAnd')}
              {' '}
              <a
                href={TIKTOK_MUSIC_USAGE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="omnimux-social-tt-link"
              >
                {t('ttMusicPolicyLink')}
              </a>
              .
            </>
          ) : (
            <>
              {t('ttConsentPrefix')}
              {' '}
              <a
                href={TIKTOK_MUSIC_USAGE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="omnimux-social-tt-link"
              >
                {t('ttMusicPolicyLink')}
              </a>
              .
            </>
          )}
        </span>
        {isDirectPost && (
          <span className="omnimux-social-subline" data-tt-consent-processing-hint="true">
            {t('ttProcessingHint')}
          </span>
        )}
      </div>

      {/* Inline 4-Step Publish Stepper */}
      {activeOfficialTask && stepIndex >= 0 && (
        <div className="omnimux-social-tt-stepper" data-tt-stepper="true" data-stage={officialStage}>
          <div className="omnimux-social-tt-steps">
            {[
              { key: 'upload', label: t('ttStepUpload') },
              { key: 'submit', label: t('ttStepSubmit') },
              { key: 'processing', label: t('ttStepProcessing') },
              { key: 'done', label: officialStage === 'draft_sent' ? t('ttStepDraftSent') : t('ttStepPublished') },
            ].map((step, idx) => (
              <div
                key={step.key}
                className="omnimux-social-tt-step"
                data-state={idx < stepIndex || stepIndex === 3 ? 'done' : idx === stepIndex ? 'active' : 'pending'}
              >
                <span className="omnimux-social-tt-step-dot">{idx < stepIndex || stepIndex === 3 ? <CheckGlyph /> : idx + 1}</span>
                <span>{step.label}</span>
              </div>
            ))}
          </div>
          {officialStage === 'processing' && (
            <div className="omnimux-social-subline" data-tt-processing-note="true">
              {t('ttProcessingHint')}
            </div>
          )}
          {(officialStage === 'published' || officialStage === 'draft_sent') && (
            <div className="omnimux-social-row">
              {isSafeHttpsUrl(activeOfficialTask.publishedUrl) && (
                <a
                  href={activeOfficialTask.publishedUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="omnimux-social-tt-link"
                  data-tt-view-on-tiktok="true"
                >
                  {t('ttViewOnTikTok')}
                </a>
              )}
              {onPublishAnother && (
                <Button variant="secondary" size="xs" onClick={onPublishAnother}>
                  {t('ttPublishAnother')}
                </Button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
