import { createHash, randomBytes } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { dshHome } from './config-store.js';
import { packageRoot } from './expert/paths.js';
import { HttpError } from './http.js';
import { ICON_SECURITY_HEADERS, MAX_ICON_BYTES, assertSafeIconUrlSyntax, fetchSafeIconBytes, normalizeSafeRasterMime, pruneAvatarDiskCache, sniffSafeRasterImageMime, } from './icon-guard.js';
import { errorText } from './local-api-http.js';
import { resolveMarketplaceIconFile } from './marketplace-connectors.js';
function detectImageContentType(fileName) {
    const ext = fileName.slice(fileName.lastIndexOf('.')).toLowerCase();
    if (ext === '.webp')
        return 'image/webp';
    if (ext === '.jpg' || ext === '.jpeg')
        return 'image/jpeg';
    if (ext === '.svg')
        return 'image/svg+xml';
    if (ext === '.gif')
        return 'image/gif';
    return 'image/png';
}
/**
 * Where catalog cover art is served from.
 *
 * `catalog/covers` is 130 MB of images, which pushed the package to 142 MB and made
 * `npm publish` abort with EPIPE. The images live on the distribution CDN instead and
 * are cached on disk after the first fetch, so a missing local copy is not an error.
 */
export const MARKET_ASSET_CDN = 'https://dl.omnimux.ai/market';
/** Rewrite a bundled catalog asset path to its CDN location. */
export function catalogAssetUrl(target) {
    if (!target.startsWith('catalog/'))
        return undefined;
    const rel = target.slice('catalog/'.length);
    // Reject traversal and anything that is not a plain asset path.
    if (rel.length === 0 || rel.includes('..') || !/^[a-zA-Z0-9._/-]+$/u.test(rel))
        return undefined;
    return `${MARKET_ASSET_CDN}/${rel}`;
}
function isPathContained(rootReal, candidateReal) {
    const rel = relative(rootReal, candidateReal);
    return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}
