/**
 * scripts/lib/silent-catch-delta.test.mjs
 * 增量判定核心是纯函数：按 `rule|bodyKey` 计数做差集。
 * 依赖 git 的端到端用例在 scripts/guard-quality-loop.test.mjs（那里已有夹具仓库工具）。
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import { compareHits } from './silent-catch-delta.mjs'
import { scanContent } from '../verify-silent-catch.mjs'

const FILE = 'plugins/demo/src/a.js'

function hitsOf(content) {
  return scanContent(FILE, content).map((hit) => ({ rule: hit.rule, bodyKey: hit.bodyKey, line: hit.line }))
}

test.describe('silent-catch-delta', () => {
  test('同一段代码前后一致 → 零新增', () => {
    const content = 'export function a() {\n  try { run() } catch {}\n}\n'
    assert.deepEqual(compareHits(hitsOf(content), hitsOf(content)), [])
  })

  test('新增一处空 catch → 恰好新增一条', () => {
    const before = 'export function a() {\n  try { run() } catch {}\n}\n'
    const after = 'export function a() {\n  try { run() } catch {}\n  try { run2() } catch {}\n}\n'
    const added = compareHits(hitsOf(before), hitsOf(after))
    assert.equal(added.length, 1)
    assert.equal(added[0].rule, 'SC1')
    assert.deepEqual(compareHits(hitsOf(after), hitsOf(before)), [], '回退不应产生“新增”')
  })

  test('行号漂移不影响判定（键是 catch 体摘要，不是行号）', () => {
    const before = 'export function a() {\n  try { run() } catch {}\n}\n'
    const after = '\n\n\nexport function a() {\n  try { run() } catch {}\n}\n'
    const added = compareHits(hitsOf(before), hitsOf(after))
    assert.deepEqual(added, [])
  })

  test('同形态两处空 catch：只剩一处可抵消，另一处算新增', () => {
    const one = 'export function a() {\n  try { x() } catch {}\n}\n'
    const two = 'export function a() {\n  try { x() } catch {}\n  try { y() } catch {}\n}\n'
    assert.equal(compareHits(hitsOf(one), hitsOf(two)).length, 1)
    assert.equal(compareHits(hitsOf(two), hitsOf(one)).length, 0)
  })

  test('SC3（有语句无痕迹）同样进入差集，交由调用方决定是否拦截', () => {
    const before = 'export function a() {\n  try { run() } catch (error) {}\n}\n'
    const after = 'export function a() {\n  try { run() } catch (error) { return null }\n}\n'
    const added = compareHits(hitsOf(before), hitsOf(after))
    assert.equal(added.length, 1)
    assert.equal(added[0].rule, 'SC3')
  })

  test('同一份内容里空 catch 与有痕迹 catch 不会互相抵消', () => {
    const content = 'export function a() {\n  try { x() } catch {}\n  try { y() } catch (error) { logger.warn(error) }\n}\n'
    const hits = hitsOf(content)
    assert.equal(hits.length, 1)
    assert.equal(hits[0].rule, 'SC1')
  })
})

import { join } from 'node:path'
import { newSilentCatchHits, normalizeWorkspacePath, resolveGitPrefix } from './silent-catch-delta.mjs'
import { withFixtureRepo } from './git-fixture-repo.mjs'

test.describe('silent-catch-delta monorepo gitPrefix support', () => {
  test('resolveGitPrefix 与 normalizeWorkspacePath 正确区分单仓子目录与独立根布局', () => {
    withFixtureRepo((repo) => {
      repo.write('package.json', JSON.stringify({ name: 'monorepo-root' }))
      repo.write('plugins/package.json', JSON.stringify({ name: 'omnimux-dsh' }))
      const workspaceRoot = join(repo.root, 'plugins')
      assert.equal(resolveGitPrefix(repo.root), '')
      assert.equal(resolveGitPrefix(workspaceRoot), 'plugins/')
      assert.equal(
        normalizeWorkspacePath('plugins/plugins/demo/src/a.js', 'plugins/'),
        'plugins/demo/src/a.js',
      )
      assert.equal(
        normalizeWorkspacePath('plugins/demo/src/a.js', 'plugins/'),
        'plugins/demo/src/a.js',
      )
    }, 'silent-catch-prefix-')
  })

  test('单仓布局下同时兼容 git 根相对路径与工作区相对路径，覆盖工作区与 headRef 两种模式', () => {
    withFixtureRepo((repo) => {
      repo.git(['config', 'core.autocrlf', 'false'])
      repo.write('package.json', JSON.stringify({ name: 'monorepo-root' }))
      repo.write('plugins/package.json', JSON.stringify({ name: 'omnimux-dsh' }))
      repo.write('plugins/plugins/demo/src/a.js', 'export function baseOk() {\n  return 1\n}\n')
      const baseSha = repo.commit('base')

      repo.write('plugins/plugins/demo/src/a.js', [
        'export function a() {',
        '  try { one() } catch {}',
        '  try { two() } catch { /* muted */ }',
        '  try { three() } catch { return 0 }',
        '}',
        '',
      ].join('\n'))
      const workspaceRoot = join(repo.root, 'plugins')

      const fromGitRel = newSilentCatchHits(workspaceRoot, {
        baseRef: baseSha,
        changedFiles: ['plugins/plugins/demo/src/a.js'],
      })
      assert.equal(fromGitRel.error, null)
      assert.equal(fromGitRel.scanned, 1)
      assert.deepEqual(fromGitRel.hits.map((h) => h.rule), ['SC1', 'SC2'])
      assert.deepEqual(fromGitRel.hits.map((h) => h.path), ['plugins/demo/src/a.js', 'plugins/demo/src/a.js'])
      assert.deepEqual(fromGitRel.suspected.map((s) => s.rule), ['SC3'])

      const fromWorkspaceRel = newSilentCatchHits(workspaceRoot, {
        baseRef: baseSha,
        changedFiles: ['plugins/demo/src/a.js'],
      })
      assert.equal(fromWorkspaceRel.error, null)
      assert.deepEqual(fromWorkspaceRel.hits.map((h) => h.rule), ['SC1', 'SC2'])

      const headSha = repo.commit('add silent catches')

      // Switch working tree back to base so headRef proves commit-blob reading rather than disk reading.
      repo.git(['checkout', '--detach', baseSha])
      const fromHeadRef = newSilentCatchHits(workspaceRoot, {
        baseRef: baseSha,
        headRef: headSha,
        changedFiles: ['plugins/plugins/demo/src/a.js'],
      })
      assert.equal(fromHeadRef.error, null)
      assert.equal(fromHeadRef.scanned, 1)
      assert.deepEqual(fromHeadRef.hits.map((h) => h.rule), ['SC1', 'SC2'])
      assert.deepEqual(fromHeadRef.suspected.map((s) => s.rule), ['SC3'])
    }, 'silent-catch-mono-delta-')
  })

  test('单仓布局下既有 SC1 行号漂移判为 0 新增，allowlist 精确命中豁免规则与行号', () => {
    withFixtureRepo((repo) => {
      repo.git(['config', 'core.autocrlf', 'false'])
      repo.write('package.json', JSON.stringify({ name: 'monorepo-root' }))
      repo.write('plugins/package.json', JSON.stringify({ name: 'omnimux-dsh' }))
      repo.write('plugins/plugins/demo/src/a.js', 'export function a() {\n  try { x() } catch {}\n}\n')
      const baseSha = repo.commit('base')

      // Shift existing SC1 down 3 lines without changing total silent catches.
      repo.write('plugins/plugins/demo/src/a.js', '\n\n\nexport function a() {\n  try { x() } catch {}\n}\n')
      const workspaceRoot = join(repo.root, 'plugins')
      const shifted = newSilentCatchHits(workspaceRoot, {
        baseRef: baseSha,
        changedFiles: ['plugins/plugins/demo/src/a.js'],
      })
      assert.equal(shifted.error, null)
      assert.equal(shifted.scanned, 1)
      assert.deepEqual(shifted.hits, [], 'baseline blob must be resolved via gitPrefix so shifted SC1 adds 0 hits')

      // Add a new SC2 exempted explicitly in allowlist at workspace-relative path.
      repo.write('plugins/plugins/demo/src/a.js', 'export function a() {\n  try { x() } catch {}\n  try { y() } catch { /* intentional */ }\n}\n')
      repo.write('plugins/scripts/silent-catch-allowlist.json', JSON.stringify({
        entries: [{
          rule: 'SC2',
          path: 'plugins/demo/src/a.js',
          line: 3,
          reason: 'Explicitly documented exemption in monorepo workspace format',
        }],
      }))
      const allowlisted = newSilentCatchHits(workspaceRoot, {
        baseRef: baseSha,
        changedFiles: ['plugins/plugins/demo/src/a.js'],
      })
      assert.equal(allowlisted.error, null)
      assert.deepEqual(allowlisted.hits, [])
    }, 'silent-catch-mono-shift-')
  })
})
