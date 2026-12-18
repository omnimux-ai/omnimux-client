import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  checkPnpmLockRegistry,
  checkYarnLockRegistry,
  checkYarnRcRegistry,
  findTrackedNpmrc,
  verifyLockfileRegistry,
} from './verify-lockfile-registry.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '..')

test('findTrackedNpmrc rejects any committed .npmrc path while allowing unrelated files', () => {
  assert.deepEqual(
    findTrackedNpmrc([
      'README.md',
      '.npmrc',
      'app/.npmrc',
      'plugins/.npmrc',
      'app/.yarnrc.yml',
      'plugins/scripts/user.npmrc.example',
    ]),
    ['.npmrc', 'app/.npmrc', 'plugins/.npmrc'],
  )
  assert.deepEqual(findTrackedNpmrc(['README.md', 'app/.yarnrc.yml']), [])
})

test('checkPnpmLockRegistry allows deprecated prose links and official registry tarballs, blocks non-official tarballs', () => {
  const valid = [
    "lockfileVersion: '9.0'",
    'packages:',
    '  tldts@6.1.0:',
    '    resolution: {integrity: sha512-abc=}',
    "    deprecated: See https://github.com/remusao/tldts/issues/2735. and https://www.npmjs.com/support",
    '  official-inline@1.0.0:',
    "    resolution: {integrity: sha512-def=, tarball: 'https://registry.npmjs.org/official-inline/-/official-inline-1.0.0.tgz'}",
    '  official-multiline@1.0.0:',
    '    resolution:',
    '      integrity: sha512-ghi=',
    '      tarball: https://registry.npmjs.org/official-multiline/-/official-multiline-1.0.0.tgz',
    '  local-pkg@file:packages/local:',
    '    resolution: {directory: packages/local, type: directory}',
  ].join('\n')
  assert.deepEqual(checkPnpmLockRegistry(valid), [])

  const invalid = [
    '  mirror-inline@1.0.0:',
    '    resolution: {integrity: sha512-abc=, tarball: https://registry.npmmirror.com/foo/-/foo-1.0.0.tgz}',
    '  mirror-multiline@1.0.0:',
    '    resolution:',
    "      tarball: 'https://private.mirror.example/bar.tgz'",
  ].join('\n')
  const errors = checkPnpmLockRegistry(invalid)
  assert.equal(errors.length, 2)
  assert.match(errors[0], /pnpm-lock\.yaml:2:.*registry\.npmmirror\.com/)
  assert.match(errors[1], /pnpm-lock\.yaml:5:.*private\.mirror\.example/)
})

test('checkYarnRcRegistry rejects custom npmRegistryServer and allows official or commented lines', () => {
  const valid = [
    'enableScripts: false',
    '# npmRegistryServer: https://mirror.example.com',
    'npmRegistryServer: "https://registry.npmjs.org"',
  ].join('\n')
  assert.deepEqual(checkYarnRcRegistry(valid), [])

  const invalid = 'npmRegistryServer: https://registry.npmmirror.com/\n'
  const errors = checkYarnRcRegistry(invalid)
  assert.equal(errors.length, 1)
  assert.match(errors[0], /app\/\.yarnrc\.yml:1:.*registry\.npmmirror\.com/)
})

test('checkYarnLockRegistry allows npm/file/patch/workspace resolutions and blocks non-official HTTP(S) sources', () => {
  const valid = [
    '"@agentclientprotocol/sdk@npm:1.4.0":',
    '  resolution: "@agentclientprotocol/sdk@npm:1.4.0"',
    '"@agents-anywhere/dsh-bridge-next@file:vendor/x.tgz":',
    '  resolution: "@agents-anywhere/dsh-bridge-next@file:vendor/x.tgz#vendor/x.tgz::hash=abc"',
    '"dshmarket@npm:1.88.0":',
    '  resolution: "patch:dshmarket@npm%3A1.88.0#./.yarn/patches/dshmarket-desktop.patch::version=1.88.0"',
    '"official-tar@https://registry.npmjs.org/foo/-/foo-1.0.0.tgz":',
    '  resolution: "official-tar@https://registry.npmjs.org/foo/-/foo-1.0.0.tgz"',
  ].join('\n')
  assert.deepEqual(checkYarnLockRegistry(valid), [])

  const invalid = [
    '"mirror-pkg@https://registry.npmmirror.com/pkg/-/pkg-1.0.0.tgz":',
    '  resolution: "mirror-pkg@https://registry.npmmirror.com/pkg/-/pkg-1.0.0.tgz"',
    '"git-pkg@git+https://github.com/example/pkg.git":',
    '  resolution: "git-pkg@git+https://github.com/example/pkg.git"',
  ].join('\n')
  const errors = checkYarnLockRegistry(invalid)
  assert.equal(errors.length, 2)
  assert.match(errors[0], /app\/yarn\.lock:2:.*registry\.npmmirror\.com/)
  assert.match(errors[1], /app\/yarn\.lock:4:.*github\.com\/example\/pkg\.git/)
})

test('verifyLockfileRegistry fails closed when lockfiles are missing and passes on current repository', (t) => {
  assert.deepEqual(verifyLockfileRegistry(repoRoot), [])

  const emptyRepo = mkdtempSync(join(tmpdir(), 'lockfile-registry-empty-'))
  t.after(() => rmSync(emptyRepo, { recursive: true, force: true }))
  const gitEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' }
  execFileSync('git', ['-C', emptyRepo, 'init', '-b', 'main'], { env: gitEnv, stdio: 'ignore' })
  writeFileSync(join(emptyRepo, '.npmrc'), 'registry=https://registry.npmmirror.com\n')
  mkdirSync(join(emptyRepo, 'app'), { recursive: true })
  writeFileSync(join(emptyRepo, 'app', '.yarnrc.yml'), 'npmRegistryServer: https://mirror.example.org\n')
  execFileSync('git', ['-C', emptyRepo, 'add', '.npmrc', 'app/.yarnrc.yml'], { env: gitEnv, stdio: 'ignore' })

  const errors = verifyLockfileRegistry(emptyRepo)
  assert.ok(errors.some(err => err.includes('.npmrc: committed .npmrc is forbidden')))
  assert.ok(errors.some(err => err.includes('pnpm-lock.yaml is missing')))
  assert.ok(errors.some(err => err.includes('app/yarn.lock is missing')))
  assert.ok(errors.some(err => err.includes('app/.yarnrc.yml:1:')))
})
