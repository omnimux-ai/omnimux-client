import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { ClipDomainError } from '../errors.js'
import { createClipDispatcher } from '../http/routes.js'
import { ensureClipDirs, resolveClipPaths } from '../paths.js'
import { createNativeProject } from '../store/nativeProject.js'
import { createProjectStore } from '../store/projectStore.js'
import { createClipTools } from '../tools.js'
import { createFakeAssetLibrary } from '../../test/recipe-fixture.js'
import { extractRecipeFromProject } from './extract.js'
import { RECIPE_NAME_MAX, RECIPE_SCHEMA, validateRecipe } from './schema.js'
import { createDefaultRecipeStore } from './store.js'
import { zh } from '../client/i18n/zh-CN.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const CLIP_ROOT = join(HERE, '../..')

function makeFixture(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'clip-r2a-')))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const paths = ensureClipDirs(resolveClipPaths({ homeDir: home, env: {} }))
  const store = createProjectStore({ paths })
  const lib = createFakeAssetLibrary()
  const getAssetLibrary = () => lib
  const dispatcher = createClipDispatcher({ paths, store, getAssetLibrary })
  const tools = createClipTools({ store, getAssetLibrary })
  const exportTool = tools.find((entry) => entry.name === 'clip_recipe_export')
  return { home, store, lib, dispatcher, exportTool }
}

function makeTrack(id, type) {
  return { id, name: id, type, clips: [], transitions: [], locked: false, hidden: false, muted: false, solo: false }
}

function buildRichProject(projectId = 'clip_rich_01', overrides = {}) {
  const project = createNativeProject(projectId, '香水 23 秒爆款带货结构验证工程')
  project.settings = { ...project.settings, width: 1080, height: 1920, frameRate: 30 }
  const videoTrack = makeTrack('tr_video', 'video')
  const audioTrack = makeTrack('tr_audio', 'audio')
  const textTrack = makeTrack('tr_text', 'text')
  project.timeline.tracks = [videoTrack, audioTrack, textTrack]

  project.mediaLibrary.items.push(
    { id: 'med_hook', name: '开场瓶身图', type: 'image', metadata: { duration: 3, width: 1080, height: 1920 } },
    { id: 'med_reveal', name: '随身取瓶实拍', type: 'video', metadata: { duration: 7, width: 1080, height: 1920 } },
    { id: 'med_bgm', name: '节奏底鼓', type: 'audio', metadata: { duration: 10 } },
  )

  videoTrack.clips.push(
    {
      id: 'c_1', trackId: videoTrack.id, mediaId: 'med_hook', name: '钩子特写', startTime: 0, duration: 3, inPoint: 0, outPoint: 3,
      metadata: { graphicInstanceId: 'gfx_1', templateId: 'minimal-title' },
    },
    {
      id: 'c_2', trackId: videoTrack.id, mediaId: 'med_reveal', name: '取瓶展示', startTime: 3, duration: 7, inPoint: 0, outPoint: 7,
    },
  )
  videoTrack.transitions = [{ id: 'tr_1', clipAId: 'c_1', clipBId: 'c_2', type: 'crossfade', duration: 0.4 }]

  audioTrack.clips.push({
    id: 'c_bgm',
    trackId: audioTrack.id,
    mediaId: 'med_bgm',
    name: 'BGM',
    startTime: 0,
    duration: 10,
    inPoint: 0,
    outPoint: 10,
    audioType: 'music',
    metadata: { liveDucking: { enabled: true, amountDb: 8, attackMs: 80, releaseMs: 320, holdMs: 120 } },
  })

  project.graphicInstances = [{ id: 'gfx_1', templateId: 'minimal-title', values: { title: 'Dinner in ten.' } }]
  project.timeline.markers = [
    { id: 'mk_1', timeSec: 0, label: '开场钩子' },
    { id: 'mk_2', timeSec: 3.1, label: '核心揭示' },
  ]
  project.timeline.subtitles = [
    { id: 'sub_1', trackId: textTrack.id, text: 'I am late for dinner.', startTime: 0.2, endTime: 2.8, style: { animationStyle: 'pop-caption', position: 'bottom' } },
    { id: 'sub_2', trackId: textTrack.id, text: 'Fits right in your pocket.', startTime: 3.4, endTime: 9.2 },
  ]
  project.timeline.duration = 10
  return { ...project, ...overrides }
}

