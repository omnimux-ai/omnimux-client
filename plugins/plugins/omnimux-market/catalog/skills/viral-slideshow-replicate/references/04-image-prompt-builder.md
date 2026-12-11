# Phase 4 参考提示词: 防泄露策略、10 段式生图提示词组装与叠字兜底 (Image Prompt Builder)

> **OmniMux 工具映射说明**：
> - 所有生图调用均通过 `omnimux_image_submit` 完成（必填 `prompt` 与 `dest`；按比例传 `aspectRatio`；若所选模型声明多个 `operation`，显式传入参考图对应的 `operation`）。
> - 当本页 `allowProduct === true` 时，`references` 必须传入 `[{ type: "image", role: "reference", pathOrUrl: "<商品参考图>" }]`（如需显式指定槽位则传 `targetSlot: "reference_image"`，严禁把 `@图片1` 填作 `targetSlot`），同时在 `prompt` 正文中保留 `@图片1` 作为首张参考图的文本指代；当 `allowProduct === false` 时，`references` 必须为空数组 `[]`，且禁止向生图模型发送任何商品图。
> - 当 `imageSourceMode === "smart"` 时，仅重绘或更换了主体道具的页面触发 `omnimux_image_submit`，未触及产品展示且保留底图构图的纯换字页可基于已获批准的底图复用。
> - 组装完 `variants[].pages[].imagePrompt` 后，**必须**先落盘计划 JSON 并运行 `node <skill_dir>/scripts/validate_replication_plan.mjs --plan <plan.json>` 通过才允许提交生图。

---

## 4.1 逐页产品参考图决策与多段式提示词拼装 (replicationPromptBuilder)

以下源码完整保留了复刻管线的两大核心机制：
1. `buildNonReferenceProductPromptContext`：在 `allowProduct === false` 页将产品理解剥离至“品类/日常习惯层级”，彻底隔离品名、品牌与包装形制。
2. `decideReplicationProductReference` 与 `buildReplicationImagePrompt`：核心 10 段加结尾质量栏共 11 个标准区块组装模板（`SOURCE CORE BOOM SOUL` -> `SOURCE PAGE VISUAL DNA TO PRESERVE` -> `PRODUCT FIT ADAPTATION RULE` -> `SOURCE TYPOGRAPHY STYLE TO REPLICATE` -> `NEW PAGE COPY TO RENDER EXACTLY AND LEGIBLY` -> `VISIBLE TEXT HARD RULE` -> `PAGE ROLE AND BASE IMAGE INTENT` -> `PRODUCT UNDERSTANDING` -> `PRODUCT REFERENCE POLICY` -> `NEGATIVE PROMPT / DO NOT GENERATE:` -> `QUALITY BAR:`）。

