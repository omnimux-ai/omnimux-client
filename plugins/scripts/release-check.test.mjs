import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  auditPackPayload,
  checkManifest,
  classifyPublishState,
  formatResults,
  listPublishablePackages,
  normalizeRepositoryUrl,
  parseArguments,
  parseNpmPackJson,
  runReleaseCheck,
  runReleaseCheckAll,
  scanTextForSecrets,
} from './release-check.mjs'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

const MANIFEST = {
  name: 'omnimux',
  version: '0.1.8',
  repository: {
    type: 'git',
    url: 'git+https://github.com/omnimux-ai/omnimux-client.git',
    directory: 'plugins/plugins/omnimux',
  },
}

const NOT_PUBLISHED = { status: 1, stderr: 'npm error code E404\nnpm error 404 Not Found' }
const PUBLISHED = { status: 0, stdout: '0.1.8\n' }
const VALID_TIERS = {
  tiers: {
    infrastructure: ['dsh-better-sidebar'],
    preview: ['omnimux', 'omnimux-workflow'],
    beta: ['omnimux-analytics'],
    alpha: [],
    retired: [],
  },
}

const DEFAULT_PACK = [{
  name: 'omnimux',
  version: '0.1.8',
  size: 12_345,
  unpackedSize: 45_678,
  files: [
    { path: 'package.json', size: 1200 },
    { path: 'LICENSE', size: 1000 },
    { path: 'src/index.js', size: 500 },
  ],
}]

function makeDeps(overrides = {}) {
  const manifest = overrides.manifest ?? MANIFEST
  return {
    fileExists: () => true,
    readFile: path => {
      if (path.endsWith('plugin-tiers.json')) return JSON.stringify(VALID_TIERS)
      if (path.endsWith('package.json')) return JSON.stringify(manifest)
      return 'export const ok = true\n'
    },
    gitBranch: () => 'main',
    gitStatus: () => '',
    gitRemoteUrl: () => 'https://github.com/omnimux-ai/omnimux-client.git',
    verifySource: () => ({ ok: true, problems: [] }),
    npmPackDryRun: () => overrides.pack ?? { status: 0, stdout: JSON.stringify(DEFAULT_PACK), stderr: '' },
    npmView: () => overrides.view ?? NOT_PUBLISHED,
    actionlint: () => overrides.lint ?? { status: 'pass', output: '' },
    ...overrides.deps,
  }
}

function runCheck(overrides = {}) {
  return runReleaseCheck({
    packageDir: 'plugins/plugins/omnimux',
    repoRoot: '/repo',
    allowPublished: overrides.allowPublished ?? false,
    deps: makeDeps(overrides),
  })
}

const failedIds = result => result.results.filter(item => item.status === 'fail').map(item => item.id)

test('parseArguments defaults to plugins/plugins/omnimux and accepts a package name or a path', () => {
  assert.deepEqual(parseArguments([]), { mode: 'single', packageDir: 'plugins/plugins/omnimux', allowPublished: false, requireBuilt: false, json: false })
  assert.deepEqual(parseArguments(['omnimux']), { mode: 'single', packageDir: 'plugins/plugins/omnimux', allowPublished: false, requireBuilt: false, json: false })
  assert.deepEqual(parseArguments(['plugins/plugins/omnimux']), { mode: 'single', packageDir: 'plugins/plugins/omnimux', allowPublished: false, requireBuilt: false, json: false })
  assert.deepEqual(parseArguments(['./plugins/plugins/omnimux/']), { mode: 'single', packageDir: 'plugins/plugins/omnimux', allowPublished: false, requireBuilt: false, json: false })
  assert.deepEqual(parseArguments(['omnimux', '--allow-published']), { mode: 'single', packageDir: 'plugins/plugins/omnimux', allowPublished: true, requireBuilt: false, json: false })
  assert.deepEqual(parseArguments(['omnimux', '--require-built']), { mode: 'single', packageDir: 'plugins/plugins/omnimux', allowPublished: false, requireBuilt: true, json: false })
})

