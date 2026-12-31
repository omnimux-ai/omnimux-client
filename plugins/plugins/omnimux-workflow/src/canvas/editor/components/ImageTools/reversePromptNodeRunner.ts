import { reversePromptImage } from '../../../bridge/apiClient.ts';
import { useCanvasStore } from '../../../store/canvasStore';
import { buildParentGroupExpansionPatch } from '../../utils/planVideoExtractionDownstream.ts';
import {
  createImageProvenanceEdge,
  findNextDownstreamSlot,
  IMAGE_TOOL_DEFAULT_WIDTH,
} from '../../../../shared/imageTools/derivedNodeLayout.ts';
import { formatReversePromptNodeText } from '../../../../shared/imageTools/reversePromptContract.ts';
import type { ImageToolGraphNode } from '../../../../shared/imageTools/types.ts';

export const IMAGE_REVERSE_PROMPT_ORIGIN = 'image_reverse_prompt';
const REVERSE_PROMPT_ORIGIN = IMAGE_REVERSE_PROMPT_ORIGIN;
const TEXT_NODE_DEFAULT_WIDTH = 350;
const TEXT_NODE_DEFAULT_HEIGHT = 220;

/**
 * Provision a downstream text material node immediately (running state, source
 * image node untouched), invoke the Host reverse-prompt route backed by Hub
 * `headlessSkill`, and settle the text node with the structured prompt or a
 * recoverable error state.
 */
export async function runImageReversePromptTool(input: {
  sourceNodeId: string;
  workspaceId: string;
  imagePath: string;
  sourceLabel?: string;
  nodeLabel: string;
  runningMessage: string;
  locale: 'zh' | 'en';
  fallbackError: string;
  onError: (message: string) => void;
}): Promise<string | null> {
  const store = useCanvasStore.getState();
  const source = store.nodes.find((n) => n.id === input.sourceNodeId) as ImageToolGraphNode | undefined;
  if (!source) return null;

  const sourceWidth = Number((source.data as Record<string, unknown> | undefined)?.nodeWidth) || IMAGE_TOOL_DEFAULT_WIDTH;
  const targetNodeId = `node_rev_prompt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const position = findNextDownstreamSlot({
    sourceNodeId: input.sourceNodeId,
    sourcePosition: source.position ?? { x: 0, y: 0 },
    sourceNodeWidth: sourceWidth,
    parentGroupId: source.parentId,
    estimatedHeight: TEXT_NODE_DEFAULT_HEIGHT,
    nodeWidth: TEXT_NODE_DEFAULT_WIDTH,
    currentNodes: store.nodes as unknown as ImageToolGraphNode[],
  });

  const newNode: ImageToolGraphNode = {
    id: targetNodeId,
    type: 'material',
    position,
    selected: true,
    ...(source.parentId ? { parentId: source.parentId, extent: 'parent' as const } : {}),
    data: {
      materialType: 'text',
      selectedTool: 'text-editor',
      nodeKind: 'import',
      origin: REVERSE_PROMPT_ORIGIN,
      sourceImageNodeId: input.sourceNodeId,
      label: input.nodeLabel,
      status: 'generating',
      executionStatus: 'running',
      executionError: undefined,
      executionProgressMessage: input.runningMessage,
      content: '',
      nodeWidth: TEXT_NODE_DEFAULT_WIDTH,
      params: {},
    },
  };

  const groupPatch = source.parentId
    ? buildParentGroupExpansionPatch(store.nodes as never[], source.parentId, [newNode as never], [])
    : null;

  store.applyCanvasInputMutation(
    {
      addNodes: [newNode] as never[],
      addEdges: [createImageProvenanceEdge(input.sourceNodeId, targetNodeId)] as never[],
      nodePatches: (groupPatch ? [groupPatch] : []) as never[],
    },
    { undoStep: true },
  );
  useCanvasStore.getState().setNodes((nodes) => nodes.map((n) => ({ ...n, selected: n.id === targetNodeId })));
  useCanvasStore.getState().setSelectedElement('node', targetNodeId);

  const hasTargetNode = () => useCanvasStore.getState().nodes.some((n) => n.id === targetNodeId);

  const settleError = (message: string) => {
    if (!hasTargetNode()) return;
    useCanvasStore.getState().applyCanvasInputMutation({
      nodePatches: [{
        nodeId: targetNodeId,
        data: {
          status: 'failed',
          executionStatus: 'error',
          executionError: message,
          executionProgressMessage: undefined,
        },
      }] as never[],
    });
    input.onError(message);
  };

  try {
    const res = await reversePromptImage(input.workspaceId, {
      nodeId: input.sourceNodeId,
      imagePath: input.imagePath,
      title: input.sourceLabel,
      locale: input.locale,
    });
    if (!hasTargetNode()) return null;
    if (!res.ok) {
      settleError(res.body?.message || res.body?.error || input.fallbackError);
      return null;
    }
    const payload = res.body;
    const prompt = payload?.data?.prompt ?? payload?.prompt ?? '';
    if (!prompt.trim()) {
      settleError(payload?.message || input.fallbackError);
      return null;
    }
    const formatted = formatReversePromptNodeText({
      prompt: prompt.trim(),
      subject: payload?.data?.subject ?? payload?.subject ?? '',
      composition: payload?.data?.composition ?? payload?.composition ?? '',
      lighting: payload?.data?.lighting ?? payload?.lighting ?? '',
      styleTags: payload?.data?.styleTags ?? payload?.styleTags ?? [],
      negativeHints: payload?.data?.negativeHints ?? payload?.negativeHints ?? '',
    }, input.locale);
    useCanvasStore.getState().applyCanvasInputMutation({
      nodePatches: [{
        nodeId: targetNodeId,
        data: {
          content: formatted,
          status: 'ready',
          executionStatus: 'completed',
          executionError: undefined,
          executionProgressMessage: undefined,
          origin: REVERSE_PROMPT_ORIGIN,
          ...(payload?.data?.model ?? payload?.model ? { reversePromptModel: payload?.data?.model ?? payload?.model } : {}),
        },
      }] as never[],
    });
    return targetNodeId;
  } catch (error) {
    const message = error instanceof Error && error.message ? error.message : input.fallbackError;
    settleError(message);
    return null;
  }
}
