/**
 * DAG 拓扑分层整理算法（纯函数，无 React 依赖）。
 *
 * 规则：
 * 1. 仅重排可见顶层节点（`!node.parentId && !node.hidden`）；组容器（`type === 'group'`）
 *    作为一个整体平移，其子节点相对坐标保持不变。
 * 2. 跨组连线自动提升到两端所属可见顶层祖先节点，忽略自环与重复边。
 * 3. 连通分量按 Kahn 拓扑最长路径分层（左 → 右），同层按上游重心 Y 排序以减少连线交叉，
 *    并严格考虑 `resolveNodeDimensions` 的真实宽高与外挂标题栏 `headerOffset`，保证零重叠。
 * 4. 孤立节点收纳在连通分量下方的紧凑网格区；无边时整图等价于网格紧凑对齐。
 */

import type { Edge } from '@xyflow/react';
import {
  planAlignLayout,
  projectGroupDimensions,
  resolveNodeDimensions,
  type NodeSpatialInfo,
} from './nodeVisualMath.ts';

export interface DagTidyLayoutOptions {
  colGap?: number;
  rowGap?: number;
}

export type DagLayoutNode = NodeSpatialInfo & {
  id: string;
  parentId?: string;
  hidden?: boolean;
};

interface TopLevelGeometry {
  id: string;
  width: number;
  height: number;
  headerOffset: number;
  origX: number;
  origY: number;
}

function buildTopLevelResolver(nodes: readonly DagLayoutNode[]): Map<string, string> {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const cache = new Map<string, string>();

  for (const node of nodes) {
    let curr: DagLayoutNode | undefined = node;
    const seen = new Set<string>();
    while (curr?.parentId && !seen.has(curr.id)) {
      seen.add(curr.id);
      const parent = byId.get(curr.parentId);
      if (!parent) break;
      curr = parent;
    }
    if (curr && !curr.parentId && !curr.hidden) {
      cache.set(node.id, curr.id);
    }
  }
  return cache;
}

/**
 * 打破残留环（仅防异常脏图）：按当前 X→Y 顺序优先，把回边方向跳过分层。
 */
function buildAcyclicLayers(
  compIds: readonly string[],
  adj: ReadonlyMap<string, Set<string>>,
  geomMap: ReadonlyMap<string, TopLevelGeometry>,
): Map<string, number> {
  const compSet = new Set(compIds);
  const sortedIds = [...compIds].sort((a, b) => {
    const ga = geomMap.get(a)!;
    const gb = geomMap.get(b)!;
    return ga.origX - gb.origX || ga.origY - gb.origY || a.localeCompare(b);
  });

  // Kahn topological sort with greedy cycle breaking
  const inDegree = new Map<string, number>();
  const dagSucc = new Map<string, string[]>();
  const dagPred = new Map<string, string[]>();
  for (const id of sortedIds) {
    inDegree.set(id, 0);
    dagSucc.set(id, []);
    dagPred.set(id, []);
  }
  for (const u of sortedIds) {
    for (const v of adj.get(u) ?? []) {
      if (!compSet.has(v) || u === v) continue;
      dagSucc.get(u)!.push(v);
      dagPred.get(v)!.push(u);
      inDegree.set(v, (inDegree.get(v) ?? 0) + 1);
    }
  }

  const remaining = new Set(sortedIds);
  const topoOrder: string[] = [];
  const droppedBackEdges = new Set<string>();

  while (remaining.size > 0) {
    const ready = sortedIds.filter((id) => remaining.has(id) && (inDegree.get(id) ?? 0) === 0);
    if (ready.length > 0) {
      for (const id of ready) {
        remaining.delete(id);
        topoOrder.push(id);
        for (const v of dagSucc.get(id) ?? []) {
          inDegree.set(v, Math.max(0, (inDegree.get(v) ?? 0) - 1));
        }
      }
    } else {
      // Break cycle at the node with smallest inDegree (tie-break: origX, origY)
      const fallback = sortedIds
        .filter((id) => remaining.has(id))
        .sort((a, b) => (inDegree.get(a) ?? 0) - (inDegree.get(b) ?? 0))[0]!;
      for (const pred of dagPred.get(fallback) ?? []) {
        if (remaining.has(pred)) {
          droppedBackEdges.add(`${pred}->${fallback}`);
        }
      }
      remaining.delete(fallback);
      topoOrder.push(fallback);
      for (const v of dagSucc.get(fallback) ?? []) {
        inDegree.set(v, Math.max(0, (inDegree.get(v) ?? 0) - 1));
      }
    }
  }

  const layer = new Map<string, number>();
  for (const id of topoOrder) {
    let best = 0;
    for (const p of dagPred.get(id) ?? []) {
      if (droppedBackEdges.has(`${p}->${id}`)) continue;
      best = Math.max(best, (layer.get(p) ?? 0) + 1);
    }
    layer.set(id, best);
  }
  return layer;
}

