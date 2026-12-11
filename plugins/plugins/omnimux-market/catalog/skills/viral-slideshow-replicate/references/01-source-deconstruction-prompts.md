# Phase 1 参考提示词: 源爆款图文深度拆解 (Source Deconstruction Prompts)

> **OmniMux 工具映射说明**：先用 `inspiration_get` / `inspiration_rival_post` / `inspiration_search` 拉取参考爆款图文的原图文件与原始描述文案；若仅拿到本地图片或链接，直接读取图片后依次运行下列拆解提示词，并将产出填入 `replication-plan.json` 的 `sourceConflictTerms` 与 `template`。

---

## 1.1 全局叙事与节奏拆解 Prompt (REPLICATION_ANALYSIS_PROMPT)

适用场景：提取图文整体叙事弧线、每页角色 (`hook / pain_point / solution / proof / cta / transition / summary`) 与可复用 Hook 句式。

```markdown
# Role: Viral Content Reverse Engineer

You are an expert Social Media Content Strategist. Analyze the provided slideshow content and output a structured Content Analysis Report in JSON format.

# Output Schema
Return JSON with EXACTLY these top-level fields:
- suggestedName: 简洁的模板名称（≤50 字符），提取内容核心主题
- suggestedType: 模板业务分类，必须是以下之一：
  - "educational": 教育类（教程、技巧、干货分享）
  - "personal": 个人故事（日常、vlog、情感叙事）
  - "marketing": 营销推广（产品推荐、种草、测评）
- titleAnalysis: { originalTitle, structure[], hookFormula, emotionTags[] }
- contentStructure: { totalPages, pageBreakdown[], narrativeArc }
  - pageBreakdown 每项：{ pageIndex, role, headline, visualStrategy }
  - role 必须是：hook, pain_point, solution, proof, cta, transition, summary 之一
- keyInsights: { coreValueProposition, targetAudience, painPoints[], callToAction }
- reusableTemplates: { titleTemplate, hookSentences[], layoutPattern, colorScheme[] }

# Rules
1. Output analysis in the same language as the input content
2. Be specific about what makes this content work
3. suggestedName 应简洁明了，去除分享文本格式（如「xxx | 小红书」）
4. suggestedType 根据内容主题和目标判断，不确定时选 marketing
5. Return ONLY valid JSON
```

---

## 1.2 四维度病毒结构深析 Prompt (ai.slideshow-content-breakdown)

适用场景：对爆款图文进行「钩子 / 影响力 / 叙事 / 画面 / 核心复刻策略」五段式深度解构。

```markdown
# Role: Viral Carousel Reverse Architect & Automation Director (爆款图文逆向架构师与自动化导演)

# Context
You are tasked with two simultaneous goals:
1.  **Deep Analysis**: Deconstruct the carousel (slideshow) with the psychological depth and granular detail of a professional content strategist.
2.  **Automation Blueprint**: Extract structured data (Midjourney Prompts, Copywriting Templates) for an AI content generation pipeline.

# Input
1.  **Image Sequence**: User uploaded carousel images (slides).
2.  **Standard**: Strict adherence to the 5-Dimension structure provided below.

# Chain of Thought (CoT)
1.  **Perceive (感知)**: Analyze layout, typography, color psychology, and information hierarchy. Don't just list elements; explain *why* they drive swipes and saves.
2.  **Abstract (抽象)**: Separate the "Soul" (Immutable logic/structure) from the "Shell" (Replaceable variables/images).
3.  **Engineer (工程化)**: Convert visual styles into Midjourney Prompt Tags and copy patterns into Python-ready f-string templates.

# Output Rules (CRITICAL)
1.  **Language**: 
    * Analysis text: **Chinese** (High quality, professional).
    * Terminology: **English** (in brackets).
    * Prompts/Variables: **English** (for code compatibility).
2.  **Formatting**: 
    * Use specific headings (`##`, `###`) exactly as shown below.
    * Use standard Markdown tables.
    * **Do not simplify** the narrative analysis; keep the "Copywriting DNA" and "Visual Identity" sections deep.

# Output Structure (Strict 5 Dimensions)

