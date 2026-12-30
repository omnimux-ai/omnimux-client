/**
 * 项目 HTTP 路由（host 侧）。
 *
 *   GET    /omnimux-workflow/api/projects/library         默认库路径（host 解析 videos）
 *   GET    /omnimux-workflow/api/projects                 list（扫描默认库）
 *   GET    /omnimux-workflow/api/projects/session-binding 会话所属工作区 → 项目（缺失即登记，Issue #2104）
 *   POST   /omnimux-workflow/api/projects                 seed { title, projectRoot? }
 *   GET    /omnimux-workflow/api/projects/:id             get
 *   PATCH  /omnimux-workflow/api/projects/:id             rename { title }
 *   DELETE /omnimux-workflow/api/projects/:id             摘元数据，不 rm 用户文件夹
 *
 * 项目库作用域 = 默认库，不再接收 cwd。写操作先过 assertLocalWrite。
 */
import { randomUUID } from 'node:crypto';
import { constants, existsSync, lstatSync, mkdirSync, type BigIntStats } from 'node:fs';
import { lstat, mkdir, open, readdir, realpath, rename, stat, unlink, type FileHandle } from 'node:fs/promises';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { mapConcurrent, openRegularFile } from './asyncFiles.ts';
import {
  MAX_JSON_BODY_BYTES,
  sendJson,
  JsonBodyLimitError,
  readJsonBody,
  assertLocalWrite,
  messageOf,
  jsonBodyProblem,
} from '../http/helpers';
import { extensionOf, sniffMimeType } from '../shared/localMedia.ts';
import { defaultProjectLibrary, displayHomePath, ensureLibraryRoot, resolveVideosDir } from './library';
import { assertProjectWriteSafe, ProjectPathError, resolveProjectRelPath, resolveSafeProjectPath, toProjectRelativePath } from './paths';
import { createProjectStore, ProjectStoreError, validateTitle, type ProjectStore } from './ProjectStore';
import { isValidSessionBindingId, type SessionPageStore } from './SessionPageStore';
import { isEnsureProjectError, type EnsureProjectMode } from './ensureProject';
import { ensureWorkspaceProjectBound } from './workspaceProjectBinding';
import { sessionToWorkspaceId } from '../shared/sessionWorkspaceId';
import type { SourceIdentity, WorkflowImportSelection } from '../workflow/library/importSelection.ts';
import type { WorkspaceStore } from '../workflow/workspace/WorkspaceStore.ts';
import type { AssetTrashLike } from '../workflow/trash.ts';
import { createProjectCoverService, createProjectListCoverService } from './ProjectCoverService.ts';
import type { MediaRevision } from './mediaRevision.ts';

export const PROJECT_ROUTE_PREFIX = '/omnimux-workflow/api/projects';
export const PROJECT_LIBRARY_PATH = `${PROJECT_ROUTE_PREFIX}/library`;

function inferMediaType(name: string): string {
  const ext = name.split('.').pop()?.toLowerCase() || '';
  if (['mp4', 'mov', 'webm', 'mkv'].includes(ext)) return 'video';
  if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg'].includes(ext)) return 'image';
  if (['mp3', 'wav', 'aac', 'm4a', 'flac'].includes(ext)) return 'audio';
  if (['txt', 'md', 'json', 'csv', 'htable'].includes(ext)) return 'text';
  return 'other';
}

const MAX_UPLOAD_PATHS = 64;
const SNIFF_HEAD_BYTES = 512;
const COPY_CHUNK_BYTES = 64 * 1024;

async function copyHandleContents(srcHandle: FileHandle, destHandle: FileHandle, signal?: AbortSignal): Promise<void> {
  const buffer = Buffer.allocUnsafe(COPY_CHUNK_BYTES);
  let offset = 0;
  while (true) {
    signal?.throwIfAborted();
    const { bytesRead } = await srcHandle.read(buffer, 0, buffer.length, offset);
    if (bytesRead === 0) break;
    let written = 0;
    while (written < bytesRead) {
      signal?.throwIfAborted();
      const res = await destHandle.write(buffer, written, bytesRead - written, offset + written);
      if (res.bytesWritten <= 0) {
        throw new Error('Failed to write full chunk during upload copy');
      }
      written += res.bytesWritten;
    }
    offset += bytesRead;
  }
}

const ALLOWED_MIMES_BY_EXT: Record<string, ReadonlySet<string>> = {
  png: new Set(['image/png']),
  jpg: new Set(['image/jpeg']),
  jpeg: new Set(['image/jpeg']),
  gif: new Set(['image/gif']),
  webp: new Set(['image/webp']),
  bmp: new Set(['image/bmp']),
  avif: new Set(['image/avif']),
  heic: new Set(['image/heic', 'image/heif']),
  mp4: new Set(['video/mp4']),
  m4v: new Set(['video/mp4']),
  mov: new Set(['video/quicktime', 'video/mp4']),
  webm: new Set(['video/webm']),
  mkv: new Set(['video/x-matroska']),
  avi: new Set(['video/x-msvideo']),
  mp3: new Set(['audio/mpeg']),
  wav: new Set(['audio/wav']),
  m4a: new Set(['audio/mp4', 'video/mp4']),
  aac: new Set(['audio/aac']),
  flac: new Set(['audio/flac']),
  ogg: new Set(['audio/ogg']),
  opus: new Set(['audio/opus', 'audio/ogg']),
};

const VALID_BMP_DIB_SIZES = new Set([12, 40, 52, 56, 64, 108, 124]);

function isValidBmpHeader(head: Uint8Array, fileSize: bigint): boolean {
  if (head.length < 26 || fileSize < 26n) return false;
  if (head[0] !== 0x42 || head[1] !== 0x4d) return false;
  if (head[6] !== 0 || head[7] !== 0 || head[8] !== 0 || head[9] !== 0) return false;
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  const pixelOffset = view.getUint32(10, true);
  const dibSize = view.getUint32(14, true);
  if (!VALID_BMP_DIB_SIZES.has(dibSize)) return false;
  return pixelOffset >= 14 + dibSize && BigInt(pixelOffset) <= fileSize;
}

function isValidMp3Header(head: Uint8Array): boolean {
  if (head.length < 4) return false;
  if (head[0] === 0x49 && head[1] === 0x44 && head[2] === 0x33) {
    return head.length >= 10
      && head[3]! < 0xff
      && head[4]! < 0xff
      && (head[6]! & 0x80) === 0
      && (head[7]! & 0x80) === 0
      && (head[8]! & 0x80) === 0
      && (head[9]! & 0x80) === 0;
  }
  // Reject UTF-16LE BOM (0xFF 0xFE) which otherwise matches loose 11-bit sync masks.
  if (head[0] === 0xff && head[1] === 0xfe) return false;
  if (head[0] !== 0xff || (head[1]! & 0xe0) !== 0xe0) return false;
  const mpegVersion = (head[1]! >> 3) & 0x03;
  const layer = (head[1]! >> 1) & 0x03;
  const bitrateIdx = (head[2]! >> 4) & 0x0f;
  const sampleRateIdx = (head[2]! >> 2) & 0x03;
  return mpegVersion !== 0x01 && layer !== 0x00 && bitrateIdx !== 0x0f && sampleRateIdx !== 0x03;
}

