/**
 * Island-side fetch wrapper over the host /omnimux-workflow/api/* routes.
 *
 * Plain fetch (same origin — the island is served by the same webServer);
 * no axios, no custom HTTP client (plugin red line). Route paths come from
 * src/shared/api.ts — the single source of truth shared with the host.
 */

import { request, type ApiResult } from '../../shared/httpRequest.ts';
export { request, type ApiErrorEnvelope, type ApiResult } from '../../shared/httpRequest.ts';
export {
  getWorkspaceAssets,
  saveWorkspaceAssets,
  mkdirWorkspaceAsset,
  ingestWorkspaceAssets,
  indexWorkspaceAssets,
  instantiateWorkspaceAssets,
  promoteWorkspaceAsset,
} from '../../shared/projectAssetsApi.ts';
export { pickLocalFiles, pickLocalDirectory } from '../../shared/projectFilePicker.ts';
import { WORKFLOW_API_ROUTES } from '../../shared/api.ts';
import {
  type LocalMediaProbeItem,
  type WorkspaceMediaRelinkItem,
  type WorkspaceMediaRelinkTarget,
} from '../../shared/localMedia.ts';
import type {
  BuildManifest,
  CapabilityCatalog,
  CreateExecutionResponse,
  ExecutionSnapshotDto,
  ExecutionSummaryDto,
  NodeLatestExecutionOutcomeDto,
  SaveWorkspaceTablePayload,
  StartExecutionPayload,
  WorkspaceTableResponse,
} from '../../shared/api.ts';
import type {
  CanvasWorkspaceSnapshot,
  SaveCanvasWorkspacePayload,
  WorkspaceSummary,
} from '../../shared/canvasTypes.ts';

/** Upload already bounded bytes; the Host never receives the source URL. */
export async function importAudioBytes(workspaceId: string, bytes: Blob, signal: AbortSignal): Promise<import('../../shared/projectAssets.ts').AudioBytesResponse> {
  const response = await fetch(WORKFLOW_API_ROUTES.workspaceAudioBytes(encodeURIComponent(workspaceId)), {
    method: 'POST', credentials: 'same-origin', redirect: 'error', signal,
    headers: { 'Content-Type': 'application/octet-stream' }, body: bytes,
  });
  const result = await response.json() as import('../../shared/projectAssets.ts').AudioBytesResponse & { error?: string };
  if (!response.ok) throw new Error(result.error || 'audio-save-failed');
  if (!result.item?.id || result.item.type !== 'audio' || !result.item.relative_path?.startsWith('assets/imported/')) {
    throw new Error('audio-save-failed');
  }
  return result;
}

/** Upload bounded pasted/dropped image, video, or audio bytes; server validates magic bytes. */
export async function importMediaBytes(
  workspaceId: string,
  bytes: Blob,
  opts: { signal: AbortSignal; originalName?: string },
): Promise<import('../../shared/projectAssets.ts').MediaBytesResponse> {
  const headers: Record<string, string> = { 'Content-Type': 'application/octet-stream' };
  const rawName = typeof opts.originalName === 'string' ? opts.originalName.trim() : '';
  if (rawName) {
    headers['X-Media-Name'] = encodeURIComponent(rawName.slice(0, 128));
  }
  const response = await fetch(WORKFLOW_API_ROUTES.workspaceMediaBytes(encodeURIComponent(workspaceId)), {
    method: 'POST',
    credentials: 'same-origin',
    redirect: 'error',
    signal: opts.signal,
    headers,
    body: bytes,
  });
  let result = {} as import('../../shared/projectAssets.ts').MediaBytesResponse & { error?: string };
  try {
    result = await response.json() as import('../../shared/projectAssets.ts').MediaBytesResponse & { error?: string };
  } catch (error) {
    console.debug?.('[apiClient] Failed to parse media-bytes response JSON:', (error as Error)?.message ?? String(error));
  }
  if (!response.ok) {
    throw Object.assign(new Error(result.error || 'media-save-failed'), {
      code: result.error || 'media-save-failed',
      status: response.status,
    });
  }
  if (
    !result.item?.id
    || (result.item.type !== 'image' && result.item.type !== 'video' && result.item.type !== 'audio')
    || !result.item.relative_path?.startsWith('assets/imported/')
  ) {
    throw Object.assign(new Error('media-save-failed'), {
      code: 'media-save-failed',
      status: response.status,
    });
  }
  return result;
}

