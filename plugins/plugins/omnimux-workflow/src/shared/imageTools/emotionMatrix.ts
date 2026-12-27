/**
 * Pure 5x5 emotion matrix planner and prompt compiler for canvas emotion adjust.
 * Zero React dependencies so unit tests run directly under node --test.
 */

export interface EmotionCell {
  row: number; // 0 (most aroused) .. 4 (calmest)
  col: number; // 0 (most distant) .. 4 (warmest/closest)
  arousal: number; // +2 .. -2
  valence: number; // -2 .. +2
  zh: string;
  en: string;
}

export interface NormalizedFaceBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const MIN_FACE_BOX_SIZE = 0.04;
export const EMOTION_GRID_SIZE = 5;
export const DEFAULT_EMOTION_ROW = 2;
export const DEFAULT_EMOTION_COL = 2;

const MATRIX_LABELS: ReadonlyArray<ReadonlyArray<readonly [string, string]>> = [
  [
    ['盛怒咆哮', 'Furious Shout'],
    ['恼怒瞪视', 'Angry Glare'],
    ['警觉专注', 'Alert Focus'],
    ['兴奋惊喜', 'Excited Surprise'],
    ['狂喜大笑', 'Ecstatic Laugh'],
  ],
  [
    ['冷漠厌烦', 'Cold Annoyance'],
    ['皱眉不满', 'Frowning Displeasure'],
    ['紧张微愣', 'Tense Startle'],
    ['愉快期待', 'Cheerful Anticipation'],
    ['灿烂笑容', 'Radiant Smile'],
  ],
  [
    ['疏离戒备', 'Guarded Distance'],
    ['若有所思', 'Pensive Thought'],
    ['淡然自若', 'Calm Neutral'],
    ['温和微笑', 'Gentle Smile'],
    ['亲切开怀', 'Warm Open Smile'],
  ],
  [
    ['低落黯然', 'Downcast Gloom'],
    ['失落微愁', 'Wistful Sorrow'],
    ['平静放松', 'Relaxed Calm'],
    ['安宁浅笑', 'Serene Soft Smile'],
    ['温柔满足', 'Tender Contentment'],
  ],
  [
    ['疲惫沮丧', 'Weary Dejection'],
    ['沉静忧郁', 'Quiet Melancholy'],
    ['淡定闭目', 'Composed Stillness'],
    ['恬静舒展', 'Peaceful Ease'],
    ['治愈微醺', 'Soothing Bliss'],
  ],
];

export const EMOTION_MATRIX: ReadonlyArray<EmotionCell> = Object.freeze(
  MATRIX_LABELS.flatMap((rowItems, row) => rowItems.map(([zh, en], col) => Object.freeze({
    row,
    col,
    arousal: 2 - row,
    valence: col - 2,
    zh,
    en,
  }))),
);

export function clampEmotionCoord(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_EMOTION_ROW;
  return Math.min(EMOTION_GRID_SIZE - 1, Math.max(0, Math.round(value)));
}

export function getEmotionCell(row: number, col: number): EmotionCell {
  const r = clampEmotionCoord(row);
  const c = clampEmotionCoord(col);
  return EMOTION_MATRIX[r * EMOTION_GRID_SIZE + c]!;
}

export function moveEmotionCoord(
  row: number,
  col: number,
  dRow: number,
  dCol: number,
): { row: number; col: number } {
  return {
    row: clampEmotionCoord(row + dRow),
    col: clampEmotionCoord(col + dCol),
  };
}

/**
 * Normalize a drag box in [0..1] image space. Returns null when either edge
 * is smaller than MIN_FACE_BOX_SIZE so accidental clicks never pollute faceBox.
 */
export function normalizeFaceBox(
  startX: number,
  startY: number,
  endX: number,
  endY: number,
): NormalizedFaceBox | null {
  if (![startX, startY, endX, endY].every(Number.isFinite)) return null;
  const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
  const x1 = clamp01(Math.min(startX, endX));
  const y1 = clamp01(Math.min(startY, endY));
  const x2 = clamp01(Math.max(startX, endX));
  const y2 = clamp01(Math.max(startY, endY));
  const w = Number((x2 - x1).toFixed(4));
  const h = Number((y2 - y1).toFixed(4));
  if (w < MIN_FACE_BOX_SIZE || h < MIN_FACE_BOX_SIZE) return null;
  return {
    x: Number(x1.toFixed(4)),
    y: Number(y1.toFixed(4)),
    w,
    h,
  };
}

export function describeFaceRegion(faceBox: NormalizedFaceBox | null | undefined): string {
  if (!faceBox) return 'all visible human face(s) in the image';
  const cx = faceBox.x + faceBox.w / 2;
  const cy = faceBox.y + faceBox.h / 2;
  const hPos = cx < 0.36 ? 'left' : cx > 0.64 ? 'right' : 'center';
  const vPos = cy < 0.36 ? 'upper' : cy > 0.64 ? 'lower' : 'middle';
  const xPct = Math.round(faceBox.x * 100);
  const yPct = Math.round(faceBox.y * 100);
  const wPct = Math.round(faceBox.w * 100);
  const hPct = Math.round(faceBox.h * 100);
  return `the target face located in the ${vPos}-${hPos} region (approx. x=${xPct}%, y=${yPct}%, width=${wPct}%, height=${hPct}%)`;
}

export function compileEmotionPrompt(
  cell: EmotionCell,
  faceBox?: NormalizedFaceBox | null,
): string {
  const target = describeFaceRegion(faceBox);
  const intensity = Math.abs(cell.arousal) >= 2 || Math.abs(cell.valence) >= 2
    ? 'clear and expressive'
    : cell.arousal === 0 && cell.valence === 0
      ? 'subtle and neutral'
      : 'natural and nuanced';
  return [
    `Adjust only the facial micro-expression of ${target} to "${cell.zh}" (${cell.en}).`,
    `Expression coordinates: valence ${cell.valence >= 0 ? `+${cell.valence}` : cell.valence}, arousal ${cell.arousal >= 0 ? `+${cell.arousal}` : cell.arousal}, ${intensity} facial muscle tension in eyebrows, eyes, eyelids, and mouth corners.`,
    'Strictly preserve facial identity, bone structure, age, hairstyle, makeup, clothing, body pose, hands, lighting, camera angle, and background unchanged.',
  ].join(' ');
}
