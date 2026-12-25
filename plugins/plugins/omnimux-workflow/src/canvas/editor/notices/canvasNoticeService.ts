/**
 * Canvas notice service — 画板级统一通知的发布/订阅、去重、悬停暂停与作用域清理。
 *
 * 无 React 依赖；调度器可注入，node:test 用假时钟直接断言。
 * `list()` 返回内部数组的只读视图，引用只在变化时替换，
 * 可直接作为 useSyncExternalStore 的 getSnapshot。
 */

import {
  MAX_VISIBLE_NOTICES,
  NOTICE_DEFAULT_LEVEL,
  NOTICE_DEFAULT_TTL_MS,
  type CanvasNotice,
  type NoticeKind,
  type PublishNoticeInput,
} from './types.ts';

export interface NoticeScheduler {
  now: () => number;
  setTimeout: (callback: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
}

const defaultScheduler: NoticeScheduler = {
  now: () => Date.now(),
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle as Parameters<typeof clearTimeout>[0]),
};

export type NoticeListener = (notices: readonly CanvasNotice[]) => void;

export interface CanvasNoticeService {
  publish: (input: PublishNoticeInput) => string;
  dismiss: (id: string) => void;
  dismissKind: (kind: NoticeKind) => void;
  dismissScope: (scopeKey: string) => void;
  pause: (id: string) => void;
  resume: (id: string) => void;
  clear: () => void;
  list: () => readonly CanvasNotice[];
  subscribe: (listener: NoticeListener) => () => void;
  registerHost: () => () => void;
  hasMountedHost: () => boolean;
  setFallbackHostMount: (mountFn: (() => void) | null) => void;
}

interface TimerState {
  handle: unknown;
  startedAt: number;
  remainingMs: number;
  paused: boolean;
}

