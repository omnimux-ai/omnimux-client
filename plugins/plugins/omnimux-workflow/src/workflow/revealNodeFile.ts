/**
 * Cross-platform, async, bounded native file-location reveal for workflow canvas nodes.
 * Host main thread must not perform synchronous filesystem I/O inside reveal resolution.
 * (Note: the injected `WorkspaceStore.get` remains the existing store contract.)
 */
import { spawn } from 'node:child_process';
import { constants as fsConstants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, normalize, relative, resolve, sep } from 'node:path';
import {
  isAllowedImportedMedia,
  localFilePathFromUrl,
  looksAbsolutePath,
  normalizeSafeRelPath,
  projectRelativePathFromUrl,
} from '../shared/localMedia.ts';
import type { SerializedCanvasNode } from '../shared/canvasTypes.ts';
import { extractTableIdFromRelPath, validateTableId } from './storage/tablePath.ts';
import type { ProjectAssetsStore } from './workspace/ProjectAssetsStore.ts';
import type { WorkspaceStore } from './workspace/WorkspaceStore.ts';

export interface NodeFileRevealRequest {
  nodeId?: unknown;
  tableId?: unknown;
  relativePath?: unknown;
  mediaPath?: unknown;
}

export interface NodeFileRevealDeps {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  run?: (command: string, args: string[], acceptedExitCodes: ReadonlySet<number>) => Promise<void>;
  mediaDir?: string;
}

export class NodeFileRevealError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, status: number, message?: string) {
    super(message ?? code);
    this.name = 'NodeFileRevealError';
    this.code = code;
    this.status = status;
  }
}

const WORKSPACE_ID_RE = /^ws_[a-zA-Z0-9_-]{1,128}$/;
const SENSITIVE_SEGMENTS = new Set([
  '.ssh',
  '.aws',
  '.gnupg',
  '.kube',
  '.config',
  '.netrc',
  '.npmrc',
  '.pypirc',
  'keychains',
]);
const SENSITIVE_BASENAMES = new Set([
  'id_rsa',
  'id_ed25519',
  'id_ecdsa',
  'credentials.json',
  'auth.json',
  'token.json',
]);
const SENSITIVE_EXTENSIONS = /\.(?:pem|key|p12|pfx)$/i;
const SENSITIVE_POSIX_PREFIXES = ['/etc', '/private/etc', '/system', '/proc', '/sys', '/dev', '/boot', '/root'];
const DARWIN_OK_CODES = new Set([0]);
const WIN32_OK_CODES = new Set([0, 1]);
const LINUX_OK_CODES = new Set([0]);

let revealing = false;

function isInsideRoot(target: string, root: string): boolean {
  const rel = relative(root, target);
  if (!rel || rel === '.' || rel === '..') return false;
  return !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function isSensitiveLocalPath(candidate: string): boolean {
  const normalizedPosix = candidate.replace(/\\/g, '/').toLowerCase();
  const segments = normalizedPosix.split('/').filter(Boolean);
  for (const seg of segments) {
    if (SENSITIVE_SEGMENTS.has(seg)) return true;
    if (seg === '.env' || seg.startsWith('.env.')) return true;
    if (SENSITIVE_BASENAMES.has(seg)) return true;
  }
  if (SENSITIVE_EXTENSIONS.test(normalizedPosix)) return true;
  for (const prefix of SENSITIVE_POSIX_PREFIXES) {
    if (normalizedPosix === prefix || normalizedPosix.startsWith(`${prefix}/`)) return true;
  }
  if (/^[a-z]:\/windows(?:\/|$)/i.test(normalizedPosix)) return true;
  if (/^[a-z]:\/programdata\/microsoft\/crypto(?:\/|$)/i.test(normalizedPosix)) return true;
  return false;
}

function runNativeCommand(
  command: string,
  args: string[],
  acceptedExitCodes: ReadonlySet<number>,
): Promise<void> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(command, args, { shell: false, stdio: 'ignore', timeout: 10_000 });
    child.once('error', rejectPromise);
    child.once('close', (code) => {
      if (code !== null && acceptedExitCodes.has(code)) {
        resolvePromise();
      } else {
        rejectPromise(new Error('native-reveal-failed'));
      }
    });
  });
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.includes('\0')) return undefined;
  return trimmed;
}

