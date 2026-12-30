/**
 * Asynchronous media duration probe backed by ffprobe.
 * Never blocks the Host event loop, never uses a shell, and never invents 0s.
 */

import { execFile } from 'node:child_process';
import { resolveWorkflowFfmpegCandidatesAsync, type FfmpegResolverLike } from '../ffmpegBin.ts';

export const MEDIA_DURATION_PROBE_TIMEOUT_MS = 5_000;
export const MEDIA_DURATION_PROBE_MAX_BUFFER = 64 * 1024;

export interface ProbeMediaDurationResult {
  durationSec: number | null;
  error?: string;
}

export type ExecFileLike = (
  file: string,
  args: readonly string[],
  options: {
    shell: false;
    timeout: number;
    maxBuffer: number;
    windowsHide: true;
    encoding: 'utf8';
    signal?: AbortSignal;
  },
  callback: (error: Error | null, stdout: string, stderr: string) => void,
) => unknown;

export interface ProbeMediaDurationOptions {
  timeoutMs?: number;
  maxBuffer?: number;
  signal?: AbortSignal;
  ffmpegResolver?: FfmpegResolverLike;
  env?: Record<string, string | undefined>;
  execFileFn?: ExecFileLike;
  resolveCandidates?: () => Promise<string[]>;
}

function runExecFile(
  execFileFn: ExecFileLike,
  bin: string,
  args: readonly string[],
  options: {
    timeoutMs: number;
    maxBuffer: number;
    signal?: AbortSignal;
  },
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFileFn(
      bin,
      args,
      {
        shell: false,
        timeout: options.timeoutMs,
        maxBuffer: options.maxBuffer,
        windowsHide: true,
        encoding: 'utf8',
        ...(options.signal ? { signal: options.signal } : {}),
      },
      (err, stdout, stderr) => {
        if (err) {
          reject(err);
          return;
        }
        resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
      },
    );
  });
}

function parseDurationOutput(raw: string): number | null {
  const firstLine = raw.trim().split(/\r?\n/, 1)[0]?.trim() ?? '';
  if (!firstLine || firstLine.toUpperCase() === 'N/A') return null;
  const value = Number(firstLine);
  if (!Number.isFinite(value) || value <= 0) return null;
  const rounded = Math.round(value * 1000) / 1000;
  return rounded > 0 ? rounded : null;
}

function errorMessageOf(err: unknown): string {
  if (err instanceof Error) return err.message || err.name;
  if (err && typeof err === 'object' && 'message' in err && typeof (err as { message?: unknown }).message === 'string') {
    return (err as { message: string }).message || 'ffprobe failed';
  }
  try {
    return String(err);
  } catch {
    return 'ffprobe failed';
  }
}

export async function probeMediaDuration(
  filePath: string,
  options: ProbeMediaDurationOptions = {},
): Promise<ProbeMediaDurationResult> {
  if (options.signal?.aborted) {
    throw options.signal.reason ?? new Error('Media duration probe aborted');
  }
  if (typeof filePath !== 'string' || filePath.trim() === '' || filePath.includes('\0')) {
    return { durationSec: null, error: 'invalid file path' };
  }
  const timeoutMs = options.timeoutMs ?? MEDIA_DURATION_PROBE_TIMEOUT_MS;
  const maxBuffer = options.maxBuffer ?? MEDIA_DURATION_PROBE_MAX_BUFFER;
  const execFileFn = options.execFileFn ?? (execFile as unknown as ExecFileLike);
  let candidates: string[];
  try {
    candidates = options.resolveCandidates
      ? await options.resolveCandidates()
      : await resolveWorkflowFfmpegCandidatesAsync('ffprobe', {
          ...(options.ffmpegResolver ? { ffmpegResolver: options.ffmpegResolver } : {}),
          ...(options.env ? { env: options.env } : {}),
        });
  } catch (err) {
    if (options.signal?.aborted) {
      throw options.signal.reason ?? err;
    }
    return { durationSec: null, error: errorMessageOf(err) };
  }
  if (options.signal?.aborted) {
    throw options.signal.reason ?? new Error('Media duration probe aborted');
  }

  if (!candidates.length) {
    return { durationSec: null, error: 'ffprobe unavailable' };
  }

  const args = [
    '-v', 'error',
    '-show_entries', 'format=duration',
    '-of', 'default=noprint_wrappers=1:nokey=1',
    '--',
    filePath,
  ];

  let lastError = 'ffprobe failed';
  for (const bin of candidates) {
    if (options.signal?.aborted) {
      throw options.signal.reason ?? new Error('Media duration probe aborted');
    }
    try {
      const { stdout } = await runExecFile(execFileFn, bin, args, {
        timeoutMs,
        maxBuffer,
        signal: options.signal,
      });
      const durationSec = parseDurationOutput(stdout);
      if (durationSec !== null) {
        return { durationSec };
      }
      return { durationSec: null, error: 'missing or non-positive media duration' };
    } catch (err) {
      if (options.signal?.aborted) {
        throw options.signal.reason ?? err;
      }
      const errno = (err as NodeJS.ErrnoException | null)?.code;
      lastError = errorMessageOf(err);
      if (errno === 'ENOENT' || errno === 'EACCES') {
        continue;
      }
      return { durationSec: null, error: lastError };
    }
  }
  return { durationSec: null, error: lastError };
}