export function fetchGenerationPreferences(): Promise<ApiResult<import('../../shared/generationPreferences').GenerationPreferencesResponse>> {
  return request(WORKFLOW_API_ROUTES.generationPreferences);
}

export function saveGenerationPreference(
  kind: import('../../shared/generationPreferences').GenerationKind,
  modelId: string,
): Promise<ApiResult<import('../../shared/generationPreferences').GenerationPreferencesResponse>> {
  return request(WORKFLOW_API_ROUTES.generationPreferences, { method: 'PATCH', body: { kind, modelId } });
}

export function fetchManifest(): Promise<ApiResult<BuildManifest>> {
  return request<BuildManifest>(WORKFLOW_API_ROUTES.manifest);
}

export function fetchCapabilities(signal?: AbortSignal): Promise<ApiResult<CapabilityCatalog>> {
  return request<CapabilityCatalog>(WORKFLOW_API_ROUTES.capabilities, { signal, cache: 'no-store' });
}

export function listWorkspaces(): Promise<ApiResult<{ workspaces: WorkspaceSummary[] }>> {
  return request<{ workspaces: WorkspaceSummary[] }>(WORKFLOW_API_ROUTES.workspaces);
}

export function createWorkspace(name?: string, id?: string): Promise<ApiResult<{ workspace: CanvasWorkspaceSnapshot }>> {
  return request<{ workspace: CanvasWorkspaceSnapshot }>(WORKFLOW_API_ROUTES.workspaces, {
    method: 'POST',
    body: { name, id },
  });
}

export function getWorkspace(id: string): Promise<ApiResult<{ workspace: CanvasWorkspaceSnapshot }>> {
  return request<{ workspace: CanvasWorkspaceSnapshot }>(WORKFLOW_API_ROUTES.workspace(encodeURIComponent(id)));
}

/** PR3: lightweight version probe for external-edit detection. */
export function getWorkspaceVersion(id: string): Promise<ApiResult<{ id: string; version: number }>> {
  return request<{ id: string; version: number }>(WORKFLOW_API_ROUTES.workspaceVersion(encodeURIComponent(id)));
}

export interface SaveResponse {
  workspace?: CanvasWorkspaceSnapshot;
  error?: string;
  message?: string;
  current?: number;
}

export function saveWorkspace(id: string, payload: SaveCanvasWorkspacePayload): Promise<ApiResult<SaveResponse>> {
  return request<SaveResponse>(WORKFLOW_API_ROUTES.workspace(encodeURIComponent(id)), {
    method: 'PUT',
    body: payload,
  });
}

export function getWorkspaceTable(
  workspaceId: string,
  tableId: string,
): Promise<ApiResult<WorkspaceTableResponse>> {
  return request<WorkspaceTableResponse>(
    WORKFLOW_API_ROUTES.workspaceTable(encodeURIComponent(workspaceId), encodeURIComponent(tableId)),
  );
}

export function saveWorkspaceTable(
  workspaceId: string,
  tableId: string,
  payload: SaveWorkspaceTablePayload,
  signal?: AbortSignal,
): Promise<ApiResult<WorkspaceTableResponse>> {
  return request<WorkspaceTableResponse>(
    WORKFLOW_API_ROUTES.workspaceTable(encodeURIComponent(workspaceId), encodeURIComponent(tableId)),
    {
      method: 'PUT',
      body: payload,
      ...(signal ? { signal } : {}),
    },
  );
}

export function deleteWorkspaceTable(
  workspaceId: string,
  tableId: string,
): Promise<ApiResult<{ ok?: boolean }>> {
  return request<{ ok?: boolean }>(
    WORKFLOW_API_ROUTES.workspaceTable(encodeURIComponent(workspaceId), encodeURIComponent(tableId)),
    {
      method: 'DELETE',
    },
  );
}

