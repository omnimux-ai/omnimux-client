/**
 * 工作流拓扑结构归一化与节点判定（Host 与 Client 共享单一真源）。
 */

export interface PresetWorkflowNode {
  id: string;
  type?: string;
  position?: { x: number; y: number };
  width?: number;
  height?: number;
  parentId?: string;
  extent?: string;
  selected?: boolean;
  style?: Record<string, unknown>;
  data?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface PresetWorkflowEdge {
  id?: string;
  source: string;
  sourceHandle?: string | null;
  target: string;
  targetHandle?: string | null;
  label?: string;
  type?: string;
  data?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface PresetWorkflowDefinition {
  name: string;
  nodes: PresetWorkflowNode[];
  edges: PresetWorkflowEdge[];
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

/**
 * 对工作流节点和连线进行防御性自愈归一化，修复历史遗留与第三方不合规的 Handle 与模型层级配置。
 */
export function normalizeWorkflowTopology<
  N = PresetWorkflowNode,
  E = PresetWorkflowEdge,
>(
  rawNodes: N[] = [],
  rawEdges: E[] = [],
): { nodes: N[]; edges: E[] } {
  const nodes = Array.isArray(rawNodes)
    ? rawNodes.map((node) => {
        if (!isPlainRecord(node)) return node;
        const data = node.data;
        if (!isPlainRecord(data)) return node;

        let nextData: Record<string, unknown> = data;
        let mutated = false;

        // 1. 若 node.data.model 存在且 node.data.params?.model 缺失，自动补全 params.model
        if (
          data.model &&
          (!isPlainRecord(data.params) || !data.params.model)
        ) {
          const safeParams = isPlainRecord(data.params) ? data.params : {};
          nextData = {
            ...nextData,
            params: {
              ...safeParams,
              model: data.model,
            },
          };
          mutated = true;
        }

        // 2. 卡槽节点判定：与宿主 executionBridge / prepareExecutionSlotGraph 保持一致
        const looksLikeSlot = Boolean(
          data.isSlot ||
          data.slotRole ||
          (typeof node.id === 'string' && node.id.startsWith('node-slot-')) ||
          data.tool === 'import-image' ||
          data.tool === 'import-video' ||
          data.tool === 'prompt-template',
        );
        if (looksLikeSlot) {
          if (
            nextData.nodeKind !== 'import' ||
            nextData.selectedTool !== 'import' ||
            nextData.status !== 'completed'
          ) {
            nextData = {
              ...nextData,
              nodeKind: 'import',
              selectedTool: 'import',
              status: 'completed',
            };
            mutated = true;
          }
        }

        return (mutated ? { ...node, data: nextData } : node) as N;
      })
    : [];

  const edges = Array.isArray(rawEdges)
    ? rawEdges.map((edge) => {
        if (!isPlainRecord(edge)) return edge;

        let mutated = false;
        let sourceHandle = edge.sourceHandle;
        let targetHandle = edge.targetHandle;
        const rawEdgeData = edge.data;
        const hasPlainData = isPlainRecord(rawEdgeData);
        let data: Record<string, unknown> | undefined = hasPlainData
          ? { ...rawEdgeData }
          : undefined;

        // 1. 自动补齐缺失的 sourceHandle: 'out'
        if (!sourceHandle) {
          sourceHandle = 'out';
          mutated = true;
        }

        // 2. 连线自愈语义：targetHandle 统一为物理句柄 'in'
        if (targetHandle !== 'in') {
          const oldTargetHandle = targetHandle;
          const KNOWN_SLOTS = ['first_frame', 'end_frame', 'reference'];
          if (!data?.targetSlot) {
            if (oldTargetHandle === 'image') {
              data = {
                ...(data || {}),
                targetSlot: 'first_frame',
              };
            } else if (
              typeof oldTargetHandle === 'string' &&
              KNOWN_SLOTS.includes(oldTargetHandle)
            ) {
              data = {
                ...(data || {}),
                targetSlot: oldTargetHandle,
              };
            }
          }
          targetHandle = 'in';
          mutated = true;
        }

        if (rawEdgeData !== undefined && !hasPlainData) {
          mutated = true;
        }

        if (!mutated) return edge;

        const nextEdge: Record<string, unknown> = {
          ...edge,
          sourceHandle,
          targetHandle,
        };
        if (data !== undefined) {
          nextEdge.data = data;
        } else if (rawEdgeData !== undefined) {
          delete nextEdge.data;
        }
        return nextEdge as E;
      })
    : [];

  return { nodes, edges };
}
