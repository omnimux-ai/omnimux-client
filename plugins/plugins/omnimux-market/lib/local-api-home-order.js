import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { dshHome } from './config-store.js';
import { packageRoot } from './expert/paths.js';
import { errorCode, errorText, sendJson } from './local-api-http.js';
import { trustedRestartRequest } from './restart.js';
let homeOrderPathsForTests = null;
/**
 * 测试接缝：覆盖首页自定义排序的 state/catalog 路径；传 null 恢复默认。
 * 仅测试使用（生产读取 DSH_HOME 与包内 catalog）。
 */
export function setHomeOrderPathsForTests(paths) {
    homeOrderPathsForTests = paths;
}
/** 用户可写的自定义排序覆盖文件；catalog 内的 homeRecommendations 是打包默认，永不被运行时改写。 */
export function homeOrderStatePath() {
    return homeOrderPathsForTests?.state ?? join(dshHome(), 'omnimux-market-home-order.json');
}
function homeOrderCatalogPath() {
    return homeOrderPathsForTests?.catalog ?? join(packageRoot(), 'catalog', 'skill-recommendations.json');
}
/** 读取用户覆盖文件；缺失/损坏一律按「无自定义排序」处理（读侧容错）。 */
function readHomeOrderState(statePath) {
    try {
        const raw = JSON.parse(readFileSync(statePath, 'utf8'));
        if (!raw || typeof raw !== 'object' || !Array.isArray(raw.order))
            return null;
        return raw.order.map(String);
    }
    catch {
        return null;
    }
}
/** 读取打包默认排序；缺失/损坏返回空数组（GET 读侧降级，不升级为 5xx）。 */
function readCatalogHomeOrder(catalogPath) {
    try {
        if (!existsSync(catalogPath))
            return [];
        const raw = JSON.parse(readFileSync(catalogPath, 'utf8'));
        return Array.isArray(raw?.homeRecommendations) ? raw.homeRecommendations.map(String) : [];
    }
    catch {
        return [];
    }
}
/**
 * 写入用户自定义排序（Issue #3509）：只写 DSH_HOME 覆盖文件，catalog 保持打包默认。
 * 写盘失败抛错由 handler 映射为 5xx；错误文案只含固定描述与错误码，不回传路径。
 */
export function writeHomeOrderState(statePath, order) {
    const tmpPath = `${statePath}.tmp-${process.pid}-${Date.now()}`;
    try {
        // A brand-new DSH_HOME may not exist yet; create only the parent directory.
        mkdirSync(dirname(statePath), { recursive: true });
        writeFileSync(tmpPath, `${JSON.stringify({ version: 1, order, updatedAt: new Date().toISOString() }, null, 2)}\n`);
        renameSync(tmpPath, statePath);
    }
    catch (err) {
        throw new Error(`home order state not writable (${errorCode(err)})`);
    }
    finally {
        if (existsSync(tmpPath)) {
            try {
                rmSync(tmpPath, { force: true });
            }
            catch (cleanupError) {
                console.warn(`[omnimux-market] failed to remove stale home order temp file (${errorCode(cleanupError)})`);
            }
        }
    }
}
/** 清除用户覆盖 = 恢复打包默认排序（Issue #3509）。 */
export function clearHomeOrderState(statePath) {
    try {
        rmSync(statePath, { force: true });
    }
    catch (err) {
        throw new Error(`home order state not writable (${errorCode(err)})`);
    }
}
export function handleHomeCustomOrder(ctx) {
    const { req, res, body } = ctx;
    const statePath = homeOrderStatePath();
    const catalogPath = homeOrderCatalogPath();
    if (req.method === 'POST') {
        // Mutating path: same rule as the other mutating methods (Issue #3509).
        if (!trustedRestartRequest(req)) {
            return sendJson(res, 403, { ok: false, error: 'home custom order is limited to same-origin requests' });
        }
        if (!Array.isArray(body.order)) {
            return sendJson(res, 400, { ok: false, error: 'order must be an array' });
        }
        const order = body.order.map(String);
        try {
            // Empty array is the documented reset: drop the override and fall back to the
            // packaged default catalog instead of overwriting that default with [].
            if (order.length > 0)
                writeHomeOrderState(statePath, order);
            else
                clearHomeOrderState(statePath);
        }
        catch (err) {
            return sendJson(res, 500, { ok: false, error: `home custom order not saved: ${errorText(err)}` });
        }
        return sendJson(res, 200, { ok: true, order });
    }
    const customOrder = readHomeOrderState(statePath);
    const hasCustom = Boolean(customOrder && customOrder.length > 0);
    const order = hasCustom ? customOrder : readCatalogHomeOrder(catalogPath);
    return sendJson(res, 200, { ok: true, order, source: hasCustom ? 'custom' : 'default' });
}