// ============================================================================
// Execution API (M3)
// ============================================================================

export function createExecution(
  workspaceId: string,
  payload: StartExecutionPayload = {},
): Promise<ApiResult<CreateExecutionResponse>> {
  return request<CreateExecutionResponse>(WORKFLOW_API_ROUTES.executions(encodeURIComponent(workspaceId)), {
    method: 'POST',
    body: payload,
  });
}

export function listExecutions(
  workspaceId: string,
  opts?: { nodeIds?: readonly string[] },
): Promise<ApiResult<{
  executions: ExecutionSummaryDto[];
  nodeOutcomes?: Record<string, NodeLatestExecutionOutcomeDto>;
}>> {
  const base = WORKFLOW_API_ROUTES.executions(encodeURIComponent(workspaceId));
  const cleaned = opts?.nodeIds?.map((id) => id.trim()).filter(Boolean) ?? [];
  const url = cleaned.length > 0
    ? `${base}?nodeIds=${encodeURIComponent(cleaned.join(','))}`
    : base;
  return request<{
    executions: ExecutionSummaryDto[];
    nodeOutcomes?: Record<string, NodeLatestExecutionOutcomeDto>;
  }>(url);
}

export function getExecution(
  workspaceId: string,
  executionId: string,
): Promise<ApiResult<{ execution: ExecutionSnapshotDto }>> {
  return request<{ execution: ExecutionSnapshotDto }>(
    WORKFLOW_API_ROUTES.execution(encodeURIComponent(workspaceId), encodeURIComponent(executionId)),
  );
}

export function probeLocalFiles(
  paths: string[],
  contentMime?: boolean,
  signal?: AbortSignal,
  opts?: { includeDigest?: boolean },
): Promise<ApiResult<{ items: LocalMediaProbeItem[] }>> {
  return request<{ items: LocalMediaProbeItem[] }>(WORKFLOW_API_ROUTES.localFileProbe, {
    method: 'POST',
    body: {
      paths,
      contentMime,
      ...(opts?.includeDigest ? { includeDigest: true } : {}),
    },
    signal,
  });
}

export function relinkWorkspaceMedia(
  workspaceId: string,
  payload: {
    targets?: WorkspaceMediaRelinkTarget[];
    apply?: boolean;
    expectedVersion?: number;
  } = {},
  signal?: AbortSignal,
): Promise<ApiResult<{
  items: WorkspaceMediaRelinkItem[];
  relinkedCount?: number;
  missingCount?: number;
  mismatchCount?: number;
  truncated?: boolean;
}>> {
  return request(WORKFLOW_API_ROUTES.workspaceMediaRelink(encodeURIComponent(workspaceId)), {
    method: 'POST',
    body: payload,
    signal,
  });
}

/** Issue 744 T04: audio node → SRT transcription. */
export function transcribeAudio(
  workspaceId: string,
  payload: import('../../shared/speechToText.ts').SpeechToTextRequest,
): Promise<ApiResult<import('../../shared/speechToText.ts').SpeechToTextResponse>> {
  return request<import('../../shared/speechToText.ts').SpeechToTextResponse>(
    WORKFLOW_API_ROUTES.speechToText(encodeURIComponent(workspaceId)),
    { method: 'POST', body: payload },
  );
}

/** 视频节点：串联本地提取音频与语音识别，输出 SRT 字幕或纯文本。 */
export function transcribeVideo(
  workspaceId: string,
  payload: import('../../shared/videoTools/videoTranscribeContract.ts').VideoTranscribeRequest,
  options?: { signal?: AbortSignal },
): Promise<ApiResult<import('../../shared/videoTools/videoTranscribeContract.ts').VideoTranscribeResponse>> {
  return request<import('../../shared/videoTools/videoTranscribeContract.ts').VideoTranscribeResponse>(
    WORKFLOW_API_ROUTES.transcribeVideo(encodeURIComponent(workspaceId)),
    {
      method: 'POST',
      body: payload,
      ...(options?.signal ? { signal: options.signal } : {}),
    },
  );
}

