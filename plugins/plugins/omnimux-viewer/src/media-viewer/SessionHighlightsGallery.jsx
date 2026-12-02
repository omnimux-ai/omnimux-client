import React, { useMemo, useState } from 'react';
import { Button, EmptyState, Tabs } from 'dsh-ui-kit';

function tr(t, key, fallback) {
  const val = typeof t === 'function' ? t(key) : '';
  return val && val !== key ? val : fallback;
}

export function SessionHighlightsGallery({
  items = [],
  activeId = null,
  lineageById = {},
  onSelectOpenCanvas,
  onOpenLineage,
  onLocateInChat,
  onExportShare,
  t,
}) {
  const [filter, setFilter] = useState('all');

  const completedCount = useMemo(
    () => items.filter((item) => item && item.status !== 'generating' && item.status !== 'failed' && Boolean(item.url)).length,
    [items],
  );

  const filteredItems = useMemo(() => {
    const valid = items.filter((item) => item && (item.url || item.status === 'generating' || item.status === 'failed'));
    if (filter === 'all') return valid;
    return valid.filter((item) => (filter === 'video' ? item.type === 'video' : item.type !== 'video'));
  }, [items, filter]);

  const filterTabItems = useMemo(() => ([
    { id: 'all', label: tr(t, 'mediaViewer.filter.all', '全部') },
    { id: 'image', label: tr(t, 'mediaViewer.filter.image', '图片') },
    { id: 'video', label: tr(t, 'mediaViewer.filter.video', '视频') },
  ]), [t]);

  return (
    <div className="omx-mv-gallery" data-omx-highlights-gallery="true">
      <div className="omx-mv-gallery__header">
        <Tabs
          items={filterTabItems}
          activeId={filter}
          onChange={setFilter}
          variant="pill"
          size="sm"
          aria-label="媒体类型筛选"
        />
        <Button
          variant="secondary"
          size="sm"
          disabled={completedCount === 0}
          onClick={() => onExportShare?.()}
          data-omx-export-share="true"
        >
          {tr(t, 'mediaViewer.share.export', '导出分享页')}
        </Button>
      </div>

      {filteredItems.length === 0 ? (
        <EmptyState
          compact
          title={tr(t, 'mediaViewer.share.empty', '当前会话暂无可展示的媒体资产')}
        />
      ) : (
        <div className="omx-mv-gallery__grid">
          {filteredItems.map((item) => {
            const lineage = lineageById?.[item.id] || {};
            const isSelected = item.id === activeId;
            const turn = lineage.turn ?? item.turn;
            const hasTurn = turn !== undefined && turn !== null && String(turn) !== '';
            const hasLocateTarget = hasTurn || Boolean(lineage.messageId) || lineage.source === 'chat';
            const cardTitle = item.title || lineage.prompt || (item.type === 'video' ? '视频产物' : '图像产物');
            const badgeText = item.type === 'video'
              ? (item.duration || tr(t, 'mediaViewer.kind.video', '视频'))
              : tr(t, 'mediaViewer.kind.image', '图片');

            return (
              <article
                key={item.id}
                className={`omx-mv-gallery-card ${isSelected ? 'is-selected' : ''}`}
                data-omx-gallery-card={item.id}
                onClick={() => onSelectOpenCanvas?.(item)}
              >
                <div className="omx-mv-gallery-card__stage">
                  {item.status === 'generating' ? (
                    <span className="omx-mv-gallery-card__status">
                      {tr(t, 'mediaViewer.history.generating', '生成中')}
                    </span>
                  ) : item.status === 'failed' ? (
                    <span className="omx-mv-gallery-card__status">
                      {tr(t, 'mediaViewer.history.failed', '生成失败')}
                    </span>
                  ) : item.type === 'video' ? (
                    <video
                      src={item.url ? `${item.url}#t=0.001` : ''}
                      poster={item.thumbnail || item.poster || undefined}
                      muted
                      preload="metadata"
                      playsInline
                    />
                  ) : (
                    <img
                      src={item.url}
                      alt={cardTitle}
                      loading="lazy"
                    />
                  )}
                  <span className="omx-mv-gallery-card__badge">{badgeText}</span>
                </div>

                <div className="omx-mv-gallery-card__title" title={cardTitle}>
                  {cardTitle}
                </div>
                <div className="omx-mv-gallery-card__model" title={lineage.model || ''}>
                  {lineage.model || (item.source === 'chat' ? '对话产物' : '本地素材')}
                </div>
                <div className="omx-mv-gallery-card__actions">
                  <button
                    type="button"
                    className="omx-mv-mini-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenLineage?.(item);
                    }}
                  >
                    {tr(t, 'mediaViewer.lineage.toggle', '生成详情')}
                  </button>
                  {hasLocateTarget ? (
                    <button
                      type="button"
                      className="omx-mv-mini-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        onLocateInChat?.(item, lineage);
                      }}
                    >
                      {tr(t, 'mediaViewer.lineage.viewInChat', '定位到对话')}
                    </button>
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
