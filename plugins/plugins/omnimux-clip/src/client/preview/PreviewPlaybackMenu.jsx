import React, { useMemo, useSyncExternalStore } from 'react'
import { Button, Switch } from 'dsh-ui-kit'
import { Gauge, LoaderCircle } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger, Progress } from '@openreel/ui'
import { useClipT } from '../i18n/index.js'
import { ClipTooltip } from '../theme/ClipTooltip.jsx'
import { getHostProxyStatus, probeHostProxyCapabilities, subscribeHostProxyStatus } from '../live/host-proxy.js'
import { useProjectStore } from '../openreel/web/stores/project-store'
import { useUIStore } from '../openreel/web/stores/ui-store'
import { usePreviewProxyStore } from '../openreel/web/stores/preview-proxy-store'
import {
  cancelProxyJob,
  queueProxies,
  setProxiesOn,
  setProxyQuality,
  useProxyIngestStore,
} from '../openreel/web/services/proxy-ingest'

const QUALITY_OPTIONS = [
  { value: 'auto', label: 'Auto' },
  { value: 'full', label: 'Full res' },
  { value: 'half', label: '½' },
  { value: 'quarter', label: '¼' },
]

const PROXY_SIZE_OPTIONS = [
  { value: 'low', label: '540p' },
  { value: 'medium', label: '720p' },
  { value: 'high', label: '1080p' },
]

function useHostProxyStatus() {
  return useSyncExternalStore(subscribeHostProxyStatus, getHostProxyStatus, getHostProxyStatus)
}

/**
 * Simple-mode transport popover exposing preview playback resolution and Host proxy controls
 * without duplicating the Pro-only program monitor header.
 */
