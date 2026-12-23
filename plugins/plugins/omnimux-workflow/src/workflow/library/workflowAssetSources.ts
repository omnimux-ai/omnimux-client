import { dirname, isAbsolute, join, parse, resolve, sep } from 'node:path';
import { canonicalProjectStorageRoot, mapConcurrent, readCanonicalProjectJson, withCanonicalProjectFile } from '../../projects/asyncFiles.ts';
import type { ProjectStore } from '../../projects/ProjectStore.ts';
import { extensionOf, LOCAL_FILE_PROBE_LIMIT, materialTypeFromFilename, sniffMimeType } from '../../shared/localMedia.ts';
import { workspaceSnapshotSchema } from '../workspace/snapshotSchema.ts';

type AssetSource = { path: string; dev: number; ino: number };

function workflowMediaType(path: string) {
  const extension = extensionOf(path);
  return extension === 'tif' || extension === 'tiff' ? 'image' : materialTypeFromFilename(path);
}

function managedPaths(path: string): Array<{ root: string; rel: string }> {
  if (!isAbsolute(path) || path.length > 4096 || path !== resolve(path)) return [];
  const base = parse(path).root;
  const segments = path.slice(base.length).split(sep);
  if (segments.some(part => /[:\\\u0000-\u001f]/u.test(part))) return [];

  const candidates: Array<{ root: string; rel: string }> = [];
  for (let i = 1; i < segments.length - 1; i++) {
    if (segments[i] === 'artifacts'
      || (segments[i] === 'assets' && ['imported', 'subjects'].includes(segments[i + 1] ?? '') && i < segments.length - 2)) {
      const relative = segments.slice(i);
      if (relative.some(part => part.startsWith('.'))) continue;
      candidates.push({ root: join(base, ...segments.slice(0, i)), rel: relative.join('/') });
    }
  }
  return candidates;
}

/** Admit named media only when both its project and ledger entry resolve in Workflow. */
export function createWorkflowAssetSources(
  projects: Pick<ProjectStore, 'registeredRootsForRead'>,
  workspacesDir: string,
) {
  return {
    async resolve(paths: readonly string[], signal?: AbortSignal): Promise<AssetSource[]> {
      if (paths.length > LOCAL_FILE_PROBE_LIMIT) return [];
      const candidates = new Map<string, Map<string, string>>();
      for (const path of new Set(paths)) {
        const type = workflowMediaType(path);
        if (type !== 'image' && type !== 'video' && type !== 'audio') continue;
        for (const { root, rel } of managedPaths(path)) {
          let files = candidates.get(root);
          if (!files) candidates.set(root, files = new Map());
          files.set(rel, path);
        }
      }
      if (candidates.size === 0 || candidates.size > LOCAL_FILE_PROBE_LIMIT) return [];

      const freeHome = await canonicalProjectStorageRoot(workspacesDir);
      const isFree = (root: string) => dirname(root) === freeHome && /^ws_[a-zA-Z0-9_-]{1,128}$/u.test(parse(root).base);
      const projectRoots = [...candidates.keys()].filter(root => !isFree(root));
      const registered = projectRoots.length > 0 ? await projects.registeredRootsForRead(projectRoots, signal) : new Set();
      const eligible = new Set<string>();
      await mapConcurrent([...candidates], 4, async ([root, files]) => {
        if (!registered.has(root)) {
          if (!isFree(root)) return;
          const canvas = workspaceSnapshotSchema.safeParse(await readCanonicalProjectJson(join(root, 'canvas.json'), signal));
          if (!canvas.success || canvas.data.id !== parse(root).base) return;
        }
        const ledger = await readCanonicalProjectJson(join(root, '.omnimux', 'assets.json'), signal);
        if (!ledger || typeof ledger !== 'object' || !('items' in ledger) || !Array.isArray(ledger.items)) return;
        for (const item of ledger.items) {
          if (!item || typeof item.id !== 'string' || !item.id || typeof item.relative_path !== 'string') continue;
          const path = files.get(item.relative_path);
          if (path) eligible.add(path);
        }
      }, signal);

      const media = await mapConcurrent([...new Set(paths)].filter(path => eligible.has(path)), 4, (path) =>
        withCanonicalProjectFile(path, signal, async (handle, info) => {
          const head = Buffer.alloc(512);
          const { bytesRead } = await handle.read(head, 0, head.length, 0);
          const mime = sniffMimeType(head.subarray(0, bytesRead));
          if (!mime || mime === 'image/svg+xml' || mime.split('/')[0] !== workflowMediaType(path)) return null;
          const dev = Number(info.dev);
          const ino = Number(info.ino);
          if (!Number.isSafeInteger(dev) || !Number.isSafeInteger(ino)) return null;
          return { path, dev, ino };
        }).catch(() => {
          signal?.throwIfAborted();
          return null;
        }), signal);
      return media.filter((source): source is AssetSource => source !== null);
    },
  };
}