```typescript
function buildNonReferenceProductPromptContext(productInfo: unknown): string {
    if (!productInfo) return '';
    const audience = sanitizeNonReferenceProductText(
        readProductField(productInfo, ['targetAudience', 'target_audience'])
            || readUnderstandingText(productInfo, ['audienceSignals'], 260),
        productInfo,
    );
    const category = sanitizeNonReferenceProductText(readProductField(productInfo, ['category']), productInfo);
    const claimBoundaries = sanitizeNonReferenceClaimBoundaryText(
        readUnderstandingText(productInfo, ['forbiddenClaims'], 380),
        productInfo,
    );

    return [
        'Product information is invisible copy strategy only on this page, not image content.',
        'Use it to choose safe audience, routine, benefit, and claim boundaries.',
        'Keep product understanding category-level only: daily routine, general nutrition support, steady energy context, and everyday habit proof.',
        'Do not expose ingredient names, dosage, product form, package form, brand identity, or product visual evidence on hidden-product pages.',
        'Render zero visible product objects: no supplement, vitamin product, tablets, capsules, pills, package, brand mark, label, pouch, bottle, box, jar, ecommerce pack shot, product hero image, or product reference image.',
        audience ? `Audience signals: ${audience}` : null,
        category ? `Category boundary: ${category}` : null,
        claimBoundaries ? `Claim boundaries: ${claimBoundaries}` : null,
    ].filter((line): line is string => Boolean(line)).join('\n');
}

function hasMarketingProductRole(sourcePage: Record<string, unknown>): boolean {
    const marketingProduct = asRecord(sourcePage.marketing_product);
    if (
        marketingProduct.present === true
        || marketingProduct.must_replace_with_target_product === true
    ) {
        return true;
    }
    const roleText = [
        sourcePage.marketingProductRole,
        sourcePage.marketing_product_role,
        marketingProduct.role,
    ].map(valueToText).join('\n');
    return /marketing[_\s-]?product|must replace source marketing product/i.test(roleText);
}

function hasSourcePageProductEvidence(sourcePage: Record<string, unknown>): boolean {
    const positiveSourceFields = [
        sourcePage.visible_text,
        sourcePage.visibleText,
        sourcePage.copy_template,
        sourcePage.copyTemplate,
        sourcePage.core_boom_soul,
        sourcePage.coreBoomSoul,
        sourcePage.composition_signature,
        sourcePage.composition,
        sourcePage.narrative_role,
        sourcePage.narrativeRole,
    ].map(valueToText).join('\n').toLowerCase();
    return /\b(product proof|product shot|central_product|supplement|bottle|pouch|package|packaging)\b/.test(positiveSourceFields)
        || /产品|商品|包装|瓶|袋|补充剂|营养品/.test(positiveSourceFields);
}

export function decideReplicationProductReference(params: {
    sourceVisualAnalysis: unknown;
    pageBreakdown?: unknown;
    pageIndex: number;
    pageCount: number;
    hasProductInfo: boolean;
}): ProductReferenceDecision {
    const { sourceVisualAnalysis, pageBreakdown, pageIndex, pageCount, hasProductInfo } = params;
    if (!hasProductInfo) {
        return { useProductReference: false, reason: 'no product selected' };
    }

    const sourcePage = asRecord(getSourcePage(sourceVisualAnalysis, pageIndex));
    if (hasMarketingProductRole(sourcePage)) {
        return { useProductReference: true, reason: 'source page contains a marketing product' };
    }

    if (hasSourcePageProductEvidence(sourcePage)) {
        return { useProductReference: true, reason: 'page visual/text analysis is product-proof oriented' };
    }

    const role = readString(asRecord(pageBreakdown).role);
    if (role === 'proof' && pageCount === 1) {
        return { useProductReference: true, reason: 'single-page proof template needs product reference' };
    }

    return { useProductReference: false, reason: 'page is routine, hook, or context only' };
}

export function buildReplicationImagePrompt(params: {
    sourceVisualAnalysis: unknown;
    pageBreakdown?: unknown;
    pageIndex: number;
    pageCount: number;
	    baseImagePrompt?: string | null;
	    negativePrompt?: string | null;
	    pageCopy?: PageCopy | null;
	    productInfo?: unknown;
	    productContext?: string | null;
    productReferenceDecision?: ProductReferenceDecision;
}): string {
    const {
        sourceVisualAnalysis,
        pageBreakdown,
        pageIndex,
	    pageCount,
	    baseImagePrompt,
	    negativePrompt,
	    pageCopy,
	    productInfo,
	    productContext,
        productReferenceDecision,
    } = params;
    const source = extractSourceVisualDna({ sourceVisualAnalysis, pageBreakdown, pageIndex });
    const fullProductPromptContext = productContext?.trim() || buildProductPromptContext(productInfo);
    const productTopicConflict = hasReplicationProductTopicConflict({
        sourceText: [source.coreSoul, source.visualDna, source.typography].join('\n'),
        productPromptContext: fullProductPromptContext,
    });
    const coreSoul = removeConflictingSourceSemantics(source.coreSoul, productTopicConflict);
    const visualDna = removeConflictingSourceSemantics(source.visualDna, productTopicConflict);
    const typography = removeConflictingSourceSemantics(source.typography, productTopicConflict);
    const reusableBaseImagePrompt = stripGeneratedCopyFromBasePrompt(readString(baseImagePrompt));
    const safeBaseImagePrompt = sanitizeBaseImagePromptTextInstructions(reusableBaseImagePrompt);
    const visualStrategy = readString(asRecord(pageBreakdown).visualStrategy);
    const safeVisualStrategy = visualStrategy
        ? removeConflictingSourceSemantics(visualStrategy, productTopicConflict)
        : null;
    const referenceDecision = productReferenceDecision || decideReplicationProductReference({
        sourceVisualAnalysis,
        pageBreakdown,
        pageIndex,
        pageCount,
        hasProductInfo: Boolean(productInfo),
    });
    const safePageCopy = referenceDecision.useProductReference
        ? pageCopy
        : sanitizeNonReferencePageCopy(pageCopy, productInfo);
    const copyText = buildCopyText(safePageCopy);
    const copyContainsCjk = containsCjk(copyText);

    const productReferencePolicy = referenceDecision.useProductReference
        ? [
            'Use the provided target product reference image as @图片1.',
            'Render the selected target product as the marketing product in this page.',
            'Keep its real package form, colors, logo, and visual identity.',
            'Do not replace it with a generic bottle, jar, box, green label, or unrelated product.',
            `Reason: ${referenceDecision.reason}`,
        ].join('\n')
        : [
            'Do not use product reference images on this page.',
            'Product context may guide the story, but the page should stay a hook, routine, or lifestyle proof page.',
            `Reason: ${referenceDecision.reason}`,
        ].join('\n');
    const productPromptContext = referenceDecision.useProductReference
        ? fullProductPromptContext
        : buildNonReferenceProductPromptContext(productInfo) || (
            fullProductPromptContext
                ? [
                    'Product context exists for copy strategy only.',
                    'Do not render product package, brand mark, label, pouch, bottle, box, jar, ecommerce pack shot, product hero image, or any product reference image on this page.',
                ].join('\n')
                : ''
        );
    const productVisibilityNegative = referenceDecision.useProductReference
        ? null
        : 'target product package; product pack shot; product pouch; supplement pouch; supplement bottle; product label; brand logo; package logo; ecommerce product photo; product hero shot; floating product packaging; product reference image';
    const productVisibilityContract = referenceDecision.useProductReference
        ? null
        : [
            'IMAGE OBJECT VISIBILITY CONTRACT:',
            'This page must contain zero visible product objects.',
            'Do not draw any supplement, vitamin product, tablets, capsules, pills, package, pouch, bottle, label, logo, branded object, or product-like prop.',
            'Render only the human, lifestyle, routine, or evidence scene described in the Base image prompt.',
        ].join('\n');

    return [
        'Create one completed vertical social carousel page by recreating the source post logic, not a polished advertisement.',
        '',
        'SOURCE CORE BOOM SOUL:',
        coreSoul,
        '',
        'SOURCE PAGE VISUAL DNA TO PRESERVE:',
        visualDna,
        productTopicConflict
            ? [
                '',
                'PRODUCT FIT ADAPTATION RULE:',
                'The source topic conflicts with the selected product positioning.',
                'Preserve only the source composition, phone-shot realism, evidence feeling, narrative rhythm, and text style.',
                'Replace source-specific fertility, pregnancy, PCOS, ultrasound, ovulation, baby, female medical-treatment, foot-soak, herbal-water, herbal-tea-water, tea-bag, basin, and body-treatment subjects with target-product-safe daily energy, nutrition, routine, or lifestyle proof subjects.',
                'Base the replacement subject on the new page copy and product understanding, not on the source topic.',
                'Do not replace the source proof rhythm with vector icons, battery icons, app-style symbols, clean white information cards, or a polished supplement advertisement layout.',
            ].join('\n')
            : null,
        '',
        'SOURCE TYPOGRAPHY STYLE TO REPLICATE:',
        typography,
        '',
        'NEW PAGE COPY TO RENDER EXACTLY AND LEGIBLY:',
        copyText || 'Use the generated page copy from the variant text step. Do not reuse source copy.',
        'VISIBLE TEXT HARD RULE:',
        'Render only the quoted Main text and Sub text content above as visible overlay text.',
        'Do not draw the labels "Main text" or "Sub text".',
        'If the Base image prompt mentions header, body, caption, or overlay text, that means the quoted Main/Sub text above only.',
        'Do not translate, localize, paraphrase, expand, shorten, or replace the quoted copy.',
        'Every visible word and character must come from the quoted Main/Sub text.',
        copyContainsCjk
            ? null
            : 'The quoted copy contains no CJK characters; do not render Chinese, Japanese, Korean, kana, hangul, or mixed CJK glyphs anywhere.',
        'Do not add any extra captions, prompt explanations, section labels, quality notes, watermarks, or helper text.',
        '',
        'PAGE ROLE AND BASE IMAGE INTENT:',
        readString(asRecord(pageBreakdown).role) ? `Role: ${readString(asRecord(pageBreakdown).role)}` : `Page: ${pageIndex + 1} of ${pageCount}`,
        productVisibilityContract,
        !safeBaseImagePrompt && safeVisualStrategy ? `Source visual strategy: ${safeVisualStrategy}` : null,
        safeBaseImagePrompt ? `Base image prompt: ${safeBaseImagePrompt}` : null,
        '',
        'PRODUCT UNDERSTANDING:',
        productPromptContext || 'No selected product context.',
        '',
        'PRODUCT REFERENCE POLICY:',
        productReferencePolicy,
        '',
	            'NEGATIVE PROMPT / DO NOT GENERATE:',
	        [
	            readString(negativePrompt),
	            source.negativeTerms,
	            productTopicConflict
                ? 'pregnancy test; ultrasound; baby imagery; pregnant belly; PCOS claim; fertility claim; ovulation chart; female fertility imagery; hormone-treatment visual; medical diagnosis screen; old source brand, formula, or supplement names (such as source-only brand or signature ingredient names); source-only foot bath or soaking-feet routine; green plastic basin; herbal tea water'
                : null,
            productTopicConflict
                ? 'battery icon; lightning icon; vector icon; infographic sticker; clean white info card; polished supplement advertisement; overly neat brand poster; app-style health dashboard'
                : null,
            productVisibilityNegative,
            'prompt labels; section headings; instruction text; explanatory captions; quality bar text; watermark text; raw POV proof scene text',
            'unreadable pseudo-text; mojibake; mixed-language gibberish; translated text; invented captions',
            copyContainsCjk ? null : 'Chinese characters; Japanese characters; Korean characters; kana; hangul; mixed CJK glyphs',
            'do not copy source protected or old-product claims',
            'do not make unsupported medical, fertility, pregnancy, hormone, cure, diagnosis, testosterone, or sexual-performance claims',
            'do not turn the image into a generic clean wellness ad',
        ].filter(Boolean).join('; '),
        '',
        'QUALITY BAR:',
        'Raw phone-shot or screenshot-like TikTok carousel, imperfect but readable, bold high-contrast overlay text, source-like visual rhythm, no generic ad layout, no icon-driven infographic.',
    ].filter((part): part is string => typeof part === 'string' && part.length > 0).join('\n');
}

export default {
    buildReplicationImagePrompt,
    decideReplicationProductReference,
};
```

---

## 4.2 叠字渲染兜底指令 (IMPORTANT TEXT INSTRUCTION)

当单页基础提示词未内嵌明确 `NEW PAGE COPY TO RENDER` 段落时，追加以下文本渲染硬指令：

```typescript
function buildTextInstruction(textContent: any) {
    if (!textContent) return '';
    
    const { mainText, subText } = textContent;
    if (!mainText && !subText) return '';
    
    let instruction = '\n\nIMPORTANT TEXT INSTRUCTION: Render the following text prominently on the image.';
    
    if (mainText) {
        instruction += `\nMain text: "${mainText}"`;
    }
    if (subText) {
        instruction += `\nSub text: "${subText}"`;
    }
    
    // 添加样式指导
    instruction += '\nStyle: Bold, high contrast, readable. Position text in a visually balanced location.';
    instruction += '\nDo NOT obstruct the main subject. Ensure text is legible against the background.';
    
    return instruction;
}
```
