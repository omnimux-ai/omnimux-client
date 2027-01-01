import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const check = fileURLToPath(new URL('./check-outgoing-privacy.mjs', import.meta.url))
const repo = fileURLToPath(new URL('..', import.meta.url))
const emptyOid = '0'.repeat(40)
const privatePhrase = '37% approved ' + 'margin'

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'outgoing-privacy-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  function run(command, args, options = {}) {
    return spawnSync(command, args, { cwd, encoding: 'utf8', ...options })
  }
  function git(...args) {
    const r = run('git', args)
    if (r.status !== 0) throw new Error('fixture git operation failed')
    return r.stdout.trim()
  }
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 'Fixture')
  git('config', 'user.email', 'fixture@example.test')
  git('config', 'core.hooksPath', 'no-fixture-hooks')
  git('commit', '-qm', 'base', '--allow-empty')
  const base = git('rev-parse', 'HEAD')
  git('init', '-q', '--bare', '-b', 'main', 'remote.git')
  git('push', '-q', 'remote.git', 'main')
  return {
    base, cwd, git, run,
    check(localOid, remoteOid = base, extra = '') {
      const update = `refs/heads/topic ${localOid} refs/heads/topic ${remoteOid}\n`
      return run(process.execPath, [check, 'remote.git', join(repo, '.gitleaks.toml')], { input: update + extra })
    },
  }
}

function expectRejected(result, category) {
  assert.equal(result.status, 1)
  assert.ok(result.stderr.includes(category), 'expected the failing input category')
  assert.equal(result.stderr.includes(privatePhrase), false)
}

test('checks each outgoing commit message even when the next commit is clean', t => {
  const f = fixture(t)
  f.git('commit', '-qm', privatePhrase, '--allow-empty')
  f.git('commit', '-qm', 'ordinary follow-up', '--allow-empty')
  expectRejected(f.check(f.git('rev-parse', 'HEAD')), 'commit metadata')
})

test('checks historical changed files and permits a clean new branch', t => {
  const f = fixture(t)
  f.git('commit', '-qm', 'ordinary follow-up', '--allow-empty')
  assert.equal(f.check(f.git('rev-parse', 'HEAD'), emptyOid).status, 0)
  writeFileSync(join(f.cwd, 'note.txt'), privatePhrase)
  f.git('add', 'note.txt')
  f.git('commit', '-qm', 'add note')
  f.git('rm', '-q', 'note.txt')
  f.git('commit', '-qm', 'remove note')
  expectRejected(f.check(f.git('rev-parse', 'HEAD')), 'changed file')
})

test('scans a package member without exposing its content', t => {
  const f = fixture(t)
  writeFileSync(join(f.cwd, 'notes.txt'), privatePhrase)
  assert.equal(f.run('tar', ['-czf', 'fixture.tgz', 'notes.txt']).status, 0)
  f.git('add', 'fixture.tgz')
  f.git('commit', '-qm', 'add package')
  expectRejected(f.check(f.git('rev-parse', 'HEAD')), 'archive member')
})

test('blocks an unreadable archive and an unavailable remote baseline', t => {
  const f = fixture(t)
  writeFileSync(join(f.cwd, 'fixture.tgz'), 'not an archive')
  f.git('add', 'fixture.tgz')
  f.git('commit', '-qm', 'add package')
  const head = f.git('rev-parse', 'HEAD')
  expectRejected(f.check(head), 'archive could not be inspected')
  expectRejected(f.check(head, '1'.repeat(40)), 'remote baseline unavailable')
})

test('the Git pre-push hook rejects one bad update in an otherwise clean push', t => {
  const f = fixture(t)
  const hookPath = join(f.cwd, 'fixture-hooks')
  const scripts = join(f.cwd, 'scripts')
  mkdirSync(hookPath)
  mkdirSync(scripts)
  for (const [from, to] of [
    ['.githooks/pre-push', join(hookPath, 'pre-push')],
    ['.gitleaks.toml', join(f.cwd, '.gitleaks.toml')],
    ['scripts/check-outgoing-privacy.mjs', join(scripts, 'check-outgoing-privacy.mjs')],
    ['scripts/check-pr-body.mjs', join(scripts, 'check-pr-body.mjs')],
  ]) copyFileSync(join(repo, from), to)
  chmodSync(join(hookPath, 'pre-push'), 0o755)
  f.git('config', 'core.hooksPath', hookPath)
  f.git('branch', 'clean', f.base)
  f.git('commit', '-qm', privatePhrase, '--allow-empty')
  const rejected = f.run('git', ['push', 'remote.git', 'clean:clean', 'HEAD:topic'])
  assert.equal(rejected.status, 1)
  assert.ok(rejected.stderr.includes('commit metadata'))
  assert.equal(rejected.stderr.includes(privatePhrase), false)
  assert.equal(f.git('ls-remote', '--heads', 'remote.git', 'clean', 'topic'), '')
  f.git('push', '-q', 'remote.git', 'clean:clean')
  assert.ok(f.git('ls-remote', '--heads', 'remote.git', 'clean').startsWith(f.base))
})

