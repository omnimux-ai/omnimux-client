import { useEffect, useState } from 'react'
import { Badge, Button } from 'dsh-ui-kit'
import { api } from './api.js'
import { PlatformGlyph, resolvePlatformInfo } from './platforms.js'

function PreviewMediaEmptyGlyph() {
  return (
    <svg
      width="28"
      height="28"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="2" y="2.8" width="12" height="10.4" rx="2" />
      <circle cx="6" cy="6.4" r="1.15" />
      <path d="M2.5 11.4 6.1 8l2.4 2.2 2.1-1.9 2.9 3.1" />
    </svg>
  )
}

export function PublishPreviewCard({
  platform,
  mode,
  mediaItems = [],
  title = '',
  caption = '',
  tags = [],
  selectedAccounts = [],
  visibilityLabel = '',
  headless = true,
  modeLabel = '',
  t,
}) {
  const [index, setIndex] = useState(0)

  useEffect(() => {
    setIndex((prev) => (mediaItems.length === 0 ? 0 : Math.min(prev, mediaItems.length - 1)))
  }, [mediaItems.length])

  const safeIndex = mediaItems.length > 0 ? Math.min(index, mediaItems.length - 1) : 0
  const current = mediaItems[safeIndex] || null
  const mediaSrc = current ? (current.previewUrl || (current.sha256 ? api.publishMediaUrl(current.sha256) : '')) : ''
  const platformInfo = resolvePlatformInfo(platform)
  const accountSummary = selectedAccounts.length > 0
    ? selectedAccounts.map((acc) => acc.handle).join('、')
    : t('unassigned')

  return (
    <aside className="omnimux-social-card omnimux-social-pub-preview-col" aria-label={t('pubPreviewTitle')}>
      <div className="omnimux-social-card-head">
        <h2 className="omnimux-social-card-title">{t('pubPreviewTitle')}</h2>
        <Badge variant="neutral">{t('pubPreviewLocalBadge')}</Badge>
      </div>

      {mode !== 'text' && (
        <>
          <div className="omnimux-social-preview-stage">
            {current && mediaSrc ? (
              current.kind === 'video' ? (
                <video
                  key={mediaSrc}
                  src={mediaSrc}
                  controls
                  preload="metadata"
                  className="omnimux-social-preview-video"
                  aria-label={current.fileName || t('pubPreviewTitle')}
                />
              ) : (
                <img
                  key={mediaSrc}
                  src={mediaSrc}
                  alt={current.fileName || t('pubPreviewTitle')}
                  className="omnimux-social-preview-img"
                />
              )
            ) : (
              <div className="omnimux-social-preview-placeholder">
                <PreviewMediaEmptyGlyph />
                <span>{t('pubPreviewEmptyMedia')}</span>
              </div>
            )}
          </div>

          {mediaItems.length > 1 && (
            <div className="omnimux-social-preview-pager">
              <Button
                variant="outline"
                size="xs"
                disabled={safeIndex <= 0}
                onClick={() => setIndex((prev) => Math.max(0, prev - 1))}
              >
                {t('pubPreviewPrev')}
              </Button>
              <span className="omnimux-social-char-count">{`${safeIndex + 1} / ${mediaItems.length}`}</span>
              <Button
                variant="outline"
                size="xs"
                disabled={safeIndex >= mediaItems.length - 1}
                onClick={() => setIndex((prev) => Math.min(mediaItems.length - 1, prev + 1))}
              >
                {t('pubPreviewNext')}
              </Button>
            </div>
          )}
        </>
      )}

      <div className="omnimux-social-preview-copy">
        <div className="omnimux-social-card-title">{title.trim() || t('pubPreviewEmptyTitle')}</div>
        <div className="omnimux-social-preview-caption">
          {caption.trim() || t('pubPreviewEmptyCaption')}
        </div>
        {tags.length > 0 && (
          <div className="omnimux-social-preview-tags">
            {tags.map((tag) => (
              <span key={tag} className="omnimux-social-preview-tag">{`#${tag}`}</span>
            ))}
          </div>
        )}
      </div>

      <div className="omnimux-social-kv-list omnimux-social-preview-meta">
        <div className="omnimux-social-kv">
          <span className="omnimux-social-kv-k">{t('pubSummaryPlatform')}</span>
          <span className="omnimux-social-kv-v omnimux-social-inline-val">
            <PlatformGlyph platform={platformInfo.id} size={13} />
            <span>{platformInfo.label}</span>
          </span>
        </div>
        <div className="omnimux-social-kv">
          <span className="omnimux-social-kv-k">{t('pubSummaryAccounts')}</span>
          <span className="omnimux-social-kv-v">{accountSummary}</span>
        </div>
        <div className="omnimux-social-kv">
          <span className="omnimux-social-kv-k">{t('pubFieldMode')}</span>
          <span className="omnimux-social-kv-v">{modeLabel}</span>
        </div>
        <div className="omnimux-social-kv">
          <span className="omnimux-social-kv-k">{t('pubSummaryVisibility')}</span>
          <span className="omnimux-social-kv-v">{visibilityLabel}</span>
        </div>
        <div className="omnimux-social-kv">
          <span className="omnimux-social-kv-k">{t('pubSummaryMode')}</span>
          <span className="omnimux-social-kv-v">{headless ? t('pubHeadlessOn') : t('pubHeadlessOff')}</span>
        </div>
      </div>
    </aside>
  )
}
