import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  MAX_SKILL_BYTES,
  MAX_SKILL_LINES,
  verifySkillQuality,
} from './verify-skill-quality.mjs'

const SCRIPTS_DIR = dirname(fileURLToPath(import.meta.url))
const REPO_PLUGINS_ROOT = resolve(SCRIPTS_DIR, '..')
const CLI_PATH = join(SCRIPTS_DIR, 'verify-skill-quality.mjs')

function writeText(filePath, content) {
  mkdirSync(dirname(filePath), { recursive: true })
  writeFileSync(filePath, content, 'utf8')
}

function buildDomainRulesFixtureSource() {
  const domains = [
    ['products', ['products_'], []],
    ['assets', ['assets_'], []],
    ['inspiration', ['inspiration_'], []],
    ['workflow', ['workflow_'], []],
    ['clip', ['clip_'], []],
    ['media_gen', ['omnimux_image_', 'omnimux_video_'], ['video_process']],
    ['tiktok_selection', ['tiktok_selection_'], []],
    ['social_data', ['omnimux_tiktok_'], []],
    ['social_ops', ['social_'], []],
    ['publish_accounts', ['publish_'], []],
    ['analytics', ['analytics_'], []],
    ['browser', [], ['browser_snapshot']],
    ['pibrowse', ['pibrowse_'], []],
    ['bots', ['omnimux_bot_'], []],
    ['influencer', ['influencer_'], []],
    ['viewer', [], ['display_file']],
    ['market', ['skillhub_'], []],
    ['workbench', [], ['workbench_open_tab']],
  ]
  const entries = domains
    .map(
      ([name, prefixes, exact]) => `  ${name}: Object.freeze({\n` +
        (prefixes.length ? `    prefixes: Object.freeze([${prefixes.map((p) => `'${p}'`).join(', ')}]),\n` : '') +
        (exact.length ? `    exact: Object.freeze([${exact.map((e) => `'${e}'`).join(', ')}]),\n` : '') +
        '  }),',
    )
    .join('\n')
  return `export const MANAGED_DOMAIN_RULES = Object.freeze({\n${entries}\n})\n`
}

function createSyntheticPluginsRoot({
  skillMarkdown,
  extraFiles = {},
  expertSkills = ['demo-skill'],
  expertToolDomains = ['products'],
} = {}) {
  const root = mkdtempSync(join(tmpdir(), 'verify-skill-quality-'))

  // 注册真实工具（含托管工具与未纳管 Hub 共享工具 omnimux_models_list）
  writeText(
    join(root, 'plugins', 'omnimux-demo', 'tools.ts'),
    [
      "defineTool({ name: 'products_get', description: 'get product' })",
      "defineTool({ name: 'products_list', description: 'list products' })",
      "defineTool({ name: 'assets_upload', description: 'upload asset' })",
      "defineTool({ name: 'video_process', description: 'process video' })",
      "defineTool({ name: 'omnimux_models_list', description: 'shared utility' })",
    ].join('\n'),
  )

  writeText(
    join(root, 'plugins', 'omnimux-market', 'src', 'expert-tool-domains.ts'),
    buildDomainRulesFixtureSource(),
  )

  writeText(
    join(root, 'plugins', 'omnimux-market', 'src', 'expert-market.ts'),
    [
      'export interface MarketExpertItem { id: string; skills: string[]; toolDomains: string[] }',
      'export const DEFAULT_MARKET_EXPERTS: MarketExpertItem[] = [',
      '  {',
      "    id: 'demo-expert',",
      `    skills: [${expertSkills.map((s) => `'${s}'`).join(', ')}],`,
      `    toolDomains: [${expertToolDomains.map((d) => `'${d}'`).join(', ')}],`,
      '    quickActions: [{',
      "      id: 'qa-1',",
      '    }],',
      '  },',
      ']',
    ].join('\n'),
  )

  const defaultSkill = [
    '---',
    'name: demo-skill',
    'disable-model-invocation: true',
    'user-invocable: true',
    'description: Synthetic valid skill',
    '---',
    '',
    '# Demo Skill',
    '',
    '调用 `products_get` 与 `omnimux_models_list`，细节见 [参考指南](references/guide.md#usage-notes)。',
  ].join('\n')

  writeText(join(root, 'plugins', 'omnimux-demo', 'skills', 'demo-skill', 'SKILL.md'), skillMarkdown ?? defaultSkill)
  writeText(
    join(root, 'plugins', 'omnimux-demo', 'skills', 'demo-skill', 'references', 'guide.md'),
    ['# Guide', '', '## Usage Notes', '', '支持通配前缀 `products_*` 与子能力名 `video_trim`。'].join('\n'),
  )

  for (const [relPath, content] of Object.entries(extraFiles)) {
    writeText(join(root, relPath), content)
  }

  return root
}