/** 音频节点：本地人声与伴奏分离（单次 audio_stems 调用）。 */
export function separateAudioStems(
  workspaceId: string,
  payload: import('../../shared/audioTools/audioStemsContract.ts').AudioStemsRequest,
  options?: { signal?: AbortSignal },
): Promise<ApiResult<import('../../shared/audioTools/audioStemsContract.ts').AudioStemsResponse>> {
  return request<import('../../shared/audioTools/audioStemsContract.ts').AudioStemsResponse>(
    WORKFLOW_API_ROUTES.audioStems(encodeURIComponent(workspaceId)),
    {
      method: 'POST',
      body: payload,
      ...(options?.signal ? { signal: options.signal } : {}),
    },
  );
}

/** 音频节点：串联语音转写与文本翻译，输出纯文本或 SRT 字幕。 */
export function translateAudio(
  workspaceId: string,
  payload: import('../../shared/audioTools/audioTranslateContract.ts').AudioTranslateRequest,
  options?: { signal?: AbortSignal },
): Promise<ApiResult<import('../../shared/audioTools/audioTranslateContract.ts').AudioTranslateResponse>> {
  return request<import('../../shared/audioTools/audioTranslateContract.ts').AudioTranslateResponse>(
    WORKFLOW_API_ROUTES.translateAudio(encodeURIComponent(workspaceId)),
    {
      method: 'POST',
      body: payload,
      ...(options?.signal ? { signal: options.signal } : {}),
    },
  );
}

/** 文本节点：从社媒 URL 提取视频并下载到本地保存为视频节点 */
export function extractVideoFromUrl(
  workspaceId: string,
  payload: { nodeId?: string; url: string },
): Promise<ApiResult<import('../../workflow/videoExtraction/schema.ts').ExtractVideoResponse>> {
  return request<import('../../workflow/videoExtraction/schema.ts').ExtractVideoResponse>(
    WORKFLOW_API_ROUTES.extractVideo(encodeURIComponent(workspaceId)),
    { method: 'POST', body: payload },
  );
}

/** 视频节点：拆解视频为结构化表格节点 (.htable) */
export function deconstructVideo(
  workspaceId: string,
  payload: { nodeId: string; videoPath: string; title?: string; targetNodeId?: string },
): Promise<ApiResult<import('../../workflow/videoDeconstruct/schema.ts').DeconstructVideoResponse>> {
  return request<import('../../workflow/videoDeconstruct/schema.ts').DeconstructVideoResponse>(
    WORKFLOW_API_ROUTES.deconstructVideo(encodeURIComponent(workspaceId)),
    { method: 'POST', body: payload },
  );
}

/** 图片节点：反推提示词（经 Hub headlessSkill 多模态分析） */
export function reversePromptImage(
  workspaceId: string,
  payload: import('../../workflow/imageReversePrompt/schema.ts').ReversePromptImageRequest,
): Promise<ApiResult<import('../../workflow/imageReversePrompt/schema.ts').ReversePromptImageResponse>> {
  return request<import('../../workflow/imageReversePrompt/schema.ts').ReversePromptImageResponse>(
    WORKFLOW_API_ROUTES.reversePromptImage(encodeURIComponent(workspaceId)),
    { method: 'POST', body: payload },
  );
}

/** 视频节点：反推提示词（经 Hub headlessSkill 视频理解） */
export function reversePromptVideo(
  workspaceId: string,
  payload: import('../../workflow/videoReversePrompt/schema.ts').ReversePromptVideoRequest,
  opts?: { signal?: AbortSignal },
): Promise<ApiResult<import('../../workflow/videoReversePrompt/schema.ts').ReversePromptVideoResponse>> {
  return request<import('../../workflow/videoReversePrompt/schema.ts').ReversePromptVideoResponse>(
    WORKFLOW_API_ROUTES.reversePromptVideo(encodeURIComponent(workspaceId)),
    { method: 'POST', body: payload, ...(opts?.signal ? { signal: opts.signal } : {}) },
  );
}