function hasValidUploadMediaSignature(head: Uint8Array, ext: string, fileSize: bigint): boolean {
  const allowedMimes = ALLOWED_MIMES_BY_EXT[ext];
  if (!allowedMimes) return false;
  const sniffed = sniffMimeType(head);
  if (!sniffed || !allowedMimes.has(sniffed)) return false;
  if (ext === 'bmp') return isValidBmpHeader(head, fileSize);
  if (ext === 'mp3') return isValidMp3Header(head);
  if (ext === 'png') {
    return head.length >= 8
      && head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47
      && head[4] === 0x0d && head[5] === 0x0a && head[6] === 0x1a && head[7] === 0x0a;
  }
  return true;
}

const SENSITIVE_PATH_SEGMENTS = new Set(['.ssh', '.aws', '.gnupg', '.dsh', '.omnimux']);
const SENSITIVE_STATIC_ROOTS = ['/etc', '/private/etc', '/var/run', '/private/var/run', '/proc', '/sys', '/dev'];
const SENSITIVE_BASENAMES = new Set(['.env', 'ext-bridge-token', '.netrc', '.npmrc', '.pypirc', 'passwd', 'shadow']);
const SENSITIVE_NAME_PREFIXES = ['.env.', 'id_rsa', 'id_ed25519', 'id_ecdsa', 'id_dsa', 'credentials'];
const SENSITIVE_EXTENSIONS = new Set(['pem', 'key', 'p12', 'pfx']);

function normalizePosixLower(value: string): string {
  const normalized = value.replace(/\\/g, '/').replace(/\/+/g, '/');
  const trimmed = normalized.length > 1 ? normalized.replace(/\/+$/, '') : normalized;
  return trimmed.toLowerCase();
}

function isSensitiveSourcePath(candidatePath: string, blockedRoots: readonly string[]): boolean {
  const norm = normalizePosixLower(candidatePath);
  if (!norm) return true;
  for (const root of blockedRoots) {
    if (!root) continue;
    const normRoot = normalizePosixLower(root);
    if (norm === normRoot || norm.startsWith(`${normRoot}/`)) return true;
  }
  const segments = norm.split('/').filter(Boolean);
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i]!;
    if (SENSITIVE_PATH_SEGMENTS.has(seg) || seg.startsWith('.omnimux')) return true;
    const next = segments[i + 1];
    if (seg === '.config' && next === 'gh') return true;
    if (seg === 'library' && next === 'keychains') return true;
  }
  const base = segments[segments.length - 1] ?? '';
  if (!base) return true;
  if (SENSITIVE_BASENAMES.has(base)) return true;
  if (SENSITIVE_NAME_PREFIXES.some((prefix) => base.startsWith(prefix))) return true;
  const ext = extensionOf(base);
  if (SENSITIVE_EXTENSIONS.has(ext)) return true;
  return false;
}

function validateSafeSingleSegment(rawName: unknown, code: 'name-required' | 'invalid-name' = 'invalid-name'): string {
  if (typeof rawName !== 'string') {
    throw new ProjectPathError(code, 'Name must be a non-empty string');
  }
  const trimmed = rawName.trim();
  if (!trimmed) {
    throw new ProjectPathError(code, 'Name is required');
  }
  if (
    trimmed === '.'
    || trimmed === '..'
    || trimmed.startsWith('.')
    || trimmed.includes('/')
    || trimmed.includes('\\')
    || /[\u0000-\u001f]/.test(trimmed)
    || /^[A-Za-z]:/.test(trimmed)
  ) {
    throw new ProjectPathError('invalid-name', 'Invalid file or folder name');
  }
  return trimmed;
}

async function resolveSensitiveBlockedRoots(): Promise<string[]> {
  const roots = [...SENSITIVE_STATIC_ROOTS];
  const dshHome = process.env.DSH_HOME?.trim();
  if (dshHome) {
    const resolvedHome = resolve(dshHome);
    roots.push(resolvedHome);
    const canonicalHome = await realpath(resolvedHome).catch((err) => {
      console.debug?.('[omnimux-workflow] DSH_HOME realpath skipped:', messageOf(err));
      return resolvedHome;
    });
    if (canonicalHome && canonicalHome !== resolvedHome) {
      roots.push(canonicalHome);
    }
  }
  return roots;
}

async function openSourceRegularNoFollow(srcPath: string, signal?: AbortSignal): Promise<{ handle: FileHandle; stat: BigIntStats }> {
  try {
    return await openRegularFile(srcPath, signal, true);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === 'ELOOP' || code === 'EMLINK') {
      throw new ProjectPathError('path-denied', 'Symbolic links are not allowed');
    }
    if (code === 'not-a-file') {
      throw new ProjectPathError('not-a-file', 'Source path is not a regular file');
    }
    if (code === 'ENOENT') {
      throw new ProjectStoreError('not-found', 'Source file not found');
    }
    throw error;
  }
}

async function resolveNearestExistingRealpath(targetPath: string, signal?: AbortSignal): Promise<string> {
  let cursor = resolve(targetPath);
  const suffix: string[] = [];
  while (true) {
    signal?.throwIfAborted();
    try {
      await lstat(cursor);
      const canonical = await realpath(cursor).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') {
          throw new ProjectPathError('path-denied', 'dangling path symlink');
        }
        if (error.code === 'ENOTDIR') {
          throw new ProjectPathError('not-a-directory', 'Path traverses a non-directory entry');
        }
        throw error;
      });
      return resolve(canonical, ...suffix);
    } catch (error) {
      if (error instanceof ProjectPathError) throw error;
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOTDIR') {
        throw new ProjectPathError('not-a-directory', 'Path traverses a non-directory entry');
      }
      if (code !== 'ENOENT') throw error;
      const parent = resolve(cursor, '..');
      if (parent === cursor) return resolve(targetPath);
      suffix.unshift(basename(cursor));
      cursor = parent;
    }
  }
}

async function openDestTempNoFollow(tempPath: string): Promise<FileHandle> {
  const noFollow = constants.O_NOFOLLOW ?? 0;
  try {
    return await open(tempPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | noFollow, 0o644);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === 'ELOOP' || code === 'EMLINK') {
      throw new ProjectPathError('path-denied', 'Symbolic links are not allowed');
    }
    throw error;
  }
}

const STATUS_BY_CODE: Record<string, number> = {
  'invalid-json': 400,
  'invalid-cwd': 400,
  'invalid-library-root': 400,
  'invalid-project-root': 400,
  'invalid-id': 400,
  'name-required': 400,
  'invalid-name': 400,
  'invalid-path': 400,
  'not-a-file': 400,
  'not-a-directory': 400,
  'title-required': 400,
  'title-too-long': 400,
  'title-invalid': 400,
  'directory-create-failed': 500,
  'session-required': 400,
  'body-too-large': 413,
  'unsupported-media': 415,
  'project-not-found': 404,
  'page-not-found': 404,
  'cannot-delete-last-page': 400,
  'project-root-missing': 404,
  'project-exists': 409,
  'project-record-invalid': 422,
  'invalid-workspace-dir': 400,
  'invalid-mode': 400,
  'project-lock-timeout': 409,
  'project-lock-failed': 409,
  'not-found': 404,
  'not-local': 403,
  'path-denied': 403,
  'internal': 500,
};

