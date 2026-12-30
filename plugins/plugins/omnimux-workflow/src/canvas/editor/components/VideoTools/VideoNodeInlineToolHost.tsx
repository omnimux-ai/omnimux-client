/**
 * VideoNodeInlineToolHost — mutually-exclusive inline editor host mounted on
 * video cards so subsequent PRs (trim, crop, subtitle erase, reshoot, smart
 * extend) attach without bloating `MaterialNode/index.tsx`.
 */

import React from 'react';

export type ActiveVideoInlineTool =
  | null
  | { kind: 'trim' }
  | { kind: 'crop' }
  | { kind: 'subtitle-auto' }
  | { kind: 'subtitle-box' }
  | { kind: 'reshoot' }
  | { kind: 'smart-extend' }
  | { kind: 'matting' };

export interface VideoNodeInlineToolHostProps {
  activeTool: ActiveVideoInlineTool;
  slot?: 'overlay' | 'bar';
  overlayContent?: React.ReactNode;
  barContent?: React.ReactNode;
}

export const VideoNodeInlineToolHost: React.FC<VideoNodeInlineToolHostProps> = ({
  activeTool,
  slot = 'bar',
  overlayContent,
  barContent,
}) => {
  if (!activeTool) return null;
  if (slot === 'overlay') {
    if (!overlayContent) return null;
    return (
      <div
        className="wf-video-inline-host-overlay nodrag nowheel nopan"
        data-video-inline-overlay={activeTool.kind}
      >
        {overlayContent}
      </div>
    );
  }
  if (!barContent) return null;
  return (
    <div
      className="wf-video-inline-host-bar nodrag nowheel nopan"
      data-video-inline-bar={activeTool.kind}
    >
      {barContent}
    </div>
  );
};

export default VideoNodeInlineToolHost;