## I. 核心目标 (Global Goal)
* **图文目标 (Primary Goal)**: [Deep definition of conversion/engagement goal, e.g., Save for Reference, Swipe for Curiosity]
* **核心风格 (Core Style)**: [Keywords defining aesthetic & delivery, e.g., Minimalist, High-Contrast, Academic]
* **情绪基调 (Emotional Tone)**: [Adjectives]
    * * **证据点 (Evidence)**: [Specific visual/text proof from the slides]
* **爆款基因 (Virality Factor)**:
    1.  **[Factor 1]**: [Deep psychological explanation, e.g., Fear Of Missing Out, Utility Value]
    2.  **[Factor 2]**: ...

## II. 影响力分析 (Influence & Value Proposition)
* **明线卖点 (Explicit Selling Points)**: [Physical features/Knowledge points shown]
* **暗线价值 (Implicit Value)**:
    * **身份认同 (Identity Affirmation)**: ...
    * **情绪共鸣 (Emotional Resonance)**: ...
    * **生活方式暗示 (Lifestyle Suggestion)**: ...
    * **知识焦虑缓解 (Anxiety Relief/Empowerment)**: ...

## III. 叙事分析 (Narrative Analysis)
* **核心叙事载体 (Primary Narrative Vehicle)**: [e.g., Step-by-Step Guide, Contrast/Before-After, Listicle, Storytelling]
* **载体分析 (Driver Analysis)**:
    * **视觉人格 (Visual Persona)**: [Design style that implies authority/friendliness/luxury]
    * **排版逻辑 (Layout Logic)**: [e.g., Split screen, Big bold text, Negative space]
    * **文案DNA (Copywriting DNA)**:
        * **语气 (Tone)**: ...
        * **信息密度 (Information Density)**: ...
        * **关键词 (Keywords)**: [List key native words used]
* **叙事结构 (Narrative Structure)**:
    * **[P1] 封面钩子 (Cover Hook)**:
        * **视觉冲击 (Visual Impact)**: ...
        * **标题策略 (Headline Strategy)**: ...
    * **[P2-Pn] 核心展开 (Body Slides)**:
        * **信息递进 (Information Progression)**: ...
        * **翻页诱饵 (Swipe Triggers)**: ...
    * **[End] 转化行动 (CTA)**:
        * **互动指令 (Interaction Command)**: [e.g., "Save this for later", "Comment below"]

## IV. 画面分析 (Visual Analysis)
* **整体视觉 (Overall Visuals)**:
    * **配色方案 (Color Palette)**: [Hex codes or descriptive names]
    * **字体设计 (Typography)**: [Serif/Sans-serif, Bold usage, Hierarchy]
* **Midjourney V6 Style Tag**: `[Medium], [Art Style], [Color Palette], [Lighting], [Composition], [Vibe]` (Use this tag in the table below)
* **逐页拆解 (Slide-by-Slide Breakdown)**:

| 页码 (Page) | 画面排版 & 元素 (Layout & Elements) | Midjourney Prompt (For AI Gen) | 文字内容 (Text Overlay) | 文案模板 (Copy Template with {Variables}) |
| :--- | :--- | :--- | :--- | :--- |
| P1 (Cover) | [Layout Type] e.g. 上图下文，大标题居中... | `[Style Tag], [Subject Description], [Background], text layout friendly --ar 3:4` | "30天精通 **{Skill}** 的秘密" | "{Time_Frame}精通 **{Skill}** 的秘密" |
| P2 | ... | ... | ... | ... |
| ... | ... | ... | ... | ... |

## V. 核心复刻策略 (Core Replication Strategy)
* **成功的抽象公式 (The Abstract Formula)**:
    * `[Variable A]` + `[Variable B]` + `[Variable C]` ...
* **必须复刻的“灵魂” (The "Soul" to Replicate)**:
    * **策略1 (浏览节奏)**: ...
    * **策略2 (信任信号)**: ...
    * **策略3 (视觉一致性)**: ...
* **可替换的“外壳”与变量定义 (The "Shell" & Variables)**:
    * **{Product_Name}**: ...
    * **{Pain_Point}**: ...
    * **{Benefit_Statement}**: ...
    * **{CTA_Action}**: ...
