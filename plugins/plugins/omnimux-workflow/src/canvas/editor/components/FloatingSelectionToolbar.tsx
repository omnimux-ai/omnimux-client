/**
 * FloatingSelectionToolbar:
 * Multi-selection floating capsule toolbar displayed when >= 2 nodes are selected.
 * Keeps frequent actions directly visible (Group, Add to Chat, Send to Clip, Layout)
 * and folds secondary / selection-conditional actions into the More menu.
 */

import React, { memo, useEffect, useRef, useState } from 'react';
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
  Ellipsis,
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

type OpenSelectionMenu = 'layout' | 'more' | null;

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
  const [openMenu, setOpenMenu] = useState<OpenSelectionMenu>(null);
  const layoutDropdownRef = useRef<HTMLDivElement | null>(null);
  const moreDropdownRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!visible || selectedCount < 2) {
      setOpenMenu(null);
    }
  }, [visible, selectedCount]);

  useCanvasDismissLayer({
    open: visible && selectedCount >= 2 && openMenu !== null,
    containsTarget: (target) => Boolean(
      layoutDropdownRef.current?.contains(target) || moreDropdownRef.current?.contains(target),
    ),
    onDismiss: () => setOpenMenu(null),
  });

  if (!visible || selectedCount < 2) return null;

  const hasMediaActions = Boolean(
    (showMergeVideos && onMergeVideos)
    || (showCompareVideos && onCompareVideos)
    || (showSlideshow && onSlideshow)
    || (showLipSync && onLipSync),
  );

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
          onClick={onGroup}
          title={t('group.float.groupTitle')}
        >
          <FolderPlus size={15} />
          <span>{t('group.float.group')}</span>
        </button>

        {(onAddToConversation || onSendToClip) && (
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

      <div className="wf-floating-selection-bar__dropdown" ref={layoutDropdownRef}>
        <button
          type="button"
          data-testid="wf-float-layout-btn"
          className={`wf-floating-selection-bar__btn${openMenu === 'layout' ? ' wf-floating-selection-bar__btn--open' : ''}`}
          aria-haspopup="menu"
          aria-expanded={openMenu === 'layout'}
          onClick={() => setOpenMenu((prev) => (prev === 'layout' ? null : 'layout'))}
          title={t('group.float.layoutTitle')}
        >
          <LayoutGrid size={15} />
          <span>{t('group.layout')}</span>
          <ChevronDown size={13} />
        </button>

        {openMenu === 'layout' && (
          <div className="wf-floating-selection-bar__menu" role="menu">
            <button
              type="button"
              role="menuitem"
              className="wf-floating-selection-bar__menu-item"
              onClick={() => {
                onLayout('horizontal');
                setOpenMenu(null);
              }}
            >
              <AlignHorizontalDistributeCenter size={14} />
              <span>{t('group.layoutHorizontal')}</span>
            </button>
            <button
              type="button"
              role="menuitem"
              className="wf-floating-selection-bar__menu-item"
              onClick={() => {
                onLayout('vertical');
                setOpenMenu(null);
              }}
            >
              <AlignVerticalDistributeCenter size={14} />
              <span>{t('group.layoutVertical')}</span>
            </button>
            <button
              type="button"
              role="menuitem"
              className="wf-floating-selection-bar__menu-item"
              onClick={() => {
                onLayout('grid');
                setOpenMenu(null);
              }}
            >
              <Grid size={14} />
              <span>{t('group.layoutGridCompact')}</span>
            </button>
          </div>
        )}
      </div>

      <div className="wf-floating-selection-bar__dropdown" ref={moreDropdownRef}>
        <button
          type="button"
          data-testid="wf-float-more-btn"
          className={`wf-floating-selection-bar__btn${openMenu === 'more' ? ' wf-floating-selection-bar__btn--open' : ''}`}
          aria-haspopup="menu"
          aria-expanded={openMenu === 'more'}
          onClick={() => setOpenMenu((prev) => (prev === 'more' ? null : 'more'))}
          title={t('group.float.moreTitle')}
        >
          <Ellipsis size={15} />
          <span>{t('group.float.more')}</span>
          <ChevronDown size={13} />
        </button>

        {openMenu === 'more' && (
          <div
            data-testid="wf-float-more-menu"
            className="wf-floating-selection-bar__menu wf-floating-selection-bar__menu--more"
            role="menu"
          >
            <button
              type="button"
              data-testid="wf-float-create-asset-btn"
              role="menuitem"
              className="wf-floating-selection-bar__menu-item"
              onClick={() => {
                onCreateAsset();
                setOpenMenu(null);
              }}
              title={t('group.float.createAssetTitle')}
            >
              <PackagePlus size={14} />
              <span>{t('group.float.createAsset')}</span>
            </button>

            {onDuplicate && (
              <button
                type="button"
                data-testid="wf-float-duplicate-btn"
                role="menuitem"
                className="wf-floating-selection-bar__menu-item"
                onClick={() => {
                  onDuplicate();
                  setOpenMenu(null);
                }}
                title={t('group.float.duplicateTitle')}
              >
                <Copy size={14} />
                <span>{t('group.float.duplicate')}</span>
              </button>
            )}

            {hasMediaActions && (
              <div className="wf-floating-selection-bar__menu-divider" role="separator" />
            )}

            {showMergeVideos && onMergeVideos && (
              <button
                type="button"
                data-testid="wf-float-merge-videos-btn"
                role="menuitem"
                className="wf-floating-selection-bar__menu-item"
                disabled={!canMergeVideos}
                onClick={() => {
                  if (!canMergeVideos) return;
                  onMergeVideos();
                  setOpenMenu(null);
                }}
                title={canMergeVideos ? t('group.float.mergeVideosTitle') : t('group.float.mergeVideosDisabledTitle')}
              >
                <Layers size={14} />
                <span>{t('group.float.mergeVideos')}</span>
              </button>
            )}

            {showCompareVideos && onCompareVideos && (
              <button
                type="button"
                data-testid="wf-float-compare-videos-btn"
                role="menuitem"
                className="wf-floating-selection-bar__menu-item"
                disabled={!canCompareVideos}
                onClick={() => {
                  if (!canCompareVideos) return;
                  onCompareVideos();
                  setOpenMenu(null);
                }}
                title={canCompareVideos ? t('group.float.compareVideosTitle') : t('group.float.compareVideosDisabledTitle')}
              >
                <ArrowLeftRight size={14} />
                <span>{t('group.float.compareVideos')}</span>
              </button>
            )}

            {showSlideshow && onSlideshow && (
              <button
                type="button"
                data-testid="wf-float-slideshow-btn"
                role="menuitem"
                className="wf-floating-selection-bar__menu-item"
                disabled={!canSlideshow}
                onClick={() => {
                  if (!canSlideshow) return;
                  onSlideshow();
                  setOpenMenu(null);
                }}
                title={canSlideshow ? t('group.float.slideshowTitle') : t('group.float.slideshowDisabledTitle')}
              >
                <Clapperboard size={14} />
                <span>{t('group.float.slideshow')}</span>
              </button>
            )}

            {showLipSync && onLipSync && (
              <button
                type="button"
                data-testid="wf-float-lip-sync-btn"
                role="menuitem"
                className="wf-floating-selection-bar__menu-item"
                disabled={!canLipSync}
                onClick={() => {
                  if (!canLipSync) return;
                  onLipSync();
                  setOpenMenu(null);
                }}
                title={canLipSync ? t('group.float.lipSyncTitle') : t('group.float.lipSyncDisabledTitle')}
              >
                <Mic size={14} />
                <span>{t('group.float.lipSync')}</span>
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
});

FloatingSelectionToolbar.displayName = 'FloatingSelectionToolbar';
