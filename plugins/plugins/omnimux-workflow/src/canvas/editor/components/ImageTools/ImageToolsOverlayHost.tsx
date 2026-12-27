import React from 'react';
import type { CropRect } from '../../../../shared/imageTools/cropMath.ts';
import type { AnnotationItem } from '../../../../shared/imageTools/annotateModel.ts';
import type { ImageToolId, ImageToolMode } from '../../../../shared/imageTools/types.ts';
import { CustomizeToolbarModal } from './CustomizeToolbarModal';
import { ImageAnnotateOverlay } from './ImageAnnotateOverlay';
import { ImageCropOverlay } from './ImageCropOverlay';
import { ImageLightboxModal } from './ImageLightboxModal';

export interface ImageToolsOverlayHostProps {
  mode: ImageToolMode;
  pinnedIds: readonly ImageToolId[];
  previewUrl?: string;
  label?: string;
  onSavePins: (nextIds: ImageToolId[]) => void;
  onApplyCrop?: (rect: CropRect) => void;
  onSaveAnnotate?: (items: AnnotationItem[]) => void;
  onClose: () => void;
}

export const ImageToolsOverlayHost: React.FC<ImageToolsOverlayHostProps> = ({
  mode,
  pinnedIds,
  previewUrl,
  label,
  onSavePins,
  onApplyCrop,
  onSaveAnnotate,
  onClose,
}) => {
  if (mode === 'customize') {
    return (
      <CustomizeToolbarModal
        open
        pinnedIds={pinnedIds}
        onSave={onSavePins}
        onClose={onClose}
      />
    );
  }
  if (mode === 'lightbox') {
    return (
      <ImageLightboxModal
        open
        imageUrl={previewUrl}
        label={label}
        onClose={onClose}
      />
    );
  }
  if (mode === 'crop' && onApplyCrop) {
    return (
      <ImageCropOverlay
        open
        imageUrl={previewUrl}
        label={label}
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
        onSave={onSaveAnnotate}
        onClose={onClose}
      />
    );
  }
  return null;
};
