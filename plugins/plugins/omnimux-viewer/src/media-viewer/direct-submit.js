/**
 * 图像/视频直连提交与参考素材物化模块。
 * 供 MediaViewerTab 与全屏预览编辑器 FullscreenImagePreview 共用同一提交管线。
 */

import { serializeReferenceAssets, isAllowedReferenceUrl, stripLegacyManagedOrigin } from './media-slot.js';
import { runGenerationTask } from './generation-runner.js';
import { describeGenerationFailure } from './generation-failure.js';

export const MAX_MATERIALIZE_FILE_SIZE = 5 * 1024 * 1024; // 5MB

const EXT_TO_IMAGE_MIME = Object.freeze({
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
  '.avif': 'image/avif',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
});

function normalizeImageDataUrl(rawUrl, fallbackMime, fallbackName) {
  if (typeof rawUrl !== 'string') return rawUrl;
  if (!/^data:(?:application\/octet-stream)?;base64,/i.test(rawUrl)) return rawUrl;
  let mime = typeof fallbackMime === 'string' ? fallbackMime.trim().toLowerCase() : '';
  if (!mime && typeof fallbackName === 'string') {
    const match = /\.([a-z0-9]+)(?:$|\?|#)/i.exec(fallbackName);
    const ext = match ? `.${match[1].toLowerCase()}` : '';
    mime = EXT_TO_IMAGE_MIME[ext] || '';
  }
  if (!/^image\/(?:png|jpeg|webp|gif|bmp|heic|heif|avif|tiff)$/i.test(mime)) return rawUrl;
  return rawUrl.replace(/^data:(?:application\/octet-stream)?;base64,/i, `data:${mime};base64,`);
}

function isSafeLocalPath(filePath) {
  if (typeof filePath !== 'string') return false;
  const trimmed = filePath.trim();
  if (!trimmed || /\0/.test(trimmed) || /^(?:\/\/|\\\\)/.test(trimmed)) return false;
  return /^(?:\/(?!\/)|[A-Za-z]:[/\\])/.test(trimmed);
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = (err) => reject(err);
    reader.readAsDataURL(blob);
  });
}

async function persistReferenceDataUrl(dataUrl, asset, fetchImpl) {
  const activeFetch = typeof fetchImpl === 'function' ? fetchImpl : (typeof fetch === 'function' ? fetch : null);
  if (!activeFetch || typeof dataUrl !== 'string' || !dataUrl.startsWith('data:')) {
    return null;
  }
  try {
    const resp = await activeFetch('/omnimux/api/media/references', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        dataUrl,
        filename: asset?.filename || asset?.name || asset?.title || asset?.file?.name || undefined,
        mimeType: asset?.mime || asset?.file?.type || undefined,
      }),
    });
    if (!resp?.ok) {
      console.warn('[direct-submit] persist reference endpoint returned status:', resp?.status);
      return null;
    }
    const json = await resp.json();
    if (json?.ok && typeof json?.url === 'string' && json.url.startsWith('/omnimux/api/media/file?')) {
      return { url: json.url, localPath: typeof json.path === 'string' ? json.path : undefined };
    }
    return null;
  } catch (err) {
    console.warn('[direct-submit] persist reference unavailable, falling back to inline data URL:', err?.message || err);
    return null;
  }
}

/**
 * 本地 File、无 File 对象的预览 blob: URL 与站内同源相对地址统一物化为 Base64 Data URL（≤5MB），
 * 并在宿主参考图持久化路由可用时落盘换取轻量持久 URL，避免刷新后被剥离导致无法重试或丢缩略图。
 *
 * @param {object} asset
 * @param {{ fetchImpl?: Function }} [options]
 * @returns {Promise<object>}
 */
