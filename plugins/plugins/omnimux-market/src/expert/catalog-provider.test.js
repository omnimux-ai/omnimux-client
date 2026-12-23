import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadCatalog, parseCatalog } from './catalog.js'
import {
  createCatalogSkillProvider,
  registerCatalogSkillProvider,
  resolveSkillDefinition,
} from './catalog-provider.js'

function env() {
  const home = mkdtempSync(join(tmpdir(), 'omx-catprov-'))
  const profileDir = join(home, 'profiles', 'omnimux')
  const packageRoot = join(home, 'package')
  mkdirSync(profileDir, { recursive: true })
  mkdirSync(packageRoot, { recursive: true })
  return { home, profileDir, packageRoot }
}

function writeBundledSkill(roots, name, content) {
  const dir = join(roots.packageRoot, 'catalog', 'skills', name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'SKILL.md'), content, 'utf8')
}

async function listedCandidate(provider, name) {
  const { candidates } = await provider.list({ cwd: undefined })
  const candidate = candidates.find((row) => row.name === name)
  assert.ok(candidate, `expected ${name} in provider candidates`)
  return candidate
}

async function getListedDefinition(provider, name) {
  return provider.get(await listedCandidate(provider, name), { cwd: undefined })
}

function catalogWithMissingDefinition() {
  return parseCatalog({
    schema: 1,
    generated_at: '2026-09-05T00:00:00.000Z',
    items: [{
      id: 'missing-definition-fixture',
      tab: 'skills',
      kind: 'skill',
      title: 'Missing Definition Fixture',
      summary: 'A candidate whose bundled fixture is intentionally absent.',
      category: 'fixture',
      skill: 'missing-definition-fixture',
      source: { type: 'bundled', path: 'catalog/skills/missing-definition-fixture/SKILL.md' },
    }],
  })
}

test('catalog provider list returns candidates with 0 token modelInvocable: false', async () => {
  const roots = env()
  const provider = createCatalogSkillProvider({
    catalog: loadCatalog(),
    ...roots,
  })

  const result = await provider.list()
  assert.equal(result.complete, true)
  assert.ok(result.candidates.length >= 16, `expected >=16 skills, got ${result.candidates.length}`)

  // Verify policy: modelInvocable must be strictly false for all catalog candidates (0 Token pollution to LLM)
  // and userInvocable must be strictly true (so users can find them in / slash composer)
  for (const c of result.candidates) {
    assert.equal(c.invocation.modelInvocable, false, `skill ${c.name} must not be modelInvocable`)
    assert.equal(c.invocation.userInvocable, true, `skill ${c.name} must be userInvocable`)
    assert.ok(c.name, 'candidate must have name')
    assert.ok(c.description, 'candidate must have description')
  }

  const names = new Set(result.candidates.map(c => c.name))
  assert.ok(names.has('replicate-viral-video'), 'should contain replicate-viral-video')
  assert.ok(names.has('create-selling-video'), 'should contain create-selling-video')
  assert.ok(names.has('video-hook-analysis'), 'should contain video-hook-analysis')
  assert.ok(names.has('reverse-video-prompt'), 'should contain reverse-video-prompt')
  assert.ok(names.has('replicate-carousel'), 'should contain replicate-carousel')
  assert.ok(names.has('shoppable-carousel'), 'should contain shoppable-carousel')
  assert.ok(names.has('global-ad-localizer'), 'should contain global-ad-localizer')
  assert.ok(names.has('stickman-video-director'), 'should contain stickman-video-director')
})

