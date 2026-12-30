import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { DEFAULT_MUTANTS, rewriteRelativeImports, runMutationSuite } from './verify-gate-mutations.mjs'

test('runMutationSuite kills all 5 core gate semantic mutants with zero survivors', async () => {
  const report = await runMutationSuite(DEFAULT_MUTANTS)
  assert.equal(report.total, 5)
  assert.equal(report.killed, 5, JSON.stringify(report.results))
  assert.equal(report.survived, 0)
  assert.equal(report.errors, 0)
  assert.equal(report.ok, true)
  assert.equal(report.killRate, 1)
})

test('runMutationSuite fails closed when a weak probe lets a mutant survive', async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'gate-mutant-weak-'))
  try {
    writeFileSync(join(tempRoot, 'sample.mjs'), 'export function guard() { return true }\n', 'utf8')
    const report = await runMutationSuite([
      {
        id: 'weak-probe-mutant',
        target: 'sample.mjs',
        find: 'return true',
        replace: 'return false',
        rewriteImports: [],
        async probe() {
          return true
        },
      },
    ], { rootDir: tempRoot })
    assert.equal(report.ok, false)
    assert.equal(report.survived, 1)
    assert.equal(report.killed, 0)
  } finally {
    rmSync(tempRoot, { recursive: true, force: true })
  }
})

test('rewriteRelativeImports resolves static, multiline, re-export, side-effect, and dynamic relative specifiers without mutating comments or strings', () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'gate-rewrite-'))
  try {
    const targetPath = join(tempRoot, 'plugins/demo/src/tools/guard.js')
    const source = [
      "import fs from 'node:fs'",
      "import { a } from './sibling.js'",
      'import {',
      '  b,',
      "} from '../shared/b.js'",
      "export { c } from './c.mjs'",
      "import './init.js'",
      "const loadLazy = () => import('./lazy.js')",
      "import { over } from '../old/override.js'",
      "// import './fake.js'",
      "/* from './fake.js' */",
      'const literal = "copied from \'./fake.js\'"',
      "const tpl = `from './fake.js'`",
    ].join('\n')

    const rewritten = rewriteRelativeImports(source, {
      targetPath,
      rewriteImports: [['../old/override.js', 'alt/override.js']],
      rootDir: tempRoot,
    })

    assert.ok(rewritten.includes("import fs from 'node:fs'"))
    assert.ok(rewritten.includes(`from '${pathToFileURL(resolve(tempRoot, 'plugins/demo/src/tools/sibling.js')).href}'`))
    assert.ok(rewritten.includes(`from '${pathToFileURL(resolve(tempRoot, 'plugins/demo/src/shared/b.js')).href}'`))
    assert.ok(rewritten.includes(`export { c } from '${pathToFileURL(resolve(tempRoot, 'plugins/demo/src/tools/c.mjs')).href}'`))
    assert.ok(rewritten.includes(`import '${pathToFileURL(resolve(tempRoot, 'plugins/demo/src/tools/init.js')).href}'`))
    assert.ok(rewritten.includes(`import('${pathToFileURL(resolve(tempRoot, 'plugins/demo/src/tools/lazy.js')).href}')`))
    assert.ok(rewritten.includes(`from '${pathToFileURL(resolve(tempRoot, 'alt/override.js')).href}'`))
    assert.ok(rewritten.includes("// import './fake.js'"))
    assert.ok(rewritten.includes("/* from './fake.js' */"))
    assert.ok(rewritten.includes('const literal = "copied from \'./fake.js\'"'))
    assert.ok(rewritten.includes("const tpl = `from './fake.js'`"))
  } finally {
    rmSync(tempRoot, { recursive: true, force: true })
  }
})

test('runMutationSuite resolves undeclared relative sibling and parent imports in isolated temp copies', async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'gate-mutant-rel-'))
  try {
    mkdirSync(join(tempRoot, 'shared'), { recursive: true })
    mkdirSync(join(tempRoot, 'gates'), { recursive: true })
    const helperPath = join(tempRoot, 'shared/helper.mjs')
    const siblingPath = join(tempRoot, 'gates/sibling.mjs')
    writeFileSync(helperPath, "export const PREFIX = 'ok:'\n", 'utf8')
    writeFileSync(siblingPath, "export const SUFFIX = 'from ./fake.js'\n", 'utf8')
    writeFileSync(
      join(tempRoot, 'gates/target.mjs'),
      [
        "import { PREFIX } from '../shared/helper.mjs'",
        "import { SUFFIX } from './sibling.mjs'",
        "export function check() { const safe = true; return safe ? `${PREFIX}${SUFFIX}` : 'bad' }",
      ].join('\n'),
      'utf8',
    )
    const helperHref = pathToFileURL(resolve(helperPath)).href
    const siblingHref = pathToFileURL(resolve(siblingPath)).href
    const report = await runMutationSuite([
      {
        id: 'undeclared-relative-import',
        target: 'gates/target.mjs',
        find: 'const safe = true',
        replace: 'const safe = false',
        rewriteImports: [],
        async probe(modulePath) {
          const content = readFileSync(modulePath, 'utf8')
          return (
            existsSync(helperPath)
            && existsSync(siblingPath)
            && content.includes(`from '${helperHref}'`)
            && content.includes(`from '${siblingHref}'`)
            && content.includes('const safe = true')
          )
        },
      },
    ], { rootDir: tempRoot })
    assert.equal(report.ok, true, JSON.stringify(report.results))
    assert.equal(report.killed, 1)
    assert.equal(report.survived, 0)
    assert.equal(report.errors, 0)
  } finally {
    rmSync(tempRoot, { recursive: true, force: true })
  }
})