export async function materializeAssetFile(asset, options = {}) {
  if (!asset || typeof asset !== 'object') return asset;
  const fetchImpl = options?.fetchImpl;

  const isBlobOrEmpty = !asset.url
    || (typeof asset.url === 'string' && asset.url.startsWith('blob:'))
    || (typeof asset.path === 'string' && asset.path.startsWith('blob:'));
  const isImage = asset.type === 'image';
  const isEligible = asset.type === 'image' &&
    (!asset.file?.size || asset.file.size <= MAX_MATERIALIZE_FILE_SIZE);

  if (asset.file && isBlobOrEmpty && asset.type === 'image' && !isEligible) {
    throw new Error('本地图片超过 5MB，请压缩后重试或先上传到资产库');
  }

  if (asset.file && isBlobOrEmpty && isEligible) {
    try {
      if (typeof FileReader !== 'undefined') {
        const rawDataUrl = await blobToDataUrl(asset.file);
        const dataUrl = normalizeImageDataUrl(
          rawDataUrl,
          asset.mime || asset.file?.type,
          asset.filename || asset.name || asset.title || asset.file?.name,
        );
        if (typeof dataUrl === 'string' && isAllowedReferenceUrl(dataUrl)) {
          const persisted = await persistReferenceDataUrl(dataUrl, asset, fetchImpl);
          if (persisted?.url) {
            return {
              ...asset,
              url: persisted.url,
              path: persisted.url,
              ...(persisted.localPath ? { localPath: persisted.localPath } : {}),
            };
          }
          return {
            ...asset,
            url: dataUrl,
            path: dataUrl,
          };
        }
        throw new Error('本地图片格式暂不支持，请转换为 PNG/JPEG/WebP/GIF/BMP 后重试');
      } else {
        throw new Error('当前运行环境不支持本地图片解析，请先上传到资产库');
      }
    } catch (err) {
      console.warn('[MediaViewerTab] Failed to materialize local file to base64 Data URL:', err);
      if (
        err?.message === '本地图片格式暂不支持，请转换为 PNG/JPEG/WebP/GIF/BMP 后重试'
        || err?.message === '当前运行环境不支持本地图片解析，请先上传到资产库'
      ) {
        throw err;
      }
      throw new Error('本地图片读取失败，请重试或先上传到资产库');
    }
  }

  const rawUrlStr = String(asset.url || asset.path || '');
  const urlStr = stripLegacyManagedOrigin(rawUrlStr).trim();

  // ViewerCard 持久化附件与聊天原生图片附件常产生无 `.file` 的 blob: URL，提交前经 fetch → Data URL 物化
  if (isImage && urlStr.startsWith('blob:')) {
    try {
      if (typeof fetch !== 'function' || typeof FileReader === 'undefined') {
        throw new Error('当前运行环境不支持读取预览图片，请先保存到本地后上传');
      }
      const resp = await fetch(urlStr);
      if (!resp.ok) throw new Error('预览图片读取失败，请重新打开后再试');
      const blob = await resp.blob();
      if (blob.size > MAX_MATERIALIZE_FILE_SIZE) {
        if (isSafeLocalPath(asset.localPath)) {
          const streamUrl = `/omnimux-workflow/api/local-file?path=${encodeURIComponent(asset.localPath.trim())}`;
          return { ...asset, url: streamUrl, path: streamUrl };
        }
        throw new Error('预览图片超过 5MB，请压缩后重试或先上传到资产库');
      }
      const rawDataUrl = await blobToDataUrl(blob);
      const dataUrl = normalizeImageDataUrl(
        rawDataUrl,
        asset.mime || blob.type,
        asset.filename || asset.name || asset.title,
      );
      if (typeof dataUrl === 'string' && isAllowedReferenceUrl(dataUrl)) {
        const persisted = await persistReferenceDataUrl(dataUrl, asset, fetchImpl);
        if (persisted?.url) {
          return {
            ...asset,
            url: persisted.url,
            path: persisted.url,
            ...(persisted.localPath ? { localPath: persisted.localPath } : {}),
          };
        }
        return { ...asset, url: dataUrl, path: dataUrl };
      }
      throw new Error('预览图片格式暂不支持，请转换为 PNG/JPEG/WebP/GIF/BMP 后重试');
    } catch (err) {
      console.warn('[direct-submit] Failed to materialize blob preview URL to base64 Data URL:', err);
      throw err;
    }
  }

  const isBackendStreamUrl = urlStr.startsWith('/omnimux-workflow/api/local-file?')
    || urlStr.startsWith('/api/local-file?')
    || urlStr.startsWith('/omnimux-viewer/asset?')
    || urlStr.startsWith('/omnimux/api/media/file?');
  if (isBackendStreamUrl && urlStr !== rawUrlStr.trim()) {
    return { ...asset, url: urlStr, path: urlStr };
  }

  const isLocalOriginUrl = urlStr.startsWith('/')
    || (typeof window !== 'undefined' && urlStr.startsWith(window.location?.origin || 'http://127.0.0.1:45120'))
    || urlStr.includes('/omnimux/assets/library/preview');

  if (isImage && isLocalOriginUrl && !isBackendStreamUrl && !urlStr.startsWith('data:') && !urlStr.startsWith('blob:')) {
    try {
      if (typeof fetch === 'function' && typeof FileReader !== 'undefined') {
        const resp = await fetch(urlStr);
        if (!resp.ok) throw new Error('参考图片读取失败，请重新选择素材');
        const blob = await resp.blob();
        if (blob.size > MAX_MATERIALIZE_FILE_SIZE) {
          if (isSafeLocalPath(asset.localPath)) {
            const streamUrl = `/omnimux-workflow/api/local-file?path=${encodeURIComponent(asset.localPath.trim())}`;
            return { ...asset, url: streamUrl, path: streamUrl };
          }
          throw new Error('本地图片超过 5MB，请压缩后重试或先上传到资产库');
        }
        const rawDataUrl = await blobToDataUrl(blob);
        const dataUrl = normalizeImageDataUrl(
          rawDataUrl,
          asset.mime || blob.type,
          asset.filename || asset.name || asset.title,
        );
        if (typeof dataUrl === 'string' && isAllowedReferenceUrl(dataUrl)) {
          const persisted = await persistReferenceDataUrl(dataUrl, asset, fetchImpl);
          if (persisted?.url) {
            return {
              ...asset,
              url: persisted.url,
              path: persisted.url,
              ...(persisted.localPath ? { localPath: persisted.localPath } : {}),
            };
          }
          return { ...asset, url: dataUrl, path: dataUrl };
        }
      }
      throw new Error('参考图片读取失败，请重新选择素材');
    } catch (err) {
      console.warn('[direct-submit] Failed to materialize local asset URL to base64 Data URL:', err);
      throw err;
    }
  }

  return asset;
}

