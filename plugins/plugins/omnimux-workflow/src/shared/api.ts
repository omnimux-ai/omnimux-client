import type { SerializedCanvasEdge, SerializedCanvasNode } from './canvasTypes';

/**
 * omnimux-workflow HTTP API contract (route paths + DTO shapes).
 *
 * Contract-first: host routes (src/workflow/routes/canvasRoutes.ts) and the
 * island api client (src/canvas/bridge/apiClient.ts) both reference these
 * constants/types. Full human-readable contract:
 * docs/contracts/canvas-http-api.md.
 *
 * M2 prefix migration: the canonical prefix is /omnimux-workflow. The M1
 * prefix /dsh-workflow stays mounted as a legacy alias (dual registration,
 * no redirect) so existing sessions/bookmarks keep working.
 */

export const WORKFLOW_ROUTE_PREFIX = '/omnimux-workflow';

/** M1 legacy prefix — still matched by the host dispatcher (read + write). */
export const LEGACY_WORKFLOW_ROUTE_PREFIX = '/dsh-workflow';

/** All prefixes the host answers on (canonical first). */
export const WORKFLOW_ROUTE_PREFIXES = [
  WORKFLOW_ROUTE_PREFIX,
  LEGACY_WORKFLOW_ROUTE_PREFIX,
] as const;

