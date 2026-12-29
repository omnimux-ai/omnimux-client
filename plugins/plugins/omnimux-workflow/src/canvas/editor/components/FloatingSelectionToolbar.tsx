/**
 * FloatingSelectionToolbar:
 * Multi-selection floating capsule toolbar displayed when >= 2 nodes are selected.
 */

import React, { memo, useState, useRef } from 'react';
import {
  FolderPlus,
  PackagePlus,
  LayoutGrid,
  ChevronDown,
  AlignHorizontalDistributeCenter,
  AlignVerticalDistributeCenter,
  Grid,
  Copy,
  MessageSquarePlus,
  Film,
  Layers,
  Mic,
  ArrowLeftRight,
  Clapperboard,
} from 'lucide-react';
import { useT } from '../../i18n';
import { useCanvasDismissLayer } from '../utils/canvasDismissLayer.ts';
import { stopToolbarNativeEvent } from './toolbarPointerGuard';

export interface FloatingSelectionToolbarProps {
  visible: boolean;
  selectedCount: number;
  position: { x: number; y: number };
  onGroup: () => void;
  onCreateAsset: () => void;
  onLayout: (type: 'horizontal' | 'vertical' | 'grid') => void;
  onDuplicate?: () => void;
  onAddToConversation?: () => void;
  canAddToConversation?: boolean;
  onSendToClip?: () => void;
  canSendToClip?: boolean;
  showMergeVideos?: boolean;
  canMergeVideos?: boolean;
  onMergeVideos?: () => void;
  showCompareVideos?: boolean;
  canCompareVideos?: boolean;
  onCompareVideos?: () => void;
  showSlideshow?: boolean;
  canSlideshow?: boolean;
  onSlideshow?: () => void;
  showLipSync?: boolean;
  canLipSync?: boolean;
  onLipSync?: () => void;
}

