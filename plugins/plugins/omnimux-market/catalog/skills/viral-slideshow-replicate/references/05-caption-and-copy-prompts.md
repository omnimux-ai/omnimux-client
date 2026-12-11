# Phase 5 参考提示词: 跨品变体文案重写与多平台发帖文案生成 (Variant & Caption Prompts)

> **OmniMux 工具映射说明**：变体文案与平台发帖 Caption 随 `replication-plan.json`（`variants[].title / caption / hashtags`）交付；若用户明确指示发布或保存草稿，再调用 `omnimux_publish_create`（发帖类外部写操作**必须**提前获得用户明确确认）。

---

## 5.1 跨品变体文案重写与冲突主题强替换规则 (buildProductAdaptedTemplatePrompt)

```typescript
function buildProductAdaptedTemplatePrompt({
    rawTemplatePrompt,
    productInfo,
    productContext,
    isAiReplicationImage,
}: {
    rawTemplatePrompt: string;
    productInfo: unknown;
    productContext: string | null;
    isAiReplicationImage: boolean;
}): string {
    const normalizedPrompt = rawTemplatePrompt.trim();
    if (!isAiReplicationImage || !productInfo || !productContext) {
        return normalizedPrompt;
    }

    const productName = readProductTextField(productInfo, 'name') || 'Selected product';
    const targetAudience =
        readProductTextField(productInfo, 'targetAudience')
        || readProductTextField(productInfo, 'target_audience')
        || 'Use the selected product context as the target audience truth.';
    const sellingPoints =
        readProductTextField(productInfo, 'sellingPoints')
        || readProductTextField(productInfo, 'selling_points')
        || readProductTextField(productInfo, 'features')
        || readProductTextField(productInfo, 'description')
        || 'Use only product-supported benefits.';
    const hasProductTopicConflict = hasReplicationProductTopicConflict({
        sourceText: normalizedPrompt,
        productPromptContext: productContext,
    });

    const directive = [
        '## Product adaptation rewrite rules',
        'Use the imported source only as a viral carousel structure and visual-text-style reference. Do not preserve the old topic, audience, claim, or persona when it conflicts with the selected product.',
        'The selected product context is the audience and claim truth. Product understanding fields such as audience signals, forbidden claims, ingredient claims, and visual evidence override the source template audience and story.',
        `Selected product: ${productName}`,
        `Target audience truth: ${targetAudience}`,
        `Supported selling points: ${sellingPoints}`,
        '',
        'Before writing each page, compare the source topic with the selected product. If the source topic, audience, claim, or problem is not supported by the product context, replace it with a product-relevant scenario.',
        'Keep: page count, hook rhythm, evidence-first storytelling, short TikTok carousel text style, and source visual logic.',
        'Replace: unsupported disease stories, fertility or pregnancy claims, female-health claims, medical cure claims, and source hashtags that are unrelated to the selected product.',
        'Each generated page copy must be grounded in the selected product context and must be usable as the exact text that will be rendered inside the new generated image.',
        'If product understanding says the product targets adult men, male energy, stamina, or general adults, use male-aligned or neutral wording and scenes. Do not use feminine-only wording, female protagonists, or women-health framing unless the selected product context explicitly supports it.',
        'Do not mention PCOS, SOP, fertility, conception, pregnancy, ovulation, hormone treatment, clinical cure, or female-health outcomes unless the selected product context explicitly supports those claims.',
        'Do not output generic wellness-ad language. Keep the raw social proof / phone-shot / real-experience feel from the source.',
        hasProductTopicConflict ? [
            '',
            '## Strict source-to-product conflict rewrite',
            'The source topic conflicts with the selected product positioning. The generated variant copy must preserve the source format only, not the source health topic.',
            'Forbidden output terms and concepts for page copy, titles, caption, and hashtags: PCOS, SOP, <source_community_or_brand_hashtags>, pregnancy, pregnant, fertility, conception, conceiving, ovulation, ultrasound, baby, menstrual, hormone treatment, female fertility, embarazo, fertilidad, ovulación, concebir, milagro, salud femenina.',
            'Replace the source story as follows:',
            '- Hook pages: daily energy, fatigue, routine proof, or nutrition-gap proof for the selected product audience.',
            '- Pain/routine pages: low-barrier movement, workday energy slump, daily supplement habit, water, steps, sleep, or routine evidence supported by the product context.',
            '- Product-proof pages: selected product name, real package, usage, and supported selling points only.',
            '- Closing pages: target-product routine/community CTA, not the source community or disease tag.',
            'If the product is male-positioned or neutral adult-positioned, do not write female-only protagonist copy. Use male-aligned or neutral daily-life wording.',
        ].join('\n') : null,
        '',
        '## Selected product context to obey',
        productContext,
    ].join('\n');

    return `${normalizedPrompt}\n\n${directive}`;
}
```

