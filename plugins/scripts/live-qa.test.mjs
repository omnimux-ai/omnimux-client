import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { afterEach, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { resolveTarget, runLiveQa } from './live-qa.mjs'
import { captureStageContract, captureStageContracts, selectStages, STAGE_CONTENT, STAGE_STATUS, verifyGuideMoreToolsReachability } from './live-stage-contracts.mjs'
import { assertStageState, readStageState, runStageProbe, PROBE_ASSERTIONS, STAGE_ASSERTIONS } from './live-stage-probe.mjs'

const repo = fileURLToPath(new URL('..', import.meta.url))
const roots = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'omnimux-live-qa-'))
  roots.push(root)
  symlinkSync(join(repo, 'plugins'), join(root, 'plugins'))
  symlinkSync(join(repo, 'packages'), join(root, 'packages'))
  symlinkSync(join(repo, 'node_modules'), join(root, 'node_modules'))
  execFileSync('git', ['init', '-q', root])
  writeFileSync(join(root, 'README'), 'QA fixture\n')
  execFileSync('git', ['add', 'README'], { cwd: root })
  execFileSync('git', ['-c', 'user.name=QA', '-c', 'user.email=qa@localhost', 'commit', '-qm', 'fixture'], { cwd: root })
  return root
}

test('Dev has a fixed 45120 default and rejects stale env ports, production and remote origins', () => {
  assert.deepEqual(resolveTarget({}, repo), { target: 'dev', profile: 'omnimux-dev', url: 'http://127.0.0.1:45120/' })
  for (const url of ['http://127.0.0.1:44200', 'http://127.0.0.1:44120', 'http://example.com:45120', 'http://127.0.0.1:45120/?token=secret']) {
    assert.throws(() => resolveTarget({ url }, repo))
  }
  assert.throws(() => resolveTarget({ target: 'prod' }, repo), /Unknown target/)
})

test('only Dev is accepted even with an explicit local URL', () => {
  for (const target of ['l2', 'prod', 'test', '']) {
    assert.throws(() => resolveTarget({ target, url: 'http://127.0.0.1:45120/' }), /Unknown target/)
  }
  assert.deepEqual(resolveTarget({ url: 'http://localhost:45120/' }), { target: 'dev', profile: 'omnimux-dev', url: 'http://localhost:45120/' })
})

test('stage selection and actual runtime discovery reject empty or unknown targets', async () => {
  assert.throws(() => selectStages('typo'), /Unknown stage/)
  assert.throws(() => selectStages(''), /Unknown stage/)
  await assert.rejects(captureStageContracts(repo, []), /Zero stage/)
  assert.deepEqual(selectStages('all'), Object.keys(STAGE_CONTENT), 'selectStages("all") must follow the stage contract')
  const targets = await captureStageContracts(repo)
  const expectedStages = Object.keys(STAGE_CONTENT).sort()
  assert.equal(targets.length, expectedStages.length, 'stage targets must cover every declared stage')
  assert.deepEqual(targets.map((target) => target.stage).sort(), expectedStages, 'stage targets must exactly match STAGE_CONTENT')
  assert.equal(new Set(targets.map((target) => target.stage)).size, targets.length, 'stage targets must not repeat a stage')
  const expectedTargets = Object.entries(STAGE_CONTENT)
    .map(([stage, content]) => ({ stage, content, adapter: stage === 'market' ? 'sidebar-coordinator' : 'six-methods-and-disposer' }))
    .sort((a, b) => a.stage.localeCompare(b.stage))
  const actualTargets = targets
    .map(({ stage, content, adapter }) => ({ stage, content, adapter }))
    .sort((a, b) => a.stage.localeCompare(b.stage))
  assert.deepEqual(actualTargets, expectedTargets, 'stage content and adapter mapping must match STAGE_CONTENT')
  // workbench-split.md Primary-entry intents (#2516): untouched Tabs open fullscreen.
  assert.ok(targets.every((target) => target.defaultFocus === 'gui'))
  assert.ok(targets.every((target) => target.activationModel === 'official-right-tab-with-session-precedence'))
  assert.equal(targets.find((target) => target.stage === 'workflow').selector, '[data-dsh-omnimux-workflow-entry]')
  const market = targets.find((target) => target.stage === 'market')
  assert.equal(market.adapter, 'sidebar-coordinator')
  assert.equal(market.rank, 4.1)
  assert.equal(market.selector, '[data-omnimux-market-entry]')
  assert.equal(market.tabId, 'omnimux-market:plaza')
  const reachability = await verifyGuideMoreToolsReachability(repo, targets)
  assert.ok(reachability.checkedTabCount >= targets.length)
  assert.ok(reachability.devCount >= targets.length)
  assert.ok(reachability.prodCount >= 1 && reachability.prodCount <= reachability.devCount)
  await assert.rejects(
    verifyGuideMoreToolsReachability(repo, targets.map((t) => ({ ...t, registeredTabs: [] }))),
    /registered right-sidebar tabs/,
  )
  await assert.rejects(
    verifyGuideMoreToolsReachability(
      repo,
      targets.map((t) => (t.stage === 'market' ? { ...t, registeredTabs: [] } : t)),
    ),
    /Stage market tab omnimux-market:plaza missing/,
  )
})