test('parseArguments supports --all and --list for the whole release set', () => {
  assert.deepEqual(parseArguments(['--all']), { mode: 'all', packageDir: null, allowPublished: false, requireBuilt: false, json: false })
  assert.deepEqual(parseArguments(['--all', '--allow-published', '--require-built']), { mode: 'all', packageDir: null, allowPublished: true, requireBuilt: true, json: false })
  assert.deepEqual(parseArguments(['--list']), { mode: 'list', packageDir: null, allowPublished: false, requireBuilt: false, json: false })
  assert.deepEqual(parseArguments(['--list', '--json']), { mode: 'list', packageDir: null, allowPublished: false, requireBuilt: false, json: true })
  assert.throws(() => parseArguments(['--all', '--list']), /不能同时使用/)
  assert.throws(() => parseArguments(['--all', 'omnimux']), /不接受包参数/)
  assert.throws(() => parseArguments(['--json']), /只能与 --list/)
})

test('parseArguments rejects unknown flags, extra positional arguments and out-of-repo paths', () => {
  assert.throws(() => parseArguments(['--nope']), /未知参数/)
  assert.throws(() => parseArguments(['omnimux', 'other']), /只接受一个包参数/)
  assert.throws(() => parseArguments(['../outside']), /包路径必须是 plugins\/plugins\/<name>/)
  assert.throws(() => parseArguments(['/abs/path']), /包路径必须是 plugins\/plugins\/<name>/)
  assert.throws(() => parseArguments(['plugins/omnimux']), /包路径必须是 plugins\/plugins\/<name>/)
})

test('normalizeRepositoryUrl folds the forms npm writes into one https url', () => {
  const expected = 'https://github.com/omnimux-ai/omnimux-client'
  for (const raw of [
    'git+https://github.com/omnimux-ai/omnimux-client.git',
    'https://github.com/omnimux-ai/omnimux-client',
    'https://github.com/omnimux-ai/omnimux-client/',
    'git@github.com:omnimux-ai/omnimux-client.git',
    'ssh://git@github.com/omnimux-ai/omnimux-client.git',
    'github:omnimux-ai/omnimux-client',
  ]) {
    assert.equal(normalizeRepositoryUrl(raw), expected, raw)
  }
  assert.equal(normalizeRepositoryUrl(undefined), '')
  assert.equal(normalizeRepositoryUrl(''), '')
})

test('checkManifest accepts the shipped manifest shape', () => {
  assert.deepEqual(
    checkManifest({ manifest: MANIFEST, packageDir: 'plugins/plugins/omnimux', remoteUrl: 'https://github.com/omnimux-ai/omnimux-client.git' }),
    [],
  )
})

test('checkManifest requires repository, git type, matching origin and monorepo directory', () => {
  const withoutRepository = { name: 'omnimux', version: '0.1.8' }
  assert.match(checkManifest({ manifest: withoutRepository, packageDir: 'plugins/plugins/omnimux', remoteUrl: 'https://github.com/omnimux-ai/omnimux-client.git' })[0], /缺少 repository/)

  const wrongType = { ...MANIFEST, repository: { ...MANIFEST.repository, type: 'svn' } }
  assert.match(checkManifest({ manifest: wrongType, packageDir: 'plugins/plugins/omnimux', remoteUrl: 'https://github.com/omnimux-ai/omnimux-client.git' })[0], /repository\.type/)

  const wrongUrl = { ...MANIFEST, repository: { ...MANIFEST.repository, url: 'git+https://github.com/other/repo.git' } }
  assert.match(checkManifest({ manifest: wrongUrl, packageDir: 'plugins/plugins/omnimux', remoteUrl: 'https://github.com/omnimux-ai/omnimux-client.git' })[0], /与 origin 不一致/)

  const wrongDirectory = { ...MANIFEST, repository: { ...MANIFEST.repository, directory: 'plugins/other' } }
  assert.match(checkManifest({ manifest: wrongDirectory, packageDir: 'plugins/plugins/omnimux', remoteUrl: 'https://github.com/omnimux-ai/omnimux-client.git' })[0], /repository\.directory 与包目录不一致/)

  const emptyDirectory = { ...MANIFEST, repository: { type: 'git', url: MANIFEST.repository.url } }
  assert.match(checkManifest({ manifest: emptyDirectory, packageDir: 'plugins/plugins/omnimux', remoteUrl: 'https://github.com/omnimux-ai/omnimux-client.git' })[0], /repository\.directory 为空/)
})

