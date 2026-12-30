import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { createScope } from '@deepseek-ai/dsh-scope'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import { SessionProjectionRegistry } from '@deepseek-ai/dsh-session-projection'
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { ToolsService } from '@deepseek-ai/dsh-tools'
import { workspaceRegistryFixture } from '../../tests/fixtures/workspaces.mjs'
import { createBotRuntime } from './index.js'
import { matchWildcard, searchWorkspace } from './workspace-search.js'

async function makeSearchHarness(t) {
  const rootDir = realpathSync(mkdtempSync(join(tmpdir(), 'omx-ws-search-')))
  t.after(() => rmSync(rootDir, { recursive: true, force: true }))
  const dshHome = join(rootDir, 'dsh')
  const wsDir = join(rootDir, 'ws')
  const extDir = join(rootDir, 'ext')
  const privDir = join(rootDir, 'priv')
  const privDir2 = join(rootDir, 'priv2')
  const archiveDir = join(rootDir, 'archive')
  for (const d of [dshHome, wsDir, extDir, privDir, privDir2, archiveDir]) mkdirSync(d, { recursive: true })

  const root = new Context()
  const dataFiber = root.plugin(PersistedSessionDataService)
  const projFiber = root.plugin(SessionProjectionRegistry)
  const promptFiber = root.plugin(SystemPrompt)
  const toolsFiber = root.plugin(ToolsService)
  await dataFiber
  await projFiber
  await promptFiber
  await toolsFiber
  const nativeToolsFiber = root.plugin(NativeToolRegistry)
  await nativeToolsFiber
  const loopFiber = root.plugin({ name: 'test-loop-search', inject: ['systemPrompt', 'tools'], apply() {} })
  await loopFiber
  t.after(async () => {
    await loopFiber.dispose()
    await nativeToolsFiber.dispose()
    await toolsFiber.dispose()
    await promptFiber.dispose()
    await projFiber.dispose()
    await dataFiber.dispose()
  })

  const agentsMap = new Map()
  const sessionsMap = new Map()
  const makeAgent = (sid, cwd = wsDir) => {
    if (!agentsMap.has(sid)) {
      const scope = createScope(loopFiber.ctx, { id: sid })
      const session = { id: sid, header: { id: sid, cwd }, events: [], snapshotEvents: () => [] }
      sessionsMap.set(sid, session)
      agentsMap.set(sid, {
        id: sid,
        sessionId: sid,
        status: 'idle',
        inbox: { nextTurn: [], nextStep: [] },
        session,
        ctx: scope.ctx,
        cancel() {},
        whenIdle: async () => {},
      })
    }
    return agentsMap.get(sid)
  }

  let savedState
  const fakeCtx = {
    get: name => {
      if (name === 'dshHome') return dshHome
      if (name === 'systemPrompt') return root.systemPrompt
      if (name === 'sandboxPolicy') return { resolve: () => ({ mode: 'workspace-write', workspaceRoot: wsDir }) }
      return undefined
    },
    systemPrompt: root.systemPrompt,
    logger: { warn() {} },
    tools: root.tools,
    on: () => () => {},
    agents: { get: id => agentsMap.get(id), list: () => [...agentsMap.values()] },
    sessions: { get: id => sessionsMap.get(id), async flush() { return true } },
    storageDomain: {
      async open(spec) {
        return {
          global: {
            get: () => spec.global.schema.parse(savedState ?? spec.global.initial),
            async set(next) { savedState = spec.global.schema.parse(structuredClone(next)) },
          },
          async close() {},
        }
      },
    },
    workspaceRegistry: workspaceRegistryFixture({ 'ws-1': wsDir }),
    sessionQuery: {
      observeSession: async () => {
        throw Object.assign(new Error('not found'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' })
      },
    },
    sessionController: {
      create: async ({ sessionId, cwd }) => {
        makeAgent(sessionId, cwd)
        return { sessionId }
      },
      resolveAgent: async id => ({ agent: makeAgent(id) }),
      rename: async () => {},
      cancel: async () => {},
      prompt: async () => ({ accepted: true, deferred: true }),
    },
  }

  const runtime = await createBotRuntime(fakeCtx)
  t.after(() => runtime.close())
  return { root, runtime, agentsMap, rootDir, dshHome, wsDir, extDir, privDir, privDir2, archiveDir }
}

test('searchWorkspace hits .agents/.venv and valid symlinks while pruning noisy metadata dirs and respecting flags', async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'omx-ws-basic-')))
  const ext = realpathSync(mkdtempSync(join(tmpdir(), 'omx-ws-ext-')))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
    rmSync(ext, { recursive: true, force: true })
  })

  mkdirSync(join(dir, '.agents', 'skills', 'demo'), { recursive: true })
  mkdirSync(join(dir, '.venv', 'bin'), { recursive: true })
  mkdirSync(join(dir, '.git'), { recursive: true })
  mkdirSync(join(dir, 'node_modules', 'pkg'), { recursive: true })

  writeFileSync(join(dir, '.agents', 'skills', 'demo', 'SKILL.md'), 'needle_token in skill\n', 'utf8')
  writeFileSync(join(dir, '.venv', 'bin', 'render_tool.py'), '# needle_token venv\nprint("ok")\n', 'utf8')
  writeFileSync(join(dir, '.git', 'config'), 'needle_token must be pruned\n', 'utf8')
  writeFileSync(join(dir, 'node_modules', 'pkg', 'index.js'), 'needle_token must be pruned\n', 'utf8')
  writeFileSync(join(dir, 'scene_1.txt'), 'plain CaseMarker text\n', 'utf8')
  writeFileSync(join(ext, 'linked_helper.py'), '# needle_token linked\n', 'utf8')
  symlinkSync(ext, join(dir, 'ext-link'), 'dir')
  symlinkSync(join(ext, 'linked_helper.py'), join(dir, 'single-link.py'), 'file')

  // Files mode finds hidden non-noisy folders + symlinks, prunes .git and node_modules
  const fileRes = await searchWorkspace({ rootPath: dir, mode: 'files', query: '*' })
  const rels = fileRes.matches.map(m => m.relativePath)
  assert.ok(rels.includes('.agents/skills/demo/SKILL.md'))
  assert.ok(rels.includes('.venv/bin/render_tool.py'))
  assert.ok(rels.includes('ext-link/linked_helper.py'))
  assert.ok(rels.includes('single-link.py'))
  assert.ok(!rels.some(r => r.startsWith('.git/') || r.startsWith('node_modules/')))

  const linkedHit = fileRes.matches.find(m => m.relativePath === 'ext-link/linked_helper.py')
  assert.equal(linkedHit?.symlinked, true)
  assert.equal(linkedHit?.resolvedPath, join(ext, 'linked_helper.py'))

  const singleHit = fileRes.matches.find(m => m.relativePath === 'single-link.py')
  assert.equal(singleHit?.symlinked, true)
  assert.equal(singleHit?.resolvedPath, join(ext, 'linked_helper.py'))

  // includeHidden: false skips .agents and .venv
  const noHidden = await searchWorkspace({ rootPath: dir, mode: 'files', query: '*', includeHidden: false })
  assert.ok(!noHidden.matches.some(m => m.relativePath.startsWith('.')))

  // followSymlinks: false skips symlinked directory and file
  const noLinks = await searchWorkspace({ rootPath: dir, mode: 'files', query: '*', followSymlinks: false })
  assert.ok(!noLinks.matches.some(m => m.relativePath.includes('ext-link') || m.relativePath === 'single-link.py'))

  // Content mode with fileGlob and wildcard matcher check
  const contentRes = await searchWorkspace({ rootPath: dir, mode: 'content', query: 'needle_token', fileGlob: '*.py' })
  assert.ok(contentRes.matches.every(m => m.relativePath.endsWith('.py')))
  assert.ok(contentRes.matches.some(m => m.relativePath === '.venv/bin/render_tool.py'))
  assert.ok(contentRes.matches.some(m => m.relativePath === 'ext-link/linked_helper.py' && m.symlinked === true))
  assert.equal(matchWildcard('scene_1.txt', 'scene_?.txt', false), true)
  assert.equal(matchWildcard('scene_12.txt', 'scene_?.txt', false), false)

  // Case sensitivity
  const sensitiveMiss = await searchWorkspace({ rootPath: dir, mode: 'content', query: 'casemarker', caseSensitive: true })
  assert.equal(sensitiveMiss.matches.length, 0)
  const insensitiveHit = await searchWorkspace({ rootPath: dir, mode: 'content', query: 'casemarker', caseSensitive: false })
  assert.equal(insensitiveHit.matches.length, 1)
})

