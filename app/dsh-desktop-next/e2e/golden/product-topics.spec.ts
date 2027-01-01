import type { Page } from 'playwright'
import { expect, it } from 'vitest'
import {
  BOTS_E2E_DIAGNOSTIC_PATTERNS,
  BOTS_E2E_ORACLE_OPTIONS,
  completeByokOpenAiOnboarding,
  configureFixtureWorkspaceDirectory,
  navigateHome,
  sendComposerPrompt,
  waitForResponseText,
} from '../support/bots-m1-flow.ts'
import { ensureWorkspaceComposer } from '../support/choose-workspace.ts'
import { createGoldenSandbox, launchGoldenElectron, type GoldenElectronSession } from '../support/electron-harness.ts'
import { assertPinnedHost, hostJson, hostRpc } from '../support/product-plugin-runtime.ts'
import { extractMessageText, isInjectedMemoryMessage, ScriptedGateway, stripSystemReminders,
  type RecordedChatRequest, type ScriptedToolCall } from '../support/scripted-gateway.ts'

const productName = '行程手帐'
const titles = ['为周末排一个行程', '换一种方式看日历', '回顾上个月去过的地方', '边走边记一张卡', '给朋友分享行程']
const terms = ['周末计划', '日历展示', '旅行回顾', '地点记录', '行程分享']
const fixtures = titles.map((title, index) => ({
  title, idea: `展示${terms[index]}的录屏`, audience: '短途旅行者',
  hook: '一分钟看清行程', demo: '录屏展示创建卡片与回看路线', keywords: [{ term: terms[index], sourceIndex: 0 }],
}))
const wait = { timeout: 20_000 }

interface Topic { id: string; title: string; position: number; revision: number; adopted: boolean }
interface TopicResult { ok: boolean; topics: Topic[]; topic: Topic; adoptedCount: number; totalTopics: number }
interface SessionEvent {
  type: string
  seq: number
  data: {
    content?: unknown; message?: { content: unknown }; source?: { kind: string; principal?: unknown; rpcId?: string }
    turn?: number; callId?: string; reason?: { kind: string }; arguments?: string
  }
}

function ownerText(request: RecordedChatRequest): string {
  return request.messages.filter(message => message.role === 'user').map(message =>
    stripSystemReminders(extractMessageText(message.content)),
  ).findLast(text => text && !text.includes('### 会话关联上下文') && !isInjectedMemoryMessage(text)) ?? ''
}

async function callTopicTool(page: Page, gateway: ScriptedGateway, prompt: string, call: ScriptedToolCall,
  reply: (result: TopicResult) => string, visibleText = reply): Promise<TopicResult> {
  const matches = (request: RecordedChatRequest) => ownerText(request) === prompt
  const toolResult = (request: RecordedChatRequest, id: string) =>
    request.messages.find(message => message.role === 'tool' && message.tool_call_id === id)
  const parse = (request: RecordedChatRequest) =>
    JSON.parse(extractMessageText(toolResult(request, call.id)?.content)) as TopicResult
  const activationId = call.id + '-activate'
  const chunks: string[] = []
  gateway.addChatRule({
    match: request => {
      if (!matches(request) || !toolResult(request, call.id)) return false
      const result = parse(request)
      chunks.splice(0, 1, result.ok ? reply(result) : '选题工具未执行。')
      return true
    },
    chunks,
  })
  gateway.addChatRule({
    match: request => matches(request) && !toolResult(request, activationId) && !request.tools?.some(tool => {
      const descriptor = tool as { function?: { name?: string }; name?: string } | null
      return (descriptor?.function?.name ?? descriptor?.name) === call.name
    }),
    toolCalls: [{ id: activationId, name: 'omnimux_activate_tools', arguments: { domains: ['products'] } }], chunks: [],
  })
  gateway.addChatRule({ match: matches, toolCalls: [call], chunks: [] })
  await sendComposerPrompt(page, prompt)
  const receipt = await gateway.waitForChatRequest(request => matches(request) && !!toolResult(request, call.id), 30_000)
  const result = parse(receipt)
  expect(result.ok, `${call.name} ${call.id}`).toBe(true)
  await waitForResponseText(page, visibleText(result))
  return result
}