export function planDagTidyLayout<T extends DagLayoutNode>(
  nodes: readonly T[],
  edges: readonly Pick<Edge, 'source' | 'target'>[],
  options?: DagTidyLayoutOptions,
): T[] {
  const colGap = typeof options?.colGap === 'number' && options.colGap >= 0 ? options.colGap : 96;
  const rowGap = typeof options?.rowGap === 'number' && options.rowGap >= 0 ? options.rowGap : 48;

  const topLevelNodes = nodes.filter((n) => !n.parentId && !n.hidden);
  if (topLevelNodes.length < 2) return [...nodes];

  const topLevelSet = new Set(topLevelNodes.map((n) => n.id));
  const ancestorOf = buildTopLevelResolver(nodes);

  const geomMap = new Map<string, TopLevelGeometry>();
  for (const node of topLevelNodes) {
    const normalized = node.type === 'group' ? projectGroupDimensions(node) : node;
    const dims = resolveNodeDimensions(normalized);
    geomMap.set(node.id, {
      id: node.id,
      width: dims.width,
      height: dims.height,
      headerOffset: dims.headerOffset,
      origX: Number.isFinite(node.position?.x) ? node.position.x : 0,
      origY: Number.isFinite(node.position?.y) ? node.position.y : 0,
    });
  }

  const adj = new Map<string, Set<string>>();
  const undir = new Map<string, Set<string>>();
  const preds = new Map<string, Set<string>>();
  for (const id of topLevelSet) {
    adj.set(id, new Set());
    undir.set(id, new Set());
    preds.set(id, new Set());
  }

  let edgeCount = 0;
  for (const edge of edges) {
    const u = ancestorOf.get(edge.source);
    const v = ancestorOf.get(edge.target);
    if (!u || !v || u === v) continue;
    if (!adj.get(u)!.has(v)) {
      adj.get(u)!.add(v);
      preds.get(v)!.add(u);
      undir.get(u)!.add(v);
      undir.get(v)!.add(u);
      edgeCount += 1;
    }
  }

  if (edgeCount === 0) {
    const arranged = planAlignLayout([...topLevelNodes], 'grid', { gap: rowGap });
    const posById = new Map(arranged.map((n) => [n.id, n.position]));
    return nodes.map((n) => (posById.has(n.id) ? { ...n, position: posById.get(n.id)! } : n));
  }

  // Partition connected components (with >= 1 edge) vs isolated nodes
  const visited = new Set<string>();
  const connectedComponents: string[][] = [];
  const isolatedNodes: T[] = [];

  for (const node of topLevelNodes) {
    if (visited.has(node.id)) continue;
    if (undir.get(node.id)!.size === 0) {
      visited.add(node.id);
      isolatedNodes.push(node);
      continue;
    }
    const queue = [node.id];
    const comp: string[] = [];
    visited.add(node.id);
    while (queue.length > 0) {
      const curr = queue.shift()!;
      comp.push(curr);
      for (const next of undir.get(curr)!) {
        if (!visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
    }
    connectedComponents.push(comp);
  }

  // Order components top-to-bottom by their current minimum top-Y (then min-X)
  connectedComponents.sort((a, b) => {
    const aMinY = Math.min(...a.map((id) => geomMap.get(id)!.origY - geomMap.get(id)!.headerOffset));
    const bMinY = Math.min(...b.map((id) => geomMap.get(id)!.origY - geomMap.get(id)!.headerOffset));
    if (Math.abs(aMinY - bMinY) > 1) return aMinY - bMinY;
    const aMinX = Math.min(...a.map((id) => geomMap.get(id)!.origX));
    const bMinX = Math.min(...b.map((id) => geomMap.get(id)!.origX));
    return aMinX - bMinX;
  });

  const anchorLeftX = Math.min(...topLevelNodes.map((n) => geomMap.get(n.id)!.origX));
  let cursorTopY = Math.min(
    ...topLevelNodes.map((n) => geomMap.get(n.id)!.origY - geomMap.get(n.id)!.headerOffset),
  );

  const nextPosById = new Map<string, { x: number; y: number }>();

  for (const comp of connectedComponents) {
    const layersMap = buildAcyclicLayers(comp, adj, geomMap);
    const maxLayer = Math.max(...comp.map((id) => layersMap.get(id) ?? 0));
    const buckets: string[][] = Array.from({ length: maxLayer + 1 }, () => []);
    for (const id of comp) {
      buckets[layersMap.get(id) ?? 0]!.push(id);
    }

    // Order layer 0 by original Y; subsequent layers by upstream barycenter Y
    const assignedCenterY = new Map<string, number>();
    buckets[0]!.sort((a, b) => {
      const ga = geomMap.get(a)!;
      const gb = geomMap.get(b)!;
      return ga.origY - gb.origY || a.localeCompare(b);
    });

    const colWidths = buckets.map((bucket) =>
      Math.max(...bucket.map((id) => geomMap.get(id)!.width)),
    );
    const colStartX: number[] = [];
    let curX = anchorLeftX;
    for (let l = 0; l < buckets.length; l += 1) {
      colStartX.push(curX);
      curX += (colWidths[l] ?? 0) + colGap;
    }

    let compMaxBottom = cursorTopY;
    for (let l = 0; l < buckets.length; l += 1) {
      const bucket = buckets[l]!;
      if (l > 0) {
        bucket.sort((a, b) => {
          const predsA = [...preds.get(a)!].filter((p) => assignedCenterY.has(p));
          const predsB = [...preds.get(b)!].filter((p) => assignedCenterY.has(p));
          const baryA = predsA.length > 0
            ? predsA.reduce((sum, p) => sum + assignedCenterY.get(p)!, 0) / predsA.length
            : geomMap.get(a)!.origY;
          const baryB = predsB.length > 0
            ? predsB.reduce((sum, p) => sum + assignedCenterY.get(p)!, 0) / predsB.length
            : geomMap.get(b)!.origY;
          if (Math.abs(baryA - baryB) > 0.5) return baryA - baryB;
          return geomMap.get(a)!.origY - geomMap.get(b)!.origY || a.localeCompare(b);
        });
      }

      // Compute layer stack top-to-bottom starting from cursorTopY (or centered to upstream barycenter if single node)
      let layerTopY = cursorTopY;
      for (const id of bucket) {
        const g = geomMap.get(id)!;
        const upstreamCenters = [...preds.get(id)!]
          .filter((p) => assignedCenterY.has(p))
          .map((p) => assignedCenterY.get(p)!);
        let targetY = layerTopY + g.headerOffset;
        if (upstreamCenters.length > 0) {
          const avgCenter = upstreamCenters.reduce((sum, c) => sum + c, 0) / upstreamCenters.length;
          const idealY = avgCenter - g.height / 2;
          if (idealY - g.headerOffset > layerTopY) {
            targetY = Math.round(idealY);
          }
        }
        const x = colStartX[l]!;
        const y = targetY;
        nextPosById.set(id, { x, y });
        assignedCenterY.set(id, y + g.height / 2);
        layerTopY = y + g.height + rowGap;
        if (y + g.height > compMaxBottom) {
          compMaxBottom = y + g.height;
        }
      }
    }

    cursorTopY = compMaxBottom + Math.round(rowGap * 1.5);
  }

  if (isolatedNodes.length === 1) {
    const only = isolatedNodes[0]!;
    const g = geomMap.get(only.id)!;
    nextPosById.set(only.id, { x: anchorLeftX, y: cursorTopY + g.headerOffset });
  } else if (isolatedNodes.length >= 2) {
    const prepared = isolatedNodes.map((n, index) => ({
      ...n,
      position: { x: anchorLeftX + (index % 3) * 100, y: cursorTopY + Math.floor(index / 3) * 100 },
    }));
    const arranged = planAlignLayout(prepared, 'grid', { gap: rowGap });
    const minIsoTopY = Math.min(
      ...arranged.map((n) => n.position.y - geomMap.get(n.id)!.headerOffset),
    );
    const minIsoLeftX = Math.min(...arranged.map((n) => n.position.x));
    const shiftX = anchorLeftX - minIsoLeftX;
    const shiftY = cursorTopY - minIsoTopY;
    for (const n of arranged) {
      nextPosById.set(n.id, {
        x: n.position.x + shiftX,
        y: n.position.y + shiftY,
      });
    }
  }

  return nodes.map((n) => (nextPosById.has(n.id) ? { ...n, position: nextPosById.get(n.id)! } : n));
}