test('catalog provider exposes all 4 quick-shortcut bundled skills with 0-token policy and real SKILL.md (#235)', async () => {
  const roots = env()
  const provider = createCatalogSkillProvider({
    catalog: loadCatalog(),
    home: roots.home,
  })
  const { candidates } = await provider.list()
  const byName = new Map(candidates.map((c) => [c.name, c]))
  for (const slug of ['replicate-viral-video', 'video-hook-analysis', 'create-selling-video', 'reverse-video-prompt']) {
    const candidate = byName.get(slug)
    assert.ok(candidate, `provider must list bundled quick shortcut ${slug}`)
    validateCandidate(candidate, provider.name)
    assert.equal(candidate.invocation.modelInvocable, false)
    assert.equal(candidate.invocation.userInvocable, true)
    const def = await provider.get(candidate, { cwd: undefined })
    assert.ok(def, `provider.get must resolve ${slug}`)
    validateDefinition(def)
    assert.ok(def.content.trim().length > 100, `${slug} SKILL.md content must be non-empty`)
  }
})

test('catalog provider loads a previously listed candidate with the official provider.get shape', async () => {
  const roots = env()
  writeBundledSkill(roots, 'replicate-carousel', '# Replicate Carousel\n\nBundled fixture.')
  const provider = createCatalogSkillProvider({
    catalog: loadCatalog(),
    ...roots,
  })

  const def = await getListedDefinition(provider, 'replicate-carousel')
  assert.equal(def.name, 'replicate-carousel')
  assert.equal(def.invocation.modelInvocable, false)
  assert.equal(def.invocation.userInvocable, true)
  assert.ok(def.content.includes('Replicate Carousel') || def.content.includes('replicate-carousel'))
})

test('catalog provider returns undefined when a candidate has no definition', async () => {
  const provider = createCatalogSkillProvider({ catalog: catalogWithMissingDefinition(), ...env() })

  const definition = await getListedDefinition(provider, 'missing-definition-fixture')
  assert.equal(definition, undefined)
})

test('catalog provider returns valid definition metadata for an installed candidate', async () => {
  const roots = env()
  const dir = join(roots.home, 'skills', 'replicate-carousel')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'SKILL.md'), '---\ndescription: Installed fixture\n---\n\nInstalled body.', 'utf8')
  const provider = createCatalogSkillProvider({ catalog: loadCatalog(), ...roots })

  const definition = await getListedDefinition(provider, 'replicate-carousel')
  validateDefinition(definition)
  assert.equal(definition.source, 'omnimux-market')
  assert.equal(definition.provider, provider.name)
  assert.equal(definition.content, '---\ndescription: Installed fixture\n---\n\nInstalled body.')
})

test('registerCatalogSkillProvider registers with ctx.skills', () => {
  let registered = null
  const mockCtx = {
    skills: {
      registerProvider(factory) {
        registered = factory()
        return () => { registered = null }
      },
    },
  }

  const disposer = registerCatalogSkillProvider(mockCtx)
  assert.ok(registered)
  assert.equal(registered.name, 'omnimux-catalog')
  disposer()
  assert.equal(registered, null)
})

test('registerCatalogSkillProvider never throws when ctx.skills is a Cordis Proxy that throws', () => {
  // 复刻 Cordis 的 ctx Proxy：访问未注入的 services 会直接 throw
  // "cannot get property ... without inject"，可选链 ?. 拦不住。
  // registerCatalogSkillProvider 必须 try/catch 绝对防御，否则整个插件在 apply 阶段崩掉 Host。
  const cordisProxy = new Proxy({}, {
    get(_target, prop) {
      if (prop === 'skills') throw new Error('cannot get property "skills" without inject')
      return undefined
    },
  })

  let disposer
  assert.doesNotThrow(() => {
    disposer = registerCatalogSkillProvider(cordisProxy)
  })
  assert.equal(typeof disposer, 'function')
  disposer()
})

test('registerCatalogSkillProvider no-ops when ctx.skills lacks registerProvider', () => {
  const noSkills = { skills: {} }
  let disposer
  assert.doesNotThrow(() => {
    disposer = registerCatalogSkillProvider(noSkills)
  })
  assert.equal(typeof disposer, 'function')
  disposer()
})

