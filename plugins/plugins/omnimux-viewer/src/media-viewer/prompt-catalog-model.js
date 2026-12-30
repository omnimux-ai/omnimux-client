/**
 * Pure model, filter, masonry, cache, and live-model matching helpers for the
 * cloud prompt library rendered inside the Image Generation tab.
 */

export const PROMPT_CATALOG_API = '/omnimux/prompt-catalog';

export const STYLE_OPTIONS = Object.freeze([
  { value: 'all', label: '全部', labelEn: 'All' },
  { value: '电影写实', label: '电影写实', labelEn: 'Cinematic' },
  { value: '复古胶片', label: '复古胶片', labelEn: 'Vintage' },
  { value: '动漫插画', label: '动漫插画', labelEn: 'Illustration' },
  { value: '超现实', label: '超现实', labelEn: 'Surreal' },
  { value: '赛博科幻', label: '赛博科幻', labelEn: 'Sci-Fi' },
  { value: '奇幻魔法', label: '奇幻魔法', labelEn: 'Fantasy' },
  { value: '极简摄影', label: '极简摄影', labelEn: 'Minimal' },
  { value: '水墨国风', label: '水墨国风', labelEn: 'Ink Wash' },
]);

export const SUBJECT_OPTIONS = Object.freeze([
  { value: 'all', label: '全部', labelEn: 'All' },
  { value: '人物角色', label: '人物角色', labelEn: 'Character' },
  { value: '产品海报', label: '产品海报', labelEn: 'Product' },
  { value: '自然风景', label: '自然风景', labelEn: 'Nature' },
  { value: '城市街景', label: '城市街景', labelEn: 'Cityscape' },
  { value: '美食饮品', label: '美食饮品', labelEn: 'Food' },
  { value: '建筑室内', label: '建筑室内', labelEn: 'Interior' },
  { value: '动物宠物', label: '动物宠物', labelEn: 'Animal' },
  { value: '运动动作', label: '运动动作', labelEn: 'Action' },
]);

const STYLE_MAP = [
  ['cinematic-realistic', '电影写实'],
  ['cinematic-film-still', '电影写实'],
  ['cinematic', '电影写实'],
  ['电影级写实', '电影写实'],
  ['电影', '电影写实'],
  ['vintage-retro', '复古胶片'],
  ['retro-vintage', '复古胶片'],
  ['vintage', '复古胶片'],
  ['retro', '复古胶片'],
  ['复古', '复古胶片'],
  ['怀旧', '复古胶片'],
  ['anime-manga', '动漫插画'],
  ['anime', '动漫插画'],
  ['illustration', '动漫插画'],
  ['2d-animation', '动漫插画'],
  ['3d-cartoon', '动漫插画'],
  ['3d-render', '动漫插画'],
  ['comic', '动漫插画'],
  ['动漫', '动漫插画'],
  ['插画', '动漫插画'],
  ['卡通', '动漫插画'],
  ['surreal-dreamlike', '超现实'],
  ['surreal', '超现实'],
  ['超现实', '超现实'],
  ['cyberpunk-scifi', '赛博科幻'],
  ['cyberpunk-sci-fi', '赛博科幻'],
  ['cyberpunk', '赛博科幻'],
  ['sci-fi', '赛博科幻'],
  ['赛博', '赛博科幻'],
  ['科幻', '赛博科幻'],
  ['fantasy-magical', '奇幻魔法'],
  ['fantasy', '奇幻魔法'],
  ['奇幻', '奇幻魔法'],
  ['minimalism', '极简摄影'],
  ['photography', '极简摄影'],
  ['documentary', '极简摄影'],
  ['极简', '极简摄影'],
  ['摄影', '极简摄影'],
  ['纪录片', '极简摄影'],
  ['chinese-ink', '水墨国风'],
  ['ink', '水墨国风'],
  ['水墨', '水墨国风'],
  ['国风', '水墨国风'],
];

