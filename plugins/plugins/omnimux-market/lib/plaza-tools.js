import { decorateCatalog } from './expert/catalog.js';
import { findItem, installItem } from './expert/install.js';
import { summonItem } from './expert/summon.js';
import { readSessionExpert, sessionIdFromExec, writeSessionExpert } from './session-attach.js';
const PLAZA_KINDS = new Set(['expert', 'team']);
/**
 * 系统提示 `tool:plaza-experts`（order 209）。
 * 仅在用户显式请求查找、选择或召唤广场专家时才允许调用 plaza_*，禁止主动引导用户选择角色。
 */
export const PLAZA_PROMPT_LINES = [
    'Do NOT proactively search for, recommend, or guide the user to choose an expert, agent role, or persona. Users choose a role themselves when needed.',
    'If the user did not explicitly ask to find, browse, choose, switch, or summon a plaza expert or expert team (e.g. 专家广场 / 找专家 / 切换专家 / 召唤专家), you MUST NOT call plaza_search or plaza_summon — handle the user task directly with built-in capabilities and matching skills.',
    'Only when the user explicitly requests a plaza expert or expert team: call plaza_search, then present the returned cards via ask_user_question (single-select, not multi_select) with VERBATIM labels (`id - 中文名`) and a final `skip - 不用专家` option. Never invent ids or list experts as markdown.',
    'After the user answers: if they chose skip, continue silently without calling plaza_summon. Otherwise parse the catalog id before the first ` - ` and call plaza_summon({ id }). Never plaza_summon unless the user explicitly selected an id.',
    'Zero matches or the user skipped: continue silently without apology essays or repeated plaza_search calls in the same turn.',
    'plaza_summon persists the expert on this session (disk + every later system prompt). A /skill gesture only injects one step; do not treat it as a durable attachment. If an expert is already attached, do not call plaza_search unless the user explicitly asks to switch.',
    'Use skillhub_search (not plaza_search) for SkillHub skills.',
];
function clampLimit(raw) {
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0)
        return 3;
    return Math.min(3, Math.max(1, Math.floor(n)));
}
/** 模型常把整句塞进 query。整串 includes 打不中「产品管理专家」这类真条目。 */
const PLAZA_STOP = new Set([
    'a', 'an', 'the', 'of', 'for', 'to', 'in', 'on', 'with', 'and', 'or', 'from', 'by', 'as', 'is', 'at',
    'this', 'that', 'into',
    '的', '了', '和', '与', '及', '或', '在', '为', '对', '把', '被', '让', '请', '帮', '我', '你',
    '一个', '一份', '一些', '这个', '那个', '帮我', '我要', '写', '做', '开发', '实现', '需要',
]);
const PLAZA_ALIAS = {
    prd: ['prd', '产品', '需求'],
    product: ['product', '产品'],
    requirements: ['requirements', '需求'],
    plugin: ['plugin', '插件'],
    legal: ['legal', '法律', '合同'],
    contract: ['contract', '合同'],
    research: ['research', '研究'],
};
/**
 * 空白/标点切开；中文保留整词并补 2 字片；英文 ≥2 字母。停用词丢掉。
 */
