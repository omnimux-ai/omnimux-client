/**
 * Right-sidebar streaming media & document bodies: video, audio, extended images
 * (AVIF/APNG/HEIC/HEIF/TIFF/PSD), and OpenDocument/RTF (PDF or extracted text).
 * Reuses the plugin's HMAC-signed Range asset route via `/omnimux-viewer/sidebar/media`.
 * @module omnimux-viewer/sidebar/SidebarMediaView
 */

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { getGlobalMediaViewerStore } from '@omnimux/client-shared/media-viewer-store'
import { formatFileSize, parseSidebarFileAddress } from './address.ts'

export interface SidebarDocumentContent {
  readonly kind: 'text' | 'bytes' | 'renderer'
  readonly revision?: number
  readonly loaded?: (version: string) => void
  readonly failed?: () => void
  readonly reload?: () => void
}

export interface SidebarMediaBodyProps {
  readonly resourceAddress: string
  readonly content: SidebarDocumentContent
  readonly t: (key: string) => string
}

interface MediaApiResponse {
  readonly ok: boolean
  readonly kind?: 'video' | 'audio' | 'image' | 'pdf' | 'rtf-text' | 'font'
  readonly url?: string
  readonly text?: string
  readonly truncated?: boolean
  readonly bytes?: number
  readonly version?: string
  readonly ext?: string
  readonly converted?: boolean
  readonly converter?: string
  readonly code?: string
  readonly message?: string
}

const VIDEO_SPEEDS = [0.5, 1, 1.5, 2] as const
const AUDIO_SPEEDS = [0.75, 1, 1.25, 1.5, 2] as const
const IMAGE_ZOOMS: readonly (number | 'fit')[] = ['fit', 0.5, 1, 1.5, 2]

function formatDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '00:00'
  const total = Math.floor(sec)
  const mins = Math.floor(total / 60)
  const rem = total % 60
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`
}

async function fetchSidebarMedia(resourceAddress: string, signal: AbortSignal): Promise<MediaApiResponse> {
  const target = parseSidebarFileAddress(resourceAddress)
  if (!target) {
    return { ok: false, code: 'invalid-address', message: 'Invalid resource address' }
  }
  const resp = await fetch('/omnimux-viewer/sidebar/media', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      sessionId: target.sessionId,
      path: target.path,
      ...(target.hostId ? { hostId: target.hostId } : {}),
    }),
    signal,
  })
  const data = (await resp.json().catch(() => ({ ok: false, code: 'bad-response' }))) as MediaApiResponse
  return data
}

function useSidebarMedia(resourceAddress: string, content: SidebarDocumentContent): {
  loading: boolean
  data: MediaApiResponse | null
  reload: () => void
} {
  const revision = content.kind === 'renderer' ? (content.revision ?? 0) : 0
  const [tick, setTick] = useState(0)
  const [state, setState] = useState<{ loading: boolean; data: MediaApiResponse | null }>({
    loading: true,
    data: null,
  })
  const callbacksRef = useRef({ loaded: content.loaded, failed: content.failed })
  callbacksRef.current = { loaded: content.loaded, failed: content.failed }

  useEffect(() => {
    const controller = new AbortController()
    setState({ loading: true, data: null })
    void fetchSidebarMedia(resourceAddress, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return
        setState({ loading: false, data: res })
        if (res.ok && res.version) {
          callbacksRef.current.loaded?.(res.version)
        } else if (!res.ok) {
          callbacksRef.current.failed?.()
        }
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return
        setState({
          loading: false,
          data: { ok: false, code: 'network-error', message: err instanceof Error ? err.message : String(err) },
        })
        callbacksRef.current.failed?.()
      })
    return () => { controller.abort() }
  }, [resourceAddress, revision, tick])

  const reload = useCallback(() => {
    if (content.reload) content.reload()
    else setTick(v => v + 1)
  }, [content.reload])

  return { loading: state.loading, data: state.data, reload }
}

export function SidebarMediaBody({ resourceAddress, content, t }: SidebarMediaBodyProps): ReactNode {
  const { loading, data, reload } = useSidebarMedia(resourceAddress, content)
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const [videoSpeed, setVideoSpeed] = useState<number>(1)
  const [audioSpeed, setAudioSpeed] = useState<number>(1)
  const [audioLoop, setAudioLoop] = useState(false)
  const [mediaError, setMediaError] = useState(false)
  const [duration, setDuration] = useState(0)
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null)
  const [zoom, setZoom] = useState<number | 'fit'>('fit')

  useEffect(() => {
    setMediaError(false)
    setDuration(0)
    setDims(null)
    setZoom('fit')
  }, [resourceAddress, data?.url])

  useEffect(() => {
    if (videoRef.current) videoRef.current.playbackRate = videoSpeed
  }, [videoSpeed, data?.url])

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.playbackRate = audioSpeed
      audioRef.current.loop = audioLoop
    }
  }, [audioSpeed, audioLoop, data?.url])

  const parsed = parseSidebarFileAddress(resourceAddress)

  const handleOpenFullscreen = useCallback((kind: 'image' | 'video') => {
    if (!data?.url || !parsed) return
    const store = getGlobalMediaViewerStore()
    if (typeof store.hasFullscreenHost !== 'function' || !store.hasFullscreenHost()) return
    store.openFullscreenPreview({
      item: {
        id: `sidebar-${kind}-${parsed.path}`,
        url: data.url,
        type: kind,
        status: 'completed',
        title: parsed.path.split(/[\\/]/).pop() ?? parsed.path,
        localPath: parsed.path,
        sessionId: parsed.sessionId,
      },
      source: kind === 'video' ? 'sidebar-video' : 'sidebar-image',
      sessionId: parsed.sessionId,
    })
  }, [data?.url, parsed])

  if (loading) {
    return <div className="omxsv-root"><div className="omxsv-meta">{t('sidebar.loading')}</div></div>
  }

  if (!data || !data.ok) {
    const code = data?.code ?? 'unknown'
    const message = code === 'decoder-unavailable'
      ? t('sidebar.decoderUnavailable')
      : code === 'converter-unavailable'
        ? t('sidebar.converterUnavailable')
        : code === 'remote-host-unsupported'
          ? t('sidebar.remoteUnsupported')
          : (data?.message || t('sidebar.loadFailed'))
    return (
      <div className="omxsv-root" data-omxsv-state="error" data-omxsv-code={code}>
        <div className="omxsv-bannerErr">{message}</div>
        {code !== 'decoder-unavailable' && code !== 'converter-unavailable' && code !== 'remote-host-unsupported' && (
          <div className="omxsv-toolbar">
            <button type="button" className="omxsv-pill" onClick={reload}>{t('state.retry')}</button>
          </div>
        )}
      </div>
    )
  }

  if (data.kind === 'video' && data.url) {
    return (
      <div className="omxsv-root" data-omxsv-kind="video">
        <div className="omxsv-toolbar">
          {VIDEO_SPEEDS.map(speed => (
            <button
              key={speed}
              type="button"
              className={`omxsv-pill${videoSpeed === speed ? ' omxsv-pillActive' : ''}`}
              onClick={() => setVideoSpeed(speed)}
            >
              {speed}x
            </button>
          ))}
          <span className="omxsv-spacer" />
          <button type="button" className="omxsv-pill" onClick={() => handleOpenFullscreen('video')}>
            {t('mediaViewer.fullscreen.annotateVideo')}
          </button>
        </div>
        {mediaError ? (
          <div className="omxsv-bannerErr" data-omxsv-codec-error="true">
            {t('sidebar.videoCodecError')}
          </div>
        ) : (
          <div className="omxsv-videoStage">
            <video
              ref={videoRef}
              className="omxsv-video"
              src={data.url}
              controls
              preload="metadata"
              playsInline
              onLoadedMetadata={(e) => {
                const el = e.currentTarget
                setDuration(el.duration || 0)
                if (el.videoWidth > 0 && el.videoHeight > 0) setDims({ w: el.videoWidth, h: el.videoHeight })
              }}
              onError={() => setMediaError(true)}
            />
          </div>
        )}
        <div className="omxsv-meta">
          <span>{(data.ext ?? 'mp4').toUpperCase()}</span>
          {dims && <span>{dims.w} x {dims.h}</span>}
          {duration > 0 && <span>{formatDuration(duration)}</span>}
          {typeof data.bytes === 'number' && <span>{formatFileSize(data.bytes)}</span>}
        </div>
      </div>
    )
  }

  if (data.kind === 'audio' && data.url) {
    return (
      <div className="omxsv-root" data-omxsv-kind="audio">
        <div className="omxsv-audioCard">
          <div className="omxsv-meta">
            <span>{(data.ext ?? 'audio').toUpperCase()}</span>
            {duration > 0 && <span>{formatDuration(duration)}</span>}
            {typeof data.bytes === 'number' && <span>{formatFileSize(data.bytes)}</span>}
          </div>
          {mediaError ? (
            <div className="omxsv-bannerErr" data-omxsv-codec-error="true">
              {t('sidebar.audioCodecError')}
            </div>
          ) : (
            <audio
              ref={audioRef}
              className="omxsv-audio"
              src={data.url}
              controls
              preload="metadata"
              onLoadedMetadata={e => setDuration(e.currentTarget.duration || 0)}
              onError={() => setMediaError(true)}
            />
          )}
          <div className="omxsv-toolbar">
            {AUDIO_SPEEDS.map(speed => (
              <button
                key={speed}
                type="button"
                className={`omxsv-pill${audioSpeed === speed ? ' omxsv-pillActive' : ''}`}
                onClick={() => setAudioSpeed(speed)}
              >
                {speed}x
              </button>
            ))}
            <span className="omxsv-spacer" />
            <button
              type="button"
              className={`omxsv-pill${audioLoop ? ' omxsv-pillActive' : ''}`}
              aria-pressed={audioLoop}
              onClick={() => setAudioLoop(v => !v)}
            >
              {t('sidebar.audioLoop')}
            </button>
          </div>
        </div>
      </div>
    )
  }

  if (data.kind === 'image' && data.url) {
    const imgStyle = zoom === 'fit'
      ? { maxWidth: '100%', maxHeight: '100%' }
      : dims
        ? { width: `${Math.round(dims.w * zoom)}px`, height: 'auto', maxWidth: 'none', maxHeight: 'none' }
        : { maxWidth: '100%' }
    return (
      <div className="omxsv-root" data-omxsv-kind="image">
        <div className="omxsv-toolbar">
          {IMAGE_ZOOMS.map(level => (
            <button
              key={String(level)}
              type="button"
              className={`omxsv-pill${zoom === level ? ' omxsv-pillActive' : ''}`}
              onClick={() => setZoom(level)}
            >
              {level === 'fit' ? t('sidebar.zoomFit') : `${Math.round(level * 100)}%`}
            </button>
          ))}
          <span className="omxsv-spacer" />
          <button type="button" className="omxsv-pill" onClick={() => handleOpenFullscreen('image')}>
            {t('mediaViewer.fullscreen.enter')}
          </button>
        </div>
        <div className="omxsv-imageStage">
          <img
            className="omxsv-img"
            src={data.url}
            alt={parsed?.path.split(/[\\/]/).pop() ?? ''}
            style={imgStyle}
            onLoad={(e) => {
              const el = e.currentTarget
              if (el.naturalWidth > 0 && el.naturalHeight > 0) setDims({ w: el.naturalWidth, h: el.naturalHeight })
            }}
            onClick={() => handleOpenFullscreen('image')}
          />
        </div>
        <div className="omxsv-meta">
          <span>{(data.ext ?? 'img').toUpperCase()}</span>
          {dims && <span>{dims.w} x {dims.h}</span>}
          {typeof data.bytes === 'number' && <span>{formatFileSize(data.bytes)}</span>}
          {data.converted && <span className="omxsv-badgeNeutral">{t('sidebar.convertedPng')}</span>}
        </div>
      </div>
    )
  }

  if (data.kind === 'pdf' && data.url) {
    return (
      <div className="omxsv-root" data-omxsv-kind="pdf">
        <div className="omxsv-meta">
          <span>{(data.ext ?? 'doc').toUpperCase()}</span>
          {typeof data.bytes === 'number' && <span>{formatFileSize(data.bytes)}</span>}
          {data.converter && <span className="omxsv-badgeNeutral">{data.converter}</span>}
        </div>
        <iframe
          className="omxsv-pdfFrame"
          title={parsed?.path.split(/[\\/]/).pop() ?? 'document'}
          src={data.url}
        />
      </div>
    )
  }

  if (data.kind === 'rtf-text') {
    return (
      <div className="omxsv-root" data-omxsv-kind="rtf-text">
        <div className="omxsv-meta">
          <span>RTF</span>
          {typeof data.bytes === 'number' && <span>{formatFileSize(data.bytes)}</span>}
          <span className="omxsv-badgeNeutral">{t('sidebar.rtfTextFallback')}</span>
          {data.truncated && <span className="omxsv-badgeWarn">{t('sidebar.truncated')}</span>}
        </div>
        <pre className="omxsv-rtfBody">{data.text ?? ''}</pre>
      </div>
    )
  }

  return <div className="omxsv-root"><div className="omxsv-bannerErr">{t('sidebar.loadFailed')}</div></div>
}

export interface SidebarMediaActionProps {
  readonly resourceAddress?: string
  readonly useTabInfo?: () => { tab: { contentId: string } }
  readonly t: (key: string) => string
}

export function SidebarVideoAction({ resourceAddress, useTabInfo, t }: SidebarMediaActionProps): ReactNode {
  const tabContentId = useTabInfo?.()?.tab?.contentId
  const address = resourceAddress ?? tabContentId ?? ''
  const parsed = parseSidebarFileAddress(address)
  const [clipReady, setClipReady] = useState(false)

  useEffect(() => {
    setClipReady(typeof window !== 'undefined' && Boolean((window as { __omnimuxClipReady?: boolean }).__omnimuxClipReady))
  }, [])

  if (!parsed || !clipReady) return null
  return (
    <button
      type="button"
      className="omxsv-headerBtn"
      onClick={() => {
        window.dispatchEvent(new CustomEvent('omnimux-clip-open', {
          detail: { source: 'sidebar', mediaPath: parsed.path, sessionId: parsed.sessionId },
        }))
      }}
    >
      {t('sidebar.sendToClip')}
    </button>
  )
}
