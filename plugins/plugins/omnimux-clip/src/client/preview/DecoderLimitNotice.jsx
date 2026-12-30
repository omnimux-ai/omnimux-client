import React, { useMemo } from 'react'
import { Button } from 'dsh-ui-kit'
import { useClipT } from '../i18n/index.js'
import { useProjectStore } from '../openreel/web/stores/project-store'
import { usePreviewProxyStore } from '../openreel/web/stores/preview-proxy-store'
import { decoderLimitMessage } from '../openreel/web/components/editor/preview/decoder-refusals'

/**
 * Localized decoder-limit banner with contextual recovery actions so users can
 * enable/build proxies or lower preview resolution in one click.
 */
export function DecoderLimitNotice({
  visible,
  fallback,
  refusedMediaIds = [],
  playbackQuality,
  onLowerQuality,
  onEnableProxies,
  onBuildProxies,
}) {
  const t = useClipT()
  const items = useProjectStore((state) => state.project.mediaLibrary.items)
  const entries = usePreviewProxyStore((state) => state.entries)

  const { proxyBusy, buildableIds } = useMemo(() => {
    const targetIds = refusedMediaIds.length
      ? refusedMediaIds
      : items.filter((item) => item.type === 'video' && !item.subclip && !item.isPlaceholder && !item.isPending).map((item) => item.id)
    const videoSet = new Set(
      items
        .filter((item) => item.type === 'video' && !item.subclip && !item.isPlaceholder && !item.isPending)
        .map((item) => item.id),
    )
    const valid = targetIds.filter((id) => videoSet.has(id))
    const busy = valid.some((id) => entries[id]?.status === 'queued' || entries[id]?.status === 'encoding')
    const buildable = valid.filter((id) => entries[id]?.status !== 'ready' && entries[id]?.status !== 'queued' && entries[id]?.status !== 'encoding')
    return { proxyBusy: busy, buildableIds: buildable }
  }, [items, entries, refusedMediaIds])

  if (!visible) return null

  const canLower = playbackQuality === 'auto' || playbackQuality === 'full'
  const showEnable = fallback === 'proxies-off'
  const showBuild = !showEnable && !proxyBusy && buildableIds.length > 0 && fallback !== 'queued' && fallback !== 'already-requested'

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="decoder-limit-notice"
      className="clip-decoder-limit-notice"
    >
      <span className="clip-decoder-limit-text">{t(decoderLimitMessage(fallback))}</span>
      {(showEnable || showBuild || canLower) && (
        <div className="clip-decoder-limit-actions">
          {showEnable && (
            <Button
              type="button"
              size="xs"
              variant="primary"
              shape="pill"
              staticScale
              className="clip-decoder-limit-btn is-primary"
              data-testid="decoder-limit-enable-proxies"
              onClick={() => onEnableProxies?.(refusedMediaIds)}
            >
              {t('Enable proxies')}
            </Button>
          )}
          {showBuild && (
            <Button
              type="button"
              size="xs"
              variant="primary"
              shape="pill"
              staticScale
              className="clip-decoder-limit-btn is-primary"
              data-testid="decoder-limit-build-proxies"
              onClick={() => onBuildProxies?.(buildableIds)}
            >
              {t('Build proxies')}
            </Button>
          )}
          {canLower && (
            <Button
              type="button"
              size="xs"
              variant="secondary"
              shape="pill"
              staticScale
              className="clip-decoder-limit-btn"
              data-testid="decoder-limit-lower-quality"
              onClick={() => onLowerQuality?.()}
            >
              {t('Drop to ½ quality')}
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
