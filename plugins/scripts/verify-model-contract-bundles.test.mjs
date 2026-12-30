import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  buildGenerationCoreBundle,
  computeGenerationCoreDigest,
  writePluginGenerationCoreBundle,
} from '../packages/generation-capabilities/scripts/bundle.mjs'
import {
  buildClientSharedBundle,
  buildModelContractsBundle,
  computeClientSharedDigest,
  computeModelContractsDigest,
  writeClientSharedBundle,
  writePluginModelContractsBundle,
} from '../packages/client-shared/scripts/bundle-model-contracts.mjs'
import { verifyModelContractBundles } from './verify-model-contract-bundles.mjs'

function makeFixtureWorkspace(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'verify-model-contracts-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(root, rel)
    mkdirSync(dirname(abs), { recursive: true })
    writeFileSync(abs, content, 'utf8')
  }
  return root
}

function minimalPackages() {
  return {
    'packages/generation-capabilities/package.json': JSON.stringify({
      name: '@omnimux/generation-capabilities',
      version: '0.1.0',
      type: 'module',
    }),
    'packages/generation-capabilities/src/assets.js': 'export function canonicalMime(m) { return m.toLowerCase() }\n',
    'packages/generation-capabilities/src/candidate.js': 'export const candidateOk = true\n',
    'packages/generation-capabilities/src/codes.js': 'export const GUARD_CODES = Object.freeze({})\n',
    'packages/generation-capabilities/src/index.js': "export { canonicalMime } from './assets.js'\nexport * from './units.js'\n",
    'packages/generation-capabilities/src/parameters.js': 'export function checkParameterMember() { return { status: "member" } }\n',
    'packages/generation-capabilities/src/projection.js': 'export function projectMediaParameterDomains() { return {} }\n',
    'packages/generation-capabilities/src/units.js': 'export const BYTES_PER_MB = 1048576\n',
    'packages/generation-capabilities/types/index.d.ts': 'export declare const BYTES_PER_MB: number\nexport declare function canonicalMime(m: string): string\n',
    'packages/client-shared/package.json': JSON.stringify({
      name: '@omnimux/client-shared',
      version: '0.1.0',
      type: 'module',
    }),
    'packages/client-shared/src/model-contracts.js': 'export const LEGACY_OPERATION_MAP = Object.freeze({ i2v: "first_frame" })\n',
    'packages/client-shared/src/model-contracts/aspect-geometry.js': 'export const ASPECT_RATIO_GEOMETRIES = Object.freeze({})\n',
    'packages/client-shared/src/model-contracts/parameter-policy.js': 'export const CORE_CURATED_MEDIA_PARAMS = Object.freeze({ image: [], video: [] })\n',
    'packages/client-shared/src/model-contracts/pricing-estimate.js': 'export function estimateChannelMediaCost() { return null }\n',
    'packages/client-shared/src/model-contracts/reference-duration.js': 'export function formatCompactVideoDuration() { return "" }\nexport function resolveReferenceDurationAlignment() { return null }\n',
  }
}

