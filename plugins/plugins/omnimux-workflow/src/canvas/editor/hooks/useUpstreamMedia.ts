import { useCallback, useRef } from 'react';
import type { Edge, Node } from '@xyflow/react';
import { useCanvasStore } from '../../store/canvasStore';
import type { MaterialNodeData } from '../../types/materialNode';
import { readNodeInputSource, type InputAvailability } from '../../../shared/graph/nodeInputSource.ts';
import { canvasResourceDisplayName } from '../utils/resourcePickerPolicy.ts';
import { useT } from '../../i18n';
import {
  type UpstreamMediaSnapshot,
} from '../../../shared/validation/operationUi.ts';
import { readExplicitTargetSlot } from '../../../shared/validation/compatKernel.ts';

export interface UpstreamMediaItem {
  nodeId: string;
  availability: InputAvailability;
  availabilityMessage?: string;
  outputId?: string;
  label: string;
  materialType: import('../../../shared/canvasTypes.ts').MaterialType;
  url?: string;
  hasMedia: boolean;
  textContent?: string;
  /** Raw UTF-8 text of an upstream JSON document; absent for other materials. */
  documentText?: string;
  /** Canonical MIME; undefined when unknown (never invent). */
  mimeType?: string;
  declaredExtension?: string;
  ordinal?: number;
  /** Canonical byte size; undefined when unknown. */
  sizeBytes?: number;
  /** Canonical duration seconds; undefined when unknown. */
  durationSec?: number;
  /** Edge id feeding this upstream (when known). */
  edgeId?: string;
  role?: string;
  targetSlot?: string;
}

const EMPTY_EDGES: readonly Edge[] = [];
const EMPTY_UPSTREAM_ITEMS: UpstreamMediaItem[] = Object.freeze([] as UpstreamMediaItem[]) as unknown as UpstreamMediaItem[];

const inboundEdgesIndexCache = new WeakMap<readonly Edge[], Map<string, readonly Edge[]>>();
function getInboundEdgesMap(edges: readonly Edge[]): Map<string, readonly Edge[]> {
  let cached = inboundEdgesIndexCache.get(edges);
  if (cached) return cached;
  cached = new Map();
  for (let i = 0; i < edges.length; i++) {
    const edge = edges[i];
    if (!edge) continue;
    let list = cached.get(edge.target) as Edge[] | undefined;
    if (!list) {
      list = [];
      cached.set(edge.target, list);
    }
    list.push(edge);
  }
  inboundEdgesIndexCache.set(edges, cached);
  return cached;
}

const nodeByIdIndexCache = new WeakMap<readonly Node[], Map<string, Node>>();
function getNodeByIdMap(nodes: readonly Node[]): Map<string, Node> {
  let cached = nodeByIdIndexCache.get(nodes);
  if (cached) return cached;
  cached = new Map();
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (node) cached.set(node.id, node);
  }
  nodeByIdIndexCache.set(nodes, cached);
  return cached;
}

interface UpstreamCacheEntry {
  nodeId: string;
  t: (key: any) => string;
  edges: readonly Edge[];
  srcIds: Array<string | undefined>;
  srcTypes: Array<string | undefined>;
  srcData: Array<unknown>;
  items: UpstreamMediaItem[];
}

