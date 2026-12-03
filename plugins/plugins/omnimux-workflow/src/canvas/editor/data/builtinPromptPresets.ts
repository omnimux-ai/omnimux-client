/**
 * 原创电商与 UGC 提示词预设库（15 套双语预置模板，五类 4 字节律）。
 * 注意：全篇禁止使用中点「·」及任何抄袭外部模板文案。
 */

export type PromptPresetCategoryId =
  | 'ecommerce-hero'
  | 'ugc-script'
  | 'storyboard'
  | 'product-i2v'
  | 'keyframe-motion';

export interface BuiltinPromptPreset {
  id: string;
  category: PromptPresetCategoryId;
  titleZh: string;
  titleEn: string;
  templateZh: string;
  templateEn: string;
  recommendedMaterialTypes?: Array<'text' | 'image' | 'video' | 'audio'>;
}

export const PROMPT_PRESET_CATEGORIES: ReadonlyArray<{
  id: 'all' | PromptPresetCategoryId;
  labelZh: string;
  labelEn: string;
}> = [
  { id: 'all', labelZh: '全部', labelEn: 'All' },
  { id: 'ecommerce-hero', labelZh: '电商主图', labelEn: 'Hero Shot' },
  { id: 'ugc-script', labelZh: '口播脚本', labelEn: 'UGC Script' },
  { id: 'storyboard', labelZh: '分镜脚本', labelEn: 'Storyboard' },
  { id: 'product-i2v', labelZh: '商品视频', labelEn: 'Product Video' },
  { id: 'keyframe-motion', labelZh: '首尾运镜', labelEn: 'Keyframe' },
];