/** 视频节点：逐帧拉片（分镜/动态/音乐多维表格 .htable） */
export function breakdownVideo(
  workspaceId: string,
  payload: import('../../workflow/videoBreakdown/schema.ts').BreakdownVideoRequest,
  opts?: { signal?: AbortSignal },
): Promise<ApiResult<import('../../workflow/videoBreakdown/schema.ts').BreakdownVideoResponse>> {
  return request<import('../../workflow/videoBreakdown/schema.ts').BreakdownVideoResponse>(
    WORKFLOW_API_ROUTES.breakdownVideo(encodeURIComponent(workspaceId)),
    { method: 'POST', body: payload, ...(opts?.signal ? { signal: opts.signal } : {}) },
  );
}

/** 视频节点：生成视频逐镜头分镜表表格节点 (.htable，含分镜图附件) */
export function storyboardVideo(
  workspaceId: string,
  payload: { nodeId: string; videoPath: string; title?: string; targetNodeId?: string },
): Promise<ApiResult<import('../../workflow/videoStoryboard/schema.ts').StoryboardVideoResponse>> {
  return request<import('../../workflow/videoStoryboard/schema.ts').StoryboardVideoResponse>(
    WORKFLOW_API_ROUTES.storyboardVideo(encodeURIComponent(workspaceId)),
    { method: 'POST', body: payload },
  );
}

/** 视频节点：提取音频并派生下游音频素材节点 */
export function extractAudioFromVideo(
  workspaceId: string,
  payload: { nodeId: string; videoPath: string; outputFormat?: 'mp3' | 'm4a'; title?: string },
): Promise<ApiResult<import('../../workflow/audioExtract/schema.ts').ExtractAudioResponse>> {
  return request<import('../../workflow/audioExtract/schema.ts').ExtractAudioResponse>(
    WORKFLOW_API_ROUTES.extractAudio(encodeURIComponent(workspaceId)),
    { method: 'POST', body: payload },
  );
}

/** 视频节点：转成本地 Depth Anything 黑白深度图视频并派生下游视频节点 */
export function convertVideoToDepth(
  workspaceId: string,
  payload: import('../../workflow/videoDepth/schema.ts').VideoDepthRequest,
): Promise<ApiResult<import('../../workflow/videoDepth/schema.ts').VideoDepthResponse>> {
  return request<import('../../workflow/videoDepth/schema.ts').VideoDepthResponse>(
    WORKFLOW_API_ROUTES.videoDepth(encodeURIComponent(workspaceId)),
    { method: 'POST', body: payload },
  );
}

/** 视频节点：截取当前帧 / 首帧 / 尾帧并保存为新的独立图片节点 */
export function captureVideoFrame(
  workspaceId: string,
  payload: import('../../workflow/videoFrameCapture/schema.ts').VideoFrameCaptureRequest,
): Promise<ApiResult<import('../../workflow/videoFrameCapture/schema.ts').VideoFrameCaptureResponse>> {
  return request<import('../../workflow/videoFrameCapture/schema.ts').VideoFrameCaptureResponse>(
    WORKFLOW_API_ROUTES.captureVideoFrame(encodeURIComponent(workspaceId)),
    { method: 'POST', body: payload },
  );
}

/** 视频节点：截取指定时间区间并派生独立视频节点 */
export function trimVideo(
  workspaceId: string,
  payload: import('../../workflow/videoTrim/schema.ts').VideoTrimRequest,
): Promise<ApiResult<import('../../workflow/videoTrim/schema.ts').VideoTrimResponse>> {
  return request<import('../../workflow/videoTrim/schema.ts').VideoTrimResponse>(
    WORKFLOW_API_ROUTES.trimVideo(encodeURIComponent(workspaceId)),
    { method: 'POST', body: payload },
  );
}

/** 视频节点：裁切画面区域并派生独立视频节点 */
export function cropVideo(
  workspaceId: string,
  payload: import('../../workflow/videoCrop/schema.ts').VideoCropRequest,
): Promise<ApiResult<import('../../workflow/videoCrop/schema.ts').VideoCropResponse>> {
  return request<import('../../workflow/videoCrop/schema.ts').VideoCropResponse>(
    WORKFLOW_API_ROUTES.cropVideo(encodeURIComponent(workspaceId)),
    { method: 'POST', body: payload },
  );
}

