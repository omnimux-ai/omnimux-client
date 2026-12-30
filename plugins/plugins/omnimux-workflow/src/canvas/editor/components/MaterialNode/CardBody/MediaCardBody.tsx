/**
 * MediaCardBody — 多模态媒体卡片主体（图片/视频/音频）渲染组件
 */

import React, { memo } from 'react';
import { FileJson } from 'lucide-react';
import { useCanvasRuntime } from '../../../CanvasRuntimeContext';
import type { MaterialNodeData, MaterialType, NodeKind } from '../../../../types/materialNode';
import type { ApiUpstream, GenerationErrorDetail } from '../../../../../shared/api.ts';
import type { GenerationStatus } from '../../../utils/nodeVisualMath';
import GenerationStateContainer from '../../GenerationStateContainer';
import MediaPreview, { type MediaAssetLike } from '../MediaPreview';
import NodeEmptyState from '../NodeEmptyState';
import { OfflineCardBody, type OfflineRecoveryAction } from './OfflineCardBody';
import { readNodeExecutionProgress } from '../../intermediateFrame.ts';
import { AUDIO_EXTRACT_ORIGIN } from '../../../utils/planAudioExtractDownstream.ts';
import { AUDIO_SEPARATE_STEMS_ORIGIN } from '../../../utils/planAudioStemsDownstream.ts';
import { VIDEO_SEPARATE_AUDIO_ORIGIN } from '../../../utils/planVideoSeparateAvDownstream.ts';
import { useT } from '../../../../i18n';

export interface MediaCardBodyProps {
  materialType: MaterialType;
  nodeData: MaterialNodeData;
  isOffline: boolean;
  generationStatus: GenerationStatus | null;
  loadingAspectRatio: 'video' | 'audio' | 'auto' | 'square';
  executionError?: string;
  errorMessage?: string;
  /** 上游归因（独立字段；无上游时 undefined，失败卡片不渲染该行）。 */
  errorUpstream?: ApiUpstream;
  /** Structured generation error metadata (Issue 708). */
  errorDetail?: GenerationErrorDetail;
  onSwitchGroup?: (groupId: string) => void;
  previewUrl?: string;
  mediaAssets?: MediaAssetLike[];
  mediaUrl?: string;
  label?: string;
  status?: string;
  audioWorkspaceId?: string;
  selected?: boolean;
  isMultiSelected: boolean;
  isGenerating: boolean;
  kind: string;
  onMediaSizeChange: (naturalWidth: number, naturalHeight: number) => void;
  onDurationChange: (duration: number) => void;
  onSaveAudio?: () => Promise<void>;
  onRetry: () => void;
  onApplyPreset: (presetKey: string) => void;
  onReplaceAudio?: () => void;
  onImport?: () => void;
  onRelink: (materialType: MaterialType) => void;
  onMediaError?: () => void;
  offlineHint?: string;
  offlineRecoveryAction?: OfflineRecoveryAction;
  videoRef?: React.RefObject<HTMLVideoElement | null>;
}

export const MediaCardBody: React.FC<MediaCardBodyProps> = memo(({
  materialType,
  nodeData,
  isOffline,
  generationStatus,
  loadingAspectRatio,
  executionError,
  errorMessage,
  errorUpstream,
  errorDetail,
  onSwitchGroup,
  previewUrl,
  mediaAssets,
  mediaUrl,
  label,
  status,
  audioWorkspaceId,
  selected,
  isMultiSelected,
  isGenerating,
  kind,
  onMediaSizeChange,
  onDurationChange,
  onSaveAudio,
  onRetry,
  onApplyPreset,
  onReplaceAudio,
  onImport,
  onRelink,
  onMediaError,
  offlineHint,
  offlineRecoveryAction,
  videoRef,
}) => {
  const t = useT();
  const { workspaceId: runtimeWorkspaceId } = useCanvasRuntime();
  const effectiveWorkspaceId =
    audioWorkspaceId ||
    runtimeWorkspaceId ||
    (typeof nodeData.__workspaceId === 'string' ? nodeData.__workspaceId : undefined);

  if (isOffline) {
    return (
      <OfflineCardBody
        materialType={materialType}
        hint={offlineHint}
        recoveryAction={offlineRecoveryAction}
        onRelink={onRelink}
      />
    );
  }

  if (materialType === 'document') {
    const documentName = nodeData.originalName || nodeData.label || 'JSON 文件';
    return (
      <div className="wf-material-node__media">
        <div className="wf-document-node" data-testid="wf-document-node">
          <span className="wf-document-node__icon"><FileJson size={26} aria-hidden="true" /></span>
          <span className="wf-document-node__name" title={documentName}>{documentName}</span>
          <span className="wf-document-node__meta">{t('node.type.document')}</span>
        </div>
      </div>
    );
  }

  const emptyState = (
    <NodeEmptyState
      materialType={materialType}
      nodeKind={
        kind === 'import' || kind === 'generate'
          ? (kind as NodeKind)
          : (nodeData.nodeKind ?? (nodeData.selectedTool === 'import' ? 'import' : 'generate'))
      }
      onApplyPreset={onApplyPreset}
      onImport={onImport}
    />
  );

  if (!generationStatus) {
    return <div className="wf-material-node__media">{emptyState}</div>;
  }

  // Issue #3625 工作流 3：实时进度 / 中间帧地址来自节点数据（SSE node_progress 写入）。
  // 字段缺失时三项均为 undefined，GSC 只显示微光骨架 —— 不伪造进度、不伪造帧。
  const liveProgress = readNodeExecutionProgress(nodeData as Record<string, unknown>);

  return (
    <div className="wf-material-node__media">
      <GenerationStateContainer
        status={generationStatus}
        loadingAspectRatio={loadingAspectRatio}
        errorMessage={executionError ?? errorMessage}
        errorUpstream={errorUpstream}
        errorDetail={errorDetail}
        onSwitchGroup={onSwitchGroup}
        taskId={nodeData.taskId}
        onRetry={
          materialType === 'audio'
          && nodeData.origin !== AUDIO_EXTRACT_ORIGIN
          && nodeData.origin !== AUDIO_SEPARATE_STEMS_ORIGIN
          && nodeData.origin !== VIDEO_SEPARATE_AUDIO_ORIGIN
          && nodeData.audioExtractActive !== true
            ? undefined
            : onRetry
        }
        progress={liveProgress.progress}
        progressMessage={liveProgress.progressMessage}
        intermediateFrameUrl={liveProgress.previewUrl}
      >
        {previewUrl ? (
          <MediaPreview
            materialType={materialType}
            mediaAssets={mediaAssets}
            mediaUrl={mediaUrl}
            workspaceId={effectiveWorkspaceId}
            selected={selected}
            label={label}
            status={status}
            isMissing={nodeData.isMissing === true}
            onMediaSizeChange={onMediaSizeChange}
            onDurationChange={onDurationChange}
            onSaveAudio={audioWorkspaceId ? onSaveAudio : undefined}
            onReplaceAudio={onReplaceAudio}
            onMediaError={onMediaError}
            isGenerating={isGenerating}
            intermediateFrameUrl={liveProgress.previewUrl}
            progress={liveProgress.progress}
            progressMessage={liveProgress.progressMessage}
            videoRef={videoRef}
            loadingLabel={generationStatus === 'pending' ? t('node.preparing') : t('node.generating')}
          />
        ) : (
          emptyState
        )}
      </GenerationStateContainer>
    </div>
  );
});

MediaCardBody.displayName = 'MediaCardBody';
