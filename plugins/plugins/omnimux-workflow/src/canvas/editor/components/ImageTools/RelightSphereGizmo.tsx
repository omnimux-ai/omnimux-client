import React, { useEffect, useId, useMemo, useRef } from 'react';
import type { RelightViewMode } from '../../../../shared/imageTools/relightPrompt.ts';

export interface RelightSphereGizmoProps {
  imageUrl?: string;
  viewMode: RelightViewMode;
  azimuthDeg: number;
  elevationDeg: number;
  color: string;
  brightness: number;
  rimLight?: boolean;
  onChange: (next: { azimuthDeg: number; elevationDeg: number }) => void;
  ariaLabel: string;
}

const CENTER = 92;
const RADIUS = 70;
const DOME_TILT_RAD = (16 * Math.PI) / 180;

function normAz(deg: number): number {
  return (((Math.round(deg / 15) * 15) % 360) + 360) % 360;
}

function normEl(deg: number): number {
  return Math.min(90, Math.max(-90, Math.round(deg / 15) * 15));
}

function projectLightPoint(azDeg: number, elDeg: number, viewMode: RelightViewMode) {
  const az = (azDeg * Math.PI) / 180;
  const el = (elDeg * Math.PI) / 180;
  const x3 = Math.sin(az) * Math.cos(el);
  const y3 = Math.sin(el);
  const z3 = Math.cos(az) * Math.cos(el);
  const tilt = viewMode === 'perspective' ? DOME_TILT_RAD : 0;
  const cosT = Math.cos(tilt);
  const sinT = Math.sin(tilt);
  const yT = y3 * cosT - z3 * sinT;
  const zT = y3 * sinT + z3 * cosT;
  return {
    x: CENTER + x3 * RADIUS,
    y: CENTER - yT * RADIUS,
    z: zT,
  };
}

function buildDomeGrid(viewMode: RelightViewMode): { front: string; back: string } {
  const front: string[] = [];
  const back: string[] = [];
  const tilt = viewMode === 'perspective' ? DOME_TILT_RAD : 0;
  const cosT = Math.cos(tilt);
  const sinT = Math.sin(tilt);
  const pushSegments = (pts: Array<{ x: number; y: number; z: number }>) => {
    for (let i = 1; i < pts.length; i += 1) {
      const a = pts[i - 1]!;
      const b = pts[i]!;
      const seg = `M${a.x.toFixed(1)} ${a.y.toFixed(1)}L${b.x.toFixed(1)} ${b.y.toFixed(1)}`;
      if ((a.z + b.z) * 0.5 >= 0) front.push(seg);
      else back.push(seg);
    }
  };
  const lats = viewMode === 'perspective' ? [-45, 0, 45] : [-30, 0, 30];
  for (const lat of lats) {
    const pts: Array<{ x: number; y: number; z: number }> = [];
    for (let az = 0; az <= 360; az += 15) {
      pts.push(projectLightPoint(az, lat, viewMode));
    }
    pushSegments(pts);
  }
  const mers = viewMode === 'perspective' ? [0, 90] : [0, 45, 90, 135];
  for (const mer of mers) {
    const pts: Array<{ x: number; y: number; z: number }> = [];
    for (let a = 0; a <= 360; a += 15) {
      const rad = (a * Math.PI) / 180;
      const mRad = (mer * Math.PI) / 180;
      const x3 = Math.sin(rad) * Math.sin(mRad);
      const y3 = Math.cos(rad);
      const z3 = Math.sin(rad) * Math.cos(mRad);
      pts.push({
        x: CENTER + x3 * RADIUS,
        y: CENTER - (y3 * cosT - z3 * sinT) * RADIUS,
        z: y3 * sinT + z3 * cosT,
      });
    }
    pushSegments(pts);
  }
  return { front: front.join(' '), back: back.join(' ') };
}