it('retains presented product topics and applies an explicit selection across conversations', async () => {
  const sandbox = createGoldenSandbox('product-topics')
  const gateway = await ScriptedGateway.start()
  let session: GoldenElectronSession | undefined
  let passed = false
  try {
    gateway.addChatRule({
      match: request => request.model === 'gpt-6.3-astra' && /"phase"\s*:\s*"generate"/u.test(request.lastUserText),
      chunks: [JSON.stringify({ topics: fixtures })],
    })
    const launch = () => launchGoldenElectron(sandbox, {
      gatewayBaseUrl: gateway.baseUrl, oracleOptions: BOTS_E2E_ORACLE_OPTIONS,
      env: { DEEPSEEK_API_KEY: undefined, DEEPSEEK_BASE_URL: undefined, OMNIMUX_BASE_URL: undefined },
    })
    session = await launch()
    await assertPinnedHost(session.page)
    await session.close({ allowedDiagnosticPatterns: BOTS_E2E_DIAGNOSTIC_PATTERNS })
    session = undefined

    // Configure the materialized test profile before onboarding can open a workspace.
    configureFixtureWorkspaceDirectory(sandbox)
    session = await launch()
    const { page } = session
    await assertPinnedHost(page)
    await session.dismissPreviewNoticeIfPresent()
    await completeByokOpenAiOnboarding(page, gateway)
    await navigateHome(page)
    // Before initial restoration registers the workspace the picker can only add a folder.
    const restored = page.locator('[data-composer-card] [contenteditable="true"]:visible')
    const workspace = page.getByRole('treeitem').filter({ hasText: /默认工作区|Default workspace/u })
    await restored.or(workspace).first().waitFor({ state: 'visible', ...wait })
    await ensureWorkspaceComposer(page)

    const rail = page.locator('[data-omnimux-rail-item="assets"]')
    const assets = page.locator('.omnimux-assets-stage:visible')
    const library = assets.getByRole('tab', { name: /^(产品库|Products)$/u })
    const card = assets.locator('.omnimux-products-card').filter({ hasText: productName })
    const editor = page.locator('.omnimux-products-form-view:visible')
    await rail.click(wait)
    await library.click(wait)
    await assets.getByRole('button', { name: /^(新建产品|添加产品|Add product|New product)$/iu }).first().click(wait)
    await assets.getByRole('menuitem', { name: /^(数字产品|Digital Product)/iu }).click(wait)
    await editor.getByRole('textbox', { name: /^(名称|Name)$/u }).fill(productName)
    await editor.getByRole('textbox', { name: /^(定位卖点|Positioning)/u }).fill('创建行程卡片、记录地点和回看路线。')
    await editor.getByRole('button', { name: /^(保存(?:产品)?|Save(?: product)?)$/iu }).click(wait)
    await card.waitFor({ state: 'visible', ...wait })
    const { products } = await hostJson<{ products: { name: string; id: string }[] }>(page, '/omnimux/products/state')
    const product = products.find(row => row.name === productName)
    if (!product) throw new Error('The new fixture product is missing from the product library')

    const snapshot = () => hostJson<{ topics: Topic[]; keywords: { uses: number; adoptions: number }[] }>(
      page, '/omnimux/products/' + encodeURIComponent(product.id) + '/topics',
    )
    const adopted = async () => (await snapshot()).topics.filter(topic => topic.adopted).map(topic => topic.id)
    const useTopics = (prompt: string, id: string, args: Record<string, unknown>, reply: (result: TopicResult) => string,
      visibleText = reply) => callTopicTool(page, gateway, prompt,
      { id, name: 'products_topics', arguments: { id: product.id, ...args } }, reply, visibleText)
    const currentSession = () => page.locator('[data-conversation-session][data-content-phase="active"]').first()
      .getAttribute('data-conversation-session', wait)
    await card.hover(wait)
    await card.getByRole('button', { name: /^(加入对话|Add to chat)$/iu }).click(wait)
    const generated = await useTopics('根据这张产品卡生成 5 条短视频选题，使用本地资料', 'topics-generate',
      { action: 'generate', brief: '为短途旅行者策划五个视频', count: 5, offline: true },
      result => result.topics.map(topic => `### ${topic.position}. **${topic.title}**`).join('\n\n'), () => titles[4]!)
    expect(generated.topics.map(topic => topic.title)).toEqual(titles)
    await expect.poll(async () => (await snapshot()).topics.length).toBe(5)
    expect((await snapshot()).keywords).toHaveLength(5)
    expect((await snapshot()).keywords.every(word => word.uses === 1 && word.adoptions === 0)).toBe(true)

    const trial = '先按第 3 条写一版'
    gateway.addChatRule({ match: request => ownerText(request) === trial, chunks: ['试写第三条，打开手帐回顾去过的地方。'] })
    await sendComposerPrompt(page, trial)
    await waitForResponseText(page, '试写第三条')
    expect(await adopted()).toEqual([])

    const choice = '就用第 2 条'
    const selected = generated.topics[1]!
    await useTopics(choice, 'topics-adopt',
      { action: 'adopt', topicId: selected.id, adopted: true, expectedRevision: selected.revision },
      result => `已采纳《${result.topic.title}》`)
    expect(await adopted()).toEqual([selected.id])
    const originalSession = await currentSession()
    expect(originalSession).toBeTruthy()

    await page.locator('[data-sidebar-workspace-header] [data-omnimux-projects-new-session="1"]').first().click(wait)
    await ensureWorkspaceComposer(page)
    const reread = await useTopics('回读已经采纳的手帐选题', 'topics-read', { action: 'list' },
      result => `新对话读到 ${result.adoptedCount} 条采纳`)
    expect(reread.adoptedCount).toBe(1)
    expect(await currentSession()).not.toBe(originalSession)

    await rail.click(wait)
    if (await library.getAttribute('aria-selected') !== 'true') await library.click(wait)
    await card.getByRole('button', { name: /关键词与选题|Keywords.*topics/iu }).click(wait)
    const management = page.locator('.omnimux-products-topics-view:visible')
    await management.getByRole('tab', { name: /^(选题历史|Topic history)$/iu }).click(wait)
    await management.getByRole('button', { name: `撤销采纳选题 ${selected.title}`, exact: true }).or(
      management.getByRole('button', { name: `Undo adoption for ${selected.title}`, exact: true }),
    ).click(wait)
    await expect.poll(adopted).toEqual([])
    await navigateHome(page)
    const revoked = await useTopics('再次核对手帐的采纳数', 'topics-reread', { action: 'list' },
      result => `当前采纳数为 ${result.adoptedCount}`)
    expect(revoked).toMatchObject({ totalTopics: 5, adoptedCount: 0 })

    const { records } = await hostRpc<{ records: { event: SessionEvent }[] }>(page, 'session/events', {
      request: { address: { kind: 'session', sessionId: originalSession }, maxMessages: 30 },
    })
    const events = records.map(record => record.event)
    const owner = events.find(event => event.type === 'user/message' && extractMessageText(event.data.content) === choice)
    const generation = events.find(event => event.type === 'tool/call' && event.data.callId === 'topics-generate')
    const completed = events.find(event => event.type === 'turn/end' && event.data.turn === generation?.data.turn
      && event.data.reason?.kind === 'completed')
    const decision = events.find(event => event.type === 'tool/call' && event.data.callId === 'topics-adopt')
    expect(owner?.data.source?.kind).toBe('user')
    expect(owner?.data.source?.rpcId).toBeTruthy()
    expect(owner?.data.source?.principal).toBeUndefined()
    expect(owner?.seq).toBeGreaterThan(completed?.seq ?? Infinity)
    expect(decision?.seq).toBeGreaterThan(owner?.seq ?? Infinity)
    expect(JSON.parse(decision?.data.arguments ?? '{}').topicId).toBe(selected.id)
    passed = true
  } finally {
    try {
      await session?.close({ skipOracleAssert: !passed, skipDiagnosticsAssert: !passed,
        allowedDiagnosticPatterns: BOTS_E2E_DIAGNOSTIC_PATTERNS })
    } finally {
      await gateway.close()
      await sandbox.cleanup()
    }
  }
})
