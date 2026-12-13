export const MAX_ATTACHMENTS_PER_SESSION = 20;

/**
 * 清洗并归一化附件预览 URL：
 * - 剔除空值、控制字符、`[object Object]` 与不安全协议（`javascript:` / `vbscript:` / 非 `data:image/`）
 * - 将工作流历史遗留的无前缀 `/api/local-file?` 规范化为 `/omnimux-workflow/api/local-file?`
 * @param {unknown} raw
 * @returns {string}
 */
export function normalizeAttachmentPreviewUrl(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes('[object Object]') || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    return '';
  }
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('javascript:') || lower.startsWith('vbscript:')) {
    return '';
  }
  if (lower.startsWith('data:') && !lower.startsWith('data:image/')) {
    return '';
  }
  if (trimmed === '/api/local-file' || trimmed.startsWith('/api/local-file?')) {
    return `/omnimux-workflow${trimmed}`;
  }
  const hostLocalMatch = /^(https?:\/\/[^/]+)\/api\/local-file(\?.*)?$/i.exec(trimmed);
  if (hostLocalMatch) {
    return `${hostLocalMatch[1]}/omnimux-workflow/api/local-file${hostLocalMatch[2] || ''}`;
  }
  return trimmed;
}

/**
 * 提取文件全大写格式扩展名（如 MD, HTABLE, PNG 等）
 * @param {string} title
 * @param {string} relativePath
 * @param {string} [explicitExt]
 * @returns {string}
 */
export function inferExtension(title, relativePath, explicitExt) {
  if (explicitExt) {
    return explicitExt.replace(/^\./, '').toUpperCase();
  }
  const target = relativePath || title;
  const match = target.match(/\.([a-zA-Z0-9_-]+)$/);
  if (match && match[1]) {
    return match[1].toUpperCase();
  }
  return 'FILE';
}

/**
 * 计算附件唯一指纹
 * @param {any} payload
 * @returns {string}
 */
export function generateFingerprint(payload) {
  const parts = [
    payload.sourcePlugin || 'unknown',
    payload.kind || 'file',
    payload.entityId || '',
    payload.relativePath || payload.title || '',
  ];
  return parts.join('::');
}

/**
 * 创建附件响应式 Store 实例
 */