const SUBJECT_MAP = [
  ['person-character', '人物角色'],
  ['portrait-selfie', '人物角色'],
  ['influencer-model', '人物角色'],
  ['group-couple', '人物角色'],
  ['crowd-group', '人物角色'],
  ['character', '人物角色'],
  ['portrait', '人物角色'],
  ['人物', '人物角色'],
  ['人像', '人物角色'],
  ['角色', '人物角色'],
  ['product-marketing', '产品海报'],
  ['poster-flyer', '产品海报'],
  ['product-v', '产品海报'],
  ['text-typography', '产品海报'],
  ['brand-commercial', '产品海报'],
  ['product', '产品海报'],
  ['poster', '产品海报'],
  ['产品', '产品海报'],
  ['海报', '产品海报'],
  ['nature-landscape', '自然风景'],
  ['landscape-nature', '自然风景'],
  ['landscape', '自然风景'],
  ['nature', '自然风景'],
  ['自然', '自然风景'],
  ['风景', '自然风景'],
  ['cityscape-urban', '城市街景'],
  ['cityscape-street', '城市街景'],
  ['cityscape', '城市街景'],
  ['city', '城市街景'],
  ['城市', '城市街景'],
  ['街景', '城市街景'],
  ['food-drink-v', '美食饮品'],
  ['food-drink', '美食饮品'],
  ['food', '美食饮品'],
  ['drink', '美食饮品'],
  ['美食', '美食饮品'],
  ['饮品', '美食饮品'],
  ['architecture-interior', '建筑室内'],
  ['architecture', '建筑室内'],
  ['interior', '建筑室内'],
  ['建筑', '建筑室内'],
  ['室内', '建筑室内'],
  ['animal-pet', '动物宠物'],
  ['animal-creature', '动物宠物'],
  ['animal', '动物宠物'],
  ['pet', '动物宠物'],
  ['动物', '动物宠物'],
  ['宠物', '动物宠物'],
  ['sports-action', '运动动作'],
  ['action', '运动动作'],
  ['sports', '运动动作'],
  ['运动', '运动动作'],
];

const MODEL_ALIASES = Object.freeze({
  'gpt-image-2.5': ['gpt-image-2.5', 'gpt-image-2-5', 'gpt-image-2', 'gpt-image'],
  'gpt-image-2': ['gpt-image-2', 'gpt-image-2.5', 'gpt-image-2-5', 'gpt-image'],
  'nano-banana-pro': ['nano-banana-pro', 'nano-banana'],
  'seedance-2.5': ['seedance-2.5', 'seedance-2-5', 'seedance'],
  'seedance-2.0': ['seedance-2.0', 'seedance-2-0', 'seedance'],
  'wan-3.0': ['wan-3.0', 'wan-3-0', 'wan'],
  'grok-imagine': ['grok-imagine-video', 'grok-imagine-image', 'grok-imagine'],
});

function mapTags(values, table) {
  const out = [];
  const seen = new Set();
  for (const raw of values || []) {
    const low = String(raw ?? '').trim().toLowerCase();
    if (!low) continue;
    for (const [key, label] of table) {
      if (low === key || low.includes(key)) {
        if (!seen.has(label)) {
          seen.add(label);
          out.push(label);
        }
        break;
      }
    }
  }
  return out;
}

export function mapRawStyles(rawStyles) {
  return mapTags(rawStyles, STYLE_MAP);
}

export function mapRawSubjects(rawTags, category = '') {
  return mapTags([...(Array.isArray(rawTags) ? rawTags : []), category], SUBJECT_MAP);
}

export function sanitizeDisplayUrl(raw) {
  if (typeof raw !== 'string') return '';
  const value = raw.trim();
  if (!value || /[\u0000-\u001f\u007f\\]/.test(value)) return '';
  try {
    const parsed = new URL(value);
    if (parsed.username || parsed.password) return '';
    if (parsed.protocol === 'https:') return parsed.toString();
    if (parsed.protocol === 'http:' && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '[::1]')) {
      return parsed.toString();
    }
    return '';
  } catch {
    return '';
  }
}

