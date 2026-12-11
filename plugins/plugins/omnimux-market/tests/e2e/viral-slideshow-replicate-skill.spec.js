import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { validateAssetAgainstSlot } from '../../../../packages/generation-capabilities/src/index.js'
import { collectRegisteredRuntimeTools } from '../../../../scripts/verify-skill-hygiene.mjs'
import { validateReplicationPlan } from '../../catalog/skills/viral-slideshow-replicate/scripts/validate_replication_plan.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const MARKET_ROOT = resolve(here, '../..')
const PLUGINS_DIR = resolve(MARKET_ROOT, '..')
const REPO_ROOT = resolve(PLUGINS_DIR, '..')
const SKILL_DIR = join(MARKET_ROOT, 'catalog/skills/viral-slideshow-replicate')
const VALIDATOR_PATH = join(SKILL_DIR, 'scripts/validate_replication_plan.mjs')
const REPLICATE_CAROUSEL_DIR = join(MARKET_ROOT, 'catalog/skills/replicate-carousel')

function createValidPlan(overrides = {}) {
  const base = {
    project: 'daily-vitality-carousel',
    imageSourceMode: 'ai',
    targetPlatform: 'tiktok',
    sourcePageTextLanguage: 'en',
    product: {
      id: 'prod-001',
      name: 'MorningPulse',
      brand: 'PulseLab',
      packagingType: 'matte stand-up pouch',
      sellingPoints: ['clean daily focus', 'gentle afternoon hydration'],
      referenceImages: ['assets/products/morningpulse-pouch.png'],
      exposurePolicy: 'first_last',
      productConflictTerms: ['PulseCaps'],
    },
    sourceConflictTerms: ['PCOS', 'pregnancy test', 'ovulation'],
    template: {
      name: '4-slide everyday routine proof',
      coreMechanic: 'hook -> relatable slump -> habit proof -> product reveal',
      aspectRatio: '3:4',
      pageCount: 4,
      pages: [
        {
          pageIndex: 1,
          role: 'hook',
          visualSkeleton: 'hand holding pouch over kitchen counter',
          inImageTextSkeleton: 'why I stopped skipping mornings',
          dynamicSlots: ['routine_trigger'],
          allowProduct: true,
        },
        {
          pageIndex: 2,
          role: 'pain_point',
          visualSkeleton: 'messy wooden desk with cold coffee mug',
          inImageTextSkeleton: '3pm brain fog hit every single day',
          dynamicSlots: ['pain_moment'],
          allowProduct: false,
        },
        {
          pageIndex: 3,
          role: 'proof',
          visualSkeleton: 'reusable water bottle and paper habit tracker',
          inImageTextSkeleton: 'small daily hydration reset changed my week',
          dynamicSlots: ['habit_proof'],
          allowProduct: false,
        },
        {
          pageIndex: 4,
          role: 'cta',
          visualSkeleton: 'product pouch next to notebook and car keys',
          inImageTextSkeleton: 'part of my morning counter setup now',
          dynamicSlots: ['closing_cta'],
          allowProduct: true,
        },
      ],
    },
    variants: [
      {
        variantIndex: 1,
        title: 'how my afternoon slump actually shifted',
        caption: 'took three weeks of tracking my water and morning habits before noticing a real difference #morningroutine #dailyfocus',
        hashtags: ['#morningroutine', '#dailyfocus', '#habittracker'],
        pages: [
          {
            pageIndex: 1,
            allowProduct: true,
            inImageCopy: { headline: 'stopped hitting a wall at 3pm', body: 'started fixing my morning first' },
            imagePrompt: [
              'Vertical 3:4 raw phone photo of a matte product pouch on a cluttered sunlit counter, referencing @图片1.',
              'PRODUCT REFERENCE POLICY:',
              'Use @图片1 as the product reference image.',
              'NEGATIVE PROMPT / DO NOT GENERATE:',
              'polished advertisement; clean stock photo; studio product shot; brochure; infographic.',
            ].join('\n'),
            references: [{ type: 'image', role: 'reference', targetSlot: 'reference_image', pathOrUrl: 'assets/products/morningpulse-pouch.png' }],
            dest: 'outputs/v1/slide-01.png',
          },
          {
            pageIndex: 2,
            allowProduct: false,
            inImageCopy: { headline: 'every afternoon looked like this', body: 'half-drunk iced coffee and 14 open tabs' },
            imagePrompt: [
              'Raw candid phone-shot of a messy desk with a ceramic coffee mug and laptop.',
              'IMAGE OBJECT VISIBILITY CONTRACT:',
              'This page must contain zero visible product objects.',
              'Do not draw any supplement, vitamin product, tablets, capsules, pills, package, pouch, bottle, label, logo, or MorningPulse.',
              'Zero pregnancy test or ovulation imagery.',
              'NEGATIVE PROMPT / DO NOT GENERATE:',
              'MorningPulse; supplement pouch; product bottle; PCOS; pregnancy test; clean ad; polished advertisement; clinic brochure; infographic.',
              '',
              'QUALITY BAR:',
              'Raw phone-shot carousel, imperfect but readable, zero generic ad polish.',
            ].join('\n'),
            references: [],
            dest: 'outputs/v1/slide-02.png',
          },
          {
            pageIndex: 3,
            allowProduct: false,
            inImageCopy: { headline: 'tiny habit stack that actually stuck', body: 'water bottle refill plus 10-minute walk' },
            imagePrompt: [
              'Candid morning kitchen table with a clear reusable water bottle and handwritten notebook.',
              'Do not draw any product pouch, supplement bottle, brand logo, or @图片1.',
              'NEGATIVE PROMPT / DO NOT GENERATE:',
              'polished advertisement; stock photo; vector icon; PulseLab; MorningPulse; matte stand-up pouch.',
            ].join('\n'),
            references: [],
            dest: 'outputs/v1/slide-03.png',
          },
          {
            pageIndex: 4,
            allowProduct: true,
            inImageCopy: { headline: 'now sitting right next to my keys', body: 'save this if your afternoons drag' },
            imagePrompt: [
              'Raw iPhone photo of @图片1 resting beside car keys on entryway shelf.',
              'NEGATIVE PROMPT / DO NOT GENERATE:',
              'clean ad; studio product shot; brochure.',
            ].join('\n'),
            references: [{ type: 'image', role: 'reference', pathOrUrl: 'assets/products/morningpulse-pouch.png' }],
            dest: 'outputs/v1/slide-04.png',
          },
        ],
      },
    ],
  }
  return { ...base, ...overrides }
}

