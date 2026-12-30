/**
 * Aspect Ratio Geometry Specifications
 *
 * Canonical geometry dictionary and dynamic `W:H` clamping live in
 * `@omnimux/client-shared/model-contracts` (`lib/model-contracts.js`).
 * This module keeps the workflow-local SVG string and React icon helpers.
 */

import React from 'react';
import {
  ASPECT_RATIO_GEOMETRIES as SHARED_ASPECT_RATIO_GEOMETRIES,
  DEFAULT_ASPECT_RATIO_GEOMETRY as SHARED_DEFAULT_ASPECT_RATIO_GEOMETRY,
  SUPPORTED_ASPECT_RATIOS,
  getAspectRatioGeometry as sharedGetAspectRatioGeometry,
} from '../../../../../../../lib/model-contracts.js';
import type { AspectRatioGeometry } from './types.ts';

export type { AspectRatioGeometry };

export const DEFAULT_ASPECT_RATIO_GEOMETRY: AspectRatioGeometry =
  SHARED_DEFAULT_ASPECT_RATIO_GEOMETRY as AspectRatioGeometry;

export const ASPECT_RATIO_GEOMETRIES: Record<string, AspectRatioGeometry> =
  SHARED_ASPECT_RATIO_GEOMETRIES as Record<string, AspectRatioGeometry>;

export { SUPPORTED_ASPECT_RATIOS };

export function getAspectRatioGeometry(ratio: string): AspectRatioGeometry {
  return sharedGetAspectRatioGeometry(ratio) as AspectRatioGeometry;
}

/**
 * 生成原生 SVG 字符串代码（非 React 环境或纯 HTML 渲染时使用）
 */
export function getAspectRatioSvgString(
  ratio: string,
  options: { size?: number | string; stroke?: string; className?: string } = {},
): string {
  const { size = 20, stroke = 'currentColor', className = '' } = options;
  const geo = getAspectRatioGeometry(ratio);
  const dashAttr = geo.strokeDasharray ? ` stroke-dasharray="${geo.strokeDasharray}"` : '';
  const classAttr = className ? ` class="${className}"` : '';

  return `<svg width="${size}" height="${size}" viewBox="${geo.viewBox}" fill="none" stroke="${stroke}" stroke-width="${geo.strokeWidth}"${classAttr}><rect x="${geo.x}" y="${geo.y}" width="${geo.width}" height="${geo.height}" rx="${geo.rx}" ry="${geo.ry}"${dashAttr}/></svg>`;
}

/**
 * AspectRatioIcon 组件属性
 */
export interface AspectRatioIconProps extends React.SVGProps<SVGSVGElement> {
  ratio: string;
  size?: number | string;
  stroke?: string;
  className?: string;
}

/**
 * 渲染画幅矢量几何线框的纯 SVG 图标组件 (纯 TS 兼容 React.createElement)
 */
export const AspectRatioIcon: React.FC<AspectRatioIconProps> = ({
  ratio,
  size = 20,
  stroke = 'currentColor',
  className,
  style,
  ...rest
}) => {
  const geo = getAspectRatioGeometry(ratio);

  return React.createElement(
    'svg',
    {
      width: size,
      height: size,
      viewBox: geo.viewBox,
      fill: 'none',
      stroke,
      strokeWidth: geo.strokeWidth,
      className,
      style: { display: 'inline-block', verticalAlign: 'middle', flexShrink: 0, ...style },
      ...rest,
    },
    React.createElement('rect', {
      x: geo.x,
      y: geo.y,
      width: geo.width,
      height: geo.height,
      rx: geo.rx,
      ry: geo.ry,
      strokeDasharray: geo.strokeDasharray,
    }),
  );
};