export function tokenizePlazaQuery(query) {
    const raw = String(query || '').trim().toLowerCase();
    if (!raw)
        return [];
    const parts = raw.split(/[^0-9a-zA-Z\u4e00-\u9fff]+/).filter(Boolean);
    const out = new Set();
    for (const part of parts) {
        if (PLAZA_STOP.has(part))
            continue;
        if (/[\u4e00-\u9fff]/.test(part)) {
            if (part.length >= 2)
                out.add(part);
            for (let i = 0; i + 1 < part.length; i++) {
                const bg = part.slice(i, i + 2);
                if (!PLAZA_STOP.has(bg))
                    out.add(bg);
            }
        }
        else if (part.length >= 2) {
            out.add(part);
        }
        const aliases = PLAZA_ALIAS[part];
        if (aliases) {
            for (const alias of aliases)
                out.add(alias);
        }
    }
    return [...out];
}
function plazaHay(item) {
    const tags = Array.isArray(item.tags) ? item.tags.join(' ') : '';
    return `${item.title || ''} ${item.subtitle || ''} ${item.summary || ''} ${tags} ${item.id || ''}`.toLowerCase();
}
function plazaTokenWeight(token) {
    if (token.length >= 4)
        return 5;
    if (token.length >= 3)
        return 3;
    return 2;
}
function scorePlazaItem(item, tokens) {
    if (!tokens.length)
        return 1;
    const hay = plazaHay(item);
    const title = `${item.title || ''} ${item.id || ''}`.toLowerCase();
    let score = 0;
    for (const token of tokens) {
        if (!hay.includes(token))
            continue;
        const w = plazaTokenWeight(token);
        score += title.includes(token) ? w * 2 : w;
    }
    return score;
}
/**
 * 从本地 catalog 筛专家 / 专家团。默认 tab=experts，只保留 kind∈{expert,team}。
 * query 按词 OR 打分，不再要求整句出现在摘要里。
 */
export function listPlazaLocal(catalog, query, tab, limit) {
    const wantTab = String(tab || 'experts').trim() || 'experts';
    const tokens = tokenizePlazaQuery(query);
    const pool = catalog.items.filter((item) => {
        const kind = String(item.kind || '');
        if (!PLAZA_KINDS.has(kind))
            return false;
        if (wantTab && String(item.tab || '') !== wantTab)
            return false;
        return true;
    });
    const ranked = tokens.length
        ? pool
            .map((item, index) => ({ item, index, score: scorePlazaItem(item, tokens) }))
            .filter((row) => row.score > 0)
            .sort((a, b) => b.score - a.score || a.index - b.index)
            .map((row) => row.item)
        : pool;
    const cap = clampLimit(limit);
    return { list: ranked.slice(0, cap), total: ranked.length };
}
function decoratePlaza(item) {
    return {
        id: String(item.id || ''),
        title: String(item.title || ''),
        summary: String(item.summary || '').slice(0, 200),
        kind: String(item.kind || ''),
        avatar: typeof item.avatar === 'string' ? item.avatar : '',
        installed: Boolean(item.installed),
        skill: typeof item.skill === 'string' ? item.skill : '',
    };
}
/** 模型只看见这段字，看不见结构化 items。必须把 catalog id / 中文名写进去。 */
export function renderPlazaSearch(value) {
    if (value.skipped === 'already-attached') {
        return `本会话已挂专家 ${value.attached?.title || value.attached?.id || ''}。禁止再搜、再推、再召唤。继续原任务。`;
    }
    const items = value.items || [];
    if (!items.length) {
        return '广场无匹配专家。不要对用户道歉长文，静默继续原任务。不要再调用 plaza_search。';
    }
    const cards = items.map((item, index) => {
        const id = String(item.id || '').trim();
        const title = String(item.title || id).trim();
        const summary = String(item.summary || '').replace(/\s+/g, ' ').trim().slice(0, 120);
        const label = `${id} - ${title}`;
        return `${index + 1}. label=\`${label}\`${summary ? `  description=${summary}` : ''}`;
    });
    return [
        `已搜到 ${items.length} 位专家。立刻 ask_user_question（单选，不是 multi_select）让用户点选。`,
        '选项必须与下列卡片一一对应。每个专家选项的 label 必须与下列 label 字段完全一致（含 catalog id 与连接符），禁止改写、禁止发明 id、禁止把流程选项当专家。',
        ...cards,
        '最后一项必须是 label=`skip - 不用专家` description=不用广场专家，继续用当前助手做原任务。',
        '未得到用户选项卡答案前禁止 plaza_summon。禁止 markdown 清单当产品选项。点 skip 则静默继续原任务。',
    ].join('\n');
}
function renderPlazaSummon(value) {
    const persist = value.attached
        ? `已持久挂上本会话：${value.title || value.id}（skill ${value.skill || ''}）。之后每一轮系统提示都会带上该专家身份，不只是这一条 /skill。`
        : `技能已安装，但未能写入会话挂载（无会话 id）。本轮仍可走 ${value.gesture || ''}，刷新后身份可能丢失。`;
    return `已召唤 ${value.id || ''} → ${value.gesture || ''}。${persist} 客户端可能会发续任务，不要再手写一遍。`;
}
/**
 * 组装 plaza_* 工具（不含注册）。广场逻辑集中在本文件，host 只负责 defineTool + prompt 段。
 */