describe('extractRecipeFromProject & R2a export parity', () => {
  it('extracts a valid omnimux.replication-recipe/v0.1 from a rich multi-track project', () => {
    const project = buildRichProject('clip_rich_01')
    const out = extractRecipeFromProject({ projectId: 'clip_rich_01', project })
    assert.equal(out.recipe.schema, RECIPE_SCHEMA)
    assert.equal(out.recipe.source.kind, 'clip-project')
    assert.equal(out.recipe.source.projectId, 'clip_rich_01')
    assert.equal(out.recipe.scope.aspect, '9:16')
    assert.equal(out.recipe.segments.length, 2)
    assert.equal(out.recipe.segments[0].role, '开场钩子')
    assert.equal(out.recipe.segments[0].transitionOut.type, 'crossfade')
    assert.equal(out.recipe.segments[0].graphics[0].templateId, 'minimal-title')
    assert.equal(out.recipe.segments[0].copy.template, 'I am late for dinner.')
    assert.equal(out.recipe.segments[1].role, '核心揭示')
    assert.deepEqual(out.recipe.audio.ducking, { enabled: true, amountDb: 8 })
    assert.equal(out.stats.aspect, '9:16')
    assert.equal(out.stats.segmentCount, 2)
    assert.equal(out.stats.durationSec, 10)
    assert.equal(validateRecipe(out.recipe).ok, true)
  })

  it('rejects empty timelines with recipe-extract-empty without fabricating fake slots', () => {
    const empty = createNativeProject('clip_empty', '空工程')
    empty.settings = { ...empty.settings, width: 1080, height: 1920, frameRate: 30 }
    assert.throws(
      () => extractRecipeFromProject({ projectId: 'clip_empty', project: empty }),
      (error) => error instanceof ClipDomainError && error.code === 'recipe-extract-empty',
    )
  })

  it('emits warnings for timeline gaps and clamps names to 40 chars and >64 segments cleanly', () => {
    const p = createNativeProject('clip_many', '超级长的标题测试工程名称需要截断到四十字符以内才能通过配方规范校验')
    const videoTrack = makeTrack('tr_video', 'video')
    p.timeline.tracks = [videoTrack]
    p.mediaLibrary.items.push({ id: 'm1', name: 'M', type: 'video' })
    for (let i = 0; i < 66; i++) {
      // Leave an intentional gap between segment 0 and 1
      const offset = i === 0 ? 0 : 0.4
      videoTrack.clips.push({
        id: `c_${i}`, trackId: videoTrack.id, mediaId: 'm1', name: `Seg${i}`,
        startTime: i * 0.5 + offset, duration: 0.5, inPoint: 0, outPoint: 0.5,
      })
    }
    p.timeline.duration = 66 * 0.5 + 0.4
    const out = extractRecipeFromProject({ projectId: 'clip_many', project: p })
    assert.ok(out.recipe.name.length <= RECIPE_NAME_MAX)
    assert.equal(out.recipe.segments.length, 64)
    assert.ok(out.warnings.some((w) => w.includes('间隙')))
    assert.ok(out.warnings.some((w) => w.includes('超出上限')))
    assert.equal(validateRecipe(out.recipe).ok, true)
  })

  it('falls back to text clips when video and image tracks have no items', () => {
    const p = createNativeProject('clip_text_only', '纯字幕模板')
    p.settings = { ...p.settings, width: 1080, height: 1080, frameRate: 30 }
    const textTrack = makeTrack('tr_text', 'text')
    p.timeline.tracks = [textTrack]
    p.textClips = [
      { id: 't_1', trackId: textTrack.id, text: '标题一', startTime: 0, duration: 2 },
      { id: 't_2', trackId: textTrack.id, text: '标题二', startTime: 2, duration: 3 },
    ]
    p.timeline.duration = 5
    const out = extractRecipeFromProject({ projectId: 'clip_text_only', project: p })
    assert.equal(out.recipe.segments.length, 2)
    assert.equal(out.recipe.scope.aspect, '1:1')
    assert.ok(out.warnings.some((w) => w.includes('文字或图文轨道')))
    assert.equal(validateRecipe(out.recipe).ok, true)
  })

  it('keeps POST /projects/:id/export-recipe HTTP route and clip_recipe_export tool aligned on dryRun, save, etag conflict, and errors', async (t) => {
    const { store, dispatcher, exportTool } = makeFixture(t)
    const empty = createNativeProject('clip_empty_srv', '空工程')
    empty.settings = { ...empty.settings, width: 1080, height: 1920, frameRate: 30 }
    store.save('clip_empty_srv', empty, { expectedRevision: 0, revision: 1 })
    const rich = buildRichProject('clip_rich_srv')
    store.save('clip_rich_srv', rich, { expectedRevision: 0, revision: 1 })

    const emptyHttp = await dispatcher.dispatch({ method: 'POST', url: '/omnimux-clip/api/projects/clip_empty_srv/export-recipe', body: {} })
    assert.equal(emptyHttp.status, 400)
    assert.equal(emptyHttp.body.error, 'recipe-extract-empty')
    await assert.rejects(
      exportTool.execute({ projectId: 'clip_empty_srv' }, {}),
      (error) => error instanceof ClipDomainError && error.code === 'recipe-extract-empty',
    )

    const missingHttp = await dispatcher.dispatch({ method: 'POST', url: '/omnimux-clip/api/projects/clip_missing/export-recipe', body: {} })
    assert.equal(missingHttp.status, 404)
    assert.equal(missingHttp.body.error, 'not-found')

    const dryHttp = await dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux-clip/api/projects/clip_rich_srv/export-recipe',
      body: { dryRun: true, name: '干跑预览配方' },
    })
    assert.equal(dryHttp.status, 200)
    assert.equal(dryHttp.body.dryRun, true)
    assert.equal(dryHttp.body.recipe.name, '干跑预览配方')

    const dryTool = await exportTool.execute({ projectId: 'clip_rich_srv', dryRun: true, name: '干跑预览配方' }, {})
    assert.deepEqual(dryTool.recipe, dryHttp.body.recipe)
    assert.equal((await createDefaultRecipeStore({ getAssetLibrary: () => null }).list().catch((e) => e.code)), 'asset-library-unavailable')

    // Tool creates the recipe asset cleanly
    const createdTool = await exportTool.execute({ projectId: 'clip_rich_srv', name: '双面配方资产' }, {})
    assert.equal(createdTool.created, true)
    assert.equal(createdTool.name, '双面配方资产')
    assert.ok(createdTool.assetId && createdTool.etag)

    // Duplicate name via HTTP conflicts (409)
    const dupHttp = await dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux-clip/api/projects/clip_rich_srv/export-recipe',
      body: { name: '双面配方资产' },
    })
    assert.equal(dupHttp.status, 409)
    assert.equal(dupHttp.body.error, 'recipe-conflict')

    // Update via HTTP with exact etag succeeds (200)
    const updatedHttp = await dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux-clip/api/projects/clip_rich_srv/export-recipe',
      body: { assetId: createdTool.assetId, expectedEtag: createdTool.etag, name: '双面配方资产', summary: '更新摘要' },
    })
    assert.equal(updatedHttp.status, 200)
    assert.equal(updatedHttp.body.created, false)
    assert.notEqual(updatedHttp.body.etag, createdTool.etag)

    // Stale etag via tool fails with recipe-conflict
    await assert.rejects(
      exportTool.execute({ projectId: 'clip_rich_srv', assetId: createdTool.assetId, expectedEtag: createdTool.etag, name: '双面配方资产' }, {}),
      (error) => error instanceof ClipDomainError && error.code === 'recipe-conflict',
    )
  })

  it('extracts canonical OpenReel GraphicInstance.template.id, ignores in-edge transitions, picks enabled ducking, and truncates safely around surrogate pairs', () => {
    const emojiTitle = `${'A'.repeat(39)}😀`
    const p = createNativeProject('clip_canonical_gfx', emojiTitle)
    p.settings = { ...p.settings, width: 1080, height: 1920, frameRate: 30 }
    const videoTrack = makeTrack('tr_video', 'video')
    const graphicsTrack = makeTrack('tr_gfx', 'graphics')
    const audioTrack = makeTrack('tr_audio', 'audio')
    p.timeline.tracks = [videoTrack, graphicsTrack, audioTrack]
    p.mediaLibrary.items.push(
      { id: 'med_1', name: 'Clip 1', type: 'video', metadata: { duration: 3, width: 1080, height: 1920 } },
      { id: 'med_2', name: 'Clip 2', type: 'video', metadata: { duration: 4, width: 1080, height: 1920 } },
      { id: 'med_vo', name: 'VO', type: 'audio', metadata: { duration: 4 } },
      { id: 'med_bgm', name: 'BGM', type: 'audio', metadata: { duration: 7 } },
    )
    videoTrack.clips.push(
      { id: 'c_1', trackId: videoTrack.id, mediaId: 'med_1', name: 'Shot 1', startTime: 0, duration: 3, inPoint: 0, outPoint: 3 },
      { id: 'c_2', trackId: videoTrack.id, mediaId: 'med_2', name: 'Shot 2', startTime: 3, duration: 4, inPoint: 0, outPoint: 4 },
    )
    // Edge "in" on c_2 must not turn into seg_2.transitionOut, and must not clobber an explicit "out" on c_1
    p.timeline.transitions = [
      { id: 'tr_out_1', clipAId: 'c_1', edge: 'out', type: 'dissolve', duration: 0.35 },
      { id: 'tr_in_1', clipAId: 'c_1', edge: 'in', type: 'wipe', duration: 0.25 },
      { id: 'tr_in_2', clipAId: 'c_2', edge: 'in', type: 'crossfade', duration: 0.5 },
    ]
    p.graphicInstances = [
      {
        id: 'gi_1',
        name: 'Lower Third',
        trackId: graphicsTrack.id,
        startTime: 0.2,
        duration: 2.0,
        template: { id: 'tpl-lower-third', category: 'titles', name: 'Lower Third' },
        values: { title: 'Opening', accent: '#ffffff' },
      },
    ]
    p.textClips = [
      {
        id: 'txt_layer_1',
        trackId: graphicsTrack.id,
        text: 'Opening',
        startTime: 0.2,
        duration: 2.0,
        metadata: { graphicInstanceId: 'gi_1', graphicLayerId: 'layer_title' },
      },
    ]
    audioTrack.clips.push(
      {
        id: 'c_vo', trackId: audioTrack.id, mediaId: 'med_vo', name: 'VO', startTime: 0, duration: 4, inPoint: 0, outPoint: 4,
        metadata: { audioDucking: { enabled: false } },
      },
      {
        id: 'c_bgm', trackId: audioTrack.id, mediaId: 'med_bgm', name: 'BGM', startTime: 0, duration: 7, inPoint: 0, outPoint: 7,
        metadata: { audioDucking: { enabled: true, amountDb: 10 } },
      },
    )
    p.timeline.duration = 7

    const out = extractRecipeFromProject({ projectId: 'clip_canonical_gfx', project: p })
    assert.equal(out.recipe.name.length <= RECIPE_NAME_MAX, true)
    assert.equal(out.recipe.name.isWellFormed(), true)
    assert.equal(out.recipe.name, 'A'.repeat(39))
    assert.equal(out.recipe.segments[0].graphics.length, 1)
    assert.deepEqual(out.recipe.segments[0].graphics[0], {
      templateId: 'tpl-lower-third',
      params: { title: 'Opening', accent: '#ffffff' },
    })
    assert.deepEqual(out.recipe.segments[0].transitionOut, { type: 'dissolve', durationSec: 0.35 })
    assert.deepEqual(out.recipe.segments[1].transitionOut, { type: 'cut' })
    assert.deepEqual(out.recipe.audio.ducking, { enabled: true, amountDb: 10 })
    assert.equal(validateRecipe(out.recipe).ok, true)
  })

  it('wires ClipExportRecipeButton inside Toolbar right section and places UI outside openreel/ without silent catches or raw status hex classes', () => {
    const toolbarSrc = readFileSync(join(CLIP_ROOT, 'src/client/openreel/web/components/editor/Toolbar.tsx'), 'utf8')
    const btnSrc = readFileSync(join(CLIP_ROOT, 'src/client/recipes/ClipExportRecipeButton.tsx'), 'utf8')
    const dlgSrc = readFileSync(join(CLIP_ROOT, 'src/client/recipes/ClipExportRecipeDialog.tsx'), 'utf8')
    const seatSrc = readFileSync(join(CLIP_ROOT, 'src/client/live/EditorSeat.jsx'), 'utf8')
    const cssSrc = readFileSync(join(CLIP_ROOT, 'src/client/recipes/clip-export-recipe.css'), 'utf8')
    const rightIdx = toolbarSrc.indexOf('data-toolbar-section="right"')
    const aiIdx = toolbarSrc.indexOf('<ClipAiEditButton', rightIdx)
    const recipeBtnIdx = toolbarSrc.indexOf('<ClipExportRecipeButton', rightIdx)
    const exportIdx = toolbarSrc.indexOf('<EditorExportControl', rightIdx)
    assert.ok(rightIdx > -1 && aiIdx > rightIdx && recipeBtnIdx > aiIdx && exportIdx > recipeBtnIdx)
    assert.ok(toolbarSrc.includes('../../../../recipes/ClipExportRecipeButton'))
    assert.ok(toolbarSrc.includes('../../../../recipes/ClipExportRecipeDialog'))
    assert.ok(!btnSrc.includes('\u00b7') && !dlgSrc.includes('\u00b7'))
    assert.ok(!dlgSrc.includes('.catch(() => {})') && !dlgSrc.includes('text-status-') && !dlgSrc.includes('<DialogHeader'))
    assert.ok(dlgSrc.includes('result?.conflict') && dlgSrc.includes('result.synchronized === false') && dlgSrc.includes('useVisibleEditorPane'))
    assert.ok(seatSrc.includes('return await runtime.session.save(owner)'))
    assert.ok(cssSrc.includes('--dsw-alias-state-error-primary') && !cssSrc.includes('#') && !cssSrc.includes('scale('))
    assert.equal(zh['Replication recipe name'], '配方名称')
    assert.equal(zh['Save replication recipe'], '保存配方')
  })
})