/**
 * 直连提交图像/视频生成任务，原位更新 MediaViewerStore 并可选镜像进全屏预览版本条。
 *
 * @param {{
 *   store: object,
 *   sessionId?: string | null,
 *   payload: object,
 *   appendToFullscreen?: boolean,
 *   fetchImpl?: Function,
 *   sleep?: Function,
 * }} options
 */
import { formatDisplayTitle } from './fullscreen-utils.js';

export async function submitDirectMediaGeneration({
  store,
  sessionId,
  payload,
  appendToFullscreen = false,
  materializeImpl = materializeAssetFile,
  fetchImpl,
  sleep,
}) {
  const {
    prompt,
    kind,
    operation,
    activeOperation,
    model,
    channel,
    params,
    assets,
    annotations,
    onAccepted,
    onRejected,
  } = payload || {};

  const batchCount = kind === 'image'
    ? Math.max(1, Math.min(4, Number.parseInt(params?.batch, 10) || 1))
    : 1;
  const groupId = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const taskIds = Array.from({ length: batchCount }, (_, i) => `${groupId}:${i}`);

  try {
    const materializedAssets = Array.isArray(assets)
      ? await Promise.all(assets.map((asset) => materializeImpl(asset, { fetchImpl })))
      : assets;
    const serializedReferences = serializeReferenceAssets(materializedAssets, activeOperation);

    const request = {
      prompt,
      kind,
      operation,
      model,
      channel,
      ...(params?.aspectRatio ? { aspectRatio: params.aspectRatio } : {}),
      ...(params?.resolution ? { resolution: params.resolution } : {}),
      ...(params?.quality ? { quality: params.quality } : {}),
      ...(params?.background ? { background: params.background } : {}),
      ...(params?.outputFormat ? { outputFormat: params.outputFormat } : {}),
      ...(params?.duration !== undefined && params?.duration !== null ? { duration: params.duration } : {}),
      ...(typeof params?.hasSound === 'boolean' ? { sound: params?.hasSound } : {}),
      sessionId,
      references: serializedReferences,
      annotations,
    };

    for (const [index, taskId] of taskIds.entries()) {
      const record = {
        id: taskId,
        sessionId,
        groupId,
        status: 'generating',
        type: kind === 'video' ? 'video' : 'image',
        prompt,
        aspectRatio: params?.aspectRatio || '1:1',
        title: formatDisplayTitle(String(prompt || ''), '').slice(0, 30),
        timestamp: Date.now(),
        requestKey: taskId,
        request,
      };
      store.addMedia(record);
      if (appendToFullscreen && typeof store.appendFullscreenItem === 'function') {
        store.appendFullscreenItem(record, { activate: index === 0 });
      }
    }
    store.setActiveId(taskIds[0]);
    store.setGenerating(true, { prompt, model, status: 'running' });
    onAccepted?.();

    const runnerDeps = { store, ...(fetchImpl ? { fetchImpl } : {}), ...(sleep ? { sleep } : {}) };
    await Promise.allSettled(taskIds.map((taskId) => runGenerationTask(taskId, runnerDeps)));
    const finalList = store.getSnapshot().mediaList || [];
    let completedCount = 0;
    let failedCount = 0;
    for (const taskId of taskIds) {
      const finalItem = finalList.find((m) => m.id === taskId);
      if (finalItem?.status === 'completed') completedCount += 1;
      else if (finalItem?.status === 'failed') failedCount += 1;
    }
    const allFailed = taskIds.length > 0 && failedCount === taskIds.length;
    return { ok: true, taskIds, completedCount, failedCount, allFailed };
  } catch (err) {
    onRejected?.();
    console.error('[MediaViewer] Direct generate failed:', err);
    for (const [index, taskId] of taskIds.entries()) {
      const item = (store.getSnapshot().mediaList || []).find((m) => m.id === taskId);
      const failure = { ...describeGenerationFailure({ error: err?.message }), retryable: false };
      if (!item) {
        const failedRecord = {
          id: taskId,
          sessionId,
          groupId,
          status: 'failed',
          type: kind === 'video' ? 'video' : 'image',
          prompt,
          title: formatDisplayTitle(String(prompt || ''), '').slice(0, 30),
          aspectRatio: params?.aspectRatio || '1:1',
          requestReplayable: false,
          failure,
        };
        store.addMedia(failedRecord);
        if (appendToFullscreen && typeof store.appendFullscreenItem === 'function') {
          store.appendFullscreenItem(failedRecord, { activate: index === 0 });
        }
      } else if (item.status === 'generating') {
        store.updateMedia(taskId, { status: 'failed', resuming: false, failure });
      }
    }
    store.setActiveId(taskIds[0]);
    return { ok: false, error: err?.message || '提交失败', taskIds };
  } finally {
    const currentList = store.getSnapshot().mediaList || [];
    if (!currentList.some((m) => m.status === 'generating')) {
      store.setGenerating(false);
    }
  }
}
