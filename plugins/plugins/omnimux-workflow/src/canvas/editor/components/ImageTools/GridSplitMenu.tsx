import React, { useState } from 'react';
import { useT } from '../../../i18n';
import {
  GRID_SPLIT_MAX_DIM,
  normalizeGridDimensions,
} from '../../../../shared/imageTools/gridSplitPlanner.ts';

export interface GridSplitPickerProps {
  onSelect: (rows: number, cols: number) => void;
}

/**
 * Interactive 5x5 grid dimension picker rendered inside FloatingTopPill submenu.
 */
export const GridSplitPicker: React.FC<GridSplitPickerProps> = ({ onSelect }) => {
  const t = useT();
  const [hover, setHover] = useState<{ rows: number; cols: number }>({ rows: 2, cols: 3 });

  const valid = Boolean(normalizeGridDimensions(hover.rows, hover.cols));

  return (
    <div
      className="wf-imgtool-grid-picker"
      onClick={(event) => event.stopPropagation()}
    >
      <div className="wf-imgtool-grid-picker__head">
        <span>{t('imgTool.gridSplit.pickSize')}</span>
        <span className="wf-imgtool-grid-picker__dim">
          {hover.cols} × {hover.rows}
        </span>
      </div>
      <div className="wf-imgtool-grid-picker__matrix" role="grid" aria-label={t('imgTool.gridSplit.custom')}>
        {Array.from({ length: GRID_SPLIT_MAX_DIM }, (_, rIdx) => {
          const r = rIdx + 1;
          return Array.from({ length: GRID_SPLIT_MAX_DIM }, (_, cIdx) => {
            const c = cIdx + 1;
            const active = r <= hover.rows && c <= hover.cols;
            return (
              <button
                key={`${r}-${c}`}
                type="button"
                role="gridcell"
                aria-label={`${c} × ${r}`}
                className={`wf-imgtool-grid-picker__cell${active ? ' wf-imgtool-grid-picker__cell--on' : ''}`}
                onMouseEnter={() => setHover({ rows: r, cols: c })}
                onFocus={() => setHover({ rows: r, cols: c })}
                onClick={(event) => {
                  event.stopPropagation();
                  if (!normalizeGridDimensions(r, c)) return;
                  onSelect(r, c);
                  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
                }}
              />
            );
          });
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
