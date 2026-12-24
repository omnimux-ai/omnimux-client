import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { catalogRoot } from '../expert/catalog.js'

const tempDirs: string[] = []
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function validatorPath(skill: string, file: string): string {
  return join(catalogRoot(), 'skills', skill, 'scripts', file)
}

function runCli(scriptPath: string, args: string[]) {
  return spawnSync(process.execPath, [scriptPath, ...args], { encoding: 'utf8' })
}

test('validate_video_replication_plan accepts valid plan and blocks placeholders, B-roll lip-flap, drift, and forbidden claims', async () => {
  const script = validatorPath('replicate-viral-video', 'validate_video_replication_plan.mjs')
  const mod = await import(pathToFileURL(script).href) as {
    validateVideoReplicationPlan: (plan: unknown) => { ok: boolean; errors: Array<{ code: string }> }
  }

  const valid = {
    schemaVersion: 1,
    source: { referenceKind: 'local-video', durationSec: 12, aspectRatio: '9:16' },
    targetProduct: {
      name: 'Travel Bottle',
      confirmedFacts: ['500ml stainless steel'],
      forbiddenClaims: ['miracle cure', 'CompetitorBrand'],
    },
    shots: [
      { id: 'shot-1', startSec: 0, endSec: 4, route: 'talking-head', prompt: 'Presenter holds bottle in kitchen.', speechText: 'Here is why this bottle keeps water cold.' },
      { id: 'shot-2', startSec: 4, endSec: 8, route: 'b-roll', prompt: 'Close-up hand pouring ice water, no talking, mouth closed.', forbidMouthMovement: true },
      { id: 'shot-3', startSec: 8, endSec: 12, route: 'motion-code', prompt: 'Animated temperature comparison chart.' },
    ],
    qaCheckpointsSec: [1, 6, 11],
  }
  assert.equal(mod.validateVideoReplicationPlan(valid).ok, true)

  const broken = {
    schemaVersion: 1,
    source: { referenceKind: 'local-video', durationSec: 10, aspectRatio: '9:16' },
    targetProduct: { name: 'Travel Bottle', confirmedFacts: [], forbiddenClaims: ['CompetitorBrand'] },
    shots: [
      { id: 's1', startSec: 0, endSec: 5, route: 'b-roll', prompt: 'A model smiling with {{placeholder}} and CompetitorBrand bottle.', speechText: 'accidental speech' },
      { id: 's2', startSec: 4, endSec: 20, route: 'talking-head', prompt: 'Presenter speaks' },
    ],
    qaCheckpointsSec: [1],
  }
  const res = mod.validateVideoReplicationPlan(broken)
  assert.equal(res.ok, false)
  const codes = new Set(res.errors.map((e) => e.code))
  for (const expected of [
    'unresolved-placeholder',
    'broll-speech-conflict',
    'broll-missing-no-talk-guard',
    'forbidden-claim-leak',
    'overlapping-shot-timing',
    'talking-head-missing-speech',
    'duration-drift-exceeded',
    'insufficient-qa-checkpoints',
  ]) {
    assert.equal(codes.has(expected), true, `expected error code ${expected}, got ${[...codes].join(',')}`)
  }

  const dir = mkdtempSync(join(tmpdir(), 'omx-vid-val-'))
  tempDirs.push(dir)
  const validPath = join(dir, 'plan.json')
  writeFileSync(validPath, JSON.stringify(valid), 'utf8')
  const cliOk = runCli(script, ['--plan', validPath])
  assert.equal(cliOk.status, 0, cliOk.stderr)
})

