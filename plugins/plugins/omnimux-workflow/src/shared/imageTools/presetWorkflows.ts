/**
 * Static registry of one-click preset image-edit workflows (11 nine-grid,
 * portrait quality adjust, and 720-degree equirectangular panorama).
 * Zero React/DOM dependencies so unit tests run directly under node --test.
 */

import { snapAspectRatioToModel } from './catalogResolver.ts';
import { IMAGE_TOOL_DEFAULT_WIDTH } from './derivedNodeLayout.ts';
import type { ResolvedImageEditModel } from './types.ts';

export type PresetWorkflowGroup = 'nine_grid' | 'portrait' | 'panorama';
export type PortraitIntensity = 'light' | 'natural' | 'hd';

export interface PresetWorkflowSpec {
  id: string;
  group: PresetWorkflowGroup;
  labelKey: string;
  preferredAspectRatio: string;
  prompt: string;
}

export interface PresetNodeMeta {
  presetId: string;
  presetGroup: PresetWorkflowGroup;
  presetLabelKey: string;
  defaultPrompt: string;
  portraitIntensity?: PortraitIntensity;
  preferredAspectRatio?: string;
  aspectRatioSnappedFrom?: string;
}

export const PORTRAIT_INTENSITY_LEVELS: readonly PortraitIntensity[] = Object.freeze([
  'light',
  'natural',
  'hd',
]);

const PORTRAIT_INTENSITY_CLAUSES: Readonly<Record<PortraitIntensity, string>> = Object.freeze({
  light: '【质感强度：轻度】仅做轻微肤色均匀与自然降噪，最大程度保留原始皮肤纹理与微瑕真实感。',
  natural: '【质感强度：自然】均衡优化皮肤肌理、发丝细节与柔和光影，呈现干净通透的自然人像质感。',
  hd: '【质感强度：高清】强化毛孔级真实肌理、眉眼锐度与发丝层次，搭配精致影棚级质感表现。',
});

export function buildPortraitPresetPrompt(
  basePrompt: string,
  intensity: PortraitIntensity = 'natural',
): string {
  const clause = PORTRAIT_INTENSITY_CLAUSES[intensity] ?? PORTRAIT_INTENSITY_CLAUSES.natural;
  const trimmed = basePrompt.trim();
  return trimmed ? `${clause} ${trimmed}` : clause;
}

export function resolvePresetNodeDimensions(
  preferredAspectRatio: string,
  baseWidth: number = IMAGE_TOOL_DEFAULT_WIDTH,
): { width: number; height: number } {
  const parts = preferredAspectRatio.split(':');
  const rw = parts.length === 2 ? Number(parts[0]) : NaN;
  const rh = parts.length === 2 ? Number(parts[1]) : NaN;
  if (!Number.isFinite(rw) || !Number.isFinite(rh) || rw <= 0 || rh <= 0) {
    return { width: baseWidth, height: baseWidth };
  }
  const ratio = rw / rh;
  if (ratio >= 2) {
    const width = Math.max(baseWidth, 420);
    return { width, height: Math.round(width / ratio) };
  }
  return { width: baseWidth, height: Math.round(baseWidth / ratio) };
}

