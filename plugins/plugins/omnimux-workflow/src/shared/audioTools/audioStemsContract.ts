/**
 * Pure shared contract for audio node vocal/instrumental stem separation
 * (`audio_stems` local engine).
 *
 * Zero React/DOM/Node imports.
 */

export const AUDIO_STEMS_MODES = ['both', 'vocals', 'music'] as const;
export type AudioStemsMode = (typeof AUDIO_STEMS_MODES)[number];
export type AudioStemKind = 'vocals' | 'music';

export interface AudioStemsRequest {
  nodeId: string;
  audioPath: string;
  mode: AudioStemsMode;
  durationSeconds?: number;
  title?: string;
}

export interface SeparatedStemAsset {
  kind: AudioStemKind;
  path: string;
  mediaUrl: string;
  previewUrl: string;
  relativePath?: string;
  relPath?: string;
  sha256?: string;
  assetId?: string;
  mimeType: string;
  sizeBytes: number;
  duration?: number;
  format: 'wav';
}

export interface AudioStemsResult {
  mode: AudioStemsMode;
  vocals?: SeparatedStemAsset;
  music?: SeparatedStemAsset;
  title?: string;
}

export interface AudioStemsResponse {
  ok: true;
  code: 0;
  data: AudioStemsResult;
  message: string;
}

export const AUDIO_STEMS_ERROR_CODE_KEYS = {
  'not-local': 'audioStems.err.notLocal',
  'invalid-id': 'audioStems.err.invalidId',
  'workspace-not-found': 'audioStems.err.workspaceNotFound',
  'invalid-request': 'audioStems.err.invalidRequest',
  'path-denied': 'audioStems.err.pathDenied',
  'audio-not-found': 'audioStems.err.audioNotFound',
  'no-audio-stream': 'audioStems.err.noAudioStream',
  'stems-deps-missing': 'audioStems.err.depsMissing',
  'ffmpeg-missing': 'audioStems.err.ffmpegMissing',
  'service-unavailable': 'audioStems.err.serviceUnavailable',
  timeout: 'audioStems.err.timeout',
  canceled: 'audioStems.err.canceled',
  'separate-failed': 'audioStems.err.failed',
} as const;

export type AudioStemsErrorCode = keyof typeof AUDIO_STEMS_ERROR_CODE_KEYS;

export function isAudioStemsMode(raw: unknown): raw is AudioStemsMode {
  return typeof raw === 'string' && AUDIO_STEMS_MODES.includes(raw as AudioStemsMode);
}

export function resolveAudioStemsErrorKey(code: unknown): string | null {
  if (typeof code !== 'string') return null;
  const trimmed = code.trim();
  if (!trimmed || !Object.hasOwn(AUDIO_STEMS_ERROR_CODE_KEYS, trimmed)) return null;
  return AUDIO_STEMS_ERROR_CODE_KEYS[trimmed as AudioStemsErrorCode];
}

export function buildAudioStemNodeLabel(
  audioLabel: string | undefined,
  kind: AudioStemKind,
  vocalsSuffix: string,
  musicSuffix: string,
): string {
  const suffix = kind === 'music' ? musicSuffix : vocalsSuffix;
  const base = typeof audioLabel === 'string' ? audioLabel.replace(/\s+/g, ' ').trim().slice(0, 80) : '';
  return base ? `${base} ${suffix}` : suffix;
}
