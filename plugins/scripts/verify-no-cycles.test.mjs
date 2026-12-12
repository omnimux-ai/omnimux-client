import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { extractRuntimeImports, findRuntimeCycles } from './verify-no-cycles.mjs'

function makeFixtureRepo(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'verify-no-cycles-'))
  t.after(() => { rmSync(root, { recursive: true, force: true }) })
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(root, rel)
    mkdirSync(dirname(abs), { recursive: true })
    writeFileSync(abs, content, 'utf8')
  }
  return root
}

test('detects a 2-file runtime static-import cycle', (t) => {
  const root = makeFixtureRepo(t, {
    'plugins/plugins/demo/src/a.js': "import { b } from './b.js'\nexport const a = () => b\n",
    'plugins/plugins/demo/src/b.js': "import { a } from './a.js'\nexport const b = () => a\n",
  })
  const res = findRuntimeCycles({ repoRoot: root, roots: ['plugins/plugins'] })
  assert.equal(res.scannedFiles, 2)
  assert.equal(res.cycles.length, 1)
  assert.equal(res.cycles[0].size, 2)
  assert.deepEqual(
    res.cycles[0].nodes.map(n => n.file),
    ['plugins/plugins/demo/src/a.js', 'plugins/plugins/demo/src/b.js'],
  )
})

test('detects a 3-file TypeScript runtime cycle with .ts -> .js specifiers', (t) => {
  const root = makeFixtureRepo(t, {
    'plugins/plugins/demo/src/a.ts': "import { b } from './b.js'\nexport const a = b\n",
    'plugins/plugins/demo/src/b.ts': "import { c } from './c.ts'\nexport const b = c\n",
    'plugins/plugins/demo/src/c.ts': "import { a } from './a.ts'\nexport const c = a\n",
  })
  const res = findRuntimeCycles({ repoRoot: root, roots: ['plugins/plugins'] })
  assert.equal(res.cycles.length, 1)
  assert.equal(res.cycles[0].size, 3)
})

test('ignores pure type-only imports and exports', (t) => {
  const root = makeFixtureRepo(t, {
    'app/dsh-desktop-next/src/profiles.ts': [
      "import { helper } from './recovery.ts'",
      "export class NextProfiles { run() { return helper() } }",
    ].join('\n'),
    'app/dsh-desktop-next/src/recovery.ts': [
      "import type { NextProfiles } from './profiles.ts'",
      "import type DefaultProfile from './profiles.ts'",
      "import { type SomeA, type SomeB as AliasB } from './profiles.ts'",
      "export type { NextProfiles } from './profiles.ts'",
      "export type * from './profiles.ts'",
      "export function helper(p?: NextProfiles) { return p }",
    ].join('\n'),
  })
  const res = findRuntimeCycles({ repoRoot: root, roots: ['app/dsh-desktop-next/src'] })
  assert.equal(res.scannedFiles, 2)
  assert.equal(res.cycles.length, 0)
})

test('detects mixed runtime + type named import cycle', (t) => {
  const root = makeFixtureRepo(t, {
    'plugins/plugins/demo/src/a.ts': "export const val = 1\nimport { other } from './b.ts'\nexport { other }\n",
    'plugins/plugins/demo/src/b.ts': "import { type Foo, val } from './a.ts'\nexport const other = val\n",
  })
  const res = findRuntimeCycles({ repoRoot: root, roots: ['plugins/plugins'] })
  assert.equal(res.cycles.length, 1)
  assert.equal(res.cycles[0].size, 2)
})

test('ignores commented imports, multiline template strings, test files, and openreel vendor dir', (t) => {
  const imports = extractRuntimeImports([
    "// import { x } from './b.js'",
    "/* import { y } from './c.js' */",
    "const text = `\nimport { z } from './d.js'\n`",
    "import { real } from './leaf.js'",
  ].join('\n'))
  assert.deepEqual(imports, ['./leaf.js'])

  const root = makeFixtureRepo(t, {
    'plugins/plugins/omnimux-clip/src/client/openreel/a.ts': "import { b } from './b.ts'\nexport const a = b\n",
    'plugins/plugins/omnimux-clip/src/client/openreel/b.ts': "import { a } from './a.ts'\nexport const b = a\n",
    'plugins/plugins/demo/src/a.js': "export const a = 1\n",
    'plugins/plugins/demo/src/a.test.js': "import { a } from './a.js'\nexport const t = a\n",
  })
  const res = findRuntimeCycles({ repoRoot: root, roots: ['plugins/plugins'] })
  assert.equal(res.scannedFiles, 1)
  assert.equal(res.cycles.length, 0)
})

test('does not match import/export across statement boundaries', () => {
  assert.deepEqual(
    extractRuntimeImports("export type Foo = { a: string }\nimport { bar } from './bar.ts'\n"),
    ['./bar.ts'],
  )
  assert.deepEqual(
    extractRuntimeImports("export const x = 1\nimport type { Baz } from './baz.ts'\n"),
    [],
  )
})

test('real repository passes with 0 runtime circular dependencies', () => {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
  const res = findRuntimeCycles({ repoRoot })
  assert.ok(res.scannedFiles > 2000, `Expected >2000 scanned source files, got ${res.scannedFiles}`)
  assert.deepEqual(res.cycles, [])
})
