import { cp, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fetchOpts, parseSlug } from './api.js';
import { dshHome } from './config-store.js';
import { invalidateCatalogMemos, loadCatalog } from './expert/catalog.js';
import { installItem, installItemAsync, resolveLocalBundledSkillDir } from './expert/install.js';
import { packageRoot, profileDir, resolvePluginSkillFile } from './expert/paths.js';
import { fetchBytes } from './http.js';
import { catalogSkillSlug, findCatalogSkill } from './skill-aggregate.js';
import { unzipToFiles } from './unzip.js';
const defaultDeps = { fetchBytes };
const inFlightSkillOps = new Map();
const inFlightSkillOpKinds = new Map();
async function runWithSkillLock(key, kind, fn) {
    if (!key)
        return fn();
    while (inFlightSkillOps.has(key)) {
        const existing = inFlightSkillOps.get(key);
        if (inFlightSkillOpKinds.get(key) === kind) {
            return existing;
        }
        await existing.catch(() => undefined);
    }
    const op = fn();
    inFlightSkillOps.set(key, op);
    inFlightSkillOpKinds.set(key, kind);
    try {
        return await op;
    }
    finally {
        if (inFlightSkillOps.get(key) === op) {
            inFlightSkillOps.delete(key);
            inFlightSkillOpKinds.delete(key);
        }
    }
}
export function safeRelPath(raw) {
    const path = String(raw || '').replace(/\\/g, '/');
    if (!path)
        throw new Error('空路径');
    if (path.startsWith('/') || /(?:^|\/)\.\.(?:\/|$)/.test(path) || path.split('/').some((part) => part === '' || part === '.' || part === '..')) {
        throw new Error(`不安全路径 ${raw}`);
    }
    return path;
}
export function skillDir(skillsDir, slug) {
    const root = resolve(skillsDir);
    const target = resolve(root, parseSlug(slug));
    const rel = relative(root, target);
    if (!rel || rel.startsWith('..') || rel.split(sep).includes('..'))
        throw new Error('拒绝路径穿越');
    return target;
}
export function parseVersion(raw) {
    const v = String(raw || '').trim().replace(/^v/i, '');
    if (!v)
        return '';
    if (!/^[0-9a-z][0-9a-z._+-]{0,31}$/i.test(v))
        throw new Error('无效版本');
    return v;
}
const INSTALLED_CACHE_TTL_MS = 5000;
const installedSkillsCache = new Map();
export function invalidateInstalledSkillsCache(skillsDir) {
    if (skillsDir) {
        installedSkillsCache.delete(resolve(skillsDir));
    }
    else {
        installedSkillsCache.clear();
    }
}
export async function installSkill(slug, cfg, deps = defaultDeps, signal, version, catalogId) {
    const raw = String(slug || '');
    let lookup = raw;
    try {
        lookup = parseSlug(raw);
    }
    catch {
        lookup = raw.trim().toLowerCase();
    }
    const catalogItem = findCatalogSkill(lookup, catalogId);
    if (catalogItem) {
        const lockKey = catalogSkillSlug(catalogItem);
        return runWithSkillLock(lockKey, 'install', async () => {
            try {
                return await installFromCatalog(catalogItem, cfg, signal);
            }
            finally {
                invalidateInstalledSkillsCache(cfg.skillsDir);
                invalidateCatalogMemos();
            }
        });
    }
    const localBundledDir = resolveLocalBundledSkillDir(lookup, packageRoot());
    if (localBundledDir) {
        const id = parseSlug(lookup);
        return runWithSkillLock(id, 'install', async () => {
            try {
                return await installFromLocalDir(id, localBundledDir, cfg);
            }
            finally {
                invalidateInstalledSkillsCache(cfg.skillsDir);
                invalidateCatalogMemos();
            }
        });
    }
    const id = parseSlug(slug);
    const requested = parseVersion(version);
    return runWithSkillLock(id, 'install', async () => {
        try {
            const files = await downloadSkillFiles(id, cfg, deps, signal, requested);
            if (!files['SKILL.md'])
                throw new Error(`技能 ${id} 缺少 SKILL.md`);
            const target = skillDir(cfg.skillsDir, id);
            await mkdir(cfg.skillsDir, { recursive: true });
            const staging = await mkdtemp(join(cfg.skillsDir, `.tmp-${id}-`));
            try {
                for (const [path, body] of Object.entries(files)) {
                    const rel = safeRelPath(path);
                    const dest = join(staging, rel);
                    await mkdir(dirname(dest), { recursive: true });
                    await writeFile(dest, body);
                }
                await rm(target, { recursive: true, force: true });
                await rename(staging, target);
            }
            catch (err) {
                await rm(staging, { recursive: true, force: true }).catch(() => undefined);
                throw err;
            }
            const meta = parseFrontmatter(files['SKILL.md'].toString('utf8'));
            return {
                slug: id,
                name: meta.name || id,
                version: meta.version || requested,
                path: target,
                files: Object.keys(files).length,
            };
        }
        finally {
            invalidateInstalledSkillsCache(cfg.skillsDir);
            invalidateCatalogMemos();
        }
    });
}
async function installFromLocalDir(slug, sourceDir, cfg) {
    const id = parseSlug(slug);
    const target = skillDir(cfg.skillsDir, id);
    await mkdir(cfg.skillsDir, { recursive: true });
    if (resolve(sourceDir) !== resolve(target)) {
        await rm(target, { recursive: true, force: true });
        await cp(sourceDir, target, { recursive: true });
    }
    let skillMd = '';
    try {
        skillMd = await readFile(join(target, 'SKILL.md'), 'utf8');
    }
    catch {
        throw new Error(`技能 ${id} 缺少 SKILL.md`);
    }
    const meta = parseFrontmatter(skillMd);
    return {
        slug: id,
        name: meta.name || id,
        version: meta.version || '',
        path: target,
        files: await countFiles(target),
    };
}
async function installFromCatalog(item, cfg, signal) {
    const home = dshHome();
    const slug = catalogSkillSlug(item);
    const pkgRoot = packageRoot();
    if (item.source?.type === 'git') {
        await installItemAsync({
            catalog: loadCatalog(),
            id: item.id,
            home,
            profileDir: profileDir(home),
            packageRoot: pkgRoot,
            signal,
        });
    }
    else {
        installItem({
            catalog: loadCatalog(),
            id: item.id,
            home,
            profileDir: profileDir(home),
            packageRoot: pkgRoot,
        });
    }
    const pluginSkillMd = item.source?.type === 'plugin'
        ? resolvePluginSkillFile(item.source, pkgRoot)
        : '';
    if (pluginSkillMd) {
        const skillRoot = dirname(pluginSkillMd);
        let skillMd = '';
        try {
            skillMd = await readFile(pluginSkillMd, 'utf8');
        }
        catch {
            throw new Error(`技能 ${slug} 缺少 SKILL.md`);
        }
        const meta = parseFrontmatter(skillMd);
        return {
            slug,
            name: meta.name || item.title || slug,
            version: meta.version || '',
            path: skillRoot,
            files: await countFiles(skillRoot),
        };
    }
    const catalogDest = join(home, 'skills', slug);
    const target = skillDir(cfg.skillsDir, slug);
    if (resolve(catalogDest) !== resolve(target)) {
        await mkdir(cfg.skillsDir, { recursive: true });
        await rm(target, { recursive: true, force: true });
        await cp(catalogDest, target, { recursive: true });
    }
    let skillMd = '';
    try {
        skillMd = await readFile(join(target, 'SKILL.md'), 'utf8');
    }
    catch {
        throw new Error(`技能 ${slug} 缺少 SKILL.md`);
    }
    const meta = parseFrontmatter(skillMd);
    return {
        slug,
        name: meta.name || item.title || slug,
        version: meta.version || '',
        path: target,
        files: await countFiles(target),
    };
}
async function countFiles(dir) {
    let n = 0;
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
        if (entry.name.startsWith('.'))
            continue;
        const path = join(dir, entry.name);
        if (entry.isDirectory())
            n += await countFiles(path);
        else
            n += 1;
    }
    return n;
}
async function downloadSkillFiles(slug, cfg, deps = defaultDeps, signal, version) {
    const id = parseSlug(slug);
    const ver = parseVersion(version);
    const zipUrl = `${cfg.apiBase.replace(/\/$/, '')}/api/v1/download?slug=${encodeURIComponent(id)}${ver ? `&version=${encodeURIComponent(ver)}` : ''}&source=dsh`;
    const { body, contentType } = await deps.fetchBytes(zipUrl, fetchOpts(cfg), signal);
    if (!/zip|octet-stream/i.test(contentType) && body.subarray(0, 2).toString() !== 'PK') {
        throw new Error(`SkillHub download 不是 zip: ${id}`);
    }
    return normalizeZipFiles(unzipToFiles(body));
}
export function normalizeZipFiles(files) {
    const keys = Object.keys(files);
    const prefix = commonTopDir(keys);
    const out = {};
    for (const [path, body] of Object.entries(files)) {
        const rel = prefix && path.startsWith(prefix) ? path.slice(prefix.length) : path;
        if (!rel || rel.endsWith('/'))
            continue;
        out[safeRelPath(rel)] = body;
    }
    return out;
}
export async function listInstalled(skillsDir) {
    const root = resolve(skillsDir);
    let rootStat;
    try {
        rootStat = await stat(root);
    }
    catch {
        installedSkillsCache.delete(root);
        return [];
    }
    const now = Date.now();
    const hit = installedSkillsCache.get(root);
    if (hit && hit.rootMtimeMs === rootStat.mtimeMs && now < hit.expiresAt) {
        return hit.items.map((item) => ({ ...item }));
    }
    let entries = [];
    try {
        entries = await readdir(root);
    }
    catch {
        installedSkillsCache.delete(root);
        return [];
    }
    const out = [];
    for (const name of entries.sort()) {
        if (name.startsWith('.'))
            continue;
        const dir = join(root, name);
        try {
            const st = await stat(dir);
            if (!st.isDirectory())
                continue;
            const skillMd = join(dir, 'SKILL.md');
            const text = await readFile(skillMd, 'utf8');
            const meta = parseFrontmatter(text);
            out.push({
                slug: name,
                name: meta.name || name,
                description: meta.description || '',
                version: meta.version,
                path: dir,
            });
        }
        catch {
            continue;
        }
    }
    installedSkillsCache.set(root, { rootMtimeMs: rootStat.mtimeMs, expiresAt: now + INSTALLED_CACHE_TTL_MS, items: out });
    return out.map((item) => ({ ...item }));
}
export async function installedSlugs(skillsDir) {
    return new Set((await listInstalled(skillsDir)).map((it) => it.slug));
}
/**
 * Download a remote SkillHub zip in memory and return SKILL.md text.
 * Never writes into the install directory.
 */
