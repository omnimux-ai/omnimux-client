/**
 * 媒体生成提交/续传纯函数（Issue #3011）
 * 被 MediaViewerTab 的首次提交、失败重试、刷新续传共用。
 * 后端契约（/omnimux/api/media/generate）：
 *   - 提交：wait:false + requestKey（不得带 taskId/taskRef）→ { ok, mode:'submitted'|'live', taskRef, url|null, dest }
 *   - 取回：{ kind, model, channel, requestKey, taskRef, wait:true } → { ok, mode:'live', url, dest, taskRef }
 */

import { describeGenerationFailure, INTERRUPTED_REASON } from './generation-failure.js';
import { stripLegacyManagedOrigin } from './media-slot.js';
import { resolveCatalogReference } from './picker-asset-mime.js';

const RETRIEVE_MAX_ATTEMPTS = 200;
// 服务端取回本身会阻塞轮询直至终态；仍回 submitted 时退避，避免紧循环打满路由。
const RETRIEVE_BACKOFF_MS = 2000;
const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// 本页内正在执行的任务：挂载续传据此跳过，避免同一任务重复取回或被误标中断。
const inFlight = new Set();

export function isGenerationInFlight(mediaId) {
  return inFlight.has(mediaId);
}

/**
 * 挂载时续传生成中任务：有 taskRef 走取回；无 taskRef 且不在途则标「任务已中断」。
 * @param {{ store: object, fetchImpl?: Function, sleep?: Function }} deps
 */
export function resumePendingGenerations(deps) {
  const { store } = deps;
  for (const item of store.getSnapshot().mediaList || []) {
    if (item?.status === 'completed' && item.url) {
      const url = resultUrl(item);
      if (url && url !== item.url) store.updateMedia(item.id, { url });
    }
    const pendingCollection = item?.status === 'generating'
      || (item?.status === 'failed' && item.taskRef && item.recoverable === true);
    if (!pendingCollection || inFlight.has(item.id)) continue;
    if (item.taskRef) {
      store.updateMedia(item.id, { resuming: true });
      runGenerationTask(item.id, deps);
    } else {
      store.updateMedia(item.id, {
        status: 'failed',
        resuming: false,
        failure: { reason: INTERRUPTED_REASON, retryable: false },
      });
    }
  }
}