export const WORKFLOW_API_ROUTES = {
  /** GET/PATCH: profile-wide last manual model choices. */
  generationPreferences: `${WORKFLOW_ROUTE_PREFIX}/api/generation-preferences`,
  /** GET: build manifest (canvas.js hash for cache busting). */
  manifest: `${WORKFLOW_ROUTE_PREFIX}/api/manifest`,
  /** GET: island bundle (lazy-loaded by CanvasBridge). */
  canvasJs: `${WORKFLOW_ROUTE_PREFIX}/canvas.js`,
  /** GET: workspace summaries. POST: create workspace. */
  workspaces: `${WORKFLOW_ROUTE_PREFIX}/api/workspaces`,
  /** GET/PUT/DELETE one workspace snapshot (PUT uses optimistic lock). */
  workspace: (id: string) => `${WORKFLOW_ROUTE_PREFIX}/api/workspaces/${id}`,
  /** GET/PUT/DELETE one tabular document (.htable) within a workspace. */
  workspaceTable: (workspaceId: string, tableId: string) =>
    `${WORKFLOW_ROUTE_PREFIX}/api/workspaces/${workspaceId}/tables/${tableId}`,
  /** GET: lightweight { id, version } — external-edit polling (PR3). */
  workspaceVersion: (id: string) => `${WORKFLOW_ROUTE_PREFIX}/api/workspaces/${id}/version`,
  /** GET: real-time workspace update SSE stream (text/event-stream). */
  workspaceEvents: (id: string) => `${WORKFLOW_ROUTE_PREFIX}/api/workspaces/${id}/events`,
  /** GET: recoverable pre-merge / pre-restore history snapshots for a workspace. */
  workspaceHistory: (id: string) => `${WORKFLOW_ROUTE_PREFIX}/api/workspaces/${id}/history`,
  /** POST: restore one history snapshot by advancing workspace version monotonically. */
  workspaceHistoryRestore: (id: string, snapshotId: string) =>
    `${WORKFLOW_ROUTE_PREFIX}/api/workspaces/${id}/history/${snapshotId}/restore`,
  /** GET/PUT: project-private assets.json (independent rev, never canvas.version). */
  workspaceAssets: (id: string) => `${WORKFLOW_ROUTE_PREFIX}/api/workspaces/${id}/assets`,
  /** POST: create a logical folder record in assets.json. */
  workspaceAssetsMkdir: (id: string) => `${WORKFLOW_ROUTE_PREFIX}/api/workspaces/${id}/assets/mkdir`,
  /** POST: copy source files into `<ProjectRoot>/assets/imported/`. */
  workspaceAssetsIngest: (id: string) => `${WORKFLOW_ROUTE_PREFIX}/api/workspaces/${id}/assets/ingest`,
  /** POST application/octet-stream: bounded external audio bytes, never a URL. */
  workspaceAudioBytes: (id: string) => `${WORKFLOW_ROUTE_PREFIX}/api/workspaces/${id}/assets/audio-bytes`,
  /** POST application/octet-stream: bounded pasted/uploaded image, video, or audio bytes (magic-byte sniffed). */
  workspaceMediaBytes: (id: string) => `${WORKFLOW_ROUTE_PREFIX}/api/workspaces/${id}/assets/media-bytes`,
  /** POST: deprecated alias of ingest (physical copy, not a path index). */
  workspaceAssetsIndex: (id: string) => `${WORKFLOW_ROUTE_PREFIX}/api/workspaces/${id}/assets/index`,
  /** POST: copy a global library subject into `<ProjectRoot>/assets/subjects/<id>/`. */
  workspaceAssetsInstantiate: (id: string) => `${WORKFLOW_ROUTE_PREFIX}/api/workspaces/${id}/assets/instantiate`,
  /** POST: copy a project file into the global library (explicit promote). */
  workspaceAssetsPromote: (id: string) => `${WORKFLOW_ROUTE_PREFIX}/api/workspaces/${id}/assets/promote`,
  /** GET: stream a project-relative file (Range 206). */
  workspaceFile: (id: string, rel: string) =>
    `${WORKFLOW_ROUTE_PREFIX}/api/workspaces/${id}/file?rel=${encodeURIComponent(rel)}`,
  /** POST: verify or self-heal relink workspace media files by relPath / sha256. */
  workspaceMediaRelink: (id: string) =>
    `${WORKFLOW_ROUTE_PREFIX}/api/workspaces/${id}/media/relink`,
  /** GET: alias of workspaceFile (`?workspace=&rel=`). */
  projectFile: `${WORKFLOW_ROUTE_PREFIX}/api/project-file`,
  /** GET: generation capability catalog (M3/M4 fills real data). */
  capabilities: `${WORKFLOW_ROUTE_PREFIX}/api/capabilities`,
  /** GET: media files under the plugin-owned media dir (traversal-guarded). */
  media: `${WORKFLOW_ROUTE_PREFIX}/media`,
  /** POST: native file/folder picker → absolute paths (no copy). */
  pick: `${WORKFLOW_ROUTE_PREFIX}/api/pick`,
  /**
   * ComfyUI 托管后端（Issue #3690 M2a 路由 / #3701 M2c 界面）：
   * state 读状态机，install/start/stop 是动作，log 读安装日志尾部。
   */
  comfyBackendState: `${WORKFLOW_ROUTE_PREFIX}/api/comfy-backend/state`,
  comfyBackendInstall: `${WORKFLOW_ROUTE_PREFIX}/api/comfy-backend/install`,
  comfyBackendStart: `${WORKFLOW_ROUTE_PREFIX}/api/comfy-backend/start`,
  comfyBackendStop: `${WORKFLOW_ROUTE_PREFIX}/api/comfy-backend/stop`,
  comfyBackendLog: (lines: number) => `${WORKFLOW_ROUTE_PREFIX}/api/comfy-backend/log?lines=${lines}`,
  /** GET/POST: 托管后端设置（安装根、已有模型目录）。 */
  comfyBackendSettings: `${WORKFLOW_ROUTE_PREFIX}/api/comfy-backend/settings`,
  /** GET: stream an imported local file by realPath (Range 206). */
  localFile: `${WORKFLOW_ROUTE_PREFIX}/api/local-file`,
  /** POST: batch exists/size probe for imported realPath values. */
  localFileProbe: `${WORKFLOW_ROUTE_PREFIX}/api/local-file/probe`,
  /** GET: execution summaries. POST: create execution {mode, nodeIds?}. */
  executions: (workspaceId: string) => `${WORKFLOW_ROUTE_PREFIX}/api/workspaces/${workspaceId}/executions`,
  /** GET: one execution status snapshot. */
  execution: (workspaceId: string, executionId: string) =>
    `${WORKFLOW_ROUTE_PREFIX}/api/workspaces/${workspaceId}/executions/${executionId}`,
  /** GET: execution SSE event stream (text/event-stream). */
  executionEvents: (workspaceId: string, executionId: string) =>
    `${WORKFLOW_ROUTE_PREFIX}/api/workspaces/${workspaceId}/executions/${executionId}/events`,
  /** POST: speech-to-text transcription (Issue 744; default model whisper-1, default format srt). */
  speechToText: (workspaceId: string) =>
    `${WORKFLOW_ROUTE_PREFIX}/api/workspaces/${workspaceId}/speech-to-text`,
  /** POST: extract video from social media URL and download to local media. */
  extractVideo: (workspaceId: string) =>
    `${WORKFLOW_ROUTE_PREFIX}/api/workspaces/${workspaceId}/extract-video`,
  /** POST: deconstruct video into structured table document (.htable). */
  deconstructVideo: (workspaceId: string) =>
    `${WORKFLOW_ROUTE_PREFIX}/api/workspaces/${workspaceId}/deconstruct-video`,
  /** POST: generate video storyboard table with keyframe image attachments and scripts. */
  storyboardVideo: (workspaceId: string) =>
    `${WORKFLOW_ROUTE_PREFIX}/api/workspaces/${workspaceId}/storyboard-video`,
  /** POST: extract audio track from video and generate material audio node. */
  extractAudio: (workspaceId: string) =>
    `${WORKFLOW_ROUTE_PREFIX}/api/workspaces/${workspaceId}/extract-audio`,
  /** POST: convert a video into a grayscale depth-map video (local Depth Anything). */
  videoDepth: (workspaceId: string) =>
    `${WORKFLOW_ROUTE_PREFIX}/api/workspaces/${workspaceId}/video-depth`,
  /** POST: capture a frame (current/first/last) from a video as a lossless PNG. */
  captureVideoFrame: (workspaceId: string) =>
    `${WORKFLOW_ROUTE_PREFIX}/api/workspaces/${workspaceId}/capture-frame`,
  /** POST: trim a video segment [startSeconds, endSeconds] with optional audio toggle. */
  trimVideo: (workspaceId: string) =>
    `${WORKFLOW_ROUTE_PREFIX}/api/workspaces/${workspaceId}/trim-video`,
  /** POST: crop a video frame region to even yuv420p dimensions. */
  cropVideo: (workspaceId: string) =>
    `${WORKFLOW_ROUTE_PREFIX}/api/workspaces/${workspaceId}/crop-video`,
  /** POST: reverse-prompt an image node via Hub headlessSkill. */
  reversePromptImage: (workspaceId: string) =>
    `${WORKFLOW_ROUTE_PREFIX}/api/workspaces/${workspaceId}/reverse-prompt-image`,
  /** POST: remove burned-in subtitles or overlays (auto or box mode). */
  removeVideoSubtitle: (workspaceId: string) =>
    `${WORKFLOW_ROUTE_PREFIX}/api/workspaces/${workspaceId}/remove-subtitle`,
  /** POST: extract portrait or chroma-key matted video locally. */
  videoMatting: (workspaceId: string) =>
    `${WORKFLOW_ROUTE_PREFIX}/api/workspaces/${workspaceId}/video-matting`,
  /** POST: adjust video playback speed locally via FFmpeg video_retime. */
  retimeVideo: (workspaceId: string) =>
    `${WORKFLOW_ROUTE_PREFIX}/api/workspaces/${workspaceId}/retime-video`,
  /** POST: merge multiple local videos via FFmpeg video_merge. */
  mergeVideos: (workspaceId: string) =>
    `${WORKFLOW_ROUTE_PREFIX}/api/workspaces/${workspaceId}/merge-videos`,
  /** POST: dual-video split compare or single-video reveal slow-mo via video_compare. */
  compareVideo: (workspaceId: string) =>
    `${WORKFLOW_ROUTE_PREFIX}/api/workspaces/${workspaceId}/compare-video`,
  /** POST: compose multiple local images with optional looping BGM via slideshow_export. */
  imageSlideshow: (workspaceId: string) =>
    `${WORKFLOW_ROUTE_PREFIX}/api/workspaces/${workspaceId}/image-slideshow`,
  /** POST: detect shot cut points locally via video_scene_detect. */
  videoSceneSplitDetect: (workspaceId: string) =>
    `${WORKFLOW_ROUTE_PREFIX}/api/workspaces/${workspaceId}/split-video/detect`,
  /** POST: split a local video into selected shot clips via video_split. */
  videoSceneSplitExecute: (workspaceId: string) =>
    `${WORKFLOW_ROUTE_PREFIX}/api/workspaces/${workspaceId}/split-video/execute`,
  /** POST: remove boxed watermarks or text on a local image via video_clean_region. */
  cleanImageRegion: (workspaceId: string) =>
    `${WORKFLOW_ROUTE_PREFIX}/api/workspaces/${workspaceId}/clean-image-region`,
  /** POST: decompose an image node into transparent layers via imageGenerate. */
  layerSeparation: (workspaceId: string) =>
    `${WORKFLOW_ROUTE_PREFIX}/api/workspaces/${workspaceId}/layer-separation`,
  /** POST: prepare multilingual dubbing (extract/separate audio, transcribe, translate). */
  videoDubPrepare: (workspaceId: string) =>
    `${WORKFLOW_ROUTE_PREFIX}/api/workspaces/${workspaceId}/dub-video/prepare`,
  /** POST: render one dubbed video track via cloud voice_clone/TTS + FFmpeg audio mix. */
  videoDubRender: (workspaceId: string) =>
    `${WORKFLOW_ROUTE_PREFIX}/api/workspaces/${workspaceId}/dub-video/render`,
  /** POST: separate video & audio tracks, or extract vocal/music stems. */
  separateVideoAv: (workspaceId: string) =>
    `${WORKFLOW_ROUTE_PREFIX}/api/workspaces/${workspaceId}/separate-av`,
  /** POST: extract audio track locally and transcribe a video node to SRT or plain text. */
  transcribeVideo: (workspaceId: string) =>
    `${WORKFLOW_ROUTE_PREFIX}/api/workspaces/${workspaceId}/transcribe-video`,
  /** POST: separate vocal and instrumental stems from a local/remote audio node. */
  audioStems: (workspaceId: string) =>
    `${WORKFLOW_ROUTE_PREFIX}/api/workspaces/${workspaceId}/audio-stems`,
  /** POST: transcribe and translate an audio node into text or SRT. */
  translateAudio: (workspaceId: string) =>
    `${WORKFLOW_ROUTE_PREFIX}/api/workspaces/${workspaceId}/translate-audio`,
  /** POST: reverse-prompt a video node via Hub headlessSkill. */
  reversePromptVideo: (workspaceId: string) =>
    `${WORKFLOW_ROUTE_PREFIX}/api/workspaces/${workspaceId}/reverse-prompt-video`,
  /** POST: frame-by-frame video breakdown table (.htable) across selectable dimensions. */
  breakdownVideo: (workspaceId: string) =>
    `${WORKFLOW_ROUTE_PREFIX}/api/workspaces/${workspaceId}/breakdown-video`,
  /** GET: list templates. POST: create template. */
  templates: `${WORKFLOW_ROUTE_PREFIX}/api/templates`,
  /** GET/DELETE one template. */
  template: (id: string) => `${WORKFLOW_ROUTE_PREFIX}/api/templates/${id}`,
  /** GET/POST: project pages associated with a canvas workspace. */
  workspaceProjectPages: (workspaceId: string) =>
    `${WORKFLOW_ROUTE_PREFIX}/api/workspaces/${workspaceId}/project-pages`,
  /** PATCH/DELETE: one project page associated with a canvas workspace. */
  workspaceProjectPageItem: (workspaceId: string, pageId: string) =>
    `${WORKFLOW_ROUTE_PREFIX}/api/workspaces/${workspaceId}/project-pages/${pageId}`,
  /** GET/PUT: per-session active canvas page binding. */
  sessionCanvasPage: (sessionId: string) =>
    `${WORKFLOW_ROUTE_PREFIX}/api/sessions/${sessionId}/canvas-page`,
} as const;

