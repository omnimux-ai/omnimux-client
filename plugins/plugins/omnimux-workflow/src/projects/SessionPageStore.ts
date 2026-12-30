/**
 * SessionPageStore — Host-side source of truth for «which creation page is a
 * specific session currently bound to».
 *
 * Storage lives under `$DSH_HOME/omnimux/workflow/session-pages.json` (never
 * inside `<projectRoot>/.omnimux/project.json`) so project folders remain clean
 * and portable while sessions stay isolated across restarts.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { ProjectRecord } from './ProjectStore.ts';
import type { ProjectPage } from './schema.ts';

export const SESSION_PAGE_STORE_VERSION = 1 as const;
export const MAX_SESSION_BINDINGS = 500;
const MAX_SESSION_ID_LENGTH = 160;
const CONTROL_OR_SPACE_RE = /[\s\u0000-\u001f\u007f]/;

export interface SessionPageBinding {
  sessionId: string;
  projectId: string | null;
  projectPath: string | null;
  pageId: string;
  canvasWorkspaceId: string;
  updatedAt: string;
}

export interface SetSessionPageInput {
  sessionId: string;
  projectId?: string | null;
  projectPath?: string | null;
  pageId: string;
  canvasWorkspaceId: string;
}

export interface ResolveProjectPageResult {
  page: ProjectPage | null;
  source: 'session' | 'project-default';
  binding: SessionPageBinding | null;
}

export interface SessionPageStore {
  get(sessionId: string | undefined | null): SessionPageBinding | null;
  set(input: SetSessionPageInput): SessionPageBinding;
  delete(sessionId: string | undefined | null): boolean;
  removeByCanvasWorkspaceId(canvasWorkspaceId: string | undefined | null): number;
  listSessionsForCanvas(
    canvasWorkspaceId: string | undefined | null,
    opts?: { excludeSessionId?: string | null },
  ): SessionPageBinding[];
  listSessionsForProject(projectId: string | undefined | null): SessionPageBinding[];
  resolveForProject(
    sessionId: string | undefined | null,
    project: ProjectRecord,
  ): ResolveProjectPageResult;
  flush(): Promise<void>;
}

/** Validate and normalize a DSH session ID eligible for page binding. */
export function isValidSessionBindingId(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === 'default' || trimmed.length > MAX_SESSION_ID_LENGTH) return false;
  if (CONTROL_OR_SPACE_RE.test(trimmed)) return false;
  return true;
}

function normalizeSessionId(raw: unknown): string | null {
  if (!isValidSessionBindingId(raw)) return null;
  return raw.trim();
}

function normalizeOptionalString(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed ? trimmed : null;
}

function normalizeBinding(raw: unknown): SessionPageBinding | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const sessionId = normalizeSessionId(record.sessionId);
  const pageId = normalizeOptionalString(record.pageId);
  const canvasWorkspaceId = normalizeOptionalString(record.canvasWorkspaceId);
  if (!sessionId || !pageId || !canvasWorkspaceId) return null;
  const updatedAt = typeof record.updatedAt === 'string' && record.updatedAt.trim()
    ? record.updatedAt
    : new Date(0).toISOString();
  return {
    sessionId,
    projectId: normalizeOptionalString(record.projectId),
    projectPath: normalizeOptionalString(record.projectPath),
    pageId,
    canvasWorkspaceId,
    updatedAt,
  };
}

function timestampValue(iso: string): number {
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : 0;
}

function loadInitialBindings(filePath: string): Map<string, SessionPageBinding> {
  const map = new Map<string, SessionPageBinding>();
  if (!existsSync(filePath)) return map;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(filePath, 'utf8'));
  } catch (error) {
    console.warn(
      '[omnimux-workflow] failed to parse session-pages store; starting empty:',
      error instanceof Error ? error.message : String(error),
    );
    return map;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    console.warn('[omnimux-workflow] invalid session-pages store shape; starting empty');
    return map;
  }
  const envelope = parsed as { version?: unknown; bindings?: unknown };
  if (envelope.version !== SESSION_PAGE_STORE_VERSION || !envelope.bindings || typeof envelope.bindings !== 'object' || Array.isArray(envelope.bindings)) {
    console.warn('[omnimux-workflow] unsupported session-pages store version; starting empty');
    return map;
  }
  for (const [key, value] of Object.entries(envelope.bindings as Record<string, unknown>)) {
    const binding = normalizeBinding(value);
    if (!binding || binding.sessionId !== key) continue;
    map.set(binding.sessionId, binding);
  }
  return map;
}