test('real repository passes verifySkillQuality with full Q1-Q6 coverage and zero errors', () => {
  const result = verifySkillQuality({ pluginsRoot: REPO_PLUGINS_ROOT })
  assert.equal(result.ok, true, `unexpected errors: ${JSON.stringify(result.errors, null, 2)}`)
  assert.equal(result.errors.length, 0)
  assert.ok(result.summary.skillCount >= 55, `expected >= 55 skills, got ${result.summary.skillCount}`)
  assert.ok(result.summary.expertCount >= 10, `expected >= 10 experts, got ${result.summary.expertCount}`)
  assert.ok(result.summary.domainCount >= 15, `expected >= 15 domains, got ${result.summary.domainCount}`)
  assert.ok(result.summary.registeredToolCount >= 200)
})

test('Q1 validates YAML frontmatter, slug match, description, and forbidden keys while allowing kebab-case keys', () => {
  const validRoot = createSyntheticPluginsRoot()
  try {
    const valid = verifySkillQuality({ pluginsRoot: validRoot })
    assert.equal(valid.ok, true, JSON.stringify(valid.errors))
  } finally {
    rmSync(validRoot, { recursive: true, force: true })
  }

  const badRoot = createSyntheticPluginsRoot({
    skillMarkdown: [
      '---',
      'name: wrong-slug',
      'modelInvocable: true',
      'description:   ',
      '---',
      '# Bad Frontmatter',
    ].join('\n'),
  })
  try {
    const res = verifySkillQuality({ pluginsRoot: badRoot })
    assert.equal(res.ok, false)
    const codes = new Set(res.errors.map((e) => e.code))
    assert.ok(codes.has('skill-slug-mismatch'))
    assert.ok(codes.has('forbidden-frontmatter-key'))
    assert.ok(codes.has('missing-skill-description'))
  } finally {
    rmSync(badRoot, { recursive: true, force: true })
  }

  const missingFmRoot = createSyntheticPluginsRoot({
    skillMarkdown: '# Missing Frontmatter\n',
  })
  try {
    const res = verifySkillQuality({ pluginsRoot: missingFmRoot })
    assert.equal(res.ok, false)
    assert.ok(res.errors.some((e) => e.code === 'missing-frontmatter'))
  } finally {
    rmSync(missingFmRoot, { recursive: true, force: true })
  }
})

test('Q2 enforces entry SKILL.md line and byte budgets', () => {
  const overLines = [
    '---',
    'name: demo-skill',
    'description: Over line budget',
    '---',
    ...Array.from({ length: MAX_SKILL_LINES }, (_, i) => `Line ${i + 1}`),
  ].join('\n')
  const lineRoot = createSyntheticPluginsRoot({ skillMarkdown: overLines })
  try {
    const res = verifySkillQuality({ pluginsRoot: lineRoot })
    assert.equal(res.ok, false)
    assert.ok(res.errors.some((e) => e.code === 'skill-entry-oversized'))
  } finally {
    rmSync(lineRoot, { recursive: true, force: true })
  }

  const overBytes = [
    '---',
    'name: demo-skill',
    'description: Over byte budget',
    '---',
    'x'.repeat(MAX_SKILL_BYTES + 100),
  ].join('\n')
  const byteRoot = createSyntheticPluginsRoot({ skillMarkdown: overBytes })
  try {
    const res = verifySkillQuality({ pluginsRoot: byteRoot })
    assert.equal(res.ok, false)
    assert.ok(res.errors.some((e) => e.code === 'skill-entry-oversized'))
  } finally {
    rmSync(byteRoot, { recursive: true, force: true })
  }
})

