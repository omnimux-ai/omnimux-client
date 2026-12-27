/**
 * Static registry of one-click preset image-edit workflows (11 nine-grid,
 * portrait quality adjust, and 720-degree equirectangular panorama).
 * Zero React/DOM dependencies so unit tests run directly under node --test.
 */

import { snapAspectRatioToModel } from './catalogResolver.ts';
import type { ResolvedImageEditModel } from './types.ts';

export type PresetWorkflowGroup = 'nine_grid' | 'portrait' | 'panorama';

export interface PresetWorkflowSpec {
  id: string;
  group: PresetWorkflowGroup;
  labelKey: string;
  preferredAspectRatio: string;
  prompt: string;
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

export function resolvePresetLaunchConfig(
  preset: PresetWorkflowSpec,
  model: ResolvedImageEditModel,
): { prompt: string; aspectRatio?: string; origin: string } {
  const aspectRatio = snapAspectRatioToModel(preset.preferredAspectRatio, model.aspectRatioOptions);
  return {
    prompt: preset.prompt,
    ...(aspectRatio ? { aspectRatio } : {}),
    origin: `image_preset_${preset.id}`,
  };
}