/** GET /api/manifest response. */
export interface BuildManifest {
  /** sha256 (hex, first 16 chars) of lib/canvas.js. */
  canvasHash: string;
}

import type { VoiceOptionMeta } from './voiceCatalog.ts';
export type { VoiceOptionMeta } from './voiceCatalog.ts';

export interface ModelParameterOption<T = string | number> {
  value: T;
  label: string;
}

export interface VoiceCatalogOption extends ModelParameterOption<string> {
  /** Present for rich voice catalogs; legacy providers may only send value/label. */
  meta?: VoiceOptionMeta;
}

export interface ModelParameterSchema {
  /** Prompt length constraints, measured in Unicode code points. */
  prompt?: {
    minLength?: number;
    maxLength?: number;
  };
  /** 画幅选项与默认值 */
  aspectRatio?: {
    options: Array<ModelParameterOption<string>>;
    defaultValue?: string;
  };
  /** 时长选项或范围与默认值 */
  duration?: {
    options?: Array<ModelParameterOption<number>>;
    range?: { min: number; max: number; step?: number };
    defaultValue?: number;
    unit?: string;
    /** -1 asks the provider to choose the output duration. */
    allowAuto?: boolean;
  };
  /** 分辨率选项与默认值 */
  resolution?: {
    options: Array<ModelParameterOption<string>>;
    defaultValue?: string;
    /** Provider enum accepts case-insensitive input and emits the documented spelling. */
    caseInsensitive?: boolean;
  };
  /** 短边分辨率上限（与 resolution 互斥，video_upscale） */
  resolutionLimit?: {
    type: 'integer';
    range?: { min: number; max: number; step?: number };
  };
  /** 输出帧率（video_upscale） */
  fps?: {
    type: 'number' | 'integer';
    range?: { min: number; max: number; step?: number };
  };
  /** 码率档位（video_upscale） */
  bitrateLevel?: {
    options: Array<ModelParameterOption<string>>;
    defaultValue?: string;
  };
  /** 目标码率 kbps（video_upscale） */
  bitrate?: {
    type: 'integer';
    range?: { min: number; max: number; step?: number };
  };
  /** 视频增强场景预设（video_upscale） */
  scene?: {
    options: Array<ModelParameterOption<string>>;
    defaultValue?: string;
  };
  /** 视频增强风格（video_upscale） */
  enhanceStyle?: {
    options: Array<ModelParameterOption<string>>;
    defaultValue?: string;
  };
  /** 生成质量/模式选项 */
  quality?: {
    options: Array<ModelParameterOption<string>>;
    defaultValue: string;
  };
  /** 图像背景选项（如 opaque / transparent） */
  background?: {
    supported?: boolean;
    options: Array<ModelParameterOption<string>>;
    defaultValue?: string;
    fixed?: string;
  };
  /** 音效支持 */
  sound?: {
    supported: boolean;
    defaultValue: boolean;
  };
  seed?: {
    type: 'integer';
    range?: { min: number; max: number; step?: number };
  };
  watermark?: {
    supported: boolean;
    defaultValue: boolean;
  };
  outputFormat?: {
    options: Array<ModelParameterOption<string>>;
    defaultValue: string;
  };
  referenceTaskType?: {
    options: Array<ModelParameterOption<string>>;
    defaultValue: string;
  };
  generationType?: {
    options: Array<ModelParameterOption<string>>;
    defaultValue: string;
  };
  returnLastFrame?: {
    supported: boolean;
    defaultValue: boolean;
  };
  webSearch?: {
    supported: boolean;
    defaultValue: boolean;
  };
  nsfwCheck?: {
    supported: boolean;
    defaultValue: boolean;
  };
  /** 音色选项 (TTS) */
  voice?: {
    options: VoiceCatalogOption[];
    defaultValue: string;
  };
  /** 纯音乐选项 (Suno) */
  instrumental?: {
    supported: boolean;
    defaultValue: boolean;
  };
  /** 语速倍率 (TTS) */
  speed?: {
    type?: 'number' | 'integer';
    range?: { min?: number; max?: number; step?: number };
    defaultValue?: number;
  };
  /** 音频输出格式 (TTS) */
  format?: {
    options: Array<ModelParameterOption<string>>;
    defaultValue?: string;
  };
  /** 情绪控制模式 (voice_clone) */
  emo_control_method?: {
    options: Array<ModelParameterOption<string>>;
    defaultValue?: string;
  };
  /** 开心情绪强度 [0, 1] (voice_clone) */
  emo_happy?: {
    type?: 'number';
    range?: { min: number; max: number; step?: number };
  };
  /** 悲伤情绪强度 [0, 1] (voice_clone) */
  emo_sad?: {
    type?: 'number';
    range?: { min: number; max: number; step?: number };
  };
  /** 愤怒情绪强度 [0, 1] (voice_clone) */
  emo_angry?: {
    type?: 'number';
    range?: { min: number; max: number; step?: number };
  };
}

