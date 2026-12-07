import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { PreviewDetailItem, PreviewMediaKind, PreviewTarget } from './media-detector.ts';

export type { PreviewDetailItem, PreviewMediaKind, PreviewTarget };

const MAX_TEXT_PREVIEW_BYTES = 128 * 1024;

export interface AttachmentPreviewModalProps {
  preview: PreviewTarget | null;
  onClose: () => void;
  previewLabel?: string;
  closeLabel?: string;
  errorLabel?: string;
  truncatedLabel?: string;
  filesLabel?: string;
}

interface TextFetchState {
  key: string;
  status: 'loading' | 'loaded' | 'error';
  text: string;
  truncated: boolean;
}

const CloseIcon = ({ size = 12 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true">
    <path d="M18 6L6 18M6 6l12 12" />
  </svg>
);

function handleEscapeKey(event: KeyboardEvent, onClose: () => void): void {
  if (event.key === 'Escape') {
    onClose();
  }
}

function stopMediaElement(el: HTMLMediaElement | null | undefined): void {
  if (!el) return;
  try {
    el.pause();
    el.currentTime = 0;
  } catch (err) {
    console.warn('[AttachmentPreviewModal] media cleanup failed:', err);
  }
}

function formatTextPayload(raw: string, truncated: boolean): string {
  if (truncated) return raw;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) {
    return raw;
  }
  try {
    return JSON.stringify(JSON.parse(trimmed), null, 2);
  } catch (err) {
    console.warn('[AttachmentPreviewModal] JSON pretty-print skipped:', err);
    return raw;
  }
}

async function readTextWithLimit(
  response: Response,
  limitBytes: number,
): Promise<{ text: string; truncated: boolean }> {
  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const chunks: string[] = [];
    let totalBytes = 0;
    let truncated = false;

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      if (totalBytes + value.byteLength > limitBytes) {
        const remaining = limitBytes - totalBytes;
        if (remaining > 0) {
          chunks.push(decoder.decode(value.subarray(0, remaining), { stream: false }));
        }
        truncated = true;
        try {
          await reader.cancel();
        } catch (err) {
          console.warn('[AttachmentPreviewModal] stream cancel warning:', err);
        }
        break;
      }

      totalBytes += value.byteLength;
      chunks.push(decoder.decode(value, { stream: true }));
    }

    if (!truncated) {
      chunks.push(decoder.decode());
    }
    return { text: chunks.join(''), truncated };
  }

  const fullText = await response.text();
  if (typeof TextEncoder !== 'undefined') {
    const encoded = new TextEncoder().encode(fullText);
    if (encoded.byteLength > limitBytes) {
      const sliced = new TextDecoder().decode(encoded.subarray(0, limitBytes));
      return { text: sliced, truncated: true };
    }
  } else if (fullText.length > limitBytes) {
    return { text: fullText.slice(0, limitBytes), truncated: true };
  }
  return { text: fullText, truncated: false };
}

interface PreviewMetaAndFilesProps {
  details: PreviewDetailItem[];
  fileList: string[];
  filesLabel: string;
}

const PreviewMetaAndFiles: React.FC<PreviewMetaAndFilesProps> = ({ details, fileList, filesLabel }) => (
  <>
    {details.length > 0 && (
      <dl className="omx-att-preview__meta-list">
        {details.map((item, idx) => (
          <div key={`${item.label}-${idx}`} className="omx-att-preview__meta-row">
            <dt className="omx-att-preview__meta-label">{item.label}</dt>
            <dd className="omx-att-preview__meta-value">{item.value}</dd>
          </div>
        ))}
      </dl>
    )}
    {fileList.length > 0 && (
      <div className="omx-att-preview__files-block">
        <div className="omx-att-preview__section-label">{filesLabel}</div>
        <ul className="omx-att-preview__file-list">
          {fileList.map((fileName, idx) => (
            <li key={`${fileName}-${idx}`} className="omx-att-preview__file-item">
              {fileName}
            </li>
          ))}
        </ul>
      </div>
    )}
  </>
);

