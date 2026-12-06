import { useMemo, useRef, useState } from 'react'
import { Badge, Button, DropdownSelect, InputField } from 'dsh-ui-kit'
import { hasDesktopFilePicker, requestFilePicker } from 'dsh-ui-kit/native-file-picker'
import { api } from './api.js'
import { PlatformGlyph, SOCIAL_PLATFORMS } from './platforms.js'
import { formatFileSize, normalizeTagInput, resolvePlatformCapabilitiesForMode } from './publish-capabilities.js'
import { PublishPreviewCard } from './PublishPreviewCard.jsx'

const MODE_LABEL_KEY = {
  video: 'pubModeVideo',
  image: 'pubModeImage',
  text: 'pubModeText',
}

const VISIBILITY_LABEL_KEY = {
  public: 'pubVisPublic',
  friends: 'pubVisFriends',
  private: 'pubVisPrivate',
  unlisted: 'pubVisUnlisted',
}

function UploadCloudGlyph() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M8 10V3m0 0L5.3 5.7M8 3l2.7 2.7" />
      <path d="M2.5 10.5v2a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-2" />
    </svg>
  )
}

function CloseGlyph({ size = 12 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 12 12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M3 3l6 6M9 3 3 9" />
    </svg>
  )
}

function ArrowGlyph({ direction = 'left' }) {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 12 12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {direction === 'left'
        ? <path d="M9.5 6H2.5m0 0L5 3.5M2.5 6 5 8.5" />
        : <path d="M2.5 6h7m0 0L7 3.5M9.5 6 7 8.5" />}
    </svg>
  )
}