import type { ModelInputCapability } from './validation/modelCompatibilityEvaluator.ts';
export type { ModelInputCapability };

// ============================================================================
// Catalog v1.1 contract DTO (Issue #466 — canvas consumes the hub projection)
// ============================================================================
//
// The hub (`omnimux`) owns the contract SSOT; workflow NEVER imports it.
// These shapes mirror the seam / HTTP DTO only. Operation ids are plain
// `string` + metadata — workflow must NOT copy the registry N-entry union.

export type ValueSource = 'local_field' | 'upstream_output';
export interface TextComposition {
  kind: 'content_with_instruction' | 'single_body' | 'separate_roles';
  localRole: 'body' | 'instruction' | 'lyrics' | 'style';
}

/** One operation input slot (contract v1.1). */
export interface InputSlotDto {
  slot: string;
  /** 'text' | 'image' | 'video' | 'audio' | 'document' (open string). */
  type: string;
  role: string;
  /** Presentation role of the first item within an ordered multi-item slot. */
  firstItemRole?: string;
  source?: 'user' | 'upstream_edge' | 'node_field';
  valueSources?: ValueSource[];
  composition?: TextComposition;
  min: number;
  /** null means the official source does not publish an upper bound. */
  max: number | null;
  allowedMimes?: string[];
  maxSizeMb?: number;
  /** True when the official limit is strictly less than maxSizeMb. */
  maxSizeExclusive?: boolean;
  minDurationSec?: number;
  maxDurationSec?: number;
  totalMinDurationSec?: number;
  totalMaxDurationSec?: number;
  /** Input duration plus requested output duration must not exceed this value. */
  combinedOutputMaxDurationSec?: number;
  totalMinExclusive?: boolean;
  totalMaxExclusive?: boolean;
  limitSource?: { kind: string; url?: string; note?: string };
}

