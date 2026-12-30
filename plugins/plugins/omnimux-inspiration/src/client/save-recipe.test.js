import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, it } from 'node:test'
import { buildCardMenuEntries } from './card-actions.js'
import { resetReplicateLock } from './replicate-to-chat.js'
import { RECIPE_PROMPT_BODY, awaitingAnalysis, buildRecipePrompt, canSaveRecipe, hasCompletedAnalysis, saveRecipeToChat, withoutReplicatingStatus } from './save-recipe.js'
import { en, zh } from './locales.js'

afterEach(() => resetReplicateLock())

const ANALYSED = { id: 'insp-9', title: '开箱', type: 'video', is_local: true, deconstruction: { summary: '一段拆解' } }
const t = (key) => zh[key] ?? key

function makeIo() {
  const prefills = []
  return {
    prefills,
    async clickNewSession() { return { ok: true, sessionId: 'sess-recipe' } },
    addAttachment() { return { ok: true } },
    async prefillPrompt(request) { prefills.push(request.prompt); request.attach(); return { ok: true } },
    revealConversation() {},
    onStatus() {},
  }
}

describe('save as recipe', () => {
  it('is enabled only for a local, finished, video inspiration that is not importing', () => {
    assert.equal(canSaveRecipe(ANALYSED), true)
    assert.equal(canSaveRecipe({ ...ANALYSED, deconstruction: undefined }), false)
    assert.equal(canSaveRecipe({ ...ANALYSED, is_local: false }), false)
    assert.equal(canSaveRecipe({ ...ANALYSED, type: 'image' }), false)
    assert.equal(canSaveRecipe({ ...ANALYSED, import_status: 'importing' }), false)
    assert.equal(canSaveRecipe({ ...ANALYSED, type: 'image', local_paths: { video: '/x.mp4' } }), true)
    assert.equal(canSaveRecipe(null), false)
  })

  it('reads a finished analysis entry or the legacy field, and ignores a running one', () => {
    assert.equal(hasCompletedAnalysis({ analysis_results: { 'media:0': { status: 'done', result: { summary: 'x' } } } }), true)
    assert.equal(hasCompletedAnalysis({ analysis_results: { 'media:0': { status: 'running' } } }), false)
    assert.equal(hasCompletedAnalysis({}), false)
  })

  it('prefills the draft with the clip-recreate recipe request and never sends', async () => {
    const io = makeIo()
    const result = await saveRecipeToChat(ANALYSED, io)
    assert.equal(result.ok, true)
    assert.deepEqual(io.prefills, [buildRecipePrompt()])
    assert.ok(io.prefills[0].startsWith('/clip-recreate\n'))
    assert.ok(RECIPE_PROMPT_BODY.includes('clip_recipe_save'))
    assert.ok(RECIPE_PROMPT_BODY.includes('不导出成片'))
  })

  it('uses the recipe prompt and no replication attachments for a row that was replicated before', async () => {
    const io = makeIo()
    let materialized = 0
    io.materializeReferences = async () => { materialized += 1; return { ok: true, attachments: [] } }
    const prepared = { ...ANALYSED, creation_reference: { id: 'ref-1', text: '复刻用的参考文本' } }
    const result = await saveRecipeToChat(prepared, io)
    assert.equal(result.ok, true)
    assert.deepEqual(io.prefills, [buildRecipePrompt()])
    assert.equal(materialized, 0)
    assert.equal(prepared.creation_reference.id, 'ref-1', 'the caller row is not mutated')
  })

  it('shows the deconstruct-first hint only for a local video that is waiting for deconstruction', () => {
    assert.equal(awaitingAnalysis({ ...ANALYSED, deconstruction: undefined }), true)
    assert.equal(awaitingAnalysis(ANALYSED), false)
    assert.equal(awaitingAnalysis({ ...ANALYSED, deconstruction: undefined, type: 'image' }), false)
    assert.equal(awaitingAnalysis({ ...ANALYSED, deconstruction: undefined, is_local: false }), false)
    assert.equal(awaitingAnalysis({ ...ANALYSED, deconstruction: undefined, import_status: 'importing' }), false)
    const entryOf = (io) => buildCardMenuEntries({ t, local: true, onSaveRecipe() {}, ...io }).entries.find((entry) => entry.id === 'save-recipe')
    assert.equal(entryOf({ canSaveRecipe: false, awaitingAnalysis: true }).hint, '先完成拆解')
    assert.equal(entryOf({ canSaveRecipe: false, awaitingAnalysis: false }).hint, undefined)
    assert.equal(entryOf({ canSaveRecipe: false, awaitingAnalysis: false }).disabled, true)
  })

  it('keeps the in-progress replicate status out of the recipe path but lets failures through', () => {
    const seen = []
    const report = withoutReplicatingStatus((key) => seen.push(key))
    report('card.cta.replicating')
    report('card.cta.newSessionFailed')
    report(null)
    assert.deepEqual(seen, ['card.cta.newSessionFailed', null])
    const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'use-inspiration-feed.js'), 'utf8')
    assert.match(source, /saveRecipeToChat\(row,\s*\{\s*onStatus\b/)
    assert.match(source, /withoutReplicatingStatus\(/)
  })

  it('refuses a row that is not ready without opening a session', async () => {
    const io = makeIo()
    let clicked = 0
    io.clickNewSession = async () => { clicked += 1; return { ok: true, sessionId: 's' } }
    const result = await saveRecipeToChat({ ...ANALYSED, deconstruction: undefined }, io)
    assert.deepEqual(result, { ok: false, error: 'not-ready' })
    assert.equal(clicked, 0)
  })

  it('adds a menu entry that is disabled with a hint before deconstruction and enabled after', () => {
    const entryOf = (io) => buildCardMenuEntries({ t, local: true, onSaveRecipe() {}, ...io }).entries.find((entry) => entry.id === 'save-recipe')
    const ready = entryOf({ canSaveRecipe: true })
    assert.equal(ready.label, '存为配方')
    assert.equal(ready.disabled, false)
    assert.equal(ready.hint, undefined)
    const waiting = entryOf({ canSaveRecipe: false, awaitingAnalysis: true })
    assert.equal(waiting.disabled, true)
    assert.equal(waiting.hint, '先完成拆解')
    const importing = entryOf({ canSaveRecipe: false, awaitingAnalysis: false, importing: true })
    assert.equal(importing.disabled, true)
    assert.equal(importing.hint, undefined)
    assert.equal(entryOf({ canSaveRecipe: true, replicateBusy: true }).disabled, true)
  })

  it('keeps the entry between AI deconstruct and replicate, and runs only an enabled handler', () => {
    let ran = 0
    const menu = buildCardMenuEntries({ t, local: true, canSaveRecipe: true, onAiDeconstruct() {}, onReplicate() {}, onSaveRecipe() { ran += 1 } })
    const ids = menu.entries.filter((entry) => entry.type !== 'separator').map((entry) => entry.id)
    assert.ok(ids.indexOf('ai-deconstruct') < ids.indexOf('save-recipe'))
    assert.ok(ids.indexOf('save-recipe') < ids.indexOf('replicate'))
    assert.equal(menu.run('save-recipe'), true)
    assert.equal(ran, 1)
    assert.equal(buildCardMenuEntries({ t, local: true }).entries.some((entry) => entry.id === 'save-recipe'), false)
  })

  it('has zh and en copy without a middle dot', () => {
    for (const bag of [zh, en]) {
      assert.ok(bag['card.menu.saveRecipe'])
      assert.ok(bag['card.menu.saveRecipeHint'])
      assert.equal(/\u00b7/.test(`${bag['card.menu.saveRecipe']}${bag['card.menu.saveRecipeHint']}`), false)
    }
  })
})
