import { dshHome } from './config-store.js';
import { packageRoot, profileDir } from './expert/paths.js';
import { HttpError } from './http.js';
export const MAX_API_BODY_BYTES = 1024 * 1024;
export function errorText(err) {
    return err instanceof Error ? err.message : String(err);
}
export function errorCode(err) {
    const code = err?.code;
    return typeof code === 'string' && code ? code : 'unknown';
}
/** Roots the bundled catalog installs against: DSH home, target profile, package root. */
export function expertRoots() {
    const home = dshHome();
    return { home, profileDir: profileDir(home), packageRoot: packageRoot() };
}
/** Map one bundled-catalog item onto the shared card shape the client renders. */
export function catalogCard(item, categoryTitle) {
    const subtitle = typeof item.subtitle === 'string' ? item.subtitle : '';
    const summary = typeof item.summary === 'string' ? item.summary : '';
    return {
        id: item.id,
        slug: item.id,
        name: item.title,
        description: subtitle ? `${subtitle}：${summary}` : summary,
        iconUrl: item.avatar || '',
        category: item.category,
        categoryLabel: categoryTitle,
        installed: item.installed === true,
        kind: item.kind,
        gesture: item.skill ? `/${item.skill}` : '',
    };
}
export async function readBody(req, maxBytes = MAX_API_BODY_BYTES) {
    const contentLengthHeader = req.headers?.['content-length'];
    const declared = typeof contentLengthHeader === 'string' && /^\d+$/.test(contentLengthHeader.trim())
        ? Number(contentLengthHeader.trim())
        : 0;
    if (declared > maxBytes) {
        throw new HttpError(`request body exceeds ${maxBytes} bytes`, 413);
    }
    const chunks = [];
    let totalBytes = 0;
    for await (const c of req) {
        const chunk = Buffer.isBuffer(c) ? c : Buffer.from(c);
        totalBytes += chunk.length;
        if (totalBytes > maxBytes) {
            throw new HttpError(`request body exceeds ${maxBytes} bytes`, 413);
        }
        chunks.push(chunk);
    }
    const raw = Buffer.concat(chunks, totalBytes).toString('utf8').trim();
    if (!raw)
        return {};
    let parsed;
    try {
        parsed = JSON.parse(raw);
    }
    catch {
        throw new HttpError('invalid JSON request body', 400);
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new HttpError('request body must be a JSON object', 400);
    }
    return parsed;
}
export function sendJson(res, code, body) {
    res.statusCode = code;
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.end(JSON.stringify(body));
}
