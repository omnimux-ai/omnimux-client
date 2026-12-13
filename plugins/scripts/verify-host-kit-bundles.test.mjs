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

test('accepts compiled lib/ + build.mjs and bundled dist/index.js + build-host.mjs consumers', async (t) => {
  const root = makeFixtureWorkspace(t, {
    'packages/host-kit/package.json': JSON.stringify({ name: '@omnimux/host-kit', version: '0.1.0', type: 'module' }),
    'packages/host-kit/src/index.js': 'export const ok = true\n',
    'packages/host-kit/types/index.d.ts': 'export declare const ok: boolean\n',
    'plugins/lib-consumer/package.json': JSON.stringify({
      name: 'lib-consumer',
      version: '0.1.0',
      files: ['lib'],
      scripts: { build: 'node scripts/build.mjs' },
    }),
    'plugins/lib-consumer/scripts/build.mjs': 'import { writePluginHostKitBundle } from "../../../packages/host-kit/scripts/bundle.mjs"\n',
    'plugins/dist-consumer/package.json': JSON.stringify({
      name: 'dist-consumer',
      version: '0.1.0',
      main: 'dist/index.js',
      files: ['dist/index.js'],
      scripts: { build: 'node scripts/build-host.mjs && node scripts/build-client.mjs' },
    }),
    'plugins/dist-consumer/scripts/build-host.mjs': 'import { writePluginHostKitBundle } from "../../../packages/host-kit/scripts/bundle.mjs"\nawait writePluginHostKitBundle(import.meta.dirname)\nawait esbuild.build({})\n',
  })
  const hostKitRoot = join(root, 'packages', 'host-kit')
  await writePluginHostKitBundle(join(root, 'plugins', 'lib-consumer'), { hostKitRoot, quiet: true })
  await writePluginHostKitBundle(join(root, 'plugins', 'dist-consumer'), { hostKitRoot, quiet: true })

  const res = await verifyHostKitBundles({ pluginsWorkspaceRoot: root, hostKitRoot })
  assert.equal(res.ok, true, res.problems.join('\n'))
  assert.equal(res.consumerCount, 2)
})

test('rejects duplicate SSRF helper definitions and out-of-order dist build-host wiring', async (t) => {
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
    'plugins/demo/src/guard.js': 'export function expandIpv6Words(raw) { return null }\nconst isPrivateOrLoopbackHost = (h) => false\n',
    'plugins/demo/src/arrow.ts': 'const isBlockedIpv4 = (ip: string): boolean => true\n',
    'plugins/bad-dist/package.json': JSON.stringify({
      name: 'bad-dist',
      version: '0.1.0',
      main: 'dist/index.js',
      files: ['!lib/host-kit.js', 'dist/'],
      scripts: { build: 'node scripts/build-host.mjs' },
    }),
    'plugins/bad-dist/scripts/build-host.mjs': 'import { writePluginHostKitBundle } from "../../../packages/host-kit/scripts/bundle.mjs"\nawait esbuild.build({})\nawait writePluginHostKitBundle(import.meta.dirname)\n',
  })
  const hostKitRoot = join(root, 'packages', 'host-kit')
  await writePluginHostKitBundle(join(root, 'plugins', 'demo'), { hostKitRoot, quiet: true })
  await writePluginHostKitBundle(join(root, 'plugins', 'bad-dist'), { hostKitRoot, quiet: true })

  const res = await verifyHostKitBundles({ pluginsWorkspaceRoot: root, hostKitRoot })
  assert.equal(res.ok, false)
  assert.ok(res.problems.some((p) => p.includes('duplicate SSRF helper in src/guard.js')))
  assert.ok(res.problems.some((p) => p.includes('duplicate SSRF helper in src/arrow.ts')))
  assert.ok(res.problems.some((p) => p.includes('[bad-dist] package.json "files" must include')))
})

test('rejects duplicate host-kit skill helper definitions inside plugin src files', async (t) => {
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
    'plugins/demo/src/skills-dup.js': 'function resolvePhysicalDir(dir) { return dir }\nconst parseInvocationPolicy = (m) => ({ modelInvocable: true, userInvocable: true })\n',
  })
  const hostKitRoot = join(root, 'packages', 'host-kit')
  await writePluginHostKitBundle(join(root, 'plugins', 'demo'), { hostKitRoot, quiet: true })

  const res = await verifyHostKitBundles({ pluginsWorkspaceRoot: root, hostKitRoot })
  assert.equal(res.ok, false)
  assert.ok(res.problems.some((p) => p.includes('duplicate host-kit skill helper in src/skills-dup.js')))
})