/** Operation-level contract (research/execution/listed are per-operation). */
export interface OperationContractDto {
  id: string;
  /** Public submit and poll protocol for a verified gateway operation. */
  gatewayProtocol?: string;
  /** Display semantics published by the gateway, independent of the request operation ID. */
  modeKind?: string;
  label?: string;
  labelEn?: string;
  output: { type: string; allowedMimes?: string[]; min?: number; max?: number };
  inputs: InputSlotDto[];
  inputGroups?: Array<{ slots: string[]; min: number; hint?: string }>;
  research?: { status?: string; docUrl?: string; verifiedAt?: string; notes?: string };
  execution?: { status?: string; profileId?: string; seam?: string; notes?: string };
  implementation?: { status?: string; profileId?: string; seam?: string; verifiedAt?: string; notes?: string };
  listed?: boolean;
  /** Legacy operation-name aliases (read-time mapping only). */
  aliases?: string[];
  parameters?: Record<string, unknown>;
}

/**
 * Price block of one gateway line.
 *
 * Every number is the gateway's own (snapshot unit price × group ratio); the
 * canvas never derives or mirrors it. When the gateway bills by an expression
 * or by reported tokens there is no comparable number: `pointsEstimate` is
 * `null` and `pointsNote` explains why.
 */
export interface CatalogChannelGroupPricingDto {
  billingMode?: string;
  /** Snapshot unit price for the model (USD per second / per task). */
  unitPriceUsd?: number | null;
  /** Snapshot group ratio of this line. */
  groupRatio?: number | null;
  /** Comparable points estimate; `null` when the gateway publishes no single number. */
  pointsEstimate?: number | null;
  /** Why no single comparable number exists (tiered range / expression / per-token / dynamic). */
  pointsNote?: string;
  /** Structured quote classification from gateway `billing_quote`. */
  quoteKind?: 'fixed' | 'linear' | 'tiered' | 'token' | 'dynamic';
  /** Structured quote billing unit (e.g. `second`, `image`, `request`, `1m_tokens`). */
  quoteUnit?: string;
  /** Group-adjusted USD unit price when a single scalar rate applies. */
  effectiveUnitPriceUsd?: number | null;
  /** Min/max points range across tiers when `quoteKind === 'tiered'` has multiple distinct tiers. */
  pointsRange?: { min: number; max: number };
  /** Min/max USD unit price range across tiers when `quoteKind === 'tiered'`. */
  unitPriceRangeUsd?: { min: number; max: number };
  /** Resolved per-tier quotes for `quoteKind === 'tiered'`. */
  tiers?: Array<{ tier?: string; when: Record<string, string>; unitUsd: number; points: number }>;
  /** Group-adjusted per-1M token USD rates when `quoteKind === 'token'`. */
  tokenRates?: Record<string, number>;
  /** Alias of `groupRatio` kept for existing consumers. */
  discountRate?: number | null;
  /** Alias of `groupRatio` kept for existing consumers. */
  priceRatio?: number | null;
  sortWeight?: number;
}

