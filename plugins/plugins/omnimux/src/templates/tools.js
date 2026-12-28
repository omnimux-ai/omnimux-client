/**
 * @file tools.js
 * 灵感模板与生成工作流 Agent 只读查询工具：
 * 开放全量 395+ 套短视频爆款灵感模板（含分镜提示词、时长、平台来源与结构化工作流元数据），
 * 供 Agent 作为生成策划、分镜对标与多模态创作时的上下文参考知识库。
 */

import { ALL_CREATIVE_TEMPLATES, findTemplateById } from './data.js';
import { JSON_TOOL_OUTPUT } from '../tools/schema.js';
export { mountTemplatesTools } from './register.js';

/**
 * 检索灵感模板列表
 * @param {object} params
 * @param {string} [params.category]
 * @param {string} [params.platform]
 * @param {string} [params.query]
 * @param {number} [params.limit=10]
 * @returns {{ total: number, items: Array<object> }}
 */
export function queryCreativeTemplates({
  category,
  platform,
  query,
  limit = 10,
} = {}) {
  const catFilter = category ? String(category).toLowerCase().trim() : '';
  const platFilter = platform ? String(platform).toLowerCase().trim() : '';
  const qFilter = query ? String(query).toLowerCase().trim() : '';
  const maxItems = Math.max(1, Math.min(Number.isFinite(limit) ? Math.floor(limit) : 10, 50));

  const results = [];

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
      const srcPlat = String(item.sourcePlatform || '').toLowerCase();
      if (!srcPlat.includes(platFilter)) continue;
    }

    // 3. 关键词模糊检索 (title, titleEn, prompt, description, tags)
    if (qFilter) {
      const hay = [
        item.title,
        item.titleZh,
        item.titleEn,
        item.description,
        item.prompt,
        item.badge,
        item.categorySlug,
        item.id,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();

      if (!hay.includes(qFilter)) continue;
    }

    // 简版摘要输出（节省上下文 Token）
    const promptSummary = item.prompt
      ? item.prompt.slice(0, 160) + (item.prompt.length > 160 ? '...' : '')
      : '';

    const summary = {
      id: item.id || item.appId,
      title: item.title || item.titleZh,
      titleEn: item.titleEn || '',
      categorySlug: item.categorySlug || item.categoryKey || 'general',
      sourcePlatform: item.sourcePlatform || (item.isApp ? 'omnimux-app' : 'creatify'),
      duration: item.duration || '15s',
      isApp: Boolean(item.isApp),
      hasWorkflow: Boolean(item.workflow || item.manifest),
      promptSummary,
    };
    if (item.workflow) {
      summary.workflowSummary = {
        nodeChain: item.workflow.nodeChain || '',
        nodeCount: item.workflow.nodeCount || 0,
        modelsUsed: item.workflow.modelsUsed || [],
      };
    }
    results.push(summary);
  }

  return {
    total: results.length,
    items: results.slice(0, maxItems),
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
    sourcePlatform: item.sourcePlatform || (item.isApp ? 'omnimux-app' : 'creatify'),
    duration: item.duration || '15s',
    isApp: Boolean(item.isApp),
    prompt: item.prompt || item.descZh || item.description || '',
    workflow: item.workflow || null,
    thumbnailUrl: item.thumbnailUrl || item.cover || '',
    previewVideoUrl: item.previewVideoUrl || '',
  };
}
