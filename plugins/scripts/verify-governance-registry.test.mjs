import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, lstatSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inspectGovernance } from './lib/governance-registry.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
// Monorepo layout puts plugin scripts under <repo>/plugins/scripts, root orchestration
// scripts under <repo>/scripts, and workflows under <repo>/.github/workflows.
// Key all snapshot inputs relative to `repoRoot` and inspect with `packageDir: 'plugins'`.
const repoRoot = resolve(root, '..')
const sources = new Map()
const workflows = new Map()
function collect(directory, output, pattern) {
  for (const item of readdirSync(directory, { withFileTypes: true })) {
    if (['node_modules', '.worktrees', '.git'].includes(item.name)) continue
    const path = join(directory, item.name)
    if (item.isSymbolicLink()) throw new Error('Governance source links are unsupported')
    if (item.isDirectory()) collect(path, output, pattern)
    else if (item.isFile() && pattern.test(item.name)) output.set(relative(repoRoot, path).split(sep).join('/'), readFileSync(path, 'utf8'))
  }
}
collect(join(root, 'scripts'), sources, /\.(?:mjs|js|sh|py)$/)
for (const item of readdirSync(join(repoRoot, 'scripts'), { withFileTypes: true })) {
  if (!item.isFile() || !/\.(?:mjs|js|sh|py)$/.test(item.name)) continue
  if (item.isSymbolicLink()) throw new Error('Governance source links are unsupported')
  const path = join(repoRoot, 'scripts', item.name)
  const key = `scripts/${item.name}`
  if (sources.has(key)) throw new Error(`Governance source key collision at ${key}`)
  sources.set(key, readFileSync(path, 'utf8'))
}
collect(join(repoRoot, '.github', 'workflows'), workflows, /\.ya?ml$/)
const manifest = JSON.parse(readFileSync(join(root, 'scripts/governance-manifest.json'), 'utf8'))
const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
function readSourceUnderBase(baseDir, path) {
  const canonicalBase = resolve(baseDir)
  const absolute = resolve(canonicalBase, path)
  if (!absolute.startsWith(canonicalBase + sep)) throw new Error('Governance source leaves repository')
  try {
    let current = dirname(absolute)
    while (current !== canonicalBase) {
      const stat = lstatSync(current)
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Noncanonical governance source directory')
      current = dirname(current)
    }
    const stat = lstatSync(absolute)
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Nonregular governance source')
    return readFileSync(absolute, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null
    throw error
  }
}
const readExternalSource = path => readSourceUnderBase(root, path)
const readRepoExternalSource = path => readSourceUnderBase(repoRoot, path)
const governanceOptions = { packageDir: 'plugins', scriptRoots: ['plugins/scripts', 'scripts'] }
let result = inspectGovernance(manifest, sources, packageJson, workflows, governanceOptions)
for (let round = 0; round < 64; round++) {
  let added = 0
  for (const item of result.unknowns) {
    if (item.code !== 'target-not-supplied' || sources.has(item.target)) continue
    const path = item.target
    if (typeof path !== 'string' || !/^(?:plugins\/(?:plugins|packages|tests)\/|app\/scripts\/)/.test(path) || path.split('/').some(part => ['..', '.', 'node_modules', '.worktrees', 'lib', 'dist', 'build'].includes(part))) continue
    const content = readRepoExternalSource(path)
    if (content === null) continue
    sources.set(path, content)
    added++
  }
  if (!added) break
  result = inspectGovernance(manifest, sources, packageJson, workflows, governanceOptions)
  if (round === 63) throw new Error('Governance source closure limit exceeded')
}

test('every real script including tests Python and nested helpers has an exact registered category', () => {
  assert.deepEqual(result.diagnostics.filter(item => ['inventory-unregistered', 'registry-ghost', 'registry-duplicate', 'registry-cross-category', 'registry-path-unsafe', 'manifest-version', 'category-shape'].includes(item.code)), [])
  assert.equal(result.reachability.inventory.length > 0, true)
})

test('registered categories match actual workflow roots and bounded static dependencies', () => {
  assert.deepEqual(result.diagnostics, [])
  assert.equal(Object.keys(result.reachability.classification).length, result.reachability.inventory.length)
  for (const [path, classification] of Object.entries(result.reachability.classification)) {
    assert.equal(classification.registered, classification.expected, path)
  }
  const reasons = new Map()
  for (const item of result.unknowns) reasons.set(item.code, (reasons.get(item.code) || 0) + 1)
  console.log('Governance unknown edges remain unproven:', Object.fromEntries(reasons))
})

test('missing optional external sources remain unknown without interrupting inventory checks', () => {
  assert.equal(readExternalSource('plugins/governance-missing-source-fixture/not-present.mjs'), null)
  assert.throws(() => readExternalSource('plugins/omnimux/package.json/not-present.mjs'), /Noncanonical governance source directory/)
  const sample = inspectGovernance({ version: 2, ciRequired: ['entry.mjs'], localRequired: [], manual: [], deprecated: [] }, { 'scripts/entry.mjs': "import '../plugins/governance-missing-source-fixture/not-present.mjs';" }, { scripts: {} }, { '.github/workflows/example.yml': { jobs: { check: { steps: [{ run: 'node scripts/entry.mjs' }] } } } })
  assert.deepEqual(sample.diagnostics, [])
  assert.equal(sample.unknowns.some(item => item.code === 'target-not-supplied'), true)
})

test('missing real helpers and ghost entries fail rather than becoming empty successful checks', () => {
  const empty = { version: 2, ciRequired: [], localRequired: [], manual: [], deprecated: [] }
  const missing = inspectGovernance(empty, { 'scripts/lib/real.mjs': 'export const value = 1;' }, { scripts: {} }, {})
  assert.equal(missing.diagnostics.some(item => item.code === 'inventory-unregistered'), true)
  const ghost = inspectGovernance({ version: 2, ciRequired: [], localRequired: [], manual: ['ghost.py'], deprecated: [] }, {}, { scripts: {} }, {})
  assert.equal(ghost.diagnostics.some(item => item.code === 'registry-ghost'), true)
})

test('monorepo inspection resolves plugins workflow working-directory to real ciRequired plugin scripts', () => {
  const ciSet = new Set(result.reachability.ci)
  for (const expected of [
    'plugins/scripts/build-all.mjs',
    'plugins/scripts/verify-governance-registry.test.mjs',
    'plugins/scripts/lib/governance-registry.mjs',
    'plugins/scripts/verify-no-cycles.mjs',
    'plugins/scripts/verify-silent-catch.mjs',
    'scripts/workspace-check.mjs',
  ]) {
    assert.equal(ciSet.has(expected), true, expected)
  }
  assert.equal(result.reachability.ci.filter(path => path.startsWith('plugins/scripts/')).length > 50, true)
})