const target = { stage: 'assets', selector: '[data-omnimux-assets-entry]', tabId: 'omnimux-assets:library' }
const visible = { hasState: true, sessionId: 's1', contextSessionId: 's1', entryCount: 1, panelOpen: true, active: true,
  activeTab: target.tabId, selected: [target.selector], contentCount: 1, contentLength: 12, loadingOnly: false, visibleErrors: 0 }
test('homepage content cannot replace a visible, nonempty and uniquely selected target Tab', () => {
  assertStageState(visible, target, 's1')
  for (const bad of [{ contentCount: 0 }, { contentLength: 0 }, { loadingOnly: true }, { selected: [] },
    { selected: [target.selector, '[data-other-entry]'] }, { activeTab: 'wrong' }, { visibleErrors: 1 }, { contextSessionId: 's2' }]) {
    assert.throws(() => assertStageState({ ...visible, ...bad }, target, 's1'))
  }
})

test('positive-size content outside the viewport or covered by another panel is not visible', () => {
  const { JSDOM } = createRequire(join(repo, 'plugins/omnimux/package.json'))('jsdom')
  const dom = new JSDOM('<div id="root"><button data-omnimux-assets-entry data-active="true">Assets</button></div><main>Real assets</main><aside>Overlay</aside>', { runScripts: 'outside-only' })
  try {
    const win = dom.window
    const doc = win.document
    const content = doc.querySelector('main')
    const entry = doc.querySelector('button')
    win.HTMLElement.prototype.getAnimations = () => []
    Object.defineProperty(win.HTMLElement.prototype, 'innerText', { get() { return this.textContent } })
    const box = (x) => ({ x, y: 100, left: x, top: 100, right: x + 200, bottom: 300, width: 200, height: 200 })
    entry.getBoundingClientRect = () => box(0)
    content.getBoundingClientRect = () => box(300)
    doc.elementFromPoint = (x) => x < 200 ? entry : content
    const read = () => win.eval(`(${readStageState.toString()})(${JSON.stringify({ ...target, content: 'main' })}, ${JSON.stringify([target.selector])})`)
    assert.equal(read().contentCount, 1)
    content.getBoundingClientRect = () => box(2000)
    assert.equal(read().contentCount, 0)
    content.getBoundingClientRect = () => box(300)
    doc.elementFromPoint = () => doc.querySelector('aside')
    assert.equal(read().contentCount, 0)
    doc.elementFromPoint = () => content
    content.style.opacity = '0'
    assert.equal(read().contentCount, 0)
  } finally { dom.window.close() }
})

test('session drift aborts cleanup without modifying the newly active session', async () => {
  const { JSDOM } = createRequire(join(repo, 'plugins/omnimux/package.json'))('jsdom')
  const dom = new JSDOM('', { runScripts: 'outside-only' })
  const mutations = []
  let sessionId = 'qa-a'
  dom.window.__omnimuxWorkbench = {
    getSnapshot: () => ({ sessionId, state: { panelOpen: false } }),
    isActive: () => false,
    getUiContext: () => ({ sessionId, surface: { focus: 'chat', openedTabs: [] } }),
    waitForService: async () => ({ closeTab: (...args) => mutations.push(args) }),
    setFocus: (...args) => mutations.push(args),
  }
  try {
    await assert.rejects(runStageProbe({
      js: (source) => dom.window.eval(source),
      waitForElement() { sessionId = 'user-b'; throw new Error('session changed during wait') },
    }, { targets: [target], evidenceDir: '/unused' }), /Restoration is forbidden/)
    assert.deepEqual(mutations, [])
  } finally { dom.window.close() }
})

