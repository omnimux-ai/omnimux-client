/**
 * WorkspaceHistoryStore — recoverable pre-merge / pre-restore canvas snapshots
 * plus a bounded persistent operationId idempotency ring buffer per workspace.
 *
 * Storage layout mirrors WorkspaceStore:
 * - Bound project: `<ProjectRoot>/.omnimux/canvases/.history/<workspaceId>/`
 * - Unbound free canvas: `<workspacesDir>/<workspaceId>/history/`
 */
import { createHash, randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
} from 'node:fs';
import { join } from 'node:path';
import { atomicWriteJsonSync } from '../../../lib/host-kit.js';
import { assertProjectWriteSafe, resolveProjectPaths } from '../../projects/paths.ts';
import type {
  CanvasWorkspaceSnapshot,
  WorkspaceHistoryReason,
  WorkspaceHistorySummary,
} from '../../shared/canvasTypes.ts';
import { canonicalJson } from '../../shared/validation/compatKernel.ts';
import { workspaceSnapshotSchema } from './snapshotSchema.ts';
import { WorkflowStoreError } from './WorkflowStoreError.ts';

export const MAX_HISTORY_SNAPSHOTS = 20;
export const MAX_IDEMPOTENCY_ENTRIES = 64;

const WORKSPACE_ID_RE = /^ws_[a-zA-Z0-9_-]{1,128}$/;
const SNAPSHOT_ID_RE = /^hs_[a-zA-Z0-9_-]{1,64}$/;
const IDEMPOTENCY_FILE = 'idempotency.json';

export interface HistoryCaptureOptions {
  reason: WorkspaceHistoryReason;
  overlapNodeIds?: readonly string[];
}

export interface StoredHistoryRecord {
  summary: WorkspaceHistorySummary;
  snapshot: CanvasWorkspaceSnapshot;
}

export interface IdempotencyRecord {
  operationId: string;
  payloadHash: string;
  version: number;
  createdAt: string;
  result: unknown;
}

export interface WorkspaceHistoryStore {
  capture(
    workspaceId: string,
    snapshot: CanvasWorkspaceSnapshot,
    opts: HistoryCaptureOptions,
  ): WorkspaceHistorySummary;
  list(workspaceId: string): WorkspaceHistorySummary[];
  get(workspaceId: string, snapshotId: string): StoredHistoryRecord | null;
  readIdempotency(workspaceId: string, operationId: string): IdempotencyRecord | null;
  recordIdempotency(workspaceId: string, entry: IdempotencyRecord): void;
  removeAll(workspaceId: string): void;
}

export function hashOperationPayload(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex').slice(0, 32);
}

function isWorkspaceId(id: string): boolean {
  return WORKSPACE_ID_RE.test(id);
}

function isSnapshotId(id: string): boolean {
  return SNAPSHOT_ID_RE.test(id);
}

function newSnapshotId(): string {
  return `hs_${Date.now()}_${randomBytes(4).toString('hex')}`;
}

function readJsonFile(filePath: string): unknown | null {
  if (!existsSync(filePath)) return null;
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch (error) {
    console.debug(
      '[omnimux-workflow/history] failed to parse JSON file:',
      filePath,
      error instanceof Error ? error.message : String(error),
    );
    return null;
  }
}

function parseHistoryRecord(raw: unknown, expectedWorkspaceId: string): StoredHistoryRecord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const summaryRaw = obj.summary;
  if (!summaryRaw || typeof summaryRaw !== 'object' || Array.isArray(summaryRaw)) return null;
  const s = summaryRaw as Record<string, unknown>;
  if (
    typeof s.id !== 'string' || !isSnapshotId(s.id)
    || s.workspaceId !== expectedWorkspaceId
    || typeof s.version !== 'number' || !Number.isSafeInteger(s.version) || s.version < 0
    || (s.reason !== 'before_merge' && s.reason !== 'before_restore')
    || typeof s.createdAt !== 'string'
  ) {
    return null;
  }
  const parsedSnap = workspaceSnapshotSchema.safeParse(obj.snapshot);
  if (!parsedSnap.success) return null;
  const snapshot = parsedSnap.data as CanvasWorkspaceSnapshot;
  const overlapNodeIds = Array.isArray(s.overlapNodeIds)
    ? s.overlapNodeIds.filter((item): item is string => typeof item === 'string' && item.length > 0)
    : undefined;
  return {
    summary: {
      id: s.id,
      workspaceId: expectedWorkspaceId,
      version: s.version,
      reason: s.reason,
      createdAt: s.createdAt,
      nodeCount: snapshot.nodes.length,
      edgeCount: snapshot.edges.length,
      ...(overlapNodeIds && overlapNodeIds.length > 0 ? { overlapNodeIds } : {}),
    },
    snapshot,
  };
}

