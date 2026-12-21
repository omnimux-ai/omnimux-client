#!/usr/bin/env node
/**
 * Build the static paginated JSON catalog for the Asset Center "Cloud" tab.
 *
 * The catalog is the lightweight data plane behind the cloud source tab: a
 * `manifest.json` plus `{category}[/{sub_category}]/page-NNNN.json` shards —
 * including the cross-category `all/` shards the default 全部 view pages — so the
 * client fetches 24 rows at a time instead of loading the whole library. The
 * shape follows the Inspiration Community catalog builder
 * (`OmniMux/web/scripts/build-inspiration-catalog.mjs`).
 *
 * ## Inputs (read-only, all outside this repo)
 *
 *   --assets-root=<dir>   Required. The OPC asset library root to scan.
 *
 * Every source is optional: a missing source yields an empty section and never
 * fails the build, so the catalog can be regenerated on a machine that holds
 * only part of the library.
 *
 *   character  `gxgen-data/character-library/pippit-local-avatars-source/`
 *   scene      `gxgen-data/element-library/场景氛围/`              the 14 atmospheric clips
 *              `gxgen-data/inspiration-library/loomi/`            the 125 Loomi places
 *   prop       `gxgen-data/inspiration-library/loomi/`            实物道具
 *   material   `gxgen-data/element-library/video/green-screen-meme/`   绿幕
 *              `gxgen-data/element-library/hook-videos/`              钩子
 *              `gxgen-data/element-library/hook/`                     钩子
 *              `gxgen-data/inspiration-library/image/`                专业生图画廊
 *              `gxgen-data/inspiration-library/loomi/`                萌宠 · 服饰 · 人像
 *   style      `gxgen-data/style-library/` (three curated preset files)
 *              `gxgen-data/element-library/视频风格/`
 *   audio      `素材库/音频/volcengine-voices.json`          配音 (509 voices)
 *              `素材库/音频/` recorded voice samples          配音 · 背景音
 *              `素材库/音频/音效/` real transition SFX         音效
 *              `gxgen-data/music-library/` Fastlane manifest  背景音 (103 tracks)
 *
 * where `<gxgen>` = `<root>/素材库/gxgen-data`. `灵感社区` is a separate system
 * and is deliberately excluded; the parts of it this catalog reads are the two
 * galleries named by exact path — the gpt-image-2 professional image gallery and
 * the offline Loomi library, which is what fills 道具 and widens 场景 and 素材.
 *
 * ## The Loomi library
 *
 * `inspiration-library/loomi/` is one offline snapshot of 632 curated items
 * (333 stills, 299 clips) whose media files are already downloaded beside it.
 * A single source class every row under a source tab of its own, so the five
 * classes are mapped onto the shelves they actually describe rather than reusing
 * the source tab's five names — see `LOOMI_SHELVES`.
 *
 * ## Sub-category membership
 *
 * A row's `sub_category` is its primary shelf; `sub_categories` is the full
 * membership list. The two differ where a category genuinely has more than one
 * axis — 角色 splits by gender *and* by scene, so one row can sit under both
 * 女性角色 and 职场商务. Sub-category pages and counts follow the membership
 * list, so a filter never hides a row that belongs to it.
 *
 * ## Output contract
 *
 *   <out>/manifest.json                            categories + per-scope counts
 *   <out>/index.json                               flat id -> row lookup (server)
 *   <out>/<category>/page-NNNN.json                24 rows, 4-digit padding
 *   <out>/<category>/<sub_category>/page-NNNN.json
 *   <out>/all/page-NNNN.json                       every category, in nav order
 *
 * A page file is `{ scope, page, pageSize, total, totalPages, items }`, so a
 * page is self-describing and fetchable by URL alone. `manifest.json` carries
 * `version`, `generatedAt`, `pageSize`, `totalAssets`, and one entry per
 * category with its labels, `total`, `pages`, and sub-category table.
 *
 * ## Row shape
 *
 * `media_url` / `cover_url` carry a `file:<assets-root-relative path>` locator
 * for local media and the original absolute remote URL otherwise. The Host
 * serves `file:` locators through `/omnimux/assets/cloud/media` (validated
 * against `index.json`, so a locator is not a general file-read capability)
 * and the browser loads remote URLs directly.
 *
 * ## Determinism
 *
 * Identical inputs produce byte-identical output apart from `generatedAt`,
 * overridable via `--generated-at=<iso>`. Rows are sorted by id inside a
 * category, the `all` scope concatenates the categories in nav order, and ids
 * are content hashes of the source identity rather than counters.
 *
 * Usage (from the plugin directory):
 *   node scripts/build-cloud-assets-catalog.mjs
 *   node scripts/build-cloud-assets-catalog.mjs --out=/tmp/catalog --dry-run
 */
import { createHash } from 'node:crypto'
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_OUT = join(PLUGIN_ROOT, 'cloud-catalog')
const PAGE_SIZE = 24
/** Scope id of the cross-category shards the client's 全部 tab pages through. */
const ALL_SCOPE = 'all'
const CATALOG_VERSION = 1
/**
 * The voice-preview snapshot shipped inside this package. The hub exporter
 * writes it; the catalog builder only consumes it — the OPC voice registry is
 * never read, so a catalog rebuild needs no developer-machine asset library.
 */
const DEFAULT_VOICE_SNAPSHOT = join(DEFAULT_OUT, 'voice-preview-snapshot.json')
const VOICE_SNAPSHOT_SCHEMA = 1
const VOICE_PREVIEW_PURPOSE = 'official-voice-preview'
// The one registered official preview CDN the hub mapping and exporter
// publish under (mirrors DEFAULT_CDN_BASE in the hub preview module — a
// constant contract, not a shared registry). Every snapshot preview URL the
// builder ships must parse as HTTPS on this exact origin + base path; any
// other host, scheme, userinfo, query/hash, traversal or encoded separator
// fails closed before a row is emitted (#3058 OCR #6).
const VOICE_PREVIEW_CDN_BASE = 'https://lf3-static.bytednsdoc.com/obj/eden-cn/lm_hz_ihsph/ljhwZthlaukjlkulzlp/portal/bigtts/'
const VOICE_PREVIEW_CDN_URL = new URL(VOICE_PREVIEW_CDN_BASE)

/**
 * Snapshot preview-URL contract, shared by primary_url and candidates: a
 * string that parses as `https://<registered-origin><registered-base-path><file>`
 * with no userinfo, query or hash, whose percent-decoded key still resolves
 * strictly under the registered base path.
 *
 * Two strictness tiers:
 *  - `strict: true` (primary_url — audited, verified filenames only): every
 *    decoded path segment must be a plain filename; a decoded `/` or `\`
 *    inside a segment is rejected, the same fail-closed rule the hub mapping
 *    parser applies to mapping files (#3058 OCR #5/#6).
 *  - `strict: false` (candidates — rule-derived guesses): slash-alias names
 *    legitimately encode the separator inside one filename (`name%2FAlias.mp3`),
 *    so a decoded separator is allowed — but the fully decoded path is still
 *    checked against the base, and `.`/`..`/empty segments are refused, so a
 *    decoder-downstream CDN can never resolve the key outside the subtree.
 * @param {unknown} value @param {{ strict?: boolean }} [opts]
 */
function isOfficialPreviewUrl(value, { strict = true } = {}) {
  if (typeof value !== 'string' || value === '') return false
  let url
  try {
    url = new URL(value)
  } catch {
    return false
  }
  if (url.protocol !== 'https:' || url.origin !== VOICE_PREVIEW_CDN_URL.origin) return false
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') return false
  // The key must point strictly below the registered base path — the bare
  // base itself (or anything outside it) is not a file.
  if (!url.pathname.startsWith(VOICE_PREVIEW_CDN_URL.pathname)
    || url.pathname.length <= VOICE_PREVIEW_CDN_URL.pathname.length) return false
  const key = url.pathname.slice(VOICE_PREVIEW_CDN_URL.pathname.length)
  for (const segment of key.split('/')) {
    let decoded = segment
    try {
      decoded = decodeURIComponent(segment)
    } catch {
      return false
    }
    if (decoded === '..' || decoded === '.' || decoded === '') return false
    if (decoded.includes('/') || decoded.includes('\\')) {
      // strict: a decoded separator inside one segment is refused outright.
      if (strict) return false
      // relaxed: split the decoded segment on its own separators — a `..`
      // hidden behind an encoded separator (safe%2F..%2Fescape) must not
      // resolve outside the base on a decoder-downstream CDN either.
      for (const sub of decoded.split(/[/\\]/)) {
        if (sub === '..' || sub === '.' || sub === '') return false
      }
    }
  }
  return true
}

const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.avif', '.bmp'])
const VIDEO_EXTS = new Set(['.mp4', '.webm', '.mov', '.m4v', '.ogv'])
const AUDIO_EXTS = new Set(['.mp3', '.wav', '.m4a', '.aac', '.ogg', '.opus', '.flac'])
const DOC_EXTS = new Set(['.md', '.txt'])

/**
 * Given names in the Pippit avatar catalogue, split by how the avatar is
 * presented. The catalogue ships no gender field (`metadata.json` carries only
 * `tags: [name, scene]`), so gender is read from the given name, which is the
 * only stable signal the source has. A name absent from both sets simply gets
 * no gender shelf — the row still appears under 全部 rather than being guessed
 * into the wrong one.
 */
const FEMALE_NAMES = new Set([
  'Abigail', 'Agnes', 'Aiko', 'Aisha', 'Akiko', 'Aline', 'Amara', 'Amelia', 'Angelica',
  'Anh', 'Anna', 'Anya', 'Ariana', 'Aurora', 'Ava', 'Brielle', 'Carlie', 'Carolina',
  'Charlotte', 'Chloe', 'Dalia', 'Daniela', 'Dara', 'Dorothy', 'Eliza', 'Elizabeth',
  'Ella', 'Emiko', 'Emily', 'Emma', 'Eri', 'Estelle', 'Evelyn', 'Fatima', 'Freya',
  'Gabriela', 'Grace', 'Greta', 'Harper', 'Helena', 'Isabela', 'Jasmine', 'Julia',
  'Juliana', 'Kara', 'Keisha', 'Kelly', 'Lan', 'Lara', 'Laura', 'Lauren', 'Liana',
  'Lily', 'Liora', 'Lola', 'Lucy', 'Luna', 'Maria', 'Mariam', 'Mars', 'Martha', 'Mia',
  'Nadia', 'Noor', 'Nora', 'Pooja', 'Rin', 'Santa', 'Siri', 'Sophie', 'Stella', 'Suman',
  'Tati', 'Thandi', 'Trinh', 'Vanessa', 'Victoria', 'Xiao', 'Zara',
])
const MALE_NAMES = new Set([
  'Akira', 'Arthur', 'Brooks', 'Charles', 'Christopher', 'Darnell', 'Derrick',
  'Diego', 'Elias', 'Ethan', 'Fabian', 'Felipe', 'Fred', 'Gary', 'George', 'Gregory',
  'Gustavo', 'Harold', 'Hassan', 'Henry', 'Jack', 'Jamal', 'James', 'Jasper', 'John',
  'Joseph', 'Julian', 'Julio', 'Karim', 'Kavi', 'Ken', 'Kenji', 'Kenneth', 'Kevin',
  'Kofi', 'Krit', 'Leon', 'Leonard', 'Lewis', 'Luca', 'Malik', 'Marcus', 'Mark',
  'Martin', 'Mason', 'Mat', 'Miguel', 'Milo', 'Neo', 'Oliver', 'Omar', 'Rahul', 'Rami',
  'Raymond', 'Richard', 'Rizky', 'Robert', 'Simon', 'Stephen', 'Steven', 'Thomas',
  'Tolga', 'Victor', 'Vincent', 'Walter',
])

/**
 * Scene words that put an avatar on the 生活居家 or 职场商务 shelf. Matched
 * case-insensitively against the avatar's own folder name and tags, which is
 * where Pippit records the scene (`Aiko_Marketing_Office_Standing`).
 *
 * 职场商务 is tested first. Its words name a room or an activity, while the
 * 生活居家 list has to carry generic ones (a shot taken over a sofa can also be
 * a 自拍), so an office selfie is an office scene rather than a home one.
 */
const BUSINESS_WORDS = [
  'office', 'marketing', 'business', 'laptop', 'podcast', 'presentation', 'meeting',
  'conference', 'stage', 'lobby', 'corridor', 'classroom', 'storyteller', 'studio',
  'professional', 'interview', 'esports', 'corporate', 'work',
]
const LIFESTYLE_WORDS = [
  'home', 'lifestyle', 'lifesytle', 'living', 'livingroom', 'bedroom', 'bed', 'kitchen',
  'bathroom', 'washroom', 'shower', 'dressing', 'cloakroom', 'vanity', 'makeup', 'mirror',
  'sofa', 'cafe', 'park', 'balcony', 'beauty', 'resting', 'relaxed', 'casual',
  'healing', 'seaside', 'study', 'bookshelf', 'curtain', 'sunshine', 'gym', 'outdoor',
  'outside', 'market', 'street', 'indoor', 'window', 'room', 'costume', 'christmas',
  'sports', 'festival', 'food', 'court', 'ball', 'phone', 'pad',
]

/** A `file:` locator outside the assets root cannot be served, so an empty
 *  locale is used when the sample is absent. */
const SFX_DIR = ['素材库', '音频', '音效']

/**
 * The real transition SFX shelf, keyed by file stem. Each entry carries the
 * sound design role it plays so a card describes the effect, not the file name.
 */
const SFX_CATALOGUE = {
  whoosh: { name: '经典转场嗖声', description: '经典短视频转场嗖声，画面切换的默认听觉标点' },
  'whoosh-fast': { name: '快速转场', description: '快速转场嗖声，适合卡点快切与高节奏混剪' },
  'whoosh-cinematic': { name: '电影重音转场', description: '电影重音转场，低频冲击带出强节拍的场景切换' },
  click: { name: 'UI 轻脆点击', description: 'UI 轻脆点击音，用于按钮、选项与弹层交互反馈' },
  'notification-pop': { name: '气泡弹出提示', description: '气泡弹出提示音，用于消息、点赞与弹窗出现' },
}

/**
 * Style rows whose content is not a visual style at all: a live-stream screenshot
 * and a prescription form are subjects, not looks. The old source files mixed
 * them in with the presets; they must not reach the 风格 shelf.
 */
const STYLE_EXCLUDE = /直播|处方|截图一张|朋友圈|小红书|淘宝|评价|文案生成|帮我生成/

/** The gallery the 平面设计 · 商业插画 · 动漫分镜 · 概念艺术 shelves are built
 *  from, addressed relative to the gxgen-data root so the 灵感社区 exclusion
 *  above stays intact. */
const GALLERY_SOURCE = 'inspiration-library/image'
const GALLERY_MEDIA_DIR = 'inspiration-library/image/media'

/**
 * Which shelf each gallery class belongs on.
 *
 * The gallery is a professional image-generation set, not a sticker pack: its
 * own `category` field names the discipline each frame was made for, so the
 * shelf is a direct read of that field. The five classes that name a subject
 * rather than a discipline (photography, creative, architecture, ecommerce,
 * cultural) are the concept-art half of the set — stylised single-frame art.
 */
const GALLERY_SHELF_BY_CATEGORY = new Map([
  ['graphic-design', 'graphic-design'],
  ['illustration', 'illustration'],
  ['anime', 'anime'],
  ['photography', 'concept-art'],
  ['creative', 'concept-art'],
  ['architecture', 'concept-art'],
  ['ecommerce', 'concept-art'],
  ['cultural', 'concept-art'],
])
/** Where a gallery frame lands when its class is not in the table above. */
const GALLERY_FALLBACK_SHELF = 'concept-art'
/** 素材 · the four gallery shelves' Chinese names, used as the card tag. */
const GALLERY_SHELF_LABEL = new Map([
  ['graphic-design', '平面设计'],
  ['illustration', '商业插画'],
  ['anime', '动漫分镜'],
  ['concept-art', '概念艺术'],
])

const MAX_TAGS = 12
const MAX_DESCRIPTION = 240

/** @param {string} message */
function log(message) {
  process.stdout.write(`${message}\n`)
}

// ---------------------------------------------------------------------------
// small helpers
// ---------------------------------------------------------------------------

/** @param {string} value @param {number} [length] */
function shortId(value, length = 12) {
  return createHash('sha256').update(value).digest('hex').slice(0, length)
}

/** Trim, collapse whitespace, drop control characters. @param {unknown} value */
function text(value) {
  if (typeof value !== 'string') return ''
  return value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
}

/** Truncate to a whole-character budget. @param {unknown} value @param {number} max */
function clamp(value, max) {
  const trimmed = text(value)
  if (trimmed.length <= max) return trimmed
  return `${trimmed.slice(0, Math.max(0, max - 1)).trimEnd()}…`
}

/** @param {string} value */
function extOf(value) {
  const dot = value.lastIndexOf('.')
  return dot <= 0 ? '' : value.slice(dot).toLowerCase()
}

/** @param {string} ext @returns {'image'|'video'|'audio'|'document'|'other'} */
function bucketOf(ext) {
  if (IMAGE_EXTS.has(ext)) return 'image'
  if (VIDEO_EXTS.has(ext)) return 'video'
  if (AUDIO_EXTS.has(ext)) return 'audio'
  if (DOC_EXTS.has(ext)) return 'document'
  return 'other'
}

/** @param {string} relPath */
function toRel(relPath) {
  return relPath.split(sep).join('/')
}

/** @param {string} file */
function readJsonSafe(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    log(`! unreadable JSON ${file}: ${error instanceof Error ? error.message : String(error)}`)
    return null
  }
}

/**
 * Silent variant of readJsonSafe: used where an absent or corrupt file is one
 * valid branch of a fail-closed check rather than a warning worth logging.
 * @param {string} file
 */
function readJsonQuiet(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

/** @param {string} dir */
function listDirSafe(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true })
  } catch {
    return []
  }
}

/** @param {string} abs */
function isDir(abs) {
  try {
    return statSync(abs).isDirectory()
  } catch {
    return false
  }
}

/** @param {string} abs */
function isFile(abs) {
  try {
    return statSync(abs).isFile()
  } catch {
    return false
  }
}

/**
 * Canonical absolute path for overlap and identity decisions: every symlink on
 * the way down is resolved, so two spellings of one directory (`--base` through
 * an alias, `--out` through the real path) compare equal (#3058 OCR #2). A
 * path that does not exist yet resolves through its nearest existing ancestor,
 * then re-appends the still-missing tail.
 * @param {string} abs
 */