export function useUpstreamMedia(nodeId: string): UpstreamMediaItem[] {
  const t = useT();
  const cacheRef = useRef<UpstreamCacheEntry | null>(null);

  const selector = useCallback(
    (state: { nodes: Node[]; edges: Edge[] }): UpstreamMediaItem[] => {
      if (!nodeId || !state.edges || !state.nodes) {
        cacheRef.current = null;
        return EMPTY_UPSTREAM_ITEMS;
      }
      const inbound = getInboundEdgesMap(state.edges).get(nodeId) ?? EMPTY_EDGES;
      if (inbound.length === 0) {
        cacheRef.current = null;
        return EMPTY_UPSTREAM_ITEMS;
      }
      const nodeMap = getNodeByIdMap(state.nodes);
      const prev = cacheRef.current;
      if (
        prev &&
        prev.nodeId === nodeId &&
        prev.t === t &&
        prev.edges.length === inbound.length
      ) {
        let unchanged = true;
        for (let i = 0; i < inbound.length; i++) {
          const edge = inbound[i]!;
          const srcNode = nodeMap.get(edge.source);
          if (
            prev.edges[i] !== edge ||
            prev.srcIds[i] !== srcNode?.id ||
            prev.srcTypes[i] !== srcNode?.type ||
            prev.srcData[i] !== srcNode?.data
          ) {
            unchanged = false;
            break;
          }
        }
        if (unchanged) return prev.items;
      }

      const srcIds: Array<string | undefined> = [];
      const srcTypes: Array<string | undefined> = [];
      const srcData: Array<unknown> = [];
      const items: UpstreamMediaItem[] = [];

      for (let ordinal = 0; ordinal < inbound.length; ordinal++) {
        const edge = inbound[ordinal]!;
        const node = nodeMap.get(edge.source);
        srcIds.push(node?.id);
        srcTypes.push(node?.type);
        srcData.push(node?.data);
        if (!node) continue;

        const data = (node.data || {}) as unknown as MaterialNodeData;
        const source = readNodeInputSource(node);
        const asset = source.output.mediaAssets?.[0];
        const url = asset?.url;
        const textContent = source.output.text;
        const documentText = source.output.documentText;
        const hasMedia = source.availability === 'ready';
        const displayName = canvasResourceDisplayName(node, source);
        const { mimeType, declaredExtension, sizeBytes, durationSec } = source.metadata ?? {};
        const edgeData = (edge.data ?? {}) as Record<string, unknown>;
        const binding = edgeData.slotBinding as { role?: string; mirror?: boolean } | undefined;
        const role = typeof edgeData.role === 'string' ? edgeData.role.trim()
          : binding?.mirror === true ? undefined : binding?.role;
        const targetSlot = readExplicitTargetSlot(edgeData, edge.targetHandle);

        items.push({
          nodeId: node.id,
          availability: source.availability,
          availabilityMessage: source.message,
          outputId: source.outputId,
          label: ['text', 'image', 'video', 'audio', 'document'].includes(source.materialType)
            ? (displayName.titleKey ? t(displayName.titleKey as any) : displayName.title) : data.label || node.id,
          materialType: source.materialType as UpstreamMediaItem['materialType'],
          url,
          hasMedia,
          textContent,
          ...(documentText !== undefined ? { documentText } : {}),
          ...(mimeType ? { mimeType } : {}),
          ...(declaredExtension ? { declaredExtension } : {}),
          ordinal,
          ...(sizeBytes !== undefined ? { sizeBytes } : {}),
          ...(durationSec !== undefined ? { durationSec } : {}),
          edgeId: edge.id,
          ...(role ? { role } : {}),
          ...(targetSlot ? { targetSlot } : {}),
        });
      }

      cacheRef.current = { nodeId, t, edges: inbound, srcIds, srcTypes, srcData, items };
      return items;
    },
    [nodeId, t],
  );

  return useCanvasStore(selector);
}

/** Project UpstreamMediaItem[] into the fingerprint snapshot shape. */
export function toUpstreamSnapshots(items: UpstreamMediaItem[]): UpstreamMediaSnapshot[] {
  return items.map((item) => ({
    nodeId: item.nodeId,
    label: item.label,
    availability: item.availability,
    availabilityMessage: item.availabilityMessage,
    outputId: item.outputId,
    url: item.url,
    materialType: item.materialType,
    textContent: item.textContent,
    documentText: item.documentText,
    mimeType: item.mimeType,
    declaredExtension: item.declaredExtension,
    ordinal: item.ordinal,
    sizeBytes: item.sizeBytes,
    durationSec: item.durationSec,
    role: item.role,
    targetSlot: item.targetSlot,
    ...(item.edgeId ? { edgeId: item.edgeId } : {}),
  }));
}