export function PreviewPlaybackMenu() {
  const t = useClipT()
  const playbackQuality = useUIStore((state) => state.playbackQuality)
  const setPlaybackQuality = useUIStore((state) => state.setPlaybackQuality)
  const items = useProjectStore((state) => state.project.mediaLibrary.items)
  const proxiesOn = usePreviewProxyStore((state) => state.proxiesOn)
  const entries = usePreviewProxyStore((state) => state.entries)
  const proxyQuality = useProxyIngestStore((state) => state.quality)
  const hostProxy = useHostProxyStatus()

  const summary = useMemo(() => {
    const videos = items.filter((item) => item.type === 'video' && !item.subclip && !item.isPlaceholder && !item.isPending)
    const videoIds = videos.map((item) => item.id)
    const activeEntries = videoIds.map((id) => entries[id]).filter(Boolean)
    const readyIds = videoIds.filter((id) => entries[id]?.status === 'ready' && Boolean(entries[id]?.blob))
    const busyIds = videoIds.filter((id) => entries[id]?.status === 'queued' || entries[id]?.status === 'encoding')
    const errorEntries = activeEntries.filter((entry) => entry.status === 'error')
    const unbuiltIds = videoIds.filter((id) => !entries[id] || entries[id].status === 'error')
    const avgProgress = busyIds.length
      ? busyIds.reduce((sum, id) => sum + (Number(entries[id]?.progress) || 0), 0) / busyIds.length
      : 0
    return {
      total: videoIds.length,
      videoIds,
      readyCount: readyIds.length,
      busyIds,
      errorEntries,
      unbuiltIds,
      avgProgress,
    }
  }, [items, entries])

  const busy = summary.busyIds.length > 0
  const ffmpegMissing = hostProxy.status === 'ffmpeg-missing'
  const hasError = ffmpegMissing || summary.errorEntries.length > 0
  const hasReady = summary.readyCount > 0
  const isCustomized = playbackQuality !== 'auto' || (proxiesOn && hasReady)

  const tooltipLabel = busy
    ? t('Preview quality and proxies (building proxies)')
    : proxiesOn && hasReady
      ? t('Preview quality and proxies (proxies on)')
      : t('Preview quality and proxies')

  const errorMessage = ffmpegMissing
    ? t('Local FFmpeg is unavailable. Configure FFmpeg in Settings or install FFmpeg to create proxies.')
    : summary.errorEntries[0]?.error
      ? t(summary.errorEntries[0].error)
      : null

  const handleBuildOrRetry = async () => {
    if (ffmpegMissing) {
      const probed = await probeHostProxyCapabilities({ force: true })
      if (probed.status === 'ffmpeg-missing') return
    }
    setProxiesOn(true)
    if (summary.unbuiltIds.length > 0) {
      queueProxies(summary.unbuiltIds, proxyQuality, true)
    } else if (summary.videoIds.length > 0) {
      queueProxies(summary.videoIds, proxyQuality, true)
    }
  }

  const handleCancel = () => {
    for (const id of summary.busyIds) cancelProxyJob(id)
  }

  const allReady = summary.total > 0 && summary.readyCount === summary.total
  const ctaLabel = ffmpegMissing || (summary.errorEntries.length > 0 && summary.unbuiltIds.length === summary.errorEntries.length)
    ? t('Retry proxy build')
    : allReady
      ? t('Rebuild proxies')
      : t('Build proxies ({0})', [summary.unbuiltIds.length])

  return (
    <span className="clip-preview-playback-seat" data-clip-simple-only="true">
      <Popover>
        <ClipTooltip label={tooltipLabel} side="top" wrapTrigger>
          <PopoverTrigger asChild>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              shape="pill"
              staticScale
              className="clip-preview-playback-trigger"
              data-testid="preview-playback-menu-trigger"
              data-preview-playback-active={isCustomized ? 'true' : undefined}
              data-preview-proxy-busy={busy ? 'true' : undefined}
              data-preview-proxy-error={hasError ? 'true' : undefined}
              aria-label={tooltipLabel}
            >
              {busy ? (
                <LoaderCircle size={16} className="animate-spin" aria-hidden />
              ) : (
                <Gauge size={16} aria-hidden />
              )}
              {(hasReady || hasError) && <span className="clip-preview-playback-dot" aria-hidden />}
            </Button>
          </PopoverTrigger>
        </ClipTooltip>

        <PopoverContent
          side="top"
          align="end"
          sideOffset={8}
          collisionPadding={8}
          className="clip-preview-playback-popover"
          data-testid="preview-playback-popover"
        >
          <div className="clip-preview-pop-section">
            <div className="clip-preview-pop-label">{t('Preview resolution')}</div>
            <div className="clip-preview-segmented" role="radiogroup" aria-label={t('Preview resolution')}>
              {QUALITY_OPTIONS.map((opt) => {
                const selected = playbackQuality === opt.value
                return (
                  <Button
                    key={opt.value}
                    type="button"
                    size="xs"
                    variant="ghost"
                    shape="pill"
                    staticScale
                    role="radio"
                    aria-checked={selected}
                    data-testid={`preview-quality-${opt.value}`}
                    onClick={() => setPlaybackQuality(opt.value)}
                  >
                    {t(opt.label)}
                  </Button>
                )
              })}
            </div>
          </div>

          <div className="clip-preview-pop-divider" />

          <div className="clip-preview-pop-section">
            <div className="clip-preview-pop-row">
              <span className="clip-preview-pop-label">{t('Proxy preview')}</span>
              <Switch
                size="sm"
                checked={proxiesOn}
                onChange={(next) => setProxiesOn(next)}
                aria-label={t('Proxy preview')}
                data-testid="preview-popover-proxy-switch"
              />
            </div>

            {summary.total === 0 ? (
              <div className="clip-preview-pop-sub">{t('No video clips in project')}</div>
            ) : busy ? (
              <>
                <div className="clip-preview-pop-sub" role="status">
                  {t('Building proxies ({0}/{1})', [summary.readyCount, summary.total])}
                </div>
                <Progress
                  aria-label={t('Proxy preview')}
                  value={Math.max(4, Math.round(summary.avgProgress * 100))}
                  className="clip-preview-progress"
                />
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  shape="default"
                  staticScale
                  className="clip-preview-pop-action"
                  data-testid="preview-popover-cancel-proxies"
                  onClick={handleCancel}
                >
                  {t('Cancel build')}
                </Button>
              </>
            ) : (
              <>
                <div className="clip-preview-pop-sub">
                  {summary.readyCount > 0
                    ? t('{0}/{1} videos ready', [summary.readyCount, summary.total])
                    : t('No proxies built yet')}
                </div>
                {errorMessage && (
                  <div className="clip-preview-pop-sub is-warning" role="status">
                    {errorMessage}
                  </div>
                )}
                <div className="clip-preview-segmented is-three" role="radiogroup" aria-label={t('Proxy resolution')}>
                  {PROXY_SIZE_OPTIONS.map((opt) => (
                    <Button
                      key={opt.value}
                      type="button"
                      size="xs"
                      variant="ghost"
                      shape="pill"
                      staticScale
                      role="radio"
                      aria-checked={proxyQuality === opt.value}
                      data-testid={`preview-proxy-size-${opt.value}`}
                      onClick={() => setProxyQuality(opt.value)}
                    >
                      {t(opt.label)}
                    </Button>
                  ))}
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant={!allReady && !hasError ? 'primary' : 'secondary'}
                  shape="default"
                  staticScale
                  className={`clip-preview-pop-action ${!allReady && !hasError ? 'is-primary' : ''}`}
                  data-testid="preview-popover-build-proxies"
                  onClick={() => void handleBuildOrRetry()}
                >
                  {ctaLabel}
                </Button>
              </>
            )}
          </div>

          <div className="clip-preview-pop-foot">
            {t('Preview only. Exports always use original quality.')}
          </div>
        </PopoverContent>
      </Popover>
    </span>
  )
}
