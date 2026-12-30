import type { DispatchResult, WorkflowDispatcherDeps, WorkflowDispatchRequest } from '../dispatch.ts';
import type { WorkspaceStore } from '../../workspace/WorkspaceStore.ts';
import type { ProjectAssetsStore } from '../../workspace/ProjectAssetsStore.ts';
import type { PersistProjectMediaFn } from '../../ingest/persistProjectMedia.ts';
import { createVideoExtractionRoutes } from '../videoExtractionRoutes.ts';
import { createVideoDeconstructRoutes } from '../videoDeconstructRoutes.ts';
import { createVideoStoryboardRoutes } from '../videoStoryboardRoutes.ts';
import { createAudioExtractRoutes } from '../audioExtractRoutes.ts';
import { createVideoDepthRoutes } from '../videoDepthRoutes.ts';
import { createVideoFrameCaptureRoutes } from '../videoFrameCaptureRoutes.ts';
import { createVideoTrimRoutes } from '../videoTrimRoutes.ts';
import { createVideoCropRoutes } from '../videoCropRoutes.ts';
import { createImageReversePromptRoutes } from '../imageReversePromptRoutes.ts';
import { createVideoCleanRegionRoutes } from '../videoCleanRegionRoutes.ts';
import { createVideoMattingRoutes } from '../videoMattingRoutes.ts';
import { createVideoRetimeRoutes } from '../videoRetimeRoutes.ts';
import { createVideoMergeRoutes } from '../videoMergeRoutes.ts';
import { createVideoCompareRoutes } from '../videoCompareRoutes.ts';
import { createImageSlideshowRoutes } from '../imageSlideshowRoutes.ts';
import { createVideoSceneSplitRoutes } from '../videoSceneSplitRoutes.ts';
import { createImageCleanRegionRoutes } from '../imageCleanRegionRoutes.ts';
import { createLayerSeparationRoutes } from '../layerSeparationRoutes.ts';
import { createVideoDubbingRoutes } from '../videoDubbingRoutes.ts';
import { createVideoSeparateAvRoutes } from '../videoSeparateAvRoutes.ts';
import { createVideoTranscribeRoutes } from '../videoTranscribeRoutes.ts';
import { createAudioStemsRoutes } from '../audioStemsRoutes.ts';
import { createAudioTranslateRoutes } from '../audioTranslateRoutes.ts';
import { createVideoReversePromptRoutes } from '../videoReversePromptRoutes.ts';
import { createVideoBreakdownRoutes } from '../videoBreakdownRoutes.ts';
import { resolveVideoAbsolutePath } from '../../videoDeconstruct/service.ts';

export interface VideoToolRouteGroupDeps {
  store: WorkspaceStore;
  mediaDir: string;
  getSeam?: WorkflowDispatcherDeps['getSeam'];
  fetcher?: WorkflowDispatcherDeps['fetcher'];
  assetsStore: ProjectAssetsStore;
  persistProjectMedia: PersistProjectMediaFn;
}

/**
 * Assemble the 24 pre-assertLocalWrite media, video, audio, and image-reverse-prompt
 * route handlers in their original dispatch order.
 */
