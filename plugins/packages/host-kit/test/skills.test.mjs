import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import {
  BUNDLED_SKILL_RANK,
  loadBundledSkills,
  parseFrontmatterBoolean,
  parseInvocationPolicy,
  parseSkillFrontmatter,
  registerBundledSkills,
  resolvePhysicalDir,
} from '../src/skills.js'

const tempDirs = []

function makeTempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'host-kit-skills-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop(), { recursive: true, force: true })
  }
})

describe('@omnimux/host-kit skills', () => {
  it('parses frontmatter booleans, LF/CRLF headers, quoted scalars, and invocation policy', () => {
    assert.equal(parseFrontmatterBoolean(true), true)
    assert.equal(parseFrontmatterBoolean('YES'), true)
    assert.equal(parseFrontmatterBoolean(1), true)
    assert.equal(parseFrontmatterBoolean(false), false)
    assert.equal(parseFrontmatterBoolean('Off'), false)
    assert.equal(parseFrontmatterBoolean(0), false)
    assert.equal(parseFrontmatterBoolean('maybe'), undefined)
    assert.equal(parseFrontmatterBoolean(null), undefined)

    const parsed = parseSkillFrontmatter(
      '---\r\nname: "demo-skill"\r\ndescription: \'Demo skill\'\r\ndisable-model-invocation: true\r\nuser-invocable: false\r\n---\r\n\r\nBody prompt text\r\n',
    )
    assert.equal(parsed.metadata.name, 'demo-skill')
    assert.equal(parsed.metadata.description, 'Demo skill')
    assert.equal(parsed.body, 'Body prompt text')
    assert.deepEqual(parseInvocationPolicy(parsed.metadata), {
      modelInvocable: false,
      userInvocable: false,
    })
    assert.deepEqual(parseInvocationPolicy({}), {
      modelInvocable: true,
      userInvocable: true,
    })
    assert.deepEqual(parseSkillFrontmatter('  Plain instructions  '), {
      metadata: {},
      body: 'Plain instructions',
    })
  })

  it('resolves unpacked .asar directories when present on disk', () => {
    const root = makeTempDir()
    const asarDir = join(root, 'app.asar', 'skills', 'demo')
    const unpackedDir = join(root, 'app.asar.unpacked', 'skills', 'demo')
    assert.equal(resolvePhysicalDir(asarDir), asarDir)
    mkdirSync(unpackedDir, { recursive: true })
    assert.equal(resolvePhysicalDir(asarDir), unpackedDir)
  })

  it('loads bundled skills cleanly and skips missing or empty entries', () => {
    const root = makeTempDir()
    mkdirSync(join(root, 'alpha'), { recursive: true })
    writeFileSync(
      join(root, 'alpha', 'SKILL.md'),
      '---\nname: alpha-skill\ndescription: Alpha desc\nwhenToUse: When alpha fits\ndisable-model-invocation: true\n---\nUse alpha wisely.\n',
    )
    mkdirSync(join(root, 'beta'), { recursive: true })
    writeFileSync(join(root, 'beta', 'SKILL.md'), '---\nname: beta\n---\n   \n')

    const loaded = loadBundledSkills({ skillsRoot: root, names: ['alpha', 'beta', 'missing'] })
    assert.equal(loaded.length, 1)
    assert.deepEqual(loaded[0], {
      name: 'alpha-skill',
      description: 'Alpha desc',
      whenToUse: 'When alpha fits',
      invocation: { modelInvocable: false, userInvocable: true },
      content: 'Use alpha wisely.',
      path: join(root, 'alpha', 'SKILL.md'),
      source: 'bundled',
      resourceBase: { kind: 'directory', path: join(root, 'alpha') },
    })

    writeFileSync(join(root, 'alpha', 'SKILL.md'), '---\ndescription: Simple\n---\nPrompt\n')
    const withoutOptional = loadBundledSkills({ skillsRoot: root, names: ['alpha'] })
    assert.equal('whenToUse' in withoutOptional[0], false)
    assert.equal(withoutOptional[0].name, 'alpha')
  })

  it('registers via ctx.inject/registerProvider with optional effect disposer and register fallback', async () => {
    const root = makeTempDir()
    mkdirSync(join(root, 'one'), { recursive: true })
    writeFileSync(join(root, 'one', 'SKILL.md'), '---\nname: skill-one\ndescription: First\n---\nContent one\n')
    const skills = loadBundledSkills({ skillsRoot: root, names: ['one'] })

    let disposed = false
    let effectRegistered = false
    let providerFactory
    const fakeCtx = {
      inject(deps, fn) {
        assert.deepEqual(deps, ['skills'])
        fn({
          skills: {
            registerProvider(factory) {
              providerFactory = factory
              return () => {
                disposed = true
              }
            },
          },
          effect(cb) {
            effectRegistered = true
            cb()()
          },
        })
      },
    }

    registerBundledSkills(fakeCtx, { provider: 'test-plugin', skills, bindEffectDisposer: true })
    assert.equal(effectRegistered, true)
    assert.equal(disposed, true)
    const provider = providerFactory()
    assert.equal(provider.name, 'test-plugin')
    const listed = await provider.list()
    assert.equal(listed.length, 1)
    assert.equal(listed[0].rank, BUNDLED_SKILL_RANK)
    assert.equal((await provider.get({ name: 'skill-one' }))?.content, 'Content one')
    assert.equal(await provider.get({ name: 'unknown' }), undefined)

    const fallbackRegistered = []
    registerBundledSkills(
      { skills: { register(entry) { fallbackRegistered.push(entry) } } },
      { provider: 'fallback-plugin', skills },
    )
    assert.equal(fallbackRegistered.length, 1)
    assert.equal(fallbackRegistered[0].name, 'skill-one')
  })
})
