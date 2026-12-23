import { resolve } from 'node:path';
import { WorkflowStoreError } from '../workspace/WorkflowStoreError.ts';

export type SourceIdentity = { dev: number; ino: number };
type DesktopSelection = { path: string } & SourceIdentity;

export interface WorkflowImportScope {
  peer?: unknown;
  selectionScope?: string;
  regularFilesOnly: true;
  takeSelectedFiles?: (files: string[]) => Promise<readonly DesktopSelection[] | null> | undefined;
}

interface AssetImportAuthority {
  remember(files: string[], scope: WorkflowImportScope): Promise<void>;
  prepare(files: string[], scope: WorkflowImportScope): Promise<Array<{ real_path: string; tree: SourceIdentity & { children?: unknown } }>>;
}

export interface WorkflowImportSelection {
  remember(files: string[]): Promise<void>;
  prepare(files: string[]): Promise<Map<string, SourceIdentity>>;
}

export function createWorkflowImportSelection(
  getService: () => unknown,
  scope: WorkflowImportScope,
): WorkflowImportSelection {
  return {
    async remember(files) {
      const authority = getService() as Partial<AssetImportAuthority> | undefined;
      await authority?.remember?.(files, scope);
    },

    async prepare(files) {
      if (files.length === 0) return new Map();
      const denied = () => new WorkflowStoreError('path-denied', 'select the original files again');
      const authority = getService() as Partial<AssetImportAuthority> | undefined;
      if (!authority?.prepare) throw denied();
      const rows = await authority.prepare(files, scope).catch(() => { throw denied(); });
      const byPath = new Map(rows.filter(row => row.tree.children === undefined)
        .map(row => [row.real_path, row.tree]));
      if (!files.every(file => byPath.has(resolve(file)))) throw denied();
      return byPath;
    },
  };
}