function normalizeMediaRelative(raw: string): string | null {
  const clean = raw.split(/[?#]/)[0] ?? '';
  let stripped = clean.trim();
  if (!stripped || stripped.includes('\0') || stripped.includes('\\')) return null;
  const match = /^\/?(?:omnimux-workflow|dsh-workflow)\/media\/(.+)$/.exec(stripped);
  if (match?.[1]) {
    stripped = match[1];
  } else if (stripped.startsWith('/')) {
    return null;
  }
  try {
    stripped = decodeURIComponent(stripped);
  } catch (err) {
    console.debug('[revealNodeFile] invalid media path encoding:', err instanceof Error ? err.message : String(err));
    return null;
  }
  if (!stripped || stripped.includes('\0') || stripped.includes('\\') || isAbsolute(stripped)) return null;
  const segments = stripped.split('/');
  if (segments.some((seg) => !seg || seg === '.' || seg === '..')) return null;
  return normalize(stripped).split(sep).join('/');
}

interface ParsedTargetCandidate {
  kind: 'table' | 'relative' | 'media' | 'local';
  value: string;
}

/**
 * Unsaved fallback only accepts root-contained identifiers (`tableId`, `relativePath`, `mediaPath`).
 * Arbitrary client-supplied `localPath` is never accepted from HTTP request bodies.
 */
function extractCandidatesFromRequest(body: NodeFileRevealRequest): ParsedTargetCandidate[] {
  const out: ParsedTargetCandidate[] = [];
  const tableId = nonEmptyString(body.tableId);
  if (tableId) out.push({ kind: 'table', value: tableId });
  const relativePath = nonEmptyString(body.relativePath);
  if (relativePath) out.push({ kind: 'relative', value: relativePath });
  const mediaPath = nonEmptyString(body.mediaPath);
  if (mediaPath) out.push({ kind: 'media', value: mediaPath });
  return out;
}

function isNodeBusy(data: Record<string, unknown>): boolean {
  return (
    data.executionStatus === 'running'
    || data.executionStatus === 'pending'
    || data.status === 'generating'
  );
}

function extractCandidatesFromNode(node: SerializedCanvasNode, workspaceId: string): ParsedTargetCandidate[] {
  const out: ParsedTargetCandidate[] = [];
  const data = (node.data && typeof node.data === 'object' ? node.data : {}) as Record<string, unknown>;
  if (node.type === 'table') {
    if (isNodeBusy(data)) return out;
    const rawTableId = nonEmptyString(data.tableId);
    if (rawTableId) out.push({ kind: 'table', value: rawTableId });
    const tablePath = nonEmptyString(data.tablePath ?? data.path);
    if (tablePath) {
      try {
        out.push({ kind: 'table', value: extractTableIdFromRelPath(tablePath) });
      } catch (err) {
        console.debug('[revealNodeFile] ignoring invalid legacy tablePath:', err instanceof Error ? err.message : String(err));
      }
    }
    if (validateTableId(node.id)) out.push({ kind: 'table', value: node.id });
    return out;
  }

  if (node.type === 'video_composition') {
    const outputUrl = nonEmptyString(data.outputVideoUrl);
    if (outputUrl) pushCandidatesFromUrl(out, outputUrl, workspaceId);
    return out;
  }

  if (node.type === 'material') {
    if (data.status === 'offline' || data.isMissing === true || isNodeBusy(data)) return out;
    const rel = nonEmptyString(data.relativePath ?? data.relPath);
    if (rel) out.push({ kind: 'relative', value: rel });

    const assets = Array.isArray(data.mediaAssets) ? data.mediaAssets : [];
    const firstAsset = assets.find((item) => item && typeof item === 'object' && !Array.isArray(item)) as Record<string, unknown> | undefined;
    const assetRel = nonEmptyString(firstAsset?.relativePath ?? firstAsset?.relPath);
    if (assetRel) out.push({ kind: 'relative', value: assetRel });

    for (const urlCandidate of [data.mediaUrl, firstAsset?.url, data.previewUrl]) {
      const url = nonEmptyString(urlCandidate);
      if (url) pushCandidatesFromUrl(out, url, workspaceId);
    }

    for (const localCandidate of [data.realPath, data.audioPath, data.filePath, firstAsset?.path]) {
      const lp = nonEmptyString(localCandidate);
      if (lp) out.push({ kind: 'local', value: lp });
    }
  }
  return out;
}

function pushCandidatesFromUrl(out: ParsedTargetCandidate[], rawUrl: string, workspaceId: string): void {
  const rel = projectRelativePathFromUrl(rawUrl, workspaceId);
  if (rel) {
    out.push({ kind: 'relative', value: rel });
    return;
  }
  const local = localFilePathFromUrl(rawUrl);
  if (local) {
    out.push({ kind: 'local', value: local });
    return;
  }
  if (/^\/?(?:omnimux-workflow|dsh-workflow)\/media\//.test(rawUrl)) {
    out.push({ kind: 'media', value: rawUrl });
    return;
  }
  try {
    const parsed = new URL(rawUrl, 'https://workflow.invalid');
    if (/^\/(?:omnimux-workflow|dsh-workflow)\/media\//.test(parsed.pathname)) {
      out.push({ kind: 'media', value: parsed.pathname });
    }
  } catch (err) {
    console.debug('[revealNodeFile] ignoring unparseable media URL:', err instanceof Error ? err.message : String(err));
  }
}

async function assertNoSymlinkChain(rootAbs: string, relPosix: string): Promise<void> {
  let cursor = rootAbs;
  const parts = relPosix.split('/').filter(Boolean);
  for (const part of parts) {
    cursor = join(cursor, part);
    const stat = await lstat(cursor);
    if (stat.isSymbolicLink()) {
      throw new NodeFileRevealError('path-denied', 400, 'symlink inside target chain is refused');
    }
  }
}

async function openRegularFileReadOnly(filePath: string): Promise<string> {
  const linkStat = await lstat(filePath);
  if (linkStat.isSymbolicLink()) {
    throw new NodeFileRevealError('path-denied', 400, 'symlink target is refused');
  }
  if (!linkStat.isFile()) {
    throw new NodeFileRevealError('not-a-file', 400, 'target is not a regular file');
  }
  // O_NONBLOCK prevents opening a FIFO/named pipe from hanging libuv and holding the single-flight lock.
  const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0);
  const handle = await open(filePath, flags);
  try {
    const info = await handle.stat();
    if (!info.isFile()) {
      throw new NodeFileRevealError('not-a-file', 400, 'target is not a regular file');
    }
  } finally {
    await handle.close();
  }
  return filePath;
}

async function resolveTableTarget(
  store: Pick<WorkspaceStore, 'resolveProjectRoot' | 'workspacesDir'>,
  workspaceId: string,
  tableId: string,
): Promise<string> {
  if (!validateTableId(tableId)) {
    throw new NodeFileRevealError('invalid-id', 400, 'invalid table id');
  }
  const bound = store.resolveProjectRoot(workspaceId);
  const rootDir = bound?.path ? resolve(bound.path) : resolve(store.workspacesDir);
  const realRoot = await realpath(rootDir).catch(() => {
    throw new NodeFileRevealError('not-found', 404, 'workspace root not found');
  });
  const baseSubdir = bound?.path ? '' : workspaceId;
  const relCandidates = [
    baseSubdir ? `${baseSubdir}/tables/${tableId}.htable` : `.omnimux/tables/${tableId}.htable`,
    baseSubdir ? `${baseSubdir}/.hilo/tables/${tableId}.htable` : `.hilo/tables/${tableId}.htable`,
  ];
  for (const relCandidate of relCandidates) {
    const absCandidate = resolve(rootDir, relCandidate);
    if (!isInsideRoot(absCandidate, rootDir)) {
      throw new NodeFileRevealError('path-denied', 400, 'table path escapes root');
    }
    try {
      await assertNoSymlinkChain(rootDir, relCandidate);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') continue;
      throw err;
    }
    let realTarget: string;
    try {
      realTarget = await realpath(absCandidate);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') continue;
      throw new NodeFileRevealError('not-found', 404, 'table file not found');
    }
    if (!isInsideRoot(realTarget, realRoot)) {
      throw new NodeFileRevealError('path-denied', 400, 'table file escapes root');
    }
    await openRegularFileReadOnly(realTarget);
    return realTarget;
  }
  throw new NodeFileRevealError('not-found', 404, 'table file not found');
}

async function resolveRelativeWithinRoot(rootDir: string, safeRel: string, label: string): Promise<string> {
  const rootAbs = resolve(rootDir);
  const realRoot = await realpath(rootAbs).catch(() => {
    throw new NodeFileRevealError('not-found', 404, `${label} root not found`);
  });
  const absCandidate = resolve(rootAbs, safeRel);
  if (!isInsideRoot(absCandidate, rootAbs)) {
    throw new NodeFileRevealError('path-denied', 400, `relative path escapes ${label} root`);
  }
  try {
    await assertNoSymlinkChain(rootAbs, safeRel);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      throw new NodeFileRevealError('not-found', 404, 'file not found');
    }
    throw err;
  }
  let realTarget: string;
  try {
    realTarget = await realpath(absCandidate);
  } catch {
    throw new NodeFileRevealError('not-found', 404, 'file not found');
  }
  if (!isInsideRoot(realTarget, realRoot)) {
    throw new NodeFileRevealError('path-denied', 400, `file escapes ${label} root`);
  }
  await openRegularFileReadOnly(realTarget);
  return realTarget;
}

