/**
 * VideoElementReplaceOriginPanel — originPanelRegistry adapter bridging the
 * pure `VideoElementReplaceConfigPanel` to live canvas reference-image
 * candidates, catalog models, and multi-edge syncing.
 */

import React from 'react';
import { useCanvasRuntime } from '../../CanvasRuntimeContext';
import { useCanvasStore } from '../../../store/canvasStore';
import { useT } from '../../../i18n';
import {
  DEFAULT_ORIGIN_PANEL_SHELL_WIDTH,
  registerOriginConfigPanel,
  type OriginConfigPanelProps,
} from '../MaterialNode/ConfigPanel/originPanelRegistry';
import { useVideoElementReplaceAction } from '../../hooks/useVideoElementReplaceAction';
import {
  VIDEO_ELEMENT_REPLACE_ORIGIN,
  VIDEO_MOTION_TRANSFER_ORIGIN,
} from '../../utils/planVideoElementReplaceDownstream.ts';
import { VideoElementReplaceConfigPanel } from './VideoElementReplaceConfigPanel';

export const VideoElementReplaceOriginPanel: React.FC<OriginConfigPanelProps> = ({
  nodeId,
  nodeData,
  catalog,
  execBusy,
  isSubmitting = false,
  onUpdateNodeData,
  onGenerate,
}) => {
  const t = useT();
  const { getLiveWorkspaceId } = useCanvasRuntime();
  const applyCanvasInputMutation = useCanvasStore((s) => s.applyCanvasInputMutation);

  const action = useVideoElementReplaceAction({
    open: true,
    nodeId,
    label: typeof nodeData.label === 'string' ? nodeData.label : undefined,
    nodeWidth: 350,
    catalog,
    getLiveWorkspaceId,
    applyCanvasInputMutation,
    onSelectTarget: () => {},
    t,
  });

  return (
    <VideoElementReplaceConfigPanel
      nodeData={nodeData}
      candidates={action.candidates}
      models={action.models}
      execBusy={execBusy}
      isSubmitting={isSubmitting}
      onUpdateNodeData={onUpdateNodeData}
      onSyncReferenceEdges={(ids, patch) => {
        action.syncReferenceImageEdges(nodeId, ids, patch);
      }}
      onGenerate={() => { onGenerate(); }}
    />
  );
};

registerOriginConfigPanel({
  origin: VIDEO_ELEMENT_REPLACE_ORIGIN,
  panelWidth: DEFAULT_ORIGIN_PANEL_SHELL_WIDTH,
  component: VideoElementReplaceOriginPanel,
});

registerOriginConfigPanel({
  origin: VIDEO_MOTION_TRANSFER_ORIGIN,
  panelWidth: DEFAULT_ORIGIN_PANEL_SHELL_WIDTH,
  component: VideoElementReplaceOriginPanel,
});

export default VideoElementReplaceOriginPanel;