test('validate_video_replication_plan enforces swaps/adapt, clean/redrawn refs, motion-drive/still-motion, generationUnits, and model prompt lint', async () => {
  const script = validatorPath('replicate-viral-video', 'validate_video_replication_plan.mjs')
  const mod = await import(pathToFileURL(script).href) as {
    validateVideoReplicationPlan: (plan: unknown) => { ok: boolean; errors: Array<{ code: string }>; warnings: Array<{ code: string }> }
    lintPromptForModel: (text: string, options?: Record<string, unknown>) => { errors: Array<{ code: string }>; warnings: Array<{ code: string }> }
  }

  const validUpgraded = {
    schemaVersion: 1,
    targetModel: 'seedance-2.5',
    source: { referenceKind: 'local-video', durationSec: 12, aspectRatio: '9:16' },
    targetProduct: {
      name: 'Insulated Tumbler',
      confirmedFacts: ['600ml stainless steel'],
      forbiddenClaims: ['OldBrand'],
    },
    swaps: [{ from: 'Old Mug', to: 'Insulated Tumbler', image: 'assets/tumbler.png' }],
    adapt: [{ atSec: 2.0, sourceAction: 'pop flip lid', reason: 'new tumbler uses screw cap', adaptedAction: 'twist screw cap open gently with right hand' }],
    shots: [
      {
        id: 's1',
        startSec: 0,
        endSec: 4,
        route: 'b-roll',
        productionClass: 'ai-video',
        sceneId: 'kitchen',
        characterIds: ['host'],
        usesSourceReference: true,
        sourceFrameClean: true,
        redrawnFirstFrame: 'redrawn/s1.png',
        forbidMouthMovement: true,
        prompt: 'Hand holding insulated tumbler, mouth closed, no talking.',
      },
      {
        id: 's2',
        startSec: 4,
        endSec: 8,
        route: 'motion-drive',
        productionClass: 'live-action',
        sceneId: 'studio',
        characterIds: ['dancer'],
        usesDepthDrive: true,
        sourceFrameClean: true,
        prompt: 'Follow depth motion with full body turn.',
      },
      {
        id: 's3',
        startSec: 8,
        endSec: 12,
        route: 'still-motion',
        productionClass: 'still-motion',
        prompt: '',
      },
    ],
    generationUnits: [
      {
        id: 'G1',
        shotIds: ['s1'],
        strategy: 'frames',
        model: 'seedance-2.5',
        prompt: '@图片1 defines the insulated tumbler. Slow dolly in.',
        refImageCount: 1,
        maxRefImages: 4,
        redrawnFramesReady: true,
        sourceClipClean: true,
      },
      {
        id: 'G2',
        shotIds: ['s2'],
        strategy: 'motion-drive',
        model: 'kling-4.0',
        prompt: '@Image1 defines dancer. @Video1 supplies depth motion.',
        refImageCount: 1,
        refVideoCount: 1,
        maxRefVideoSec: 10,
        sourceClipClean: true,
      },
    ],
    qaCheckpointsSec: [1, 6, 11],
  }
  const okRes = mod.validateVideoReplicationPlan(validUpgraded)
  assert.equal(okRes.ok, true, JSON.stringify(okRes.errors))
  assert.equal(okRes.warnings.length, 0, JSON.stringify(okRes.warnings))

  // Empty adapt array is accepted when all swapped actions still hold physically
  const okEmptyAdapt = { ...validUpgraded, adapt: [] }
  assert.equal(mod.validateVideoReplicationPlan(okEmptyAdapt).ok, true)

  // Broken swaps/adapt/unredrawn/overlay/motion-drive/unit invariants
  const broken = {
    schemaVersion: 1,
    targetModel: 'seedance-2.0',
    source: { referenceKind: 'local-video', durationSec: 12, aspectRatio: '9:16' },
    targetProduct: { name: 'Tumbler', confirmedFacts: [], forbiddenClaims: ['OldBrand'] },
    swaps: [{ from: 'Old Mug', to: 'OldBrand clone {{todo}}' }],
    shots: [
      {
        id: 's1',
        startSec: 0,
        endSec: 4,
        route: 'b-roll',
        productionClass: 'screen-capture',
        usesSourceReference: true,
        sourceFrameClean: false,
        forbidMouthMovement: true,
        characterIds: ['a'],
        sceneId: 'sc1',
        prompt: 'Lens holds tumbler.',
      },
      {
        id: 's2',
        startSec: 4,
        endSec: 8,
        route: 'motion-drive',
        characterIds: ['b'],
        sceneId: 'sc2',
        prompt: 'Dance turn.',
      },
      {
        id: 's3',
        startSec: 8,
        endSec: 12,
        route: 'b-roll',
        characterIds: ['c'],
        sceneId: 'sc3',
        forbidMouthMovement: true,
        prompt: 'Product macro.',
      },
    ],
    generationUnits: [
      {
        id: 'G1',
        shotIds: ['s1', 's2', 's3'],
        strategy: 'keyframes',
        prompt: '镜头1（3s）：展示 @图片3。镜头2：转场。',
        refImageCount: 2,
        maxRefImages: 1,
        maxHardcutSec: 8,
        redrawnFramesReady: false,
      },
      {
        id: 'G2',
        shotIds: ['s2', 's1', 'missing-shot'],
        strategy: 'remix',
        prompt: 'Repeat clip',
        maxRefVideoSec: 5,
        sourceClipClean: false,
      },
    ],
    qaCheckpointsSec: [1, 6, 11],
  }
  const badRes = mod.validateVideoReplicationPlan(broken)
  assert.equal(badRes.ok, false)
  const errCodes = new Set(badRes.errors.map((e) => e.code))
  const warnCodes = new Set(badRes.warnings.map((w) => w.code))
  for (const expected of [
    'missing-swap-adapt-check',
    'unresolved-placeholder',
    'forbidden-claim-leak',
    'unclean-reference-overlay',
    'stale-unredrawn-source-frame',
    'motion-drive-missing-driver',
    'unknown-unit-shot',
    'duplicate-shot-in-units',
    'unordered-unit-shots',
    'unit-ref-images-exceeded',
    'unit-ref-video-duration-exceeded',
    'prompt-ref-index-out-of-bounds',
    'prompt-shot-count-mismatch',
    'prompt-seedance20-forbid-seconds',
  ]) {
    assert.equal(errCodes.has(expected), true, `expected error code ${expected}, got ${[...errCodes].join(',')}`)
  }
  for (const expectedWarn of [
    'real-material-routed-to-ai',
    'unit-hardcut-duration-exceeded',
    'discontinuous-montage-pool-risk',
  ]) {
    assert.equal(warnCodes.has(expectedWarn), true, `expected warning code ${expectedWarn}, got ${[...warnCodes].join(',')}`)
  }

  // adapt bounds, forbidden claim leak, and unmapped timestamp
  const badAdapt = {
    ...validUpgraded,
    adapt: [
      { atSec: 99, adaptedAction: 'Use OldBrand grip' },
      { atSec: 10, adaptedAction: 'Hold firmly' },
    ],
  }
  const adaptRes = mod.validateVideoReplicationPlan(badAdapt)
  const adaptErrs = new Set(adaptRes.errors.map((e) => e.code))
  const adaptWarns = new Set(adaptRes.warnings.map((w) => w.code))
  assert.equal(adaptErrs.has('adapt-time-out-of-range'), true)
  assert.equal(adaptErrs.has('forbidden-claim-leak'), true)
  assert.equal(adaptWarns.has('adapt-time-unmapped'), true)

  // Short unit unstable warning
  const shortPlan = {
    schemaVersion: 1,
    source: { referenceKind: 'local-video', durationSec: 1.0, aspectRatio: '9:16' },
    targetProduct: { name: 'Mini', confirmedFacts: [], forbiddenClaims: [] },
    shots: [{ id: 's1', startSec: 0, endSec: 1.0, route: 'b-roll', prompt: 'Quick flash shot.' }],
    generationUnits: [{ id: 'G1', shotIds: ['s1'], strategy: 'text', prompt: 'Quick flash shot.' }],
    qaCheckpointsSec: [0.1, 0.5, 0.9],
  }
  assert.equal(mod.validateVideoReplicationPlan(shortPlan).warnings.some((w) => w.code === 'short-unit-unstable'), true)

  // Direct lintPromptForModel checks (dot and hyphen catalog IDs, false positives, case/zero-index guards, <d> linear strip)
  for (const modelId of ['seedance-2.5', 'seedance-2-5', 'seedance-2-5-720p']) {
    const s25Remix = mod.lintPromptForModel('@图片1 替换原瓶子', { model: modelId, strategy: 'remix', refImageCount: 1 })
    assert.equal(s25Remix.warnings.some((w) => w.code === 'prompt-seedance-edit-trigger-word'), true, `expected warn for ${modelId}`)
    const s25Frames = mod.lintPromptForModel('换成新商品外观', { model: modelId, strategy: 'frames' })
    assert.equal(s25Frames.warnings.some((w) => w.code === 'prompt-seedance-edit-trigger-word'), true, `expected frames warn for ${modelId}`)
    const s25Edit = mod.lintPromptForModel('@图片1 替换原瓶子', { model: modelId, strategy: 'edit', refImageCount: 1 })
    assert.equal(s25Edit.warnings.some((w) => w.code === 'prompt-seedance-edit-trigger-word'), false, `expected no warn on edit for ${modelId}`)
    const s25Len = mod.lintPromptForModel('中'.repeat(505), { model: modelId })
    assert.equal(s25Len.warnings.some((w) => w.code === 'prompt-model-length-exceeded'), true, `expected length warn for ${modelId}`)
  }

  for (const modelId of ['seedance-2.0', 'seedance-2-0', 'seedance-2-0-fast']) {
    const s20Sec = mod.lintPromptForModel('镜头1（3s）：推近。', { model: modelId })
    assert.equal(s20Sec.errors.some((e) => e.code === 'prompt-seedance20-forbid-seconds'), true, `expected seconds err for ${modelId}`)
    const s20Len = mod.lintPromptForModel('中'.repeat(505), { model: modelId })
    assert.equal(s20Len.warnings.some((w) => w.code === 'prompt-model-length-exceeded'), true, `expected length warn for ${modelId}`)
  }

  // False-positive regression: compounds, resolutions, aspect ratios must not trigger out-of-bounds
  const noFalsePos = mod.lintPromptForModel(
    '展示截图3、构图2、地图3，导出视频1080p 与视频4K，保持 image 16:9 画幅。',
    { refImageCount: 0, refVideoCount: 0, expectedShotCount: 1 },
  )
  assert.equal(noFalsePos.errors.length, 0, JSON.stringify(noFalsePos.errors))

  // Case-insensitivity, 0-based <IMAGE_K>, and 1-based index 0 rejections
  assert.equal(
    mod.lintPromptForModel('@image3 with @video2 and @element3', { refImageCount: 1, refVideoCount: 1 }).errors.filter((e) => e.code === 'prompt-ref-index-out-of-bounds').length,
    2,
  )
  assert.equal(
    mod.lintPromptForModel('<image_1> closeup', { refImageCount: 1 }).errors.some((e) => e.code === 'prompt-ref-index-out-of-bounds'),
    true,
  )
  assert.equal(
    mod.lintPromptForModel('<image_0> closeup', { refImageCount: 1 }).errors.some((e) => e.code === 'prompt-ref-index-out-of-bounds'),
    false,
  )
  assert.equal(
    mod.lintPromptForModel('@图片0 与 @视频0', { refImageCount: 2, refVideoCount: 2 }).errors.filter((e) => e.code === 'prompt-ref-index-out-of-bounds').length,
    2,
  )
  assert.equal(
    mod.lintPromptForModel('Crisp image 1080p, image 4K60, image 2,000px, image 2X upscale and video 1080p60 / video 2x replay.', { refImageCount: 1, refVideoCount: 1 }).errors.some((e) => e.code === 'prompt-ref-index-out-of-bounds'),
    false,
  )
  assert.equal(
    mod.lintPromptForModel('按@参考图片3：保持构图，并对齐@参考视频2: 运镜', { refImageCount: 2, refVideoCount: 1 }).errors.filter((e) => e.code === 'prompt-ref-index-out-of-bounds').length,
    2,
  )
  assert.equal(
    mod.lintPromptForModel('按参考图片3保持构图，并对齐参考视频2运镜', { refImageCount: 2, refVideoCount: 1 }).errors.filter((e) => e.code === 'prompt-ref-index-out-of-bounds').length,
    2,
  )
  const validOverlayPlan = {
    schemaVersion: 1,
    source: { referenceKind: 'local-video', durationSec: 8, aspectRatio: '9:16' },
    targetProduct: { name: 'Tumbler', confirmedFacts: ['double-wall'], forbiddenClaims: ['OldBrand'] },
    shots: [
      {
        id: 's1',
        startSec: 0,
        endSec: 8,
        route: 'b-roll',
        forbidMouthMovement: true,
        overlayAnchors: [{ kind: 'huazi', text: '保冷一整天', anchorLine: '早上装的冰水到晚上还是冰的', persistent: false }],
        prompt: 'Close-up insulated tumbler on sunny desk.',
      },
    ],
    qaCheckpointsSec: [1, 4, 7],
  }
  assert.equal(mod.validateVideoReplicationPlan(validOverlayPlan).ok, true)
  assert.equal(
    mod.lintPromptForModel('shot 2 reveals bottle', { expectedShotCount: 1 }).errors.some((e) => e.code === 'prompt-shot-count-mismatch'),
    true,
  )

  const klingRes = mod.lintPromptForModel('Masterpiece 8k product reveal', { model: 'kling-4.0' })
  assert.equal(klingRes.warnings.some((w) => w.code === 'prompt-abstract-quality-buzzword'), true)

  const veoCjkBody = mod.lintPromptForModel('镜头缓慢推近桌面的不锈钢保温杯并停留三秒', { model: 'veo-3.1' })
  assert.equal(veoCjkBody.warnings.some((w) => w.code === 'prompt-model-prefers-english'), true)
  const runwayCjkBody = mod.lintPromptForModel('镜头缓慢推近桌面的不锈钢保温杯并停留三秒', { model: 'runway-gen-4.5' })
  assert.equal(runwayCjkBody.warnings.some((w) => w.code === 'prompt-model-prefers-english'), true)
  const veoQuotedCjk = mod.lintPromptForModel('Medium close-up presenter says "这个保温杯能保冷一整天" while smiling.', { model: 'veo-3.1' })
  assert.equal(veoQuotedCjk.warnings.some((w) => w.code === 'prompt-model-prefers-english'), false)
  const veoDTag = mod.lintPromptForModel('Medium close-up <d>你好世界，欢迎来到直播间看这个保温杯</d> smiling.', { model: 'veo-3.1' })
  assert.equal(veoDTag.warnings.some((w) => w.code === 'prompt-model-prefers-english'), false)
  // Unmatched <d> tags must not hang or blow up
  const unmatchedD = mod.lintPromptForModel(`${'<d>'.repeat(2000)} clean english prompt`, { model: 'veo-3.1' })
  assert.equal(Array.isArray(unmatchedD.warnings), true)

  // Partial generationUnits coverage, motion-drive video ref slot, overlayAnchors, invalid unit limits, non-contiguous adapt span, b-roll depth bypass
  const edgePlan = {
    schemaVersion: 1,
    targetModel: 'seedance-2-0',
    source: { referenceKind: 'local-video', durationSec: 12, aspectRatio: '9:16' },
    targetProduct: { name: 'Tumbler', confirmedFacts: [], forbiddenClaims: ['OldBrand'] },
    swaps: [{ from: 'Old Mug', to: 'New Tumbler' }],
    adapt: [{ atSec: 6.0, adaptedAction: 'Hold cleanly' }],
    shots: [
      {
        id: 's1',
        startSec: 0,
        endSec: 4,
        route: 'b-roll',
        productionClass: 'bad-class',
        usesSourceReference: true,
        usesDepthDrive: true,
        forbidMouthMovement: true,
        characterIds: ['a'],
        sceneId: 'sc1',
        overlayAnchors: [{ kind: 'bad-kind', text: 'OldBrand {{todo}}' }],
        prompt: 'Clean product shot.',
      },
      {
        id: 's2',
        startSec: 4,
        endSec: 8,
        route: 'motion-drive',
        references: ['driver.mp4'],
        prompt: '镜头1（3s）：@Video2 drives dancer.',
      },
      {
        id: 's3',
        startSec: 8,
        endSec: 12,
        route: 'still-motion',
        characterIds: ['b'],
        sceneId: 'sc2',
      },
    ],
    generationUnits: [
      {
        id: 'G1',
        shotIds: ['s1', 's3'],
        strategy: 'frames',
        prompt: 'Two shots with unit limit checks.',
        refImageCount: -2,
        maxRefImages: -1,
        maxRefVideoSec: Number.NaN,
        maxHardcutSec: -5,
      },
      {
        id: 'G1',
        shotIds: [],
        strategy: 'bad-strategy',
        prompt: '',
      },
    ],
    qaCheckpointsSec: [1, 6, 11],
  }
  const edgeRes = mod.validateVideoReplicationPlan(edgePlan)
  const edgeErrs = new Set(edgeRes.errors.map((e) => e.code))
  const edgeWarns = new Set(edgeRes.warnings.map((w) => w.code))
  for (const code of [
    'invalid-production-class',
    'stale-unredrawn-source-frame',
    'invalid-overlay-anchor',
    'prompt-seedance20-forbid-seconds',
    'prompt-ref-index-out-of-bounds',
    'invalid-unit-limit',
    'duplicate-unit-id',
    'missing-unit-shots',
    'invalid-unit-strategy',
    'missing-unit-prompt',
  ]) {
    assert.equal(edgeErrs.has(code), true, `expected edge error ${code}, got ${[...edgeErrs].join(',')}`)
  }
  assert.equal(edgeWarns.has('adapt-time-unmapped'), true, `expected adapt-time-unmapped for non-contiguous unit span, got ${[...edgeWarns].join(',')}`)

  // CLI exit codes
  const dir = mkdtempSync(join(tmpdir(), 'omx-vid-p1-'))
  tempDirs.push(dir)
  const okPath = join(dir, 'ok.json')
  const badPath = join(dir, 'bad.json')
  writeFileSync(okPath, JSON.stringify(validUpgraded), 'utf8')
  writeFileSync(badPath, JSON.stringify(broken), 'utf8')
  assert.equal(runCli(script, ['--plan', okPath]).status, 0)
  assert.equal(runCli(script, ['--plan', badPath]).status, 1)
})

