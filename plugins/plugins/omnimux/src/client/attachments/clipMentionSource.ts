/**
 * @ 菜单里的「剪辑时间轴」实体数据源（P3-B）。
 *
 * 仅当当前会话关联就绪的 Clip 编辑器时返回时间轴指针（选区、出入点、播放头）与实体
 * （片段、素材、轨道、标记）；无活跃 Clip 编辑器时返回空列表。
 * 写进用户气泡的仅保留可读短名，结构化 ID 与时间戳经冻结指针信封送达模型。
 */

const SOURCE_NAME = 'clip';

export interface ParsedClipMention {
  kind: 'selection' | 'range' | 'playhead' | 'clip' | 'media' | 'track' | 'marker';
  id?: string;
}

export interface ClipMentionEntity {
  kind: 'clip' | 'media' | 'track' | 'marker' | 'range' | 'playhead' | 'selection';
  label: string;
  id?: string;
  trackId?: string;
  mediaId?: string;
  startSec?: number;
  endSec?: number;
  timeSec?: number;
  inSec?: number;
  outSec?: number;
  clipIds?: string[];
}

export interface ClipMentionCatalog {
  projectId?: string;
  title?: string;
  revision?: number;
  playheadSec?: number;
  durationSec?: number;
  inOut?: { inSec: number; outSec: number };
  selectedClips?: Array<{ id: string; trackId?: string; name?: string; startSec: number; endSec: number }>;
  clips?: Array<{ id: string; name?: string; trackId?: string; trackName?: string; trackType?: string; kind?: string; startSec: number; endSec: number }>;
  media?: Array<{ id: string; name?: string; type?: string; durationSec?: number; missing?: boolean }>;
  tracks?: Array<{ id: string; name?: string; type?: string; index?: number; clipCount?: number }>;
  markers?: Array<{ id: string; label?: string; timeSec: number }>;
}

type Translator = (key: string) => string;

function tr(t: Translator | undefined, key: string, fallback: string): string {
  if (typeof t !== 'function') return fallback;
  const translated = t(key);
  return !translated || translated === key ? fallback : translated;
}

function fmtSec(seconds: unknown): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return '00:00.0';
  const rounded = Math.round(seconds * 10) / 10;
  return `${String(Math.floor(rounded / 60)).padStart(2, '0')}:${(rounded % 60).toFixed(1).padStart(4, '0')}`;
}

