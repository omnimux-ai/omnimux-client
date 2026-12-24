/**
 * worktree.sh 的主检出洁净度必须与物化门禁 sync-main.sh 同一口径：
 * 子模块指针漂移、demo/证据草稿不阻塞收尾；会进入插件产物的未跟踪源码必须提前拦截。
 * 同时守护「只有 worktree.sh 的裸拷贝」时的同口径兜底，避免两处判定再次漂移。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync, execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { mockCleanupPr } from './test-fixtures/worktree-merged-pr.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function createFixture(t, { withContract }) {
  const fixture = mkdtempSync(join(tmpdir(), 'omnimux-primary-clean-'))
  t.after(() => rmSync(fixture, { recursive: true, force: true }))
  const repo = join(fixture, 'repo')
  const remote = join(fixture, 'origin.git')
  const bin = join(fixture, 'bin')
  mkdirSync(repo)
  mkdirSync(bin)
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  const gitAt = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

  git('init', '--bare', '-b', 'main', remote)
  git('init', '-b', 'main')
  git('config', 'user.name', 'delivery-test')
  git('config', 'user.email', 'delivery@example.test')

  mkdirSync(join(repo, 'scripts'))
  copyFileSync(join(root, 'scripts/worktree.sh'), join(repo, 'scripts/worktree.sh'))
  if (withContract) copyFileSync(join(root, 'scripts/sync-main.sh'), join(repo, 'scripts/sync-main.sh'))
  writeFileSync(join(repo, '.gitignore'), '.worktrees/\n')
  writeFileSync(join(repo, 'scripts/sync-to-app.sh'), '#!/bin/sh\necho "SYNC_CALLED: $*" >> sync_receipt.txt\n', { mode: 0o755 })
  git('add', '.')
  git('commit', '-m', 'seed')
  git('config', `url.${remote}.insteadOf`, 'https://github.com/example/fixture.git')
  git('remote', 'add', 'origin', 'https://github.com/example/fixture.git')
  git('push', '-u', 'origin', 'HEAD')

  const addSubmoduleDrift = () => {
    const subsrc = join(fixture, 'subsrc')
    mkdirSync(subsrc)
    gitAt(subsrc, 'init', '-b', 'main')
    gitAt(subsrc, 'config', 'user.name', 'sub-fixture')
    gitAt(subsrc, 'config', 'user.email', 'sub@example.test')
    writeFileSync(join(subsrc, 'README.md'), 'v1\n')
    gitAt(subsrc, 'add', '.')
    gitAt(subsrc, 'commit', '-m', 'sub v1')
    git('-c', 'protocol.file.allow=always', 'submodule', 'add', subsrc, 'app/deepseek-harness')
    git('commit', '-m', 'add submodule')
    git('push', 'origin', 'HEAD')
    const subdir = join(repo, 'app/deepseek-harness')
    gitAt(subdir, 'config', 'user.name', 'sub-fixture')
    gitAt(subdir, 'config', 'user.email', 'sub@example.test')
    writeFileSync(join(subdir, 'README.md'), 'v2\n')
    gitAt(subdir, 'add', 'README.md')
    gitAt(subdir, '-c', 'commit.gpgsign=false', 'commit', '-m', 'sub v2')
    assert.match(git('status', '--porcelain'), /M app\/deepseek-harness/)
  }

  const addDrafts = () => {
    for (const draft of ['ui-demo/preview.png', 'plugins/docs/evidence/dev-smoke-report.json', 'plugins/.agent-reports/task/notes.md']) {
      mkdirSync(dirname(join(repo, draft)), { recursive: true })
      writeFileSync(join(repo, draft), 'draft\n')
    }
  }

  const mergeFeature = (name = 'plugin-feature', files = { 'plugins/omnimux-workflow/src/index.ts': 'export const workflow = 1\n' }) => {
    const worktree = join(repo, `.worktrees/${name}`)
    git('-c', 'protocol.file.allow=always', 'worktree', 'add', '-b', `agent/${name}`, worktree)
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(worktree, path)), { recursive: true })
      writeFileSync(join(worktree, path), content)
    }
    git('-C', worktree, 'add', '.')
    git('-C', worktree, 'commit', '-m', 'feat: fixture')
    const head = git('-C', worktree, 'rev-parse', 'HEAD')
    git('push', '--set-upstream', 'origin', `agent/${name}`)
    execFileSync('git', ['--git-dir', remote, 'update-ref', 'refs/heads/main', head], { encoding: 'utf8' })
    writeFileSync(
      join(bin, 'gh'),
      `#!/bin/sh\ncase "$*" in\n  *'--json state -q .state'*) echo 'MERGED' ;;\n  *) printf 'MERGED\\tagent/${name}\\t${head}\\tmain\\t${head}\\n' ;;\nesac\n`,
      { mode: 0o755 },
    )
    return { worktree, head }
  }

  const ship = (name, pr, bashPath = 'bash') => spawnSync(bashPath, ['scripts/worktree.sh', 'ship', name, '--pr', pr], {
    cwd: repo,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      OMNIMUX_DEV_SNAPSHOT: join(fixture, 'absent-dev'),
      OMNIMUX_SAG_INDEX: '0',
    },
  })

  return { fixture, repo, remote, bin, git, gitAt, addSubmoduleDrift, addDrafts, mergeFeature, ship }
}

test('ship tolerates primary submodule drift and evidence drafts when the contract is present', (t) => {
  const f = createFixture(t, { withContract: true })
  f.addSubmoduleDrift()
  f.addDrafts()
  f.mergeFeature('plugin-feature')

  const result = f.ship('plugin-feature', '9101')
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  assert.ok(existsSync(join(f.repo, 'sync_receipt.txt')), 'submodule drift must not skip automatic materialization')
})

test('ship refuses untracked plugin sources before any materialization', (t) => {
  const f = createFixture(t, { withContract: true })
  const { worktree } = f.mergeFeature('plugin-feature', { 'feature.txt': 'merged\n' })
  mkdirSync(join(f.repo, 'plugins/plugins/omnimux'), { recursive: true })
  writeFileSync(join(f.repo, 'plugins/plugins/omnimux/stray.js'), 'export const stray = 1\n')

  const result = f.ship('plugin-feature', '9102')
  assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`)
  assert.match(result.stderr, /primary checkout is not clean for materialization/)
  assert.match(result.stderr, /stray\.js/)
  assert.equal(existsSync(join(f.repo, 'sync_receipt.txt')), false, 'must not materialize from a blocked primary checkout')
  assert.ok(existsSync(join(worktree, 'feature.txt')), 'retain the task worktree when the primary checkout blocks delivery')
})

test('fallback allow-list literal matches the sync-main contract', () => {
  const pattern = /OMNIMUX_PRIMARY_ALLOWED_UNTRACKED_RE='([^']+)'/
  const contract = readFileSync(join(root, 'scripts/sync-main.sh'), 'utf8').match(pattern)?.[1]
  const consumer = readFileSync(join(root, 'scripts/worktree.sh'), 'utf8').match(pattern)?.[1]
  assert.ok(contract, 'sync-main.sh must declare the allow-list literal')
  assert.equal(consumer, contract, 'worktree.sh fallback must not drift from the contract')
})

test('remove cleans the worktree and reports why materialization was skipped', (t) => {
  const f = createFixture(t, { withContract: true })
  const { worktree } = f.mergeFeature('plugin-feature')
  mkdirSync(join(f.repo, 'plugins/plugins/omnimux'), { recursive: true })
  writeFileSync(join(f.repo, 'plugins/plugins/omnimux/stray.js'), 'export const stray = 1\n')

  const result = spawnSync('bash', ['scripts/worktree.sh', 'remove', 'plugin-feature', '--pr', '9105'], {
    cwd: f.repo,
    encoding: 'utf8',
    env: { ...process.env, PATH: `${f.bin}:${process.env.PATH}`, OMNIMUX_DEV_SNAPSHOT: join(f.fixture, 'absent-dev'), OMNIMUX_SAG_INDEX: '0' },
  })
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  assert.equal(existsSync(worktree), false, 'remove must still clean the merged worktree')
  assert.equal(existsSync(join(f.repo, 'sync_receipt.txt')), false, 'blocked primary checkout must not materialize')
  assert.match(result.stdout, /跳过自动物化/)
  assert.match(result.stderr, /stray\.js/)
})

test('bare worktree.sh copies keep the same allow-list without sync-main.sh', (t) => {
  const f = createFixture(t, { withContract: false })
  f.addSubmoduleDrift()
  f.addDrafts()
  f.mergeFeature('plugin-feature')

  const result = f.ship('plugin-feature', '9103')
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  assert.ok(existsSync(join(f.repo, 'sync_receipt.txt')), 'fallback must keep the shared allow-list for submodule drift')
})

test('bare worktree.sh copies still refuse untracked plugin sources', (t) => {
  const f = createFixture(t, { withContract: false })
  f.mergeFeature('plugin-feature', { 'feature.txt': 'merged\n' })
  mkdirSync(join(f.repo, 'plugins/plugins/omnimux'), { recursive: true })
  writeFileSync(join(f.repo, 'plugins/plugins/omnimux/stray.js'), 'export const stray = 1\n')

  const result = f.ship('plugin-feature', '9104')
  assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`)
  assert.match(result.stderr, /stray\.js/)
})

test('ship derives plugin names from the monorepo plugins/plugins/<name> layout', (t) => {
  const f = createFixture(t, { withContract: true })
  f.mergeFeature('plugin-feature', {
    'plugins/plugins/omnimux-workflow/package.json': '{"name":"omnimux-workflow"}\n',
    'plugins/plugins/omnimux-workflow/src/index.ts': 'export const workflow = 1\n',
  })

  const result = f.ship('plugin-feature', '9201')
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  assert.equal(readFileSync(join(f.repo, 'sync_receipt.txt'), 'utf8').trim(), 'SYNC_CALLED: omnimux-workflow')
})

test('ship runs a full sync for workspace and shared package changes', (t) => {
  const cases = [
    { files: { 'plugins/package.json': '{"name":"omnimux-plugins"}\n' }, label: 'workspace package.json' },
    { files: { 'plugins/packages/dsh-ui-kit/src/index.js': 'export const kit = 1\n' }, label: 'shared ui kit' },
  ]
  for (const { files, label } of cases) {
    const f = createFixture(t, { withContract: true })
    f.mergeFeature('plugin-feature', files)
    const result = f.ship('plugin-feature', '9202')
    assert.equal(result.status, 0, `${label}: ${result.stdout}\n${result.stderr}`)
    assert.match(result.stdout, /共享依赖改动需要完整同步/, label)
    assert.equal(readFileSync(join(f.repo, 'sync_receipt.txt'), 'utf8').trim(), 'SYNC_CALLED:', `${label} must run a full sync without plugin arguments`)
  }
})

test('ship runs full sync and then the named plugins for mixed workspace changes', (t) => {
  const f = createFixture(t, { withContract: true })
  f.mergeFeature('plugin-feature', {
    'plugins/package.json': '{"name":"omnimux-plugins"}\n',
    'plugins/plugins/omnimux-browser/package.json': '{"name":"omnimux-browser"}\n',
    'plugins/plugins/omnimux-browser/src/index.ts': 'export const browser = 1\n',
  })

  const result = f.ship('plugin-feature', '9301')
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  assert.deepEqual(readFileSync(join(f.repo, 'sync_receipt.txt'), 'utf8').trim().split('\n').map(line => line.trim()), [
    'SYNC_CALLED:',
    'SYNC_CALLED: omnimux-browser',
  ], 'workspace sync must be followed by the named plugin sync')
})

test('ship ignores plugin-workspace directories that are not plugin packages', (t) => {
  const f = createFixture(t, { withContract: true })
  f.mergeFeature('plugin-feature', { 'plugins/.agents/skills/demo/SKILL.md': '# demo\n' })

  const result = f.ship('plugin-feature', '9302')
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  assert.match(result.stdout, /无需物化/)
  assert.equal(existsSync(join(f.repo, 'sync_receipt.txt')), false)
})

test('workspace-only ship survives bash 3.2 with an empty changed-plugin list', (t) => {
  const f = createFixture(t, { withContract: true })
  f.mergeFeature('plugin-feature', {
    'plugins/package.json': '{"name":"omnimux-plugins"}\n',
    'scripts/dev-smoke.mjs': 'process.exit(0)\n',
  })

  const result = f.ship('plugin-feature', '9303', '/bin/bash')
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  assert.doesNotMatch(result.stderr, /unbound variable/)
  assert.match(result.stdout, /完整同步已完成/)
})

test('mixed sync distinguishes a named-plugin failure from a full-sync failure', (t) => {
  const f = createFixture(t, { withContract: true })
  f.mergeFeature('plugin-feature', {
    'plugins/package.json': '{"name":"omnimux-plugins"}\n',
    'plugins/plugins/omnimux-browser/package.json': '{"name":"omnimux-browser"}\n',
    'plugins/plugins/omnimux-browser/src/index.ts': 'export const browser = 1\n',
    'scripts/sync-to-app.sh': '#!/bin/sh\nif [ "$#" -eq 0 ]; then echo "SYNC_CALLED:" >> sync_receipt.txt; exit 0; fi\necho "SYNC_FAILED: $*" >> sync_receipt.txt; exit 1\n',
  })

  const result = f.ship('plugin-feature', '9304')
  assert.equal(result.status, 3, `${result.stdout}\n${result.stderr}`)
  assert.match(result.stdout, /完整同步成功，但本次插件 \[omnimux-browser\] 安装失败/)
  assert.doesNotMatch(result.stdout, /完整同步失败/)
})

const cleanupBranch = 'agent/squashed-feature'

function squashedCleanupFixture(t, scenario) {
  const f = createFixture(t, { withContract: false })
  const { fixture, repo, bin, git } = f
  const filename = 'shared.txt'
  const original = Array.from({ length: 24 }, (_, index) => `line ${index}\n`)
  writeFileSync(join(repo, filename), original.join(''))
  git('add', filename)
  if (scenario === 'sparse checkout') {
    mkdirSync(join(repo, 'excluded'))
    writeFileSync(join(repo, 'excluded', 'tracked.txt'), 'outside the sparse checkout\n')
    git('add', 'excluded/tracked.txt')
  }
  if (scenario === 'omitted gitlink') {
    git('update-index', '--add', '--cacheinfo', `160000,${git('rev-parse', 'HEAD')},vendor`)
    git('config', 'diff.ignoreSubmodules', 'all')
  }
  git('commit', '-m', 'shared base')
  git('push', 'origin', 'main')
  const base = git('rev-parse', 'HEAD')
  const worktree = join(repo, '.worktrees/squashed-feature')
  git('worktree', 'add', '-b', cleanupBranch, worktree)
  const taskLines = original.slice()
  taskLines[2] = 'this PR edited line 2\n'
  writeFileSync(join(worktree, filename), taskLines.join(''))
  git('-C', worktree, 'add', filename)
  if (scenario === 'omitted gitlink') git('-C', worktree, 'update-index', '--cacheinfo', `160000,${base},vendor`)
  git('-C', worktree, 'commit', '-m', 'task PR head')
  git('-C', worktree, 'push', '-u', 'origin', cleanupBranch)
  const head = git('-C', worktree, 'rev-parse', 'HEAD')

  const mainLines = original.slice()
  mainLines[20] = 'parallel PR edited line 20\n'
  if (scenario === 'conflicting replay') mainLines[2] = 'parallel PR also edited line 2\n'
  writeFileSync(join(repo, filename), mainLines.join(''))
  git('add', filename)
  git('commit', '-m', 'parallel PR landed')
  const parallelCommit = git('rev-parse', 'HEAD')
  writeFileSync(join(repo, 'parallel.txt'), 'second parallel PR\n')
  git('add', 'parallel.txt')
  git('commit', '-m', 'second parallel PR landed')
  const secondParallelCommit = git('rev-parse', 'HEAD')
  const mergedLines = mainLines.slice()
  mergedLines[2] = taskLines[2]
  if (scenario === 'wrong landed patch' || scenario === 'locally replaced landing') {
    mergedLines[2] = 'actual landing omitted the task change\n'
  }
  writeFileSync(join(repo, filename), mergedLines.join(''))
  git('add', filename)
  git('commit', '-m', 'squashed task PR')
  const merge = git('rev-parse', 'HEAD')
  if (scenario === 'merge only on a side parent' || scenario === 'locally grafted first parent') {
    const sideTarget = join(repo, '.worktrees/side-target')
    git('worktree', 'add', '-b', 'agent/side-target', sideTarget, base)
    git('-C', sideTarget, 'merge', '--no-ff', '--no-edit', '--strategy=ours', merge)
    git('-C', sideTarget, 'push', 'origin', 'HEAD:main')
    if (scenario === 'locally grafted first parent') {
      const tip = git('-C', sideTarget, 'rev-parse', 'HEAD')
      const graftFile = git('rev-parse', '--path-format=absolute', '--git-path', 'info/grafts')
      mkdirSync(dirname(graftFile), { recursive: true })
      writeFileSync(graftFile, `${tip} ${merge} ${base}\n`)
      assert.equal(git('rev-parse', `${tip}^1`), merge)
    }
  } else if (scenario !== 'merge absent from remote target') {
    git('push', 'origin', 'main')
  }
  if (scenario === 'locally replaced landing') {
    const expectedTree = git('merge-tree', '--write-tree', secondParallelCommit, head)
    const localReplacement = git('commit-tree', expectedTree, '-p', secondParallelCommit, '-m', 'local replacement')
    git('replace', merge, localReplacement)
  }
  if (scenario === 'valid SSH remote' || scenario === 'valid SSH over 443') {
    const sshUrl = scenario === 'valid SSH over 443'
      ? 'ssh://git@ssh.github.com:443/example/fixture.git'
      : 'git@github.com:example/fixture.git'
    git('config', '--add', `url.${join(fixture, 'origin.git')}.insteadOf`, sshUrl)
    git('remote', 'set-url', 'origin', sshUrl)
  }

  const baseRepository = scenario === 'foreign PR only' ? 'other/fixture' : 'example/fixture'
  const parallel = [[parallelCommit, baseRepository, 'main', 80]]
  if (scenario !== 'missing parallel PR') {
    const targetRepository = scenario === 'parallel PR in another repository' ? 'other/fixture' : baseRepository
    const targetBranch = scenario === 'parallel PR on another base' ? 'release' : 'main'
    parallel.push([secondParallelCommit, targetRepository, targetBranch, 81])
  }
  mockCleanupPr(bin, {
    branch: cleanupBranch,
    head: scenario === 'wrong PR head' ? base : head,
    merge,
    parallel,
    apiStatus: scenario === 'parallel lookup failed' ? 42 : 0,
    targetStatus: scenario === 'foreign PR only' ? 44 : 0,
    number: 82,
  })

  if (scenario === 'detached at landed commit' || scenario === 'branch checked out elsewhere') {
    git('-C', worktree, 'switch', '--detach', merge)
    if (scenario === 'branch checked out elsewhere') {
      git('worktree', 'add', join(repo, '.worktrees/branch-in-use'), cleanupBranch)
    }
  }
  if (scenario === 'locked worktree') git('worktree', 'lock', worktree)
  if (scenario === 'dirty worktree') {
    git('config', 'status.showUntrackedFiles', 'no')
    writeFileSync(join(worktree, 'unsaved.md'), 'retain this draft\n')
  }
  if (scenario === 'Git refuses branch deletion') git('branch', '--unset-upstream', cleanupBranch)

  const run = (action, flags = ['--pr', '82'], extraEnv = {}) => {
    const args = ['scripts/worktree.sh', action]
    if (action !== 'clean') args.push('squashed-feature')
    return spawnSync('/bin/bash', args.concat(flags), {
      cwd: repo,
      encoding: 'utf8',
      env: Object.assign({}, process.env, {
        PATH: `${bin}:${process.env.PATH}`,
        GH_REPO: scenario === 'foreign PR only' || scenario === 'valid SSH remote' ? 'other/fixture' : undefined,
        OMNIMUX_SAG_INDEX: '0',
        OMNIMUX_DEV_SNAPSHOT: join(fixture, 'absent-dev'),
      }, extraEnv),
    })
  }
  return { git, bin, worktree, head, filename, run }
}

function assertSquashCleanup(t, action, scenario, rejection) {
  const { git, worktree, head, filename, run } = squashedCleanupFixture(t, scenario)
  const result = run(action)
  assert.equal(result.status, rejection ? 1 : 0, `${result.stdout}\n${result.stderr}`)
  if (!rejection) {
    assert.equal(existsSync(worktree), false)
    assert.equal(git('branch', '--list', cleanupBranch), '')
    assert.doesNotMatch(git('worktree', 'list', '--porcelain'), /squashed-feature/)
  } else {
    assert.match(result.stderr, rejection)
    assert.equal(existsSync(join(worktree, filename)), true)
    assert.equal(git('rev-parse', `refs/heads/${cleanupBranch}`), head)
    assert.match(git('worktree', 'list', '--porcelain'), /squashed-feature/)
    assert.doesNotMatch(result.stdout, /全链路闭环完成|done: squashed-feature removed/)
  }
}

test('verified squash cleanup (ship): valid same-file parallel PR', (t) =>
  assertSquashCleanup(t, 'ship', 'valid same-file parallel PR'))
test('verified squash cleanup (remove): valid same-file parallel PR', (t) =>
  assertSquashCleanup(t, 'remove', 'valid same-file parallel PR'))
test('verified squash cleanup (remove): valid SSH remote', (t) =>
  assertSquashCleanup(t, 'remove', 'valid SSH remote'))
test('verified squash cleanup (remove): valid SSH over 443', (t) =>
  assertSquashCleanup(t, 'remove', 'valid SSH over 443'))
test('verified squash cleanup (remove): detached at landed commit', (t) =>
  assertSquashCleanup(t, 'remove', 'detached at landed commit'))
test('verified squash cleanup (ship): wrong landed patch', (t) =>
  assertSquashCleanup(t, 'ship', 'wrong landed patch', /landed tree does not match its replay/))
test('verified squash cleanup (remove): wrong landed patch', (t) =>
  assertSquashCleanup(t, 'remove', 'wrong landed patch', /landed tree does not match its replay/))
test('verified squash cleanup (remove): checks actual landing despite local Git replacements', (t) =>
  assertSquashCleanup(t, 'remove', 'locally replaced landing', /landed tree does not match its replay/))
test('verified squash cleanup (ship): conflicting replay', (t) =>
  assertSquashCleanup(t, 'ship', 'conflicting replay', /cannot replay .* without conflicts/))
test('verified squash cleanup (remove): omitted gitlink', (t) =>
  assertSquashCleanup(t, 'remove', 'omitted gitlink', /landed tree does not match its replay/))
test('verified squash cleanup (ship): missing parallel PR', (t) =>
  assertSquashCleanup(t, 'ship', 'missing parallel PR', /cannot attribute first-parent commit/))
test('verified squash cleanup (remove): parallel PR on another base', (t) =>
  assertSquashCleanup(t, 'remove', 'parallel PR on another base', /cannot attribute first-parent commit/))
test('verified squash cleanup (remove): parallel PR in another repository', (t) =>
  assertSquashCleanup(t, 'remove', 'parallel PR in another repository', /cannot attribute first-parent commit/))
test('verified squash cleanup (remove): parallel lookup failed', (t) =>
  assertSquashCleanup(t, 'remove', 'parallel lookup failed', /cannot verify merged parallel PR/))
test('verified squash cleanup (remove): wrong PR head', (t) =>
  assertSquashCleanup(t, 'remove', 'wrong PR head', /does not match the final head of PR/))
test('verified squash cleanup (remove): merge absent from remote target', (t) =>
  assertSquashCleanup(t, 'remove', 'merge absent from remote target', /not in origin\/main/))
test('verified squash cleanup (remove): merge only on a side parent', (t) =>
  assertSquashCleanup(t, 'remove', 'merge only on a side parent', /outside the target first-parent history/))
test('verified squash cleanup (remove): rejects locally grafted first-parent history', (t) =>
  assertSquashCleanup(t, 'remove', 'locally grafted first parent', /local Git grafts prevent verification/))
test('verified squash cleanup (remove): foreign PR only', (t) =>
  assertSquashCleanup(t, 'remove', 'foreign PR only', /cannot read PR #82/))
test('verified squash cleanup (remove): branch checked out elsewhere', (t) =>
  assertSquashCleanup(t, 'remove', 'branch checked out elsewhere', /cannot confirm the detached task owns/))
test('verified squash cleanup (ship): locked worktree', (t) =>
  assertSquashCleanup(t, 'ship', 'locked worktree', /Git could not remove/))
test('verified squash cleanup (remove): locked worktree', (t) =>
  assertSquashCleanup(t, 'remove', 'locked worktree', /Git could not remove/))
test('verified squash cleanup (remove): dirty worktree', (t) =>
  assertSquashCleanup(t, 'remove', 'dirty worktree', /uncommitted changes/))

test('verified squash cleanup: clean retains locked work and continues with other merged tasks', (t) => {
  const { repo, bin, git } = createFixture(t, { withContract: false })
  const locked = join(repo, '.worktrees/a-locked')
  const ready = join(repo, '.worktrees/b-ready')
  const prs = []
  for (const [number, branch, path] of [[83, 'agent/a-locked', locked], [84, 'agent/b-ready', ready]]) {
    git('worktree', 'add', '-b', branch, path)
    writeFileSync(join(path, 'feature.txt'), `${branch}\n`)
    git('-C', path, 'add', 'feature.txt')
    git('-C', path, 'commit', '-m', branch)
    git('merge', '--ff-only', branch)
    prs.push({ number, branch, head: git('rev-parse', 'HEAD') })
  }
  git('push', 'origin', 'main')
  mockCleanupPr(bin, prs)
  git('worktree', 'lock', locked)
  const result = spawnSync('/bin/bash', ['scripts/worktree.sh', 'clean'], {
    cwd: repo,
    encoding: 'utf8',
    env: Object.assign({}, process.env, { PATH: `${bin}:${process.env.PATH}`, OMNIMUX_SAG_INDEX: '0' }),
  })
  assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`)
  assert.equal(existsSync(locked), true)
  assert.match(git('branch', '--list', 'agent/a-locked'), /agent\/a-locked/)
  assert.equal(existsSync(ready), false)
  assert.equal(git('branch', '--list', 'agent/b-ready'), '')
})

test('verified squash cleanup: batch clean discovers and verifies an actual squash merge', (t) => {
  const { git, worktree, run } = squashedCleanupFixture(t, 'valid same-file parallel PR')
  const result = run('clean', [])
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  assert.match(result.stdout, /replay matches the landed tree/)
  assert.equal(existsSync(worktree), false)
  assert.equal(git('branch', '--list', cleanupBranch), '')
})

function assertNestedWorktreesPreserved(t, separateRepository) {
  for (const action of ['remove', 'ship', 'clean']) {
    const { git, worktree, head, run } = squashedCleanupFixture(t, 'valid same-file parallel PR')
    const childGit = separateRepository ? createFixture(t, { withContract: false }).git : git
    const nested = join(worktree, '.worktrees', 'child "draft"')
    const childBranch = 'agent/nested-draft'
    childGit('worktree', 'add', '-b', childBranch, nested)
    const childHead = childGit('-C', nested, 'rev-parse', 'HEAD')
    writeFileSync(join(nested, 'unsaved.txt'), 'child draft\n')
    assert.equal(git('-C', worktree, 'status', '--porcelain'), '')

    const result = run(action, action === 'clean' ? [] : undefined)
    assert.equal(result.status, 1, `${action}: ${result.stdout}\n${result.stderr}`)
    assert.match(result.stderr, separateRepository ? /contains a nested Git checkout/ : /contains a registered worktree/)
    assert.equal(readFileSync(join(nested, 'unsaved.txt'), 'utf8'), 'child draft\n')
    assert.ok(git('worktree', 'list', '--porcelain', '-z').split('\0').includes(`worktree ${realpathSync(worktree)}`))
    assert.ok(childGit('worktree', 'list', '--porcelain', '-z').split('\0').includes(`worktree ${realpathSync(nested)}`))
    assert.equal(git('rev-parse', `refs/heads/${cleanupBranch}`), head)
    assert.equal(childGit('rev-parse', `refs/heads/${childBranch}`), childHead)
  }
}

test('verified squash cleanup: preserves nested worktrees and both branches', (t) =>
  assertNestedWorktreesPreserved(t, false))
test('verified squash cleanup: preserves a nested Git worktree from another repository', (t) =>
  assertNestedWorktreesPreserved(t, true))

test('verified squash cleanup: ship --keep-worktree accepts a task containing a nested worktree', (t) => {
  const { git, worktree, head, run } = squashedCleanupFixture(t, 'valid same-file parallel PR')
  const nested = join(worktree, '.worktrees', 'child-draft')
  git('worktree', 'add', '-b', 'agent/nested-draft', nested)
  writeFileSync(join(nested, 'unsaved.txt'), 'child draft\n')
  const result = run('ship', ['--pr', '82', '--keep-worktree'])
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  assert.equal(git('rev-parse', `refs/heads/${cleanupBranch}`), head)
  assert.equal(readFileSync(join(nested, 'unsaved.txt'), 'utf8'), 'child draft\n')
})

test('verified squash cleanup: batch clean retains an independently landed nested task', (t) => {
  const { repo, bin, git } = createFixture(t, { withContract: false })
  const parent = join(repo, '.worktrees', 'parent-task')
  const child = join(parent, '.worktrees', 'child-task')
  const tasks = [
    { path: parent, branch: 'agent/parent-task', number: 85, filename: 'parent.txt' },
    { path: child, branch: 'agent/child-task', number: 86, filename: 'child.txt' },
  ]
  for (const task of tasks) {
    git('worktree', 'add', '-b', task.branch, task.path)
    writeFileSync(join(task.path, task.filename), `${task.branch}\n`)
    git('-C', task.path, 'add', task.filename)
    git('-C', task.path, 'commit', '-m', task.branch)
    git('-C', task.path, 'push', '-u', 'origin', task.branch)
    task.head = git('-C', task.path, 'rev-parse', 'HEAD')
  }
  for (const task of tasks) {
    git('merge', '--squash', task.branch)
    git('commit', '-m', `squash merge ${task.branch}`)
    task.merge = git('rev-parse', 'HEAD')
  }
  git('push', 'origin', 'main')
  tasks[1].parallel = [[tasks[0].merge, 'example/fixture', 'main', tasks[0].number]]
  mockCleanupPr(bin, tasks)
  const draft = join(child, '.worktrees', 'ignored-draft.txt')
  mkdirSync(dirname(draft), { recursive: true })
  writeFileSync(draft, 'child draft\n')
  assert.equal(git('-C', child, 'status', '--porcelain'), '')

  const result = spawnSync('/bin/bash', ['scripts/worktree.sh', 'clean'], {
    cwd: repo,
    encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, OMNIMUX_SAG_INDEX: '0' },
  })
  assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`)
  assert.match(result.stderr, /contains a registered worktree/)
  assert.equal(existsSync(draft), true, 'batch clean must not remove the nested task separately')
  assert.equal(readFileSync(draft, 'utf8'), 'child draft\n')
  const registered = git('worktree', 'list', '--porcelain', '-z').split('\0')
  for (const { path, branch, head } of tasks) {
    assert.ok(registered.includes(`worktree ${realpathSync(path)}`))
    assert.equal(git('rev-parse', `refs/heads/${branch}`), head)
  }
})

test('verified squash cleanup: retains changes held by an in-progress merge autostash', (t) => {
  const { git, worktree, head, filename, run } = squashedCleanupFixture(t, 'valid same-file parallel PR')
  const tree = git('-C', worktree, 'rev-parse', 'HEAD^{tree}')
  const side = git('-C', worktree, 'commit-tree', tree, '-p', head, '-m', 'local merge target')
  const localEdit = 'pending task edits\n'
  writeFileSync(join(worktree, filename), localEdit)
  git('-C', worktree, 'merge', '--no-ff', '--no-commit', '--autostash', side)
  assert.equal(git('-C', worktree, 'status', '--porcelain'), '')
  const autostash = git('-C', worktree, 'rev-parse', '--verify', 'MERGE_AUTOSTASH')

  const result = run('remove')
  assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`)
  assert.match(result.stderr, /in-progress git operation/)
  assert.match(git('worktree', 'list', '--porcelain'), /squashed-feature/)
  assert.equal(git('rev-parse', `refs/heads/${cleanupBranch}`), head)
  assert.equal(git('-C', worktree, 'rev-parse', '--verify', 'MERGE_AUTOSTASH'), autostash)
  git('-C', worktree, 'merge', '--abort')
  assert.equal(readFileSync(join(worktree, filename), 'utf8'), localEdit)
})

function prepareNotesMerge({ git, worktree, head }) {
  git('-C', worktree, 'notes', '--ref=commits', 'add', '-m', 'shared note', head)
  git('update-ref', 'refs/notes/parallel', git('rev-parse', 'refs/notes/commits'))
  git('-C', worktree, 'notes', '--ref=commits', 'add', '-f', '-m', 'task note', head)
  git('-C', worktree, 'notes', '--ref=parallel', 'add', '-f', '-m', 'parallel note', head)
  const notes = git('-C', worktree, 'rev-parse', '--path-format=absolute', '--git-path', 'NOTES_MERGE_WORKTREE')
  return join(notes, head)
}

function assertNotesMergeRetained({ git, worktree, head }, result, resolution) {
  assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`)
  assert.match(result.stderr, /in-progress git operation \(NOTES_MERGE_/)
  assert.equal(readFileSync(resolution, 'utf8'), 'manually resolved note\n')
  assert.equal(git('rev-parse', `refs/heads/${cleanupBranch}`), head)
  git('-C', worktree, 'notes', '--ref=commits', 'merge', '--commit')
  assert.equal(git('-C', worktree, 'notes', '--ref=commits', 'show', head), 'manually resolved note')
}

test('verified squash cleanup: preserves an unresolved Git notes merge', (t) => {
  const f = squashedCleanupFixture(t, 'valid same-file parallel PR')
  const { git, worktree, run } = f
  const resolution = prepareNotesMerge(f)
  const conflict = spawnSync('git', ['-C', worktree, 'notes', '--ref=commits', 'merge', 'parallel'], { encoding: 'utf8' })
  assert.equal(conflict.status, 1, `${conflict.stdout}\n${conflict.stderr}`)
  assert.equal(existsSync(resolution), true)
  writeFileSync(resolution, 'manually resolved note\n')
  assert.equal(git('-C', worktree, 'status', '--porcelain'), '')
  assertNotesMergeRetained(f, run('remove'), resolution)
})

test('verified squash cleanup: rechecks Git operation state after scanning the worktree', (t) => {
  const f = squashedCleanupFixture(t, 'valid same-file parallel PR')
  const resolution = prepareNotesMerge(f)
  const findExecutable = execFileSync('/bin/sh', ['-c', 'command -v find'], { encoding: 'utf8' }).trim()
  const shim = `#!/bin/sh
"$WORKTREE_TEST_REAL_FIND" "$@" || exit $?
git -C "$1" notes --ref=commits merge parallel >/dev/null 2>&1
[ "$?" -eq 1 ] || exit 2
printf '%s\\n' 'manually resolved note' > "$WORKTREE_TEST_NOTES_RESOLUTION"
`
  writeFileSync(join(f.bin, 'find'), shim, { mode: 0o755 })
  const result = f.run('remove', undefined, {
    WORKTREE_TEST_REAL_FIND: findExecutable,
    WORKTREE_TEST_NOTES_RESOLUTION: resolution,
  })
  assertNotesMergeRetained(f, result, resolution)
})

function assertIndexFlagPreserved(t, flag) {
  const { git, worktree, head, filename, run } = squashedCleanupFixture(t, 'valid same-file parallel PR')
  git('-C', worktree, 'update-index', flag, '--', filename)
  writeFileSync(join(worktree, filename), 'local edit hidden by Git status\n')
  assert.equal(git('-C', worktree, 'status', '--porcelain'), '')

  const result = run('remove')
  assert.equal(result.status, 1, `${flag}: ${result.stdout}\n${result.stderr}`)
  assert.match(result.stderr, /index flag prevents checking/)
  assert.equal(readFileSync(join(worktree, filename), 'utf8'), 'local edit hidden by Git status\n')
  assert.match(git('worktree', 'list', '--porcelain'), /squashed-feature/)
  assert.equal(git('rev-parse', `refs/heads/${cleanupBranch}`), head)
}

test('verified squash cleanup: preserves tracked edits hidden by assume-unchanged', (t) =>
  assertIndexFlagPreserved(t, '--assume-unchanged'))
test('verified squash cleanup: preserves tracked edits hidden by skip-worktree', (t) =>
  assertIndexFlagPreserved(t, '--skip-worktree'))

test('verified squash cleanup: retains a sparse checkout with a hidden deletion inside its cone', (t) => {
  const { git, worktree, head, filename, run } = squashedCleanupFixture(t, 'sparse checkout')
  git('-C', worktree, 'sparse-checkout', 'set', '--cone', 'scripts')
  assert.match(git('-C', worktree, 'ls-files', '-v', '--', filename), /^H /)
  git('-C', worktree, 'update-index', '--skip-worktree', '--', filename)
  rmSync(join(worktree, filename))
  assert.equal(git('-C', worktree, 'status', '--porcelain'), '')
  assert.match(git('-C', worktree, 'ls-files', '-v', '--', filename), /^S /)

  const result = run('remove')
  assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`)
  assert.match(result.stderr, /sparse rules include the missing index path/)
  assert.match(git('worktree', 'list', '--porcelain'), /squashed-feature/)
  assert.equal(git('rev-parse', `refs/heads/${cleanupBranch}`), head)
  assert.equal(existsSync(join(worktree, filename)), false)
})

test('verified squash cleanup: removes a clean sparse checkout with omitted files', (t) => {
  const { git, worktree, run } = squashedCleanupFixture(t, 'sparse checkout')
  git('-C', worktree, 'sparse-checkout', 'set', '--cone', 'scripts')
  assert.equal(existsSync(join(worktree, 'excluded', 'tracked.txt')), false)
  assert.match(git('-C', worktree, 'ls-files', '-v', '--', 'excluded/tracked.txt'), /^S /)

  const result = run('remove')
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  assert.equal(existsSync(worktree), false)
  assert.equal(git('branch', '--list', cleanupBranch), '')
})

test('verified squash cleanup: sparse omissions are checked when Git lacks check-rules', (t) => {
  const gitExecutable = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()
  for (const hiddenDeletion of [false, true]) {
    const { git, bin, worktree, head, filename, run } = squashedCleanupFixture(t, 'sparse checkout')
    git('-C', worktree, 'sparse-checkout', 'set', '--cone', 'scripts')
    if (hiddenDeletion) {
      git('-C', worktree, 'update-index', '--skip-worktree', '--', filename)
      rmSync(join(worktree, filename))
    }
    const shim = `#!/bin/sh
case "$*" in
  *'sparse-checkout check-rules '*) exit 129 ;;
esac
exec "$WORKTREE_TEST_REAL_GIT" "$@"
`
    writeFileSync(join(bin, 'git'), shim, { mode: 0o755 })
    assert.equal(git('-C', worktree, 'status', '--porcelain'), '')
    const result = run('remove', undefined, { WORKTREE_TEST_REAL_GIT: gitExecutable })

    assert.equal(result.status, hiddenDeletion ? 1 : 0, `${result.stdout}\n${result.stderr}`)
    assert.equal(existsSync(worktree), hiddenDeletion)
    if (hiddenDeletion) {
      assert.match(result.stderr, /sparse rules include the missing index path/)
      assert.equal(git('rev-parse', `refs/heads/${cleanupBranch}`), head)
    } else {
      assert.equal(git('branch', '--list', cleanupBranch), '')
    }
  }
})

function parkWorktreeWithIndex({ fixture, repo, git }) {
  const worktree = join(repo, '.worktrees/temporarily-unavailable')
  const parked = join(fixture, 'parked-worktree')
  git('worktree', 'add', '-b', 'agent/temporarily-unavailable', worktree)
  const head = git('-C', worktree, 'rev-parse', 'HEAD')
  const gitdir = git('-C', worktree, 'rev-parse', '--absolute-git-dir')
  writeFileSync(join(worktree, 'saved.txt'), 'staged content\n')
  git('-C', worktree, 'add', 'saved.txt')
  writeFileSync(join(worktree, 'saved.txt'), 'unstaged content\n')
  renameSync(worktree, parked)
  const expired = new Date('2020-01-01T00:00:00Z')
  utimesSync(join(gitdir, 'gitdir'), expired, expired)
  utimesSync(join(gitdir, 'index'), expired, expired)
  return { worktree, parked, gitdir, head }
}

function assertParkedWorktreeRetained(git, { worktree, parked, gitdir, head }) {
  assert.match(git('worktree', 'list', '--porcelain'), /temporarily-unavailable/)
  assert.equal(existsSync(join(gitdir, 'index')), true, 'the registered staging index must survive')
  assert.equal(git('rev-parse', 'refs/heads/agent/temporarily-unavailable'), head)
  renameSync(parked, worktree)
  assert.equal(git('-C', worktree, 'show', ':saved.txt'), 'staged content')
  assert.equal(readFileSync(join(worktree, 'saved.txt'), 'utf8'), 'unstaged content\n')
}

function runCleanWithoutPr({ repo, bin }) {
  mockCleanupPr(bin, [])
  return spawnSync('/bin/bash', ['scripts/worktree.sh', 'clean'], {
    cwd: repo,
    encoding: 'utf8',
    env: Object.assign({}, process.env, { PATH: `${bin}:${process.env.PATH}`, OMNIMUX_SAG_INDEX: '0' }),
  })
}

test('verified squash cleanup: batch clean preserves the index of an unavailable worktree', (t) => {
  const f = createFixture(t, { withContract: false })
  const parked = parkWorktreeWithIndex(f)
  const result = runCleanWithoutPr(f)
  assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`)
  assertParkedWorktreeRetained(f.git, parked)
})

function enableCleanupAutoMaintenance({ repo, git }) {
  git('config', 'gc.auto', '1')
  git('config', 'gc.autoDetach', 'false')
  git('config', 'gc.worktreePruneExpire', '3.months.ago')
  git('config', 'maintenance.auto', 'true')
  git('config', 'maintenance.gc.enabled', 'true')
  // Git samples loose objects in the 17 fanout to decide whether to run auto-GC.
  for (const sample of [499, 588, 937, 2079]) {
    const object = execFileSync('git', ['hash-object', '-w', '--stdin'], {
      cwd: repo, encoding: 'utf8', input: `maintenance test blob ${sample}`,
    })
    assert.match(object, /^17/)
  }
}

test('verified squash cleanup: fetch cannot let automatic maintenance prune an unavailable worktree', (t) => {
  const f = createFixture(t, { withContract: false })
  const parked = parkWorktreeWithIndex(f)
  enableCleanupAutoMaintenance(f)
  const result = runCleanWithoutPr(f)
  assertParkedWorktreeRetained(f.git, parked)
  assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`)
})

test('verified squash cleanup: fast-forward sync cannot let automatic maintenance prune an unrelated worktree', (t) => {
  const f = createFixture(t, { withContract: false })
  const landed = f.mergeFeature('plugin-feature', { 'feature.txt': 'merged\n' })
  const parked = parkWorktreeWithIndex(f)
  enableCleanupAutoMaintenance(f)
  const result = f.ship('plugin-feature', '87', '/bin/bash')
  assertParkedWorktreeRetained(f.git, parked)
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  assert.equal(f.git('rev-parse', 'HEAD'), landed.head)
  assert.equal(existsSync(landed.worktree), false)
})

test('verified squash cleanup: the materialization source gate retains unavailable worktrees', (t) => {
  const f = createFixture(t, { withContract: true })
  const sync = '#!/bin/bash\nsource scripts/sync-main.sh\nassert_omnimux_sync_main "$PWD"\n'
  const landed = f.mergeFeature('plugin-feature', {
    'plugins/plugins/omnimux-workflow/package.json': '{"name":"omnimux-workflow","version":"1.0.0"}\n',
    'plugins/plugins/omnimux-workflow/src/client/index.js': 'export const fixture = true\n',
    'scripts/sync-to-app.sh': sync,
  })
  const parked = parkWorktreeWithIndex(f)
  enableCleanupAutoMaintenance(f)
  const result = f.ship('plugin-feature', '88', '/bin/bash')

  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  assert.match(result.stdout, /\[materialize=ok\]/)
  assertParkedWorktreeRetained(f.git, parked)
  assert.equal(f.git('rev-parse', 'HEAD'), landed.head)
  assert.equal(existsSync(landed.worktree), false)
})

test('verified squash cleanup: materializes plugin changes despite a local parent replacement', (t) => {
  for (const action of ['ship', 'remove']) {
    const f = createFixture(t, { withContract: true })
    const mainBase = f.git('rev-parse', 'HEAD')
    const { head, worktree } = f.mergeFeature('plugin-feature', {
      'plugins/plugins/omnimux-workflow/package.json': '{"name":"omnimux-workflow","version":"1.0.0"}\n',
      'plugins/plugins/omnimux-workflow/src/client/index.js': 'export const fixture = true\n',
    })
    const tree = f.git('rev-parse', `${head}^{tree}`)
    const merge = f.git('commit-tree', tree, '-p', mainBase, '-m', 'actual squash merge')
    f.git('push', 'origin', `${merge}:refs/heads/actual-landing`)
    execFileSync('git', ['--git-dir', f.remote, 'update-ref', 'refs/heads/main', merge])
    f.git('fetch', 'origin', 'main')
    f.git('merge', '--ff-only', 'origin/main')
    const replacement = f.git('commit-tree', tree, '-p', head, '-m', 'locally replaced parent')
    f.git('replace', merge, replacement)
    assert.equal(f.git('rev-parse', `${merge}^1`), head)
    mockCleanupPr(f.bin, { branch: 'agent/plugin-feature', number: 89, head, merge })
    const result = spawnSync('/bin/bash', ['scripts/worktree.sh', action, 'plugin-feature', '--pr', '89'], {
      cwd: f.repo,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${f.bin}:${process.env.PATH}`,
        OMNIMUX_SAG_INDEX: '0',
        OMNIMUX_DEV_SNAPSHOT: join(f.fixture, 'absent-dev'),
      },
    })

    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
    assert.match(readFileSync(join(f.repo, 'sync_receipt.txt'), 'utf8'), /SYNC_CALLED: omnimux-workflow/)
    assert.equal(existsSync(worktree), false)
    assert.equal(f.git('branch', '--list', 'agent/plugin-feature'), '')
  }
})

test('verified squash cleanup: batch clean preserves the SAG index of an unavailable detached worktree', (t) => {
  const { fixture, repo, bin, git } = createFixture(t, { withContract: false })
  const worktree = join(repo, '.worktrees/detached-draft')
  const parked = join(fixture, 'parked-detached')
  const sagRoot = join(fixture, 'sag-data')
  const detachedIndex = join(sagRoot, 'detached-index')
  const orphanIndex = join(sagRoot, 'orphan-index')
  git('worktree', 'add', '--detach', worktree)
  const gitdir = git('-C', worktree, 'rev-parse', '--absolute-git-dir')
  for (const [index, path] of [[detachedIndex, realpathSync(worktree)], [orphanIndex, join(realpathSync(repo), '.worktrees/removed')]]) {
    mkdirSync(index, { recursive: true })
    writeFileSync(join(index, 'worktree.path'), `${path}\n`)
    writeFileSync(join(index, 'repo.root'), `${realpathSync(repo)}\n`)
  }
  copyFileSync(join(root, 'scripts/sag-worktree.mjs'), join(repo, 'scripts/sag-worktree.mjs'))
  writeFileSync(join(bin, 'sag'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  renameSync(worktree, parked)
  mockCleanupPr(bin, [])
  const clean = () => spawnSync('/bin/bash', ['scripts/worktree.sh', 'clean'], {
    cwd: repo,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      OMNIMUX_SAG_INDEX: '1',
      OMNIMUX_SAG_GC: '1',
      SAG_WORKTREE_BIN: '',
      SAG_WT_HOME: sagRoot,
    },
  })
  const unavailable = clean()
  assert.equal(existsSync(detachedIndex), true, 'the registered worktree SAG index must survive')
  assert.equal(unavailable.status, 1, `${unavailable.stdout}\n${unavailable.stderr}`)
  assert.match(git('worktree', 'list', '--porcelain'), /detached-draft/)
  assert.equal(existsSync(join(gitdir, 'index')), true)

  renameSync(parked, worktree)
  const available = clean()
  assert.equal(available.status, 0, `${available.stdout}\n${available.stderr}`)
  assert.equal(existsSync(detachedIndex), true)
  assert.equal(existsSync(orphanIndex), false, 'an unregistered orphan is still collectible')
})

function assertUnsubmittedWorktreePreserved(t, action) {
  const { repo, bin, git } = createFixture(t, { withContract: false })
  const worktree = join(repo, '.worktrees/unsubmitted')
  git('worktree', 'add', '-b', 'agent/unsubmitted', worktree)
  const head = git('rev-parse', 'origin/main')
  mockCleanupPr(bin, [])
  const args = action === 'remove' ? ['unsubmitted'] : []
  const result = spawnSync('/bin/bash', ['scripts/worktree.sh', action].concat(args), {
    cwd: repo,
    encoding: 'utf8',
    env: Object.assign({}, process.env, { PATH: `${bin}:${process.env.PATH}`, OMNIMUX_SAG_INDEX: '0' }),
  })
  assert.equal(result.status, action === 'remove' ? 1 : 0, `${result.stdout}\n${result.stderr}`)
  assert.equal(existsSync(worktree), true)
  assert.equal(git('rev-parse', 'refs/heads/agent/unsubmitted'), head)
  assert.match(result.stderr, /no unique merged PR/)
}

test('verified squash cleanup: unsubmitted task at the remote tip survives remove', (t) =>
  assertUnsubmittedWorktreePreserved(t, 'remove'))
test('verified squash cleanup: unsubmitted task at the remote tip survives batch clean', (t) =>
  assertUnsubmittedWorktreePreserved(t, 'clean'))

test('verified squash cleanup: a Git branch -d refusal leaves the branch and reports incomplete cleanup', (t) => {
  const { git, worktree, head, run } = squashedCleanupFixture(t, 'Git refuses branch deletion')
  const result = run('remove')
  assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`)
  assert.equal(existsSync(worktree), false)
  assert.equal(git('rev-parse', `refs/heads/${cleanupBranch}`), head)
  assert.match(result.stderr, /retained branch|branch.*retained/i)
})

function assertDestructiveFlagRejected(t, flag) {
  const { git, worktree, head, filename, run } = squashedCleanupFixture(t, 'valid same-file parallel PR')
  const result = run('remove', [flag])
  assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`)
  assert.equal(existsSync(join(worktree, filename)), true)
  assert.equal(git('rev-parse', `refs/heads/${cleanupBranch}`), head)
}

test('verified squash cleanup: rejects destructive --force', (t) => assertDestructiveFlagRejected(t, '--force'))
test('verified squash cleanup: rejects destructive --discard', (t) => assertDestructiveFlagRejected(t, '--discard'))
test('verified squash cleanup: rejects destructive --abandon', (t) => assertDestructiveFlagRejected(t, '--abandon'))

test('verified squash cleanup: ignores stale REBASE_HEAD when no rebase directory exists', (t) => {
  for (const action of ['remove', 'ship', 'clean']) {
    const { git, worktree, run } = squashedCleanupFixture(t, 'valid same-file parallel PR')
    const rebaseHead = git('-C', worktree, 'rev-parse', '--path-format=absolute', '--git-path', 'REBASE_HEAD')
    writeFileSync(rebaseHead, `${git('-C', worktree, 'rev-parse', 'HEAD')}\n`)
    assert.equal(git('-C', worktree, 'status', '--porcelain'), '')

    const flags = action === 'clean' ? [] : ['--pr', '82']
    const result = run(action, flags)
    assert.equal(result.status, 0, `${action}: ${result.stdout}\n${result.stderr}`)
    assert.equal(existsSync(worktree), false, `${action} must remove worktree with stale REBASE_HEAD`)
    assert.equal(git('branch', '--list', cleanupBranch), '')
  }
})

test('verified squash cleanup: retains worktree with active rebase-merge or rebase-apply', (t) => {
  for (const rebaseDirName of ['rebase-merge', 'rebase-apply']) {
    const { git, worktree, head, run } = squashedCleanupFixture(t, 'valid same-file parallel PR')
    const rebaseDir = git('-C', worktree, 'rev-parse', '--path-format=absolute', '--git-path', rebaseDirName)
    mkdirSync(rebaseDir, { recursive: true })
    writeFileSync(join(rebaseDir, 'head-name'), `refs/heads/${cleanupBranch}\n`)

    const result = run('remove')
    assert.equal(result.status, 1, `${rebaseDirName}: ${result.stdout}\n${result.stderr}`)
    assert.match(result.stderr, new RegExp(`in-progress git operation \\(${rebaseDirName}\\)`))
    assert.equal(existsSync(worktree), true)
    assert.equal(existsSync(rebaseDir), true)
    assert.equal(git('rev-parse', `refs/heads/${cleanupBranch}`), head)
  }
})

function declaredSubmoduleFixture(t, { initInWorktree = true } = {}) {
  const f = createFixture(t, { withContract: false })
  const { fixture, repo, bin, git, gitAt } = f
  const subsrc = join(fixture, 'subsrc')
  mkdirSync(subsrc)
  gitAt(subsrc, 'init', '-b', 'main')
  gitAt(subsrc, 'config', 'user.name', 'sub-fixture')
  gitAt(subsrc, 'config', 'user.email', 'sub@example.test')
  writeFileSync(join(subsrc, 'README.md'), 'sub v1\n')
  writeFileSync(join(subsrc, '.gitignore'), 'ignored/\n')
  gitAt(subsrc, 'add', 'README.md', '.gitignore')
  gitAt(subsrc, 'commit', '-m', 'sub v1')
  const subInitialOid = gitAt(subsrc, 'rev-parse', 'HEAD')

  writeFileSync(join(subsrc, 'README.md'), 'sub v2\n')
  gitAt(subsrc, 'add', 'README.md')
  gitAt(subsrc, 'commit', '-m', 'sub v2')
  const subSecondOid = gitAt(subsrc, 'rev-parse', 'HEAD')

  git('-c', 'protocol.file.allow=always', 'submodule', 'add', subsrc, 'app/deepseek-harness')
  const primarySub = join(repo, 'app/deepseek-harness')
  gitAt(primarySub, 'checkout', subInitialOid)
  git('add', 'app/deepseek-harness')
  git('commit', '-m', 'add declared submodule')
  git('push', 'origin', 'main')

  const worktree = join(repo, '.worktrees/submodule-feature')
  const branch = 'agent/submodule-feature'
  git('worktree', 'add', '-b', branch, worktree)
  if (initInWorktree) {
    git('-C', worktree, '-c', 'protocol.file.allow=always', 'submodule', 'update', '--init')
  }
  writeFileSync(join(worktree, 'feature.txt'), 'task with submodule\n')
  git('-C', worktree, 'add', 'feature.txt')
  git('-C', worktree, 'commit', '-m', 'task PR head')
  git('-C', worktree, 'push', '-u', 'origin', branch)
  const head = git('-C', worktree, 'rev-parse', 'HEAD')

  git('merge', '--squash', branch)
  git('commit', '-m', 'squashed submodule PR')
  const merge = git('rev-parse', 'HEAD')
  git('push', 'origin', 'main')

  mockCleanupPr(bin, { branch, head, merge, number: 91 })

  const run = (action, flags = ['--pr', '91'], extraEnv = {}) => {
    const args = ['scripts/worktree.sh', action]
    if (action !== 'clean') args.push('submodule-feature')
    return spawnSync('/bin/bash', args.concat(flags), {
      cwd: repo,
      encoding: 'utf8',
      env: Object.assign({}, process.env, {
        PATH: `${bin}:${process.env.PATH}`,
        OMNIMUX_SAG_INDEX: '0',
        OMNIMUX_DEV_SNAPSHOT: join(fixture, 'absent-dev'),
      }, extraEnv),
    })
  }

  return { fixture, repo, bin, git, gitAt, subsrc, subInitialOid, subSecondOid, worktree, branch, head, merge, run }
}

test('verified squash cleanup: removes worktree with clean declared submodule across remove, ship, and clean', (t) => {
  for (const action of ['remove', 'ship', 'clean']) {
    const { repo, git, subInitialOid, worktree, branch, run } = declaredSubmoduleFixture(t)
    const primarySubConfig = git('config', '--get-regexp', '^submodule\\.')
    assert.match(primarySubConfig, /submodule\.app\/deepseek-harness\.active true/)

    const flags = action === 'clean' ? [] : ['--pr', '91']
    const result = run(action, flags)
    assert.equal(result.status, 0, `${action}: ${result.stdout}\n${result.stderr}`)
    assert.equal(existsSync(worktree), false, `${action} must remove clean declared submodule worktree`)
    assert.equal(git('branch', '--list', branch), '')
    assert.doesNotMatch(git('worktree', 'list', '--porcelain'), /submodule-feature/)
    assert.equal(git('config', '--get-regexp', '^submodule\\.'), primarySubConfig, 'primary submodule config must stay intact')
    assert.equal(git('-C', join(repo, 'app/deepseek-harness'), 'rev-parse', 'HEAD'), subInitialOid)
  }
})

test('verified squash cleanup: removes worktree when declared submodule dir is empty with module metadata', (t) => {
  const { git, worktree, branch, run } = declaredSubmoduleFixture(t)
  const subDir = join(worktree, 'app/deepseek-harness')
  rmSync(subDir, { recursive: true, force: true })
  mkdirSync(subDir)
  const gitdir = git('-C', worktree, 'rev-parse', '--absolute-git-dir')
  assert.equal(existsSync(join(gitdir, 'modules/app/deepseek-harness/HEAD')), true)
  assert.equal(git('-C', worktree, 'status', '--porcelain', '--ignore-submodules=none'), '')

  const result = run('remove')
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  assert.equal(existsSync(worktree), false)
  assert.equal(git('branch', '--list', branch), '')
})

test('verified squash cleanup: retains worktree when declared submodule is dirty', (t) => {
  for (const kind of ['untracked', 'modified']) {
    const { git, worktree, branch, head, run } = declaredSubmoduleFixture(t)
    const subDir = join(worktree, 'app/deepseek-harness')
    const dirtyFile = kind === 'untracked' ? join(subDir, 'scratch.txt') : join(subDir, 'README.md')
    writeFileSync(dirtyFile, `unsaved ${kind}\n`)

    const result = run('remove')
    assert.equal(result.status, 1, `${kind}: ${result.stdout}\n${result.stderr}`)
    assert.equal(existsSync(worktree), true)
    assert.equal(readFileSync(dirtyFile, 'utf8'), `unsaved ${kind}\n`)
    assert.equal(git('rev-parse', `refs/heads/${branch}`), head)
  }
})

test('verified squash cleanup: retains worktree when declared submodule HEAD drifts from committed gitlink', (t) => {
  const { git, gitAt, subSecondOid, worktree, branch, head, run } = declaredSubmoduleFixture(t)
  const subDir = join(worktree, 'app/deepseek-harness')
  gitAt(subDir, 'checkout', subSecondOid)

  const result = run('remove')
  assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`)
  assert.equal(existsSync(worktree), true)
  assert.equal(git('rev-parse', `refs/heads/${branch}`), head)
})

test('verified squash cleanup: retains worktree when declared submodule has an active git operation', (t) => {
  const { git, worktree, branch, head, run } = declaredSubmoduleFixture(t)
  const subDir = join(worktree, 'app/deepseek-harness')
  const subGitDir = git('-C', subDir, 'rev-parse', '--absolute-git-dir')
  writeFileSync(join(subGitDir, 'MERGE_HEAD'), `${git('-C', subDir, 'rev-parse', 'HEAD')}\n`)

  const result = run('remove')
  assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`)
  assert.match(result.stderr, /in-progress git operation \(MERGE_HEAD\)/)
  assert.equal(existsSync(worktree), true)
  assert.equal(git('rev-parse', `refs/heads/${branch}`), head)
})

test('verified squash cleanup: retains worktree when declared submodule hides edits with assume-unchanged', (t) => {
  const { git, gitAt, worktree, branch, head, run } = declaredSubmoduleFixture(t)
  const subDir = join(worktree, 'app/deepseek-harness')
  gitAt(subDir, 'update-index', '--assume-unchanged', 'README.md')
  writeFileSync(join(subDir, 'README.md'), 'hidden submodule edit\n')
  assert.equal(git('-C', worktree, 'status', '--porcelain', '--ignore-submodules=none'), '')

  const result = run('remove')
  assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`)
  assert.match(result.stderr, /cannot verify the Git index for submodule/)
  assert.equal(readFileSync(join(subDir, 'README.md'), 'utf8'), 'hidden submodule edit\n')
  assert.equal(git('rev-parse', `refs/heads/${branch}`), head)
})

test('verified squash cleanup: retains locked worktree containing a clean declared submodule', (t) => {
  const { git, worktree, branch, head, run } = declaredSubmoduleFixture(t)
  git('worktree', 'lock', worktree)

  const result = run('remove')
  assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`)
  assert.match(result.stderr, /Git could not remove/)
  assert.equal(existsSync(worktree), true)
  assert.equal(git('rev-parse', `refs/heads/${branch}`), head)
})

test('verified squash cleanup: retains undeclared nested Git checkout alongside or inside a declared submodule', (t) => {
  for (const location of ['sibling', 'inside-submodule']) {
    const { git, gitAt, worktree, branch, head, run } = declaredSubmoduleFixture(t)
    const rogue = location === 'sibling'
      ? join(worktree, '.worktrees/rogue-checkout')
      : join(worktree, 'app/deepseek-harness/ignored/nested-rogue')
    mkdirSync(rogue, { recursive: true })
    gitAt(rogue, 'init', '-b', 'main')
    writeFileSync(join(rogue, 'draft.txt'), 'unsaved rogue\n')
    assert.equal(git('-C', worktree, 'status', '--porcelain', '--ignore-submodules=none'), '')

    const result = run('remove')
    assert.equal(result.status, 1, `${location}: ${result.stdout}\n${result.stderr}`)
    assert.match(result.stderr, /contains a nested Git checkout/)
    assert.equal(readFileSync(join(rogue, 'draft.txt'), 'utf8'), 'unsaved rogue\n')
    assert.equal(git('rev-parse', `refs/heads/${branch}`), head)
  }
})

test('verified squash cleanup: retains worktree when sibling submodule alternates depends on it', (t) => {
  for (const mode of ['absolute', 'relative']) {
    const { repo, git, worktree, branch, head, run } = declaredSubmoduleFixture(t)
    const targetGitDir = git('-C', worktree, 'rev-parse', '--absolute-git-dir')
    const targetObjects = join(targetGitDir, 'modules/app/deepseek-harness/objects')

    const siblingWt = join(repo, '.worktrees/sibling-dependent')
    git('worktree', 'add', '-b', 'agent/sibling-dependent', siblingWt, 'origin/main')
    git('-C', siblingWt, '-c', 'protocol.file.allow=always', 'submodule', 'update', '--init')
    const sibSubGitDir = git('-C', join(siblingWt, 'app/deepseek-harness'), 'rev-parse', '--absolute-git-dir')
    const altEntry = mode === 'absolute'
      ? targetObjects
      : '../../../../../submodule-feature/modules/app/deepseek-harness/objects'
    if (mode === 'relative') {
      assert.equal(existsSync(join(sibSubGitDir, 'objects', altEntry)), true)
    }
    writeFileSync(join(sibSubGitDir, 'objects/info/alternates'), `${altEntry}\n`)

    const result = run('remove')
    assert.equal(result.status, 1, `${mode}: ${result.stdout}\n${result.stderr}`)
    assert.match(result.stderr, /alternates depends on/)
    assert.equal(existsSync(worktree), true)
    assert.equal(existsSync(targetObjects), true)
    assert.equal(git('rev-parse', `refs/heads/${branch}`), head)
  }
})

test('verified squash cleanup: retains worktree when declared submodule .git is a symlink or embedded dir', (t) => {
  for (const kind of ['symlink', 'embedded-dir']) {
    const { fixture, git, gitAt, subsrc, subInitialOid, worktree, branch, head, run } = declaredSubmoduleFixture(t)
    const subDir = join(worktree, 'app/deepseek-harness')
    const subGit = join(subDir, '.git')
    let targetRepo = subDir

    rmSync(subGit, { force: true })
    if (kind === 'symlink') {
      const external = join(fixture, `external-${kind}`)
      git('-c', 'protocol.file.allow=always', 'clone', '-q', subsrc, external)
      targetRepo = external
      gitAt(external, 'checkout', '--detach', '-q', subInitialOid)
      symlinkSync(join(external, '.git'), subGit)
    } else {
      gitAt(subDir, 'init', '-b', 'main')
      gitAt(subDir, 'fetch', '-q', subsrc, subInitialOid)
      gitAt(subDir, 'checkout', '--force', '--detach', '-q', subInitialOid)
    }

    gitAt(targetRepo, 'config', 'user.name', 'ext')
    gitAt(targetRepo, 'config', 'user.email', 'ext@example.test')
    gitAt(targetRepo, 'checkout', '-qb', 'local-draft')
    writeFileSync(join(targetRepo, 'secret.txt'), `keep ${kind}\n`)
    gitAt(targetRepo, 'add', 'secret.txt')
    gitAt(targetRepo, 'commit', '-qm', 'ext')
    gitAt(targetRepo, 'checkout', '--detach', '-q', subInitialOid)

    const result = run('remove')
    assert.equal(result.status, 1, `${kind}: ${result.stdout}\n${result.stderr}`)
    assert.match(result.stderr, /must be a regular gitfile/)
    assert.equal(existsSync(worktree), true)
    assert.equal(gitAt(targetRepo, 'show', 'local-draft:secret.txt').trim(), `keep ${kind}`)
    assert.equal(git('rev-parse', `refs/heads/${branch}`), head)
  }
})

test('verified squash cleanup: retains worktree when submodule modules tree contains undeclared entries', (t) => {
  for (const kind of ['root-stray-file', 'prefix-stray-file', 'nested-modules']) {
    const { git, worktree, branch, head, run } = declaredSubmoduleFixture(t)
    const gitdir = git('-C', worktree, 'rev-parse', '--absolute-git-dir')
    const stray = kind === 'root-stray-file'
      ? join(gitdir, 'modules/stray.txt')
      : kind === 'prefix-stray-file'
        ? join(gitdir, 'modules/app/stray.txt')
        : join(gitdir, 'modules/app/deepseek-harness/modules/nested')
    if (kind === 'nested-modules') mkdirSync(stray, { recursive: true })
    else writeFileSync(stray, 'keep stray metadata\n')

    const result = run('remove')
    assert.equal(result.status, 1, `${kind}: ${result.stdout}\n${result.stderr}`)
    assert.match(result.stderr, /undeclared submodule metadata|nested submodule metadata/)
    assert.equal(existsSync(stray), true)
    assert.equal(existsSync(worktree), true)
    assert.equal(git('rev-parse', `refs/heads/${branch}`), head)
  }
})

test('verified squash cleanup: retains worktree when nested checkout scan fails (fail-closed)', (t) => {
  const { bin, git, worktree, branch, head, run } = declaredSubmoduleFixture(t)
  const realFind = execFileSync('/bin/sh', ['-c', 'command -v find'], { encoding: 'utf8' }).trim()
  writeFileSync(
    join(bin, 'find'),
    `#!/bin/sh\ncase "$*" in\n  *"-mindepth 2 -name .git"*) exit 1 ;;\nesac\nexec "${realFind}" "$@"\n`,
    { mode: 0o755 },
  )

  const result = run('remove')
  assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`)
  assert.match(result.stderr, /cannot check .* for nested Git checkouts/)
  assert.equal(existsSync(worktree), true)
  assert.equal(git('rev-parse', `refs/heads/${branch}`), head)
})

test('ephemeral run-build: auto-removes clean detached build worktree on exit 0 including with clean submodule', (t) => {
  const { repo, bin, git } = createFixture(t, { withContract: false })
  writeFileSync(join(repo, '.gitignore'), '.worktrees/\ndist/\n')
  git('add', '.gitignore')
  git('commit', '-m', 'ignore dist')
  git('push', 'origin', 'main')

  const runBuild = (args, extraEnv = {}) => spawnSync('/bin/bash', ['scripts/worktree.sh', 'run-build', ...args], {
    cwd: repo,
    encoding: 'utf8',
    env: Object.assign({}, process.env, { PATH: `${bin}:${process.env.PATH}`, OMNIMUX_SAG_INDEX: '0' }, extraEnv),
  })

  const releaseRes = runBuild(['release-build-1-0-0', '--', '/bin/sh', '-c', 'mkdir -p dist && echo dmg > dist/app.dmg && test "$OMNIMUX_BUILD_NAME" = "release-build-1-0-0"'])
  assert.equal(releaseRes.status, 0, `${releaseRes.stdout}\n${releaseRes.stderr}`)
  assert.equal(existsSync(join(repo, '.worktrees/release-build-1-0-0')), false)
  assert.doesNotMatch(git('worktree', 'list', '--porcelain'), /release-build-1-0-0/)

  const devRes = runBuild(['dev-build-local', '--ref', 'HEAD', '--', '/bin/sh', '-c', 'test -n "$OMNIMUX_BUILD_WORKTREE" && test -z "$(git symbolic-ref --quiet --short HEAD || true)"'])
  assert.equal(devRes.status, 0, `${devRes.stdout}\n${devRes.stderr}`)
  assert.equal(existsSync(join(repo, '.worktrees/dev-build-local')), false)

  const subFixture = declaredSubmoduleFixture(t)
  const subRun = spawnSync('/bin/bash', [
    'scripts/worktree.sh', 'run-build', 'smoke-build-sub', '--',
    '/bin/sh', '-c', 'git -c protocol.file.allow=always submodule update --init',
  ], {
    cwd: subFixture.repo,
    encoding: 'utf8',
    env: Object.assign({}, process.env, { PATH: `${subFixture.bin}:${process.env.PATH}`, OMNIMUX_SAG_INDEX: '0' }),
  })
  assert.equal(subRun.status, 0, `${subRun.stdout}\n${subRun.stderr}`)
  assert.equal(existsSync(join(subFixture.repo, '.worktrees/smoke-build-sub')), false)
  assert.match(subFixture.git('config', '--get-regexp', '^submodule\\.'), /submodule\.app\/deepseek-harness\.active true/)
})

test('ephemeral run-build: retains worktree on failure, --keep, or dirty/moved/nested state and rejects invalid names', (t) => {
  const { repo, bin, git } = createFixture(t, { withContract: false })
  writeFileSync(join(repo, '.gitignore'), '.worktrees/\nignored-dir/\n')
  git('add', '.gitignore')
  git('commit', '-m', 'ignore ignored-dir')
  git('push', 'origin', 'main')

  const runBuild = (args) => spawnSync('/bin/bash', ['scripts/worktree.sh', 'run-build', ...args], {
    cwd: repo,
    encoding: 'utf8',
    env: Object.assign({}, process.env, { PATH: `${bin}:${process.env.PATH}`, OMNIMUX_SAG_INDEX: '0' }),
  })

  const failRes = runBuild(['release-build-fail', '--', '/bin/sh', '-c', 'echo partial > partial.log; exit 7'])
  assert.equal(failRes.status, 7, `${failRes.stdout}\n${failRes.stderr}`)
  assert.equal(existsSync(join(repo, '.worktrees/release-build-fail/partial.log')), true)

  const keepRes = runBuild(['dev-build-keep', '--keep', '--', '/bin/sh', '-c', 'exit 0'])
  assert.equal(keepRes.status, 0, `${keepRes.stdout}\n${keepRes.stderr}`)
  assert.equal(existsSync(join(repo, '.worktrees/dev-build-keep')), true)

  const dirtyRes = runBuild(['release-build-dirty', '--', '/bin/sh', '-c', 'echo stray > stray.txt'])
  assert.equal(dirtyRes.status, 1, `${dirtyRes.stdout}\n${dirtyRes.stderr}`)
  assert.match(dirtyRes.stderr, /uncommitted changes/)
  assert.equal(existsSync(join(repo, '.worktrees/release-build-dirty/stray.txt')), true)

  const movedRes = runBuild(['smoke-build-moved', '--', '/bin/sh', '-c', 'git commit --allow-empty -qm moved'])
  assert.equal(movedRes.status, 1, `${movedRes.stdout}\n${movedRes.stderr}`)
  assert.match(movedRes.stderr, /moved or attached a branch/)
  assert.equal(existsSync(join(repo, '.worktrees/smoke-build-moved')), true)

  const attachedRes = runBuild(['release-build-branch', '--', '/bin/sh', '-c', 'git switch -qc attached-side'])
  assert.equal(attachedRes.status, 1, `${attachedRes.stdout}\n${attachedRes.stderr}`)
  assert.match(attachedRes.stderr, /moved or attached a branch/)
  assert.equal(existsSync(join(repo, '.worktrees/release-build-branch')), true)

  const nestedRes = runBuild(['dev-build-nested', '--', '/bin/sh', '-c', 'mkdir -p ignored-dir && git -C ignored-dir init -q'])
  assert.equal(nestedRes.status, 1, `${nestedRes.stdout}\n${nestedRes.stderr}`)
  assert.match(nestedRes.stderr, /nested Git checkout/)
  assert.equal(existsSync(join(repo, '.worktrees/dev-build-nested/ignored-dir/.git')), true)

  const badName = runBuild(['feat-not-ephemeral', '--', '/bin/sh', '-c', 'exit 0'])
  assert.equal(badName.status, 1)
  assert.match(badName.stderr, /ephemeral build name must match/)

  const badFlag = runBuild(['release-build-flag', '--force', '--', '/bin/sh', '-c', 'exit 0'])
  assert.equal(badFlag.status, 1)
  assert.match(badFlag.stderr, /not supported/)
})

test('worktree remove --ephemeral: cleans merged detached build worktrees and rejects unmerged, dirty, or attached ones', (t) => {
  const { repo, bin, git, gitAt } = declaredSubmoduleFixture(t)
  const runRemove = (args) => spawnSync('/bin/bash', ['scripts/worktree.sh', 'remove', ...args], {
    cwd: repo,
    encoding: 'utf8',
    env: Object.assign({}, process.env, { PATH: `${bin}:${process.env.PATH}`, OMNIMUX_SAG_INDEX: '0' }),
  })

  const mergedWt = join(repo, '.worktrees/release-build-merged')
  git('worktree', 'add', '--detach', mergedWt, 'origin/main')
  gitAt(mergedWt, '-c', 'protocol.file.allow=always', 'submodule', 'update', '--init')
  const ok = runRemove(['release-build-merged', '--ephemeral'])
  assert.equal(ok.status, 0, `${ok.stdout}\n${ok.stderr}`)
  assert.equal(existsSync(mergedWt), false)
  assert.match(git('config', '--get-regexp', '^submodule\\.'), /submodule\.app\/deepseek-harness\.active true/)

  const aheadWt = join(repo, '.worktrees/release-build-ahead')
  git('worktree', 'add', '--detach', aheadWt, 'origin/main')
  gitAt(aheadWt, 'commit', '--allow-empty', '-qm', 'unmerged build commit')
  const aheadRes = runRemove(['release-build-ahead', '--ephemeral'])
  assert.equal(aheadRes.status, 1, `${aheadRes.stdout}\n${aheadRes.stderr}`)
  assert.match(aheadRes.stderr, /not merged into/)
  assert.equal(existsSync(aheadWt), true)

  const dirtyWt = join(repo, '.worktrees/dev-build-dirty')
  git('worktree', 'add', '--detach', dirtyWt, 'origin/main')
  writeFileSync(join(dirtyWt, 'leftover.txt'), 'keep\n')
  const dirtyRes = runRemove(['dev-build-dirty', '--ephemeral'])
  assert.equal(dirtyRes.status, 1, `${dirtyRes.stdout}\n${dirtyRes.stderr}`)
  assert.match(dirtyRes.stderr, /uncommitted changes/)
  assert.equal(existsSync(dirtyWt), true)

  const attachedWt = join(repo, '.worktrees/smoke-build-attached')
  git('worktree', 'add', '-b', 'agent/smoke-build-attached', attachedWt, 'origin/main')
  const attachedRes = runRemove(['smoke-build-attached', '--ephemeral'])
  assert.equal(attachedRes.status, 1, `${attachedRes.stdout}\n${attachedRes.stderr}`)
  assert.match(attachedRes.stderr, /attached to a branch/)
  assert.equal(existsSync(attachedWt), true)

  const wrongNameRes = runRemove(['submodule-feature', '--ephemeral'])
  assert.equal(wrongNameRes.status, 1)
  assert.match(wrongNameRes.stderr, /--ephemeral only allows/)

  const conflictRes = runRemove(['release-build-ahead', '--ephemeral', '--pr', '91'])
  assert.equal(conflictRes.status, 1)
  assert.match(conflictRes.stderr, /cannot be combined with --pr/)
})

test('worktree audit: reports detached build trees, orphans, external worktrees, and disk usage read-only', (t) => {
  const { fixture, repo, bin, git, gitAt } = createFixture(t, { withContract: false })

  const attachedWt = join(repo, '.worktrees/attached-merged')
  const releaseWt = join(repo, '.worktrees/release-build-2-0-0')
  const dirtyDetachedWt = join(repo, '.worktrees/detached-dirty')
  const aheadDetachedWt = join(repo, '.worktrees/detached-ahead')
  const orphanDir = join(repo, '.worktrees/orphan-dir')
  const orphanLink = join(repo, '.worktrees/orphan-link')
  const externalWt = join(fixture, 'external-wt')

  git('worktree', 'add', '-b', 'agent/attached-merged', attachedWt, 'origin/main')
  git('worktree', 'add', '--detach', releaseWt, 'origin/main')
  git('worktree', 'add', '--detach', dirtyDetachedWt, 'origin/main')
  writeFileSync(join(dirtyDetachedWt, 'unsaved.txt'), 'keep\n')
  git('worktree', 'add', '--detach', aheadDetachedWt, 'origin/main')
  gitAt(aheadDetachedWt, 'commit', '--allow-empty', '-qm', 'unmerged')
  mkdirSync(orphanDir, { recursive: true })
  writeFileSync(join(orphanDir, 'payload.txt'), 'orphan payload\n')
  symlinkSync('/nonexistent/target', orphanLink)
  git('worktree', 'add', '-b', 'agent/external-wt', externalWt, 'origin/main')

  mkdirSync(join(repo, '.tmp'), { recursive: true })
  writeFileSync(join(repo, '.tmp/stale.log'), 'tmp payload\n')
  mkdirSync(join(repo, 'app/dsh-desktop-next/dist/mac-release'), { recursive: true })
  writeFileSync(join(repo, 'app/dsh-desktop-next/dist/mac-release/old.dmg'), 'dmg bytes\n')

  const res = spawnSync('/bin/bash', ['scripts/worktree.sh', 'audit'], {
    cwd: repo,
    encoding: 'utf8',
    env: Object.assign({}, process.env, { PATH: `${bin}:${process.env.PATH}`, OMNIMUX_SAG_INDEX: '0' }),
  })

  assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`)
  assert.match(res.stdout, /attached-merged.*待核对合入 PR/)
  assert.match(res.stdout, /release-build-2-0-0.*HEAD@[0-9a-f]+.*游离构建树：已落入 origin\/main，可清理/)
  assert.match(res.stdout, /remove release-build-2-0-0 --ephemeral/)
  assert.match(res.stdout, /detached-dirty.*保留：游离 HEAD，有未提交改动/)
  assert.match(res.stdout, /detached-ahead.*保留：分离 HEAD（ahead=1）/)
  assert.match(res.stdout, /orphan-dir.*孤儿目录：未在 git worktree 登记/)
  assert.match(res.stdout, /orphan-link.*孤儿软链：未在 git worktree 登记/)
  assert.match(res.stdout, /外置工作树（不在 \.worktrees\/ 下）/)
  assert.match(res.stdout, /external-wt/)
  assert.match(res.stdout, /磁盘占用汇总/)
  assert.match(res.stdout, /\.worktrees\/ 总占用:.*共 6 个；游离 HEAD 3 个，可清理临时构建树 1 个，孤儿 2 个/)
  assert.match(res.stdout, /\.git\/worktrees 元数据占用:/)
  assert.match(res.stdout, /外置工作树总占用:.*共 1 个/)
  assert.match(res.stdout, /clean-tmp\.mjs --stale --dry-run/)

  // Strictly read-only: every entry created above must remain untouched.
  for (const retained of [attachedWt, releaseWt, dirtyDetachedWt, aheadDetachedWt, orphanDir, externalWt, join(repo, '.tmp/stale.log'), join(repo, 'app/dsh-desktop-next/dist/mac-release/old.dmg')]) {
    assert.equal(existsSync(retained), true, `${retained} must not be deleted by audit`)
  }
})

test('worktree audit, run-build, and remove --ephemeral work from plugins/ subdir and report missing .worktrees/', (t) => {
  const { fixture, repo, bin, git } = createFixture(t, { withContract: false })
  const pluginsDir = join(repo, 'plugins')
  mkdirSync(pluginsDir, { recursive: true })
  writeFileSync(join(pluginsDir, '.gitkeep'), '')
  git('add', 'plugins/.gitkeep')
  git('commit', '-m', 'add plugins subdir')
  git('push', 'origin', 'main')

  const missingWt = join(repo, '.worktrees/release-build-missing')
  git('worktree', 'add', '--detach', missingWt, 'origin/main')
  rmSync(missingWt, { recursive: true, force: true })

  const runFromPlugins = (args) => spawnSync('/bin/bash', ['../scripts/worktree.sh', ...args], {
    cwd: pluginsDir,
    encoding: 'utf8',
    env: Object.assign({}, process.env, { PATH: `${bin}:${process.env.PATH}`, OMNIMUX_SAG_INDEX: '0' }),
  })

  const auditRes = runFromPlugins(['audit'])
  assert.equal(auditRes.status, 0, `${auditRes.stdout}\n${auditRes.stderr}`)
  assert.match(auditRes.stdout, /release-build-missing.*\(missing\).*缺失目录（可运行 worktree\.sh prune 清理登记）/)
  assert.equal(existsSync(join(fixture, '.worktrees')), false, 'PRIMARY_ROOT must stay inside repo, never repo/..')

  const emptyRef = runFromPlugins(['run-build', 'release-build-emptyref', '--ref', '', '--', '/bin/sh', '-c', 'exit 0'])
  assert.equal(emptyRef.status, 1)
  assert.match(emptyRef.stderr, /missing argument for --ref/)

  const buildFromPlugins = runFromPlugins(['run-build', 'release-build-plugins-cwd', '--', '/bin/sh', '-c', 'exit 0'])
  assert.equal(buildFromPlugins.status, 0, `${buildFromPlugins.stdout}\n${buildFromPlugins.stderr}`)
  assert.equal(existsSync(join(repo, '.worktrees/release-build-plugins-cwd')), false)
  assert.equal(existsSync(join(fixture, '.worktrees')), false)

  const manualWt = join(repo, '.worktrees/dev-build-plugins-cwd')
  git('worktree', 'add', '--detach', manualWt, 'origin/main')
  const remFromPlugins = runFromPlugins(['remove', 'dev-build-plugins-cwd', '--ephemeral'])
  assert.equal(remFromPlugins.status, 0, `${remFromPlugins.stdout}\n${remFromPlugins.stderr}`)
  assert.equal(existsSync(manualWt), false)
})

test('worktree clean sweeps clean merged ephemeral build worktrees while retaining dirty, unmerged, or non-ephemeral detached ones', (t) => {
  const { repo, bin, git, gitAt } = declaredSubmoduleFixture(t)
  const mergedBuild = join(repo, '.worktrees/dev-build-cleanable')
  const dirtyBuild = join(repo, '.worktrees/release-build-dirty')
  const unmergedBuild = join(repo, '.worktrees/smoke-build-unmerged')
  const plainDetached = join(repo, '.worktrees/manual-detached')

  git('worktree', 'add', '--detach', mergedBuild, 'origin/main')
  gitAt(mergedBuild, '-c', 'protocol.file.allow=always', 'submodule', 'update', '--init')

  git('worktree', 'add', '--detach', dirtyBuild, 'origin/main')
  writeFileSync(join(dirtyBuild, 'dirty.txt'), 'keep\n')

  git('worktree', 'add', '--detach', unmergedBuild, 'origin/main')
  gitAt(unmergedBuild, 'commit', '--allow-empty', '-qm', 'unmerged build')

  git('worktree', 'add', '--detach', plainDetached, 'origin/main')

  const res = spawnSync('/bin/bash', ['scripts/worktree.sh', 'clean'], {
    cwd: repo,
    encoding: 'utf8',
    env: Object.assign({}, process.env, { PATH: `${bin}:${process.env.PATH}`, OMNIMUX_SAG_INDEX: '0' }),
  })
  assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`)
  assert.equal(existsSync(mergedBuild), false, 'clean merged ephemeral build worktree must be swept by clean')
  assert.equal(existsSync(dirtyBuild), true, 'dirty ephemeral build worktree must be retained')
  assert.equal(existsSync(unmergedBuild), true, 'unmerged ephemeral build worktree must be retained')
  assert.equal(existsSync(plainDetached), true, 'non-ephemeral detached worktree must be retained')
})

test('worktree audit detects squash-merged PRs, guards mismatched local HEADs, and supports --offline', (t) => {
  const { fixture, repo, bin, git, gitAt } = createFixture(t, { withContract: false })

  const squashedWt = join(repo, '.worktrees/squashed-release')
  const mismatchWt = join(repo, '.worktrees/mismatched-release')
  const unmergedWt = join(repo, '.worktrees/local-only')

  git('worktree', 'add', '-b', 'chore/squashed-release', squashedWt, 'origin/main')
  writeFileSync(join(squashedWt, 'rel.txt'), 'v1\n')
  gitAt(squashedWt, 'add', 'rel.txt')
  gitAt(squashedWt, 'commit', '-m', 'chore: release')
  const squashedHead = gitAt(squashedWt, 'rev-parse', 'HEAD')

  git('worktree', 'add', '-b', 'chore/mismatched-release', mismatchWt, 'origin/main')
  writeFileSync(join(mismatchWt, 'mis.txt'), 'v1\n')
  gitAt(mismatchWt, 'add', 'mis.txt')
  gitAt(mismatchWt, 'commit', '-m', 'chore: mismatch')

  git('worktree', 'add', '-b', 'feat/local-only', unmergedWt, 'origin/main')
  writeFileSync(join(unmergedWt, 'loc.txt'), 'v1\n')
  gitAt(unmergedWt, 'add', 'loc.txt')
  gitAt(unmergedWt, 'commit', '-m', 'feat: local')

  const ghLog = join(fixture, 'gh-audit.log')
  writeFileSync(
    join(bin, 'gh'),
    `#!/bin/sh
printf '%s\\n' "$*" >> ${JSON.stringify(ghLog)}
case "$*" in
  *'--head chore/squashed-release'*)
    printf '${squashedHead}\\t998\\n'
    ;;
  *'--head chore/mismatched-release'*)
    printf '0000000000000000000000000000000000000000\\t999\\n'
    ;;
  *)
    ;;
esac
`,
    { mode: 0o755 },
  )

  const onlineRes = spawnSync('/bin/bash', ['scripts/worktree.sh', 'audit'], {
    cwd: repo,
    encoding: 'utf8',
    env: Object.assign({}, process.env, { PATH: `${bin}:${process.env.PATH}`, OMNIMUX_SAG_INDEX: '0' }),
  })
  assert.equal(onlineRes.status, 0, `${onlineRes.stdout}\n${onlineRes.stderr}`)
  assert.match(onlineRes.stdout, /squashed-release.*已压缩合并 PR #998，可清理/)
  assert.match(onlineRes.stdout, /remove squashed-release --pr 998/)
  assert.match(onlineRes.stdout, /mismatched-release.*保留：ahead=1（同名 PR #999 已合入，但本地 HEAD 不一致）/)
  assert.match(onlineRes.stdout, /local-only.*保留：ahead=1\b/)
  assert.match(onlineRes.stdout, /已压缩合并可清理 1 个/)
  assert.equal(existsSync(ghLog), true)

  rmSync(ghLog, { force: true })
  const offlineRes = spawnSync('/bin/bash', ['scripts/worktree.sh', 'audit', '--offline'], {
    cwd: repo,
    encoding: 'utf8',
    env: Object.assign({}, process.env, { PATH: `${bin}:${process.env.PATH}`, OMNIMUX_SAG_INDEX: '0' }),
  })
  assert.equal(offlineRes.status, 0, `${offlineRes.stdout}\n${offlineRes.stderr}`)
  assert.match(offlineRes.stdout, /squashed-release.*保留：ahead=1\b/)
  assert.equal(existsSync(ghLog), false, '--offline must not invoke gh')

  const badFlag = spawnSync('/bin/bash', ['scripts/worktree.sh', 'audit', '--bogus'], {
    cwd: repo,
    encoding: 'utf8',
    env: Object.assign({}, process.env, { PATH: `${bin}:${process.env.PATH}`, OMNIMUX_SAG_INDEX: '0' }),
  })
  assert.equal(badFlag.status, 1)
  assert.match(badFlag.stderr, /unknown flag for audit/)
})

function buildIsolatedHomeEnv(bin, fakeHome, extraEnv = {}) {
  const env = Object.assign({}, process.env, {
    HOME: fakeHome,
    PATH: `${bin}:${process.env.PATH}`,
    OMNIMUX_SAG_INDEX: '0',
  }, extraEnv)
  delete env.OMNIMUX_DEV_SNAPSHOT
  return env
}

function prepareMonorepoBranch(t, { name, pr, seedFiles, mutate, snapshotFiles, symlinkFiles = [], extraEnv = {} }) {
  const f = createFixture(t, { withContract: true })
  const fakeHome = join(f.fixture, 'home')
  const snapDir = join(fakeHome, '.omnimux-dev/profiles/omnimux/.materialize-snapshots/plugins/omnimux')
  for (const [relPath, content] of Object.entries(seedFiles)) {
    const abs = join(f.repo, relPath)
    mkdirSync(dirname(abs), { recursive: true })
    writeFileSync(abs, content)
  }
  f.git('add', '.')
  f.git('commit', '-m', `seed: ${name}`)
  f.git('push', 'origin', 'main')
  const wt = join(f.repo, `.worktrees/${name}`)
  f.git('worktree', 'add', '-b', `agent/${name}`, wt)
  mutate(wt, f.git)
  const head = f.git('-C', wt, 'rev-parse', 'HEAD')
  f.git('push', '--set-upstream', 'origin', `agent/${name}`)
  execFileSync('git', ['--git-dir', f.remote, 'update-ref', 'refs/heads/main', head], { encoding: 'utf8' })
  writeFileSync(join(f.bin, 'gh'), `#!/bin/sh\ncase "$*" in\n  *'--json state -q .state'*) echo 'MERGED' ;;\n  *) printf 'MERGED\\tagent/${name}\\t${head}\\tmain\\t${head}\\n' ;;\nesac\n`, { mode: 0o755 })
  mkdirSync(snapDir, { recursive: true })
  for (const [relPath, content] of Object.entries(snapshotFiles)) {
    const abs = join(snapDir, relPath)
    mkdirSync(dirname(abs), { recursive: true })
    writeFileSync(abs, content)
  }
  for (const linkSpec of symlinkFiles) {
    const abs = join(snapDir, linkSpec.relPath)
    mkdirSync(dirname(abs), { recursive: true })
    symlinkSync(linkSpec.target, abs)
  }
  const run = (overrideEnv = {}) => spawnSync('/bin/bash', ['scripts/worktree.sh', 'remove', name, '--pr', String(pr)], {
    cwd: f.repo,
    encoding: 'utf8',
    env: buildIsolatedHomeEnv(f.bin, fakeHome, Object.assign({}, extraEnv, overrideEnv)),
  })
  return { f, fakeHome, snapDir, run }
}

test('remove skips reinstall when monorepo plugins/plugins snapshot matches runtime files despite unshipped tests and docs', (t) => {
  const f = createFixture(t, { withContract: true })
  const fakeHome = join(f.fixture, 'home')
  const snapDir = join(fakeHome, '.omnimux-dev/profiles/omnimux/.materialize-snapshots/plugins/omnimux-video')
  const pkgJson = '{"name":"omnimux-video"}\n'
  const indexJs = 'export const video = 1\n'
  f.mergeFeature('mono-skip', {
    'plugins/plugins/omnimux-video/package.json': pkgJson,
    'plugins/plugins/omnimux-video/src/index.js': indexJs,
    'plugins/plugins/omnimux-video/src/engine/demo.test.js': 'import test from "node:test"\n',
    'plugins/plugins/omnimux-video/src/engine/demo.spec.js': 'import test from "node:test"\n',
    'plugins/plugins/omnimux-video/README.md': '# omnimux-video\n',
    'plugins/plugins/omnimux-video/scripts/run-tests.mjs': '// test runner\n',
  })
  mkdirSync(join(snapDir, 'src'), { recursive: true })
  writeFileSync(join(snapDir, 'package.json'), pkgJson)
  writeFileSync(join(snapDir, 'src/index.js'), indexJs)

  const env = buildIsolatedHomeEnv(f.bin, fakeHome)
  const result = spawnSync('/bin/bash', ['scripts/worktree.sh', 'remove', 'mono-skip', '--pr', '9401'], {
    cwd: f.repo,
    encoding: 'utf8',
    env,
  })
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  assert.match(result.stdout, /无需重复安装/)
  assert.equal(existsSync(join(f.repo, 'sync_receipt.txt')), false, 'must not reinstall already-current monorepo snapshot')
  assert.equal(existsSync(join(f.repo, '.worktrees/mono-skip')), false)
})

test('remove skips already-current monorepo plugins and syncs only stale ones', (t) => {
  const f = createFixture(t, { withContract: true })
  const fakeHome = join(f.fixture, 'home')
  const videoSnap = join(fakeHome, '.omnimux-dev/profiles/omnimux/.materialize-snapshots/plugins/omnimux-video')
  const clipSnap = join(fakeHome, '.omnimux-dev/profiles/omnimux/.materialize-snapshots/plugins/omnimux-clip')
  const videoPkg = '{"name":"omnimux-video"}\n'
  const clipPkg = '{"name":"omnimux-clip"}\n'
  const videoSrc = 'export const video = 2\n'
  const clipSkillNew = '# clip-recreate v2\n'
  f.mergeFeature('mono-partial', {
    'plugins/plugins/omnimux-video/package.json': videoPkg,
    'plugins/plugins/omnimux-video/src/index.js': videoSrc,
    'plugins/plugins/omnimux-clip/package.json': clipPkg,
    'plugins/plugins/omnimux-clip/skills/clip-recreate/SKILL.md': clipSkillNew,
  })
  mkdirSync(join(videoSnap, 'src'), { recursive: true })
  writeFileSync(join(videoSnap, 'package.json'), videoPkg)
  writeFileSync(join(videoSnap, 'src/index.js'), videoSrc)
  mkdirSync(join(clipSnap, 'skills/clip-recreate'), { recursive: true })
  writeFileSync(join(clipSnap, 'package.json'), clipPkg)
  writeFileSync(join(clipSnap, 'skills/clip-recreate/SKILL.md'), '# clip-recreate v1\n')

  const env = buildIsolatedHomeEnv(f.bin, fakeHome)
  const result = spawnSync('/bin/bash', ['scripts/worktree.sh', 'remove', 'mono-partial', '--pr', '9402'], {
    cwd: f.repo,
    encoding: 'utf8',
    env,
  })
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  assert.match(result.stdout, /omnimux-video.*跳过重复安装/)
  assert.equal(readFileSync(join(f.repo, 'sync_receipt.txt'), 'utf8').trim(), 'SYNC_CALLED: omnimux-clip')
})

test('remove handles monorepo runtime renames and moves to non-runtime scripts accurately', (t) => {
  // Subcase A1: runtime rename where snapshot still holds old.js -> must reinstall
  const f1 = createFixture(t, { withContract: true })
  const home1 = join(f1.fixture, 'home')
  const snap1 = join(home1, '.omnimux-dev/profiles/omnimux/.materialize-snapshots/plugins/omnimux')
  mkdirSync(join(f1.repo, 'plugins/plugins/omnimux/src'), { recursive: true })
  writeFileSync(join(f1.repo, 'plugins/plugins/omnimux/package.json'), '{"name":"omnimux"}\n')
  writeFileSync(join(f1.repo, 'plugins/plugins/omnimux/src/old.js'), 'export const moved = 1\n')
  f1.git('add', '.')
  f1.git('commit', '-m', 'seed: omnimux old.js')
  f1.git('push', 'origin', 'main')
  const wt1 = join(f1.repo, '.worktrees/mono-rename-stale')
  f1.git('worktree', 'add', '-b', 'agent/mono-rename-stale', wt1)
  f1.git('-C', wt1, 'mv', 'plugins/plugins/omnimux/src/old.js', 'plugins/plugins/omnimux/src/new.js')
  f1.git('-C', wt1, 'commit', '-m', 'refactor: rename old.js to new.js')
  const head1 = f1.git('-C', wt1, 'rev-parse', 'HEAD')
  f1.git('push', '--set-upstream', 'origin', 'agent/mono-rename-stale')
  execFileSync('git', ['--git-dir', f1.remote, 'update-ref', 'refs/heads/main', head1], { encoding: 'utf8' })
  writeFileSync(join(f1.bin, 'gh'), `#!/bin/sh\ncase "$*" in\n  *'--json state -q .state'*) echo 'MERGED' ;;\n  *) printf 'MERGED\\tagent/mono-rename-stale\\t${head1}\\tmain\\t${head1}\\n' ;;\nesac\n`, { mode: 0o755 })
  mkdirSync(join(snap1, 'src'), { recursive: true })
  writeFileSync(join(snap1, 'src/old.js'), 'export const moved = 1\n')
  writeFileSync(join(snap1, 'src/new.js'), 'export const moved = 1\n')
  const res1 = spawnSync('/bin/bash', ['scripts/worktree.sh', 'remove', 'mono-rename-stale', '--pr', '9403'], {
    cwd: f1.repo,
    encoding: 'utf8',
    env: buildIsolatedHomeEnv(f1.bin, home1),
  })
  assert.equal(res1.status, 0, `${res1.stdout}\n${res1.stderr}`)
  assert.equal(readFileSync(join(f1.repo, 'sync_receipt.txt'), 'utf8').trim(), 'SYNC_CALLED: omnimux')

  // Subcase A2: runtime rename where snapshot already removed old.js and matches new.js -> skip reinstall
  const f2 = createFixture(t, { withContract: true })
  const home2 = join(f2.fixture, 'home')
  const snap2 = join(home2, '.omnimux-dev/profiles/omnimux/.materialize-snapshots/plugins/omnimux')
  mkdirSync(join(f2.repo, 'plugins/plugins/omnimux/src'), { recursive: true })
  writeFileSync(join(f2.repo, 'plugins/plugins/omnimux/package.json'), '{"name":"omnimux"}\n')
  writeFileSync(join(f2.repo, 'plugins/plugins/omnimux/src/old.js'), 'export const moved = 1\n')
  f2.git('add', '.')
  f2.git('commit', '-m', 'seed: omnimux old.js')
  f2.git('push', 'origin', 'main')
  const wt2 = join(f2.repo, '.worktrees/mono-rename-ok')
  f2.git('worktree', 'add', '-b', 'agent/mono-rename-ok', wt2)
  f2.git('-C', wt2, 'mv', 'plugins/plugins/omnimux/src/old.js', 'plugins/plugins/omnimux/src/new.js')
  f2.git('-C', wt2, 'commit', '-m', 'refactor: rename old.js to new.js')
  const head2 = f2.git('-C', wt2, 'rev-parse', 'HEAD')
  f2.git('push', '--set-upstream', 'origin', 'agent/mono-rename-ok')
  execFileSync('git', ['--git-dir', f2.remote, 'update-ref', 'refs/heads/main', head2], { encoding: 'utf8' })
  writeFileSync(join(f2.bin, 'gh'), `#!/bin/sh\ncase "$*" in\n  *'--json state -q .state'*) echo 'MERGED' ;;\n  *) printf 'MERGED\\tagent/mono-rename-ok\\t${head2}\\tmain\\t${head2}\\n' ;;\nesac\n`, { mode: 0o755 })
  mkdirSync(join(snap2, 'src'), { recursive: true })
  writeFileSync(join(snap2, 'src/new.js'), 'export const moved = 1\n')
  const res2 = spawnSync('/bin/bash', ['scripts/worktree.sh', 'remove', 'mono-rename-ok', '--pr', '9404'], {
    cwd: f2.repo,
    encoding: 'utf8',
    env: buildIsolatedHomeEnv(f2.bin, home2),
  })
  assert.equal(res2.status, 0, `${res2.stdout}\n${res2.stderr}`)
  assert.match(res2.stdout, /无需重复安装/)
  assert.equal(existsSync(join(f2.repo, 'sync_receipt.txt')), false, 'clean rename must skip reinstall')

  // Subcase B: runtime file moved to scripts/run-tests.mjs while snapshot still keeps old runtime file -> must reinstall
  const f3 = createFixture(t, { withContract: true })
  const home3 = join(f3.fixture, 'home')
  const snap3 = join(home3, '.omnimux-dev/profiles/omnimux/.materialize-snapshots/plugins/omnimux')
  mkdirSync(join(f3.repo, 'plugins/plugins/omnimux/src'), { recursive: true })
  writeFileSync(join(f3.repo, 'plugins/plugins/omnimux/package.json'), '{"name":"omnimux"}\n')
  writeFileSync(join(f3.repo, 'plugins/plugins/omnimux/src/panel.js'), 'export const panel = 1\n')
  f3.git('add', '.')
  f3.git('commit', '-m', 'seed: omnimux panel.js')
  f3.git('push', 'origin', 'main')
  const wt3 = join(f3.repo, '.worktrees/mono-move-test')
  f3.git('worktree', 'add', '-b', 'agent/mono-move-test', wt3)
  mkdirSync(join(wt3, 'plugins/plugins/omnimux/scripts'), { recursive: true })
  f3.git('-C', wt3, 'mv', 'plugins/plugins/omnimux/src/panel.js', 'plugins/plugins/omnimux/scripts/run-tests.mjs')
  f3.git('-C', wt3, 'commit', '-m', 'chore: move runtime panel to run-tests.mjs')
  const head3 = f3.git('-C', wt3, 'rev-parse', 'HEAD')
  f3.git('push', '--set-upstream', 'origin', 'agent/mono-move-test')
  execFileSync('git', ['--git-dir', f3.remote, 'update-ref', 'refs/heads/main', head3], { encoding: 'utf8' })
  writeFileSync(join(f3.bin, 'gh'), `#!/bin/sh\ncase "$*" in\n  *'--json state -q .state'*) echo 'MERGED' ;;\n  *) printf 'MERGED\\tagent/mono-move-test\\t${head3}\\tmain\\t${head3}\\n' ;;\nesac\n`, { mode: 0o755 })
  mkdirSync(join(snap3, 'src'), { recursive: true })
  writeFileSync(join(snap3, 'src/panel.js'), 'export const panel = 1\n')
  const res3 = spawnSync('/bin/bash', ['scripts/worktree.sh', 'remove', 'mono-move-test', '--pr', '9405'], {
    cwd: f3.repo,
    encoding: 'utf8',
    env: buildIsolatedHomeEnv(f3.bin, home3),
  })
  assert.equal(res3.status, 0, `${res3.stdout}\n${res3.stderr}`)
  assert.equal(readFileSync(join(f3.repo, 'sync_receipt.txt'), 'utf8').trim(), 'SYNC_CALLED: omnimux')
})

test('remove treats monorepo scripts/run-tests.mjs and *.spec.js changes as non-runtime', (t) => {
  const f = createFixture(t, { withContract: true })
  mkdirSync(join(f.repo, 'plugins/plugins/omnimux'), { recursive: true })
  mkdirSync(join(f.repo, 'plugins/plugins/omnimux-video'), { recursive: true })
  writeFileSync(join(f.repo, 'plugins/plugins/omnimux/package.json'), '{"name":"omnimux"}\n')
  writeFileSync(join(f.repo, 'plugins/plugins/omnimux-video/package.json'), '{"name":"omnimux-video"}\n')
  f.git('add', '.')
  f.git('commit', '-m', 'seed: plugin manifests')
  f.git('push', 'origin', 'main')

  f.mergeFeature('mono-non-runtime', {
    'plugins/plugins/omnimux/scripts/run-tests.mjs': '// runner only\n',
    'plugins/plugins/omnimux-video/src/foo.spec.js': 'import test from "node:test"\n',
  })
  const result = spawnSync('/bin/bash', ['scripts/worktree.sh', 'remove', 'mono-non-runtime', '--pr', '9406'], {
    cwd: f.repo,
    encoding: 'utf8',
    env: Object.assign({}, process.env, {
      PATH: `${f.bin}:${process.env.PATH}`,
      OMNIMUX_SAG_INDEX: '0',
      OMNIMUX_DEV_SNAPSHOT: join(f.fixture, 'absent-dev'),
    }),
  })
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  assert.match(result.stdout, /只改了插件文档或测试文件，无需物化/)
  assert.equal(existsSync(join(f.repo, 'sync_receipt.txt')), false)
})

test('remove treats dangling symlink left in Dev snapshot for deleted runtime file as stale', (t) => {
  const stale = prepareMonorepoBranch(t, {
    name: 'mono-dangling-stale',
    pr: 9407,
    seedFiles: {
      'plugins/plugins/omnimux/package.json': '{"name":"omnimux"}\n',
      'plugins/plugins/omnimux/src/legacy.js': 'export const legacy = 1\n',
    },
    mutate: (wt, git) => {
      git('-C', wt, 'rm', 'plugins/plugins/omnimux/src/legacy.js')
      git('-C', wt, 'commit', '-m', 'chore: remove legacy.js')
    },
    snapshotFiles: {},
    symlinkFiles: [
      { relPath: 'src/legacy.js', target: '/nonexistent/omnimux-deleted-target' },
    ],
  })
  const staleRes = stale.run()
  assert.equal(staleRes.status, 0, `${staleRes.stdout}\n${staleRes.stderr}`)
  assert.equal(readFileSync(join(stale.f.repo, 'sync_receipt.txt'), 'utf8').trim(), 'SYNC_CALLED: omnimux')

  const clean = prepareMonorepoBranch(t, {
    name: 'mono-dangling-clean',
    pr: 9408,
    seedFiles: {
      'plugins/plugins/omnimux/package.json': '{"name":"omnimux"}\n',
      'plugins/plugins/omnimux/src/legacy.js': 'export const legacy = 1\n',
    },
    mutate: (wt, git) => {
      git('-C', wt, 'rm', 'plugins/plugins/omnimux/src/legacy.js')
      git('-C', wt, 'commit', '-m', 'chore: remove legacy.js')
    },
    snapshotFiles: {},
  })
  const cleanRes = clean.run()
  assert.equal(cleanRes.status, 0, `${cleanRes.stdout}\n${cleanRes.stderr}`)
  assert.match(cleanRes.stdout, /无需重复安装/)
  assert.equal(existsSync(join(clean.f.repo, 'sync_receipt.txt')), false)
})

test('remove fails closed on truncated R/C diff-tree lines and validates valid C100 copy destination', (t) => {
  const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim()
  const writeGitShim = (binDir) => {
    writeFileSync(
      join(binDir, 'git'),
      `#!/bin/sh\nif [ "\${1:-}" = "-C" ] && [ "\${3:-}" = "diff-tree" ] && [ -n "\${MOCK_DIFF_TREE_OUT:-}" ]; then\n  printf '%b' "\${MOCK_DIFF_TREE_OUT}"\n  exit 0\nfi\nexec '${realGit}' "$@"\n`,
      { mode: 0o755 },
    )
  }

  const truncR = prepareMonorepoBranch(t, {
    name: 'mono-trunc-r',
    pr: 9409,
    seedFiles: {
      'plugins/plugins/omnimux/package.json': '{"name":"omnimux"}\n',
      'plugins/plugins/omnimux/src/old.js': 'export const a = 1\n',
    },
    mutate: (wt, git) => {
      git('-C', wt, 'mv', 'plugins/plugins/omnimux/src/old.js', 'plugins/plugins/omnimux/src/new.js')
      git('-C', wt, 'commit', '-m', 'refactor: rename')
    },
    snapshotFiles: {
      'src/new.js': 'export const a = 1\n',
    },
  })
  writeGitShim(truncR.f.bin)
  const truncRRes = truncR.run({ MOCK_DIFF_TREE_OUT: 'R100\\tplugins/plugins/omnimux/src/old.js\\n' })
  assert.equal(truncRRes.status, 0, `${truncRRes.stdout}\n${truncRRes.stderr}`)
  assert.equal(readFileSync(join(truncR.f.repo, 'sync_receipt.txt'), 'utf8').trim(), 'SYNC_CALLED: omnimux')

  const truncC = prepareMonorepoBranch(t, {
    name: 'mono-trunc-c',
    pr: 9410,
    seedFiles: {
      'plugins/plugins/omnimux/package.json': '{"name":"omnimux"}\n',
      'plugins/plugins/omnimux/src/orig.js': 'export const a = 1\n',
    },
    mutate: (wt, git) => {
      writeFileSync(join(wt, 'plugins/plugins/omnimux/src/copied.js'), 'export const a = 1\n')
      git('-C', wt, 'add', '.')
      git('-C', wt, 'commit', '-m', 'feat: copy orig.js')
    },
    snapshotFiles: {
      'src/orig.js': 'export const a = 1\n',
      'src/copied.js': 'export const a = 1\n',
    },
  })
  writeGitShim(truncC.f.bin)
  const truncCRes = truncC.run({ MOCK_DIFF_TREE_OUT: 'C100\\tplugins/plugins/omnimux/src/orig.js\\n' })
  assert.equal(truncCRes.status, 0, `${truncCRes.stdout}\n${truncCRes.stderr}`)
  assert.equal(readFileSync(join(truncC.f.repo, 'sync_receipt.txt'), 'utf8').trim(), 'SYNC_CALLED: omnimux')

  const copyStale = prepareMonorepoBranch(t, {
    name: 'mono-copy-stale',
    pr: 9411,
    seedFiles: {
      'plugins/plugins/omnimux/package.json': '{"name":"omnimux"}\n',
      'plugins/plugins/omnimux/src/orig.js': 'export const a = 1\n',
    },
    mutate: (wt, git) => {
      writeFileSync(join(wt, 'plugins/plugins/omnimux/src/copied.js'), 'export const a = 1\n')
      git('-C', wt, 'add', '.')
      git('-C', wt, 'commit', '-m', 'feat: copy orig.js')
    },
    snapshotFiles: {
      'src/orig.js': 'export const a = 1\n',
    },
  })
  writeGitShim(copyStale.f.bin)
  const copyStaleRes = copyStale.run({ MOCK_DIFF_TREE_OUT: 'C100\\tplugins/plugins/omnimux/src/orig.js\\tplugins/plugins/omnimux/src/copied.js\\n' })
  assert.equal(copyStaleRes.status, 0, `${copyStaleRes.stdout}\n${copyStaleRes.stderr}`)
  assert.equal(readFileSync(join(copyStale.f.repo, 'sync_receipt.txt'), 'utf8').trim(), 'SYNC_CALLED: omnimux')

  const copyOk = prepareMonorepoBranch(t, {
    name: 'mono-copy-ok',
    pr: 9412,
    seedFiles: {
      'plugins/plugins/omnimux/package.json': '{"name":"omnimux"}\n',
      'plugins/plugins/omnimux/src/orig.js': 'export const a = 1\n',
    },
    mutate: (wt, git) => {
      writeFileSync(join(wt, 'plugins/plugins/omnimux/src/copied.js'), 'export const a = 1\n')
      git('-C', wt, 'add', '.')
      git('-C', wt, 'commit', '-m', 'feat: copy orig.js')
    },
    snapshotFiles: {
      'src/orig.js': 'export const a = 1\n',
      'src/copied.js': 'export const a = 1\n',
    },
  })
  writeGitShim(copyOk.f.bin)
  const copyOkRes = copyOk.run({ MOCK_DIFF_TREE_OUT: 'C100\\tplugins/plugins/omnimux/src/orig.js\\tplugins/plugins/omnimux/src/copied.js\\n' })
  assert.equal(copyOkRes.status, 0, `${copyOkRes.stdout}\n${copyOkRes.stderr}`)
  assert.match(copyOkRes.stdout, /无需重复安装/)
  assert.equal(existsSync(join(copyOk.f.repo, 'sync_receipt.txt')), false)
})

test('remove handles non-runtime to runtime rename and multi-commit monorepo range', (t) => {
  const revMissing = prepareMonorepoBranch(t, {
    name: 'mono-rev-move-stale',
    pr: 9413,
    seedFiles: {
      'plugins/plugins/omnimux/package.json': '{"name":"omnimux"}\n',
      'plugins/plugins/omnimux/scripts/run-tests.mjs': 'export const panel = 2\n',
    },
    mutate: (wt, git) => {
      mkdirSync(join(wt, 'plugins/plugins/omnimux/src'), { recursive: true })
      git('-C', wt, 'mv', 'plugins/plugins/omnimux/scripts/run-tests.mjs', 'plugins/plugins/omnimux/src/panel.js')
      git('-C', wt, 'commit', '-m', 'feat: promote run-tests.mjs to runtime panel.js')
    },
    snapshotFiles: {},
  })
  const revMissingRes = revMissing.run()
  assert.equal(revMissingRes.status, 0, `${revMissingRes.stdout}\n${revMissingRes.stderr}`)
  assert.equal(readFileSync(join(revMissing.f.repo, 'sync_receipt.txt'), 'utf8').trim(), 'SYNC_CALLED: omnimux')

  const revOk = prepareMonorepoBranch(t, {
    name: 'mono-rev-move-ok',
    pr: 9414,
    seedFiles: {
      'plugins/plugins/omnimux/package.json': '{"name":"omnimux"}\n',
      'plugins/plugins/omnimux/scripts/run-tests.mjs': 'export const panel = 2\n',
    },
    mutate: (wt, git) => {
      mkdirSync(join(wt, 'plugins/plugins/omnimux/src'), { recursive: true })
      git('-C', wt, 'mv', 'plugins/plugins/omnimux/scripts/run-tests.mjs', 'plugins/plugins/omnimux/src/panel.js')
      git('-C', wt, 'commit', '-m', 'feat: promote run-tests.mjs to runtime panel.js')
    },
    snapshotFiles: {
      'src/panel.js': 'export const panel = 2\n',
    },
  })
  const revOkRes = revOk.run()
  assert.equal(revOkRes.status, 0, `${revOkRes.stdout}\n${revOkRes.stderr}`)
  assert.match(revOkRes.stdout, /无需重复安装/)
  assert.equal(existsSync(join(revOk.f.repo, 'sync_receipt.txt')), false)

  const multiStale = prepareMonorepoBranch(t, {
    name: 'mono-multi-stale',
    pr: 9415,
    seedFiles: {
      'plugins/plugins/omnimux/package.json': '{"name":"omnimux"}\n',
      'plugins/plugins/omnimux/src/index.js': 'export const v = 1\n',
    },
    mutate: (wt, git) => {
      writeFileSync(join(wt, 'plugins/plugins/omnimux/src/index.js'), 'export const v = 2\n')
      writeFileSync(join(wt, 'plugins/plugins/omnimux/src/temp.js'), 'export const temp = 1\n')
      git('-C', wt, 'add', '.')
      git('-C', wt, 'commit', '-m', 'feat: add temp.js and bump v2')
      git('-C', wt, 'rm', 'plugins/plugins/omnimux/src/temp.js')
      mkdirSync(join(wt, 'plugins/plugins/omnimux/docs'), { recursive: true })
      writeFileSync(join(wt, 'plugins/plugins/omnimux/docs/note.md'), '# note\n')
      git('-C', wt, 'add', '.')
      git('-C', wt, 'commit', '-m', 'chore: remove temp.js and add docs')
    },
    snapshotFiles: {
      'src/index.js': 'export const v = 2\n',
      'src/temp.js': 'export const temp = 1\n',
    },
  })
  const multiStaleRes = multiStale.run()
  assert.equal(multiStaleRes.status, 0, `${multiStaleRes.stdout}\n${multiStaleRes.stderr}`)
  assert.equal(readFileSync(join(multiStale.f.repo, 'sync_receipt.txt'), 'utf8').trim(), 'SYNC_CALLED: omnimux')

  const multiOk = prepareMonorepoBranch(t, {
    name: 'mono-multi-ok',
    pr: 9416,
    seedFiles: {
      'plugins/plugins/omnimux/package.json': '{"name":"omnimux"}\n',
      'plugins/plugins/omnimux/src/index.js': 'export const v = 1\n',
    },
    mutate: (wt, git) => {
      writeFileSync(join(wt, 'plugins/plugins/omnimux/src/index.js'), 'export const v = 2\n')
      writeFileSync(join(wt, 'plugins/plugins/omnimux/src/temp.js'), 'export const temp = 1\n')
      git('-C', wt, 'add', '.')
      git('-C', wt, 'commit', '-m', 'feat: add temp.js and bump v2')
      git('-C', wt, 'rm', 'plugins/plugins/omnimux/src/temp.js')
      mkdirSync(join(wt, 'plugins/plugins/omnimux/docs'), { recursive: true })
      writeFileSync(join(wt, 'plugins/plugins/omnimux/docs/note.md'), '# note\n')
      git('-C', wt, 'add', '.')
      git('-C', wt, 'commit', '-m', 'chore: remove temp.js and add docs')
    },
    snapshotFiles: {
      'src/index.js': 'export const v = 2\n',
    },
  })
  const multiOkRes = multiOk.run()
  assert.equal(multiOkRes.status, 0, `${multiOkRes.stdout}\n${multiOkRes.stderr}`)
  assert.match(multiOkRes.stdout, /无需重复安装/)
  assert.equal(existsSync(join(multiOk.f.repo, 'sync_receipt.txt')), false)
})
