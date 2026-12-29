import React, { useEffect, useId, useMemo, useRef } from 'react';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp } from 'lucide-react';
import {
  normalizeAzimuth,
  normalizeElevation,
  type MultiAngleShotScale,
} from '../../../../shared/imageTools/multiAnglePrompt.ts';

export interface MultiAngleSphereGizmoProps {
  imageUrl?: string;
  azimuthDeg: number;
  elevationDeg: number;
  shotScale?: MultiAngleShotScale;
  onChange: (next: { azimuthDeg: number; elevationDeg: number }) => void;
  ariaLabel: string;
}

const RADIUS = 72;
const CENTER = 92;
const VIEW_TILT_RAD = (16 * Math.PI) / 180;
const COS_TILT = Math.cos(VIEW_TILT_RAD);
const SIN_TILT = Math.sin(VIEW_TILT_RAD);
const LATITUDE_DEGS = [-60, -30, 0, 30, 60] as const;
const MERIDIAN_DEGS = [0, 45, 90, 135] as const;

interface ProjectedPoint {
  x: number;
  y: number;
  z: number;
}

function projectSpherePoint(azDeg: number, elDeg: number): ProjectedPoint {
  const az = (azDeg * Math.PI) / 180;
  const el = (elDeg * Math.PI) / 180;
  const cosEl = Math.cos(el);
  const x3 = Math.sin(az) * cosEl;
  const y3 = Math.sin(el);
  const z3 = Math.cos(az) * cosEl;
  const yTilted = y3 * COS_TILT - z3 * SIN_TILT;
  const zTilted = y3 * SIN_TILT + z3 * COS_TILT;
  return {
    x: CENTER + x3 * RADIUS,
    y: CENTER - yTilted * RADIUS,
    z: zTilted,
  };
}

function buildSegmentedPaths(points: readonly ProjectedPoint[]): { front: string[]; back: string[] } {
  const front: string[] = [];
  const back: string[] = [];
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const seg = `M${a.x.toFixed(1)} ${a.y.toFixed(1)}L${b.x.toFixed(1)} ${b.y.toFixed(1)}`;
    if ((a.z + b.z) * 0.5 >= 0) front.push(seg);
    else back.push(seg);
  }
  return { front, back };
}

function buildWireframe() {
  const frontPaths: string[] = [];
  const backPaths: string[] = [];
  for (const lat of LATITUDE_DEGS) {
    const pts: ProjectedPoint[] = [];
    for (let az = 0; az <= 360; az += 10) {
      pts.push(projectSpherePoint(az, lat));
    }
    const segs = buildSegmentedPaths(pts);
    frontPaths.push(...segs.front);
    backPaths.push(...segs.back);
  }
  for (const mer of MERIDIAN_DEGS) {
    const pts: ProjectedPoint[] = [];
    for (let a = 0; a <= 360; a += 10) {
      const rad = (a * Math.PI) / 180;
      const merRad = (mer * Math.PI) / 180;
      const x3 = Math.sin(rad) * Math.sin(merRad);
      const y3 = Math.cos(rad);
      const z3 = Math.sin(rad) * Math.cos(merRad);
      const yTilted = y3 * COS_TILT - z3 * SIN_TILT;
      const zTilted = y3 * SIN_TILT + z3 * COS_TILT;
      pts.push({
        x: CENTER + x3 * RADIUS,
        y: CENTER - yTilted * RADIUS,
        z: zTilted,
      });
    }
    const segs = buildSegmentedPaths(pts);
    frontPaths.push(...segs.front);
    backPaths.push(...segs.back);
  }
  return { front: frontPaths.join(' '), back: backPaths.join(' ') };
}

function scaleForShot(shotScale: MultiAngleShotScale): number {
  if (shotScale === 'close') return 1.1;
  if (shotScale === 'wide') return 0.88;
  return 1;
}

/**
 * Lightweight SVG orthographic 3D latitude/longitude wireframe gizmo with live
 * perspective-tilted subject card. Avoids WebGL/Three.js overhead.
 */