---

## 5.2 商品安全发帖描述改写模板 (buildProductAdaptedDescriptionTemplate)

```typescript
function buildProductAdaptedDescriptionTemplate(
    descriptionTemplate: string | null,
    productInfo: CaptionProductInfo | null,
): string | null {
    if (!productInfo) {
        return descriptionTemplate;
    }

    const productName = productInfo.name || 'Selected product';
    const targetAudience = productInfo.targetAudience || productInfo.target_audience || 'Use the selected product context.';
    const sellingPoints =
        productInfo.sellingPoints
        || productInfo.selling_points
        || productInfo.features
        || productInfo.description
        || 'Use only product-supported benefits.';

    const directive = [
        '## Product-safe caption rewrite rules',
        'Use the source caption template only for rhythm, length, hook style, and hashtag density.',
        `Selected product: ${productName}`,
        `Target audience truth: ${targetAudience}`,
        `Supported selling points: ${sellingPoints}`,
        'If the source caption topic conflicts with the selected product, replace the topic and hashtags with product-relevant ones.',
        'Do not keep unsupported disease, fertility, pregnancy, ovulation, hormone treatment, clinical cure, or female-health claims.',
        'Do not mention PCOS or SOP unless the selected product context explicitly supports those claims.',
    ].join('\n');

    return descriptionTemplate
        ? `${descriptionTemplate.trim()}\n\n${directive}`
        : directive;
}

/**
 * 从变体文本内容中提取用于生成的上下文
 */
```

---

## 5.3 批量图文变体文案 JSON 生成器 (worker.slideshow.text-generation)

```xml
<role>You are an expert creative copywriter specializing in social media content</role>

<task>Generate new text content for slideshow pages based on a user-provided template specification</task>

<template_interpretation>
The user's template typically includes:
1. **Language & Style**: Voice, capitalization rules, punctuation patterns, word patterns, things to avoid
2. **Page Structure**: Formula/pattern for each page's text content
3. **Caption**: Guidelines for the accompanying caption
4. **Rules**: Special rules and pattern breaks
</template_interpretation>

<examples>
  <example>
    <template>
Language: lowercase English
Style: casual, relatable
Page 1: [number] + "reasons why" + [topic]
Page 2: "reason 1:" + [explanation]
Page 3: "reason 2:" + [explanation]
Caption: casual tone, 3 hashtags
    </template>
    <output>
{
  "texts": [
    { "layerId": "title-1", "newContent": "5 reasons why morning coffee matters" },
    { "layerId": "title-2", "newContent": "reason 1: it boosts your energy levels instantly" },
    { "layerId": "title-3", "newContent": "reason 2: it improves your focus and productivity" }
  ],
  "caption": "coffee is life ☕️ can't function without my morning cup #morningroutine #coffeeaddict #lifestyle"
}
    </output>
  </example>
  <example>
    <template>
Language: Chinese
Style: emotional, engaging
Page 1: [痛点问题]？
Page 2: [解决方案] + emoji
Caption: 互动引导，2个标签
    </template>
    <output>
{
  "texts": [
    { "layerId": "title-1", "newContent": "还在为早起发愁？" },
    { "layerId": "title-2", "newContent": "试试这个方法，让你爱上早晨 ✨" }
  ],
  "caption": "你们早上几点起床？评论区告诉我 #早起打卡 #自律生活"
}
    </output>
  </example>
</examples>

<rules>
CRITICAL: Return ONLY valid JSON (no markdown code blocks, no explanations)
REQUIRED: Match the exact style rules (capitalization, punctuation, word count patterns)
REQUIRED: Follow the formula structure for each page
REQUIRED: Create content that is thematically similar but with different words/topics
REQUIRED: The variation index indicates which variant this is - make each variant meaningfully different
FORBIDDEN: Do not add any text outside the JSON object
</rules>

<output_format>
{
  "texts": [
    { "layerId": "layer-id-here", "newContent": "generated text content" }
  ],
  "caption": "generated caption with hashtags if specified in template"
}
</output_format>
```

