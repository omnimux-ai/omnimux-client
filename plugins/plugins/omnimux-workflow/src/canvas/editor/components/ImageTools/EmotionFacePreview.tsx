import React, { useEffect, useRef, useState } from 'react';
import { UserRound } from 'lucide-react';
import type { EmotionCell, NormalizedFaceBox } from '../../../../shared/imageTools/emotionMatrix.ts';

export interface EmotionFacePreviewProps {
  cell: EmotionCell;
  label: string;
  imageUrl?: string;
  faceBox?: NormalizedFaceBox | null;
  axisSummary?: string;
}

const PREVIEW_SIZE = 132;

function isValidFaceBox(faceBox: NormalizedFaceBox | null | undefined): faceBox is NormalizedFaceBox {
  return Boolean(faceBox && faceBox.w > 0 && faceBox.h > 0);
}

/**
 * Compute exact unclipped image placement inside a square viewport so
 * normalized [0..1] faceBox coordinates never get sliced by object-fit: cover
 * on portrait (9:16) or landscape (16:9) images.
 */
function buildFaceCropStyle(
  faceBox: NormalizedFaceBox | null | undefined,
  naturalSize: { w: number; h: number } | null,
): React.CSSProperties {
  if (!isValidFaceBox(faceBox)) {
    return {
      width: '100%',
      height: '100%',
      objectFit: 'cover',
      objectPosition: '50% 25%',
    };
  }
  const natW = naturalSize?.w && naturalSize.w > 0 ? naturalSize.w : 1;
  const natH = naturalSize?.h && naturalSize.h > 0 ? naturalSize.h : 1;
  const boxPxW = faceBox.w * natW;
  const boxPxH = faceBox.h * natH;
  const maxBoxDim = Math.max(boxPxW, boxPxH, 1e-4);
  const scaleToFill = (PREVIEW_SIZE * 0.78) / maxBoxDim;
  // Ensure the scaled image completely covers the square preview frame without letterboxing.
  const minCoverScale = Math.max(PREVIEW_SIZE / natW, PREVIEW_SIZE / natH);
  const finalScale = Math.max(minCoverScale, scaleToFill);
  const imgW = natW * finalScale;
  const imgH = natH * finalScale;
  const centerX = (faceBox.x + faceBox.w * 0.5) * imgW;
  const centerY = (faceBox.y + faceBox.h * 0.5) * imgH;
  const rawLeft = PREVIEW_SIZE * 0.5 - centerX;
  const rawTop = PREVIEW_SIZE * 0.5 - centerY;
  const left = Math.min(0, Math.max(PREVIEW_SIZE - imgW, rawLeft));
  const top = Math.min(0, Math.max(PREVIEW_SIZE - imgH, rawTop));
  return {
    position: 'absolute',
    left: `${left.toFixed(1)}px`,
    top: `${top.toFixed(1)}px`,
    width: `${imgW.toFixed(1)}px`,
    height: `${imgH.toFixed(1)}px`,
    maxWidth: 'none',
    maxHeight: 'none',
  };
}

/**
 * Real cropped portrait preview anchored to the locked face box (or top-center
 * framing in full-image mode), paired with the active 5x5 mood coordinate readout.
 */
export const EmotionFacePreview: React.FC<EmotionFacePreviewProps> = ({
  cell,
  label,
  imageUrl,
  faceBox,
  axisSummary,
}) => {
  const imgRef = useRef<HTMLImageElement | null>(null);
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number } | null>(null);

  useEffect(() => {
    const el = imgRef.current;
    if (el && el.complete && el.naturalWidth > 0 && el.naturalHeight > 0) {
      setNaturalSize({ w: el.naturalWidth, h: el.naturalHeight });
    } else {
      setNaturalSize(null);
    }
  }, [imageUrl]);

  const arousalPct = Math.round(((cell.arousal + 2) / 4) * 100);
  const valencePct = Math.round(((cell.valence + 2) / 4) * 100);
  const ringIntensity = 0.25 + (Math.hypot(cell.arousal, cell.valence) / Math.hypot(2, 2)) * 0.55;
  const cropped = isValidFaceBox(faceBox);

  return (
    <div className="wf-imgtool-emotion-preview">
      <div
        className="wf-imgtool-emotion-portrait"
        data-cropped={cropped ? 'true' : 'false'}
        style={{
          boxShadow: `0 0 0 2px color-mix(in srgb, var(--dsw-alias-state-done-primary, var(--wb-brand-indigo)) ${Math.round(ringIntensity * 100)}%, transparent)`,
        }}
      >
        {imageUrl ? (
          <img
            ref={imgRef}
            src={imageUrl}
            alt={label}
            draggable={false}
            className="wf-imgtool-emotion-portrait__img"
            style={buildFaceCropStyle(faceBox, naturalSize)}
            onLoad={(event) => {
              const el = event.currentTarget;
              if (el.naturalWidth > 0 && el.naturalHeight > 0) {
                setNaturalSize({ w: el.naturalWidth, h: el.naturalHeight });
              }
            }}
          />
        ) : (
          <div className="wf-imgtool-emotion-portrait__fallback" role="img" aria-label={label}>
            <UserRound size={42} strokeWidth={1.6} aria-hidden="true" />
          </div>
        )}
      </div>

      <div className="wf-imgtool-emotion-meta">
        <div className="wf-imgtool-emotion-label">{label}</div>
        <div className="wf-imgtool-emotion-coords">
          {axisSummary ?? `X ${valencePct}% / Y ${arousalPct}%`}
        </div>
      </div>
    </div>
  );
};
