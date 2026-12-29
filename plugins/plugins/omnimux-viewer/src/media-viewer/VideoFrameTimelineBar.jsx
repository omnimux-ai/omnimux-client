import React from 'react';
import { formatVideoTimecode } from './annotation-canvas.js';

const FRAME_STEP_SEC = 1 / 30;

/**
 * 全屏视频批注时间轴与定格缩略图条。
 * 所有标签遵循零中点规范。
 */
export function VideoFrameTimelineBar({
  playing,
  currentTime,
  duration,
  frameNotes,
  noteDraft,
  onNoteDraftChange,
  onTogglePlay,
  onSeek,
  onFreezeFrame,
  onJumpToNote,
  onRemoveNote,
  disabled,
  maxFrames = 12,
  freezeError,
}) {
  const safeDuration = Number.isFinite(duration) && duration > 0 ? duration : 0;
  const safeCurrent = Number.isFinite(currentTime) && currentTime >= 0
    ? (safeDuration > 0 ? Math.min(currentTime, safeDuration) : currentTime)
    : 0;
  const notes = Array.isArray(frameNotes) ? frameNotes : [];

  const seekBy = (delta) => {
    const target = Math.max(0, safeDuration > 0 ? Math.min(safeDuration, safeCurrent + delta) : safeCurrent + delta);
    onSeek?.(target);
  };

  return (
    <div className="omx-fp-video-dock" data-testid="video-frame-timeline">
      <div className="omx-fp-video-row">
        <button // exempt-ui01: 视频预览播放暂停按钮
          type="button"
          className="omx-fp-tool-btn"
          disabled={disabled}
          onClick={onTogglePlay}
        >
          {playing ? '暂停' : '播放'}
        </button>
        <button // exempt-ui01: 视频后退1秒按钮
          type="button"
          className="omx-fp-tool-btn"
          disabled={disabled}
          onClick={() => seekBy(-1)}
        >
          -1s
        </button>
        <button // exempt-ui01: 视频后退1帧按钮
          type="button"
          className="omx-fp-tool-btn"
          disabled={disabled}
          onClick={() => seekBy(-FRAME_STEP_SEC)}
        >
          -1帧
        </button>
        <button // exempt-ui01: 视频前进1帧按钮
          type="button"
          className="omx-fp-tool-btn"
          disabled={disabled}
          onClick={() => seekBy(FRAME_STEP_SEC)}
        >
          +1帧
        </button>
        <button // exempt-ui01: 视频前进1秒按钮
          type="button"
          className="omx-fp-tool-btn"
          disabled={disabled}
          onClick={() => seekBy(1)}
        >
          +1s
        </button>
        <span className="omx-fp-video-timecode">
          {`${formatVideoTimecode(safeCurrent)} / ${formatVideoTimecode(safeDuration)}`}
        </span>
      </div>

      <div className="omx-fp-video-scrubber-wrap">
        <input
          type="range"
          className="omx-fp-video-scrubber"
          aria-label="视频进度"
          min={0}
          max={safeDuration > 0 ? safeDuration : 1}
          step={FRAME_STEP_SEC}
          value={safeCurrent}
          disabled={disabled || safeDuration <= 0}
          onChange={(e) => onSeek?.(Number(e.target.value))}
        />
        {safeDuration > 0 && notes.length > 0 ? (
          <div className="omx-fp-video-markers" aria-hidden="true">
            {notes.map((note) => (
              <span
                key={note.id}
                className="omx-fp-video-marker"
                style={{ left: `${Math.max(0, Math.min(100, (note.timestampSec / safeDuration) * 100))}%` }}
              />
            ))}
          </div>
        ) : null}
      </div>

      <div className="omx-fp-video-note-row">
        <input
          type="text"
          className="omx-fp-video-note-input"
          value={noteDraft}
          placeholder="填写本帧修改说明（选填）"
          aria-label="本帧修改说明"
          onChange={(e) => onNoteDraftChange?.(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              onFreezeFrame?.();
            }
          }}
        />
        <button // exempt-ui01: 定格当前视频帧按钮
          type="button"
          className="omx-fp-pill-btn"
          disabled={disabled || notes.length >= maxFrames}
          onClick={onFreezeFrame}
        >
          定格此帧
        </button>
      </div>

      {freezeError ? (
        <div className="omx-fp-video-error" role="alert">{freezeError}</div>
      ) : null}

      {notes.length > 0 ? (
        <div className="omx-fp-frame-strip" role="list" aria-label="已定格帧">
          {notes.map((note) => (
            <div
              key={note.id}
              className="omx-fp-frame-card"
              role="listitem"
              onClick={() => onJumpToNote?.(note)}
            >
              {note.snapshotDataUrl ? (
                <img className="omx-fp-frame-thumb" src={note.snapshotDataUrl} alt={`帧 ${note.timecode}`} />
              ) : (
                <div className="omx-fp-frame-thumb omx-fp-frame-thumb--degraded">
                  {`坐标文本 ${note.timecode}`}
                </div>
              )}
              <div className="omx-fp-frame-meta">
                <span className="omx-fp-frame-tc">{note.timecode}</span>
                <button // exempt-ui01: 删除定格帧按钮
                  type="button"
                  className="omx-fp-frame-del"
                  aria-label={`删除帧 ${note.timecode}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onRemoveNote?.(note.id);
                  }}
                >
                  删除
                </button>
              </div>
              {note.comment ? (
                <div className="omx-fp-frame-comment" title={note.comment}>{note.comment}</div>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export default VideoFrameTimelineBar;