test('a reviewed scanner exception cannot be carried into another file', t => {
  const f = fixture(t)
  const value = ['m2', 'director', 'busy', 'hold'].join('-')
  const valid = join(f.cwd, 'app', 'dsh-desktop-next', 'e2e', 'support', 'bots-m2-flow.ts')
  mkdirSync(join(f.cwd, 'app', 'dsh-desktop-next', 'e2e', 'support'), { recursive: true })
  const contents = `holdKey: '${value}'\n`
  writeFileSync(valid, contents)
  const cfg = join(repo, '.gitleaks.toml')
  const scan = file => f.run('gitleaks', ['dir', file, '--redact=100', '--config', cfg, '--no-banner'])
  assert.equal(scan(valid).status, 0)
  const other = join(f.cwd, 'other.js')
  writeFileSync(other, contents)
  assert.equal(scan(other).status, 1)
  const changed = ['Q4Gp7x3', 'BbX8s5DF6', 'Hjs2PH'].join('')
  writeFileSync(valid, `const apiKey = '${changed}'\n`)
  assert.equal(scan(valid).status, 1)
})

test('accepts a public provider label in changed catalog text', t => {
  const f = fixture(t)
  const allowedProvider = ['api', 'mart'].join('')
  writeFileSync(join(f.cwd, 'catalog.json'), JSON.stringify({ provider: allowedProvider }))
  f.git('add', 'catalog.json')
  f.git('commit', '-qm', 'refresh public catalog')
  assert.equal(f.check(f.git('rev-parse', 'HEAD')).status, 0)
})

test('creating or updating a branch excludes commits already on an advertised side branch', t => {
  const f = fixture(t)
  f.git('commit', '-qm', privatePhrase, '--allow-empty')
  f.git('push', '-q', 'remote.git', 'HEAD:side', `${f.base}:refs/heads/topic`)
  assert.equal(f.check(f.git('rev-parse', 'HEAD'), emptyOid).status, 0)
  assert.equal(f.check(f.git('rev-parse', 'HEAD'), f.base).status, 0)
})

test('Gitleaks scans credential-shaped fixtures inside package members', t => {
  const f = fixture(t)
  const sample = ['Q4Gp7x3', 'BbX8s5DF6', 'Hjs2PH'].join('')
  writeFileSync(join(f.cwd, 'code.js'), `const apiKey = '${sample}'\n`)
  assert.equal(f.run('tar', ['-czf', 'fixture.tgz', 'code.js']).status, 0)
  f.git('add', 'fixture.tgz')
  f.git('commit', '-qm', 'add package')
  const result = f.check(f.git('rev-parse', 'HEAD'))
  expectRejected(result, 'credential scan')
  assert.equal(result.stderr.includes(sample), false)
})

test('vendor archive exception is limited to the documented endpoint and member location', t => {
  const f = fixture(t)
  const dir = join(f.cwd, 'app', 'vendor', 'dsh-runtime')
  const member = 'package/lib/devtools/chunks/common-Canary.js'
  mkdirSync(join(f.cwd, 'package', 'lib', 'devtools', 'chunks'), { recursive: true })
  mkdirSync(dir, { recursive: true })
  const archive = join(dir, 'deepseek-ai-dsh-experimental-inspector-fixture.tgz.tar')
  const canary = ['AIza', 'rK7fS4mQ2wBx8p', 'VyZ6nT1aJ9cE3gD4hLF0s'].join('')
  const scan = (endpoint, path = member) => {
    writeFileSync(join(f.cwd, path), `const url = 'https://${endpoint}/?key=${canary}'\n`)
    assert.equal(f.run('tar', ['-cf', archive, path]).status, 0)
    return f.run('gitleaks', [
      'dir', dir, '--config', join(repo, '.gitleaks.toml'),
      '--max-archive-depth', '1', '--redact=100', '--no-banner',
    ])
  }
  assert.equal(scan('chromeuxreport.googleapis.com').status, 0)
  assert.equal(scan('other.fixture.test').status, 1)
  assert.equal(scan('chromeuxreport.googleapis.com', 'other.js').status, 1)
})

test('the CrUX exception does not allow another credential on the same archive line', t => {
  const f = fixture(t)
  const member = 'package/lib/devtools/chunks/common-Canary.js'
  const destination = 'app/vendor/dsh-runtime/deepseek-ai-dsh-experimental-inspector-fixture.tgz'
  mkdirSync(join(f.cwd, 'package', 'lib', 'devtools', 'chunks'), { recursive: true })
  mkdirSync(join(f.cwd, 'app', 'vendor', 'dsh-runtime'), { recursive: true })
  const sample = ['AIza', 'rK7fS4mQ2wBx8p', 'VyZ6nT1aJ9cE3gD4hLF0s'].join('')
  writeFileSync(join(f.cwd, member), `const marker = 'chromeuxreport.googleapis.com'; const apiKey = '${sample}'\n`)
  assert.equal(f.run('tar', ['-czf', destination, member]).status, 0)
  f.git('add', destination)
  f.git('commit', '-qm', 'add inspector package')
  const result = f.check(f.git('rev-parse', 'HEAD'))
  expectRejected(result, 'credential scan')
  assert.equal(result.stderr.includes(sample), false)
})