test('validate_carousel_plan enforces contiguous pages, separated roles, placeholders, and risky claims', async () => {
  const script = validatorPath('shoppable-carousel', 'validate_carousel_plan.mjs')
  const mod = await import(pathToFileURL(script).href) as {
    validateCarouselPlan: (plan: unknown) => { ok: boolean; errors: Array<{ code: string }> }
  }

  const valid = {
    product_type: 'insulated bottle',
    selected_playbook: 'scenario-solution',
    reason: 'Best illustrates temperature retention',
    target_market: 'US',
    language: 'en',
    generation_enabled: true,
    pages: [
      {
        page_number: 1,
        image_type: 'hand-held-outdoor',
        sales_role: 'hook',
        shot: 'medium close-up',
        subject_action: 'holding bottle beside iced coffee',
        scene: 'sunny desk',
        layout: 'top headline, centered bottle',
        copy: 'Cold all afternoon.',
        prompt: 'Photorealistic hand holding insulated bottle. Never include unseen gifts or 100% effective claim.',
        fidelity_requirements: ['matte sage green finish'],
        negative_requirements: ['no extra straw'],
      },
    ],
  }
  assert.equal(mod.validateCarouselPlan(valid).ok, true)

  const invalid = {
    product_type: 'bottle',
    selected_playbook: '',
    reason: '{{todo}}',
    target_market: 'US',
    language: 'en',
    generation_enabled: true,
    pages: [
      {
        page_number: 2,
        image_type: 'hook',
        sales_role: 'hook',
        shot: 'close-up',
        subject_action: 'resting',
        scene: 'studio',
        layout: 'center',
        copy: '最强第一效果 100% 有效',
        prompt: '',
        fidelity_requirements: [],
        negative_requirements: [],
      },
    ],
  }
  const res = mod.validateCarouselPlan(invalid)
  assert.equal(res.ok, false)
  const codes = new Set(res.errors.map((e) => e.code))
  for (const expected of [
    'missing-selected_playbook',
    'unresolved-placeholder',
    'non-contiguous-page-number',
    'conflated-image-type-sales-role',
    'risky-marketing-claim',
    'missing-generation-prompt',
    'missing-fidelity-requirements',
    'missing-negative-requirements',
  ]) {
    assert.equal(codes.has(expected), true, `expected ${expected}, got ${[...codes].join(',')}`)
  }

  const dir = mkdtempSync(join(tmpdir(), 'omx-car-val-'))
  tempDirs.push(dir)
  const badPath = join(dir, 'bad.json')
  writeFileSync(badPath, JSON.stringify(invalid), 'utf8')
  const cliBad = runCli(script, [`--plan=${badPath}`])
  assert.equal(cliBad.status, 1)
})