export const FloatingSelectionToolbar: React.FC<FloatingSelectionToolbarProps> = memo(({
  visible,
  selectedCount,
  position,
  onGroup,
  onCreateAsset,
  onLayout,
  onDuplicate,
  onAddToConversation,
  canAddToConversation = false,
  onSendToClip,
  canSendToClip = false,
  showMergeVideos = false,
  canMergeVideos = false,
  onMergeVideos,
  showCompareVideos = false,
  canCompareVideos = false,
  onCompareVideos,
  showSlideshow = false,
  canSlideshow = false,
  onSlideshow,
  showLipSync = false,
  canLipSync = false,
  onLipSync,
}) => {
  const t = useT();
  const [isLayoutMenuOpen, setIsLayoutMenuOpen] = useState(false);
  const layoutDropdownRef = useRef<HTMLDivElement | null>(null);

  useCanvasDismissLayer({
    open: visible && selectedCount >= 2 && isLayoutMenuOpen,
    containsTarget: (target) => Boolean(layoutDropdownRef.current?.contains(target)),
    onDismiss: () => setIsLayoutMenuOpen(false),
  });

  if (!visible || selectedCount < 2) return null;

  return (
    <div
      className="wf-floating-selection-bar nodrag nopan"
      onPointerDown={stopToolbarNativeEvent}
      onMouseDown={stopToolbarNativeEvent}
      style={{ left: `${position.x}px`, top: `${position.y}px` }}
    >
      <div className="wf-floating-selection-bar__items">
        <button
          type="button"
          className="wf-floating-selection-bar__btn"
          onClick={onCreateAsset}
          title={t('group.float.createAssetTitle')}
        >
          <PackagePlus size={15} />
          <span>{t('group.float.createAsset')}</span>
        </button>

        <button
          type="button"
          className="wf-floating-selection-bar__btn"
          onClick={onGroup}
          title={t('group.float.groupTitle')}
        >
          <FolderPlus size={15} />
          <span>{t('group.float.group')}</span>
        </button>

        {onDuplicate && (
          <button
            type="button"
            data-testid="wf-float-duplicate-btn"
            className="wf-floating-selection-bar__btn"
            onClick={onDuplicate}
            title={t('group.float.duplicateTitle')}
          >
            <Copy size={15} />
            <span>{t('group.float.duplicate')}</span>
          </button>
        )}

        {(onAddToConversation || onSendToClip || (showMergeVideos && onMergeVideos) || (showCompareVideos && onCompareVideos) || (showSlideshow && onSlideshow) || (showLipSync && onLipSync)) && (
          <span className="wf-floating-selection-bar__divider" aria-hidden="true" />
        )}

        {onAddToConversation && (
          <button
            type="button"
            data-testid="wf-float-add-chat-btn"
            className="wf-floating-selection-bar__btn"
            onClick={onAddToConversation}
            disabled={!canAddToConversation}
            title={t('group.float.addToConversationTitle')}
          >
            <MessageSquarePlus size={15} />
            <span>{t('group.float.addToConversation')}</span>
          </button>
        )}

        {showMergeVideos && onMergeVideos && (
          <button
            type="button"
            data-testid="wf-float-merge-videos-btn"
            className="wf-floating-selection-bar__btn"
            onClick={onMergeVideos}
            disabled={!canMergeVideos}
            title={canMergeVideos ? t('group.float.mergeVideosTitle') : t('group.float.mergeVideosDisabledTitle')}
          >
            <Layers size={15} />
            <span>{t('group.float.mergeVideos')}</span>
          </button>
        )}

        {showCompareVideos && onCompareVideos && (
          <button
            type="button"
            data-testid="wf-float-compare-videos-btn"
            className="wf-floating-selection-bar__btn"
            onClick={onCompareVideos}
            disabled={!canCompareVideos}
            title={canCompareVideos ? t('group.float.compareVideosTitle') : t('group.float.compareVideosDisabledTitle')}
          >
            <ArrowLeftRight size={15} />
            <span>{t('group.float.compareVideos')}</span>
          </button>
        )}

        {showSlideshow && onSlideshow && (
          <button
            type="button"
            data-testid="wf-float-slideshow-btn"
            className="wf-floating-selection-bar__btn"
            onClick={onSlideshow}
            disabled={!canSlideshow}
            title={canSlideshow ? t('group.float.slideshowTitle') : t('group.float.slideshowDisabledTitle')}
          >
            <Clapperboard size={15} />
            <span>{t('group.float.slideshow')}</span>
          </button>
        )}

        {showLipSync && onLipSync && (
          <button
            type="button"
            data-testid="wf-float-lip-sync-btn"
            className="wf-floating-selection-bar__btn"
            onClick={onLipSync}
            disabled={!canLipSync}
            title={canLipSync ? t('group.float.lipSyncTitle') : t('group.float.lipSyncDisabledTitle')}
          >
            <Mic size={15} />
            <span>{t('group.float.lipSync')}</span>
          </button>
        )}

        {onSendToClip && (
          <button
            type="button"
            data-testid="wf-float-send-clip-btn"
            className={`wf-floating-selection-bar__btn${canSendToClip ? ' wf-floating-selection-bar__btn--cta' : ''}`}
            onClick={onSendToClip}
            disabled={!canSendToClip}
            title={t('group.float.sendToClipTitle')}
          >
            <Film size={15} />
            <span>{t('group.float.sendToClip')}</span>
          </button>
        )}
      </div>

      <span className="wf-floating-selection-bar__divider" aria-hidden="true" />

      <div style={{ position: 'relative' }} ref={layoutDropdownRef}>
        <button
          type="button"
          className="wf-floating-selection-bar__btn"
          onClick={() => setIsLayoutMenuOpen((prev) => !prev)}
          title={t('group.float.layoutTitle')}
        >
          <LayoutGrid size={15} />
          <span>{t('group.layout')}</span>
          <ChevronDown size={13} />
        </button>

        {isLayoutMenuOpen && (
          <div className="wf-floating-selection-bar__menu">
            <button
              type="button"
              className="wf-floating-selection-bar__menu-item"
              onClick={() => {
                onLayout('horizontal');
                setIsLayoutMenuOpen(false);
              }}
            >
              <AlignHorizontalDistributeCenter size={14} />
              <span>{t('group.layoutHorizontal')}</span>
            </button>
            <button
              type="button"
              className="wf-floating-selection-bar__menu-item"
              onClick={() => {
                onLayout('vertical');
                setIsLayoutMenuOpen(false);
              }}
            >
              <AlignVerticalDistributeCenter size={14} />
              <span>{t('group.layoutVertical')}</span>
            </button>
            <button
              type="button"
              className="wf-floating-selection-bar__menu-item"
              onClick={() => {
                onLayout('grid');
                setIsLayoutMenuOpen(false);
              }}
            >
              <Grid size={14} />
              <span>{t('group.layoutGridCompact')}</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
});

FloatingSelectionToolbar.displayName = 'FloatingSelectionToolbar';
