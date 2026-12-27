import React from 'react';
import type { EmotionCell } from '../../../../shared/imageTools/emotionMatrix.ts';

export interface EmotionFacePreviewProps {
  cell: EmotionCell;
  label: string;
}

/**
 * Lightweight parameterized SVG expression preview driven directly by the
 * 5x5 (arousal, valence) coordinates. Avoids local ML or 3D head weights.
 */
export const EmotionFacePreview: React.FC<EmotionFacePreviewProps> = ({ cell, label }) => {
  const { arousal: a, valence: v } = cell;
  const browLift = a * 2.2;
  const furrow = Math.max(0, -v) * 2.6;
  const browOuterY = 42 - browLift + furrow * 0.6;
  const browInnerY = 42 - browLift * 0.35 + furrow * 1.3;
  const browCtrlY = 39 - browLift * 1.15;
  const eyeRadiusY = Math.max(1.2, 3.2 + a * 0.9);
  const mouthCurve = v * 7.5;
  const mouthOpen = a >= 2 && Math.abs(v) >= 2;
  const mouthY = 76;

  return (
    <div className="wf-imgtool-emotion-preview">
      <svg
        viewBox="0 0 120 120"
        className="wf-imgtool-emotion-svg"
        role="img"
        aria-label={label}
      >
        <circle cx="60" cy="60" r="44" fill="none" stroke="currentColor" strokeWidth="3.5" />
        <path
          d={`M35 ${browOuterY.toFixed(1)} Q43 ${browCtrlY.toFixed(1)} 51 ${browInnerY.toFixed(1)}`}
          fill="none"
          stroke="currentColor"
          strokeWidth="3.5"
          strokeLinecap="round"
        />
        <path
          d={`M69 ${browInnerY.toFixed(1)} Q77 ${browCtrlY.toFixed(1)} 85 ${browOuterY.toFixed(1)}`}
          fill="none"
          stroke="currentColor"
          strokeWidth="3.5"
          strokeLinecap="round"
        />
        <ellipse cx="43" cy="54" rx="3.4" ry={eyeRadiusY.toFixed(1)} fill="currentColor" />
        <ellipse cx="77" cy="54" rx="3.4" ry={eyeRadiusY.toFixed(1)} fill="currentColor" />
        {mouthOpen ? (
          <path
            d={`M43 ${mouthY} Q60 ${(mouthY + mouthCurve * 1.35).toFixed(1)} 77 ${mouthY} Q60 ${(mouthY + mouthCurve * 0.35).toFixed(1)} 43 ${mouthY}`}
            fill="currentColor"
            fillOpacity="0.18"
            stroke="currentColor"
            strokeWidth="3.2"
            strokeLinejoin="round"
          />
        ) : (
          <path
            d={`M43 ${mouthY} Q60 ${(mouthY + mouthCurve).toFixed(1)} 77 ${mouthY}`}
            fill="none"
            stroke="currentColor"
            strokeWidth="3.5"
            strokeLinecap="round"
          />
        )}
      </svg>
      <div className="wf-imgtool-emotion-label">{label}</div>
    </div>
  );
};