export function createAttachmentStore() {
  const sessionMap = new Map();
  const listenersMap = new Map();
  const rosterListeners = new Set();
  let activeSessionId = 'default';
  /** 同一 store 实例只允许注册一套全局事件监听（单例创建与插件 effect 各调用一次）。 */
  let globalEventsInstalled = false;

  function notify(sessionId) {
    const listeners = listenersMap.get(sessionId);
    if (listeners) {
      for (const listener of listeners) {
        try {
          listener();
        } catch (err) {
          console.error('[AttachmentStore] listener error:', err);
        }
      }
    }
    for (const listener of rosterListeners) {
      try {
        listener();
      } catch (err) {
        console.error('[AttachmentStore] roster listener error:', err);
      }
    }
  }

  const EMPTY_LIST = Object.freeze([]);

  /**
   * 将 `'default'` 分组中的待挂载附件依次迁移到目标会话。
   * 遵循指纹去重与单会话容量上限；无论是否全部迁入，都会清空 default 分组。
   */
  function claimPendingAttachments(targetSessionId) {
    if (!targetSessionId || targetSessionId === 'default') {
      return 0;
    }
    const pending = sessionMap.get('default');
    if (!pending || pending.length === 0) {
      return 0;
    }

    const currentList = [...(sessionMap.get(targetSessionId) || [])];
    const fingerprints = new Set(currentList.map((item) => item.fingerprint));
    let migrated = 0;

    for (const item of pending) {
      if (currentList.length >= MAX_ATTACHMENTS_PER_SESSION) {
        break;
      }
      const fingerprint = item.fingerprint || generateFingerprint(item);
      if (fingerprints.has(fingerprint)) {
        continue;
      }
      fingerprints.add(fingerprint);
      currentList.push({
        ...item,
        fingerprint,
        sessionId: targetSessionId,
      });
      migrated += 1;
    }

    sessionMap.set('default', []);
    if (migrated > 0) {
      sessionMap.set(targetSessionId, currentList);
      notify(targetSessionId);
      notify('default');
    } else {
      // default 已清空但目标会话未新增（全部去重或已满），仍需通知 default 订阅者
      notify('default');
    }

    return migrated;
  }

  function addAttachment(sessionId, payload) {
    if (!payload || !payload.title) {
      return { ok: false, reason: 'invalid-payload' };
    }
    const targetId = sessionId || (activeSessionId !== 'default' ? activeSessionId : 'default');
    const currentList = sessionMap.get(targetId) || [];

    // 1. 容量上限检查 (最大 20 项)
    if (currentList.length >= MAX_ATTACHMENTS_PER_SESSION) {
      return { ok: false, reason: 'quota-exceeded' };
    }

    // 2. 指纹去重检查
    const fingerprint = generateFingerprint(payload);
    const existingIndex = currentList.findIndex((item) => item.fingerprint === fingerprint);
    if (existingIndex >= 0) {
      // 已存在：触发微更新通知（让前端触发呼吸高亮），但不重复追加
      notify(targetId);
      return { ok: false, reason: 'duplicate', attachment: currentList[existingIndex] };
    }

    // 3. 构建新 Attachment 与运行时清洗门禁
    const extension = inferExtension(payload.title, payload.relativePath, payload.extension);
    let sanitizedPreviewUrl = '';
    if (typeof payload.previewUrl === 'string') {
      sanitizedPreviewUrl = normalizeAttachmentPreviewUrl(payload.previewUrl);
    } else if (payload.previewUrl && typeof payload.previewUrl === 'object') {
      try {
        const raw = payload.previewUrl;
        const cover = raw.cover;
        const coverId = (cover && typeof cover === 'object' ? cover.id : null) || raw.cover_media_id || raw.id;
        const productId = raw.id || payload.entityId;
        if (coverId && productId) {
          sanitizedPreviewUrl = `/omnimux/products/${encodeURIComponent(productId)}?preview=${encodeURIComponent(coverId)}`;
        } else if (cover && typeof cover === 'object' && typeof cover.real_path === 'string') {
          sanitizedPreviewUrl = `file://${cover.real_path}`;
        }
      } catch (err) {
        console.warn('[AttachmentStore] previewUrl object sanitize failed:', err);
      }
    }

    const now = Date.now();
    const id = `att_${now}_${Math.random().toString(36).slice(2, 8)}`;
    const newAttachment = {
      id,
      fingerprint,
      sessionId: targetId,
      sourcePlugin: payload.sourcePlugin,
      kind: payload.kind,
      entityId: payload.entityId,
      title: payload.title,
      extension,
      relativePath: payload.relativePath,
      absolutePath: payload.absolutePath,
      previewUrl: sanitizedPreviewUrl,
      duration: payload.duration,
      status: 'ready',
      metadata: payload.metadata,
      createdAt: now,
    };

    sessionMap.set(targetId, [...currentList, newAttachment]);
    notify(targetId);

    return { ok: true, attachment: newAttachment };
  }

  function removeAttachment(sessionId, attachmentId) {
    const targetId = sessionId || activeSessionId;
    const currentList = sessionMap.get(targetId);
    if (!currentList || currentList.length === 0) return;

    const filtered = currentList.filter((item) => item.id !== attachmentId);
    if (filtered.length === currentList.length) return;

    sessionMap.set(targetId, filtered);
    notify(targetId);
  }

  function clear(sessionId) {
    const targetId = sessionId || activeSessionId;
    const currentList = sessionMap.get(targetId);
    if (!currentList || currentList.length === 0) return;

    sessionMap.set(targetId, []);
    notify(targetId);
  }

  return {
    getActiveSessionId() {
      return activeSessionId;
    },

    setActiveSessionId(sessionId) {
      if (sessionId && sessionId !== 'default') {
        activeSessionId = sessionId;
        claimPendingAttachments(sessionId);
        return;
      }
      if (sessionId) {
        activeSessionId = sessionId;
      }
    },

    getSnapshot(sessionId) {
      const targetId = sessionId || activeSessionId;
      return sessionMap.get(targetId) || EMPTY_LIST;
    },

    subscribe(sessionId, listener) {
      const targetId = sessionId || activeSessionId;
      let set = listenersMap.get(targetId);
      if (!set) {
        set = new Set();
        listenersMap.set(targetId, set);
      }
      set.add(listener);
      return () => {
        set?.delete(listener);
        if (set?.size === 0) {
          listenersMap.delete(targetId);
        }
      };
    },

    addAttachment,

    claimPendingAttachments,

    removeAttachment,

    clear,

    subscribeRoster(listener) {
      rosterListeners.add(listener);
      return () => {
        rosterListeners.delete(listener);
      };
    },

    installGlobalEvents() {
      if (typeof window === 'undefined') return () => {};
      // 幂等：`getGlobalAttachmentStore()` 与插件 effect 各安装一次，重复注册会让同一事件被处理两次。
      // 返回空清理函数而非真实卸载器，避免后安装方撤销先安装方的监听。
      if (globalEventsInstalled) return () => {};
      globalEventsInstalled = true;

      const handleAdd = (e) => {
        const detail = e?.detail;
        if (!detail) return;
        // 跨插件 Stage 未携带 sessionId 时落入 '' → addAttachment 解析为 default（或当前活跃会话）
        const targetSession = detail.sessionId || '';
        addAttachment(targetSession, detail);
      };

      const handleRemove = (e) => {
        const detail = e?.detail;
        if (!detail?.id) return;
        const targetSession = detail.sessionId || activeSessionId;
        removeAttachment(targetSession, detail.id);
      };

      const handleClear = (e) => {
        const targetSession = e?.detail?.sessionId || activeSessionId;
        clear(targetSession);
      };

      window.addEventListener('omnimux:add-to-conversation', handleAdd);
      window.addEventListener('omnimux:remove-from-conversation', handleRemove);
      window.addEventListener('omnimux:clear-conversation-attachments', handleClear);

      return () => {
        globalEventsInstalled = false;
        window.removeEventListener('omnimux:add-to-conversation', handleAdd);
        window.removeEventListener('omnimux:remove-from-conversation', handleRemove);
        window.removeEventListener('omnimux:clear-conversation-attachments', handleClear);
      };
    },
  };
}

/**
 * 获取或初始化全局唯一的 AttachmentStore 单例
 */
export function getGlobalAttachmentStore() {
  if (typeof window !== 'undefined') {
    if (!window.__omnimuxAttachments) {
      const store = createAttachmentStore();
      window.__omnimuxAttachments = store;
      store.installGlobalEvents();
    }
    return window.__omnimuxAttachments;
  }
  return createAttachmentStore();
}
