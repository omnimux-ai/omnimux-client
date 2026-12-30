/**
 * @file plugins/plugins/omnimux-market/tests/e2e/talking-head-video-skill.spec.js
 *
 * Bidirectional contract and fault-injection test suite for:
 * - New built-in first-party `talking-head-video` skill (AI 口播短视频)
 * - Upgraded Clip底座 `clip-craft` and `clip-motion-code`
 *
 * Verifies:
 * 1. Package structure, frontmatter, Q2 budgets, zero middle dots, zero vendor/model/path leaks,
 *    reachable relative links, and Q4/domain tool isolation across all three skills.
 * 2. Official catalog, featured snapshot, preset-shelf, governance, and domains.js registration.
 * 3. Positive CLI execution of `validate_talking_head_plan.mjs` across all 4 scenarios.
 * 4. Fault-injection CLI execution covering all 10 deterministic validation gates.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  ALLOWED_GLOBAL_MODEL_INVOCABLE_SKILLS,
  GLOBAL_MODEL_INVOCABLE_BUDGET,
} from '../../../../scripts/verify-global-skills.mjs'
import {
  CONCRETE_TOOL_REF_RE,
  NON_TOOL_IDENTIFIERS,
  collectRegisteredRuntimeTools,
} from '../../../../scripts/verify-skill-hygiene.mjs'
import {
  MAX_SKILL_BYTES,
  MAX_SKILL_LINES,
  parseManagedDomainRules,
  parseSkillFrontmatter,
  resolveManagedDomain,
} from '../../../../scripts/verify-skill-quality.mjs'
import { validateTalkingHeadPlan } from '../../catalog/skills/talking-head-video/scripts/validate_talking_head_plan.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const marketRoot = resolve(here, '../..')
const pluginsRoot = resolve(marketRoot, '..')
const pluginsWorkspaceRoot = resolve(pluginsRoot, '..')
const skillDir = join(marketRoot, 'catalog/skills/talking-head-video')
const validatorPath = join(skillDir, 'scripts/validate_talking_head_plan.mjs')
const schemaPath = join(skillDir, 'schemas/talking-head-video-plan.schema.json')
const catalogPath = join(marketRoot, 'catalog/index.json')
const featuredPath = resolve(pluginsWorkspaceRoot, 'packages/client-shared/src/skills/featured-skills.json')
const presetShelfPath = resolve(pluginsWorkspaceRoot, 'presets/omni-agent/preset-shelf.json')
const govPath = resolve(pluginsWorkspaceRoot, 'docs/contracts/cross-repo-skill-governance.json')
const domainSourcePath = join(marketRoot, 'src/expert-tool-domains.ts')
const clipCraftPath = join(pluginsRoot, 'omnimux-clip/skills/clip-craft/SKILL.md')
const clipMotionPath = join(pluginsRoot, 'omnimux-clip/skills/clip-motion-code/SKILL.md')

const MIDDLE_DOT = '\u00b7'
const FORBIDDEN_LEAK_RE = /(?:Seedance|HappyWan|Kling|\bVeo\b|\bSora\b|Remotion|LibTV|即梦|剪映|WorkBuddy|Opus\s*5|GPT-6|\/Users\/|~\/\.claude|~\/\.codex|C:\\Users\\)/i

function runValidatorCli(planObj) {
  const dir = mkdtempSync(join(tmpdir(), 'thv-plan-'))
  const file = join(dir, 'plan.json')
  try {
    writeFileSync(file, JSON.stringify(planObj, null, 2), 'utf8')
    const proc = spawnSync(process.execPath, [validatorPath, '--plan', file, '--json'], {
      encoding: 'utf8',
    })
    const parsed = proc.stdout.trim() ? JSON.parse(proc.stdout) : null
    return { status: proc.status, stdout: proc.stdout, stderr: proc.stderr, result: parsed }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function baseAntiSlop() {
  return {
    noPptBulletWall: true,
    safeMarginAtLeast8Pct: true,
    continuousTransitionPlanned: true,
    noRawUnframedScreenshot: true,
  }
}

function makePlan(overrides = {}) {
  return {
    schemaVersion: '1.0',
    title: 'Agent 工具调用原理与实操口播',
    scenario: 'tech-explainer',
    aspectRatio: '16:9',
    language: 'zh',
    roughCutPlan: {
      lockAudioRhythmFirst: true,
      reverseEditing: false,
      lockedVoiceoverDurationSec: 96,
      preserveEmotionalPauses: true,
      keepPauseSec: 0.16,
    },
    footageHandling: {
      hasUnnamedRawFootage: false,
      mediaIndexPlanned: false,
      colorMatchNeeded: false,
      voiceRepairNeeded: false,
    },
    beats: [
      {
        id: 'b_01_hook',
        visualClass: 'talking-head',
        durationSec: 6,
        scriptLine: '为什么多数人做的科普动画看起来像幻灯片，其实问题出在画面分工。',
        claimsRealProductEvidence: false,
        requiresExactTextOrUi: false,
      },
      {
        id: 'b_02_proof',
        visualClass: 'real-footage',
        durationSec: 8,
        scriptLine: '这是我们实际打开项目后的真实运行界面和导出速度记录。',
        claimsRealProductEvidence: true,
        requiresExactTextOrUi: true,
      },
      {
        id: 'b_03_broll',
        visualClass: 'ai-broll',
        durationSec: 5,
        scriptLine: '想象深夜剪辑台前灯光柔和，创作者在快速整理素材线索。',
        claimsRealProductEvidence: false,
        requiresExactTextOrUi: false,
        underVoiceover: true,
        aiBrollPrompt: 'Warm desk lamp over minimalist studio desk, slow dolly push, silent B-roll, no talking, mouth closed.',
      },
      {
        id: 'b_04_motion',
        visualClass: 'code-motion',
        durationSec: 10,
        scriptLine: '先看这张分层图：口播锁定时间轴后，代码动效按节点接收输入并输出参数化镜头。',
        claimsRealProductEvidence: false,
        requiresExactTextOrUi: true,
        motionSpec: {
          fps: 30,
          styleArchetype: 'isometric-architecture',
          paramsKeys: ['primaryColor', 'accentColor', 'bgColor', 'title'],
          antiSlopChecks: baseAntiSlop(),
        },
      },
    ],
    reviewPlan: {
      useTimelineMarkers: true,
      snapshotCheckpointsCount: 4,
      maxRevisionRounds: 2,
    },
    bgmPlan: {
      enabled: true,
      instrumental: true,
      duckingEnabled: true,
      humanSelectionRequired: true,
      emotionalArcCues: ['开场轻快律动抓耳', '原理解析段克制留空间', '结尾观点总结平滑拉升'],
    },
    exportPlan: {
      requireUserConfirm: true,
      diagnosticsZeroErrorRequired: true,
      loudnessTargetLufs: -14,
      truePeakLimitDbtp: -1,
    },
    ...overrides,
  }
}

test('talking-head-video & clip skills: budgets, links, zero leaks, zero middle dots, and domain isolation', () => {
  const registered = collectRegisteredRuntimeTools(pluginsRoot)
  const domainRules = parseManagedDomainRules(readFileSync(domainSourcePath, 'utf8'))

  const refFiles = readdirSync(join(skillDir, 'references')).filter((name) => name.endsWith('.md')).sort()
  assert.deepEqual(refFiles, [
    '01-script-and-four-class-routing.md',
    '02-rough-cut-footage-color-audio.md',
    '03-ai-broll-and-hybrid-assets.md',
    '04-code-motion-ui-and-styles.md',
    '05-review-workbench-bgm-and-delivery.md',
  ])
  assert.ok(existsSync(schemaPath))
  JSON.parse(readFileSync(schemaPath, 'utf8'))
  assert.ok(existsSync(join(skillDir, 'meta.yaml')))

  const targets = [
    {
      slug: 'talking-head-video',
      dir: skillDir,
      files: ['SKILL.md', 'meta.yaml', ...refFiles.map((f) => `references/${f}`)],
      allowedDomains: new Set(['assets', 'workflow', 'clip', 'media_gen', 'viewer']),
    },
    {
      slug: 'clip-craft',
      dir: dirname(clipCraftPath),
      files: ['SKILL.md'],
      allowedDomains: new Set(['clip', 'media_gen', 'viewer']),
    },
    {
      slug: 'clip-motion-code',
      dir: dirname(clipMotionPath),
      files: ['SKILL.md'],
      allowedDomains: new Set(['clip']),
    },
  ]

  for (const target of targets) {
    const entryRaw = readFileSync(join(target.dir, 'SKILL.md'), 'utf8')
    const lines = entryRaw.split(/\r?\n/).length
    const bytes = Buffer.byteLength(entryRaw, 'utf8')
    assert.ok(lines <= MAX_SKILL_LINES, `${target.slug}/SKILL.md exceeds ${MAX_SKILL_LINES} lines (${lines})`)
    assert.ok(bytes <= MAX_SKILL_BYTES, `${target.slug}/SKILL.md exceeds ${MAX_SKILL_BYTES} bytes (${bytes})`)

    const fm = parseSkillFrontmatter(entryRaw)
    assert.equal(fm.metadata.name, target.slug)
    assert.ok(fm.metadata.description?.trim().length > 0)

    for (const rel of target.files) {
      const content = readFileSync(join(target.dir, rel), 'utf8')
      assert.equal(content.includes(MIDDLE_DOT), false, `${target.slug}/${rel} contains middle dot`)
      assert.doesNotMatch(content, FORBIDDEN_LEAK_RE, `${target.slug}/${rel} contains forbidden vendor/model/path leak`)

      for (const m of content.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)) {
        const href = m[1]
        if (/^(?:https?:|mailto:|#)/i.test(href)) continue
        const cleanHref = href.split('#')[0]
        assert.ok(existsSync(resolve(target.dir, dirname(rel), cleanHref)), `${target.slug}/${rel} broken link: ${href}`)
      }

      CONCRETE_TOOL_REF_RE.lastIndex = 0
      for (const m of content.matchAll(CONCRETE_TOOL_REF_RE)) {
        const token = m[1]
        if (NON_TOOL_IDENTIFIERS.has(token)) continue
        assert.ok(registered.has(token), `${target.slug}/${rel} cites unregistered tool: ${token}`)
        const domain = resolveManagedDomain(token, domainRules)
        if (domain) {
          assert.ok(
            target.allowedDomains.has(domain),
            `${target.slug}/${rel} cites tool ${token} from disallowed domain "${domain}"`,
          )
        }
        if (target.slug === 'clip-motion-code') {
          assert.match(token, /^clip_/, `clip-motion-code must only cite clip_* tools, got ${token}`)
        }
      }
    }
  }

  // Global budget invariant for clip-craft & clip-motion-code
  assert.equal(ALLOWED_GLOBAL_MODEL_INVOCABLE_SKILLS.has('clip-craft'), true)
  assert.equal(ALLOWED_GLOBAL_MODEL_INVOCABLE_SKILLS.has('clip-motion-code'), true)
  assert.ok(ALLOWED_GLOBAL_MODEL_INVOCABLE_SKILLS.size <= GLOBAL_MODEL_INVOCABLE_BUDGET)
})

test('talking-head-video is registered across catalog, featured snapshot, preset shelf, and governance', () => {
  const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'))
  const entry = catalog.items.find((item) => item.id === 'sk-omx-talking-head-video')
  assert.ok(entry, 'catalog/index.json must contain sk-omx-talking-head-video')
  assert.equal(entry.skill, 'talking-head-video')
  assert.equal(entry.origin, 'first-party')
  assert.equal(entry.license, 'MIT')
  assert.equal(entry.scenario, 'scene-video')
  assert.equal(entry.recommended, true)
  assert.equal(entry.isHot, false)
  assert.equal(entry.isNew, false)

  const featured = JSON.parse(readFileSync(featuredPath, 'utf8'))
  assert.ok(featured.skills.some((s) => s.id === 'sk-omx-talking-head-video'))

  const shelf = JSON.parse(readFileSync(presetShelfPath, 'utf8'))
  const shelfEntry = shelf.entries.find((e) => e.slug === 'talking-head-video')
  assert.ok(shelfEntry, 'preset-shelf.json must include talking-head-video')
  assert.equal(shelfEntry.category, '创作视频')

  const gov = JSON.parse(readFileSync(govPath, 'utf8'))
  const govEntry = gov.skills.find((s) => s.slug === 'talking-head-video')
  assert.ok(govEntry, 'cross-repo-skill-governance.json must register talking-head-video')
  assert.equal(govEntry.quadrant, 'desktop-only')
  assert.equal(govEntry.headlessOnly, false)
})

test('validate_talking_head_plan accepts all 4 valid scenarios via CLI', () => {
  const scenarios = [
    makePlan({ scenario: 'tech-explainer' }),
    makePlan({
      scenario: 'product-tutorial',
      roughCutPlan: {
        lockAudioRhythmFirst: false,
        reverseEditing: true,
        lockedVoiceoverDurationSec: 120,
        preserveEmotionalPauses: true,
        keepPauseSec: 0.2,
      },
      beats: [
        {
          id: 't_01_ui',
          visualClass: 'code-motion',
          durationSec: 12,
          scriptLine: '点击左侧菜单后打开参数面板并调整主色调。',
          claimsRealProductEvidence: true,
          requiresExactTextOrUi: true,
          motionSpec: {
            fps: 30,
            styleArchetype: 'ui-walkthrough-1to1',
            paramsKeys: ['primaryColor', 'stepLabel', 'cursorSpeed'],
            uiReconstruction: true,
            referenceAssets: ['@asset/real-ui-shot-1'],
            verifiedAgainstRealUi: true,
            antiSlopChecks: baseAntiSlop(),
          },
        },
      ],
    }),
    makePlan({
      scenario: 'creator-vlog',
      footageHandling: {
        hasUnnamedRawFootage: true,
        mediaIndexPlanned: true,
        colorMatchNeeded: true,
        voiceRepairNeeded: true,
      },
      bgmPlan: { enabled: false },
    }),
    makePlan({
      scenario: 'hybrid-creative',
      beats: [
        {
          id: 'h_01_stage',
          visualClass: 'hybrid-code-ai',
          durationSec: 8,
          scriptLine: '三个角色分屏循环动作，随后背景布景倒下露出主体。',
          claimsRealProductEvidence: false,
          requiresExactTextOrUi: true,
          motionSpec: {
            fps: 30,
            styleArchetype: 'light-3d-stage',
            paramsKeys: ['primaryColor', 'bgColor', 'panelGap'],
            antiSlopChecks: baseAntiSlop(),
          },
          hybridSplit: {
            aiAssetScope: '角色立绘与质感背景图',
            codeControlScope: '三分屏布局、倒下时序与精准运动轨迹',
            mountedAssetsCount: 4,
          },
        },
      ],
    }),
  ]

  for (const plan of scenarios) {
    const res = runValidatorCli(plan)
    assert.equal(res.status, 0, `expected valid CLI exit 0 for ${plan.scenario}, got: ${res.stdout} ${res.stderr}`)
    assert.equal(res.result?.ok, true)
    assert.deepEqual(res.result?.errors, [])
  }
})

test('validate_talking_head_plan catches all 10 fault-injection gates with exact error codes', () => {
  const cases = [
    {
      name: 'Gate 1: INVALID_SCHEMA (duplicate beat id)',
      expectedCode: 'INVALID_SCHEMA',
      mutate: (p) => {
        p.beats.push({ ...p.beats[0] })
      },
    },
    {
      name: 'Gate 2: REAL_EVIDENCE_MUST_NOT_USE_AI_BROLL',
      expectedCode: 'REAL_EVIDENCE_MUST_NOT_USE_AI_BROLL',
      mutate: (p) => {
        p.beats[1].visualClass = 'ai-broll'
        p.beats[1].aiBrollPrompt = 'silent desk shot, no talking'
      },
    },
    {
      name: 'Gate 3: EXACT_UI_OR_DATA_MUST_NOT_USE_AI_BROLL',
      expectedCode: 'EXACT_UI_OR_DATA_MUST_NOT_USE_AI_BROLL',
      mutate: (p) => {
        p.beats[3].visualClass = 'ai-broll'
        p.beats[3].aiBrollPrompt = 'abstract diagram, mouth closed, silent'
      },
    },
    {
      name: 'Gate 4: MOTION_SEGMENT_BUDGET_EXCEEDED (>15s)',
      expectedCode: 'MOTION_SEGMENT_BUDGET_EXCEEDED',
      mutate: (p) => {
        p.beats[3].durationSec = 25
      },
    },
    {
      name: 'Gate 5: HYBRID_SPLIT_INCOMPLETE (missing mountedAssetsCount)',
      expectedCode: 'HYBRID_SPLIT_INCOMPLETE',
      mutate: (p) => {
        p.beats[3].visualClass = 'hybrid-code-ai'
        p.beats[3].hybridSplit = {
          aiAssetScope: '主体素材',
          codeControlScope: '轨迹与遮挡',
          mountedAssetsCount: 12,
        }
      },
    },
    {
      name: 'Gate 6: AI_BROLL_MISSING_SILENT_GUARD',
      expectedCode: 'AI_BROLL_MISSING_SILENT_GUARD',
      mutate: (p) => {
        p.beats[2].aiBrollPrompt = 'Person presenting enthusiastically at a modern desk.'
      },
    },
    {
      name: 'Gate 7a: ANTI_SLOP_OR_VENDOR_LEAK (anti-slop false)',
      expectedCode: 'ANTI_SLOP_OR_VENDOR_LEAK',
      mutate: (p) => {
        p.beats[3].motionSpec.antiSlopChecks.noPptBulletWall = false
      },
    },
    {
      name: 'Gate 7b: ANTI_SLOP_OR_VENDOR_LEAK (hardcoded vendor model)',
      expectedCode: 'ANTI_SLOP_OR_VENDOR_LEAK',
      mutate: (p) => {
        p.beats[2].aiBrollPrompt += ' rendered with Seedance'
      },
    },
    {
      name: 'Gate 8: ROUGH_CUT_OR_PAUSE_POLICY_INVALID',
      expectedCode: 'ROUGH_CUT_OR_PAUSE_POLICY_INVALID',
      mutate: (p) => {
        p.roughCutPlan.keepPauseSec = 0.01
      },
    },
    {
      name: 'Gate 9: REVIEW_WORKBENCH_OR_RETRY_CAP_INVALID',
      expectedCode: 'REVIEW_WORKBENCH_OR_RETRY_CAP_INVALID',
      mutate: (p) => {
        p.reviewPlan.maxRevisionRounds = 5
      },
    },
    {
      name: 'Gate 10: BGM_OR_EXPORT_GATE_INVALID',
      expectedCode: 'BGM_OR_EXPORT_GATE_INVALID',
      mutate: (p) => {
        p.exportPlan.requireUserConfirm = false
      },
    },
    {
      name: 'Gate 1 (review): missing footageHandling',
      expectedCode: 'INVALID_SCHEMA',
      mutate: (p) => {
        delete p.footageHandling
      },
    },
    {
      name: 'Gate 1 (review): missing required roughCutPlan booleans under reverseEditing',
      expectedCode: 'INVALID_SCHEMA',
      mutate: (p) => {
        p.roughCutPlan = { reverseEditing: true, lockedVoiceoverDurationSec: 60 }
      },
    },
    {
      name: 'Gate 2 (review): whitespace referenceAssets fails REAL_EVIDENCE_MUST_NOT_USE_AI_BROLL',
      expectedCode: 'REAL_EVIDENCE_MUST_NOT_USE_AI_BROLL',
      mutate: (p) => {
        p.beats[1].visualClass = 'code-motion'
        p.beats[1].motionSpec = {
          fps: 30,
          styleArchetype: 'ui-walkthrough-1to1',
          paramsKeys: ['title'],
          uiReconstruction: true,
          referenceAssets: ['   '],
          verifiedAgainstRealUi: true,
          antiSlopChecks: baseAntiSlop(),
        }
      },
    },
    {
      name: 'Gate 4 (review): non-string item in paramsKeys rejected',
      expectedCode: 'MOTION_SEGMENT_BUDGET_EXCEEDED',
      mutate: (p) => {
        p.beats[3].motionSpec.paramsKeys = ['title', '', 123]
      },
    },
    {
      name: 'Gate 4 (review): referenceAssets exceeding 8 items rejected',
      expectedCode: 'MOTION_SEGMENT_BUDGET_EXCEEDED',
      mutate: (p) => {
        p.beats[3].motionSpec.referenceAssets = ['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7', 'r8', 'r9']
      },
    },
    {
      name: 'Gate 6 (review): non-silent bypass rejected',
      expectedCode: 'AI_BROLL_MISSING_SILENT_GUARD',
      mutate: (p) => {
        p.beats[2].aiBrollPrompt = 'non-silent speaker talking to camera'
      },
    },
    {
      name: 'Gate 6 (review): 不要静音 bypass rejected',
      expectedCode: 'AI_BROLL_MISSING_SILENT_GUARD',
      mutate: (p) => {
        p.beats[2].aiBrollPrompt = '人物对镜讲解，不要静音'
      },
    },
    {
      name: 'Gate 7b (review): WorkBuddy leak rejected',
      expectedCode: 'ANTI_SLOP_OR_VENDOR_LEAK',
      mutate: (p) => {
        p.title = 'Built with WorkBuddy'
      },
    },
    {
      name: 'Gate 9 (review): snapshotCheckpointsCount > 20 rejected',
      expectedCode: 'REVIEW_WORKBENCH_OR_RETRY_CAP_INVALID',
      mutate: (p) => {
        p.reviewPlan.snapshotCheckpointsCount = 999
      },
    },
    {
      name: 'Gate 10 (review): invalid emotionalArcCues element rejected',
      expectedCode: 'BGM_OR_EXPORT_GATE_INVALID',
      mutate: (p) => {
        p.bgmPlan.emotionalArcCues = ['up', '', 42]
      },
    },
    {
      name: 'Gate 10 (review): out-of-range truePeakLimitDbtp rejected',
      expectedCode: 'BGM_OR_EXPORT_GATE_INVALID',
      mutate: (p) => {
        p.exportPlan.truePeakLimitDbtp = 5
      },
    },
  ]

  for (const tc of cases) {
    const plan = makePlan()
    tc.mutate(plan)
    const direct = validateTalkingHeadPlan(plan)
    assert.equal(direct.ok, false, `${tc.name} should fail validation`)
    assert.ok(
      direct.errors.some((e) => e.code === tc.expectedCode),
      `${tc.name} expected ${tc.expectedCode}, got ${JSON.stringify(direct.errors)}`,
    )
    const cli = runValidatorCli(plan)
    assert.equal(cli.status, 1, `${tc.name} CLI must exit 1`)
    assert.ok(cli.result?.errors?.some((e) => e.code === tc.expectedCode))
  }
})