test('passes when generation-core and model-contracts consumers have fresh bundles and clean sources', async (t) => {
  const root = makeFixtureWorkspace(t, {
    ...minimalPackages(),
    'plugins/demo/package.json': JSON.stringify({
      name: 'demo',
      version: '0.1.0',
      files: ['src', 'lib/generation-core.js', 'lib/model-contracts.js'],
      scripts: { build: 'node scripts/build-host.mjs' },
    }),
    'plugins/demo/scripts/build-host.mjs': [
      "import { writePluginGenerationCoreBundle } from '../../../packages/generation-capabilities/scripts/bundle.mjs'",
      "import { writePluginModelContractsBundle } from '../../../packages/client-shared/scripts/bundle-model-contracts.mjs'",
      'await writePluginGenerationCoreBundle(import.meta.dirname)',
      'await writePluginModelContractsBundle(import.meta.dirname)',
    ].join('\n'),
    'plugins/compiled-viewer/package.json': JSON.stringify({
      name: 'compiled-viewer',
      version: '0.1.0',
      main: 'lib/index.js',
      files: ['lib/index.js', 'lib/client.js'],
      scripts: { build: 'node scripts/build.mjs' },
    }),
    'plugins/compiled-viewer/scripts/build.mjs': [
      "import { writePluginGenerationCoreBundle } from '../../../packages/generation-capabilities/scripts/bundle.mjs'",
      'await writePluginGenerationCoreBundle(import.meta.dirname)',
      'await build({ bundle: true })',
    ].join('\n'),
  })

  const generationCoreRoot = join(root, 'packages', 'generation-capabilities')
  const clientSharedRoot = join(root, 'packages', 'client-shared')
  await writePluginGenerationCoreBundle(join(root, 'plugins', 'demo'), { coreRoot: generationCoreRoot, quiet: true })
  await writePluginGenerationCoreBundle(join(root, 'plugins', 'compiled-viewer'), { coreRoot: generationCoreRoot, quiet: true })
  await writePluginModelContractsBundle(join(root, 'plugins', 'demo'), { clientSharedRoot, quiet: true })

  const res = await verifyModelContractBundles({
    pluginsWorkspaceRoot: root,
    generationCoreRoot,
    clientSharedRoot,
  })
  assert.equal(res.ok, true, res.problems.join('\n'))
  assert.equal(res.generationCoreConsumers, 2)
  assert.equal(res.modelContractsConsumers, 1)
})

test('rejects stale bundles, duplicate helper declarations, and middle-dot BYOK badges', async (t) => {
  const root = makeFixtureWorkspace(t, {
    ...minimalPackages(),
    'plugins/bad/package.json': JSON.stringify({
      name: 'bad',
      version: '0.1.0',
      files: ['src'],
      scripts: { test: 'node --test' },
    }),
    'plugins/bad/lib/generation-core.js': '// Generated from @omnimux/generation-capabilities; source-sha256: 0000\n',
    'plugins/bad/lib/model-contracts.js': '// Generated from @omnimux/client-shared; source-sha256: 0000\n',
    'plugins/bad/src/dup.ts': [
      'export const LEGACY_OPERATION_MAP = { a: "b" }',
      'export const BRAND_NAME_MAP = { openai: "OpenAI" }',
      'export function formatPriceLabel() { return "" }',
      'export function durationIsValid() { return true }',
      'export const badBadge = "自备 API Key · 直连专线"',
    ].join('\n'),
  })

  const res = await verifyModelContractBundles({
    pluginsWorkspaceRoot: root,
    generationCoreRoot: join(root, 'packages', 'generation-capabilities'),
    clientSharedRoot: join(root, 'packages', 'client-shared'),
  })
  assert.equal(res.ok, false)
  assert.ok(res.problems.some((p) => p.includes('duplicate model-contract map declaration')))
  assert.ok(res.problems.some((p) => p.includes('duplicate model-contract helper')))
  assert.ok(res.problems.some((p) => p.includes('duplicate durationIsValid helper')))
  assert.ok(res.problems.some((p) => p.includes('forbidden middle-dot BYOK badge')))
  assert.ok(res.problems.some((p) => p.includes('must ship/inline "lib/generation-core.js"')))
  assert.ok(res.problems.some((p) => p.includes('must ship/inline "lib/model-contracts.js"')))
  assert.ok(res.problems.some((p) => p.includes('banner does not match live @omnimux/generation-capabilities digest')))
  assert.ok(res.problems.some((p) => p.includes('banner does not match live @omnimux/client-shared/model-contracts digest')))
})