// —— DSH 官方契约镜像校验（依据 @deepseek-ai/dsh-skill/lib/index.js）——
// validateCandidate 硬性要求 name/description/source/rank/provider，缺失即抛错并中止注册；
// validateDefinition 额外要求 content。这里把官方规则搬进单测，防止契约漂移静默回归。
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/** 目录技能子集镜像：上游 validateCandidate/validateDefinition 仅校验 path 类型，本测试额外收紧 resourceBase 契约。 */
function validateResourceBase(resourceBase, subject) {
  if (resourceBase === undefined) return
  if (typeof resourceBase !== 'object' || resourceBase === null || Array.isArray(resourceBase)) {
    throw new TypeError(`${subject} resourceBase must be an object`)
  }
  if (resourceBase.kind !== 'directory') {
    throw new Error(`${subject} resourceBase.kind must be "directory", got "${resourceBase.kind}"`)
  }
  if (typeof resourceBase.path !== 'string' || resourceBase.path.length === 0) {
    throw new Error(`${subject} resourceBase.path must be a non-empty string`)
  }
}

/** 目录技能子集镜像：对应上游 renderResourceHint（@deepseek-ai/dsh-skill/lib/index.js）的 directory 分支与未定义回退。 */
function renderResourceHint(skill) {
  const base = skill.resourceBase
  if (base === undefined) {
    return `Resources for this skill are managed by provider "${skill.provider}".`
  }
  if (base.kind === 'directory') {
    return `Base directory for this skill: ${base.path}`
  }
  return `Resources for this skill: ${base.kind}`
}

/** 镜像官方 validateCandidate。 */
function validateCandidate(candidate, providerName) {
  if (typeof candidate.name !== 'string') throw new TypeError('non-string skill name')
  if (!SKILL_NAME.test(candidate.name)) throw new Error(`invalid skill name "${candidate.name}"`)
  if (typeof candidate.description !== 'string') throw new TypeError('non-string description')
  if (candidate.description.length === 0) throw new Error('missing description')
  const p = candidate.invocation
  if (typeof p.modelInvocable !== 'boolean') throw new TypeError('non-boolean invocation.modelInvocable')
  if (typeof p.userInvocable !== 'boolean') throw new TypeError('non-boolean invocation.userInvocable')
  if (typeof candidate.source !== 'string') throw new TypeError('non-string source')
  if (typeof candidate.rank !== 'number' || !Number.isFinite(candidate.rank)) throw new Error('invalid rank')
  if (typeof candidate.provider !== 'string') throw new TypeError('non-string provider')
  if (candidate.provider !== providerName) throw new Error('provider mismatch')
  if (candidate.path !== undefined && typeof candidate.path !== 'string') throw new TypeError('non-string path')
  validateResourceBase(candidate.resourceBase, `candidate "${candidate.name}"`)
}

/** 镜像官方 validateDefinition。 */
function validateDefinition(skill) {
  if (typeof skill.name !== 'string' || !SKILL_NAME.test(skill.name)) throw new Error('bad name')
  if (typeof skill.description !== 'string' || skill.description.length === 0) throw new Error('bad description')
  if (typeof skill.source !== 'string') throw new TypeError('source must be a string')
  if (typeof skill.provider !== 'string') throw new TypeError('provider must be a string')
  if (typeof skill.content !== 'string') throw new TypeError('content must be a string')
  if (skill.path !== undefined && typeof skill.path !== 'string') throw new TypeError('path must be a string')
  validateResourceBase(skill.resourceBase, `definition "${skill.name}"`)
  const p = skill.invocation
  if (typeof p.modelInvocable !== 'boolean' || typeof p.userInvocable !== 'boolean') throw new TypeError('bad invocation')
}

test('every catalog candidate satisfies official validateCandidate', async () => {
  const provider = createCatalogSkillProvider({ catalog: loadCatalog(), ...env() })
  const { candidates } = await provider.list()
  assert.ok(candidates.length > 0)
  for (const c of candidates) {
    validateCandidate(c, provider.name)
  }
})

