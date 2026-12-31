/**
 * Media Viewer Store.
 * Manages media items (images & videos), active selection, and layout modes
 * (3col vs 2col).
 */

export const MEDIA_VIEWER_TAB_ID = 'omnimux:media-viewer';
export const MEDIA_VIEWER_STORAGE_KEY = 'omnimux:media-viewer:store:v1';
export const MAX_VIDEO_FRAME_NOTES = 12;

function getLocalStorage() {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

const LEGACY_MANAGED_PATHNAMES = new Set([
  '/omnimux/api/media/file',
  '/omnimux-viewer/asset',
  '/omnimux-workflow/api/local-file',
  '/api/local-file',
  '/omnimux/assets/library/preview',
]);
const LEGACY_MANAGED_ORIGIN_RE = /^(?:dsh-app:\/\/app|https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?)(?=\/)/i;

function normalizeLegacyManagedMediaUrl(raw) {
  if (typeof raw !== 'string') return raw;
  const trimmed = raw.trim();
  if (!trimmed || !LEGACY_MANAGED_ORIGIN_RE.test(trimmed)) return raw;
  try {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password) return raw;
    const isDesktopApp = parsed.protocol === 'dsh-app:' && parsed.hostname.toLowerCase() === 'app' && !parsed.port;
    const isLoopback = (parsed.protocol === 'http:' || parsed.protocol === 'https:')
      && ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname.toLowerCase());
    if ((isDesktopApp || isLoopback) && LEGACY_MANAGED_PATHNAMES.has(parsed.pathname)) {
      return `${parsed.pathname}${parsed.search}`;
    }
  } catch (err) {
    console.debug?.('[media-viewer-store] normalizeLegacyManagedMediaUrl skipped malformed URL:', err?.message || err);
  }
  return raw;
}

function normalizePersistedReferences(refs) {
  if (!Array.isArray(refs)) return { changed: false, references: refs };
  let changed = false;
  const normalized = refs.map((ref) => {
    if (!ref || typeof ref !== 'object') return ref;
    const nextUrl = typeof ref.url === 'string' ? normalizeLegacyManagedMediaUrl(ref.url) : ref.url;
    const nextPathOrUrl = typeof ref.pathOrUrl === 'string' ? normalizeLegacyManagedMediaUrl(ref.pathOrUrl) : ref.pathOrUrl;
    if (nextUrl === ref.url && nextPathOrUrl === ref.pathOrUrl) return ref;
    changed = true;
    return {
      ...ref,
      ...(typeof ref.url === 'string' ? { url: nextUrl } : {}),
      ...(typeof ref.pathOrUrl === 'string' ? { pathOrUrl: nextPathOrUrl } : {}),
    };
  });
  return { changed, references: changed ? normalized : refs };
}

function normalizePersistedMediaItem(item) {
  if (!item || typeof item !== 'object') return item;
  const nextUrl = typeof item.url === 'string' ? normalizeLegacyManagedMediaUrl(item.url) : item.url;
  const reqRefs = normalizePersistedReferences(item.request?.references);
  const lineageRefs = normalizePersistedReferences(item.lineage?.references);
  if (nextUrl === item.url && !reqRefs.changed && !lineageRefs.changed) return item;
  const next = { ...item };
  if (nextUrl !== item.url) next.url = nextUrl;
  if (reqRefs.changed) next.request = { ...item.request, references: reqRefs.references };
  if (lineageRefs.changed) next.lineage = { ...item.lineage, references: lineageRefs.references };
  return next;
}

function loadPersistedState() {
  const storage = getLocalStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(MEDIA_VIEWER_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    if (Array.isArray(parsed.mediaList)) {
      return { ...parsed, mediaList: parsed.mediaList.map(normalizePersistedMediaItem) };
    }
    return parsed;
  } catch (err) {
    return null;
  }
}

/**
 * 内嵌 data: 参考图可达数 MB，落盘会撑爆 localStorage 配额并让整份持久化失败；
 * 只剥离素材字节，保留原模型、渠道、操作与参数；收取原 taskRef 不依赖完整输入。
 */