test('searchWorkspace detects symlink cycles and parent escapes, skips binaries, and enforces truncation limits', async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'omx-ws-bounds-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  mkdirSync(join(dir, 'sub', 'deep', 'deeper'), { recursive: true })
  writeFileSync(join(dir, 'sub', 'a.txt'), 'hit one\n', 'utf8')
  writeFileSync(join(dir, 'sub', 'b.txt'), 'hit two\n', 'utf8')
  writeFileSync(join(dir, 'sub', 'c.txt'), 'hit three\n', 'utf8')
  writeFileSync(join(dir, 'sub', 'deep', 'deeper', 'far.txt'), 'hit far\n', 'utf8')
  writeFileSync(join(dir, 'sub', 'bin.dat'), Buffer.from([0x68, 0x69, 0x74, 0x00, 0x01, 0x02]))
  symlinkSync(join(dir, 'sub'), join(dir, 'sub', 'loop-self'), 'dir')
  symlinkSync(dir, join(dir, 'sub', 'escape-parent'), 'dir')

  const res = await searchWorkspace({ rootPath: dir, mode: 'content', query: 'hit' })
  assert.ok(res.stats.symlinkCycles >= 2, `expected >= 2 symlinkCycles, got ${res.stats.symlinkCycles}`)
  assert.ok(!res.matches.some(m => m.relativePath.endsWith('bin.dat')))

  const maxRes = await searchWorkspace({ rootPath: dir, mode: 'content', query: 'hit', maxResults: 2 })
  assert.equal(maxRes.matches.length, 2)
  assert.equal(maxRes.truncated, true)
  assert.equal(maxRes.truncationReason, 'max-results')

  const maxDirs = await searchWorkspace({ rootPath: dir, mode: 'files', query: '*', maxDirsVisited: 1 })
  assert.equal(maxDirs.truncated, true)
  assert.equal(maxDirs.truncationReason, 'max-dirs')

  const maxDepth = await searchWorkspace({ rootPath: dir, mode: 'files', query: 'far.txt', maxDepth: 1 })
  assert.equal(maxDepth.matches.length, 0)
  assert.equal(maxDepth.truncated, true)
  assert.equal(maxDepth.truncationReason, 'max-depth')

  // Reaching maxDepth in an early branch must NOT abort scanning later top-level siblings
  const siblingDir = realpathSync(mkdtempSync(join(tmpdir(), 'omx-ws-sib-')))
  t.after(() => rmSync(siblingDir, { recursive: true, force: true }))
  mkdirSync(join(siblingDir, 'a_deep', 'sub'), { recursive: true })
  writeFileSync(join(siblingDir, 'a_deep', 'sub', 'x.txt'), 'deep\n', 'utf8')
  writeFileSync(join(siblingDir, 'z_top.txt'), 'top\n', 'utf8')
  const sibRes = await searchWorkspace({ rootPath: siblingDir, mode: 'files', query: '*', maxDepth: 1 })
  assert.ok(sibRes.matches.some(m => m.relativePath === 'z_top.txt'), 'depth cap in a_deep must not skip z_top.txt')
  assert.equal(sibRes.truncated, true)
  assert.equal(sibRes.truncationReason, 'max-depth')

  const aborter = new AbortController()
  aborter.abort()
  const aborted = await searchWorkspace({ rootPath: dir, mode: 'files', query: '*' }, { signal: aborter.signal })
  assert.equal(aborted.truncated, true)
  assert.equal(aborted.truncationReason, 'aborted')

  // Deeper symlink wrapper (`a_wrap`) sorting BEFORE real sibling (`target`) must not shadow deeper files
  const shadowDir = realpathSync(mkdtempSync(join(tmpdir(), 'omx-ws-shadow-')))
  t.after(() => rmSync(shadowDir, { recursive: true, force: true }))
  mkdirSync(join(shadowDir, 'target', 'sub'), { recursive: true })
  writeFileSync(join(shadowDir, 'target', 'sub', 'leaf.txt'), 'leaf\n', 'utf8')
  mkdirSync(join(shadowDir, 'a_wrap'), { recursive: true })
  symlinkSync(join(shadowDir, 'target'), join(shadowDir, 'a_wrap', 'a-alias'), 'dir')
  const shadowRes = await searchWorkspace({ rootPath: shadowDir, mode: 'files', query: 'leaf.txt', maxDepth: 2 })
  assert.ok(shadowRes.matches.some(m => m.relativePath === 'target/sub/leaf.txt'))
})