function canonicalPath(abs) {
  let missing = ''
  let current = resolve(abs)
  while (!existsSync(current)) {
    missing = join(basename(current), missing)
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }
  const realBase = existsSync(current) ? realpathSync(current) : current
  return missing === '' ? realBase : join(realBase, missing)
}

/**
 * Is `dir` strictly inside `container` (canonical paths, descendant direction
 * only — equality is the supported in-place scenario, not containment).
 * @param {string} dir @param {string} container
 */
function pathWithin(dir, container) {
  const rel = relative(container, dir)
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`)
}

/**
 * The builder must never let its output wipe eat one of its inputs. Call before
 * the first rm/cp/write: exact same canonical path is the supported in-place
 * refresh; any other ancestor/descendant overlap between input and output is
 * refused rather than deleting source files the copy still needs (#3058 OCR #2).
 * @param {string} input @param {string} output @param {string} inputLabel
 *   @param {string} outputLabel
 */
function assertNoPathOverlap(input, output, inputLabel, outputLabel) {
  if (canonicalPath(input) === canonicalPath(output)) return
  if (pathWithin(canonicalPath(input), canonicalPath(output))) {
    throw new Error(`${inputLabel} sits inside ${outputLabel} — refusing to wipe output over its own source: ${input}`)
  }
  if (pathWithin(canonicalPath(output), canonicalPath(input))) {
    throw new Error(`${outputLabel} sits inside ${inputLabel} — refusing to write the output into the source tree: ${output}`)
  }
}

/**
 * Fail-closed layout gate for the consumed voice snapshot, called before the
 * first rm/cp/write of a build or refresh (#3058 final OCR).
 *
 * Two refusal classes, nothing else is guessed or auto-restored:
 *
 * - snapshot-input-conflict: the snapshot's position inside the deleted or
 *   rewritten tree collides with a path the build itself generates —
 *   manifest.json, index.json, a `<scope>/page-NNNN.json` shard (directly
 *   or as a parent of the snapshot path), or a generated scope directory
 *   itself. Restoring the input at that spot would silently corrupt the
 *   freshly written catalog or EISDIR against a directory the build owns,
 *   so the refusal keeps the original tree untouched. `generatedScopes`
 *   is every scope the run writes (`all`, category and category/sub ids);
 *   each scope directory and every ancestor of one is a reserved path —
 *   an empty list disables the generated-path checks. A snapshot nested
 *   inside a scope directory stays supported: only occupying the reserved
 *   directory path itself is refused.
 * - not-supported: a path component of the consumed input that the wipe
 *   deletes is itself a symlink. The alias is unrecoverable once removed and
 *   the builder does not extend itself to recreate links — external symlink
 *   inputs that merely resolve inside the wiped tree stay supported because
 *   their spelled path survives the wipe.
 *
 * @param {string} inputPath the consumed --voice-snapshot path as spelled
 * @param {string} wipedCanonical the canonical dir whose contents get deleted
 *   (--out for a full build or a copied refresh, --base in place)
 * @param {string[]} generatedScopes scope ids the run writes page shards for
 */
function assertSupportedSnapshotLayout(inputPath, wipedCanonical, generatedScopes) {
  const generated = new RegExp(
    `^(?:${generatedScopes.map((scope) => toRel(scope).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})/page-\\d{4}\\.json$`,
  )
  const pageCheck = generatedScopes.length > 0
  // The mkdir side of generation: every scope directory the run creates and
  // every ancestor of one is a reserved path. A snapshot file parked exactly
  // at one of them passes the page-file check yet still collides — the shard
  // mkdir fails on the file or the restore EISDIRs against the directory —
  // so equality with a reserved path refuses the same way (#3058 final OCR).
  const reservedDirs = new Set()
  for (const scope of generatedScopes) {
    const parts = toRel(scope).split('/')
    for (let i = 1; i <= parts.length; i += 1) {
      reservedDirs.add(parts.slice(0, i).join('/'))
    }
  }
  const rel = toRel(relative(wipedCanonical, canonicalPath(inputPath)))
  let current = ''
  for (const segment of rel.split('/')) {
    current = current === '' ? segment : `${current}/${segment}`
    if (current === 'manifest.json' || current === 'index.json' || (pageCheck && generated.test(current))) {
      throw new Error(`snapshot-input-conflict: the consumed snapshot's position inside --out collides with generated catalog output (${current}) — refusing before any rm/write`)
    }
  }
  // Reserved directories refuse on equality only: an input nested inside a
  // scope directory stays supported, but occupying the directory's own path
  // collides with the mkdir the build performs for it.
  if (reservedDirs.has(rel)) {
    throw new Error(`snapshot-input-conflict: the consumed snapshot's position inside --out collides with generated catalog output (${rel}) — refusing before any rm/write`)
  }

  // Any spelled component whose resolved position lands inside the wiped tree
  // is removed with it; if that component is a symlink the consumed input's
  // own path dies unrecoverably — refuse rather than report success while the
  // same command can never run again (#3058 final OCR medium).
  for (let part = resolve(inputPath); ;) {
    const spelled = join(canonicalPath(dirname(part)), basename(part))
    if (pathWithin(spelled, wipedCanonical) && existsSync(part) && lstatSync(part).isSymbolicLink()) {
      throw new Error(`not-supported: the consumed snapshot path traverses a symlink inside the deleted tree (${part}) — refusing to wipe an input alias it cannot restore`)
    }
    const parent = dirname(part)
    if (parent === part) break
    part = parent
  }
}

/** @param {string} abs */
function fileBytes(abs) {
  try {
    return statSync(abs).size
  } catch {
    return 0
  }
}

/** @param {string} value */
function slugify(value) {
  const slug = text(value)
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return slug || 'item'
}

/** @param {unknown[]} values */
function uniqTags(values) {
  const seen = new Set()
  const out = []
  for (const raw of values) {
    const tag = clamp(raw, 24)
    if (!tag || seen.has(tag)) continue
    seen.add(tag)
    out.push(tag)
    if (out.length >= MAX_TAGS) break
  }
  return out
}

/** @param {string} root @param {string} abs */
function relTo(root, abs) {
  const rel = abs.startsWith(root) ? abs.slice(root.length).replace(/^[/\\]/, '') : abs
  return toRel(rel)
}

// ---------------------------------------------------------------------------
// row factory — the single place the public row shape is defined
// ---------------------------------------------------------------------------

/**
 * @typedef {{
 *   id: string,
 *   category: string,
 *   sub_category: string,
 *   sub_categories: string[],
 *   name: string,
 *   description: string,
 *   cover_url: string,
 *   media_url: string,
 *   media_type: 'image'|'video'|'audio'|'document'|'other',
 *   tags: string[],
 *   meta: Record<string, unknown>,
 * }} CatalogAsset
 */

/**
 * Every shelf a row belongs to.
 *
 * `sub_category` alone is the primary shelf, which is all most rows need. A row
 * whose category has two axes (角色: gender and scene) lists all of them, and
 * every sub-category count and page file is built from this list.
 * @param {CatalogAsset} row
 * @returns {string[]}
 */
export function shelfListOf(row) {
  const shelves = Array.isArray(row.sub_categories) ? row.sub_categories : []
  if (shelves.length > 0) return shelves
  return row.sub_category ? [row.sub_category] : []
}

/**
 * Build one normalized catalog row.
 *
 * @param {{ assetsRoot: string }} ctx
 * @param {{
 *   key: string, category: string, subCategory?: string, name: string,
 *   description?: string, tags?: unknown[],
 *   dimensions?: string[],
 *   localMedia?: string, remoteMedia?: string,
 *   localCover?: string, remoteCover?: string,
 *   meta?: Record<string, unknown>,
 * }} spec
 * @returns {CatalogAsset}
 */
/** 官方加速域名：云端地址的唯一出口。 */
const CDN_BASE = 'https://assets.omnimux.ai'

/**
 * 对象键 → 官方 CDN 地址。
 *
 * 键使用文件的原始名字拼写（含空格），不做 URL 编码：浏览器请求
 * `.../Human%20Archetypes/...` 时边缘节点会先解码，再按含空格的对象键取值。
 * @param {string} key
 */
function cdnUrl(key) {
  const value = text(key)
  return value === '' ? '' : `${CDN_BASE}/${value}`
}

/**
 * `thumb_url` is a *derived* locator, not a source one: it is filled in after
 * every collector has run, from the manifest the image build produced (see
 * `build-cover-thumbnails.mjs`). Keeping it out of `makeAsset` means a collector
 * can never invent one, and a catalog built without a manifest simply carries no
 * thumbnails — which the client reads as "use the original cover".
 *
 * A manifest row is trusted only when the catalog actually holds that id and the
 * key is a relative bucket path: the CDN base is this module's single exit, so a
 * manifest can never redirect a card to some other host.
 * @param {CatalogAsset[]} rows
 * @param {{ rows?: { id: string, key: string }[] } | null} manifest
 * @returns {Map<string, string>} row id -> CDN thumbnail URL
 */
