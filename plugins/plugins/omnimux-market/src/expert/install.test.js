import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadCatalog, parseCatalog } from './catalog.js'
import { formatMcpRow, installGitBundleAsync, installItem, readCatalogSkillMarkdown, removeMcpRow, spliceManaged, withConnectorPatchLock } from './install.js'

const PACKAGE_ROOT = join(import.meta.dirname, '..', '..')

function roots() {
  const home = mkdtempSync(join(tmpdir(), 'omx-ins-'))
  const profile = join(home, 'profiles', 'omnimux')
  mkdirSync(profile, { recursive: true })
  return { home, profileDir: profile, packageRoot: PACKAGE_ROOT }
}

test('installs a bundled skill once', () => {
  const env = roots()
  const catalog = loadCatalog()
  const first = installItem({ catalog, id: 'sk-omx-replicate-viral-video', ...env })
  const second = installItem({ catalog, id: 'sk-omx-replicate-viral-video', ...env })
  assert.equal(first.already, undefined)
  assert.equal(second.already, true)
  assert.equal(existsSync(join(env.home, 'skills', 'replicate-viral-video', 'SKILL.md')), true)
})

test('installGitBundleAsync serializes concurrent installs from the same git repo and rejects symlinks/unsafe args', async () => {
  const env = roots()
  const repoDir = join(env.home, 'async-fixture-repo')
  try {
    spawnSync('git', ['init', '-b', 'main', repoDir])
    const alphaDir = join(repoDir, 'pack', 'alpha')
    const betaDir = join(repoDir, 'pack', 'beta')
    const evilDir = join(repoDir, 'pack', 'evil')
    mkdirSync(alphaDir, { recursive: true })
    mkdirSync(betaDir, { recursive: true })
    mkdirSync(evilDir, { recursive: true })
    writeFileSync(join(alphaDir, 'SKILL.md'), '---\nname: git-alpha\n---\n\n# Alpha Skill\n')
    writeFileSync(join(betaDir, 'SKILL.md'), '---\nname: git-beta\n---\n\n# Beta Skill\n')
    writeFileSync(join(evilDir, 'SKILL.md'), '---\nname: git-evil\n---\n\n# Evil Skill\n')
    symlinkSync('/etc/hosts', join(evilDir, 'bad-link'))
    spawnSync('git', ['-C', repoDir, 'add', '.'])
    spawnSync('git', ['-C', repoDir, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-m', 'init'])

    const itemA = {
      id: 'sk-git-alpha',
      skill: 'git-alpha',
      title: 'Git Alpha',
      summary: 'alpha',
      source: { type: 'git', repo: 'owner/async-fixture', path: 'pack/alpha', ref: 'main' },
    }
    const itemB = {
      id: 'sk-git-beta',
      skill: 'git-beta',
      title: 'Git Beta',
      summary: 'beta',
      source: { type: 'git', repo: 'owner/async-fixture', path: 'pack/beta', ref: 'main' },
    }
    const evilItem = {
      id: 'sk-git-evil',
      skill: 'git-evil',
      title: 'Git Evil',
      summary: 'evil',
      source: { type: 'git', repo: 'owner/async-fixture', path: 'pack/evil', ref: 'main' },
    }

    await Promise.all([
      installGitBundleAsync(env.home, itemA, { remoteUrl: repoDir }),
      installGitBundleAsync(env.home, itemB, { remoteUrl: repoDir }),
    ])
    assert.match(readFileSync(join(env.home, 'skills', 'git-alpha', 'SKILL.md'), 'utf8'), /Alpha Skill/)
    assert.match(readFileSync(join(env.home, 'skills', 'git-beta', 'SKILL.md'), 'utf8'), /Beta Skill/)

    await assert.rejects(
      installGitBundleAsync(env.home, evilItem, { remoteUrl: repoDir }),
      /symbolic link/,
    )
    assert.equal(existsSync(join(env.home, 'skills', 'git-evil')), false)

    await assert.rejects(
      installGitBundleAsync(env.home, {
        skill: 'bad-flag',
        source: { type: 'git', repo: 'owner/async-fixture', path: '--upload-pack=evil', ref: 'main' },
      }, { remoteUrl: repoDir }),
      /unsafe git path/,
    )
  } finally {
    rmSync(env.home, { recursive: true, force: true })
  }
})

test('installs a git-source skill from a local fixture remote (no network)', () => {
  // 冷数据：自 013fcb898 起目录不再带 git 技能条目，用合成目录覆盖 git 安装路径。
  // GIT_CONFIG_* 环境变量把 github.com/owner/repo 重写到本地裸仓，全程离线。
  const env = roots()
  const repoDir = join(env.home, 'fixture-repo')
  spawnSync('git', ['init', '-b', 'main', repoDir])
  const skillDir = join(repoDir, 'pack', 'git-skill')
  mkdirSync(skillDir, { recursive: true })
  writeFileSync(join(skillDir, 'SKILL.md'), '---\nname: git-skill\n---\n\n# Git Skill Fixture\n')
  spawnSync('git', ['-C', repoDir, 'add', '.'])
  spawnSync('git', ['-C', repoDir, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-m', 'init'])
  const catalog = parseCatalog({
    schema: 1,
    generated_at: 'fixture',
    items: [{
      id: 'sk-git-fixture',
      tab: 'skills',
      kind: 'skill',
      title: 'Git Skill',
      summary: 'fixture',
      category: 'fixture',
      skill: 'git-skill',
      source: { type: 'git', repo: 'owner/git-fixture', path: 'pack/git-skill', ref: 'main' },
    }],
  })
  const prev = {
    count: process.env.GIT_CONFIG_COUNT,
    key0: process.env.GIT_CONFIG_KEY_0,
    val0: process.env.GIT_CONFIG_VALUE_0,
  }
  process.env.GIT_CONFIG_COUNT = '1'
  process.env.GIT_CONFIG_KEY_0 = `url.${repoDir}.insteadOf`
  process.env.GIT_CONFIG_VALUE_0 = 'https://github.com/owner/git-fixture.git'
  try {
    const first = installItem({ catalog, id: 'sk-git-fixture', ...env })
    const second = installItem({ catalog, id: 'sk-git-fixture', ...env })
    assert.equal(first.already, undefined)
    assert.equal(first.source, 'git')
    assert.equal(second.already, true)
    const body = readFileSync(join(env.home, 'skills', 'git-skill', 'SKILL.md'), 'utf8')
    assert.match(body, /Git Skill Fixture/)
  } finally {
    for (const [key, name] of [['count', 'GIT_CONFIG_COUNT'], ['key0', 'GIT_CONFIG_KEY_0'], ['val0', 'GIT_CONFIG_VALUE_0']]) {
      if (prev[key] === undefined) delete process.env[name]
      else process.env[name] = prev[key]
    }
  }
})

test('writes an mcp managed block', () => {
  const env = roots()
  writeFileSync(join(env.profileDir, 'cordis.patch.yml'), '[]\n')
  const catalog = loadCatalog()
  installItem({ catalog, id: 'cn-tencent-docs', ...env })
  const text = readFileSync(join(env.profileDir, 'cordis.patch.yml'), 'utf8')
  assert.match(text, /omnimux-market managed/)
  assert.match(text, /id: esc-mcp-cn-tencent-docs/)
  assert.match(text, /serverName: tencent-docs/)
})

test('spliceManaged is idempotent for the same row', () => {
  const row = formatMcpRow({
    id: 'github-mcp',
    serverName: 'github',
    source: { type: 'mcp', transport: 'stdio', command: 'npx', args: ['-y', 'x'] },
  })
  const once = spliceManaged('[]\n', row)
  const twice = spliceManaged(once, row)
  assert.equal(once, twice)
})

test('spliceManaged idempotency survives id prefix collisions', () => {
  // cn-tencent-docs 是 cn-tencent-docs-oa 的 id 前缀：子串匹配会把
  // "写入 docs 行"误判为"docs 行已存在"而跳过
  const rowOa = formatMcpRow({
    id: 'cn-tencent-docs-oa',
    serverName: 'oa',
    source: { type: 'mcp', transport: 'stdio', command: 'npx', args: ['-y', 'x'] },
  })
  const rowDocs = formatMcpRow({
    id: 'cn-tencent-docs',
    serverName: 'docs',
    source: { type: 'mcp', transport: 'stdio', command: 'npx', args: ['-y', 'x'] },
  })
  const withOa = spliceManaged('[]\n', rowOa)
  const withBoth = spliceManaged(withOa, rowDocs)
  assert.notEqual(withBoth, withOa)
  assert.match(withBoth, /id: esc-mcp-cn-tencent-docs\n/)
  assert.match(withBoth, /id: esc-mcp-cn-tencent-docs-oa/)
  // 同一行重复写入仍然幂等
  assert.equal(spliceManaged(withBoth, rowDocs), withBoth)
  assert.equal(spliceManaged(withBoth, rowOa), withBoth)
})

test('installing a shorter id is not short-circuited by its longer sibling', () => {
  const env = roots()
  writeFileSync(join(env.profileDir, 'cordis.patch.yml'), '[]\n')
  const catalog = loadCatalog()
  installItem({ catalog, id: 'cn-tencent-docs-oa', ...env })
  // docs 不能因 oa 已装（前缀子串误中）被 already 短路
  const docs = installItem({ catalog, id: 'cn-tencent-docs', ...env })
  assert.equal(docs.installed, true)
  assert.equal(docs.already, undefined)
  const text = readFileSync(join(env.profileDir, 'cordis.patch.yml'), 'utf8')
  assert.match(text, /id: esc-mcp-cn-tencent-docs\n/)
  assert.match(text, /id: esc-mcp-cn-tencent-docs-oa/)
  // 各自可独立卸载，互不影响
  removeMcpRow(env.profileDir, { id: 'cn-tencent-docs' })
  const after = readFileSync(join(env.profileDir, 'cordis.patch.yml'), 'utf8')
  assert.doesNotMatch(after, /id: esc-mcp-cn-tencent-docs\n/)
  assert.match(after, /id: esc-mcp-cn-tencent-docs-oa/)
})

test('rejects unknown ids', () => {
  const env = roots()
  assert.throws(() => installItem({ catalog: loadCatalog(), id: 'nope', ...env }), /unknown item/)
})

test('installs bundled social-engagement-team as a full agent pack, not a flat SKILL.md', () => {
  const env = roots()
  const catalog = loadCatalog()
  const result = installItem({ catalog, id: 'exp-social-engagement-team', ...env })
  assert.equal(result.installed, true)
  assert.equal(result.source, 'bundled')
  const pack = join(env.home, 'skills', 'social-engagement-team')
  assert.equal(existsSync(join(pack, 'SKILL.md')), true)
  assert.equal(existsSync(join(pack, '.codebuddy-plugin', 'plugin.json')), true)
  assert.equal(existsSync(join(pack, 'agents', 'social-engagement-team-lead.md')), true)
  assert.equal(existsSync(join(pack, 'agents', 'interaction-automator.md')), true)
  assert.equal(existsSync(join(pack, 'agents', 'ai-comment-specialist.md')), true)
  assert.equal(existsSync(join(pack, 'agents', 'signal-miner.md')), true)
  assert.equal(existsSync(join(pack, 'agents', 'brand-monitor.md')), true)
  const plugin = JSON.parse(readFileSync(join(pack, '.codebuddy-plugin', 'plugin.json'), 'utf8'))
  assert.equal(plugin.expertType, 'team')
  assert.equal(plugin.agentName, 'social-engagement-team-lead')
  assert.deepEqual(plugin.teamInfo.memberAgents, [
    'interaction-automator',
    'ai-comment-specialist',
    'signal-miner',
    'brand-monitor',
  ])
  const lead = readFileSync(join(pack, 'SKILL.md'), 'utf8')
  assert.match(lead, /社媒互动增长专家团 - 主理人/)
  assert.match(lead, /interaction-automator/)
  assert.equal(existsSync(join(env.home, 'skills', 'social-engagement-ops', 'SKILL.md')), true)
  assert.equal(existsSync(join(env.home, 'skills', 'social-engagement-ops', 'references', 'ai-comment-strategy.md')), true)
  const again = installItem({ catalog, id: 'exp-social-engagement-team', ...env })
  assert.equal(again.already, true)
})

test('installs bundled social-content-team as a full multimodal agent pack', () => {
  const env = roots()
  const catalog = loadCatalog()
  const result = installItem({ catalog, id: 'exp-social-content-team', ...env })
  assert.equal(result.installed, true)
  assert.equal(result.source, 'bundled')
  const pack = join(env.home, 'skills', 'social-content-team')
  assert.equal(existsSync(join(pack, 'SKILL.md')), true)
  assert.equal(existsSync(join(pack, '.codebuddy-plugin', 'plugin.json')), true)
  assert.equal(existsSync(join(pack, 'agents', 'social-content-team-lead.md')), true)
  assert.equal(existsSync(join(pack, 'agents', 'content-copywriter.md')), true)
  assert.equal(existsSync(join(pack, 'agents', 'speech-agent.md')), true)
  assert.equal(existsSync(join(pack, 'agents', 'image-agent.md')), true)
  assert.equal(existsSync(join(pack, 'agents', 'video-agent.md')), true)
  assert.equal(existsSync(join(pack, 'agents', 'music-agent.md')), true)
  assert.equal(existsSync(join(pack, 'agents', 'editing-agent.md')), true)
  assert.equal(existsSync(join(pack, 'contracts', 'anti-loop.md')), true)
  assert.equal(existsSync(join(pack, 'contracts', 'character-ref-guard.md')), true)
  assert.equal(existsSync(join(pack, 'contracts', 'editing-defaults.md')), true)
  assert.equal(existsSync(join(pack, 'contracts', 'canvas-discipline.md')), true)
  assert.equal(existsSync(join(pack, 'contracts', 'output-format.md')), true)
  const plugin = JSON.parse(readFileSync(join(pack, '.codebuddy-plugin', 'plugin.json'), 'utf8'))
  assert.equal(plugin.expertType, 'team')
  assert.equal(plugin.agentName, 'social-content-team-lead')
  assert.deepEqual(plugin.teamInfo.memberAgents, [
    'content-copywriter',
    'speech-agent',
    'image-agent',
    'video-agent',
    'music-agent',
    'editing-agent',
  ])
  const lead = readFileSync(join(pack, 'SKILL.md'), 'utf8')
  assert.match(lead, /社媒多模态内容创作工坊 - 主理人/)
  assert.match(lead, /content-copywriter/)
  assert.match(lead, /editing-agent/)
})

/**
 * 只解析「## 专属绑定技能」小节里的表格行（以 | ` 开头的行），
 * 避免把"严禁越界调用 xxx"的说明文字误判为已绑定技能。
 * @param {string} md
 */
function boundSkills(md) {
  const section = md.split('## 专属绑定技能（Scoped Skills）')[1]?.split('\n## ')[0] ?? ''
  return [...section.matchAll(/^\|\s*`([^`]+)`/gm)].map((m) => m[1])
}

test('subagents bind only their own scoped skills, never the whole catalog', () => {
  const env = roots()
  const catalog = loadCatalog()
  installItem({ catalog, id: 'exp-social-content-team', ...env })
  const pack = join(env.home, 'skills', 'social-content-team')

  const copywriter = readFileSync(join(pack, 'agents', 'content-copywriter.md'), 'utf8')
  const copyBound = boundSkills(copywriter)

  // 文案专员：只绑文案三件套
  assert.deepEqual(copyBound.sort(), ['ad-creative', 'content-strategy', 'social-caption'])
  assert.match(copywriter, /越界调用视觉分镜类技能/)
})

test('installs a local WorkBuddy expert pack without git clone', () => {
  const env = roots()
  const catalog = loadCatalog()
  const result = installItem({ catalog, id: 'exp-ad-creative-strategist', ...env })
  assert.equal(result.installed, true)
  assert.equal(existsSync(join(env.home, 'skills', 'ad-creative-strategist', 'SKILL.md')), true)
  assert.equal(existsSync(join(env.home, 'skills', 'ad-creative-strategist', 'agents', 'ad-creative-strategist.md')), true)
})

test('removeMcpRow keeps other managed rows, the marker pair, and user content', () => {
  const env = roots()
  // 用户手编段（非托管 insert）
  writeFileSync(join(env.profileDir, 'cordis.patch.yml'),
    '- insert:\n    - id: my-local-plugin\n      name: my-local-plugin\n')
  const catalog = loadCatalog()
  installItem({ catalog, id: 'cn-tencent-docs', ...env })
  installItem({ catalog, id: 'cn-notion', ...env })
  const patch = join(env.profileDir, 'cordis.patch.yml')
  assert.match(readFileSync(patch, 'utf8'), /id: esc-mcp-cn-tencent-docs/)
  assert.match(readFileSync(patch, 'utf8'), /id: esc-mcp-cn-notion/)
  // 卸载其中一个：另一行保留，标记对保留，用户段原样
  removeMcpRow(env.profileDir, { id: 'cn-tencent-docs' })
  const once = readFileSync(patch, 'utf8')
  assert.doesNotMatch(once, /esc-mcp-cn-tencent-docs/)
  assert.match(once, /id: esc-mcp-cn-notion/)
  assert.match(once, /omnimux-market managed/)
  assert.match(once, /id: my-local-plugin/)
  assert.match(once, /name: my-local-plugin/)
})

test('removeMcpRow drops the marker pair and orphan insert header once the managed section is empty', () => {
  const env = roots()
  // 用户手编段 + catalogInstall 写入的托管段
  const initial = '- insert:\n    - id: my-local-plugin\n      name: my-local-plugin\n'
  writeFileSync(join(env.profileDir, 'cordis.patch.yml'), initial)
  const catalog = loadCatalog()
  installItem({ catalog, id: 'cn-tencent-docs', ...env })
  const patch = join(env.profileDir, 'cordis.patch.yml')
  removeMcpRow(env.profileDir, { id: 'cn-tencent-docs' })
  const once = readFileSync(patch, 'utf8')
  // esc-mcp 行消失、标记对与孤立 `- insert:` 行头删除、用户手编段原样：逐字节回到初始内容
  assert.doesNotMatch(once, /esc-mcp-/)
  assert.doesNotMatch(once, /omnimux-market managed/)
  assert.equal(once, initial)
  // 再次调用幂等：文件逐字节不变
  removeMcpRow(env.profileDir, { id: 'cn-tencent-docs' })
  assert.equal(readFileSync(patch, 'utf8'), once)
  // 文件里不存在的 id 也幂等
  removeMcpRow(env.profileDir, { id: 'cn-notion' })
  assert.equal(readFileSync(patch, 'utf8'), once)
})

test('uninstalling every installed connector restores the patch byte-for-byte', () => {
  const env = roots()
  const initial = '- insert:\n    - id: my-local-plugin\n      name: my-local-plugin\n'
  writeFileSync(join(env.profileDir, 'cordis.patch.yml'), initial)
  const catalog = loadCatalog()
  installItem({ catalog, id: 'cn-tencent-docs', ...env })
  installItem({ catalog, id: 'cn-notion', ...env })
  const patch = join(env.profileDir, 'cordis.patch.yml')
  const installed = readFileSync(patch, 'utf8')
  assert.match(installed, /id: esc-mcp-cn-tencent-docs/)
  assert.match(installed, /id: esc-mcp-cn-notion/)
  removeMcpRow(env.profileDir, { id: 'cn-tencent-docs' })
  // 删一个：另一个还在，标记对还在
  const partial = readFileSync(patch, 'utf8')
  assert.doesNotMatch(partial, /esc-mcp-cn-tencent-docs/)
  assert.match(partial, /id: esc-mcp-cn-notion/)
  assert.match(partial, /omnimux-market managed/)
  removeMcpRow(env.profileDir, { id: 'cn-notion' })
  // 删空：与初始内容逐字节一致
  assert.equal(readFileSync(patch, 'utf8'), initial)
})

test('reinstalling after a full uninstall does not accumulate insert headers', () => {
  const env = roots()
  writeFileSync(join(env.profileDir, 'cordis.patch.yml'), '[]\n')
  const catalog = loadCatalog()
  const patch = join(env.profileDir, 'cordis.patch.yml')
  installItem({ catalog, id: 'cn-tencent-docs', ...env })
  removeMcpRow(env.profileDir, { id: 'cn-tencent-docs' })
  // 空文件场景还原为 spliceManaged 的默认空形态
  assert.equal(readFileSync(patch, 'utf8'), '[]\n')
  installItem({ catalog, id: 'cn-tencent-docs', ...env })
  // 再装回来：`- insert:` 行头只有一个，无累积
  const reinstalled = readFileSync(patch, 'utf8')
  assert.equal((reinstalled.match(/^- insert:$/gm) || []).length, 1)
  assert.match(reinstalled, /id: esc-mcp-cn-tencent-docs/)
  removeMcpRow(env.profileDir, { id: 'cn-tencent-docs' })
  assert.equal(readFileSync(patch, 'utf8'), '[]\n')
})

test('withConnectorPatchLock serializes concurrent MCP writes', async () => {
  const env = roots()
  writeFileSync(join(env.profileDir, 'cordis.patch.yml'), '[]\n')
  const catalog = loadCatalog()
  await Promise.all([
    withConnectorPatchLock(async () => installItem({ catalog, id: 'cn-tencent-docs', ...env })),
    withConnectorPatchLock(async () => installItem({ catalog, id: 'cn-notion', ...env })),
  ])
  const text = readFileSync(join(env.profileDir, 'cordis.patch.yml'), 'utf8')
  assert.match(text, /id: esc-mcp-cn-tencent-docs/)
  assert.match(text, /id: esc-mcp-cn-notion/)
  assert.equal((text.match(/^# --- omnimux-market managed ---$/gm) || []).length, 1)
})

test('removeMcpRow is a no-op without a patch file or without the managed block', () => {
  const env = roots()
  // 文件不存在：无操作、不创建文件
  removeMcpRow(env.profileDir, { id: 'cn-tencent-docs' })
  assert.equal(existsSync(join(env.profileDir, 'cordis.patch.yml')), false)
  // 只有用户段、没有托管标记对：一个字节都不能动
  const userOnly = '- insert:\n    - id: my-local-plugin\n      name: my-local-plugin\n'
  writeFileSync(join(env.profileDir, 'cordis.patch.yml'), userOnly)
  removeMcpRow(env.profileDir, { id: 'cn-tencent-docs' })
  assert.equal(readFileSync(join(env.profileDir, 'cordis.patch.yml'), 'utf8'), userOnly)
})

test('plugin-source skills read SKILL.md from owning plugin without copying into $DSH_HOME/skills, and missing plugin fails explicitly', () => {
  const env = roots()
  const catalog = parseCatalog({
    schema: 1,
    generated_at: 'fixture',
    items: [
      {
        id: 'sk-plug-market',
        tab: 'skills',
        kind: 'skill',
        title: 'Market SOP',
        summary: 'SOP',
        category: 'scene-research',
        skill: 'omnimux-ecom-market-research',
        source: { type: 'plugin', plugin: 'omnimux-market', path: 'skills/omnimux-ecom-market-research' },
      },
      {
        id: 'sk-plug-clip',
        tab: 'skills',
        kind: 'skill',
        title: 'Clip Craft',
        summary: 'Clip',
        category: 'scene-tools',
        skill: 'clip-craft',
        source: { type: 'plugin', plugin: 'omnimux-clip', path: 'skills/clip-craft' },
      },
      {
        id: 'sk-plug-missing',
        tab: 'skills',
        kind: 'skill',
        title: 'Missing',
        summary: 'Missing',
        category: 'scene-tools',
        skill: 'ghost-skill',
        source: { type: 'plugin', plugin: 'omnimux-clip', path: 'skills/ghost-skill' },
      },
    ],
  })

  const resMarket = installItem({ catalog, id: 'sk-plug-market', ...env })
  assert.equal(resMarket.installed, true)
  assert.equal(resMarket.source, 'plugin')
  assert.equal(existsSync(join(env.home, 'skills', 'omnimux-ecom-market-research', 'SKILL.md')), false)

  const mdMarket = readCatalogSkillMarkdown(catalog.items[0], env)
  assert.match(mdMarket, /analyze_market\.py/)

  const resClip = installItem({ catalog, id: 'sk-plug-clip', ...env })
  assert.equal(resClip.installed, true)
  assert.equal(resClip.source, 'plugin')
  const mdClip = readCatalogSkillMarkdown(catalog.items[1], env)
  assert.match(mdClip, /clip-craft/)

  assert.throws(() => installItem({ catalog, id: 'sk-plug-missing', ...env }), /plugin skill missing/)
  assert.equal(readCatalogSkillMarkdown(catalog.items[2], env), '')
})

test('installs root-path (.) git skill repo sync/async, skips .git/.DS_Store, rejects symlinks, and switches cache modes', async () => {
  const env = roots()
  const repoDir = join(env.home, 'root-fixture-repo')
  const evilRepoDir = join(env.home, 'root-evil-repo')
  const prev = {
    count: process.env.GIT_CONFIG_COUNT,
    key0: process.env.GIT_CONFIG_KEY_0,
    val0: process.env.GIT_CONFIG_VALUE_0,
  }
  try {
    // 1. 构建带根目录 SKILL.md、子目录与额外子技能的仓库，支持 root (.) 与 subpath 混合切换
    spawnSync('git', ['init', '-b', 'master', repoDir])
    mkdirSync(join(repoDir, 'references'), { recursive: true })
    mkdirSync(join(repoDir, 'scripts'), { recursive: true })
    mkdirSync(join(repoDir, 'sub', 'extra'), { recursive: true })
    writeFileSync(join(repoDir, 'SKILL.md'), '---\nname: root-skill\n---\n\n# Root Skill Body\n')
    writeFileSync(join(repoDir, 'references', 'guide.md'), '# Root Reference\n')
    writeFileSync(join(repoDir, 'scripts', 'run.mjs'), 'console.log("ok")\n')
    writeFileSync(join(repoDir, '.DS_Store'), 'junk-finder-cache')
    writeFileSync(join(repoDir, 'sub', 'extra', 'SKILL.md'), '---\nname: extra-sub\n---\n\n# Extra Sub Skill\n')
    spawnSync('git', ['-C', repoDir, 'add', '-f', '.'])
    spawnSync('git', ['-C', repoDir, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-m', 'init'])

    // 2. 构建深层 references/ 内含符号链接的恶意根目录仓库
    spawnSync('git', ['init', '-b', 'main', evilRepoDir])
    mkdirSync(join(evilRepoDir, 'references'), { recursive: true })
    writeFileSync(join(evilRepoDir, 'SKILL.md'), '---\nname: root-evil\n---\n\n# Evil\n')
    symlinkSync('/etc/hosts', join(evilRepoDir, 'references', 'leak'))
    spawnSync('git', ['-C', evilRepoDir, 'add', '.'])
    spawnSync('git', ['-C', evilRepoDir, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-m', 'evil'])

    const catalog = parseCatalog({
      schema: 1,
      generated_at: 'fixture',
      items: [
        {
          id: 'sk-root-sync',
          tab: 'skills',
          kind: 'skill',
          title: 'Root Sync',
          summary: 'root sync',
          category: 'other',
          skill: 'root-sync',
          source: { type: 'git', repo: 'owner/root-fixture', path: '.', ref: 'master' },
        },
        {
          id: 'sk-root-sub',
          tab: 'skills',
          kind: 'skill',
          title: 'Root Sub',
          summary: 'root sub',
          category: 'other',
          skill: 'root-sub',
          source: { type: 'git', repo: 'owner/root-fixture', path: 'sub/extra', ref: 'master' },
        },
        {
          id: 'sk-root-back',
          tab: 'skills',
          kind: 'skill',
          title: 'Root Back',
          summary: 'root back',
          category: 'other',
          skill: 'root-back',
          source: { type: 'git', repo: 'owner/root-fixture', path: '.', ref: 'master' },
        },
      ],
    })

    process.env.GIT_CONFIG_COUNT = '1'
    process.env.GIT_CONFIG_KEY_0 = `url.${repoDir}.insteadOf`
    process.env.GIT_CONFIG_VALUE_0 = 'https://github.com/owner/root-fixture.git'

    // 同步路径安装 root (.)，校验 SKILL.md、子目录、以及 .git / .DS_Store 被过滤
    const syncRes = installItem({ catalog, id: 'sk-root-sync', ...env })
    assert.equal(syncRes.installed, true)
    assert.equal(syncRes.source, 'git')
    const syncDest = join(env.home, 'skills', 'root-sync')
    assert.match(readFileSync(join(syncDest, 'SKILL.md'), 'utf8'), /Root Skill Body/)
    assert.match(readFileSync(join(syncDest, 'references', 'guide.md'), 'utf8'), /Root Reference/)
    assert.match(readFileSync(join(syncDest, 'scripts', 'run.mjs'), 'utf8'), /ok/)
    assert.equal(existsSync(join(syncDest, '.git')), false)
    assert.equal(existsSync(join(syncDest, '.DS_Store')), false)
    assert.match(readCatalogSkillMarkdown(catalog.items[0], env), /Root Skill Body/)

    // 同一缓存切换到子目录稀疏模式，再切回根目录异步模式
    await installGitBundleAsync(env.home, catalog.items[1], { remoteUrl: repoDir })
    assert.match(readFileSync(join(env.home, 'skills', 'root-sub', 'SKILL.md'), 'utf8'), /Extra Sub Skill/)

    await installGitBundleAsync(env.home, catalog.items[2], { remoteUrl: repoDir })
    const backDest = join(env.home, 'skills', 'root-back')
    assert.match(readFileSync(join(backDest, 'SKILL.md'), 'utf8'), /Root Skill Body/)
    assert.match(readFileSync(join(backDest, 'references', 'guide.md'), 'utf8'), /Root Reference/)
    assert.equal(existsSync(join(backDest, '.git')), false)
    assert.equal(existsSync(join(backDest, '.DS_Store')), false)

    // 拒绝含深层符号链接的根目录仓，且不留残留目录
    await assert.rejects(
      installGitBundleAsync(env.home, {
        id: 'sk-root-evil',
        skill: 'root-evil',
        title: 'Root Evil',
        summary: 'evil',
        source: { type: 'git', repo: 'owner/root-evil', path: '.', ref: 'main' },
      }, { remoteUrl: evilRepoDir }),
      /symbolic link/,
    )
    assert.equal(existsSync(join(env.home, 'skills', 'root-evil')), false)
  } finally {
    if (prev.count === undefined) delete process.env.GIT_CONFIG_COUNT
    else process.env.GIT_CONFIG_COUNT = prev.count
    if (prev.key0 === undefined) delete process.env.GIT_CONFIG_KEY_0
    else process.env.GIT_CONFIG_KEY_0 = prev.key0
    if (prev.val0 === undefined) delete process.env.GIT_CONFIG_VALUE_0
    else process.env.GIT_CONFIG_VALUE_0 = prev.val0
    rmSync(env.home, { recursive: true, force: true })
  }
})
