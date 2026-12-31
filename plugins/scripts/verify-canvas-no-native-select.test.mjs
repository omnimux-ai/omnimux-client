import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import {
  findNativeSelectHits,
  isCanvasSelectTarget,
  main,
  runDiffCheck,
} from './verify-canvas-no-native-select.mjs'

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

function writeRel(root, rel, content) {
  const full = join(root, rel)
  mkdirSync(dirname(full), { recursive: true })
  writeFileSync(full, content, 'utf8')
}

function createTempRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'canvas-no-select-'))
  git(dir, ['init', '-b', 'main'])
  git(dir, ['config', 'user.email', 'test@example.invalid'])
  git(dir, ['config', 'user.name', 'Test User'])
  return dir
}

describe('verify-canvas-no-native-select', () => {
  it('filters target paths accurately', () => {
    assert.equal(
      isCanvasSelectTarget('plugins/plugins/omnimux-workflow/src/canvas/editor/components/VideoTools/Demo.tsx'),
      true,
    )
    assert.equal(
      isCanvasSelectTarget('plugins/plugins/omnimux-workflow/src/canvas/ui/CustomSelect.tsx'),
      true,
    )
    assert.equal(
      isCanvasSelectTarget('plugins/plugins/omnimux-workflow/src/canvas/editor/components/VideoTools/Demo.test.mjs'),
      false,
    )
    assert.equal(
      isCanvasSelectTarget('plugins/plugins/omnimux-workflow/src/canvas/editor/components/VideoTools/Demo.spec.ts'),
      false,
    )
    assert.equal(
      isCanvasSelectTarget('plugins/plugins/omnimux-workflow/src/canvas/fixtures/sample.tsx'),
      false,
    )
    assert.equal(
      isCanvasSelectTarget('plugins/plugins/omnimux-workflow/lib/canvas.js'),
      false,
    )
    assert.equal(
      isCanvasSelectTarget('plugins/plugins/omnimux-assets/src/client/App.tsx'),
      false,
    )
  })

  it('detects native <select> tags while ignoring comments, exemptions, and CustomSelect', () => {
    const sample = [
      'import { CustomSelect } from "./ui"',
      '// <select> commented single line',
      '/* <select>',
      '   <option>x</option>',
      '*/',
      'const a = <CustomSelect options={[]} />',
      'const b = <select value="1"><option value="1">One</option></select>',
      'const c = <select // exempt-ui01 legacy interop',
      '  value="2"',
      '>',
      'const d = <select\n  value="3"\n/>',
    ].join('\n')
    const hits = findNativeSelectHits(sample)
    assert.deepEqual(hits.map((h) => h.line), [7, 11])
  })

  it('enforces zero net increase across git diffs in temp repo', () => {
    const repo = createTempRepo()
    try {
      const legacyFile = 'plugins/plugins/omnimux-workflow/src/canvas/editor/components/Legacy.tsx'
      const newFile = 'plugins/plugins/omnimux-workflow/src/canvas/editor/components/Foo.tsx'
      const testFile = 'plugins/plugins/omnimux-workflow/src/canvas/editor/components/Foo.test.mjs'

      writeRel(repo, legacyFile, 'export const Legacy = () => <select><option>A</option></select>\n')
      git(repo, ['add', '.'])
      git(repo, ['commit', '-m', 'base'])
      const base = git(repo, ['rev-parse', 'HEAD'])

      // 1) Adding a new <select> fails with exit 1 and cites CustomSelect
      git(repo, ['checkout', '-b', 'feat-bad'])
      writeRel(repo, newFile, 'export const Foo = () => (\n  <select value="a" />\n)\n')
      git(repo, ['add', '.'])
      git(repo, ['commit', '-m', 'add native select'])
      const badReport = runDiffCheck(repo, { base, head: 'HEAD' })
      assert.equal(badReport.ok, false)
      assert.equal(badReport.violations.length, 1)
      assert.match(badReport.violations[0].message, /CustomSelect/)
      assert.equal(main(['--diff', '--base', base, '--head', 'HEAD', '--root', repo]), 1)

      // 2) Editing unrelated line in legacy file (zero net increase) passes
      git(repo, ['checkout', '-b', 'feat-unchanged', base])
      writeRel(repo, legacyFile, 'export const note = 1\nexport const Legacy = () => <select><option>A</option></select>\n')
      git(repo, ['add', '.'])
      git(repo, ['commit', '-m', 'touch legacy'])
      const unchangedReport = runDiffCheck(repo, { base, head: 'HEAD' })
      assert.equal(unchangedReport.ok, true)
      assert.equal(unchangedReport.beforeTotal, 1)
      assert.equal(unchangedReport.afterTotal, 1)

      // 3) Replacing legacy <select> with <CustomSelect> passes
      git(repo, ['checkout', '-b', 'feat-fix', base])
      writeRel(repo, legacyFile, 'export const Legacy = () => <CustomSelect options={[]} />\n')
      git(repo, ['add', '.'])
      git(repo, ['commit', '-m', 'replace select'])
      const fixReport = runDiffCheck(repo, { base, head: 'HEAD' })
      assert.equal(fixReport.ok, true)
      assert.equal(fixReport.beforeTotal, 1)
      assert.equal(fixReport.afterTotal, 0)

      // 4) Adding <select> inside a .test.mjs file is excluded and passes
      git(repo, ['checkout', '-b', 'feat-test', base])
      writeRel(repo, testFile, 'const fixture = "<select></select>"\n')
      git(repo, ['add', '.'])
      git(repo, ['commit', '-m', 'test fixture'])
      const testReport = runDiffCheck(repo, { base, head: 'HEAD' })
      assert.equal(testReport.ok, true)

      // 5) Renaming a file carrying <select> from outside src/canvas/ into src/canvas/ is blocked
      git(repo, ['checkout', '-b', 'feat-rename-base', base])
      const outsideFile = 'plugins/plugins/omnimux-workflow/src/shared/OutsideSelect.tsx'
      writeRel(repo, outsideFile, 'export const Outside = () => <select><option>X</option></select>\n')
      git(repo, ['add', '.'])
      git(repo, ['commit', '-m', 'add outside select'])
      const renameBase = git(repo, ['rev-parse', 'HEAD'])
      const renamedCanvasFile = 'plugins/plugins/omnimux-workflow/src/canvas/editor/components/MovedSelect.tsx'
      git(repo, ['checkout', '-b', 'feat-rename-in', renameBase])
      git(repo, ['mv', outsideFile, renamedCanvasFile])
      git(repo, ['commit', '-m', 'move select into canvas'])
      const renameReport = runDiffCheck(repo, { base: renameBase, head: 'HEAD' })
      assert.equal(renameReport.ok, false)
      assert.equal(renameReport.violations.length, 1)

      // 6) Diverged base branch compares against merge-base, not moved base tip
      git(repo, ['checkout', '-b', 'feat-diverged', base])
      writeRel(repo, legacyFile, 'export const Legacy = () => <select><option>A</option></select>\nexport const ok = true\n')
      git(repo, ['add', '.'])
      git(repo, ['commit', '-m', 'touch legacy on feature'])
      const featHead = git(repo, ['rev-parse', 'HEAD'])
      git(repo, ['checkout', '-b', 'main-advanced', base])
      writeRel(repo, legacyFile, 'export const Legacy = () => null\n')
      git(repo, ['add', '.'])
      git(repo, ['commit', '-m', 'remove legacy on main'])
      const advancedBase = git(repo, ['rev-parse', 'HEAD'])
      const divergedReport = runDiffCheck(repo, { base: advancedBase, head: featHead })
      assert.equal(divergedReport.ok, true)
      assert.equal(divergedReport.beforeTotal, 1)
      assert.equal(divergedReport.afterTotal, 1)

      // 7) Invalid CLI flags / bad ref exit 2
      assert.equal(main(['--diff']), 2)
      assert.equal(main(['--bogus']), 2)
      assert.equal(main(['--diff', '--base', 'nonexistent-ref-xyz', '--head', 'HEAD', '--root', repo]), 2)
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })
})