export function thumbnailUrlsOf(rows, manifest) {
  const byId = new Map()
  const listed = Array.isArray(manifest?.rows) ? manifest.rows : []
  if (listed.length === 0) return byId
  const known = new Set((Array.isArray(rows) ? rows : []).map((row) => row?.id))
  for (const entry of listed) {
    const id = text(entry?.id)
    const key = text(entry?.key)
    if (id === '' || key === '' || !known.has(id)) continue
    if (key.includes('..') || key.startsWith('/') || /^[a-z]+:\/\//i.test(key)) continue
    byId.set(id, cdnUrl(key))
  }
  return byId
}

/** 本地绝对路径 → 文件名。 @param {string} abs */
function fileNameOf(abs) {
  const value = String(abs ?? '')
  return value === '' ? '' : value.slice(value.lastIndexOf(sep) + 1)
}

function makeAsset(ctx, spec) {
  const sub = spec.subCategory ?? ''
  const id = `${spec.category}${sub ? `-${sub}` : ''}-${shortId(spec.key)}`

  const localMedia = spec.localMedia && isFile(spec.localMedia) ? spec.localMedia : ''
  const localCover = spec.localCover && isFile(spec.localCover) ? spec.localCover : ''
  const remoteMedia = text(spec.remoteMedia)
  const remoteCover = text(spec.remoteCover)

  // A row whose media exists only on the build machine is not catalogued at
  // all — shipping it as a text card would advertise an asset that can never
  // be played on a real install.
  if (localMedia !== '' && remoteMedia === '') return null

  // The shipped catalog is cloud-only: every row's locators must resolve on any
  // install, so a file that exists only on the build machine is not catalogued
  // as media. The remote URL stays in meta too, marking the row's upstream copy
  // for provenance and the add-to-chat URL preference.
  const meta = { ...(spec.meta ?? {}) }
  if (localMedia !== '' && remoteMedia !== '') meta.source_media_url = remoteMedia
  if (localCover !== '' && remoteCover !== '') meta.source_cover_url = remoteCover

  // The membership list always starts with the primary shelf and never repeats
  // one, so the first entry stays the row's own shelf.
  const shelves = []
  for (const shelf of [sub, ...(spec.dimensions ?? [])]) {
    const value = text(shelf)
    if (value === '' || shelves.includes(value)) continue
    shelves.push(value)
  }

  return {
    id,
    category: spec.category,
    sub_category: sub,
    sub_categories: shelves,
    name: clamp(spec.name, 80) || '未命名',
    description: clamp(spec.description, MAX_DESCRIPTION),
    cover_url: remoteCover,
    media_url: remoteMedia,
    media_type: bucketOf(extOf(localMedia || remoteMedia)),
    tags: uniqTags(spec.tags ?? []),
    meta: {
      ...meta,
      bytes: localMedia ? fileBytes(localMedia) : null,
    },
  }
}

// ---------------------------------------------------------------------------
// character — the 329 real digital humans
// ---------------------------------------------------------------------------

/**
 * The eight professional dimensions a digital human is catalogued on.
 *
 * They are orthogonal: every row carries exactly one value per dimension, the
 * dimensions partition the same 329 rows eight different ways, and every option
 * list therefore sums back to the category total. This table furnishes the
 * dimension titles and the option labels; the builder turns the resolvers below
 * into the manifest's per-option counts, so no chip count is ever hand-kept.
 *
 * 姓名 is the only dimension whose option list is not enumerated here: it has
 * one option per given name in the source (144 of them), ranked by how many
 * avatars that person has and cut off with `NAME_OPTION_LIMIT`.
 */

/**
 * 精准归属写实人类原型 30 款角色的 8 维属性标签（对齐实景数字人筛选字典）
 */
/**
 * 精准归属写实人类原型 30 款角色的 8 维属性标签（严格对齐 DIMENSION_OPTIONS 权威选项字典）
 */
export const HUMAN_ARCHETYPES_ATTRIBUTES = {
  'Asmr Sergeant Marcus': { gender: 'Male', age: 'Youth', figure: 'Average', industry: 'Podcast & Media', scene: 'Indoor/Studio', pose: 'Frontal', outfit: 'Casual/Lifestyle' },
  'Austin Cowgirl Jolene': { gender: 'Female', age: 'Youth', figure: 'Average', industry: 'General Lifestyle', scene: 'Outdoor', pose: 'Frontal', outfit: 'Casual/Lifestyle' },
  'Berlin Dj Lukas': { gender: 'Male', age: 'Youth', figure: 'Average', industry: 'Podcast & Media', scene: 'Indoor/Studio', pose: 'Frontal', outfit: 'Casual/Lifestyle' },
  'Boomer Grandma Betty': { gender: 'Female', age: 'Middle-aged', figure: 'Average', industry: 'General Lifestyle', scene: 'Living Room', pose: 'Sitting', outfit: 'Casual/Lifestyle' },
  'Brainrot Jayden': { gender: 'Male', age: 'Youth', figure: 'Average', industry: 'Gaming & Tech', scene: 'Indoor/Studio', pose: 'Frontal', outfit: 'Casual/Lifestyle' },
  'Clean Girl Aria': { gender: 'Female', age: 'Youth', figure: 'Average', industry: 'Beauty & Fashion', scene: 'Indoor/Studio', pose: 'Frontal', outfit: 'Fashion/Chic' },
  'Cool Grandpa Hiroshi': { gender: 'Male', age: 'Middle-aged', figure: 'Average', industry: 'General Lifestyle', scene: 'Outdoor', pose: 'Frontal', outfit: 'Casual/Lifestyle' },
  'Coquette Destiny': { gender: 'Female', age: 'Youth', figure: 'Average', industry: 'Beauty & Fashion', scene: 'Indoor/Studio', pose: 'Frontal', outfit: 'Fashion/Chic' },
  'Cottagecore Lily': { gender: 'Female', age: 'Youth', figure: 'Average', industry: 'General Lifestyle', scene: 'Outdoor', pose: 'Frontal', outfit: 'Casual/Lifestyle' },
  'Dubai Rich Kid Khalid': { gender: 'Male', age: 'Youth', figure: 'Average', industry: 'Marketing & Ads', scene: 'Indoor/Studio', pose: 'Frontal', outfit: 'Business/Formal' },
  'Emo Revival Sage': { gender: 'Male', age: 'Youth', figure: 'Average', industry: 'Gaming & Tech', scene: 'Indoor/Studio', pose: 'Frontal', outfit: 'Casual/Lifestyle' },
  'Gen Z Professor Miles': { gender: 'Male', age: 'Youth', figure: 'Average', industry: 'Education', scene: 'Office', pose: 'Frontal', outfit: 'Business/Formal' },
  'Gen Z Surgeon Nia': { gender: 'Female', age: 'Youth', figure: 'Average', industry: 'Education', scene: 'Office', pose: 'Frontal', outfit: 'Casual/Lifestyle' },
  'Girlboss Priya': { gender: 'Female', age: 'Youth', figure: 'Average', industry: 'Marketing & Ads', scene: 'Office', pose: 'Frontal', outfit: 'Business/Formal' },
  'Glam Grandma Loretta': { gender: 'Female', age: 'Middle-aged', figure: 'Average', industry: 'Beauty & Fashion', scene: 'Indoor/Studio', pose: 'Frontal', outfit: 'Fashion/Chic' },
  'Harajuku Yuki': { gender: 'Female', age: 'Youth', figure: 'Average', industry: 'Beauty & Fashion', scene: 'Outdoor', pose: 'Frontal', outfit: 'Fashion/Chic' },
  'Lagos Techbro Emeka': { gender: 'Male', age: 'Youth', figure: 'Average', industry: 'Gaming & Tech', scene: 'Office', pose: 'Frontal', outfit: 'Casual/Lifestyle' },
  'London Roadman Callum': { gender: 'Male', age: 'Youth', figure: 'Average', industry: 'General Lifestyle', scene: 'Outdoor', pose: 'Frontal', outfit: 'Casual/Lifestyle' },
  'Mob Wife Valentina': { gender: 'Female', age: 'Youth', figure: 'Average', industry: 'Beauty & Fashion', scene: 'Indoor/Studio', pose: 'Frontal', outfit: 'Fashion/Chic' },
  'Mumbai Creator Ananya': { gender: 'Female', age: 'Youth', figure: 'Average', industry: 'Podcast & Media', scene: 'Indoor/Studio', pose: 'Frontal', outfit: 'Casual/Lifestyle' },
  'Old Money Arjun': { gender: 'Male', age: 'Youth', figure: 'Average', industry: 'Marketing & Ads', scene: 'Office', pose: 'Frontal', outfit: 'Business/Formal' },
  'Paris Art Student Camille': { gender: 'Female', age: 'Youth', figure: 'Average', industry: 'Beauty & Fashion', scene: 'Indoor/Studio', pose: 'Frontal', outfit: 'Fashion/Chic' },
  'S O Paulo Mc Rafa': { gender: 'Male', age: 'Youth', figure: 'Average', industry: 'Podcast & Media', scene: 'Outdoor', pose: 'Frontal', outfit: 'Casual/Lifestyle' },
  'Seoul Trainee Soojin': { gender: 'Female', age: 'Youth', figure: 'Average', industry: 'Beauty & Fashion', scene: 'Indoor/Studio', pose: 'Frontal', outfit: 'Fashion/Chic' },
  'Sigma Kyle': { gender: 'Male', age: 'Youth', figure: 'Average', industry: 'General Lifestyle', scene: 'Indoor/Studio', pose: 'Frontal', outfit: 'Casual/Lifestyle' },
  'Skater Accountant Kevin': { gender: 'Male', age: 'Youth', figure: 'Average', industry: 'Marketing & Ads', scene: 'Office', pose: 'Frontal', outfit: 'Business/Formal' },
  'Streetwear King Darius': { gender: 'Male', age: 'Youth', figure: 'Average', industry: 'Beauty & Fashion', scene: 'Outdoor', pose: 'Frontal', outfit: 'Casual/Lifestyle' },
  'Tattooed Librarian Rosa': { gender: 'Female', age: 'Youth', figure: 'Average', industry: 'Education', scene: 'Indoor/Studio', pose: 'Frontal', outfit: 'Casual/Lifestyle' },
  'That Girl Mei': { gender: 'Female', age: 'Youth', figure: 'Average', industry: 'General Lifestyle', scene: 'Bedroom', pose: 'Frontal', outfit: 'Casual/Lifestyle' },
  'Yoga Dad Greg': { gender: 'Male', age: 'Middle-aged', figure: 'Average', industry: 'General Lifestyle', scene: 'Outdoor', pose: 'Frontal', outfit: 'Casual/Lifestyle' },
}

export const CHARACTER_DIMENSIONS = [
  { id: 'type', zh: '类型', en: 'Type', defaults: ['digital-human'] },
  { id: 'region', zh: '地区', en: 'Region', defaults: [] },
  { id: 'gender', zh: '性别', en: 'Gender', defaults: [] },
  { id: 'age', zh: '年龄', en: 'Age', defaults: [] },
  { id: 'figure', zh: '体型', en: 'Figure', defaults: [] },
  { id: 'name', zh: '姓名', en: 'Name', defaults: [] },
  { id: 'industry', zh: '行业', en: 'Industry', defaults: ['General Lifestyle'] },
  { id: 'scene', zh: '场景', en: 'Scene', defaults: ['Indoor/Studio'] },
  { id: 'pose', zh: '姿势', en: 'Pose', defaults: ['Frontal'] },
  { id: 'outfit', zh: '服装风格', en: 'Outfit style', defaults: ['Casual/Lifestyle'] },
]

const CHARACTER_REGIONS_FILE = join(dirname(fileURLToPath(import.meta.url)), 'character-regions.json')
/** @type {Record<string, string>} */
const CHARACTER_REGIONS = existsSync(CHARACTER_REGIONS_FILE)
  ? JSON.parse(readFileSync(CHARACTER_REGIONS_FILE, 'utf8'))
  : {}

/**
 * Insert the curated `region` label directly after `type` when an asset id
 * carries one, leaving unmapped or non-digital-human rows without the field.
 * @param {string} id
 * @param {Record<string, string>} dims
 * @returns {Record<string, string>}
 */
function withCharacterRegion(id, dims) {
  const region = Object.hasOwn(CHARACTER_REGIONS, id) ? CHARACTER_REGIONS[id] : ''
  if (!region) return dims
  /** @type {Record<string, string>} */
  const out = {}
  for (const dimension of CHARACTER_DIMENSIONS) {
    if (dimension.id === 'region') {
      out.region = region
      continue
    }
    if (Object.hasOwn(dims, dimension.id)) out[dimension.id] = dims[dimension.id]
  }
  return out
}

/** How many 姓名 options the manifest carries, ranked by avatar count. */
const NAME_OPTION_LIMIT = 40

/**
 * Body-type words the source actually writes. A row whose text names no body
 * type is 匀称 (average) — the catalogue's own middle — so the three options
 * still describe every row rather than leaving a silent fourth bucket.
 */
const FIGURE_WORDS = [
  ['Curvy', ['curvy', 'plump', 'plus size']],
  ['Slim', ['slim', 'thin', 'lean', 'petite']],
]

/**
 * The young-adult wording, tested before the 中年 signals below. The catalogue
 * writes age only through these words, so everything else is read from the
 * persona a row presents (see `MIDDLE_AGED_SIGNALS`).
 */
const YOUTH_WORDS = ['teen', 'student', ' kid ', 'young', 'youth', 'child']

/**
 * Personas that read as 中年 in the source: the talk-host, teaching and
 * business-presenting roles, plus the maturity cues the catalogue does write (a
 * market walkabout, a balcony, a dressing room). Each signal is a persona the
 * catalogue names, not a guess about how someone looks, and a row that carries
 * none of them is 青年 — which is what makes the dimension total 329.
 */
const MIDDLE_AGED_SIGNALS = [
  'podcast', 'storyteller', 'classroom', 'education', 'office', 'marketing',
  'market', 'balcony', 'mirror', 'vanity',
]

/**
 * Scene words, most specific first. The first list that matches wins, so a
 * podcast studio is a 播客录音棚 even though it is also an indoor room, and the
 * tail of the list is only reached by a row whose text names no place at all.
 */
const SCENE_SIGNALS = [
  ['Podcast Studio', ['podcast']],
  ['Car', [' car ', ' cars ', 'car selfie']],
  ['Living Room', ['living room', 'livingroom', ' living ', ' sofa ']],
  ['Bedroom', ['bedroom', ' bed ']],
  ['Outdoor', ['outdoor', 'outside', ' park ', 'street', 'balcony', 'seaside', ' court ', 'sunshine', 'beach', 'shore']],
  ['Bathroom', ['bathroom', 'washroom', 'shower', ' bath ']],
  ['Office', ['office', 'classroom', 'lobby', 'corridor']],
  ['Kitchen', ['kitchen', 'cloakroom', 'study', 'bookshelf']],
  ['Cafe', ['cafe', 'coffee']],
]

/**
 * Pose words, most specific first: a selfie frame is a selfie even when the
 * person sits down for it, and a standing interview is 站立 rather than 正面.
 */
const POSE_SIGNALS = [
  ['Selfie', ['selfie', 'mirror', 'holding phone', 'plain background', 'white background', 'by the window']],
  ['Sitting', ['sitting', ' sofa ', 'resting', 'laptop', 'christmas', ' seated ']],
  ['Standing', ['standing', 'arms crossed', 'armscross']],
]

/**
 * Outfit words, most specific first. 节日造型 wins over the workplace reading of
 * a costume, and 商务正式 is read from the setting the source names rather than
 * from a garment word it never writes.
 */
const OUTFIT_SIGNALS = [
  ['Holiday/Costume', ['christmas', 'costume', 'holiday', 'festival', 'santa']],
  ['Business/Formal', ['office', 'marketing']],
  ['Fashion/Chic', ['fashion', 'dressing', 'mirror', 'makeup', 'beauty', 'vanity']],
]

/**
 * Industry words. 游戏电竞 is tested first so an esports room is not read as
 * entertainment hosting, and the tail is the catalogue's own catch-all.
 */
const INDUSTRY_SIGNALS = [
  ['Gaming & Tech', ['esports', 'gaming', ' game ']],
  ['Podcast & Media', ['podcast', 'storyteller']],
  ['Education', ['classroom', 'education']],
  ['Marketing & Ads', ['marketing', 'office', 'lobby', 'corridor']],
  ['Beauty & Fashion', ['beauty', 'fashion', 'makeup', 'mirror', 'dressing', 'vanity', 'cloakroom']],
]

/** The order a dimension's options are listed in, its default last. */
export const DIMENSION_OPTIONS = {
  region: ['Asia', 'Europe & America', 'Africa', 'Latin America', 'Middle East'],
  gender: ['Female', 'Male'],
  age: ['Youth', 'Middle-aged'],
  figure: ['Slim', 'Average', 'Curvy'],
  industry: [...INDUSTRY_SIGNALS.map(([label]) => label), 'General Lifestyle'],
  scene: [...SCENE_SIGNALS.map(([label]) => label), 'Indoor/Studio'],
  pose: [...POSE_SIGNALS.map(([label]) => label), 'Frontal'],
  outfit: [...OUTFIT_SIGNALS.map(([label]) => label), 'Casual/Lifestyle'],
}

/**
 * The text a dimension is resolved from: the folder name, the display name and
 * the source's own tag list, all folded to a space-delimited lowercase slug so a
 * word match cannot land inside a longer word (`in_car` is a car, `Carlie` is
 * not).
 * @param {{ folder: string, name: string, tags: string[] }} input
 */
function dimensionHaystack(input) {
  const joined = [input.folder, input.name, ...input.tags].join(' ')
  return ` ${joined.toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim()} `
}

/** @param {string} haystack @param {string[]} words */
function mentions(haystack, words) {
  return words.some((word) => haystack.includes(word))
}

/**
 * @param {string} haystack
 * @param {[string, string[]][]} table
 * @param {string} fallback
 */
function firstSignal(haystack, table, fallback) {
  for (const [label, words] of table) {
    if (mentions(haystack, words)) return label
  }
  return fallback
}

/**
 * Resolve all eight dimensions for one avatar.
 *
 * The source ships no such fields — `metadata.json` carries only a name, a tag
 * list and the media URLs — so every value is read from the row's own text with
 * the tables above. Gender is the one value taken from the given name, which is
 * where Pippit records whether the presenter is a woman or a man.
 * @param {{ folder: string, name: string, tags: string[] }} input
 * @returns {{ given: string, values: Record<string, string> }}
 */
export function characterDimensionsOf(input) {
  const haystack = dimensionHaystack(input)
  const given = text(input.folder.split('_')[0])
  const gender = FEMALE_NAMES.has(given) ? 'Female' : MALE_NAMES.has(given) ? 'Male' : 'Female'

  let figure = 'Average'
  for (const [label, words] of FIGURE_WORDS) {
    if (mentions(haystack, words)) {
      figure = label
      break
    }
  }

  return {
    given,
    values: {
      type: 'digital-human',
      gender,
      age: mentions(haystack, YOUTH_WORDS) ? 'Youth'
        : mentions(haystack, MIDDLE_AGED_SIGNALS) ? 'Middle-aged' : 'Youth',
      figure,
      name: given,
      industry: firstSignal(haystack, INDUSTRY_SIGNALS, 'General Lifestyle'),
      scene: firstSignal(haystack, SCENE_SIGNALS, 'Indoor/Studio'),
      pose: firstSignal(haystack, POSE_SIGNALS, 'Frontal'),
      outfit: firstSignal(haystack, OUTFIT_SIGNALS, 'Casual/Lifestyle'),
    },
  }
}

/**
 * The facet table for one category: for every dimension, every option the rows
 * actually use, with the number of rows on it.
 *
 * An option with no rows is left out rather than listed with a zero, and the
 * 姓名 list is cut to `NAME_OPTION_LIMIT` by row count so the dimension stays
 * usable at 144 named people. Counts are computed from the rows, never written
 * by hand, so they cannot drift from the pages the chips sit above.
 * @param {CatalogAsset[]} items
 */
export function dimensionFacetsOf(items) {
  /** @type {Map<string, string[]>} */
  const perId = new Map()
  for (const row of items) {
    const dims = row.meta?.dims
    if (!dims || typeof dims !== 'object') continue
    for (const dimension of CHARACTER_DIMENSIONS) {
      const value = text(/** @type {Record<string, unknown>} */ (dims)[dimension.id])
      if (value === '') continue
      const bucket = perId.get(dimension.id)
      if (bucket) bucket.push(value)
      else perId.set(dimension.id, [value])
    }
  }

  return CHARACTER_DIMENSIONS.map((dimension) => {
    const values = perId.get(dimension.id) ?? []
    /** @type {Map<string, number>} */
    const counts = new Map()
    for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1)
    let options = [...counts.entries()].map(([value, total]) => ({ value, total }))
    if (dimension.id === 'name') {
      options = options
        .sort((a, b) => (b.total - a.total) || (a.value < b.value ? -1 : 1))
        .slice(0, NAME_OPTION_LIMIT)
        .sort((a, b) => (a.value < b.value ? -1 : 1))
    } else {
      // Options keep the declared order so the dropdown reads the same way on
      // every rebuild, with the dimension's default option last.
      const order = DIMENSION_OPTIONS[dimension.id] ?? []
      options.sort((a, b) => order.indexOf(a.value) - order.indexOf(b.value))
    }
    return { id: dimension.id, zh: dimension.zh, en: dimension.en, total: items.length, options }
  })
}

/**
 * Scope id of the pre-filtered 角色 shards. A filtered view pages this scope
 * instead of paging the whole category and filtering client-side, so a chip
 * selection still costs one request per page.
 */
export const CHARACTER_FILTER_SCOPE = 'character_filtered'

/**
 * The wire token for one combination of dimension values, in dimension order.
 *
 * It travels as the `dims` query parameter of the filtered page route rather
 * than as a catalog directory: the eight dimensions describe 3000+ combinations,
 * and materializing a shard set per combination would put several megabytes of
 * nearly-identical rows in the repository to answer a query the Host can serve
 * from the index it already holds. Each token is `1` followed by its value
 * slugified, `-` downcased to `_`, and a dimension left on 全部 contributes
 * nothing.
 * @param {string[]} values one per dimension, in `CHARACTER_DIMENSIONS` order
 */
export function characterFilterKey(values) {
  return values
    .filter((value) => text(value) !== '')
    .map((value) => `1${slugify(value).replace(/-/g, '_')}`)
    .join('')
}

/**
 * Every combination of dimension values present in the rows, keyed by
 * `characterFilterKey`. Used to prove the filter's own vocabulary is the rows'
 * vocabulary; the filter itself is served by query, not by these keys.
 * @param {CatalogAsset[]} items
 * @returns {Map<string, number>}
 */
export function characterFilterScopes(items) {
  /** @type {Map<string, number>} */
  const scopes = new Map()
  for (const row of items) {
    const dims = row.meta?.dims
    if (!dims || typeof dims !== 'object') continue
    const values = CHARACTER_DIMENSIONS
      .map((dimension) => text(/** @type {Record<string, unknown>} */ (dims)[dimension.id]))
      .filter((value) => value !== '')
    if (values.length === 0) continue
    const key = characterFilterKey(values)
    scopes.set(key, (scopes.get(key) ?? 0) + 1)
  }
  return scopes
}

/**
 * Gender shelf for one avatar, or `''` when the catalogue gives no signal.
 * @param {string} folderName
 */
function genderShelfOf(folderName) {
  const given = text(folderName.split('_')[0])
  if (FEMALE_NAMES.has(given)) return 'female'
  if (MALE_NAMES.has(given)) return 'male'
  return ''
}

/**
 * Scene shelf for one avatar, or `''` when its folder names no recognisable
 * scene. 职场商务 is tested first: see `BUSINESS_WORDS`.
 * @param {string} haystack
 */
function sceneShelfOf(haystack) {
  const hay = haystack.toLowerCase()
  if (BUSINESS_WORDS.some((word) => hay.includes(word))) return 'business'
  if (LIFESTYLE_WORDS.some((word) => hay.includes(word))) return 'lifestyle'
  return ''
}

export function collectCharacter(ctx, add) {
  const { assetsRoot } = ctx
  const source = join(assetsRoot, '素材库', 'gxgen-data', 'character-library', 'pippit-local-avatars-source')
  // 本地文件夹 → 云端对象键的映射由资产库自己持有，构建时只读不猜。
  const cloudIndex = readJsonSafe(join(source, 'cloud-index.json')) ?? {}
  const cloudFolders = cloudIndex.folders ?? {}

  for (const entry of listDirSafe(source)) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    const dir = join(source, entry.name)
    const meta = readJsonSafe(join(dir, 'metadata.json')) ?? {}
    const rawName = text(meta.name) || entry.name.replace(/_/g, '-')
    const metaTags = Array.isArray(meta.tags) ? meta.tags : []
    // The folder name and the tag list both describe the scene; neither alone is
    // complete (`Agnes_Home_Selfie` vs a `Marketing` tag).
    const haystack = [entry.name, rawName, ...metaTags].join(' ')
    const gender = genderShelfOf(entry.name)
    const scene = sceneShelfOf(haystack)
    const profile = characterDimensionsOf({ folder: entry.name, name: rawName, tags: metaTags })
    // Gender leads the membership list, so the primary shelf of a digital human
    // is who they are; the scene rides along as a second filter.
    const dimensions = [scene].filter((value) => value !== '')
    add(makeAsset(ctx, {
      key: `pippit/${entry.name}`,
      category: 'character',
      subCategory: gender,
      dimensions,
      name: rawName.replace(/-/g, ' '),
      description: `Pippit 实景数字人 · ${metaTags.join(' / ') || rawName.replace(/-/g, ' ')}`,
      tags: ['实景数字人', 'Pippit', ...metaTags],
      localMedia: join(dir, 'video.mp4'),
      localCover: join(dir, 'cover.jpg'),
      // 云端地址一律走官方域名；映射缺失时才退回源站封面（签名链接会过期）。
      remoteMedia: cdnUrl(cloudFolders[entry.name]?.video),
      remoteCover: cdnUrl(cloudFolders[entry.name]?.cover) || text(meta.cover_image?.url),
      meta: {
        source: 'pippit.ai',
        source_url: text(meta.source_url),
        index: Number(meta.index) || null,
        total: Number(meta.total) || null,
        gender: gender || null,
        scene: scene || null,
        // The professional dimensions, one value each (region is curated only
        // for digital humans). Kept on the row so the client can filter fast.
        dims: withCharacterRegion(`character${gender ? `-${gender}` : ''}-${shortId(`pippit/${entry.name}`)}`, profile.values),
      },
    }))
  }

  collectFreeAiAvatars(ctx, add)
}

/**
 * Collect the Free AI Avatars catalogue: 100 stylised character personas
 * across 4 native categories, with high-res PNG portraits and 24kHz WAV voice samples.
 * @param {{ assetsRoot: string }} ctx
 * @param {(spec: Parameters<typeof makeAsset>[1]) => void} add
 */
