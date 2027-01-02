import { useEffect, useMemo, useState } from 'react'
import { Button } from 'dsh-ui-kit'
import { api } from './api.js'
import { PlatformBadge, resolvePlatformInfo } from './platforms.js'
import { filterMediaForMode, withVideoThumbnailTimeHint } from './publish-capabilities.js'
import { getPreviewSpec, PREVIEW_PLATFORM_IDS, resolvePreviewPlatform } from './preview-specs.js'

function ShieldGlyph() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M8 1.6 13 3.5v4.3c0 3.1-2.1 5.4-5 6.6-2.9-1.2-5-3.5-5-6.6V3.5L8 1.6Z" />
    </svg>
  )
}

function HeartGlyph() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 20.5s-7.5-4.6-9.5-9C1.1 8.4 3 5 6.5 5c2 0 3.5 1.1 4.5 2.5C12 6.1 13.5 5 15.5 5 19 5 20.9 8.4 19.5 11.5c-2 4.4-7.5 9-7.5 9Z" />
    </svg>
  )
}

function CommentGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H10l-4.5 4v-4H6.5A2.5 2.5 0 0 1 4 13.5v-8Z" />
    </svg>
  )
}

function ShareGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m14 5 7 7-7 7" />
      <path d="M21 12H9a6 6 0 0 0-6 6" />
    </svg>
  )
}

/**
 * Real-time mobile viewport preview across 6 high-frequency platforms with toggleable safe-zone bands.
 */
