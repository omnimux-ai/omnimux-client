import React, { useEffect, useState } from 'react';
import { Button, IconButton, IconCloseOutline16 } from 'dsh-ui-kit';

function tr(t, key, fallback) {
  const val = typeof t === 'function' ? t(key) : '';
  return val && val !== key ? val : fallback;
}

export function MediaLineageDrawer({
  open = false,
  item = null,
  lineage = null,
  onClose,
  onReusePrompt,
  onLocateInChat,
  t,
}) {
  const [copiedId, setCopiedId] = useState(null);
  const [brokenRefKeys, setBrokenRefKeys] = useState(() => new Set());

  useEffect(() => {
    setCopiedId(null);
    setBrokenRefKeys(new Set());
  }, [item?.id]);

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

  const paramChips = [
    info.model,
    info.operation,
    info.aspectRatio,
    info.resolution,
    info.duration !== undefined && info.duration !== null && info.duration !== '' ? `${info.duration}` : '',
    typeof info.sound === 'boolean' ? (info.sound ? '有声' : '无声') : '',
    hasTurn ? `轮次 ${info.turn}` : '',
  ].filter(Boolean);

  const handleCopyPrompt = async () => {
    if (!promptText) return;
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(promptText);
      }
      setCopiedId(item.id);
      setTimeout(() => {
        setCopiedId((cur) => (cur === item.id ? null : cur));
      }, 1800);
    } catch {
      // ignore clipboard denial in non-HTTPS test runners
    }
  };

  const titleText = tr(t, 'mediaViewer.lineage.title', '生成详情');
  const closeText = tr(t, 'action.close', '关闭');

  return (
    <aside
      className="omx-mv-lineage-drawer"
      role="complementary"
      aria-label={titleText}
      data-omx-lineage-drawer="true"
    >
      <div className="omx-mv-lineage-drawer__header">
        <span>{titleText}</span>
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

      <div className="omx-mv-lineage-drawer__body">
        <div className="omx-mv-lineage-preview">
          {item.url ? (
            item.type === 'video' ? (
              <video src={`${item.url}#t=0.001`} poster={item.thumbnail || item.poster || undefined} muted preload="metadata" playsInline />
            ) : (
              <img src={item.url} alt={item.title || '预览'} />
            )
          ) : (
            <span className="omx-mv-gallery-card__status">
              {item.status === 'failed'
                ? tr(t, 'mediaViewer.history.failed', '生成失败')
                : tr(t, 'mediaViewer.history.generating', '生成中')}
            </span>
          )}
        </div>

        <div className="omx-mv-lineage-actions">
          <Button
            variant="primary"
            size="sm"
            disabled={!promptText}
            onClick={() => onReusePrompt?.({ prompt: promptText, kind: item.type === 'video' ? 'video' : 'image' })}
            data-omx-action="reuse-prompt"
          >
            {tr(t, 'mediaViewer.lineage.reusePrompt', '复用提示词')}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            disabled={!promptText}
            onClick={handleCopyPrompt}
            data-omx-action="copy-prompt"
          >
            {copiedId === item.id
              ? tr(t, 'mediaViewer.lineage.copied', '已复制')
              : tr(t, 'mediaViewer.lineage.copyPrompt', '复制提示词')}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            disabled={!hasLocateTarget}
            onClick={() => onLocateInChat?.(item, info)}
            data-omx-action="view-in-chat"
          >
            {hasLocateTarget
              ? tr(t, 'mediaViewer.lineage.viewInChat', '定位到对话')
              : tr(t, 'mediaViewer.lineage.viewInChatUnavailable', '无关联对话轮次')}
          </Button>
        </div>

        <div>
          <div className="omx-mv-lineage-section__title">{tr(t, 'mediaViewer.lineage.params', '生成参数')}</div>
          {paramChips.length > 0 ? (
            <div className="omx-mv-param-chips">
              {paramChips.map((chip, idx) => (
                <span key={`${chip}-${idx}`} className="omx-mv-chip">{chip}</span>
              ))}
            </div>
          ) : (
            <div className="omx-mv-lineage-prompt is-empty">未记录模型参数</div>
          )}
        </div>

        <div>
          <div className="omx-mv-lineage-section__title">{tr(t, 'mediaViewer.lineage.prompt', '提示词')}</div>
          <div className={`omx-mv-lineage-prompt ${promptText ? '' : 'is-empty'}`} data-omx-lineage-prompt="true">
            {promptText || tr(t, 'mediaViewer.lineage.noPrompt', '未记录生成提示词')}
          </div>
        </div>

        <div>
          <div className="omx-mv-lineage-section__title">{tr(t, 'mediaViewer.lineage.references', '输入参考')}</div>
          {refs.length > 0 ? (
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
                          {ref.type === 'audio' ? '音频参考' : (isBroken ? '参考预览不可用' : '本地引用')}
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
          ) : (
            <div className="omx-mv-lineage-prompt is-empty" data-omx-lineage-refs-empty="true">
              {tr(t, 'mediaViewer.lineage.noReferences', '无输入参考')}
            </div>
          )}
        </div>
      </div>
    </aside>
  );
}