export const AttachmentPreviewModal: React.FC<AttachmentPreviewModalProps> = (props) => {
  const {
    preview,
    onClose,
    previewLabel = '图片预览',
    closeLabel = '关闭预览',
    errorLabel = '无法加载预览内容',
    truncatedLabel = '内容过长，仅展示前 128 KB',
    filesLabel = '包含文件',
  } = props;

  const mediaRef = useRef<HTMLMediaElement | null>(null);
  const [failedMediaKey, setFailedMediaKey] = useState<string | null>(null);
  const [failedAudioKey, setFailedAudioKey] = useState<string | null>(null);
  const [fetchState, setFetchState] = useState<TextFetchState | null>(null);

  const mediaKind = preview?.mediaKind ?? 'image';
  const previewKey = preview
    ? `${preview.attachmentId ?? ''}|${preview.src ?? ''}|${mediaKind}|${preview.audioSrc ?? ''}`
    : '';

  const setMediaElementRef = useCallback((el: HTMLMediaElement | null) => {
    if (mediaRef.current && mediaRef.current !== el) {
      stopMediaElement(mediaRef.current);
    }
    mediaRef.current = el;
  }, []);

  useEffect(() => {
    if (!preview || typeof window === 'undefined') return undefined;
    const onKeyDown = (event: KeyboardEvent) => handleEscapeKey(event, onClose);
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [preview, onClose]);

  useEffect(() => {
    const currentKey = previewKey;
    return () => {
      if (currentKey) {
        stopMediaElement(mediaRef.current);
      }
    };
  }, [previewKey]);

  useEffect(() => {
    if (!preview || mediaKind !== 'text' || preview.textContent || !preview.src || typeof fetch !== 'function') {
      return undefined;
    }

    const controller = typeof AbortController !== 'undefined' ? new AbortController() : undefined;
    let active = true;
    const targetSrc = preview.src;
    const targetKey = previewKey;

    setFetchState({ key: targetKey, status: 'loading', text: '', truncated: false });

    fetch(targetSrc, controller ? { signal: controller.signal } : undefined)
      .then(async (res) => {
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const { text, truncated } = await readTextWithLimit(res, MAX_TEXT_PREVIEW_BYTES);
        if (!active) return;
        setFetchState({
          key: targetKey,
          status: 'loaded',
          text: formatTextPayload(text, truncated),
          truncated,
        });
      })
      .catch((err) => {
        if (!active) return;
        if (err && typeof err === 'object' && (err as { name?: string }).name === 'AbortError') {
          return;
        }
        console.warn('[AttachmentPreviewModal] text preview fetch failed:', err);
        setFetchState({ key: targetKey, status: 'error', text: '', truncated: false });
      });

    return () => {
      active = false;
      if (controller) controller.abort();
    };
  }, [preview, mediaKind, previewKey]);

  if (!preview || typeof document === 'undefined' || !document.body) {
    return null;
  }

  const details = preview.details ?? [];
  const fileList = preview.fileList ?? [];
  const mediaFailed = failedMediaKey === previewKey;
  const audioFailed = failedAudioKey === previewKey;
  const activeFetch = fetchState && fetchState.key === previewKey ? fetchState : null;
  const resolvedText = preview.textContent ?? (activeFetch?.status === 'loaded' ? activeFetch.text : '');
  const isTextTruncated = Boolean(!preview.textContent && activeFetch?.truncated);
  const textFetchFailed = mediaKind === 'text' && !preview.textContent && activeFetch?.status === 'error';
  const hasSideInfo =
    mediaKind !== 'text' &&
    Boolean(details.length > 0 || resolvedText || fileList.length > 0 || preview.audioSrc);

  const renderMetadataBlocks = () => (
    <>
      <h2 className="omx-att-preview__title">{preview.alt}</h2>
      <PreviewMetaAndFiles details={details} fileList={fileList} filesLabel={filesLabel} />
      {preview.audioSrc && (
        <div className="omx-att-preview__audio-inline">
          {audioFailed ? (
            <div className="omx-att-preview__error">{errorLabel}</div>
          ) : (
            <audio
              ref={mediaKind === 'image' ? setMediaElementRef : undefined}
              className="omx-att-preview__audio"
              controls
              preload="metadata"
              src={preview.audioSrc}
              onError={() => setFailedAudioKey(previewKey)}
            />
          )}
        </div>
      )}
      {resolvedText && (
        <pre className="omx-att-preview__text-body">{resolvedText}</pre>
      )}
    </>
  );

  const renderPrimaryContent = () => {
    if (mediaKind === 'text') {
      return (
        <div className="omx-att-preview__text-card">
          <h2 className="omx-att-preview__title">{preview.alt}</h2>
          <PreviewMetaAndFiles details={details} fileList={fileList} filesLabel={filesLabel} />
          {textFetchFailed ? (
            <div className="omx-att-preview__error">{errorLabel}</div>
          ) : activeFetch?.status === 'loading' ? (
            <div className="omx-att-preview__loading">{previewLabel}</div>
          ) : (
            <>
              <pre className="omx-att-preview__text-body">{resolvedText}</pre>
              {isTextTruncated && (
                <div className="omx-att-preview__notice">{truncatedLabel}</div>
              )}
            </>
          )}
        </div>
      );
    }

    if (mediaKind === 'audio') {
      return (
        <div className="omx-att-preview__audio-card">
          <h2 className="omx-att-preview__title">{preview.alt}</h2>
          {mediaFailed || !preview.src ? (
            <div className="omx-att-preview__error">{errorLabel}</div>
          ) : (
            <audio
              ref={setMediaElementRef}
              className="omx-att-preview__audio"
              controls
              preload="metadata"
              src={preview.src}
              onError={() => setFailedMediaKey(previewKey)}
            />
          )}
        </div>
      );
    }

    if (mediaKind === 'video') {
      if (mediaFailed || !preview.src) {
        return <div className="omx-att-preview__error">{errorLabel}</div>;
      }
      return (
        <video
          ref={setMediaElementRef}
          className="omx-att-preview__video"
          controls
          playsInline
          preload="metadata"
          src={preview.src}
          poster={preview.poster}
          onError={() => setFailedMediaKey(previewKey)}
        />
      );
    }

    if (mediaFailed || !preview.src) {
      return <div className="omx-att-preview__error">{errorLabel}</div>;
    }

    return (
      <img
        className="omx-att-preview__image"
        src={preview.src}
        alt={preview.alt}
        onError={() => setFailedMediaKey(previewKey)}
      />
    );
  };

  return createPortal(
    <div
      className="omx-att-preview"
      role="dialog"
      aria-modal="true"
      aria-label={previewLabel}
    >
      <div className="omx-att-preview__mask" aria-hidden="true" onMouseDown={onClose} />
      <div
        className={`omx-att-preview__dialog ${hasSideInfo ? 'omx-att-preview__dialog--split' : ''} ${mediaKind === 'text' ? 'omx-att-preview__dialog--text' : ''}`}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="omx-att-preview__stage">{renderPrimaryContent()}</div>
        {hasSideInfo && <aside className="omx-att-preview__side">{renderMetadataBlocks()}</aside>}
      </div>
      <button /* exempt-ui01: 大图预览关闭按钮 */
        type="button"
        className="omx-att-preview__close"
        aria-label={closeLabel}
        onClick={onClose}
      >
        <CloseIcon />
      </button>
    </div>,
    document.body,
  );
};