test('rejects duplicate host-kit HTTP auth helpers inside consumer src files while allowing re-exports', async (t) => {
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
    'plugins/demo/src/reexport.js': "export { requestRejection } from '../lib/host-kit.js'\n",
    'plugins/demo/src/auth-dup.js': 'export function hostRequestRejection(req) { return req ? undefined : 503 }\n',
  })
  const hostKitRoot = join(root, 'packages', 'host-kit')
  await writePluginHostKitBundle(join(root, 'plugins', 'demo'), { hostKitRoot, quiet: true })

  const res = await verifyHostKitBundles({ pluginsWorkspaceRoot: root, hostKitRoot })
  assert.equal(res.ok, false)
  assert.ok(res.problems.some((p) => p.includes('duplicate HTTP auth helper in src/auth-dup.js')))
  assert.equal(res.problems.some((p) => p.includes('src/reexport.js')), false)
})

test('rejects duplicate resolveDshHome and tool helpers inside consumer src files while allowing re-exports', async (t) => {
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
    'plugins/demo/src/reexport.ts': "export { resolveDshHome, objectParams, JSON_TOOL_OUTPUT as jsonOut, sanitizeLosslessJson } from '../lib/host-kit.js'\n",
    'plugins/demo/src/dsh-home-dup.js': 'export function resolveDshHome(homeDir) { return homeDir || "/tmp/.dsh" }\n',
    'plugins/demo/src/tools-dup.js': 'function objectParams(fields) { return fields }\nconst requireConfirm = (c, l) => null\n',
    'plugins/demo/src/json-dup.ts': 'export function sanitizeLosslessJson(v: unknown): unknown { return v }\n',
  })
  const hostKitRoot = join(root, 'packages', 'host-kit')
  await writePluginHostKitBundle(join(root, 'plugins', 'demo'), { hostKitRoot, quiet: true })

  const res = await verifyHostKitBundles({ pluginsWorkspaceRoot: root, hostKitRoot })
  assert.equal(res.ok, false)
  assert.ok(res.problems.some((p) => p.includes('duplicate resolveDshHome helper in src/dsh-home-dup.js')))
  assert.ok(res.problems.some((p) => p.includes('duplicate host-kit tool helper in src/tools-dup.js')))
  assert.ok(res.problems.some((p) => p.includes('duplicate host-kit tool helper in src/json-dup.ts')))
  assert.equal(res.problems.some((p) => p.includes('src/reexport.ts')), false)
})

test('rejects duplicate social CDN/Shop/URL helpers inside consumer src files while allowing re-exports', async (t) => {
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
    'plugins/demo/src/reexport.js': "export { REVIEWED_SOCIAL_MEDIA_CDN_SUFFIXES, isReviewedSocialMediaCdnHost, extractTikTokShopProductId } from '../lib/host-kit.js'\nexport { hostMatchesDomain, synthesizedPostUrl } from 'dsh-ui-kit/social-platforms'\n",
    'plugins/demo/src/cdn-dup.ts': 'export const REVIEWED_SOCIAL_MEDIA_CDN_SUFFIXES: readonly string[] = []\nexport function isReviewedSocialMediaCdnHost(h: unknown): boolean { return false }\n',
    'plugins/demo/src/url-dup.js': 'function hostMatchesDomain(h, d) { return h === d }\nexport function synthesizedPostUrl(p, id) { return "" }\n',
  })
  const hostKitRoot = join(root, 'packages', 'host-kit')
  await writePluginHostKitBundle(join(root, 'plugins', 'demo'), { hostKitRoot, quiet: true })

  const res = await verifyHostKitBundles({ pluginsWorkspaceRoot: root, hostKitRoot })
  assert.equal(res.ok, false)
  assert.ok(res.problems.some((p) => p.includes('duplicate social CDN/Shop helper in src/cdn-dup.ts')))
  assert.ok(res.problems.some((p) => p.includes('duplicate social URL helper in src/url-dup.js')))
  assert.equal(res.problems.some((p) => p.includes('src/reexport.js')), false)
})

test('rejects duplicate Chrome/CDP helpers inside plugin src files while allowing re-exports', async (t) => {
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
    'plugins/demo/src/reexport.js': "export { locateChromeBrowser, createLoopbackCdpClient } from '../lib/host-kit.js'\n",
    'plugins/demo/src/chrome-dup.js': 'function cacheCandidates(root) { return [] }\nexport function waitForDevToolsActivePort(file) { return null }\n',
    'plugins/demo/src/cdp-dup.js': 'const createLoopbackCdpClient = (ws) => ({ ws })\n',
  })
  const hostKitRoot = join(root, 'packages', 'host-kit')
  await writePluginHostKitBundle(join(root, 'plugins', 'demo'), { hostKitRoot, quiet: true })

  const res = await verifyHostKitBundles({ pluginsWorkspaceRoot: root, hostKitRoot })
  assert.equal(res.ok, false)
  assert.ok(res.problems.some((p) => p.includes('duplicate host-kit Chrome/CDP helper in src/chrome-dup.js')))
  assert.ok(res.problems.some((p) => p.includes('duplicate host-kit Chrome/CDP helper in src/cdp-dup.js')))
  assert.equal(res.problems.some((p) => p.includes('src/reexport.js')), false)
})
