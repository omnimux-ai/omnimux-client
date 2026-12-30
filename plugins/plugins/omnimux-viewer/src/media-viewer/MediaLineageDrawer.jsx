import React, { useEffect, useState } from 'react';
import {
  Button,
  CopyButton,
  IconButton,
  IconCloseOutline16,
  IconDownloadOutline16,
  IconRightUpOutline14,
} from 'dsh-ui-kit';
import { extractMediaBasename } from './session-lineage.js';
import { canRetryGeneration } from './generation-runner.js';
import {
  formatImageBackgroundLabel,
  formatImageQualityLabel,
  formatOutputFormatLabel,
} from '@omnimux/client-shared/model-contracts';

function tr(t, key, fallback) {
  const val = typeof t === 'function' ? t(key) : '';
  return val && val !== key ? val : fallback;
}

export function MediaLineageDrawer({
  open = false,
  item = null,
  lineage = null,
  retryingIds,
  onClose,
  onReusePrompt,
  onLocateInChat,
  onOpenCanvas,
  onDownload,
  onRetryFailure,
  t,
}) {
  const [brokenRefKeys, setBrokenRefKeys] = useState(() => new Set());
  const [brokenPreviewKey, setBrokenPreviewKey] = useState('');
  const [mediaDimensions, setMediaDimensions] = useState(null);

  const previewKey = item ? `${item.id}\0${item.url || ''}` : '';
  const activeDimensions = mediaDimensions?.key === previewKey ? mediaDimensions : null;

  useEffect(() => {
    setBrokenRefKeys(new Set());
    setBrokenPreviewKey('');
    setMediaDimensions(null);
  }, [previewKey]);

  useEffect(() => {
    if (!open || typeof window === 'undefined') return undefined;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        onClose?.();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  if (!open || !item) return null;

  const info = lineage || {};
  const promptText = typeof info.prompt === 'string' ? info.prompt.trim() : '';
  const refs = Array.isArray(info.references) ? info.references : [];
  const hasTurn = info.turn !== undefined && info.turn !== null && String(info.turn) !== '';
  const hasLocateTarget = hasTurn || Boolean(info.messageId) || info.source === 'chat';
  const canOpenAsset = Boolean(item.url) && item.status !== 'generating' && item.status !== 'failed';
  const isPreviewBroken = brokenPreviewKey === previewKey;

  const paramChips = [
    info.model,
    info.operation,
    info.aspectRatio === 'auto' || info.aspectRatio === 'adaptive' ? '自适应' : info.aspectRatio,
    info.resolution,
    info.quality ? formatImageQualityLabel(info.quality, info.quality, 'summary') : '',
    info.background === 'transparent' ? '透明背景' : (info.background ? formatImageBackgroundLabel(info.background, info.background) : ''),
    info.outputFormat ? formatOutputFormatLabel(info.outputFormat) : '',
    info.duration !== undefined && info.duration !== null && info.duration !== '' ? (Number(info.duration) === -1 ? '自动' : `${info.duration}`) : '',
    typeof info.sound === 'boolean' ? (info.sound ? '有声' : '无声') : '',
  ].filter(Boolean);

  const canRetryFailed = item.status === 'failed' && canRetryGeneration(item) && typeof onRetryFailure === 'function';
  const hasGenerationInfo = paramChips.length > 0 || Boolean(promptText) || refs.length > 0;
  const hasActions = canRetryFailed || Boolean(promptText) || hasLocateTarget || Boolean(onOpenCanvas && canOpenAsset);

  const titleText = tr(t, 'mediaViewer.lineage.title', '素材详情');
  const closeText = tr(t, 'action.close', '关闭');
  const previewUnavailableText = tr(t, 'mediaViewer.previewUnavailable', '预览不可用');
  const imageLabel = tr(t, 'mediaViewer.kind.image', '图片');
  const videoLabel = tr(t, 'mediaViewer.kind.video', '视频');
  const displayName = item.title || item.filename || extractMediaBasename(item.url) || (item.type === 'video' ? videoLabel : imageLabel);
  const sourceLabel = (hasLocateTarget || info.source === 'chat' || item.source === 'chat')
    ? tr(t, 'mediaViewer.meta.sourceChat', '对话产物')
    : tr(t, 'mediaViewer.meta.sourceLocal', '本地素材');
  const typeLabel = item.type === 'video'
    ? (item.duration ? `${videoLabel} ${item.duration}` : videoLabel)
    : imageLabel;

  return (
    <aside
      className="omx-mv-lineage-drawer"
      role="complementary"
      aria-label={titleText}
      data-omx-lineage-drawer="true"
    >
      <div className="omx-mv-lineage-drawer__header">
        <span>{titleText}</span>
        <div className="omx-mv-lineage-drawer__header-actions">
          <IconButton
            variant="ghost"
            size="sm"
            aria-label="在系统应用中打开"
            title="在系统应用中打开"
            disabled={!canOpenAsset}
            onClick={() => {
              if (item.url && typeof window !== 'undefined') {
                window.open(item.url, '_blank', 'noopener,noreferrer');
              }
            }}
          >
            <IconRightUpOutline14 size={14} />
          </IconButton>
          <IconButton
            variant="ghost"
            size="sm"
            aria-label="下载原文件"
            title="下载原文件"
            disabled={!canOpenAsset}
            onClick={() => onDownload?.(item)}
          >
            <IconDownloadOutline16 />
          </IconButton>
          <IconButton
            variant="ghost"
            size="sm"
            aria-label={closeText}
            title={closeText}
            onClick={() => onClose?.()}
          >
            <IconCloseOutline16 />
          </IconButton>
        </div>
      </div>

      <div className="omx-mv-lineage-drawer__body">
        <div className="omx-mv-lineage-preview">
          {item.status === 'generating' ? (
            <span className="omx-mv-gallery-card__status">
              {tr(t, 'mediaViewer.history.generating', '生成中')}
            </span>
          ) : item.status === 'failed' ? (
            <div className="omx-mv-lineage-preview__failed" role="alert" data-omx-lineage-failed="true">
              <span className="omx-mv-gallery-card__status is-failed">
                {tr(t, 'mediaViewer.history.failed', '生成失败')}
              </span>
              {item.failure?.reason ? (
                <span className="omx-mv-gallery-card__error-reason" title={item.failure.reason}>
                  {item.failure.reason}
                </span>
              ) : null}
            </div>
          ) : isPreviewBroken || !item.url ? (
            <div className="omx-mv-lineage-preview__broken" data-omx-lineage-preview-broken="true">
              <svg
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
                <circle cx="8.5" cy="8.5" r="1.5" />
                <path d="m21 15-5-5L5 21" />
              </svg>
              <span>{previewUnavailableText}</span>
            </div>
          ) : item.type === 'video' ? (
            <video
              key={previewKey}
              src={`${item.url}#t=0.001`}
              poster={item.thumbnail || item.poster || undefined}
              muted
              preload="metadata"
              playsInline
              onLoadedMetadata={(e) => {
                const { videoWidth, videoHeight } = e.currentTarget;
                if (videoWidth > 0 && videoHeight > 0) {
                  setMediaDimensions({ key: previewKey, width: videoWidth, height: videoHeight });
                }
              }}
              onError={() => setBrokenPreviewKey(previewKey)}
            />
          ) : (
            <img
              key={previewKey}
              src={item.url}
              alt={item.title || '预览'}
              onLoad={(e) => {
                const { naturalWidth, naturalHeight } = e.currentTarget;
                if (naturalWidth > 0 && naturalHeight > 0) {
                  setMediaDimensions({ key: previewKey, width: naturalWidth, height: naturalHeight });
                }
              }}
              onError={() => setBrokenPreviewKey(previewKey)}
            />
          )}
        </div>

        {hasActions ? (
          <div className="omx-mv-lineage-actions">
            {canRetryFailed ? (
              <Button
                variant="primary"
                size="sm"
                loading={Boolean(retryingIds?.has?.(item.id))}
                disabled={Boolean(retryingIds?.has?.(item.id))}
                onClick={() => onRetryFailure(item)}
                data-omx-action="retry-generation"
              >
                {tr(t, 'mediaViewer.action.retry', '重试')}
              </Button>
            ) : null}
            {promptText ? (
              <Button
                variant="primary"
                size="sm"
                onClick={() => onReusePrompt?.({ prompt: promptText, kind: item.type === 'video' ? 'video' : 'image' })}
                data-omx-action="reuse-prompt"
              >
                {tr(t, 'mediaViewer.lineage.reusePrompt', '复用提示词')}
              </Button>
            ) : null}
            {hasLocateTarget ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => onLocateInChat?.(item, info)}
                data-omx-action="view-in-chat"
              >
                {tr(t, 'mediaViewer.lineage.viewInChat', '定位到对话')}
              </Button>
            ) : null}
            {onOpenCanvas && canOpenAsset ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => onOpenCanvas(item)}
                data-omx-action="open-canvas"
              >
                {tr(t, 'mediaViewer.action.openCanvas', '在画布查看')}
              </Button>
            ) : null}
          </div>
        ) : null}

        <dl className="omx-mv-meta-list" data-omx-lineage-meta="true">
          <dt>{tr(t, 'mediaViewer.meta.name', '名称')}</dt>
          <dd title={displayName}>{displayName}</dd>
          <dt>{tr(t, 'mediaViewer.meta.source', '来源')}</dt>
          <dd>{sourceLabel}</dd>
          <dt>{tr(t, 'mediaViewer.meta.type', '类型')}</dt>
          <dd>{typeLabel}</dd>
          {activeDimensions ? (
            <>
              <dt>{tr(t, 'mediaViewer.meta.dimensions', '尺寸')}</dt>
              <dd>{`${activeDimensions.width} × ${activeDimensions.height}`}</dd>
            </>
          ) : null}
          {hasTurn ? (
            <>
              <dt>{tr(t, 'mediaViewer.meta.turn', '轮次')}</dt>
              <dd>{String(info.turn)}</dd>
            </>
          ) : null}
        </dl>

        {hasGenerationInfo ? (
          <div className="omx-mv-lineage-divider">
            {paramChips.length > 0 ? (
              <div>
                <div className="omx-mv-lineage-section__title">{tr(t, 'mediaViewer.lineage.params', '生成参数')}</div>
                <div className="omx-mv-param-chips">
                  {paramChips.map((chip, idx) => (
                    <span key={`${chip}-${idx}`} className="omx-mv-chip">{chip}</span>
                  ))}
                </div>
              </div>
            ) : null}

            {promptText ? (
              <div>
                <div className="omx-mv-lineage-section__head">
                  <span className="omx-mv-lineage-section__title">{tr(t, 'mediaViewer.lineage.prompt', '提示词')}</span>
                  <CopyButton
                    key={item.id}
                    text={promptText}
                    size="xs"
                    variant="ghost"
                    label={tr(t, 'mediaViewer.lineage.copyPrompt', '复制提示词')}
                    copiedLabel={tr(t, 'mediaViewer.lineage.copied', '已复制')}
                    data-omx-action="copy-prompt"
                  />
                </div>
                <div className="omx-mv-lineage-prompt" data-omx-lineage-prompt="true">
                  {promptText}
                </div>
              </div>
            ) : null}

            {refs.length > 0 ? (
              <div>
                <div className="omx-mv-lineage-section__title">{tr(t, 'mediaViewer.lineage.references', '输入参考')}</div>
                <div className="omx-mv-ref-grid">
                  {refs.map((ref, idx) => {
                    const refKey = `${ref.role}:${ref.url || ref.filename || idx}`;
                    const isBroken = brokenRefKeys.has(refKey);
                    return (
                      <div key={refKey} className="omx-mv-ref-card">
                        <div className="omx-mv-ref-card__thumb">
                          {ref.url && ref.type !== 'audio' && !isBroken ? (
                            <img
                              src={ref.url}
                              alt={ref.label}
                              onError={() => setBrokenRefKeys((prev) => new Set(prev).add(refKey))}
                            />
                          ) : (
                            <span className="omx-mv-ref-card__placeholder">
                              {ref.type === 'audio' ? '音频参考' : (isBroken ? previewUnavailableText : '本地引用')}
                            </span>
                          )}
                        </div>
                        <div className="omx-mv-ref-card__label" title={ref.label}>
                          {ref.label}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </div>
        ) : (
          <div className="omx-mv-lineage-empty-note" data-omx-lineage-empty="true">
            {tr(t, 'mediaViewer.lineage.noGenerationInfo', '未记录生成提示词与参数')}
          </div>
        )}
      </div>
    </aside>
  );
}