/**
 * One gateway line (channel group) of a model, as projected by the hub catalog
 * (`projectChannelGroups`): membership comes from the snapshot's `enable_groups`,
 * the price from its `group_ratio` + per-model billing, and the label / badge /
 * SLA / constraints / default pin from the hub's display-override table.
 *
 * This is the canvas's only authority for "which lines exist and what they cost".
 */
export interface CatalogChannelGroupDto {
  id: string;
  label: string;
  fullLabel?: string;
  badge?: string;
  /** Gateway group appended as `model@wireGroup`; falls back to `id`. */
  wireGroup?: string;
  /** Upstream model this line is served by, when it differs from the product id. */
  wireModel?: string;
  pricing?: CatalogChannelGroupPricingDto;
  /** What this line actually accepts; narrows the model contract for this node. */
  constraints?: import('./validation/lineConstraints.ts').LineConstraints;
  /** Complete gateway operation variants. Alternatives must never be flattened. */
  effectiveOperations?: OperationContractDto[];
  effectiveVersion?: string;
  defaultOperationId?: string;
  sla?: { stability24h: number; avgWaitTimeSec?: number };
  enabled: boolean;
  /** Marks the line pre-selected when the model offers several tiers. */
  default?: boolean;
}

/** Authoritative model row of the Catalog v1.1 DTO (`models[]`). */
export type ModelExecutionStatus = 'ready' | 'unsupported' | 'unverified';
export type ModelCatalogSource = 'gateway' | 'custom';

export interface CatalogModelDto {
  id: string;
  /** Presence identifies a verified gateway directory, including an empty group set. */
  effectiveVideoVersion?: string;
  /** Transient row constrained to a selected gateway video group. */
  effectiveVideoProjection?: true;
  /** Presence identifies a gateway image model publishing per-group effective_image rules. */
  effectiveImageVersion?: string;
  /** Transient row constrained to a selected gateway image group. */
  effectiveImageProjection?: true;
  label: string;
  /** Where this row came from: gateway publication or a user-configured provider. */
  source?: ModelCatalogSource;
  /** Whether the local plugin can execute this model; never used as visibility filter. */
  executionStatus?: ModelExecutionStatus;
  /** Gateway-public or custom row; safe to show in directory/settings. */
  visible?: boolean;
  /** The only state generation pickers, defaults and auto-adaptation may act on. */
  selectable?: boolean;
  availabilityReason?: 'gateway_delisted' | 'contract_missing' | 'adapter_missing' | 'profile_incomplete';
  /** Provider identity for custom rows; absent for gateway rows. */
  providerId?: string;
  /** Display-only provenance label (OmniMux Gateway / provider name). */
  sourceLabel?: string;
  family?: string;
  /** Human-facing family label projected by the hub catalog (e.g. Seedream). */
  familyLabel?: string;
  /** Canonical gateway vendor brand slug (display-only, excluded from execution fingerprint). */
  brandId?: string;
  /** Gateway-supplied human-readable brand name. */
  brandName?: string;
  /** Optional validated monochrome 24x24 SVG `<path d>` fallback for unknown gateway brands. */
  brandIconPath?: string;
  badge?: string;
  subtitle?: string;
  /** Runtime/wire model-id aliases normalized to `id`. */
  aliases?: string[];
  operations?: OperationContractDto[];
  parameters?: ModelParameterSchema | Record<string, unknown>;
  routing?: { channel: string; wireModel: string; endpoint: string; automaticFallback?: boolean };
  /** Derived summary only — never use as a per-operation gate. */
  listed?: boolean;
  listedOperations?: string[];
  disposition?: string;
  /** Gateway Contract v2 provenance when the row came from the gateway catalog. */
  gateway?: {
    schemaVersion?: string;
    contractVersion?: string;
    status?: string;
    unknowns?: string[];
  };
  /** Gateway lines this model is served on, with their snapshot-derived prices. */
  channelGroups?: CatalogChannelGroupDto[];
}