test('validate_carousel_replication blocks missing-ref disguised replication and source brand leaks', async () => {
  const script = validatorPath('replicate-carousel', 'validate_carousel_replication.mjs')
  const mod = await import(pathToFileURL(script).href) as {
    validateCarouselReplication: (plan: unknown, ref?: unknown) => { ok: boolean; errors: Array<{ code: string }> }
  }

  const refManifest = {
    project: 'carousel-replication',
    pages: [{ page_number: 1, download_status: 'success', view_status: 'reviewed' }],
    missing_pages: [2],
  }
  const validPlan = {
    project: 'carousel-replication',
    source_brand_terms: ['OldBrand'],
    generation_enabled: true,
    product: { name: 'PureMug' },
    pages: [
      {
        page_number: 1,
        reference_page: 1,
        is_extension: false,
        image_type: 'product-close-up',
        sales_role: 'hook',
        on_image_text: { headline: 'Built for daily travel' },
        fidelity_requirements: ['ceramic white glaze'],
        prohibited_additions: ['no OldBrand logo'],
        prompt: 'Clean photo of PureMug on oak table. Do not copy OldBrand.',
      },
      {
        page_number: 2,
        reference_page: null,
        is_extension: true,
        image_type: 'spec-card',
        sales_role: 'proof',
        fidelity_requirements: ['350ml capacity marking'],
        prohibited_additions: ['no unseen lid'],
        prompt: 'Overhead flatlay of PureMug with lid beside it.',
      },
    ],
  }
  assert.equal(mod.validateCarouselReplication(validPlan, refManifest).ok, true)

  const disguisedPlan = {
    project: 'carousel-replication',
    source_brand_terms: ['OldBrand'],
    product: { name: 'PureMug' },
    pages: [
      {
        page_number: 1,
        reference_page: 2,
        is_extension: false,
        image_type: 'hook',
        sales_role: 'hook',
        fidelity_requirements: ['white'],
        prohibited_additions: ['none'],
        prompt: 'OldBrand style bottle {{var}}',
      },
    ],
  }
  const res = mod.validateCarouselReplication(disguisedPlan, refManifest)
  assert.equal(res.ok, false)
  const codes = new Set(res.errors.map((e) => e.code))
  for (const expected of ['missing-reference-disguised-as-replication', 'source-brand-leak', 'unresolved-placeholder']) {
    assert.equal(codes.has(expected), true, `expected ${expected}, got ${[...codes].join(',')}`)
  }

  const dir = mkdtempSync(join(tmpdir(), 'omx-rep-val-'))
  tempDirs.push(dir)
  const pFile = join(dir, 'plan.json')
  const rFile = join(dir, 'ref.json')
  writeFileSync(pFile, JSON.stringify(validPlan), 'utf8')
  writeFileSync(rFile, JSON.stringify(refManifest), 'utf8')
  const cliOk = runCli(script, ['--plan', pFile, '--reference-manifest', rFile])
  assert.equal(cliOk.status, 0, cliOk.stderr)
})

