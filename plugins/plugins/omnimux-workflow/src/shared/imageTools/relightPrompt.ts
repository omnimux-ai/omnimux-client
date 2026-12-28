/**
 * Pure relighting direction & prompt compiler.
 * Zero React/DOM/canvas dependencies so unit tests run directly under node --test.
 */

export type RelightViewMode = 'perspective' | 'front';
export type RelightDirectionId = 'left' | 'top' | 'right' | 'front' | 'bottom' | 'back' | 'custom';

export interface RelightParams {
  viewMode: RelightViewMode;
  smartMode: boolean;
  brightness: number;
  color: string;
  direction: RelightDirectionId;
  azimuthDeg: number;
  elevationDeg: number;
  rimLight: boolean;
}

export interface RelightDirectionSpec {
  id: Exclude<RelightDirectionId, 'custom'>;
  labelKey: string;
  azimuthDeg: number;
  elevationDeg: number;
  description: string;
}

export const RELIGHT_DIRECTIONS: readonly RelightDirectionSpec[] = Object.freeze([
  { id: 'left', labelKey: 'imgTool.relight.dirLeft', azimuthDeg: 270, elevationDeg: 15, description: '左侧主光打亮左颊并形成右侧柔和阴影' },
  { id: 'top', labelKey: 'imgTool.relight.dirTop', azimuthDeg: 0, elevationDeg: 75, description: '顶光垂直洒下塑造立体轮廓' },
  { id: 'right', labelKey: 'imgTool.relight.dirRight', azimuthDeg: 90, elevationDeg: 15, description: '右侧主光打亮右颊并形成左侧柔和阴影' },
  { id: 'front', labelKey: 'imgTool.relight.dirFront', azimuthDeg: 0, elevationDeg: 15, description: '正面柔光均匀提亮主体细节' },
  { id: 'bottom', labelKey: 'imgTool.relight.dirBottom', azimuthDeg: 0, elevationDeg: -60, description: '底部仰光营造戏剧化反差氛围' },
  { id: 'back', labelKey: 'imgTool.relight.dirBack', azimuthDeg: 180, elevationDeg: 30, description: '逆光/后方主光突出发丝与边缘通透感' },
]);

export const RELIGHT_COLORS: readonly { id: string; hex: string; labelKey: string; desc: string }[] = Object.freeze([
  { id: 'neutral', hex: '', labelKey: 'imgTool.relight.colorNeutral', desc: '自然无偏色白光' },
  { id: 'warm', hex: '#f59e0b', labelKey: 'imgTool.relight.colorWarm', desc: '暖金色夕阳光感（约 3500K）' },
  { id: 'sunset', hex: '#fb7185', labelKey: 'imgTool.relight.colorSunset', desc: '柔和晚霞玫粉色光' },
  { id: 'cool', hex: '#38bdf8', labelKey: 'imgTool.relight.colorCool', desc: '清冷天青蓝调光（约 7000K）' },
  { id: 'violet', hex: '#a78bfa', labelKey: 'imgTool.relight.colorViolet', desc: '微醺紫调霓虹氛围光' },
  { id: 'emerald', hex: '#34d399', labelKey: 'imgTool.relight.colorEmerald', desc: '清透翠绿环境反射光' },
]);

export function createDefaultRelightParams(): RelightParams {
  return {
    viewMode: 'perspective',
    smartMode: true,
    brightness: 50,
    color: '',
    direction: 'front',
    azimuthDeg: 0,
    elevationDeg: 15,
    rimLight: false,
  };
}

export function sanitizeRelightHex(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  return /^#[0-9a-fA-F]{6}$/.test(trimmed) ? trimmed.toLowerCase() : '';
}

export function clampBrightness(value: number): number {
  if (!Number.isFinite(value)) return 50;
  return Math.min(100, Math.max(0, Math.round(value)));
}

export function applyRelightDirection(
  prev: RelightParams,
  dirId: Exclude<RelightDirectionId, 'custom'>,
): RelightParams {
  const spec = RELIGHT_DIRECTIONS.find((d) => d.id === dirId) ?? RELIGHT_DIRECTIONS[3]!;
  return {
    ...prev,
    direction: spec.id,
    azimuthDeg: spec.azimuthDeg,
    elevationDeg: spec.elevationDeg,
  };
}

function normalizeAz(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  return (((Math.round(deg / 15) * 15) % 360) + 360) % 360;
}

function normalizeEl(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  return Math.min(90, Math.max(-90, Math.round(deg / 15) * 15));
}

export function compileRelightPrompt(params: RelightParams): string {
  const brightness = clampBrightness(params.brightness);
  const color = sanitizeRelightHex(params.color);
  const az = normalizeAz(params.azimuthDeg);
  const el = normalizeEl(params.elevationDeg);

  const lines: string[] = [
    '保持参考图中的主体身份、五官、服饰细节与构图完全不变，重新进行专业影棚级布光与光影融合：',
  ];

  if (params.smartMode) {
    lines.push('智能布光模式：依据场景环境与材质自动协调主辅光比例、阴影柔化与真实皮肤反光。');
  }

  const preset = RELIGHT_DIRECTIONS.find((d) => d.id === params.direction);
  if (preset) {
    lines.push(`主光源方向：${preset.description}（方位 ${preset.azimuthDeg}°，仰角 ${preset.elevationDeg}°）。`);
  } else {
    lines.push(`主光源方向：自定义机位光向（方位 ${az}°，仰角 ${el}°）。`);
  }

  const level = brightness >= 75 ? '明亮通透的高光强度' : brightness <= 25 ? '低沉克制的暗调光比' : '均衡自然的中间亮度';
  lines.push(`光线亮度：${brightness}%（${level}）。`);

  const presetColor = RELIGHT_COLORS.find((c) => c.hex && c.hex === color);
  if (presetColor) {
    lines.push(`光源色调：${presetColor.desc}。`);
  } else if (color) {
    lines.push(`光源色调：带有 ${color} 色温倾向的定向光与自然环境溢色。`);
  } else {
    lines.push('光源色调：自然无偏色白光。');
  }

  if (params.rimLight) {
    lines.push('附加轮廓光：沿主体发丝、肩部与外边缘勾勒清晰自然的分离轮廓光。');
  }

  lines.push('保证阴影投射方向一致，真实融入背景，无塑料过曝或伪影。');
  return lines.join('\n');
}
