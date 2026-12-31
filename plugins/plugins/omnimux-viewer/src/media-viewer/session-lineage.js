import { useEffect, useMemo, useState } from 'react';

export const GENERATION_TOOL_NAMES = new Set([
  'omnimux_image_submit',
  'omnimux_video_submit',
  'omnimux_audio_submit',
  'image_generate',
  'video_generate',
  'image_edit',
]);

/**
 * Extract lowercase filename from a path, URL, or query string (?path= / ?file= / ?target=).
 * @param {unknown} raw
 * @returns {string}
 */
export function extractMediaBasename(raw) {
  if (typeof raw !== 'string') return '';
  let trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith('data:') || trimmed.startsWith('blob:')) return '';
  trimmed = trimmed.replace(/^file:(?!\/)/i, '').trim();
  if (!trimmed) return '';
  const qMatch = trimmed.match(/[?&](?:path|file|target)=([^&#]+)/i);
  if (qMatch && qMatch[1]) {
    try {
      const decoded = decodeURIComponent(qMatch[1]);
      const base = decoded.split(/[\\/]/).pop();
      if (base) return base.toLowerCase();
    } catch {
      // ignore malformed URI sequence
    }
  }
  const clean = trimmed.split('?')[0].split('#')[0];
  const base = clean.split(/[\\/]/).pop();
  return base ? base.toLowerCase() : '';
}

/**
 * Strip query/hash for stable URL key matching while preserving pathname.
 * @param {unknown} raw
 * @returns {string}
 */
export function normalizeLookupUrl(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('data:') || trimmed.startsWith('blob:')) return trimmed;
  return trimmed.split('?')[0].split('#')[0];
}

function inferToolMediaKind(toolName, args = {}, result = {}) {
  const op = String(args.operation || result.operation || '').toLowerCase();
  if (toolName === 'omnimux_video_submit' || toolName === 'video_generate' || op.includes('video') || op.includes('frame')) {
    return 'video';
  }
  if (toolName === 'omnimux_audio_submit') return 'audio';
  return 'image';
}

function defaultRoleLabel(role, operation) {
  if (role === 'first_frame') return '首帧';
  if (role === 'last_frame') return '尾帧';
  if (role === 'audio' || role === 'audioTrack') return '音频参考';
  if (role === 'subject') return '主体参考';
  if (operation === 'first_frame' || operation === 'first_last_frame') return '首帧';
  return '参考图';
}

/**
 * Normalize input references from tool call arguments or MediaViewer request payloads.
 * Never fabricates references when none were recorded.
 *
 * @param {unknown} rawArgsOrReq
 * @returns {Array<{ role: string, label: string, type: string, url: string, pathOrUrl: string, filename: string }>}
 */
export function normalizeReferenceEntries(rawArgsOrReq) {
  if (!rawArgsOrReq || typeof rawArgsOrReq !== 'object') return [];
  const obj = /** @type {Record<string, any>} */ (rawArgsOrReq);
  const operation = typeof obj.operation === 'string' ? obj.operation : '';
  const result = [];
  const seen = new Set();

  const pushRef = (entry) => {
    const rawUrl = typeof entry.url === 'string' ? entry.url.trim()
      : (typeof entry.pathOrUrl === 'string' ? entry.pathOrUrl.trim() : '');
    const label = String(entry.label || entry.title || entry.name || entry.filename || defaultRoleLabel(entry.role, operation)).trim();
    const role = String(entry.role || entry.targetSlot || entry.slot || 'reference').trim();
    const filename = String(entry.filename || extractMediaBasename(rawUrl) || '').trim();
    const type = String(entry.type || (role === 'audio' || role === 'audioTrack' ? 'audio' : 'image')).trim();
    const dedupeKey = `${role}:${rawUrl || filename || label}`;
    if (!rawUrl && !filename && !entry.strippedInline && !label) return;
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);
    result.push({
      role,
      label: label || defaultRoleLabel(role, operation),
      type,
      url: rawUrl,
      pathOrUrl: rawUrl,
      filename,
    });
  };

  if (Array.isArray(obj.references)) {
    for (const ref of obj.references) {
      if (!ref || typeof ref !== 'object') continue;
      const hasInlineStripped = !ref.url && !ref.pathOrUrl && Boolean(ref.role || ref.label || ref.filename || ref.name || ref.title);
      pushRef({ ...ref, strippedInline: hasInlineStripped });
    }
  }
  if (Array.isArray(obj.images)) {
    for (const entry of obj.images) {
      if (typeof entry === 'string' && entry.trim()) {
        pushRef({
          role: operation === 'first_frame' || operation === 'first_last_frame' ? 'first_frame' : 'reference',
          label: defaultRoleLabel('', operation),
          type: 'image',
          url: entry.trim(),
        });
      } else if (entry && typeof entry === 'object') {
        pushRef({ type: 'image', ...entry });
      }
    }
  }
  if (typeof obj.image === 'string' && obj.image.trim()) {
    pushRef({
      role: operation === 'first_frame' || operation === 'first_last_frame' ? 'first_frame' : 'reference',
      label: defaultRoleLabel('', operation),
      type: 'image',
      url: obj.image.trim(),
    });
  }
  if (typeof obj.image_tail === 'string' && obj.image_tail.trim()) {
    pushRef({
      role: 'last_frame',
      label: '尾帧',
      type: 'image',
      url: obj.image_tail.trim(),
    });
  }
  if (typeof obj.audio === 'string' && obj.audio.trim()) {
    pushRef({ role: 'audio', label: '音频参考', type: 'audio', url: obj.audio.trim() });
  }
  if (obj.audioTrack && typeof obj.audioTrack === 'object' && typeof obj.audioTrack.pathOrUrl === 'string' && obj.audioTrack.pathOrUrl.trim()) {
    pushRef({
      role: obj.audioTrack.role || 'audio',
      label: '音频轨',
      type: obj.audioTrack.type || 'audio',
      url: obj.audioTrack.pathOrUrl.trim(),
    });
  }

  return result;
}