test('stage-specific loading and failure markers cannot pass as valid empty content', async () => {
  const market = await captureStageContract(repo, 'market')
  const require = createRequire(join(repo, 'plugins/omnimux/package.json'))
  const { JSDOM } = require('jsdom')
  const dom = new JSDOM('<main></main>', { runScripts: 'outside-only' })
  try {
    const win = dom.window
    win.HTMLElement.prototype.getAnimations = () => []
    Object.defineProperty(win.HTMLElement.prototype, 'innerText', { get() { return this.textContent } })
    win.Element.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 400, bottom: 200, width: 400, height: 200 })
    const body = win.document.querySelector('main')
    const read = (status) => {
      win.document.elementFromPoint = () => body.querySelector('[role]') || body.lastElementChild || body
      return win.eval(`(${readStageState.toString()})(${JSON.stringify({ ...target, ...status, content: 'main' })}, [])`)
    }
    const social = await captureStageContract(repo, 'social')
    const analytics = (content) => {
      body.innerHTML = `<div class="omnimux-social-analytics-wrap">${content}</div>`
      return read(social)
    }
    for (const text of ['正在加载数据看板…', 'Loading analytics…']) {
      const state = analytics(`<div role="status" aria-busy="true" aria-label="${text}"></div>`)
      assert.equal(state.loadingOnly, true)
    }
    assert.equal(analytics('<div role="alert">Retry</div>').visibleErrors, 1)
    for (const content of ['No accounts', 'No data', '<div role="status">Reconnect</div>']) {
      const state = analytics(content)
      assert.equal(state.visibleErrors, 0)
      assert.equal(Boolean(state.loadingOnly), false)
    }
    body.innerHTML = '<button>Add inspiration</button><div class="omnimux-inspiration-skeleton"></div>'
    assert.equal(read(STAGE_STATUS.inspiration).loadingOnly, true)
    body.innerHTML = '<div class="sh-mkt"><p class="sh-mkt-status">Loading plugins...</p></div>'
    assert.equal(read(market).loadingOnly, true)
    for (const text of market.allowedStatusTexts) {
      body.innerHTML = '<div class="sh-mkt"><p class="sh-mkt-status"></p></div>'
      body.querySelector('p').textContent = text
      assert.equal(Boolean(read(market).loadingOnly), false)
    }
    body.innerHTML = '<div class="sh-mkt"><div class="sh-mkt-results">50 plugins</div><article>Plugin</article></div>'
    body.querySelector('.sh-mkt-results').getBoundingClientRect = () => ({ left: 0, right: 400, top: -200, bottom: -100, width: 400, height: 100 })
    assert.equal(Boolean(read(market).loadingOnly), false)
  } finally { dom.window.close() }
})

test('verify:live creates one pending, SHA-bound ego-browser request and never reports PASS', async () => {
  const root = fixture()
  const report = await runLiveQa(['assets'], { root })
  assert.equal(report.status, 'pending', JSON.stringify(report.errors))
  assert.equal(report.pass, false)
  assert.ok(report.requestPath)
  const request = JSON.parse(readFileSync(report.requestPath, 'utf8'))
  assert.equal(request.runId, report.runId)
  assert.equal(request.commitSha, report.commitSha)
  assert.equal(request.url, report.url)
  assert.equal(request.consumedAt, null)
  assert.match(request.expiresAt, /T/)
})

test('CLI argument failures overwrite stale success and retain per-run failure evidence', async () => {
  const root = fixture()
  mkdirSync(join(root, 'docs/evidence'), { recursive: true })
  writeFileSync(join(root, 'docs/evidence/live-qa-report.json'), '{"pass":true,"runId":"old"}')
  for (const args of [[], ['typo'], ['assets', '--target=dev', '--url=http://127.0.0.1:44200'], ['assets', '--evidence-dir=../outside']]) {
    const report = await runLiveQa(args, { root })
    assert.equal(report.pass, false)
    assert.ok(report.errors.length)
    assert.notEqual(report.runId, 'old')
    assert.deepEqual(JSON.parse(readFileSync(join(root, 'docs/evidence/live-qa-report.json'), 'utf8')), report)
    assert.deepEqual(JSON.parse(readFileSync(join(report.evidenceDir, 'live-qa-report.json'), 'utf8')), report)
  }
})

test('CLI rejects production in a sandbox without overwriting workspace evidence', () => {
  const root = fixture()
  const workspaceReport = join(repo, 'docs/evidence/live-qa-report.json')
  const before = existsSync(workspaceReport) ? readFileSync(workspaceReport) : null
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('OMNIMUX_')))
  Object.assign(env, { HOME: root, DSH_HOME: join(root, '.dsh'), XDG_CONFIG_HOME: join(root, '.config') })
  const cli = spawnSync(process.execPath, [join(repo, 'scripts/agent-live-qa.mjs'), 'assets', '--target=prod'], { cwd: root, env, encoding: 'utf8' })
  assert.equal(cli.status, 1, cli.stderr)
  const report = JSON.parse(readFileSync(join(root, 'docs/evidence/live-qa-report.json'), 'utf8'))
  assert.equal(report.pass, false)
  assert.match(report.errors.join(';'), /Unknown target: prod/)
  assert.deepEqual(existsSync(workspaceReport) ? readFileSync(workspaceReport) : null, before)
})