test('Phase 3C validate_video_replication_plan enforces sameClipAs, imageReviewDecision, transitionIn, and expanded model dialects', async () => {
  const script = validatorPath('replicate-viral-video', 'validate_video_replication_plan.mjs')
  const mod = await import(pathToFileURL(script).href) as {
    validateVideoReplicationPlan: (plan: unknown) => { ok: boolean; errors: Array<{ code: string }>; warnings: Array<{ code: string }> }
    lintPromptForModel: (text: string, options?: Record<string, unknown>) => { errors: Array<{ code: string }>; warnings: Array<{ code: string }> }
  }

  const validPhase3C = {
    schemaVersion: 1,
    targetModel: 'kling-4.0',
    forensicsRef: 'forensics.json',
    audioPlan: {
      voiceTrack: 'voice.wav',
      bgmTrack: 'bgm.wav',
      sfxEvents: [{ atSec: 2.1, kind: 'pop', note: 'cap open' }],
    },
    source: { referenceKind: 'local-video', durationSec: 12, aspectRatio: '9:16' },
    targetProduct: { name: 'Tumbler', confirmedFacts: ['double-wall'], forbiddenClaims: ['OldBrand'] },
    shots: [
      {
        id: 's1',
        startSec: 0,
        endSec: 4,
        route: 'b-roll',
        productionClass: 'ai-video',
        imageReviewDecision: 'override',
        imageReviewReason: 'Visible hand distortion and text warping at 1.4s.',
        transitionIn: 'cut',
        forbidMouthMovement: true,
        prompt: '[Asset Roles]\n@Image1: tumbler\n@Image2: hand\n@Image3: desk\nHand lifts tumbler cleanly.',
      },
      {
        id: 's2',
        startSec: 4,
        endSec: 8,
        route: 'still-motion',
        transitionIn: 'dissolve',
        stillMotionParams: { zoomPerSecond: 0.04, panX: 0, panY: -0.01, easing: 'ease-out' },
      },
      {
        id: 's3',
        startSec: 8,
        endSec: 12,
        route: 'b-roll',
        sameClipAs: 's1',
        transitionIn: 'flash',
      },
    ],
    generationUnits: [
      {
        id: 'G1',
        shotIds: ['s1'],
        strategy: 'frames',
        model: 'kling-4.0',
        refImageCount: 3,
        prompt: '[Asset Roles]\n@Image1: tumbler\n@Image2: hand\n@Image3: desk\nSlow dolly in on tumbler.',
      },
    ],
    qaCheckpointsSec: [1, 6, 11],
  }
  const okRes = mod.validateVideoReplicationPlan(validPhase3C)
  assert.equal(okRes.ok, true, JSON.stringify(okRes.errors))
  assert.equal(okRes.warnings.length, 0, JSON.stringify(okRes.warnings))

  const badPhase3C = {
    schemaVersion: 1,
    source: { referenceKind: 'local-video', durationSec: 16, aspectRatio: '9:16' },
    targetProduct: { name: 'Tumbler', confirmedFacts: [], forbiddenClaims: [] },
    shots: [
      { id: 's1', startSec: 0, endSec: 4, route: 'b-roll', sameClipAs: 's1', imageReviewDecision: 'override', transitionIn: 'bogus', stillMotionParams: { zoomPerSecond: Number.NaN, easing: 'bounce' }, prompt: 'Shot 1.' },
      { id: 's2', startSec: 4, endSec: 8, route: 'b-roll', sameClipAs: 's3', imageReviewDecision: 'unconfirmed', prompt: 'Shot 2.' },
      { id: 's3', startSec: 8, endSec: 12, route: 'b-roll', sameClipAs: 's1', prompt: 'Shot 3.' },
      { id: 's4', startSec: 12, endSec: 16, route: 'b-roll', sameClipAs: 'missing', prompt: 'Shot 4.' },
    ],
    generationUnits: [
      { id: 'G1', shotIds: ['s3'], strategy: 'frames', prompt: 'Should reject reused shot.' },
    ],
    qaCheckpointsSec: [1, 6, 15],
  }
  const badRes = mod.validateVideoReplicationPlan(badPhase3C)
  const errCodes = new Set(badRes.errors.map((e) => e.code))
  const warnCodes = new Set(badRes.warnings.map((w) => w.code))
  for (const code of [
    'same-clip-self-ref',
    'same-clip-forward-ref',
    'same-clip-chain',
    'same-clip-unknown-target',
    'reused-shot-in-generation-unit',
    'override-missing-reason',
    'invalid-transition-in',
    'invalid-still-motion-params',
  ]) {
    assert.equal(errCodes.has(code), true, `expected error ${code}, got ${[...errCodes].join(',')}`)
  }
  assert.equal(warnCodes.has('unconfirmed-class-on-ai-route'), true)

  // Expanded model dialect checks
  assert.equal(
    mod.lintPromptForModel('a'.repeat(2050), { model: 'minimax-h3' }).warnings.some((w) => w.code === 'prompt-model-length-exceeded'),
    true,
  )
  assert.equal(
    mod.lintPromptForModel('a'.repeat(2050), { model: 'hailuo-02' }).warnings.some((w) => w.code === 'prompt-model-length-exceeded'),
    true,
  )
  assert.equal(
    mod.lintPromptForModel('镜头缓慢推近桌面的保温杯并停留三秒', { model: 'sora-2' }).warnings.some((w) => w.code === 'prompt-model-prefers-english'),
    true,
  )
  assert.equal(
    mod.lintPromptForModel('8k masterpiece bottle reveal', { model: 'sora-2' }).warnings.some((w) => w.code === 'prompt-abstract-quality-buzzword'),
    true,
  )
  assert.equal(
    mod.lintPromptForModel('a'.repeat(1250), { model: 'vidu-q2' }).warnings.some((w) => w.code === 'prompt-model-length-exceeded'),
    true,
  )
  assert.equal(
    mod.lintPromptForModel('a'.repeat(1250), { model: 'pixverse-v4' }).warnings.some((w) => w.code === 'prompt-model-length-exceeded'),
    true,
  )
  assert.equal(
    mod.lintPromptForModel('8k masterpiece ' + 'a'.repeat(1250), { model: 'wan-2.1' }).warnings.filter((w) => w.code === 'prompt-model-length-exceeded' || w.code === 'prompt-abstract-quality-buzzword').length,
    2,
  )
  assert.equal(
    mod.lintPromptForModel('@Image1 tumbler, @Image2 hand, @Image3 desk.', { model: 'kling-4.0', refImageCount: 3 }).warnings.some((w) => w.code === 'prompt-kling-missing-asset-roles'),
    true,
  )

  // P1-2, P2-7, P2-9: forensics-emitted transitions, reused talking-head/motion-drive, source.localPath, audioPlan sub-field checks
  const extendedOk = {
    schemaVersion: 1,
    audioPlan: { voiceTrack: 'v.wav', bgmTrack: 'b.wav', sfxEvents: [{ atSec: 0.5, kind: 'whoosh', note: 'intro' }] },
    source: { referenceKind: 'local-video', localPath: 'source.mp4', durationSec: 16, aspectRatio: '9:16' },
    targetProduct: { name: 'Tumbler', confirmedFacts: [], forbiddenClaims: [] },
    shots: [
      { id: 's1', startSec: 0, endSec: 4, route: 'talking-head', transitionIn: 'start', speechText: 'Hello world', prompt: 'Presenter talks.' },
      { id: 's2', startSec: 4, endSec: 8, route: 'motion-drive', transitionIn: 'whip', usesDepthDrive: true, sourceFrameClean: true, prompt: 'Full spin.' },
      { id: 's3', startSec: 8, endSec: 12, route: 'talking-head', sameClipAs: 's1', transitionIn: 'shake' },
      { id: 's4', startSec: 12, endSec: 16, route: 'motion-drive', sameClipAs: 's2', transitionIn: 'glitch' },
    ],
    qaCheckpointsSec: [1, 6, 14],
  }
  const extRes = mod.validateVideoReplicationPlan(extendedOk)
  assert.equal(extRes.ok, true, JSON.stringify(extRes.errors))
  assert.equal(
    mod.validateVideoReplicationPlan({ ...extendedOk, shots: [{ ...extendedOk.shots[0], transitionIn: 'spin' }, ...extendedOk.shots.slice(1)] }).ok,
    true,
  )
  const badAudioRes = mod.validateVideoReplicationPlan({
    ...extendedOk,
    audioPlan: { voiceTrack: 123, sfxEvents: 'bad' },
  })
  assert.equal(badAudioRes.errors.filter((e) => e.code === 'invalid-audio-plan').length, 2)
})

