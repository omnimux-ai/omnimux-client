import React, { useMemo, useState } from 'react';
import type { ConversationAttachment } from './types.ts';
import {
  AUDIO_EXTENSIONS,
  IMAGE_EXTENSIONS,
  TEXT_EXTENSIONS,
  VIDEO_EXTENSIONS,
  isMediaAttachment,
  isVideoAttachment,
  normalizeAttachmentPreviewUrl,
  resolveEffectiveThumbMode,
  resolveMediaThumbMode,
  seekVideoFirstFrame,
  withVideoFirstFrameHash,
} from './media-detector.ts';

export {
  AUDIO_EXTENSIONS,
  IMAGE_EXTENSIONS,
  TEXT_EXTENSIONS,
  VIDEO_EXTENSIONS,
  isMediaAttachment,
  isVideoAttachment,
};

interface AttachmentCardProps {
  attachment: ConversationAttachment;
  onRemove: (id: string) => void;
  onOpen?: (attachment: ConversationAttachment) => void;
  isHighlighted?: boolean;
  t?: (key: string, vars?: any) => string;
}

// 矢量 SVG 图标定义（杜绝 Emoji，消费 --dsw-*）
const PlayTriangleIcon = () => (
  <svg width="8" height="8" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M8 5v14l11-7z" />
  </svg>
);

const CloseIcon = () => (
  <svg width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true">
    <path d="M18 6L6 18M6 6l12 12" />
  </svg>
);

const TableFileIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="3" y="3" width="18" height="18" rx="2" />
    <path d="M3 9h18M3 15h18M9 3v18M15 3v18" />
  </svg>
);

const DocFileIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
    <polyline points="14 2 14 8 20 8" />
    <line x1="16" y1="13" x2="8" y2="13" />
    <line x1="16" y1="17" x2="8" y2="17" />
    <line x1="10" y1="9" x2="8" y2="9" />
  </svg>
);

const SparklesIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 3l1.912 5.813a2 2 0 001.275 1.275L21 12l-5.813 1.912a2 2 0 00-1.275 1.275L12 21l-1.912-5.813a2 2 0 00-1.275-1.275L3 12l5.813-1.912a2 2 0 001.275-1.275L12 3z" />
  </svg>
);

const MediaPlaceholderIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="3" y="3" width="18" height="18" rx="2" />
    <circle cx="8.5" cy="8.5" r="1.5" />
    <polyline points="21 15 16 10 5 21" />
  </svg>
);

const AudioFileIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M9 18V5l12-2v13" />
    <circle cx="6" cy="18" r="3" />
    <circle cx="18" cy="16" r="3" />
  </svg>
);

const FolderIcon = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M2 4.2A1.2 1.2 0 0 1 3.2 3h2.6l1.3 1.5h5.7A1.2 1.2 0 0 1 14 5.7v6.1A1.2 1.2 0 0 1 12.8 13H3.2A1.2 1.2 0 0 1 2 11.8V4.2Z" />
    <path d="M2 6.6h12" />
  </svg>
);

const VideoPlaceholderIcon: React.FC = () => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.4"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <rect x="2" y="3.5" width="9" height="9" rx="1.6" />
    <path d="M11 6.5L14 4.8V11.2L11 9.5V6.5Z" />
  </svg>
);