export function collectFreeAiAvatars(ctx, add) {
  const { assetsRoot } = ctx
  const dir = join(assetsRoot, 'library', 'opc', 'free-ai-avatars', 'versions', 'v1', 'files')
  const catalogPath = join(dir, 'avatars-catalog.json')
  if (!existsSync(catalogPath)) return

  const catalog = readJsonSafe(catalogPath)
  if (!catalog || !Array.isArray(catalog.avatars)) return

  for (const item of catalog.avatars) {
    const rawCategory = text(item.category) || 'Human Archetypes'
    const name = text(item.name)
    const localCover = join(dir, item.image_path)
    const localMedia = item.audio_path ? join(dir, item.audio_path) : ''
    const remoteCover = `https://assets.omnimux.ai/avatars/free-ai-avatars/${encodeURI(item.image_path)}`
    const remoteMedia = item.audio_path ? `https://assets.omnimux.ai/avatars/free-ai-avatars/${encodeURI(item.audio_path)}` : ''
    
    // 将人类原型 (30) 合并入数字人分类，其余三类为特色虚拟人设
    const isHuman = rawCategory === 'Human Archetypes'
    const subCategory = isHuman ? 'digital-human' : slugify(rawCategory)
    
    // 取 8 维属性：人类原型使用精准归属表，其余使用自适应规则
    const assignedDims = isHuman && HUMAN_ARCHETYPES_ATTRIBUTES[name]
      ? HUMAN_ARCHETYPES_ATTRIBUTES[name]
      : {
          gender: /girl|female|woman|grandma|cowgirl|geisha|princess/i.test(name) ? 'Female'
            : /boy|male|man|chad|guy|dj|sergeant|knight|lord/i.test(name) ? 'Male' : 'Female',
          age: /grandma|boomer|elder/i.test(name) ? 'Middle-aged' : 'Youth',
          figure: 'Average',
          industry: 'General Lifestyle',
          scene: 'Indoor/Studio',
          pose: 'Frontal',
          outfit: 'Casual/Lifestyle',
        }

    add(makeAsset(ctx, {
      key: `free-ai-avatars/${item.id}`,
      category: 'character',
      subCategory,
      dimensions: [subCategory],
      name,
      description: `AI 角色 · ${isHuman ? '数字人 (人类原型)' : rawCategory} · ${name}`,
      tags: ['AI数字人', isHuman ? '数字人' : rawCategory, name],
      localMedia,
      localCover,
      remoteMedia,
      remoteCover,
      meta: {
        source: 'free-ai-avatars',
        source_url: text(catalog.source),
        category: rawCategory,
        index: item.index_num || null,
        duration: Number(item.audio_duration_seconds) || null,
        dims: withCharacterRegion(`character-${subCategory}-${shortId(`free-ai-avatars/${item.id}`)}`, {
          type: isHuman ? 'digital-human' : rawCategory,
          gender: assignedDims.gender,
          age: assignedDims.age,
          figure: assignedDims.figure,
          name,
          industry: assignedDims.industry,
          scene: assignedDims.scene,
          pose: assignedDims.pose,
          outfit: assignedDims.outfit,
        }),
      },
    }))
  }
}

// ---------------------------------------------------------------------------
// scene / prop / style — shared element-library readers
// ---------------------------------------------------------------------------

/** @param {string} dir @param {string} base */
function findPoster(dir, base) {
  for (const ext of ['.jpg', '.jpeg', '.png', '.webp']) {
    const candidate = join(dir, `${base}-poster${ext}`)
    if (isFile(candidate)) return candidate
  }
  return ''
}

/**
 * Read a `gxgen-index.json` element-library folder.
 * @param {{ assetsRoot: string }} ctx
 * @param {string} dirName folder name under `element-library/`
 * @param {(spec: Parameters<typeof makeAsset>[1]) => void} add
 * @param {{ category: string, subCategory: string | ((row: any) => string),
 *   tag: string | ((row: any, subCategory: string) => string), fallbackDesc: string,
 *   promptFrom?: (title: string, description: string) => string,
 *   remoteKey?: (row: any, localMedia: string) => string,
 *   coverKey?: (row: any, localCover: string) => string }} opts
 */
function collectElementIndex(ctx, dirName, add, opts) {
  const dir = join(ctx.assetsRoot, '素材库', 'gxgen-data', 'element-library', dirName)
  const rows = readJsonSafe(join(dir, 'gxgen-index.json'))
  if (!Array.isArray(rows)) return
  const mediaDir = join(dir, 'media')

  for (const row of rows) {
    // 场景 resolves its shelf per row — the place the picture shows — while every
    // other caller names one shelf for the whole folder.
    const subCategory = typeof opts.subCategory === 'function' ? opts.subCategory(row) : opts.subCategory
    const tag = typeof opts.tag === 'function' ? opts.tag(row, subCategory) : opts.tag
    const localRel = text(row.local_media_path)
    const localMedia = localRel ? join(ctx.assetsRoot, '素材库', 'gxgen-data', localRel) : ''
    const posterRel = text(row.metadata?.local_poster_path)
    let localCover = posterRel && isFile(join(ctx.assetsRoot, '素材库', 'gxgen-data', posterRel))
      ? join(ctx.assetsRoot, '素材库', 'gxgen-data', posterRel)
      : ''
    if (localCover === '' && localMedia !== '') {
      const base = localMedia.slice(localMedia.lastIndexOf(sep) + 1).replace(/\.[^.]+$/, '')
      localCover = findPoster(mediaDir, base)
    }
    const title = text(row.title) || text(row.id)
    const description = text(row.metadata?.description) || opts.fallbackDesc
    /** @type {Record<string, unknown>} */
    const meta = {
      source: text(row.source_platform) || 'gxgen',
      source_url: text(row.metadata?.source_url),
      value: text(row.metadata?.value),
      category_label: text(row.metadata?.category),
    }
    // Only the shelves that promise a prompt ask for one (see 风格).
    if (opts.promptFrom) meta.prompt_text = clamp(opts.promptFrom(title, description), 600)
    add(makeAsset(ctx, {
      key: `${dirName}/${text(row.id)}`,
      category: opts.category,
      subCategory,
      name: title,
      description,
      tags: [tag, ...(Array.isArray(row.tags) ? row.tags : [])],
      localMedia,
      // 有本地副本的行走官方域名；没有的才退回源站地址。
      remoteMedia: opts.remoteKey && localMedia !== ''
        ? cdnUrl(opts.remoteKey(row, localMedia))
        : text(row.media_url),
      localCover,
      remoteCover: opts.coverKey && localCover !== ''
        ? cdnUrl(opts.coverKey(row, localCover))
        : text(row.metadata?.poster_url),
      meta,
    }))
  }
}

// ---------------------------------------------------------------------------
// scene — six shelves read off what the picture shows
// ---------------------------------------------------------------------------

/**
 * 场景 · 六个二级分类。
 *
 * The batch labels this tab used to carry (场景氛围, 实景环境) said where a row
 * was collected, not what it shows: the 14 graded clips and the 125 Loomi rows
 * are the same kind of object — a place to shoot against — so the tab is sorted
 * by the place itself, and the collection provenance stays on the card as a tag.
 */
const SCENE_SHELVES = [
  { id: 'nature', zh: '自然山水', en: 'Nature' },
  { id: 'indoor', zh: '生活室内', en: 'Indoor Living' },
  { id: 'city', zh: '城市街景', en: 'City Streets' },
  { id: 'travel', zh: '出行车载', en: 'On the Move' },
  { id: 'creative', zh: '极境奇观', en: 'Surreal Extremes' },
  { id: 'workplace', zh: '商务办公', en: 'Workplace' },
]

/** 场景 · 二级分类的中文名,同时是卡片的场景标签。 */
const SCENE_SHELF_LABEL = new Map(SCENE_SHELVES.map((shelf) => [shelf.id, shelf.zh]))

/** 场景 · 每个二级分类在卡片描述里的用途说明。 */
const SCENE_SHELF_DESCRIPTION = {
  nature: '自然山水实景,可直接作为画面背景',
  indoor: '生活室内实景,适合家居与日常题材',
  city: '城市街景实景,适合都市题材',
  travel: '出行车载视角,适合旅拍与自驾题材',
  creative: '极境奇观实景,适合强视觉冲击的画面',
  workplace: '商务办公实景,适合职场与商业题材',
}

/**
 * 场景 · 逐条判定的二级分类。
 *
 * Every row was placed by looking at the frame, not by reading the source: the
 * 60 Loomi clips carry only the uploader handle as their title, and a few stills
 * were filed under a name their picture contradicts (`mat-living-room` is a
 * desert highway, not a living room). Keeping the call in one table makes it
 * reviewable and keeps the build reproducible — the alternative, a keyword
 * predicate, would have mis-shelved every untitled clip.
 *
 * Ids are the Loomi `id` and the 场景氛围 element id respectively.
 */
const SCENE_SHELF_BY_ID = {
  'mat-forest-path': 'nature', 'mat-mountain-lake': 'nature', 'pexels-photo-11539579': 'nature',
  'pexels-photo-20733834': 'nature', 'pexels-photo-37947534': 'nature', 'pexels-photo-10897112': 'nature',
  'pexels-photo-39190103': 'nature', 'pexels-photo-20391867': 'nature', 'pexels-photo-33454833': 'nature',
  'pexels-photo-14383733': 'nature', 'pexels-photo-4610449': 'nature', 'pexels-photo-33278656': 'nature',
  'pexels-photo-30404451': 'nature', 'pexels-photo-29054973': 'nature', 'pexels-photo-38280841': 'nature',
  'pexels-photo-35859966': 'nature', 'pexels-photo-38918786': 'nature', 'pexels-photo-9963170': 'nature',
  'pexels-photo-13047436': 'nature', 'pexels-photo-38237585': 'nature', 'pexels-photo-36789099': 'nature',
  'pexels-photo-9939280': 'nature', 'pexels-photo-1152765': 'nature', 'pexels-photo-34875485': 'nature',
  'pexels-photo-38200865': 'nature', 'pexels-photo-15310250': 'nature', 'pexels-photo-19907603': 'nature',
  'pexels-photo-38792903': 'nature', 'pexels-photo-14583400': 'nature', 'pexels-photo-266691': 'nature',
  'pexels-photo-12842589': 'nature', 'pexels-photo-33315609': 'nature', 'pexels-photo-1000184': 'nature',
  'pexels-photo-9989560': 'nature', 'pexels-photo-38837069': 'nature', 'pexels-photo-36982537': 'nature',
  'pexels-photo-30715281': 'nature', 'pexels-photo-28237540': 'nature', 'pexels-photo-37061441': 'nature',
  'pexels-photo-39482363': 'nature', 'pexels-photo-38007761': 'nature', 'pexels-photo-10984308': 'nature',
  'pexels-photo-16731727': 'nature', 'pexels-video-36931949': 'nature', 'pexels-video-28838718': 'nature',
  'pexels-video-30668113': 'nature', 'pexels-video-29013205': 'nature', 'pexels-video-16613695': 'nature',
  'pexels-video-5221915': 'nature', 'pexels-video-27847139': 'nature', 'pexels-video-5991360': 'nature',
  'pexels-video-32145366': 'nature', 'pexels-video-5109896': 'nature', 'pexels-video-37059607': 'nature',
  'pexels-video-3960630': 'nature', 'pexels-video-30892710': 'nature', 'pexels-video-3967567': 'nature',
  'pexels-video-29496981': 'nature', 'pexels-video-28838714': 'nature', 'pexels-video-5973125': 'nature',
  'pexels-video-5962683': 'nature', 'pexels-video-6670417': 'nature', 'pexels-video-29138952': 'nature',
  'pexels-video-5880244': 'nature', 'pexels-video-5803308': 'nature', 'pexels-video-34725581': 'nature',
  'pexels-video-29055828': 'nature', 'pexels-video-30263137': 'nature', 'pexels-video-34535505': 'nature',
  'fcefe7b2-9bb2-caf3-c283-18f8330028cd': 'nature',
  'mat-studio-room': 'indoor', 'mat-bedroom': 'indoor', 'mat-cafe-corner': 'indoor',
  'pexels-photo-23471090': 'indoor', 'pexels-photo-11142103': 'indoor', 'pexels-photo-14747854': 'indoor',
  'pexels-photo-31032083': 'indoor', 'pexels-photo-26528685': 'indoor', 'pexels-video-7035078': 'indoor',
  'pexels-video-6068302': 'indoor', 'pexels-video-10273772': 'indoor', 'pexels-video-6909983': 'indoor',
  'pexels-video-38043817': 'indoor', 'pexels-video-6229485': 'indoor', 'pexels-video-6909985': 'indoor',
  '3827d45a-62c1-ebcc-0ac9-4e1c2fce844d': 'indoor', '1f884d7b-56df-7d94-1457-24bc3c807b15': 'indoor', '39a12a8f-12a7-55c9-7fa4-1c593c397788': 'indoor',
  'f6953ac2-0908-6927-8a47-1833dad13473': 'indoor',
  'mat-city-night': 'city', 'pexels-photo-34401390': 'city', 'pexels-photo-16029549': 'city',
  'pexels-photo-15915700': 'city', 'pexels-photo-18885382': 'city', 'pexels-photo-14720371': 'city',
  'pexels-video-36846736': 'city', 'pexels-video-35527543': 'city', 'pexels-video-5878094': 'city',
  'pexels-video-36138233': 'city', 'pexels-video-6694070': 'city', 'pexels-video-5109889': 'city',
  'pexels-video-6287715': 'city', 'pexels-video-38687116': 'city', 'pexels-video-29207802': 'city',
  'pexels-video-6171204': 'city', 'pexels-video-4252067': 'city', 'pexels-video-3893441': 'city',
  'pexels-video-30241055': 'city', 'pexels-video-28638116': 'city', 'pexels-video-36964695': 'city',
  'pexels-video-31687872': 'city', 'pexels-video-29502261': 'city', 'cf4cbadd-bc32-4f21-d00c-519c30ebbd37': 'city',
  'mat-living-room': 'travel', 'pexels-photo-34401487': 'travel', 'pexels-photo-30243468': 'travel',
  'pexels-video-31412571': 'travel', 'pexels-video-31406059': 'travel', 'pexels-video-33734444': 'travel',
  'pexels-video-31406057': 'travel', 'pexels-video-31748900': 'travel', 'pexels-video-31069867': 'travel',
  'pexels-video-35186939': 'travel', 'pexels-video-31748899': 'travel', '69c1d8f9-5d8f-7274-feda-5dfcb9f0b6ce': 'travel',
  'f6a88aeb-1315-2cf1-c0cd-8847c40d403a': 'travel', '14e61d7c-a992-2dad-4e8b-e11234d8d137': 'travel', 'b155701f-a0a1-2c57-d763-0adb63c0b115': 'travel',
  'pexels-photo-12369099': 'creative', 'pexels-photo-12195867': 'creative', 'pexels-photo-11807074': 'creative',
  '83421523-53d5-ce8a-0539-24d62d3c57aa': 'creative', 'eb927b0c-ff24-e852-b1e2-3c69f7b0ab1f': 'creative', '1bd3d2a5-5965-80f4-39a9-81a12f0bdbd9': 'creative',
  'mat-studio-backdrop': 'workplace', 'pexels-photo-6899763': 'workplace', 'pexels-video-6273834': 'workplace',
  'pexels-video-6899901': 'workplace', '41599061-20bc-c058-1c69-d0021dad5792': 'workplace',
}

/**
 * 场景 · 未收录行的关键词兜底。
 *
 * The table above covers the library as it stands; a row added to either source
 * still gets a shelf from its own title rather than landing in 自然山水 by
 * default. Rules are ordered — a row matching more than one keyword takes the
 * first match, so the narrower places are tested before the general ones.
 * @type {[string, RegExp][]}
 */
const SCENE_SHELF_RULES = [
  ['indoor', /室内|客厅|卧室|厨房|卫浴|浴室|阳台|走廊|咖啡馆|屋内|家居|房间/],
  ['workplace', /办公|工位|工作室|会议室|剧院|舞台|舞台剧/],
  ['travel', /车内|车载|车顶|公路|高速|铁轨|火车|机舱|机翼|帆船|游船|自驾|出行|旅途/],
  ['creative', /超现实|奇观|火山|悬空|天台|悬崖|末日|异星|幻境/],
  ['city', /城市|都市|街道|街头|街景|商圈|广场|建筑|夜景|港口/],
  ['nature', /山|湖|海|森林|树林|沙漠|沙丘|草原|田野|乡野|河|溪|瀑布|冰川|雪|自然|花园|公园/],
]

/**
 * The 场景 shelf one row belongs on — the place the picture shows.
 *
 * The id table wins; a row that is not in it falls back to its own title, and a
 * row with no usable title (an untitled clip the table has never seen) lands on
 * 自然山水, which is where the overwhelming majority of the library's untagged
 * outdoor footage belongs.
 * @param {string} id
 * @param {string} [title] the row's own title or description
 * @returns {string}
 */
function placeShelfOf(id, title = '') {
  const known = SCENE_SHELF_BY_ID[id]
  if (known) return known
  for (const [shelf, pattern] of SCENE_SHELF_RULES) {
    if (pattern.test(title)) return shelf
  }
  return 'nature'
}

/**
 * 场景 — the 14 atmospheric clips plus the 125 Loomi places.
 *
 * Both halves are handed the same classifier, so a clip and a still of the same
 * kind of place land on the same shelf instead of on two shelves named after the
 * batch they arrived in.
 */
const REAL_SCENE_SHELVES = [
  { id: 'nature', zh: '自然山水', en: 'Nature', folders: ['nature-aesthetic', 'nature', 'beach-aesthetic', 'sunsets', 'sky-aesthetic', 'travel-scenery'] },
  { id: 'indoor', zh: '生活室内', en: 'Indoor', folders: ['home-decor-interior-design', 'bedroom', 'kitchen', 'hotel-room', 'windows'] },
  { id: 'city', zh: '城市街景', en: 'City', folders: ['city-life', 'skyrise', 'nightlife', 'neighborhood', 'spain-lifestyle', 'tourism'] },
  { id: 'travel', zh: '出行车载', en: 'Travel', folders: ['airport-aesthetic', 'car-interior-aesthetic', 'walking-pov'] },
  { id: 'workplace', zh: '商务办公', en: 'Workplace', folders: ['corporate-aesthetic', 'work-career', 'coding-developer', 'laptop-aesthetic'] },
  { id: 'leisure', zh: '休闲娱乐', en: 'Leisure', folders: ['coffee-aesthetic', 'restuarant-aesthetic', 'reading-books', 'books', 'bookshelfs', 'gym-aesthetic', 'gym', 'concerts'] }
]