test('searchWorkspace enforces strict root and per-entry privacy isolation, Private Bot containment, and tool/HTTP parity', async (t) => {
  const h = await makeSearchHarness(t)
  await h.runtime.run({ requestId: 'ws-main', action: 'createBot', name: 'Chief', main: true, workspaceId: 'ws-1', role: 'Lead', instructions: 'Lead' })
  const pubBot = await h.runtime.run({ requestId: 'ws-pub', action: 'createBot', name: 'Worker', workspaceId: 'ws-1', role: 'Dev', instructions: 'Dev' })
  const priv1 = await h.runtime.run({ requestId: 'ws-priv1', action: 'createBot', name: 'VaultA', workDir: h.privDir, private: true, role: 'Guard', instructions: 'A' })
  await h.runtime.run({ requestId: 'ws-priv2', action: 'createBot', name: 'VaultB', workDir: h.privDir2, private: true, role: 'Guard', instructions: 'B' })

  writeFileSync(join(h.wsDir, 'public.txt'), 'shared_needle visible\n', 'utf8')
  writeFileSync(join(h.dshHome, 'dsh_secret_file.txt'), 'shared_needle dsh_top_secret\n', 'utf8')
  writeFileSync(join(h.privDir, 'vault_a_file.txt'), 'shared_needle vault_a_secret\n', 'utf8')
  writeFileSync(join(h.privDir2, 'vault_b_file.txt'), 'shared_needle vault_b_secret\n', 'utf8')
  writeFileSync(join(h.archiveDir, 'archive_file.txt'), 'shared_needle archive_secret\n', 'utf8')

  // Symlinks in wsDir pointing into protected scopes
  symlinkSync(h.privDir, join(h.wsDir, 'link-priv'), 'dir')
  symlinkSync(join(h.privDir, 'vault_a_file.txt'), join(h.wsDir, 'link-priv-file.txt'), 'file')
  symlinkSync(h.dshHome, join(h.wsDir, 'link-dsh'), 'dir')
  symlinkSync(h.archiveDir, join(h.wsDir, 'link-archive'), 'dir')
  symlinkSync(join(h.privDir, 'missing_secret.txt'), join(h.wsDir, 'link-broken-priv.txt'), 'file')
  symlinkSync(join(h.wsDir, 'link-broken-priv.txt'), join(h.wsDir, 'link-broken-hop2.txt'), 'file')
  symlinkSync(homedir(), join(h.wsDir, 'link-home'), 'dir')

  // Nested private child directory check (direct unit call simulating legacy/nested folder)
  const nestedPrivDir = join(h.wsDir, 'nested-vault')
  mkdirSync(nestedPrivDir, { recursive: true })
  writeFileSync(join(nestedPrivDir, 'nested_secret_file.txt'), 'shared_needle nested_secret\n', 'utf8')
  const nestedRes = await searchWorkspace(
    { rootPath: h.wsDir, mode: 'content', query: 'shared_needle' },
    {
      dataRoots: [h.dshHome],
      bots: {
        b1: { id: 'b1', name: 'Nested', private: true, workDir: nestedPrivDir },
        b2: { id: 'b2', name: 'VaultA', private: true, workDir: h.privDir },
      },
      privateArchives: [{ name: 'Arc', workDir: h.archiveDir }],
    },
  )
  const nestedSerialized = JSON.stringify(nestedRes)
  assert.ok(nestedRes.matches.some(m => m.relativePath === 'public.txt'))
  // 4 live protected targets (link-priv, link-priv-file, link-dsh, link-archive) + nested-vault + link-home
  assert.ok(nestedRes.stats.skippedProtected >= 6)
  assert.ok(nestedRes.stats.brokenSymlinks >= 2, 'broken symlinks counted uniformly with no protected-target oracle')
  for (const forbidden of ['vault_a_secret', 'dsh_top_secret', 'archive_secret', 'nested_secret', 'nested_secret_file.txt', 'missing_secret.txt']) {
    assert.equal(nestedSerialized.includes(forbidden), false, `output leaked ${forbidden}`)
  }

  // Symlink inside privDir escaping into wsDir
  symlinkSync(join(h.wsDir, 'public.txt'), join(h.privDir, 'escape-public.txt'), 'file')

  const pubAgent = h.agentsMap.get(pubBot.sessionId)
  const privAgent = h.agentsMap.get(priv1.sessionId)
  const searchTool = h.root.tools.get('omnimux_bot_workspace_search', pubAgent)

  // Public Bot: blocked from direct private dir, dshHome, and bare '/'
  for (const badRoot of [h.privDir, h.dshHome, '/']) {
    await assert.rejects(
      () => searchTool.execute({ query: 'shared_needle', mode: 'content', path: badRoot }, { agent: pubAgent, callId: 'bad-root' }),
      { code: 'forbidden' },
    )
  }

  // Public Bot: default root searches wsDir and silently skips protected symlinks with zero leakage
  const pubRaw = await searchTool.execute({ query: 'shared_needle', mode: 'content' }, { agent: pubAgent, callId: 'pub-ok' })
  const pubRes = JSON.parse(pubRaw)
  assert.ok(pubRes.matches.some(m => m.relativePath === 'public.txt'))
  assert.ok(pubRes.stats.skippedProtected >= 4)
  for (const forbidden of ['vault_a_secret', 'vault_b_secret', 'dsh_top_secret', 'missing_secret.txt', h.privDir, h.dshHome]) {
    assert.equal(pubRaw.includes(forbidden), false, `public tool output leaked ${forbidden}`)
  }

  // Private Bot 1: can search its own workDir (path omitted), cannot escape via direct path or symlink
  const privRaw = await searchTool.execute({ query: 'shared_needle', mode: 'content' }, { agent: privAgent, callId: 'priv-own' })
  const privRes = JSON.parse(privRaw)
  assert.ok(privRes.matches.some(m => m.relativePath === 'vault_a_file.txt'))
  assert.ok(!privRes.matches.some(m => m.relativePath === 'escape-public.txt'))
  assert.ok(privRes.stats.skippedProtected >= 1)
  assert.equal(privRaw.includes('shared_needle visible'), false)

  for (const badRoot of [h.wsDir, h.privDir2, h.dshHome]) {
    await assert.rejects(
      () => searchTool.execute({ query: 'shared_needle', mode: 'content', path: badRoot }, { agent: privAgent, callId: 'priv-escape' }),
      { code: 'forbidden' },
    )
  }

  // HTTP parity: matches wsDir search, rejects private botId and unknown botId/roomId
  const httpRes = await h.runtime.handleHttpRequest({
    method: 'POST',
    subpath: 'workspace/search',
    body: { path: h.wsDir, query: 'shared_needle', mode: 'content' },
  })
  assert.ok(httpRes.matches.some(m => m.relativePath === 'public.txt'))
  assert.equal(JSON.stringify(httpRes).includes('vault_a_secret'), false)

  await assert.rejects(
    () => h.runtime.handleHttpRequest({ method: 'POST', subpath: 'workspace/search', body: { botId: priv1.botId, query: 'x' } }),
    { code: 'forbidden' },
  )
  await assert.rejects(
    () => h.runtime.handleHttpRequest({ method: 'POST', subpath: 'workspace/search', body: { botId: priv1.botId, path: h.wsDir, query: 'x' } }),
    { code: 'forbidden' },
  )
  await assert.rejects(
    () => h.runtime.handleHttpRequest({ method: 'POST', subpath: 'workspace/search', body: { botId: 'no-such-bot', query: 'x' } }),
    { code: 'not-found' },
  )
  await assert.rejects(
    () => h.runtime.handleHttpRequest({ method: 'POST', subpath: 'workspace/search', body: { roomId: 'no-such-room', query: 'x' } }),
    { code: 'not-found' },
  )
})
