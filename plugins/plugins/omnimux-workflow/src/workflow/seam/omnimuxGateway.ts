/** Canvas execution adapter. The hub owns provider I/O, polling and downloads. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AwaitTaskResult, GenerationCapability, GenerationGateway, SubmitRequest, SubmitResult, UpstreamTaskRef } from './gateway';
import { createWorkflowLogger } from '../execution/logger.ts';
import { readCanvasCatalog } from './canvasCatalog.ts';
import { createWorkflowSubmission, resolveCanvasSubmission } from './submitGuard.ts';
import { isVisualGeneration } from '../../shared/validation/compatKernel.ts';
import { SeamGatewayError } from './SeamGatewayError.ts';
import { extractGenerationErrorDetail } from '../../shared/validation/generationErrorDetail.ts';
import { validateGeneratedResult } from './generatedResult.ts';
export { SeamGatewayError } from './SeamGatewayError.ts';
export { resolveCanvasSubmission } from './submitGuard.ts';

const logger = createWorkflowLogger('OmniMuxSeamClient');
export type SeamName = 'videoGenerate' | 'imageGenerate' | 'audioGenerate' | 'textComplete';
/** Lazy lookup: the hub may mount after the domain plugin. */
export type SeamGetter = (name: string) => unknown;
interface SeamApi { execute(req: Record<string, unknown>): Promise<SeamExecuteResult> }
interface SeamExecuteResult extends Partial<Omit<AwaitTaskResult, 'url'>> {
  mode?: string;
  taskId?: string | null;
  taskRef?: string | null;
  url?: string | null;
  model?: string;
}
export interface OmniumuxSeamClientOptions {
  getSeam: SeamGetter;
  env?: NodeJS.ProcessEnv;
  /** Explicit global concurrency cap across all seam calls (overrides per-modality defaults). */
  maxConcurrency?: number;
  /** Short-lived HTTP submission concurrency limit when per-modality pools are active. */
  submitConcurrency?: number;
  /** Per-modality overrides for long-running wait/poll/reconcile operations. */
  modalityConcurrency?: Partial<Record<GenerationCapability, number>>;
  /** Max bounded retries on HTTP 429 rate-limit responses (default 3). */
  maxRateLimitRetries?: number;
  /** Base delay in ms for fallback 429 exponential backoff when Retry-After is absent (default 1000). */
  baseRetryDelayMs?: number;
  /** Maximum backoff delay in ms for HTTP 429 retries (default 30000). */
  maxRetryDelayMs?: number;
  /** Optional delay hook (for deterministic testing). */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}
export const SEAM_CONCURRENCY_ENV = 'OMNIMUX_WORKFLOW_MAX_SEAM_CONCURRENCY';
export const SEAM_SUBMIT_CONCURRENCY_ENV = 'OMNIMUX_WORKFLOW_MAX_SEAM_SUBMIT_CONCURRENCY';
export const SEAM_MODALITY_CONCURRENCY_ENV: Readonly<Record<GenerationCapability, string>> = {
  image: 'OMNIMUX_WORKFLOW_MAX_SEAM_CONCURRENCY_IMAGE',
  video: 'OMNIMUX_WORKFLOW_MAX_SEAM_CONCURRENCY_VIDEO',
  audio: 'OMNIMUX_WORKFLOW_MAX_SEAM_CONCURRENCY_AUDIO',
  text: 'OMNIMUX_WORKFLOW_MAX_SEAM_CONCURRENCY_TEXT',
};
export const DEFAULT_SEAM_CONCURRENCY = 6;
export const DEFAULT_SUBMIT_CONCURRENCY = 6;
export const DEFAULT_MODALITY_CONCURRENCY: Readonly<Record<GenerationCapability, number>> = {
  image: 6,
  video: 4,
  audio: 4,
  text: 6,
};
export const DEFAULT_RATE_LIMIT_MAX_RETRIES = 3;
const DEFAULT_BASE_RETRY_DELAY_MS = 1000;
const DEFAULT_MAX_RETRY_DELAY_MS = 30_000;

