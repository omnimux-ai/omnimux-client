import { useEffect, useRef, useState } from 'react'
import { Button, IconPlayOutline16, ModalDialog } from 'dsh-ui-kit'
import { captureFrameFromVideoElement } from './video-frame-capture.js'

function formatTimestamp(rawSec) {
  const sec = Math.max(0, Number(rawSec) || 0)
  const mins = Math.floor(sec / 60)
  const rem = (sec % 60).toFixed(1).padStart(4, '0')
  return `${String(mins).padStart(2, '0')}:${rem}`
}

export function VideoFrameCaptureModal({
  open,
  videoUrl,
  fileName = 'video-frame-cover.jpg',
  busy = false,
  onClose,
  onConfirmFrame,
  onError,
  t,
}) {
  const videoRef = useRef(null)
  const [duration, setDuration] = useState(0)
  const [currentTime, setCurrentTime] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [ready, setReady] = useState(false)
  const [decodeFailed, setDecodeFailed] = useState(false)
  const [capturing, setCapturing] = useState(false)

  useEffect(() => {
    if (!open) {
      setPlaying(false)
      setCapturing(false)
      return
    }
    setDuration(0)
    setCurrentTime(0)
    setPlaying(false)
    setReady(false)
    setDecodeFailed(false)
    setCapturing(false)
  }, [open, videoUrl])

  const seekTo = (nextTime) => {
    const video = videoRef.current
    const maxSec = duration > 0 ? duration : 0
    const clamped = Math.max(0, Math.min(maxSec, Number(nextTime) || 0))
    setCurrentTime(clamped)
    if (video) {
      try {
        video.currentTime = clamped
      } catch {
        // Ignore seek error before metadata ready
      }
    }
  }

  const togglePlayback = async () => {
    const video = videoRef.current
    if (!video || decodeFailed) return
    if (video.paused) {
      try {
        await video.play()
        setPlaying(true)
      } catch {
        setPlaying(false)
      }
    } else {
      video.pause()
      setPlaying(false)
    }
  }

  const isBusy = Boolean(busy || capturing)

  const handleCapture = async () => {
    const video = videoRef.current
    if (!video || !ready || decodeFailed || isBusy) return
    setCapturing(true)
    try {
      video.pause?.()
      setPlaying(false)
      const result = await captureFrameFromVideoElement(video, { fileName })
      const ok = await onConfirmFrame?.(result)
      if (ok !== false) onClose?.()
    } catch (err) {
      onError?.(err instanceof Error ? err.message : t('pubFrameCaptureError'))
    } finally {
      setCapturing(false)
    }
  }

  return (
    <ModalDialog
      open={Boolean(open)}
      onClose={() => { if (!isBusy) onClose?.() }}
      title={t('pubFrameCaptureTitle')}
      size="md"
      closeLabel={t('close')}
      footer={
        <div className="omnimux-social-row omnimux-social-row-end">
          <Button variant="secondary" disabled={isBusy} onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button
            variant="primary"
            data-frame-capture-confirm="true"
            loading={isBusy}
            disabled={!ready || decodeFailed || isBusy}
            onClick={() => void handleCapture()}
          >
            {t('pubFrameCaptureConfirm')}
          </Button>
        </div>
      }
    >
      <div className="omnimux-social-frame-modal-body" data-video-frame-modal="true">
        <div className="omnimux-social-frame-stage">
          {decodeFailed ? (
            <div className="omnimux-social-frame-error">{t('pubFrameCaptureError')}</div>
          ) : videoUrl ? (
            <video
              ref={videoRef}
              src={videoUrl}
              muted
              playsInline
              preload="auto"
              crossOrigin="anonymous"
              className="omnimux-social-frame-video"
              onLoadedMetadata={(e) => {
                const dur = Number(e.currentTarget.duration) || 0
                setDuration(dur)
              }}
              onLoadedData={(e) => {
                if (e.currentTarget.videoWidth > 0 && e.currentTarget.videoHeight > 0) {
                  setReady(true)
                }
              }}
              onTimeUpdate={(e) => setCurrentTime(Number(e.currentTarget.currentTime) || 0)}
              onEnded={() => setPlaying(false)}
              onError={() => {
                setDecodeFailed(true)
                setReady(false)
              }}
            />
          ) : null}
        </div>

        <div className="omnimux-social-frame-timeline">
          <Button
            variant="outline"
            size="sm"
            disabled={!ready || decodeFailed || isBusy}
            leadingIcon={<IconPlayOutline16 size={14} />}
            onClick={() => void togglePlayback()}
          >
            {playing ? t('pubFramePause') : t('pubFramePlay')}
          </Button>
          <input
            type="range"
            className="omnimux-social-frame-slider"
            min={0}
            max={duration > 0 ? duration : 0}
            step={0.05}
            value={currentTime}
            disabled={!ready || decodeFailed || duration <= 0 || isBusy}
            aria-label={t('pubFrameTimelineLabel')}
            onChange={(e) => seekTo(Number(e.target.value))}
          />
          <span className="omnimux-social-char-count">
            {`${formatTimestamp(currentTime)} / ${formatTimestamp(duration)}`}
          </span>
        </div>

        <div className="omnimux-social-frame-steps">
          <Button variant="outline" size="xs" disabled={!ready || decodeFailed || isBusy} onClick={() => seekTo(currentTime - 1)}>
            -1s
          </Button>
          <Button variant="outline" size="xs" disabled={!ready || decodeFailed || isBusy} onClick={() => seekTo(currentTime - 0.1)}>
            -0.1s
          </Button>
          <Button variant="outline" size="xs" disabled={!ready || decodeFailed || isBusy} onClick={() => seekTo(0)}>
            {t('pubFrameFirst')}
          </Button>
          <Button variant="outline" size="xs" disabled={!ready || decodeFailed || isBusy} onClick={() => seekTo(currentTime + 0.1)}>
            +0.1s
          </Button>
          <Button variant="outline" size="xs" disabled={!ready || decodeFailed || isBusy} onClick={() => seekTo(currentTime + 1)}>
            +1s
          </Button>
        </div>
      </div>
    </ModalDialog>
  )
}