function runValidatorCli(planObjOrRaw) {
  const dir = mkdtempSync(join(tmpdir(), 'viral-slideshow-val-'))
  try {
    const filePath = join(dir, 'plan.json')
    writeFileSync(filePath, typeof planObjOrRaw === 'string' ? planObjOrRaw : JSON.stringify(planObjOrRaw, null, 2), 'utf8')
    return spawnSync(process.execPath, [VALIDATOR_PATH, '--plan', filePath, '--json'], { encoding: 'utf8' })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('viral-slideshow-replicate: 技能包资产完备、Schema 合法且零污染/零禁词/零中点', () => {
  const requiredFiles = [
    'SKILL.md',
    'meta.yaml',
    'templates/replication-plan.schema.json',
    'scripts/validate_replication_plan.mjs',
    'references/01-source-deconstruction-prompts.md',
    'references/02-template-reverse-prompts.md',
    'references/03-replication-planner-prompt.md',
    'references/04-image-prompt-builder.md',
    'references/05-caption-and-copy-prompts.md',
  ]
  for (const rel of requiredFiles) {
    assert.ok(existsSync(join(SKILL_DIR, rel)), `缺少必需文件: ${rel}`)
  }

  const schema = JSON.parse(readFileSync(join(SKILL_DIR, 'templates/replication-plan.schema.json'), 'utf8'))
  assert.deepEqual(
    schema.properties.template.properties.pages.items.properties.role.enum,
    ['hook', 'pain_point', 'solution', 'proof', 'cta', 'transition', 'summary'],
  )
  assert.deepEqual(
    schema.properties.variants.items.properties.pages.items.properties.references.items.required,
    ['type', 'role', 'pathOrUrl'],
  )

  const localHomePrefix = ['/', 'Users', '/'].join('')
  const forbidden = new RegExp(`(eslint-disable|WorkBuddy|kling-generation-runtime|hailuoai|${localHomePrefix}|·)`)
  const textsToCheck = [
    readFileSync(join(SKILL_DIR, 'SKILL.md'), 'utf8'),
    readFileSync(join(SKILL_DIR, 'meta.yaml'), 'utf8'),
    readFileSync(join(SKILL_DIR, 'templates/replication-plan.schema.json'), 'utf8'),
    ...readdirSync(join(SKILL_DIR, 'references')).map((f) => readFileSync(join(SKILL_DIR, 'references', f), 'utf8')),
  ]
  for (const content of textsToCheck) {
    const match = forbidden.exec(content)
    assert.equal(match, null, `检测到禁用词/残留符号: ${match?.[0]}`)
  }
})

test('viral-slideshow-replicate: SKILL.md 引用工具全部在 OmniMux 注册且参考图契约兼容 Hub SubmitGuard', () => {
  const skillMd = readFileSync(join(SKILL_DIR, 'SKILL.md'), 'utf8')
  const registered = collectRegisteredRuntimeTools(PLUGINS_DIR)
  const matches = new Set(skillMd.match(/\b(?:inspiration|products|assets|omnimux|workflow|display)_[a-z0-9_]+\b/g) || [])
  assert.ok(matches.size >= 10, 'SKILL.md 应显式映射 OmniMux 工具链')
  for (const toolName of matches) {
    assert.ok(registered.has(toolName), `检测到未注册工具名: ${toolName}`)
  }

  // 与 Hub SubmitGuard 真实插槽判定核对：role="reference" / targetSlot="reference_image" 可兼容单多参考图模型
  const slot = { slot: 'reference_images', type: 'image', role: 'reference', allowedMimes: ['image/png'] }
  assert.deepEqual(validateAssetAgainstSlot({ type: 'image', role: 'reference', mime: 'image/png' }, slot), { ok: true })
  assert.deepEqual(validateAssetAgainstSlot({ type: 'image', role: 'reference', targetSlot: 'reference_image', mime: 'image/png' }, slot), { ok: true })
  assert.equal(validateAssetAgainstSlot({ type: 'image', role: 'product', targetSlot: '@图片1', mime: 'image/png' }, slot).ok, false)
})

test('viral-slideshow-replicate: 目录、推荐列表、精选快照同步更新且与电商轮播复刻边界清晰', () => {
  const catalog = JSON.parse(readFileSync(join(MARKET_ROOT, 'catalog/index.json'), 'utf8'))
  const rec = JSON.parse(readFileSync(join(MARKET_ROOT, 'catalog/skill-recommendations.json'), 'utf8'))
  const snapshot = JSON.parse(readFileSync(join(PLUGINS_DIR, 'omnimux/src/client/session-guide/skills/featured-skills.json'), 'utf8'))
  const presetSkills = JSON.parse(readFileSync(join(MARKET_ROOT, 'catalog/preset-skills.json'), 'utf8'))
  const omniAgentPreset = JSON.parse(readFileSync(join(REPO_ROOT, 'presets/omni-agent/skills.json'), 'utf8'))

  const viralItem = catalog.items.find((i) => i.id === 'sk-omx-viral-slideshow-replicate')
  assert.ok(viralItem, 'catalog/index.json 必须包含 sk-omx-viral-slideshow-replicate')
  assert.equal(viralItem.skill, 'viral-slideshow-replicate')
  assert.equal(viralItem.titleZh, '爆款图文裂变')
  assert.equal(viralItem.titleEn, 'Viral Slideshow Replication')
  assert.equal(viralItem.recommended, true)
  assert.equal(viralItem.isHot, false)
  assert.equal(viralItem.isNew, false)
  assert.equal(viralItem.scenario, 'scene-replicate')
  assert.equal(viralItem.category, 'image-static')

  assert.ok(rec.featuredSkills.includes('sk-omx-viral-slideshow-replicate'))
  assert.ok(snapshot.skills.some((s) => s.id === 'sk-omx-viral-slideshow-replicate'))

  const carouselItem = catalog.items.find((i) => i.id === 'sk-omx-replicate-carousel')
  assert.equal(carouselItem.titleZh, '电商轮播复刻')
  assert.equal(carouselItem.titleEn, 'E-Commerce Carousel Replication')
  assert.equal(JSON.stringify(presetSkills).includes('复刻爆款图文'), false)
  assert.equal(JSON.stringify(omniAgentPreset).includes('复刻爆款图文'), false)

  const carouselSkillMd = readFileSync(join(REPLICATE_CAROUSEL_DIR, 'SKILL.md'), 'utf8')
  const viralSkillMd = readFileSync(join(SKILL_DIR, 'SKILL.md'), 'utf8')
  assert.match(carouselSkillMd, /viral-slideshow-replicate/)
  assert.match(carouselSkillMd, /shoppable-carousel/)
  assert.match(viralSkillMd, /replicate-carousel/)
  assert.match(viralSkillMd, /shoppable-carousel/)
})

test('validate_replication_plan.mjs: 正向通过与各类违规（含绕过对抗）双向证伪', () => {
  // 1. Valid plan (with negated hidden-page wording, valid water bottle, post-negative QUALITY BAR)
  const validPlan = createValidPlan()
  const directValid = validateReplicationPlan(validPlan)
  assert.equal(directValid.ok, true, JSON.stringify(directValid.errors))
  const cliValid = runValidatorCli(validPlan)
  assert.equal(cliValid.status, 0, cliValid.stdout + cliValid.stderr)
  assert.equal(JSON.parse(cliValid.stdout).ok, true)

  // 2. template-incomplete + missing product.id / variantIndex / invalid ref shape
  const incompletePlan = createValidPlan({ template: { ...validPlan.template, aspectRatio: '' } })
  incompletePlan.product.id = undefined
  incompletePlan.variants[0].variantIndex = 0
  assert.ok(validateReplicationPlan(incompletePlan).errors.some((e) => e.code === 'template-incomplete'))
  assert.equal(runValidatorCli(incompletePlan).status, 1)

  // 3. product-policy-mismatch + invalid customAllowedPages ([99, "1"])
  const mismatchPlan = createValidPlan()
  mismatchPlan.variants[0].pages[1].allowProduct = true
  mismatchPlan.variants[0].pages[1].references = [{ type: 'image', role: 'reference', pathOrUrl: 'a.png' }]
  assert.ok(validateReplicationPlan(mismatchPlan).errors.some((e) => e.code === 'product-policy-mismatch'))
  const badCustomPlan = createValidPlan()
  badCustomPlan.product.exposurePolicy = 'custom'
  badCustomPlan.product.customAllowedPages = [99, '1']
  assert.ok(validateReplicationPlan(badCustomPlan).errors.some((e) => e.code === 'product-policy-mismatch'))

  // 4. allowed-page-missing-reference (empty references OR missing @图片1 OR old invalid role:"product"/targetSlot:"@图片1")
  const missingRefPlan = createValidPlan()
  missingRefPlan.variants[0].pages[0].references = []
  assert.ok(validateReplicationPlan(missingRefPlan).errors.some((e) => e.code === 'allowed-page-missing-reference'))
  const missingAliasPlan = createValidPlan()
  missingAliasPlan.variants[0].pages[0].imagePrompt = 'Raw kitchen counter photo.\nNEGATIVE PROMPT / DO NOT GENERATE:\nclean ad.'
  assert.ok(validateReplicationPlan(missingAliasPlan).errors.some((e) => e.code === 'allowed-page-missing-reference'))
  const legacySlotPlan = createValidPlan()
  legacySlotPlan.variants[0].pages[0].references = [{ type: 'image', role: 'product', targetSlot: '@图片1', pathOrUrl: 'a.png' }]
  assert.equal(validateReplicationPlan(legacySlotPlan).ok, false)

  // 5. hidden-page-reference-forbidden (references[], prompt @图片1, AND inImageCopy @图片1)
  const hiddenRefPlan = createValidPlan()
  hiddenRefPlan.variants[0].pages[1].references = [{ type: 'image', role: 'reference', pathOrUrl: 'leak.png' }]
  hiddenRefPlan.variants[0].pages[1].inImageCopy.body = 'check @图片1 in frame'
  hiddenRefPlan.variants[0].pages[1].imagePrompt = 'Use @图片1 on desk.\nNEGATIVE PROMPT / DO NOT GENERATE:\nclean ad.'
  const hiddenRefRes = validateReplicationPlan(hiddenRefPlan)
  assert.equal(hiddenRefRes.errors.filter((e) => e.code === 'hidden-page-reference-forbidden').length, 3)
  assert.equal(runValidatorCli(hiddenRefPlan).status, 1)

  // 6. hidden-page-product-leak (including negated public copy & CJK 无-bypass attempt)
  const prodLeakPlan = createValidPlan()
  prodLeakPlan.variants[0].pages[1].inImageCopy.headline = 'No more 3pm crash with MorningPulse'
  prodLeakPlan.variants[0].pages[2].imagePrompt = [
    '早晨无精打采，桌上是MorningPulse；不要担心，试试看。',
    'NEGATIVE PROMPT / DO NOT GENERATE:',
    'clean advertisement.',
  ].join('\n')
  const prodLeakRes = validateReplicationPlan(prodLeakPlan)
  assert.equal(prodLeakRes.errors.filter((e) => e.code === 'hidden-page-product-leak').length, 2)

  // 7. hidden-page-packaging-leak (inImageCopy + packaging sub-phrase + 1-char CJK + post-negative QUALITY BAR + water-bottle exemption)
  const pkgLeakPlan = createValidPlan()
  pkgLeakPlan.product.productConflictTerms.push('罐')
  pkgLeakPlan.variants[0].pages[1].inImageCopy.headline = 'Grab the matte stand-up pouch'
  pkgLeakPlan.variants[0].pages[1].inImageCopy.body = '桌面只放水瓶与一罐蛋白粉'
  pkgLeakPlan.variants[0].pages[2].imagePrompt = [
    'Do not show text overlay. Place a matte pouch on the desk.',
    'NEGATIVE PROMPT / DO NOT GENERATE:',
    'clean advertisement.',
    '',
    'QUALITY BAR:',
    'Show MorningPulse product bottle clearly with @图片1.',
  ].join('\n')
  const pkgLeakRes = validateReplicationPlan(pkgLeakPlan)
  assert.ok(pkgLeakRes.errors.some((e) => e.code === 'hidden-page-packaging-leak' && e.path.endsWith('headline')))
  assert.ok(pkgLeakRes.errors.some((e) => e.code === 'hidden-page-product-leak' && e.path.endsWith('body')))
  assert.ok(pkgLeakRes.errors.some((e) => e.code === 'hidden-page-packaging-leak' && e.path.endsWith('imagePrompt')))
  assert.ok(pkgLeakRes.errors.some((e) => e.code === 'hidden-page-product-leak' && e.path.endsWith('imagePrompt')))
  assert.ok(pkgLeakRes.errors.some((e) => e.code === 'hidden-page-reference-forbidden' && e.path.endsWith('imagePrompt')))

  // 8. source-topic-conflict-leak (positive copy + negated caption + compound hashtags #pcoswarrior / #pregnancytest)
  const conflictLeakPlan = createValidPlan()
  conflictLeakPlan.variants[0].caption = 'No PCOS recovery claims #pcoswarrior'
  conflictLeakPlan.variants[0].hashtags = ['#pregnancytest']
  const conflictRes = validateReplicationPlan(conflictLeakPlan)
  assert.equal(conflictRes.errors.filter((e) => e.code === 'source-topic-conflict-leak').length, 2)

  // 9. unresolved-placeholder
  const placeholderPlan = createValidPlan()
  placeholderPlan.variants[0].pages[1].inImageCopy.body = 'help with {{pain_point}}'
  assert.ok(validateReplicationPlan(placeholderPlan).errors.some((e) => e.code === 'unresolved-placeholder'))

  // 10. missing-anti-ad-negative
  const noNegPlan = createValidPlan()
  noNegPlan.variants[0].pages[0].imagePrompt = 'Raw phone shot of @图片1 on table.'
  assert.ok(validateReplicationPlan(noNegPlan).errors.some((e) => e.code === 'missing-anti-ad-negative'))

  // 11. middle-dot-forbidden
  const dotPlan = createValidPlan()
  dotPlan.variants[0].title = '晨间习惯 · 真实记录'
  assert.ok(validateReplicationPlan(dotPlan).errors.some((e) => e.code === 'middle-dot-forbidden'))

  // 12. CLI invalid JSON exits 2
  assert.equal(runValidatorCli('{not-json').status, 2)
})
