import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  computeHostKitDigest,
  writePluginHostKitBundle,
} from '../packages/host-kit/scripts/bundle.mjs'
import { verifyHostKitBundles } from './verify-host-kit-bundles.mjs'

function makeFixtureWorkspace(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'verify-host-kit-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(root, rel)
    mkdirSync(dirname(abs), { recursive: true })
    writeFileSync(abs, content, 'utf8')
  }
  return root
}

test('passes when consumer bundle, files whitelist, and build wiring are fresh', async (t) => {
  const root = makeFixtureWorkspace(t, {
    'packages/host-kit/package.json': JSON.stringify({ name: '@omnimux/host-kit', version: '0.1.0', type: 'module' }),
    'packages/host-kit/src/index.js': 'export const ok = true\n',
    'packages/host-kit/types/index.d.ts': 'export declare const ok: boolean\n',
    'plugins/demo/package.json': JSON.stringify({
      name: 'demo',
      version: '0.1.0',
      files: ['src', 'lib/host-kit.js'],
      scripts: { build: 'node ../../packages/host-kit/scripts/bundle.mjs .' },
    }),
  })
  const hostKitRoot = join(root, 'packages', 'host-kit')
  await writePluginHostKitBundle(join(root, 'plugins', 'demo'), { hostKitRoot, quiet: true })

  const res = await verifyHostKitBundles({ pluginsWorkspaceRoot: root, hostKitRoot })
  assert.equal(res.ok, true)
  assert.equal(res.consumerCount, 1)
  assert.deepEqual(res.problems, [])
})

test('rejects stale digest, missing files entry, and missing build wiring', async (t) => {
  const root = makeFixtureWorkspace(t, {
    'packages/host-kit/package.json': JSON.stringify({ name: '@omnimux/host-kit', version: '0.1.0', type: 'module' }),
    'packages/host-kit/src/index.js': 'export const ok = true\n',
    'packages/host-kit/types/index.d.ts': 'export declare const ok: boolean\n',
    'plugins/demo/package.json': JSON.stringify({
      name: 'demo',
      version: '0.1.0',
      files: ['src'],
      scripts: { test: 'node --test' },
    }),
    'plugins/demo/lib/host-kit.js': '// Generated from @omnimux/host-kit; source-sha256: 0000\nexport const ok = false\n',
  })
  const res = await verifyHostKitBundles({ pluginsWorkspaceRoot: root, hostKitRoot: join(root, 'packages', 'host-kit') })
  assert.equal(res.ok, false)
  assert.ok(res.problems.some((p) => p.includes('package.json "files" must include "lib/host-kit.js"')))
  assert.ok(res.problems.some((p) => p.includes('must invoke @omnimux/host-kit bundle')))
  assert.ok(res.problems.some((p) => p.includes('does not match live @omnimux/host-kit digest')))
})

test('live repository passes host-kit bundle consistency verification', async () => {
  const pluginsWorkspaceRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const res = await verifyHostKitBundles({ pluginsWorkspaceRoot })
  assert.equal(res.ok, true, res.problems.join('\n'))
})

test('computes identical host-kit digest across LF and CRLF inputs', (t) => {
  const inputs = {
    'package.json': '{\n  "name": "@omnimux/host-kit",\n  "version": "0.1.0",\n  "type": "module"\n}\n',
    'src/index.js': 'export const ok = true\nexport function greet(name) {\n  return `hi ${name}`\n}\n',
    'types/index.d.ts': 'export declare const ok: boolean\nexport declare function greet(name: string): string\n',
  }
  const lfRoot = makeFixtureWorkspace(
    t,
    Object.fromEntries(Object.entries(inputs).map(([rel, body]) => [`packages/host-kit/${rel}`, body])),
  )
  const crlfRoot = makeFixtureWorkspace(
    t,
    Object.fromEntries(
      Object.entries(inputs).map(([rel, body]) => [`packages/host-kit/${rel}`, body.replace(/\n/g, '\r\n')]),
    ),
  )
  assert.equal(
    computeHostKitDigest(join(lfRoot, 'packages', 'host-kit')),
    computeHostKitDigest(join(crlfRoot, 'packages', 'host-kit')),
  )
})