export function createCanvasNoticeService(scheduler: NoticeScheduler = defaultScheduler): CanvasNoticeService {
  let notices: CanvasNotice[] = [];
  let sequence = 0;
  let mountedHosts = 0;
  let mountFallbackHost: (() => void) | null = null;
  const listeners = new Set<NoticeListener>();
  const timers = new Map<string, TimerState>();

  const emit = (): void => {
    const snapshot = list();
    for (const listener of listeners) listener(snapshot);
  };

  const clearTimer = (id: string): void => {
    const state = timers.get(id);
    if (state?.handle !== undefined) {
      scheduler.clearTimeout(state.handle);
    }
    timers.delete(id);
  };

  const arm = (id: string, ttlMs: number): void => {
    clearTimer(id);
    if (!(ttlMs > 0)) return;
    const handle = scheduler.setTimeout(() => dismiss(id), ttlMs);
    timers.set(id, {
      handle,
      startedAt: scheduler.now(),
      remainingMs: ttlMs,
      paused: false,
    });
  };

  const enforceCapacity = (): void => {
    while (notices.length > MAX_VISIBLE_NOTICES) {
      const oldestTransientIdx = notices.findIndex((item) => item.ttlMs > 0);
      const evictIdx = oldestTransientIdx >= 0 ? oldestTransientIdx : 0;
      const evicted = notices[evictIdx];
      if (!evicted) break;
      clearTimer(evicted.id);
      notices = notices.filter((item) => item.id !== evicted.id);
    }
  };

  function dismiss(id: string): void {
    if (!notices.some((notice) => notice.id === id)) return;
    clearTimer(id);
    notices = notices.filter((notice) => notice.id !== id);
    emit();
  }

  function pause(id: string): void {
    const state = timers.get(id);
    if (!state || state.paused) return;
    const elapsed = Math.max(0, scheduler.now() - state.startedAt);
    const remainingMs = Math.max(200, state.remainingMs - elapsed);
    if (state.handle !== undefined) scheduler.clearTimeout(state.handle);
    timers.set(id, {
      handle: undefined,
      startedAt: scheduler.now(),
      remainingMs,
      paused: true,
    });
  }

  function resume(id: string): void {
    const state = timers.get(id);
    if (!state || !state.paused) return;
    const remainingMs = Math.max(200, state.remainingMs);
    const handle = scheduler.setTimeout(() => dismiss(id), remainingMs);
    timers.set(id, {
      handle,
      startedAt: scheduler.now(),
      remainingMs,
      paused: false,
    });
  }

  function publish(input: PublishNoticeInput): string {
    if (mountedHosts === 0 && mountFallbackHost) {
      mountFallbackHost();
    }
    const dedupeKey = input.dedupeKey ?? `${input.kind}:${input.message}`;
    const level = input.level ?? NOTICE_DEFAULT_LEVEL[input.kind];
    const ttlMs = input.ttlMs ?? (
      input.kind === 'toast' && (level === 'error' || level === 'warning')
        ? 4000
        : NOTICE_DEFAULT_TTL_MS[input.kind]
    );
    const existing = notices.find((notice) => notice.dedupeKey === dedupeKey);
    if (existing) {
      const existingTimer = timers.get(existing.id);
      notices = notices.map((notice) => (notice.id === existing.id
        ? {
            ...notice,
            kind: input.kind,
            level,
            message: input.message,
            createdAt: scheduler.now(),
            ttlMs,
            scopeKey: input.scopeKey,
            actions: input.actions,
            testId: input.testId,
            dismissible: input.dismissible,
          }
        : notice));
      if (existingTimer?.paused && ttlMs > 0) {
        timers.set(existing.id, {
          handle: undefined,
          startedAt: scheduler.now(),
          remainingMs: ttlMs,
          paused: true,
        });
      } else {
        arm(existing.id, ttlMs);
      }
      emit();
      return existing.id;
    }
    const notice: CanvasNotice = {
      id: `notice-${++sequence}`,
      kind: input.kind,
      level,
      message: input.message,
      createdAt: scheduler.now(),
      ttlMs,
      dedupeKey,
      ...(input.scopeKey !== undefined ? { scopeKey: input.scopeKey } : {}),
      ...(input.actions !== undefined ? { actions: input.actions } : {}),
      ...(input.testId !== undefined ? { testId: input.testId } : {}),
      ...(input.dismissible !== undefined ? { dismissible: input.dismissible } : {}),
    };
    notices = [...notices, notice];
    enforceCapacity();
    if (notices.some((item) => item.id === notice.id)) {
      arm(notice.id, ttlMs);
    }
    emit();
    return notice.id;
  }

  function dismissKind(kind: NoticeKind): void {
    const ids = notices.filter((notice) => notice.kind === kind).map((notice) => notice.id);
    if (ids.length === 0) return;
    for (const id of ids) clearTimer(id);
    const idSet = new Set(ids);
    notices = notices.filter((notice) => !idSet.has(notice.id));
    emit();
  }

  function dismissScope(scopeKey: string): void {
    const ids = notices.filter((notice) => notice.scopeKey === scopeKey).map((notice) => notice.id);
    if (ids.length === 0) return;
    for (const id of ids) clearTimer(id);
    const idSet = new Set(ids);
    notices = notices.filter((notice) => !idSet.has(notice.id));
    emit();
  }

  function clear(): void {
    if (notices.length === 0 && timers.size === 0) return;
    for (const id of [...timers.keys()]) clearTimer(id);
    notices = [];
    emit();
  }

  function list(): readonly CanvasNotice[] {
    return notices;
  }

  function subscribe(listener: NoticeListener): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  function registerHost(): () => void {
    mountedHosts += 1;
    emit();
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      mountedHosts = Math.max(0, mountedHosts - 1);
      emit();
    };
  }

  function hasMountedHost(): boolean {
    return mountedHosts > 0;
  }

  function setFallbackHostMount(mountFn: (() => void) | null): void {
    mountFallbackHost = mountFn;
  }

  return {
    publish,
    dismiss,
    dismissKind,
    dismissScope,
    pause,
    resume,
    clear,
    list,
    subscribe,
    registerHost,
    hasMountedHost,
    setFallbackHostMount,
  };
}

/** 画板共享实例：ConfigPanel / CanvasEditor / App / toast 统一同源。 */
export const canvasNoticeService: CanvasNoticeService = createCanvasNoticeService();