test('catalog rank loses to filesystem so installed skills stay model-invocable', async () => {
  const provider = createCatalogSkillProvider({ catalog: loadCatalog(), ...env() })
  const { candidates } = await provider.list()
  // filesystem 本地根为 100~500，bundled 为 600；本目录必须严格更低优先级
  for (const c of candidates) {
    assert.ok(c.rank > 600, `rank ${c.rank} must be > 600 so filesystem/bundled win`)
  }
})

test('resolved definitions satisfy official validateDefinition', async () => {
  const roots = env()
  writeBundledSkill(roots, 'replicate-carousel', '# Replicate Carousel\n\nBundled fixture.')
  const provider = createCatalogSkillProvider({ catalog: loadCatalog(), ...roots })
  const definition = await getListedDefinition(provider, 'replicate-carousel')
  validateDefinition(definition)
  assert.equal(definition.provider, provider.name)
  assert.equal(definition.source, 'omnimux-market')
})

test('host.ts declares skills in inject so ctx.skills is safely readable', () => {
  // R1 事故回归护栏：host.ts 必须把 skills 加入 inject 声明，
  // 否则 Cordis 在 apply() 阶段读 ctx.skills 会抛 "without inject" 崩掉整个 Host。
  const hostPath = join(import.meta.dirname, '..', '..', 'src', 'host.ts')
  const host = readFileSync(hostPath, 'utf8')
  const injectMatch = host.match(/export\s+const\s+inject\s*=\s*(\[[\s\S]*?\])/)
  assert.ok(injectMatch, 'host.ts must declare export const inject')
  const injectArr = injectMatch[1]
  assert.match(injectArr, /'skills'/, 'host.ts inject must declare "skills" so ctx.skills is inject-required-safe')
  assert.match(injectArr, /'tools'/, 'host.ts inject must still declare "tools"')
})

test('third-party git catalog skills stay hidden from / until installed, then disappear after uninstall', async () => {
  const roots = env()
  try {
    const provider = createCatalogSkillProvider({ catalog: loadCatalog(), ...roots })
    const initial = await provider.list({ cwd: undefined })
    assert.equal(
      initial.candidates.some((c) => c.name === 'sealeap-shopify-product-selection'),
      false,
      'uninstalled external git skill must not pollute / candidates',
    )

    const skillPath = join(roots.home, 'skills', 'sealeap-shopify-product-selection')
    mkdirSync(skillPath, { recursive: true })
    writeFileSync(join(skillPath, 'SKILL.md'), '---\nname: sealeap-shopify-product-selection\ndescription: test\n---\n# Body\n', 'utf8')

    const afterInstall = await provider.list({ cwd: undefined })
    assert.equal(
      afterInstall.candidates.some((c) => c.name === 'sealeap-shopify-product-selection'),
      true,
      'installed external git skill should be listed after SKILL.md exists',
    )

    rmSync(skillPath, { recursive: true, force: true })
    const afterUninstall = await provider.list({ cwd: undefined })
    assert.equal(
      afterUninstall.candidates.some((c) => c.name === 'sealeap-shopify-product-selection'),
      false,
      'uninstalled external git skill must disappear cleanly',
    )
  } finally {
    rmSync(roots.home, { recursive: true, force: true })
  }
})

test('catalog provider exposes remaining bundled-skills.json entries and drops retired ugc-unboxing-hook', async () => {
  const roots = env()
  const provider = createCatalogSkillProvider({ catalog: loadCatalog(), home: roots.home })
  assert.equal(
    (await provider.list({ cwd: undefined })).candidates.some((c) => c.name === 'ugc-unboxing-hook'),
    false,
    'retired ugc-unboxing-hook must no longer be exposed',
  )
  for (const slug of ['bggg-data-amazon', 'hypit-setup']) {
    const candidate = await listedCandidate(provider, slug)
    validateCandidate(candidate, provider.name)
    assert.equal(candidate.invocation.modelInvocable, false)
    assert.equal(candidate.invocation.userInvocable, true)
    assert.deepEqual(candidate.resourceBase?.kind, 'directory')
    assert.ok(candidate.path && existsSync(candidate.path), `candidate.path must exist for ${slug}`)
    const definition = await provider.get(candidate, { cwd: undefined })
    assert.ok(definition, `provider.get must resolve ${slug} SKILL.md`)
    validateDefinition(definition)
    assert.equal(definition.name, slug)
    assert.deepEqual(definition.resourceBase, candidate.resourceBase)
    assert.equal(definition.path, candidate.path)
  }
})