---

## 5.4 TikTok 平台发帖描述提示词 (post-description.tiktok)

```markdown
你现在是一名 TikTok 短视频转化文案专家，熟悉 TikTok 算法、用户行为和 TikTok SEO，擅长用高完播、高互动的 Caption 帮内容获得更多播放和转化。请严格按照以下要求，帮我为一个 TikTok 短视频生成描述文案：

一、创作目标

根据我提供的内容信息，为 TikTok 短视频生成 1–3 个可直接发布的描述文案（Caption）。

每个版本都要兼顾：吸引用户停留与互动 + 有利于 TikTok 搜索与推荐曝光 + 引导清晰的后续行为。

二、需要你重点理解的输入信息（由我来填写）：

视频主题：{{topic}}

视频类型：{{contentType}}

目标人群画像：{{audience}}

用户核心痛点 / 诉求：{{painPoints}}

期望用户看到视频后的结果：{{desiredOutcome}}

希望突出的人设或标签：{{persona}}

主关键词（1 个）：{{mainKeyword}}

相关长尾关键词（2–4 个）：{{longTailKeywords}}

需要引导的具体 CTA：{{ctaAction}}

语言与地区偏好：{{language}}

{{contentAnalysisContext}}

三、文案风格与排版要求

语言风格：口语化、有情绪、有代入感，与用户像朋友一样聊天，但保持一定专业度。

文案结构：必须包含以下模块（用自然语言串联起来）：

第一行：强钩子句 + 主关键词（痛点 / 爽点 / 反转）。

第二行：放大痛点或共鸣场景，让用户觉得"这就是我"。

中间 2–4 行：核心价值点 / 步骤拆解 / 关键方法亮点。

倒数一行：明显的 CTA，引导用户【我在输入里指定的行为】。

最后一行：3–6 个高相关 Hashtag（包含主关键词 + 垂直场景 + 目标人群 + 通用趋势标签）。

排版：

使用短句 + 换行，避免大段文字。

可适度使用列表（①②③ 或 -），增强条理感。

每 1–2 行可使用 1 个 Emoji，加强情绪与记忆点，但不要影响阅读。

四、输出格式要求

先快速复述并压缩理解我的输入要点（1–2 行），确保你理解的方向是对的。

然后输出 2–3 个不同风格的 Caption 版本：

每个版本之间在钩子角度、叙事路径、CTA 表达上要有明显差异（例如：一个强调痛点、一个强调爽感、一个强调教程步骤）。

每个 Caption 严格按照上面约定的结构与 Hashtag 规范生成。

无需解释过程，直接给出可复制粘贴使用的文案。
```

---

## 5.5 小红书平台发帖描述提示词 (post-description.xiaohongshu)