function parseToolArguments(raw) {
  if (!raw) return {};
  if (typeof raw === 'object') return raw;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }
  return {};
}

function extractResultOutputs(content) {
  const outputs = {
    urls: /** @type {string[]} */ ([]),
    paths: /** @type {string[]} */ ([]),
    taskRefs: /** @type {string[]} */ ([]),
    attachmentIds: /** @type {string[]} */ ([]),
    model: '',
    operation: '',
    duration: undefined,
  };
  for (const block of content || []) {
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'image' && typeof block.attachment?.attachmentId === 'string') {
      outputs.attachmentIds.push(block.attachment.attachmentId);
    }
    if (block.type !== 'text' || typeof block.text !== 'string') continue;
    const savedMatch = block.text.match(
      /^Saved video to ((?:\/|[A-Za-z]:[\\/])[^\r\n\0]+\.mp4)(?: \((\d+(?:\.\d+)?)s\))?/
    );
    if (savedMatch) {
      outputs.paths.push(savedMatch[1]);
      if (savedMatch[2]) outputs.duration = Number(savedMatch[2]);
    }
    const tempUrlMatch = block.text.match(/Temporary provider URL \(expires soon\):\s*(https?:\/\/\S+)/);
    if (tempUrlMatch) {
      outputs.urls.push(tempUrlMatch[1]);
    }
    try {
      const parsed = JSON.parse(block.text);
      if (parsed && typeof parsed === 'object') {
        if (typeof parsed.url === 'string' && parsed.url.trim()) outputs.urls.push(parsed.url.trim());
        if (typeof parsed.dest === 'string' && parsed.dest.trim()) outputs.paths.push(parsed.dest.trim());
        if (typeof parsed.taskRef === 'string' && parsed.taskRef.trim()) outputs.taskRefs.push(parsed.taskRef.trim());
        if (typeof parsed.taskId === 'string' && parsed.taskId.trim()) outputs.taskRefs.push(parsed.taskId.trim());
        if (typeof parsed.model === 'string' && parsed.model.trim()) outputs.model = parsed.model.trim();
        if (typeof parsed.operation === 'string' && parsed.operation.trim()) outputs.operation = parsed.operation.trim();
      }
    } catch {
      // plain text output
    }
  }
  return outputs;
}

/**
 * Index tool/call + tool/result records from DSH session eventSource entries.
 * Only keeps genuine recorded metadata; never synthesizes defaults.
 *
 * @param {unknown[]} entries
 */
