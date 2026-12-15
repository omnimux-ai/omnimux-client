import React, { memo, useCallback, useMemo } from 'react';
import type { NodeProps } from '@xyflow/react';
import { useShallow } from 'zustand/react/shallow';
import { useCanvasStore } from '../../../store/canvasStore';
import type { GroupNodeData } from '../../../../shared/canvasTypes';
import { useT } from '../../../i18n';
import {
  childIdsOfGroup,
  inverseScaleForZoom,
  resolveGroupAccentStyle,
} from '../../utils/nodeVisualMath';
import { GroupTopBar } from './GroupTopBar';
import { GroupResizeHandles } from './GroupResizeHandles';
import { GroupHeader } from './GroupHeader';

function resolveGroupDimension(declared: number | undefined, measured: number | undefined, fallback: number): number {
  if (typeof declared === 'number' && declared > 0) return declared;
  return typeof measured === 'number' && measured > 0 ? measured : fallback;
}

const groupNodeLookupCache = new WeakMap<readonly { id: string }[], Map<string, any>>();
function findGroupNodeById(nodes: readonly any[], id: string) {
  let byId = groupNodeLookupCache.get(nodes);
  if (!byId) {
    byId = new Map();
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      if (node) byId.set(node.id, node);
    }
    groupNodeLookupCache.set(nodes, byId);
  }
  return byId.get(id);
}