async function postGenerate(body, fetchImpl) {
  const references = body.references;
  if (references?.some((reference) => reference.catalogRef)) {
    try {
      body = {
        ...body,
        references: await Promise.all(references.map(async (reference) => {
          if (!reference.catalogRef) return reference;
          const { catalogRef, ...item } = reference;
          const url = await resolveCatalogReference(catalogRef, fetchImpl);
          return { ...item, url, pathOrUrl: url };
        })),
      };
    } catch {
      throw new Error('公共素材不可用，请重新选择');
    }
  }
  if (Array.isArray(body.references) && body.references.length > 0) {
    let changed = false;
    const normalizedRefs = body.references.map((ref) => {
      if (!ref || typeof ref !== 'object') return ref;
      const nextUrl = typeof ref.url === 'string' ? stripLegacyManagedOrigin(ref.url) : ref.url;
      const nextPathOrUrl = typeof ref.pathOrUrl === 'string' ? stripLegacyManagedOrigin(ref.pathOrUrl) : ref.pathOrUrl;
      if (nextUrl === ref.url && nextPathOrUrl === ref.pathOrUrl) return ref;
      changed = true;
      return {
        ...ref,
        ...(typeof ref.url === 'string' ? { url: nextUrl } : {}),
        ...(typeof ref.pathOrUrl === 'string' ? { pathOrUrl: nextPathOrUrl } : {}),
      };
    });
    if (changed) body = { ...body, references: normalizedRefs };
  }
  // fetch 连接层 reject 直接上抛，由调用方统一映射为网关类失败文案
  const resp = await fetchImpl('/omnimux/api/media/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  let json = null;
  try {
    json = await resp.json();
  } catch (parseErr) {
    // 响应非 JSON（典型为网关 HTML 错误页）：记日志后按网关失败文案处理
    console.warn('[generation-runner] 响应非 JSON（网关/HTML 类失败）:', parseErr?.message || parseErr);
  }
  return { ok: resp.ok, status: resp.status, json };
}

export function resultUrl(data) {
  const toPlayable = (raw) => {
    if (!raw || typeof raw !== 'string') return '';
    const value = raw.trim();
    if (!value) return '';
    if (/^file:\/\//i.test(value)) {
      try {
        const path = decodeURIComponent(new URL(value).pathname).replace(/^\/(?=[a-z]:\/)/i, '');
        return `/omnimux-workflow/api/local-file?path=${encodeURIComponent(path)}`;
      } catch {
        return '';
      }
    }
    // 已有公共 HTTP 引用保持原样；缓存绝对路径统一经过现有文件流。
    if (value.startsWith('/omnimux') || /^(?:https?:|blob:|data:)/i.test(value)) return value;
    if (value.startsWith('/') || /^[a-z]:[\\/]/i.test(value)) {
      return `/omnimux-workflow/api/local-file?path=${encodeURIComponent(value)}`;
    }
    return '';
  };
  // Prefer durable local stream URLs (`localUrl`, then `dest`) over remote CDN `url`
  // so completed history stays readable after upstream signed links expire.
  return toPlayable(data?.localUrl) || toPlayable(data?.dest) || toPlayable(data?.url) || '';
}

function completionMetaPatch(data, resolvedUrl) {
  const remoteUrl = typeof data?.url === 'string' && /^https?:\/\//i.test(data.url) && data.url !== resolvedUrl
    ? data.url
    : undefined;
  const localPath = typeof data?.dest === 'string' && data.dest.trim() ? data.dest.trim() : undefined;
  return {
    ...(remoteUrl ? { remoteUrl } : {}),
    ...(localPath ? { localPath } : {}),
  };
}

/** 上游终态只消费中枢明确声明，不从网络/HTTP 状态推断。 */
function isUpstreamTerminal(item) {
  return item?.recoverable === false && item?.failure?.code === 'omnimux-failed';
}

export function canRetryGeneration(item) {
  if (item?.taskRef && !isUpstreamTerminal(item)) return true;
  return Boolean(item?.request && item.requestReplayable !== false && item.failure?.retryable !== false);
}

/**
 * 对单个 media 项执行生成：无 taskRef 走提交（wait:false），有 taskRef 直接取回。
 * 全程通过 store.updateMedia 原位更新；失败不写 toast、不改 activeId。
 * @param {string} mediaId
 * @param {{ store: object, fetchImpl?: Function }} deps
 */
export async function runGenerationTask(mediaId, deps = {}) {
  if (inFlight.has(mediaId)) return;
  inFlight.add(mediaId);
  try {
    await runGenerationTaskOnce(mediaId, deps);
  } finally {
    inFlight.delete(mediaId);
  }
}

async function runGenerationTaskOnce(mediaId, { store, fetchImpl = fetch, sleep = defaultSleep } = {}) {
  const lookup = () => (store.getSnapshot().mediaList || []).find((m) => m.id === mediaId);
  let item = lookup();
  if (!item) return;

  const markFailed = (patch, failure) => {
    store.updateMedia(mediaId, {
      ...patch,
      status: 'failed',
      resuming: false,
      failure: failure || { reason: '任务已中断，请重新提交', retryable: false },
    });
  };

  const failResponse = (res) => {
    const current = lookup();
    const taskRef = res?.json?.taskRef || current?.taskRef || null;
    const recoverable = res?.json?.recoverable;
    const code = res?.json?.code;
    const terminal = recoverable === false && code === 'omnimux-failed';
    const failure = describeGenerationFailure({ status: res?.status, code, error: res?.json?.error });
    markFailed({ taskRef, recoverable }, {
      ...failure,
      code,
      retryable: taskRef && !terminal ? true : failure.retryable && current?.requestReplayable !== false,
    });
  };

  try {
    if (item.status === 'failed' && item.taskRef && !isUpstreamTerminal(item)) {
      // 暂时失败或结果未知：只收取原任务，即使原输入已无法重放。
      store.updateMedia(mediaId, { status: 'generating', resuming: true, failure: null });
      store.setGenerating(true);
      item = lookup();
    }
    if (item.status === 'failed') {
      const req = item.request;
      if (!canRetryGeneration(item)) {
        markFailed({}, { reason: INTERRUPTED_REASON, retryable: false });
        return;
      }
      const retryKey = isUpstreamTerminal(item)
        ? `${mediaId}:retry-${Date.now()}`
        : item.requestKey || mediaId;
      // 在提交前切换意图身份，响应丢失也只能按本次 key 核对，不沿用旧终态再改号。
      store.updateMedia(mediaId, { requestKey: retryKey, taskRef: null, recoverable: undefined, failure: null });
      const res = await postGenerate({
        ...req,
        requestKey: retryKey,
        wait: false,
      }, fetchImpl);
      if (!res.ok) {
        failResponse(res);
        return;
      }
      // 提交被接受：回到生成中并写回 taskRef 与本次 requestKey，取回与刷新续传都按新任务走
      store.updateMedia(mediaId, { status: 'generating', resuming: false, failure: null, recoverable: undefined, requestKey: retryKey, taskRef: res.json?.taskRef || null });
      if (res.json?.mode !== 'submitted' && resultUrl(res.json)) {
        const finalUrl = resultUrl(res.json);
        store.updateMedia(mediaId, {
          status: 'completed',
          url: finalUrl,
          ...completionMetaPatch(res.json, finalUrl),
          timestamp: Date.now(),
          resuming: false,
          failure: null,
          taskRef: res.json?.taskRef || null,
        });
        return;
      }
      item = lookup();
    }

    if (!item.taskRef) {
      // 提交路径：requestKey = 本地任务 id；不得携带 taskId/taskRef
      const taskId = item.requestKey || item.id;
      const res = await postGenerate({ ...item.request, requestKey: taskId, wait: false }, fetchImpl);
      if (!res.ok) {
        failResponse(res);
        return;
      }
      const data = res.json;
      store.updateMedia(mediaId, { taskRef: data?.taskRef || null });
      if (data?.mode !== 'submitted' && resultUrl(data)) {
        const finalUrl = resultUrl(data);
        store.updateMedia(mediaId, {
          status: 'completed',
          url: finalUrl,
          ...completionMetaPatch(data, finalUrl),
          timestamp: Date.now(),
          resuming: false,
          failure: null,
        });
        return;
      }
      if (!data?.taskRef) {
        // submitted 模式却无 taskRef：无法续传，按任务中断处理
        markFailed({}, { reason: INTERRUPTED_REASON, retryable: false });
        return;
      }
    }

    // 取回循环：wait:true + taskRef，直至 live 完成或失败
    for (let attempt = 0; attempt < RETRIEVE_MAX_ATTEMPTS; attempt += 1) {
      item = lookup();
      if (!item?.taskRef) return;
      const res = await postGenerate({
        kind: item.request?.kind ?? item.type,
        model: item.request?.model,
        channel: item.request?.channel,
        requestKey: item.requestKey || item.id,
        taskRef: item.taskRef,
        wait: true,
      }, fetchImpl);
      if (!res.ok) {
        failResponse(res);
        return;
      }
      const data = res.json;
      if (data?.mode === 'live' && resultUrl(data)) {
        const finalUrl = resultUrl(data);
        store.updateMedia(mediaId, {
          status: 'completed',
          url: finalUrl,
          ...completionMetaPatch(data, finalUrl),
          timestamp: Date.now(),
          resuming: false,
          failure: null,
          taskRef: data?.taskRef || item.taskRef,
        });
        return;
      }
      if (data?.mode === 'submitted') {
        await sleep(RETRIEVE_BACKOFF_MS);
        continue;
      }
      markFailed({}, describeGenerationFailure({ error: data?.error }));
      return;
    }
    // 取回次数穷尽仍未终态：标失败（可重试），不得永久停在 generating
    markFailed({}, describeGenerationFailure({ status: 504 }));
  } catch (err) {
    // fetch 连接层 reject 或其它异常：映射为失败卡文案（连接失败 → 网关/网络类）
    console.warn('[generation-runner] 生成请求异常:', err?.message || err);
    const current = lookup();
    if (current && current.status !== 'completed') {
      const failure = describeGenerationFailure({ error: err?.message || String(err) });
      markFailed({ recoverable: current.taskRef ? true : current.recoverable }, { ...failure, code: current.failure?.code, retryable: canRetryGeneration(current) });
    }
  } finally {
    const list = store.getSnapshot().mediaList || [];
    if (!list.some((m) => m.status === 'generating')) {
      store.setGenerating(false);
    }
  }
}