function stripInlineRefDataUrls(refs) {
  if (!Array.isArray(refs) || !refs.some((r) => (
    (typeof r?.url === 'string' && r.url.startsWith('data:')) ||
    (typeof r?.pathOrUrl === 'string' && r.pathOrUrl.startsWith('data:'))
  ))) {
    return { changed: false, references: refs };
  }
  const cleaned = refs.map((ref) => {
    const hasInline = (typeof ref?.url === 'string' && ref.url.startsWith('data:')) ||
      (typeof ref?.pathOrUrl === 'string' && ref.pathOrUrl.startsWith('data:'));
    if (!hasInline) return ref;
    return Object.fromEntries(Object.entries(ref).filter(([, value]) => !(typeof value === 'string' && value.startsWith('data:'))));
  });
  return { changed: true, references: cleaned };
}

function withoutInlineRequest(m) {
  const reqRefs = stripInlineRefDataUrls(m.request?.references);
  const lineageRefs = stripInlineRefDataUrls(m.lineage?.references);
  if (!reqRefs.changed && !lineageRefs.changed) return m;
  const projected = { ...m };
  if (reqRefs.changed) {
    projected.request = { ...m.request, references: reqRefs.references };
    projected.requestReplayable = false;
  }
  if (lineageRefs.changed) {
    projected.lineage = { ...m.lineage, references: lineageRefs.references };
  }
  const terminal = m.recoverable === false && m.failure?.code === 'omnimux-failed';
  if (m.status === 'failed' && (!m.taskRef || terminal)) {
    projected.failure = { ...(m.failure || {}), retryable: false };
  }
  return projected;
}

function persistState(s) {
  const storage = getLocalStorage();
  if (!storage) return;
  try {
    // Issue #3011：generating（含 requestKey/taskRef/request）与 failed 项同样持久化，
    // 刷新后可按服务端任务记录续传或展示失败原因，不再静默丢弃。
    const safeMediaList = (s.mediaList || [])
      .filter((m) => m && (m.url || m.status === 'generating' || m.status === 'failed'))
      .slice(-100)
      .map(withoutInlineRequest);
    const payload = {
      mediaList: safeMediaList,
      annotationsByMediaId: s.annotationsByMediaId || {},
      activeId: s.activeId,
      layoutMode: s.layoutMode,
    };
    storage.setItem(MEDIA_VIEWER_STORAGE_KEY, JSON.stringify(payload));
  } catch (err) {
    // ignore quota error
  }
}

export function clearPersistedMediaViewerStore() {
  const storage = getLocalStorage();
  if (!storage) return;
  try {
    storage.removeItem(MEDIA_VIEWER_STORAGE_KEY);
  } catch {}
}

/**
 * @typedef {Object} MediaItem
 * @property {string} id
 * @property {string} [sessionId]
 * @property {number} timestamp
 * @property {string} url
 * @property {string} [title]
 * @property {'image' | 'video'} type
 * @property {string} [duration]
 * @property {string} [groupId]
 */