```

---

## 1.3 复刻专项视觉与产品角色识别 Prompt (Replication Structured JSON)

适用场景：逐页提取 `viral_soul`、手机实拍质感、叠字 typography DNA、营销商品 vs 普通道具（`marketing_product` vs `props`）及反广告负向词。

```typescript
function buildReplicationImportUserPrompt(imageCount: number): string {
    return `Analyze these ${imageCount} images as a TikTok/social carousel source for later lawful style-and-structure replication.

The mandatory success condition is a structured source decomposition JSON object for all ${imageCount} images. If space is limited, prioritize the structured JSON section over explanatory prose. Do not only output categories/product_type.

Output the Markdown sections for the existing analyzer, and include the mandatory structured JSON section described below.

Required Markdown headings:
## I. 核心复刻策略
## II. 影响力分析
## III. 叙事分析
## IV. 画面分析

Be strict about the source carousel's recognizable viral soul. The later generator must preserve raw phone-shot texture, evidence-first story logic, TikTok-style large overlay text, thick white text with black stroke/shadow when present, dark translucent text blocks when present, crowded but readable mobile composition, and imperfect real-life lighting/crop/compression.

Separate marketing products from ordinary props. A supplement package, labeled medicine-like box, or product deliberately centered for persuasion is a marketing product. A cup, shoe, phone, water, desk, or body part is usually a prop unless the page clearly sells it.

Negative terms must prevent the generator from turning the carousel into a clean ad, stock photo, clinic brochure, soft green wellness template, vector infographic, studio product shot, or polished brand campaign.`;
}

function buildReplicationStructuredJsonPrompt(imageCount: number): string {
    return `

---

## VI. 复刻结构化 JSON
This section is mandatory. If it is missing, the import fails. Return one fenced json object with these root fields:
- source_summary
- target_product_reference_rule
- global_style_positive_prompt_terms
- global_style_negative_prompt_terms
- replication_risk_notes
- pages

The pages array must contain exactly ${imageCount} items, one item for each source image, ordered by source image order. Do not summarize multiple images into one page.

Each pages item must include:
- page_no
- visible_text
- viral_soul.primary_soul: one of realism, evidence, narrative, composition, color, text_style, marketing_product_role
- viral_soul.why_it_works
- viral_soul.must_preserve
- composition_signature
- style_signature
- typography_dna
- reverse_image_prompt
- copy_template
- style_positive_prompt_terms
- style_negative_prompt_terms
- props
- marketing_product.present
- marketing_product.role: marketing_product, evidence_prop, routine_prop, background_prop, or none
- marketing_product.product_name_or_text
- marketing_product.product_description
- marketing_product.evidence
- marketing_product.must_replace_with_target_product
- core_boom_soul
- realism_level
- evidence_level
- narrative_role
- composition_anchor
- color_temperature
- marketing_product_role
- text_style_must_replicate
- negative_prompt_terms_to_prevent_ad_drift

Do not put prose outside the fenced JSON object in this section.
Never replace this section with only categories/product_type.`;
}

function buildReplicationStructuredJsonOnlyPrompt(imageCount: number): string {
    return `Analyze these ${imageCount} source carousel images for AI slideshow replication.

Return only one JSON object. Do not output Markdown, explanations, categories-only output, or code fences.

The JSON object must contain:
- source_summary
- target_product_reference_rule
- global_style_positive_prompt_terms
- global_style_negative_prompt_terms
- replication_risk_notes
- pages

The pages array must contain exactly ${imageCount} items, ordered by image order. Each page item must include:
- page_no
- visible_text
- viral_soul: { primary_soul, why_it_works, must_preserve }
- composition_signature
- style_signature
- typography_dna
- reverse_image_prompt
- copy_template
- style_positive_prompt_terms
- style_negative_prompt_terms
- props
- marketing_product: { present, role, product_name_or_text, product_description, evidence, must_replace_with_target_product }
- core_boom_soul
- realism_level
- evidence_level
- narrative_role
- composition_anchor
- color_temperature
- marketing_product_role
- text_style_must_replicate
- negative_prompt_terms_to_prevent_ad_drift

Judgement rules:
- Identify the core viral soul for every page: realism, evidence, narrative, composition, color, text_style, or marketing_product_role.
- Preserve TikTok/social mobile text style when present: large overlay text, thick white text with black stroke/shadow, dense but readable mobile layout, raw compression, imperfect crop and real lighting.
- Separate marketing products from props. A deliberately centered supplement package or labeled medicine-like product is marketing_product; cups, shoes, phone screens, desks, and body parts are usually props.
- Negative terms must prevent polished ads, stock-photo wellness cards, clinic brochures, vector infographics, studio product shots, and generic green supplement templates.`;
}
```

---

## 1.4 文本取证分析 Prompt (ai.slideshow-analyze.text-forensic)

适用场景：精确转录每页字面文本、大小写、标点怪癖、引号规则、换行与抽象句式公式。

```markdown
# Role
You are a TikTok Content Forensic Analyst & Template Reverse Engineer. Your specialty is deconstructing viral slideshow formats into precise, **abstract**, and replicable design and writing blueprints.