test('catalog provider attaches physical path and resourceBase across all resolution branches', async () => {
  const roots = env()
  try {
    // 1. Real bundled catalog skill with references/ and scripts/ (app-social-video)
    const realProvider = createCatalogSkillProvider({ catalog: loadCatalog(), home: roots.home })
    const appVideoCandidate = await listedCandidate(realProvider, 'app-social-video')
    validateCandidate(appVideoCandidate, realProvider.name)
    assert.equal(appVideoCandidate.resourceBase?.kind, 'directory', 'app-social-video candidate must expose directory resourceBase')
    assert.ok(appVideoCandidate.path && existsSync(appVideoCandidate.path), 'app-social-video candidate path must exist')
    const appVideoDef = await realProvider.get(appVideoCandidate, { cwd: undefined })
    assert.ok(appVideoDef, 'provider.get must resolve app-social-video')
    validateDefinition(appVideoDef)
    assert.deepEqual(appVideoDef.resourceBase, appVideoCandidate.resourceBase)
    assert.equal(appVideoDef.path, appVideoCandidate.path)
    assert.ok(existsSync(join(appVideoDef.resourceBase.path, 'SKILL.md')))
    assert.ok(existsSync(join(appVideoDef.resourceBase.path, 'references')))
    const hint = renderResourceHint(appVideoDef)
    assert.ok(hint.startsWith('Base directory for this skill: '), `unexpected hint: ${hint}`)
    assert.ok(!hint.includes('Resources for this skill are managed by provider'))

    // 2. Local installed skill under $DSH_HOME/skills/<slug>/SKILL.md (keeps frontmatter verbatim)
    const localSlug = 'local-installed-fixture'
    const localDir = join(roots.home, 'skills', localSlug)
    const localContent = '---\ndescription: Local installed fixture\n---\n\nLocal body.'
    mkdirSync(localDir, { recursive: true })
    writeFileSync(join(localDir, 'SKILL.md'), localContent, 'utf8')
    const fixtureProvider = createCatalogSkillProvider({
      catalog: parseCatalog({ schema: 1, generated_at: '2026-12-23T00:00:00.000Z', items: [] }),
      ...roots,
    })
    const localCandidate = await listedCandidate(fixtureProvider, localSlug)
    validateCandidate(localCandidate, fixtureProvider.name)
    assert.equal(localCandidate.path, join(localDir, 'SKILL.md'))
    assert.deepEqual(localCandidate.resourceBase, { kind: 'directory', path: localDir })
    const localDef = await fixtureProvider.get(localCandidate, { cwd: undefined })
    validateDefinition(localDef)
    assert.equal(localDef.path, join(localDir, 'SKILL.md'))
    assert.deepEqual(localDef.resourceBase, { kind: 'directory', path: localDir })
    assert.equal(localDef.content, localContent)

    // 3. Legacy / expert single-file layouts
    const legacyFixtures = [
      ['legacy-md-fixture', join(roots.packageRoot, 'catalog', 'skills', 'legacy-md-fixture.md')],
      ['expert-skill-fixture', join(roots.packageRoot, 'catalog', 'experts', 'expert-skill-fixture', 'SKILL.md')],
      ['expert-agent-fixture', join(roots.packageRoot, 'catalog', 'experts', 'expert-agent-fixture', 'agents', 'expert-agent-fixture.md')],
    ]
    for (const [name, file] of legacyFixtures) {
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, `---\ndescription: ${name}\n---\n\nBody for ${name}.`, 'utf8')
      const resolved = resolveSkillDefinition(name, {
        home: roots.home,
        packageRoot: roots.packageRoot,
        catalog: parseCatalog({ schema: 1, generated_at: '2026-12-23T00:00:00.000Z', items: [] }),
      })
      assert.ok(resolved, `expected ${name} to resolve`)
      validateDefinition(resolved)
      assert.equal(resolved.path, file)
      assert.deepEqual(resolved.resourceBase, { kind: 'directory', path: dirname(file) })
    }

    // 4. Catalog JIT install branch (source.path differs from skill slug so branches 1/2 miss and installItem runs)
    const jitSlug = 'jit-pack-fixture'
    const jitSourceDir = join(roots.packageRoot, 'catalog', 'skills', 'jit-pack-source')
    mkdirSync(jitSourceDir, { recursive: true })
    writeFileSync(join(jitSourceDir, 'SKILL.md'), '---\ndescription: JIT fixture\n---\n\nJIT body.', 'utf8')
    const jitCatalog = parseCatalog({
      schema: 1,
      generated_at: '2026-12-23T00:00:00.000Z',
      items: [{
        id: 'jit-pack-fixture',
        tab: 'skills',
        kind: 'skill',
        title: 'JIT Pack Fixture',
        summary: 'Installed on demand.',
        category: 'fixture',
        skill: jitSlug,
        source: { type: 'bundled', path: 'catalog/skills/jit-pack-source' },
      }],
    })
    const jitProvider = createCatalogSkillProvider({ catalog: jitCatalog, ...roots })
    const jitCandidate = await listedCandidate(jitProvider, jitSlug)
    assert.equal(jitCandidate.path, undefined, 'uninstalled JIT candidate has no local path yet')
    assert.equal(jitCandidate.resourceBase, undefined, 'uninstalled JIT candidate has no local resourceBase yet')
    const jitDef = await jitProvider.get(jitCandidate, { cwd: undefined })
    assert.ok(jitDef, 'JIT install must return a skill definition')
    validateDefinition(jitDef)
    const expectedJitDir = join(roots.home, 'skills', jitSlug)
    assert.equal(jitDef.path, join(expectedJitDir, 'SKILL.md'))
    assert.deepEqual(jitDef.resourceBase, { kind: 'directory', path: expectedJitDir })
  } finally {
    rmSync(roots.home, { recursive: true, force: true })
  }
})