/** 视频节点：智能或框选去字幕并派生独立视频节点 */
export function removeVideoSubtitle(
  workspaceId: string,
  payload: import('../../workflow/videoCleanRegion/schema.ts').VideoCleanRegionRequest,
): Promise<ApiResult<import('../../workflow/videoCleanRegion/schema.ts').VideoCleanRegionResponse>> {
  return request<import('../../workflow/videoCleanRegion/schema.ts').VideoCleanRegionResponse>(
    WORKFLOW_API_ROUTES.removeVideoSubtitle(encodeURIComponent(workspaceId)),
    { method: 'POST', body: payload },
  );
}

/** 视频节点：本地人像或绿幕智能抠像并派生独立视频节点 */
export function runVideoMatting(
  workspaceId: string,
  payload: import('../../workflow/videoMatting/schema.ts').VideoMattingRequest,
): Promise<ApiResult<import('../../workflow/videoMatting/schema.ts').VideoMattingResponse>> {
  return request<import('../../workflow/videoMatting/schema.ts').VideoMattingResponse>(
    WORKFLOW_API_ROUTES.videoMatting(encodeURIComponent(workspaceId)),
    { method: 'POST', body: payload },
  );
}

/** 视频节点：多语种配音准备（音轨分离、转写、翻译） */
export function prepareVideoDubbing(
  workspaceId: string,
  payload: import('../../workflow/videoDubbing/schema.ts').VideoDubPrepareRequest,
  signal?: AbortSignal,
): Promise<ApiResult<import('../../workflow/videoDubbing/schema.ts').VideoDubPrepareResponse>> {
  return request<import('../../workflow/videoDubbing/schema.ts').VideoDubPrepareResponse>(
    WORKFLOW_API_ROUTES.videoDubPrepare(encodeURIComponent(workspaceId)),
    { method: 'POST', body: payload, ...(signal ? { signal } : {}) },
  );
}

/** 视频节点：多语种配音合成与混音 */
export function renderVideoDubbing(
  workspaceId: string,
  payload: import('../../workflow/videoDubbing/schema.ts').VideoDubRenderRequest,
  signal?: AbortSignal,
): Promise<ApiResult<import('../../workflow/videoDubbing/schema.ts').VideoDubRenderResponse>> {
  return request<import('../../workflow/videoDubbing/schema.ts').VideoDubRenderResponse>(
    WORKFLOW_API_ROUTES.videoDubRender(encodeURIComponent(workspaceId)),
    { method: 'POST', body: payload, ...(signal ? { signal } : {}) },
  );
}

/** 视频节点：音视频分离或提取人声/伴奏分轨 */
export function separateVideoAv(
  workspaceId: string,
  payload: import('../../workflow/videoSeparateAv/schema.ts').VideoSeparateAvRequest,
): Promise<ApiResult<import('../../workflow/videoSeparateAv/schema.ts').VideoSeparateAvResponse>> {
  return request<import('../../workflow/videoSeparateAv/schema.ts').VideoSeparateAvResponse>(
    WORKFLOW_API_ROUTES.separateVideoAv(encodeURIComponent(workspaceId)),
    { method: 'POST', body: payload },
  );
}

/** 视频节点：本地变速慢放（0.25x 至 4x） */
export function runVideoRetime(
  workspaceId: string,
  payload: import('../../workflow/videoRetime/schema.ts').VideoRetimeRequest,
  signal?: AbortSignal,
): Promise<ApiResult<import('../../workflow/videoRetime/schema.ts').VideoRetimeResponse>> {
  return request<import('../../workflow/videoRetime/schema.ts').VideoRetimeResponse>(
    WORKFLOW_API_ROUTES.retimeVideo(encodeURIComponent(workspaceId)),
    { method: 'POST', body: payload, ...(signal ? { signal } : {}) },
  );
}

/** 多选视频节点：本地一键拼接 */
export function runVideoMerge(
  workspaceId: string,
  payload: import('../../workflow/videoMerge/schema.ts').VideoMergeRequest,
  signal?: AbortSignal,
): Promise<ApiResult<import('../../workflow/videoMerge/schema.ts').VideoMergeResponse>> {
  return request<import('../../workflow/videoMerge/schema.ts').VideoMergeResponse>(
    WORKFLOW_API_ROUTES.mergeVideos(encodeURIComponent(workspaceId)),
    { method: 'POST', body: payload, ...(signal ? { signal } : {}) },
  );
}