/** Request-body cap for JSON routes（与 canvasRoutes 一致）。 */
export const MAX_PROJECT_JSON_BODY_BYTES = MAX_JSON_BODY_BYTES;

export { sendJson, JsonBodyLimitError, readJsonBody, assertLocalWrite };

/** 只读 store：解析默认库路径但**不 mkdir**（预检必须零写盘）。 */
function scopedReadOnlyStore(libraryRootOverride?: string) {
  const libraryRoot = libraryRootOverride ?? defaultProjectLibrary();
  return { libraryRoot, store: createProjectStore({ libraryRoot, ensureLibrary: false }) };
}

export interface ProjectDispatchRequest {
  method: string;
  url: string;
  origin?: string;
  referer?: string;
  secFetchSite?: string;
  host?: string;
  secure?: boolean;
  body?: unknown;
  signal?: AbortSignal;
  importSelection?: WorkflowImportSelection;
}

export type ProjectDispatchResult = { status: number; body?: unknown };

export interface ProjectDispatcher {
  /** 判断某 path 是否属于项目路由（供 workflow dispatcher 委托前判断）。 */
  owns(path: string): boolean;
  dispatch(req: ProjectDispatchRequest): Promise<ProjectDispatchResult>;
}

/** 项目路由无状态：库根由 host 解析，不跟当前会话 cwd。 */
export function createProjectDispatcher(opts: {
  libraryRoot?: string;
  projectStore?: ProjectStore;
  sessionPageStore?: SessionPageStore;
  emitHubEvent?: (event: { type: string; payload: Record<string, unknown> }) => void;
  getAssetTrash?: () => AssetTrashLike | undefined;
  workspaceStore?: WorkspaceStore;
  mediaRevision?: (url: string) => string;
  listMediaRevision?: MediaRevision;
  resolveAssetsRoot?: (workspaceId: string) => { path: string } | null;
  resolveSessionWorkspaceDir?: (sessionId: string) => string | undefined;
} = {}): ProjectDispatcher {
  const libraryRoot = opts.libraryRoot ?? defaultProjectLibrary();
  const store = opts.projectStore ?? createProjectStore({ libraryRoot, ensureLibrary: false });
  const workspacesDir = opts.workspaceStore?.workspacesDir;
  const coverService = opts.workspaceStore ? createProjectCoverService(opts.workspaceStore, opts.mediaRevision) : undefined;
  const pointRevision = opts.mediaRevision;
  const listRevision = opts.listMediaRevision ?? (pointRevision ? async (source: string) => pointRevision(source) : undefined);
  const listCoverService = workspacesDir ? createProjectListCoverService(workspacesDir, listRevision) : undefined;

  async function resolveProjectForAsyncRoute(projectId: string, signal?: AbortSignal) {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(projectId)) {
      throw new ProjectStoreError('invalid-id', `invalid project id ${projectId}`);
    }
    signal?.throwIfAborted();
    await mkdir(libraryRoot, { recursive: true });
    const { entries: projectEntries } = await store.listForRead(signal);
    const project = projectEntries.find((row) => row.project.id === projectId)?.project;
    if (!project) {
      throw new ProjectStoreError('project-not-found', `project ${projectId} not found`);
    }
    return project;
  }

  async function resolveSafeSubpathTarget(
    projectRoot: string,
    rawSubpath: unknown,
    signal?: AbortSignal,
  ): Promise<{ safeProjectRoot: string; safeTargetDir: string }> {
    const safeProjectRoot = await resolveSafeProjectPath(projectRoot, projectRoot, signal, { rejectSymlinks: true });
    if (rawSubpath !== undefined && rawSubpath !== null && typeof rawSubpath !== 'string') {
      throw new ProjectPathError('invalid-path', 'subpath must be a string');
    }
    const subpath = typeof rawSubpath === 'string' ? rawSubpath.trim() : '';
    if (subpath !== '' && subpath !== '.') {
      const segments = subpath.replace(/\\/g, '/').split('/').filter(Boolean);
      if (segments.some((segment) => segment.startsWith('.'))) {
        throw new ProjectPathError('path-denied', 'Hidden directory segments are not allowed in subpath');
      }
    }
    const candidateDir = (subpath !== '' && subpath !== '.')
      ? resolveProjectRelPath(safeProjectRoot, subpath)
      : safeProjectRoot;
    const safeTargetDir = await resolveSafeProjectPath(candidateDir, safeProjectRoot, signal, { rejectSymlinks: true });
    return { safeProjectRoot, safeTargetDir };
  }

  async function prepareValidatedSourceFile(
    rawSrc: string,
    safeTargetDir: string,
    safeProjectRoot: string,
    blockedRoots: readonly string[],
    signal?: AbortSignal,
    expected?: SourceIdentity,
  ): Promise<{ srcHandle: FileHandle; srcStat: BigIntStats; physicalSrc: string; safeDest: string }> {
    if (typeof rawSrc !== 'string' || rawSrc.trim() === '' || rawSrc.includes('\0') || !isAbsolute(rawSrc)) {
      throw new ProjectPathError('invalid-path', 'source path must be a non-empty absolute path');
    }
    const normalizedSrc = resolve(rawSrc);
    const nearestSrc = await resolveNearestExistingRealpath(normalizedSrc, signal);
    if (
      isSensitiveSourcePath(rawSrc, blockedRoots)
      || isSensitiveSourcePath(normalizedSrc, blockedRoots)
      || isSensitiveSourcePath(nearestSrc, blockedRoots)
    ) {
      throw new ProjectPathError('path-denied', 'Access to sensitive source path is denied');
    }

    let sourceStat;
    try {
      sourceStat = await lstat(normalizedSrc);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code === 'ENOENT') {
        throw new ProjectStoreError('not-found', 'Source file not found');
      }
      if (code === 'ENOTDIR') {
        throw new ProjectPathError('not-a-directory', 'Source path traverses a non-directory entry');
      }
      throw error;
    }
    if (sourceStat.isSymbolicLink()) {
      throw new ProjectPathError('path-denied', 'Symbolic links cannot be uploaded');
    }
    if (!sourceStat.isFile()) {
      throw new ProjectPathError('not-a-file', 'Source path is not a regular file');
    }

    const physicalSrc = await realpath(normalizedSrc);
    if (isSensitiveSourcePath(physicalSrc, blockedRoots)) {
      throw new ProjectPathError('path-denied', 'Access to sensitive source path is denied');
    }

    const ext = extensionOf(physicalSrc);
    if (!ALLOWED_MIMES_BY_EXT[ext]) {
      throw new ProjectPathError('unsupported-media', `Unsupported media file extension: .${ext || 'none'}`);
    }

    const destName = validateSafeSingleSegment(basename(normalizedSrc), 'invalid-name');
    const candidateDest = join(safeTargetDir, destName);
    const safeDest = await resolveSafeProjectPath(candidateDest, safeProjectRoot, signal, { rejectSymlinks: true });

    const { handle: srcHandle, stat: srcStat } = await openSourceRegularNoFollow(physicalSrc, signal);

    try {
      if (expected && (srcStat.dev !== BigInt(expected.dev) || srcStat.ino !== BigInt(expected.ino))) {
        throw new ProjectPathError('path-denied', 'selected source file changed');
      }
      const headBuf = new Uint8Array(SNIFF_HEAD_BYTES);
      const readRes = await srcHandle.read(headBuf, 0, headBuf.length, 0);
      if (!hasValidUploadMediaSignature(headBuf.subarray(0, readRes.bytesRead), ext, srcStat.size)) {
        throw new ProjectPathError('unsupported-media', 'File content does not match the allowed extension signature');
      }
      signal?.throwIfAborted();
      return { srcHandle, srcStat, physicalSrc, safeDest };
    } catch (error) {
      await srcHandle.close().catch((closeErr) => {
        console.debug?.('[omnimux-workflow] src handle close warning:', messageOf(closeErr));
      });
      throw error;
    }
  }

  function scopedStore() {
    if (!opts.projectStore) mkdirSync(libraryRoot, { recursive: true });
    return { libraryRoot, store };
  }

  function enrich<T extends { pages?: Array<{ id: string; canvasWorkspaceId?: string }> }>(project: T) {
    return coverService ? coverService(project) : project;
  }
  const collectionRe = new RegExp(`^${PROJECT_ROUTE_PREFIX}$`);
  const libraryRe = new RegExp(`^${PROJECT_LIBRARY_PATH}$`);
  const sessionBindingRe = new RegExp(`^${PROJECT_ROUTE_PREFIX}/session-binding$`);
  const preflightRe = new RegExp(`^${PROJECT_ROUTE_PREFIX}/preflight$`);
  const coversRe = new RegExp(`^${PROJECT_ROUTE_PREFIX}/covers$`);
  const itemRe = new RegExp(`^${PROJECT_ROUTE_PREFIX}/([^/]+)$`);
  const pagesRe = new RegExp(`^${PROJECT_ROUTE_PREFIX}/([^/]+)/pages$`);
  const pageItemRe = new RegExp(`^${PROJECT_ROUTE_PREFIX}/([^/]+)/pages/([^/]+)$`);
  const filesRe = new RegExp(`^${PROJECT_ROUTE_PREFIX}/([^/]+)/files$`);
  const mkdirRe = new RegExp(`^${PROJECT_ROUTE_PREFIX}/([^/]+)/mkdir$`);
  const uploadRe = new RegExp(`^${PROJECT_ROUTE_PREFIX}/([^/]+)/upload$`);

  function owns(path: string): boolean {
    return path === PROJECT_ROUTE_PREFIX || path.startsWith(`${PROJECT_ROUTE_PREFIX}/`);
  }

  function parseMode(value: unknown): EnsureProjectMode | undefined {
    if (value === undefined || value === null || value === '') return undefined;
    if (value === 'independent' || value === 'workspace') return value;
    throw new ProjectStoreError('invalid-mode', 'mode must be independent or workspace');
  }

  function readWorkspaceDir(value: unknown): string | undefined {
    return typeof value === 'string' && value.trim() !== '' ? value : undefined;
  }

  /**
   * B2/I3：ensure/adopt 得到项目后，为缺少画布的创作页补一张空画布（写 home canvas，
   * 绑定首次打开时由 WorkspaceStore 懒拷贝到项目），避免首开撞 `workspace-not-found`。
   */
  function ensurePageCanvases(record: { pages?: Array<{ title?: unknown; canvasWorkspaceId?: unknown }> }): void {
    if (!opts.workspaceStore) return;
    for (const page of record.pages ?? []) {
      const id = typeof page.canvasWorkspaceId === 'string' ? page.canvasWorkspaceId.trim() : '';
      if (id === '') continue;
      try {
        const file = opts.workspaceStore.canvasFileOf(id);
        if (existsSync(file)) continue;
        opts.workspaceStore.create(typeof page.title === 'string' ? page.title : undefined, id);
      } catch {
        // 非法 id / 画布存储不可用：不阻断项目本身写入（打开时仍会给出明确错误）。
      }
    }
  }

  function bindingOf(store: { isInsideLibrary(dir: string): boolean }, project: { path?: string }): { bound: boolean; workspaceDir: string | null } {
    const dir = typeof project.path === 'string' ? project.path : '';
    const bound = dir !== '' && !store.isInsideLibrary(dir);
    return { bound, workspaceDir: bound ? dir : null };
  }

  async function dispatch(req: ProjectDispatchRequest): Promise<ProjectDispatchResult> {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      const method = (req.method || 'GET').toUpperCase();
      const path = decodeURIComponent(url.pathname);

      if (method === 'POST' || method === 'PATCH' || method === 'DELETE') {
        try {
          assertLocalWrite(req);
        } catch {
          return { status: 403, body: { error: 'not-local', message: 'cross-origin write refused' } };
        }
      }

      if (libraryRe.exec(path)) {
        if (method !== 'GET') {
          return { status: 404, body: { error: 'not-found', message: 'unknown route' } };
        }
        const libraryRoot = opts.libraryRoot ?? ensureLibraryRoot();
        return {
          status: 200,
          body: {
            libraryRoot,
            videosDir: resolveVideosDir(),
            displayPath: displayHomePath(libraryRoot),
          },
        };
      }

      if (sessionBindingRe.exec(path)) {
        // Issue #2104：工作区必须有项目。客户端在打开创作画布前先问这里；
        // 缺失就登记（幂等），让「工作区 → 项目 → 创作页」一步不缺。
        if (method !== 'GET') {
          return { status: 404, body: { error: 'not-found', message: 'unknown route' } };
        }
        const sessionId = (url.searchParams.get('sessionId') ?? '').trim();
        const { libraryRoot, store } = scopedStore();
        if (sessionId === '') {
          return { status: 400, body: { error: 'session-required', message: 'sessionId is required' } };
        }
        let workspaceDir: string | undefined;
        try {
          workspaceDir = opts.resolveSessionWorkspaceDir?.(sessionId);
        } catch {
          workspaceDir = undefined;
        }
        if (typeof workspaceDir !== 'string' || workspaceDir.trim() === '') {
          return { status: 200, body: { ok: true, source: 'unknown-session', libraryRoot, project: null } };
        }
        const existingByRoot = store.findByRoot(workspaceDir);
        let record = existingByRoot;
        const hadExisting = Boolean(existingByRoot);
        if (!record) {
          try {
            record = ensureWorkspaceProjectBound(store, {
              workspaceDir,
              sessionId,
              libraryRoot,
              // 必须绑到这个会话自己的画布（= 客户端兜底用的散列 id），
              // 否则项目首个创作页会指向一个并不存在的随机画布，画布页将显示空白。
              canvasWorkspaceId: sessionToWorkspaceId(sessionId),
            });
          } catch {
            record = null;
          }
        }
        if (!record) {
          // 库根之外且磁盘上也没有项目档案：不写盘，画布保持自由画布语义。
          return { status: 200, body: { ok: true, source: 'outside-library', workspaceDir, libraryRoot, project: null } };
        }
        const pages = record.pages ?? [];
        const activePage = pages.find((page) => page.id === record.activePageId) ?? pages[0] ?? null;
        return {
          status: 200,
          body: {
            ok: true,
            source: hadExisting ? 'existing' : 'registered',
            libraryRoot,
            project: {
              id: record.id,
              title: record.title,
              path: record.path,
              activePageId: record.activePageId,
              canvasWorkspaceId: activePage?.canvasWorkspaceId ?? null,
              pages,
            },
          },
        };
      }

      if (collectionRe.exec(path)) {
        if (method === 'GET') {
          const lookupPath = (url.searchParams.get('path') ?? '').trim();
          if (lookupPath !== '') {
            if (!isAbsolute(lookupPath)) {
              return { status: 400, body: { error: 'invalid-project-root', message: 'path must be absolute' } };
            }
            const { store } = scopedStore();
            const found = store.findByRoot(lookupPath);
            if (!found) {
              return { status: 200, body: { project: null } };
            }
            const rawSessionId = url.searchParams.get('sessionId');
            const sessionId = isValidSessionBindingId(rawSessionId) ? rawSessionId.trim() : null;
            const resolvedSessionPage = sessionId && opts.sessionPageStore
              ? opts.sessionPageStore.resolveForProject(sessionId, found)
              : null;
            return {
              status: 200,
              body: {
                project: { ...enrich(found), ...bindingOf(store, found) },
                ...(resolvedSessionPage?.page ? {
                  sessionPage: {
                    pageId: resolvedSessionPage.page.id,
                    canvasWorkspaceId: resolvedSessionPage.page.canvasWorkspaceId,
                    source: resolvedSessionPage.source,
                  },
                } : {}),
              },
            };
          }
          req.signal?.throwIfAborted();
          await mkdir(libraryRoot, { recursive: true });
          const { entries, owners } = await store.listForRead(req.signal);
          const summaries = entries.map(({ project, bound }) => ({ ...project, bound, workspaceDir: bound ? project.path : null }));
          const coversMode = (url.searchParams.get('covers') ?? '').trim().toLowerCase();
          if (coversMode === 'none') {
            return { status: 200, body: { projects: summaries, coversIncluded: false } };
          }
          if (!listCoverService) return { status: 200, body: { projects: summaries } };
          const projects = await listCoverService(summaries, id => owners.get(id)?.path, async id => {
            const owner = owners.get(id) ?? null;
            if (!opts.resolveAssetsRoot) return owner?.path;
            return store.withCanvasProject(id, owner, () => opts.resolveAssetsRoot?.(id)?.path);
          }, req.signal);
          return { status: 200, body: { projects } };
        }
        if (method === 'POST') {
          const problem = jsonBodyProblem(req.body);
          if (problem) return problem;
          const body = req.body as {
            title?: unknown;
            projectRoot?: unknown;
            cwd?: unknown;
            canvasWorkspaceIds?: unknown;
            mode?: unknown;
            workspaceDir?: unknown;
          };
          if (body.cwd !== undefined) {
            return { status: 400, body: { error: 'invalid-json', message: 'cwd is no longer a project library scope' } };
          }
          const { store } = scopedStore();
          const title = typeof body.title === 'string' ? body.title : undefined;
          const projectRoot = typeof body.projectRoot === 'string' && body.projectRoot.trim() !== ''
            ? body.projectRoot
            : undefined;
          const canvasWorkspaceIds = Array.isArray(body.canvasWorkspaceIds)
            ? body.canvasWorkspaceIds.filter((id): id is string => typeof id === 'string' && id.trim() !== '')
            : undefined;
          const mode = parseMode(body.mode);
          if (mode) {
            const workspaceDir = readWorkspaceDir(body.workspaceDir) ?? (mode === 'workspace' ? readWorkspaceDir(body.projectRoot) : undefined);
            if (mode === 'workspace' && !workspaceDir) {
              return { status: 400, body: { error: 'invalid-workspace-dir', message: 'workspace mode requires workspaceDir' } };
            }
            const result = await store.ensureProject({ mode, workspaceDir, title: title ?? undefined });
            ensurePageCanvases(result.project);
            return {
              status: 200,
              body: { project: result.project, action: result.action },
            };
          }
          return {
            status: 200,
            body: { project: store.create(title ?? '', { projectRoot, canvasWorkspaceIds }) },
          };
        }
        return { status: 404, body: { error: 'not-found', message: 'unknown route' } };
      }

      // 创作页集合路由 POST /api/projects/:id/pages
      const pagesMatch = pagesRe.exec(path);
      if (pagesMatch) {
        const projectId = pagesMatch[1] ?? '';
        const { store } = scopedStore();
        if (method === 'POST') {
          const problem = jsonBodyProblem(req.body);
          if (problem) return problem;
          const body = req.body as { title?: unknown; canvasWorkspaceId?: unknown; loadMemory?: unknown; sessionId?: unknown };
          const title = validateTitle(body.title);
          store.get(projectId);
          const sessionId = isValidSessionBindingId(body.sessionId) ? body.sessionId.trim() : null;
          let canvasWorkspaceId = typeof body.canvasWorkspaceId === 'string' && body.canvasWorkspaceId.trim() !== ''
            ? body.canvasWorkspaceId.trim()
            : undefined;

          let createdNewWorkspace = false;
          if (!canvasWorkspaceId) {
            if (opts.workspaceStore) {
              const newWs = opts.workspaceStore.create(title);
              canvasWorkspaceId = newWs.id;
              createdNewWorkspace = true;
            } else {
              canvasWorkspaceId = `ws_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
            }
          }

          const loadMemory = Boolean(body.loadMemory);
          let updatedProject;
          try {
            updatedProject = store.addPage(projectId, title, { canvasWorkspaceId, loadMemory });
          } catch (error) {
            if (createdNewWorkspace && canvasWorkspaceId && opts.workspaceStore) {
              try {
                opts.workspaceStore.remove(canvasWorkspaceId);
              } catch (cleanupError) {
                console.debug?.('[omnimux-workflow] rollback workspace remove warning:', messageOf(cleanupError));
              }
            }
            throw error;
          }

          const newPage = updatedProject.pages?.find((p) => p.canvasWorkspaceId === canvasWorkspaceId);
          let binding = null;
          if (sessionId && newPage && opts.sessionPageStore) {
            binding = opts.sessionPageStore.set({
              sessionId,
              projectId: updatedProject.id,
              projectPath: updatedProject.path,
              pageId: newPage.id,
              canvasWorkspaceId: newPage.canvasWorkspaceId,
            });
            opts.emitHubEvent?.({
              type: 'omnimux:workflow:session-page-changed',
              payload: {
                sessionId,
                projectId: updatedProject.id,
                projectPath: updatedProject.path,
                pageId: newPage.id,
                pageTitle: newPage.title,
                canvasWorkspaceId: newPage.canvasWorkspaceId,
                openCanvas: false,
                source: 'http',
                updatedAt: binding.updatedAt,
              },
            });
          }

          return {
            status: 200,
            body: {
              project: updatedProject,
              page: newPage,
              ...(binding ? { binding } : {}),
            },
          };
        }
        return { status: 404, body: { error: 'not-found', message: 'unknown route' } };
      }

      // 创作页单项路由 PATCH/DELETE /api/projects/:id/pages/:pageId
      const pageItemMatch = pageItemRe.exec(path);
      if (pageItemMatch) {
        const projectId = pageItemMatch[1] ?? '';
        const pageId = pageItemMatch[2] ?? '';
        const { store } = scopedStore();
        if (method === 'PATCH') {
          const problem = jsonBodyProblem(req.body);
          if (problem) return problem;
          const body = req.body as { title?: unknown; active?: unknown; sessionId?: unknown };
          if (typeof body.title === 'string') {
            return { status: 200, body: { project: store.renamePage(projectId, pageId, body.title) } };
          }
          if (body.active === true) {
            const sessionId = isValidSessionBindingId(body.sessionId) ? body.sessionId.trim() : null;
            if (sessionId && opts.sessionPageStore) {
              const project = store.get(projectId);
              const page = project.pages?.find((p) => p.id === pageId);
              if (!page) {
                throw new ProjectStoreError('page-not-found', `page ${pageId} not found in project ${projectId}`);
              }
              const binding = opts.sessionPageStore.set({
                sessionId,
                projectId: project.id,
                projectPath: project.path,
                pageId: page.id,
                canvasWorkspaceId: page.canvasWorkspaceId,
              });
              opts.emitHubEvent?.({
                type: 'omnimux:workflow:session-page-changed',
                payload: {
                  sessionId,
                  projectId: project.id,
                  projectPath: project.path,
                  pageId: page.id,
                  pageTitle: page.title,
                  canvasWorkspaceId: page.canvasWorkspaceId,
                  openCanvas: false,
                  source: 'http',
                  updatedAt: binding.updatedAt,
                },
              });
              return { status: 200, body: { project, page, binding } };
            }
            return { status: 200, body: { project: store.setActivePage(projectId, pageId) } };
          }
          return { status: 400, body: { error: 'invalid-json', message: 'title or active is required' } };
        }
        if (method === 'DELETE') {
          const existing = store.get(projectId);
          const existingPages = existing.pages ?? [];
          const targetPage = existingPages.find((p) => p.id === pageId);
          if (!targetPage) {
            throw new ProjectStoreError('page-not-found', `page ${pageId} not found in project ${projectId}`);
          }
          if (existingPages.length <= 1) {
            throw new ProjectStoreError('cannot-delete-last-page', '项目至少需要保留一个创作页');
          }
          const bodyObj = req.body && typeof req.body === 'object' ? req.body as { sessionId?: unknown } : null;
          const rawSessionId = bodyObj?.sessionId ?? url.searchParams.get('sessionId');
          const sessionId = isValidSessionBindingId(rawSessionId) ? rawSessionId.trim() : null;
          let canvasSnapshot = null;
          if (opts.workspaceStore) {
            try {
              canvasSnapshot = opts.workspaceStore.get(targetPage.canvasWorkspaceId);
            } catch {
              canvasSnapshot = null;
            }
          }
          const trash = opts.getAssetTrash?.();
          let trashedId: string | null = null;
          if (trash && typeof trash.moveToTrash === 'function') {
            const moved = await trash.moveToTrash({
              kind: 'creation_page',
              sourcePlugin: 'omnimux-workflow',
              originalId: targetPage.id,
              title: targetPage.title,
              subtitle: existing.title,
              category: 'creation_page',
              payload: {
                projectId: existing.id,
                projectPath: existing.path,
                page: targetPage,
                canvasSnapshot,
              },
            });
            trashedId = moved?.item?.id ?? null;
          }
          const updated = store.removePage(projectId, pageId);
          if (opts.workspaceStore) {
            try {
              opts.workspaceStore.removeFromProject(existing.path, targetPage.canvasWorkspaceId);
            } catch (removeError) {
              console.debug?.('[omnimux-workflow] deleted page project canvas cleanup warning:', messageOf(removeError));
            }
            try {
              opts.workspaceStore.remove(targetPage.canvasWorkspaceId);
            } catch (removeError) {
              console.debug?.('[omnimux-workflow] deleted page home canvas cleanup warning:', messageOf(removeError));
            }
          }
          opts.sessionPageStore?.removeByCanvasWorkspaceId(targetPage.canvasWorkspaceId);
          const nextPage = updated.pages?.find((p) => p.id === updated.activePageId)
            ?? updated.pages?.[0]
            ?? null;
          if (sessionId && nextPage && opts.sessionPageStore && !opts.sessionPageStore.get(sessionId)) {
            const binding = opts.sessionPageStore.set({
              sessionId,
              projectId: updated.id,
              projectPath: updated.path,
              pageId: nextPage.id,
              canvasWorkspaceId: nextPage.canvasWorkspaceId,
            });
            opts.emitHubEvent?.({
              type: 'omnimux:workflow:session-page-changed',
              payload: {
                sessionId,
                projectId: updated.id,
                projectPath: updated.path,
                pageId: nextPage.id,
                pageTitle: nextPage.title,
                canvasWorkspaceId: nextPage.canvasWorkspaceId,
                openCanvas: false,
                source: 'http',
                updatedAt: binding.updatedAt,
              },
            });
          }
          return {
            status: 200,
            body: {
              ok: true,
              trashedId,
              project: updated,
              nextPage,
              nextWorkspaceId: nextPage?.canvasWorkspaceId ?? null,
            },
          };
        }
        return { status: 404, body: { error: 'not-found', message: 'unknown route' } };
      }

      // 物理工作区文件列表 GET /api/projects/:id/files（全异步 I/O，不阻塞 Host 主线程）
      const filesMatch = filesRe.exec(path);
      if (filesMatch) {
        if (method !== 'GET') return { status: 404, body: { error: 'not-found', message: 'unknown route' } };
        const projectId = filesMatch[1] ?? '';
        const project = await resolveProjectForAsyncRoute(projectId, req.signal);
        const projectRoot = resolve(project.path);
        const rawSubpath = url.searchParams.get('subpath') || '';
        let candidateDir = projectRoot;
        if (rawSubpath !== '' && rawSubpath !== '.') {
          candidateDir = resolveProjectRelPath(projectRoot, rawSubpath);
        }
        const targetDir = await resolveSafeProjectPath(candidateDir, projectRoot, req.signal);
        const currentSubpath = toProjectRelativePath(projectRoot, candidateDir);
        let dirEntries;
        try {
          dirEntries = await readdir(targetDir, { withFileTypes: true });
        } catch (error) {
          req.signal?.throwIfAborted();
          const code = (error as NodeJS.ErrnoException)?.code;
          if (code === 'ENOENT' || code === 'ENOTDIR') {
            return { status: 200, body: { items: [], currentSubpath } };
          }
          throw error;
        }
        const visibleEntries = dirEntries.filter((entry) => !entry.name.startsWith('.'));
        const resolvedItems = await mapConcurrent(visibleEntries, 8, async (entry) => {
          const full = join(targetDir, entry.name);
          let isFolder = entry.isDirectory();
          let size = 0;
          let updatedAt = '';
          try {
            if (entry.isSymbolicLink()) {
              // Symlinks must resolve inside projectRoot; escaping or dangling links are omitted.
              const safeTarget = await resolveSafeProjectPath(full, projectRoot, req.signal);
              const st = await stat(safeTarget);
              isFolder = st.isDirectory();
              size = isFolder ? 0 : st.size;
              updatedAt = st.mtime.toISOString();
            } else {
              const st = await lstat(full);
              if (st.isSymbolicLink()) {
                const safeTarget = await resolveSafeProjectPath(full, projectRoot, req.signal);
                const targetStat = await stat(safeTarget);
                isFolder = targetStat.isDirectory();
                size = isFolder ? 0 : targetStat.size;
                updatedAt = targetStat.mtime.toISOString();
              } else {
                isFolder = st.isDirectory();
                size = isFolder ? 0 : st.size;
                updatedAt = st.mtime.toISOString();
              }
            }
          } catch (error) {
            req.signal?.throwIfAborted();
            if (error instanceof ProjectPathError) {
              return null;
            }
            if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
              updatedAt = '';
            }
          }
          return {
            id: currentSubpath ? `${currentSubpath}/${entry.name}` : entry.name,
            name: entry.name,
            isFolder,
            size,
            updatedAt,
            type: inferMediaType(entry.name),
          };
        }, req.signal);
        const items = resolvedItems.filter((item): item is NonNullable<typeof item> => item !== null);
        items.sort((a, b) => {
          if (a.isFolder !== b.isFolder) return a.isFolder ? -1 : 1;
          return a.name.localeCompare(b.name);
        });
        return { status: 200, body: { items, currentSubpath } };
      }

      // 物理工作区新建文件夹 POST /api/projects/:id/mkdir（全异步 I/O + 非符号链接校验）
      const mkdirMatch = mkdirRe.exec(path);
      if (mkdirMatch) {
        if (method !== 'POST') return { status: 404, body: { error: 'not-found', message: 'unknown route' } };
        const projectId = mkdirMatch[1] ?? '';
        const project = await resolveProjectForAsyncRoute(projectId, req.signal);
        const problem = jsonBodyProblem(req.body);
        if (problem) return problem;
        const body = req.body as { name?: unknown; subpath?: unknown };
        const name = validateSafeSingleSegment(body.name, 'name-required');
        const projectRoot = resolve(project.path);
        const { safeProjectRoot, safeTargetDir: safeParentDir } = await resolveSafeSubpathTarget(projectRoot, body.subpath, req.signal);
        const safeTargetDir = await resolveSafeProjectPath(join(safeParentDir, name), safeProjectRoot, req.signal, { rejectSymlinks: true });
        await mkdir(safeTargetDir, { recursive: true });
        return { status: 200, body: { ok: true, name, path: safeTargetDir } };
      }

      // 物理工作区上传文件 POST /api/projects/:id/upload（全异步 I/O + 敏感路径/魔数/符号链接隔离）
      const uploadMatch = uploadRe.exec(path);
      if (uploadMatch) {
        if (method !== 'POST') return { status: 404, body: { error: 'not-found', message: 'unknown route' } };
        const projectId = uploadMatch[1] ?? '';
        const project = await resolveProjectForAsyncRoute(projectId, req.signal);
        const problem = jsonBodyProblem(req.body);
        if (problem) return problem;
        const body = req.body as { paths?: unknown; subpath?: unknown };
        if (!Array.isArray(body.paths)) {
          throw new ProjectPathError('invalid-path', 'paths must be an array of absolute file paths');
        }
        if (body.paths.length > MAX_UPLOAD_PATHS) {
          throw new ProjectPathError('invalid-path', `At most ${MAX_UPLOAD_PATHS} paths per upload`);
        }
        for (const item of body.paths) {
          if (typeof item !== 'string') {
            throw new ProjectPathError('invalid-path', 'Every upload path must be a string');
          }
        }
        const paths = body.paths as string[];
        let selection;
        try {
          selection = await req.importSelection?.prepare(paths);
        } catch {
          throw new ProjectPathError('path-denied', 'select the original files again');
        }
        const projectRoot = resolve(project.path);
        const { safeProjectRoot, safeTargetDir } = await resolveSafeSubpathTarget(projectRoot, body.subpath, req.signal);
        const blockedRoots = await resolveSensitiveBlockedRoots();
        const prepared: Array<{ srcHandle: FileHandle; srcStat: BigIntStats; physicalSrc: string; safeDest: string }> = [];
        try {
          for (const src of paths) {
            prepared.push(await prepareValidatedSourceFile(
              src, safeTargetDir, safeProjectRoot, blockedRoots, req.signal, selection?.get(resolve(src)),
            ));
          }
          req.signal?.throwIfAborted();
          await mkdir(safeTargetDir, { recursive: true });
          for (const { srcHandle, srcStat, physicalSrc, safeDest } of prepared) {
            const existingDestStat = await lstat(safeDest, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
              if (error.code === 'ENOENT') return null;
              throw error;
            });
            if (existingDestStat?.isSymbolicLink()) {
              throw new ProjectPathError('path-denied', 'Symbolic links are not allowed');
            }
            if (
              existingDestStat
              && ((existingDestStat.dev === srcStat.dev && existingDestStat.ino === srcStat.ino) || physicalSrc === safeDest)
            ) {
              continue;
            }
            const tmpDest = join(safeTargetDir, `.omnimux-upload-${randomUUID()}.tmp`);
            let destHandle: FileHandle | undefined;
            let renamed = false;
            try {
              destHandle = await openDestTempNoFollow(tmpDest);
              await copyHandleContents(srcHandle, destHandle, req.signal);
              await destHandle.close();
              destHandle = undefined;
              const recheckDestStat = await lstat(safeDest, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
                if (error.code === 'ENOENT') return null;
                throw error;
              });
              if (recheckDestStat?.isSymbolicLink()) {
                throw new ProjectPathError('path-denied', 'Symbolic links are not allowed');
              }
              await rename(tmpDest, safeDest);
              renamed = true;
            } finally {
              await destHandle?.close().catch((err) => {
                console.debug?.('[omnimux-workflow] dest handle close warning:', messageOf(err));
              });
              if (!renamed) {
                await unlink(tmpDest).catch((err) => {
                  if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
                    console.debug?.('[omnimux-workflow] temp upload cleanup warning:', messageOf(err));
                  }
                });
              }
            }
          }
        } finally {
          for (const { srcHandle } of prepared) {
            await srcHandle.close().catch((err) => {
              console.debug?.('[omnimux-workflow] src handle close warning:', messageOf(err));
            });
          }
        }
        return { status: 200, body: { ok: true } };
      }

      if (coversRe.exec(path)) {
        if (method !== 'POST') {
          return { status: 404, body: { error: 'not-found', message: 'unknown route' } };
        }
        const problem = jsonBodyProblem(req.body);
        if (problem) return problem;
        const body = req.body as { ids?: unknown };
        if (!Array.isArray(body.ids)) {
          return { status: 400, body: { error: 'invalid-json', message: 'ids must be an array' } };
        }
        const requestedIds = new Set(
          body.ids
            .filter((item): item is string => typeof item === 'string' && item.trim() !== '')
            .map((item) => item.trim())
            .slice(0, 64),
        );
        if (requestedIds.size === 0) {
          return { status: 200, body: { covers: {} } };
        }
        req.signal?.throwIfAborted();
        await mkdir(libraryRoot, { recursive: true });
        const { entries, owners } = await store.listForRead(req.signal);
        const targetSummaries = entries
          .filter(({ project }) => requestedIds.has(project.id))
          .map(({ project, bound }) => ({ ...project, bound, workspaceDir: bound ? project.path : null }));
        if (targetSummaries.length === 0) {
          return { status: 200, body: { covers: {} } };
        }
        const enriched = listCoverService
          ? await listCoverService(targetSummaries, id => owners.get(id)?.path, async id => {
              const owner = owners.get(id) ?? null;
              if (!opts.resolveAssetsRoot) return owner?.path;
              return store.withCanvasProject(id, owner, () => opts.resolveAssetsRoot?.(id)?.path);
            }, req.signal)
          : targetSummaries.map((project) => ({
              ...project,
              cover: { kind: 'empty' as const },
              pages: project.pages.map((page) => ({ ...page, cover: { kind: 'empty' as const } })),
            }));
        const covers = Object.fromEntries(
          enriched.map((project) => [
            project.id,
            {
              cover: project.cover,
              pages: project.pages.map((page) => ({ id: page.id, cover: 'cover' in page ? page.cover : undefined })),
            },
          ]),
        );
        return { status: 200, body: { covers } };
      }

      if (preflightRe.exec(path)) {
        if (method !== 'POST') {
          return { status: 404, body: { error: 'not-found', message: 'unknown route' } };
        }
        const problem = jsonBodyProblem(req.body);
        if (problem) return problem;
        const body = req.body as { mode?: unknown; workspaceDir?: unknown; projectRoot?: unknown; title?: unknown };
        const { store } = scopedReadOnlyStore(opts.libraryRoot);
        // 只读：不建库根、不建画布、不写 registry、不动 project.json。
        const mode = parseMode(body.mode);
        const result = await store.preflightProject({
          ...(mode ? { mode } : {}),
          workspaceDir: readWorkspaceDir(body.workspaceDir),
          projectRoot: readWorkspaceDir(body.projectRoot),
          title: typeof body.title === 'string' ? body.title : undefined,
        });
        // 只读：不建画布、不写 registry、不动 project.json。
        return { status: 200, body: result };
      }

      const itemMatch = itemRe.exec(path);
      if (itemMatch) {
        const id = itemMatch[1] ?? '';
        if (id === 'library') {
          return { status: 404, body: { error: 'not-found', message: 'unknown route' } };
        }
        const { store } = scopedStore();
        if (method === 'GET') {
          return { status: 200, body: { project: enrich(store.get(id)) } };
        }
        if (method === 'PATCH') {
          const problem = jsonBodyProblem(req.body);
          if (problem) return problem;
          const body = req.body as { title?: unknown };
          if (typeof body.title === 'string') {
            return { status: 200, body: { project: store.rename(id, body.title) } };
          }
          return { status: 400, body: { error: 'invalid-json', message: 'title is required' } };
        }
        if (method === 'DELETE') {
          const mode = (url.searchParams.get('mode') ?? '').trim();
          if (mode !== '' && mode !== 'purge') {
            return { status: 400, body: { error: 'invalid-mode', message: 'DELETE mode must be purge when provided' } };
          }
          const purge = mode === 'purge';
          // 先只读收集项目档案与画布快照，放入统一垃圾箱成功后再摘除项目档案。
          const canvasIds: string[] = [];
          const canvases: unknown[] = [];
          let recordSnapshot: ReturnType<ProjectStore['get']> | null = null;
          try {
            recordSnapshot = store.get(id);
            for (const page of recordSnapshot.pages ?? []) {
              const wsId = typeof page.canvasWorkspaceId === 'string' ? page.canvasWorkspaceId.trim() : '';
              if (wsId === '') continue;
              canvasIds.push(wsId);
              if (purge && opts.workspaceStore) {
                try {
                  canvases.push(opts.workspaceStore.get(wsId));
                } catch {
                  // Canvas may not be persisted on disk yet.
                }
              }
            }
          } catch (lookupError) {
            console.debug?.('[omnimux-workflow] delete project pre-lookup warning:', messageOf(lookupError));
          }
          const trash = opts.getAssetTrash?.();
          let trashedId: string | null = null;
          if (recordSnapshot && trash && typeof trash.moveToTrash === 'function') {
            const dotOmnimuxDir = join(recordSnapshot.path, '.omnimux');
            const assetsJsonPath = join(dotOmnimuxDir, 'assets.json');
            let canStageAssetsJson = false;
            if (purge && existsSync(assetsJsonPath)) {
              try {
                assertProjectWriteSafe(assetsJsonPath, recordSnapshot.path);
                const dirSt = lstatSync(dotOmnimuxDir);
                const fileSt = lstatSync(assetsJsonPath);
                canStageAssetsJson = dirSt.isDirectory() && !dirSt.isSymbolicLink() && fileSt.isFile() && !fileSt.isSymbolicLink();
              } catch (stageCheckError) {
                console.debug?.('[omnimux-workflow] assets.json staging check skipped:', messageOf(stageCheckError));
              }
            }
            const moved = await trash.moveToTrash({
              kind: 'project',
              sourcePlugin: 'omnimux-workflow',
              originalId: recordSnapshot.id,
              title: recordSnapshot.title,
              subtitle: `${recordSnapshot.pages?.length ?? 0} 个创作页`,
              category: 'project',
              ...(canStageAssetsJson ? {
                trustedRoot: dotOmnimuxDir,
                stagedFiles: [{ sourcePath: assetsJsonPath, relPath: 'assets.json' }],
              } : {}),
              payload: {
                record: recordSnapshot,
                wasExternal: !store.isInsideLibrary(recordSnapshot.path),
                wasPurge: purge,
                canvases,
              },
            });
            trashedId = moved?.item?.id ?? null;
          }
          store.remove(id, { purge });
          if (purge && opts.workspaceStore) {
            // 档案已摘除，再级联清 home canvas 副本；单个失败不阻断整体删除。
            for (const wsId of canvasIds) {
              try {
                opts.workspaceStore.remove(wsId);
              } catch (removeError) {
                console.debug?.('[omnimux-workflow] home canvas cleanup warning:', messageOf(removeError));
              }
            }
          }
          if (opts.sessionPageStore) {
            for (const wsId of canvasIds) {
              opts.sessionPageStore.removeByCanvasWorkspaceId(wsId);
            }
          }
          return { status: 200, body: { ok: true, trashedId } };
        }
        return { status: 404, body: { error: 'not-found', message: 'unknown route' } };
      }

      return { status: 404, body: { error: 'not-found', message: 'unknown route' } };
    } catch (error) {
      if (error instanceof ProjectPathError) {
        return { status: STATUS_BY_CODE[error.code] ?? 400, body: { error: error.code, message: error.message } };
      }
      if (error instanceof ProjectStoreError) {
        return { status: STATUS_BY_CODE[error.code] ?? 400, body: { error: error.code, message: error.message } };
      }
      if (isEnsureProjectError(error)) {
        return { status: STATUS_BY_CODE[error.code] ?? 400, body: { error: error.code, message: error.message } };
      }
      return { status: 500, body: { error: 'internal', message: messageOf(error) } };
    }
  }

  return { owns, dispatch };
}
