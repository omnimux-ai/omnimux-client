import { decorateCatalog, loadCatalog } from './expert/catalog.js'
import { findItem, installItem, removeMcpRow, withConnectorPatchLock } from './expert/install.js'
import { summonItem } from './expert/summon.js'
import { findMarketExpertById, isMarketExpertId, reconcileMarketExperts, type DiscoveredPresetRef } from './expert-market.js'
import { HttpError } from './http.js'
import { catalogCard, errorText, expertRoots, sendJson, type ApiContext } from './local-api-http.js'
import { getAgentPresetsProvider, getExpertPresetRuntime, notifyAgentPresetsChanged } from './local-api-runtime.js'
import { listMarketplaceConnectors } from './marketplace-connectors.js'
import { trustedRestartRequest } from './restart.js'
import { writeSessionExpert } from './session-attach.js'
import { installSuite, uninstallSuite, type SuiteItem, type SuiteRuleTarget } from './suite-install.js'

export async function handleExpertMarketList(ctx: ApiContext): Promise<void> {
  const home = expertRoots().home
  const expertPresetRuntime = getExpertPresetRuntime()
  const agentPresetsProvider = getAgentPresetsProvider()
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

export async function handleExpertMarketInstall(ctx: ApiContext): Promise<void> {
  const { body, url, res } = ctx
  const id = String(body.id || url.searchParams.get('id') || '').trim()
  if (!id) return sendJson(res, 400, { ok: false, error: '缺少 id' })
  const exp = findMarketExpertById(id)
  if (!exp) return sendJson(res, 400, { ok: false, error: `unknown expert ${id}` })
  const expertPresetRuntime = getExpertPresetRuntime()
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

export async function handleExpertMarketDisable(ctx: ApiContext): Promise<void> {
  const { body, url, res } = ctx
  const id = String(body.id || url.searchParams.get('id') || '').trim()
  if (!id) return sendJson(res, 400, { ok: false, error: '缺少 id' })
  if (!isMarketExpertId(id)) {
    return sendJson(res, 400, { ok: false, error: `preset ${id} cannot be disabled via expert market` })
  }
  const expertPresetRuntime = getExpertPresetRuntime()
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

export function handleExperts(ctx: ApiContext): void {
  const doc = decorateCatalog(loadCatalog(), expertRoots())
  const titles = new Map(doc.categories.map((c: { id: string, title: string }) => [c.id, c.title]))
  const items = doc.items
    .filter((it: { tab: string }) => it.tab === 'experts')
    .map((it: Record<string, unknown>) => catalogCard(it, titles.get(String(it.category)) || ''))
  const categories = doc.categories.filter((c: { tab: string }) => c.tab === 'experts')
  return sendJson(ctx.res, 200, { ok: true, items, categories })
}

export function handleConnectors(ctx: ApiContext): void {
  const { items, categories } = listMarketplaceConnectors()
  return sendJson(ctx.res, 200, { ok: true, items, categories, source: 'workbuddy-marketplace' })
}

export async function handleCatalogInstall(ctx: ApiContext): Promise<void> {
  const { req, res, body, url } = ctx
  if (!trustedRestartRequest(req)) return sendJson(res, 403, { ok: false, error: 'catalogInstall is limited to same-origin requests' })
  const id = String(body.id || url.searchParams.get('id') || '').trim()
  if (!id) return sendJson(res, 400, { ok: false, error: '缺少 id' })
  const result = await withConnectorPatchLock(() =>
    Promise.resolve(installItem({ catalog: loadCatalog(), id, ...expertRoots() }) as Record<string, unknown>),
  )
  return sendJson(res, 200, { ok: true, ...result })
}

export function handleCatalogSummon(ctx: ApiContext): void {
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

export async function handleCatalogUninstall(ctx: ApiContext): Promise<void> {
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
export async function handleSuiteInstall(ctx: ApiContext): Promise<void> {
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
export async function handleSuiteUninstall(ctx: ApiContext): Promise<void> {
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