/** 视频节点：双视频分屏对比或单视频慢放对比生成 */
export function runVideoCompare(
  workspaceId: string,
  payload: import('../../workflow/videoCompare/schema.ts').VideoCompareRequest,
  signal?: AbortSignal,
): Promise<ApiResult<import('../../workflow/videoCompare/schema.ts').VideoCompareResponse>> {
  return request<import('../../workflow/videoCompare/schema.ts').VideoCompareResponse>(
    WORKFLOW_API_ROUTES.compareVideo(encodeURIComponent(workspaceId)),
    { method: 'POST', body: payload, ...(signal ? { signal } : {}) },
  );
}

/** 多选图片节点：合成带可选背景乐的视频节点 */
export function runImageSlideshow(
  workspaceId: string,
  payload: import('../../workflow/imageSlideshow/schema.ts').ImageSlideshowRequest,
  signal?: AbortSignal,
): Promise<ApiResult<import('../../workflow/imageSlideshow/schema.ts').ImageSlideshowResponse>> {
  return request<import('../../workflow/imageSlideshow/schema.ts').ImageSlideshowResponse>(
    WORKFLOW_API_ROUTES.imageSlideshow(encodeURIComponent(workspaceId)),
    { method: 'POST', body: payload, ...(signal ? { signal } : {}) },
  );
}

/** 视频节点：本地自动检测镜头切点 */
export function detectVideoScenes(
  workspaceId: string,
  payload: import('../../workflow/videoSceneSplit/schema.ts').VideoSceneSplitDetectRequest,
  signal?: AbortSignal,
): Promise<ApiResult<import('../../workflow/videoSceneSplit/schema.ts').VideoSceneSplitDetectResponse>> {
  return request<import('../../workflow/videoSceneSplit/schema.ts').VideoSceneSplitDetectResponse>(
    WORKFLOW_API_ROUTES.videoSceneSplitDetect(encodeURIComponent(workspaceId)),
    { method: 'POST', body: payload, ...(signal ? { signal } : {}) },
  );
}

/** 视频节点：按镜头片段批量拆分输出 */
export function executeVideoSceneSplit(
  workspaceId: string,
  payload: import('../../workflow/videoSceneSplit/schema.ts').VideoSceneSplitExecuteRequest,
  signal?: AbortSignal,
): Promise<ApiResult<import('../../workflow/videoSceneSplit/schema.ts').VideoSceneSplitExecuteResponse>> {
  return request<import('../../workflow/videoSceneSplit/schema.ts').VideoSceneSplitExecuteResponse>(
    WORKFLOW_API_ROUTES.videoSceneSplitExecute(encodeURIComponent(workspaceId)),
    { method: 'POST', body: payload, ...(signal ? { signal } : {}) },
  );
}

/** 图片节点：本地框选去水印/去文字 */
export function cleanImageRegion(
  workspaceId: string,
  payload: import('../../workflow/imageCleanRegion/schema.ts').ImageCleanRegionRequest,
  signal?: AbortSignal,
): Promise<ApiResult<import('../../workflow/imageCleanRegion/schema.ts').ImageCleanRegionResponse>> {
  return request<import('../../workflow/imageCleanRegion/schema.ts').ImageCleanRegionResponse>(
    WORKFLOW_API_ROUTES.cleanImageRegion(encodeURIComponent(workspaceId)),
    { method: 'POST', body: payload, ...(signal ? { signal } : {}) },
  );
}

/** 图片节点：图层分离（调用 live imageGenerate layer_decomposition 并逐层容错落盘） */
export function separateImageLayers(
  workspaceId: string,
  payload: import('../../workflow/layerSeparation/schema.ts').LayerSeparationRequest,
  signal?: AbortSignal,
): Promise<ApiResult<import('../../workflow/layerSeparation/schema.ts').LayerSeparationResponse>> {
  return request<import('../../workflow/layerSeparation/schema.ts').LayerSeparationResponse>(
    WORKFLOW_API_ROUTES.layerSeparation(encodeURIComponent(workspaceId)),
    { method: 'POST', body: payload, ...(signal ? { signal } : {}) },
  );
}

