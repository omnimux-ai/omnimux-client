/**
 * Pure shared contract for the video node one-click transcribe tool
 * (local audio extraction + hub speech-to-text).
 *
 * Zero React/DOM/Node imports.
 */

export const VIDEO_TRANSCRIBE_FORMATS = ['srt', 'text'] as const;
export type VideoTranscribeFormat = (typeof VIDEO_TRANSCRIBE_FORMATS)[number];

export interface VideoTranscribeRequest {
  nodeId: string;
  videoPath: string;
  format?: VideoTranscribeFormat;
  model?: string;
  language?: string;
  title?: string;
}

export interface VideoTranscribeResult {
  text: string;
  format: VideoTranscribeFormat;
  model: string;
  language?: string;
  duration?: number;
}

export interface VideoTranscribeResponse {
  ok: true;
  code: 0;
  data: VideoTranscribeResult;
  message: string;
}

export const VIDEO_TRANSCRIBE_ERROR_CODE_KEYS = {
  'not-local': 'videoTranscribe.err.notLocal',
  'invalid-id': 'videoTranscribe.err.invalidId',
  'invalid-request': 'videoTranscribe.err.invalidRequest',
  'path-denied': 'videoTranscribe.err.pathDenied',
  'video-not-found': 'videoTranscribe.err.videoNotFound',
  'no-audio-stream': 'videoTranscribe.err.noAudioStream',
  'empty-transcript': 'videoTranscribe.err.emptyTranscript',
  'ffmpeg-missing': 'videoTranscribe.err.ffmpegMissing',
  'service-unavailable': 'videoTranscribe.err.serviceUnavailable',
  'needs-provider': 'videoTranscribe.err.needsProvider',
  'quota-exceeded': 'videoTranscribe.err.quotaExceeded',
  timeout: 'videoTranscribe.err.timeout',
  canceled: 'videoTranscribe.err.canceled',
  'extract-failed': 'videoTranscribe.err.extractFailed',
  'transcribe-failed': 'videoTranscribe.err.transcribeFailed',
} as const;

export type VideoTranscribeErrorCode = keyof typeof VIDEO_TRANSCRIBE_ERROR_CODE_KEYS;

export function normalizeVideoTranscribeFormat(raw: unknown): VideoTranscribeFormat {
  return raw === 'text' ? 'text' : 'srt';
}

export function resolveVideoTranscribeErrorKey(code: unknown): string | null {
  if (typeof code !== 'string') return null;
  const trimmed = code.trim();
  if (!trimmed || !Object.hasOwn(VIDEO_TRANSCRIBE_ERROR_CODE_KEYS, trimmed)) return null;
  return VIDEO_TRANSCRIBE_ERROR_CODE_KEYS[trimmed as VideoTranscribeErrorCode];
}

function sanitizeLabel(raw: string | undefined, maxLen = 80): string {
  if (typeof raw !== 'string') return '';
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  return collapsed.length > maxLen ? collapsed.slice(0, maxLen).trim() : collapsed;
}

export function buildVideoTranscribeNodeLabel(
  videoLabel: string | undefined,
  format: VideoTranscribeFormat,
  srtSuffix: string,
  textSuffix: string,
): string {
  const suffix = format === 'text' ? textSuffix : srtSuffix;
  const base = sanitizeLabel(videoLabel, 80);
  return base ? `${base} ${suffix}` : suffix;
}