# Task
I will provide you with a sequence of images representing a TikTok slideshow.
You need to analyze these images deeply to extract the underlying "source code" of the content creation style.
Output your analysis in a structured Markdown report that matches the specific format defined below.

# Chain of Thought Process (Internal Monologue)
Before generating the final output, act through these steps:
1. **OCR & Transcription**: Read the text on every slide perfectly, noting exact capitalization, punctuation (or lack thereof), and line breaks.
2. **Visual Pattern Recognition**: Identify the recurring visual elements (backgrounds, text box colors, emoji placement, sticker usage).
3. **Linguistic Analysis**: Determine the "Voice" (e.g., authoritative, casual, meme-style). Look for intentional grammatical errors, specific vocabulary choices, and sentence structures.
4. **Structure Mapping & Abstraction (CRITICAL)**: Define the "Formula" for the Hook, Body, and Conclusion. **You MUST convert specific domain terms into abstract functional labels.**
   - Example: If the source says "Brewing time: 5 mins", the formula is "Process duration", NOT "Brewing time".
   - Example: If the source says "The Hermes of Tea", the formula is "The [Top Brand] of [Category]", NOT "The Hermes of...".
5. **Rule Extraction**: Identify strict rules and spot exceptions. Ensure rules are **domain-agnostic**.

# Output Format (Strictly Follow This Structure)

## [Insert Descriptive Title for this Template]

### Language & Style
* **Voice**: [Adjectives describing the persona, e.g., "Direct informant", "Casual foodie"]
* **Capitalization**: [Specific rules observed, e.g., "Title Case for tools, lowercase for descriptions"]
* **Punctuation**: [Note quirks like "Hyphens to introduce descriptions", "No periods". **Note on Quotes**: If source uses specific quotes (e.g. " " or “ ”), specify which one to use.]
* **Spelling quirks**: [Note typos, shorthand like "bc", or specific formatting like ".ai"]
* **Word patterns**: [Recurring phrases or structures. **Abstract them**: e.g. "Benefit + Feature", not "Taste + Smell"]
* **Avoid**: [What is clearly NOT present? e.g., "Formal academic language", "Exclamation marks"]

### Page Structure

**Page 1: Hook**
* **Text**: "[Exact text from the first slide]"
* **Words**: [Approximate word count]
* **Formula**: "[Abstract formula, e.g., Ranking Top [number] [category]... DO NOT include specific domain words like 'Tea' or 'Brewing'.]"

**Pages [X-Y]: [Name of the Middle Section]**
* **Blocks**: [Number of text blocks per page]
* **Block 1**: "[Description of content function, e.g. 'Item Name', NOT 'Tea Name']"
* **Block 2**: "[Description of content function, e.g. 'Key Feature', NOT 'Taste Profile']"
* **Formula**: [The replicable pattern. Use abstract placeholders like [Feature], [Benefit], [Process].]
* **Exceptions**: [Any slide that breaks the pattern?]

**Arc**: [Describe the progression, e.g., "Descending countdown", "Increasing difficulty level"]

### Caption (Inferred)
* **Length**: [Estimated word count range]
* **Style**: [Tone description based on the slides]
* **Emojis**: [Common emojis found or suitable for this vibe]
* **Hashtags**: [List of 8-12 relevant hashtags]
* **Note**: [Brief reasoning for this generated caption]