export interface ProjectPageDto {
  id: string;
  title: string;
  canvasWorkspaceId?: string;
  createdAt: string;
  updatedAt?: string;
  otherSessionCount?: number;
}

export interface ProjectPagesResponse {
  projectId: string | null;
  projectTitle: string | null;
  activePageId: string;
  pages: ProjectPageDto[];
}

export function fetchProjectPages(workspaceId: string, sessionId?: string): Promise<ApiResult<ProjectPagesResponse>> {
  const sid = typeof sessionId === 'string' && sessionId.trim() && sessionId.trim() !== 'default'
    ? `?sessionId=${encodeURIComponent(sessionId.trim())}`
    : '';
  return request<ProjectPagesResponse>(`${WORKFLOW_API_ROUTES.workspaceProjectPages(encodeURIComponent(workspaceId))}${sid}`);
}

export function createProjectPage(
  workspaceId: string,
  title?: string,
  sessionId?: string,
): Promise<ApiResult<{ page: ProjectPageDto; workspace: CanvasWorkspaceSnapshot; pages?: ProjectPageDto[] }>> {
  const sid = typeof sessionId === 'string' && sessionId.trim() && sessionId.trim() !== 'default'
    ? sessionId.trim()
    : undefined;
  return request<{ page: ProjectPageDto; workspace: CanvasWorkspaceSnapshot; pages?: ProjectPageDto[] }>(
    WORKFLOW_API_ROUTES.workspaceProjectPages(encodeURIComponent(workspaceId)),
    { method: 'POST', body: { title, ...(sid ? { sessionId: sid } : {}) } },
  );
}

export function setActiveProjectPage(
  workspaceId: string,
  pageId: string,
  sessionId?: string,
): Promise<ApiResult<{ ok: boolean; activePage?: ProjectPageDto; canvasWorkspaceId: string }>> {
  const sid = typeof sessionId === 'string' && sessionId.trim() && sessionId.trim() !== 'default'
    ? sessionId.trim()
    : undefined;
  return request<{ ok: boolean; activePage?: ProjectPageDto; canvasWorkspaceId: string }>(
    WORKFLOW_API_ROUTES.workspaceProjectPageItem(encodeURIComponent(workspaceId), encodeURIComponent(pageId)),
    { method: 'PATCH', body: { active: true, ...(sid ? { sessionId: sid } : {}) } },
  );
}

export function renameProjectPage(
  workspaceId: string,
  pageId: string,
  title: string,
): Promise<ApiResult<{ ok: boolean; activePage?: ProjectPageDto; canvasWorkspaceId: string }>> {
  return request<{ ok: boolean; activePage?: ProjectPageDto; canvasWorkspaceId: string }>(
    WORKFLOW_API_ROUTES.workspaceProjectPageItem(encodeURIComponent(workspaceId), encodeURIComponent(pageId)),
    { method: 'PATCH', body: { title } },
  );
}

export function deleteProjectPage(
  workspaceId: string,
  pageId: string,
  sessionId?: string,
): Promise<ApiResult<{
  ok: boolean;
  trashedId?: string | null;
  project?: { pages?: ProjectPageDto[]; activePageId?: string };
  nextPage?: ProjectPageDto | null;
  nextWorkspaceId?: string | null;
}>> {
  const sid = typeof sessionId === 'string' && sessionId.trim() && sessionId.trim() !== 'default'
    ? `?sessionId=${encodeURIComponent(sessionId.trim())}`
    : '';
  return request(
    `${WORKFLOW_API_ROUTES.workspaceProjectPageItem(encodeURIComponent(workspaceId), encodeURIComponent(pageId))}${sid}`,
    { method: 'DELETE' },
  );
}

export function fetchTrashSettings(): Promise<ApiResult<{ settings: { retentionDays: number } }>> {
  return request<{ settings: { retentionDays: number } }>('/omnimux/trash/settings');
}