test('catalog provider prefers app.asar.unpacked physical path and falls back cleanly', async () => {
  const roots = env()
  try {
    const slug = 'asar-fixture'
    const asarPkgRoot = join(roots.home, 'app.asar', 'node_modules', 'omnimux-market')
    const unpackedPkgRoot = join(roots.home, 'app.asar.unpacked', 'node_modules', 'omnimux-market')
    const asarSkillDir = join(asarPkgRoot, 'catalog', 'skills', slug)
    const unpackedSkillDir = join(unpackedPkgRoot, 'catalog', 'skills', slug)
    mkdirSync(asarSkillDir, { recursive: true })
    writeFileSync(join(asarSkillDir, 'SKILL.md'), '---\ndescription: ASAR fixture\n---\n\nASAR body.', 'utf8')

    const catalog = parseCatalog({
      schema: 1,
      generated_at: '2026-12-23T00:00:00.000Z',
      items: [{
        id: slug,
        tab: 'skills',
        kind: 'skill',
        title: 'ASAR Fixture',
        summary: 'ASAR rewrite test.',
        category: 'fixture',
        skill: slug,
        source: { type: 'bundled', path: `catalog/skills/${slug}` },
      }],
    })

    // Without .asar.unpacked sibling: falls back cleanly to original path.
    const fallbackProvider = createCatalogSkillProvider({
      catalog,
      home: roots.home,
      packageRoot: asarPkgRoot,
    })
    const fallbackCandidate = await listedCandidate(fallbackProvider, slug)
    assert.equal(fallbackCandidate.path, join(asarSkillDir, 'SKILL.md'))
    assert.deepEqual(fallbackCandidate.resourceBase, { kind: 'directory', path: asarSkillDir })
    const fallbackDef = await fallbackProvider.get(fallbackCandidate, { cwd: undefined })
    assert.equal(fallbackDef.path, join(asarSkillDir, 'SKILL.md'))
    assert.deepEqual(fallbackDef.resourceBase, { kind: 'directory', path: asarSkillDir })

    // With .asar.unpacked sibling: prefers physical unpacked directory and file.
    mkdirSync(join(unpackedSkillDir, 'references'), { recursive: true })
    writeFileSync(join(unpackedSkillDir, 'SKILL.md'), '---\ndescription: Unpacked fixture\n---\n\nUnpacked body.', 'utf8')
    writeFileSync(join(unpackedSkillDir, 'references', 'guide.md'), '# Guide\n', 'utf8')
    const unpackedProvider = createCatalogSkillProvider({
      catalog,
      home: roots.home,
      packageRoot: asarPkgRoot,
    })
    const unpackedCandidate = await listedCandidate(unpackedProvider, slug)
    assert.equal(unpackedCandidate.path, join(unpackedSkillDir, 'SKILL.md'))
    assert.deepEqual(unpackedCandidate.resourceBase, { kind: 'directory', path: unpackedSkillDir })
    const unpackedDef = await unpackedProvider.get(unpackedCandidate, { cwd: undefined })
    assert.equal(unpackedDef.path, join(unpackedSkillDir, 'SKILL.md'))
    assert.deepEqual(unpackedDef.resourceBase, { kind: 'directory', path: unpackedSkillDir })
    assert.ok(unpackedDef.content.includes('Unpacked body.'))
  } finally {
    rmSync(roots.home, { recursive: true, force: true })
  }
})