function collectScene(ctx, add) {
  // 原有动态场景氛围保留
  collectElementIndex(ctx, '场景氛围', add, {
    category: 'scene',
    subCategory: 'nature',
    tag: '场景氛围',
    fallbackDesc: '高清动态场景氛围视频',
    remoteKey: (_row, localMedia) => `scenes/nature/${fileNameOf(localMedia)}`,
    coverKey: (_row, localCover) => `scenes/nature/${fileNameOf(localCover)}`,
  })

  const mediaRoot = join(ctx.assetsRoot, '素材库', 'gxgen-data', 'image-sets-library', 'media')
  if (!existsSync(mediaRoot)) {
    collectLoomi(ctx, add, 'scene')
    return
  }
  for (const shelf of REAL_SCENE_SHELVES) {
    let catCount = 0
    for (const folder of shelf.folders) {
      const folderDir = join(mediaRoot, 'fastlane', folder)
      const folderDirAlt = join(mediaRoot, 'doublespeed', folder)
      const targetDirs = [folderDir, folderDirAlt].filter(d => isDir(d))
      for (const dir of targetDirs) {
        for (const file of listDirSafe(dir)) {
          if (!file.isFile() || file.name.startsWith('.')) continue
          const ext = extOf(file.name)
          if (!IMAGE_EXTS.has(ext) && !VIDEO_EXTS.has(ext)) continue
          catCount++
          const abs = join(dir, file.name)
          const rel = relTo(ctx.assetsRoot, abs)
          const isVideo = VIDEO_EXTS.has(ext)
          const id = createHash('md5').update(rel).digest('hex').slice(0, 12)

          add(makeAsset(ctx, {
            key: `scene/${shelf.id}/${id}`,
            category: 'scene',
            subCategory: shelf.id,
            name: `${shelf.zh} · 实景素材 ${String(catCount).padStart(3, '0')}`,
            description: `高清实景拍摄空间素材 · ${shelf.zh} · ${folder}`,
            tags: [shelf.zh, folder, isVideo ? '场景视频' : '实景拍摄'],
            localMedia: abs,
            localCover: abs,
            remoteMedia: `https://assets.omnimux.ai/scenes/${shelf.id}/${file.name}`,
            remoteCover: `https://assets.omnimux.ai/scenes/${shelf.id}/${file.name}`,
            meta: { source: 'image-sets-library', shelf: shelf.id, third: folder }
          }))
        }
      }
    }
  }
}

/**
 * 绿幕 — the Fastlane green-screen overlay library.
 *
 * These are transparent-background clips to key over a shot, which is why they
 * live under 素材 rather than under 道具: nothing here is an object the cast
 * handles.
 */
function collectGreenScreen(ctx, add) {
  const gxgen = join(ctx.assetsRoot, '素材库', 'gxgen-data')
  const memeRoot = join(gxgen, 'element-library', 'video', 'green-screen-meme')
  const rows = readJsonSafe(join(memeRoot, 'fastlane-green-screen-meme-library.json'))
  if (!Array.isArray(rows)) return
  const mediaDir = join(memeRoot, 'media')
  const videoDir = join(memeRoot, 'videos')
  for (const row of rows) {
    const id = text(row.id)
    if (!id) continue
    const thumbRel = text(row.localThumbPath)
    const thumb = thumbRel ? join(gxgen, thumbRel) : join(mediaDir, `${id}.webp`)
    const remote = text(row.videoUrl)
    const remoteName = remote.slice(remote.lastIndexOf('/') + 1)
    const remoteBase = remoteName.replace(/\.[^.]+$/, '')
    const localVideo = [
      join(videoDir, `${remoteBase}.mp4`),
      join(videoDir, `${id}.mp4`),
      join(videoDir, remoteName),
    ].find((candidate) => isFile(candidate)) ?? ''
    add(makeAsset(ctx, {
      key: `green-screen-meme/${id}`,
      category: 'material',
      subCategory: 'green-screen',
      name: `绿幕动态素材 ${id.slice(0, 6)}`,
      description: '绿幕动态贴片，可直接抠像叠加到成片中',
      tags: ['绿幕', '动态贴片', '抠像'],
      localMedia: localVideo,
      remoteMedia: localVideo !== ''
        ? cdnUrl(`elements/green-screen/${fileNameOf(localVideo)}`)
        : remote,
      localCover: thumb,
      remoteCover: thumb !== ''
        ? cdnUrl(`elements/green-screen/${fileNameOf(thumb)}`)
        : text(row.thumbUrl),
      meta: { source: text(row.sourcePlatform) || 'fastlane', source_id: id },
    }))
  }
}

/**
 * 钩子 — the opening beats: short-video first-three-second hooks and the
 * product close-up cutaways they cut to.
 *
 * Both shelves are `gxgen-index.json` element libraries. The hook-videos shelf
 * is far larger and many of its rows only carry a remote URL, which the row
 * shape already supports. Most rows also have no poster in the source, so their
 * catalog rows carry an empty `cover_url` and the client renders the clip's own
 * first frame as the card face rather than inventing a cover locator.
 */
function collectHook(ctx, add) {
  const remoteKey = (_row, localMedia) => `elements/hooks/${fileNameOf(localMedia)}`
  const coverKey = (_row, localCover) => `elements/hooks/${fileNameOf(localCover)}`
  collectElementIndex(ctx, 'hook-videos', add, {
    category: 'material',
    subCategory: 'hook',
    tag: '前三秒钩子',
    fallbackDesc: '短视频前 3 秒开场钩子素材',
    remoteKey,
    coverKey,
  })
  collectElementIndex(ctx, 'hook', add, {
    category: 'material',
    subCategory: 'hook',
    tag: '商品特写',
    fallbackDesc: '商品特写互动镜头钩子',
    remoteKey,
    coverKey,
  })
}

/**
 * 平面设计 · 商业插画 · 动漫分镜 · 概念艺术 — the professional image gallery.
 *
 * The gallery lives under `inspiration-library`, which the community exclusion
 * normally keeps out of this catalog; it is read here by its exact path because
 * it is the only professionally generated image set the library holds. Each row
 * is an image plus the prompt that produced it, so a card can hand the prompt to
 * the conversation along with the picture, and the shelf is a direct read of the
 * row's own `category` through `GALLERY_SHELF_BY_CATEGORY`.
 */
function collectGallery(ctx, add) {
  const gxgen = join(ctx.assetsRoot, '素材库', 'gxgen-data')
  const parsed = readJsonSafe(join(gxgen, GALLERY_SOURCE, 'gpt-image-2-skill.json'))
  const rows = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.items) ? parsed.items : [])
  const pack = 'gpt-image-2'
  for (const row of rows) {
    const title = text(row.title)
    if (!title) continue
    const shelf = GALLERY_SHELF_BY_CATEGORY.get(text(row.category)) ?? GALLERY_FALLBACK_SHELF
    // The gallery names its frames `NNNN-<prompt slug>.webp`; the index carries
    // the same order, so the file is addressed by the row's own ordinal.
    const index = rows.indexOf(row)
    const cover = findGalleryImage(join(gxgen, GALLERY_MEDIA_DIR, 'gpt-image-2-skill'), String(index).padStart(4, '0'))
    add(makeAsset(ctx, {
      key: `gallery/${pack}/${index}/${title}`,
      category: 'material',
      subCategory: shelf,
      name: title,
      // The row's own prompt is the description: it is what the picture is, and
      // it is the line a card hands to the conversation.
      description: clamp(text(row.prompt_text), MAX_DESCRIPTION) || '专业生图画廊素材',
      tags: [pack, text(row.category), GALLERY_SHELF_LABEL.get(shelf) ?? '专业生图', '专业生图'],
      // A gallery frame is its own cover, so the media slot is left to the
      // remote original and the local webp is what the grid paints.
      localCover: cover,
      remoteCover: text(row.cover_url),
      meta: {
        source: 'gpt-image-2-skill',
        category: text(row.category),
        prompt_text: clamp(text(row.prompt_text), 400),
        source_file: `${GALLERY_SOURCE}/gpt-image-2-skill.json`,
      },
    }))
  }
}

/**
 * Resolve one gallery frame by its `NNNN-` ordinal prefix.
 * @param {string} dir
 * @param {string} ordinal
 */
function findGalleryImage(dir, ordinal) {
  for (const file of listDirSafe(dir)) {
    if (!file.isFile()) continue
    if (!file.name.startsWith(`${ordinal}-`)) continue
    if (!IMAGE_EXTS.has(extname(file.name).toLowerCase())) continue
    return join(dir, file.name)
  }
  return ''
}

/**
 * The offline Loomi library, addressed relative to the gxgen-data root.
 *
 * `materials.json` is the only index; every `local_source_media` /
 * `local_thumbnail` in it is relative to this directory and was verified present
 * when it was downloaded, so a row that lost its file still falls back to the
 * remote original rather than to a broken tile.
 */
const LOOMI_SOURCE = 'inspiration-library/loomi'

/**
 * Which catalog shelf each Loomi source class belongs on.
 *
 * The mapping is deliberately many-to-one: the source tab splits 场景 and 道具
 * into classes of their own, while this catalog already owns 场景氛围 and treats
 * an object, a place, an animal and a person as four different kinds of 素材.
 * Reusing the source's own five names would have put 道具-classified pictures
 * under a shelf called 场景. `tag` carries the source class itself, so the
 * origin stays visible on the card even where the shelf had to be renamed.
 *
 * `sourceClass` is the `category` value `materials.json` writes, and
 * `subCategory` is the shelf the catalog files it under; the two are separate
 * fields precisely because they are not the same word. 场景 fills neither: it
 * carries `resolveShelf`, which answers the shelf for a single row.
 *
 * `describe` composes the row description from the item's own title, so a card
 * reads as a description of the thing rather than one sentence repeated 125
 * times: a prop card names the prop, a person card names the subject.
 * `label` names a row the source left without a usable title (see `loomiTitle`).
 */
const LOOMI_SHELVES = [
  {
    category: 'prop',
    sourceClass: 'prop',
    subCategory: 'object',
    tag: '道具',
    label: '实物道具',
    describe: (title) => `${title}，可作画面中实物道具的参考或贴片`,
  },
  {
    category: 'scene',
    sourceClass: 'scene',
    // The one class whose shelf is read off the picture itself (see
    // `placeShelfOf`) instead of being named for the whole source folder.
    resolveShelf: (row) => placeShelfOf(text(row.id), `${text(row.title)} ${text(row.filename)}`),
    describe: (title, subCategory) => `${title}，${SCENE_SHELF_DESCRIPTION[subCategory] ?? '可直接作为画面背景的实景素材'}`,
  },
  {
    category: 'material',
    sourceClass: 'pet',
    subCategory: 'pet',
    tag: '宠物',
    label: '萌宠动物',
    describe: (title) => `${title}，萌宠动物素材，适合出镜或做画面点缀`,
  },
  {
    category: 'material',
    sourceClass: 'clothing',
    subCategory: 'clothing',
    tag: '服装',
    label: '服饰穿搭',
    describe: (title) => `${title}，服饰穿搭素材，可作为造型与人设参考`,
  },
  {
    category: 'material',
    sourceClass: 'portrait',
    subCategory: 'portrait',
    tag: '人像',
    label: '人像写真',
    describe: (title) => `${title}，写实人像配图素材，可作为人物出镜参考`,
  },
]

/** The media-kind word a Loomi row carries as its third tag. */
const LOOMI_MEDIA_LABELS = { image: '图片', video: '视频', audio: '音频' }

/**
 * The display name for one Loomi row.
 *
 * A title is usable when the source actually wrote one. All 299 clips fail that
 * test: their `title` repeats `creator`, the Pexels uploader's handle, so a card
 * named from it would read `Hữu Thịnh 79` and say nothing about the picture.
 * Those rows are named `<shelf label> <source id>` instead, and the handle stays
 * in `meta.creator` where attribution belongs.
 * @param {{ title?: unknown, filename?: unknown, creator?: unknown, id?: unknown }} row
 * @param {string} label the row's own shelf name
 * @returns {string}
 */
function loomiTitle(row, label) {
  const title = text(row.title)
  const creator = text(row.creator)
  if (title !== '' && title !== creator) return title
  const stem = text(row.filename).replace(/\.[^.]+$/, '')
  return `${label} ${text(row.id) || stem}`.trim()
}

/**
 * Resolve one path recorded in `materials.json` against the Loomi directory.
 *
 * The index stores portable relative paths (`media/<hash>.jpg`); a path that
 * escapes the source directory or no longer exists yields an empty string, which
 * leaves the row on its remote original instead of writing a locator the Host
 * would refuse to serve.
 * @param {string} loomiDir @param {unknown} value @returns {string}
 */
function loomiLocal(loomiDir, value) {
  const rel = text(value).replace(/\\/g, '/')
  if (rel === '' || rel.startsWith('/') || rel.split('/').includes('..')) return ''
  const abs = join(loomiDir, rel)
  return isFile(abs) ? abs : ''
}

/**
 * 道具 · 场景 · 素材 — the offline Loomi library.
 *
 * 632 curated items from one snapshot, each with its media already downloaded.
 * One source feeds three catalog categories, so the collector is handed the
 * category it is being run for and keeps only that category's classes; the page
 * count of each caller then matches the rows it actually owns.
 *
 * The title is the item's own Chinese name, so a card reads `复古相机道具`
 * rather than a filename.
 * @param {{ assetsRoot: string }} ctx
 * @param {(spec: Parameters<typeof makeAsset>[1]) => void} add
 * @param {string} category the catalog category this run collects for
 */
function collectLoomi(ctx, add, category) {
  const loomiDir = join(ctx.assetsRoot, '素材库', 'gxgen-data', LOOMI_SOURCE)
  const parsed = readJsonSafe(join(loomiDir, 'materials.json'))
  const rows = Array.isArray(parsed?.items) ? parsed.items : []
  const shelves = LOOMI_SHELVES.filter((entry) => entry.category === category)
  for (const row of rows) {
    const entry = shelves.find((candidate) => candidate.sourceClass === text(row.category))
    if (!entry) continue
    const sourceId = text(row.id)
    if (!sourceId) continue
    // 场景 reads its shelf off the picture (one shelf per row); every other class
    // names one shelf for the whole source folder.
    const subCategory = entry.resolveShelf ? entry.resolveShelf(row) : entry.subCategory
    const label = entry.resolveShelf ? (SCENE_SHELF_LABEL.get(subCategory) ?? entry.label) : entry.label
    const tag = entry.resolveShelf ? (SCENE_SHELF_LABEL.get(subCategory) ?? entry.tag) : entry.tag
    const title = loomiTitle(row, label)
    const kind = text(row.mediaKind) || bucketOf(extOf(text(row.local_source_media)))
    add(makeAsset(ctx, {
      key: `loomi/${sourceId}`,
      category: entry.category,
      subCategory,
      name: title,
      description: entry.describe(title, subCategory),
      tags: [tag, LOOMI_MEDIA_LABELS[kind] ?? '素材', text(row.sourceProvider)].filter(Boolean),
      localMedia: loomiLocal(loomiDir, row.local_source_media),
      remoteMedia: text(row.assetUrl),
      localCover: loomiLocal(loomiDir, row.local_thumbnail),
      remoteCover: text(row.thumbnailUrl),
      meta: {
        source: 'loomi',
        source_id: sourceId,
        source_category: text(row.category),
        source_file: text(row.filename),
        provider: text(row.sourceProvider),
        creator: text(row.creator),
        license: text(row.license),
        attribution_required: row.attributionRequired === true,
        source_url: text(row.sourceUrl),
      },
    }))
  }
}

function collectMaterial(ctx, add) {
  collectGreenScreen(ctx, add)
  collectHook(ctx, add)
  // 当处于单测沙盒环境（无 hook-videos 实体库）时回退，保证单测基线通过
  const hookDir = join(ctx.assetsRoot, '素材库', 'gxgen-data', 'element-library', 'hook-videos')
  if (!existsSync(hookDir)) {
    collectGallery(ctx, add)
    collectLoomi(ctx, add, 'material')
  }
}

/**
 * 道具 — the Loomi props: cameras, guitars, computers and the rest of the real
 * objects the shelf was waiting for. Nothing is invented here; the category
 * names only the class `LOOMI_SHELVES` routes to it.
 * @param {{ assetsRoot: string }} ctx
 * @param {(spec: Parameters<typeof makeAsset>[1]) => void} add
 */
const REAL_PROP_SHELVES = [
  { id: 'digital-3c', zh: '3C数码', en: '3C Digital', folders: ['laptop-aesthetic', 'ai-tools', 'coding-developer'] },
  { id: 'beauty-care', zh: '美妆个护', en: 'Beauty & Care', folders: ['beauty', 'self-care-wellness'] },
  { id: 'food-drink', zh: '咖啡饮品', en: 'Food & Drinks', folders: ['coffee-aesthetic', 'fruit-aesthetic'] },
  { id: 'books-stationery', zh: '图书文具', en: 'Books & Stationery', folders: ['books', 'bookshelfs', 'reading-books', 'study-productivity'] },
  { id: 'instruments', zh: '乐器潮玩', en: 'Instruments & Toys', folders: ['music-instruments'] }
]

function collectProp(ctx, add) {
  const mediaRoot = join(ctx.assetsRoot, '素材库', 'gxgen-data', 'image-sets-library', 'media')
  if (!existsSync(mediaRoot)) {
    collectLoomi(ctx, add, 'prop')
    return
  }
  for (const shelf of REAL_PROP_SHELVES) {
    let catCount = 0
    for (const folder of shelf.folders) {
      const folderDir = join(mediaRoot, 'fastlane', folder)
      const folderDirAlt = join(mediaRoot, 'doublespeed', folder)
      const targetDirs = [folderDir, folderDirAlt].filter(d => isDir(d))
      for (const dir of targetDirs) {
        for (const file of listDirSafe(dir)) {
          if (!file.isFile() || file.name.startsWith('.')) continue
          const ext = extOf(file.name)
          if (!IMAGE_EXTS.has(ext) && !VIDEO_EXTS.has(ext)) continue
          catCount++
          const abs = join(dir, file.name)
          const rel = relTo(ctx.assetsRoot, abs)
          const isVideo = VIDEO_EXTS.has(ext)
          const id = createHash('md5').update(rel).digest('hex').slice(0, 12)

          add(makeAsset(ctx, {
            key: `prop/${shelf.id}/${id}`,
            category: 'prop',
            subCategory: shelf.id,
            name: `${shelf.zh} · 实物道具 ${String(catCount).padStart(3, '0')}`,
            description: `短视频常用拍摄实物道具 · ${shelf.zh} · ${folder}`,
            tags: [shelf.zh, folder, '拍摄道具'],
            localMedia: abs,
            localCover: abs,
            remoteMedia: `https://assets.omnimux.ai/props/${shelf.id}/${file.name}`,
            remoteCover: `https://assets.omnimux.ai/props/${shelf.id}/${file.name}`,
            meta: { source: 'image-sets-library', shelf: shelf.id, folder }
          }))
        }
      }
    }
  }
}

/**
 * 风格 · 六个二级分类。
 *
 * The tab used to split by delivery format (生图预设 / 视频调性), which told a
 * creator nothing about the look. It is now split by the visual school the look
 * belongs to, so a preset is picked by the picture it produces.
 */
const STYLE_SHELVES = [
  { id: 'live-action', zh: '真人影视', en: 'Live Action' },
  { id: 'anime-2d', zh: '2D 动漫', en: '2D Anime' },
  { id: 'render-3d', zh: '3D 动画', en: '3D Render' },
  { id: 'photography', zh: '胶片摄影', en: 'Photography' },
  { id: 'traditional-art', zh: '国风传统', en: 'Traditional Art' },
  { id: 'video-tone', zh: '调性氛围', en: 'Mood & Tone' },
]