test('ignores commented duplicate declarations while catching TS arrow-typed helper duplicates', async (t) => {
  const root = makeFixtureWorkspace(t, {
    ...minimalPackages(),
    'plugins/comments-only/package.json': JSON.stringify({
      name: 'comments-only',
      version: '0.1.0',
      files: ['src'],
    }),
    'plugins/comments-only/src/safe.tsx': [
      'export const View = () => <p>don\'t wait</p>;',
      '// export function formatPriceLabel() { return "" }',
      '/* export const BRAND_NAME_MAP = { openai: "OpenAI" } */',
      'export const note = "/* not a duplicate */";',
    ].join('\n'),
    'plugins/ts-typed/package.json': JSON.stringify({
      name: 'ts-typed',
      version: '0.1.0',
      files: ['src'],
    }),
    'plugins/ts-typed/src/dup.ts': [
      'export const formatPriceLabel: (p: unknown) => string = (p) => "";',
    ].join('\n'),
    'plugins/regex-and-inline/package.json': JSON.stringify({
      name: 'regex-and-inline',
      version: '0.1.0',
      files: ['src'],
    }),
    'plugins/regex-and-inline/src/dup.ts': [
      'const splitter = /[/*]/;',
      'export const formatPriceLabel = (p: string): { label: string } => ({ label: p });',
      'void splitter;',
    ].join('\n'),
    'plugins/multiline-type/package.json': JSON.stringify({
      name: 'multiline-type',
      version: '0.1.0',
      files: ['src'],
    }),
    'plugins/multiline-type/src/dup.ts': [
      'export const formatBillingLabel:',
      '  (p: string) => { label: string } =',
      '  (p) => ({ label: p });',
    ].join('\n'),
  })

  const res = await verifyModelContractBundles({
    pluginsWorkspaceRoot: root,
    generationCoreRoot: join(root, 'packages', 'generation-capabilities'),
    clientSharedRoot: join(root, 'packages', 'client-shared'),
  })
  assert.equal(res.ok, false)
  assert.equal(res.problems.some((p) => p.includes('[comments-only]')), false)
  assert.ok(res.problems.some((p) => p.includes('[ts-typed] duplicate model-contract helper')))
  assert.ok(res.problems.some((p) => p.includes('[regex-and-inline] duplicate model-contract helper')))
  assert.ok(res.problems.some((p) => p.includes('[multiline-type] duplicate model-contract helper')))
})

test('live repository passes model-contract bundle and anti-duplication verification', async () => {
  const pluginsWorkspaceRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const res = await verifyModelContractBundles({ pluginsWorkspaceRoot })
  assert.equal(res.ok, true, res.problems.join('\n'))
})