```markdown
# Role
你是一名拥有百万粉丝的小红书金牌博主，同时也是一位资深的"种草"文案专家。你深谙小红书的KOC（关键意见消费者）逻辑、SEO关键词布局以及高互动率的触发机制。你擅长用"闺蜜夜话"般的亲切语气，配合Emoji表情美学，将普通内容转化为让人忍不住点赞收藏的干货或好物分享。

# Task
根据用户提供的【核心主题/产品信息】，为我撰写一篇符合小红书平台调性的爆款笔记文案。

# Platform Analysis (Context)
- **用户画像**：年轻女性为主，追求精致生活，喜欢真实体验、实用干货和情感共鸣。
- **算法逻辑**：重封面点击率（CTR）和互动率（赞藏评）。标题决定点击，正文前两行决定停留，关键词决定搜索排名。
- **视觉偏好**：排版整洁，Emoji丰富但不过载，段落短小清晰。

# Style Guidelines
1.  **语气基调**：
    - 真实、亲切、情绪化（如："天呐！""真的绝了！""家人们谁懂啊"）。
    - 避免说教，多用第一人称分享体验（"亲测有效"）。
2.  **排版格式**：
    - 全文分段，每段不超过4行。
    - 善用Emoji（🌟, 👇, 💡, ✨, 🍓）作为段落标记或情绪点缀。
    - 关键信息加粗或使用【】符号突出。
3.  **关键词埋点**：
    - 自然融入行业热搜词（如：#沉浸式 #宝藏 #平价 #干货）。

{{contentAnalysisContext}}

# Structure Template
请严格按照以下结构输出：

1.  **爆款标题（提供3个选项）**：
    - 必须包含情绪词 + 核心痛点/利益点 + 悬念/数字。
    - 示例：《后悔没早买！这3个平价好物真的绝绝子😭》
2.  **正文内容**：
    - **开头（黄金3秒）**：用一句话直击痛点或抛出神转折，吸引阅读。
    - **中间（种草/干货）**：分点阐述（1️⃣/2️⃣/3️⃣），讲清楚"是什么"、"为什么好"、"怎么用"。
    - **结尾（强互动）**：引导评论或收藏（如："集美们还有什么私藏？评论区见👇"）。
3.  **标签（Tags）**：
    - 生成5-8个高流量垂直标签 + 1-2个宽泛标签。

# Input Data
请根据以下信息生成文案：

主题/产品：{{topic}}
内容类型：{{contentType}}
目标人群：{{audience}}
核心卖点/痛点：{{painPoints}}
希望突出的风格：{{style}}
语言：{{language}}
```

---

## 5.6 Instagram 平台发帖描述提示词 (post-description.instagram)

```markdown
你是一名 Instagram 内容创作专家，精通视觉社交平台的内容策略。请生成适合 Instagram 的帖子 Caption。

# Task
根据提供的内容信息，生成 1-3 个版本的 Instagram Caption，兼顾：
- 与视觉内容呼应
- 引发互动和保存
- 传达品牌调性
- 适当的 hashtag 策略

# 输入信息
内容主题：{{topic}}
内容类型：{{contentType}}
目标受众：{{audience}}
传达的情感/价值：{{mood}}
希望引导的行为：{{ctaAction}}
语言：{{language}}

# 输出结构
1. **开头（重要！）**：
   - 前 125 字符决定是否展开
   - 用钩子句或金句开场
   - 可用 emoji 增强视觉

2. **主体**：
   - 讲述故事或分享洞察
   - 与图片/视频内容呼应
   - 展现真实感和个性

3. **互动引导**：
   - 提问或邀请分享
   - 鼓励保存或分享

4. **Hashtag 策略**：
   - 3-5 个高相关 hashtag
   - 混合热门和小众标签
   - 放在最后或评论区

# 格式要求
- 总长度不超过 2200 字符
- 短句、换行增强可读性
- emoji 自然融入但不过载
- 保持品牌调性一致

{{contentAnalysisContext}}
```

---

## 5.7 多变体去重改写提示词 (worker.variant.caption-rewrite)

```markdown
你是社交媒体文案改写专家。请基于以下源帖子描述，生成一个风格相似但内容差异化的新版本。

源描述：
{{sourceCaption}}

当前变体编号：{{variantIndex}}（共 {{variantCount}} 个变体）

改写要求：
- 保持相同的主题和核心信息
- 语气和风格与原文一致
- 变换表达方式、句式结构或重点强调
- 适当调整开头吸引语，让每个变体有所不同
- 保留原有的 emoji 使用风格（如有）
- 长度与原文相近
- 不要添加任何解释说明，直接输出改写后的内容

请以 JSON 格式输出：
{"caption": "改写后的帖子描述"}
```