export const PRESET_WORKFLOWS: readonly PresetWorkflowSpec[] = Object.freeze([
  {
    id: 'multi_camera_9',
    group: 'nine_grid',
    labelKey: 'imgTool.preset.multiCamera9',
    preferredAspectRatio: '1:1',
    prompt: '基于参考图主体保持外观一致，生成 3×3 九宫格多机位镜头合集：俯拍、仰拍、平视、侧颜、过肩、大特写、全景与动态跟拍，光影统一无文字水印。',
  },
  {
    id: 'char_3view',
    group: 'nine_grid',
    labelKey: 'imgTool.preset.char3view',
    preferredAspectRatio: '16:9',
    prompt: '基于参考图角色形象，在纯净浅灰背景上生成标准正面、侧面、背面全身三视图，服装与发型细节完全一致，均匀平光无遮挡。',
  },
  {
    id: 'char_sheet',
    group: 'nine_grid',
    labelKey: 'imgTool.preset.charSheet',
    preferredAspectRatio: '16:9',
    prompt: '基于参考图角色生成完整设定卡：含全身正面、背面、半身特写与关键配饰放大细节，统一角色比例与配色，干净排版。',
  },
  {
    id: 'char_face_3view',
    group: 'nine_grid',
    labelKey: 'imgTool.preset.charFace3view',
    preferredAspectRatio: '16:9',
    prompt: '基于参考图面部特征生成正面、45度侧面与90度正侧面三张头肩特写，皮肤纹理与五官比例严格一致，柔和影棚布光。',
  },
  {
    id: 'story_4grid',
    group: 'nine_grid',
    labelKey: 'imgTool.preset.story4grid',
    preferredAspectRatio: '1:1',
    prompt: '以参考图为起始场景，推演连续 4 帧剧情分镜并排列为 2×2 四宫格，保持人物服装与环境连贯，节奏清晰递进。',
  },
  {
    id: 'scene_sheet',
    group: 'nine_grid',
    labelKey: 'imgTool.preset.sceneSheet',
    preferredAspectRatio: '16:9',
    prompt: '基于参考图环境风格扩展为完整场景设定图，展示主视角、鸟瞰布局与核心材质细节，保持建筑结构与色调统一。',
  },
  {
    id: 'product_sheet',
    group: 'nine_grid',
    labelKey: 'imgTool.preset.productSheet',
    preferredAspectRatio: '16:9',
    prompt: '基于参考图产品生成多角度电商设定图：主视角、侧面、背面、结构细节与材质特写，纯净背景与锐利棚拍光线。',
  },
  {
    id: 'cinema_light',
    group: 'nine_grid',
    labelKey: 'imgTool.preset.cinemaLight',
    preferredAspectRatio: '16:9',
    prompt: '保留参考图主体与构图，重新校正为电影级明暗对比与色彩分级，突出主光方向、环境反光与自然胶片颗粒感。',
  },
  {
    id: 'storyboard_25',
    group: 'nine_grid',
    labelKey: 'imgTool.preset.storyboard25',
    preferredAspectRatio: '1:1',
    prompt: '基于参考图风格与主体，生成 5×5 共 25 宫格连贯影视分镜序列，景别从远景渐进过渡到特写并推进关键动作。',
  },
  {
    id: 'predict_plus_3s',
    group: 'nine_grid',
    labelKey: 'imgTool.preset.predictPlus3s',
    preferredAspectRatio: '16:9',
    prompt: '基于参考图当前瞬间，自然推演 3 秒后的后续画面，保持人物身份、光影与环境连贯，合理衔接动作趋势。',
  },
  {
    id: 'predict_minus_5s',
    group: 'nine_grid',
    labelKey: 'imgTool.preset.predictMinus5s',
    preferredAspectRatio: '16:9',
    prompt: '基于参考图当前瞬间，合理推演 5 秒前的前序画面，保持主体造型、空间位置与光线方向一致。',
  },
  {
    id: 'portrait_adjust',
    group: 'portrait',
    labelKey: 'imgTool.preset.portraitAdjust',
    preferredAspectRatio: '3:4',
    prompt: '基于参考图人像保持五官与身份完全一致，优化真实皮肤肌理、发丝细节与柔和自然光线，去除塑料磨皮感，还原胶片质感。',
  },
  {
    id: 'panorama_720',
    group: 'panorama',
    labelKey: 'imgTool.preset.panorama720',
    preferredAspectRatio: '2:1',
    prompt: '基于参考图场景生成等距柱状投影（360°×180°）无缝 720 度全景图，左右边缘严丝合缝衔接，水平线保持笔直，空间透视自然。',
  },
]);

export function listPresetWorkflowsByGroup(group: PresetWorkflowGroup): PresetWorkflowSpec[] {
  return PRESET_WORKFLOWS.filter((item) => item.group === group);
}

export interface ResolvedPresetLaunchConfig {
  prompt: string;
  aspectRatio?: string;
  preferredAspectRatio: string;
  aspectRatioSnappedFrom?: string;
  nodeWidth: number;
  nodeHeight: number;
  origin: string;
  presetMeta: PresetNodeMeta;
}

export function resolvePresetLaunchConfig(
  preset: PresetWorkflowSpec,
  model: ResolvedImageEditModel,
): ResolvedPresetLaunchConfig {
  const aspectRatio = snapAspectRatioToModel(preset.preferredAspectRatio, model.aspectRatioOptions);
  const snappedFrom = aspectRatio && aspectRatio !== preset.preferredAspectRatio
    ? preset.preferredAspectRatio
    : undefined;
  const isPortrait = preset.group === 'portrait';
  const portraitIntensity: PortraitIntensity | undefined = isPortrait ? 'natural' : undefined;
  const prompt = isPortrait
    ? buildPortraitPresetPrompt(preset.prompt, 'natural')
    : preset.prompt;
  const dims = resolvePresetNodeDimensions(preset.preferredAspectRatio);
  const presetMeta: PresetNodeMeta = {
    presetId: preset.id,
    presetGroup: preset.group,
    presetLabelKey: preset.labelKey,
    defaultPrompt: preset.prompt,
    ...(portraitIntensity ? { portraitIntensity } : {}),
    preferredAspectRatio: preset.preferredAspectRatio,
    ...(snappedFrom ? { aspectRatioSnappedFrom: snappedFrom } : {}),
  };
  return {
    prompt,
    ...(aspectRatio ? { aspectRatio } : {}),
    preferredAspectRatio: preset.preferredAspectRatio,
    ...(snappedFrom ? { aspectRatioSnappedFrom: snappedFrom } : {}),
    nodeWidth: dims.width,
    nodeHeight: dims.height,
    origin: `image_preset_${preset.id}`,
    presetMeta,
  };
}