export function formatAtMentionText(label: string): string {
  const safe = String(label || '').replace(/["\r\n]+/g, ' ').replace(/\s+/g, ' ').trim() || '剪辑目标';
  return /\s/.test(safe) ? `@"${safe}"` : `@${safe}`;
}

export function clipMentionRef(kind: ParsedClipMention['kind'], id?: string): string {
  if (kind === 'selection' || kind === 'range' || kind === 'playhead') {
    return `clip:${kind}`;
  }
  return `clip:${kind}:${id ?? ''}`;
}

export function parseClipMention(ref: unknown): ParsedClipMention | null {
  if (typeof ref !== 'string' || !ref.startsWith('clip:')) return null;
  const rest = ref.slice('clip:'.length);
  if (rest === 'selection' || rest === 'range' || rest === 'playhead') {
    return { kind: rest };
  }
  const sep = rest.indexOf(':');
  if (sep <= 0) return null;
  const kind = rest.slice(0, sep);
  const id = rest.slice(sep + 1);
  if (!id || (kind !== 'clip' && kind !== 'media' && kind !== 'track' && kind !== 'marker')) {
    return null;
  }
  return { kind, id };
}

function sanitizeLabelText(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  if (/[\\/]|(?:^|\s)[a-z]:/i.test(value) || /^(?:blob|data|file|javascript|https?):/i.test(value.trim())) {
    return fallback;
  }
  const clean = value.replace(/[|<>"\r\n]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
  return clean || fallback;
}

export function resolveClipMentionEntity(
  catalog: ClipMentionCatalog | null | undefined,
  ref: string,
  t?: Translator,
): ClipMentionEntity | null {
  const parsed = parseClipMention(ref);
  if (!parsed || !catalog || typeof catalog !== 'object') return null;

  if (parsed.kind === 'selection') {
    const selected = Array.isArray(catalog.selectedClips) ? catalog.selectedClips.slice(0, 3) : [];
    const label = tr(t, 'clipMention.selectionLabel', '当前选区');
    return {
      kind: 'selection',
      label,
      ...(selected.length ? { clipIds: selected.map((c) => c.id).filter(Boolean) } : {}),
    };
  }

  if (parsed.kind === 'range') {
    const inOut = catalog.inOut;
    if (!inOut || typeof inOut.inSec !== 'number' || typeof inOut.outSec !== 'number' || inOut.outSec <= inOut.inSec) {
      return null;
    }
    return {
      kind: 'range',
      label: tr(t, 'clipMention.rangeLabel', '出入点'),
      inSec: inOut.inSec,
      outSec: inOut.outSec,
    };
  }

  if (parsed.kind === 'playhead') {
    if (typeof catalog.playheadSec !== 'number' || !Number.isFinite(catalog.playheadSec) || catalog.playheadSec < 0) {
      return null;
    }
    return {
      kind: 'playhead',
      label: tr(t, 'clipMention.playheadLabel', '播放头'),
      timeSec: catalog.playheadSec,
    };
  }

  if (parsed.kind === 'clip') {
    const row = (catalog.clips || []).find((c) => c.id === parsed.id)
      || (catalog.selectedClips || []).find((c) => c.id === parsed.id);
    if (!row) return null;
    return {
      kind: 'clip',
      id: row.id,
      ...(row.trackId ? { trackId: row.trackId } : {}),
      label: sanitizeLabelText(row.name, row.id),
      startSec: row.startSec,
      endSec: row.endSec,
    };
  }

  if (parsed.kind === 'media') {
    const row = (catalog.media || []).find((m) => m.id === parsed.id);
    if (!row) return null;
    return {
      kind: 'media',
      id: row.id,
      label: sanitizeLabelText(row.name, row.id),
      ...(typeof row.durationSec === 'number' && Number.isFinite(row.durationSec)
        ? { startSec: 0, endSec: row.durationSec }
        : {}),
    };
  }

  if (parsed.kind === 'track') {
    const row = (catalog.tracks || []).find((track) => track.id === parsed.id);
    if (!row) return null;
    return {
      kind: 'track',
      id: row.id,
      label: sanitizeLabelText(row.name, row.id),
    };
  }

  if (parsed.kind === 'marker') {
    const row = (catalog.markers || []).find((marker) => marker.id === parsed.id);
    if (!row) return null;
    return {
      kind: 'marker',
      id: row.id,
      label: sanitizeLabelText(row.label, row.id),
      timeSec: row.timeSec,
    };
  }

  return null;
}

const TRACK_TYPE_LABELS: Record<string, [string, string]> = {
  video: ['clipMention.trackVideo', '视频轨'],
  audio: ['clipMention.trackAudio', '音频轨'],
  graphics: ['clipMention.trackGraphics', '图形轨'],
  text: ['clipMention.trackText', '文字轨'],
  caption: ['clipMention.trackCaption', '字幕轨'],
  subtitle: ['clipMention.trackCaption', '字幕轨'],
};

const MEDIA_TYPE_LABELS: Record<string, [string, string]> = {
  video: ['clipMention.mediaVideo', '视频素材'],
  image: ['clipMention.mediaImage', '图片素材'],
  audio: ['clipMention.mediaAudio', '音频素材'],
};

interface CandidateRow {
  name: string;
  description: string;
  section: string;
  value: string;
  searchKeywords: string;
}

export function clipMentionCandidates(
  catalog: ClipMentionCatalog | null | undefined,
  query: string,
  t?: Translator,
): Array<{ name: string; description: string; section: string; value: string }> {
  if (!catalog || typeof catalog !== 'object') return [];
  const rows: CandidateRow[] = [];
  const pointerSection = tr(t, 'clipMention.sectionPointers', '剪辑指针');
  const clipSection = tr(t, 'clipMention.sectionClips', '时间轴片段');
  const mediaSection = tr(t, 'clipMention.sectionMedia', '工程素材');
  const trackSection = tr(t, 'clipMention.sectionTracks', '时间轴轨道');
  const markerSection = tr(t, 'clipMention.sectionMarkers', '时间轴标记');

  if (Array.isArray(catalog.selectedClips) && catalog.selectedClips.length > 0) {
    const label = tr(t, 'clipMention.selectionLabel', '当前选区');
    const unit = tr(t, 'clipMention.clipCountUnit', '{count} 个片段').replace('{count}', String(catalog.selectedClips.length));
    rows.push({
      name: label,
      description: unit,
      section: pointerSection,
      value: clipMentionRef('selection'),
      searchKeywords: `${label} selection selected clips 选区`,
    });
  }

  if (catalog.inOut && typeof catalog.inOut.inSec === 'number' && typeof catalog.inOut.outSec === 'number'
    && catalog.inOut.outSec > catalog.inOut.inSec) {
    const label = tr(t, 'clipMention.rangeLabel', '出入点');
    rows.push({
      name: label,
      description: `${fmtSec(catalog.inOut.inSec)}–${fmtSec(catalog.inOut.outSec)}`,
      section: pointerSection,
      value: clipMentionRef('range'),
      searchKeywords: `${label} range in out loop 入出点`,
    });
  }

  if (typeof catalog.playheadSec === 'number' && Number.isFinite(catalog.playheadSec) && catalog.playheadSec >= 0) {
    const label = tr(t, 'clipMention.playheadLabel', '播放头');
    rows.push({
      name: label,
      description: fmtSec(catalog.playheadSec),
      section: pointerSection,
      value: clipMentionRef('playhead'),
      searchKeywords: `${label} playhead cursor 时间指针`,
    });
  }

  for (const clip of (catalog.clips || []).slice(0, 24)) {
    const label = sanitizeLabelText(clip.name, clip.id);
    const trackPart = clip.trackName ? `${sanitizeLabelText(clip.trackName, '')} ` : '';
    const desc = `${trackPart}${fmtSec(clip.startSec)}–${fmtSec(clip.endSec)}`.trim();
    rows.push({
      name: label,
      description: desc,
      section: clipSection,
      value: clipMentionRef('clip', clip.id),
      searchKeywords: `${label} ${desc} clip 片段`,
    });
  }

  for (const item of (catalog.media || []).slice(0, 12)) {
    const label = sanitizeLabelText(item.name, item.id);
    const pair = MEDIA_TYPE_LABELS[item.type || ''] || ['clipMention.mediaGeneric', '素材'];
    const kindText = tr(t, pair[0], pair[1]);
    const durText = typeof item.durationSec === 'number' && Number.isFinite(item.durationSec)
      ? ` ${item.durationSec.toFixed(1)}s`
      : '';
    rows.push({
      name: label,
      description: `${kindText}${durText}`,
      section: mediaSection,
      value: clipMentionRef('media', item.id),
      searchKeywords: `${label} ${kindText} media asset 素材`,
    });
  }

  for (const track of (catalog.tracks || []).slice(0, 8)) {
    const label = sanitizeLabelText(track.name, track.id);
    const pair = TRACK_TYPE_LABELS[track.type || ''] || ['clipMention.trackGeneric', '轨道'];
    const typeText = tr(t, pair[0], pair[1]);
    rows.push({
      name: label,
      description: typeText,
      section: trackSection,
      value: clipMentionRef('track', track.id),
      searchKeywords: `${label} ${typeText} track 轨道`,
    });
  }

  for (const marker of (catalog.markers || []).slice(0, 12)) {
    const label = sanitizeLabelText(marker.label, marker.id);
    const timeText = fmtSec(marker.timeSec);
    rows.push({
      name: label,
      description: timeText,
      section: markerSection,
      value: clipMentionRef('marker', marker.id),
      searchKeywords: `${label} ${timeText} marker 标记`,
    });
  }

  const needle = (query || '').trim().toLowerCase();
  return rows
    .filter((row) => !needle || `${row.name} ${row.description} ${row.searchKeywords}`.toLowerCase().includes(needle))
    .map(({ name, description, section, value }) => ({ name, description, section, value }));
}

export function serializeClipMention(
  catalog: ClipMentionCatalog | null | undefined,
  ref: string,
  t?: Translator,
): { text: string; entity: ClipMentionEntity | null } {
  const entity = resolveClipMentionEntity(catalog, ref, t);
  if (!entity) {
    const parsed = parseClipMention(ref);
    const fallback = parsed?.kind === 'selection'
      ? tr(t, 'clipMention.selectionLabel', '当前选区')
      : parsed?.kind === 'range'
        ? tr(t, 'clipMention.rangeLabel', '出入点')
        : parsed?.kind === 'playhead'
          ? tr(t, 'clipMention.playheadLabel', '播放头')
          : ref;
    return { text: parsed ? formatAtMentionText(fallback) : ref, entity: null };
  }
  return { text: formatAtMentionText(entity.label), entity };
}

function readCatalogForSession(workbench: any, sessionId?: string): ClipMentionCatalog | null {
  const wb = workbench || (typeof window !== 'undefined' ? (window as any).__omnimuxWorkbench : undefined);
  if (!wb?.getClipMentionCatalog) return null;
  const targetSession = sessionId || wb.getCurrentSessionId?.() || '';
  if (!targetSession || targetSession === 'default') return null;
  return wb.getClipMentionCatalog(targetSession) ?? null;
}

export function createClipMentionSource({
  workbench,
  clipComposer,
  t,
}: {
  workbench?: any;
  clipComposer?: { recordSerializedMention?: (sessionId: string, entity: ClipMentionEntity) => void };
  t?: Translator;
} = {}) {
  return {
    trigger: '@' as const,
    name: SOURCE_NAME,
    // 排在已加入素材（-10）与官方文件（0）之前，仅当会话存在就绪 Clip 编辑器时出现。
    order: -15,
    showGroupTitle: false,
    candidates(session: { sessionId?: string }, req: { query?: string }) {
      const catalog = readCatalogForSession(workbench, session?.sessionId);
      return Promise.resolve(clipMentionCandidates(catalog, req?.query || '', t));
    },
    lexicon(session: { sessionId?: string }) {
      const catalog = readCatalogForSession(workbench, session?.sessionId);
      if (!catalog) return [];
      const names = [
        ...(catalog.clips || []).map((c) => sanitizeLabelText(c.name, '')).filter(Boolean),
        ...(catalog.media || []).map((m) => sanitizeLabelText(m.name, '')).filter(Boolean),
        ...(catalog.tracks || []).map((track) => sanitizeLabelText(track.name, '')).filter(Boolean),
        ...(catalog.markers || []).map((marker) => sanitizeLabelText(marker.label, '')).filter(Boolean),
      ];
      return names;
    },
    subscribeLexicon(_session: unknown, listener: () => void) {
      const wb = workbench || (typeof window !== 'undefined' ? (window as any).__omnimuxWorkbench : undefined);
      if (typeof wb?.subscribeClipMentionCatalog === 'function') {
        return wb.subscribeClipMentionCatalog(listener);
      }
      return () => {};
    },
    onPick(pick: { candidate?: { value?: string; name?: string }; session?: { sessionId?: string } }) {
      const ref = pick?.candidate?.value || '';
      const parsed = parseClipMention(ref);
      if (!parsed) return undefined;
      const catalog = readCatalogForSession(workbench, pick?.session?.sessionId);
      const resolved = resolveClipMentionEntity(catalog, ref, t);
      const label = resolved?.label || pick?.candidate?.name || '剪辑目标';
      return {
        insert: {
          source: SOURCE_NAME,
          ref,
          label,
          appearance: 'file' as const,
          clipboardText: formatAtMentionText(label),
        },
      };
    },
    codec: {
      clipboardText(ref: string) {
        const parsed = parseClipMention(ref);
        if (!parsed) return ref;
        const catalog = readCatalogForSession(workbench);
        const resolved = resolveClipMentionEntity(catalog, ref, t);
        return formatAtMentionText(resolved?.label || parsed.id || parsed.kind);
      },
      serialize(ref: string, signal?: AbortSignal, sessionId?: string) {
        if (signal?.aborted) return Promise.reject(new Error('引用序列化已取消'));
        const wb = workbench || (typeof window !== 'undefined' ? (window as any).__omnimuxWorkbench : undefined);
        const target = sessionId || wb?.getCurrentSessionId?.() || '';
        const catalog = readCatalogForSession(wb, target);
        const { text, entity } = serializeClipMention(catalog, ref, t);
        if (entity && target && typeof clipComposer?.recordSerializedMention === 'function') {
          clipComposer.recordSerializedMention(target, entity);
        }
        return Promise.resolve(text);
      },
    },
  };
}

export function registerClipMentionSource(
  ctx: any,
  deps: { workbench?: any; clipComposer?: any; t?: Translator } = {},
): (() => void) | undefined {
  if (!ctx) return undefined;
  let activeUnregister: (() => void) | undefined;
  let registered = false;

  const tryRegister = (inputTriggers: any): (() => void) | undefined => {
    if (registered) return undefined;
    if (!inputTriggers || typeof inputTriggers.registerSource !== 'function') return undefined;
    const sources = inputTriggers.live?.sources;
    if (Array.isArray(sources) && sources.some((item: any) => item?.trigger === '@' && item?.name === SOURCE_NAME)) {
      registered = true;
      return undefined;
    }
    try {
      const unregister = inputTriggers.registerSource(createClipMentionSource(deps));
      registered = true;
      activeUnregister = unregister;
      return unregister;
    } catch (err) {
      console.warn('[omnimux] registerSource("clip") failed:', err);
      return undefined;
    }
  };

  if (typeof ctx.get === 'function') {
    const direct = ctx.get('inputTriggers');
    if (direct) {
      const unregister = tryRegister(direct);
      if (unregister && typeof ctx.effect === 'function') {
        ctx.effect(() => unregister, 'omnimux: clip mention source');
      }
    }
  }

  if (typeof ctx.inject === 'function') {
    ctx.inject(['inputTriggers'], (inner: any) => {
      const unregister = tryRegister(inner.inputTriggers);
      if (unregister && typeof inner.effect === 'function') {
        inner.effect(() => unregister, 'omnimux: clip mention source');
      }
    });
  }

  return () => {
    if (activeUnregister) {
      activeUnregister();
      activeUnregister = undefined;
    }
  };
}