function abortError(reason?: unknown): SeamGatewayError {
  if (reason instanceof SeamGatewayError) return reason;
  const message = reason instanceof Error ? reason.message : typeof reason === 'string' && reason.trim() ? reason : '请求已取消';
  return new SeamGatewayError('omnimux-request-failed', message);
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(abortError(signal.reason));
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(abortError(signal?.reason));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function createSemaphore(limit: number) {
  let active = 0;
  const waiters: Array<() => void> = [];
  const release = (): void => {
    active -= 1;
    const next = waiters.shift();
    if (next) { active += 1; next(); }
  };
  return {
    acquire(signal?: AbortSignal): Promise<() => void> {
      if (signal?.aborted) return Promise.reject(abortError(signal.reason));
      if (active < limit) { active += 1; return Promise.resolve(release); }
      return new Promise((resolve, reject) => {
        let settled = false;
        const wake = (): void => {
          if (settled) return;
          settled = true;
          signal?.removeEventListener('abort', onAbort);
          resolve(release);
        };
        const onAbort = (): void => {
          if (settled) return;
          settled = true;
          const index = waiters.indexOf(wake);
          if (index !== -1) waiters.splice(index, 1);
          reject(abortError(signal?.reason));
        };
        waiters.push(wake);
        signal?.addEventListener('abort', onAbort, { once: true });
      });
    },
  };
}

function resolvePositiveInt(explicit: unknown, envRaw: string | undefined, fallback: number): number {
  if (typeof explicit === 'number' && Number.isFinite(explicit) && explicit > 0) {
    return Math.max(1, Math.floor(explicit));
  }
  const parsed = Number.parseInt(envRaw ?? '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function httpStatusOf(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const obj = error as Record<string, unknown>;
  for (const candidate of [obj.status, obj.statusCode, obj.httpStatus, (obj.response as Record<string, unknown> | undefined)?.status, (obj.cause as Record<string, unknown> | undefined)?.status]) {
    if (typeof candidate === 'number' && Number.isFinite(candidate)) return candidate;
  }
  return undefined;
}

function isRateLimitError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const obj = error as Record<string, unknown>;
  const cause = obj.cause && typeof obj.cause === 'object' ? obj.cause as Record<string, unknown> : undefined;
  for (const code of [obj.code, cause?.code]) {
    if (code === 'quota-exceeded') return false;
  }
  const status = httpStatusOf(error);
  if (status !== undefined) return status === 429;
  for (const code of [obj.code, cause?.code]) {
    if (typeof code === 'string' && /^(?:rate[_-]?limit(?:ed)?|too[_-]?many[_-]?requests|http[_-]?429|429)$/i.test(code.trim())) {
      return true;
    }
  }
  return false;
}

function readHeaderValue(headers: unknown, name: string): unknown {
  if (!headers || typeof headers !== 'object') return undefined;
  const maybeGet = (headers as { get?: unknown }).get;
  if (typeof maybeGet === 'function') {
    return (headers as { get: (k: string) => unknown }).get(name);
  }
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers as Record<string, unknown>)) {
    if (key.toLowerCase() === target) return value;
  }
  return undefined;
}

function parseRetryAfterMs(error: unknown, nowMs = Date.now()): number | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const obj = error as Record<string, unknown>;
  const cause = obj.cause && typeof obj.cause === 'object' ? obj.cause as Record<string, unknown> : undefined;
  const response = obj.response && typeof obj.response === 'object' ? obj.response as Record<string, unknown> : undefined;
  for (const msCandidate of [obj.retryAfterMs, cause?.retryAfterMs]) {
    if (typeof msCandidate === 'number' && Number.isFinite(msCandidate) && msCandidate >= 0) {
      return msCandidate;
    }
  }
  const raw = obj.retryAfter
    ?? cause?.retryAfter
    ?? readHeaderValue(obj.headers, 'retry-after')
    ?? readHeaderValue(response?.headers, 'retry-after')
    ?? readHeaderValue(cause?.headers, 'retry-after');
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
    return Math.ceil(raw * 1000);
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
      const secs = Number(trimmed);
      if (Number.isFinite(secs) && secs >= 0) return Math.ceil(secs * 1000);
    }
    const timestamp = Date.parse(trimmed);
    if (Number.isFinite(timestamp)) return Math.max(0, timestamp - nowMs);
  }
  return undefined;
}

type MediaCapability = 'image' | 'video' | 'audio';
type TaskRecord = {
  kind: 'media'; capability: MediaCapability; hubTaskId: string; hubTaskRef?: string; settled?: AwaitTaskResult;
} | { kind: 'text'; request: Record<string, unknown> };