export function indexSessionEventEntries(entries) {
  const index = {
    byCallId: new Map(),
    byTaskRef: new Map(),
    byUrl: new Map(),
    byFilename: new Map(),
    byAttachmentId: new Map(),
    byTurn: new Map(),
  };
  if (!Array.isArray(entries) || entries.length === 0) return index;

  for (const row of entries) {
    const ev = row && typeof row === 'object' && row.type === 'event' ? row.event : row;
    if (!ev || typeof ev !== 'object') continue;
    if (ev.type === 'tool/call' && ev.data) {
      const data = ev.data;
      const toolName = String(data.name || '');
      if (!GENERATION_TOOL_NAMES.has(toolName)) continue;
      const args = parseToolArguments(data.arguments ?? data.input ?? data.args);
      const record = {
        callId: data.callId || '',
        toolName,
        kind: inferToolMediaKind(toolName, args),
        turn: data.turn ?? null,
        messageId: data.messageId ?? undefined,
        timestamp: typeof data.timestamp === 'number' ? data.timestamp : undefined,
        prompt: typeof args.prompt === 'string' ? args.prompt.trim() : '',
        model: typeof args.model === 'string' ? args.model.trim() : '',
        operation: typeof args.operation === 'string' ? args.operation.trim() : '',
        aspectRatio: typeof args.aspectRatio === 'string' ? args.aspectRatio.trim() : '',
        resolution: typeof args.resolution === 'string' ? args.resolution.trim() : '',
        quality: typeof args.quality === 'string' ? args.quality.trim() : '',
        background: typeof args.background === 'string' ? args.background.trim() : '',
        outputFormat: typeof (args.outputFormat ?? args.output_format) === 'string' ? String(args.outputFormat ?? args.output_format).trim() : '',
        duration: args.duration !== undefined && args.duration !== null && args.duration !== '' ? args.duration : undefined,
        sound: typeof args.sound === 'boolean' ? args.sound : undefined,
        references: normalizeReferenceEntries(args),
        dest: typeof args.dest === 'string' ? args.dest.trim() : '',
        taskRef: typeof args.task_ref === 'string' ? args.task_ref.trim()
          : (typeof args.taskRef === 'string' ? args.taskRef.trim() : (typeof args.task_id === 'string' ? args.task_id.trim() : '')),
      };
      if (record.callId) index.byCallId.set(record.callId, record);
      if (record.taskRef) index.byTaskRef.set(record.taskRef, record);
      if (record.dest) {
        const destName = extractMediaBasename(record.dest);
        if (destName) index.byFilename.set(destName, record);
      }
      if (record.turn !== null && record.turn !== undefined) {
        const turnKey = String(record.turn);
        const list = index.byTurn.get(turnKey) || [];
        list.push(record);
        index.byTurn.set(turnKey, list);
      }
    }
  }

  for (const row of entries) {
    const ev = row && typeof row === 'object' && row.type === 'event' ? row.event : row;
    if (!ev || typeof ev !== 'object' || ev.type !== 'tool/result' || !ev.data) continue;
    const msg = ev.data.message;
    const callId = msg?.source?.callId;
    if (!callId || !index.byCallId.has(callId)) continue;
    const record = index.byCallId.get(callId);
    if (msg?.id && !record.messageId) record.messageId = msg.id;
    const block = Array.isArray(msg?.content)
      ? msg.content.find((b) => b?.type === 'tool-result' || b?.type === 'text' || b?.type === 'image')
      : null;
    const contentBlocks = block?.type === 'tool-result' && Array.isArray(block.content)
      ? block.content
      : (Array.isArray(msg?.content) ? msg.content : []);
    const outputs = extractResultOutputs(contentBlocks);
    if (outputs.model && !record.model) record.model = outputs.model;
    if (outputs.operation && !record.operation) record.operation = outputs.operation;
    if (outputs.duration !== undefined && record.duration === undefined) record.duration = outputs.duration;
    for (const ref of outputs.taskRefs) {
      if (!record.taskRef) record.taskRef = ref;
      index.byTaskRef.set(ref, record);
    }
    for (const url of outputs.urls) {
      const norm = normalizeLookupUrl(url);
      if (norm) index.byUrl.set(norm, record);
      const base = extractMediaBasename(url);
      if (base) index.byFilename.set(base, record);
    }
    for (const p of outputs.paths) {
      const base = extractMediaBasename(p);
      if (base) index.byFilename.set(base, record);
    }
    for (const attId of outputs.attachmentIds) {
      index.byAttachmentId.set(attId, record);
    }
  }

  return index;
}

/**
 * Merge item metadata (`request` / `prompt` / `lineage`) and session event index record
 * into a unified lineage object. Missing fields remain empty (never fabricated).
 *
 * @param {Record<string, any> | null | undefined} item
 * @param {ReturnType<typeof indexSessionEventEntries> | null | undefined} sessionIndex
 */
