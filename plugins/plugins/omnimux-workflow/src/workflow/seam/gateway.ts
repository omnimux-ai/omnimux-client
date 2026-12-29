/**
 * ★ Extension point: GenerationGateway seam interface (replaceable).
 *
 * The canvas never calls model APIs itself. All generation work flows
 * through this gateway. M1–M3 shipped the mock implementation; M4 adds the
 * OmniMux seam client (omnimuxGateway.ts) over ctx.get('videoGenerate' |
 * 'imageGenerate' | 'textComplete') and assembles one of the two at mount
 * (gatewaySelection.ts) — the vertical I/O rule (docs/contracts/hub.md).
 */

export type GenerationCapability = 'text' | 'image' | 'video' | 'audio';

export type MediaInputRole =
  | 'reference'
  | 'first_frame'
  | 'last_frame'
  | 'controlnet'
  | 'mask'
  | 'audio_track'
  | 'source'
  | 'document'
  | 'webpage'
  | 'motion_source';

export interface ReferenceAssetPayload {
  /** Omitted during assembly only; the submit guard binds the catalog role. */
  role?: MediaInputRole;
  type: 'image' | 'video' | 'audio' | 'document';
  pathOrUrl: string;
  targetSlot?: string;
  sourceNodeId?: string;
  edgeId?: string;
  mimeType?: string;
  sizeBytes?: number;
  originalName?: string;
  durationSec?: number;
  /** Legacy alias; new callers should use durationSec. */
  duration?: number;
  dimensions?: { width: number; height: number };
}

export interface SubmitRequest {
  capability: GenerationCapability;
  /** Prompt text (or upstream text content). */
  prompt?: string;
  /** Resolved text origins for the workflow guard; never forwarded as provider fields. */
  localText?: string;
  textInputs?: Array<{ sourceNodeId: string; edgeId: string; outputId?: string; role?: string; targetSlot: string; textContent: string }>;
  /** Interleaved multimodal message parts (Issue #714 / T05). */
  interleavedParts?: Array<{
    type: 'text' | 'image_url' | 'video_url' | 'audio_url' | string;
    text?: string;
    url?: string;
    mediaUrl?: string;
    image_url?: { url: string };
    video_url?: { url: string };
    audio_url?: { url: string };
    mimeType?: string;
    slotIndex?: number;
    sourceNodeId?: string;
    label?: string;
    materialType?: string;
    [key: string]: unknown;
  }>;
  /** Reference image (absolute local path / http(s) / data URI). */
  image?: string;
  /** Legacy single video; prefer ordered references for new callers. */
  video?: string;
  /** Multi-modal reference asset payloads (images, video references, controlnet, etc.). */
  references?: ReferenceAssetPayload[];
  /** Audio track payload for video audio-driven or lip-sync/background audio. */
  audioTrack?: ReferenceAssetPayload;
  /** Video duration hint in seconds. */
  duration?: number;
  /** Required for new submissions: explicit canonical catalog operation, never a legacy alias.
   * Executors resolve omitted saved-node choices before calling submit; polling uses taskId only.
   */
  operation?: string;
  /** Media resolution hint (e.g. '720P' | '1080P' | '4K'). */
  resolution?: string;
  /** Short-edge resolution cap for video_upscale (mutually exclusive with resolution). */
  resolutionLimit?: number;
  /** Output frame rate for video_upscale. */
  fps?: number;
  /** Output bitrate level for video_upscale. */
  bitrateLevel?: string;
  /** Target output bitrate in kbps for video_upscale. */
  bitrate?: number;
  /** Scene preset for video_upscale. */
  scene?: string;
  /** Enhancement style for video_upscale. */
  enhanceStyle?: string;
  /** Explicit image quality when the selected line exposes it. */
  quality?: string;
  /** Image background mode when declared (e.g. 'opaque' | 'transparent'). */
  background?: string;
  /** Image count when declared by the selected line. */
  n?: number;
  /** Aspect ratio hint (e.g. '16:9' | '9:16' | '1:1'). */
  aspectRatio?: string;
  /** Speech audio for talking-head, or background audio. */
  speech?: string;
  audio?: string;
  /** Audio voice selection (alloy, echo, fable, onyx, nova, shimmer). */
  voice?: string;
  /** Audio/music style. */
  style?: string;
  /** Instrumental only flag for music. */
  instrumental?: boolean;
  /** Speed multiplier for speech. */
  speed?: number;
  /** Audio output format (mp3 / wav / pcm). */
  format?: string;
  /** Emotion control method for voice_clone. */
  emo_control_method?: string;
  /** Emotion intensity [0, 1] for voice_clone. */
  emo_happy?: number;
  emo_sad?: number;
  emo_angry?: number;
  sound?: boolean;
  seed?: number;
  watermark?: boolean;
  outputFormat?: string;
  referenceTaskType?: string;
  generationType?: string;
  returnLastFrame?: boolean;
  webSearch?: boolean;
  nsfwCheck?: boolean;
  fileUrl?: string;
  linkUrl?: string;
  /** Model id from the capability catalog; omit for hub default. */
  model?: string;
  /**
   * Channel routing policy for a model served by several groups. `strategy`
   * orders the group pool ('auto' | 'stability_first' | 'cost_first') and
   * `allowedGroups` restricts which groups may be tried; the hub fails closed
   * when the pool cannot be honoured.
   */
  strategy?: 'auto' | 'stability_first' | 'cost_first';
  allowedGroups?: string[];
  /** Reviewed managed-video catalog version; checked again by the hub before submit. */
  effectiveVideoVersion?: string;
  /** Absolute download destination (plugin-owned media dir). */
  dest: string;
  /** Cooperative cancel. */
  signal?: AbortSignal;
  /**
   * Mock-gateway control (M3): force the simulated task to fail so failure
   * paths (node error / fail strategy / SSE node_error) are testable.
   * Real seam clients ignore this field.
   */
  mockFail?: boolean;
}