test('Phase 3C replication_state manages idempotent resume, reused clips, user media gating, and blocks original footage', async () => {
  const script = validatorPath('replicate-viral-video', 'replication_state.mjs')
  const { readFileSync } = await import('node:fs')
  const dir = mkdtempSync(join(tmpdir(), 'omx-rep-state-'))
  tempDirs.push(dir)

  const refVideo = join(dir, 'source.mp4')
  const gen1 = join(dir, 'gen-s1.mp4')
  const user2 = join(dir, 'user-s2.mp4')
  const emptyFile = join(dir, 'empty.mp4')
  writeFileSync(refVideo, 'ref-source-bytes')
  writeFileSync(gen1, 'generated-clip-bytes')
  writeFileSync(user2, 'user-recording-bytes')
  writeFileSync(emptyFile, '')

  const planPath = join(dir, 'plan.json')
  writeFileSync(planPath, JSON.stringify({
    schemaVersion: 1,
    source: { referenceKind: 'local-video', localPath: refVideo, durationSec: 9, aspectRatio: '9:16' },
    targetProduct: { name: 'Bottle', confirmedFacts: [], forbiddenClaims: [] },
    shots: [
      { id: 's1', startSec: 0, endSec: 3, route: 'b-roll', prompt: 'Shot 1.' },
      { id: 's2', startSec: 3, endSec: 6, route: 'product-real', productionClass: 'screen-capture' },
      { id: 's3', startSec: 6, endSec: 9, route: 'b-roll', sameClipAs: 's1' },
    ],
    qaCheckpointsSec: [1, 4, 8],
  }), 'utf8')

  const init1 = runCli(script, ['init', '--plan', planPath, '--state-dir', dir])
  assert.equal(init1.status, 0, init1.stderr)
  const next1 = JSON.parse(runCli(script, ['next', '--state-dir', dir]).stdout)
  assert.deepEqual(next1.pendingGeneration, ['s1'])
  assert.deepEqual(next1.blockedNeedUserMedia, ['s2'])
  assert.equal(next1.reused[0].id, 's3')
  assert.equal(next1.reused[0].ready, false)

  // Missing, empty, and original reference footage must fail closed
  assert.equal(runCli(script, ['record-generated', '--state-dir', dir, '--shot', 's1', '--file', join(dir, 'missing.mp4')]).status, 1)
  assert.equal(runCli(script, ['record-generated', '--state-dir', dir, '--shot', 's1', '--file', emptyFile]).status, 1)
  assert.equal(runCli(script, ['record-generated', '--state-dir', dir, '--shot', 's1', '--file', refVideo]).status, 1)

  // Record valid generated clip & verify reused shot links automatically
  assert.equal(runCli(script, ['record-generated', '--state-dir', dir, '--shot', 's1', '--file', gen1]).status, 0)
  // Idempotent init preserves generated entry
  assert.equal(runCli(script, ['init', '--plan', planPath, '--state-dir', dir]).status, 0)
  const next2 = JSON.parse(runCli(script, ['next', '--state-dir', dir]).stdout)
  assert.deepEqual(next2.pendingGeneration, [])
  assert.deepEqual(next2.blockedNeedUserMedia, ['s2'])
  assert.equal(next2.reused[0].ready, true)

  // Record user clip unlocks blocked shot and updates user-clips.json + status.md
  assert.equal(runCli(script, ['record-user-clip', '--state-dir', dir, '--shot', 's2', '--file', user2, '--note', 'user screen cap']).status, 0)
  const next3 = JSON.parse(runCli(script, ['next', '--state-dir', dir]).stdout)
  assert.deepEqual(next3.ready.sort(), ['s1', 's2', 's3'])
  const statusMd = readFileSync(join(dir, 'status.md'), 'utf8')
  assert.match(statusMd, /user_provided/)
  assert.match(statusMd, /reuses s1/)

  // --reset clears completed progress
  assert.equal(runCli(script, ['init', '--plan', planPath, '--state-dir', dir, '--reset']).status, 0)
  const nextReset = JSON.parse(runCli(script, ['next', '--state-dir', dir]).stdout)
  assert.deepEqual(nextReset.pendingGeneration, ['s1'])

  // P1-1: symlink, hardlink, and relative source.localPath from another cwd must all fail closed
  const { linkSync, symlinkSync } = await import('node:fs')
  const symRef = join(dir, 'sym-ref.mp4')
  const hardRef = join(dir, 'hard-ref.mp4')
  symlinkSync(refVideo, symRef)
  linkSync(refVideo, hardRef)
  assert.equal(runCli(script, ['record-generated', '--state-dir', dir, '--shot', 's1', '--file', symRef]).status, 1)
  assert.equal(runCli(script, ['record-generated', '--state-dir', dir, '--shot', 's1', '--file', hardRef]).status, 1)

  const relPlanPath = join(dir, 'rel-plan.json')
  writeFileSync(relPlanPath, JSON.stringify({
    schemaVersion: 1,
    source: { referenceKind: 'local-video', localPath: 'source.mp4', durationSec: 3, aspectRatio: '9:16' },
    targetProduct: { name: 'Bottle', confirmedFacts: [], forbiddenClaims: [] },
    shots: [{ id: 's1', startSec: 0, endSec: 3, route: 'b-roll', prompt: 'Shot 1.' }],
    qaCheckpointsSec: [0.5, 1.5, 2.5],
  }), 'utf8')
  const relDir = mkdtempSync(join(tmpdir(), 'omx-rep-rel-'))
  tempDirs.push(relDir)
  assert.equal(spawnSync(process.execPath, [script, 'init', '--plan', relPlanPath, '--state-dir', relDir], { cwd: tmpdir(), encoding: 'utf8' }).status, 0)
  assert.equal(spawnSync(process.execPath, [script, 'record-generated', '--state-dir', relDir, '--shot', 's1', '--file', refVideo], { cwd: tmpdir(), encoding: 'utf8' }).status, 1)

  // P2-8: invalid sameClipAs graph in init must fail closed
  const badGraphPath = join(dir, 'bad-graph.json')
  writeFileSync(badGraphPath, JSON.stringify({
    schemaVersion: 1,
    source: { referenceKind: 'local-video', durationSec: 6, aspectRatio: '9:16' },
    targetProduct: { name: 'Bottle', confirmedFacts: [], forbiddenClaims: [] },
    shots: [
      { id: 's1', startSec: 0, endSec: 3, route: 'b-roll', sameClipAs: 'missing' },
      { id: 's2', startSec: 3, endSec: 6, route: 'b-roll', prompt: 'Shot 2.' },
    ],
    qaCheckpointsSec: [1, 3, 5],
  }), 'utf8')
  assert.equal(runCli(script, ['init', '--plan', badGraphPath, '--state-dir', relDir, '--reset']).status, 1)
})