test('checkManifest rejects a missing name or a non-semver version', () => {
  const problems = checkManifest({
    manifest: { version: 'latest', repository: MANIFEST.repository },
    packageDir: 'plugins/plugins/omnimux',
    remoteUrl: 'https://github.com/omnimux-ai/omnimux-client.git',
  })
  assert.ok(problems.some(problem => /缺少 name/.test(problem)))
  assert.ok(problems.some(problem => /不是合法 semver/.test(problem)))
})

test('checkManifest rejects machine-local specifiers that npm would ship verbatim', () => {
  const remoteUrl = 'https://github.com/omnimux-ai/omnimux-client.git'
  const manifest = {
    ...MANIFEST,
    dependencies: { 'dsh-ui-kit': 'file:../../packages/dsh-ui-kit' },
    optionalDependencies: { 'omnimux-products': 'workspace:^0.1.0' },
    peerDependencies: { 'omnimux-video': 'link:../omnimux-video' },
    devDependencies: { '@omnimux/generation-capabilities': 'file:../../packages/generation-capabilities' },
  }
  const problems = checkManifest({ manifest, packageDir: 'plugins/plugins/omnimux', remoteUrl })
  assert.equal(problems.length, 3)
  assert.ok(problems.some(problem => /dependencies\.dsh-ui-kit/.test(problem)))
  assert.ok(problems.some(problem => /optionalDependencies\.omnimux-products/.test(problem)))
  assert.ok(problems.some(problem => /peerDependencies\.omnimux-video/.test(problem)))
  assert.ok(!problems.some(problem => /devDependencies/.test(problem)))
})

test('checkManifest accepts published semver ranges for workspace packages', () => {
  const manifest = {
    ...MANIFEST,
    dependencies: { 'dsh-ui-kit': '^0.1.0', 'omnimux-products': '^0.1.2' },
    devDependencies: { '@omnimux/generation-capabilities': 'file:../../packages/generation-capabilities' },
  }
  assert.deepEqual(
    checkManifest({ manifest, packageDir: 'plugins/plugins/omnimux', remoteUrl: 'https://github.com/omnimux-ai/omnimux-client.git' }),
    [],
  )
})