async function resolveRelativeTarget(
  store: Pick<WorkspaceStore, 'resolveProjectRoot' | 'workspacesDir'>,
  workspaceId: string,
  rawRel: string,
): Promise<string> {
  const safeRel = normalizeSafeRelPath(rawRel);
  if (!safeRel || safeRel.includes(':')) {
    throw new NodeFileRevealError('invalid-path', 400, 'invalid relative path');
  }
  const bound = store.resolveProjectRoot(workspaceId);
  if (bound?.path) {
    return resolveRelativeWithinRoot(bound.path, safeRel, 'project');
  }
  // Free-canvas fallback stays strictly async under `<workspacesDir>/<workspaceId>` without calling sync store helpers.
  const wsRoot = join(store.workspacesDir, workspaceId);
  return resolveRelativeWithinRoot(wsRoot, safeRel, 'workspace');
}

async function resolveMediaTarget(mediaDir: string | undefined, rawMediaPath: string): Promise<string> {
  if (!mediaDir) {
    throw new NodeFileRevealError('not-found', 404, 'media directory unavailable');
  }
  const rel = normalizeMediaRelative(rawMediaPath);
  if (!rel) {
    throw new NodeFileRevealError('path-denied', 400, 'invalid media path');
  }
  return resolveRelativeWithinRoot(mediaDir, rel, 'media');
}