export function PublishLivePreview({
  draft,
  activeAccount = null,
  selectedAccounts = [],
  officialOnly = false,
  t,
}) {
  const [manualPlatform, setManualPlatform] = useState(null)
  const [safeZoneOn, setSafeZoneOn] = useState(false)
  const activeAccountId = activeAccount?.id || null

  useEffect(() => {
    setManualPlatform(null)
  }, [activeAccountId])

  const platformId = useMemo(
    () => resolvePreviewPlatform({ activeAccount, selectedAccounts, manualPlatform }),
    [activeAccount, selectedAccounts, manualPlatform],
  )
  const spec = getPreviewSpec(platformId)
  const hasSafeZones = Boolean(spec.safeZones.top || spec.safeZones.right || spec.safeZones.bottom)
  const platInfo = resolvePlatformInfo(platformId)
  const handle = activeAccount?.handle || selectedAccounts[0]?.handle || '@account'

  const mode = draft?.mode || 'video'
  const title = String(draft?.title || '')
  const caption = String(draft?.caption || '')
  const tags = Array.isArray(draft?.tags) ? draft.tags : []
  const tagsLine = tags.map((tag) => `#${tag}`).join(' ')
  const mediaList = useMemo(
    () => (mode === 'text' ? [] : filterMediaForMode(draft?.mediaItems || [], mode)),
    [draft?.mediaItems, mode],
  )
  const firstMedia = mediaList[0] || null
  const customCover = draft?.coverMode === 'custom' ? draft?.customCover : null
  const autoCover = draft?.autoCover || null
  const posterSrc = customCover?.previewUrl || (customCover?.sha256 ? api.publishMediaUrl(customCover.sha256) : '')
    || autoCover?.previewUrl || (autoCover?.sha256 ? api.publishMediaUrl(autoCover.sha256) : '')
  const mediaSrc = firstMedia ? (firstMedia.previewUrl || (firstMedia.sha256 ? api.publishMediaUrl(firstMedia.sha256) : '')) : ''
  const titleOver = Boolean(spec.titleMax && title.length > spec.titleMax)

  const renderMediaNode = () => {
    if (firstMedia?.kind === 'image' && mediaSrc) {
      return <img src={mediaSrc} alt={firstMedia.fileName || t('pubModeImage')} className="omnimux-social-preview-phone-media" />
    }
    if (firstMedia?.kind === 'video' && mediaSrc) {
      return (
        <video
          key={firstMedia.sha256 || mediaSrc}
          src={mediaSrc}
          poster={posterSrc || undefined}
          controls
          playsInline
          preload="metadata"
          data-live-preview-video="true"
          className="omnimux-social-preview-phone-media omnimux-social-preview-playable-video"
        />
      )
    }
    if (firstMedia?.kind === 'video' && posterSrc) {
      return <img src={posterSrc} alt={firstMedia.fileName || t('pubModeVideo')} className="omnimux-social-preview-phone-media" />
    }
    return (
      <div className="omnimux-social-preview-phone-empty">
        <span>{t('pubPreviewEmptyMedia')}</span>
      </div>
    )
  }

  const isPlayableVideo = Boolean(firstMedia?.kind === 'video' && mediaSrc)

  return (
    <aside className="omnimux-social-card omnimux-social-pub-preview-panel" aria-label={t('pubPreviewTitle')} data-live-preview-panel="true">
      <div className="omnimux-social-field-head">
        <span className="omnimux-social-field-label">{t('pubPreviewTitle')}</span>
        {hasSafeZones && (
          <Button
            variant={safeZoneOn ? 'danger' : 'secondary'}
            size="xs"
            data-safe-zone-toggle="true"
            aria-pressed={safeZoneOn}
            onClick={() => setSafeZoneOn((v) => !v)}
          >
            <ShieldGlyph />
            <span>{t('pubSafeZoneToggle')}</span>
          </Button>
        )}
      </div>

      {!officialOnly && (
        <div className="omnimux-social-preview-plat-strip" role="group" aria-label={t('colPlatform')}>
          {PREVIEW_PLATFORM_IDS.map((pid) => {
            const info = resolvePlatformInfo(pid)
            return (
              <Button
                key={pid}
                variant="ghost"
                size="xs"
                staticScale
                className="omnimux-social-preview-plat-btn"
                data-preview-platform={pid}
                data-active={platformId === pid ? 'true' : 'false'}
                aria-pressed={platformId === pid}
                onClick={() => setManualPlatform(pid)}
              >
                {info.label}
              </Button>
            )
          })}
        </div>
      )}

      <div
        className="omnimux-social-phone-frame"
        data-layout={spec.layout}
        data-platform={platformId}
        data-safe-zone={safeZoneOn ? 'true' : 'false'}
        data-playable-video={isPlayableVideo ? 'true' : undefined}
      >
        {spec.layout === 'xhs' ? (
          <>
            <div className="omnimux-social-phone-xhs-media">
              {renderMediaNode()}
              {safeZoneOn && (
                <div className="omnimux-social-safezone-overlay" data-safe-zone-overlay="true" aria-hidden="true">
                  <div className="omnimux-social-sz-band omnimux-social-sz-top">
                    <span className="omnimux-social-sz-label">{t('pubSafeZoneTop')}</span>
                  </div>
                  <div className="omnimux-social-sz-band omnimux-social-sz-bottom-xhs">
                    <span className="omnimux-social-sz-label">{t('pubSafeZoneBottom')}</span>
                  </div>
                </div>
              )}
            </div>
            <div className="omnimux-social-phone-xhs-body">
              <div className="omnimux-social-phone-xhs-title" data-over={titleOver ? 'true' : undefined}>
                {title || t('pubPreviewEmptyCopy')}
              </div>
              {caption && <div className="omnimux-social-phone-xhs-copy">{caption}</div>}
              {tagsLine && <div className="omnimux-social-phone-xhs-tags">{tagsLine}</div>}
              <div className="omnimux-social-phone-xhs-foot">
                <PlatformBadge platform={platformId} size={16} shape="rounded" />
                <span>{handle}</span>
              </div>
            </div>
          </>
        ) : spec.layout === 'feed' ? (
          <div className="omnimux-social-phone-feed">
            <div className="omnimux-social-phone-feed-head">
              <PlatformBadge platform={platformId} size={22} shape="circle" />
              <div className="omnimux-social-phone-feed-meta">
                <span className="omnimux-social-phone-feed-name">{platInfo.label}</span>
                <span className="omnimux-social-subline">{handle}</span>
              </div>
            </div>
            <div className="omnimux-social-phone-feed-copy">{caption || title || t('pubPreviewEmptyCopy')}</div>
            {tagsLine && <div className="omnimux-social-phone-xhs-tags">{tagsLine}</div>}
            {mediaList.length > 0 && (
              <div className="omnimux-social-phone-feed-media">{renderMediaNode()}</div>
            )}
          </div>
        ) : (
          <>
            <div className="omnimux-social-preview-phone-stage">{renderMediaNode()}</div>
            <div className="omnimux-social-phone-right-rail" aria-hidden="true">
              <span className="omnimux-social-phone-rail-icon"><HeartGlyph /></span>
              <span className="omnimux-social-phone-rail-icon"><CommentGlyph /></span>
              <span className="omnimux-social-phone-rail-icon"><ShareGlyph /></span>
            </div>
            <div className="omnimux-social-phone-bottom-meta">
              <div className="omnimux-social-phone-handle">{handle}</div>
              {spec.showTitle && title && (
                <div className="omnimux-social-phone-title" data-over={titleOver ? 'true' : undefined}>{title}</div>
              )}
              <div className="omnimux-social-phone-copy">{caption || (!spec.showTitle ? title : '') || t('pubPreviewEmptyCopy')}</div>
              {tagsLine && <div className="omnimux-social-phone-tags">{tagsLine}</div>}
            </div>
            {safeZoneOn && (
              <div className="omnimux-social-safezone-overlay" data-safe-zone-overlay="true" aria-hidden="true">
                {spec.safeZones.top && (
                  <div className="omnimux-social-sz-band omnimux-social-sz-top">
                    <span className="omnimux-social-sz-label">{t('pubSafeZoneTop')}</span>
                  </div>
                )}
                {spec.safeZones.right && (
                  <div className="omnimux-social-sz-band omnimux-social-sz-right">
                    <span className="omnimux-social-sz-label">{t('pubSafeZoneRight')}</span>
                  </div>
                )}
                {spec.safeZones.bottom && (
                  <div className="omnimux-social-sz-band omnimux-social-sz-bottom">
                    <span className="omnimux-social-sz-label">{t('pubSafeZoneBottom')}</span>
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </aside>
  )
}
