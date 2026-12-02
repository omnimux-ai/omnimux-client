/**
 * @file builtin-plugins-catalog.js
 * 第一方 OmniMux 插件单一分类与展示目录真源（Host 与 Client 共用）。
 * 与 app/config/plugin-tiers.json 保持 1:1 对齐，禁止写入未交付占位条目与中点分隔符。
 */
/** @typedef {'preview' | 'beta' | 'alpha'} ProductPluginTier */
/**
 * @typedef {object} BuiltinPluginCatalogItem
 * @property {string} id
 * @property {string} categoryId
 * @property {string} iconKey
 * @property {ProductPluginTier} tier
 * @property {string} titleZh
 * @property {string} titleEn
 * @property {string} descZh
 * @property {string} descEn
 * @property {boolean} isProtected
 */
export const OMNIMUX_PLUGIN_CATEGORIES = Object.freeze([
    Object.freeze({
        id: 'content-creation',
        titleZh: '内容创作',
        titleEn: 'Content',
    }),
    Object.freeze({
        id: 'video-visuals',
        titleZh: '视频媒体',
        titleEn: 'Video & Media',
    }),
    Object.freeze({
        id: 'social-marketing',
        titleZh: '社媒运营',
        titleEn: 'Social Ops',
    }),
    Object.freeze({
        id: 'agents-automation',
        titleZh: '系统能力',
        titleEn: 'System',
    }),
]);
/** @type {readonly BuiltinPluginCatalogItem[]} */
export const OMNIMUX_PLUGINS_CATALOG = Object.freeze([
    // 1. 内容创作
    Object.freeze({
        id: 'omnimux-inspiration',
        categoryId: 'content-creation',
        iconKey: 'inspiration',
        tier: 'preview',
        titleZh: '灵感工作台',
        titleEn: 'Inspiration Studio',
        descZh: '本地灵感工作台：订阅信息源、读文章、AI 伴读与爆款选题。',
        descEn: 'Local inspiration workbench: RSS feeds, article reading, AI co-reading, and viral topics.',
        isProtected: false,
    }),
    Object.freeze({
        id: 'omnimux-assets',
        categoryId: 'content-creation',
        iconKey: 'assets',
        tier: 'preview',
        titleZh: '创意资产库',
        titleEn: 'Asset Library',
        descZh: '角色、场景、道具、参考图与资产知识库管理。',
        descEn: 'Named reusable assets: characters, scenes, styles, props, references, and artifacts.',
        isProtected: false,
    }),
    Object.freeze({
        id: 'omnimux-products',
        categoryId: 'content-creation',
        iconKey: 'products',
        tier: 'preview',
        titleZh: '带货选品库',
        titleEn: 'Product Library',
        descZh: '电商选品库：商品规格、核心卖点提取与素材绑定。',
        descEn: 'Sellable objects library: specs, selling points extraction, and media references.',
        isProtected: false,
    }),
    Object.freeze({
        id: 'omnimux-influencer',
        categoryId: 'content-creation',
        iconKey: 'influencer',
        tier: 'alpha',
        titleZh: '角色工作台',
        titleEn: 'Character Studio',
        descZh: '虚拟角色定制、多视图生成、动作迁移与复刻工作台。',
        descEn: 'Character design, multi-view sheets, motion transfer, and video recreation studio.',
        isProtected: false,
    }),
    // 2. 视频媒体
    Object.freeze({
        id: 'omnimux-clip',
        categoryId: 'video-visuals',
        iconKey: 'clip',
        tier: 'preview',
        titleZh: '视频工作台',
        titleEn: 'Clip Studio',
        descZh: '剪辑台：时间线、多轨道、智能字幕对齐与视频导出。',
        descEn: 'Official timeline editor: multi-track editing, subtitle alignment, and video export.',
        isProtected: false,
    }),
    Object.freeze({
        id: 'omnimux-viewer',
        categoryId: 'video-visuals',
        iconKey: 'viewer',
        tier: 'preview',
        titleZh: '多媒体查看器',
        titleEn: 'Media Viewer',
        descZh: '图像、视频、音频、PDF 与文档内联全格式流式渲染。',
        descEn: 'Inline rendering for images, video, audio, PDF and Office documents via display_file.',
        isProtected: false,
    }),
    Object.freeze({
        id: 'omnimux-video',
        categoryId: 'video-visuals',
        iconKey: 'video',
        tier: 'preview',
        titleZh: '视频处理引擎',
        titleEn: 'Video Engine',
        descZh: '本地深度图提取 (Depth Anything)、格式转码与超分。',
        descEn: 'Local ffmpeg processing, depth maps extraction (Depth Anything V2), and video understanding.',
        isProtected: false,
    }),
    // 3. 社媒运营
    Object.freeze({
        id: 'omnimux-publish',
        categoryId: 'social-marketing',
        iconKey: 'publish',
        tier: 'beta',
        titleZh: '矩阵分发',
        titleEn: 'Multi-Publish',
        descZh: '多平台一键排期分发、账号发布账本与发布状态监控。',
        descEn: 'Multi-platform scheduled publishing, subtask ledger, and distribution monitoring.',
        isProtected: false,
    }),
    Object.freeze({
        id: 'omnimux-accounts',
        categoryId: 'social-marketing',
        iconKey: 'accounts',
        tier: 'beta',
        titleZh: '账号矩阵',
        titleEn: 'Account Matrix',
        descZh: '矩阵账号管理：多平台账号授权连接、分组与状态巡检。',
        descEn: 'Official social accounts manager: connect, group, and inspect platform accounts.',
        isProtected: false,
    }),
    Object.freeze({
        id: 'omnimux-analytics',
        categoryId: 'social-marketing',
        iconKey: 'analytics',
        tier: 'beta',
        titleZh: '表现分析',
        titleEn: 'Analytics',
        descZh: '社媒全域大盘、互动指标监控与投放效果分析看板。',
        descEn: 'Social analytics dashboard: performance metrics and traffic insights.',
        isProtected: false,
    }),
    Object.freeze({
        id: 'omnimux-tiktok-selection',
        categoryId: 'social-marketing',
        iconKey: 'tiktok-selection',
        tier: 'alpha',
        titleZh: 'TikTok 选品',
        titleEn: 'TikTok Product Selection',
        descZh: '发现和筛选 TikTok 热门商品，审核合规风险并生成带货素材。',
        descEn: 'Discover and screen trending TikTok products, audit compliance, and generate assets.',
        isProtected: false,
    }),
    // 4. 系统能力
    Object.freeze({
        id: 'omnimux-workflow',
        categoryId: 'agents-automation',
        iconKey: 'workflow',
        tier: 'preview',
        titleZh: '工作流画布',
        titleEn: 'Workflow Canvas',
        descZh: '无限画布节点编排，复杂多步骤任务 DAG 可视化。',
        descEn: 'Infinite canvas node DAG editing, agent control, and visual task orchestration.',
        isProtected: false,
    }),
    Object.freeze({
        id: 'omnimux-browser',
        categoryId: 'agents-automation',
        iconKey: 'browser',
        tier: 'preview',
        titleZh: '浏览器伴侣',
        titleEn: 'Browser Companion',
        descZh: '基于 DOM 编号与 WebSocket 桥接的网页自主操作感知。',
        descEn: 'Browser companion extension: DOM indexing and browser automation bridge.',
        isProtected: false,
    }),
    Object.freeze({
        id: 'omnimux-bots',
        categoryId: 'agents-automation',
        iconKey: 'bots',
        tier: 'beta',
        titleZh: 'Bots',
        titleEn: 'Bots',
        descZh: '在项目工作区旁打开 Bot 主对话与任务会话。',
        descEn: 'Open Bot conversations and tasks alongside project workspaces.',
        isProtected: false,
    }),
    Object.freeze({
        id: 'omnimux-pibrowse',
        categoryId: 'agents-automation',
        iconKey: 'pibrowse',
        tier: 'alpha',
        titleZh: '指纹浏览器',
        titleEn: 'Fingerprint Browser',
        descZh: '管理隔离指纹浏览器配置、代理池、扩展插件与自动化。',
        descEn: 'Manage isolated fingerprint browser profiles, proxies, extensions, and automation.',
        isProtected: false,
    }),
    Object.freeze({
        id: 'omnimux-social',
        categoryId: 'social-marketing',
        iconKey: 'social',
        tier: 'alpha',
        titleZh: '社媒运营',
        titleEn: 'Social Ops',
        descZh: '统一管理多平台社媒账号矩阵、防关联一致性预检与隔离指纹浏览器环境。',
        descEn: 'Manage multi-platform social accounts, anti-association checks, and isolated browser runtime.',
        isProtected: false,
    }),
    Object.freeze({
        id: 'omnimux',
        categoryId: 'agents-automation',
        iconKey: 'core',
        tier: 'preview',
        titleZh: '核心执行中枢',
        titleEn: 'Core Hub',
        descZh: '运行时网关、多模型渠道与调度底座。',
        descEn: 'OmniMux execution hub: multi-model routing and runtime core.',
        isProtected: true,
    }),
    Object.freeze({
        id: 'omnimux-market',
        categoryId: 'agents-automation',
        iconKey: 'market',
        tier: 'preview',
        titleZh: '技能专家市场',
        titleEn: 'Skills & Experts Market',
        descZh: '技能套件、专家与插件市场管理中枢。',
        descEn: 'Marketplace center for skills, expert agents, and plugins.',
        isProtected: true,
    }),
]);
/** @type {ReadonlyMap<string, BuiltinPluginCatalogItem>} */
export const OMNIMUX_PLUGIN_BY_ID = new Map(OMNIMUX_PLUGINS_CATALOG.map((item) => [item.id, item]));
/** @type {readonly BuiltinPluginCatalogItem[]} */
export const PREVIEW_PLUGINS_CATALOG = Object.freeze(OMNIMUX_PLUGINS_CATALOG.filter((item) => item.tier === 'preview'));
