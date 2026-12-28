/**
 * Pure multi-angle camera coordinate model & deterministic prompt compiler.
 * Zero React/DOM/canvas dependencies so unit tests run directly under node --test.
 */

export type MultiAnglePresetId =
  | 'custom'
  | 'fisheye'
  | 'dutch'
  | 'high_front'
  | 'low_front'
  | 'aerial'
  | 'back';

export type MultiAngleShotScale = 'close' | 'medium' | 'wide';

export interface MultiAngleParams {
  preset: MultiAnglePresetId;
  azimuthDeg: number;
  elevationDeg: number;
  shotScale: MultiAngleShotScale;
  customPromptEnabled: boolean;
  customPrompt: string;
}

export interface MultiAnglePresetSpec {
  id: MultiAnglePresetId;
  labelKey: string;
  azimuthDeg: number;
  elevationDeg: number;
  shotScale: MultiAngleShotScale;
  lensNote: string;
}

export const MULTI_ANGLE_PRESETS: readonly MultiAnglePresetSpec[] = Object.freeze([
  { id: 'custom', labelKey: 'imgTool.multiAngle.presetCustom', azimuthDeg: 0, elevationDeg: 0, shotScale: 'medium', lensNote: '' },
  { id: 'fisheye', labelKey: 'imgTool.multiAngle.presetFisheye', azimuthDeg: 0, elevationDeg: 0, shotScale: 'close', lensNote: '超广角鱼眼镜头畸变' },
  { id: 'dutch', labelKey: 'imgTool.multiAngle.presetDutch', azimuthDeg: 15, elevationDeg: 0, shotScale: 'medium', lensNote: '倾斜构图（Dutch angle）' },
  { id: 'high_front', labelKey: 'imgTool.multiAngle.presetHighFront', azimuthDeg: 0, elevationDeg: 45, shotScale: 'medium', lensNote: '正面高机位俯拍' },
  { id: 'low_front', labelKey: 'imgTool.multiAngle.presetLowFront', azimuthDeg: 0, elevationDeg: -30, shotScale: 'medium', lensNote: '正面低机位仰拍' },
  { id: 'aerial', labelKey: 'imgTool.multiAngle.presetAerial', azimuthDeg: 0, elevationDeg: 90, shotScale: 'wide', lensNote: '正上方全景俯拍视角' },
  { id: 'back', labelKey: 'imgTool.multiAngle.presetBack', azimuthDeg: 180, elevationDeg: 0, shotScale: 'medium', lensNote: '正背面机位视角' },
]);

export const MAX_MULTI_ANGLE_PROMPT_LEN = 400;

export function createDefaultMultiAngleParams(): MultiAngleParams {
  return {
    preset: 'custom',
    azimuthDeg: 0,
    elevationDeg: 0,
    shotScale: 'medium',
    customPromptEnabled: false,
    customPrompt: '',
  };
}

export function normalizeAzimuth(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  const snapped = Math.round(deg / 15) * 15;
  const wrapped = ((snapped % 360) + 360) % 360;
  return Math.min(345, wrapped);
}

export function normalizeElevation(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  const snapped = Math.round(deg / 15) * 15;
  return Math.min(90, Math.max(-90, snapped));
}

export function applyMultiAnglePreset(
  prev: MultiAngleParams,
  presetId: MultiAnglePresetId,
): MultiAngleParams {
  const spec = MULTI_ANGLE_PRESETS.find((item) => item.id === presetId) ?? MULTI_ANGLE_PRESETS[0]!;
  return {
    ...prev,
    preset: spec.id,
    azimuthDeg: spec.azimuthDeg,
    elevationDeg: spec.elevationDeg,
    shotScale: spec.shotScale,
  };
}

function describeAzimuth(deg: number): string {
  const norm = normalizeAzimuth(deg);
  if (norm === 0) return '正前方方位（水平 0°）';
  if (norm > 0 && norm < 90) return `右前方环绕 ${norm}° 方位`;
  if (norm === 90) return '右侧面 90° 方位';
  if (norm > 90 && norm < 180) return `右后方环绕 ${norm}° 方位`;
  if (norm === 180) return '正背面 180° 方位';
  if (norm > 180 && norm < 270) return `左后方环绕 ${norm}° 方位`;
  if (norm === 270) return '左侧面 270° 方位';
  return `左前方环绕 ${norm}° 方位`;
}

function describeElevation(deg: number): string {
  const norm = normalizeElevation(deg);
  if (norm === 90) return '垂直顶视鸟瞰机位（+90°，相机位于主体正上方垂直向下俯拍）';
  if (norm > 0) return `高机位俯拍视角（+${norm}°，相机明显高于主体向下俯视，呈现清晰俯拍透视）`;
  if (norm === -90) return '垂直仰视底拍机位（-90°，相机位于主体正下方垂直向上仰拍）';
  if (norm < 0) return `低机位仰拍视角（${norm}°，相机明显低于主体向上仰视，镜头由下往上拍出明显仰角透视与纵深）`;
  return '水平平视机位（0°）';
}

const SCALE_LABEL: Record<MultiAngleShotScale, string> = {
  close: '近景特写景别',
  medium: '中景标准景别',
  wide: '远景全景景别',
};

export function compileMultiAnglePrompt(params: MultiAngleParams): string {
  const az = normalizeAzimuth(params.azimuthDeg);
  const el = normalizeElevation(params.elevationDeg);
  const spec = MULTI_ANGLE_PRESETS.find((item) => item.id === params.preset);
  const parts: string[] = [
    '保持参考图中的主体外观、服装细节、材质与场景风格完全一致，重新摆放摄像机机位并按目标视角生成清晰的透视变化：',
    `机位方位：${describeAzimuth(az)}，${describeElevation(el)}，${SCALE_LABEL[params.shotScale]}。`,
  ];
  if (spec?.lensNote) parts.push(`镜头语言：${spec.lensNote}。`);
  const extra = params.customPromptEnabled ? params.customPrompt.trim().slice(0, MAX_MULTI_ANGLE_PROMPT_LEN) : '';
  if (extra) parts.push(`补充要求：${extra}`);
  parts.push('输出单张清晰写实画面，无拼接分格，无多余文字水印。');
  return parts.join('\n');
}