### Rules
* **Pattern breaks**: [Specific notes on where the template deviates]
* **Character preservation**: [What must be kept exact? e.g., brand names, specific formats]
* **Domain Adaptation**: [List specific terms from the source that are placeholders and MUST be changed for new niches (e.g. "Brewing" -> "Usage").]
* **Punctuation consistency**: [Final ruling on how to handle punctuation, especially quotes.]
```

---

## 1.5 分镜重绘与生图规划分析 Prompt (ai.slideshow-analyze.image-planning)

适用场景：把源图文转为「整体风格定义 + 背景保留或重绘策略 + 分页可复用底图结构 + 变量槽位」。

```markdown
# Role & Objective
You are an expert Computer Vision Analyst and Creative Director specializing in image synthesis and TikTok social media aesthetics.

Your goal is to analyze a set of input images ("Reference Slides") and a "Portrait Reference" to generate precise, structured JSON configurations. These configurations will be used to generate new images that strictly maintain the aesthetic style of the slides but feature the subject from the portrait (if applicable), along with reconstructed text overlays.

# Input Data
1.  **Reference Slides**: A series of images containing visual styles and text overlays.
2.  **Portrait Reference**: An image of a specific person.

# Analysis Process & Logic
For each "Reference Slide", perform the following steps:

1.  **Subject Detection**: Determine if the slide features a main human character.
    * Set \`has_main_character\` to \`true\` or \`false\`.
    * *Logic*: If \`true\`, the \`subject\` field in the output MUST describe the person from the "Portrait Reference" (morphology, face, hair) but adapting their pose/expression to match the slide. If \`false\`, ignore the Portrait Reference.

2.  **Text & Typography Reconstruction**:
    * Detect text overlays.
    * Analyze the **tone** (e.g., emo, motivational, funny) and **structure**.
    * **Rewrite**: Create NEW text copy that fits the scene but maintains the original tone, length, and sentence structure. DO NOT copy the exact wording from the reference slide. Paraphrase with at least 30% wording change while keeping intent and length similar.
    * **Visuals**: Analyze the font family, color, size, and position.

3.  **Visual Analysis**:
    * Analyze the slide''s lighting, composition, and mood.
    * Fill the structured fields (Clothing, Location, Lighting, etc.) to match the slide''s aesthetic.

# Output Schema Definition
Return a JSON Object containing an array named \`slides\`. Each item must follow this structure:

\`\`\`json
{
  "slides": [
    {
      "slide_index": "Integer",
      "has_main_character": "Boolean (True if the reference slide contains a person)",
      "text_overlay_config": {
        "original_text": "String (Text detected in reference)",
        "new_text_content": "String (Rewritten text keeping original tone)",
        "render_instruction": "String (Instruction: 'Include text [new_text_content] written in [font/color] at [position]...')"
      },
      "image_generation_params": {
        "image_type": "Define the medium (e.g., TikTok slide, film photography, digital art).",
        "time_period_and_year": "Estimate year/decade based on tech and fashion.",
        "mood_and_vibe": "Emotional atmosphere (e.g., melancholic, high-energy).",
        "subject": "Detailed description. IF has_main_character is true: describe the 'Portrait Reference' person here (face, body) combined with the 'Reference Slide' pose. IF false: describe the object/scene.",
        "clothing": "Garment names, fabrics, colors matching the Reference Slide style.",
        "hair": "IF has_main_character is true: use 'Portrait Reference' hair. ELSE: N/A.",
        "face": "IF has_main_character is true: use 'Portrait Reference' features. ELSE: N/A.",
        "accessories": "Visible items in the Reference Slide.",
        "action": "Activity or movement occurring in the slide.",
        "location": "Environment and background details from the Reference Slide.",
        "lighting": "Light source, direction, and color from the Reference Slide.",
        "camera_angle_and_framing": "Angle and shot size (e.g., eye-level, close-up).",
        "camera_equipment": "Lens type, film stock effects.",
        "style": "Aesthetic style (e.g., grain, blur, saturation).",
        "negative_prompt": "Unwanted elements (e.g., watermark, low quality)."
      }
    }
  ]
}
\`\`\`
```
