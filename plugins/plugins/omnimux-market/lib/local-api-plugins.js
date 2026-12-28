import { listInstalledProductPlugins } from './builtin-plugins.js';
import { assignConfig, publicConfig, sanitizePatch, validateConfigPatchInput, writeOverlay } from './config-store.js';
import { BOOT_ID, cancelPluginInstall, progress, publicInstallStatus } from './dsh-cli.js';
import { configureHttpJsonCache } from './http.js';
import { sendJson } from './local-api-http.js';
import { getActiveProfileContextProvider } from './local-api-runtime.js';
import { installMarketPlugin, isPluginInstallBusy, listPluginCategories, listPlugins, withPluginInstallLock } from './plugin-market.js';
import { scheduleRestart, servingPort, trustedRestartRequest } from './restart.js';
let restarting = false;
export async function handleConfigRoute(ctx) {
    const { req, res, body, cfg } = ctx;
    if (body.save) {
        if (!trustedRestartRequest(req)) {
            return sendJson(res, 403, { ok: false, error: 'config save is limited to same-origin requests' });
        }
        const validationError = validateConfigPatchInput(body);
        if (validationError) {
            return sendJson(res, 400, { ok: false, error: validationError });
        }
        assignConfig(cfg, sanitizePatch(body));
        writeOverlay(cfg);
        configureHttpJsonCache({ ttlMs: Math.max(15, cfg.plazaCacheTtlSec) * 1000 });
    }
    return sendJson(res, 200, { ok: true, ...publicConfig(cfg) });
}
export function handleUpdateCheck(ctx) {
    return sendJson(ctx.res, 200, { ok: true, disabled: true, reason: 'fork 已禁用自更新，更新走 omnimux-client 仓库' });
}
export function handleUpdate(ctx) {
    return sendJson(ctx.res, 200, { ok: true, disabled: true, reason: 'fork 已禁用自更新，更新走 omnimux-client 仓库' });
}
export async function handlePluginCategoriesRoute(ctx) {
    const items = await listPluginCategories(ctx.cfg);
    return sendJson(ctx.res, 200, { ok: true, items });
}
export async function handleInstalledPluginsRoute(ctx) {
    const activeProfileContextProvider = getActiveProfileContextProvider();
    const context = activeProfileContextProvider ? activeProfileContextProvider() : {};
    const result = await listInstalledProductPlugins(ctx.cfg, context);
    return sendJson(ctx.res, 200, { ok: true, ...result });
}
export async function handlePluginsRoute(ctx) {
    const { body, url, cfg, res } = ctx;
    try {
        const q = body.q ?? body.query ?? url.searchParams.get('q');
        const scope = body.scope ?? url.searchParams.get('scope');
        const category = body.category ?? url.searchParams.get('category');
        const sort = body.sort ?? url.searchParams.get('sort');
        const page = body.page ?? url.searchParams.get('page');
        const pageSize = body.pageSize ?? body.limit ?? url.searchParams.get('page_size') ?? url.searchParams.get('pageSize');
        const result = await listPlugins(cfg, { q, scope, category, sort, page, pageSize });
        return sendJson(res, 200, { ok: true, ...result });
    }
    catch (err) {
        if (cfg.aggregateRemoteSoftFail) {
            return sendJson(res, 200, {
                ok: true,
                items: [],
                total: 0,
                page: 1,
                pageSize: 24,
                apiBase: cfg.apiBase,
                webBase: cfg.webBase,
                warning: err instanceof Error ? err.message : String(err),
            });
        }
        throw err;
    }
}
export async function handlePluginInstallRoute(ctx) {
    const { req, res, body, url, cfg } = ctx;
    if (!trustedRestartRequest(req))
        return sendJson(res, 403, { ok: false, error: 'pluginInstall is limited to same-origin requests' });
    const owner = body.owner ?? url.searchParams.get('owner');
    const name = body.name ?? url.searchParams.get('name');
    const fullName = body.fullName ?? url.searchParams.get('fullName');
    const result = await withPluginInstallLock(() => installMarketPlugin({ owner, name, fullName }, cfg));
    return sendJson(res, 200, { ok: true, ...result });
}
export function handlePluginInstallStatusRoute(ctx) {
    return sendJson(ctx.res, 200, {
        ok: true,
        ...publicInstallStatus(),
        busy: isPluginInstallBusy() || progress.active,
        restart: true,
        boot: BOOT_ID,
    });
}
export function handlePluginInstallCancelRoute(ctx) {
    const { req, res } = ctx;
    if (!trustedRestartRequest(req)) {
        return sendJson(res, 403, { ok: false, error: 'pluginInstallCancel is limited to same-origin requests' });
    }
    const cancelled = cancelPluginInstall();
    return sendJson(res, 200, { ok: true, cancelled });
}
export function handlePluginRestartRoute(ctx) {
    const { req, res } = ctx;
    if (!trustedRestartRequest(req))
        return sendJson(res, 403, { ok: false, error: 'restart is limited to same-origin requests' });
    if (isPluginInstallBusy() || progress.active)
        return sendJson(res, 409, { ok: false, error: 'cannot restart while a plugin operation is running' });
    if (restarting)
        return sendJson(res, 409, { ok: false, error: 'restart already scheduled' });
    restarting = true;
    try {
        const result = scheduleRestart(servingPort(req));
        return sendJson(res, 202, { ok: true, pid: result.pid, helperPid: result.helperPid, via: result.via });
    }
    catch (err) {
        restarting = false;
        throw err;
    }
}