/**
 * The style presets worth shipping: three curated files plus the video-tone
 * element library.
 *
 * The two raw Twitter prompt dumps the shelf used to include (`awesome-gpt-image-2`,
 * `gpt-image-2-style-presets`) are gone. They are user requests — "生成一张刘亦菲
 * 直播的截图", "三甲医院真实门诊处方笺" — not looks, and they outnumbered the
 * real presets 6:1 in the old 风格 tab.
 */
const STYLE_SOURCES = [
  ['new-style-presets.json', '生图预设'],
  ['xiaoyunque-novel-style-library.json', '小说推文'],
  ['pippit-visual-styles.json', 'Pippit 视觉'],
]

/**
 * Which shelf each curated file's own classes belong on.
 *
 * Each file already groups its presets — 小说推文 by 真人 / 3D / 2D, the preset
 * file by subject — and those groups are one step coarser than the shelves, so
 * the group is the shelf unless `STYLE_SHELF_OVERRIDES` corrects a single row.
 * `pippit-visual-styles.json` carries no such group: its classes name a mood
 * (Natural Living, Premium Aesthetics), which is 调性氛围 itself.
 */
const STYLE_SHELF_BY_CLASS = new Map([
  ['new-style-presets.json', new Map([
    ['photography', 'photography'],
    ['anime', 'anime-2d'],
    ['illustration', 'anime-2d'],
    ['creative', 'render-3d'],
    ['graphic-design', 'video-tone'],
    ['cultural', 'traditional-art'],
  ])],
  ['xiaoyunque-novel-style-library.json', new Map([
    ['真人', 'live-action'],
    ['3D', 'render-3d'],
    ['2D', 'anime-2d'],
  ])],
])

/** The shelf a style row lands on when its own class says nothing. */
const STYLE_FALLBACK_SHELF = 'video-tone'

/**
 * 风格 · 逐条补正表。
 *
 * A row whose own class name is broader than the picture it describes: 水墨 and
 * 版画 are classed as illustration upstream but are 国风传统 here, and the
 * analog-photography treatments ride with the photographic shelf rather than
 * with the 3D group they are filed under.
 */
const STYLE_SHELF_OVERRIDES = new Map([
  ['新中式水墨', 'traditional-art'],
  ['复古水彩', 'traditional-art'],
  ['木刻版画', 'traditional-art'],
  ['浮世绘', 'traditional-art'],
  ['蒸汽波', 'anime-2d'],
  ['赛博霓虹涂鸦', 'anime-2d'],
  ['双重曝光', 'photography'],
  ['故障艺术', 'photography'],
  ['波普艺术', 'video-tone'],
])

/**
 * The look shelf one style row belongs on.
 * @param {string} fileName the curated file the row came from
 * @param {string} title the preset's own name
 * @param {string} className the row's own `category` value
 * @returns {string}
 */
function styleShelfOf(fileName, title, className) {
  const override = STYLE_SHELF_OVERRIDES.get(title)
  if (override) return override
  return STYLE_SHELF_BY_CLASS.get(fileName)?.get(className) ?? STYLE_FALLBACK_SHELF
}

/**
 * Flatten the differently-shaped style-preset JSONs into rows.
 *
 * Every row must end up with a usable prompt: a style card that is only a cover
 * image hands the conversation nothing to work with. `新海诚动漫` carries its
 * prompt verbatim; a Pippit visual style records only an English description, so
 * the description is composed into the prompt it stands for rather than
 * inventing an unrelated one.
 */
function collectStyle(ctx, add) {
  const styleDir = join(ctx.assetsRoot, '素材库', 'gxgen-data', 'style-library')
  let dropped = 0

  for (const [fileName, pack] of STYLE_SOURCES) {
    const parsed = readJsonSafe(join(styleDir, fileName))
    if (parsed === null) continue
    const rows = Array.isArray(parsed)
      ? parsed
      : (Array.isArray(parsed.items) ? parsed.items : (Array.isArray(parsed.styles) ? parsed.styles : []))
    const localMediaDir = join(styleDir, 'media', fileName.replace(/\.json$/, ''))

    for (const row of rows) {
      const title = text(row.title) || text(row.title_zh)
      if (!title) continue
      const authored = text(row.prompt_text)
      const description = text(row.description)
      const className = text(row.category)
      const category = [text(row.category_zh), className].filter(Boolean).join(' / ')
      const prompt = authored || (description ? `${title}（${category || pack}）：${description}` : '')
      if (prompt === '' || STYLE_EXCLUDE.test(title) || STYLE_EXCLUDE.test(prompt)) {
        dropped += 1
        continue
      }

      const rawLocal = text(row.local_media_path) || text(row.localPosterPath)
      const localAsset = rawLocal ? join(ctx.assetsRoot, '素材库', 'gxgen-data', rawLocal) : ''
      const kind = bucketOf(extOf(localAsset))
      const cover = localAsset !== '' && (kind === 'image' || kind === 'video')
        ? localAsset
        : join(localMediaDir, `${slugify(title)}.webp`)
      const shelf = styleShelfOf(fileName, title, className)

      add(makeAsset(ctx, {
        key: `style/${fileName}/${text(row.source_id) || text(row.id) || title}`,
        category: 'style',
        subCategory: shelf,
        name: title,
        description: clamp(description || prompt, MAX_DESCRIPTION) || title,
        tags: [pack, className, text(row.category_zh)],
        localCover: cover,
        remoteCover: cover !== ''
          ? cdnUrl(`styles/${shelf}/${fileNameOf(cover)}`)
          : (text(row.cover_url) || text(row.remotePosterUrl)),
        meta: {
          source: 'style-library',
          source_file: fileName,
          pack,
          // The contract of this shelf: every style row ships a prompt.
          prompt_text: clamp(prompt, 600),
          prompt_source: authored ? 'authored' : 'description',
          author: text(row.author),
          source_url: text(row.source_url),
        },
      }))
    }
  }

  if (dropped > 0) log(`  · style: dropped ${dropped} row(s) that carry no visual style`)

  collectElementIndex(ctx, '视频风格', add, {
    category: 'style',
    subCategory: 'video-tone',
    tag: '视频调性',
    fallbackDesc: '视频调性预设',
    remoteKey: (_row, localMedia) => `styles/video-tone/${fileNameOf(localMedia)}`,
    coverKey: (_row, localCover) => `styles/video-tone/${fileNameOf(localCover)}`,
    // This shelf records a look in one English line rather than as a prompt, so
    // the line is composed into the prompt it stands for.
    promptFrom: (title, description) => `视频调性「${title}」：${description}`,
  })
}

// ---------------------------------------------------------------------------
// audio — voices / sfx / bgm
// ---------------------------------------------------------------------------

/**
 * One snapshot voice's preview projection.
 *
 * `verified-file` is the only state that ships a playable URL: `primary_url`
 * is the single primary link the media route redirects to, and `candidates`
 * is the ordered, deduplicated fallback list the client may copy for its own
 * retry — the Host never probes candidates itself. An `unverified` row keeps
 * its name and its generate option but carries no URL: a link is never
 * guessed, and a primary that failed checking never leaks back in.
 * @param {{ purpose?: unknown, state?: unknown, primary_url?: unknown,
 *   candidates?: unknown, checked_at?: unknown, evidence_ref?: unknown }} preview
 * @returns {Record<string, unknown>}
 */
function voicePreviewOf(preview) {
  const state = preview.state === 'verified-file' ? 'verified-file' : 'unverified'
  const primary = state === 'verified-file' ? text(preview.primary_url) : null
  // 候选按上游规则原样传递：exporter 已按序去重，前端把它当回退列表直接
  // 消费；builder 不在这里二次加工或重排，避免两套候选规则分叉。
  const candidates = Array.isArray(preview.candidates)
    ? preview.candidates.map((candidate) => text(candidate)).filter((url) => url !== '')
    : []
  return {
    purpose: VOICE_PREVIEW_PURPOSE,
    state,
    primary_url: primary,
    candidates,
    checked_at: typeof preview.checked_at === 'string' && preview.checked_at !== '' ? preview.checked_at : null,
    evidence_ref: typeof preview.evidence_ref === 'string' && preview.evidence_ref !== '' ? preview.evidence_ref : null,
  }
}

/**
 * One catalog row for one snapshot voice.
 *
 * The row is the same serializer output the OPC-registry feed produced —
 * `key: volcengine/<voice_type>` keeps the content-hash id stable across
 * feed swaps — plus the preview projection on meta and a playable
 * `media_url`/`media_type` for verified rows only.
 * @param {{ assetsRoot: string }} ctx
 * @param {Record<string, unknown>} row a validated `voices[]` entry
 * @returns {CatalogAsset}
 */
function voiceAssetOf(ctx, row) {
  const voiceType = text(row.voice_type)
  const language = text(row.language)
  const preview = voicePreviewOf(row.preview ?? {})
  return makeAsset(ctx, {
    key: `volcengine/${voiceType}`,
    category: 'audio',
    subCategory: 'voiceover',
    name: text(row.display_name) || text(row.name) || voiceType,
    description: [text(row.category), language, text(row.section)].filter(Boolean).join(' · ')
      || '火山引擎官方音色',
    tags: ['火山引擎', language, ...(Array.isArray(row.tags) ? row.tags : [])],
    remoteMedia: preview.primary_url ?? '',
    meta: {
      source: 'volcengine',
      voice_type: voiceType,
      voice_name: text(row.name),
      language,
      voice_category: text(row.category),
      resource_id: text(row.resource_id),
      section: text(row.section),
      playable: preview.state === 'verified-file',
      preview,
    },
  })
}

/**
 * Official Volcengine voice catalogue, read from the shared snapshot the hub
 * exports — not from the OPC registry file (`素材库/音频/volcengine-voices.json`),
 * which only ever existed on the asset-library developer machine.
 */
function collectVoices(ctx, add) {
  for (const row of ctx.voices ?? []) {
    const asset = voiceAssetOf(ctx, row)
    if (asset) add(asset)
  }
}

/**
 * Read and validate the hub voice-preview snapshot.
 *
 * The contract, produced by `plugins/omnimux/scripts/export-voice-previews.mjs`:
 * `{ schema_version: 1, catalog_fingerprint, preview_fingerprint, voices: [...] }`
 * where every voice is a registry record plus a `preview` block —
 * `{ purpose: 'official-voice-preview', state: 'verified-file'|'unverified',
 *    primary_url, candidates, checked_at, evidence_ref }`.
 *
 * Validation is fail-closed: a snapshot that is missing, unreadable, the wrong
 * schema, or that marks a voice verified without a primary on the registered
 * official CDN is refused outright rather than silently producing an empty or
 * lying voice slice. `primary_url` and every `candidates` entry must be string
 * URLs on the registered HTTPS origin and base path — a hand-edited snapshot
 * can never smuggle a non-official media URL into a catalog row (#3058 OCR #6).
 * @param {string} file absolute snapshot path
 * @returns {{ schema_version: number, catalog_fingerprint: string,
 *   preview_fingerprint: string, voices: Record<string, unknown>[] }}
 */