export function PublishComposer({
  accounts = [],
  platform,
  onPlatformChange,
  selectedAccountIds = [],
  onToggleAccount,
  onSelectAllAccounts,
  onClearAccounts,
  mode,
  onModeChange,
  title,
  onTitleChange,
  caption,
  onCaptionChange,
  tags = [],
  onTagsChange,
  visibility,
  onVisibilityChange,
  headless,
  onHeadlessChange,
  mediaItems = [],
  onStageLocalPaths,
  onUploadWebFiles,
  onRemoveMediaItem,
  onMoveMediaItem,
  uploadingMedia = false,
  onNotify,
  onOpenAccounts,
  onCancel,
  onSaveDraft,
  onPublishNow,
  canSubmit = false,
  busyKey = null,
  t,
}) {
  const fileInputRef = useRef(null)
  const tagInputRef = useRef(null)
  const composingRef = useRef(false)
  const [dragging, setDragging] = useState(false)
  const [tagDraft, setTagDraft] = useState('')

  const capability = useMemo(
    () => resolvePlatformCapabilitiesForMode(platform, mode),
    [platform, mode],
  )

  const accountCounts = useMemo(() => {
    const map = new Map()
    for (const acc of accounts) {
      if (acc.status === 'archived') continue
      map.set(acc.platform, (map.get(acc.platform) || 0) + 1)
    }
    return map
  }, [accounts])

  const eligibleAccounts = useMemo(
    () => accounts.filter((a) => a.platform === platform && a.status !== 'archived'),
    [accounts, platform],
  )

  const selectedAccounts = useMemo(
    () => eligibleAccounts.filter((a) => selectedAccountIds.includes(a.id)),
    [eligibleAccounts, selectedAccountIds],
  )

  const visibilityOptions = useMemo(
    () => capability.visibilities.map((v) => ({ value: v, label: t(VISIBILITY_LABEL_KEY[v] || 'pubVisPublic') })),
    [capability.visibilities, t],
  )

  const acceptAttr = mode === 'video'
    ? 'video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm,.m4v'
    : 'image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp'

  const triggerMediaPicker = async () => {
    if (hasDesktopFilePicker()) {
      const extensions = mode === 'video' ? ['mp4', 'mov', 'webm', 'm4v'] : ['jpg', 'jpeg', 'png', 'webp']
      const res = await requestFilePicker(
        {
          kind: 'file',
          multiple: mode !== 'video',
          extensions,
          prompt: t('pubPickMedia'),
        },
        async () => ({ ok: false, status: 503, body: { path: null, paths: [] } }),
      )
      if (!res?.ok) {
        if (res?.body?.message) onNotify?.(res.body.message, true)
        return
      }
      const paths = Array.isArray(res.body?.paths) && res.body.paths.length > 0
        ? res.body.paths
        : res.body?.path
          ? [res.body.path]
          : []
      if (paths.length > 0 && typeof onStageLocalPaths === 'function') {
        await onStageLocalPaths(paths)
      }
      return
    }
    fileInputRef.current?.click()
  }

  const commitTagDraft = (rawText) => {
    const next = normalizeTagInput(rawText, tags)
    if (next.length !== tags.length) onTagsChange(next)
    setTagDraft('')
  }

  const titleCountText = capability.titleMax
    ? `${title.length} / ${capability.titleMax}`
    : `${title.length} ${t('pubCharsUnit')}`
  const titleOverLimit = Boolean(capability.titleMax && title.length > capability.titleMax)
  const titleNearLimit = Boolean(capability.titleMax && !titleOverLimit && title.length >= capability.titleMax - 2)

  const readinessHint = uploadingMedia
    ? t('pubUploadingHint')
    : selectedAccountIds.length === 0
      ? t('pubNeedAccountHint')
      : (!title.trim() && !caption.trim())
          ? t('pubNeedContentHint')
          : titleOverLimit
            ? t('pubTitleTooLongHint')
            : ''

  return (
    <div className="omnimux-social-pub-workbench">
      <div className="omnimux-social-card omnimux-social-pub-form">
        {/* Platform Selector */}
        <div className="omnimux-social-field-group">
          <div className="omnimux-social-field-head">
            <span className="omnimux-social-field-label">{t('fieldPlatform')}</span>
            {capability.titleMax ? (
              <Badge variant="info">{t('pubTitleLimitHint').replace('{n}', String(capability.titleMax))}</Badge>
            ) : capability.visibilities.length === 1 ? (
              <Badge variant="neutral">{t('pubMediaOnlyPublicHint')}</Badge>
            ) : null}
          </div>
          <div className="omnimux-social-platform-bar" role="group" aria-label={t('fieldPlatform')}>
            {SOCIAL_PLATFORMS.map((p) => {
              const count = accountCounts.get(p.id) || 0
              const active = p.id === platform
              return (
                <Button
                  key={p.id}
                  variant="outline"
                  size="sm"
                  staticScale
                  className="omnimux-social-platform-pill"
                  data-platform-pill={p.id}
                  data-active={active ? 'true' : 'false'}
                  onClick={() => onPlatformChange(p.id)}
                >
                  <PlatformGlyph platform={p.id} size={13} />
                  <span>{p.label}</span>
                  <span className="omnimux-social-platform-count">{count}</span>
                </Button>
              )
            })}
          </div>
        </div>

        {/* Account Selection */}
        <div className="omnimux-social-field-group">
          <div className="omnimux-social-field-head">
            <span className="omnimux-social-field-label">{t('pubFieldAccounts')}</span>
            <div className="omnimux-social-row">
              <span className="omnimux-social-char-count">
                {t('pubSelectedAccountsCount').replace('{n}', String(selectedAccounts.length))}
              </span>
              {eligibleAccounts.length > 0 && (
                <>
                  <Button variant="ghost" size="xs" onClick={onSelectAllAccounts}>
                    {t('pubSelectAllAccounts')}
                  </Button>
                  <Button variant="ghost" size="xs" onClick={onClearAccounts}>
                    {t('pubClearAccounts')}
                  </Button>
                </>
              )}
            </div>
          </div>

          {eligibleAccounts.length === 0 ? (
            <div className="omnimux-social-inline-empty">
              <span className="omnimux-social-subline">{t('pubNoPlatformAccounts')}</span>
              {typeof onOpenAccounts === 'function' && (
                <Button variant="outline" size="xs" onClick={onOpenAccounts}>
                  {t('pubGoAccounts')}
                </Button>
              )}
            </div>
          ) : (
            <div className="omnimux-social-pub-account-grid">
              {eligibleAccounts.map((acc) => {
                const checked = selectedAccountIds.includes(acc.id)
                return (
                  <label
                    key={acc.id}
                    className="omnimux-social-account-check"
                    data-selected={checked ? 'true' : 'false'}
                  >
                    <span className="omnimux-social-row omnimux-social-account-main">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => onToggleAccount(acc.id)}
                      />
                      <span className="omnimux-social-account-handle">{acc.handle}</span>
                    </span>
                    <span className="omnimux-social-row">
                      <Badge variant={acc.loginState === 'logged_in' ? 'success' : 'warning'}>
                        {acc.loginState === 'logged_in' ? t('loginLoggedIn') : t('loginNeedsLogin')}
                      </Badge>
                      <Badge variant={acc.profileId ? 'info' : 'warning'}>
                        {acc.profileName || acc.profileId || t('unassigned')}
                      </Badge>
                    </span>
                  </label>
                )
              })}
            </div>
          )}
        </div>

        {/* Content Type Segmented Switch */}
        <div className="omnimux-social-field-group">
          <div className="omnimux-social-field-head">
            <span className="omnimux-social-field-label">{t('pubFieldMode')}</span>
          </div>
          <div className="omnimux-social-seg-group" role="group" aria-label={t('pubFieldMode')}>
            {capability.modes.map((m) => (
              <Button
                key={m}
                variant="ghost"
                size="xs"
                staticScale
                className="omnimux-social-seg-btn"
                data-mode-option={m}
                data-active={m === mode ? 'true' : 'false'}
                onClick={() => onModeChange(m)}
              >
                {t(MODE_LABEL_KEY[m] || 'pubModeVideo')}
              </Button>
            ))}
          </div>
        </div>

        {/* Media Upload Dropzone & Thumbnail Strip */}
        {mode !== 'text' && (
          <div className="omnimux-social-field-group">
            <div className="omnimux-social-field-head">
              <span className="omnimux-social-field-label">{t('pubFieldMedia')}</span>
              <Button
                variant="outline"
                size="xs"
                loading={uploadingMedia}
                onClick={() => void triggerMediaPicker()}
              >
                {uploadingMedia ? t('pubUploadingMedia') : t('pubPickMedia')}
              </Button>
            </div>

            <div
              className="omnimux-social-dropzone"
              data-dragging={dragging ? 'true' : 'false'}
              role="button"
              tabIndex={0}
              aria-label={t('pubDropTitle')}
              onClick={() => void triggerMediaPicker()}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  void triggerMediaPicker()
                }
              }}
              onDragOver={(e) => {
                e.preventDefault()
                setDragging(true)
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault()
                setDragging(false)
                if (e.dataTransfer?.files?.length && typeof onUploadWebFiles === 'function') {
                  void onUploadWebFiles(e.dataTransfer.files)
                }
              }}
            >
              <input
                ref={fileInputRef}
                type="file"
                hidden
                multiple={mode !== 'video'}
                accept={acceptAttr}
                aria-label={t('pubPickMedia')}
                onChange={(e) => {
                  const list = e.target.files
                  if (list?.length && typeof onUploadWebFiles === 'function') {
                    void onUploadWebFiles(list)
                  }
                  e.target.value = ''
                }}
              />
              <div className="omnimux-social-dropzone-icon">
                <UploadCloudGlyph />
              </div>
              <div className="omnimux-social-dropzone-title">{t('pubDropTitle')}</div>
              <div className="omnimux-social-subline">
                {mode === 'video' ? t('pubDropHintVideo') : t('pubDropHintImage')}
              </div>
            </div>

            {mediaItems.length > 0 && (
              <div className="omnimux-social-media-strip">
                {mediaItems.map((item, idx) => {
                  const thumbUrl = item.previewUrl || (item.sha256 ? api.publishMediaUrl(item.sha256) : '')
                  return (
                    <div key={item.sha256 || `${item.fileName}-${idx}`} className="omnimux-social-media-thumb">
                      <div className="omnimux-social-media-thumb-stage">
                        {item.kind === 'video' ? (
                          <video src={thumbUrl} muted preload="metadata" className="omnimux-social-media-thumb-el" />
                        ) : (
                          <img src={thumbUrl} alt={item.fileName || item.sha256} className="omnimux-social-media-thumb-el" />
                        )}
                        <Button
                          variant="ghost"
                          size="xs"
                          staticScale
                          className="omnimux-social-media-thumb-remove"
                          aria-label={t('pubRemoveMedia')}
                          onClick={(e) => {
                            e.stopPropagation()
                            onRemoveMediaItem(idx)
                          }}
                        >
                          <CloseGlyph size={10} />
                        </Button>
                      </div>
                      <div className="omnimux-social-media-thumb-meta">
                        <span className="omnimux-social-media-thumb-name" title={item.fileName || item.sha256}>
                          {item.fileName || item.sha256?.slice(0, 12)}
                        </span>
                        <div className="omnimux-social-media-thumb-sub">
                          <span>{formatFileSize(item.bytes)}</span>
                          <span className="omnimux-social-media-arrows">
                            <Button
                              variant="ghost"
                              size="xs"
                              staticScale
                              className="omnimux-social-mini-arrow"
                              disabled={idx === 0}
                              aria-label={t('pubMoveMediaLeft')}
                              onClick={() => onMoveMediaItem(idx, -1)}
                            >
                              <ArrowGlyph direction="left" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="xs"
                              staticScale
                              className="omnimux-social-mini-arrow"
                              disabled={idx === mediaItems.length - 1}
                              aria-label={t('pubMoveMediaRight')}
                              onClick={() => onMoveMediaItem(idx, 1)}
                            >
                              <ArrowGlyph direction="right" />
                            </Button>
                          </span>
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )}

        {/* Title with live counter */}
        <div className="omnimux-social-field-group">
          <div className="omnimux-social-field-head">
            <label className="omnimux-social-field-label" htmlFor="omx-pub-title">{t('pubFieldTitle')}</label>
            <span
              className="omnimux-social-char-count"
              data-warn={titleNearLimit ? 'true' : 'false'}
              data-over={titleOverLimit ? 'true' : 'false'}
            >
              {titleCountText}
            </span>
          </div>
          <InputField
            id="omx-pub-title"
            value={title}
            placeholder={t('pubTitlePlaceholder')}
            onChange={(e) => onTitleChange(e.target.value)}
            aria-label={t('pubFieldTitle')}
          />
        </div>

        {/* Caption with live counter */}
        <div className="omnimux-social-field-group">
          <div className="omnimux-social-field-head">
            <label className="omnimux-social-field-label" htmlFor="omx-pub-caption">{t('pubFieldCaption')}</label>
            <span className="omnimux-social-char-count">{`${caption.length} ${t('pubCharsUnit')}`}</span>
          </div>
          <textarea
            id="omx-pub-caption"
            className="omnimux-social-textarea"
            rows={4}
            placeholder={t('pubCaptionPlaceholder')}
            value={caption}
            onChange={(e) => onCaptionChange(e.target.value)}
          />
        </div>

        {/* Interactive Tag Chips */}
        <div className="omnimux-social-field-group">
          <div className="omnimux-social-field-head">
            <label className="omnimux-social-field-label" htmlFor="omx-pub-tags-input">{t('pubFieldTags')}</label>
            <span className="omnimux-social-char-count">{`${tags.length} ${t('pubTagsCountUnit')}`}</span>
          </div>
          <div
            className="omnimux-social-tag-box"
            onClick={() => tagInputRef.current?.focus()}
          >
            {tags.map((tag, idx) => (
              <span key={tag} className="omnimux-social-tag-chip">
                <span>{`#${tag}`}</span>
                <Button
                  variant="ghost"
                  size="xs"
                  staticScale
                  className="omnimux-social-tag-chip-del"
                  aria-label={`${t('pubRemoveTag')} ${tag}`}
                  onClick={(e) => {
                    e.stopPropagation()
                    onTagsChange(tags.filter((_, i) => i !== idx))
                  }}
                >
                  <CloseGlyph size={10} />
                </Button>
              </span>
            ))}
            <input
              ref={tagInputRef}
              id="omx-pub-tags-input"
              className="omnimux-social-tag-input"
              placeholder={t('pubTagsPlaceholder')}
              value={tagDraft}
              onChange={(e) => setTagDraft(e.target.value)}
              onCompositionStart={() => { composingRef.current = true }}
              onCompositionEnd={() => { composingRef.current = false }}
              onKeyDown={(e) => {
                if (composingRef.current || e.nativeEvent?.isComposing) return
                if (e.key === 'Enter' || e.key === ',' || e.key === '，') {
                  e.preventDefault()
                  commitTagDraft(tagDraft)
                } else if (e.key === 'Backspace' && !tagDraft && tags.length > 0) {
                  onTagsChange(tags.slice(0, -1))
                }
              }}
              onBlur={() => {
                if (!composingRef.current && tagDraft.trim()) commitTagDraft(tagDraft)
              }}
              onPaste={(e) => {
                const pasted = e.clipboardData?.getData('text') || ''
                if (/[,，\n\r]/.test(pasted)) {
                  e.preventDefault()
                  commitTagDraft(`${tagDraft},${pasted}`)
                }
              }}
            />
          </div>
        </div>

        {/* Grouped Publish Settings */}
        <div className="omnimux-social-field-group">
          <span className="omnimux-social-field-label">{t('pubSectionSettings')}</span>
          <div className="omnimux-social-pub-settings-grid">
            <div className="omnimux-social-field-group">
              <span className="omnimux-social-field-label">{t('pubFieldVisibility')}</span>
              <DropdownSelect
                value={visibility}
                options={visibilityOptions}
                onChange={onVisibilityChange}
                aria-label={t('pubFieldVisibility')}
              />
            </div>

            <div className="omnimux-social-field-group">
              <span className="omnimux-social-field-label">{t('pubFieldHeadless')}</span>
              <div className="omnimux-social-switch-row">
                <span className="omnimux-social-switch-label">
                  {headless ? t('pubHeadlessOn') : t('pubHeadlessOff')}
                </span>
                <Button
                  variant="ghost"
                  size="xs"
                  staticScale
                  className="omnimux-social-switch"
                  role="switch"
                  aria-checked={headless}
                  aria-label={t('pubFieldHeadless')}
                  onClick={() => onHeadlessChange(!headless)}
                >
                  <span className="omnimux-social-switch-thumb" />
                </Button>
              </div>
            </div>
          </div>
        </div>

        {/* Action Footer */}
        <div className="omnimux-social-pub-footer">
          <span className="omnimux-social-subline">{readinessHint}</span>
          <div className="omnimux-social-row omnimux-social-row-end">
            <Button variant="secondary" onClick={onCancel}>
              {t('cancel')}
            </Button>
            <Button
              variant="outline"
              loading={busyKey === 'create-draft'}
              disabled={!canSubmit}
              onClick={onSaveDraft}
            >
              {t('pubSubmitCreate')}
            </Button>
            <Button
              variant="primary"
              disabled={!canSubmit}
              onClick={onPublishNow}
            >
              {t('pubNowBtn')}
            </Button>
          </div>
        </div>
      </div>

      <PublishPreviewCard
        platform={platform}
        mode={mode}
        mediaItems={mediaItems}
        title={title}
        caption={caption}
        tags={tags}
        selectedAccounts={selectedAccounts}
        visibilityLabel={t(VISIBILITY_LABEL_KEY[visibility] || 'pubVisPublic')}
        headless={headless}
        modeLabel={t(MODE_LABEL_KEY[mode] || 'pubModeVideo')}
        t={t}
      />
    </div>
  )
}
