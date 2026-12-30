/**
 * @file tools.js
 * 灵感模板与生成工作流 Agent 只读查询工具：
 * 开放全量 402 套创意模板与精选应用（395 套创意模板 + 7 款精选应用），
 * 接入共享双语检索引擎，支持中文提示词、英文提示词、双语同义词与分类汇总。
 */

import { ALL_CREATIVE_TEMPLATES, findTemplateById } from './data.js';
import { buildFacetCounts, rankCatalogItems } from '../../lib/host-kit.js';
export { mountTemplatesTools } from './register.js';

export const CREATIVE_TEMPLATE_COUNT = ALL_CREATIVE_TEMPLATES.length;

function resolvePlatform(item) {
  return item.sourcePlatform || (item.isApp ? 'omnimux-app' : 'creatify');
}

function summarizeText(text, max = 160) {
  if (typeof text !== 'string' || !text) return '';
  return text.length > max ? `${text.slice(0, max)}...` : text;
}

/**
 * 统计模板分类与来源平台分布（供零命中回传提示与统一检索复用）
 * @param {readonly object[]} [items]
 * @returns {{ categories: Array<{ id: string, count: number }>, platforms: Array<{ id: string, count: number }> }}
 */
export function getCreativeTemplateFacets(items = ALL_CREATIVE_TEMPLATES) {
  const facets = buildFacetCounts(items, {
    categories: (item) => item?.categorySlug || item?.categoryKey || 'general',
    platforms: (item) => (item ? resolvePlatform(item) : ''),
  });
  return {
    categories: facets.categories || [],
    platforms: facets.platforms || [],
  };
}

/**
 * 检索灵感模板列表
 * @param {object} params
 * @param {string} [params.category]
 * @param {string} [params.platform]
 * @param {string} [params.query]
 * @param {number} [params.limit=10]
 * @returns {{ total: number, items: Array<object>, facets?: { categories: Array<{ id: string, count: number }>, platforms: Array<{ id: string, count: number }> } }}
 */
export function queryCreativeTemplates({
  category,
  platform,
  query,
  limit = 10,
  includeZhSummary = false,
} = {}) {
  const catFilter = category ? String(category).toLowerCase().trim() : '';
  const platFilter = platform ? String(platform).toLowerCase().trim() : '';
  const qFilter = query ? String(query).trim() : '';
  const maxItems = Math.max(1, Math.min(Number.isFinite(limit) ? Math.floor(limit) : 10, 50));

  const filtered = [];
  for (const item of ALL_CREATIVE_TEMPLATES) {
    if (!item) continue;

    // 1. 分类匹配 (slug 或中文名)
    if (catFilter) {
      const catSlug = String(item.categorySlug || item.categoryKey || '').toLowerCase();
      const catName = String(item.categoryNameZh || item.badge || '').toLowerCase();
      const matchesCat = catSlug.includes(catFilter) || catName.includes(catFilter);
      if (!matchesCat) continue;
    }

    // 2. 平台来源匹配
    if (platFilter) {
      const srcPlat = String(resolvePlatform(item)).toLowerCase();
      if (!srcPlat.includes(platFilter)) continue;
    }

    filtered.push(item);
  }

  const ranked = qFilter
    ? rankCatalogItems(filtered, qFilter, {
        getFields: (item) => [
          { text: item.title || item.titleZh || '', weight: 6 },
          { text: item.titleEn || '', weight: 5 },
          { text: [item.categoryNameZh, item.categorySlug, item.categoryKey, item.badge].filter(Boolean).join(' '), weight: 4 },
          { text: [
            ...(Array.isArray(item.tags) ? item.tags : []),
            ...(Array.isArray(item.manifest?.metadata?.tags) ? item.manifest.metadata.tags : []),
          ].filter(Boolean).join(' '), weight: 4 },
          { text: [item.descZh, item.descEn, item.description].filter(Boolean).join(' '), weight: 3 },
          { text: item.promptZh || '', weight: 3 },
          { text: item.prompt || '', weight: 2.5 },
          { text: item.id || item.appId || '', weight: 2 },
        ],
      }).map((entry) => entry.item)
    : filtered;

  const items = ranked.slice(0, maxItems).map((item) => {
    const summary = {
      id: item.id || item.appId,
      title: item.title || item.titleZh,
      titleEn: item.titleEn || '',
      categorySlug: item.categorySlug || item.categoryKey || 'general',
      sourcePlatform: resolvePlatform(item),
      duration: item.duration || '15s',
      isApp: Boolean(item.isApp),
      hasWorkflow: Boolean(item.workflow || item.manifest),
      promptSummary: summarizeText(item.prompt || item.descEn || item.descZh || item.description || '', 160),
    };
    if (includeZhSummary && item.promptZh) {
      summary.promptZhSummary = summarizeText(item.promptZh, 160);
    }
    const desc = item.descZh || item.descEn || item.description || '';
    if (includeZhSummary && desc) {
      summary.description = summarizeText(desc, 160);
    }
    const thumb = item.thumbnailUrl || item.coverUrl || item.cover || '';
    if (includeZhSummary && thumb) {
      summary.thumbnailUrl = thumb;
    }
    if (item.workflow) {
      summary.workflowSummary = {
        nodeChain: item.workflow.nodeChain || '',
        nodeCount: item.workflow.nodeCount || 0,
        modelsUsed: item.workflow.modelsUsed || [],
      };
    }
    return summary;
  });

  return {
    total: ranked.length,
    items,
    ...(ranked.length === 0 ? { facets: getCreativeTemplateFacets() } : {}),
  };
}

/**
 * 调阅指定模板完整数据
 * @param {string} templateId
 * @returns {object | null}
 */
export function getCreativeTemplateDetail(templateId) {
  if (!templateId) return null;
  const item = findTemplateById(templateId);
  if (!item) return null;

  return {
    id: item.id || item.appId,
    title: item.title || item.titleZh,
    titleEn: item.titleEn || '',
    categorySlug: item.categorySlug || item.categoryKey || 'general',
    sourcePlatform: resolvePlatform(item),
    duration: item.duration || '15s',
    isApp: Boolean(item.isApp),
    description: item.descZh || item.descEn || item.description || '',
    prompt: item.prompt || item.descEn || item.descZh || item.description || '',
    promptZh: item.promptZh || item.descZh || '',
    workflow: item.workflow || null,
    manifest: item.manifest || null,
    videoVariants: Array.isArray(item.videoVariants) ? item.videoVariants : [],
    thumbnailUrl: item.thumbnailUrl || item.coverUrl || item.cover || '',
    previewVideoUrl: item.previewVideoUrl || '',
  };
}