export interface CapabilityModelItem {
  id: string;
  effectiveVideoVersion?: string;
  effectiveImageVersion?: string;
  label: string;
  source?: ModelCatalogSource;
  executionStatus?: ModelExecutionStatus;
  visible?: boolean;
  selectable?: boolean;
  availabilityReason?: 'gateway_delisted' | 'contract_missing' | 'adapter_missing' | 'profile_incomplete';
  providerId?: string;
  sourceLabel?: string;
  badge?: string;
  subtitle?: string;
  family?: string;
  /** Human-facing family label projected by the hub catalog (e.g. Seedream). */
  familyLabel?: string;
  /** Canonical gateway vendor brand slug (display-only, excluded from execution fingerprint). */
  brandId?: string;
  /** Gateway-supplied human-readable brand name. */
  brandName?: string;
  /** Optional validated monochrome 24x24 SVG `<path d>` fallback for unknown gateway brands. */
  brandIconPath?: string;
  aliases?: string[];
  inputCapability?: ModelInputCapability;
  parameters?: ModelParameterSchema;
  /** Gateway lines this model is served on, with their snapshot-derived prices. */
  channelGroups?: CatalogChannelGroupDto[];
  /** Gateway Contract v2 provenance when the row came from the gateway catalog. */
  gateway?: {
    schemaVersion?: string;
    contractVersion?: string;
    status?: string;
    unknowns?: string[];
  };
}

/** Scoped brand presentation metadata projected by the gateway / hub catalog. */
export interface CatalogBrandMeta {
  id: string;
  name: string;
  iconPath?: string;
}

/** GET /api/capabilities response (hub modelCatalog.list shape). */
export interface CapabilityCatalog {
  /** Gateway snapshot truth this catalog was built against. */
  gateway?: {
    source?: string;
    digest?: string | null;
    models?: number;
    missingContract?: string[];
    adapterUnsupported?: string[];
  };
  /** Canvas product curation, separate from model input capabilities. */
  generationPolicy?: Readonly<Record<import('./canvasTypes.ts').MaterialType, import('./generationPolicy.ts').GenerationPolicy>>;
  source: 'static-stub' | 'omnimux';
  /** Contract schema version ('1.1' when the hub projects contract v1.1). */
  schemaVersion?: string;
  /** Hub content hash; used by canvas cache invalidation. */
  fingerprint?: string;
  /** Display-inclusive catalog hash; refreshes local cache on brand metadata updates without triggering graph reconcile. */
  presentationFingerprint?: string;
  /** Scoped gateway brand dictionary for models referenced in this catalog. */
  brands?: Record<string, CatalogBrandMeta>;
  /** SHA-256 of the voice-preview mapping snapshot from the loaded index. Optional for old hubs and static stubs. */
  preview_fingerprint?: string;
  /** Per-type default model ids (env → settings → config → first sorted). */
  defaults?: {
    text?: string;
    image?: string;
    video?: string;
    audio?: string;
    document?: string;
  };
  /** Authoritative contract rows (operations/inputs/output/research/execution). */
  models?: CatalogModelDto[];
  /** Per-operation default model id (hub catalog-defaults). */
  defaultsByOperation?: Record<string, string>;
  /** Per-kind generation mode a new node starts in (hub catalog defaultOperations). */
  defaultOperations?: Partial<Record<'text' | 'image' | 'video' | 'audio' | 'document', {
    modelId: string;
    operationId: string;
    rule: string;
  }>>;
  text: Array<CapabilityModelItem>;
  image: Array<CapabilityModelItem>;
  video: Array<CapabilityModelItem>;
  audio: Array<CapabilityModelItem>;
  /** Imported document materials are not model-generated; kept for uniform bucket access. */
  document?: Array<CapabilityModelItem>;
}

// ============================================================================
// Execution API DTOs (M3)
// ============================================================================

/** Execution lifecycle status (host ExecutionContext.ExecutionStatus). */
export type ExecutionApiStatus =
  | 'pending'
  | 'running'
  | 'paused'
  | 'completed'
  | 'error'
  | 'cancelled';

/** Node execution status (host ExecutionContext.NodeStatus). */
export type NodeExecutionApiStatus = 'pending' | 'running' | 'completed' | 'error' | 'skipped';

/**
 * Upstream attribution carried by failed route envelopes (`body.upstream`).
 *
 * `code` is the machine code from the hub / video layer (never shown to the
 * user); `detail` is the sanitized upstream summary (≤200 chars) and is the
 * only technical text the canvas failure card is allowed to surface.
 */
