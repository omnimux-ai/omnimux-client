import type { IncomingMessage, ServerResponse } from 'node:http'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { clamp, fetchSkillCard, parseSlug } from './api.js'
import { parseCategory } from './categories.js'
import { assignConfig, dshHome, publicConfig, sanitizePatch, sanitizeSortBy, validateConfigPatchInput, writeOverlay } from './config-store.js'
import { HttpError, configureHttpJsonCache } from './http.js'
import {
  ICON_SECURITY_HEADERS,
  MAX_ICON_BYTES,
  assertSafeIconUrlSyntax,
  fetchSafeIconBytes,
  normalizeSafeRasterMime,
  pruneAvatarDiskCache,
  sniffSafeRasterImageMime,
  type IconDnsLookup,
  type IconHttpsRequest,
} from './icon-guard.js'
import { BOOT_ID, cancelPluginInstall, progress, publicInstallStatus } from './dsh-cli.js'
import { decorateCatalog, invalidateCatalogMemos, loadCatalog } from './expert/catalog.js'
import {
  findItem,
  installItem,
  readCatalogSkillMarkdown,
  readLocalBundledSkillMarkdown,
  removeMcpRow,
  resolveLocalBundledSkillDir,
  withConnectorPatchLock,
} from './expert/install.js'
import { packageRoot, profileDir, resolvePluginSkillFile } from './expert/paths.js'
import { summonItem } from './expert/summon.js'
import {
  installSuite,
  uninstallSuite,
  type SuiteItem,
  type SuiteRuleTarget,
} from './suite-install.js'
import { clearSessionTrial, loadSkillBody, writeSessionExpert, writeSessionTrial } from './session-attach.js'
import { installSkill, installedSlugs, listInstalled, peekSkillMarkdown, uninstallSkill } from './install.js'
import { listMarketplaceConnectors, resolveMarketplaceIconFile } from './marketplace-connectors.js'
import { installMarketPlugin, isPluginInstallBusy, listPluginCategories, listPlugins, withPluginInstallLock } from './plugin-market.js'
import { listInstalledProductPlugins, type ActiveProfileContext } from './builtin-plugins.js'
import { scheduleRestart, servingPort, trustedRestartRequest } from './restart.js'
import { fetchEvalScore, fetchSkillTab } from './skill-detail.js'
import { aggregateSkillSearch, catalogItemToCard, catalogSkillChannel, findCatalogSkill } from './skill-aggregate.js'
import type { PluginConfig, SkillCard, WorkshopQueryRequest } from './types.js'
import { RequestGuard, WORKSHOP_READ_METHODS } from './workshop-request-guard.js'
import type { WorkshopReadAuthorization, WorkshopReadMethod } from './workshop-request-guard.js'
import { WorkshopReadError } from './workshop-store.js'
import { WorkshopQueryError } from './workshop-query.js'
import type { WorkshopDetailRequest } from './workshop-sources.js'

export interface WorkshopApiHost {
  workshopCapabilities(req: IncomingMessage, peer?: unknown): Promise<unknown>
  workshopInventory(req: IncomingMessage, peer?: unknown): Promise<unknown>
  workshopQuery(req: IncomingMessage, request: WorkshopQueryRequest, peer?: unknown): Promise<unknown>
  workshopDetail(req: IncomingMessage, request: WorkshopDetailRequest, peer?: unknown): Promise<unknown>
}

/** Fixed, GET-only methods: authentication and scope checks precede payload decoding. */
export async function handleWorkshopApi(
  req: IncomingMessage,
  res: ServerResponse,
  method: WorkshopReadMethod,
  host: WorkshopApiHost,
  authorization: WorkshopReadAuthorization,
  peer?: unknown,
): Promise<void> {
  try {
    await new RequestGuard(authorization).authorizeHeaders(req, method, peer)
    if (!WORKSHOP_READ_METHODS.includes(method)) throw new WorkshopReadError('INVALID_REQUEST', 400)
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    if (
      (req.url?.length || 0) > 8192 ||
      [...url.searchParams.keys()].some((key) => key !== 'request') ||
      url.searchParams.getAll('request').length > 1
    ) {
      throw new WorkshopReadError('INVALID_REQUEST', 400)
    }

    const raw = url.searchParams.get('request')
    let result: unknown
    if (method === 'workshopCapabilities' || method === 'workshopInventory') {
      if (raw !== null) throw new WorkshopReadError('INVALID_REQUEST', 400)
      result = await host[method](req, peer)
    } else {
      if (!raw) throw new WorkshopReadError('INVALID_REQUEST', 400)
      let input: unknown
      try {
        input = JSON.parse(raw)
      } catch {
        throw new WorkshopReadError('INVALID_REQUEST', 400)
      }
      result =
        method === 'workshopQuery'
          ? await host.workshopQuery(req, input as WorkshopQueryRequest, peer)
          : await host.workshopDetail(req, input as WorkshopDetailRequest, peer)
    }
    res.setHeader('cache-control', 'no-store')
    return sendJson(res, 200, { ok: true, ...(result as object) })
  } catch (error) {
    const isWorkshopError = error instanceof WorkshopReadError || error instanceof WorkshopQueryError
    const code = isWorkshopError ? error.code : 'CAPABILITY_UNAVAILABLE'
    let status = 503
    if (error instanceof WorkshopReadError) {
      status = error.status
    } else if (code === 'INVALID_REQUEST') {
      status = 400
    } else if (code === 'CURSOR_EXPIRED') {
      status = 409
    }
    res.setHeader('cache-control', 'no-store')
    return sendJson(res, status, { ok: false, code, error: code, retryable: status >= 500 })
  }
}

let restarting = false

export const MUTATING_METHODS = new Set([
  'install',
  'uninstall',
  'pluginInstall',
  'pluginInstallCancel',
  'pluginUninstall',
  'pluginRestart',
  'catalogInstall',
  'catalogSummon',
  'catalogUninstall',
  'suiteInstall',
  'suiteUninstall',
  'expertMarketInstall',
  'expertMarketDisable',
  'tryAttach',
  'tryDetach',
])

import {
  type ExpertBootstrapStarter,
  type MarketExpertItem,
  type DiscoveredPresetRef,
  type ExpertStage,
  type ExpertStatus,
  DEFAULT_MARKET_EXPERTS,
  SYSTEM_PRESET_METADATA,
  findMarketExpertById,
  isMarketExpertId,
  resolveExpertPersonaText,
  getMarketExpertStatus,
  installMarketExpertPreset,
  disableMarketExpertPreset,
  materializeEnabledMarketExperts,
  reconcileMarketExperts,
} from './expert-market.js'

import {
  type ExpertToolDomain,
  ALL_EXPERT_TOOL_DOMAINS,
  MANAGED_DOMAIN_RULES,
  computeDeniedTools,
  resolveManagedToolDomain,
} from './expert-tool-domains.js'

import {
  type ExpertInstallLedger,
  expertLedgerPath,
  readExpertLedger,
  writeExpertLedger,
  markExpertInstalled,
  markExpertDisabled,
} from './expert-ledger.js'

import {
  type AgentPresetRegistryLike,
  type DynamicPresetDefinition,
  type DynamicPresetRow,
  ExpertPresetRuntime,
  buildMarketExpertPluginRows,
  buildMarketExpertPresetDefinition,
} from './expert-runtime.js'

import {
  agentPresetCordis,
  healAgentPresetCordis,
  healInstalledAgentPresets,
  writeAgentPreset,
} from './expert-presets.js'