export const AttachmentCard: React.FC<AttachmentCardProps> = ({
  attachment,
  onRemove,
  onOpen,
  isHighlighted,
  t,
}) => {
  const [imgFailedUrl, setImgFailedUrl] = useState<string | null>(null);
  const [videoFailedUrl, setVideoFailedUrl] = useState<string | null>(null);

  const validPreviewUrl = useMemo(
    () => normalizeAttachmentPreviewUrl(attachment.previewUrl),
    [attachment.previewUrl],
  );

  const ext = (attachment.extension || '').toUpperCase();
  const isMedia = isMediaAttachment(attachment);
  const isVideo = isVideoAttachment(attachment);
  const baseMode = resolveMediaThumbMode({
    kind: attachment.kind,
    previewUrl: validPreviewUrl,
    extension: attachment.extension,
    sourcePlugin: attachment.sourcePlugin,
    duration: attachment.duration,
  });
  const effectiveMode = resolveEffectiveThumbMode({
    baseMode,
    normalizedUrl: validPreviewUrl,
    isVideoKind: isVideo,
    imgFailedUrl,
    videoFailedUrl,
  });
  const hasRenderedMedia = effectiveMode === 'image' || effectiveMode === 'video';

  const fileIcon = useMemo(() => {
    if (attachment.kind === 'folder') {
      return <FolderIcon />;
    }
    if (attachment.kind === 'table') {
      return <TableFileIcon />;
    }
    if (attachment.kind === 'inspiration') {
      return <SparklesIcon />;
    }
    if (attachment.kind === 'video' || VIDEO_EXTENSIONS.has(ext)) {
      return <VideoPlaceholderIcon />;
    }
    if (attachment.kind === 'audio' || AUDIO_EXTENSIONS.has(ext)) {
      return <AudioFileIcon />;
    }
    return <DocFileIcon />;
  }, [attachment.kind, ext]);

  const folderLabel = useMemo(() => {
    if (typeof t === 'function') {
      const value = t('attachments.folder');
      if (typeof value === 'string' && value && value !== 'attachments.folder') return value;
    }
    return '文件夹';
  }, [t]);

  const handleRemoveClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    onRemove(attachment.id);
  };

  const handleOpen = () => {
    onOpen?.(attachment);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!onOpen) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      handleOpen();
    }
  };

  if (isMedia) {
    return (
      <div
        className={`omx-att-card omx-att-card--media ${onOpen ? 'omx-att-card--clickable' : ''} ${isHighlighted ? 'omx-att-card--highlight' : ''}`}
        data-omnimux-attachment-id={attachment.id}
        role="listitem"
        tabIndex={onOpen ? 0 : undefined}
        title={`${attachment.title} (${attachment.relativePath})`}
        onClick={onOpen ? handleOpen : undefined}
        onKeyDown={handleKeyDown}
      >
        {/* 圆角裁剪收敛到内部 frame，外凸的移除按钮不再被 overflow 裁掉 */}
        <div className="omx-att-card__media-frame">
          {effectiveMode === 'video' ? (
            <video
              src={withVideoFirstFrameHash(validPreviewUrl)}
              muted
              playsInline
              preload="metadata"
              className="omx-att-card__media-thumb"
              onLoadedMetadata={(e) => seekVideoFirstFrame(e.currentTarget, 'AttachmentCard')}
              onError={() => setVideoFailedUrl(validPreviewUrl)}
            />
          ) : effectiveMode === 'image' ? (
            <img
              src={validPreviewUrl}
              alt={attachment.title}
              className="omx-att-card__media-thumb"
              onError={() => setImgFailedUrl(validPreviewUrl)}
            />
          ) : (
            <div className="omx-att-card__media-placeholder">
              {isVideo ? <VideoPlaceholderIcon /> : <MediaPlaceholderIcon />}
            </div>
          )}

          {isVideo && hasRenderedMedia && (
            <div className="omx-att-card__play-icon">
              <PlayTriangleIcon />
            </div>
          )}
        </div>

        <button /* exempt-ui01: 附件卡片角标关闭按钮 */
          type="button"
          className="omx-att-card__remove-btn omx-att-card__remove-btn--media"
          onClick={handleRemoveClick}
          aria-label={`移除 ${attachment.title}`}
        >
          <CloseIcon />
        </button>
      </div>
    );
  }

  if (attachment.kind === 'folder') {
    const folderTitle = attachment.absolutePath || attachment.relativePath || attachment.title;
    return (
      <div
        className={`omx-att-card omx-att-card--file omx-att-card--folder ${isHighlighted ? 'omx-att-card--highlight' : ''}`}
        data-omnimux-attachment-id={attachment.id}
        data-omnimux-attachment-kind="folder"
        role="listitem"
        title={folderTitle}
      >
        <div className="omx-att-card__file-icon omx-att-card__file-icon--folder">
          <FolderIcon />
        </div>
        <div className="omx-att-card__file-info">
          <span className="omx-att-card__file-title">
            {attachment.title}
          </span>
          <span className="omx-att-card__file-ext omx-att-card__file-ext--folder">
            {folderLabel}
          </span>
        </div>

        <button /* exempt-ui01: 附件卡片角标关闭按钮 */
          type="button"
          className="omx-att-card__remove-btn"
          onClick={handleRemoveClick}
          aria-label={`移除 ${attachment.title}`}
        >
          <CloseIcon />
        </button>
      </div>
    );
  }

  return (
    <div
      className={`omx-att-card omx-att-card--file ${onOpen ? 'omx-att-card--clickable' : ''} ${isHighlighted ? 'omx-att-card--highlight' : ''}`}
      data-omnimux-attachment-id={attachment.id}
      role="listitem"
      tabIndex={onOpen ? 0 : undefined}
      title={`${attachment.title} (${attachment.relativePath})`}
      onClick={onOpen ? handleOpen : undefined}
      onKeyDown={handleKeyDown}
    >
      <div className="omx-att-card__file-icon">
        {fileIcon}
      </div>
      <div className="omx-att-card__file-info">
        <span className="omx-att-card__file-title">
          {attachment.title}
        </span>
        <span className="omx-att-card__file-ext">
          {attachment.extension || 'FILE'}
        </span>
      </div>

      <button /* exempt-ui01: 附件卡片角标关闭按钮 */
        type="button"
        className="omx-att-card__remove-btn"
        onClick={handleRemoveClick}
        aria-label={`移除 ${attachment.title}`}
      >
        <CloseIcon />
      </button>
    </div>
  );
};