export function normalizeAspectRatio(raw) {
  const text = String(raw ?? '').trim();
  const parts = text.split(/[/:]/).map((s) => Number.parseFloat(s.trim()));
  if (parts.length === 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1]) && parts[0] > 0 && parts[1] > 0) {
    const clamped = Math.max(0.56, Math.min(1.9, parts[0] / parts[1]));
    return `${Math.round(clamped * 100)} / 100`;
  }
  return '4 / 5';
}

function cleanMiddleDots(text) {
  return String(text ?? '').replace(/[·•]/g, ' ').trim();
}

export function normalizePromptItem(raw, { preferEnglish = false } = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const mediaType = raw.mediaType === 'video' ? 'video' : (raw.mediaType === 'image' ? 'image' : '');
  const prompt = typeof raw.prompt === 'string' ? raw.prompt.trim() : '';
  const coverUrl = sanitizeDisplayUrl(raw.posterUrl || raw.previewImageUrl);
  if (!mediaType || !prompt || !coverUrl) return null;
  const titleZh = cleanMiddleDots(raw.title);
  const titleEn = cleanMiddleDots(raw.titleEn);
  const descZh = cleanMiddleDots(raw.description);
  const descEn = cleanMiddleDots(raw.descriptionEn);
  const title = preferEnglish ? (titleEn || titleZh || raw.modelLabel || 'Prompt') : (titleZh || titleEn || raw.modelLabel || '提示词模板');
  const description = preferEnglish ? (descEn || descZh) : (descZh || descEn);
  return {
    id: String(raw.id || `${raw.modelKey || 'prompt'}:${title.slice(0, 16)}`),
    modelKey: String(raw.modelKey || '').trim().toLowerCase(),
    modelLabel: cleanMiddleDots(raw.modelLabel || raw.modelKey || ''),
    mediaType,
    title,
    titleEn,
    description,
    prompt,
    styles: mapRawStyles(raw.styles),
    subjects: mapRawSubjects(raw.tags, raw.category),
    coverUrl,
    videoUrl: sanitizeDisplayUrl(raw.previewVideoUrl),
    sourceUrl: sanitizeDisplayUrl(raw.sourceUrl),
    aspectRatio: normalizeAspectRatio(raw.aspectRatio),
    publishedAt: typeof raw.publishedAt === 'string' ? raw.publishedAt : '',
    viewCount: Number.isFinite(Number(raw.viewCount)) ? Number(raw.viewCount) : 0,
  };
}

export function filterPromptItems(items, filters = {}) {
  const mediaType = filters.mediaType || 'all';
  const zone = filters.zone || 'all';
  const style = filters.style || 'all';
  const subject = filters.subject || 'all';
  const query = String(filters.query ?? '').trim().toLowerCase();
  return (Array.isArray(items) ? items : []).filter((item) => {
    if (!item) return false;
    if (mediaType !== 'all' && item.mediaType !== mediaType) return false;
    if (zone !== 'all' && item.modelKey !== zone) return false;
    if (style !== 'all' && !(item.styles || []).includes(style)) return false;
    if (subject !== 'all' && !(item.subjects || []).includes(subject)) return false;
    if (query) {
      const hay = [item.title, item.titleEn, item.description, item.prompt, item.modelLabel]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });
}

export function interleavePromptItems(zoneLists = []) {
  const queues = zoneLists.filter((list) => Array.isArray(list) && list.length > 0).map((list) => [...list]);
  const out = [];
  const seen = new Set();
  let index = 0;
  let progressed = true;
  while (progressed) {
    progressed = false;
    for (const queue of queues) {
      if (index < queue.length) {
        progressed = true;
        const item = queue[index];
        if (item && !seen.has(item.id)) {
          seen.add(item.id);
          out.push(item);
        }
      }
    }
    index += 1;
  }
  return out;
}

function ratioWeight(aspectRatio) {
  const parts = String(aspectRatio || '').split('/').map((s) => Number.parseFloat(s.trim()));
  if (parts.length === 2 && parts[0] > 0 && parts[1] > 0) {
    return parts[1] / parts[0] + 0.34;
  }
  return 1.25;
}

export function distributePromptMasonry(items, columnCount = 4) {
  const count = Math.max(1, Math.floor(Number(columnCount) || 1));
  const cols = Array.from({ length: count }, () => []);
  const heights = new Array(count).fill(0);
  for (const item of Array.isArray(items) ? items : []) {
    if (!item) continue;
    let best = 0;
    for (let i = 1; i < count; i += 1) {
      if (heights[i] < heights[best]) best = i;
    }
    cols[best].push(item);
    heights[best] += ratioWeight(item.aspectRatio);
  }
  return cols;
}

function normalizeModelToken(raw) {
  return String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[._\s/]+/g, '-')
    .replace(/-+/g, '-');
}

