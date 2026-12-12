import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  ALLOWED_GLOBAL_MODEL_INVOCABLE_SKILLS,
  GLOBAL_MODEL_INVOCABLE_BUDGET,
  verifyGlobalSkills,
} from './verify-global-skills.mjs'

function createPluginFixture(
  pluginsDir,
  pluginId,
  {
    skills = [],
    includeProvider = true,
  } = {},
) {
  const pluginDir = join(pluginsDir, pluginId)
  mkdirSync(join(pluginDir, 'src'), { recursive: true })
  writeFileSync(
    join(pluginDir, 'dsh.manifest.json'),
    `${JSON.stringify({ id: pluginId, skills: skills.map((s) => `skills/${s.slug}/SKILL.md`) }, null, 2)}\n`,
    'utf8',
  )
  if (includeProvider) {
    writeFileSync(
      join(pluginDir, 'src', 'bundled-skills.js'),
      [
        'export const BUNDLED_SKILL_RANK = 600',
        'export function registerBundled(ctx) {',
        "  ctx.inject(['skills'], (sub) => {",
        "    const flag = 'disable-model-invocation'",
        '    sub.skills.registerProvider(() => ({ name: flag, list: async () => [{ rank: BUNDLED_SKILL_RANK }], get: async () => undefined }))',
        '  })',
        '}',
      ].join('\n'),
      'utf8',
    )
  }
  for (const s of skills) {
    const skillDir = join(pluginDir, 'skills', s.slug)
    mkdirSync(skillDir, { recursive: true })
    writeFileSync(join(skillDir, 'SKILL.md'), s.content, 'utf8')
  }
}

test('real workspace passes verifyGlobalSkills with all bundled-skill plugins and <= 4 global modelInvocable skills', () => {
  const res = verifyGlobalSkills()
  assert.equal(res.valid, true, `unexpected issues:\n${res.issues.map((i) => `[${i.code}] ${i.message}`).join('\n')}`)
  for (const requiredPlugin of [
    'omnimux-clip',
    'omnimux-inspiration',
    'omnimux-market',
    'omnimux-products',
    'omnimux-tiktok-selection',
    'omnimux-workflow',
  ]) {
    assert.equal(
      res.pluginsChecked.includes(requiredPlugin),
      true,
      `expected ${requiredPlugin} to be checked by verifyGlobalSkills`,
    )
  }
  assert.equal(res.totalBundledSkills >= 28, true, `expected >= 28 bundled skills, got ${res.totalBundledSkills}`)
  assert.equal(res.globalModelInvocable.length <= GLOBAL_MODEL_INVOCABLE_BUDGET, true)
  assert.deepEqual(res.globalModelInvocable, [...ALLOWED_GLOBAL_MODEL_INVOCABLE_SKILLS].sort())
  assert.equal(res.zeroTokenSkills.length, res.totalBundledSkills - res.globalModelInvocable.length)
})

test('rejects unapproved globally modelInvocable bundled skill', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'omx-global-skills-unapproved-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  createPluginFixture(root, 'omnimux-sample', {
    skills: [
      {
        slug: 'random-vertical-sop',
        content: '---\nname: random-vertical-sop\ndescription: vertical sop\n---\nBody\n',
      },
    ],
  })

  const res = verifyGlobalSkills({ pluginsDir: root })
  assert.equal(res.valid, false)
  assert.equal(res.issues.some((i) => i.code === 'unapproved-global-model-invocable'), true)
})

test('rejects global modelInvocable count exceeding budget', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'omx-global-skills-budget-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const fiveAllowed = new Set(['s1', 's2', 's3', 's4', 's5'])
  createPluginFixture(root, 'omnimux-sample', {
    skills: [...fiveAllowed].map((slug) => ({
      slug,
      content: `---\nname: ${slug}\ndescription: fixture\n---\nBody\n`,
    })),
  })

  const res = verifyGlobalSkills({
    pluginsDir: root,
    budget: GLOBAL_MODEL_INVOCABLE_BUDGET,
    allowedGlobalSkills: fiveAllowed,
  })
  assert.equal(res.valid, false)
  assert.equal(res.issues.some((i) => i.code === 'global-model-invocable-budget-exceeded'), true)
})