export function resolveMediaLineage(item, sessionIndex) {
  if (!item || typeof item !== 'object') {
    return {
      prompt: '',
      model: '',
      operation: '',
      aspectRatio: '',
      resolution: '',
      quality: '',
      background: '',
      outputFormat: '',
      duration: undefined,
      sound: undefined,
      references: [],
      source: '',
      turn: undefined,
      messageId: undefined,
      callId: undefined,
      taskRef: undefined,
      timestamp: undefined,
    };
  }

  let matched = null;
  if (sessionIndex) {
    const callId = item.callId || item.lineage?.callId;
    const taskRef = item.taskRef || item.lineage?.taskRef;
    const normUrl = normalizeLookupUrl(item.url);
    const filename = (item.filename || extractMediaBasename(item.url) || extractMediaBasename(item.canonicalKey)).toLowerCase();
    const attId = item.attachment?.attachmentId;
    if (callId && sessionIndex.byCallId?.has(callId)) {
      matched = sessionIndex.byCallId.get(callId);
    } else if (taskRef && sessionIndex.byTaskRef?.has(taskRef)) {
      matched = sessionIndex.byTaskRef.get(taskRef);
    } else if (normUrl && sessionIndex.byUrl?.has(normUrl)) {
      matched = sessionIndex.byUrl.get(normUrl);
    } else if (filename && sessionIndex.byFilename?.has(filename)) {
      matched = sessionIndex.byFilename.get(filename);
    } else if (attId && sessionIndex.byAttachmentId?.has(attId)) {
      matched = sessionIndex.byAttachmentId.get(attId);
    } else if (item.turn !== undefined && item.turn !== null && sessionIndex.byTurn?.has(String(item.turn))) {
      const turnRecords = sessionIndex.byTurn.get(String(item.turn));
      const sameKind = turnRecords.filter((r) => !item.type || r.kind === item.type);
      if (sameKind.length === 1) {
        matched = sameKind[0];
      } else if (turnRecords.length === 1) {
        matched = turnRecords[0];
      }
    }
  }

  const req = item.request && typeof item.request === 'object' ? item.request : {};
  const explicitLineage = item.lineage && typeof item.lineage === 'object' ? item.lineage : {};

  const prompt = String(
    explicitLineage.prompt || matched?.prompt || req.prompt || item.prompt || ''
  ).trim();
  const model = String(explicitLineage.model || matched?.model || req.model || '').trim();
  const operation = String(explicitLineage.operation || matched?.operation || req.operation || '').trim();
  // Only expose aspectRatio when backed by an actual request/tool/lineage record (not store's implicit 1:1 default).
  const aspectRatio = String(explicitLineage.aspectRatio || matched?.aspectRatio || req.aspectRatio || '').trim();
  const resolution = String(explicitLineage.resolution || matched?.resolution || req.resolution || '').trim();
  const quality = String(explicitLineage.quality || matched?.quality || req.quality || '').trim();
  const background = String(explicitLineage.background || matched?.background || req.background || '').trim();
  const outputFormat = String(explicitLineage.outputFormat || matched?.outputFormat || req.outputFormat || '').trim();
  const duration = explicitLineage.duration ?? matched?.duration ?? req.duration ?? (item.duration || undefined);
  const sound = explicitLineage.sound ?? matched?.sound ?? req.sound;

  const reqRefs = normalizeReferenceEntries(req);
  const storedRefs = Array.isArray(explicitLineage.references) ? explicitLineage.references : [];
  const matchedRefs = Array.isArray(matched?.references) ? matched.references : [];
  const references = storedRefs.length > 0
    ? storedRefs
    : (reqRefs.length > 0 ? reqRefs : matchedRefs);

  return {
    prompt,
    model,
    operation,
    aspectRatio,
    resolution,
    quality,
    background,
    outputFormat,
    duration,
    sound,
    references,
    source: item.source || explicitLineage.source || (matched ? 'chat' : ''),
    turn: item.turn ?? explicitLineage.turn ?? matched?.turn,
    messageId: item.messageId ?? explicitLineage.messageId ?? matched?.messageId,
    callId: explicitLineage.callId ?? matched?.callId,
    taskRef: item.taskRef ?? explicitLineage.taskRef ?? matched?.taskRef,
    timestamp: item.timestamp ?? explicitLineage.timestamp ?? matched?.timestamp,
  };
}

/**
 * Subscribe to the active session's eventSource to derive real tool call lineage.
 * Gracefully degrades to an empty index when sessions binding is unavailable.
 */
export function useSessionMediaLineage(sessions, sessionId) {
  const [revision, setRevision] = useState(0);
  const binding = sessionId && typeof sessions?.binding === 'function' ? sessions.binding(sessionId) : null;
  const eventSource = binding?.eventSource ?? null;

  useEffect(() => {
    if (!eventSource || typeof eventSource.subscribe !== 'function') return undefined;
    const stop = eventSource.subscribe(() => {
      setRevision((r) => r + 1);
    });
    return () => {
      if (typeof stop === 'function') stop();
    };
  }, [eventSource]);

  return useMemo(() => {
    const entries = eventSource?.getSnapshot?.()?.entries;
    return indexSessionEventEntries(Array.isArray(entries) ? entries : []);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [eventSource, revision]);
}