export async function peekSkillMarkdown(slug, cfg, deps = defaultDeps, signal) {
    const files = await downloadSkillFiles(slug, cfg, deps, signal);
    const buf = files['SKILL.md'];
    return buf ? buf.toString('utf8') : '';
}
export async function uninstallSkill(slug, skillsDir) {
    const id = parseSlug(slug);
    return runWithSkillLock(id, 'uninstall', async () => {
        const target = skillDir(skillsDir, id);
        const homeSkillsTarget = process.env.DSH_HOME
            ? join(dshHome(), 'skills', id)
            : '';
        const alsoRemoveHome = Boolean(homeSkillsTarget && resolve(homeSkillsTarget) !== resolve(target));
        let hasTargetSkill = false;
        try {
            await readFile(join(target, 'SKILL.md'));
            hasTargetSkill = true;
        }
        catch {
            hasTargetSkill = false;
        }
        let hasHomeSkill = false;
        if (alsoRemoveHome) {
            try {
                await readFile(join(homeSkillsTarget, 'SKILL.md'));
                hasHomeSkill = true;
            }
            catch {
                hasHomeSkill = false;
            }
        }
        if (!hasTargetSkill && !hasHomeSkill)
            throw new Error(`未安装或不含 SKILL.md: ${id}`);
        try {
            if (hasTargetSkill)
                await rm(target, { recursive: true, force: true });
            if (hasHomeSkill)
                await rm(homeSkillsTarget, { recursive: true, force: true });
            return { slug: id, path: hasTargetSkill ? target : homeSkillsTarget };
        }
        finally {
            invalidateInstalledSkillsCache(skillsDir);
            invalidateCatalogMemos();
        }
    });
}
export function parseFrontmatter(text) {
    const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    if (!match)
        return {};
    const out = {};
    for (const line of match[1].split(/\r?\n/)) {
        const m = line.match(/^(name|description|version)\s*:\s*(.*)$/);
        if (!m)
            continue;
        const value = m[2].trim().replace(/^['"]|['"]$/g, '');
        if (m[1] === 'name')
            out.name = value;
        if (m[1] === 'description')
            out.description = value;
        if (m[1] === 'version')
            out.version = value;
    }
    return out;
}
function commonTopDir(paths) {
    if (!paths.length)
        return '';
    const first = paths[0].replace(/\\/g, '/').split('/')[0];
    if (!first || first.includes('.'))
        return '';
    return paths.every((p) => p.replace(/\\/g, '/').startsWith(`${first}/`)) ? `${first}/` : '';
}