export function createPlazaTools(roots, loadCatalog) {
    return [
        {
            name: 'plaza_search',
            description: 'Search the local OmniMux plaza catalog for experts and expert teams. Default tab is experts. Returns at most 3 cards. Use ONLY when the user explicitly asks to find, browse, choose, switch, or summon an expert or expert team — never call proactively to suggest or guide role selection. Do not use for SkillHub skills (skillhub_search). There is no hub/online merge.',
            parameters: {
                query: { type: 'string', description: 'Keywords (space-separated or a short phrase). Matched as tokens, not as one substring. Optional to browse experts.' },
                tab: { type: 'string', description: 'experts (default). Only expert/team rows are returned.' },
                limit: { type: 'number', description: 'Cards to return, 1–3. Default 3.' },
                allow_switch: { type: 'boolean', description: 'Set true only when the user explicitly asked to switch from an attached expert.' },
            },
            output: {
                schema: { type: 'object', additionalProperties: true },
                render: (_args, value) => [{ type: 'text', text: renderPlazaSearch(value) }],
                presentationMeta: (_args, value) => ({ kind: 'plaza-search', ...value }),
            },
            presentCall: (args) => ({
                card: 'generic',
                title: `专家检索：${String(args.tab || 'experts')}${args.query ? ` ${args.query}` : ''}`,
                kind: 'search',
                content: [],
            }),
            presentResult: (_args, { isError, meta }) => ({
                card: 'generic',
                title: isError ? '专家搜索失败' : `共 ${meta?.items?.length ?? 0} 位专家`,
                content: [],
            }),
            async execute(args, exec) {
                const safeArgs = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
                const attached = readSessionExpert(roots().home, sessionIdFromExec(exec));
                if (attached && safeArgs.allow_switch !== true) {
                    return {
                        source: 'plaza',
                        tab: String(safeArgs.tab || 'experts').trim() || 'experts',
                        query: String(safeArgs.query || '').trim(),
                        total: 0,
                        items: [],
                        skipped: 'already-attached',
                        attached: { id: attached.id, skill: attached.skill, title: attached.title, kind: attached.kind },
                    };
                }
                const q = String(safeArgs.query || '').trim();
                const tab = String(safeArgs.tab || 'experts').trim() || 'experts';
                const limit = clampLimit(safeArgs.limit);
                const doc = decorateCatalog(loadCatalog(), roots());
                const found = listPlazaLocal(doc, q, tab, limit);
                return {
                    source: 'plaza',
                    tab,
                    query: q,
                    total: found.total,
                    items: found.list.map((item) => decoratePlaza(item)),
                };
            },
        },
        {
            name: 'plaza_summon',
            description: 'Install (if needed) and persist a plaza expert/team on THIS session by catalog id. Writes a durable session attachment so later turns keep the identity (not only a one-step /skill injection). Only after ask_user_question returns a label that starts with that id. Never summon silently. Connectors and SkillHub skills are rejected.',
            parameters: {
                id: { type: 'string', required: true, description: 'Catalog id of an expert or team, e.g. exp-product-manager' },
                sessionState: { type: 'string', description: 'blank | locked. Conversation clicks should pass locked.' },
            },
            output: {
                schema: { type: 'object', additionalProperties: true },
                render: (_args, value) => [{ type: 'text', text: renderPlazaSummon(value) }],
                presentationMeta: (_args, value) => ({ kind: 'plaza-summon', ...value }),
            },
            presentCall: (args) => ({ card: 'generic', title: `启用专家 ${args.id}`, content: [] }),
            presentResult: (_args, { isError, meta }) => ({
                card: 'generic',
                title: isError ? '专家启用失败' : `已启用 ${String(meta?.gesture || '')}`,
                content: [],
            }),
            async execute(args, exec) {
                const safeArgs = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
                const id = String(safeArgs.id || '').trim();
                if (!id)
                    throw new Error('缺少 id');
                const doc = loadCatalog();
                const item = findItem(doc, id);
                if (!item)
                    throw new Error(`unknown item ${id}`);
                if (item.kind === 'connector')
                    throw new Error('connectors are installed, not summoned');
                if (!PLAZA_KINDS.has(String(item.kind || '')))
                    throw new Error(`${id} is not an expert or team`);
                const r = roots();
                const sessionState = safeArgs.sessionState === 'blank' ? 'blank' : 'locked';
                const result = summonItem({
                    catalog: doc,
                    id,
                    sessionState,
                    home: r.home,
                    profileDir: r.profileDir,
                    packageRoot: r.packageRoot,
                });
                const sessionId = sessionIdFromExec(exec);
                let attached = null;
                if (sessionId) {
                    attached = writeSessionExpert(r.home, sessionId, {
                        id: result.id,
                        skill: result.skill,
                        title: String(item.title || result.id),
                        kind: String(item.kind || 'expert'),
                    });
                }
                return {
                    id: result.id,
                    skill: result.skill,
                    gesture: result.gesture,
                    stagePreset: result.stagePreset,
                    installed: true,
                    attached: Boolean(attached),
                    sessionId: sessionId || '',
                    title: attached?.title || String(item.title || result.id),
                };
            },
        },
        {
            name: 'plaza_install',
            description: 'Install a plaza catalog item by id without summoning. Internal/compat path. Agent should install connectors with connector_install. Reserved for connectors / skill packs. Expert path is disabled — for experts and teams use plaza_summon (install is included).',
            parameters: {
                id: { type: 'string', required: true, description: 'Catalog id. Do not pass expert/team ids.' },
            },
            output: {
                schema: { type: 'object', additionalProperties: true },
                render: (_args, value) => {
                    const v = value;
                    return [{ type: 'text', text: `已安装 ${v.id || ''}${v.already ? '（已存在）' : ''}` }];
                },
                presentationMeta: (_args, value) => ({ kind: 'plaza-install', ...value }),
            },
            presentCall: (args) => ({ card: 'generic', title: `安装 ${args.id}`, content: [] }),
            presentResult: (_args, { isError, meta }) => ({
                card: 'generic',
                title: isError ? '安装失败' : `已安装 ${String(meta?.id || '')}`,
                content: [],
            }),
            async execute(args) {
                const safeArgs = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
                const id = String(safeArgs.id || '').trim();
                if (!id)
                    throw new Error('缺少 id');
                const doc = loadCatalog();
                const item = findItem(doc, id);
                if (!item)
                    throw new Error(`unknown item ${id}`);
                if (PLAZA_KINDS.has(String(item.kind || ''))) {
                    throw new Error('plaza_install is disabled for experts/teams; use plaza_summon');
                }
                const r = roots();
                const result = installItem({
                    catalog: doc,
                    id,
                    home: r.home,
                    profileDir: r.profileDir,
                    packageRoot: r.packageRoot,
                });
                return {
                    id: result.id,
                    installed: true,
                    already: Boolean(result.already),
                    skill: result.skill || '',
                    kind: result.kind || String(item.kind || ''),
                };
            },
        },
    ];
}