function pickDefaultChannel(model) {
  const channels = Array.isArray(model?.channels) ? model.channels : [];
  return channels.find((ch) => ch.default && ch.enabled !== false)
    || channels.find((ch) => ch.enabled !== false)
    || channels[0];
}

/**
 * Match a cloud prompt catalog `modelKey` to a live `/omnimux/model-catalog`
 * cascade entry without inventing unavailable models.
 */
export function findCatalogModelMatch(cascadeList, rawModelKey) {
  if (!Array.isArray(cascadeList) || cascadeList.length === 0) return null;
  const target = normalizeModelToken(rawModelKey);
  if (!target) return null;
  const aliasList = MODEL_ALIASES[String(rawModelKey ?? '').trim().toLowerCase()] || [];
  const candidates = [...new Set([target, ...aliasList.map(normalizeModelToken)])].filter(Boolean);

  const flat = [];
  for (const brand of cascadeList) {
    for (const model of brand?.models || []) {
      const idTok = normalizeModelToken(model?.id);
      const nameTok = normalizeModelToken(model?.name);
      flat.push({ brand, model, idTok, nameTok });
    }
  }

  for (const candidate of candidates) {
    const exact = flat.find((entry) => entry.idTok === candidate || entry.nameTok === candidate);
    if (exact) return { brand: exact.brand, model: exact.model, channel: pickDefaultChannel(exact.model) };
  }
  for (const candidate of candidates) {
    const partial = flat.find((entry) => (
      entry.idTok.includes(candidate)
      || candidate.includes(entry.idTok)
      || entry.nameTok.includes(candidate)
    ));
    if (partial) return { brand: partial.brand, model: partial.model, channel: pickDefaultChannel(partial.model) };
  }
  return null;
}

// Module-level memory cache so switching between 画布 / 画廊 / 灵感 is instant.
let cachedManifest = null;
const cachedPages = new Map();

export function resetPromptCatalogClientCache() {
  cachedManifest = null;
  cachedPages.clear();
}

export async function fetchPromptManifest({ signal, force = false } = {}) {
  if (!force && cachedManifest) return cachedManifest;
  const resp = await fetch(`${PROMPT_CATALOG_API}/manifest`, { signal });
  if (!resp.ok) {
    throw new Error(`prompt catalog manifest failed (HTTP ${resp.status})`);
  }
  const data = await resp.json();
  if (!data || !Array.isArray(data.zones)) {
    throw new Error('prompt catalog manifest returned unexpected shape');
  }
  cachedManifest = data;
  return data;
}

export async function fetchPromptZonePage(zoneId, page = 1, { signal, force = false } = {}) {
  const key = `${zoneId}:${page}`;
  if (!force && cachedPages.has(key)) return cachedPages.get(key);
  const resp = await fetch(
    `${PROMPT_CATALOG_API}/zones/${encodeURIComponent(zoneId)}/pages/${encodeURIComponent(String(page))}`,
    { signal },
  );
  if (!resp.ok) {
    throw new Error(`prompt catalog page failed (HTTP ${resp.status})`);
  }
  const data = await resp.json();
  if (!data || !Array.isArray(data.items)) {
    throw new Error('prompt catalog page returned unexpected shape');
  }
  cachedPages.set(key, data);
  return data;
}