async function resolveLocalTarget(rawPath: string): Promise<string> {
  if (!rawPath || rawPath.includes('\0') || /^[\\/]{2}/.test(rawPath) || !looksAbsolutePath(rawPath) || !isAbsolute(rawPath)) {
    throw new NodeFileRevealError('invalid-path', 400, 'local path must be a non-UNC absolute path');
  }
  if (isSensitiveLocalPath(rawPath)) {
    throw new NodeFileRevealError('path-denied', 403, 'sensitive path is refused');
  }
  let linkStat;
  try {
    linkStat = await lstat(rawPath);
  } catch {
    throw new NodeFileRevealError('not-found', 404, 'file not found');
  }
  if (linkStat.isSymbolicLink()) {
    throw new NodeFileRevealError('path-denied', 400, 'symlink target is refused');
  }
  if (!linkStat.isFile()) {
    throw new NodeFileRevealError('not-a-file', 400, 'target is not a regular file');
  }
  let realTarget: string;
  try {
    realTarget = await realpath(rawPath);
  } catch {
    throw new NodeFileRevealError('not-found', 404, 'file not found');
  }
  if (isSensitiveLocalPath(realTarget)) {
    throw new NodeFileRevealError('path-denied', 403, 'sensitive path is refused');
  }
  if (!isAllowedImportedMedia(rawPath) || !isAllowedImportedMedia(realTarget)) {
    throw new NodeFileRevealError('unsupported-media', 415, 'file type is not allowed for reveal');
  }
  await openRegularFileReadOnly(realTarget);
  return realTarget;
}