export const RelightSphereGizmo: React.FC<RelightSphereGizmoProps> = ({
  imageUrl,
  viewMode,
  azimuthDeg,
  elevationDeg,
  color,
  brightness,
  rimLight = false,
  onChange,
  ariaLabel,
}) => {
  const uid = useId().replace(/:/g, '');
  const coneGradId = `relight-cone-${uid}`;
  const haloGradId = `relight-halo-${uid}`;
  const dragRef = useRef<{ x: number; y: number; az: number; el: number } | null>(null);
  const dome = useMemo(() => buildDomeGrid(viewMode), [viewMode]);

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

  const bulb = projectLightPoint(azimuthDeg, elevationDeg, viewMode);
  const isFrontBulb = bulb.z >= 0;
  const dx = CENTER - bulb.x;
  const dy = CENTER - bulb.y;
  const len = Math.max(1, Math.hypot(dx, dy));
  const nx = -dy / len;
  const ny = dx / len;
  const spread = 34;
  const conePoints = `${bulb.x.toFixed(1)},${bulb.y.toFixed(1)} ${(CENTER + nx * spread).toFixed(1)},${(CENTER + ny * spread).toFixed(1)} ${(CENTER - nx * spread).toFixed(1)},${(CENTER - ny * spread).toFixed(1)}`;
  const lightOpacity = Math.max(0.18, Math.min(0.85, brightness / 100));
  const isNeutral = !color;
  const lightColor = isNeutral ? 'var(--dsw-alias-label-on-color)' : color;
  const bulbStroke = isNeutral
    ? 'var(--dsw-alias-border-l3, var(--wb-border-strong))'
    : 'var(--dsw-alias-bg-elevated, var(--wb-surface-elevated))';
  const cardLightX = Math.round(50 + Math.sin((azimuthDeg * Math.PI) / 180) * 42);
  const cardLightY = Math.round(50 - Math.sin((elevationDeg * Math.PI) / 180) * 42);
  const shadowDirX = Math.round(-Math.sin((azimuthDeg * Math.PI) / 180) * 8);
  const shadowDirY = Math.round(Math.sin((elevationDeg * Math.PI) / 180) * 8);

  const renderBulbOverlay = () => (
    <g>
      <circle cx={bulb.x} cy={bulb.y} r={18} style={{ fill: `url(#${haloGradId})` }} />
      <circle
        cx={bulb.x}
        cy={bulb.y}
        r={isFrontBulb ? 7.5 : 5.5}
        style={{ fill: lightColor, stroke: bulbStroke }}
        className="wf-imgtool-relight-bulb"
      />
    </g>
  );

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
        <defs>
          <linearGradient
            id={coneGradId}
            gradientUnits="userSpaceOnUse"
            x1={bulb.x}
            y1={bulb.y}
            x2={CENTER}
            y2={CENTER}
          >
            <stop offset="0%" style={{ stopColor: lightColor, stopOpacity: lightOpacity * 0.65 }} />
            <stop offset="100%" style={{ stopColor: lightColor, stopOpacity: 0.04 }} />
          </linearGradient>
          <radialGradient id={haloGradId} cx="50%" cy="50%" r="50%">
            <stop offset="0%" style={{ stopColor: lightColor, stopOpacity: Math.min(0.7, lightOpacity) }} />
            <stop offset="100%" style={{ stopColor: lightColor, stopOpacity: 0 }} />
          </radialGradient>
        </defs>
        <circle cx={CENTER} cy={CENTER} r={RADIUS} fill="none" className="wf-imgtool-sphere-ring" />
        <path d={dome.back} className="wf-imgtool-sphere-wire-back" />
        <path d={dome.front} className="wf-imgtool-sphere-wire-front" />
        <polygon points={conePoints} style={{ fill: `url(#${coneGradId})` }} className="wf-imgtool-relight-cone" />
        {!isFrontBulb ? renderBulbOverlay() : null}
      </svg>

      {imageUrl ? (
        <div className="wf-imgtool-sphere-card-wrap" aria-hidden="true">
          <div
            className="wf-imgtool-relight-card-frame"
            style={{
              boxShadow: rimLight
                ? `${shadowDirX}px ${shadowDirY}px 14px var(--dsw-alias-bg-mask-1), 0 0 0 2px ${lightColor}`
                : `${shadowDirX}px ${shadowDirY}px 14px var(--dsw-alias-bg-mask-1)`,
            }}
          >
            <img
              src={imageUrl}
              alt=""
              draggable={false}
              className="wf-imgtool-sphere-card wf-imgtool-relight-card-img"
              style={{ filter: `brightness(${(0.55 + brightness * 0.0072).toFixed(2)})` }}
            />
            <span
              className="wf-imgtool-relight-card-wash"
              style={{
                background: `radial-gradient(circle at ${cardLightX}% ${cardLightY}%, ${lightColor}, transparent 72%)`,
                opacity: Number((lightOpacity * 0.42).toFixed(2)),
              }}
            />
          </div>
        </div>
      ) : null}

      {isFrontBulb ? (
        <svg viewBox="0 0 184 184" className="wf-imgtool-sphere-svg wf-imgtool-sphere-svg--front" aria-hidden="true">
          {renderBulbOverlay()}
        </svg>
      ) : null}
    </div>
  );
};
