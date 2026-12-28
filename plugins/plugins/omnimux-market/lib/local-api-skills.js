import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { clamp, fetchSkillCard, parseSlug } from './api.js';
import { parseCategory } from './categories.js';
import { dshHome, sanitizeSortBy } from './config-store.js';
import { invalidateCatalogMemos } from './expert/catalog.js';
import { readCatalogSkillMarkdown, readLocalBundledSkillMarkdown, resolveLocalBundledSkillDir } from './expert/install.js';
import { packageRoot, resolvePluginSkillFile } from './expert/paths.js';
import { installSkill, installedSlugs, listInstalled, peekSkillMarkdown, uninstallSkill } from './install.js';
import { expertRoots, sendJson } from './local-api-http.js';
import { getSkillsRuntimeProvider, listLiveRuntimeProviderSlugs } from './local-api-runtime.js';
import { trustedRestartRequest } from './restart.js';
import { clearSessionTrial, loadSkillBody, writeSessionTrial } from './session-attach.js';
import { aggregateSkillSearch, catalogItemToCard, catalogSkillChannel, findCatalogSkill } from './skill-aggregate.js';
import { fetchEvalScore, fetchSkillTab } from './skill-detail.js';
async function attachRatings(items, cfg) {
    await Promise.all(items.filter((it) => it.channel === 'skillhub').slice(0, 24).map(async (it) => {
        const rating = await fetchEvalScore(it.slug, cfg);
        if (rating != null)
            it.rating = rating;
    }));
}
export async function handleSearch(ctx) {
    const { body, url, cfg, res } = ctx;
    const query = String(body.query || url.searchParams.get('query') || '').trim();
    const category = parseCategory(body.category || url.searchParams.get('category'));
    const explicit = Number(body.limit);
    const limit = Number.isFinite(explicit) && explicit > 0 ? clamp(explicit, 1, 80) : cfg.maxResults;
    const offset = Math.max(0, Math.floor(Number(body.offset) || 0));
    const installedList = await listInstalled(cfg.skillsDir);
    const installed = new Set(installedList.map((it) => String(it.slug || '').trim().toLowerCase()).filter(Boolean));
    const result = await aggregateSkillSearch(query, {
        cfg,
        queries: body.queries,
        category,
        sortBy: sanitizeSortBy(body.sortBy, query ? cfg.sortBy : 'downloads'),
        limit,
        offset,
        installed,
        installedSkills: installedList,
        channels: body.channels,
    });
    void attachRatings(result.items, cfg).catch(() => { });
    return sendJson(res, 200, { ok: true, ...result });
}
export async function handleRatings(ctx) {
    const { body, url, cfg, res } = ctx;
    const rawSlugs = Array.isArray(body.slugs)
        ? body.slugs
        : String(body.slugs || url.searchParams.get('slugs') || '').split(',');
    const slugs = rawSlugs.map((s) => String(s || '').trim()).filter(Boolean).slice(0, 24);
    const ratings = {};
    await Promise.all(slugs.map(async (slug) => {
        try {
            const score = await fetchEvalScore(slug, cfg);
            if (score != null)
                ratings[slug] = score;
        }
        catch (err) {
            console.warn(`[omnimux-market] fetchEvalScore(${slug}) failed: ${err instanceof Error ? err.message : String(err)}`);
        }
    }));
    return sendJson(res, 200, { ok: true, ratings });
}
export async function handleSkillInstall(ctx) {
    const { req, res, body, url, cfg } = ctx;
    if (!trustedRestartRequest(req))
        return sendJson(res, 403, { ok: false, error: 'install is limited to same-origin requests' });
    const slug = String(body.slug || url.searchParams.get('slug') || '').trim();
    if (!slug)
        return sendJson(res, 400, { ok: false, error: '缺少 slug' });
    const version = String(body.version || url.searchParams.get('version') || '').trim();
    const result = await installSkill(slug, cfg, undefined, undefined, version || undefined, body.catalogId ? String(body.catalogId) : undefined);
    invalidateCatalogMemos();
    return sendJson(res, 200, { ok: true, ...result });
}
export async function handleSkillList(ctx) {
    const [items, providerSlugs] = await Promise.all([
        listInstalled(ctx.cfg.skillsDir),
        listLiveRuntimeProviderSlugs(),
    ]);
    return sendJson(ctx.res, 200, { ok: true, skillsDir: ctx.cfg.skillsDir, items, providerSlugs });
}
export async function handleSkillUninstall(ctx) {
    const { req, res, body, url, cfg } = ctx;
    if (!trustedRestartRequest(req))
        return sendJson(res, 403, { ok: false, error: 'uninstall is limited to same-origin requests' });
    const slug = String(body.slug || url.searchParams.get('slug') || '').trim();
    if (!slug)
        return sendJson(res, 400, { ok: false, error: '缺少 slug' });
    const result = await uninstallSkill(slug, cfg.skillsDir);
    invalidateCatalogMemos();
    return sendJson(res, 200, { ok: true, ...result });
}
export async function handleTryAttach(ctx) {
    const { req, res, body, url, cfg } = ctx;
    if (!trustedRestartRequest(req))
        return sendJson(res, 403, { ok: false, error: 'tryAttach is limited to same-origin requests' });
    const sessionId = String(body.sessionId || url.searchParams.get('sessionId') || '').trim();
    const slugRaw = String(body.slug || url.searchParams.get('slug') || '').trim();
    if (!sessionId)
        return sendJson(res, 400, { ok: false, error: '缺少 sessionId' });
    if (!slugRaw)
        return sendJson(res, 400, { ok: false, error: '缺少 slug' });
    let slug = slugRaw;
    try {
        slug = parseSlug(slugRaw);
    }
    catch {
        slug = slugRaw.toLowerCase();
    }
    const catalogId = String(body.catalogId || url.searchParams.get('catalogId') || '').trim();
    const title = String(body.title || body.name || slug).trim();
    const roots = expertRoots();
    let bodyText = loadSkillBody(roots.home, slug);
    const catalogItem = findCatalogSkill(slug, catalogId || undefined);
    if (!bodyText && catalogItem) {
        bodyText = readCatalogSkillMarkdown(catalogItem, roots);
    }
    if (!bodyText) {
        bodyText = readLocalBundledSkillMarkdown(slug, roots.packageRoot);
    }
    const skillsRuntimeProvider = getSkillsRuntimeProvider();
    if (!bodyText && skillsRuntimeProvider && typeof skillsRuntimeProvider.get === 'function') {
        try {
            const def = await skillsRuntimeProvider.get(slug);
            if (def && typeof def.content === 'string' && def.content.trim()) {
                bodyText = def.content;
            }
        }
        catch (err) {
            console.warn(`[omnimux-market] skillsRuntimeProvider.get(${slug}) failed: ${err instanceof Error ? err.message : String(err)}`);
        }
    }
    if (!bodyText) {
        try {
            bodyText = await peekSkillMarkdown(slug, cfg);
        }
        catch (err) {
            console.warn(`[omnimux-market] peekSkillMarkdown(${slug}) failed: ${err instanceof Error ? err.message : String(err)}`);
            bodyText = '';
        }
    }
    const saved = writeSessionTrial(roots.home, sessionId, {
        slug,
        title: title || catalogItem?.title || slug,
        catalogId: catalogId || String(catalogItem?.id || ''),
        body: bodyText,
    });
    return sendJson(res, 200, {
        ok: true,
        attached: true,
        installed: false,
        sessionId,
        slug: saved.slug,
        title: saved.title,
        hasBody: Boolean(saved.body),
    });
}
export function handleTryDetach(ctx) {
    const { req, res, body, url } = ctx;
    if (!trustedRestartRequest(req))
        return sendJson(res, 403, { ok: false, error: 'tryDetach is limited to same-origin requests' });
    const sessionId = String(body.sessionId || url.searchParams.get('sessionId') || '').trim();
    if (!sessionId)
        return sendJson(res, 400, { ok: false, error: '缺少 sessionId' });
    const cleared = clearSessionTrial(expertRoots().home, sessionId);
    return sendJson(res, 200, { ok: true, attached: false, sessionId, cleared });
}
export async function handleSkillDetail(ctx) {
    const { body, url, cfg, res } = ctx;
    const slug = parseSlug(String(body.slug || url.searchParams.get('slug') || ''));
    const installed = await installedSlugs(cfg.skillsDir);
    const catalogId = body.catalogId ? String(body.catalogId) : undefined;
    const catalogItem = findCatalogSkill(slug, catalogId);
    const tab = String(body.tab || url.searchParams.get('tab') || 'readme');
    if (catalogItem?.origin === 'third-party' && catalogItem?.source?.type === 'git') {
        const card = catalogItemToCard(catalogItem, catalogSkillChannel(catalogItem) || 'workbuddy', cfg, installed);
        return sendJson(res, 200, { ok: true, card, tab, content: { ok: true } });
    }
    let card = await fetchSkillCard(slug, cfg, installed);
    // 官方 catalog 条目（含 session-guide）优先合并本地字段，避免远程详情冲掉安装分流标记
    if (catalogItem) {
        const local = catalogItemToCard(catalogItem, catalogSkillChannel(catalogItem) || 'custom', cfg, installed);
        card = card ? { ...card, ...local, installed: Boolean(local.installed || installed.has(local.slug) || card.installed) } : local;
    }
    const content = await fetchSkillTab(slug, tab, cfg);
    return sendJson(res, 200, { ok: true, card, tab, content });
}
function resolveExploreDirectory(slug, skillsDir) {
    const pkgRoot = packageRoot();
    const catalogItem = findCatalogSkill(slug);
    const pluginSkillMd = catalogItem?.source?.type === 'plugin'
        ? resolvePluginSkillFile(catalogItem.source, pkgRoot)
        : '';
    const candidates = [
        join(skillsDir, slug),
        join(dshHome(), 'skills', slug),
        join(process.env.HOME || '', '.dsh/skills', slug),
        resolveLocalBundledSkillDir(slug, pkgRoot),
        pluginSkillMd ? dirname(pluginSkillMd) : '',
        join(pkgRoot, 'catalog/experts', slug),
    ].filter(Boolean);
    for (const c of candidates) {
        if (existsSync(join(c, 'SKILL.md')))
            return c;
    }
    return '';
}
export function handleSkillContent(ctx) {
    const { body, url, cfg, res } = ctx;
    const slug = parseSlug(String(body.slug || url.searchParams.get('slug') || ''));
    if (!slug)
        return sendJson(res, 400, { ok: false, error: '缺少 slug' });
    const skillDir = resolveExploreDirectory(slug, cfg.skillsDir);
    if (!skillDir) {
        const catalogItem = findCatalogSkill(slug);
        if (catalogItem?.origin === 'third-party' && catalogItem?.source?.type === 'git') {
            return sendJson(res, 200, {
                ok: true,
                found: false,
                external: true,
                catalog: catalogItemToCard(catalogItem, catalogSkillChannel(catalogItem) || 'workbuddy', cfg),
            });
        }
        return sendJson(res, 200, { ok: true, found: false });
    }
    try {
        const files = readdirSync(skillDir, { withFileTypes: true });
        const tree = [];
        for (const f of files) {
            if (f.name.startsWith('.'))
                continue;
            if (f.isDirectory()) {
                let children = [];
                try {
                    children = readdirSync(join(skillDir, f.name)).filter((c) => !c.startsWith('.'));
                }
                catch (err) {
                    console.warn(`[omnimux-market] failed to list skill subdirectory ${f.name}: ${err instanceof Error ? err.message : String(err)}`);
                }
                tree.push({ name: f.name, isDir: true, children });
            }
            else {
                tree.push({ name: f.name, isDir: false });
            }
        }
        const skillMd = readFileSync(join(skillDir, 'SKILL.md'), 'utf8');
        let metaYaml = '';
        if (existsSync(join(skillDir, 'meta.yaml'))) {
            metaYaml = readFileSync(join(skillDir, 'meta.yaml'), 'utf8');
        }
        return sendJson(res, 200, { ok: true, found: true, tree, skillMd, metaYaml });
    }
    catch (err) {
        console.warn(`[omnimux-market] failed to read skill content for ${slug}: ${err instanceof Error ? err.message : String(err)}`);
    }
    return sendJson(res, 200, { ok: true, found: false });
}
export async function handleSkillTab(ctx) {
    const { body, url, cfg, res } = ctx;
    const slug = parseSlug(String(body.slug || url.searchParams.get('slug') || ''));
    const tab = String(body.tab || url.searchParams.get('tab') || '').trim();
    if (!tab)
        return sendJson(res, 400, { ok: false, error: '缺少 tab' });
    const result = await fetchSkillTab(slug, tab, cfg);
    return sendJson(res, 200, { ok: true, slug, ...result });
}
