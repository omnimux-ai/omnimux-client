/**
 * Active-only dispatcher for migrated inline image node tools.
 * Mounted strictly when `isMigratedInlineImageToolMode(mode)` is true so idle
 * image cards allocate zero inline tool hooks or DOM nodes.
 */

import React from 'react';
import { ImageAnnotateOverlay } from './ImageAnnotateOverlay';
import { ImageCropOverlay } from './ImageCropOverlay';
import { ImageGridSplitOverlay } from './ImageGridSplitOverlay';
import type { ImageToolsOverlayHostProps } from './ImageToolsOverlayHost';

export interface ImageInlineToolSessionProps {
  overlayProps: ImageToolsOverlayHostProps;
  sourceWidth?: number;
  sourceHeight?: number;
}

export const ImageInlineToolSession: React.FC<ImageInlineToolSessionProps> = ({
  overlayProps,
  sourceWidth,
  sourceHeight,
}) => {
  const {
    mode,
    previewUrl,
    label,
    gridSplitSpec,
    onApplyCrop,
    onSaveAnnotate,
    onConfirmGridSplit,
    onClose,
  } = overlayProps;
  const initialSize =
    typeof sourceWidth === 'number' && Number.isFinite(sourceWidth) && sourceWidth > 0
    && typeof sourceHeight === 'number' && Number.isFinite(sourceHeight) && sourceHeight > 0
      ? { width: sourceWidth, height: sourceHeight }
      : undefined;

  if (mode === 'crop' && onApplyCrop) {
    return (
      <ImageCropOverlay
        open
        imageUrl={previewUrl}
        label={label}
        initialSize={initialSize}
        onConfirm={onApplyCrop}
        onClose={onClose}
      />
    );
  }
  if (mode === 'annotate' && onSaveAnnotate) {
    return (
      <ImageAnnotateOverlay
        open
        imageUrl={previewUrl}
        label={label}
        initialSize={initialSize}
        onSave={onSaveAnnotate}
        onClose={onClose}
      />
    );
  }
  if (mode === 'grid_split' && gridSplitSpec && onConfirmGridSplit) {
    return (
      <ImageGridSplitOverlay
        open
        rows={gridSplitSpec.rows}
        cols={gridSplitSpec.cols}
        onConfirm={onConfirmGridSplit}
        onClose={onClose}
      />
    );
  }
  return null;
};
