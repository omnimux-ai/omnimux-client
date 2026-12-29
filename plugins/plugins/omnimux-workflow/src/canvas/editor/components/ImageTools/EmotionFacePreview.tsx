import React from 'react';
import { UserRound } from 'lucide-react';
import type { EmotionCell, NormalizedFaceBox } from '../../../../shared/imageTools/emotionMatrix.ts';

export interface EmotionFacePreviewProps {
  cell: EmotionCell;
  label: string;
  imageUrl?: string;
  faceBox?: NormalizedFaceBox | null;
  axisSummary?: string;
}

function buildFaceCropStyle(faceBox: NormalizedFaceBox | null | undefined): React.CSSProperties {
  if (!faceBox || faceBox.w <= 0 || faceBox.h <= 0) {
    return {
      width: '100%',
      height: '100%',
      objectFit: 'cover',
      objectPosition: '50% 25%',
    };
  }
  // Zoom so the selected face box fills ~78% of the square preview without overflowing.
  const cx = Math.min(1, Math.max(0, faceBox.x + faceBox.w * 0.5));
  const cy = Math.min(1, Math.max(0, faceBox.y + faceBox.h * 0.5));
  const boxEdge = Math.max(faceBox.w, faceBox.h);
  const scale = Math.min(4.2, Math.max(1.05, 0.78 / boxEdge));
  const maxShift = ((scale - 1) / (2 * scale)) * 100;
  const rawTx = (0.5 - cx) * 100;
  const rawTy = (0.5 - cy) * 100;
  const clampedTx = Math.max(-maxShift, Math.min(maxShift, rawTx));
  const clampedTy = Math.max(-maxShift, Math.min(maxShift, rawTy));
  return {
    width: '100%',
    height: '100%',
    objectFit: 'cover',
    transformOrigin: '50% 50%',
    transform: `scale(${scale.toFixed(2)}) translate(${clampedTx.toFixed(1)}%, ${clampedTy.toFixed(1)}%)`,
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
  const arousalPct = Math.round(((cell.arousal + 2) / 4) * 100);
  const valencePct = Math.round(((cell.valence + 2) / 4) * 100);
  const ringIntensity = 0.25 + (Math.hypot(cell.arousal, cell.valence) / Math.hypot(2, 2)) * 0.55;

  return (
    <div className="wf-imgtool-emotion-preview">
      <div
        className="wf-imgtool-emotion-portrait"
        data-cropped={faceBox ? 'true' : 'false'}
        style={{
          boxShadow: `0 0 0 2px color-mix(in srgb, var(--dsw-alias-state-done-primary, var(--wb-brand-indigo)) ${Math.round(ringIntensity * 100)}%, transparent)`,
        }}
      >
        {imageUrl ? (
          <img
            src={imageUrl}
            alt={label}
            draggable={false}
            className="wf-imgtool-emotion-portrait__img"
            style={buildFaceCropStyle(faceBox)}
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