export const GroupNode: React.FC<NodeProps> = memo(({
  id,
  data,
  selected,
  width: rawWidth,
  height: rawHeight,
}) => {
  const t = useT();
  const groupData = data as unknown as GroupNodeData;
  const title = groupData.title || t('group.defaultTitle');
  const color = typeof groupData.color === 'string' ? groupData.color : '';
  const isCollapsed = Boolean(groupData.isCollapsed);
  const minWidth = groupData.minWidth || 220;
  const minHeight = groupData.minHeight || 44;
  const accentStyle = useMemo(() => resolveGroupAccentStyle(color), [color]);

  const ungroup = useCanvasStore((state) => state.ungroup);
  const toggleGroupCollapse = useCanvasStore((state) => state.toggleGroupCollapse);
  const resizeGroup = useCanvasStore((state) => state.resizeGroup);
  const setNodes = useCanvasStore((state) => state.setNodes);
  const setSelectedElement = useCanvasStore((state) => state.setSelectedElement);
  const groupGeometry = useCanvasStore(
    useShallow((state) => {
      const current = findGroupNodeById(state.nodes, id);
      return {
        x: current?.position?.x ?? 0,
        y: current?.position?.y ?? 0,
        width: current?.width,
        height: current?.height,
      };
    }),
  );
  const groupPosition = useMemo(
    () => ({ x: groupGeometry.x, y: groupGeometry.y }),
    [groupGeometry.x, groupGeometry.y],
  );
  // The wrapper uses the declared size. A measurement prop can still reflect
  // the previous frame after a quick fold, expand or history restore.
  const width = resolveGroupDimension(groupGeometry.width, rawWidth, 400);
  const height = resolveGroupDimension(groupGeometry.height, rawHeight, 300);

  const handleRename = useCallback((newTitle: string) => {
    const cleanTitle = newTitle.trim() || t('group.defaultTitle');
    setNodes((nodes) =>
      nodes.map((node) =>
        node.id === id
          ? { ...node, data: { ...(node.data as Record<string, unknown>), title: cleanTitle } }
          : node,
      ),
    );
  }, [id, setNodes, t]);

  const handleSelectGroup = useCallback(() => {
    setSelectedElement('node', id);
    setNodes((nodes) =>
      nodes.map((node) => ({
        ...node,
        selected: node.id === id,
      })),
    );
  }, [id, setSelectedElement, setNodes]);

  const handleColorChange = useCallback(
    (newColor: string) => {
      setNodes((nodes) =>
        nodes.map((node) =>
          node.id === id
            ? { ...node, data: { ...(node.data as Record<string, unknown>), color: newColor } }
            : node,
        ),
      );
    },
    [id, setNodes],
  );

  const handleResize = useCallback(
    (newBounds: { x: number; y: number; width: number; height: number }) => {
      resizeGroup(id, newBounds);
    },
    [id, resizeGroup],
  );

  const handleExecuteGroup = useCallback(() => {
    window.dispatchEvent(
      new CustomEvent('omnimux:workflow:execute-group', {
        detail: { groupId: id, nodeIds: childIdsOfGroup(useCanvasStore.getState().nodes, id) },
      }),
    );
  }, [id]);

  const handleCreateWorkflow = useCallback(() => {
    window.dispatchEvent(
      new CustomEvent('omnimux:workflow:create-subworkflow', {
        detail: { groupId: id, groupTitle: title, nodeIds: childIdsOfGroup(useCanvasStore.getState().nodes, id) },
      }),
    );
  }, [id, title]);

  const handlePublishApp = useCallback(() => {
    window.dispatchEvent(
      new CustomEvent('omnimux:workflow:publish-app', {
        detail: { groupId: id, groupTitle: title, nodeIds: childIdsOfGroup(useCanvasStore.getState().nodes, id) },
      }),
    );
  }, [id, title]);

  const handleDeleteWorkflow = useCallback(() => {
    window.dispatchEvent(
      new CustomEvent('omnimux:workflow:delete-group', {
        detail: { groupId: id, groupTitle: title },
      }),
    );
  }, [id, title]);

  const handleUngroup = useCallback(() => {
    ungroup(id);
  }, [id, ungroup]);

  const handleLayout = useCallback(
    (layoutType: 'horizontal' | 'vertical' | 'grid') => {
      window.dispatchEvent(
        new CustomEvent('omnimux:workflow:layout-group', {
          detail: { groupId: id, layoutType },
        }),
      );
    },
    [id],
  );

  const fallbackInvScale = inverseScaleForZoom(1);

  return (
    <div
      className={`wf-group-node ${selected ? 'wf-group-node--selected' : ''} ${isCollapsed ? 'wf-group-node--collapsed' : ''}`}
      style={{
        width: `${width}px`,
        height: `${height}px`,
        ...accentStyle,
      }}
    >
      {/* 顶部标题与工具栏弹性行：名称在左，工具栏排在其右侧，彻底消除重叠 */}
      <div
        className="wf-group-top-row nodrag nopan"
        style={{
          position: 'absolute',
          top: isCollapsed ? 10 : `calc(-28px - 10px * var(--wf-inv-scale, ${fallbackInvScale}))`,
          left: 12,
          display: 'inline-flex',
          alignItems: 'center',
          gap: 8,
          zIndex: 10,
          transform: `scale(var(--wf-inv-scale, ${fallbackInvScale}))`,
          transformOrigin: 'bottom left',
          pointerEvents: 'none',
        }}
      >
        <GroupHeader
          groupId={id}
          title={title}
          isCollapsed={isCollapsed}
          selected={selected}
          color={color}
          onToggleCollapse={() => toggleGroupCollapse(id)}
          onUngroup={handleUngroup}
          onRename={handleRename}
          onSelect={handleSelectGroup}
        />
        {selected && (
          <GroupTopBar
            groupId={id}
            groupColor={color}
            isCollapsed={isCollapsed}
            onExecuteGroup={handleExecuteGroup}
            onCreateWorkflow={handleCreateWorkflow}
            onPublishApp={handlePublishApp}
            onUngroup={handleUngroup}
            onDeleteWorkflow={handleDeleteWorkflow}
            onColorChange={handleColorChange}
          />
        )}
      </div>

      {selected && !isCollapsed && (
        <GroupResizeHandles
          bounds={{ x: groupPosition.x, y: groupPosition.y, width, height }}
          minAllowed={{ minWidth, minHeight }}
          color={color}
          onResize={handleResize}
        />
      )}
    </div>
  );
});

GroupNode.displayName = 'GroupNode';
