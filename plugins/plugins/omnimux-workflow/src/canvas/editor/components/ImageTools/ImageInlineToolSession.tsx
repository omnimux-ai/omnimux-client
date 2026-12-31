/**
 * Active-only dispatcher for migrated inline image node tools.
 * Mounted strictly when `isMigratedInlineImageToolMode(mode)` is true so idle
 * image cards allocate zero inline tool hooks or DOM nodes.
 */

import React from 'react';
import { ElementEditOverlay } from './ElementEditOverlay';
import { EmotionAdjustOverlay } from './EmotionAdjustOverlay';
import { ImageAnnotateOverlay } from './ImageAnnotateOverlay';
import { ImageCropOverlay } from './ImageCropOverlay';
import { ImageGridSplitOverlay } from './ImageGridSplitOverlay';
import { ImageLayerSeparationOverlay } from './ImageLayerSeparationOverlay';
import { ImageMaskEditorOverlay } from './ImageMaskEditorOverlay';
import { ImageWatermarkRemoveOverlay } from './ImageWatermarkRemoveOverlay';
import { MultiAnglePanel } from './MultiAnglePanel';
import { OutpaintOverlay } from './OutpaintOverlay';
import { RelightPanel } from './RelightPanel';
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
    onSubmitMultiAngle,
    onSubmitRelight,
    onSubmitEmotion,
    onSubmitMask,
    onMaskError,
    onSubmitElementEdit,
    onElementEditError,
    onSubmitOutpaint,
    onOutpaintError,
    onSubmitRemoveWatermark,
    onSubmitLayerSeparation,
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
  if ((mode === 'erase' || mode === 'inpaint') && onSubmitMask && onMaskError) {
    return (
      <ImageMaskEditorOverlay
        open
        variant={mode}
        imageUrl={previewUrl}
        initialSize={initialSize}
        onSubmit={onSubmitMask}
        onError={onMaskError}
        onClose={onClose}
      />
    );
  }
  if (mode === 'element_edit' && onSubmitElementEdit && onElementEditError) {
    return (
      <ElementEditOverlay
        open
        imageUrl={previewUrl}
        onSubmit={onSubmitElementEdit}
        onError={onElementEditError}
        onClose={onClose}
      />
    );
  }
  if (mode === 'remove_watermark' && onSubmitRemoveWatermark) {
    return (
      <ImageWatermarkRemoveOverlay
        open
        label={label}
        imageUrl={previewUrl}
        onConfirm={onSubmitRemoveWatermark}
        onClose={onClose}
      />
    );
  }
  if (mode === 'outpaint' && onSubmitOutpaint && onOutpaintError) {
    return (
      <OutpaintOverlay
        open
        imageUrl={previewUrl}
        initialSize={initialSize}
        onSubmit={onSubmitOutpaint}
        onError={onOutpaintError}
        onClose={onClose}
      />
    );
  }
  if (mode === 'multi_angle' && onSubmitMultiAngle) {
    return (
      <MultiAnglePanel
        open
        imageUrl={previewUrl}
        onSubmit={onSubmitMultiAngle}
        onClose={onClose}
      />
    );
  }
  if (mode === 'relight' && onSubmitRelight) {
    return (
      <RelightPanel
        open
        imageUrl={previewUrl}
        onSubmit={onSubmitRelight}
        onClose={onClose}
      />
    );
  }
  if (mode === 'emotion' && onSubmitEmotion) {
    return (
      <EmotionAdjustOverlay
        open
        imageUrl={previewUrl}
        onSubmit={onSubmitEmotion}
        onClose={onClose}
      />
    );
  }
  if (mode === 'layer_separation' && onSubmitLayerSeparation) {
    return (
      <ImageLayerSeparationOverlay
        open
        onSubmit={onSubmitLayerSeparation}
        onClose={onClose}
      />
    );
  }
  return null;
};