export const MultiAngleSphereGizmo: React.FC<MultiAngleSphereGizmoProps> = ({
  imageUrl,
  azimuthDeg,
  elevationDeg,
  shotScale = 'medium',
  onChange,
  ariaLabel,
}) => {
  const glowId = useId().replace(/:/g, '');
  const dragRef = useRef<{ x: number; y: number; az: number; el: number } | null>(null);
  const [dragging, setDragging] = React.useState(false);
  const wireframe = useMemo(() => buildWireframe(), []);

  useEffect(() => {
    const onMove = (event: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      if (event.buttons === 0 || !Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) {
        dragRef.current = null;
        setDragging(false);
        return;
      }
      const dx = event.clientX - drag.x;
      const dy = event.clientY - drag.y;
      onChange({
        azimuthDeg: normalizeAzimuth(drag.az + dx * 0.9),
        elevationDeg: normalizeElevation(drag.el - dy * 0.75),
      });
    };
    const clear = () => {
      dragRef.current = null;
      setDragging(false);
    };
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

  const camPt = projectSpherePoint(azimuthDeg, elevationDeg);
  const markerRadius = camPt.z >= 0 ? 7.5 : 5.5;
  const markerOpacity = camPt.z >= 0 ? 1 : 0.62;
  const azRad = (azimuthDeg * Math.PI) / 180;
  const continuousRotY = Math.sin(azRad) * 32;
  const cardScale = scaleForShot(shotScale);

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
          if (event.button !== 0 || !Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return;
          event.stopPropagation();
          event.preventDefault();
          dragRef.current = {
            x: event.clientX,
            y: event.clientY,
            az: azimuthDeg,
            el: elevationDeg,
          };
          setDragging(true);
        }}
      >
        <svg viewBox="0 0 184 184" className="wf-imgtool-sphere-svg" aria-hidden="true">
          <defs>
            <radialGradient id={glowId} cx="42%" cy="35%" r="68%">
              <stop offset="0%" style={{ stopColor: 'var(--dsw-alias-state-done-primary, var(--wb-brand-indigo))', stopOpacity: 0.22 }} />
              <stop offset="70%" style={{ stopColor: 'var(--dsw-alias-state-done-primary, var(--wb-brand-indigo))', stopOpacity: 0.05 }} />
              <stop offset="100%" style={{ stopColor: 'var(--dsw-alias-state-done-primary, var(--wb-brand-indigo))', stopOpacity: 0 }} />
            </radialGradient>
          </defs>
          <circle cx={CENTER} cy={CENTER} r={RADIUS} fill={`url(#${glowId})`} className="wf-imgtool-sphere-ring" />
          <path d={wireframe.back} className="wf-imgtool-sphere-wire-back" />
          <path d={wireframe.front} className="wf-imgtool-sphere-wire-front" />
          <line
            x1={CENTER}
            y1={CENTER}
            x2={camPt.x}
            y2={camPt.y}
            className="wf-imgtool-sphere-ray"
            strokeOpacity={markerOpacity}
          />
          <circle
            cx={camPt.x}
            cy={camPt.y}
            r={markerRadius + 4}
            className="wf-imgtool-sphere-dot-halo"
            fillOpacity={markerOpacity * 0.28}
          />
          <circle
            cx={camPt.x}
            cy={camPt.y}
            r={markerRadius}
            className="wf-imgtool-sphere-dot"
            fillOpacity={markerOpacity}
          />
        </svg>
        {imageUrl ? (
          <div className="wf-imgtool-sphere-card-wrap" aria-hidden="true">
            <img
              src={imageUrl}
              alt=""
              draggable={false}
              className="wf-imgtool-sphere-card"
              style={{
                transform: `perspective(320px) rotateX(${(-elevationDeg * 0.45).toFixed(1)}deg) rotateY(${continuousRotY.toFixed(1)}deg) scale(${cardScale.toFixed(2)})`,
                ...(dragging ? { transition: 'none' } : {}),
              }}
            />
          </div>
        ) : null}
      </div>
    </div>
  );
};