function isSeamApi(value: unknown): value is SeamApi {
  return typeof value === 'object' && value !== null && typeof (value as SeamApi).execute === 'function';
}
function requireSeam(getSeam: SeamGetter, capability: GenerationCapability): SeamApi {
  const name = seamNameFor(capability);
  const seam = name ? getSeam(name) : undefined;
  if (!isSeamApi(seam)) throw new SeamGatewayError('needs-provider', `执行中枢 ${name} 接缝不可用（hub 未加载或未提供该能力）`);
  return seam;
}
function toSeamError(error: unknown): Error {
  if (error instanceof SeamGatewayError) return error;
  const details = extractGenerationErrorDetail(error);
  const coded = error as { code?: unknown; cause?: unknown } | null;
  const code = typeof coded?.code === 'string' ? coded.code : 'omnimux-request-failed';
  if (code === 'CHANNEL_UNAVAILABLE') {
    const message = error instanceof Error ? error.message : String(error);
    return new SeamGatewayError(code, message, details);
  }
  let message = error instanceof Error ? error.message : String(error);
  const detail = coded?.cause instanceof Error ? coded.cause.message : typeof coded?.cause === 'string' ? coded.cause : '';
  if (detail.trim() && !message.includes(detail.trim())) message += `: ${detail.trim()}`;
  return new SeamGatewayError(code, message, details);
}