test('listPublishablePackages lists only non-private omnimux packages, sorted by directory', () => {
  const root = mkdtempSync(join(tmpdir(), 'release-check-'))
  try {
    const plugins = join(root, 'plugins', 'plugins')
    const writeManifest = (dir, manifest) => {
      mkdirSync(join(plugins, dir), { recursive: true })
      writeFileSync(join(plugins, dir, 'package.json'), JSON.stringify(manifest))
    }
    writeManifest('omnimux-workflow', { name: 'omnimux-workflow', version: '1.0.0-rc.3' })
    writeManifest('omnimux-analytics', { name: 'omnimux-analytics', version: '0.2.2' })
    writeManifest('private-tool', { name: 'omnimux-private', version: '1.0.0', private: true })
    writeManifest('other', { name: 'other-tool', version: '1.0.0' })
    mkdirSync(join(root, 'app', 'config'), { recursive: true })
    writeFileSync(join(root, 'app', 'config', 'plugin-tiers.json'), JSON.stringify(VALID_TIERS))
    mkdirSync(join(plugins, 'no-manifest'), { recursive: true })
    assert.deepEqual(listPublishablePackages(root), ['plugins/plugins/omnimux-analytics', 'plugins/plugins/omnimux-workflow'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('listPublishablePackages returns an empty list when the plugin tree is absent', () => {
  assert.deepEqual(listPublishablePackages(join(tmpdir(), 'release-check-missing-root')), [])
})

test('every publishable package in this repository carries publishable metadata and semver-only runtime deps', () => {
  const packageDirs = listPublishablePackages(REPO_ROOT)
  assert.ok(packageDirs.length >= 10, `expected at least 10 publishable packages, got ${packageDirs.length}`)
  assert.equal(packageDirs.includes('plugins/plugins/omnimux-bots'), false, 'alpha plugin must be excluded from npm list')
  assert.equal(packageDirs.includes('plugins/plugins/omnimux-social'), false, 'alpha plugin must be excluded from npm list')
  assert.equal(packageDirs.includes('plugins/plugins/omnimux-tiktok-selection'), false, 'alpha plugin must be excluded from npm list')
  assert.equal(packageDirs.includes('plugins/plugins/omnimux-browser'), false, 'desktop-bundled private plugin omnimux-browser must be excluded from npm list')
  assert.equal(packageDirs.includes('plugins/plugins/omnimux-viewer'), false, 'desktop-bundled private plugin omnimux-viewer must be excluded from npm list')
  for (const packageDir of packageDirs) {
    const manifest = JSON.parse(readFileSync(join(REPO_ROOT, packageDir, 'package.json'), 'utf8'))
    assert.deepEqual(
      checkManifest({ manifest, packageDir, remoteUrl: 'git+https://github.com/omnimux-ai/omnimux-client.git' }),
      [],
      packageDir,
    )
  }
})

test('classifyPublishState separates published, missing and unknown registry answers', () => {
  assert.equal(classifyPublishState({ name: 'omnimux', version: '0.1.8', view: PUBLISHED }).state, 'published')
  assert.equal(classifyPublishState({ name: 'omnimux', version: '0.1.8', view: NOT_PUBLISHED }).state, 'missing')
  assert.equal(classifyPublishState({ name: 'omnimux', version: '0.1.8', view: { status: 1, stderr: 'E500 internal error' } }).state, 'unknown')
  assert.equal(classifyPublishState({ name: 'omnimux', version: '0.1.8', view: { status: null, errorCode: 'ENOENT' } }).state, 'unknown')
})

test('runReleaseCheck passes when the tree is clean, metadata matches and the version is unpublished', () => {
  const result = runCheck()
  assert.equal(result.ok, true)
  assert.deepEqual(failedIds(result), [])
  assert.deepEqual(result.results.filter(item => item.status === 'pass').map(item => item.id), ['tree', 'manifest', 'source', 'pack', 'npm', 'actionlint'])
  assert.deepEqual(result.results.find(item => item.id === 'branch'), { id: 'branch', status: 'info', message: '当前分支：main' })
})

test('runReleaseCheck fails on uncommitted tracked files', () => {
  const result = runCheck({ deps: { gitStatus: () => ' M plugins/plugins/omnimux/package.json\n' } })
  assert.equal(result.ok, false)
  assert.deepEqual(failedIds(result), ['tree'])
  assert.match(result.results.find(item => item.id === 'tree').message, /未提交改动/)
})

test('runReleaseCheck fails when verify-publish-source reports a problem', () => {
  const result = runCheck({ deps: { verifySource: () => ({ ok: false, problems: ['version 0.1.8 is not committed'] }) } })
  assert.equal(result.ok, false)
  assert.deepEqual(failedIds(result), ['source'])
  assert.equal(result.results.find(item => item.id === 'source').message, 'version 0.1.8 is not committed')
})

test('an already published version fails by default and only warns with --allow-published', () => {
  const strict = runCheck({ view: PUBLISHED })
  assert.equal(strict.ok, false)
  assert.deepEqual(failedIds(strict), ['npm'])
  assert.match(strict.results.find(item => item.id === 'npm').message, /不能重复发布/)

  const lenient = runCheck({ view: PUBLISHED, allowPublished: true })
  assert.equal(lenient.ok, true)
  assert.equal(lenient.results.find(item => item.id === 'npm').status, 'skip')
})

test('an unknown npm answer fails instead of passing silently', () => {
  const result = runCheck({ view: { status: 1, stderr: 'npm error network request failed' } })
  assert.equal(result.ok, false)
  assert.deepEqual(failedIds(result), ['npm'])
  assert.match(result.results.find(item => item.id === 'npm').message, /无法确认 npm 发布状态/)
})

test('a missing manifest file is reported as a failure', () => {
  const result = runCheck({
    deps: {
      readFile: () => {
        throw new Error('ENOENT: no such file')
      },
    },
  })
  assert.equal(result.ok, false)
  assert.ok(failedIds(result).includes('manifest'))
  assert.match(result.results.find(item => item.id === 'manifest').message, /无法读取 plugins\/plugins\/omnimux\/package\.json/)
})

test('runReleaseCheckAll fails when any package fails and keeps per-package results', () => {
  const deps = {
    ...makeDeps(),
    npmView: ({ name }) => (name === 'omnimux-analytics' ? PUBLISHED : NOT_PUBLISHED),
    readFile: (path) => {
      if (path.endsWith('plugin-tiers.json')) return JSON.stringify(VALID_TIERS)
      if (path.endsWith('omnimux-analytics/package.json')) {
        return JSON.stringify({ ...MANIFEST, name: 'omnimux-analytics', version: '0.2.2', repository: { ...MANIFEST.repository, directory: 'plugins/plugins/omnimux-analytics' } })
      }
      return JSON.stringify(MANIFEST)
    },
  }
  const result = runReleaseCheckAll({
    packageDirs: ['plugins/plugins/omnimux', 'plugins/plugins/omnimux-analytics'],
    repoRoot: '/repo',
    deps,
  })
  assert.equal(result.ok, false)
  assert.deepEqual(result.packages.map(item => item.packageDir), ['plugins/plugins/omnimux', 'plugins/plugins/omnimux-analytics'])
  assert.equal(result.packages[0].ok, true)
  assert.equal(result.packages[1].ok, false)
  assert.deepEqual(failedIds(result.packages[1]), ['npm'])
})

test('runReleaseCheckAll passes when every package is publishable', () => {
  const analyticsManifest = {
    ...MANIFEST,
    name: 'omnimux-analytics',
    version: '0.2.2',
    repository: { ...MANIFEST.repository, directory: 'plugins/plugins/omnimux-analytics' },
  }
  const result = runReleaseCheckAll({
    packageDirs: ['plugins/plugins/omnimux', 'plugins/plugins/omnimux-analytics'],
    repoRoot: '/repo',
    deps: {
      ...makeDeps(),
      readFile: path => JSON.stringify(
        path.endsWith('plugin-tiers.json')
          ? VALID_TIERS
          : (path.endsWith('omnimux-analytics/package.json') ? analyticsManifest : MANIFEST),
      ),
    },
  })
  assert.equal(result.ok, true)
  assert.equal(result.packages.length, 2)
})

test('actionlint is reported as skipped when unavailable and as a failure when it reports errors', () => {
  const skipped = runCheck({ lint: { status: 'skip' } })
  assert.equal(skipped.ok, true)
  assert.equal(skipped.results.find(item => item.id === 'actionlint').status, 'skip')

  const failing = runCheck({ lint: { status: 'fail', output: 'workflow.yml:3:1: unexpected key' } })
  assert.equal(failing.ok, false)
  assert.deepEqual(failedIds(failing), ['actionlint'])
  assert.match(failing.results.find(item => item.id === 'actionlint').message, /unexpected key/)
})

test('formatResults renders one pass/fail/skip line per check', () => {
  const lines = formatResults([
    { status: 'pass', message: 'ok' },
    { status: 'fail', message: 'broken' },
    { status: 'skip', message: 'skipped' },
    { status: 'info', message: 'note' },
  ]).split('\n')
  assert.deepEqual(lines, ['✓ ok', '✗ broken', '- skipped', 'ℹ note'])
})

test('runReleaseCheck rejects private packages and alpha/retired tiers explicitly, failing closed on malformed tier config', () => {
  const tiersJson = JSON.stringify({
    tiers: {
      infrastructure: ['dsh-better-sidebar'],
      preview: ['omnimux'],
      beta: ['omnimux-analytics'],
      alpha: ['omnimux-social'],
      retired: ['omnimux-forms'],
    },
  })
  const result = runReleaseCheck({
    packageDir: 'plugins/plugins/omnimux-social',
    repoRoot: 'fixture-repo',
    deps: {
      ...makeDeps(),
      fileExists: path => path.endsWith('plugin-tiers.json'),
      readFile: (path) => {
        if (path.endsWith('plugin-tiers.json')) return tiersJson
        return JSON.stringify({
          name: 'omnimux-social',
          version: '0.1.0',
          private: true,
          repository: {
            type: 'git',
            url: 'git+https://github.com/omnimux-ai/omnimux-client.git',
            directory: 'plugins/plugins/omnimux-social',
          },
        })
      },
    },
  })
  assert.equal(result.ok, false)
  assert.deepEqual(failedIds(result), ['manifest', 'manifest'])
  const messages = result.results.filter(item => item.status === 'fail').map(item => item.message)
  assert.ok(messages.some(msg => msg.includes('private: true')))
  assert.ok(messages.some(msg => msg.includes('plugin-tiers.alpha')))

  const malformedResult = runReleaseCheck({
    packageDir: 'plugins/plugins/omnimux-social',
    repoRoot: 'fixture-repo',
    deps: {
      ...makeDeps(),
      fileExists: path => path.endsWith('plugin-tiers.json'),
      readFile: (path) => {
        if (path.endsWith('plugin-tiers.json')) return '{ malformed json'
        return JSON.stringify({
          name: 'omnimux-social',
          version: '0.1.0',
          repository: {
            type: 'git',
            url: 'git+https://github.com/omnimux-ai/omnimux-client.git',
            directory: 'plugins/plugins/omnimux-social',
          },
        })
      },
    },
  })
  assert.equal(malformedResult.ok, false)
  assert.deepEqual(failedIds(malformedResult), ['manifest'])
  assert.match(malformedResult.results.find(item => item.status === 'fail').message, /无法解析/)

  const brokenDiskRoot = mkdtempSync(join(tmpdir(), 'release-check-bad-tiers-'))
  try {
    mkdirSync(join(brokenDiskRoot, 'app', 'config'), { recursive: true })
    mkdirSync(join(brokenDiskRoot, 'plugins', 'plugins', 'omnimux'), { recursive: true })
    writeFileSync(join(brokenDiskRoot, 'app', 'config', 'plugin-tiers.json'), JSON.stringify({ tiers: { alpha: 'bad' } }))
    assert.throws(() => listPublishablePackages(brokenDiskRoot), /tiers\.infrastructure 必须是数组/)

    writeFileSync(
      join(brokenDiskRoot, 'app', 'config', 'plugin-tiers.json'),
      JSON.stringify({ tiers: { infrastructure: [], preview: [], beta: [], alpha: ['omnimux-social '], retired: [] } }),
    )
    assert.throws(() => listPublishablePackages(brokenDiskRoot), /包含非法插件名/)

    writeFileSync(
      join(brokenDiskRoot, 'app', 'config', 'plugin-tiers.json'),
      JSON.stringify({ tiers: { infrastructure: [], preview: ['dup'], beta: [], alpha: ['dup'], retired: [] } }),
    )
    assert.throws(() => listPublishablePackages(brokenDiskRoot), /同时出现在/)

    rmSync(join(brokenDiskRoot, 'app', 'config', 'plugin-tiers.json'))
    assert.throws(() => listPublishablePackages(brokenDiskRoot), /缺少分层配置文件/)

    const missingTierResult = runReleaseCheck({
      packageDir: 'plugins/plugins/omnimux',
      repoRoot: 'fixture-repo',
      deps: {
        ...makeDeps(),
        fileExists: () => false,
      },
    })
    assert.equal(missingTierResult.ok, false)
    assert.deepEqual(failedIds(missingTierResult), ['manifest'])
    assert.match(missingTierResult.results.find(item => item.id === 'manifest').message, /缺少分层配置文件/)

    const enotdirRoot = mkdtempSync(join(tmpdir(), 'release-check-enotdir-'))
    try {
      mkdirSync(join(enotdirRoot, 'plugins'), { recursive: true })
      writeFileSync(join(enotdirRoot, 'plugins', 'plugins'), 'not-a-directory\n')
      assert.throws(() => listPublishablePackages(enotdirRoot), /ENOTDIR/)
    } finally {
      rmSync(enotdirRoot, { recursive: true, force: true })
    }

    const brokenManifestRoot = mkdtempSync(join(tmpdir(), 'release-check-bad-pkg-'))
    try {
      mkdirSync(join(brokenManifestRoot, 'app', 'config'), { recursive: true })
      mkdirSync(join(brokenManifestRoot, 'plugins', 'plugins', 'omnimux'), { recursive: true })
      writeFileSync(join(brokenManifestRoot, 'app', 'config', 'plugin-tiers.json'), JSON.stringify(VALID_TIERS))
      writeFileSync(join(brokenManifestRoot, 'plugins', 'plugins', 'omnimux', 'package.json'), '{ malformed')
      assert.throws(() => listPublishablePackages(brokenManifestRoot), SyntaxError)
    } finally {
      rmSync(brokenManifestRoot, { recursive: true, force: true })
    }
  } finally {
    rmSync(brokenDiskRoot, { recursive: true, force: true })
  }
})

test('parseArguments and listPublishablePackages support shared dsh-ui-kit package', () => {
  assert.deepEqual(parseArguments(['dsh-ui-kit']), {
    mode: 'single',
    packageDir: 'plugins/packages/dsh-ui-kit',
    allowPublished: false,
    requireBuilt: false,
    json: false,
  })
  assert.deepEqual(parseArguments(['plugins/packages/dsh-ui-kit']), {
    mode: 'single',
    packageDir: 'plugins/packages/dsh-ui-kit',
    allowPublished: false,
    requireBuilt: false,
    json: false,
  })

  const root = mkdtempSync(join(tmpdir(), 'release-check-kit-'))
  try {
    mkdirSync(join(root, 'app', 'config'), { recursive: true })
    writeFileSync(join(root, 'app', 'config', 'plugin-tiers.json'), JSON.stringify(VALID_TIERS))
    mkdirSync(join(root, 'plugins', 'plugins', 'omnimux'), { recursive: true })
    writeFileSync(join(root, 'plugins', 'plugins', 'omnimux', 'package.json'), JSON.stringify({ name: 'omnimux', version: '0.1.9' }))
    mkdirSync(join(root, 'plugins', 'packages', 'dsh-ui-kit'), { recursive: true })
    writeFileSync(join(root, 'plugins', 'packages', 'dsh-ui-kit', 'package.json'), JSON.stringify({ name: 'dsh-ui-kit', version: '0.1.1' }))
    mkdirSync(join(root, 'plugins', 'packages', 'other-pkg'), { recursive: true })
    writeFileSync(join(root, 'plugins', 'packages', 'other-pkg', 'package.json'), JSON.stringify({ name: 'other-pkg', version: '0.1.0' }))
    assert.deepEqual(listPublishablePackages(root), [
      'plugins/packages/dsh-ui-kit',
      'plugins/plugins/omnimux',
    ])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('parseNpmPackJson parses dry-run JSON even with preceding npm notice lines', () => {
  const parsed = parseNpmPackJson(`npm notice Publishing dry run\n${JSON.stringify(DEFAULT_PACK)}`)
  assert.equal(parsed.ok, true)
  assert.equal(parsed.pack.files.length, 3)
  assert.equal(parseNpmPackJson('').ok, false)
  assert.equal(parseNpmPackJson('not json').ok, false)
})

test('scanTextForSecrets blocks real credentials without echoing plaintext and spares omnimux skill IDs and test fixtures', () => {
  const fakeNpm = ['npm_', 'a'.repeat(36)].join('')
  const fakeGh = ['ghp_', 'b'.repeat(36)].join('')
  const fakeAnthropic = ['sk-ant-api03-', 'c'.repeat(24)].join('')
  const fakeOpenAi = ['sk-proj-', 'd'.repeat(28)].join('')
  const pemBlock = ['-----BEGIN', ' PRIVATE KEY-----'].join('')

  const prodFindings = scanTextForSecrets(
    'lib/host.js',
    `const a="${fakeNpm}"; const b="${fakeGh}"; const c="${fakeAnthropic}"; const d="${fakeOpenAi}"; const e="${pemBlock}";`,
  )
  assert.equal(prodFindings.length, 5)
  assert.ok(prodFindings.every(msg => !msg.includes(fakeNpm) && !msg.includes(fakeGh) && !msg.includes(fakeAnthropic) && !msg.includes(fakeOpenAi)))

  assert.deepEqual(
    scanTextForSecrets('catalog/index.json', '{"skillId":"sk-omx-replicate-video-ad-0123456789abcdef","slug":"sk-sealeap-shopify-product-selection"}'),
    [],
  )
  const fakeLegacyOpenAi = ['sk-', 'AbCdEf1234567890'.repeat(3)].join('')
  assert.equal(scanTextForSecrets('lib/host.js', `const k = "${fakeLegacyOpenAi}"`).length, 1)
  assert.deepEqual(
    scanTextForSecrets('src/agents/auth.test.js', `const testKey = "${fakeAnthropic}";`),
    [],
  )
  assert.ok(scanTextForSecrets('src/agents/auth.test.js', `const bad = "${fakeNpm}";`).length === 1)
})

test('auditPackPayload catches missing required files, forbidden caches/dotenv, oversized packages, and secrets', () => {
  const baseManifest = {
    ...MANIFEST,
    main: 'dist/index.js',
    exports: { '.': './dist/index.js', './client': { default: './lib/client.js' } },
    dsh: { bundle: { patch: ['./cordis.patch.yml'] } },
    files: ['dist/index.js', 'lib/client.js', 'cordis.patch.yml', 'LICENSE', 'NOTICE'],
  }
  const unbuiltOk = auditPackPayload({
    pack: {
      size: 1000,
      unpackedSize: 2000,
      files: [{ path: 'package.json', size: 100 }, { path: 'LICENSE', size: 100 }, { path: 'cordis.patch.yml', size: 100 }],
    },
    manifest: baseManifest,
    packagePath: '/pkg',
    readFile: () => 'export const ok = true\n',
    requireBuilt: false,
  })
  assert.deepEqual(unbuiltOk, [])

  const builtMissing = auditPackPayload({
    pack: {
      size: 1000,
      unpackedSize: 2000,
      files: [{ path: 'package.json', size: 100 }, { path: 'LICENSE', size: 100 }, { path: 'cordis.patch.yml', size: 100 }],
    },
    manifest: baseManifest,
    packagePath: '/pkg',
    readFile: () => 'export const ok = true\n',
    requireBuilt: true,
  })
  assert.ok(builtMissing.some(msg => msg.includes('dist/index.js')))
  assert.ok(builtMissing.some(msg => msg.includes('lib/client.js')))
  assert.ok(builtMissing.some(msg => msg.includes('NOTICE')))

  const fakeAws = ['AKIA', '1234567890ABCDEF'].join('')
  const badPayload = auditPackPayload({
    pack: {
      size: 30 * 1024 * 1024,
      unpackedSize: 90 * 1024 * 1024,
      files: [
        { path: 'package.json', size: 100 },
        { path: 'LICENSE', size: 100 },
        { path: '.npmrc', size: 50 },
        { path: '.env.production', size: 50 },
        { path: 'src/client/.esbuild-cache/chunk.mjs', size: 100 },
        { path: 'bundle.tgz', size: 1024 },
        { path: 'src/index.js', size: 100 },
      ],
    },
    manifest: MANIFEST,
    packagePath: '/pkg',
    readFile: path => (path.endsWith('src/index.js') ? `export const k = "${fakeAws}"\n` : ''),
    requireBuilt: true,
  })
  assert.ok(badPayload.some(msg => msg.includes('.npmrc')))
  assert.ok(badPayload.some(msg => msg.includes('.env.production')))
  assert.ok(badPayload.some(msg => msg.includes('.esbuild-cache')))
  assert.ok(badPayload.some(msg => msg.includes('bundle.tgz')))
  assert.ok(badPayload.some(msg => msg.includes('tarball 压缩体积')))
  assert.ok(badPayload.some(msg => msg.includes('tarball 解包体积')))
  assert.ok(badPayload.some(msg => msg.includes('AWS access key id')))
  assert.ok(badPayload.every(msg => !msg.includes(fakeAws)))
})

test('runReleaseCheck fails closed when npmPackDryRun is omitted or fails', () => {
  const noDep = runCheck({ deps: { npmPackDryRun: undefined } })
  assert.equal(noDep.ok, false)
  assert.deepEqual(failedIds(noDep), ['pack'])

  const failedDryRun = runCheck({ deps: { npmPackDryRun: () => ({ status: 1, stdout: '', stderr: 'pack boom' }) } })
  assert.equal(failedDryRun.ok, false)
  assert.deepEqual(failedIds(failedDryRun), ['pack'])
})
