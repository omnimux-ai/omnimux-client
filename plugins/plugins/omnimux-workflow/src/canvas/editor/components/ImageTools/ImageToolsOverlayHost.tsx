import React from 'react';
import type { CropRect } from '../../../../shared/imageTools/cropMath.ts';
import type { ImageToolId, ImageToolMode } from '../../../../shared/imageTools/types.ts';
import { CustomizeToolbarModal } from './CustomizeToolbarModal';
import { ImageCropOverlay } from './ImageCropOverlay';
import { ImageLightboxModal } from './ImageLightboxModal';

export interface ImageToolsOverlayHostProps {
  mode: ImageToolMode;
  pinnedIds: readonly ImageToolId[];
  previewUrl?: string;
  label?: string;
  onSavePins: (nextIds: ImageToolId[]) => void;
  onApplyCrop?: (rect: CropRect) => void;
  onClose: () => void;
}

export const ImageToolsOverlayHost: React.FC<ImageToolsOverlayHostProps> = ({
  mode,
  pinnedIds,
  previewUrl,
  label,
  onSavePins,
  onApplyCrop,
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
  return null;
};