/**
 * #1386: which backend owns a task.
 *
 * The owner decides who must be asked to reconcile the task after a restart.
 * `'auto'` is a gateway *mode*, never an owner: it is resolved at submit time
 * and the backend that actually took the task is what gets recorded.
 */
export type UpstreamTaskOwner = 'mock' | 'omnimux';

export interface SubmitResult {
  taskId: string;
  /** Hub-issued opaque task reference for safe resumption. */
  taskRef?: string;
  /** Submitted-only (no immediate local file yet). */
  mode: 'live' | 'submitted';
  url?: string;
  /**
   * #1386: the backend that actually took this task.
   *
   * The auto-switch wrapper reads the owner off the *result* rather than its own
   * submit-time bookkeeping, so provenance rides on the same value that carries
   * the `taskId` — and therefore survives being persisted and reloaded by a
   * later process. Optional: a backend that does not set it keeps the pre-#1386
   * default (`omnimux`, see `UpstreamTaskRef.owner`).
   */
  owner?: UpstreamTaskOwner;
}

export interface AwaitTaskResult {
  /** Actual output metadata when supplied by the seam (never request hints). */
  type?: GenerationCapability;
  mimeType?: string;
  sizeBytes?: number;
  durationSec?: number;
  relativePath?: string;
  assetId?: string;
  /** Absolute path (or URL) of the settled artifact. */
  url: string;
  /** Text capability output (mock gateway / future text seam). */
  text?: string;
  /** True only for artifacts produced by the offline mock gateway. */
  simulated?: boolean;
}

/**
 * #1382: the upstream (hub) task a node is currently waiting on.
 *
 * Persisted with the node state so a host restart can ask the hub about a task
 * the *previous* process submitted, instead of blindly resubmitting it — which
 * would discard an artifact the hub may already hold and can bill twice.
 *
 * The hub never sees this type: it only recognizes `{ taskId, dest }`.
 */
export interface UpstreamTaskRef {
  /** The accepted H3 lip-sync request excluded the node's editable prompt. */
  omittedNodePrompt?: true;
  /** Task id returned by the hub on submit. */
  taskId: string;
  /** Hub-issued opaque task reference (persisted across restarts). */
  taskRef?: string;
  /** Capability domain; selects which seam a reconcile goes through. */
  capability: GenerationCapability;
  /**
   * First submit time (epoch ms) — the deadline anchor. A restart must not
   * reset it, otherwise every restart would hand the task a fresh window and
   * the whole-run timeout would become a meaningless ceiling.
   */
  submittedAt: number;
  /**
   * #1386: the backend that submitted the task, carried across the restart
   * together with the id.
   *
   * Reconciliation runs in a process that never called `submit`, so the
   * gateway's in-memory task table is empty by construction and cannot say which
   * backend to ask. Without this field the only defensible default is the hub —
   * which is wrong for a mock-owned task: the hub's error (`needs-provider`) is
   * neither a task failure nor the mock's honest "cannot reconcile" answer, so
   * the node was reported as failed instead of falling back to resubmitting.
   *
   * Optional, and absent means `omnimux`: every reference persisted before
   * #1386 was written by a real hub submit, and a record written by an older
   * build must keep loading unchanged.
   */
  owner?: UpstreamTaskOwner;
}

/** Per-dispatch catalog and validated submission for one canvas node. */
export interface WorkflowSubmission {
  catalog: import('../../shared/api.ts').CapabilityCatalog;
  submit(req: SubmitRequest): Promise<{ task: SubmitResult; model?: string; omittedNodePrompt?: true }>;
}

export interface GenerationGateway {
  /** Submit a generation task (wait:false semantics). */
  submit: {
    (req: SubmitRequest): Promise<SubmitResult>;
    /** Optional on the submit function so wrappers that replace it keep their own dispatch path. */
    openWorkflowSubmission?(): Promise<WorkflowSubmission>;
  };
  /** Poll a task and download the artifact to its dest. */
  awaitTask(taskId: string, dest: string, signal?: AbortSignal): Promise<AwaitTaskResult>;
  /**
   * #1382: finish (or fail) a task from a *persisted* reference, without
   * requiring in-process bookkeeping.
   *
   * `awaitTask` cannot carry this: it is defined over the client's own task
   * table, so an unknown id is its contractual error ("resubmit") — the exact
   * opposite of what a reconcile needs. Reconciling also needs `capability`
   * (which seam) and `submittedAt` (the deadline anchor), neither of which has a
   * place in the `awaitTask` signature.
   *
   * An implementation that cannot reconcile across processes (the mock gateway:
   * its tasks live in memory only) throws instead of pretending, so the caller
   * falls back to resubmitting — today's behavior, never worse.
   */
  reconcileTask(ref: UpstreamTaskRef, dest: string, signal?: AbortSignal): Promise<AwaitTaskResult>;
  /** Capability catalog for the config panel (model lists). */
  capabilities(): Promise<import('../../shared/api.ts').CapabilityCatalog>;
}