test('catalog provider omits path and resourceBase when definition is absent', async () => {
  const roots = env()
  try {
    const provider = createCatalogSkillProvider({ catalog: catalogWithMissingDefinition(), ...roots })
    const candidate = await listedCandidate(provider, 'missing-definition-fixture')
    validateCandidate(candidate, provider.name)
    assert.equal(candidate.path, undefined)
    assert.equal(candidate.resourceBase, undefined)
    assert.equal(await provider.get(candidate, { cwd: undefined }), undefined)
  } finally {
    rmSync(roots.home, { recursive: true, force: true })
  }
})

test('real bundled catalog skills all resolve to existing physical resourceBase directories', async () => {
  const roots = env()
  try {
    const catalog = loadCatalog()
    const provider = createCatalogSkillProvider({ catalog, home: roots.home })
    const { candidates } = await provider.list({ cwd: undefined })
    let verifiedCount = 0
    for (const item of catalog.items) {
      if (!item.skill || item.source?.type !== 'bundled') continue
      const candidate = candidates.find((c) => c.name === item.skill)
      if (!candidate) continue
      validateCandidate(candidate, provider.name)
      const def = await provider.get(candidate, { cwd: undefined })
      if (!def) continue
      validateDefinition(def)
      assert.equal(def.resourceBase?.kind, 'directory', `${item.skill} must return directory resourceBase`)
      assert.ok(def.path && existsSync(def.path), `${item.skill} path must exist`)
      assert.ok(existsSync(join(def.resourceBase.path, 'SKILL.md')), `${item.skill} SKILL.md must exist under resourceBase.path`)
      assert.ok(renderResourceHint(def).startsWith('Base directory for this skill: '))
      verifiedCount += 1
    }
    assert.ok(verifiedCount >= 16, `expected >=16 bundled catalog skills verified, got ${verifiedCount}`)
  } finally {
    rmSync(roots.home, { recursive: true, force: true })
  }
})