test('Q3 detects broken links, anchors, inline assets, script syntax, and schemas without fenced false positives', () => {
  const fencedOkRoot = createSyntheticPluginsRoot({
    skillMarkdown: [
      '---',
      'name: demo-skill',
      'description: Fenced example should not fail link check',
      '---',
      '# Demo',
      '',
      '````markdown',
      '[示例](references/non-existent-example.md#nope)',
      '````',
      '行内示例 `[示例](references/also-inline.md)` 与模板路径 `references/{slug}.md` 均放行。',
    ].join('\n'),
  })
  try {
    const res = verifySkillQuality({ pluginsRoot: fencedOkRoot })
    assert.equal(res.ok, true, JSON.stringify(res.errors))
  } finally {
    rmSync(fencedOkRoot, { recursive: true, force: true })
  }

  const brokenRoot = createSyntheticPluginsRoot({
    skillMarkdown: [
      '---',
      'name: demo-skill',
      'description: Broken assets',
      '---',
      '- [Missing file](references/missing.md)',
      '- [Missing anchor](references/guide.md#missing-section)',
      '- Inline `schemas/missing.json`',
    ].join('\n'),
    extraFiles: {
      'plugins/omnimux-demo/skills/demo-skill/scripts/broken.mjs': 'const x = (\n',
      'plugins/omnimux-demo/skills/demo-skill/schemas/broken.json': '{ "bad": ',
    },
  })
  try {
    const res = verifySkillQuality({ pluginsRoot: brokenRoot })
    assert.equal(res.ok, false)
    const codes = new Set(res.errors.map((e) => e.code))
    assert.ok(codes.has('broken-skill-relative-link'))
    assert.ok(codes.has('broken-skill-anchor-link'))
    assert.ok(codes.has('broken-skill-inline-asset-path'))
    assert.ok(codes.has('invalid-skill-script-syntax'))
    assert.ok(codes.has('invalid-skill-json'))
  } finally {
    rmSync(brokenRoot, { recursive: true, force: true })
  }
})

test('Q4 checks tool references inside references/**/*.md and ignores wildcards and known non-tool identifiers', () => {
  const badRefRoot = createSyntheticPluginsRoot({
    extraFiles: {
      'plugins/omnimux-demo/skills/demo-skill/references/guide.md': [
        '# Guide',
        '',
        '## Usage Notes',
        '',
        '合法工具 `products_list`，合法通配 `products_*`，合法非工具 `video_id`，未知工具 `omnimux_ghost_tool`。',
      ].join('\n'),
    },
  })
  try {
    const res = verifySkillQuality({ pluginsRoot: badRefRoot })
    assert.equal(res.ok, false)
    const toolErrors = res.errors.filter((e) => e.code === 'unregistered-skill-tool-reference')
    assert.equal(toolErrors.length, 1)
    assert.match(toolErrors[0].message, /omnimux_ghost_tool/)
    assert.doesNotMatch(toolErrors[0].message, /products_\*|video_id/)
  } finally {
    rmSync(badRefRoot, { recursive: true, force: true })
  }
})

