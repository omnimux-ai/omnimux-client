/**
 * VideoCompareOriginPanel — originPanelRegistry dispatcher for `video_compare`
 * nodes, routing dual `compare` drafts to `VideoCompareConfigPanel` and
 * `reveal_slowmo` drafts to `VideoSlowmoCompareConfigPanel`.
 */

import React from 'react';
import {
  DEFAULT_ORIGIN_PANEL_SHELL_WIDTH,
  registerOriginConfigPanel,
  type OriginConfigPanelProps,
} from '../MaterialNode/ConfigPanel/originPanelRegistry';
import { isDerivedTaskActive } from '../../utils/derivedTaskActivity.ts';
import { VIDEO_COMPARE_ORIGIN } from '../../utils/planVideoCompareDownstream.ts';
import { VideoCompareConfigPanel } from './VideoCompareConfigPanel';
import { VideoSlowmoCompareConfigPanel } from './VideoSlowmoCompareConfigPanel';

const VideoCompareOriginPanel: React.FC<OriginConfigPanelProps> = ({
  nodeId,
  nodeData,
  execBusy,
  onUpdateNodeData,
  onTriggerDerivedAction,
}) => {
  const dataRecord = nodeData as Record<string, unknown>;
  const mode = dataRecord.compareMode
    ?? (dataRecord.compareDraft && typeof dataRecord.compareDraft === 'object'
      ? (dataRecord.compareDraft as { mode?: unknown }).mode
      : undefined);
  const busy = execBusy || isDerivedTaskActive(VIDEO_COMPARE_ORIGIN, nodeId);

  if (mode === 'reveal_slowmo') {
    return (
      <VideoSlowmoCompareConfigPanel
        nodeData={nodeData}
        busy={busy}
        onUpdateNodeData={onUpdateNodeData}
        onRun={() => { onTriggerDerivedAction?.(); }}
      />
    );
  }
  return (
    <VideoCompareConfigPanel
      nodeData={nodeData}
      busy={busy}
      onUpdateNodeData={onUpdateNodeData}
      onRun={() => { onTriggerDerivedAction?.(); }}
    />
  );
};

registerOriginConfigPanel({
  origin: VIDEO_COMPARE_ORIGIN,
  panelWidth: DEFAULT_ORIGIN_PANEL_SHELL_WIDTH,
  component: VideoCompareOriginPanel,
});

export default VideoCompareOriginPanel;
