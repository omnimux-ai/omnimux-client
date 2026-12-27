import React, { useMemo, useState } from 'react';
import { Button, EmptyState, IconButton } from 'dsh-ui-kit';
import { canRetryGeneration } from './generation-runner.js';

function tr(t, key, fallback) {
  const val = typeof t === 'function' ? t(key) : '';
  return val && val !== key ? val : fallback;
}

function CardBrokenPlaceholder({ label }) {
  return (
    <div className="omx-mv-gallery-card__broken" data-omx-gallery-broken="true">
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
      <span>{label}</span>
    </div>
  );
}

export function SessionHighlightsGallery({
  items = [],
  activeId = null,
  filter = 'all',
  lineageById = {},
  retryingIds,
  onSelectItem,
  onSelectOpenCanvas,
  onOpenLineage,
  onLocateInChat,
  onRetryFailure,
  t,
}) {
  const [brokenItemKeys, setBrokenItemKeys] = useState(() => new Set());

  const filteredItems = useMemo(() => {
    const valid = items.filter((item) => item && (item.url || item.status === 'generating' || item.status === 'failed'));
    if (filter === 'all') return valid;
    return valid.filter((item) => (filter === 'video' ? item.type === 'video' : item.type !== 'video'));
  }, [items, filter]);

  const markBroken = (mediaKey) => {
    setBrokenItemKeys((prev) => {
      if (prev.has(mediaKey)) return prev;
      const next = new Set(prev);
      next.add(mediaKey);
      return next;
    });
  };

  const previewUnavailableLabel = tr(t, 'mediaViewer.previewUnavailable', '预览不可用');
  const locateLabel = tr(t, 'mediaViewer.lineage.viewInChat', '定位到对话');
  const detailsLabel = tr(t, 'mediaViewer.lineage.toggle', '素材详情');
  const openCanvasLabel = tr(t, 'mediaViewer.action.openCanvas', '在画布查看');

  return (
    <div className="omx-mv-gallery" data-omx-highlights-gallery="true">
      {filteredItems.length === 0 ? (
        <div className="omx-mv-gallery__empty">
          <EmptyState
            compact
            title={tr(t, 'mediaViewer.share.empty', '当前会话暂无可展示的媒体资产')}
          />
        </div>
      ) : (
        <div className="omx-mv-gallery__grid">
          {filteredItems.map((item) => {
            const lineage = lineageById?.[item.id] || {};
            const isSelected = item.id === activeId;
            const turn = lineage.turn ?? item.turn;
            const hasTurn = turn !== undefined && turn !== null && String(turn) !== '';
            const hasLocateTarget = hasTurn || Boolean(lineage.messageId) || lineage.source === 'chat';
            const cardTitle = item.title || lineage.prompt || (item.type === 'video' ? '视频产物' : '图像产物');
            const mediaKey = `${item.id}\0${item.url || ''}`;
            const isBroken = brokenItemKeys.has(mediaKey);
            const canQuickOpen = item.status !== 'generating' && item.status !== 'failed';

            return (
              <article
                key={item.id}
                className={`omx-mv-gallery-card ${isSelected ? 'is-selected' : ''}`}
                data-omx-gallery-card={item.id}
                tabIndex={0}
                aria-current={isSelected ? 'true' : undefined}
                onClick={() => (onSelectItem ? onSelectItem(item) : onSelectOpenCanvas?.(item))}
                onDoubleClick={() => onSelectOpenCanvas?.(item)}
                onKeyDown={(e) => {
                  if (e.target !== e.currentTarget) return;
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    onSelectOpenCanvas?.(item);
                  } else if (e.key === ' ') {
                    e.preventDefault();
                    onSelectItem?.(item);
                  }
                }}
              >
                <div className="omx-mv-gallery-card__stage">
                  {item.status === 'generating' ? (
                    <span className="omx-mv-gallery-card__status">
                      {tr(t, 'mediaViewer.history.generating', '生成中')}
                    </span>
                  ) : item.status === 'failed' ? (
                    <div className="omx-mv-gallery-card__failed" data-omx-gallery-failed="true">
                      <span className="omx-mv-gallery-card__status is-failed">
                        {tr(t, 'mediaViewer.history.failed', '生成失败')}
                      </span>
                      {item.failure?.reason ? (
                        <span className="omx-mv-gallery-card__error-reason" title={item.failure.reason}>
                          {item.failure.reason}
                        </span>
                      ) : null}
                      {canRetryGeneration(item) && typeof onRetryFailure === 'function' ? (
                        <Button
                          variant="secondary"
                          size="xs"
                          loading={Boolean(retryingIds?.has?.(item.id))}
                          disabled={Boolean(retryingIds?.has?.(item.id))}
                          data-omx-card-action="retry-generation"
                          onClick={(e) => {
                            e.stopPropagation();
                            onRetryFailure(item);
                          }}
                        >
                          {tr(t, 'mediaViewer.action.retry', '重试')}
                        </Button>
                      ) : null}
                    </div>
                  ) : isBroken || !item.url ? (
                    <CardBrokenPlaceholder label={previewUnavailableLabel} />
                  ) : item.type === 'video' ? (
                    <video
                      key={mediaKey}
                      src={`${item.url}#t=0.001`}
                      poster={item.thumbnail || item.poster || undefined}
                      muted
                      preload="metadata"
                      playsInline
                      onError={() => markBroken(mediaKey)}
                    />
                  ) : (
                    <img
                      key={mediaKey}
                      src={item.url}
                      alt={cardTitle}
                      loading="lazy"
                      onError={() => markBroken(mediaKey)}
                    />
                  )}

                  <div
                    className="omx-mv-gallery-card__overlay-actions"
                    onDoubleClick={(e) => e.stopPropagation()}
                  >
                    {hasLocateTarget ? (
                      <IconButton
                        variant="ghost"
                        size="xs"
                        staticScale
                        aria-label={locateLabel}
                        title={locateLabel}
                        data-omx-card-action="view-in-chat"
                        onClick={(e) => {
                          e.stopPropagation();
                          onLocateInChat?.(item, lineage);
                        }}
                      >
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                        </svg>
                      </IconButton>
                    ) : null}
                    <IconButton
                      variant="ghost"
                      size="xs"
                      staticScale
                      aria-label={detailsLabel}
                      title={detailsLabel}
                      data-omx-card-action="open-lineage"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenLineage?.(item);
                      }}
                    >
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <circle cx="12" cy="12" r="9" />
                        <line x1="12" y1="16" x2="12" y2="12" />
                        <line x1="12" y1="8" x2="12.01" y2="8" />
                      </svg>
                    </IconButton>
                    {canQuickOpen ? (
                      <IconButton
                        variant="ghost"
                        size="xs"
                        staticScale
                        aria-label={openCanvasLabel}
                        title={openCanvasLabel}
                        data-omx-card-action="open-canvas"
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectOpenCanvas?.(item);
                        }}
                      >
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <polyline points="15 3 21 3 21 9" />
                          <polyline points="9 21 3 21 3 15" />
                          <line x1="21" y1="3" x2="14" y2="10" />
                          <line x1="3" y1="21" x2="10" y2="14" />
                        </svg>
                      </IconButton>
                    ) : null}
                  </div>
                </div>

                <div className="omx-mv-gallery-card__meta">
                  <span className="omx-mv-gallery-card__title" title={cardTitle}>
                    {cardTitle}
                  </span>
                  {item.type === 'video' && item.status !== 'generating' && item.status !== 'failed' ? (
                    <span className="omx-mv-gallery-card__duration">
                      {item.duration || tr(t, 'mediaViewer.kind.video', '视频')}
                    </span>
                  ) : null}
                  {lineage.model ? (
                    <span className="omx-mv-gallery-card__model" title={lineage.model}>
                      {lineage.model}
                    </span>
                  ) : null}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
