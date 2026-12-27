import React, { useEffect, useRef } from 'react';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp } from 'lucide-react';
import { normalizeAzimuth, normalizeElevation } from '../../../../shared/imageTools/multiAnglePrompt.ts';

export interface MultiAngleSphereGizmoProps {
  imageUrl?: string;
  azimuthDeg: number;
  elevationDeg: number;
  onChange: (next: { azimuthDeg: number; elevationDeg: number }) => void;
  ariaLabel: string;
}

const RADIUS = 68;
const CENTER = 92;

/**
 * Lightweight SVG latitude/longitude sphere gizmo with CSS 3D preview card.
 * Avoids WebGL/Three.js so laptops can open editors with low CPU/memory overhead.
 */
export const MultiAngleSphereGizmo: React.FC<MultiAngleSphereGizmoProps> = ({
  imageUrl,
  azimuthDeg,
  elevationDeg,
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
        azimuthDeg: normalizeAzimuth(drag.az + dx * 0.9),
        elevationDeg: normalizeElevation(drag.el - dy * 0.75),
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
  const dotX = CENTER + Math.sin(azRad) * Math.cos(elRad) * RADIUS;
  const dotY = CENTER - Math.sin(elRad) * RADIUS;
  const rotY = azimuthDeg > 180 ? azimuthDeg - 360 : azimuthDeg;

  const step = (dAz: number, dEl: number) => {
    onChange({
      azimuthDeg: normalizeAzimuth(azimuthDeg + dAz),
      elevationDeg: normalizeElevation(elevationDeg + dEl),
    });
  };

  return (
    <div className="wf-imgtool-sphere-wrap">
      <button
        type="button"
        className="wf-imgtool-sphere-arrow wf-imgtool-sphere-arrow--n"
        aria-label="+15°"
        onClick={() => step(0, 15)}
      >
        <ArrowUp size={13} />
      </button>
      <button
        type="button"
        className="wf-imgtool-sphere-arrow wf-imgtool-sphere-arrow--s"
        aria-label="-15°"
        onClick={() => step(0, -15)}
      >
        <ArrowDown size={13} />
      </button>
      <button
        type="button"
        className="wf-imgtool-sphere-arrow wf-imgtool-sphere-arrow--w"
        aria-label="-15° az"
        onClick={() => step(-15, 0)}
      >
        <ArrowLeft size={13} />
      </button>
      <button
        type="button"
        className="wf-imgtool-sphere-arrow wf-imgtool-sphere-arrow--e"
        aria-label="+15° az"
        onClick={() => step(15, 0)}
      >
        <ArrowRight size={13} />
      </button>

      <div
        className="wf-imgtool-sphere"
        role="application"
        aria-label={ariaLabel}
        onPointerDown={(event) => {
          event.stopPropagation();
          event.preventDefault();
          dragRef.current = {
            x: event.clientX,
            y: event.clientY,
            az: azimuthDeg,
            el: elevationDeg,
          };
        }}
      >
        <svg viewBox="0 0 184 184" className="wf-imgtool-sphere-svg" aria-hidden="true">
          <circle cx={CENTER} cy={CENTER} r={RADIUS} className="wf-imgtool-sphere-ring" />
          <ellipse cx={CENTER} cy={CENTER} rx={RADIUS} ry={22} className="wf-imgtool-sphere-line" />
          <ellipse cx={CENTER} cy={CENTER} rx={22} ry={RADIUS} className="wf-imgtool-sphere-line" />
          <line x1={CENTER} y1={CENTER} x2={dotX} y2={dotY} className="wf-imgtool-sphere-ray" />
          <circle cx={dotX} cy={dotY} r={7} className="wf-imgtool-sphere-dot" />
        </svg>
        {imageUrl ? (
          <div className="wf-imgtool-sphere-card-wrap" aria-hidden="true">
            <img
              src={imageUrl}
              alt=""
              draggable={false}
              className="wf-imgtool-sphere-card"
              style={{
                transform: `perspective(260px) rotateX(${-elevationDeg * 0.45}deg) rotateY(${rotY * 0.35}deg)`,
              }}
            />
          </div>
        ) : null}
      </div>
    </div>
  );
};
