export const SHARE_SNAPSHOT_SCHEMA_VERSION = 1;

const REDACT_PATTERNS = [
  [/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [redacted]'],
  [/\b(?:sk|pk)-[A-Za-z0-9_-]{8,}\b/g, 'sk-[redacted]'],
  [/\bnpm_[A-Za-z0-9]{8,}\b/g, 'npm_[redacted]'],
  [/\b(?:ghp|gho|github_pat)_[A-Za-z0-9_]{8,}\b/g, '[redacted-token]'],
  [/(\b(?:OMNIMUX_API_KEY|OMNIMUX_TOKEN|_authToken)\s*=\s*)[^\s&'"]+/gi, '$1[redacted]'],
  [/\/Users\/[^\s"'<>]+/g, '[local-path]'],
  [/\/home\/[^\s"'<>]+/g, '[local-path]'],
  [/[A-Za-z]:\\Users\\[^\s"'<>]+/g, '[local-path]'],
  [/https?:\/\/(?:127\.0\.0\.1|localhost|0\.0\.0\.0|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+)(?::\d+)?[^\s"'<>]*/gi, '[local-endpoint]'],
];

const PRIVATE_HOSTNAME_RE = /^(?:localhost|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|169\.254\.\d+\.\d+|0\.0\.0\.0|::1|\[::1\]|.*\.local)$/i;
const SENSITIVE_QUERY_KEYS = new Set(['_authtoken', 'token', 'api_key', 'apikey', 'key', 'secret', 'signature']);

function isPrivateRfc172Host(hostname) {
  const m = hostname.match(/^172\.(\d+)\.\d+\.\d+$/);
  if (!m) return false;
  const second = Number(m[1]);
  return second >= 16 && second <= 31;
}

/**
 * Redact tokens, secrets, local OS paths, and private LAN URLs from shared prose/prompts.
 * @param {unknown} raw
 * @returns {{ text: string, redactedCount: number }}
 */
export function sanitizeShareTextWithCount(raw) {
  if (typeof raw !== 'string' || !raw) return { text: '', redactedCount: 0 };
  let value = raw;
  let redactedCount = 0;
  for (const [pattern, replacement] of REDACT_PATTERNS) {
    value = value.replace(pattern, (...args) => {
      redactedCount += 1;
      return typeof replacement === 'string' && replacement.includes('$1')
        ? replacement.replace('$1', args[1] || '')
        : replacement;
    });
  }
  return { text: value.trim(), redactedCount };
}

/**
 * Convenience string redactor for shared text fields.
 * @param {unknown} raw
 * @returns {string}
 */
export function sanitizeShareText(raw) {
  return sanitizeShareTextWithCount(raw).text;
}

/**
 * Permit only non-private public HTTPS URLs (blocks file://, data:, blob:, http://, localhost, RFC1918).
 * Strips auth-like query parameters if present.
 * @param {unknown} rawUrl
 * @returns {string}
 */
export function sanitizePublicAssetUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return '';
    const host = parsed.hostname.toLowerCase();
    if (!host || PRIVATE_HOSTNAME_RE.test(host) || isPrivateRfc172Host(host)) return '';
    for (const paramKey of [...parsed.searchParams.keys()]) {
      if (SENSITIVE_QUERY_KEYS.has(paramKey.toLowerCase())) {
        parsed.searchParams.delete(paramKey);
      }
    }
    return parsed.toString();
  } catch {
    return '';
  }
}

const MEDIA_EXT_RE = /\.(png|jpe?g|webp|gif|svg|avif|bmp|ico|mp4|mov|webm|mkv|avi|m4v|mp3|wav|m4a|aac|flac|ogg|opus)$/i;

function extractMediaFilename(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith('data:') || trimmed.startsWith('blob:')) return '';
  const qMatch = trimmed.match(/[?&](?:path|file|target|dest|filename)=([^&#]+)/i);
  if (qMatch && qMatch[1]) {
    try {
      const decoded = decodeURIComponent(qMatch[1]);
      const base = decoded.split(/[\\/]/).pop();
      if (base && MEDIA_EXT_RE.test(base)) return base.toLowerCase();
    } catch {
      // ignore malformed URI sequence
    }
  }
  const clean = trimmed.split('?')[0].split('#')[0];
  const base = clean.split(/[\\/]/).pop();
  return base && MEDIA_EXT_RE.test(base) ? base.toLowerCase() : '';
}

function buildUrlClusterKey(raw) {
  const safePublic = sanitizePublicAssetUrl(raw);
  if (safePublic) {
    return `url:${safePublic.toLowerCase()}`;
  }
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('data:') || trimmed.startsWith('blob:')) {
    return `url:${trimmed}`;
  }
  return `url:${trimmed.split('#')[0].toLowerCase()}`;
}

/**
 * Deduplicate completed highlight items for gallery/share export.
 * Excludes generating/failed items and keeps the highest-fidelity canonical record per key.
 *
 * @param {unknown[]} items
 * @param {Record<string, any> | Map<string, any>} [lineageById]
 */
export function deduplicateHighlightAssets(items, lineageById) {
  if (!Array.isArray(items)) return [];
  const getLineage = (id) => (
    lineageById instanceof Map ? lineageById.get(id) : lineageById?.[id]
  );

  const buckets = new Map();
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    if (item.status === 'generating' || item.status === 'failed') continue;
    if (!item.url && !item.dest) continue;

    const urlStr = String(item.url || item.dest || '');
    const explicitFile = typeof item.filename === 'string' && MEDIA_EXT_RE.test(item.filename.trim())
      ? item.filename.trim().toLowerCase()
      : '';
    const extractedFile = explicitFile || extractMediaFilename(urlStr);
    const key = (typeof item.canonicalKey === 'string' && item.canonicalKey.trim())
      || (extractedFile ? `file:${extractedFile}` : '')
      || buildUrlClusterKey(urlStr)
      || `id:${item.id}`;

    const lineage = getLineage(item.id) || {};
    const score = (sanitizePublicAssetUrl(urlStr) ? 30 : 10)
      + (lineage.prompt ? 5 : 0)
      + (Array.isArray(lineage.references) && lineage.references.length > 0 ? 3 : 0);

    const prev = buckets.get(key);
    if (!prev || score > prev.score) {
      buckets.set(key, { item, lineage, score });
    }
  }

  return [...buckets.values()].map((entry) => entry.item);
}

/**
 * Build a sanitized, deduplicated read-only SessionShareSnapshotV1 payload.
 */
export function buildSessionShareSnapshot({
  sessionId = '',
  sessionTitle = 'OmniMux 创作会话归档',
  items = [],
  lineageById = null,
  generatedAt = new Date().toISOString(),
} = {}) {
  const getLineage = (id) => (
    lineageById instanceof Map ? lineageById.get(id) : lineageById?.[id]
  );

  const uniqueItems = deduplicateHighlightAssets(items, lineageById);
  let redactedCount = 0;

  const titleSanitized = sanitizeShareTextWithCount(sessionTitle);
  redactedCount += titleSanitized.redactedCount;

  const highlights = uniqueItems.map((item, idx) => {
    const lineage = getLineage(item.id) || {};
    const rawPrompt = lineage.prompt || item.request?.prompt || item.prompt || '';
    const promptSan = sanitizeShareTextWithCount(rawPrompt);
    redactedCount += promptSan.redactedCount;

    const labelSan = sanitizeShareTextWithCount(item.title || `产物 ${idx + 1}`);
    redactedCount += labelSan.redactedCount;

    const publicUrl = sanitizePublicAssetUrl(item.url || item.dest || '');
    const publicPosterUrl = sanitizePublicAssetUrl(item.thumbnail || item.posterUrl || item.poster || '');
    const refs = Array.isArray(lineage.references) ? lineage.references : [];
    const safeRefs = refs.map((ref) => {
      const refLabel = sanitizeShareTextWithCount(ref?.label || ref?.role || '参考');
      redactedCount += refLabel.redactedCount;
      const safeRefUrl = sanitizePublicAssetUrl(ref?.url || ref?.pathOrUrl || '');
      return {
        role: String(ref?.role || 'reference'),
        label: refLabel.text || '参考',
        type: String(ref?.type || 'image'),
        ...(safeRefUrl ? { url: safeRefUrl } : {}),
      };
    });

    return {
      id: String(item.id || `highlight-${idx + 1}`),
      title: labelSan.text || `产物 ${idx + 1}`,
      type: item.type === 'video' ? 'video' : 'image',
      url: publicUrl,
      ...(publicPosterUrl ? { posterUrl: publicPosterUrl } : {}),
      localAssetOmitted: !publicUrl,
      aspectRatio: lineage.aspectRatio || item.request?.aspectRatio || '',
      model: sanitizeShareText(lineage.model || ''),
      operation: sanitizeShareText(lineage.operation || ''),
      resolution: sanitizeShareText(lineage.resolution || ''),
      duration: lineage.duration ?? item.duration ?? '',
      turn: lineage.turn ?? item.turn ?? null,
      prompt: promptSan.text,
      references: safeRefs,
    };
  });

  return {
    schemaVersion: SHARE_SNAPSHOT_SCHEMA_VERSION,
    sessionTitle: titleSanitized.text || 'OmniMux 创作会话归档',
    sessionIdProvided: Boolean(sessionId),
    createdAt: generatedAt,
    redactedCount,
    highlights,
  };
}

/**
 * Select a single canonical OG preview image URL and build deduplicated Open Graph + Twitter card tags.
 * Guarantees no duplicate property/name keys, no private URLs, and zero middle dots.
 */
export function buildShareOgMeta(snapshot, { shareUrl = '', fallbackImageUrl = '' } = {}) {
  const safeShareUrl = sanitizePublicAssetUrl(shareUrl);
  const safeFallbackImg = sanitizePublicAssetUrl(fallbackImageUrl);
  const highlights = Array.isArray(snapshot?.highlights) ? snapshot.highlights : [];

  const firstImage = highlights.find((h) => h.type === 'image' && h.url);
  const firstVideoPoster = highlights.find((h) => h.type === 'video' && h.posterUrl && sanitizePublicAssetUrl(h.posterUrl));
  const canonicalImage = firstImage?.url
    || (firstVideoPoster ? sanitizePublicAssetUrl(firstVideoPoster.posterUrl) : '')
    || safeFallbackImg
    || '';

  const baseTitle = sanitizeShareText(snapshot?.sessionTitle || 'OmniMux 创作会话归档');
  const title = highlights.length > 0
    ? `${baseTitle} (${highlights.length} 个高亮产物)`
    : baseTitle;
  const description = highlights.length > 0
    ? `包含 ${highlights.length} 项已去重与脱敏的生成产物、参数与提示词血缘，只读分享归档`
    : 'OmniMux 创作会话只读分享归档';

  const seenKeys = new Set();
  const tags = [];
  const pushTag = (attrKey, attrName, content) => {
    if (!content) return;
    const dedupeKey = `${attrKey}:${attrName}`;
    if (seenKeys.has(dedupeKey)) return;
    seenKeys.add(dedupeKey);
    tags.push({ [attrKey]: attrName, content });
  };

  pushTag('property', 'og:type', 'website');
  pushTag('property', 'og:title', title);
  pushTag('property', 'og:description', description);
  if (safeShareUrl) pushTag('property', 'og:url', safeShareUrl);
  if (canonicalImage) pushTag('property', 'og:image', canonicalImage);

  pushTag('name', 'twitter:card', canonicalImage ? 'summary_large_image' : 'summary');
  pushTag('name', 'twitter:title', title);
  pushTag('name', 'twitter:description', description);
  if (canonicalImage) pushTag('name', 'twitter:image', canonicalImage);

  return {
    title,
    description,
    canonicalUrl: safeShareUrl,
    image: canonicalImage,
    tags,
  };
}

/**
 * Strict HTML entity escaping to prevent XSS in exported standalone read-only HTML.
 * @param {unknown} raw
 * @returns {string}
 */
export function escapeShareHtml(raw) {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Render a self-contained sanitized read-only HTML document with deduplicated OG tags and zero scripts.
 */
export function renderReadonlyShareHtml(snapshot, options = {}) {
  const og = buildShareOgMeta(snapshot, options);
  const metaHtml = og.tags
    .map((tag) => (tag.property
      ? `  <meta property="${escapeShareHtml(tag.property)}" content="${escapeShareHtml(tag.content)}" />`
      : `  <meta name="${escapeShareHtml(tag.name)}" content="${escapeShareHtml(tag.content)}" />`))
    .join('\n');

  const cardsHtml = (snapshot?.highlights || []).map((item) => {
    const params = [item.model, item.operation, item.aspectRatio, item.resolution, item.duration ? String(item.duration) : '']
      .filter(Boolean)
      .map((p) => `<span class="chip">${escapeShareHtml(p)}</span>`)
      .join('');

    let mediaHtml = `<div class="media-placeholder">本地导出素材已省略外部不可达路径</div>`;
    if (item.url) {
      mediaHtml = item.type === 'video'
        ? `<video src="${escapeShareHtml(item.url)}" controls playsinline preload="metadata"></video>`
        : `<img src="${escapeShareHtml(item.url)}" alt="${escapeShareHtml(item.title)}" loading="lazy" />`;
    }

    const refsHtml = Array.isArray(item.references) && item.references.length > 0
      ? `<div class="refs">${item.references.map((r) => `<span class="chip">${escapeShareHtml(r.label)}</span>`).join('')}</div>`
      : '';

    return `<article class="card">
      <div class="stage">${mediaHtml}</div>
      <div class="card-body">
        <div class="card-title">${escapeShareHtml(item.title)}</div>
        ${params ? `<div class="chips">${params}</div>` : ''}
        <p class="prompt ${item.prompt ? '' : 'empty'}">${escapeShareHtml(item.prompt || '未记录生成提示词')}</p>
        ${refsHtml}
      </div>
    </article>`;
  }).join('\n');

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https:; media-src https:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'" />
  <title>${escapeShareHtml(og.title)}</title>
${metaHtml}
  <style>
    :root { color-scheme: light dark; --bg: #f6f8fb; --card: #ffffff; --sub: #f0f3f8; --border: #dce2ec; --fg: #111827; --muted: #525d70; }
    @media (prefers-color-scheme: dark) {
      :root { --bg: #0b0d12; --card: #151923; --sub: #1c2230; --border: #2a3142; --fg: #f3f4f6; --muted: #9aa3b4; }
    }
    * { box-sizing: border-box; }
    body { margin: 0; padding: 28px 20px 48px; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: var(--bg); color: var(--fg); }
    .wrap { max-width: 1080px; margin: 0 auto; }
    header { margin-bottom: 24px; padding-bottom: 14px; border-bottom: 1px solid var(--border); }
    h1 { margin: 0 0 6px; font-size: 20px; font-weight: 600; }
    .sub { margin: 0; font-size: 13px; color: var(--muted); }
    .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: 18px; }
    .card { background: var(--card); border: 1px solid var(--border); border-radius: 12px; overflow: hidden; display: flex; flex-direction: column; }
    .stage { width: 100%; aspect-ratio: 16 / 10; background: var(--sub); display: flex; align-items: center; justify-content: center; padding: 8px; }
    .stage img, .stage video { max-width: 100%; max-height: 100%; object-fit: contain; border-radius: 6px; display: block; }
    .media-placeholder { font-size: 12px; color: var(--muted); text-align: center; padding: 12px; }
    .card-body { padding: 14px; display: flex; flex-direction: column; gap: 8px; }
    .card-title { font-size: 14px; font-weight: 600; }
    .chips, .refs { display: flex; flex-wrap: wrap; gap: 6px; }
    .chip { font-size: 11px; padding: 2px 7px; border-radius: 6px; background: var(--sub); border: 1px solid var(--border); color: var(--muted); }
    .prompt { margin: 0; font-size: 12px; line-height: 1.55; color: var(--fg); white-space: pre-wrap; word-break: break-word; }
    .prompt.empty { color: var(--muted); }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <h1>${escapeShareHtml(snapshot?.sessionTitle || 'OmniMux 创作会话归档')}</h1>
      <p class="sub">${escapeShareHtml(og.description)}</p>
    </header>
    <main class="grid">
${cardsHtml}
    </main>
  </div>
</body>
</html>
`;
}
