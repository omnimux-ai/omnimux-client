/**
 * MultiSelectOutputHandle — 多选包围盒右侧类型感知聚合 `+` 输出手柄。
 * 打开 CanvasNodeActionMenu（按所有已选节点共同兼容的下游类型启用/禁用），
 * 选中后生成下游节点并将全部已选节点扇入连线至新节点。
 */

import React, { memo, useMemo, useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import { useT } from '../../i18n';
import type { CanvasNode } from '../utils/canvasInputMutationGateway';
import {
  resolveMultiSelectFanInOptions,
  type MultiSelectFanInTargetKind,
} from '../utils/planMultiSelectActions.ts';
import CanvasNodeActionMenu, { type CanvasNodeActionMenuOption } from './CanvasNodeActionMenu';
import { stopToolbarNativeEvent } from './toolbarPointerGuard';

export interface MultiSelectOutputHandleProps {
  visible: boolean;
  selectedNodes: readonly CanvasNode[];
  position: { x: number; y: number };
  onSelectTarget: (targetKind: MultiSelectFanInTargetKind) => void;
}

export const MultiSelectOutputHandle: React.FC<MultiSelectOutputHandleProps> = memo(({
  visible,
  selectedNodes,
  position,
  onSelectTarget,
}) => {
  const t = useT();
  const handleBtnRef = useRef<HTMLButtonElement | null>(null);
  const [menuPos, setMenuPos] = useState<{ open: boolean; x: number; y: number }>({
    open: false,
    x: 0,
    y: 0,
  });

  const fanInOptions = useMemo<CanvasNodeActionMenuOption[]>(() => {
    if (!visible || selectedNodes.length < 2) return [];
    return resolveMultiSelectFanInOptions(selectedNodes).map((opt) => ({
      key: opt.key,
      label: t(opt.labelKey as any),
      description: opt.disabled ? t('multiSelect.fanIn.incompatible') : t(opt.descKey as any),
      icon: opt.icon,
      disabled: opt.disabled,
    }));
  }, [selectedNodes, t, visible]);

  if (!visible || selectedNodes.length < 2) return null;

  return (
    <>
      <button
        ref={handleBtnRef}
        type="button"
        data-testid="wf-multi-select-output-handle"
        className="wf-multi-select-handle nodrag nopan"
        style={{ left: `${position.x}px`, top: `${position.y}px` }}
        title={t('multiSelect.fanIn.trigger')}
        aria-label={t('multiSelect.fanIn.trigger')}
        aria-expanded={menuPos.open}
        onPointerDown={stopToolbarNativeEvent}
        onMouseDown={stopToolbarNativeEvent}
        onClick={(e) => {
          e.stopPropagation();
          const rect = e.currentTarget.getBoundingClientRect();
          setMenuPos((prev) => ({
            open: !prev.open,
            x: rect.right + 8,
            y: rect.top - 12,
          }));
        }}
      >
        <Plus size={15} strokeWidth={2.25} />
      </button>

      <CanvasNodeActionMenu
        visible={menuPos.open}
        x={menuPos.x}
        y={menuPos.y}
        title={t('multiSelect.fanIn.title')}
        options={fanInOptions}
        anchorRef={handleBtnRef}
        onSelect={(key) => {
          setMenuPos((prev) => ({ ...prev, open: false }));
          onSelectTarget(key as MultiSelectFanInTargetKind);
        }}
        onClose={() => setMenuPos((prev) => ({ ...prev, open: false }))}
      />
    </>
  );
});

MultiSelectOutputHandle.displayName = 'MultiSelectOutputHandle';
export default MultiSelectOutputHandle;