export function createMediaViewerStore(initialState = {}) {
  const persisted = loadPersistedState();
  const initialMediaList = initialState.mediaList && initialState.mediaList.length > 0
    ? initialState.mediaList
    : (persisted?.mediaList || []);
  const initialAnnotations = initialState.annotationsByMediaId && Object.keys(initialState.annotationsByMediaId).length > 0
    ? initialState.annotationsByMediaId
    : (persisted?.annotationsByMediaId || {});

  let state = {
    mediaList: initialMediaList,
    activeId: initialState.activeId || persisted?.activeId || initialMediaList[0]?.id || null,
    layoutMode: initialState.layoutMode || persisted?.layoutMode || '3col',   // '3col' (三栏模式) | '2col' (两栏模式)
    zoom: initialState.zoom || 100,                  // 50, 70, 100, 150
    isGenerating: Boolean(initialState.isGenerating),
    generatingTask: initialState.generatingTask || null,
    generationTasks: initialState.generationTasks || [],
    isAnnotating: Boolean(initialState.isAnnotating),  // 是否处于打点评论状态
    annotationsByMediaId: initialAnnotations, // mediaId -> AnnotationItem[]
    videoFrameNotesById: initialState.videoFrameNotesById && typeof initialState.videoFrameNotesById === 'object'
      ? { ...initialState.videoFrameNotesById }
      : {},
    fullscreenPreview: {
      open: false,
      items: [],
      activeId: null,
      source: '',
      sessionId: null,
      hostCount: 0,
      ...(initialState.fullscreenPreview || {}),
    },
  };

  const listeners = new Set();
  let composerSessionId = null;

  function notify() {
    persistState(state);
    for (const listener of listeners) {
      try {
        listener(state);
      } catch (err) {
        console.error('[MediaViewerStore] listener error:', err);
      }
    }
  }

  return {
    getSnapshot() {
      return state;
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    addMedia(item) {
      const id = item.id || `media_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const timestamp = item.timestamp || Date.now();
      const resolvedSessionId = item.sessionId || (composerSessionId && composerSessionId !== 'default' ? composerSessionId : undefined);
      const newItem = {
        id,
        timestamp,
        type: item.type || 'image',
        status: item.status || 'completed',
        url: item.url,
        title: item.title || '',
        duration: item.duration || '',
        groupId: item.groupId || String(timestamp),
        sessionId: resolvedSessionId,
        aspectRatio: item.aspectRatio || '1:1',
        ...item,
      };

      const existingIndex = state.mediaList.findIndex((m) => m.id === id || (m.url && m.url === item.url && (!item.sessionId || m.sessionId === item.sessionId)));
      let nextList;
      if (existingIndex >= 0) {
        nextList = [...state.mediaList];
        const prev = nextList[existingIndex];
        const merged = { ...prev, ...newItem, id: item.id || prev.id };
        if (!item.title && prev.title) merged.title = prev.title;
        if (!item.duration && prev.duration) merged.duration = prev.duration;
        if (!item.aspectRatio && prev.aspectRatio) merged.aspectRatio = prev.aspectRatio;
        for (const key of ['turn', 'messageId', 'source', 'canonicalKey', 'filename', 'prompt', 'request', 'lineage']) {
          if (newItem[key] === undefined && prev[key] !== undefined) {
            merged[key] = prev[key];
          }
        }
        nextList[existingIndex] = merged;
      } else {
        nextList = [...state.mediaList, newItem];
      }

      const savedItem = existingIndex >= 0 ? nextList[existingIndex] : newItem;
      state = {
        ...state,
        mediaList: nextList,
        activeId: state.activeId || savedItem.id,
      };
      notify();
      return savedItem;
    },

    updateMedia(id, patch) {
      if (!id) return null;
      const definedPatch = Object.fromEntries(Object.entries(patch || {}).filter(([, v]) => v !== undefined));
      const idx = state.mediaList.findIndex((m) => m.id === id);
      const fpItems = state.fullscreenPreview?.items || [];
      const fpIdx = fpItems.findIndex((m) => m && m.id === id);
      if (idx < 0 && fpIdx < 0) return null;
      let nextList = state.mediaList;
      let updated = null;
      if (idx >= 0) {
        nextList = [...state.mediaList];
        updated = { ...nextList[idx], ...definedPatch };
        nextList[idx] = updated;
      }
      let nextFullscreen = state.fullscreenPreview;
      if (fpIdx >= 0) {
        const nextFpItems = [...fpItems];
        const fpUpdated = { ...nextFpItems[fpIdx], ...definedPatch };
        nextFpItems[fpIdx] = fpUpdated;
        nextFullscreen = { ...state.fullscreenPreview, items: nextFpItems };
        if (!updated) updated = fpUpdated;
      }
      state = {
        ...state,
        mediaList: nextList,
        fullscreenPreview: nextFullscreen,
      };
      notify();
      return updated;
    },

    registerFullscreenHost() {
      state = {
        ...state,
        fullscreenPreview: {
          ...state.fullscreenPreview,
          hostCount: (state.fullscreenPreview?.hostCount || 0) + 1,
        },
      };
      let released = false;
      return () => {
        if (released) return;
        released = true;
        const nextCount = Math.max(0, (state.fullscreenPreview?.hostCount || 0) - 1);
        const shouldClose = nextCount === 0 && Boolean(state.fullscreenPreview?.open);
        state = {
          ...state,
          fullscreenPreview: {
            ...state.fullscreenPreview,
            hostCount: nextCount,
            ...(shouldClose
              ? { open: false, items: [], activeId: null, source: '', sessionId: null }
              : {}),
          },
        };
        if (shouldClose) {
          notify();
        }
      };
    },

    hasFullscreenHost() {
      return (state.fullscreenPreview?.hostCount || 0) > 0;
    },

    openFullscreenPreview(payload = {}) {
      const rawList = Array.isArray(payload.items) && payload.items.length > 0
        ? payload.items
        : (payload.item ? [payload.item] : []);
      const normalized = [];
      const seen = new Set();
      for (const raw of rawList) {
        if (!raw || typeof raw !== 'object') continue;
        const url = typeof raw.url === 'string' ? raw.url.trim() : '';
        const status = raw.status || 'completed';
        if (!url && status !== 'generating' && status !== 'failed') continue;
        const id = raw.id || (url ? `fp_${url}` : `fp_${Date.now()}_${normalized.length}`);
        if (seen.has(id)) continue;
        seen.add(id);
        normalized.push({
          ...raw,
          id,
          url,
          type: raw.type === 'video' ? 'video' : (raw.type || 'image'),
          status,
          title: raw.title || raw.name || '',
          ...(raw.durationSec !== undefined ? { durationSec: raw.durationSec } : {}),
          ...(raw.posterUrl !== undefined ? { posterUrl: raw.posterUrl } : {}),
          ...(raw.mime !== undefined ? { mime: raw.mime } : {}),
          ...(raw.localPath !== undefined ? { localPath: raw.localPath } : {}),
          timestamp: raw.timestamp || Date.now(),
        });
      }
      if (normalized.length === 0) return false;
      const requestedId = payload.activeId || payload.item?.id;
      const activeId = (requestedId && normalized.some((item) => item.id === requestedId))
        ? requestedId
        : normalized[0].id;
      state = {
        ...state,
        fullscreenPreview: {
          ...state.fullscreenPreview,
          open: true,
          items: normalized,
          activeId,
          source: typeof payload.source === 'string' ? payload.source : '',
          sessionId: payload.sessionId ?? (composerSessionId && composerSessionId !== 'default' ? composerSessionId : null),
        },
      };
      notify();
      return true;
    },

    closeFullscreenPreview() {
      const current = state.fullscreenPreview;
      if (!current?.open && !state.isAnnotating) return;
      const idsToClean = new Set();
      if (current?.activeId) idsToClean.add(current.activeId);
      if (Array.isArray(current?.items)) {
        for (const item of current.items) {
          if (item?.id) idsToClean.add(item.id);
        }
      }
      let nextAnnotations = state.annotationsByMediaId;
      let annotationsChanged = false;
      for (const id of idsToClean) {
        const list = nextAnnotations?.[id];
        if (!Array.isArray(list)) continue;
        const filtered = list.filter((a) => a.status === 'saved');
        if (filtered.length !== list.length) {
          if (!annotationsChanged) {
            nextAnnotations = { ...nextAnnotations };
            annotationsChanged = true;
          }
          nextAnnotations[id] = filtered;
        }
      }
      state = {
        ...state,
        isAnnotating: false,
        annotationsByMediaId: nextAnnotations,
        fullscreenPreview: {
          ...current,
          open: false,
          items: [],
          activeId: null,
          source: '',
          sessionId: null,
        },
      };
      notify();
    },

    setFullscreenActiveId(id) {
      const current = state.fullscreenPreview;
      if (!current?.open || !id || current.activeId === id) return;
      if (!current.items.some((item) => item.id === id)) return;
      state = {
        ...state,
        fullscreenPreview: {
          ...current,
          activeId: id,
        },
      };
      notify();
    },

    appendFullscreenItem(item, { activate = true } = {}) {
      if (!item || typeof item !== 'object') return null;
      const current = state.fullscreenPreview;
      if (!current?.open) return null;
      const id = item.id || `fp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const entry = {
        type: 'image',
        status: 'completed',
        url: '',
        title: '',
        timestamp: Date.now(),
        ...item,
        id,
      };
      const existingIdx = current.items.findIndex((it) => it.id === id);
      const nextItems = [...current.items];
      if (existingIdx >= 0) {
        nextItems[existingIdx] = { ...nextItems[existingIdx], ...entry };
      } else {
        nextItems.push(entry);
      }
      state = {
        ...state,
        fullscreenPreview: {
          ...current,
          items: nextItems,
          activeId: activate ? id : (current.activeId || id),
        },
      };
      notify();
      return existingIdx >= 0 ? nextItems[existingIdx] : entry;
    },

    getMediaList(targetSessionId) {
      if (!targetSessionId) return state.mediaList;
      return state.mediaList.filter((m) => m.sessionId === targetSessionId);
    },

    setActiveId(id) {
      if (state.activeId === id) return;
      state = { ...state, activeId: id };
      notify();
    },

    setLayoutMode(mode) {
      if (state.layoutMode === mode) return;
      state = { ...state, layoutMode: mode };
      notify();
    },

    setZoom(zoom) {
      if (state.zoom === zoom) return;
      state = { ...state, zoom };
      notify();
    },

    cycleZoom() {
      const levels = [50, 70, 100, 150];
      let idx = levels.indexOf(state.zoom);
      idx = (idx + 1) % levels.length;
      state = { ...state, zoom: levels[idx] };
      notify();
    },

    /** @param {{ sessionId: string, requestId: string, status: string, media?: MediaItem[] }} task */
    updateGeneration(task) {
      if (!task.sessionId || !task.requestId) return;
      if (task.status === 'success' && !task.media?.some((item) => item.url || item.attachment?.attachmentId || (item.type === 'video' && typeof item.path === 'string' && item.path.length))) return;
      const index = state.generationTasks.findIndex((item) => item.sessionId === task.sessionId && item.requestId === task.requestId);
      const previous = state.generationTasks[index];
      if (previous && ['success', 'failure', 'cancelled', 'unresolved'].includes(previous.status)) return;
      const next = { ...previous, ...task };
      const tasks = [...state.generationTasks];
      if (index < 0) tasks.push(next);
      else tasks[index] = next;
      state = { ...state, generationTasks: tasks };
      notify();
    },

    setGenerating(isGenerating, generatingTask = null) {
      state = {
        ...state,
        isGenerating: Boolean(isGenerating),
        generatingTask,
      };
      notify();
    },

    setAnnotating(enabled) {
      const isAnnotating = Boolean(enabled);
      if (state.isAnnotating === isAnnotating) return;
      state = { ...state, isAnnotating };
      notify();
    },

    getAnnotations(mediaId) {
      if (!mediaId) return [];
      return state.annotationsByMediaId[mediaId] || [];
    },

    addDraftAnnotation(mediaId, { xPercent, yPercent }) {
      if (!mediaId) return null;
      const currentList = state.annotationsByMediaId[mediaId] || [];
      // Clean up any uncommitted drafts first
      const cleanedList = currentList.filter((a) => a.status === 'saved');
      const nextIndex = cleanedList.length + 1;
      const draftItem = {
        id: `ann_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        index: nextIndex,
        xPercent: Math.max(0, Math.min(100, xPercent)),
        yPercent: Math.max(0, Math.min(100, yPercent)),
        text: '',
        status: 'draft',
        createdAt: Date.now(),
      };
      state = {
        ...state,
        annotationsByMediaId: {
          ...state.annotationsByMediaId,
          [mediaId]: [...cleanedList, draftItem],
        },
      };
      notify();
      return draftItem;
    },

    bindComposerSession(sessionId) {
      composerSessionId = sessionId && sessionId !== 'default' ? sessionId : null;
    },

    removeSubmittedComments(sessionId, ids) {
      const remove = new Set(ids);
      const annotationsByMediaId = Object.fromEntries(Object.entries(state.annotationsByMediaId).map(([id, comments]) => [id, comments.filter(comment => comment.sessionId !== sessionId || !remove.has(comment.id))]));
      state = { ...state, annotationsByMediaId };
      notify();
    },

    commitAnnotation(mediaId, annotationId, text) {
      if (!mediaId || !annotationId) return;
      const trimmed = (text || '').trim();
      const currentList = state.annotationsByMediaId[mediaId] || [];
      if (!trimmed) {
        // Empty text: cancel draft
        const filtered = currentList.filter((a) => a.id !== annotationId);
        state = {
          ...state,
          annotationsByMediaId: {
            ...state.annotationsByMediaId,
            [mediaId]: filtered,
          },
        };
        notify();
        return;
      }

      const nextList = currentList.map((a) => {
        if (a.id === annotationId) {
          return { ...a, id: a.status === 'saved' && a.text !== trimmed ? `ann_${crypto.randomUUID()}` : a.id, text: trimmed, status: 'saved', sessionId: a.sessionId || composerSessionId };
        }
        return a;
      });

      state = {
        ...state,
        annotationsByMediaId: {
          ...state.annotationsByMediaId,
          [mediaId]: nextList,
        },
      };
      notify();
    },

    cancelDraftAnnotation(mediaId, annotationId) {
      if (!mediaId) return;
      const currentList = state.annotationsByMediaId[mediaId] || [];
      const filtered = annotationId
        ? currentList.filter((a) => a.id !== annotationId || a.status === 'saved')
        : currentList.filter((a) => a.status === 'saved');
      state = {
        ...state,
        annotationsByMediaId: {
          ...state.annotationsByMediaId,
          [mediaId]: filtered,
        },
      };
      notify();
    },

    removeAnnotation(mediaId, annotationId) {
      if (!mediaId || !annotationId) return;
      const currentList = state.annotationsByMediaId[mediaId] || [];
      const remaining = currentList.filter((a) => a.id !== annotationId);
      // Re-index remaining annotations sequentially (1, 2, 3...)
      const reindexed = remaining.map((a, idx) => ({ ...a, index: idx + 1 }));
      state = {
        ...state,
        annotationsByMediaId: {
          ...state.annotationsByMediaId,
          [mediaId]: reindexed,
        },
      };
      notify();
    },

    clearAnnotations(mediaId) {
      if (!mediaId) return;
      state = {
        ...state,
        annotationsByMediaId: {
          ...state.annotationsByMediaId,
          [mediaId]: [],
        },
      };
      notify();
    },

    getVideoFrameNotes(mediaId) {
      if (!mediaId) return [];
      const list = state.videoFrameNotesById?.[mediaId];
      return Array.isArray(list) ? list : [];
    },

    addVideoFrameNote(mediaId, note) {
      if (!mediaId || !note || typeof note !== 'object') {
        return { ok: false, error: '无效的视频帧批注参数' };
      }
      const current = Array.isArray(state.videoFrameNotesById?.[mediaId])
        ? state.videoFrameNotesById[mediaId]
        : [];
      if (current.length >= MAX_VIDEO_FRAME_NOTES) {
        return { ok: false, error: `单个视频最多定格 ${MAX_VIDEO_FRAME_NOTES} 帧，请先删除部分定格帧` };
      }
      const timestampSec = Number.isFinite(Number(note.timestampSec)) && Number(note.timestampSec) >= 0
        ? Number(note.timestampSec)
        : 0;
      const entry = {
        id: note.id || `vf_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        mediaId,
        timestampSec,
        timecode: typeof note.timecode === 'string' ? note.timecode : '',
        strokes: Array.isArray(note.strokes) ? note.strokes : [],
        pins: Array.isArray(note.pins) ? note.pins : [],
        comment: typeof note.comment === 'string' ? note.comment.trim() : '',
        snapshotDataUrl: typeof note.snapshotDataUrl === 'string' ? note.snapshotDataUrl : null,
        snapshotMime: typeof note.snapshotMime === 'string' ? note.snapshotMime : null,
        tainted: Boolean(note.tainted),
        fallbackHint: typeof note.fallbackHint === 'string' ? note.fallbackHint : '',
        createdAt: Number.isFinite(note.createdAt) ? note.createdAt : Date.now(),
      };
      const nextList = [...current, entry].sort((a, b) => a.timestampSec - b.timestampSec || a.createdAt - b.createdAt);
      state = {
        ...state,
        videoFrameNotesById: {
          ...state.videoFrameNotesById,
          [mediaId]: nextList,
        },
      };
      notify();
      return { ok: true, note: entry };
    },

    updateVideoFrameNote(mediaId, noteId, patch) {
      if (!mediaId || !noteId || !patch || typeof patch !== 'object') return null;
      const current = Array.isArray(state.videoFrameNotesById?.[mediaId])
        ? state.videoFrameNotesById[mediaId]
        : [];
      const idx = current.findIndex((item) => item.id === noteId);
      if (idx < 0) return null;
      const definedPatch = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
      const updated = { ...current[idx], ...definedPatch, id: current[idx].id, mediaId };
      const nextList = [...current];
      nextList[idx] = updated;
      nextList.sort((a, b) => a.timestampSec - b.timestampSec || a.createdAt - b.createdAt);
      state = {
        ...state,
        videoFrameNotesById: {
          ...state.videoFrameNotesById,
          [mediaId]: nextList,
        },
      };
      notify();
      return updated;
    },

    removeVideoFrameNote(mediaId, noteId) {
      if (!mediaId || !noteId) return false;
      const current = Array.isArray(state.videoFrameNotesById?.[mediaId])
        ? state.videoFrameNotesById[mediaId]
        : [];
      const nextList = current.filter((item) => item.id !== noteId);
      if (nextList.length === current.length) return false;
      state = {
        ...state,
        videoFrameNotesById: {
          ...state.videoFrameNotesById,
          [mediaId]: nextList,
        },
      };
      notify();
      return true;
    },

    clearVideoFrameNotes(mediaId) {
      if (!mediaId) return;
      if (!state.videoFrameNotesById?.[mediaId]?.length) return;
      state = {
        ...state,
        videoFrameNotesById: {
          ...state.videoFrameNotesById,
          [mediaId]: [],
        },
      };
      notify();
    },

    /**
     * Generate structured model instruction prompt from saved annotations
     */
    formatAnnotationsPrompt(mediaId) {
      if (!mediaId) return '';
      const list = (state.annotationsByMediaId[mediaId] || []).filter((a) => a.status === 'saved');
      if (list.length === 0) return '';
      const lines = [
        `【图片局部修改指示（共 ${list.length} 处标注）】`,
        `请参考原图并在以下各编号标记所在局部区域执行修改：`,
      ];
      for (const item of list) {
        lines.push(`- 标记 ❶ (编号 ${item.index}) [位置: 相对原图水平 ${item.xPercent.toFixed(1)}%, 垂直 ${item.yPercent.toFixed(1)}%]：用户的修改意见是「${item.text}」`);
      }
      lines.push(`请严格锁定上述标记位置的局部范围进行微调重绘，其他非标记区域与背景保持完全一致。`);
      return lines.join('\n');
    },

  };
}

const GLOBAL_STORE_KEY = Symbol.for('omnimux.mediaViewer.store');

export function getGlobalMediaViewerStore() {
  if (!globalThis[GLOBAL_STORE_KEY]) {
    globalThis[GLOBAL_STORE_KEY] = createMediaViewerStore();
  }
  return globalThis[GLOBAL_STORE_KEY];
}
