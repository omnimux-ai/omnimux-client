/**
 * useVideoCreativeIntroAction — connects `VideoCreativeIntroModal` to live
 * catalog models (`resolveImageEditModel` + `first_frame`) and `/capture-frame`.
 */

import { useCallback, useMemo } from 'react';
import type { CapabilityCatalog } from '../../../shared/api';
import { resolveImageEditModel } from '../../../shared/imageTools/catalogResolver.ts';
import { resolveCloudVideoToolModel } from '../../../shared/videoTools/cloudVideoToolCatalog.ts';
import { captureVideoFrame } from '../../bridge/apiClient.ts';
import { getLocale } from '../../i18n';
import { useCanvasStore } from '../../store/canvasStore';
import { resolveVideoFrameCapturePath } from '../utils/nodeToolbarLogic';
import { executeVideoCreativeIntroTask } from '../utils/videoCreativeIntroRunner.ts';
import type { VideoCreativeIntroPayload } from '../components/VideoTools/VideoCreativeIntroModal';

export interface UseVideoCreativeIntroActionInput {
  nodeId: string;
  label?: string;
  nodeWidth: number;
  previewUrl?: string;
  mediaUrl?: string;
  realPath?: string;
  relativePath?: string;
  catalog: CapabilityCatalog | null;
  getLiveWorkspaceId: () => string | null;
  applyCanvasInputMutation: ReturnType<typeof useCanvasStore.getState>['applyCanvasInputMutation'];
  onSelectTarget: (targetNodeId: string) => void;
  onSuccessClose: () => void;
  t: (key: string) => string;
}

export function useVideoCreativeIntroAction(input: UseVideoCreativeIntroActionInput) {
  const {
    nodeId,
    label,
    nodeWidth,
    previewUrl,
    mediaUrl,
    realPath,
    relativePath,
    catalog,
    getLiveWorkspaceId,
    applyCanvasInputMutation,
    onSelectTarget,
    onSuccessClose,
    t,
  } = input;

  const imageModel = useMemo(() => resolveImageEditModel(catalog), [catalog]);
  const videoModel = useMemo(() => resolveCloudVideoToolModel(catalog, ['first_frame']), [catalog]);

  const runCreativeIntro = useCallback(
    async (payload: VideoCreativeIntroPayload): Promise<{ ok: boolean; error?: string }> => {
      if (!imageModel) {
        return { ok: false, error: t('videoCreativeIntro.imageUnavailable') };
      }
      const workspaceId = getLiveWorkspaceId() ?? '';
      if (!workspaceId) {
        return { ok: false, error: t('videoCreativeIntro.noWorkspace') };
      }
      const videoPath = resolveVideoFrameCapturePath(
        {
          realPath,
          relativePath,
          mediaUrl,
          previewUrl,
          workspaceId,
        },
        { baseUrl: typeof window !== 'undefined' ? window.location.origin : undefined },
      );
      if (!videoPath) {
        return { ok: false, error: t('videoCreativeIntro.noVideo') };
      }
      const locale: 'zh' | 'en' = getLocale() === 'en' ? 'en' : 'zh';
      const base = label ? `${label} ` : '';

      const res = await executeVideoCreativeIntroTask({
        workspaceId,
        sourceVideoNodeId: nodeId,
        sourceVideoPath: videoPath,
        sourceNodeWidth: nodeWidth,
        timeSeconds: payload.timeSeconds,
        title: payload.title,
        presetId: payload.presetId,
        customStyle: payload.customStyle,
        includeMotionVideo: payload.includeMotionVideo,
        locale,
        frameLabel: `${base}${t('videoCreativeIntro.frameSuffix')}`,
        posterLabel: `${base}${t('videoCreativeIntro.posterSuffix')}`,
        motionLabel: `${base}${t('videoCreativeIntro.motionSuffix')}`,
        captureFailedMessage: t('videoCreativeIntro.captureFailed'),
        createFailedMessage: t('videoCreativeIntro.createFailed'),
        imageModel,
        videoModel,
        getNodes: () => useCanvasStore.getState().nodes as any,
        getLiveWorkspaceId,
        applyMutation: (m, opts) => applyCanvasInputMutation(m as any, opts),
        onSelectTarget,
        captureFrame: (wsId, body) => captureVideoFrame(wsId, body) as any,
      });
      if (res.ok) {
        onSuccessClose();
      }
      return res;
    },
    [
      applyCanvasInputMutation,
      getLiveWorkspaceId,
      imageModel,
      label,
      mediaUrl,
      nodeId,
      nodeWidth,
      onSelectTarget,
      onSuccessClose,
      previewUrl,
      realPath,
      relativePath,
      t,
      videoModel,
    ],
  );

  return { imageModel, videoModel, runCreativeIntro };
}