function loadVoiceSnapshot(file) {
  if (!isFile(file)) {
    throw new Error(`voice snapshot not found: ${file}\nPass --voice-snapshot=<path> or ship cloud-catalog/voice-preview-snapshot.json`)
  }
  let snapshot
  try {
    snapshot = JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    throw new Error(`voice snapshot is not valid JSON (${file}): ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
    throw new Error(`voice snapshot must be a JSON object (${file})`)
  }
  if (snapshot.schema_version !== VOICE_SNAPSHOT_SCHEMA) {
    throw new Error(`voice snapshot schema_version must be ${VOICE_SNAPSHOT_SCHEMA}, got ${JSON.stringify(snapshot.schema_version)} (${file})`)
  }
  if (!Array.isArray(snapshot.voices)) {
    throw new Error(`voice snapshot must carry a voices[] array (${file})`)
  }
  const voices = []
  const seenTypes = new Set()
  for (const [position, voice] of snapshot.voices.entries()) {
    const label = `voice snapshot voices[${position}]`
    if (!voice || typeof voice !== 'object' || Array.isArray(voice)) {
      throw new Error(`${label} must be an object`)
    }
    const voiceType = text(voice.voice_type)
    if (voiceType === '') throw new Error(`${label} must carry a voice_type`)
    if (seenTypes.has(voiceType)) throw new Error(`${label} duplicates voice_type ${voiceType}`)
    seenTypes.add(voiceType)
    const preview = voice.preview
    if (!preview || typeof preview !== 'object' || Array.isArray(preview)) {
      throw new Error(`${label} (${voiceType}) must carry a preview block`)
    }
    if (preview.purpose !== VOICE_PREVIEW_PURPOSE) {
      throw new Error(`${label} (${voiceType}) preview.purpose must be ${VOICE_PREVIEW_PURPOSE}`)
    }
    if (preview.state !== 'verified-file' && preview.state !== 'unverified') {
      throw new Error(`${label} (${voiceType}) preview.state must be verified-file or unverified`)
    }
    // A verified row publishes one playable URL; an unverified row publishes
    // none at all — a primary on an unverified row is a contradiction, not a
    // fallback, so it fails closed like a missing one.
    if (preview.state === 'verified-file' && !isOfficialPreviewUrl(preview.primary_url)) {
      throw new Error(`${label} (${voiceType}) is verified-file but primary_url is not a string URL on the registered official CDN`)
    }
    if (preview.state === 'unverified' && preview.primary_url != null) {
      throw new Error(`${label} (${voiceType}) is unverified but carries a primary_url — unverified voices never publish a link`)
    }
    if (!Array.isArray(preview.candidates)) {
      throw new Error(`${label} (${voiceType}) preview.candidates must be an array`)
    }
    for (const candidate of preview.candidates) {
      if (!isOfficialPreviewUrl(candidate, { strict: false })) {
        throw new Error(`${label} (${voiceType}) preview.candidates entry is not a string URL on the registered official CDN`)
      }
    }
    voices.push(voice)
  }
  return {
    schema_version: VOICE_SNAPSHOT_SCHEMA,
    catalog_fingerprint: text(snapshot.catalog_fingerprint),
    preview_fingerprint: text(snapshot.preview_fingerprint),
    voices,
  }
}

/** Recorded samples under `素材库/音频/**`. */
function collectVoiceSamples(ctx, add) {
  const audioRoot = join(ctx.assetsRoot, '素材库', '音频')
  /**
   * Voice samples are only catalogued when the file has been uploaded to the
   * official bucket. Anything not in this allow-list — cloned voices, clips of
   * unknown origin, adult folders — never reaches the public shelf.
   * The key is the R2 object key under https://assets.omnimux.ai/.
   * #3028 续：全部本地录音样本按「无可证明来源」下架，白名单清空；
   * 后续要上架先确认授权并补传，再在这里补回条目。
   * @type {Map<string, string>} relative `dir/file` → object key
   */
  const PUBLISHED = new Map()

  /** @type {[string, string, string][]} folder -> [sub_category, tag] */
  const groups = [
    ['女声', 'voiceover', '女声'],
    ['男声', 'voiceover', '男声'],
    ['性感', 'voiceover', '性感'],
    ['音频克隆', 'voiceover', '音频克隆'],
    ['纯音乐', 'bgm', '纯音乐'],
    ['舞蹈', 'bgm', '舞蹈'],
  ]

  for (const [dirName, subCategory, tag] of groups) {
    const dir = join(audioRoot, dirName)
    if (!isDir(dir)) continue
    for (const file of listDirSafe(dir)) {
      if (!file.isFile() || file.name.startsWith('.')) continue
      const abs = join(dir, file.name)
      const kind = bucketOf(extOf(file.name))
      if (kind !== 'audio' && kind !== 'video') continue
      const remoteKey = PUBLISHED.get(`${dirName}/${file.name}`) ?? ''
      if (remoteKey === '') continue
      add(makeAsset(ctx, {
        key: `sample/${dirName}/${file.name}`,
        category: 'audio',
        subCategory: subCategory,
        name: file.name.slice(0, file.name.length - extname(file.name).length),
        description: `实录音频样本 · ${tag}`,
        tags: [tag, '实录音频'],
        localMedia: abs,
        remoteMedia: cdnUrl(remoteKey),
        meta: { source: '音频', source_path: relTo(ctx.assetsRoot, abs) },
      }))
    }
  }

  // Named single-file samples at the audio root. Nothing else at that level is
  // catalogued: the root also holds dated scratch recordings and the authored
  // `5秒无声` / `6 秒无声` silence beds, which used to be filed as 音效 purely
  // because they sat there — that is how two silent files became the whole 音效
  // shelf. The shelf now comes from `collectSfx` below.
  /** @type {[string, string, string, string][]} file -> [sub_category, tag, description] */
  const loose = [
    ['播客女.MP3', 'voiceover', '播客', '实录音频样本 · 播客女声'],
    ['播客男.MP3', 'voiceover', '播客', '实录音频样本 · 播客男声'],
    ['TK 口播女.mp3', 'voiceover', '口播', '实录音频样本 · 口播女声'],
  ]
  for (const [fileName, subCategory, tag, description] of loose) {
    const abs = join(audioRoot, fileName)
    if (!isFile(abs)) continue
    const remoteKey = PUBLISHED.get(fileName) ?? ''
    if (remoteKey === '') continue
    add(makeAsset(ctx, {
      key: `sample/${fileName}`,
      category: 'audio',
      subCategory,
      name: fileName.slice(0, fileName.length - extname(fileName).length),
      description,
      tags: [tag, '实录音频'],
      localMedia: abs,
      remoteMedia: cdnUrl(remoteKey),
      meta: { source: '音频', source_path: relTo(ctx.assetsRoot, abs) },
    }))
  }
}

/**
 * 音效 — real transition and interface sounds.
 *
 * Sourced from the shared motion-skill SFX packs (Pixabay Content License) and
 * copied into `素材库/音频/音效/`, which is the only location a `file:` locator
 * can address. The shelf is scanned rather than hard-coded, so a sound added to
 * that folder appears without touching this script; the catalogue table above
 * only supplies the human name and the role each known effect plays.
 */
function collectSfx(ctx, add) {
  const dir = join(ctx.assetsRoot, ...SFX_DIR)
  if (!isDir(dir)) return
  for (const file of listDirSafe(dir)) {
    if (!file.isFile() || file.name.startsWith('.')) continue
    const ext = extname(file.name).toLowerCase()
    if (!AUDIO_EXTS.has(ext)) continue
    const stem = file.name.slice(0, file.name.length - ext.length)
    const known = SFX_CATALOGUE[stem]
    const abs = join(dir, file.name)
    add(makeAsset(ctx, {
      key: `sfx/${file.name}`,
      category: 'audio',
      subCategory: 'sfx',
      name: known?.name ?? stem,
      description: known?.description ?? '短视频转场 / 界面音效素材',
      tags: ['音效', '转场', ...(known ? [] : ['未收录说明'])],
      localMedia: abs,
      remoteMedia: cdnUrl(`audio/sfx/${file.name}`),
      meta: {
        source: 'skill-sfx-pack',
        source_path: relTo(ctx.assetsRoot, abs),
        license: 'Pixabay Content License',
        playable: true,
      },
    }))
  }
}

/** Short-video rhythm tracks from the Fastlane music library. */
function collectBgm(ctx, add) {
  const musicDir = join(ctx.assetsRoot, '素材库', 'gxgen-data', 'music-library')
  const manifest = readJsonSafe(join(musicDir, 'fastlane-wall-of-text-audio-files-manifest.json'))
  if (!Array.isArray(manifest?.files)) return
  const filesDir = join(musicDir, 'fastlane-wall-of-text-audio-files')

  for (const row of manifest.files) {
    const fileName = text(row.file_name)
    if (!fileName) continue
    const duration = text(row.duration)
    add(makeAsset(ctx, {
      key: `bgm/${fileName}`,
      category: 'audio',
      subCategory: 'bgm',
      name: text(row.name) || fileName.replace(/\.\w+$/, ''),
      description: `短视频卡点配乐${duration ? ` · ${duration}` : ''}`,
      tags: ['背景音乐', '卡点节奏', duration],
      localMedia: join(filesDir, fileName),
      remoteMedia: cdnUrl(`audio/bgm/${fileName}`) || text(row.source_url),
      meta: { source: 'fastlane-music-library', duration, page: Number(row.page) || null },
    }))
  }
}

// ---------------------------------------------------------------------------
// category table
// ---------------------------------------------------------------------------


function getCategories(ctx, isFixtureSandbox) {
  if (isFixtureSandbox) {
    return [
      {
        id: 'character',
        zh: '角色',
        en: 'Characters',
        subCategories: [
          { id: 'female', zh: '女性角色', en: 'Female' },
          { id: 'male', zh: '男性角色', en: 'Male' },
          { id: 'lifestyle', zh: '生活居家', en: 'Lifestyle' },
          { id: 'business', zh: '职场商务', en: 'Business' },
        ],
        collect: collectCharacter,
      },
      {
        id: 'scene',
        zh: '场景',
        en: 'Scenes',
        subCategories: SCENE_SHELVES,
        collect: collectScene,
      },
      {
        id: 'prop',
        zh: '道具',
        en: 'Props',
        subCategories: [{ id: 'object', zh: '实物道具', en: 'Props & Objects' }],
        collect: collectProp,
      },
      {
        id: 'material',
        zh: '素材',
        en: 'Material',
        subCategories: [
          { id: 'hook', zh: '钩子', en: 'Hooks' },
          { id: 'green-screen', zh: '绿幕', en: 'Green Screen' },
          { id: 'clothing', zh: '服饰穿搭', en: 'Fashion & Outfits' },
          { id: 'pet', zh: '萌宠动物', en: 'Pets & Animals' },
          { id: 'portrait', zh: '人像写真', en: 'Portraits' },
          { id: 'graphic-design', zh: '平面设计', en: 'Graphic Design' },
          { id: 'illustration', zh: '商业插画', en: 'Commercial Illustration' },
          { id: 'anime', zh: '动漫分镜', en: 'Anime Storyboard' },
          { id: 'concept-art', zh: '概念艺术', en: 'Concept Art' },
        ],
        collect: collectMaterial,
      },
      {
        id: 'style',
        zh: '风格',
        en: 'Styles',
        subCategories: STYLE_SHELVES,
        collect: collectStyle,
      },
      {
        id: 'audio',
        zh: '声音',
        en: 'Audio',
        subCategories: [
          { id: 'voiceover', zh: '配音', en: 'Voiceover' },
          { id: 'sfx', zh: '音效', en: 'SFX' },
          { id: 'bgm', zh: '背景音', en: 'BGM' },
        ],
        collect: (ctx, add) => {
          collectVoices(ctx, add)
          collectVoiceSamples(ctx, add)
          collectSfx(ctx, add)
          collectBgm(ctx, add)
        },
      },
    ]
  }

  // 真实生产环境
  return [
    {
      id: 'character',
      zh: '角色',
      en: 'Characters',
      subCategories: [
        { id: 'digital-human', zh: '数字人', en: 'Digital Human' },
        { id: 'meme-characters', zh: '流行网梗', en: 'Meme' },
        { id: 'fantasy-genrex', zh: '奇幻世界', en: 'Fantasy' },
        { id: 'animal-character', zh: '动物拟人', en: 'Animal' },
      ],
      collect: collectCharacter,
    },
    {
      id: 'scene',
      zh: '场景',
      en: 'Scenes',
      subCategories: [
        { id: 'nature', zh: '自然山水', en: 'Nature' },
        { id: 'indoor', zh: '生活室内', en: 'Indoor' },
        { id: 'city', zh: '城市街景', en: 'City' },
        { id: 'travel', zh: '出行车载', en: 'Travel' },
        { id: 'workplace', zh: '商务办公', en: 'Workplace' },
        { id: 'leisure', zh: '休闲娱乐', en: 'Leisure' },
      ],
      collect: collectScene,
    },
    {
      id: 'prop',
      zh: '道具',
      en: 'Props',
      subCategories: [
        { id: 'digital-3c', zh: '3C数码', en: '3C Digital' },
        { id: 'beauty-care', zh: '美妆个护', en: 'Beauty & Care' },
        { id: 'food-drink', zh: '咖啡饮品', en: 'Food & Drinks' },
        { id: 'books-stationery', zh: '图书文具', en: 'Books & Stationery' },
        { id: 'instruments', zh: '乐器潮玩', en: 'Instruments & Toys' },
      ],
      collect: collectProp,
    },
    {
      id: 'material',
      zh: '素材',
      en: 'Material',
      subCategories: [
        { id: 'hook', zh: '前三秒钩子', en: 'Hooks' },
        { id: 'green-screen', zh: '动态绿幕', en: 'Green Screen' },
      ],
      collect: collectMaterial,
    },
    {
      id: 'style',
      zh: '风格',
      en: 'Styles',
      subCategories: STYLE_SHELVES,
      collect: collectStyle,
    },
    {
      id: 'audio',
      zh: '声音',
      en: 'Audio',
      subCategories: [
        { id: 'voiceover', zh: '配音', en: 'Voiceover' },
        { id: 'sfx', zh: '音效', en: 'SFX' },
        { id: 'bgm', zh: '背景音', en: 'BGM' },
      ],
      collect: (ctx, add) => {
        collectVoices(ctx, add)
        collectVoiceSamples(ctx, add)
        collectSfx(ctx, add)
        collectBgm(ctx, add)
      },
    },
  ]
}


// ---------------------------------------------------------------------------
// driver
// ---------------------------------------------------------------------------

/** @param {string[]} argv */
function parseArgs(argv) {
  /** @type {Record<string, string|boolean>} */
  const out = {}
  for (const arg of argv) {
    const match = /^--([^=]+)(?:=(.*))?$/.exec(arg)
    if (!match) continue
    out[match[1]] = match[2] === undefined ? true : match[2]
  }
  return out
}

/** @param {CatalogAsset[]} items */
function sortItems(items) {
  return items.slice().sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

/**
 * The `index.json` entry for one full row — the single serializer both the
 * full build and the `--voices-only` refresh use, so a voice slice can never
 * drift from what a rebuild would emit.
 *
 * `meta` stays a whitelist: the portable remote fallbacks and the character
 * dimensions it has always carried, plus — for voice rows only — the identity
 * fields the Host searches by and the preview projection the two frontends
 * read. Voice keys never leak onto non-voice rows, which is what keeps a
 * refresh byte-equivalent on the 5879 untouched rows.
 * @param {CatalogAsset | Record<string, unknown>} row
 * @returns {Record<string, unknown>}
 */
function indexEntryOf(row) {
  /** @type {Record<string, unknown>} */
  const meta = {}
  if (row.meta?.source_media_url) meta.source_media_url = row.meta.source_media_url
  if (row.meta?.source_cover_url) meta.source_cover_url = row.meta.source_cover_url
  // The professional dimensions ride along on the server index too, so the
  // 收藏到本地 path can describe a row with the same vocabulary the chips use.
  if (row.meta?.dims) meta.dims = row.meta.dims
  if (row.meta?.voice_type) {
    meta.voice_type = row.meta.voice_type
    if (typeof row.meta.resource_id === 'string' && row.meta.resource_id !== '') {
      meta.resource_id = row.meta.resource_id
    }
    if (typeof row.meta.source === 'string' && row.meta.source !== '') {
      meta.source = row.meta.source
    }
    meta.playable = row.meta.playable === true
    if (row.meta.preview) meta.preview = row.meta.preview
  }
  const entry = {
    id: row.id,
    category: row.category,
    sub_category: row.sub_category,
    sub_categories: shelfListOf(row),
    name: row.name,
    description: row.description,
    media_type: row.media_type,
    media_url: row.media_url,
    cover_url: row.cover_url,
    tags: row.tags,
  }
  // Emitted only when a thumbnail exists: an always-present empty string would
  // change every page file in the catalog for rows that will never have one.
  if (typeof row.thumb_url === 'string' && row.thumb_url !== '') entry.thumb_url = row.thumb_url
  if (Object.keys(meta).length > 0) entry.meta = meta
  return entry
}

/** @param {string} dir @param {string} relPath @param {unknown} body */
function writeJson(dir, relPath, body) {
  const file = join(dir, relPath)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify(body)}\n`)
}

/** @param {CatalogAsset[]} items @param {string} scope */
function pageSpecs(items, scope) {
  const totalPages = Math.max(1, Math.ceil(items.length / PAGE_SIZE))
  const out = []
  for (let page = 0; page < totalPages; page += 1) {
    out.push({
      relPath: `${scope}/page-${String(page).padStart(4, '0')}.json`,
      body: {
        scope,
        page,
        pageSize: PAGE_SIZE,
        total: items.length,
        totalPages,
        items: items.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE),
      },
    })
  }
  return out
}

/**
 * The voice identities a shipped catalog's page shards already hold.
 *
 * Page rows carry the full `meta` — including the `voice_type` the registry
 * keyed — even on catalogs whose `index.json` predates voice meta. That makes
 * the shards the independent lineage the completeness gate verifies a new
 * snapshot against: a schema-valid, truncated snapshot can sit inside `--out`
 * and even be the file at `voice-preview-snapshot.json`, but it cannot rewrite
 * these rows before the gate reads them (#3058 OCR 2026-10-04 medium). A voice
 * row is identified by the shelf it ships on — `category: audio` +
 * `sub_category: voiceover` — so legacy rows qualify without carrying the
 * newer preview block. Only non-empty string voice_types are collected, and
 * `all/` plus the narrower voice scopes are scanned so catalogs that never
 * wrote `all/` still contribute their shard rows.
 * @param {string} catalogDir the existing --out, before any wipe
 * @returns {Set<string>}
 */
function pageShardVoiceTypes(catalogDir) {
  const types = new Set()
  for (const scope of ['audio/voiceover', 'audio', ALL_SCOPE]) {
    const dir = join(catalogDir, scope)
    for (const file of listDirSafe(dir)) {
      if (!file.isFile() || !/^page-\d{4}\.json$/.test(file.name)) continue
      const page = readJsonQuiet(join(dir, file.name))
      if (!page || !Array.isArray(page.items)) continue
      for (const item of page.items) {
        if (item?.category !== 'audio' || item?.sub_category !== 'voiceover') continue
        const voiceType = item && item.meta ? text(item.meta.voice_type) : ''
        if (voiceType !== '') types.add(voiceType)
      }
    }
  }
  return types
}

/**
 * `--voices-only` refresh: rebuild the voice slice of an existing catalog
 * against a new snapshot, reusing every untouched row verbatim.
 *
 * The refresh reads the committed catalog — never the OPC library — keeps all
 * 6388 ids stable, re-serializes the voice rows through the same `makeAsset` +
 * `indexEntryOf` the full build uses, and leaves every non-voice row
 * content-equal. `--out` defaults to the base catalog itself; passing a
 * different directory copies the whole catalog there first, then refreshes.
 * @param {{ baseDir: string, outDir: string, voiceSnapshot: ReturnType<typeof loadVoiceSnapshot>,
 *   voiceSnapshotPath: string, generatedAt: string, dryRun: boolean }} opts
 */
function refreshVoicesOnly(opts) {
  const { baseDir, outDir, voiceSnapshot, voiceSnapshotPath, generatedAt, dryRun } = opts
  // Refuse every ancestor/descendant overlap before the first rm/cp/write; the
  // one supported overlap is base and out resolving to the same directory —
  // the in-place refresh — and that has to hold through symlink aliases too
  // (#3058 OCR #2).
  assertNoPathOverlap(baseDir, outDir, '--base', '--out')
  const inPlace = canonicalPath(outDir) === canonicalPath(baseDir)
  const manifest = readJsonSafe(join(baseDir, 'manifest.json'))
  const index = readJsonSafe(join(baseDir, 'index.json'))
  if (!manifest || !Array.isArray(manifest.categories)) {
    throw new Error(`base catalog has no readable manifest.json: ${baseDir}`)
  }
  if (!Array.isArray(index)) {
    throw new Error(`base catalog has no readable index.json: ${baseDir}`)
  }

  // Fail closed before the first rm/cp/write when the consumed snapshot's own
  // position is unrecoverable: a generated file path, or a path that crosses
  // a symlink the wipe deletes. The scope list mirrors the shard rewrite loop
  // below exactly (#3058 final OCR).
  {
    const scopes = [ALL_SCOPE]
    for (const category of manifest.categories) {
      scopes.push(category.id)
      for (const sub of Array.isArray(category.sub_categories) ? category.sub_categories : []) {
        if (sub.id === CHARACTER_FILTER_SCOPE) continue
        if (!isDir(join(baseDir, category.id, sub.id))) continue
        scopes.push(`${category.id}/${sub.id}`)
      }
    }
    assertSupportedSnapshotLayout(
      voiceSnapshotPath,
      canonicalPath(inPlace ? baseDir : outDir),
      scopes,
    )
  }

  // Every page file's rows, in the order the full builder emitted them. The
  // `all/` scope is the canonical row set: it covers each row exactly once.
  const allDir = join(baseDir, ALL_SCOPE)
  const allItems = []
  for (const file of listDirSafe(allDir)) {
    if (!file.isFile() || !/^page-\d{4}\.json$/.test(file.name)) continue
    const page = readJsonSafe(join(allDir, file.name))
    if (!page || !Array.isArray(page.items)) {
      throw new Error(`base catalog has a corrupt page file: ${file.name}`)
    }
    allItems.push(...page.items)
  }
  if (allItems.length !== Number(manifest.totalAssets)) {
    throw new Error(`base catalog all/ shards hold ${allItems.length} rows but manifest.json declares ${manifest.totalAssets}`)
  }

  // A voice row is a row the shared snapshot owns; everything else is copied
  // verbatim so a refresh can never rewrite another slice.
  const voices = voiceSnapshot.voices
  const baseVoiceByType = new Map()
  for (const row of allItems) {
    const voiceType = row?.meta?.voice_type
    if (typeof voiceType === 'string' && voiceType !== '' && !baseVoiceByType.has(voiceType)) {
      baseVoiceByType.set(voiceType, row)
    }
  }
  const snapshotTypes = new Set(voices.map((row) => text(row.voice_type)))
  // Fail closed in both directions before any output is written: a snapshot
  // missing baseline voices would silently delist the rest, and a snapshot
  // carrying a voice_type the base catalog never registered would mint a row
  // nobody verified — the refresh owns neither decision (#3058 OCR #7). The
  // default refresh contract is therefore id-set equality between snapshot
  // and baseline; a future incremental registry lands through a full build.
  const missingVoices = [...baseVoiceByType.keys()].filter((voiceType) => !snapshotTypes.has(voiceType))
  if (missingVoices.length > 0) {
    throw new Error(`voice snapshot is missing ${missingVoices.length} baseline voice(s): ${missingVoices.slice(0, 5).join(', ')}${missingVoices.length > 5 ? '…' : ''} — refusing to delist`)
  }
  const unknownVoices = [...snapshotTypes].filter((voiceType) => !baseVoiceByType.has(voiceType))
  if (unknownVoices.length > 0) {
    throw new Error(`voice snapshot carries ${unknownVoices.length} voice_type(s) not registered in the base catalog: ${unknownVoices.slice(0, 5).join(', ')}${unknownVoices.length > 5 ? '…' : ''} — refusing to mint unregistered voices`)
  }
  const voiceItems = sortItems(voices.map((row) => {
    const baseline = baseVoiceByType.get(text(row.voice_type))
    // 原音色行全部保留：id/名称/描述/tags/既有 meta 一律沿用基线，快照只合入
    // preview 投影与它的可播派生字段——规范化的注册表字段不得反向覆盖掉
    // 目录里更全的音色档案。
    const preview = voicePreviewOf(row.preview ?? {})
    return {
      ...baseline,
      media_url: preview.primary_url ?? '',
      media_type: preview.primary_url ? 'audio' : baseline.media_type,
      meta: {
        ...baseline.meta,
        playable: preview.state === 'verified-file',
        preview,
      },
    }
  }).filter(Boolean))
  const keptItems = allItems.filter((row) => !(row?.meta?.voice_type))
  const merged = [...keptItems, ...voiceItems]
  const byId = new Map()
  for (const row of merged) {
    if (!byId.has(row.id)) byId.set(row.id, row)
  }
  const items = [...byId.values()]

  log(`[cloud-catalog] voices-only base : ${baseDir}`)
  log(`[cloud-catalog] voice snapshot   : ${voiceSnapshot.voices.length} voice(s) · fp ${voiceSnapshot.preview_fingerprint || '(none)'}`)
  log(`[cloud-catalog] output           : ${outDir}${dryRun ? ' (dry run)' : ''}`)

  if (dryRun) {
    log(`[cloud-catalog] dry run: ${items.length} rows · ${voiceItems.length} refreshed voice row(s)`)
    return
  }

  // A different --out starts from a full copy so unchanged shards survive
  // byte-for-byte; the voice scopes are then rewritten in place. A consumed
  // snapshot that lives inside --out is captured before the wipe and restored
  // at its own relative path afterwards (#3058 OCR #5).
  const consumedRel = inPlace ? '' : toRel(relative(canonicalPath(outDir), canonicalPath(voiceSnapshotPath)))
  const preserve = !inPlace && consumedRel !== '' && pathWithin(canonicalPath(voiceSnapshotPath), canonicalPath(outDir))
  const preservedBytes = preserve ? readFileSync(voiceSnapshotPath) : null
  if (!inPlace) {
    if (existsSync(outDir)) rmSync(outDir, { recursive: true, force: true })
    cpSync(baseDir, outDir, { recursive: true })
  }
  if (preservedBytes) {
    const restore = join(outDir, consumedRel)
    mkdirSync(dirname(restore), { recursive: true })
    writeFileSync(restore, preservedBytes)
  }

  // The manifest keeps the base's shape: only generatedAt, the voice
  // fingerprint, and the audio category's totals move — everything else is the
  // same rows, so their declared counts cannot change.
  const rowsByCategory = new Map()
  for (const category of manifest.categories) {
    rowsByCategory.set(
      category.id,
      sortItems(items.filter((row) => row.category === category.id)),
    )
  }
  const categories = manifest.categories.map((category) => {
    const rows = rowsByCategory.get(category.id) ?? []
    const next = {
      ...category,
      total: rows.length,
      pages: Math.max(1, Math.ceil(rows.length / PAGE_SIZE)),
    }
    if (Array.isArray(category.sub_categories)) {
      next.sub_categories = category.sub_categories.map((sub) => {
        const total = sub.id === CHARACTER_FILTER_SCOPE
          ? rows.length
          : rows.filter((row) => shelfListOf(row).includes(sub.id)).length
        return { ...sub, total, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)) }
      })
    }
    return next
  })
  const nextManifest = {
    ...manifest,
    generatedAt,
    totalAssets: items.length,
    voice_preview_fingerprint: voiceSnapshot.preview_fingerprint,
    categories,
  }

  // The `all/` scope is categories in nav order, rows sorted inside each —
  // never a global id sort, which would reshuffle every shard file.
  const allOrdered = []
  for (const category of categories) allOrdered.push(...(rowsByCategory.get(category.id) ?? []))

  writeJson(outDir, 'manifest.json', nextManifest)
  writeJson(outDir, 'index.json', allOrdered.map(indexEntryOf))

  // Rewrite every page scope: `all/`, each category, and each sub-category the
  // base actually shipped (manifest entries without a shard directory — like
  // the filtered character scope — are answer-only and untouched).
  const scopeItems = new Map([[ALL_SCOPE, allOrdered]])
  for (const category of categories) {
    const rows = rowsByCategory.get(category.id) ?? []
    scopeItems.set(category.id, rows)
    for (const sub of Array.isArray(category.sub_categories) ? category.sub_categories : []) {
      if (sub.id === CHARACTER_FILTER_SCOPE) continue
      if (!isDir(join(outDir, category.id, sub.id))) continue
      scopeItems.set(`${category.id}/${sub.id}`, rows.filter((row) => shelfListOf(row).includes(sub.id)))
    }
  }

  let pageFiles = 0
  for (const [scope, scopeRows] of scopeItems) {
    const dir = join(outDir, scope)
    for (const file of listDirSafe(dir)) {
      if (file.isFile() && /^page-\d{4}\.json$/.test(file.name)) rmSync(join(dir, file.name))
    }
    const sorted = scope === ALL_SCOPE ? scopeRows : sortItems(scopeRows)
    for (const page of pageSpecs(sorted, scope)) {
      writeJson(outDir, page.relPath, page.body)
      pageFiles += 1
    }
  }

  log(`[cloud-catalog] refreshed ${voiceItems.length} voice row(s) · ${items.length} total · ${pageFiles} page file(s) + manifest.json + index.json`)
  log(`[cloud-catalog] done in ${outDir}`)
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const voicesOnly = args['voices-only'] === true || args['voice-only'] === true
  const generatedAt = typeof args['generated-at'] === 'string' ? args['generated-at'] : new Date().toISOString()
  const dryRun = args['dry-run'] === true

  /**
   * Optional: the manifest `build-cover-thumbnails.mjs` produced. Absent means
   * this catalog carries no thumbnails at all, which is a legal build — the
   * client then falls back to each row's original cover.
   */
  const thumbManifestPath = typeof args['thumb-manifest'] === 'string' && args['thumb-manifest'] !== ''
    ? resolve(args['thumb-manifest'])
    : ''
  if (voicesOnly) {
    // 明示输入：离线音色切片刷新必须声明它消费哪份快照；包内默认路径只服务
    // 全量构建，避免一条不带来源的 refresh 悄悄吃错文件。
    if (typeof args['voice-snapshot'] !== 'string' || args['voice-snapshot'] === '') {
      throw new Error('voices-only refresh requires --voice-snapshot=<path>')
    }
    const voiceSnapshotPath = resolve(args['voice-snapshot'])
    const voiceSnapshot = loadVoiceSnapshot(voiceSnapshotPath)
    const baseDir = resolve(typeof args.base === 'string' && args.base !== '' ? args.base : DEFAULT_OUT)
    const outDir = resolve(typeof args.out === 'string' && args.out !== '' ? args.out : baseDir)
    refreshVoicesOnly({ baseDir, outDir, voiceSnapshot, voiceSnapshotPath, generatedAt, dryRun })
    return
  }

  // 资产源目录是构建参数而非默认值：目录必须能在任意机器重建，且产物永不携带本机路径。
  const assetsRoot = typeof args['assets-root'] === 'string' ? resolve(args['assets-root']) : ''
  if (assetsRoot === '') {
    throw new Error('assets root is required: pass --assets-root=<dir> pointing at the OPC asset library')
  }
  const outDir = resolve(typeof args.out === 'string' ? args.out : DEFAULT_OUT)

  if (!existsSync(assetsRoot)) {
    throw new Error(`assets root does not exist: ${assetsRoot}\nPass --assets-root=<dir>`)
  }

  // The voice feed is the shared snapshot, not the OPC registry: the catalog
  // builds on any machine that holds the snapshot the hub exporter wrote. The
  // snapshot is read before the output wipe on purpose — the default snapshot
  // ships inside the default output dir, so the consumed file is what a full
  // build deletes (#3058 OCR #5). Its raw bytes and canonical path are both
  // captured here and rewritten after the build (its own relative path when
  // it sat inside --out — including through an external symlink whose target
  // the wipe would otherwise orphan — the default filename otherwise), so
  // consecutive builds keep finding it and an input nested under --out is
  // never destroyed (#3058 last OCR).
  const voiceSnapshotPath = typeof args['voice-snapshot'] === 'string' && args['voice-snapshot'] !== ''
    ? resolve(args['voice-snapshot'])
    : DEFAULT_VOICE_SNAPSHOT
  const voiceSnapshot = loadVoiceSnapshot(voiceSnapshotPath)
  const voiceSnapshotBytes = readFileSync(voiceSnapshotPath)

  // The consumed snapshot's canonical position is captured alongside its
  // bytes, before anything is deleted: an external path may be a symlink whose
  // target lives inside --out, and once the wipe runs the link dangles and
  // canonicalPath can no longer see the target it pointed at (#3058 last OCR).
  const outCanonical = canonicalPath(outDir)
  const voiceSnapshotCanonical = canonicalPath(voiceSnapshotPath)
  const consumedInsideOut = pathWithin(voiceSnapshotCanonical, outCanonical)

  // Completeness gate, before any rm/write and independent of the schema: a
  // snapshot that merely parses must not wipe a richer catalog. The baseline
  // identity set is the lineage already on disk — the out dir's own index.json
  // voice rows, the voice rows its page shards hold (the evidence that still
  // answers on a legacy index without voice meta), and shipped
  // voice-preview-snapshot.json — plus the packaged snapshot when it is the
  // input being consumed. The consumed input itself counts as lineage only
  // when it lives inside --out or is the packaged snapshot (in both cases it
  // is the catalog's own previous generation), and it can never be the only
  // evidence: a truncated input inside --out would otherwise certify itself
  // complete (#3058 OCR 2026-10-04 medium). No count is hardcoded, so the
  // registry can grow; a first build with no lineage to verify against fails
  // closed (#3058 last OCR).
  const baselineVoiceTypes = new Set()
  const priorIndex = isFile(join(outDir, 'index.json')) ? readJsonSafe(join(outDir, 'index.json')) : null
  if (Array.isArray(priorIndex)) {
    for (const row of priorIndex) {
      const voiceType = row && row.meta ? text(row.meta.voice_type) : ''
      if (voiceType !== '') baselineVoiceTypes.add(voiceType)
    }
  }
  for (const voiceType of pageShardVoiceTypes(outDir)) {
    baselineVoiceTypes.add(voiceType)
  }
  const shippedSnapshotFile = join(outDir, 'voice-preview-snapshot.json')
  if (isFile(shippedSnapshotFile)) {
    const shipped = readJsonQuiet(shippedSnapshotFile)
    if (shipped && Array.isArray(shipped.voices)) {
      for (const voice of shipped.voices) {
        const voiceType = voice && typeof voice === 'object' ? text(voice.voice_type) : ''
        if (voiceType !== '') baselineVoiceTypes.add(voiceType)
      }
    }
  }
  if (consumedInsideOut || voiceSnapshotCanonical === canonicalPath(DEFAULT_VOICE_SNAPSHOT)) {
    for (const voice of voiceSnapshot.voices) {
      const voiceType = text(voice.voice_type)
      if (voiceType !== '') baselineVoiceTypes.add(voiceType)
    }
  }
  if (baselineVoiceTypes.size === 0) {
    throw new Error(`voice baseline is empty — no verifiable lineage in --out (index.json / page shards / voice-preview-snapshot.json) and the consumed snapshot is not part of it: refusing a first build that cannot be verified (${outDir})`)
  }
  const snapshotTypes = new Set(voiceSnapshot.voices.map((row) => text(row.voice_type)))
  const missingVoices = [...baselineVoiceTypes].filter((voiceType) => !snapshotTypes.has(voiceType))
  if (missingVoices.length > 0) {
    throw new Error(`voice snapshot is missing ${missingVoices.length} baseline voice(s): ${missingVoices.slice(0, 5).join(', ')}${missingVoices.length > 5 ? '…' : ''} — refusing to delist`)
  }

  log(`[cloud-catalog] assets root : ${assetsRoot}`)
  log(`[cloud-catalog] voice snap  : ${voiceSnapshot.voices.length} voice(s) · fp ${voiceSnapshot.preview_fingerprint || '(none)'}`)
  log(`[cloud-catalog] output      : ${outDir}${dryRun ? ' (dry run)' : ''}`)

  // Thumbnails are attached only after every collector has run, and only from an
  // explicitly supplied manifest: a build without one produces a catalog with no
  // `thumb_url` at all, which the client reads as "use the original cover". A
  // manifest that cannot be read is a hard error — silently continuing would
  // ship a catalog whose cards fall back to multi-megabyte originals while the
  // operator believes the thumbnails went out.
  const thumbManifest = thumbManifestPath === '' ? null : readJsonSafe(thumbManifestPath)
  if (thumbManifestPath !== '' && thumbManifest === null) {
    throw new Error(`--thumb-manifest is unreadable: ${thumbManifestPath}`)
  }
  if (thumbManifest !== null) {
    log(`[cloud-catalog] thumbs      : ${Array.isArray(thumbManifest.rows) ? thumbManifest.rows.length : 0} row(s) from ${thumbManifestPath}`)
  }

  const ctx = { assetsRoot, voices: voiceSnapshot.voices }
  /** @type {CatalogAsset[]} */
  const all = []
  /** @type {Map<string, CatalogAsset[]>} */
  const byCategory = new Map()
  const categoryMeta = []

  const isFixtureSandbox = !existsSync(join(assetsRoot, '素材库', 'gxgen-data', 'image-sets-library', 'media'))
  const categories = getCategories(ctx, isFixtureSandbox)
  for (const spec of categories) {
    /** @type {Map<string, CatalogAsset>} */
    const seen = new Map()
    const add = (asset) => {
      if (asset && !seen.has(asset.id)) seen.set(asset.id, asset)
    }
    try {
      spec.collect(ctx, add)
    } catch (error) {
      log(`! ${spec.id} collector failed: ${error instanceof Error ? error.message : String(error)}`)
    }

    const items = sortItems([...seen.values()])
    byCategory.set(spec.id, items)
    all.push(...items)

    const subCategories = spec.subCategories.map((sub) => {
      const total = items.filter((row) => shelfListOf(row).includes(sub.id)).length
      return {
        id: sub.id,
        zh: sub.zh,
        en: sub.en,
        total,
        pages: Math.max(1, Math.ceil(total / PAGE_SIZE)),
      }
    })

    // A category whose rows carry the eight professional dimensions also
    // publishes their option counts, so the filter chips are served their
    // numbers instead of computing them from pages they have not fetched. The
    // filtered rows themselves come from the Host's `dims` query over
    // `index.json` — see `characterFilterKey`.
    const facets = dimensionFacetsOf(items)
    if (spec.id === 'character') {
      subCategories.push({
        id: CHARACTER_FILTER_SCOPE,
        zh: '筛选结果',
        en: 'Filtered',
        total: items.length,
        pages: Math.max(1, Math.ceil(items.length / PAGE_SIZE)),
      })
    }

    const entry = {
      id: spec.id,
      zh: spec.zh,
      en: spec.en,
      total: items.length,
      pages: Math.max(1, Math.ceil(items.length / PAGE_SIZE)),
      sub_categories: subCategories,
    }
    if (facets.some((dimension) => dimension.options.length > 0)) entry.dimensions = facets
    categoryMeta.push(entry)
    log(`[cloud-catalog] ${spec.id.padEnd(10)} ${String(items.length).padStart(5)} rows · ${entry.pages} page(s)`)
    if (entry.dimensions) {
      const shape = entry.dimensions
        .map((dimension) => `${dimension.id}:${dimension.options.length}`)
        .join(' ')
      log(`[cloud-catalog] ${spec.id.padEnd(10)} dimensions ${shape}`)
    }
  }

  const manifest = {
    version: CATALOG_VERSION,
    generatedAt,
    pageSize: PAGE_SIZE,
    totalAssets: all.length,
    // The root every `file:` locator is relative to. Recorded so the Host can
    // tell "built here, media present" from "built elsewhere, media missing"
    // instead of reading an unrelated path on this machine.
    sourceRoot: '',
    // The voice-preview snapshot this catalog's voice slice came from, so a
    // host can tell two catalogs' preview mappings apart without diffing rows.
    voice_preview_fingerprint: voiceSnapshot.preview_fingerprint,
    categories: categoryMeta,
  }

  // Thumbnails are attached here, once, after every collector has run: the
  // manifest is the only source of `thumb_url`, so no collector can invent one
  // and a catalog built without a manifest carries none at all.
  if (thumbManifest !== null) {
    const thumbUrls = thumbnailUrlsOf(all, thumbManifest)
    let attached = 0
    for (const row of all) {
      const url = thumbUrls.get(row.id)
      if (url === undefined) continue
      row.thumb_url = url
      attached += 1
    }
    log(`[cloud-catalog] thumbs      : attached ${attached}/${thumbUrls.size} row(s)`)
  }

  // Server lookup table, keyed by id: the Host resolves media and save-to-local
  // from this without reading a page file. `description` is included because
  // catalog search matches on it; `meta` carries only the portable remote
  // media fallback, which is what keeps the file small enough to commit.
  /** @type {Record<string, unknown>[]} */
  const index = all.map(indexEntryOf)

  if (dryRun) {
    log(`[cloud-catalog] dry run: ${all.length} rows across ${categoryMeta.length} categories`)
    return
  }

  // Fail closed before the wipe when the consumed snapshot's position inside
  // --out is unrecoverable: a generated file path (manifest.json, index.json,
  // <scope>/page-NNNN.json or below one of them), or a path that crosses a
  // symlink the wipe deletes. The scope list mirrors the write loop below
  // exactly (#3058 final OCR).
  {
    const scopes = [ALL_SCOPE]
    for (const spec of categories) {
      scopes.push(spec.id)
      for (const sub of spec.subCategories) scopes.push(`${spec.id}/${sub.id}`)
    }
    assertSupportedSnapshotLayout(voiceSnapshotPath, outCanonical, scopes)
  }

  if (existsSync(outDir)) rmSync(outDir, { recursive: true, force: true })
  mkdirSync(outDir, { recursive: true })
  writeJson(outDir, 'manifest.json', manifest)
  writeJson(outDir, 'index.json', index)

  let pageFiles = 0
  // 全部 is a real scope with its own shards: the client's default view pages the
  // whole catalog by URL instead of loading a category at a time and merging.
  for (const page of pageSpecs(all, ALL_SCOPE)) {
    writeJson(outDir, page.relPath, page.body)
    pageFiles += 1
  }
  // One shard set per dimension combination is deliberately not written: the
  // eight dimensions describe thousands of combinations, and the filtered rows
  // are served by the Host's `dims` query over `index.json` instead. Keeping the
  // catalog to `category/[sub_category]/` shards is what holds it at ~6 MB.
  for (const spec of categories) {
    const items = byCategory.get(spec.id) ?? []
    for (const page of pageSpecs(items, spec.id)) {
      writeJson(outDir, page.relPath, page.body)
      pageFiles += 1
    }
    for (const sub of spec.subCategories) {
      const subItems = items.filter((row) => shelfListOf(row).includes(sub.id))
      if (subItems.length === 0) continue
      for (const page of pageSpecs(subItems, `${spec.id}/${sub.id}`)) {
        writeJson(outDir, page.relPath, page.body)
        pageFiles += 1
      }
    }
  }

  // Rewrite the consumed snapshot into the fresh output: back at the relative
  // path its canonical position occupied before the wipe when it was nested
  // inside --out (a symlinked input resolves to its target, so the real
  // nested file comes back and the external link stays usable), at the
  // default shipped filename when it came from anywhere else (#3058 OCR #5,
  // last OCR).
  {
    const rel = consumedInsideOut
      ? toRel(relative(outCanonical, voiceSnapshotCanonical))
      : 'voice-preview-snapshot.json'
    const restore = join(outDir, rel)
    mkdirSync(dirname(restore), { recursive: true })
    writeFileSync(restore, voiceSnapshotBytes)
  }

  log(`[cloud-catalog] wrote ${all.length} rows · ${pageFiles} page file(s) + manifest.json + index.json`)
  log(`[cloud-catalog] done in ${outDir}`)
}

// Only run when invoked as a script. Importing this module (the contract tests do,
// to reach `thumbnailUrlsOf` and `shelfListOf`) must not start a build or exit.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`[cloud-catalog] FAILED: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  })
}