export function createSessionPageStore(opts: {
  filePath: string;
  maxEntries?: number;
}): SessionPageStore {
  const filePath = opts.filePath;
  const maxEntries = typeof opts.maxEntries === 'number' && opts.maxEntries > 0
    ? Math.floor(opts.maxEntries)
    : MAX_SESSION_BINDINGS;

  const bindings = loadInitialBindings(filePath);
  let writeScheduled = false;
  let writeTail: Promise<void> = Promise.resolve();

  function evictIfNeeded(): void {
    if (bindings.size <= maxEntries) return;
    const sorted = [...bindings.values()].sort(
      (a, b) => timestampValue(a.updatedAt) - timestampValue(b.updatedAt) || a.sessionId.localeCompare(b.sessionId),
    );
    const excess = bindings.size - maxEntries;
    for (let i = 0; i < excess; i += 1) {
      const target = sorted[i];
      if (target) bindings.delete(target.sessionId);
    }
  }

  function serializeSnapshot(): string {
    const sortedEntries = [...bindings.entries()].sort(([a], [b]) => a.localeCompare(b));
    const record: Record<string, SessionPageBinding> = Object.create(null);
    for (const [key, value] of sortedEntries) {
      record[key] = value;
    }
    return `${JSON.stringify({ version: SESSION_PAGE_STORE_VERSION, bindings: record }, null, 2)}\n`;
  }

  async function writeOnce(): Promise<void> {
    const payload = serializeSnapshot();
    const dir = dirname(filePath);
    await mkdir(dir, { recursive: true });
    const tmpPath = join(dir, `.session-pages.${randomUUID()}.tmp`);
    try {
      await writeFile(tmpPath, payload, { encoding: 'utf8', flag: 'wx' });
      await rename(tmpPath, filePath);
    } catch (error) {
      await rm(tmpPath, { force: true }).catch((cleanupError) => {
        console.debug(
          '[omnimux-workflow] session-pages temp cleanup failed:',
          cleanupError instanceof Error ? cleanupError.message : String(cleanupError),
        );
      });
      throw error;
    }
  }

  function schedulePersist(): void {
    if (writeScheduled) return;
    writeScheduled = true;
    const next = writeTail
      .then(async () => {
        writeScheduled = false;
        await writeOnce();
      })
      .catch((error) => {
        writeScheduled = false;
        console.warn(
          '[omnimux-workflow] session-pages persist failed:',
          error instanceof Error ? error.message : String(error),
        );
      });
    writeTail = next;
  }

  evictIfNeeded();

  return {
    get(sessionId) {
      const id = normalizeSessionId(sessionId);
      if (!id) return null;
      return bindings.get(id) ?? null;
    },

    set(input) {
      const sessionId = normalizeSessionId(input?.sessionId);
      if (!sessionId) {
        throw new Error('invalid sessionId for session page binding');
      }
      const pageId = normalizeOptionalString(input?.pageId);
      const canvasWorkspaceId = normalizeOptionalString(input?.canvasWorkspaceId);
      if (!pageId || !canvasWorkspaceId) {
        throw new Error('pageId and canvasWorkspaceId are required for session page binding');
      }
      const binding: SessionPageBinding = Object.freeze({
        sessionId,
        projectId: normalizeOptionalString(input.projectId),
        projectPath: normalizeOptionalString(input.projectPath),
        pageId,
        canvasWorkspaceId,
        updatedAt: new Date().toISOString(),
      });
      bindings.set(sessionId, binding);
      evictIfNeeded();
      schedulePersist();
      return binding;
    },

    delete(sessionId) {
      const id = normalizeSessionId(sessionId);
      if (!id) return false;
      const removed = bindings.delete(id);
      if (removed) schedulePersist();
      return removed;
    },

    removeByCanvasWorkspaceId(canvasWorkspaceId) {
      const target = normalizeOptionalString(canvasWorkspaceId);
      if (!target) return 0;
      let removed = 0;
      for (const [key, binding] of [...bindings.entries()]) {
        if (binding.canvasWorkspaceId === target) {
          bindings.delete(key);
          removed += 1;
        }
      }
      if (removed > 0) schedulePersist();
      return removed;
    },

    listSessionsForCanvas(canvasWorkspaceId, opts) {
      const target = normalizeOptionalString(canvasWorkspaceId);
      if (!target) return [];
      const exclude = normalizeSessionId(opts?.excludeSessionId);
      const result: SessionPageBinding[] = [];
      for (const binding of bindings.values()) {
        if (binding.canvasWorkspaceId !== target) continue;
        if (exclude && binding.sessionId === exclude) continue;
        result.push(binding);
      }
      return result.sort((a, b) => a.sessionId.localeCompare(b.sessionId));
    },

    listSessionsForProject(projectId) {
      const target = normalizeOptionalString(projectId);
      if (!target) return [];
      const result: SessionPageBinding[] = [];
      for (const binding of bindings.values()) {
        if (binding.projectId === target) result.push(binding);
      }
      return result.sort((a, b) => a.sessionId.localeCompare(b.sessionId));
    },

    resolveForProject(sessionId, project) {
      const pages = Array.isArray(project?.pages) ? project.pages : [];
      const fallback = pages.find((page) => page.id === project.activePageId) ?? pages[0] ?? null;
      const id = normalizeSessionId(sessionId);
      if (!id) {
        return { page: fallback, source: 'project-default', binding: null };
      }
      const binding = bindings.get(id);
      if (!binding) {
        return { page: fallback, source: 'project-default', binding: null };
      }
      if (binding.projectId && binding.projectId !== project.id) {
        return { page: fallback, source: 'project-default', binding: null };
      }
      const byWorkspace = pages.find((page) => page.canvasWorkspaceId === binding.canvasWorkspaceId);
      const matched = byWorkspace ?? pages.find((page) => page.id === binding.pageId);
      if (!matched) {
        return { page: fallback, source: 'project-default', binding: null };
      }
      return { page: matched, source: 'session', binding };
    },

    async flush() {
      await writeTail;
      if (writeScheduled) {
        await writeTail;
      }
    },
  };
}