function resolveContainedIconFile(candidate, allowedRoot, contentType) {
    let rootReal;
    try {
        const rootStat = lstatSync(allowedRoot);
        if (rootStat.isSymbolicLink() || !rootStat.isDirectory())
            return null;
        rootReal = realpathSync(allowedRoot);
    }
    catch {
        return null;
    }
    let st;
    try {
        st = lstatSync(candidate);
    }
    catch {
        return null;
    }
    if (st.isSymbolicLink() || !st.isFile() || st.size <= 0 || st.size > MAX_ICON_BYTES)
        return null;
    let realPath;
    try {
        realPath = realpathSync(candidate);
    }
    catch {
        return null;
    }
    if (!isPathContained(rootReal, realPath))
        return null;
    return { path: realPath, contentType };
}
function readContainedIconBytes(filePath) {
    const st = lstatSync(filePath);
    if (st.isSymbolicLink() || !st.isFile()) {
        throw new HttpError('invalid icon file', 400);
    }
    if (st.size > MAX_ICON_BYTES) {
        throw new HttpError(`icon exceeds ${MAX_ICON_BYTES} byte limit`, 413);
    }
    const bytes = readFileSync(filePath);
    if (bytes.length > MAX_ICON_BYTES) {
        throw new HttpError(`icon exceeds ${MAX_ICON_BYTES} byte limit`, 413);
    }
    return bytes;
}
function resolveLocalCoverOrAvatar(target) {
    // 1. 本地 catalog 封面图与专家头像 catalog/covers/<filename>
    if (target.startsWith('catalog/covers/')) {
        const fileName = target.slice('catalog/covers/'.length);
        if (/^(?:home\/|skills\/)?[a-z0-9][a-z0-9-]*\.(png|jpg|jpeg|webp)$/.test(fileName)) {
            const coversRoot = join(packageRoot(), 'catalog', 'covers');
            const resolved = resolveContainedIconFile(join(coversRoot, fileName), coversRoot, detectImageContentType(fileName));
            if (resolved)
                return resolved;
        }
    }
    // 2. 本地 catalog 专家头像 catalog/avatars/<path>
    if (target.startsWith('catalog/avatars/')) {
        const rel = target.slice('catalog/avatars/'.length);
        if (/^[a-zA-Z0-9._/-]+\.(png|jpg|jpeg|webp)$/i.test(rel) && !rel.includes('..')) {
            const avatarsRoot = join(packageRoot(), 'catalog', 'avatars');
            const resolved = resolveContainedIconFile(join(avatarsRoot, rel), avatarsRoot, detectImageContentType(rel));
            if (resolved)
                return resolved;
        }
    }
    // 3. 映射 workbuddyskills 远程 URL 到本地已有专家库真源，零云端请求
    const wbMatch = target.match(/^https:\/\/raw\.githubusercontent\.com\/infometa\/workbuddyskills\/(?:main|master)\/experts\/([a-zA-Z0-9._-]+)\/avatars\/([a-zA-Z0-9._-]+\.(?:png|jpg|jpeg|webp))$/);
    if (wbMatch) {
        const [, expertId, fileName] = wbMatch;
        const contentType = detectImageContentType(fileName);
        const candidates = [
            [join(packageRoot(), 'catalog', 'avatars', expertId, fileName), join(packageRoot(), 'catalog', 'avatars')],
            [join(packageRoot(), 'catalog', 'experts', expertId, 'avatars', fileName), join(packageRoot(), 'catalog', 'experts')],
            [join(packageRoot(), 'catalog', 'covers', `${expertId}-${fileName}`), join(packageRoot(), 'catalog', 'covers')],
            [join(packageRoot(), 'catalog', 'covers', fileName), join(packageRoot(), 'catalog', 'covers')],
        ];
        for (const [candidate, root] of candidates) {
            const resolved = resolveContainedIconFile(candidate, root, contentType);
            if (resolved)
                return resolved;
        }
        const wbCacheDir = join(homedir(), '.workbuddy', 'plugins', 'cache', 'experts', expertId);
        if (existsSync(wbCacheDir)) {
            try {
                const versions = readdirSync(wbCacheDir);
                for (const v of versions) {
                    const resolved = resolveContainedIconFile(join(wbCacheDir, v, 'avatars', fileName), wbCacheDir, contentType);
                    if (resolved)
                        return resolved;
                }
            }
            catch (err) {
                console.warn(`[omnimux-market] failed to scan workbuddy avatar cache: ${errorText(err)}`);
            }
        }
    }
    return null;
}
function resolveValidatedAvatarCacheDir(createIfMissing) {
    try {
        const home = dshHome();
        if (createIfMissing && !existsSync(home))
            mkdirSync(home, { recursive: true });
        const homeReal = realpathSync(home);
        const cacheParent = join(home, 'cache');
        const cacheDir = join(cacheParent, 'market-avatars');
        for (const seg of [cacheParent, cacheDir]) {
            let exists = false;
            try {
                const st = lstatSync(seg);
                if (st.isSymbolicLink() || !st.isDirectory())
                    return null;
                exists = true;
            }
            catch (err) {
                if (err?.code !== 'ENOENT')
                    return null;
            }
            if (!exists) {
                if (!createIfMissing)
                    return null;
                mkdirSync(seg);
            }
        }
        const realCacheDir = realpathSync(cacheDir);
        if (!isPathContained(homeReal, realCacheDir))
            return null;
        return realCacheDir;
    }
    catch (err) {
        console.warn(`[omnimux-market] invalid avatar cache directory: ${errorText(err)}`);
        return null;
    }
}
function applyIconSecurityHeaders(res) {
    res.setHeader('x-content-type-options', ICON_SECURITY_HEADERS['x-content-type-options']);
    res.setHeader('content-security-policy', ICON_SECURITY_HEADERS['content-security-policy']);
    res.setHeader('cross-origin-resource-policy', ICON_SECURITY_HEADERS['cross-origin-resource-policy']);
}
function isExistingRegularNonSymlink(filePath) {
    try {
        const st = lstatSync(filePath);
        return !st.isSymbolicLink() && st.isFile();
    }
    catch (err) {
        if (err?.code === 'ENOENT')
            return 'missing';
        return false;
    }
}
function resolveAvatarDiskCache(targetUrl) {
    try {
        const cacheDir = resolveValidatedAvatarCacheDir(false);
        if (!cacheDir)
            return null;
        const hash = createHash('sha256').update(targetUrl).digest('hex');
        const filePath = join(cacheDir, `${hash}.bin`);
        const metaPath = join(cacheDir, `${hash}.meta.json`);
        const resolvedBin = resolveContainedIconFile(filePath, cacheDir, 'application/octet-stream');
        if (!resolvedBin)
            return null;
        const metaStat = lstatSync(metaPath);
        if (metaStat.isSymbolicLink() || !metaStat.isFile() || metaStat.size > 16 * 1024)
            return null;
        const realMetaPath = realpathSync(metaPath);
        if (!isPathContained(cacheDir, realMetaPath))
            return null;
        const meta = JSON.parse(readFileSync(realMetaPath, 'utf8'));
        const safeMetaType = normalizeSafeRasterMime(typeof meta.contentType === 'string' ? meta.contentType : '');
        if (!safeMetaType)
            return null;
        const bytes = readFileSync(resolvedBin.path);
        if (bytes.length > MAX_ICON_BYTES)
            return null;
        const sniffed = sniffSafeRasterImageMime(bytes);
        if (!sniffed)
            return null;
        return { path: resolvedBin.path, contentType: sniffed, bytes };
    }
    catch (err) {
        console.warn(`[omnimux-market] avatar cache read failed: ${errorText(err)}`);
        return null;
    }
}
export function saveAvatarDiskCache(targetUrl, body, contentType, limits) {
    if (body.length === 0 || body.length > MAX_ICON_BYTES)
        return false;
    const cacheDir = resolveValidatedAvatarCacheDir(true);
    if (!cacheDir) {
        console.warn('[omnimux-market] avatar cache write rejected: unsafe cache directory');
        return false;
    }
    const hash = createHash('sha256').update(targetUrl).digest('hex');
    const filePath = join(cacheDir, `${hash}.bin`);
    const metaPath = join(cacheDir, `${hash}.meta.json`);
    const binState = isExistingRegularNonSymlink(filePath);
    const metaState = isExistingRegularNonSymlink(metaPath);
    if (binState === false || metaState === false) {
        console.warn('[omnimux-market] avatar cache write rejected: target is symlink or non-regular file');
        return false;
    }
    const nonce = `${process.pid}.${Date.now()}.${randomBytes(6).toString('hex')}`;
    const tmpBin = join(cacheDir, `${hash}.bin.${nonce}.tmp`);
    const tmpMeta = join(cacheDir, `${hash}.meta.json.${nonce}.tmp`);
    if (!isPathContained(cacheDir, resolve(tmpBin)) || !isPathContained(cacheDir, resolve(tmpMeta))) {
        console.warn('[omnimux-market] avatar cache write rejected: temp path outside cache root');
        return false;
    }
    try {
        writeFileSync(tmpBin, body, { flag: 'wx' });
        renameSync(tmpBin, filePath);
        writeFileSync(tmpMeta, JSON.stringify({ url: targetUrl, contentType, savedAt: Date.now() }), { flag: 'wx' });
        renameSync(tmpMeta, metaPath);
        pruneAvatarDiskCache(cacheDir, limits);
        return true;
    }
    catch (err) {
        console.warn(`[omnimux-market] avatar cache write failed: ${errorText(err)}`);
        for (const tmp of [tmpBin, tmpMeta]) {
            try {
                rmSync(tmp, { force: true });
            }
            catch (rmErr) {
                console.warn(`[omnimux-market] failed to clean avatar temp file: ${errorText(rmErr)}`);
            }
        }
        return false;
    }
}
export async function handleIcon(req, res, cfg, deps) {
    try {
        const url = new URL(req.url || '/', 'http://127.0.0.1');
        const requested = url.searchParams.get('url') || '';
        // A catalog asset that is no longer bundled is fetched from the CDN and cached on
        // disk, exactly like a remote URL. Only the lookup key changes.
        const target = requested.startsWith('catalog/') ? (catalogAssetUrl(requested) ?? requested) : requested;
        if (target.startsWith('marketplace-icon:')) {
            const resolved = resolveMarketplaceIconFile(target);
            if (resolved) {
                const bytes = readContainedIconBytes(resolved.path);
                res.statusCode = 200;
                applyIconSecurityHeaders(res);
                res.setHeader('content-type', resolved.contentType);
                res.setHeader('cache-control', 'public, max-age=86400');
                res.end(bytes);
                return;
            }
        }
        // 1. 本地真源（内置 covers、avatars、本地专家库镜像）优先，零网络开销
        const local = resolveLocalCoverOrAvatar(target);
        if (local) {
            const bytes = readContainedIconBytes(local.path);
            res.statusCode = 200;
            applyIconSecurityHeaders(res);
            res.setHeader('content-type', local.contentType);
            res.setHeader('cache-control', 'public, max-age=86400');
            res.end(bytes);
            return;
        }
        // 2. 校验远程 URL 语法与安全边界（禁止在读磁盘缓存前绕过 https / 主机 / 端口校验）
        assertSafeIconUrlSyntax(target);
        // 3. 本地持久化磁盘缓存命中，直接从本地磁盘加载，不走云端
        const cached = resolveAvatarDiskCache(target);
        if (cached) {
            res.statusCode = 200;
            applyIconSecurityHeaders(res);
            res.setHeader('content-type', cached.contentType);
            res.setHeader('cache-control', 'public, max-age=86400');
            res.end(cached.bytes);
            return;
        }
        const { body, contentType } = await fetchSafeIconBytes(target, {
            timeoutMs: Math.min(cfg.timeoutMs, 15000),
            userAgent: cfg.userAgent,
            maxBytes: deps?.maxBytes,
            lookup: deps?.lookup,
            fetchImpl: deps?.fetchImpl,
            requestImpl: deps?.requestImpl,
        });
        // 4. 首次拉取后持久化存入本地磁盘缓存（受条数与总容量配额约束）
        saveAvatarDiskCache(target, body, contentType, {
            maxEntries: deps?.cacheMaxEntries,
            maxBytes: deps?.cacheMaxBytes,
        });
        res.statusCode = 200;
        applyIconSecurityHeaders(res);
        res.setHeader('content-type', contentType);
        res.setHeader('cache-control', 'public, max-age=86400');
        res.end(body);
    }
    catch (err) {
        applyIconSecurityHeaders(res);
        res.setHeader('content-type', 'text/plain; charset=utf-8');
        if (err instanceof HttpError && err.status && (err.status === 400 || err.status === 413 || err.status === 415 || err.status === 504)) {
            res.statusCode = err.status;
            res.end(err.message);
            return;
        }
        res.statusCode = 502;
        res.end(err instanceof Error ? err.message : 'icon failed');
    }
}
