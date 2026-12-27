/**
 * Eight original style presets and pure prompt builders for `创意片头`.
 * Zero external copied copy, zero middot separators, zero DOM/React/Node deps.
 */

export type CreativeIntroPresetId =
  | 'smart_match'
  | 'minimal_editorial'
  | 'chinese_calligraphy'
  | 'literary_handwriting'
  | 'anime_impact'
  | 'cyber_scifi'
  | 'gothic_fantasy'
  | 'custom';

export interface CreativeIntroPresetDef {
  id: CreativeIntroPresetId;
  labelZh: string;
  labelEn: string;
  descZh: string;
  descEn: string;
  styleDirectiveZh: string;
  styleDirectiveEn: string;
  motionDirectiveZh: string;
  motionDirectiveEn: string;
}

export const CREATIVE_INTRO_PRESETS: readonly CreativeIntroPresetDef[] = [
  {
    id: 'smart_match',
    labelZh: '智能匹配',
    labelEn: 'Smart Match',
    descZh: '依据画面光影与色调自动匹配片名排版',
    descEn: 'Adapts title lettering to scene lighting and palette',
    styleDirectiveZh: '依据画面原有光影、景深和色彩气质，自然融入具有电影海报质感的中文主标题排版',
    styleDirectiveEn: 'Blend cinematic title typography naturally into the existing lighting, depth, and palette',
    motionDirectiveZh: '镜头轻微推近，文字伴随柔和光影浮现并保持稳定停留',
    motionDirectiveEn: 'Gentle push-in as the title fades in smoothly with soft ambient light',
  },
  {
    id: 'minimal_editorial',
    labelZh: '简约高级',
    labelEn: 'Minimal Editorial',
    descZh: '克制留白与精致衬线字排',
    descEn: 'Restrained whitespace and refined serif lettering',
    styleDirectiveZh: '采用高雅极简杂志风无多余装饰的纤细衬线字体，均衡留白，低饱和度清晰对比',
    styleDirectiveEn: 'Refined minimalist editorial serif lettering with generous spacing and subtle high contrast',
    motionDirectiveZh: '画面缓慢呼吸式平移，文字逐字清晰显现后定格',
    motionDirectiveEn: 'Subtle calm camera drift while the lettering settles cleanly into place',
  },
  {
    id: 'chinese_calligraphy',
    labelZh: '中式书法',
    labelEn: 'Brush Calligraphy',
    descZh: '苍劲墨韵与宣纸印章氛围',
    descEn: 'Expressive ink brushwork with subtle seal accent',
    styleDirectiveZh: '采用苍劲有力的原创毛笔行楷书法字体，辅以淡雅飞白笔触与克制朱红方印点缀',
    styleDirectiveEn: 'Expressive ink-brush calligraphy lettering with natural dry-brush texture and a restrained seal accent',
    motionDirectiveZh: '笔锋墨迹由左至右自然晕染书写成型，背景微动如烟波流转',
    motionDirectiveEn: 'Ink strokes sweep smoothly into form as subtle atmospheric haze drifts across the frame',
  },
  {
    id: 'literary_handwriting',
    labelZh: '文艺手写',
    labelEn: 'Warm Handwriting',
    descZh: '松弛手写钢笔字与胶片颗粒',
    descEn: 'Relaxed pen lettering with gentle film grain',
    styleDirectiveZh: '采用自然松弛的文艺手写钢笔字体，略带纸感柔光与细腻胶片颗粒氛围',
    styleDirectiveEn: 'Relaxed handwritten fountain-pen lettering with soft sunlit glow and subtle analog grain',
    motionDirectiveZh: '手持感轻柔晃动，手写标题随温暖光线渐亮显现',
    motionDirectiveEn: 'Soft organic camera sway as warm light illuminates the handwritten title',
  },
  {
    id: 'anime_impact',
    labelZh: '热血动漫',
    labelEn: 'Dynamic Anime',
    descZh: '锐利斜体描边与速度线张力',
    descEn: 'Bold angled outlines and kinetic speedlines',
    styleDirectiveZh: '采用力量感锐利斜切立体字形，加粗深色描边与高对比能量光束速度线点缀',
    styleDirectiveEn: 'Bold angled anime title design with crisp outlines and energetic speedline accents',
    motionDirectiveZh: '画面瞬间爆发轻微震动与速度光效，标题高速切入后定格',
    motionDirectiveEn: 'Punchy dynamic zoom with light streaks as the title snaps sharply into frame',
  },
  {
    id: 'cyber_scifi',
    labelZh: '赛博科幻',
    labelEn: 'Neon Sci-Fi',
    descZh: '几何切割字形与冷暖霓虹边缘',
    descEn: 'Geometric display type with crisp neon edge light',
    styleDirectiveZh: '采用冷峻未来几何切割显示字体，带细微金属反射与克制冷青霓虹边缘光',
    styleDirectiveEn: 'Sharp futuristic geometric display typography with metallic sheen and crisp cyan edge highlights',
    motionDirectiveZh: '轻微扫描光波横掠屏幕，数字标题迅速解码锁定成型',
    motionDirectiveEn: 'A sleek scanline sweep resolves the geometric title into sharp locked focus',
  },
  {
    id: 'gothic_fantasy',
    labelZh: '哥特玄幻',
    labelEn: 'Mythic Gothic',
    descZh: '修长雕饰字形与浮雕金属质感',
    descEn: 'Tall ornamental lettering with weathered metal texture',
    styleDirectiveZh: '采用神秘修长带有轻微尖角雕饰的浮雕暗银金属字体，配薄雾微光烘托史诗氛围',
    styleDirectiveEn: 'Tall ornamental gothic lettering carved in weathered silver metal amid atmospheric mist',
    motionDirectiveZh: '冷色薄雾在前景缓缓流动，金属标题在逆光中逐步勾勒轮廓',
    motionDirectiveEn: 'Cool mist drifts across the foreground as backlight reveals the carved metal title',
  },
  {
    id: 'custom',
    labelZh: '自定义风格',
    labelEn: 'Custom Style',
    descZh: '自由输入字体材质与氛围要求',
    descEn: 'Describe your own typography, texture, and mood',
    styleDirectiveZh: '根据用户自定义风格描述设计和谐醒目的片头标题',
    styleDirectiveEn: 'Design cohesive title typography guided by the user custom style description',
    motionDirectiveZh: '根据标题气质平滑推镜，让文字自然浮现并保持清晰可读',
    motionDirectiveEn: 'Smooth camera push-in revealing the custom-styled title clearly',
  },
] as const;

