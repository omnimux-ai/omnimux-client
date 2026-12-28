import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { writeSessionTrial } from '../session-attach.js'
import * as marketHost from '../host.js'
import { handleApi } from '../local-api.js'

test('readRootBaseUrl reads Cordis 4.2 Symbol.for(cordis.root) without touching injected root trap and supports legacy mocks', () => {
  const realRoot = new Context()
  realRoot.baseUrl = 'file:///tmp/cordis-real-root/'
  const child = realRoot.extend({ baseUrl: 'file:///tmp/cordis-child/' })

  assert.equal(marketHost.readRootBaseUrl(child), 'file:///tmp/cordis-real-root/')
  assert.equal(marketHost.readRootBaseUrl({ root: { baseUrl: 'file:///tmp/legacy-root/' } }), 'file:///tmp/legacy-root/')
  assert.equal(marketHost.readRootBaseUrl({ baseUrl: 'file:///tmp/plain/' }), undefined)
})

test('real Cordis 4.2 Context mounts omnimux-market host without "cannot get property root without inject" and resolves host baseUrl for agentPresets', async (t) => {
  const tempHome = mkdtempSync(join(tmpdir(), 'omnimux-market-cordis-root-'))
  const prevDshHome = process.env.DSH_HOME
  process.env.DSH_HOME = tempHome
  t.after(() => {
    if (prevDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevDshHome
    rmSync(tempHome, { recursive: true, force: true })
  })

  const root = new Context()
  const hostRootBaseUrl = pathToFileURL(`${join(tempHome, 'host-root')}/`).href
  const pluginBaseUrl = pathToFileURL(`${join(tempHome, 'plugin-root')}/`).href
  root.baseUrl = hostRootBaseUrl

  const internalErrors: unknown[] = []
  ;(root as unknown as { on: (event: string, listener: (err: unknown) => void) => void }).on('internal/error', (err) => {
    internalErrors.push(err)
  })

  const provide = root.provide.bind(root) as (name: string, value: unknown) => void
  provide('tools', { register: () => () => {} })
  provide('skills', { registerProvider: () => () => {} })

  let listCalls = 0
  provide('agentPresets', {
    list: async () => {
      listCalls += 1
      return [{ id: 'official-demo', name: 'Official Demo' }]
    },
    register: async () => async () => {},
  })

  provide('pluginPackages', {
    packageOf: () => undefined,
  })

  const pluginCtx = root.extend({ baseUrl: pluginBaseUrl })
  const fiber = pluginCtx.plugin(marketHost as unknown as Parameters<Context['plugin']>[0], {})
  await fiber

  assert.deepEqual(internalErrors, [], `expected zero Cordis internal errors, got: ${internalErrors.map(String).join('; ')}`)
  assert.equal(marketHost.readRootBaseUrl(pluginCtx), hostRootBaseUrl)

  let body = ''
  const req = { url: '/omnimux-market?method=expertMarketList', method: 'GET', headers: {} } as unknown as IncomingMessage
  const res = {
    statusCode: 0,
    setHeader: () => {},
    writeHead: () => {},
    end: (chunk?: unknown) => { body += String(chunk ?? '') },
  } as unknown as ServerResponse
  await handleApi(req, res, { skillsDir: join(tempHome, 'skills') } as Parameters<typeof handleApi>[2])

  assert.equal(listCalls, 1)
  const payload = JSON.parse(body) as { ok?: boolean; items?: Array<{ id: string; avatar?: string }> }
  assert.equal(payload.ok, true)
  assert.match(payload.items?.find((item) => item.id === 'official-demo')?.avatar ?? '', /^data:image\/svg\+xml;charset=utf-8,/)

  await fiber.dispose()
})

test('plaza:trial-skill falls back to omnimuxBots.roomSessionForMemberSession for group member turns', async (t) => {
  const tempHome = mkdtempSync(join(tmpdir(), 'omnimux-market-trial-fallback-'))
  const prevDshHome = process.env.DSH_HOME
  process.env.DSH_HOME = tempHome
  t.after(() => {
    if (prevDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevDshHome
    rmSync(tempHome, { recursive: true, force: true })
  })

  const root = new Context()
  const hostRootBaseUrl = pathToFileURL(`${join(tempHome, 'host-root')}/`).href
  const pluginBaseUrl = pathToFileURL(`${join(tempHome, 'plugin-root')}/`).href
  root.baseUrl = hostRootBaseUrl

  const sections: Array<{ name: string; order: number; text: string | ((assemble?: unknown) => string) }> = []
  const contexts: Array<{ name: string; order: number; interpolate?: boolean; text: string | ((assemble?: unknown) => string) }> = []
  const provide = root.provide.bind(root) as (name: string, value: unknown) => void
  provide('tools', { register: () => () => {} })
  provide('skills', { registerProvider: () => () => {} })
  provide('systemPrompt', {
    section(sec: { name: string; order: number; text: string | ((assemble?: unknown) => string) }) {
      sections.push(sec)
      return () => {}
    },
    context(entry: { name: string; order: number; interpolate?: boolean; text: string | ((assemble?: unknown) => string) }) {
      contexts.push(entry)
      return () => {}
    },
  })
  provide('omnimuxBots', {
    roomSessionForMemberSession: (sid: string) => (sid === 'member-alpha-sid' ? 'room-relay-sid' : undefined),
  })

  const pluginCtx = root.extend({ baseUrl: pluginBaseUrl })
  const fiber = pluginCtx.plugin(marketHost as unknown as Parameters<Context['plugin']>[0], {})
  await fiber

  writeSessionTrial(tempHome, 'room-relay-sid', {
    slug: 'room-trial-skill',
    title: 'Room Trial Skill',
    catalogId: 'sk-room-trial',
    body: 'Follow group editorial checklist strictly.',
  })

  const trialSection = contexts.find((s) => s.name === 'plaza:trial-skill')
  assert.ok(trialSection && typeof trialSection.text === 'function')
  assert.equal(trialSection.interpolate, false)
  const renderedForMember = trialSection.text({ agent: { session: { id: 'member-alpha-sid' } } })
  const renderedForUnrelated = trialSection.text({ agent: { session: { id: 'unrelated-sid' } } })

  assert.match(renderedForMember, /Follow group editorial checklist strictly\./)
  assert.equal(renderedForUnrelated, '')

  await fiber.dispose()
})

test('real Cordis + dsh-system-prompt assembly keeps plaza and skillhub sections strictly passive', async (t) => {
  const tempHome = mkdtempSync(join(tmpdir(), 'omnimux-market-prompt-assembly-'))
  const prevDshHome = process.env.DSH_HOME
  process.env.DSH_HOME = tempHome
  let sessionDataFiber: { dispose: () => Promise<void> | void } | undefined
  let projectionFiber: { dispose: () => Promise<void> | void } | undefined
  let systemPromptFiber: { dispose: () => Promise<void> | void } | undefined
  let marketFiber: { dispose: () => Promise<void> | void } | undefined

  t.after(async () => {
    await marketFiber?.dispose()
    await systemPromptFiber?.dispose()
    await projectionFiber?.dispose()
    await sessionDataFiber?.dispose()
    if (prevDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevDshHome
    rmSync(tempHome, { recursive: true, force: true })
  })

  const root = new Context()
  sessionDataFiber = root.plugin(PersistedSessionDataService)
  await sessionDataFiber
  projectionFiber = root.plugin(SessionProjectionRegistry)
  systemPromptFiber = root.plugin(SystemPrompt)
  await projectionFiber
  await systemPromptFiber
  const registeredTools: Array<{ name?: string; description?: string }> = []
  const provide = root.provide.bind(root) as (name: string, value: unknown) => void
  provide('tools', {
    register: (tool: { name?: string; description?: string }) => {
      registeredTools.push(tool)
      return () => {}
    },
  })
  provide('skills', { registerProvider: () => () => {} })

  const pluginCtx = root.extend({ baseUrl: pathToFileURL(`${join(tempHome, 'plugin-root')}/`).href })
  marketFiber = pluginCtx.plugin(marketHost as unknown as Parameters<Context['plugin']>[0], {})
  await marketFiber

  const assembled = await root.systemPrompt.assemble({} as never)
  const plazaSection = assembled.sections.find((s) => s.name === 'tool:plaza-experts')?.text ?? ''
  const skillhubSection = assembled.sections.find((s) => s.name === 'tool:skillhub')?.text ?? ''
  const plazaSearchTool = registeredTools.find((tool) => tool.name === 'plaza_search')

  assert.match(plazaSection, /Do NOT proactively search for, recommend, or guide the user to choose an expert, agent role, or persona/)
  assert.match(plazaSection, /MUST NOT call plaza_search or plaza_summon/)
  assert.doesNotMatch(plazaSection, /PRIORITY RULE|MUST call plaza_search FIRST|Do NOT use the skill tool/)

  assert.match(plazaSearchTool?.description ?? '', /ONLY when the user explicitly asks to find, browse, choose, switch, or summon/)
  assert.match(plazaSearchTool?.description ?? '', /never call proactively/)
  assert.doesNotMatch(plazaSearchTool?.description ?? '', /task needs a professional role/)

  assert.match(skillhubSection, /Only call plaza_search when the user explicitly asks/)
  assert.match(skillhubSection, /find, browse, choose, switch, or summon/)
  assert.match(skillhubSection, /never proactively suggest or guide role selection/)
  assert.doesNotMatch(skillhubSection, /plaza_search may be used for that remainder/)
})
