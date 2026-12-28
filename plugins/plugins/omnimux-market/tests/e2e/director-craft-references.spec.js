/**
 * @file plugins/plugins/omnimux-market/tests/e2e/director-craft-references.spec.js
 *
 * Contract checks for the original director/lighting lookup, acting & emotion craft,
 * and multi-subject blocking anti-drift upgrades across four built-in skills:
 * - cinematic-motion-language (keeps checksum-locked kernel-methodology.md untouched)
 * - short-drama-selling (keeps exact 5-file references/ layout)
 * - character-scene-storyboard
 * - narrative-film-director (symmetric 12-preset conflict table parity)
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  CONCRETE_TOOL_REF_RE,
  NON_TOOL_IDENTIFIERS,
  collectRegisteredRuntimeTools,
} from '../../../../scripts/verify-skill-hygiene.mjs'
import {
  MAX_SKILL_BYTES,
  MAX_SKILL_LINES,
} from '../../../../scripts/verify-skill-quality.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const marketRoot = resolve(here, '../..')
const pluginsRoot = resolve(marketRoot, '..')
const skillsDir = join(marketRoot, 'catalog/skills')
const kernelChecksumsPath = join(marketRoot, 'catalog/kernel-checksums.json')

const MIDDLE_DOT = '\u00b7'
const FORBIDDEN_LEAK_RE = /(?:OmniAiLab|omniailabx|Mochiball|Seedance|Kling|MiniMax\s*H\d+|Veo\s*\d+|Sora\s*\d*|WorkBuddy|salpx|agnes-(?:image|video)|\/Users\/|~\/\.claude|~\/\.codex|~\/\.gemini)/i
const TARGET_SKILLS = [
  'cinematic-motion-language',
  'short-drama-selling',
  'character-scene-storyboard',
  'narrative-film-director',
]

function sha256Lf(filePath) {
  const raw = readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n')
  return createHash('sha256').update(raw, 'utf8').digest('hex')
}

test('director craft upgrade: entry budgets, zero middle dots, zero vendor leaks, valid runtime tools', () => {
  const registered = collectRegisteredRuntimeTools(pluginsRoot)
  for (const slug of TARGET_SKILLS) {
    const dir = join(skillsDir, slug)
    const skillMd = readFileSync(join(dir, 'SKILL.md'), 'utf8')
    const lines = skillMd.split(/\r?\n/).length
    const bytes = Buffer.byteLength(skillMd, 'utf8')
    assert.ok(lines <= MAX_SKILL_LINES, `${slug}/SKILL.md exceeds ${MAX_SKILL_LINES} lines (${lines})`)
    assert.ok(bytes <= MAX_SKILL_BYTES, `${slug}/SKILL.md exceeds ${MAX_SKILL_BYTES} bytes (${bytes})`)

    const refDir = join(dir, 'references')
    const refFiles = readdirSync(refDir).filter((f) => f.endsWith('.md')).sort()
    const docs = [['SKILL.md', skillMd]]
    for (const file of refFiles) {
      const content = readFileSync(join(refDir, file), 'utf8')
      docs.push([`references/${file}`, content])
      assert.ok(skillMd.includes(`references/${file}`), `${slug}/SKILL.md must link references/${file}`)
    }

    for (const [rel, content] of docs) {
      // Untouched legacy template still holds 4 decorative section-bar separators.
      if (!(slug === 'character-scene-storyboard' && rel === 'references/prompt-template.md')) {
        assert.equal(content.includes(MIDDLE_DOT), false, `${slug}/${rel} must not contain middle dot`)
      }
      // kernel-methodology.md is checksum-locked to omnimux-gateway and contains pre-existing generic style examples.
      if (!(slug === 'cinematic-motion-language' && rel === 'references/kernel-methodology.md')) {
        assert.doesNotMatch(content, FORBIDDEN_LEAK_RE, `${slug}/${rel} contains forbidden vendor/model/path reference`)
      }

      CONCRETE_TOOL_REF_RE.lastIndex = 0
      for (const m of content.matchAll(CONCRETE_TOOL_REF_RE)) {
        const token = m[1]
        if (NON_TOOL_IDENTIFIERS.has(token)) continue
        assert.ok(registered.has(token), `${slug}/${rel} references unregistered tool: ${token}`)
        if (slug === 'cinematic-motion-language') {
          assert.doesNotMatch(token, /^(?:workflow|assets|products)_/, `${slug}/${rel} leaked out-of-domain tool ${token}`)
        }
        if (slug === 'character-scene-storyboard') {
          assert.doesNotMatch(token, /^clip_/, `${slug}/${rel} leaked out-of-domain tool ${token}`)
        }
      }
    }
  }
})

test('director craft upgrade: kernel-methodology.md lock remains byte-identical', () => {
  const manifest = JSON.parse(readFileSync(kernelChecksumsPath, 'utf8'))
  const entry = manifest.kernels.find((k) => k.localSlug === 'cinematic-motion-language')
  assert.ok(entry, 'kernel-checksums.json must list cinematic-motion-language')
  const meta = entry.files['references/kernel-methodology.md']
  assert.ok(meta, 'kernel-checksums.json must lock references/kernel-methodology.md')
  const targetPath = join(skillsDir, 'cinematic-motion-language', meta.localPath)
  assert.equal(sha256Lf(targetPath), meta.sha256, 'kernel-methodology.md checksum drifted')
})

test('director craft upgrade: structural pillars exist in each upgraded skill', () => {
  const cmlDir = join(skillsDir, 'cinematic-motion-language/references')
  for (const name of ['director-lighting-lookup.md', 'acting-and-emotion.md', 'multi-subject-blocking.md']) {
    assert.ok(existsSync(join(cmlDir, name)), `missing ${name}`)
  }
  const cmlLight = readFileSync(join(cmlDir, 'director-lighting-lookup.md'), 'utf8')
  assert.match(cmlLight, /warm-tungsten/)
  assert.match(cmlLight, /mixed-contrast/)
  assert.match(cmlLight, /Five-Step Conflict Adjudication/)
  assert.match(cmlLight, /Seven Observable Elements/)

  const cmlAct = readFileSync(join(cmlDir, 'acting-and-emotion.md'), 'utf8')
  assert.match(cmlAct, /\+ \/ -/)
  assert.match(cmlAct, /Positive-State Purification/)
  assert.match(cmlAct, /Fifteen Bad-Acting Anti-Patterns/)

  const cmlBlock = readFileSync(join(cmlDir, 'multi-subject-blocking.md'), 'utf8')
  assert.match(cmlBlock, /Twelve-Item Cross-Shot Continuity/)
  assert.match(cmlBlock, /Three-Layer Anti-Bleed Architecture/)
  assert.match(cmlBlock, /Six-Step Drift Troubleshooting/)

  const sdsDir = join(skillsDir, 'short-drama-selling/references')
  assert.deepEqual(readdirSync(sdsDir).sort(), [
    '01-brief-and-compliance.md',
    '02-archetypes-and-pacing.md',
    '03-subjects-and-canvas-dag.md',
    '04-prompt-craft-and-audio-routing.md',
    '05-clip-overlay-qa-and-variants.md',
  ])
  const sds03 = readFileSync(join(sdsDir, '03-subjects-and-canvas-dag.md'), 'utf8')
  assert.match(sds03, /12 项连续性/)
  assert.match(sds03, /三层防渗色/)
  assert.match(sds03, /workflow_director/)
  const sds04 = readFileSync(join(sdsDir, '04-prompt-craft-and-audio-routing.md'), 'utf8')
  assert.match(sds04, /高频布光与机位反查/)
  assert.match(sds04, /正向状态净化/)

  const csbDir = join(skillsDir, 'character-scene-storyboard/references')
  assert.ok(existsSync(join(csbDir, 'lighting-acting-blocking.md')))
  const csbBrief = readFileSync(join(csbDir, 'brief-template.md'), 'utf8')
  assert.match(csbBrief, /站位与光线基线/)
  assert.match(csbBrief, /身体与视线朝向/)

  const nfdDir = join(skillsDir, 'narrative-film-director/references')
  const nfd03 = readFileSync(join(nfdDir, '03-assets-blocking-and-canvas-dag.md'), 'utf8')
  const nfd04 = readFileSync(join(nfdDir, '04-acting-emotion-and-prompt-craft.md'), 'utf8')
  const nfd06 = readFileSync(join(nfdDir, '06-director-presets-and-lighting-index.md'), 'utf8')
  assert.match(nfd03, /12 项连续性/)
  assert.match(nfd03, /三层防渗色/)
  assert.match(nfd03, /6 步排查/)
  assert.match(nfd04, /15 项糟糕表演症状/)
  assert.match(nfd04, /自检量表/)
  assert.match(nfd06, /16 套核心布光方案/)
  assert.match(nfd06, /5 档色温与氛围变体/)
  assert.match(nfd06, /五条冲突裁决优先级/)
})

test('narrative-film-director: 12 director presets conflict table remains symmetric', () => {
  const doc = readFileSync(join(skillsDir, 'narrative-film-director/references/06-director-presets-and-lighting-index.md'), 'utf8')
  const tableRows = [...doc.matchAll(/^\| `([a-z-]+)` \| [^|]+ \| [^|]+ \| ([^|]+) \|$/gm)]
  assert.equal(tableRows.length, 12, `expected 12 director presets, found ${tableRows.length}`)
  const map = new Map()
  for (const [, id, conflictsCell] of tableRows) {
    const conflicts = [...conflictsCell.matchAll(/`([a-z-]+)`/g)].map((m) => m[1])
    map.set(id, new Set(conflicts))
  }
  for (const [id, conflicts] of map.entries()) {
    for (const peer of conflicts) {
      assert.ok(map.has(peer), `unknown conflict peer ${peer} on ${id}`)
      assert.ok(map.get(peer).has(id), `asymmetric conflict: ${id} lists ${peer}, but ${peer} omits ${id}`)
    }
  }
})