export function createWorkspaceHistoryStore(opts: {
  workspacesDir: string;
  resolveProjectRoot?: (workspaceId: string) => { path: string } | null;
}): WorkspaceHistoryStore {
  const { workspacesDir, resolveProjectRoot } = opts;
  const idempotencyCache = new Map<string, Map<string, IdempotencyRecord>>();

  const historyDirOf = (workspaceId: string): { dir: string; root: string } => {
    if (!isWorkspaceId(workspaceId)) {
      throw new WorkflowStoreError('invalid-id', `invalid workspace id ${workspaceId}`);
    }
    const bound = resolveProjectRoot?.(workspaceId);
    if (bound) {
      const dir = join(resolveProjectPaths(bound.path).canvasesDir, '.history', workspaceId);
      assertProjectWriteSafe(dir, bound.path);
      return { dir, root: bound.path };
    }
    const dir = join(workspacesDir, workspaceId, 'history');
    assertProjectWriteSafe(dir, workspacesDir);
    return { dir, root: workspacesDir };
  };

  const snapshotFileOf = (workspaceId: string, snapshotId: string): string => {
    if (!isSnapshotId(snapshotId)) {
      throw new WorkflowStoreError('invalid-id', `invalid snapshot id ${snapshotId}`);
    }
    const { dir, root } = historyDirOf(workspaceId);
    const file = join(dir, `${snapshotId}.json`);
    assertProjectWriteSafe(file, root);
    return file;
  };

  const idempotencyFileOf = (workspaceId: string): { file: string; dir: string; root: string } => {
    const { dir, root } = historyDirOf(workspaceId);
    const file = join(dir, IDEMPOTENCY_FILE);
    assertProjectWriteSafe(file, root);
    return { file, dir, root };
  };

  const loadIdempotencyMap = (workspaceId: string): Map<string, IdempotencyRecord> => {
    const cached = idempotencyCache.get(workspaceId);
    if (cached) return cached;
    const { file } = idempotencyFileOf(workspaceId);
    const raw = readJsonFile(file);
    const map = new Map<string, IdempotencyRecord>();
    if (Array.isArray(raw)) {
      for (const item of raw) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
        const row = item as Record<string, unknown>;
        if (
          typeof row.operationId === 'string' && row.operationId
          && typeof row.payloadHash === 'string' && row.payloadHash
          && typeof row.version === 'number' && Number.isSafeInteger(row.version)
          && typeof row.createdAt === 'string'
        ) {
          map.set(row.operationId, {
            operationId: row.operationId,
            payloadHash: row.payloadHash,
            version: row.version,
            createdAt: row.createdAt,
            result: row.result,
          });
        }
      }
    }
    idempotencyCache.set(workspaceId, map);
    return map;
  };

  const listRecords = (workspaceId: string): StoredHistoryRecord[] => {
    const { dir } = historyDirOf(workspaceId);
    if (!existsSync(dir)) return [];
    const records: StoredHistoryRecord[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.json') || entry.name === IDEMPOTENCY_FILE) continue;
      const base = entry.name.slice(0, -'.json'.length);
      if (!isSnapshotId(base)) continue;
      const parsed = parseHistoryRecord(readJsonFile(join(dir, entry.name)), workspaceId);
      if (parsed) records.push(parsed);
    }
    records.sort((a, b) => {
      if (a.summary.createdAt !== b.summary.createdAt) {
        return a.summary.createdAt < b.summary.createdAt ? 1 : -1;
      }
      return a.summary.id < b.summary.id ? 1 : -1;
    });
    return records;
  };

  const pruneOldSnapshots = (workspaceId: string, dir: string, root: string): void => {
    const records = listRecords(workspaceId);
    if (records.length <= MAX_HISTORY_SNAPSHOTS) return;
    for (const stale of records.slice(MAX_HISTORY_SNAPSHOTS)) {
      const target = join(dir, `${stale.summary.id}.json`);
      assertProjectWriteSafe(target, root);
      if (existsSync(target)) rmSync(target, { force: true });
    }
  };

  return {
    capture(
      workspaceId: string,
      snapshot: CanvasWorkspaceSnapshot,
      captureOpts: HistoryCaptureOptions,
    ): WorkspaceHistorySummary {
      const { dir, root } = historyDirOf(workspaceId);
      mkdirSync(dir, { recursive: true });
      const id = newSnapshotId();
      const overlapNodeIds = captureOpts.overlapNodeIds
        ? [...new Set(captureOpts.overlapNodeIds.filter(Boolean))]
        : [];
      const summary: WorkspaceHistorySummary = {
        id,
        workspaceId,
        version: snapshot.version,
        reason: captureOpts.reason,
        createdAt: new Date().toISOString(),
        nodeCount: snapshot.nodes.length,
        edgeCount: snapshot.edges.length,
        ...(overlapNodeIds.length > 0 ? { overlapNodeIds } : {}),
      };
      const file = join(dir, `${id}.json`);
      assertProjectWriteSafe(file, root);
      const record: StoredHistoryRecord = { summary, snapshot };
      atomicWriteJsonSync(file, record, { fsync: false });
      pruneOldSnapshots(workspaceId, dir, root);
      return summary;
    },

    list(workspaceId: string): WorkspaceHistorySummary[] {
      return listRecords(workspaceId).map((record) => record.summary);
    },

    get(workspaceId: string, snapshotId: string): StoredHistoryRecord | null {
      const file = snapshotFileOf(workspaceId, snapshotId);
      return parseHistoryRecord(readJsonFile(file), workspaceId);
    },

    readIdempotency(workspaceId: string, operationId: string): IdempotencyRecord | null {
      if (!operationId || !operationId.trim()) return null;
      return loadIdempotencyMap(workspaceId).get(operationId.trim()) ?? null;
    },

    recordIdempotency(workspaceId: string, entry: IdempotencyRecord): void {
      const opId = entry.operationId.trim();
      if (!opId) return;
      const { file, dir } = idempotencyFileOf(workspaceId);
      mkdirSync(dir, { recursive: true });
      const map = loadIdempotencyMap(workspaceId);
      // Re-insert so the newest entry moves to the tail for ring-buffer eviction.
      map.delete(opId);
      map.set(opId, { ...entry, operationId: opId });
      while (map.size > MAX_IDEMPOTENCY_ENTRIES) {
        const oldestKey = map.keys().next().value;
        if (oldestKey === undefined) break;
        map.delete(oldestKey);
      }
      atomicWriteJsonSync(file, [...map.values()], { fsync: false });
    },

    removeAll(workspaceId: string): void {
      idempotencyCache.delete(workspaceId);
      const { dir } = historyDirOf(workspaceId);
      if (existsSync(dir)) {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}