export {
  type ExpertBootstrapStarter,
  type ExpertToolDomain,
  type MarketExpertItem,
  type DiscoveredPresetRef,
  type ExpertStage,
  type ExpertStatus,
  type ExpertInstallLedger,
  type AgentPresetRegistryLike,
  type DynamicPresetDefinition,
  type DynamicPresetRow,
  ALL_EXPERT_TOOL_DOMAINS,
  MANAGED_DOMAIN_RULES,
  computeDeniedTools,
  resolveManagedToolDomain,
  DEFAULT_MARKET_EXPERTS,
  SYSTEM_PRESET_METADATA,
  findMarketExpertById,
  isMarketExpertId,
  resolveExpertPersonaText,
  getMarketExpertStatus,
  installMarketExpertPreset,
  disableMarketExpertPreset,
  materializeEnabledMarketExperts,
  reconcileMarketExperts,
  expertLedgerPath,
  readExpertLedger,
  writeExpertLedger,
  markExpertInstalled,
  markExpertDisabled,
  ExpertPresetRuntime,
  buildMarketExpertPluginRows,
  buildMarketExpertPresetDefinition,
  agentPresetCordis,
  healAgentPresetCordis,
  healInstalledAgentPresets,
  writeAgentPreset,
}

/**
 * 官方 `@deepseek-ai/dsh-client-ui-agent-preset` 的 seat 控制器在收到
 * `settings/document-updated`（命名空间 `agent-preset-registry`）时重读列表，
 * 市场安装/禁用/启动恢复后由 host 注入此钩子广播一次，免重启即时可见。
 */
let agentPresetsNotify: (() => void) | null = null

export function setAgentPresetsNotify(fn: (() => void) | null): void {
  agentPresetsNotify = typeof fn === 'function' ? fn : null
}

function notifyAgentPresetsChanged(): void {
  try {
    agentPresetsNotify?.()
  } catch (err) {
    console.warn(`[omnimux-market] agentPresetsNotify failed: ${err instanceof Error ? err.message : String(err)}`)
  }
}

/**
 * 官方 `ctx.agentPresets.list()` 发现服务注入点。
 * 专家市场以官方动态注册表为唯一运行态权威数据源。
 */
let agentPresetsProvider: (() => Promise<DiscoveredPresetRef[] | unknown[]>) | null = null

export function setAgentPresetsProvider(fn: (() => Promise<DiscoveredPresetRef[] | unknown[]>) | null): void {
  agentPresetsProvider = typeof fn === 'function' ? fn : null
}

/**
 * 动态专家注册运行时注入点（host 侧注入 `ExpertPresetRuntime`）。
 */
let expertPresetRuntime: ExpertPresetRuntime | null = null

export function setExpertPresetRuntime(runtime: ExpertPresetRuntime | null): void {
  expertPresetRuntime = runtime ?? null
}

export interface SkillsRuntimeProvider {
  list?: () => Promise<Array<{ name?: string; provider?: string }>>
  get?: (slug: string) => Promise<{ content?: string } | undefined>
}

/**
 * DSH 原生 `ctx.skills` 运行时只读注入点（host 侧注入），用于：
 * 1. `handleSkillList` 汇报真实运行态 Provider 可用技能（排除远端目录占位 `omnimux-catalog`）；
 * 2. `handleTryAttach` 在本地包未命中时向运行态 `ctx.skills.get(slug)` 解析正文。
 */
let skillsRuntimeProvider: SkillsRuntimeProvider | null = null

export function setSkillsRuntimeProvider(provider: SkillsRuntimeProvider | null): void {
  skillsRuntimeProvider = provider ?? null
}

let activeProfileContextProvider: (() => ActiveProfileContext) | null = null

export function setActiveProfileContextProvider(fn: (() => ActiveProfileContext) | null): void {
  activeProfileContextProvider = typeof fn === 'function' ? fn : null
}

async function listLiveRuntimeProviderSlugs(): Promise<string[]> {
  if (!skillsRuntimeProvider || typeof skillsRuntimeProvider.list !== 'function') return []
  try {
    const entries = await skillsRuntimeProvider.list()
    if (!Array.isArray(entries)) return []
    const out: string[] = []
    const seen = new Set<string>()
    for (const entry of entries) {
      const slug = String(entry?.name || '').trim()
      if (!slug || seen.has(slug)) continue
      // `omnimux-catalog` 暴露全量目录（含未安装远端 git 项），不代表已安装/已注册的运行态技能
      if (String(entry?.provider || '') === 'omnimux-catalog') continue
      seen.add(slug)
      out.push(slug)
    }
    return out
  } catch (err) {
    console.warn(`[omnimux-market] skillsRuntimeProvider.list failed: ${err instanceof Error ? err.message : String(err)}`)
    return []
  }
}

interface ApiContext {
  req: IncomingMessage
  res: ServerResponse
  cfg: PluginConfig
  url: URL
  body: Record<string, any>
  method: string
}

type ApiMethodHandler = (ctx: ApiContext) => Promise<void> | void

// --- 独立领域 Handler 路由实现 ---

async function handleSearch(ctx: ApiContext): Promise<void> {
  const { body, url, cfg, res } = ctx
  const query = String(body.query || url.searchParams.get('query') || '').trim()
  const category = parseCategory(body.category || url.searchParams.get('category'))
  const explicit = Number(body.limit)
  const limit = Number.isFinite(explicit) && explicit > 0 ? clamp(explicit, 1, 80) : cfg.maxResults
  const offset = Math.max(0, Math.floor(Number(body.offset) || 0))
  const installedList = await listInstalled(cfg.skillsDir)
  const installed = new Set(installedList.map((it) => String(it.slug || '').trim().toLowerCase()).filter(Boolean))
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
  })
  void attachRatings(result.items, cfg).catch(() => {})
  return sendJson(res, 200, { ok: true, ...result })
}

async function handleRatings(ctx: ApiContext): Promise<void> {
  const { body, url, cfg, res } = ctx
  const rawSlugs = Array.isArray(body.slugs)
    ? body.slugs
    : String(body.slugs || url.searchParams.get('slugs') || '').split(',')
  const slugs = rawSlugs.map((s) => String(s || '').trim()).filter(Boolean).slice(0, 24)
  const ratings: Record<string, number> = {}
  await Promise.all(
    slugs.map(async (slug) => {
      try {
        const score = await fetchEvalScore(slug, cfg)
        if (score != null) ratings[slug] = score
      } catch {}
    }),
  )
  return sendJson(res, 200, { ok: true, ratings })
}

async function handleSkillInstall(ctx: ApiContext): Promise<void> {
  const { req, res, body, url, cfg } = ctx
  if (!trustedRestartRequest(req)) return sendJson(res, 403, { ok: false, error: 'install is limited to same-origin requests' })
  const slug = String(body.slug || url.searchParams.get('slug') || '').trim()
  if (!slug) return sendJson(res, 400, { ok: false, error: '缺少 slug' })
  const version = String(body.version || url.searchParams.get('version') || '').trim()
  const result = await installSkill(slug, cfg, undefined, undefined, version || undefined, body.catalogId ? String(body.catalogId) : undefined)
  invalidateCatalogMemos()
  return sendJson(res, 200, { ok: true, ...result })
}

async function handleSkillList(ctx: ApiContext): Promise<void> {
  const [items, providerSlugs] = await Promise.all([
    listInstalled(ctx.cfg.skillsDir),
    listLiveRuntimeProviderSlugs(),
  ])
  return sendJson(ctx.res, 200, { ok: true, skillsDir: ctx.cfg.skillsDir, items, providerSlugs })
}

