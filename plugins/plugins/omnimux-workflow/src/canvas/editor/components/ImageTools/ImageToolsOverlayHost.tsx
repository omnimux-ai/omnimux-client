import React, { useMemo } from 'react';
import type { CropRect } from '../../../../shared/imageTools/cropMath.ts';
import type { AnnotationItem } from '../../../../shared/imageTools/annotateModel.ts';
import type { ImageToolId, ImageToolMode, ResolvedImageEditModel } from '../../../../shared/imageTools/types.ts';
import { CustomizeToolbarModal } from './CustomizeToolbarModal';
import { ImageAnnotateOverlay } from './ImageAnnotateOverlay';
import { ImageCropOverlay } from './ImageCropOverlay';
import { ImageLightboxModal } from './ImageLightboxModal';
import { MultiAnglePanel } from './MultiAnglePanel';
import { RelightPanel } from './RelightPanel';
import { EmotionAdjustOverlay } from './EmotionAdjustOverlay';
import { ImageMaskEditorOverlay, type MaskEditorSubmitPayload } from './ImageMaskEditorOverlay';
import { ElementEditOverlay, type ElementEditSubmitPayload } from './ElementEditOverlay';
import { OutpaintOverlay, type OutpaintSubmitPayload } from './OutpaintOverlay';
import { ImageUpscaleModal, type ImageUpscaleSubmitPayload } from './ImageUpscaleModal';
import { ImageCutoutModal, type ImageCutoutSubmitPayload } from './ImageCutoutModal';
import { ImageWatermarkRemoveOverlay, type ImageWatermarkSubmitPayload } from './ImageWatermarkRemoveOverlay';
import { VideoLipSyncModal, type VideoLipSyncSubmitPayload } from '../VideoTools/VideoLipSyncModal';
import { listCanvasLipSyncCandidates, type LipSyncCanvasCandidate } from '../../../../shared/videoTools/lipSyncContract.ts';
import { useCanvasStore } from '../../../store/canvasStore';

export interface ImageToolsOverlayHostProps {
  mode: ImageToolMode;
  pinnedIds: readonly ImageToolId[];
  workspaceId?: string | null;
  lockedImage?: LipSyncCanvasCandidate | null;
  previewUrl?: string;
  label?: string;
  onSavePins: (nextIds: ImageToolId[]) => void;
  onApplyCrop?: (rect: CropRect) => void;
  onSaveAnnotate?: (items: AnnotationItem[]) => void;
  onSubmitMultiAngle?: (payload: { prompt: string; model: ResolvedImageEditModel }) => void;
  onSubmitRelight?: (payload: { prompt: string; model: ResolvedImageEditModel }) => void;
  onSubmitEmotion?: (payload: { prompt: string; model: ResolvedImageEditModel }) => void;
  onSubmitMask?: (payload: MaskEditorSubmitPayload) => void;
  onMaskError?: (message: string) => void;
  onSubmitElementEdit?: (payload: ElementEditSubmitPayload) => void;
  onElementEditError?: (message: string) => void;
  onSubmitOutpaint?: (payload: OutpaintSubmitPayload) => void;
  onOutpaintError?: (message: string) => void;
  onSubmitHdUpscale?: (payload: ImageUpscaleSubmitPayload) => void;
  onSubmitRemoveBackground?: (payload: ImageCutoutSubmitPayload) => void;
  onSubmitRemoveWatermark?: (payload: ImageWatermarkSubmitPayload) => void;
  onSubmitLipSync?: (payload: VideoLipSyncSubmitPayload) => void;
  onClose: () => void;
}

export const ImageToolsOverlayHost: React.FC<ImageToolsOverlayHostProps> = ({
  mode,
  pinnedIds,
  workspaceId = null,
  lockedImage = null,
  previewUrl,
  label,
  onSavePins,
  onApplyCrop,
  onSaveAnnotate,
  onSubmitMultiAngle,
  onSubmitRelight,
  onSubmitEmotion,
  onSubmitMask,
  onMaskError,
  onSubmitElementEdit,
  onElementEditError,
  onSubmitOutpaint,
  onOutpaintError,
  onSubmitHdUpscale,
  onSubmitRemoveBackground,
  onSubmitRemoveWatermark,
  onSubmitLipSync,
  onClose,
}) => {
  const nodesForLipSync = useCanvasStore((s) => (mode === 'lip_sync' ? s.nodes : null));
  const audioCandidates = useMemo(
    () => (nodesForLipSync ? listCanvasLipSyncCandidates(nodesForLipSync as never[], 'audio') : []),
    [nodesForLipSync],
  );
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
  if ((mode === 'erase' || mode === 'inpaint') && onSubmitMask && onMaskError) {
    return (
      <ImageMaskEditorOverlay
        open
        variant={mode}
        imageUrl={previewUrl}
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
  if (mode === 'outpaint' && onSubmitOutpaint && onOutpaintError) {
    return (
      <OutpaintOverlay
        open
        imageUrl={previewUrl}
        onSubmit={onSubmitOutpaint}
        onError={onOutpaintError}
        onClose={onClose}
      />
    );
  }
  if (mode === 'hd_upscale' && onSubmitHdUpscale) {
    return (
      <ImageUpscaleModal
        open
        label={label}
        imageUrl={previewUrl}
        onSubmit={onSubmitHdUpscale}
        onClose={onClose}
      />
    );
  }
  if (mode === 'remove_background' && onSubmitRemoveBackground) {
    return (
      <ImageCutoutModal
        open
        label={label}
        imageUrl={previewUrl}
        onSubmit={onSubmitRemoveBackground}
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
  if (mode === 'lip_sync' && onSubmitLipSync) {
    return (
      <VideoLipSyncModal
        open
        workspaceId={workspaceId}
        lockedImage={lockedImage}
        audioCandidates={audioCandidates}
        onSubmit={onSubmitLipSync}
        onClose={onClose}
      />
    );
  }
  return null;
};