export const BUILTIN_PROMPT_PRESETS: readonly BuiltinPromptPreset[] = [
  // 1-3: 电商主图
  {
    id: 'builtin-ecom-white-studio',
    category: 'ecommerce-hero',
    titleZh: '纯白棚拍质感主图',
    titleEn: 'Pure White Studio Hero',
    templateZh:
      '商品居中正视构图，三点柔光箱均匀打亮边缘轮廓，纯白无缝背景带有自然柔和底部接触阴影，准确还原材质反光与微距质感细节。',
    templateEn:
      'Centered studio product framing on a seamless pure white sweep, soft three-point key light sculpting clean rim highlights and a grounded natural contact shadow.',
    recommendedMaterialTypes: ['image'],
  },
  {
    id: 'builtin-ecom-stone-display',
    category: 'ecommerce-hero',
    titleZh: '米白石膏几何陈列',
    titleEn: 'Minimal Plaster Display',
    templateZh:
      '哑光米白石膏台面搭配简洁阶梯几何块，清晨侧逆光穿过百叶投射温暖光影，低饱和莫兰迪色调烘托家居与美妆高级质感。',
    templateEn:
      'Matte warm ivory plaster plinths arranged geometrically with crisp morning directional light casting subtle architectural shadows in a muted luxury palette.',
    recommendedMaterialTypes: ['image'],
  },
  {
    id: 'builtin-ecom-water-splash',
    category: 'ecommerce-hero',
    titleZh: '冰爽水珠高速摄影',
    titleEn: 'High-Speed Splash Freshness',
    templateZh:
      '高速定格清爽水花与晶莹冷凝水珠附着瓶身，通透冷色调背光穿透液体折射出高光纹理，适合护肤品与饮品高转化主图。',
    templateEn:
      'High-speed commercial splash capture with crisp condensation droplets on the bottle and clean backlit specular highlights for skincare and beverage heroes.',
    recommendedMaterialTypes: ['image'],
  },

  // 4-6: 口播脚本
  {
    id: 'builtin-ugc-3s-hook',
    category: 'ugc-script',
    titleZh: '三秒痛点对比开场',
    titleEn: '3-Second Problem Contrast Hook',
    templateZh:
      '前 3 秒抛出真实使用痛点并给出直观反差画面，中间用一段生活化原声体验说明核心升级点，结尾留出自然评论区提问互动话术。',
    templateEn:
      'Open with a relatable 3-second pain-point contrast, demonstrate the core upgrade in casual first-person demo language, and close with an organic comment prompt.',
    recommendedMaterialTypes: ['text', 'audio'],
  },
  {
    id: 'builtin-ugc-bathroom-routine',
    category: 'ugc-script',
    titleZh: '浴室洗漱真实种草',
    titleEn: 'Morning Routine Authentic Read',
    templateZh:
      '清晨浴室镜前自然光线手持视角，口播语气轻松像朋友分享爱用物，重点强调使用前后的触感变化与省时细节，避免硬广腔。',
    templateEn:
      'Handheld morning mirror routine in soft daylight, speaking conversationally like a trusted friend about real texture improvement and time-saving ease.',
    recommendedMaterialTypes: ['text', 'audio', 'video'],
  },
  {
    id: 'builtin-ugc-desk-setup',
    category: 'ugc-script',
    titleZh: '桌面好物沉浸测评',
    titleEn: 'Desk Setup Hands-On Review',
    templateZh:
      '桌面俯拍与侧拍交替切换，口播按开箱第一印象、桌面占用尺寸、连续使用一周的真实缺点与适合人群四步简洁展开。',
    templateEn:
      'Alternating overhead and angled desk shots covering first unboxing feel, compact footprint, one honest caveat after a week, and who it fits best.',
    recommendedMaterialTypes: ['text', 'video'],
  },

  // 7-9: 分镜脚本
  {
    id: 'builtin-sb-three-act-unbox',
    category: 'storyboard',
    titleZh: '三段式开箱卖点分镜',
    titleEn: 'Three-Beat Unboxing Storyboard',
    templateZh:
      '镜头 1（2 秒）：包装开盒特写与清脆声效；镜头 2（4 秒）：外观工艺微距与核心功能实操演示；镜头 3（3 秒）：实际场景融入与口播号召。',
    templateEn:
      'Shot 1 (2s): tactile unboxing close-up; Shot 2 (4s): craft detail macro plus hands-on feature proof; Shot 3 (3s): lifestyle payoff frame with call to action.',
    recommendedMaterialTypes: ['text', 'video'],
  },
  {
    id: 'builtin-sb-before-after-demo',
    category: 'storyboard',
    titleZh: '前后效果分屏对照脚本',
    titleEn: 'Before-After Proof Sequence',
    templateZh:
      '镜头 1 展示旧方式耗时凌乱；镜头 2 快速切入本品单步操作过程；镜头 3 左右对比完成度与细节特写，字幕突出单项量化改善。',
    templateEn:
      'Beat 1 shows friction of the old workflow; Beat 2 shows effortless one-step application; Beat 3 delivers a side-by-side finish reveal with tight detail punch-in.',
    recommendedMaterialTypes: ['text', 'video'],
  },
  {
    id: 'builtin-sb-fashion-lookbook',
    category: 'storyboard',
    titleZh: '服饰质感三景别切换',
    titleEn: 'Apparel Three-Framing Lookbook',
    templateZh:
      '全景展示穿搭版型轮廓，中景伴随自然走动体现面料垂坠与褶皱流动，近景聚焦缝线走线、纽扣光泽与领口亲肤纹理。',
    templateEn:
      'Wide full-silhouette entrance, medium walking frame revealing fabric drape in motion, and macro cut-in highlighting stitching and textile weave.',
    recommendedMaterialTypes: ['text', 'image', 'video'],
  },

  // 10-12: 商品视频
  {
    id: 'builtin-i2v-macro-sweep',
    category: 'product-i2v',
    titleZh: '微距缓慢推镜扫光',
    titleEn: 'Slow Macro Push with Specular Sweep',
    templateZh:
      '保持商品主体位置与形体完全稳定，镜头缓慢向前推进，一条柔和暖白轮廓光顺滑掠过表面棱线与标志纹理，背景浅景深自然虚化。',
    templateEn:
      'Keep product geometry locked while executing a smooth slow dolly push; a soft studio highlight glides cleanly across bevels against creamy shallow bokeh.',
    recommendedMaterialTypes: ['video'],
  },
  {
    id: 'builtin-i2v-orbit-reveal',
    category: 'product-i2v',
    titleZh: '30 度环绕立体展现',
    titleEn: '30-Degree Turntable Orbit',
    templateZh:
      '摄像机围绕商品中心匀速横向环绕 30 度，完整展示正面标签到侧面曲线过渡，灯光均匀跟随无闪烁畸变，呈现高端广告质感。',
    templateEn:
      'Steady horizontal 30-degree arc orbit around product center revealing front badge to side contour with flicker-free studio lighting.',
    recommendedMaterialTypes: ['video'],
  },
  {
    id: 'builtin-i2v-fabric-breeze',
    category: 'product-i2v',
    titleZh: '轻风拂动细节微动态',
    titleEn: 'Gentle Breeze Texture Motion',
    templateZh:
      '前景主体稳定聚焦，自然轻风带动衣物下摆、丝带或周边绿植叶影微微摆动，营造真实户外阳光氛围与透气质感。',
    templateEn:
      'Subject stays tack-sharp while a subtle ambient breeze animates hems, ribbons, and dappled foliage shadows in warm natural sunlight.',
    recommendedMaterialTypes: ['video'],
  },

  // 13-15: 首尾运镜
  {
    id: 'builtin-kf-desk-to-outdoor',
    category: 'keyframe-motion',
    titleZh: '桌面到户外平滑转场',
    titleEn: 'Desk to Outdoor Match Transition',
    templateZh:
      '保持首帧与尾帧商品视觉中心一致，镜头由室内温暖书桌景别平滑推拉衔接至户外日光露台场景，色彩渐变自然不跳帧。',
    templateEn:
      'Maintain matched central product scale across start and end keyframes while smoothly transitioning lighting from warm indoor desk to sunlit patio.',
    recommendedMaterialTypes: ['video'],
  },
  {
    id: 'builtin-kf-closed-to-open',
    category: 'keyframe-motion',
    titleZh: '合盖静止到开盖焕亮',
    titleEn: 'Closed Lid to Illuminated Open',
    templateZh:
      '从首帧闭合状态出发，容器沿真实机械轴平滑开启过渡到尾帧完整展示状态，内部高光随之温和点亮，结构比例全程保持不变。',
    templateEn:
      'Smoothly articulate packaging from closed start frame along its physical hinge to open end reveal as interior rim lighting brightens naturally.',
    recommendedMaterialTypes: ['video'],
  },
  {
    id: 'builtin-kf-sketch-to-render',
    category: 'keyframe-motion',
    titleZh: '静态线稿渐变为实拍',
    titleEn: 'Sketch Morph to Studio Render',
    templateZh:
      '由首帧纸面手绘轮廓顺滑生出材质肌理与立体阴影，精准对齐尾帧成品光影细节，适合设计工艺背书与新品预告短片。',
    templateEn:
      'Cross-dissolve structural line art seamlessly into physical materials, specular reflections, and grounded studio shadows matching the final frame.',
    recommendedMaterialTypes: ['video'],
  },
];