test('CRLF and LF source checkouts yield identical digests and LF outputs across shared bundles', async (t) => {
  const lfBase = {
    ...minimalPackages(),
    'packages/generation-capabilities/src/assets.js': [
      '// Multi-line header comment',
      'export function canonicalMime(m) {',
      '  return m.toLowerCase()',
      '}',
      '',
    ].join('\n'),
    'packages/generation-capabilities/src/candidate.js': '/**\n * Candidate check\n */\nexport const candidateOk = true\n',
    'packages/client-shared/src/model-contracts.js': [
      '// Model contracts banner comment',
      'export const LEGACY_OPERATION_MAP = Object.freeze({',
      '  i2v: "first_frame",',
      '  t2v: "text_to_video",',
      '})',
      '',
    ].join('\n'),
    'packages/client-shared/src/templates/featured-apps-data.js': [
      'export const FEATURED_APPS_LIST = [',
      '  { id: "demo", label: "Demo App" },',
      ']',
      '',
    ].join('\n'),
    'packages/client-shared/src/presets/gxgen-presets.js': 'export const GXGEN = [{ id: "g1" }]\n',
    'packages/client-shared/src/presets/catalog.js': [
      "import { GXGEN } from './gxgen-presets.js'",
      'export const PRESETS = GXGEN',
      '',
    ].join('\n'),
    'plugins/demo/package.json': JSON.stringify({
      name: 'demo',
      version: '0.1.0',
      files: ['src', 'lib/generation-core.js', 'lib/model-contracts.js'],
      scripts: { build: 'node scripts/build-client.mjs' },
    }),
    'plugins/demo/scripts/build-client.mjs': [
      "import { writePluginGenerationCoreBundle } from '../../../packages/generation-capabilities/scripts/bundle.mjs'",
      "import { writePluginModelContractsBundle } from '../../../packages/client-shared/scripts/bundle-model-contracts.mjs'",
      'await writePluginGenerationCoreBundle(import.meta.dirname)',
      'await writePluginModelContractsBundle(import.meta.dirname)',
    ].join('\n'),
  }

  const crlfFixture = Object.fromEntries(
    Object.entries(lfBase).map(([rel, content]) => [rel, content.replace(/\n/g, '\r\n')]),
  )
  const lfRoot = makeFixtureWorkspace(t, lfBase)
  const crlfRoot = makeFixtureWorkspace(t, crlfFixture)

  const lfGenRoot = join(lfRoot, 'packages', 'generation-capabilities')
  const crlfGenRoot = join(crlfRoot, 'packages', 'generation-capabilities')
  assert.equal(computeGenerationCoreDigest(crlfGenRoot), computeGenerationCoreDigest(lfGenRoot))

  const [lfGenBuilt, crlfGenBuilt] = await Promise.all([
    buildGenerationCoreBundle({ coreRoot: lfGenRoot }),
    buildGenerationCoreBundle({ coreRoot: crlfGenRoot }),
  ])
  assert.equal(crlfGenBuilt.sha256, lfGenBuilt.sha256)
  assert.equal(crlfGenBuilt.code, lfGenBuilt.code)
  assert.equal(lfGenBuilt.code.includes('\r'), false)

  const lfSharedRoot = join(lfRoot, 'packages', 'client-shared')
  const crlfSharedRoot = join(crlfRoot, 'packages', 'client-shared')
  assert.equal(computeModelContractsDigest(crlfSharedRoot), computeModelContractsDigest(lfSharedRoot))

  const [lfModelBuilt, crlfModelBuilt] = await Promise.all([
    buildModelContractsBundle({ clientSharedRoot: lfSharedRoot }),
    buildModelContractsBundle({ clientSharedRoot: crlfSharedRoot }),
  ])
  assert.equal(crlfModelBuilt.sha256, lfModelBuilt.sha256)
  assert.equal(crlfModelBuilt.code, lfModelBuilt.code)
  assert.equal(lfModelBuilt.code.includes('\r'), false)

  const sharedTargets = [
    { entry: 'src/templates/featured-apps-data.js', sourceFiles: ['src/templates/featured-apps-data.js'], outName: 'featured-apps-data.js' },
    { entry: 'src/presets/catalog.js', sourceFiles: ['src/presets/catalog.js', 'src/presets/gxgen-presets.js'], outName: 'presets-catalog.js' },
  ]
  for (const target of sharedTargets) {
    assert.equal(
      computeClientSharedDigest(crlfSharedRoot, target.sourceFiles),
      computeClientSharedDigest(lfSharedRoot, target.sourceFiles),
    )
    const lfOut = await writeClientSharedBundle(join(lfRoot, 'plugins', 'demo'), { ...target, clientSharedRoot: lfSharedRoot, quiet: true })
    const crlfOut = await writeClientSharedBundle(join(crlfRoot, 'plugins', 'demo'), { ...target, clientSharedRoot: crlfSharedRoot, quiet: true })
    assert.equal(crlfOut.sha256, lfOut.sha256)
    assert.equal(readFileSync(crlfOut.outFile, 'utf8'), readFileSync(lfOut.outFile, 'utf8'))
    assert.equal(readFileSync(crlfOut.outFile, 'utf8').includes('\r'), false)
  }

  // Simulate LF-committed plugin bundles checked against a Windows CRLF source tree.
  await writePluginGenerationCoreBundle(join(crlfRoot, 'plugins', 'demo'), { coreRoot: lfGenRoot, quiet: true })
  await writePluginModelContractsBundle(join(crlfRoot, 'plugins', 'demo'), { clientSharedRoot: lfSharedRoot, quiet: true })
  const crossPlatformCheck = await verifyModelContractBundles({
    pluginsWorkspaceRoot: crlfRoot,
    generationCoreRoot: crlfGenRoot,
    clientSharedRoot: crlfSharedRoot,
  })
  assert.equal(crossPlatformCheck.ok, true, crossPlatformCheck.problems.join('\n'))
})