test('Phase 3C replication_memory enforces user confirmation guard, class validation, pattern lookup, and eval export', async () => {
  const script = validatorPath('replicate-viral-video', 'replication_memory.mjs')
  const { readFileSync } = await import('node:fs')
  const memDir = mkdtempSync(join(tmpdir(), 'omx-rep-mem-'))
  tempDirs.push(memDir)

  // Writes without --confirmed-by-user MUST fail closed
  const denyCorr = runCli(script, ['correct', '--memory-dir', memDir, '--source-hash', 'abc', '--from', 'ai-video', '--label', 'stop-motion', '--note', 'guess'])
  assert.equal(denyCorr.status, 1)
  assert.match(denyCorr.stderr, /user-confirmation-required/)
  const denyPref = runCli(script, ['prefs', '--memory-dir', memDir, '--key', 'targetModel', '--value', 'kling-4.0'])
  assert.equal(denyPref.status, 1)
  assert.match(denyPref.stderr, /user-confirmation-required/)

  // Invalid production class rejected
  const badClass = runCli(script, ['correct', '--memory-dir', memDir, '--confirmed-by-user', '--label', 'invalid-class'])
  assert.equal(badClass.status, 1)
  assert.match(badClass.stderr, /invalid-production-class/)

  // Record 2 recurring corrections + preference
  assert.equal(runCli(script, ['correct', '--memory-dir', memDir, '--confirmed-by-user', '--source-hash', 'hash-1', '--from', 'ai-video', '--label', 'stop-motion', '--shots', '2,4', '--note', 'real stop motion']).status, 0)
  assert.equal(runCli(script, ['correct', '--memory-dir', memDir, '--confirmed-by-user', '--source-hash', 'hash-2', '--from', 'ai-video', '--label', 'stop-motion', '--shots', 'all', '--note', 'clay animation']).status, 0)
  assert.equal(runCli(script, ['prefs', '--memory-dir', memDir, '--confirmed-by-user', '--key', 'targetModel', '--value', 'kling-4.0', '--note', 'Keep replies concise']).status, 0)

  const lookupRes = JSON.parse(runCli(script, ['lookup', '--memory-dir', memDir, '--source-hash', 'hash-1', '--from', 'ai-video']).stdout)
  assert.equal(lookupRes.exactCorrections.length, 1)
  assert.equal(lookupRes.exactCorrections[0].label, 'stop-motion')
  assert.equal(lookupRes.recurringPatterns.length, 1)
  assert.equal(lookupRes.recurringPatterns[0].count, 2)
  assert.equal(lookupRes.prefs.settings.targetModel, 'kling-4.0')

  const yamlDest = join(memDir, 'user_labels.yaml')
  assert.equal(runCli(script, ['export-eval', '--memory-dir', memDir, '--format', 'yaml', '--dest', yamlDest]).status, 0)
  const yamlText = readFileSync(yamlDest, 'utf8')
  assert.match(yamlText, /samples:/)
  assert.match(yamlText, /label: "stop-motion"/)

  // P2-10: empty YAML export returns empty array and U+2028/U+2029 are escaped
  const emptyMemDir = mkdtempSync(join(tmpdir(), 'omx-rep-mem-empty-'))
  tempDirs.push(emptyMemDir)
  const emptyYaml = JSON.parse(runCli(script, ['export-eval', '--memory-dir', emptyMemDir, '--format', 'yaml']).stdout)
  assert.equal(emptyYaml.content, 'samples: []\n')

  assert.equal(runCli(script, ['correct', '--memory-dir', emptyMemDir, '--confirmed-by-user', '--label', 'live-action', '--note', 'line\u2028sep\u2029end']).status, 0)
  const escapedYaml = JSON.parse(runCli(script, ['export-eval', '--memory-dir', emptyMemDir, '--format', 'yaml']).stdout)
  assert.equal(escapedYaml.content.includes('\u2028'), false)
  assert.equal(escapedYaml.content.includes('\u2029'), false)
  assert.match(escapedYaml.content, /\\u2028/)
  assert.match(escapedYaml.content, /\\u2029/)
})
