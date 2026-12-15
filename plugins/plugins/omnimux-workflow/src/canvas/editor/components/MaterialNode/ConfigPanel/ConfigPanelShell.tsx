/**
 * ConfigPanelShell — 单层一体化浮层外壳。
 *
 * 直接挂载在所属节点 DOM 内，跟随节点正下方 12px 居中展开，
 * 通过 scale(1/zoom) 抵消画布缩放，保持面板屏幕尺寸恒定且不切分画布。
 */

import React, { memo, useEffect, useMemo, useState } from 'react';
import { useCanvasZoom } from '../../../hooks/useCanvasZoom';
import { inverseScaleForZoom } from '../../../utils/nodeVisualMath';

export interface ConfigPanelShellProps {
  children: React.ReactNode;
  /** 面板宽度（屏幕像素，反缩放后恒定） */
  width?: number;
}

export const DEFAULT_CONFIG_PANEL_WIDTH = 600;
const MIN_RESPONSIVE_PANEL_WIDTH = 320;
const VIEWPORT_HORIZONTAL_GUTTER = 24;

export function resolveConfigPanelWidth(preferredWidth: number, viewportWidth?: number): number {
  if (typeof viewportWidth === 'number' && Number.isFinite(viewportWidth) && viewportWidth > 0) {
    return Math.min(preferredWidth, Math.max(MIN_RESPONSIVE_PANEL_WIDTH, viewportWidth - VIEWPORT_HORIZONTAL_GUTTER));
  }
  return preferredWidth;
}

const ConfigPanelShell: React.FC<ConfigPanelShellProps> = ({
  children,
  width = DEFAULT_CONFIG_PANEL_WIDTH,
}) => {
  const zoom = useCanvasZoom();
  const [viewportWidth, setViewportWidth] = useState<number | undefined>(
    () => (typeof window !== 'undefined' ? window.innerWidth : undefined),
  );

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const syncViewportWidth = () => setViewportWidth(window.innerWidth);
    syncViewportWidth();
    window.addEventListener('resize', syncViewportWidth);
    return () => window.removeEventListener('resize', syncViewportWidth);
  }, []);

  const effectiveWidth = resolveConfigPanelWidth(width, viewportWidth);

  // 反向缩放：抵消画布缩放，面板屏幕尺寸恒定
  const counterScale = useMemo(() => inverseScaleForZoom(zoom), [zoom]);

  return (
    <div
      className="wf-panel-shell nodrag nowheel nopan"
      style={{
        width: effectiveWidth,
        top: 'calc(100% + 12px)',
        left: '50%',
        marginLeft: -effectiveWidth / 2,
        transform: `scale(${counterScale})`,
        transformOrigin: 'top center',
      }}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="wf-panel-shell__card">{children}</div>
    </div>
  );
};

export default memo(ConfigPanelShell);
