import React, { useEffect, useRef } from 'react';
import type { RelightViewMode } from '../../../../shared/imageTools/relightPrompt.ts';

export interface RelightSphereGizmoProps {
  imageUrl?: string;
  viewMode: RelightViewMode;
  azimuthDeg: number;
  elevationDeg: number;
  color: string;
  brightness: number;
  onChange: (next: { azimuthDeg: number; elevationDeg: number }) => void;
  ariaLabel: string;
}

const CENTER = 92;
const RADIUS = 68;

function normAz(deg: number): number {
  return (((Math.round(deg / 15) * 15) % 360) + 360) % 360;
}

function normEl(deg: number): number {
  return Math.min(90, Math.max(-90, Math.round(deg / 15) * 15));
}

export const RelightSphereGizmo: React.FC<RelightSphereGizmoProps> = ({
  imageUrl,
  viewMode,
  azimuthDeg,
  elevationDeg,
  color,
  brightness,
  onChange,
  ariaLabel,
}) => {
  const dragRef = useRef<{ x: number; y: number; az: number; el: number } | null>(null);

  useEffect(() => {
    const onMove = (event: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      if (event.buttons === 0 || !Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) {
        dragRef.current = null;
        return;
      }
      const dx = event.clientX - drag.x;
      const dy = event.clientY - drag.y;
      onChange({
        azimuthDeg: normAz(drag.az + dx * 0.9),
        elevationDeg: normEl(drag.el - dy * 0.75),
      });
    };
    const clear = () => { dragRef.current = null; };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', clear);
    window.addEventListener('pointercancel', clear);
    window.addEventListener('blur', clear);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', clear);
      window.removeEventListener('pointercancel', clear);
      window.removeEventListener('blur', clear);
    };
  }, [onChange]);

  const azRad = (azimuthDeg * Math.PI) / 180;
  const elRad = (elevationDeg * Math.PI) / 180;
  const bulbX = CENTER + Math.sin(azRad) * Math.cos(elRad) * RADIUS;
  const bulbY = CENTER - Math.sin(elRad) * RADIUS;
  const lightOpacity = Math.max(0.18, brightness / 100);
  const coneColor = color || 'currentColor';

  return (
    <div
      className="wf-imgtool-sphere"
      role="application"
      aria-label={ariaLabel}
      onPointerDown={(event) => {
        if (event.button !== 0 || !Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return;
        event.stopPropagation();
        event.preventDefault();
        dragRef.current = { x: event.clientX, y: event.clientY, az: azimuthDeg, el: elevationDeg };
      }}
    >
      <svg viewBox="0 0 184 184" className="wf-imgtool-sphere-svg" aria-hidden="true">
        <circle cx={CENTER} cy={CENTER} r={RADIUS} className="wf-imgtool-sphere-ring" />
        <ellipse cx={CENTER} cy={CENTER} rx={RADIUS} ry={viewMode === 'perspective' ? 22 : RADIUS} className="wf-imgtool-sphere-line" />
        <line
          x1={bulbX}
          y1={bulbY}
          x2={CENTER}
          y2={CENTER}
          stroke={coneColor}
          strokeOpacity={lightOpacity}
          strokeWidth={18}
          strokeLinecap="round"
        />
        <circle
          cx={bulbX}
          cy={bulbY}
          r={8}
          fill={coneColor}
          className="wf-imgtool-relight-bulb"
        />
      </svg>
      {imageUrl ? (
        <div className="wf-imgtool-sphere-card-wrap" aria-hidden="true">
          <img
            src={imageUrl}
            alt=""
            draggable={false}
            className="wf-imgtool-sphere-card"
            style={{ filter: `brightness(${(0.55 + brightness * 0.0075).toFixed(2)})` }}
          />
        </div>
      ) : null}
    </div>
  );
};
