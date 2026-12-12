import { existsSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { formatFfmpegInstallHint } from './ffmpegHint.ts';

export { formatFfmpegInstallHint };

export const FFMPEG_ENV_KEYS = Object.freeze([
  'OMNIMUX_FFMPEG_PATH',
  'OMNIMUX_VIDEO_FFMPEG_PATH',
  'DSH_VIDEO_FFMPEG_PATH',
  'FFMPEG_PATH',
]);

const MANAGED_FFMPEG_REL = Object.freeze(['omnimux', 'tools', 'ffmpeg', 'bin']);
const MAX_WINGET_SCAN_ENTRIES = 64;

export interface FfmpegResolverLike {
  getCached?: () => { ffmpeg?: string; ffprobe?: string; missing?: boolean } | null | undefined;
  getConfiguredPath?: () => { configuredPath?: string; source?: string; invalid?: boolean } | null | undefined;
  resolveAsync?: (opts?: Record<string, unknown>) => Promise<{
    ffmpeg?: string;
    ffprobe?: string;
    missing?: boolean;
  }>;
}

let defaultFfmpegResolverGetter: (() => FfmpegResolverLike | undefined) | null = null;

/** Register a lazy Hub `ffmpegResolver` seam getter (cleared on plugin dispose). */
export function setWorkflowFfmpegResolverGetter(getter: (() => FfmpegResolverLike | undefined) | null) {
  defaultFfmpegResolverGetter = typeof getter === 'function' ? getter : null;
}

function pathApiFor(platform: string = process.platform, sample = '') {
  if (platform === 'win32' || /^[A-Za-z]:[\\/]/.test(sample) || sample.includes('\\')) {
    return path.win32;
  }
  return path.posix;
}

/** Trim whitespace and strip one matching outer pair of quotes from a path. */
export function normalizeConfiguredPath(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  if (/[\0\r\n]/.test(raw) || raw.length > 4096) return '';
  let value = raw.trim();
  if (value.length >= 2) {
    const first = value[0];
    const last = value[value.length - 1];
    if ((first === '"' && last === '"') || (first === '\'' && last === '\'')) {
      value = value.slice(1, -1).trim();
    }
  }
  return value;
}

function inspectConfiguredValue(raw: unknown): { present: boolean; ok: boolean; value: string } {
  if (raw === undefined || raw === null) return { present: false, ok: true, value: '' };
  if (typeof raw !== 'string') return { present: true, ok: false, value: '' };
  if (raw.trim() === '') return { present: false, ok: true, value: '' };
  const cleaned = normalizeConfiguredPath(raw);
  return cleaned ? { present: true, ok: true, value: cleaned } : { present: true, ok: false, value: '' };
}

function inspectEnvOverride(env: Record<string, string | undefined>): { present: boolean; ok: boolean; value: string } {
  for (const key of FFMPEG_ENV_KEYS) {
    const inspected = inspectConfiguredValue(env?.[key]);
    if (inspected.present) return inspected;
  }
  return { present: false, ok: true, value: '' };
}

function expandConfiguredBinaryCandidates(
  kind: 'ffmpeg' | 'ffprobe',
  configured: string,
  isDir: boolean,
  platform: string,
): string[] {
  const api = pathApiFor(platform, configured);
  const isWin = platform === 'win32' || /\.exe$/i.test(configured) || api === path.win32;
  const ext = isWin ? '.exe' : '';
  const targetName = `${kind}${ext}`;
  if (isDir) {
    return [api.join(configured, targetName), api.join(configured, 'bin', targetName)];
  }
  const base = api.basename(configured);
  const dir = api.dirname(configured);
  const sibling = dir && dir !== '.' ? api.join(dir, targetName) : targetName;
  if (kind === 'ffprobe') {
    if (/^ffprobe(?:\.exe)?$/i.test(base)) {
      return isWin && !/\.exe$/i.test(base) ? [configured, `${configured}.exe`] : [configured];
    }
    return [sibling];
  }
  if (/^ffprobe(?:\.exe)?$/i.test(base)) {
    return [sibling];
  }
  return isWin && !/\.exe$/i.test(base) ? [configured, `${configured}.exe`] : [configured];
}

function staticFallbackDirs(platform: string, env: Record<string, string | undefined>, homeDir: string): string[] {
  const api = pathApiFor(platform, homeDir);
  const isWin = platform === 'win32';
  const dshHome = normalizeConfiguredPath(env?.DSH_HOME) || api.join(homeDir, '.dsh');
  const seen = new Set<string>();
  const dirs: string[] = [];
  const add = (dir: string) => {
    const trimmed = String(dir ?? '').trim();
    if (!trimmed) return;
    const key = isWin ? trimmed.toLowerCase() : trimmed;
    if (seen.has(key)) return;
    seen.add(key);
    dirs.push(trimmed);
  };

  add(api.join(dshHome, ...MANAGED_FFMPEG_REL));
  if (isWin) {
    const userProfile = normalizeConfiguredPath(env?.USERPROFILE) || homeDir;
    const localAppData = normalizeConfiguredPath(env?.LOCALAPPDATA) || (userProfile ? api.join(userProfile, 'AppData', 'Local') : '');
    const programFiles = normalizeConfiguredPath(env?.ProgramFiles || env?.PROGRAMFILES) || 'C:\\Program Files';
    const programFilesX86 = normalizeConfiguredPath(env?.['ProgramFiles(x86)']) || 'C:\\Program Files (x86)';
    const programData = normalizeConfiguredPath(env?.ProgramData) || 'C:\\ProgramData';
    if (localAppData) {
      add(api.join(localAppData, 'Microsoft', 'WinGet', 'Links'));
      add(api.join(localAppData, 'Programs', 'ffmpeg', 'bin'));
    }
    const scoop = normalizeConfiguredPath(env?.SCOOP);
    if (scoop) add(api.join(scoop, 'shims'));
    if (userProfile) add(api.join(userProfile, 'scoop', 'shims'));
    const choco = normalizeConfiguredPath(env?.ChocolateyInstall);
    if (choco) add(api.join(choco, 'bin'));
    if (programData) add(api.join(programData, 'chocolatey', 'bin'));
    add('C:\\ffmpeg\\bin');
    add(api.join(programFiles, 'ffmpeg', 'bin'));
    add(api.join(programFilesX86, 'ffmpeg', 'bin'));
  } else {
    const localBin = api.join(normalizeConfiguredPath(env?.HOME) || homeDir, '.local', 'bin');
    for (const dir of [localBin, '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin']) {
      add(dir);
    }
  }
  return dirs;
}

async function scanWinGetBinsAsync(
  env: Record<string, string | undefined>,
  homeDir: string,
  readdirFn = readdir,
): Promise<string[]> {
  const api = path.win32;
  const userProfile = normalizeConfiguredPath(env?.USERPROFILE) || homeDir;
  const localAppData = normalizeConfiguredPath(env?.LOCALAPPDATA) || (userProfile ? api.join(userProfile, 'AppData', 'Local') : '');
  if (!localAppData) return [];
  const packagesDir = api.join(localAppData, 'Microsoft', 'WinGet', 'Packages');
  const out: string[] = [];
  try {
    const entries = await readdirFn(packagesDir, { withFileTypes: true });
    let count = 0;
    for (const entry of entries) {
      if (count >= MAX_WINGET_SCAN_ENTRIES) break;
      if (!entry?.isDirectory?.() || !/ffmpeg/i.test(entry.name)) continue;
      count += 1;
      const pkgRoot = api.join(packagesDir, entry.name);
      out.push(api.join(pkgRoot, 'bin'), pkgRoot);
      try {
        let subCount = 0;
        for (const sub of await readdirFn(pkgRoot, { withFileTypes: true })) {
          if (subCount >= 8) break;
          if (!sub?.isDirectory?.()) continue;
          subCount += 1;
          out.push(api.join(pkgRoot, sub.name, 'bin'));
        }
      } catch (err: unknown) {
        const code = (err as { code?: string })?.code;
        if (code && code !== 'ENOENT' && code !== 'EACCES') {
          console.warn('[omnimux-workflow] WinGet subdir scan warning:', code);
        }
      }
    }
  } catch (err: unknown) {
    const code = (err as { code?: string })?.code;
    if (code && code !== 'ENOENT' && code !== 'EACCES') {
      console.warn('[omnimux-workflow] WinGet scan warning:', code);
    }
  }
  return out;
}

/**
 * Resolve `ffmpeg` or `ffprobe` asynchronously without blocking the Host thread.
 * Prefers the Hub `ffmpegResolver` seam when available.
 */
export async function resolveWorkflowFfmpegCandidatesAsync(
  kind: 'ffmpeg' | 'ffprobe',
  opts: {
    ffmpegResolver?: FfmpegResolverLike;
    env?: Record<string, string | undefined>;
    platform?: string;
    homeDir?: string;
    statFn?: typeof stat;
    readdirFn?: typeof readdir;
  } = {},
): Promise<string[]> {
  const platform = opts.platform ?? process.platform;
  const resolver = opts.ffmpegResolver ?? (opts.env === undefined ? defaultFfmpegResolverGetter?.() : undefined);
  if (resolver && typeof resolver.resolveAsync === 'function') {
    const resolved = await resolver.resolveAsync({ requireFfprobe: kind === 'ffprobe', platform });
    if (resolved && !resolved.missing && resolved[kind]) {
      return [resolved[kind]!];
    }
    return [];
  }

  const env = opts.env ?? process.env;
  const homeDir = opts.homeDir ?? (normalizeConfiguredPath(env?.HOME || env?.USERPROFILE) || homedir());
  const api = pathApiFor(platform, homeDir);
  const ext = platform === 'win32' ? '.exe' : '';
  const binaryName = `${kind}${ext}`;

  const envInspected = inspectEnvOverride(env);
  if (envInspected.present) {
    if (!envInspected.ok) return [];
    const envOverride = envInspected.value;
    const statFn = opts.statFn ?? stat;
    let isDir = false;
    try {
      isDir = (await statFn(envOverride)).isDirectory();
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code;
      if (code && code !== 'ENOENT' && code !== 'ENOTDIR') {
        console.warn('[omnimux-workflow] stat env FFmpeg path warning:', code);
      }
      isDir = false;
    }
    return expandConfiguredBinaryCandidates(kind, envOverride, isDir, platform);
  }

  const dirs = staticFallbackDirs(platform, env, homeDir);
  const [managedDir, ...platformDirs] = dirs;
  const candidates: string[] = [];
  if (managedDir) candidates.push(api.join(managedDir, binaryName));
  candidates.push(binaryName);
  if (platform === 'win32') {
    const wingetDirs = await scanWinGetBinsAsync(env, homeDir, opts.readdirFn ?? readdir);
    for (const d of wingetDirs) candidates.push(api.join(d, binaryName));
  }
  for (const d of platformDirs) candidates.push(api.join(d, binaryName));
  return [...new Set(candidates)];
}

/**
 * Synchronously select the best known `ffmpeg` / `ffprobe` executable for sync validation paths.
 * Uses the Hub resolver cache first (`getCached()`) before probing env or static dirs.
 */
export function resolveWorkflowFfmpegSync(
  kind: 'ffmpeg' | 'ffprobe',
  opts: {
    ffmpegResolver?: FfmpegResolverLike;
    env?: Record<string, string | undefined>;
    platform?: string;
    homeDir?: string;
    existsFn?: (p: string) => boolean;
  } = {},
): string {
  const platform = opts.platform ?? process.platform;
  const resolver = opts.ffmpegResolver ?? (opts.env === undefined ? defaultFfmpegResolverGetter?.() : undefined);
  const cached = resolver?.getCached?.();
  if (cached && !cached.missing && cached[kind]) {
    return cached[kind]!;
  }

  const env = opts.env ?? process.env;
  const homeDir = opts.homeDir ?? (normalizeConfiguredPath(env?.HOME || env?.USERPROFILE) || homedir());
  const api = pathApiFor(platform, homeDir);
  const ext = platform === 'win32' ? '.exe' : '';
  const binaryName = `${kind}${ext}`;
  const exists = opts.existsFn ?? existsSync;

  const sourceInfo = resolver?.getConfiguredPath?.();
  if (sourceInfo && sourceInfo.source !== 'auto') {
    if (sourceInfo.invalid || !sourceInfo.configuredPath) return '';
    const configured = sourceInfo.configuredPath;
    const dirLike = exists(configured) && !/\.(?:exe|cmd|bat)$/i.test(configured)
      && (exists(api.join(configured, binaryName)) || exists(api.join(configured, 'bin', binaryName)));
    const expanded = expandConfiguredBinaryCandidates(kind, configured, dirLike, platform);
    return expanded.find((c) => exists(c)) ?? '';
  }

  const envInspected = inspectEnvOverride(env);
  if (envInspected.present) {
    if (!envInspected.ok) return '';
    const envOverride = envInspected.value;
    const dirLike = exists(envOverride) && !/\.(?:exe|cmd|bat)$/i.test(envOverride)
      && (exists(api.join(envOverride, binaryName)) || exists(api.join(envOverride, 'bin', binaryName)));
    const expanded = expandConfiguredBinaryCandidates(kind, envOverride, dirLike, platform);
    return expanded.find((c) => exists(c)) ?? '';
  }

  const dirs = staticFallbackDirs(platform, env, homeDir);
  for (const d of dirs) {
    const full = api.join(d, binaryName);
    if (exists(full)) return full;
  }
  return binaryName;
}