export function createOmnimuxSeamClient(opts: OmniumuxSeamClientOptions): GenerationGateway & { currentMode(): 'omnimux' } {
  const env = opts.env ?? process.env;
  const rawGlobalLimit = Number.parseInt(env[SEAM_CONCURRENCY_ENV] ?? '', 10);
  const explicitGlobalLimit = typeof opts.maxConcurrency === 'number' && Number.isFinite(opts.maxConcurrency) && opts.maxConcurrency > 0
    ? Math.max(1, Math.floor(opts.maxConcurrency))
    : Number.isFinite(rawGlobalLimit) && rawGlobalLimit > 0
      ? rawGlobalLimit
      : null;
  const globalSemaphore = explicitGlobalLimit !== null ? createSemaphore(explicitGlobalLimit) : null;
  const submitSemaphore = globalSemaphore ?? createSemaphore(
    resolvePositiveInt(opts.submitConcurrency, env[SEAM_SUBMIT_CONCURRENCY_ENV], DEFAULT_SUBMIT_CONCURRENCY),
  );
  const modalitySemaphores: Record<GenerationCapability, ReturnType<typeof createSemaphore>> = {
    image: globalSemaphore ?? createSemaphore(
      resolvePositiveInt(opts.modalityConcurrency?.image, env[SEAM_MODALITY_CONCURRENCY_ENV.image], DEFAULT_MODALITY_CONCURRENCY.image),
    ),
    video: globalSemaphore ?? createSemaphore(
      resolvePositiveInt(opts.modalityConcurrency?.video, env[SEAM_MODALITY_CONCURRENCY_ENV.video], DEFAULT_MODALITY_CONCURRENCY.video),
    ),
    audio: globalSemaphore ?? createSemaphore(
      resolvePositiveInt(opts.modalityConcurrency?.audio, env[SEAM_MODALITY_CONCURRENCY_ENV.audio], DEFAULT_MODALITY_CONCURRENCY.audio),
    ),
    text: globalSemaphore ?? createSemaphore(
      resolvePositiveInt(opts.modalityConcurrency?.text, env[SEAM_MODALITY_CONCURRENCY_ENV.text], DEFAULT_MODALITY_CONCURRENCY.text),
    ),
  };
  const maxRateLimitRetries = typeof opts.maxRateLimitRetries === 'number' && Number.isFinite(opts.maxRateLimitRetries) && opts.maxRateLimitRetries >= 0
    ? Math.floor(opts.maxRateLimitRetries)
    : DEFAULT_RATE_LIMIT_MAX_RETRIES;
  const baseRetryDelayMs = typeof opts.baseRetryDelayMs === 'number' && Number.isFinite(opts.baseRetryDelayMs) && opts.baseRetryDelayMs >= 0
    ? opts.baseRetryDelayMs
    : DEFAULT_BASE_RETRY_DELAY_MS;
  const maxRetryDelayMs = typeof opts.maxRetryDelayMs === 'number' && Number.isFinite(opts.maxRetryDelayMs) && opts.maxRetryDelayMs >= 0
    ? opts.maxRetryDelayMs
    : DEFAULT_MAX_RETRY_DELAY_MS;
  const sleepFn = opts.sleep ?? defaultSleep;
  const tasks = new Map<string, TaskRecord>();

  function computeRetryDelayMs(error: unknown, attempt: number): number {
    const parsed = parseRetryAfterMs(error);
    if (parsed !== undefined) return Math.max(0, Math.min(maxRetryDelayMs, parsed));
    const jitter = baseRetryDelayMs > 0 ? Math.floor(Math.random() * Math.min(250, Math.max(1, baseRetryDelayMs))) : 0;
    return Math.max(0, Math.min(maxRetryDelayMs, baseRetryDelayMs * (2 ** attempt) + jitter));
  }

  async function guarded<T>(
    semaphore: ReturnType<typeof createSemaphore>,
    fn: () => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    let attempt = 0;
    for (;;) {
      if (signal?.aborted) throw toSeamError(abortError(signal.reason));
      const release = await semaphore.acquire(signal);
      let caught: unknown;
      let failed = false;
      try {
        if (signal?.aborted) throw abortError(signal.reason);
        return await fn();
      } catch (error) {
        failed = true;
        caught = error;
      } finally {
        release();
      }
      if (failed) {
        if (signal?.aborted) throw toSeamError(abortError(signal.reason));
        if (attempt < maxRateLimitRetries && isRateLimitError(caught)) {
          const delayMs = computeRetryDelayMs(caught, attempt);
          attempt += 1;
          try {
            await sleepFn(delayMs, signal);
          } catch (sleepErr) {
            throw toSeamError(sleepErr);
          }
          continue;
        }
        throw toSeamError(caught);
      }
    }
  }
  const readCatalog = () => readCanvasCatalog(opts.getSeam);
  async function submitResolved(req: SubmitRequest, seam = requireSeam(opts.getSeam, req.capability), deferVisualPrompt = false): Promise<SubmitResult> {
    const structured = [...(req.references ?? []), ...(req.audioTrack ? [req.audioTrack] : [])];
    const isMirror = (key: string, value: unknown) => ['image', 'video', 'audio', 'speech'].includes(key)
      && structured.some((ref) => ref.type === (key === 'speech' ? 'audio' : key) && ref.pathOrUrl === value);
    if (req.capability === 'text') {
      const request: Record<string, unknown> = { prompt: req.prompt ?? '', model: req.model, operation: req.operation };
      for (const key of ['video', 'image', 'references', 'audioTrack', 'fileUrl', 'linkUrl', 'strategy', 'allowedGroups'] as const) {
        if (req[key] !== undefined && !isMirror(key, req[key])) request[key] = req[key];
      }
      // The text seam is one-shot; defer execution until awaitTask, but guard now.
      const taskId = `text_${randomUUID().slice(0, 12)}`;
      tasks.set(taskId, { kind: 'text', request });
      return { taskId, mode: 'submitted' };
    }
    const request: Record<string, unknown> = { dest: req.dest, wait: false,
      ...(deferVisualPrompt && isVisualGeneration(req.capability) ? { deferVisualPrompt: true } : {}) };
    for (const key of [
      'prompt', 'image', 'video', 'references', 'audioTrack', 'duration', 'operation', 'resolution', 'resolutionLimit',
      'fps', 'bitrateLevel', 'bitrate', 'scene', 'enhanceStyle', 'quality', 'background', 'n', 'aspectRatio',
      'speech', 'audio', 'voice', 'style', 'instrumental', 'speed', 'format',
      'emo_control_method', 'emo_happy', 'emo_sad', 'emo_angry', 'sound', 'seed', 'watermark',
      'outputFormat', 'referenceTaskType', 'generationType', 'returnLastFrame', 'webSearch',
      'nsfwCheck', 'fileUrl', 'linkUrl', 'model', 'strategy', 'allowedGroups', 'effectiveVideoVersion', 'signal',
    ] as const) {
      if (req[key] !== undefined && !isMirror(key, req[key])) request[key] = req[key];
    }
    const result = await guarded(submitSemaphore, () => seam.execute(request), req.signal);
    if (!result || (result.type !== undefined && result.type !== req.capability)) {
      throw new SeamGatewayError('omnimux-invalid-response', '生成服务返回了不匹配的产物类型');
    }
    const hubTaskId = typeof result.taskId === 'string' ? result.taskId.trim() : '';
    const hubTaskRef = typeof result.taskRef === 'string' ? result.taskRef.trim() : undefined;
    if (result.mode === 'live') {
      const metadata = validateGeneratedResult({ ...result, url: result.url ?? req.dest }, req.capability, req.dest);
      const localId = hubTaskId || `live_${randomUUID().slice(0, 12)}`;
      tasks.set(localId, { kind: 'media', capability: req.capability, hubTaskId: localId, hubTaskRef,
        settled: { url: req.dest, type: req.capability, ...metadata } });
      return { taskId: localId, taskRef: hubTaskRef, mode: 'live', url: result.url ?? undefined, owner: 'omnimux' };
    }
    if (result.mode !== 'submitted' || !hubTaskId) {
      throw new SeamGatewayError('omnimux-invalid-response', '提交结果无效或缺少 taskId（无法轮询）');
    }
    tasks.set(hubTaskId, { kind: 'media', capability: req.capability, hubTaskId, hubTaskRef });
    // #1386: name the owner explicitly so the persisted reference says "the
    // hub" rather than relying on the absent-field default.
    return { taskId: hubTaskId, taskRef: hubTaskRef, mode: 'submitted', owner: 'omnimux' };
  }
  async function submit(req: SubmitRequest): Promise<SubmitResult> {
    const seam = requireSeam(opts.getSeam, req.capability);
    return submitResolved(resolveCanvasSubmission(req, readCatalog()), seam);
  }
  return {
    submit: Object.assign(submit, {
      openWorkflowSubmission: async () => createWorkflowSubmission(readCatalog(),
        req => submitResolved(req, undefined, true), { deferVisualPrompt: true }),
    }),
    async awaitTask(taskId: string, dest: string, signal?: AbortSignal): Promise<AwaitTaskResult> {
      const record = tasks.get(taskId);
      if (!record) throw new SeamGatewayError('omnimux-invalid-request', `未知任务 ${taskId}（进程重启后节点需重新提交）`);
      if (record.kind === 'text') {
        const seam = requireSeam(opts.getSeam, 'text');
        const request = { ...record.request, ...(signal ? { signal } : {}) };
        const result = await guarded(modalitySemaphores.text, () => seam.execute(request), signal);
        const metadata = validateGeneratedResult(result, 'text');
        tasks.delete(taskId);
        try {
          mkdirSync(dirname(dest), { recursive: true });
          writeFileSync(dest, result.text!, 'utf8');
        } catch (error) {
          logger.warn('failed to persist text artifact', { dest, error: error instanceof Error ? error.message : String(error) });
        }
        return { url: dest, text: result.text!, type: 'text', ...metadata };
      }
      if (record.settled) { tasks.delete(taskId); return record.settled; }
      // Resume never revalidates sources or catalog: the hub already owns this task.
      const seam = requireSeam(opts.getSeam, record.capability);
      const request = {
        dest,
        taskId: record.hubTaskId,
        ...(record.hubTaskRef ? { taskRef: record.hubTaskRef } : {}),
        ...(signal ? { signal } : {}),
      };
      const result = await guarded(modalitySemaphores[record.capability], () => seam.execute(request), signal);
      if (result?.mode !== 'live') throw new SeamGatewayError('omnimux-invalid-response', '轮询未返回已完成的产物');
      const metadata = validateGeneratedResult({ ...result, url: result.url ?? dest }, record.capability, dest);
      tasks.delete(taskId);
      return { url: dest, type: record.capability, ...metadata };
    },
    async capabilities() { return readCatalog(); },
    /**
     * #1382: finish a task from a persisted reference.
     *
     * No catalog and no task-table lookup: the hub owns the task and is asked by
     * id through the pre-existing `{ taskId, dest }` form, which is why a task
     * submitted by a *previous* process can be reconciled at all. `submittedAt`
     * travels with the request so the hub anchors the poll deadline at the
     * original submit time instead of restarting the clock.
     */
    async reconcileTask(ref: UpstreamTaskRef, dest: string, signal?: AbortSignal): Promise<AwaitTaskResult> {
      const seam = requireSeam(opts.getSeam, ref.capability);
      const request = {
        dest,
        taskId: ref.taskId,
        ...(ref.taskRef ? { taskRef: ref.taskRef } : {}),
        submittedAt: ref.submittedAt,
        ...(signal ? { signal } : {}),
      };
      const result = await guarded(modalitySemaphores[ref.capability], () => seam.execute(request), signal);
      if (result?.mode !== 'live') throw new SeamGatewayError('omnimux-invalid-response', '轮询未返回已完成的产物');
      const metadata = validateGeneratedResult({ ...result, url: result.url ?? dest }, ref.capability, dest);
      tasks.delete(ref.taskId);
      return { url: dest, type: ref.capability, ...metadata };
    },
    currentMode() { return 'omnimux' as const; },
  };
}

export function seamNameFor(capability: GenerationCapability): SeamName | null {
  if (capability === 'video') return 'videoGenerate';
  if (capability === 'image') return 'imageGenerate';
  if (capability === 'audio') return 'audioGenerate';
  if (capability === 'text') return 'textComplete';
  return null;
}