test('Q5 rejects external runtime/host leaks except hypit-setup and treats middle-dot as non-blocking warning', () => {
  const leakedHostPath = ['', 'Users', 'alice', 'private-project'].join('/')
  const leakRoot = createSyntheticPluginsRoot({
    extraFiles: {
      'plugins/omnimux-demo/skills/demo-skill/references/guide.md': [
        '# Guide',
        '',
        '## Usage Notes',
        '',
        `禁止出现路径 ${leakedHostPath} 与旧概念 .svml。`,
      ].join('\n'),
    },
  })
  try {
    const res = verifySkillQuality({ pluginsRoot: leakRoot })
    assert.equal(res.ok, false)
    assert.equal(res.errors.filter((e) => e.code === 'external-runtime-or-host-path-leak').length, 1)
  } finally {
    rmSync(leakRoot, { recursive: true, force: true })
  }

  const exemptAndWarnRoot = createSyntheticPluginsRoot({
    skillMarkdown: [
      '---',
      'name: demo-skill',
      'description: Middle dot warning test',
      '---',
      `# Demo \u00b7 Title`,
      '',
      '使用 `products_get`。',
    ].join('\n'),
    extraFiles: {
      'plugins/omnimux-market/catalog/skills/hypit-setup/SKILL.md': [
        '---',
        'name: hypit-setup',
        'description: Explicit third-party installer guide',
        '---',
        '# Hypit Setup',
        '',
        'Guide for explicit Hypit CLI installation only.',
      ].join('\n'),
    },
  })
  try {
    const res = verifySkillQuality({ pluginsRoot: exemptAndWarnRoot })
    assert.equal(res.ok, true, JSON.stringify(res.errors))
    assert.ok(res.warnings.some((w) => w.code === 'middle-dot-in-skill-prose'))
  } finally {
    rmSync(exemptAndWarnRoot, { recursive: true, force: true })
  }
})

test('Q6 verifies DEFAULT_MARKET_EXPERTS toolDomains cover tools cited by assigned skills and blocks vacuous discovery', () => {
  const gapRoot = createSyntheticPluginsRoot({
    skillMarkdown: [
      '---',
      'name: demo-skill',
      'description: Uses assets_upload without assets domain',
      '---',
      '# Demo',
      '',
      '使用 `products_get`、`assets_upload` 与未纳管工具 `omnimux_models_list`。',
    ].join('\n'),
    expertSkills: ['demo-skill'],
    expertToolDomains: ['products'],
  })
  try {
    const res = verifySkillQuality({ pluginsRoot: gapRoot })
    assert.equal(res.ok, false)
    const domainGaps = res.errors.filter((e) => e.code === 'expert-skill-tool-domain-gap')
    assert.equal(domainGaps.length, 1)
    assert.match(domainGaps[0].message, /assets_upload.*assets/)
    assert.doesNotMatch(domainGaps[0].message, /omnimux_models_list/)
  } finally {
    rmSync(gapRoot, { recursive: true, force: true })
  }

  const emptyRoot = mkdtempSync(join(tmpdir(), 'verify-skill-quality-empty-'))
  try {
    const res = verifySkillQuality({ pluginsRoot: emptyRoot })
    assert.equal(res.ok, false)
    const codes = new Set(res.errors.map((e) => e.code))
    assert.ok(codes.has('vacuous-skill-discovery'))
    assert.ok(codes.has('vacuous-runtime-tool-discovery'))
    assert.ok(codes.has('missing-expert-domain-source'))
  } finally {
    rmSync(emptyRoot, { recursive: true, force: true })
  }
})

test('CLI supports --plugins-root and --json with deterministic exit codes', () => {
  const passRun = spawnSync(
    process.execPath,
    [CLI_PATH, '--plugins-root', REPO_PLUGINS_ROOT, '--json'],
    { encoding: 'utf8' },
  )
  assert.equal(passRun.status, 0, passRun.stderr)
  const parsed = JSON.parse(passRun.stdout)
  assert.equal(parsed.ok, true)
  assert.ok(parsed.summary.skillCount >= 55)

  const failRoot = createSyntheticPluginsRoot({
    skillMarkdown: '---\nname: mismatch\ndescription: fail\n---\n# Fail\n',
  })
  try {
    const failRun = spawnSync(
      process.execPath,
      [CLI_PATH, `--plugins-root=${failRoot}`],
      { encoding: 'utf8' },
    )
    assert.equal(failRun.status, 1)
    assert.match(failRun.stderr, /skill-slug-mismatch/)
  } finally {
    rmSync(failRoot, { recursive: true, force: true })
  }
})