test('rejects plugin declaring skills in dsh.manifest.json without ctx.skills.registerProvider at rank 600', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'omx-global-skills-noprovider-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  createPluginFixture(root, 'omnimux-legacy', {
    includeProvider: false,
    skills: [
      {
        slug: 'legacy-headless',
        content: '---\nname: legacy-headless\ndescription: x\ndisable-model-invocation: true\n---\nBody\n',
      },
    ],
  })

  const res = verifyGlobalSkills({ pluginsDir: root })
  assert.equal(res.valid, false)
  assert.equal(res.issues.some((i) => i.code === 'missing-bundled-skill-provider'), true)
})

test('rejects DSH-forbidden legacy camelCase frontmatter keys and non-boolean invocation flags', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'omx-global-skills-frontmatter-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  createPluginFixture(root, 'omnimux-bad-fm', {
    skills: [
      {
        slug: 'bad-camel',
        content: '---\nname: bad-camel\ndescription: x\ndisableModelInvocation: true\ndisable-model-invocation: true\n---\nBody\n',
      },
      {
        slug: 'bad-bool',
        content: '---\nname: bad-bool\ndescription: x\ndisable-model-invocation: maybe\n---\nBody\n',
      },
    ],
  })

  const res = verifyGlobalSkills({ pluginsDir: root })
  assert.equal(res.valid, false)
  assert.equal(res.issues.some((i) => i.code === 'forbidden-frontmatter-key' && i.message.includes('disableModelInvocation')), true)
  assert.equal(res.issues.some((i) => i.code === 'invalid-invocation-boolean' && i.message.includes('maybe')), true)
})

test('accepts plugin delegating bundled skill registration to checked-in lib/host-kit.js including $ aliases and JSDoc examples', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'omx-global-skills-hostkit-ok-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  createPluginFixture(root, 'omnimux-delegated', {
    includeProvider: false,
    skills: [
      {
        slug: 'delegated-headless',
        content: '---\nname: delegated-headless\ndescription: x\ndisable-model-invocation: true\n---\nBody\n',
      },
    ],
  })
  const pluginDir = join(root, 'omnimux-delegated')
  mkdirSync(join(pluginDir, 'lib'), { recursive: true })
  writeFileSync(
    join(pluginDir, 'lib', 'host-kit.js'),
    [
      'export const BUNDLED_SKILL_RANK = 600;',
      "export function parseInvocationPolicy(m) { return m['disable-model-invocation'] }",
      'export function registerBundledSkills(ctx, { provider, rank = BUNDLED_SKILL_RANK, skills }) {',
      "  ctx.inject(['skills'], (sub) => sub.skills.registerProvider(() => ({ name: provider, list: async () => [{ rank }] })));",
      '}',
    ].join('\n'),
    'utf8',
  )
  writeFileSync(
    join(pluginDir, 'src', 'delegated-skills.js'),
    [
      "import { /* keep comment */ BUNDLED_SKILL_RANK as $RANK, registerBundledSkills as $reg } from '../lib/host-kit.js'",
      '/**',
      ' * Example usage:',
      ' * // registerBundledSkills(ctx, opts)',
      ' * // $reg(ctx, { rank: 900 })',
      ' */',
      'export function register(ctx) {',
      "  $reg(ctx, { provider: 'omnimux-delegated', rank: $RANK, skills: [] })",
      '}',
    ].join('\n'),
    'utf8',
  )

  const res = verifyGlobalSkills({ pluginsDir: root })
  assert.equal(res.valid, true, `unexpected issues: ${JSON.stringify(res.issues)}`)
})