export function createVideoToolRouteGroup(deps: VideoToolRouteGroupDeps) {
  const { store, mediaDir, getSeam, fetcher, assetsStore, persistProjectMedia } = deps;
  const resolveProjectFile = (workspaceId: string, relativePath: string) =>
    assetsStore.resolveProjectFile(workspaceId, relativePath);

  const videoExtractionRoutes = createVideoExtractionRoutes({
    store,
    mediaDir,
    getSeam,
    fetcher,
    persistProjectMedia,
  });
  const videoDeconstructRoutes = createVideoDeconstructRoutes({
    store,
    mediaDir,
    getSeam,
    resolveProjectFile,
  });
  const videoStoryboardRoutes = createVideoStoryboardRoutes({
    store,
    mediaDir,
    getSeam,
    resolveProjectFile,
    persistProjectMedia,
  });
  const audioExtractRoutes = createAudioExtractRoutes({
    store,
    mediaDir,
    getSeam,
    resolveProjectFile,
    persistProjectMedia,
  });
  const videoDepthRoutes = createVideoDepthRoutes({
    store,
    mediaDir,
    getSeam,
    persistProjectMedia,
    resolveVideoPath: (workspaceId, videoPath) =>
      resolveVideoAbsolutePath(
        {
          store,
          mediaDir,
          getSeam,
          resolveProjectFile,
        },
        workspaceId,
        videoPath,
      ),
  });
  const videoFrameCaptureRoutes = createVideoFrameCaptureRoutes({
    store,
    mediaDir,
    getSeam,
    resolveProjectFile,
    persistProjectMedia,
  });
  const videoTrimRoutes = createVideoTrimRoutes({
    store,
    mediaDir,
    getSeam,
    resolveProjectFile,
    persistProjectMedia,
  });
  const videoCropRoutes = createVideoCropRoutes({
    store,
    mediaDir,
    getSeam,
    resolveProjectFile,
    persistProjectMedia,
  });
  const imageReversePromptRoutes = createImageReversePromptRoutes({
    store,
    mediaDir,
    getSeam,
    resolveProjectFile,
  });
  const videoCleanRegionRoutes = createVideoCleanRegionRoutes({
    store,
    mediaDir,
    getSeam,
    resolveProjectFile,
    persistProjectMedia,
  });
  const videoMattingRoutes = createVideoMattingRoutes({
    store,
    mediaDir,
    getSeam,
    resolveProjectFile,
    persistProjectMedia,
  });
  const videoRetimeRoutes = createVideoRetimeRoutes({
    store,
    mediaDir,
    getSeam,
    resolveProjectFile,
    persistProjectMedia,
  });
  const videoMergeRoutes = createVideoMergeRoutes({
    store,
    mediaDir,
    getSeam,
    resolveProjectFile,
    persistProjectMedia,
  });
  const videoCompareRoutes = createVideoCompareRoutes({
    store,
    mediaDir,
    getSeam,
    resolveProjectFile,
    persistProjectMedia,
  });
  const imageSlideshowRoutes = createImageSlideshowRoutes({
    store,
    mediaDir,
    getSeam,
    resolveProjectFile,
    persistProjectMedia,
  });
  const videoSceneSplitRoutes = createVideoSceneSplitRoutes({
    store,
    mediaDir,
    getSeam,
    resolveProjectFile,
    persistProjectMedia,
  });
  const imageCleanRegionRoutes = createImageCleanRegionRoutes({
    store,
    mediaDir,
    getSeam,
    resolveProjectFile,
    persistProjectMedia,
  });
  const layerSeparationRoutes = createLayerSeparationRoutes({
    store,
    mediaDir,
    getSeam,
    fetcher: deps.fetcher,
    resolveProjectFile,
    persistProjectMedia,
  });
  const videoDubbingRoutes = createVideoDubbingRoutes({
    store,
    mediaDir,
    getSeam,
    resolveProjectFile,
    persistProjectMedia,
  });
  const videoSeparateAvRoutes = createVideoSeparateAvRoutes({
    store,
    mediaDir,
    getSeam,
    resolveProjectFile,
    persistProjectMedia,
  });
  const videoTranscribeRoutes = createVideoTranscribeRoutes({
    store,
    mediaDir,
    getSeam,
    resolveProjectFile,
  });
  const audioStemsRoutes = createAudioStemsRoutes({
    store,
    mediaDir,
    getSeam,
    resolveProjectFile,
    persistProjectMedia,
  });
  const audioTranslateRoutes = createAudioTranslateRoutes({
    store,
    mediaDir,
    getSeam,
    resolveProjectFile,
  });
  const videoReversePromptRoutes = createVideoReversePromptRoutes({
    store,
    mediaDir,
    getSeam,
    resolveProjectFile,
  });
  const videoBreakdownRoutes = createVideoBreakdownRoutes({
    store,
    mediaDir,
    getSeam,
    resolveProjectFile,
    persistProjectMedia,
  });

  const handlers = [
    videoExtractionRoutes,
    videoDeconstructRoutes,
    videoStoryboardRoutes,
    audioExtractRoutes,
    videoDepthRoutes,
    videoFrameCaptureRoutes,
    videoTrimRoutes,
    videoCropRoutes,
    imageReversePromptRoutes,
    videoCleanRegionRoutes,
    videoMattingRoutes,
    videoRetimeRoutes,
    videoMergeRoutes,
    videoCompareRoutes,
    imageSlideshowRoutes,
    videoSceneSplitRoutes,
    imageCleanRegionRoutes,
    layerSeparationRoutes,
    videoDubbingRoutes,
    videoSeparateAvRoutes,
    videoTranscribeRoutes,
    audioStemsRoutes,
    audioTranslateRoutes,
    videoReversePromptRoutes,
    videoBreakdownRoutes,
  ];

  async function tryHandle(method: string, path: string, req: WorkflowDispatchRequest): Promise<DispatchResult | null> {
    for (const handler of handlers) {
      const result = await handler.tryHandle(method, path, req);
      if (result) return result;
    }
    return null;
  }

  return { tryHandle };
}
