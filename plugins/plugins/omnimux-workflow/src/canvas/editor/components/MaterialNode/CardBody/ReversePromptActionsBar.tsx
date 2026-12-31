/**
 * ReversePromptActionsBar — compact top action strip on completed
 * `image_reverse_prompt` text cards providing one-click copy and downstream
 * image creation (`autoRun: false`, source text node untouched).
 */

import React, { useEffect, useRef, useState } from 'react';
import { Check, Copy, ImagePlus } from 'lucide-react';
import {
  IMAGE_TOOL_DEFAULT_WIDTH,
  createImageProvenanceEdge,
  findNextDownstreamSlot,
} from '../../../../../shared/imageTools/derivedNodeLayout.ts';
import type { ImageToolGraphNode } from '../../../../../shared/imageTools/types.ts';
import { useT } from '../../../../i18n';
import { useCanvasStore } from '../../../../store/canvasStore';
import { toast } from '../../../../ui';
import { buildParentGroupExpansionPatch } from '../../../utils/planVideoExtractionDownstream.ts';
import { stopToolbarNativeEvent } from '../../toolbarPointerGuard';

export const REVERSE_PROMPT_CONTINUE_ORIGIN = 'image_reverse_prompt_continue';

export interface ReversePromptActionsBarProps {
  sourceNodeId: string;
  promptText: string;
  sourceLabel?: string;
  workspaceId?: string | null;
  onNodeCreated?: (targetNodeId: string) => void;
}

export const ReversePromptActionsBar: React.FC<ReversePromptActionsBarProps> = ({
  sourceNodeId,
  promptText,
  sourceLabel,
  workspaceId,
  onNodeCreated,
}) => {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const handleCopy = async () => {
    const trimmed = promptText.trim();
    if (!trimmed) return;
    try {
      if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
        toast.error(t('imgTool.reversePrompt.copyFailed'));
        return;
      }
      await navigator.clipboard.writeText(trimmed);
      if (!mountedRef.current) return;
      setCopied(true);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        if (mountedRef.current) setCopied(false);
      }, 1800);
    } catch {
      if (mountedRef.current) toast.error(t('imgTool.reversePrompt.copyFailed'));
    }
  };

  const handleContinueImage = () => {
    const trimmed = promptText.trim();
    if (!trimmed) return;
    const store = useCanvasStore.getState();
    const source = store.nodes.find((n) => n.id === sourceNodeId) as ImageToolGraphNode | undefined;
    if (!source) {
      toast.error(t('imgTool.reversePrompt.createImageFailed'));
      return;
    }
    const sourceWidth = Number((source.data as Record<string, unknown> | undefined)?.nodeWidth) || IMAGE_TOOL_DEFAULT_WIDTH;
    const targetNodeId = `node_rev_img_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const position = findNextDownstreamSlot({
      sourceNodeId,
      sourcePosition: source.position ?? { x: 0, y: 0 },
      sourceNodeWidth: sourceWidth,
      parentGroupId: source.parentId,
      estimatedHeight: IMAGE_TOOL_DEFAULT_WIDTH,
      nodeWidth: IMAGE_TOOL_DEFAULT_WIDTH,
      currentNodes: store.nodes as unknown as ImageToolGraphNode[],
    });
    const baseLabel = sourceLabel?.trim() || t('imgTool.reversePrompt.title');
    const provenanceEdge = createImageProvenanceEdge(sourceNodeId, targetNodeId);
    const newNode: ImageToolGraphNode = {
      id: targetNodeId,
      type: 'material',
      position,
      selected: true,
      ...(source.parentId ? { parentId: source.parentId, extent: 'parent' as const } : {}),
      data: {
        label: `${baseLabel} ${t('imgTool.reversePrompt.continueSuffix')}`,
        materialType: 'image',
        nodeKind: 'generate',
        tool: 'text-to-image',
        selectedTool: 'text-to-image',
        prompt: trimmed,
        status: 'empty',
        executionStatus: 'idle',
        origin: REVERSE_PROMPT_CONTINUE_ORIGIN,
        sourceTextNodeId: sourceNodeId,
        inputBindingVersion: 1,
        slotBindings: {},
        // Keep the visual lineage arrow while excluding the source text edge
        // from prompt composition so the copied prompt is never duplicated.
        slotStandbyEdgeIds: [provenanceEdge.id],
        nodeWidth: IMAGE_TOOL_DEFAULT_WIDTH,
        nodeHeight: IMAGE_TOOL_DEFAULT_WIDTH,
        ...(workspaceId ? { __workspaceId: workspaceId } : {}),
        params: {},
      },
    };
    const groupPatch = source.parentId
      ? buildParentGroupExpansionPatch(store.nodes as never[], source.parentId, [newNode as never], [])
      : null;
    const applied = store.applyCanvasInputMutation(
      {
        addNodes: [newNode] as never[],
        addEdges: [provenanceEdge] as never[],
        nodePatches: (groupPatch ? [groupPatch] : []) as never[],
      },
      { undoStep: true },
    );
    if (applied.status !== 'allowed') {
      toast.error(t('imgTool.reversePrompt.createImageFailed'));
      return;
    }
    store.setNodes((nodes) => nodes.map((n) => ({ ...n, selected: n.id === targetNodeId })));
    store.setSelectedElement('node', targetNodeId);
    onNodeCreated?.(targetNodeId);
  };

  return (
    <div
      className="wf-rev-prompt-actions nodrag nowheel nopan"
      data-reverse-prompt-actions="true"
      onPointerDown={stopToolbarNativeEvent}
      onMouseDown={stopToolbarNativeEvent}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        className="wf-rev-prompt-actions__btn wf-rev-prompt-actions__btn--primary"
        data-reverse-prompt-continue="true"
        onClick={handleContinueImage}
      >
        <ImagePlus size={12} aria-hidden="true" />
        <span>{t('imgTool.reversePrompt.continueCreate')}</span>
      </button>
      <button
        type="button"
        className="wf-rev-prompt-actions__btn"
        data-reverse-prompt-copy="true"
        onClick={() => { void handleCopy(); }}
      >
        {copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
        <span>{copied ? t('imgTool.reversePrompt.copied') : t('imgTool.reversePrompt.copy')}</span>
      </button>
    </div>
  );
};

export default ReversePromptActionsBar;