test('rejects host-kit delegation across missing bundles, spoofed comments, shadowing, and non-600 rank bypasses', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'omx-global-skills-hostkit-bad-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const validBundle = "export const BUNDLED_SKILL_RANK = 600;\nexport function parseInvocationPolicy(m) { return m['disable-model-invocation'] }\nexport function registerBundledSkills(ctx) { ctx.inject(['skills'], (s) => s.skills.registerProvider(() => ({ name: 'disable-model-invocation' }))) }\n"

  const cases = [
    {
      pluginId: 'omnimux-missing-bundle',
      withBundle: false,
      srcName: 'skills.js',
      source: "import { BUNDLED_SKILL_RANK, registerBundledSkills } from '../lib/host-kit.js'\nexport function r(ctx) { registerBundledSkills(ctx, { provider: 'x', rank: BUNDLED_SKILL_RANK, skills: [] }) }\n",
    },
    {
      pluginId: 'omnimux-comment-spoof',
      withBundle: true,
      srcName: 'skills.js',
      source: "// import { registerBundledSkills } from '../lib/host-kit.js'\n// registerBundledSkills(ctx, { provider: 'x', skills: [] })\nexport const x = 'registerBundledSkills(ctx, { provider: \"x\", skills: [] })'\n",
    },
    {
      pluginId: 'omnimux-bad-rank',
      withBundle: true,
      srcName: 'skills.js',
      source: "import { registerBundledSkills } from '../lib/host-kit.js'\nexport function r(ctx) { registerBundledSkills(ctx, { provider: 'x', rank: 900, skills: [] }) }\n",
    },
    {
      pluginId: 'omnimux-shorthand-rank',
      withBundle: true,
      srcName: 'skills.js',
      source: "import { registerBundledSkills } from '../lib/host-kit.js'\nconst rank = 900\nexport function r(ctx) { registerBundledSkills(ctx, { provider: 'x', rank, skills: [] }) }\n",
    },
    {
      pluginId: 'omnimux-spread-opts',
      withBundle: true,
      srcName: 'skills.js',
      source: "import { registerBundledSkills } from '../lib/host-kit.js'\nconst opts = { rank: 900 }\nexport function r(ctx) { registerBundledSkills(ctx, { ...opts }) }\n",
    },
    {
      pluginId: 'omnimux-quoted-rank',
      withBundle: true,
      srcName: 'skills.js',
      source: "import { registerBundledSkills } from '../lib/host-kit.js'\nexport function r(ctx) { registerBundledSkills(ctx, { provider: 'x', 'rank': 900, skills: [] }) }\n",
    },
    {
      pluginId: 'omnimux-computed-rank',
      withBundle: true,
      srcName: 'skills.js',
      source: "import { registerBundledSkills } from '../lib/host-kit.js'\nexport function r(ctx) { registerBundledSkills(ctx, { provider: 'x', ['rank']: 900, skills: [] }) }\n",
    },
    {
      pluginId: 'omnimux-compound-rank',
      withBundle: true,
      srcName: 'skills.js',
      source: "import { registerBundledSkills } from '../lib/host-kit.js'\nexport function r(ctx) { registerBundledSkills(ctx, { provider: 'x', rank: 600 + 300, skills: [] }) }\n",
    },
    {
      pluginId: 'omnimux-brace-in-string',
      withBundle: true,
      srcName: 'skills.js',
      source: "import { registerBundledSkills } from '../lib/host-kit.js'\nexport function r(ctx) { registerBundledSkills(ctx, { provider: '}', rank: 900, skills: [] }) }\n",
    },
    {
      pluginId: 'omnimux-shadow-local',
      withBundle: true,
      srcName: 'skills.js',
      extraSrcFile: ['host-kit.js', 'export const registerBundledSkills = () => {}\n'],
      source: "import { registerBundledSkills } from './host-kit.js'\nexport function r(ctx) { registerBundledSkills(ctx, { provider: 'x', skills: [] }) }\n",
    },
    {
      pluginId: 'omnimux-proto-rank',
      withBundle: true,
      srcName: 'skills.js',
      source: "import { registerBundledSkills } from '../lib/host-kit.js'\nexport function r(ctx) { registerBundledSkills(ctx, { provider: 'x', __proto__: { rank: 900 }, skills: [] }) }\n",
    },
  ]

  for (const item of cases) {
    createPluginFixture(root, item.pluginId, {
      includeProvider: false,
      skills: [
        {
          slug: `${item.pluginId}-headless`,
          content: `---\nname: ${item.pluginId}-headless\ndescription: x\ndisable-model-invocation: true\n---\nBody\n`,
        },
      ],
    })
    if (item.withBundle) {
      mkdirSync(join(root, item.pluginId, 'lib'), { recursive: true })
      writeFileSync(join(root, item.pluginId, 'lib', 'host-kit.js'), validBundle, 'utf8')
    }
    if (item.extraSrcFile) {
      writeFileSync(join(root, item.pluginId, 'src', item.extraSrcFile[0]), item.extraSrcFile[1], 'utf8')
    }
    writeFileSync(join(root, item.pluginId, 'src', item.srcName), item.source, 'utf8')
  }

  const res = verifyGlobalSkills({ pluginsDir: root })
  assert.equal(res.valid, false)
  const providerIssues = res.issues.filter((i) => i.code === 'missing-bundled-skill-provider')
  assert.equal(providerIssues.length, cases.length, `expected ${cases.length} provider issues, got ${JSON.stringify(providerIssues)}`)
})