export interface ApiUpstream {
  code: string;
  detail: string;
}

/** Execution request metadata captured for group verification. */
export interface ExecutionRequestMeta {
  mode: 'full' | 'subset' | 'single';
  nodeIds?: string[];
  groupId?: string;
  graphHash?: string;
}

/** POST /executions request body. */
export interface StartExecutionPayload {
  /** Freshness proof for the assignment shown on one node before its submit click. */
  expectedInput?: import('./graph/feedSlot/prepareExecutionSlotGraph.ts').RunSnapshotProof;
  /** Last successfully saved input version; mismatch returns 409 version_conflict. */
  expectedVersion?: number;
  /** Current client graph snapshot for a submit that must not wait for saveNow. */
  graph?: {
    nodes: SerializedCanvasNode[];
    edges: SerializedCanvasEdge[];
  };
  /** full = whole graph; subset = nodeIds + transitive upstream closure; single = target nodeIds only (inheriting existing upstream outputs). */
  mode?: 'full' | 'subset' | 'single';
  /** Required for subset and single modes. */
  nodeIds?: string[];
  /** Template group that owns this run; used by the publish gate. */
  groupId?: string;
  /** Stable hash of the group's publish-relevant graph at submit time. */
  graphHash?: string;
}

/** POST /executions response. */
export interface CreateExecutionResponse {
  execution: {
    id: string;
    workspaceId: string;
    status: ExecutionApiStatus;
    totalNodes: number;
    createdAt: string;
  };
}

/** GET /executions (list) entry. */
export interface ExecutionSummaryDto {
  id: string;
  workspaceId: string;
  status: ExecutionApiStatus;
  createdAt: string;
  progress: { total: number; completed: number; percentage: number };
  request?: ExecutionRequestMeta;
}

/** Per-node latest execution outcome returned when `GET /executions?nodeIds=...` is requested. */
export interface NodeLatestExecutionOutcomeDto {
  executionId: string;
  executionStatus: ExecutionApiStatus;
  nodeStatus: NodeExecutionApiStatus;
  createdAt: string;
  startedAt: number | null;
  completedAt: number | null;
  error: string | null;
  errorDetail?: GenerationErrorDetail;
  output?: import('./executionOutcomePatch.ts').ExecutionNodeOutput;
}

/** Operation entry surfaced inside structured generation error metadata. */
export interface GenerationErrorOperationDto {
  id: string;
  label: string;
  labelEn?: string;
}

/** Candidate channel group suggestion with real gateway pricing & operations. */
export interface GenerationErrorSuggestedGroupDto {
  id: string;
  label: string;
  wireGroup?: string;
  badge?: string;
  default?: boolean;
  pricing?: CatalogChannelGroupPricingDto;
  supportedOperations?: GenerationErrorOperationDto[];
}

/**
 * Structured generation error payload (Issue 708).
 * Carried on SeamGatewayError.details, ExecutionContext snapshots/SSE,
 * workflow_run summaries, and canvas MaterialNode failure cards.
 */
export interface GenerationErrorDetail {
  code?: string;
  model?: string;
  group?: string;
  groupLabel?: string;
  operation?: string;
  operationLabel?: string;
  supportedOperations?: GenerationErrorOperationDto[];
  suggestedGroups?: GenerationErrorSuggestedGroupDto[];
  pricing?: CatalogChannelGroupPricingDto;
}

/** GET /executions/:id response (status snapshot; SSE missed-event backfill). */
export interface ExecutionSnapshotDto {
  id: string;
  workspaceId: string;
  status: ExecutionApiStatus;
  createdAt: string;
  startedAt: number | null;
  completedAt: number | null;
  error: string | null;
  errorDetail?: GenerationErrorDetail;
  totalNodes: number;
  completedNodes: number;
  progress: {
    total: number;
    completed: number;
    running: number;
    pending: number;
    percentage: number;
  };
  nodeStates: Record<
    string,
    {
      status: NodeExecutionApiStatus;
      startedAt: number | null;
      completedAt: number | null;
      error: string | null;
      errorDetail?: GenerationErrorDetail;
    }
  >;
  nodeOutputs: Record<string, unknown>;
  mediaAssets: Record<string, Array<Record<string, unknown>>>;
  breakpoints: string[];
  request?: ExecutionRequestMeta;
}

// ============================================================================
// Table Node API DTOs (.htable L2 persistence)
// ============================================================================

export interface SaveWorkspaceTablePayload {
  expectedRev: number;
  document: import('./types/htable').HTableDocument;
}

export interface WorkspaceTableDto {
  tableId: string;
  tablePath: string;
  contentRev: number;
  rowCount: number;
  columnCount: number;
  title: string;
  document: import('./types/htable').HTableDocument;
}

export interface WorkspaceTableResponse {
  table?: WorkspaceTableDto;
  error?: string;
  message?: string;
  currentRev?: number;
}
