/**
 * CfgChoiceTile — 长标签互斥枚举选择块（2026-09-07 全模态收敛 / T02）。
 *
 * 使用条件：长标签（>4 汉字）或基数 ≥4 且单行 Segment 溢出。
 * 2 列等高网格，单块高 36px，文字居中 nowrap + word-break: keep-all，
 * 杜绝「首尾帧生视\n频」式中文断词撕裂。选中态 brand-primary 描边。
 */

import { type ReactElement } from 'react';
import { handleRadioGroupKeyDown } from './radioKeyboard.ts';

/** CfgChoiceTile 属性 */
export interface CfgChoiceTileProps<T extends string | number> {
  /** 选项列表（仅传入有效项；不支持项不得进 DOM） */
  options: Array<{ value: T; label: string; disabled?: boolean }>;
  /** 当前选中值 */
  value: T | undefined;
  /** 选择回调 */
  onChange: (v: T) => void;
  /** radiogroup 无障碍标签 */
  ariaLabel: string;
}

/** 对称等高 nowrap 选择块网格（2项2列 / 3项3列 / 4项2×2 / 5项及以上3列） */
export function CfgChoiceTile<T extends string | number>({
  options,
  value,
  onChange,
  ariaLabel,
}: CfgChoiceTileProps<T>): ReactElement {
  const columns = options.length <= 2
    ? Math.max(1, options.length)
    : options.length === 4
      ? 2
      : 3;
  return (
    <div
      className="wf-cfg-choice-tile-grid"
      role="radiogroup"
      aria-label={ariaLabel}
      data-columns={columns}
      style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
    >
      {options.map((opt, index) => {
        const isActive = opt.value === value;
        const isDisabled = opt.disabled === true;
        const cls = [
          'wf-cfg-choice-tile',
          isActive ? 'wf-cfg-choice-tile--active' : '',
          isDisabled ? 'wf-cfg-choice-tile--disabled' : '',
        ].filter(Boolean).join(' ');
        return (
          <button
            key={String(opt.value)}
            type="button"
            role="radio"
            aria-checked={isActive}
            aria-disabled={isDisabled}
            disabled={isDisabled}
            className={cls}
            data-operation-id={typeof opt.value === 'string' ? opt.value : undefined}
            onClick={() => {
              if (!isDisabled) onChange(opt.value);
            }}
            onKeyDown={(event) => handleRadioGroupKeyDown(event, {
              items: options,
              currentIndex: index,
              columns,
              onSelect: (next) => onChange(next.value),
            })}
          >
            <span className="wf-cfg-choice-tile__label">{opt.label}</span>
          </button>
        );
      })}
    </div>
  );
}

export default CfgChoiceTile;
