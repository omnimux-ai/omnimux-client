import React, { useState } from 'react';
import { useT } from '../../../i18n';
import {
  GRID_SPLIT_MAX_DIM,
  GRID_SPLIT_PRESETS,
  normalizeGridDimensions,
} from '../../../../shared/imageTools/gridSplitPlanner.ts';

export interface GridSplitPickerProps {
  onSelect: (rows: number, cols: number) => void;
  onClose?: () => void;
  /** Render the 4 quick presets above the 5x5 custom picker (used in More menu). */
  showPresets?: boolean;
}

/**
 * Interactive 5x5 grid dimension picker rendered inside FloatingTopPill submenu.
 */
export const GridSplitPicker: React.FC<GridSplitPickerProps> = ({
  onSelect,
  onClose,
  showPresets = false,
}) => {
  const t = useT();
  const [hover, setHover] = useState<{ rows: number; cols: number }>({ rows: 2, cols: 3 });

  const valid = Boolean(normalizeGridDimensions(hover.rows, hover.cols));

  const choose = (rows: number, cols: number) => {
    if (!normalizeGridDimensions(rows, cols)) return;
    onSelect(rows, cols);
    onClose?.();
  };

  return (
    <div
      className="wf-imgtool-grid-picker"
      onClick={(event) => event.stopPropagation()}
    >
      {showPresets ? (
        <div className="wf-imgtool-grid-picker__presets">
          {GRID_SPLIT_PRESETS.map((preset) => (
            <button
              key={`${preset.rows}x${preset.cols}`}
              type="button"
              role="menuitem"
              className="wf-floating-top-pill__more-item"
              onClick={(event) => {
                event.stopPropagation();
                choose(preset.rows, preset.cols);
              }}
            >
              <span>{t(preset.labelKey as 'imgTool.gridSplit.preset2x2')}</span>
            </button>
          ))}
          <span className="wf-floating-top-pill__more-divider" role="separator" />
        </div>
      ) : null}
      <div className="wf-imgtool-grid-picker__head">
        <span>{t('imgTool.gridSplit.pickSize')}</span>
        <span className="wf-imgtool-grid-picker__dim">
          {hover.cols} × {hover.rows}
        </span>
      </div>
      <div className="wf-imgtool-grid-picker__matrix" role="grid" aria-label={t('imgTool.gridSplit.custom')}>
        {Array.from({ length: GRID_SPLIT_MAX_DIM }, (_, rIdx) => {
          const r = rIdx + 1;
          return (
            <div key={`row-${r}`} role="row" className="wf-imgtool-grid-picker__row">
              {Array.from({ length: GRID_SPLIT_MAX_DIM }, (_, cIdx) => {
                const c = cIdx + 1;
                const active = r <= hover.rows && c <= hover.cols;
                const cellValid = Boolean(normalizeGridDimensions(r, c));
                return (
                  <button
                    key={`${r}-${c}`}
                    type="button"
                    role="gridcell"
                    aria-label={`${c} × ${r}`}
                    aria-disabled={!cellValid}
                    className={`wf-imgtool-grid-picker__cell${active ? ' wf-imgtool-grid-picker__cell--on' : ''}`}
                    onMouseEnter={() => setHover({ rows: r, cols: c })}
                    onFocus={() => setHover({ rows: r, cols: c })}
                    onClick={(event) => {
                      event.stopPropagation();
                      choose(r, c);
                    }}
                  />
                );
              })}
            </div>
          );
        })}
      </div>
      <div className="wf-imgtool-grid-picker__tip">
        {valid
          ? t('imgTool.gridSplit.tileCount').replace('{count}', String(hover.rows * hover.cols))
          : t('imgTool.gridSplit.minTiles')}
      </div>
    </div>
  );
};
