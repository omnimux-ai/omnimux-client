/**
 * VideoReshootOriginPanel — originPanelRegistry adapter bridging the pure
 * `VideoReshootConfigPanel` to `useVideoReshootAction` and live canvas state.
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
import { useVideoReshootAction } from '../../hooks/useVideoReshootAction';
import { VIDEO_RESHOOT_ORIGIN } from '../../utils/planVideoReshootDownstream.ts';
import { VideoReshootConfigPanel } from './VideoReshootConfigPanel';

function readPositiveNumber(raw: unknown, fallback: number): number {
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : fallback;
}

export const VideoReshootOriginPanel: React.FC<OriginConfigPanelProps> = ({
  nodeId,
  nodeData,
  catalog,
  execBusy,
  isSubmitting = false,
  onUpdateNodeData,
  onGenerate,
  videoRef,
  onSeekPreview,
}) => {
  const t = useT();
  const { getLiveWorkspaceId } = useCanvasRuntime();
  const applyCanvasInputMutation = useCanvasStore((s) => s.applyCanvasInputMutation);
  const dataRecord = nodeData as Record<string, unknown>;

  const rawDuration = readPositiveNumber(
    dataRecord.sourceDurationSeconds ?? dataRecord.duration,
    10,
  );
  const nodeWidth = readPositiveNumber(dataRecord.nodeWidth, 350);
  const aspectWidth = typeof dataRecord.aspectWidth === 'number' ? dataRecord.aspectWidth : undefined;
  const aspectHeight = typeof dataRecord.aspectHeight === 'number' ? dataRecord.aspectHeight : undefined;

  const action = useVideoReshootAction({
    nodeId,
    label: typeof nodeData.label === 'string' ? nodeData.label : undefined,
    nodeWidth,
    durationSeconds: rawDuration,
    previewUrl: typeof nodeData.previewUrl === 'string' ? nodeData.previewUrl : undefined,
    mediaUrl: typeof nodeData.mediaUrl === 'string' ? nodeData.mediaUrl : undefined,
    realPath: typeof dataRecord.realPath === 'string' ? dataRecord.realPath : undefined,
    relativePath: typeof dataRecord.relativePath === 'string' ? dataRecord.relativePath : undefined,
    aspectWidth,
    aspectHeight,
    catalog,
    getLiveWorkspaceId,
    applyCanvasInputMutation,
    onSelectTarget: () => {},
    t,
  });

  return (
    <VideoReshootConfigPanel
      nodeData={nodeData}
      videoRef={videoRef}
      resolvedModel={action.resolvedModel}
      submitting={action.submitting}
      execBusy={execBusy || isSubmitting}
      onUpdateNodeData={onUpdateNodeData}
      onSeekPreview={onSeekPreview}
      onConfirm={(params) => {
        void action.runDraftReshoot({
          ...params,
          onGenerate: () => onGenerate(),
        });
      }}
    />
  );
};

registerOriginConfigPanel({
  origin: VIDEO_RESHOOT_ORIGIN,
  panelWidth: DEFAULT_ORIGIN_PANEL_SHELL_WIDTH,
  component: VideoReshootOriginPanel,
});

export default VideoReshootOriginPanel;
