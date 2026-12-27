import React from 'react';
import type { ImageToolId, ImageToolMode } from '../../../../shared/imageTools/types.ts';
import { CustomizeToolbarModal } from './CustomizeToolbarModal';
import { ImageLightboxModal } from './ImageLightboxModal';

export interface ImageToolsOverlayHostProps {
  mode: ImageToolMode;
  pinnedIds: readonly ImageToolId[];
  previewUrl?: string;
  label?: string;
  onSavePins: (nextIds: ImageToolId[]) => void;
  onClose: () => void;
}

export const ImageToolsOverlayHost: React.FC<ImageToolsOverlayHostProps> = ({
  mode,
  pinnedIds,
  previewUrl,
  label,
  onSavePins,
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
  return null;
};
