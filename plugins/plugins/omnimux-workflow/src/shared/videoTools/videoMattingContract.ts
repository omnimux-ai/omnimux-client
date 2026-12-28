/**
 * Pure contract for the video node `智能抠像` (`smart-matting`) tool.
 *
 * Zero React/DOM/Node imports. Defines defaults, swatch presets,
 * bounds validation, and derived node labels shared by modal, hook, and planner.
 */

export type VideoMattingEngine = 'portrait' | 'chroma';
export type VideoMattingMode = 'fast' | 'quality';
export type VideoMattingBackground = 'transparent' | 'green' | 'color' | 'blur' | 'mask';

export interface VideoMattingDraft {
  engine: VideoMattingEngine;
  mode: VideoMattingMode;
  background: VideoMattingBackground;
  backgroundColor: string;
  blurAmount: number;
  edgeBlur: number;
  keyColor: string;
  similarity: number;
  blend: number;
  despill: boolean;
  keepAudio: boolean;
}

export const DEFAULT_VIDEO_MATTING_DRAFT: Readonly<VideoMattingDraft> = Object.freeze({
  engine: 'portrait',
  mode: 'fast',
  background: 'transparent',
  backgroundColor: '#00b140',
  blurAmount: 12,
  edgeBlur: 1,
  keyColor: '#00b140',
  similarity: 0.15,
  blend: 0.08,
  despill: true,
  keepAudio: true,
});

export interface MattingColorSwatch {
  id: string;
  hex: string;
  labelKey: string;
}

export const CHROMA_KEY_SWATCHES: readonly MattingColorSwatch[] = Object.freeze([
  { id: 'green', hex: '#00b140', labelKey: 'videoMatting.swatch.greenScreen' },
  { id: 'blue', hex: '#0047bb', labelKey: 'videoMatting.swatch.blueScreen' },
  { id: 'bright-green', hex: '#00ff00', labelKey: 'videoMatting.swatch.brightGreen' },
]);

export const MATTING_BG_SWATCHES: readonly MattingColorSwatch[] = Object.freeze([
  { id: 'green', hex: '#00b140', labelKey: 'videoMatting.swatch.greenScreen' },
  { id: 'white', hex: '#ffffff', labelKey: 'videoMatting.swatch.white' },
  { id: 'black', hex: '#0f1115', labelKey: 'videoMatting.swatch.black' },
  { id: 'blue', hex: '#2563eb', labelKey: 'videoMatting.swatch.blue' },
]);

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export function isValidMattingHex(value: unknown): value is string {
  return typeof value === 'string' && HEX_COLOR_RE.test(value.trim());
}

export function normalizeVideoMattingDraft(raw?: Partial<VideoMattingDraft> | null): VideoMattingDraft {
  const src = raw && typeof raw === 'object' ? raw : {};
  const engine: VideoMattingEngine = src.engine === 'chroma' ? 'chroma' : 'portrait';
  const mode: VideoMattingMode = src.mode === 'quality' ? 'quality' : 'fast';
  const bgValid = src.background === 'transparent'
    || src.background === 'green'
    || src.background === 'color'
    || src.background === 'blur'
    || src.background === 'mask';
  const background: VideoMattingBackground = bgValid ? src.background! : 'transparent';
  const backgroundColor = isValidMattingHex(src.backgroundColor)
    ? src.backgroundColor.trim().toLowerCase()
    : DEFAULT_VIDEO_MATTING_DRAFT.backgroundColor;
  const keyColor = isValidMattingHex(src.keyColor)
    ? src.keyColor.trim().toLowerCase()
    : DEFAULT_VIDEO_MATTING_DRAFT.keyColor;
  const blurAmount = typeof src.blurAmount === 'number' && Number.isFinite(src.blurAmount)
    ? Math.min(40, Math.max(1, src.blurAmount))
    : DEFAULT_VIDEO_MATTING_DRAFT.blurAmount;
  const edgeBlur = typeof src.edgeBlur === 'number' && Number.isFinite(src.edgeBlur)
    ? Math.min(12, Math.max(0, src.edgeBlur))
    : DEFAULT_VIDEO_MATTING_DRAFT.edgeBlur;
  const similarity = typeof src.similarity === 'number' && Number.isFinite(src.similarity)
    ? Math.min(1, Math.max(0.01, src.similarity))
    : DEFAULT_VIDEO_MATTING_DRAFT.similarity;
  const blend = typeof src.blend === 'number' && Number.isFinite(src.blend)
    ? Math.min(1, Math.max(0, src.blend))
    : DEFAULT_VIDEO_MATTING_DRAFT.blend;
  return {
    engine,
    mode,
    background,
    backgroundColor,
    blurAmount,
    edgeBlur,
    keyColor,
    similarity,
    blend,
    despill: src.despill !== false,
    keepAudio: src.keepAudio !== false,
  };
}

export type VideoMattingValidation =
  | { ok: true; draft: VideoMattingDraft }
  | { ok: false; reason: 'invalid_color' | 'invalid_range' };

export function validateVideoMattingDraft(draft: VideoMattingDraft): VideoMattingValidation {
  if (!isValidMattingHex(draft.backgroundColor) || !isValidMattingHex(draft.keyColor)) {
    return { ok: false, reason: 'invalid_color' };
  }
  if (
    !Number.isFinite(draft.blurAmount) || draft.blurAmount < 1 || draft.blurAmount > 40
    || !Number.isFinite(draft.edgeBlur) || draft.edgeBlur < 0 || draft.edgeBlur > 12
    || !Number.isFinite(draft.similarity) || draft.similarity < 0.01 || draft.similarity > 1
    || !Number.isFinite(draft.blend) || draft.blend < 0 || draft.blend > 1
  ) {
    return { ok: false, reason: 'invalid_range' };
  }
  return { ok: true, draft: normalizeVideoMattingDraft(draft) };
}

export function buildVideoMattingNodeLabel(
  sourceLabel: string | undefined,
  suffix: string,
): string {
  const clean = typeof sourceLabel === 'string' ? sourceLabel.trim().slice(0, 140) : '';
  const tail = suffix.trim() || '抠像';
  return clean ? `${clean} ${tail}` : tail;
}