async function resolveCandidate(
  candidate: ParsedTargetCandidate,
  store: Pick<WorkspaceStore, 'resolveProjectRoot' | 'workspacesDir'>,
  mediaDir: string | undefined,
  workspaceId: string,
): Promise<string> {
  switch (candidate.kind) {
    case 'table':
      return resolveTableTarget(store, workspaceId, candidate.value);
    case 'relative':
      return resolveRelativeTarget(store, workspaceId, candidate.value);
    case 'media':
      return resolveMediaTarget(mediaDir, candidate.value);
    case 'local':
      return resolveLocalTarget(candidate.value);
  }
}

export async function revealNodeFile(
  store: Pick<WorkspaceStore, 'get' | 'resolveProjectRoot' | 'workspacesDir'>,
  _assetsStore: Pick<ProjectAssetsStore, 'resolveProjectFile'> | undefined,
  workspaceId: string,
  body: NodeFileRevealRequest,
  deps: NodeFileRevealDeps = {},
): Promise<void> {
  if (!WORKSPACE_ID_RE.test(workspaceId)) {
    throw new NodeFileRevealError('invalid-id', 400, 'invalid workspace id');
  }
  const snapshot = store.get(workspaceId);
  const nodeId = nonEmptyString(body.nodeId);
  const persistedNode = nodeId ? snapshot.nodes.find((item) => item.id === nodeId) : undefined;
  // Fail closed when the node exists in snapshot: never fall back to request body for offline, busy, or non-file nodes.
  const candidates = persistedNode
    ? extractCandidatesFromNode(persistedNode, workspaceId)
    : extractCandidatesFromRequest(body);
  if (candidates.length === 0) {
    throw new NodeFileRevealError('not-found', 404, 'no revealable file for this node');
  }

  let selectedCandidate: ParsedTargetCandidate | null = null;
  let resolvedPath: string | null = null;
  let lastError: NodeFileRevealError | null = null;
  for (const candidate of candidates) {
    try {
      resolvedPath = await resolveCandidate(candidate, store, deps.mediaDir, workspaceId);
      selectedCandidate = candidate;
      break;
    } catch (err) {
      if (err instanceof NodeFileRevealError) {
        lastError = err;
        continue;
      }
      throw err;
    }
  }
  if (!resolvedPath || !selectedCandidate) {
    throw lastError ?? new NodeFileRevealError('not-found', 404, 'file not found');
  }

  const platform = deps.platform ?? process.platform;
  const env = deps.env ?? process.env;
  let command: string;
  let args: string[];
  let acceptedCodes: ReadonlySet<number>;
  if (platform === 'darwin') {
    command = '/usr/bin/open';
    args = ['-R', '--', resolvedPath];
    acceptedCodes = DARWIN_OK_CODES;
  } else if (platform === 'win32') {
    command = 'explorer.exe';
    args = ['/select,', resolvedPath];
    acceptedCodes = WIN32_OK_CODES;
  } else if (platform === 'linux') {
    if (!env.DISPLAY && !env.WAYLAND_DISPLAY) {
      throw new NodeFileRevealError('reveal-unsupported', 501, 'graphical file manager unavailable');
    }
    command = 'xdg-open';
    args = [dirname(resolvedPath)];
    acceptedCodes = LINUX_OK_CODES;
  } else {
    throw new NodeFileRevealError('reveal-unsupported', 501, 'unsupported platform');
  }

  // Acquire the single-flight lock synchronously before the TOCTOU recheck await.
  if (revealing) {
    throw new NodeFileRevealError('reveal-busy', 409, 'another file reveal is in progress');
  }
  revealing = true;
  try {
    const rechecked = await resolveCandidate(selectedCandidate, store, deps.mediaDir, workspaceId);
    if (rechecked !== resolvedPath) {
      throw new NodeFileRevealError('file-changed', 409, 'target file changed before reveal');
    }
    await (deps.run ?? runNativeCommand)(command, args, acceptedCodes);
  } catch (err) {
    if (err instanceof NodeFileRevealError) throw err;
    throw new NodeFileRevealError('reveal-failed', 500, 'could not open file location');
  } finally {
    revealing = false;
  }
}
