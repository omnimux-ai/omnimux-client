/**
 * CfgAspectGrid — 画幅比例卡片网格（2026-09-07 全模态收敛 / T02，396px 5 列升级）。
 *
 * - 网格容器 `wf-cfg-aspect-grid`：5 列，grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 8px;
 *   末行不满时保持格子宽度（诚实空列，不拉宽变形），窄于 360px 时降为 4 列；
 * - 每张卡片 `<button>` `wf-cfg-aspect-card`，选中追加 `--active`，高 60px；
 * - 上部消费 AspectRatioIcon（24x24 矢量线框，aria-hidden），下部为 12px tabular-nums 比例 label。
 */

import { type ReactElement } from 'react';
import { AspectRatioIcon } from './aspectRatioGeometry.ts';
import { handleRadioGroupKeyDown } from './radioKeyboard.ts';

/** CfgAspectGrid 属性 */
export interface CfgAspectGridProps {
  value: string;
  options: Array<{ value: string; label: string }>;
  onChange: (v: string) => void;
  /** radiogroup 无障碍标签，缺省「画幅比例」 */
  ariaLabel?: string;
}

/** 画幅比例卡片网格 */
export function CfgAspectGrid({
  value,
  options,
  onChange,
  ariaLabel = '画幅比例',
}: CfgAspectGridProps): ReactElement {
  return (
    <div className="wf-cfg-aspect-grid" role="radiogroup" aria-label={ariaLabel}>
      {options.map((opt, index) => {
        const isActive = opt.value === value;
        const cls = isActive
          ? 'wf-cfg-aspect-card wf-cfg-aspect-card--active'
          : 'wf-cfg-aspect-card';
        const isAutoToken = opt.value === 'auto' || opt.value === 'adaptive';
        const displayLabel = opt.label === 'adaptive' || opt.label === 'auto' || (isAutoToken && opt.label === opt.value)
          ? '自适应'
          : opt.label;
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={isActive}
            className={cls}
            onClick={() => onChange(opt.value)}
            onKeyDown={(event) => handleRadioGroupKeyDown(event, {
              items: options,
              currentIndex: index,
              columns: 5,
              onSelect: (next) => onChange(next.value),
            })}
          >
            <span className="wf-cfg-aspect-card__icon" aria-hidden="true">
              <AspectRatioIcon ratio={opt.value} size={24} />
            </span>
            <span className="wf-cfg-aspect-card__label">{displayLabel}</span>
          </button>
        );
      })}
    </div>
  );
}

export default CfgAspectGrid;