async function handleSkillUninstall(ctx: ApiContext): Promise<void> {
  const { req, res, body, url, cfg } = ctx
  if (!trustedRestartRequest(req)) return sendJson(res, 403, { ok: false, error: 'uninstall is limited to same-origin requests' })
  const slug = String(body.slug || url.searchParams.get('slug') || '').trim()
  if (!slug) return sendJson(res, 400, { ok: false, error: '缺少 slug' })
  const result = await uninstallSkill(slug, cfg.skillsDir)
  invalidateCatalogMemos()
  return sendJson(res, 200, { ok: true, ...result })
}

async function handleTryAttach(ctx: ApiContext): Promise<void> {
  const { req, res, body, url, cfg } = ctx
  if (!trustedRestartRequest(req)) return sendJson(res, 403, { ok: false, error: 'tryAttach is limited to same-origin requests' })
  const sessionId = String(body.sessionId || url.searchParams.get('sessionId') || '').trim()
  const slugRaw = String(body.slug || url.searchParams.get('slug') || '').trim()
  if (!sessionId) return sendJson(res, 400, { ok: false, error: '缺少 sessionId' })
  if (!slugRaw) return sendJson(res, 400, { ok: false, error: '缺少 slug' })
  let slug = slugRaw
  try {
    slug = parseSlug(slugRaw)
  } catch {
    slug = slugRaw.toLowerCase()
  }
  const catalogId = String(body.catalogId || url.searchParams.get('catalogId') || '').trim()
  const title = String(body.title || body.name || slug).trim()
  const roots = expertRoots()
  let bodyText = loadSkillBody(roots.home, slug)
  const catalogItem = findCatalogSkill(slug, catalogId || undefined)
  if (!bodyText && catalogItem) {
    bodyText = readCatalogSkillMarkdown(catalogItem, roots)
  }
  if (!bodyText) {
    bodyText = readLocalBundledSkillMarkdown(slug, roots.packageRoot)
  }
  if (!bodyText && skillsRuntimeProvider && typeof skillsRuntimeProvider.get === 'function') {
    try {
      const def = await skillsRuntimeProvider.get(slug)
      if (def && typeof def.content === 'string' && def.content.trim()) {
        bodyText = def.content
      }
    } catch (err) {
      console.warn(`[omnimux-market] skillsRuntimeProvider.get(${slug}) failed: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  if (!bodyText) {
    try {
      bodyText = await peekSkillMarkdown(slug, cfg)
    } catch (err) {
      console.warn(`[omnimux-market] peekSkillMarkdown(${slug}) failed: ${err instanceof Error ? err.message : String(err)}`)
      bodyText = ''
    }
  }
  const saved = writeSessionTrial(roots.home, sessionId, {
    slug,
    title: title || catalogItem?.title || slug,
    catalogId: catalogId || String(catalogItem?.id || ''),
    body: bodyText,
  })
  return sendJson(res, 200, {
    ok: true,
    attached: true,
    installed: false,
    sessionId,
    slug: saved.slug,
    title: saved.title,
    hasBody: Boolean(saved.body),
  })
}

function handleTryDetach(ctx: ApiContext): void {
  const { req, res, body, url } = ctx
  if (!trustedRestartRequest(req)) return sendJson(res, 403, { ok: false, error: 'tryDetach is limited to same-origin requests' })
  const sessionId = String(body.sessionId || url.searchParams.get('sessionId') || '').trim()
  if (!sessionId) return sendJson(res, 400, { ok: false, error: '缺少 sessionId' })
  const cleared = clearSessionTrial(expertRoots().home, sessionId)
  return sendJson(res, 200, { ok: true, attached: false, sessionId, cleared })
}

async function handleConfigRoute(ctx: ApiContext): Promise<void> {
  const { req, res, body, cfg } = ctx
  if (body.save) {
    if (!trustedRestartRequest(req)) {
      return sendJson(res, 403, { ok: false, error: 'config save is limited to same-origin requests' })
    }
    const validationError = validateConfigPatchInput(body)
    if (validationError) {
      return sendJson(res, 400, { ok: false, error: validationError })
    }
    assignConfig(cfg, sanitizePatch(body))
    writeOverlay(cfg)
    configureHttpJsonCache({ ttlMs: Math.max(15, cfg.plazaCacheTtlSec) * 1000 })
  }
  return sendJson(res, 200, { ok: true, ...publicConfig(cfg) })
}

function handleUpdateCheck(ctx: ApiContext): void {
  return sendJson(ctx.res, 200, { ok: true, disabled: true, reason: 'fork 已禁用自更新，更新走 omnimux-client 仓库' })
}

function handleUpdate(ctx: ApiContext): void {
  return sendJson(ctx.res, 200, { ok: true, disabled: true, reason: 'fork 已禁用自更新，更新走 omnimux-client 仓库' })
}

async function handlePluginCategoriesRoute(ctx: ApiContext): Promise<void> {
  const items = await listPluginCategories(ctx.cfg)
  return sendJson(ctx.res, 200, { ok: true, items })
}

async function handleInstalledPluginsRoute(ctx: ApiContext): Promise<void> {
  const context = activeProfileContextProvider ? activeProfileContextProvider() : {}
  const result = await listInstalledProductPlugins(ctx.cfg, context)
  return sendJson(ctx.res, 200, { ok: true, ...result })
}

async function handlePluginsRoute(ctx: ApiContext): Promise<void> {
  const { body, url, cfg, res } = ctx
  try {
    const q = body.q ?? body.query ?? url.searchParams.get('q')
    const scope = body.scope ?? url.searchParams.get('scope')
    const category = body.category ?? url.searchParams.get('category')
    const sort = body.sort ?? url.searchParams.get('sort')
    const page = body.page ?? url.searchParams.get('page')
    const pageSize = body.pageSize ?? body.limit ?? url.searchParams.get('page_size') ?? url.searchParams.get('pageSize')
    const result = await listPlugins(cfg, { q, scope, category, sort, page, pageSize })
    return sendJson(res, 200, { ok: true, ...result })
  } catch (err: unknown) {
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
      })
    }
    throw err
  }
}

async function handlePluginInstallRoute(ctx: ApiContext): Promise<void> {
  const { req, res, body, url, cfg } = ctx
  if (!trustedRestartRequest(req)) return sendJson(res, 403, { ok: false, error: 'pluginInstall is limited to same-origin requests' })
  const owner = body.owner ?? url.searchParams.get('owner')
  const name = body.name ?? url.searchParams.get('name')
  const fullName = body.fullName ?? url.searchParams.get('fullName')
  const result = await withPluginInstallLock(() => installMarketPlugin({ owner, name, fullName }, cfg))
  return sendJson(res, 200, { ok: true, ...result })
}

function handlePluginInstallStatusRoute(ctx: ApiContext): void {
  return sendJson(ctx.res, 200, {
    ok: true,
    ...publicInstallStatus(),
    busy: isPluginInstallBusy() || progress.active,
    restart: true,
    boot: BOOT_ID,
  })
}

function handlePluginInstallCancelRoute(ctx: ApiContext): void {
  const { req, res } = ctx
  if (!trustedRestartRequest(req)) {
    return sendJson(res, 403, { ok: false, error: 'pluginInstallCancel is limited to same-origin requests' })
  }
  const cancelled = cancelPluginInstall()
  return sendJson(res, 200, { ok: true, cancelled })
}

function handlePluginRestartRoute(ctx: ApiContext): void {
  const { req, res } = ctx
  if (!trustedRestartRequest(req)) return sendJson(res, 403, { ok: false, error: 'restart is limited to same-origin requests' })
  if (isPluginInstallBusy() || progress.active) return sendJson(res, 409, { ok: false, error: 'cannot restart while a plugin operation is running' })
  if (restarting) return sendJson(res, 409, { ok: false, error: 'restart already scheduled' })
  restarting = true
  try {
    const result = scheduleRestart(servingPort(req))
    return sendJson(res, 202, { ok: true, pid: result.pid, helperPid: result.helperPid, via: result.via })
  } catch (err) {
    restarting = false
    throw err
  }
}

async function handleSkillDetail(ctx: ApiContext): Promise<void> {
  const { body, url, cfg, res } = ctx
  const slug = parseSlug(String(body.slug || url.searchParams.get('slug') || ''))
  const installed = await installedSlugs(cfg.skillsDir)
  const catalogId = body.catalogId ? String(body.catalogId) : undefined
  const catalogItem = findCatalogSkill(slug, catalogId)
  const tab = String(body.tab || url.searchParams.get('tab') || 'readme')
  if (catalogItem?.origin === 'third-party' && catalogItem?.source?.type === 'git') {
    const card = catalogItemToCard(catalogItem, catalogSkillChannel(catalogItem) || 'workbuddy', cfg, installed)
    return sendJson(res, 200, { ok: true, card, tab, content: { ok: true } })
  }
  let card = await fetchSkillCard(slug, cfg, installed)
  // 官方 catalog 条目（含 session-guide）优先合并本地字段，避免远程详情冲掉安装分流标记
  if (catalogItem) {
    const local = catalogItemToCard(catalogItem, catalogSkillChannel(catalogItem) || 'custom', cfg, installed)
    card = card ? { ...card, ...local, installed: Boolean(local.installed || installed.has(local.slug) || card.installed) } : local
  }
  const content = await fetchSkillTab(slug, tab, cfg)
  return sendJson(res, 200, { ok: true, card, tab, content })
}

function resolveExploreDirectory(slug: string, skillsDir: string): string {
  const pkgRoot = packageRoot()
  const catalogItem = findCatalogSkill(slug)
  const pluginSkillMd = catalogItem?.source?.type === 'plugin'
    ? resolvePluginSkillFile(catalogItem.source, pkgRoot)
    : ''
  const candidates = [
    join(skillsDir, slug),
    join(dshHome(), 'skills', slug),
    join(process.env.HOME || '', '.dsh/skills', slug),
    resolveLocalBundledSkillDir(slug, pkgRoot),
    pluginSkillMd ? dirname(pluginSkillMd) : '',
    join(pkgRoot, 'catalog/experts', slug),
  ].filter(Boolean)
  for (const c of candidates) {
    if (existsSync(join(c, 'SKILL.md'))) return c
  }
  return ''
}

function handleSkillContent(ctx: ApiContext): void {
  const { body, url, cfg, res } = ctx
  const slug = parseSlug(String(body.slug || url.searchParams.get('slug') || ''))
  if (!slug) return sendJson(res, 400, { ok: false, error: '缺少 slug' })

  const skillDir = resolveExploreDirectory(slug, cfg.skillsDir)
  if (!skillDir) {
    const catalogItem = findCatalogSkill(slug)
    if (catalogItem?.origin === 'third-party' && catalogItem?.source?.type === 'git') {
      return sendJson(res, 200, {
        ok: true,
        found: false,
        external: true,
        catalog: catalogItemToCard(catalogItem, catalogSkillChannel(catalogItem) || 'workbuddy', cfg),
      })
    }
    return sendJson(res, 200, { ok: true, found: false })
  }

  try {
    const files = readdirSync(skillDir, { withFileTypes: true })
    const tree: Array<{ name: string, isDir: boolean, children?: string[] }> = []
    for (const f of files) {
      if (f.name.startsWith('.')) continue
      if (f.isDirectory()) {
        let children: string[] = []
        try {
          children = readdirSync(join(skillDir, f.name)).filter((c) => !c.startsWith('.'))
        } catch {}
        tree.push({ name: f.name, isDir: true, children })
      } else {
        tree.push({ name: f.name, isDir: false })
      }
    }
    const skillMd = readFileSync(join(skillDir, 'SKILL.md'), 'utf8')
    let metaYaml = ''
    if (existsSync(join(skillDir, 'meta.yaml'))) {
      metaYaml = readFileSync(join(skillDir, 'meta.yaml'), 'utf8')
    }
    return sendJson(res, 200, { ok: true, found: true, tree, skillMd, metaYaml })
  } catch {}
  return sendJson(res, 200, { ok: true, found: false })
}

async function handleSkillTab(ctx: ApiContext): Promise<void> {
  const { body, url, cfg, res } = ctx
  const slug = parseSlug(String(body.slug || url.searchParams.get('slug') || ''))
  const tab = String(body.tab || url.searchParams.get('tab') || '').trim()
  if (!tab) return sendJson(res, 400, { ok: false, error: '缺少 tab' })
  const result = await fetchSkillTab(slug, tab, cfg)
  return sendJson(res, 200, { ok: true, slug, ...result })
}

let homeOrderPathsForTests: { state: string, catalog: string } | null = null

/**
 * 测试接缝：覆盖首页自定义排序的 state/catalog 路径；传 null 恢复默认。
 * 仅测试使用（生产读取 DSH_HOME 与包内 catalog）。
 */
export function setHomeOrderPathsForTests(paths: { state: string, catalog: string } | null): void {
  homeOrderPathsForTests = paths
}

/** 用户可写的自定义排序覆盖文件；catalog 内的 homeRecommendations 是打包默认，永不被运行时改写。 */
export function homeOrderStatePath(): string {
  return homeOrderPathsForTests?.state ?? join(dshHome(), 'omnimux-market-home-order.json')
}

function homeOrderCatalogPath(): string {
  return homeOrderPathsForTests?.catalog ?? join(packageRoot(), 'catalog', 'skill-recommendations.json')
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function errorCode(err: unknown): string {
  const code = (err as NodeJS.ErrnoException | null)?.code
  return typeof code === 'string' && code ? code : 'unknown'
}

/** 读取用户覆盖文件；缺失/损坏一律按「无自定义排序」处理（读侧容错）。 */
function readHomeOrderState(statePath: string): string[] | null {
  try {
    const raw = JSON.parse(readFileSync(statePath, 'utf8'))
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.order)) return null
    return raw.order.map(String)
  } catch {
    return null
  }
}

/** 读取打包默认排序；缺失/损坏返回空数组（GET 读侧降级，不升级为 5xx）。 */
function readCatalogHomeOrder(catalogPath: string): string[] {
  try {
    if (!existsSync(catalogPath)) return []
    const raw = JSON.parse(readFileSync(catalogPath, 'utf8'))
    return Array.isArray(raw?.homeRecommendations) ? raw.homeRecommendations.map(String) : []
  } catch {
    return []
  }
}

/**
 * 写入用户自定义排序（Issue #3509）：只写 DSH_HOME 覆盖文件，catalog 保持打包默认。
 * 写盘失败抛错由 handler 映射为 5xx；错误文案只含固定描述与错误码，不回传路径。
 */
export function writeHomeOrderState(statePath: string, order: string[]): void {
  const tmpPath = `${statePath}.tmp-${process.pid}-${Date.now()}`
  try {
    // A brand-new DSH_HOME may not exist yet; create only the parent directory.
    mkdirSync(dirname(statePath), { recursive: true })
    writeFileSync(tmpPath, `${JSON.stringify({ version: 1, order, updatedAt: new Date().toISOString() }, null, 2)}\n`)
    renameSync(tmpPath, statePath)
  } catch (err) {
    throw new Error(`home order state not writable (${errorCode(err)})`)
  } finally {
    if (existsSync(tmpPath)) {
      try {
        rmSync(tmpPath, { force: true })
      } catch (cleanupError) {
        console.warn(`[omnimux-market] failed to remove stale home order temp file (${errorCode(cleanupError)})`)
      }
    }
  }
}

/** 清除用户覆盖 = 恢复打包默认排序（Issue #3509）。 */
export function clearHomeOrderState(statePath: string): void {
  try {
    rmSync(statePath, { force: true })
  } catch (err) {
    throw new Error(`home order state not writable (${errorCode(err)})`)
  }
}

function handleHomeCustomOrder(ctx: ApiContext): void {
  const { req, res, body } = ctx
  const statePath = homeOrderStatePath()
  const catalogPath = homeOrderCatalogPath()
  if (req.method === 'POST') {
    // Mutating path: same rule as the other mutating methods (Issue #3509).
    if (!trustedRestartRequest(req)) {
      return sendJson(res, 403, { ok: false, error: 'home custom order is limited to same-origin requests' })
    }
    if (!Array.isArray(body.order)) {
      return sendJson(res, 400, { ok: false, error: 'order must be an array' })
    }
    const order = body.order.map(String)
    try {
      // Empty array is the documented reset: drop the override and fall back to the
      // packaged default catalog instead of overwriting that default with [].
      if (order.length > 0) writeHomeOrderState(statePath, order)
      else clearHomeOrderState(statePath)
    } catch (err) {
      return sendJson(res, 500, { ok: false, error: `home custom order not saved: ${errorText(err)}` })
    }
    return sendJson(res, 200, { ok: true, order })
  }
  const customOrder = readHomeOrderState(statePath)
  const hasCustom = Boolean(customOrder && customOrder.length > 0)
  const order = hasCustom ? (customOrder as string[]) : readCatalogHomeOrder(catalogPath)
  return sendJson(res, 200, { ok: true, order, source: hasCustom ? 'custom' : 'default' })
}

async function handleExpertMarketList(ctx: ApiContext): Promise<void> {
  const home = expertRoots().home
  let official: DiscoveredPresetRef[] = []
  try {
    if (expertPresetRuntime) {
      official = await expertPresetRuntime.listOfficial()
    } else if (typeof agentPresetsProvider === 'function') {
      const res = await agentPresetsProvider()
      if (Array.isArray(res)) official = res as DiscoveredPresetRef[]
    }
  } catch (err) {
    console.warn(`[omnimux-market] failed to query official agentPresets.list(): ${errorText(err)}`)
  }
  const items = reconcileMarketExperts(home, official)
  return sendJson(ctx.res, 200, { ok: true, items })
}

async function handleExpertMarketInstall(ctx: ApiContext): Promise<void> {
  const { body, url, res } = ctx
  const id = String(body.id || url.searchParams.get('id') || '').trim()
  if (!id) return sendJson(res, 400, { ok: false, error: '缺少 id' })
  const exp = findMarketExpertById(id)
  if (!exp) return sendJson(res, 400, { ok: false, error: `unknown expert ${id}` })
  if (!expertPresetRuntime) {
    return sendJson(res, 503, { ok: false, error: '当前运行环境未接入 Agent 预设注册服务，无法安装专家' })
  }
  try {
    const result = await expertPresetRuntime.install(exp, { notify: false })
    notifyAgentPresetsChanged()
    return sendJson(res, 200, { ok: true, id: result.id, status: result.status, ...(result.already ? { already: true } : {}) })
  } catch (err) {
    return sendJson(res, 500, { ok: false, error: errorText(err) })
  }
}

async function handleExpertMarketDisable(ctx: ApiContext): Promise<void> {
  const { body, url, res } = ctx
  const id = String(body.id || url.searchParams.get('id') || '').trim()
  if (!id) return sendJson(res, 400, { ok: false, error: '缺少 id' })
  if (!isMarketExpertId(id)) {
    return sendJson(res, 400, { ok: false, error: `preset ${id} cannot be disabled via expert market` })
  }
  if (!expertPresetRuntime) {
    return sendJson(res, 503, { ok: false, error: '当前运行环境未接入 Agent 预设注册服务，无法禁用专家' })
  }
  try {
    const result = await expertPresetRuntime.disable(id, { notify: false })
    notifyAgentPresetsChanged()
    return sendJson(res, 200, { ok: true, id: result.id, status: result.status })
  } catch (err) {
    return sendJson(res, 500, { ok: false, error: errorText(err) })
  }
}

function handleExperts(ctx: ApiContext): void {
  const doc = decorateCatalog(loadCatalog(), expertRoots())
  const titles = new Map(doc.categories.map((c: { id: string, title: string }) => [c.id, c.title]))
  const items = doc.items
    .filter((it: { tab: string }) => it.tab === 'experts')
    .map((it: Record<string, unknown>) => catalogCard(it, titles.get(String(it.category)) || ''))
  const categories = doc.categories.filter((c: { tab: string }) => c.tab === 'experts')
  return sendJson(ctx.res, 200, { ok: true, items, categories })
}

function handleConnectors(ctx: ApiContext): void {
  const { items, categories } = listMarketplaceConnectors()
  return sendJson(ctx.res, 200, { ok: true, items, categories, source: 'workbuddy-marketplace' })
}

async function handleCatalogInstall(ctx: ApiContext): Promise<void> {
  const { req, res, body, url } = ctx
  if (!trustedRestartRequest(req)) return sendJson(res, 403, { ok: false, error: 'catalogInstall is limited to same-origin requests' })
  const id = String(body.id || url.searchParams.get('id') || '').trim()
  if (!id) return sendJson(res, 400, { ok: false, error: '缺少 id' })
  const result = await withConnectorPatchLock(() =>
    Promise.resolve(installItem({ catalog: loadCatalog(), id, ...expertRoots() }) as Record<string, unknown>),
  )
  return sendJson(res, 200, { ok: true, ...result })
}

function handleCatalogSummon(ctx: ApiContext): void {
  const { req, res, body, url } = ctx
  if (!trustedRestartRequest(req)) return sendJson(res, 403, { ok: false, error: 'catalogSummon is limited to same-origin requests' })
  const id = String(body.id || url.searchParams.get('id') || '').trim()
  if (!id) return sendJson(res, 400, { ok: false, error: '缺少 id' })
  const sessionState = body.sessionState === 'blank' ? 'blank' : 'locked'
  const catalog = loadCatalog()
  const item = findItem(catalog, id) as Record<string, unknown> | undefined
  const result = summonItem({ catalog, id, sessionState, ...expertRoots() }) as Record<string, unknown>
  const sessionId = String(body.sessionId || url.searchParams.get('sessionId') || '').trim()
  let attached = false
  if (sessionId && result.skill) {
    writeSessionExpert(expertRoots().home, sessionId, {
      id: String(result.id || id),
      skill: String(result.skill),
      title: String(item?.title || result.id || id),
      kind: String(item?.kind || 'expert') as 'expert' | 'team',
    })
    attached = true
  }
  return sendJson(res, 200, { ok: true, ...result, attached, sessionId: attached ? sessionId : '' })
}

async function handleCatalogUninstall(ctx: ApiContext): Promise<void> {
  const { req, res, body, url } = ctx
  if (!trustedRestartRequest(req)) return sendJson(res, 403, { ok: false, error: 'catalogUninstall is limited to same-origin requests' })
  const id = String(body.id || url.searchParams.get('id') || '').trim()
  if (!id) return sendJson(res, 400, { ok: false, error: '缺少 id' })
  const item = findItem(loadCatalog(), id)
  if (!item) return sendJson(res, 400, { ok: false, error: `unknown item ${id}` })
  if (item.kind !== 'connector') return sendJson(res, 400, { ok: false, error: `item ${id} is not a connector` })
  await withConnectorPatchLock(async () => {
    removeMcpRow(expertRoots().profileDir, item)
  })
  return sendJson(res, 200, { ok: true, id, installed: false, kind: 'connector' })
}

/**
 * 套件一键安装：技能摊平进技能库、规则写进所选 AGENTS.md、Agent 落成 preset。
 * 单环节失败不抛错——`ok: true` 上带 `partial: true` 与 `failed[]`，客户端按回执
 * 标注未完成项；只有整包装不下来（找不到套件、包未落盘）才走 500。
 */
async function handleSuiteInstall(ctx: ApiContext): Promise<void> {
  const { req, res, body, url } = ctx
  if (!trustedRestartRequest(req)) return sendJson(res, 403, { ok: false, error: 'suiteInstall is limited to same-origin requests' })
  const id = String(body.id || url.searchParams.get('id') || '').trim()
  if (!id) return sendJson(res, 400, { ok: false, error: '缺少 id' })
  const catalog = loadCatalog()
  const item = findItem(catalog, id) as unknown as SuiteItem | undefined
  if (!item) return sendJson(res, 400, { ok: false, error: `unknown item ${id}` })
  if (item.kind !== 'suite') return sendJson(res, 400, { ok: false, error: `item ${id} is not a suite` })
  const ruleTarget: SuiteRuleTarget = String(body.ruleTarget || url.searchParams.get('ruleTarget') || '').trim() === 'global' ? 'global' : 'project'
  const projectDir = String(body.projectDir || url.searchParams.get('projectDir') || '').trim()
  try {
    const result = await withConnectorPatchLock(() =>
      Promise.resolve(installSuite({
        catalog: catalog as unknown as { items: SuiteItem[] },
        item,
        ...expertRoots(),
        ruleTarget,
        projectDir: projectDir || undefined,
      })),
    )
    return sendJson(res, 200, { ok: true, ...result })
  } catch (err) {
    const status = err instanceof HttpError && err.status && err.status >= 400 && err.status < 600 ? err.status : 500
    return sendJson(res, status, { ok: false, error: err instanceof Error ? err.message : String(err) })
  }
}

/** 套件卸载：摘托管段、删 preset、技能按既有卸载语义删除；三者都幂等。 */
async function handleSuiteUninstall(ctx: ApiContext): Promise<void> {
  const { req, res, body, url } = ctx
  if (!trustedRestartRequest(req)) return sendJson(res, 403, { ok: false, error: 'suiteUninstall is limited to same-origin requests' })
  const id = String(body.id || url.searchParams.get('id') || '').trim()
  if (!id) return sendJson(res, 400, { ok: false, error: '缺少 id' })
  const item = findItem(loadCatalog(), id) as unknown as SuiteItem | undefined
  if (!item) return sendJson(res, 400, { ok: false, error: `unknown item ${id}` })
  if (item.kind !== 'suite') return sendJson(res, 400, { ok: false, error: `item ${id} is not a suite` })
  const rawTarget = String(body.ruleTarget || url.searchParams.get('ruleTarget') || '').trim()
  const ruleTarget = rawTarget === 'global' || rawTarget === 'project' ? (rawTarget as SuiteRuleTarget) : undefined
  const projectDir = String(body.projectDir || url.searchParams.get('projectDir') || '').trim()
  try {
    const result = await withConnectorPatchLock(() =>
      uninstallSuite({
        item,
        home: expertRoots().home,
        ruleTarget,
        projectDir: projectDir || undefined,
      }),
    )
    return sendJson(res, 200, { ok: true, ...result })
  } catch (err) {
    const status = err instanceof HttpError && err.status && err.status >= 400 && err.status < 600 ? err.status : 500
    return sendJson(res, status, { ok: false, error: err instanceof Error ? err.message : String(err) })
  }
}

const API_ROUTE_TABLE: Record<string, ApiMethodHandler> = {
  search: handleSearch,
  ratings: handleRatings,
  install: handleSkillInstall,
  list: handleSkillList,
  uninstall: handleSkillUninstall,
  config: handleConfigRoute,
  updateCheck: handleUpdateCheck,
  update: handleUpdate,
  pluginCategories: handlePluginCategoriesRoute,
  plugins: handlePluginsRoute,
  installedPlugins: handleInstalledPluginsRoute,
  pluginInstall: handlePluginInstallRoute,
  pluginInstallCancel: handlePluginInstallCancelRoute,
  pluginInstallStatus: handlePluginInstallStatusRoute,
  pluginRestart: handlePluginRestartRoute,
  detail: handleSkillDetail,
  skillTab: handleSkillTab,
  skillContent: handleSkillContent,
  exploreFile: handleSkillContent,
  homeCustomOrder: handleHomeCustomOrder,
  expertMarketList: handleExpertMarketList,
  expertMarketInstall: handleExpertMarketInstall,
  expertMarketDisable: handleExpertMarketDisable,
  experts: handleExperts,
  connectors: handleConnectors,
  catalogInstall: handleCatalogInstall,
  catalogSummon: handleCatalogSummon,
  catalogUninstall: handleCatalogUninstall,
  suiteInstall: handleSuiteInstall,
  suiteUninstall: handleSuiteUninstall,
  tryAttach: handleTryAttach,
  tryDetach: handleTryDetach,
}

export async function handleApi(req: IncomingMessage, res: ServerResponse, cfg: PluginConfig): Promise<void> {
  try {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const body = req.method === 'POST' ? await readBody(req) : {}
    const method = String(body.method || url.searchParams.get('method') || 'search')

    const isMutating = MUTATING_METHODS.has(method) || (method === 'config' && Boolean(body.save))
    if (isMutating) {
      if (req.method !== 'POST') {
        return sendJson(res, 405, { ok: false, error: 'Method Not Allowed: mutating operations require POST' })
      }
      if (!trustedRestartRequest(req)) {
        return sendJson(res, 403, { ok: false, error: 'Forbidden: mutating operations are limited to same-origin requests' })
      }
    }

    const handler = Object.prototype.hasOwnProperty.call(API_ROUTE_TABLE, method) ? API_ROUTE_TABLE[method] : undefined
    if (handler) {
      return await handler({ req, res, cfg, url, body, method })
    }

    return sendJson(res, 400, { ok: false, error: 'unknown method' })
  } catch (err) {
    const status = err instanceof HttpError && err.status && err.status >= 400 && err.status < 600 ? err.status : 500
    return sendJson(res, status, { ok: false, error: err instanceof Error ? err.message : String(err) })
  }
}

function detectImageContentType(fileName: string): string {
  const ext = fileName.slice(fileName.lastIndexOf('.')).toLowerCase()
  if (ext === '.webp') return 'image/webp'
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg'
  if (ext === '.svg') return 'image/svg+xml'
  if (ext === '.gif') return 'image/gif'
  return 'image/png'
}

/**
 * Where catalog cover art is served from.
 *
 * `catalog/covers` is 130 MB of images, which pushed the package to 142 MB and made
 * `npm publish` abort with EPIPE. The images live on the distribution CDN instead and
 * are cached on disk after the first fetch, so a missing local copy is not an error.
 */
export const MARKET_ASSET_CDN = 'https://dl.omnimux.ai/market'

/** Rewrite a bundled catalog asset path to its CDN location. */
export function catalogAssetUrl(target: string): string | undefined {
  if (!target.startsWith('catalog/')) return undefined
  const rel = target.slice('catalog/'.length)
  // Reject traversal and anything that is not a plain asset path.
  if (rel.length === 0 || rel.includes('..') || !/^[a-zA-Z0-9._/-]+$/u.test(rel)) return undefined
  return `${MARKET_ASSET_CDN}/${rel}`
}

function isPathContained(rootReal: string, candidateReal: string): boolean {
  const rel = relative(rootReal, candidateReal)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

function resolveContainedIconFile(
  candidate: string,
  allowedRoot: string,
  contentType: string,
): { path: string; contentType: string } | null {
  let rootReal: string
  try {
    const rootStat = lstatSync(allowedRoot)
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) return null
    rootReal = realpathSync(allowedRoot)
  } catch {
    return null
  }
  let st
  try {
    st = lstatSync(candidate)
  } catch {
    return null
  }
  if (st.isSymbolicLink() || !st.isFile() || st.size <= 0 || st.size > MAX_ICON_BYTES) return null
  let realPath: string
  try {
    realPath = realpathSync(candidate)
  } catch {
    return null
  }
  if (!isPathContained(rootReal, realPath)) return null
  return { path: realPath, contentType }
}

function readContainedIconBytes(filePath: string): Buffer {
  const st = lstatSync(filePath)
  if (st.isSymbolicLink() || !st.isFile()) {
    throw new HttpError('invalid icon file', 400)
  }
  if (st.size > MAX_ICON_BYTES) {
    throw new HttpError(`icon exceeds ${MAX_ICON_BYTES} byte limit`, 413)
  }
  const bytes = readFileSync(filePath)
  if (bytes.length > MAX_ICON_BYTES) {
    throw new HttpError(`icon exceeds ${MAX_ICON_BYTES} byte limit`, 413)
  }
  return bytes
}

function resolveLocalCoverOrAvatar(target: string): { path: string; contentType: string } | null {
  // 1. 本地 catalog 封面图与专家头像 catalog/covers/<filename>
  if (target.startsWith('catalog/covers/')) {
    const fileName = target.slice('catalog/covers/'.length)
    if (/^(?:home\/|skills\/)?[a-z0-9][a-z0-9-]*\.(png|jpg|jpeg|webp)$/.test(fileName)) {
      const coversRoot = join(packageRoot(), 'catalog', 'covers')
      const resolved = resolveContainedIconFile(join(coversRoot, fileName), coversRoot, detectImageContentType(fileName))
      if (resolved) return resolved
    }
  }

  // 2. 本地 catalog 专家头像 catalog/avatars/<path>
  if (target.startsWith('catalog/avatars/')) {
    const rel = target.slice('catalog/avatars/'.length)
    if (/^[a-zA-Z0-9._/-]+\.(png|jpg|jpeg|webp)$/i.test(rel) && !rel.includes('..')) {
      const avatarsRoot = join(packageRoot(), 'catalog', 'avatars')
      const resolved = resolveContainedIconFile(join(avatarsRoot, rel), avatarsRoot, detectImageContentType(rel))
      if (resolved) return resolved
    }
  }

  // 3. 映射 workbuddyskills 远程 URL 到本地已有专家库真源，零云端请求
  const wbMatch = target.match(/^https:\/\/raw\.githubusercontent\.com\/infometa\/workbuddyskills\/(?:main|master)\/experts\/([a-zA-Z0-9._-]+)\/avatars\/([a-zA-Z0-9._-]+\.(?:png|jpg|jpeg|webp))$/)
  if (wbMatch) {
    const [, expertId, fileName] = wbMatch
    const contentType = detectImageContentType(fileName)
    const candidates: Array<[string, string]> = [
      [join(packageRoot(), 'catalog', 'avatars', expertId, fileName), join(packageRoot(), 'catalog', 'avatars')],
      [join(packageRoot(), 'catalog', 'experts', expertId, 'avatars', fileName), join(packageRoot(), 'catalog', 'experts')],
      [join(packageRoot(), 'catalog', 'covers', `${expertId}-${fileName}`), join(packageRoot(), 'catalog', 'covers')],
      [join(packageRoot(), 'catalog', 'covers', fileName), join(packageRoot(), 'catalog', 'covers')],
    ]
    for (const [candidate, root] of candidates) {
      const resolved = resolveContainedIconFile(candidate, root, contentType)
      if (resolved) return resolved
    }
    const wbCacheDir = join(homedir(), '.workbuddy', 'plugins', 'cache', 'experts', expertId)
    if (existsSync(wbCacheDir)) {
      try {
        const versions = readdirSync(wbCacheDir)
        for (const v of versions) {
          const resolved = resolveContainedIconFile(join(wbCacheDir, v, 'avatars', fileName), wbCacheDir, contentType)
          if (resolved) return resolved
        }
      } catch (err) {
        console.warn(`[omnimux-market] failed to scan workbuddy avatar cache: ${errorText(err)}`)
      }
    }
  }

  return null
}

function resolveValidatedAvatarCacheDir(createIfMissing: boolean): string | null {
  try {
    const home = dshHome()
    if (createIfMissing && !existsSync(home)) mkdirSync(home, { recursive: true })
    const homeReal = realpathSync(home)
    const cacheParent = join(home, 'cache')
    const cacheDir = join(cacheParent, 'market-avatars')
    for (const seg of [cacheParent, cacheDir]) {
      let exists = false
      try {
        const st = lstatSync(seg)
        if (st.isSymbolicLink() || !st.isDirectory()) return null
        exists = true
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') return null
      }
      if (!exists) {
        if (!createIfMissing) return null
        mkdirSync(seg)
      }
    }
    const realCacheDir = realpathSync(cacheDir)
    if (!isPathContained(homeReal, realCacheDir)) return null
    return realCacheDir
  } catch (err) {
    console.warn(`[omnimux-market] invalid avatar cache directory: ${errorText(err)}`)
    return null
  }
}

function applyIconSecurityHeaders(res: ServerResponse): void {
  res.setHeader('x-content-type-options', ICON_SECURITY_HEADERS['x-content-type-options'])
  res.setHeader('content-security-policy', ICON_SECURITY_HEADERS['content-security-policy'])
  res.setHeader('cross-origin-resource-policy', ICON_SECURITY_HEADERS['cross-origin-resource-policy'])
}

function isExistingRegularNonSymlink(filePath: string): boolean | 'missing' {
  try {
    const st = lstatSync(filePath)
    return !st.isSymbolicLink() && st.isFile()
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return 'missing'
    return false
  }
}

function resolveAvatarDiskCache(targetUrl: string): { path: string; contentType: string; bytes: Buffer } | null {
  try {
    const cacheDir = resolveValidatedAvatarCacheDir(false)
    if (!cacheDir) return null
    const hash = createHash('sha256').update(targetUrl).digest('hex')
    const filePath = join(cacheDir, `${hash}.bin`)
    const metaPath = join(cacheDir, `${hash}.meta.json`)
    const resolvedBin = resolveContainedIconFile(filePath, cacheDir, 'application/octet-stream')
    if (!resolvedBin) return null
    const metaStat = lstatSync(metaPath)
    if (metaStat.isSymbolicLink() || !metaStat.isFile() || metaStat.size > 16 * 1024) return null
    const realMetaPath = realpathSync(metaPath)
    if (!isPathContained(cacheDir, realMetaPath)) return null
    const meta = JSON.parse(readFileSync(realMetaPath, 'utf8')) as { contentType?: unknown }
    const safeMetaType = normalizeSafeRasterMime(typeof meta.contentType === 'string' ? meta.contentType : '')
    if (!safeMetaType) return null
    const bytes = readFileSync(resolvedBin.path)
    if (bytes.length > MAX_ICON_BYTES) return null
    const sniffed = sniffSafeRasterImageMime(bytes)
    if (!sniffed) return null
    return { path: resolvedBin.path, contentType: sniffed, bytes }
  } catch (err) {
    console.warn(`[omnimux-market] avatar cache read failed: ${errorText(err)}`)
    return null
  }
}

export function saveAvatarDiskCache(
  targetUrl: string,
  body: Buffer,
  contentType: string,
  limits?: { maxEntries?: number; maxBytes?: number },
): boolean {
  if (body.length === 0 || body.length > MAX_ICON_BYTES) return false
  const cacheDir = resolveValidatedAvatarCacheDir(true)
  if (!cacheDir) {
    console.warn('[omnimux-market] avatar cache write rejected: unsafe cache directory')
    return false
  }
  const hash = createHash('sha256').update(targetUrl).digest('hex')
  const filePath = join(cacheDir, `${hash}.bin`)
  const metaPath = join(cacheDir, `${hash}.meta.json`)
  const binState = isExistingRegularNonSymlink(filePath)
  const metaState = isExistingRegularNonSymlink(metaPath)
  if (binState === false || metaState === false) {
    console.warn('[omnimux-market] avatar cache write rejected: target is symlink or non-regular file')
    return false
  }
  const nonce = `${process.pid}.${Date.now()}.${randomBytes(6).toString('hex')}`
  const tmpBin = join(cacheDir, `${hash}.bin.${nonce}.tmp`)
  const tmpMeta = join(cacheDir, `${hash}.meta.json.${nonce}.tmp`)
  if (!isPathContained(cacheDir, resolve(tmpBin)) || !isPathContained(cacheDir, resolve(tmpMeta))) {
    console.warn('[omnimux-market] avatar cache write rejected: temp path outside cache root')
    return false
  }
  try {
    writeFileSync(tmpBin, body, { flag: 'wx' })
    renameSync(tmpBin, filePath)
    writeFileSync(tmpMeta, JSON.stringify({ url: targetUrl, contentType, savedAt: Date.now() }), { flag: 'wx' })
    renameSync(tmpMeta, metaPath)
    pruneAvatarDiskCache(cacheDir, limits)
    return true
  } catch (err) {
    console.warn(`[omnimux-market] avatar cache write failed: ${errorText(err)}`)
    for (const tmp of [tmpBin, tmpMeta]) {
      try { rmSync(tmp, { force: true }) } catch (rmErr) {
        console.warn(`[omnimux-market] failed to clean avatar temp file: ${errorText(rmErr)}`)
      }
    }
    return false
  }
}

export interface HandleIconDeps {
  lookup?: IconDnsLookup
  fetchImpl?: typeof fetch
  requestImpl?: IconHttpsRequest
  maxBytes?: number
  cacheMaxEntries?: number
  cacheMaxBytes?: number
}

export async function handleIcon(
  req: IncomingMessage,
  res: ServerResponse,
  cfg: PluginConfig,
  deps?: HandleIconDeps,
): Promise<void> {
  try {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const requested = url.searchParams.get('url') || ''
    // A catalog asset that is no longer bundled is fetched from the CDN and cached on
    // disk, exactly like a remote URL. Only the lookup key changes.
    const target = requested.startsWith('catalog/') ? (catalogAssetUrl(requested) ?? requested) : requested

    if (target.startsWith('marketplace-icon:')) {
      const resolved = resolveMarketplaceIconFile(target)
      if (resolved) {
        const bytes = readContainedIconBytes(resolved.path)
        res.statusCode = 200
        applyIconSecurityHeaders(res)
        res.setHeader('content-type', resolved.contentType)
        res.setHeader('cache-control', 'public, max-age=86400')
        res.end(bytes)
        return
      }
    }

    // 1. 本地真源（内置 covers、avatars、本地专家库镜像）优先，零网络开销
    const local = resolveLocalCoverOrAvatar(target)
    if (local) {
      const bytes = readContainedIconBytes(local.path)
      res.statusCode = 200
      applyIconSecurityHeaders(res)
      res.setHeader('content-type', local.contentType)
      res.setHeader('cache-control', 'public, max-age=86400')
      res.end(bytes)
      return
    }

    // 2. 校验远程 URL 语法与安全边界（禁止在读磁盘缓存前绕过 https / 主机 / 端口校验）
    assertSafeIconUrlSyntax(target)

    // 3. 本地持久化磁盘缓存命中，直接从本地磁盘加载，不走云端
    const cached = resolveAvatarDiskCache(target)
    if (cached) {
      res.statusCode = 200
      applyIconSecurityHeaders(res)
      res.setHeader('content-type', cached.contentType)
      res.setHeader('cache-control', 'public, max-age=86400')
      res.end(cached.bytes)
      return
    }

    const { body, contentType } = await fetchSafeIconBytes(target, {
      timeoutMs: Math.min(cfg.timeoutMs, 15000),
      userAgent: cfg.userAgent,
      maxBytes: deps?.maxBytes,
      lookup: deps?.lookup,
      fetchImpl: deps?.fetchImpl,
      requestImpl: deps?.requestImpl,
    })

    // 4. 首次拉取后持久化存入本地磁盘缓存（受条数与总容量配额约束）
    saveAvatarDiskCache(target, body, contentType, {
      maxEntries: deps?.cacheMaxEntries,
      maxBytes: deps?.cacheMaxBytes,
    })

    res.statusCode = 200
    applyIconSecurityHeaders(res)
    res.setHeader('content-type', contentType)
    res.setHeader('cache-control', 'public, max-age=86400')
    res.end(body)
  } catch (err) {
    applyIconSecurityHeaders(res)
    res.setHeader('content-type', 'text/plain; charset=utf-8')
    if (err instanceof HttpError && err.status && (err.status === 400 || err.status === 413 || err.status === 415 || err.status === 504)) {
      res.statusCode = err.status
      res.end(err.message)
      return
    }
    res.statusCode = 502
    res.end(err instanceof Error ? err.message : 'icon failed')
  }
}

async function attachRatings(items: SkillCard[], cfg: PluginConfig): Promise<void> {
  await Promise.all(
    items.filter((it) => it.channel === 'skillhub').slice(0, 24).map(async (it) => {
      const rating = await fetchEvalScore(it.slug, cfg)
      if (rating != null) it.rating = rating
    }),
  )
}

/** Roots the bundled catalog installs against: DSH home, target profile, package root. */
function expertRoots(): { home: string, profileDir: string, packageRoot: string } {
  const home = dshHome()
  return { home, profileDir: profileDir(home), packageRoot: packageRoot() }
}

/** Map one bundled-catalog item onto the shared card shape the client renders. */
function catalogCard(item: Record<string, unknown>, categoryTitle: string): Record<string, unknown> {
  const subtitle = typeof item.subtitle === 'string' ? item.subtitle : ''
  const summary = typeof item.summary === 'string' ? item.summary : ''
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
  }
}

export const MAX_API_BODY_BYTES = 1024 * 1024

async function readBody(req: IncomingMessage, maxBytes: number = MAX_API_BODY_BYTES): Promise<Record<string, unknown>> {
  const contentLengthHeader = req.headers?.['content-length']
  const declared = typeof contentLengthHeader === 'string' && /^\d+$/.test(contentLengthHeader.trim())
    ? Number(contentLengthHeader.trim())
    : 0
  if (declared > maxBytes) {
    throw new HttpError(`request body exceeds ${maxBytes} bytes`, 413)
  }
  const chunks: Buffer[] = []
  let totalBytes = 0
  for await (const c of req) {
    const chunk = Buffer.isBuffer(c) ? c : Buffer.from(c)
    totalBytes += chunk.length
    if (totalBytes > maxBytes) {
      throw new HttpError(`request body exceeds ${maxBytes} bytes`, 413)
    }
    chunks.push(chunk)
  }
  const raw = Buffer.concat(chunks, totalBytes).toString('utf8').trim()
  if (!raw) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new HttpError('invalid JSON request body', 400)
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpError('request body must be a JSON object', 400)
  }
  return parsed as Record<string, unknown>
}

function sendJson(res: ServerResponse, code: number, body: unknown): void {
  res.statusCode = code
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.end(JSON.stringify(body))
}
