import React from 'react';
import type { CropRect } from '../../../../shared/imageTools/cropMath.ts';
import type { AnnotationItem } from '../../../../shared/imageTools/annotateModel.ts';
import type { ImageToolId, ImageToolMode, ResolvedImageEditModel } from '../../../../shared/imageTools/types.ts';
import type { GridSplitConfirmPayload } from './ImageGridSplitOverlay';
import { CustomizeToolbarModal } from './CustomizeToolbarModal';
import { ImageLightboxModal } from './ImageLightboxModal';
import type { MaskEditorSubmitPayload } from './ImageMaskEditorOverlay';
import type { ElementEditSubmitPayload } from './ElementEditOverlay';
import type { OutpaintSubmitPayload } from './OutpaintOverlay';
import type { ImageWatermarkSubmitPayload } from './ImageWatermarkRemoveOverlay';
import type { LayerSeparationSubmitPayload } from './ImageLayerSeparationOverlay';

export interface ImageToolsOverlayHostProps {
  mode: ImageToolMode;
  pinnedIds: readonly ImageToolId[];
  previewUrl?: string;
  label?: string;
  onSavePins: (nextIds: ImageToolId[]) => void;
  onApplyCrop?: (rect: CropRect) => void;
  onSaveAnnotate?: (items: AnnotationItem[]) => void;
  gridSplitSpec?: { rows: number; cols: number } | null;
  onConfirmGridSplit?: (payload: GridSplitConfirmPayload) => void;
  onSubmitMultiAngle?: (payload: { prompt: string; model: ResolvedImageEditModel }) => void;
  onSubmitRelight?: (payload: { prompt: string; model: ResolvedImageEditModel }) => void;
  onSubmitEmotion?: (payload: { prompt: string; model: ResolvedImageEditModel }) => void;
  onSubmitMask?: (payload: MaskEditorSubmitPayload) => void;
  onMaskError?: (message: string) => void;
  onSubmitElementEdit?: (payload: ElementEditSubmitPayload) => void;
  onElementEditError?: (message: string) => void;
  onSubmitOutpaint?: (payload: OutpaintSubmitPayload) => void;
  onOutpaintError?: (message: string) => void;
  onSubmitRemoveWatermark?: (payload: ImageWatermarkSubmitPayload) => void;
  onSubmitLayerSeparation?: (payload: LayerSeparationSubmitPayload) => void;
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
