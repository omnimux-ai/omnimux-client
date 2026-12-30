/**
 * @file plugins/plugins/omnimux-market/tests/e2e/promo-dual-channel-gate.spec.js
 *
 * Contract checks for the pre-production "AI generation vs code motion vs hybrid relay"
 * dual-channel decision gate across four built-in OmniMux skills:
 * - create-selling-video (primary SSOT reference + locked kernel untouched)
 * - app-social-video (desktop-runtime-binding gate + all 6 locked kernel files untouched)
 * - clip-motion-code (3-way boundary + approved global modelInvocable within 4/4 budget + clip_* only)
 * - skill-finder (front-door routing + skillhub_* only)
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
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
  parseSkillFrontmatter,
} from '../../../../scripts/verify-skill-quality.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const marketRoot = resolve(here, '../..')
const pluginsRoot = resolve(marketRoot, '..')
const marketSkillsDir = join(marketRoot, 'catalog/skills')
const clipMotionSkillPath = join(pluginsRoot, 'omnimux-clip/skills/clip-motion-code/SKILL.md')
const kernelChecksumsPath = join(marketRoot, 'catalog/kernel-checksums.json')

const MIDDLE_DOT = '\u00b7'
const FORBIDDEN_LEAK_RE = /(?:OmniAiLab|omniailabx|Mochiball|MiniMax\s*H\d+|Seedance|Kling|Nano\s*Banana|Seedream|Remotion|剪映|WorkBuddy|salpx|stringers\.io|STRINGERS_API_KEY|\/Users\/|~\/\.claude|~\/\.codex|~\/\.gemini|\bVeo\b|\bSora\b)/i

function sha256Lf(filePath) {
  const raw = readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n')
  return createHash('sha256').update(raw, 'utf8').digest('hex')
}

test('dual-channel gate: budgets, zero middle dots, zero leaks, links, and tool-domain isolation', () => {
  const registered = collectRegisteredRuntimeTools(pluginsRoot)
  const targets = [
    { slug: 'create-selling-video', dir: join(marketSkillsDir, 'create-selling-video'), files: ['SKILL.md', 'references/channel-decision-gate.md'] },
    { slug: 'app-social-video', dir: join(marketSkillsDir, 'app-social-video'), files: ['SKILL.md', 'references/desktop-runtime-binding.md'] },
    { slug: 'clip-motion-code', dir: dirname(clipMotionSkillPath), files: ['SKILL.md'] },
    { slug: 'skill-finder', dir: join(marketSkillsDir, 'skill-finder'), files: ['SKILL.md'] },
  ]

  for (const target of targets) {
    const skillMd = readFileSync(join(target.dir, 'SKILL.md'), 'utf8')
    const lines = skillMd.split(/\r?\n/).length
    const bytes = Buffer.byteLength(skillMd, 'utf8')
    assert.ok(lines <= MAX_SKILL_LINES, `${target.slug}/SKILL.md exceeds ${MAX_SKILL_LINES} lines (${lines})`)
    assert.ok(bytes <= MAX_SKILL_BYTES, `${target.slug}/SKILL.md exceeds ${MAX_SKILL_BYTES} bytes (${bytes})`)
    if (target.slug === 'app-social-video') {
      assert.ok(lines <= 100, `app-social-video/SKILL.md exceeds 100 lines (${lines})`)
    }

    for (const rel of target.files) {
      const content = readFileSync(join(target.dir, rel), 'utf8')
      assert.equal(content.includes(MIDDLE_DOT), false, `${target.slug}/${rel} must not contain middle dot`)
      assert.doesNotMatch(content, FORBIDDEN_LEAK_RE, `${target.slug}/${rel} contains forbidden vendor/model/path leak`)

      // Check relative Markdown links resolve on disk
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
        assert.ok(registered.has(token), `${target.slug}/${rel} references unregistered tool: ${token}`)
        if (target.slug === 'clip-motion-code') {
          assert.match(token, /^clip_/, `clip-motion-code must only cite clip_* tools, got ${token}`)
        }
        if (target.slug === 'skill-finder') {
          assert.match(token, /^skillhub_/, `skill-finder must only cite skillhub_* tools, got ${token}`)
        }
      }
    }
  }

  // Keep clip-motion-code inside the approved global modelInvocable budget
  const cmcFrontmatter = parseSkillFrontmatter(readFileSync(clipMotionSkillPath, 'utf8'))
  assert.notEqual(cmcFrontmatter.metadata['disable-model-invocation'], 'true')
  assert.equal(ALLOWED_GLOBAL_MODEL_INVOCABLE_SKILLS.has('clip-motion-code'), true)
  assert.ok(ALLOWED_GLOBAL_MODEL_INVOCABLE_SKILLS.size <= GLOBAL_MODEL_INVOCABLE_BUDGET)
})

test('dual-channel gate: checksum-locked files and app-social-video references layout stay intact', () => {
  const manifest = JSON.parse(readFileSync(kernelChecksumsPath, 'utf8'))
  for (const slug of ['create-selling-video', 'app-social-video']) {
    const entry = manifest.kernels.find((k) => k.localSlug === slug)
    assert.ok(entry, `kernel-checksums.json must list ${slug}`)
    for (const [key, meta] of Object.entries(entry.files)) {
      const targetPath = join(marketSkillsDir, slug, meta.localPath)
      assert.equal(sha256Lf(targetPath), meta.sha256, `${slug}:${key} checksum drifted`)
    }
  }
  assert.deepEqual(readdirSync(join(marketSkillsDir, 'app-social-video/references')).sort(), [
    '01-app-brief-and-paywall-truth.md',
    '02-benchmark-and-boost-audit.md',
    '03-modular-hooks-and-carousel-spec.md',
    '04-canvas-dag-and-ui-motion.md',
    '05-clip-assembly-qa-and-growth.md',
    'desktop-runtime-binding.md',
  ])
})

test('dual-channel gate: required criteria, triggers, scene classes, and visual parity exist', () => {
  const gateDoc = readFileSync(join(marketSkillsDir, 'create-selling-video/references/channel-decision-gate.md'), 'utf8')
  for (const pattern of [
    /判据 1/,
    /判据 2/,
    /判据 3.*一票否决/,
    /判据 4/,
    /判据 5/,
    /validateOnly:\s*true/,
    /节点 A/,
    /节点 B/,
    /节点 C/,
    /三不打扰/,
    /A 类/,
    /B 类/,
    /C 类/,
    /D 类/,
    /先锁生成段，再渲染代码段/,
    /clip_templates/,
    /clip_analyze.*beats/,
    /relink_media/,
    /clip_diagnostics/,
    /clip_snapshot/,
  ]) {
    assert.match(gateDoc, pattern, `channel-decision-gate.md missing ${pattern}`)
  }

  const sellingMd = readFileSync(join(marketSkillsDir, 'create-selling-video/SKILL.md'), 'utf8')
  assert.match(sellingMd, /channel-decision-gate\.md/)
  assert.match(sellingMd, /short-drama-selling/)
  assert.match(sellingMd, /app-social-video/)

  const appBind = readFileSync(join(marketSkillsDir, 'app-social-video/references/desktop-runtime-binding.md'), 'utf8')
  assert.match(appBind, /开工前双通道决策门/)
  assert.match(appBind, /一票否决/)
  assert.match(appBind, /validateOnly:\s*true/)
  assert.match(appBind, /先锁定 AI 生成段/)

  const appMd = readFileSync(join(marketSkillsDir, 'app-social-video/SKILL.md'), 'utf8')
  assert.match(appMd, /双通道决策门/)

  const cmcMd = readFileSync(clipMotionSkillPath, 'utf8')
  assert.match(cmcMd, /双通道与原生模板决策门/)
  assert.match(cmcMd, /一票否决/)
  assert.match(cmcMd, /先对齐生成基调，再渲染代码段/)
  assert.match(cmcMd, /clip_templates/)

  const finderMd = readFileSync(join(marketSkillsDir, 'skill-finder/SKILL.md'), 'utf8')
  assert.match(finderMd, /双通道分流/)
  assert.match(finderMd, /clip-motion-code/)
  assert.match(finderMd, /app-social-video/)
})