const PRESET_MAP = new Map<CreativeIntroPresetId, CreativeIntroPresetDef>(
  CREATIVE_INTRO_PRESETS.map((item) => [item.id, item]),
);

export function getCreativeIntroPreset(id: string): CreativeIntroPresetDef {
  return PRESET_MAP.get(id as CreativeIntroPresetId) ?? CREATIVE_INTRO_PRESETS[0]!;
}

export function buildCreativeIntroImagePrompt(input: {
  title: string;
  presetId: CreativeIntroPresetId;
  customStyle?: string;
  locale: 'zh' | 'en';
}): string {
  const cleanTitle = input.title.trim();
  const preset = getCreativeIntroPreset(input.presetId);
  const custom = (input.customStyle ?? '').trim();

  if (input.locale === 'en') {
    const styleText = input.presetId === 'custom' && custom
      ? custom
      : `${preset.styleDirectiveEn}${custom ? `; ${custom}` : ''}`;
    return `Keep the base scene frame intact and add a prominent main title reading "${cleanTitle}". ${styleText}. Maintain crisp legibility and balanced film-poster composition.`;
  }
  const styleText = input.presetId === 'custom' && custom
    ? custom
    : `${preset.styleDirectiveZh}${custom ? `；${custom}` : ''}`;
  return `保留原定格画面的主体与构图，在合适留白区域添加醒目的片头主标题“${cleanTitle}”。${styleText}。保持字迹清晰易读、画面比例协调自然。`;
}

export function buildCreativeIntroMotionPrompt(input: {
  title: string;
  presetId: CreativeIntroPresetId;
  locale: 'zh' | 'en';
}): string {
  const cleanTitle = input.title.trim();
  const preset = getCreativeIntroPreset(input.presetId);
  if (input.locale === 'en') {
    return `Animate this title poster "${cleanTitle}" as a short cinematic opening shot. ${preset.motionDirectiveEn}. Keep the lettering legible and undeformed.`;
  }
  return `将这张片头海报“${cleanTitle}”制作成流畅的开场动效镜头。${preset.motionDirectiveZh}，保持标题文字清晰稳定不变形。`;
}
