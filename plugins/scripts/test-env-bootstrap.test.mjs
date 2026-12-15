import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { parse } from 'yaml';

const moduleUrl = new URL('./test-env-bootstrap.mjs', import.meta.url);
const repo = '/repo';
const root = '/repo/.worktrees/task';
function fixture(behavior = 'ready') {
  const files = new Map([[root + '/.git', 'gitdir: /repo/.git/worktrees/task\n'], ['/repo/.git/worktrees/task/commondir', '../..\n'], ['/repo/.git/worktrees/task/gitdir', root + '/.git\n']]);
  const removed = []; const spawned = []; let count = 0; let reads = 0;
  const fs = {
    realpathSync: p => p,
    lstatSync: p => ({ isSymbolicLink: () => false, isDirectory: () => !files.has(p), isFile: () => files.has(p) }),
    readFileSync: p => { if (!files.has(p)) throw new Error('unapproved read'); return files.get(p); },
    mkdirSync() {}, chmodSync() {},
    mkdtempSync: p => p + (++count),
    writeFileSync: (p, value) => files.set(p, value),
    rmSync: p => removed.push(p),
    accessSync() {},
    // seed / profile 探测依赖这些方法；默认无 fixture，不写 workspace 账本。
    existsSync: () => false,
    cpSync() {},
    readdirSync: () => [],
  };
  const signals = new EventEmitter();
  const deps = { fs, repositoryRoot: repo, signals, startupTimeoutMs: 35, shutdownTimeoutMs: 20,
    readCredential: () => { reads++; return 'unit-secret-never-log'; },
    spawn: (exe, args, options) => {
      const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.pid = 123;
      child.exitCode = null; child.signalCode = null;
      child.kill = signal => { setTimeout(() => { child.signalCode = signal; child.emit('exit', null, signal); child.emit('close', null, signal); }, 2); return true; };
      spawned.push({ exe, args, options, child });
      setImmediate(() => {
        if (behavior === 'ready') { child.stdout.write('dsh web: http://127.0.0.1:32123/?tok'); child.stdout.write('en=unit-login-token\n'); }
        if (behavior === 'error') child.emit('error', new Error('unit-secret-never-log'));
        if (behavior === 'exit') { child.exitCode = 1; child.emit('exit', 1); child.emit('close', 1); }
        if (behavior === 'unsafe') child.stdout.write('dsh web: https://evil.example/?token=unit-login-token\n');
        child.stderr.write('raw unit-secret-never-log diagnostic\n');
      });
      return child;
    },
  };
  return { deps, files, removed, spawned, signals, reads: () => reads };
}
async function load() { return import(moduleUrl); }

function packagedSmokeFixture({ inspirationEnabled = false, inspirationPackaged = true } = {}) {
  const f = fixture();
  const preset = '/packaged-preset';
  const seed = join(root, 'plugins/tests/fixtures/qa-workspace-media');
  const clientBundles = ['omnimux', 'omnimux-assets'];
  const manifestPath = join(preset, 'skeleton/package.json');
  const patchPath = join(preset, 'skeleton/cordis.patch.yml');
  const manifest = JSON.stringify({
    dependencies: {},
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', ...clientBundles, ...(inspirationEnabled ? ['omnimux-inspiration'] : [])] } },
  });
  f.files.set(manifestPath, manifest);
  f.files.set(patchPath, '[]\n');
  for (const name of [...clientBundles, ...(inspirationPackaged ? ['omnimux-inspiration'] : [])]) {
    f.files.set(join(preset, 'plugins', name, 'package.json'), JSON.stringify({ name }));
  }
  f.files.set(join(seed, 'project.json'), '{}');

  const detectedReads = [];
  const io = f.deps.fs;
  const originalRead = io.readFileSync;
  io.readFileSync = path => {
    detectedReads.push(path);
    return originalRead(path);
  };
  io.existsSync = path => {
    detectedReads.push(path);
    return f.files.has(path) || [...f.files.keys()].some(file => file.startsWith(path + '/'));
  };
  io.cpSync = (source, target) => {
    detectedReads.push(source);
    if (f.files.has(source)) f.files.set(target, f.files.get(source));
    for (const [path, value] of [...f.files]) {
      if (path.startsWith(source + '/')) f.files.set(target + path.slice(source.length), value);
    }
  };
  f.deps.resolveUnpackedPath = (_appRoot, relativePath) => {
    assert.equal(relativePath, 'preset');
    return preset;
  };
  f.deps.hasShippedPresetRoot = () => true;
  f.deps.composeAgentPresetRows = () => ({ rows: [{ config: { plugins: [{ id: 'unit-agent' }] } }] });
  return { ...f, manifestPath, manifest, patchPath, detectedReads };
}

async function assertPackagedSmokeProfile(inspirationEnabled) {
  const { createTestEnvironmentStarter } = await load();
  const f = packagedSmokeFixture({ inspirationEnabled });
  const run = await createTestEnvironmentStarter(f.deps)({ root, freshSmoke: true });
  try {
    const { args, options: { env } } = f.spawned[0];
    const [profileName] = args.slice(args.indexOf('--profile') + 1);
    const profileDir = join(env.DSH_HOME, 'profiles', profileName);
    const packageDir = join(profileDir, 'node_modules', 'omnimux-inspiration');
    const localManifest = JSON.parse(f.files.get(join(profileDir, 'package.json')));

    assert.deepEqual(localManifest.dsh.profile.bundles, ['@deepseek-ai/dsh-base', 'omnimux', 'omnimux-assets', 'omnimux-inspiration']);
    assert.equal(localManifest.dependencies['omnimux-inspiration'], 'file:' + packageDir);
    assert.deepEqual(JSON.parse(f.files.get(join(packageDir, 'package.json'))), { name: 'omnimux-inspiration' });
    const localPatch = parse(f.files.get(join(profileDir, 'cordis.patch.yml')));
    assert.equal(localPatch.find(row => row.id === 'omnimux')?.config.media.providers.omnimux.baseUrl, env.OMNIMUX_BASE_URL);
    assert.deepEqual(localPatch.find(row => row.insert)?.insert, [{ config: { plugins: [{ id: 'unit-agent' }] } }]);
    assert.equal(f.files.get(f.manifestPath), f.manifest);
    assert.equal(f.files.get(f.patchPath), '[]\n');
    assert.equal(f.detectedReads.some(path => path.split('/').includes('.omnimux-dev')), false);
    assert.equal(f.reads(), 0);
    assert.equal(env.OMNIMUX_SITE_URL, env.DEEPSEEK_BASE_URL);
    assert.equal(run.summary.profileSource, 'packaged-smoke');
    assert.equal(run.summary.seededWorkspace, 'ws_qa_media');
  } finally { await run.cleanup(); }
}

test('fresh UI smoke stages one Inspiration bundle when the packaged profile starts disabled', async () => {
  await assertPackagedSmokeProfile(false);
});

test('fresh UI smoke stages one Inspiration bundle when the packaged profile starts enabled', async () => {
  await assertPackagedSmokeProfile(true);
});

test('fresh UI smoke rejects a missing packaged Inspiration bundle before spawning the host', async () => {
  const { createTestEnvironmentStarter } = await load();
  const f = packagedSmokeFixture({ inspirationPackaged: false });
  await assert.rejects(createTestEnvironmentStarter(f.deps)({ root, freshSmoke: true }), { code: 'TEST_ENV_SMOKE_BUNDLE_MISSING' });
  assert.equal(f.spawned.length, 0);
  assert.equal(f.removed.length, 1);
  assert.equal(f.files.get(f.manifestPath), f.manifest);
});

test('legacy UI Explore check activates installed Inspiration only in the isolated Dev overlay', async () => {
  const { createTestEnvironmentStarter } = await load();
  const f = packagedSmokeFixture();
  const devProfile = join(process.env.HOME || '', '.omnimux-dev/profiles/omnimux');
  const devManifestPath = join(devProfile, 'package.json');
  const installedInspiration = join(devProfile, 'node_modules/omnimux-inspiration/package.json');
  f.files.set(devManifestPath, f.manifest);
  f.files.set(join(devProfile, 'cordis.patch.yml'), '[]\n');
  f.files.set(installedInspiration, JSON.stringify({ name: 'omnimux-inspiration' }));
  const io = f.deps.fs;
  io.readdirSync = path => [...new Set([...f.files.keys()]
    .filter(file => file.startsWith(path + '/'))
    .map(file => file.slice(path.length + 1).split('/')[0]))];
  io.symlinkSync = io.cpSync;

  const run = await createTestEnvironmentStarter(f.deps)({ root, enableExplore: true });
  try {
    const { args, options: { env } } = f.spawned[0];
    const [profileName] = args.slice(args.indexOf('--profile') + 1);
    const profileDir = join(env.DSH_HOME, 'profiles', profileName);
    const localManifest = JSON.parse(f.files.get(join(profileDir, 'package.json')));

    assert.equal(profileName, 'omnimux');
    assert.deepEqual(localManifest.dsh.profile.bundles, ['@deepseek-ai/dsh-base', 'omnimux', 'omnimux-assets', 'omnimux-inspiration']);
    assert.equal(localManifest.dependencies['omnimux-inspiration'], 'file:' + join(profileDir, 'node_modules/omnimux-inspiration'));
    assert.equal(f.files.get(devManifestPath), f.manifest);
    assert.equal(f.files.get(join(devProfile, 'cordis.patch.yml')), '[]\n');
  } finally { await run.cleanup(); }
});

test('preparation-only requires an explicit candidate before creating resources', async () => {
  const { createTestEnvironmentStarter } = await load();
  const f = fixture();
  let directories = 0;
  f.deps.fs.mkdtempSync = p => { directories++; return p + '-prep'; };
  const start = createTestEnvironmentStarter(f.deps);
  await assert.rejects(start({ root, mode: 'ui', evidenceContext: { taskId: '3357', runId: 'missing-candidate' }, preparationOnly: true }), { code: 'TEST_ENV_PREPARE_CANDIDATE_REQUIRED' });
  assert.equal(directories, 0, 'no private directory before the candidate is accepted');
  assert.equal(f.spawned.length, 0);
  assert.equal(f.removed.length, 0);
  assert.equal(f.files.size, 3, 'no write before the candidate is accepted');
  assert.equal(f.reads(), 0);
});

test('preparation-only rejects a candidate that is not a request and the public entry rejects a missing candidate', async () => {
  const { createTestEnvironmentStarter, prepareTaskRuntime } = await load();
  const f = fixture();
  let directories = 0;
  f.deps.fs.mkdtempSync = p => { directories++; return p + '-prep'; };
  const start = createTestEnvironmentStarter(f.deps);
  await assert.rejects(start({ root, mode: 'ui', candidate: { base: 'a'.repeat(40), head: 'b'.repeat(40) } }), { code: 'TEST_ENV_OPTIONS' });
  await assert.rejects(prepareTaskRuntime({ root, mode: 'ui', evidenceContext: { taskId: '3357', runId: 'public-entry' }, preparationOnly: true }), { code: 'TEST_ENV_PREPARE_CANDIDATE_REQUIRED' });
  assert.equal(directories, 0);
  assert.equal(f.removed.length, 0);
  assert.equal(f.reads(), 0);
});

test('default ui isolates environment, fixed config, login capability and cleanup', async () => {
  const { createTestEnvironmentStarter } = await load(); const f = fixture();
  const run = await createTestEnvironmentStarter(f.deps)({ root });
  try {
    const { exe, args, options } = f.spawned[0];
    assert.match(exe, /OmniMux Dev.app\/Contents\/MacOS\/OmniMux$/);
    assert.deepEqual(args.slice(-7), ['--profile', 'web', '--port', '0', '--host', '127.0.0.1', '--no-open']);
    assert.equal(options.env.ELECTRON_RUN_AS_NODE, '1');
    assert.equal(options.env.DEEPSEEK_API_KEY, 'QA-SYNTHETIC-NOT-A-REAL-KEY');
    assert.match(options.env.DEEPSEEK_BASE_URL, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.equal(f.reads(), 0);
    assert.equal(options.env.OPENAI_API_KEY, undefined); assert.equal(options.env.NODE_OPTIONS, '--max-http-header-size=65536');
    for (const key of ['HOME', 'DSH_HOME', 'DSH_AGENTS_HOME', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME', 'XDG_DATA_HOME', 'TMPDIR', 'TMP', 'TEMP']) assert.ok(options.env[key].startsWith(root + '/.test-env-'));
    assert.ok(options.cwd.startsWith(root + '/.test-env-'));
    const settings = JSON.parse(f.files.get(options.env.DSH_HOME + '/settings.yaml'));
    assert.deepEqual(settings['llm-deepseek'], { apiKeyEnv: 'DEEPSEEK_API_KEY', baseURL: options.env.DEEPSEEK_BASE_URL });
    assert.equal(settings['ui-onboarding']?.welcomeNoticeVersion, '2026-09-28.1');
    assert.equal(settings.omnimux?.defaultTextModel, 'gemini-3.8-flash');
    assert.equal(settings.omnimux?.defaultVideoModel, undefined);
    assert.equal(settings.omnimux?.runtimeMode, 'agent');
    assert.equal(settings.omnimux?.runtimeAgentVerified, true);
    assert.equal(run.origin, 'http://127.0.0.1:32123');
    assert.match(run.loginUrl, /unit-login-token/);
    assert.equal(Object.getOwnPropertyDescriptor(run, 'loginUrl').enumerable, false);
    assert.doesNotMatch(JSON.stringify(run), /unit-login-token|unit-secret|QA-SYNTHETIC/);
    assert.equal(run.summary.evidenceLevel, 'core-only');
    assert.equal(run.summary.realModelRequest, false);
  } finally { await run.cleanup(); }
  assert.equal(f.spawned[0].child.signalCode, 'SIGTERM'); assert.equal(f.removed.length, 1);
  await run.cleanup(); assert.equal(f.removed.length, 1); assert.equal(f.signals.listenerCount('SIGTERM'), 0);
});

test('seeded media fixture also writes storages/workspace.json ledger', async () => {
  const { createTestEnvironmentStarter } = await load();
  const f = fixture();
  const fixturePath = root + '/plugins/tests/fixtures/qa-workspace-media';
  f.deps.fs.existsSync = p => p === fixturePath;
  f.deps.fs.cpSync = () => {};
  const run = await createTestEnvironmentStarter(f.deps)({ root });
  try {
    assert.equal(run.summary.seededWorkspace, 'ws_qa_media');
    const ledgerPath = [...f.files.keys()].find(p => p.endsWith('/storages/workspace.json'));
    assert.ok(ledgerPath, '必须写入 storages/workspace.json');
    const ledger = JSON.parse(f.files.get(ledgerPath));
    assert.equal(ledger.unit?.name, 'workspace');
    assert.deepEqual(ledger.global?.workspaceIds, ['ws_qa_media']);
    assert.equal(ledger.tables?.workspaces?.ws_qa_media?.title, 'QA Media');
    assert.deepEqual(ledger.tables?.workspaces?.ws_qa_media?.sessionIds, []);
    assert.match(ledger.tables?.workspaces?.ws_qa_media?.path || '', /workspaces\/ws_qa_media$/);
  } finally { await run.cleanup(); }
});

test('ui mock implements marked JSON and SSE without proxying unknown routes', async () => {
  const { createTestEnvironmentStarter } = await load(); const f = fixture(); const run = await createTestEnvironmentStarter(f.deps)({ root });
  const base = f.spawned[0].options.env.DEEPSEEK_BASE_URL;
  try {
    const post = stream => fetch(base + '/chat/completions', { method: 'POST', body: JSON.stringify({ model: 'deepseek-chat', messages: [], stream }) });
    const body = await (await post(false)).json(); assert.match(body.choices[0].message.content, /QA模拟/); assert.equal(body.choices[0].finish_reason, 'stop');
    const response = await post(true); assert.match(response.headers.get('content-type'), /text\/event-stream/);
    const sse = await response.text(); assert.match(sse, /QA模拟/); assert.match(sse, /"delta"/); assert.match(sse, /data: \[DONE\]/);
    assert.equal((await fetch(base + '/proxy?url=https://evil.example')).status, 404);
    assert.equal((await fetch(base + '/chat/completions')).status, 405);
    assert.equal((await fetch(base + '/chat/completions', { method: 'POST', body: '{' })).status, 400);
  } finally { await run.cleanup(); }
  await assert.rejects(fetch(base));
});

test('onboarding does not read credentials or inject a configured key', async () => {
  const { createTestEnvironmentStarter } = await load(); const f = fixture(); const run = await createTestEnvironmentStarter(f.deps)({ root, mode: 'onboarding' });
  try {
    assert.equal(f.reads(), 0);
    assert.equal(f.spawned[0].options.env.DEEPSEEK_API_KEY, undefined);
    assert.equal(f.spawned[0].options.env.DEEPSEEK_BASE_URL, undefined);
    const settings = JSON.parse(f.files.get(f.spawned[0].options.env.DSH_HOME + '/settings.yaml'));
    assert.equal(settings['ui-onboarding'], undefined);
    assert.equal(settings.omnimux, undefined);
  } finally { await run.cleanup(); }
});

test('live alone reads credential into child env, never config or arguments', async () => {
  const { createTestEnvironmentStarter } = await load(); const f = fixture(); const run = await createTestEnvironmentStarter(f.deps)({ root, mode: 'live' });
  try {
    assert.equal(f.reads(), 1); assert.equal(f.spawned[0].options.env.DEEPSEEK_API_KEY, 'unit-secret-never-log');
    assert.equal(f.spawned[0].options.env.DEEPSEEK_BASE_URL, 'https://api.deepseek.com');
    assert.doesNotMatch(JSON.stringify([...f.files]), /unit-secret-never-log/); assert.doesNotMatch(JSON.stringify(f.spawned[0].args), /unit-secret-never-log/);
  } finally { await run.cleanup(); }
});

for (const [behavior, code] of [['timeout', 'START_TIMEOUT'], ['error', 'RUNTIME_START'], ['exit', 'RUNTIME_EXIT'], ['unsafe', 'UNSAFE_LOGIN_URL']]) {
  test(`${behavior} is classified, redacted and cleaned`, async () => {
    const { createTestEnvironmentStarter } = await load(); const f = fixture(behavior);
    await assert.rejects(createTestEnvironmentStarter(f.deps)({ root }), e => e.code === 'TEST_ENV_' + code && !/secret|token|evil/.test(e.message));
    assert.equal(f.removed.length, 1); assert.equal(f.signals.listenerCount('SIGINT'), 0);
  });
}

test('credential failure stays classified and no runtime starts', async () => {
  const { createTestEnvironmentStarter } = await load(); const f = fixture();
  f.deps.readCredential = () => { throw Object.assign(new Error('unsafe secret'), { code: 'TEST_ENV_CREDENTIAL_MISSING' }); };
  await assert.rejects(createTestEnvironmentStarter(f.deps)({ root, mode: 'live' }), { code: 'TEST_ENV_CREDENTIAL_MISSING', message: 'TEST_ENV_CREDENTIAL_MISSING' });
  assert.equal(f.spawned.length, 0);
});

for (const violation of ['outside', 'root-symlink', 'git-symlink', 'foreign-common', 'wrong-backlink']) {
  test(`reject worktree ${violation} before writes or credential read`, async () => {
    const { createTestEnvironmentStarter } = await load(); const f = fixture(); let candidate = root;
    if (violation === 'outside') candidate = '/repo/main';
    if (violation === 'root-symlink') f.deps.fs.realpathSync = p => p === root ? '/escape' : p;
    if (violation === 'git-symlink') f.deps.fs.lstatSync = p => ({ isSymbolicLink: () => p === root + '/.git', isFile: () => true, isDirectory: () => true });
    if (violation === 'foreign-common') f.files.set('/repo/.git/worktrees/task/commondir', '/foreign/.git');
    if (violation === 'wrong-backlink') f.files.set('/repo/.git/worktrees/task/gitdir', '/other/.git');
    await assert.rejects(createTestEnvironmentStarter(f.deps)({ root: candidate, mode: 'live' }), { code: 'TEST_ENV_ROOT_UNSAFE' });
    assert.equal(f.spawned.length, 0); assert.equal(f.reads(), 0); assert.equal(f.removed.length, 0);
  });
}

test('invalid mode and arbitrary command options are rejected', async () => {
  const { createTestEnvironmentStarter } = await load(); const f = fixture(); const start = createTestEnvironmentStarter(f.deps);
  await assert.rejects(start({ root, mode: 'anything' }), { code: 'TEST_ENV_OPTIONS' });
  await assert.rejects(start({ root, command: ['env'] }), { code: 'TEST_ENV_OPTIONS' });
});

test('unexpected runtime exit after readiness cleans its directory and mock', async () => {
  const { createTestEnvironmentStarter } = await load(); const f = fixture(); const run = await createTestEnvironmentStarter(f.deps)({ root });
  const base = f.spawned[0].options.env.DEEPSEEK_BASE_URL;
  const child = f.spawned[0].child; child.exitCode = 1; child.emit('exit', 1); child.emit('close', 1);
  await new Promise(resolve => setTimeout(resolve, 10));
  try { assert.equal(f.removed.length, 1); await assert.rejects(fetch(base)); } finally { await run.cleanup(); }
});

test('cleanup escalates only owned child and awaits confirmed exit and close', async () => {
  const { createTestEnvironmentStarter } = await load(); const f = fixture(); const run = await createTestEnvironmentStarter(f.deps)({ root });
  const child = f.spawned[0].child; const sent = [];
  child.kill = signal => { sent.push(signal); if (signal === 'SIGKILL') setTimeout(() => { child.signalCode = signal; child.emit('exit', null, signal); child.emit('close', null, signal); }, 2); return true; };
  const result = await run.cleanup();
  assert.deepEqual(sent, ['SIGTERM', 'SIGKILL']); assert.equal(f.removed.length, 1);
  assert.equal(result.cleaned, true);
  assert.deepEqual(result.resources.map(item => [item.name, item.status]), [['app-child', 'completed'], ['mock-server', 'completed'], ['app-private-directory', 'completed']]);
  assert.equal(run.observations.events.filter(item => item.event === 'exit').length, 1);
  assert.equal(run.observations.events.filter(item => item.event === 'close').length, 1);
});

test('live rejects empty credential rather than falling back to unconfigured mode', async () => {
  const { createTestEnvironmentStarter } = await load(); const f = fixture(); f.deps.readCredential = () => '';
  await assert.rejects(createTestEnvironmentStarter(f.deps)({ root, mode: 'live' }).then(async run => { await run.cleanup(); return run; }), { code: 'TEST_ENV_CREDENTIAL_INVALID' });
  assert.equal(f.spawned.length, 0);
});

test('concurrent runs own disjoint dirs and ports; signal cleans all owned resources', async () => {
  const { createTestEnvironmentStarter } = await load(); const f = fixture(); const start = createTestEnvironmentStarter(f.deps);
  const [a, b] = await Promise.all([start({ root }), start({ root })]);
  assert.notEqual(f.spawned[0].options.env.HOME, f.spawned[1].options.env.HOME);
  assert.notEqual(f.spawned[0].options.env.DEEPSEEK_BASE_URL, f.spawned[1].options.env.DEEPSEEK_BASE_URL);
  f.signals.emit('SIGTERM'); await Promise.all([a.cleanup(), b.cleanup()]); assert.equal(f.removed.length, 2);
});

test('immediate exit right after stdout login URL rejects and cleans up', async () => {
  const { createTestEnvironmentStarter } = await load(); const f = fixture();
  f.deps.spawn = (exe, args, options) => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => true;
    child.exitCode = null;
    child.signalCode = null;
    f.spawned.push({ exe, args, options, child });
    setImmediate(() => {
      child.stdout.write('dsh web: http://127.0.0.1:45120/?token=abc-123\n');
      child.exitCode = 1;
      child.emit('exit', 1);
      child.emit('close', 1);
    });
    return child;
  };
  await assert.rejects(createTestEnvironmentStarter(f.deps)({ root }), { code: 'TEST_ENV_RUNTIME_EXIT' });
  assert.equal(f.removed.length, 1);
});

test('live mode with readCredentialsBundle injects OMNIMUX_API_KEY and CPA_API_KEY into child env', async () => {
  const { createTestEnvironmentStarter } = await load();
  const f = fixture();
  delete f.deps.readCredential;
  f.deps.readCredentialsBundle = () => ({
    DEEPSEEK_API_KEY: 'ds-unit-key',
    OMNIMUX_API_KEY: 'omx-unit-key',
    CPA_API_KEY: 'cpa-unit-key',
  });
  const run = await createTestEnvironmentStarter(f.deps)({ root, mode: 'live' });
  try {
    const childEnv = f.spawned[0].options.env;
    assert.equal(childEnv.DEEPSEEK_API_KEY, 'ds-unit-key');
    assert.equal(childEnv.OMNIMUX_API_KEY, 'omx-unit-key');
    assert.equal(childEnv.OMNIMUX_TOKEN, 'omx-unit-key');
    assert.equal(childEnv.CPA_API_KEY, 'cpa-unit-key');
  } finally {
    await run.cleanup();
  }
});

async function assertWorktreeOverlay({ sourceLayout, installed, added }) {
  const { createTestEnvironmentStarter } = await load();
  const f = fixture();
  const devProfile = join(process.env.HOME || '', '.omnimux-dev/profiles/omnimux');
  const worktreePlugins = [...installed, ...added];
  for (const pkg of worktreePlugins) {
    f.files.set(join(root, sourceLayout, pkg, 'package.json'), JSON.stringify({ name: pkg }));
    f.files.set(join(root, sourceLayout, pkg, 'lib/client.js'), 'export {};\n');
  }
  f.files.set(join(devProfile, 'package.json'), JSON.stringify({
    dependencies: { omnimux: 'file:.materialize-snapshots/plugins/omnimux' },
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', ...installed] } },
  }));
  f.files.set(join(devProfile, 'cordis.patch.yml'), '[]\n');
  for (const pkg of installed) {
    f.files.set(join(devProfile, 'node_modules', pkg, 'package.json'), JSON.stringify({ name: pkg }));
    f.files.set(join(devProfile, '.materialize-snapshots/plugins', pkg, 'package.json'), JSON.stringify({ name: pkg }));
  }

  const symlinks = [];
  const io = f.deps.fs;
  const hasEntry = (p) => f.files.has(p) || [...f.files.keys()].some((k) => k.startsWith(p + '/'));
  io.existsSync = hasEntry;
  io.readdirSync = (p) => [...new Set(
    [...f.files.keys()]
      .filter((k) => k.startsWith(p + '/'))
      .map((k) => k.slice(p.length + 1).split('/')[0]),
  )];
  io.cpSync = (src, dst) => {
    if (f.files.has(src)) f.files.set(dst, f.files.get(src));
    for (const [k, v] of [...f.files]) {
      if (k.startsWith(src + '/')) f.files.set(dst + k.slice(src.length), v);
    }
  };
  io.symlinkSync = (target, dst) => {
    symlinks.push({ target, dst, exists: hasEntry(target) });
    if (hasEntry(target)) io.cpSync(target, dst);
  };

  const run = await createTestEnvironmentStarter(f.deps)({ root, mode: 'live' });
  try {
    assert.equal(run.summary.taskPluginsCount, worktreePlugins.length, 'must discover every task plugin');
    if (added.length > 0) assert.ok(run.summary.taskPluginsInstalled, 'must register new task plugins');
    const profileDir = join(f.spawned[0].options.env.DSH_HOME, 'profiles/omnimux');
    const localManifest = JSON.parse(f.files.get(join(profileDir, 'package.json')));
    assert.deepEqual(localManifest.dsh.profile.bundles, ['@deepseek-ai/dsh-base', ...worktreePlugins]);
    const pluginSymlinks = symlinks.filter((s) => s.dst.includes('/node_modules/') || s.dst.includes('/.materialize-snapshots/'));
    assert.ok(pluginSymlinks.length > 0);
    for (const link of pluginSymlinks) {
      assert.equal(link.exists, true, `dangling symlink created: ${link.dst} -> ${link.target}`);
      assert.ok(link.target.startsWith(join(root, sourceLayout) + '/') || link.target.includes('/.omnimux-dev/'), `unexpected target: ${link.target}`);
    }
  } finally {
    await run.cleanup();
  }
}

test('live Dev overlay resolves monorepo plugins/plugins/* without dangling symlinks and materializes missing plugins like omnimux-viewer', async () => {
  await assertWorktreeOverlay({
    sourceLayout: 'plugins/plugins',
    installed: ['omnimux', 'omnimux-clip', 'omnimux-video'],
    added: ['omnimux-viewer'],
  });
});

test('property #582: for nested and flat task plugin layouts, the overlay loads discovered plugins with existing link targets', async () => {
  for (const sourceLayout of ['plugins/plugins', 'plugins']) {
    for (const existing of [[], ['omnimux-clip', 'omnimux-video']]) {
      for (const added of [['omnimux-viewer'], ['omnimux-viewer', 'omnimux-assets']]) {
        await assertWorktreeOverlay({ sourceLayout, installed: ['omnimux', ...existing], added });
      }
    }
  }
});

function runtimeBundleOverlayFixture({
  asarWrapper = false, includeFallbackPackage = false, packageName = 'dsh-better-sidebar',
} = {}) {
  const f = fixture();
  const devProfile = join(process.env.HOME || '', '.omnimux-dev/profiles/omnimux');
  f.files.set(join(root, 'plugins/plugins/omnimux/package.json'), JSON.stringify({ name: 'omnimux' }));
  f.files.set(join(root, 'plugins/plugins/omnimux/lib/client.js'), 'export {};\n');
  f.files.set(join(devProfile, 'package.json'), JSON.stringify({
    dependencies: { omnimux: 'file:.materialize-snapshots/plugins/omnimux' },
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', packageName, 'omnimux'] } },
  }));
  f.files.set(join(devProfile, 'cordis.patch.yml'), '[]\n');
  f.files.set(join(devProfile, 'node_modules/omnimux/package.json'), JSON.stringify({ name: 'omnimux' }));

  const fallbackDir = join(root, 'app/dsh-desktop-next/node_modules', packageName);
  if (includeFallbackPackage) {
    f.files.set(join(fallbackDir, 'package.json'), JSON.stringify({ name: packageName, version: '0.32.1' }));
    f.files.set(join(fallbackDir, 'lib/client.js'), 'export {};\n');
  }

  const io = f.deps.fs;
  const hasEntry = (p) => f.files.has(p) || [...f.files.keys()].some((k) => k.startsWith(p + '/'));
  io.existsSync = hasEntry;
  io.readdirSync = (p) => [...new Set(
    [...f.files.keys()]
      .filter((k) => k.startsWith(p + '/'))
      .map((k) => k.slice(p.length + 1).split('/')[0]),
  )];
  io.cpSync = (src, dst) => {
    if (f.files.has(src)) f.files.set(dst, f.files.get(src));
    for (const [k, v] of [...f.files]) {
      if (k.startsWith(src + '/')) f.files.set(dst + k.slice(src.length), v);
    }
  };
  io.symlinkSync = (target, dst) => {
    if (hasEntry(target)) io.cpSync(target, dst);
  };

  if (asarWrapper) {
    f.deps.hostLayout = () => ({
      bundle: '/Applications/OmniMux Dev.app',
      executable: '/Applications/OmniMux Dev.app/Contents/MacOS/OmniMux',
      wrapper: '/Applications/OmniMux Dev.app/Contents/Resources/app.asar/lib/desktop-cli.js',
      appRoot: '/Applications/OmniMux Dev.app/Contents/Resources/app.asar',
      layout: 'app.asar',
      candidates: [],
    });
  } else {
    f.deps.hostLayout = () => ({
      bundle: '/Applications/OmniMux Dev.app',
      executable: '/Applications/OmniMux Dev.app/Contents/MacOS/OmniMux',
      wrapper: '/Applications/OmniMux Dev.app/Contents/Resources/app/lib/desktop-cli.js',
      appRoot: '/Applications/OmniMux Dev.app/Contents/Resources/app',
      layout: 'app',
      candidates: [],
    });
  }

  return { ...f, devProfile };
}

test('live Dev overlay extracts missing runtime bundle dsh-better-sidebar from asar layout without touching Dev profile', async () => {
  const { createTestEnvironmentStarter } = await load();
  const f = runtimeBundleOverlayFixture({ asarWrapper: true });
  const extractedCalls = [];
  f.deps.extractArchivedPackage = ({ archiveRoot, packageName, destination }) => {
    extractedCalls.push({ archiveRoot, packageName, destination });
    f.files.set(join(destination, 'package.json'), JSON.stringify({ name: packageName, version: '0.34.0-alpha.1' }));
    f.files.set(join(destination, 'lib/client.js'), 'export {};\n');
    return true;
  };

  const run = await createTestEnvironmentStarter(f.deps)({ root, mode: 'live' });
  try {
    assert.equal(extractedCalls.length, 1);
    assert.equal(extractedCalls[0].packageName, 'dsh-better-sidebar');
    assert.ok(extractedCalls[0].archiveRoot.endsWith('/app.asar'));
    const profileDir = join(f.spawned[0].options.env.DSH_HOME, 'profiles/omnimux');
    const dstPkg = join(profileDir, 'node_modules/dsh-better-sidebar');
    assert.equal(f.files.has(join(dstPkg, 'package.json')), true);
    const localManifest = JSON.parse(f.files.get(join(profileDir, 'package.json')));
    assert.equal(localManifest.dependencies['dsh-better-sidebar'], `file:${dstPkg}`);
    const devManifest = JSON.parse(f.files.get(join(f.devProfile, 'package.json')));
    assert.equal(devManifest.dependencies['dsh-better-sidebar'], undefined);
  } finally {
    await run.cleanup();
  }
});

test('live Dev overlay falls back to workspace app/dsh-desktop-next/node_modules when runtime bundle is missing from Dev and app layout', async () => {
  const { createTestEnvironmentStarter } = await load();
  const f = runtimeBundleOverlayFixture({ asarWrapper: false, includeFallbackPackage: true });

  const run = await createTestEnvironmentStarter(f.deps)({ root, mode: 'live' });
  try {
    const profileDir = join(f.spawned[0].options.env.DSH_HOME, 'profiles/omnimux');
    const dstPkg = join(profileDir, 'node_modules/dsh-better-sidebar');
    assert.equal(f.files.has(join(dstPkg, 'package.json')), true);
    const localManifest = JSON.parse(f.files.get(join(profileDir, 'package.json')));
    assert.equal(localManifest.dependencies['dsh-better-sidebar'], `file:${dstPkg}`);
    const devManifest = JSON.parse(f.files.get(join(f.devProfile, 'package.json')));
    assert.equal(devManifest.dependencies['dsh-better-sidebar'], undefined);
  } finally {
    await run.cleanup();
  }
});

test('property #586: a declared runtime bundle absent from Dev uses the packaged copy before the workspace fallback', async () => {
  const { createTestEnvironmentStarter } = await load();
  for (const packageName of ['dsh-better-sidebar', 'fixture-runtime-bundle']) {
    for (const source of ['archive', 'unpacked', 'workspace']) {
      const asarWrapper = source === 'archive';
      const f = runtimeBundleOverlayFixture({ asarWrapper, includeFallbackPackage: true, packageName });
      const packaged = { name: packageName, version: '0.34.0-alpha.1' };
      const baseManifestPath = join(f.devProfile, 'package.json');
      const baseManifest = f.files.get(baseManifestPath);
      if (asarWrapper) {
        f.deps.extractArchivedPackage = ({ packageName: requestedName, destination }) => {
          assert.equal(requestedName, packageName);
          f.files.set(join(destination, 'package.json'), JSON.stringify(packaged));
          return true;
        };
      }
      if (source === 'unpacked') {
        f.files.set(join(f.deps.hostLayout().appRoot, 'node_modules', packageName, 'package.json'), JSON.stringify(packaged));
      }

      const run = await createTestEnvironmentStarter(f.deps)({ root, mode: 'live' });
      try {
        const profileDir = join(f.spawned[0].options.env.DSH_HOME, 'profiles/omnimux');
        const installed = join(profileDir, 'node_modules', packageName);
        assert.ok(f.files.has(join(installed, 'package.json')), `${source} must materialize ${packageName}`);
        const resolved = JSON.parse(f.files.get(join(installed, 'package.json')));
        assert.deepEqual(resolved, { name: packageName, version: source === 'workspace' ? '0.32.1' : packaged.version });
        const profile = JSON.parse(f.files.get(join(profileDir, 'package.json')));
        assert.equal(new Map(Object.entries(profile.dependencies)).get(packageName), `file:${installed}`);
        assert.equal(f.files.get(baseManifestPath), baseManifest);
      } finally {
        await run.cleanup();
      }
    }
  }
});

function nextAsarSmokeFixture({ includeInspiration = true, includeOmniPresets = true, includeNextMarkers = true, extractSucceeds = true, partialExtractWritesManifest = false } = {}) {
  const f = fixture();
  const resources = '/Applications/OmniMux Dev.app/Contents/Resources';
  const appRoot = join(resources, 'app.asar');
  const seed = join(root, 'plugins/tests/fixtures/qa-workspace-media');
  const appManifest = {
    name: 'dsh-desktop-next',
    dependencies: {
      '@deepseek-ai/dsh-base': '0.3.0-alpha.1',
      '@deepseek-ai/dsh-web-app': '0.3.0-alpha.1',
      'dsh-better-sidebar': '0.28.1',
      omnimux: '0.1.11',
      'omnimux-assets': '0.2.5',
      ...(includeInspiration ? { 'omnimux-inspiration': '0.1.5' } : {}),
      'omnimux-bots': '0.1.0',
    },
  };
  const nextCordisPatch = [
    { id: 'ui-sidebar-browser', disabled: false },
    {
      insert: [
        { id: 'desktop-next-capabilities', name: 'dsh-desktop-next' },
        { id: 'computer-use', name: '@deepseek-ai/dsh-computer-use' },
      ],
    },
    { id: 'client-hmr', name: '@deepseek-ai/dsh-client-hmr', disabled: true },
  ];
  const nodeModules = {
    '@deepseek-ai': { files: { 'dsh-base': { files: { 'package.json': { size: 1 } } }, 'dsh-web-app': { files: { 'package.json': { size: 1 } } } } },
    'dsh-better-sidebar': { files: { 'package.json': { size: 1 } } },
    omnimux: {
      files: {
        'package.json': { size: 1 },
        ...(includeOmniPresets ? { presets: { files: { 'omni-agent.patch.yml': { size: 10 } } } } : {}),
      },
    },
    'omnimux-assets': { files: { 'package.json': { size: 1 } } },
    ...(includeInspiration ? { 'omnimux-inspiration': { files: { 'package.json': { size: 1 } } } } : {}),
  };
  const tree = {
    files: {
      lib: { files: { 'desktop-cli.js': { size: 1 } } },
      ...(includeNextMarkers ? { 'desktop-runtime.json': { size: 1 }, 'cordis.patch.yml': { size: 1 } } : {}),
      'package.json': { size: 1 },
      node_modules: { files: nodeModules },
    },
  };
  const archiveFiles = new Map([
    ['package.json', Buffer.from(JSON.stringify(appManifest))],
    ...(includeNextMarkers ? [['cordis.patch.yml', Buffer.from(stringifyFiles(nextCordisPatch))]] : []),
  ]);
  f.files.set(join(seed, 'project.json'), '{}');
  f.files.set(join(root, 'app/config/plugin-tiers.json'), JSON.stringify({
    tiers: {
      infrastructure: ['dsh-better-sidebar'],
      preview: ['omnimux', 'omnimux-assets', 'omnimux-inspiration'],
      beta: ['omnimux-bots'],
      alpha: [],
      retired: [],
    },
  }));
  const io = f.deps.fs;
  const origExists = io.existsSync;
  io.existsSync = (path) => f.files.has(path) || [...f.files.keys()].some((k) => k.startsWith(path + '/')) || origExists(path);
  io.cpSync = (src, dst) => {
    if (f.files.has(src)) f.files.set(dst, f.files.get(src));
    for (const [k, v] of [...f.files]) {
      if (k.startsWith(src + '/')) f.files.set(dst + k.slice(src.length), v);
    }
  };
  const extractedBatches = [];
  f.deps.extractArchivedPackages = ({ packages }) => {
    extractedBatches.push(packages.map((p) => p.packageName));
    if (!extractSucceeds && !partialExtractWritesManifest) return false;
    for (const { packageName, destination } of packages) {
      f.files.set(join(destination, 'package.json'), JSON.stringify({ name: packageName }));
    }
    return Boolean(extractSucceeds);
  };
  f.deps.hostLayout = () => ({
    bundle: '/Applications/OmniMux Dev.app',
    executable: '/Applications/OmniMux Dev.app/Contents/MacOS/OmniMux',
    wrapper: join(appRoot, 'lib', 'desktop-cli.js'),
    appRoot,
    layout: 'app.asar',
    candidates: [],
  });
  f.deps.resolveUnpackedPath = () => null;
  f.deps.hasShippedPresetRoot = () => false;
  f.deps.readAsarTree = () => tree;
  f.deps.readAsarFile = (_archive, rel) => archiveFiles.get(String(rel).replace(/^\/+/, '')) ?? null;
  return { ...f, appRoot, extractedBatches };
}

function stringifyFiles(rows) {
  return rows.map((row) => '- ' + JSON.stringify(row)).join('\n') + '\n';
}

test('fresh UI smoke stages Next app.asar profile cleanly when legacy preset/skeleton is absent', async () => {
  const { createTestEnvironmentStarter } = await load();
  const f = nextAsarSmokeFixture();
  const run = await createTestEnvironmentStarter(f.deps)({ root, freshSmoke: true });
  try {
    const { args, options: { env } } = f.spawned[0];
    const [profileName] = args.slice(args.indexOf('--profile') + 1);
    const profileDir = join(env.DSH_HOME, 'profiles', profileName);
    const localManifest = JSON.parse(f.files.get(join(profileDir, 'package.json')));
    assert.deepEqual(localManifest.dsh.profile.bundles, [
      '@deepseek-ai/dsh-base',
      '@deepseek-ai/dsh-web-app',
      'omnimux',
      'dsh-better-sidebar',
      'omnimux-assets',
      'omnimux-inspiration',
    ]);
    assert.equal(f.extractedBatches.length, 1);
    const nonCore = ['omnimux', 'dsh-better-sidebar', 'omnimux-assets', 'omnimux-inspiration'];
    assert.deepEqual(f.extractedBatches[0], nonCore);
    assert.deepEqual(
      localManifest.dependencies,
      Object.fromEntries(nonCore.map((name) => [name, `file:${join(profileDir, 'node_modules', name)}`])),
    );
    for (const name of nonCore) {
      assert.equal(f.files.has(join(profileDir, 'node_modules', name, 'package.json')), true);
    }
    const localPatch = parse(f.files.get(join(profileDir, 'cordis.patch.yml')));
    assert.equal(localPatch.find((row) => row.id === 'client-hmr')?.disabled, true);
    assert.equal(localPatch.find((row) => row.id === 'omnimux')?.config.media.providers.omnimux.baseUrl, `${env.OMNIMUX_BASE_URL}`);
    const insertItems = localPatch.flatMap((row) => Array.isArray(row.insert) ? row.insert : []);
    assert.equal(insertItems.some((item) => item.name === 'dsh-desktop-next'), false);
    assert.equal(insertItems.some((item) => item.name === '@deepseek-ai/dsh-computer-use'), true);
    assert.equal(run.summary.profileSource, 'packaged-smoke');
    assert.equal(run.summary.seededWorkspace, 'ws_qa_media');
  } finally {
    await run.cleanup();
  }
});

test('fresh UI smoke rejects missing Inspiration bundle or missing Next archive markers or missing archive presets or failed extraction', async () => {
  const { createTestEnvironmentStarter } = await load();
  const missingBundle = nextAsarSmokeFixture({ includeInspiration: false });
  await assert.rejects(createTestEnvironmentStarter(missingBundle.deps)({ root, freshSmoke: true }), { code: 'TEST_ENV_SMOKE_BUNDLE_MISSING' });
  assert.equal(missingBundle.spawned.length, 0);
  assert.equal(missingBundle.removed.length, 1);

  const missingMarkers = nextAsarSmokeFixture({ includeNextMarkers: false });
  await assert.rejects(createTestEnvironmentStarter(missingMarkers.deps)({ root, freshSmoke: true }), { code: 'TEST_ENV_SMOKE_PROFILE_MISSING' });
  assert.equal(missingMarkers.spawned.length, 0);

  const missingPresets = nextAsarSmokeFixture({ includeOmniPresets: false });
  await assert.rejects(createTestEnvironmentStarter(missingPresets.deps)({ root, freshSmoke: true }), { code: 'TEST_ENV_PRESET_ROOT_MISSING' });
  assert.equal(missingPresets.spawned.length, 0);

  const failedExtract = nextAsarSmokeFixture({ extractSucceeds: false });
  await assert.rejects(createTestEnvironmentStarter(failedExtract.deps)({ root, freshSmoke: true }), { code: 'TEST_ENV_SMOKE_BUNDLE_MISSING' });
  assert.equal(failedExtract.spawned.length, 0);

  const partialExtract = nextAsarSmokeFixture({ extractSucceeds: false, partialExtractWritesManifest: true });
  await assert.rejects(createTestEnvironmentStarter(partialExtract.deps)({ root, freshSmoke: true }), { code: 'TEST_ENV_SMOKE_BUNDLE_MISSING' });
  assert.equal(partialExtract.spawned.length, 0);
});

test('enableExplore extracts Next app.asar omnimux-inspiration into isolated profile node_modules and registers file dependency', async () => {
  const { createTestEnvironmentStarter } = await load();
  const f = nextAsarSmokeFixture();
  const devProfile = join(process.env.HOME || '', '.omnimux-dev/profiles/omnimux');
  f.files.set(join(devProfile, 'package.json'), JSON.stringify({
    dependencies: { omnimux: 'file:/dev/omnimux' },
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'omnimux'] } },
  }));
  f.files.set(join(devProfile, 'node_modules/omnimux/package.json'), JSON.stringify({ name: 'omnimux' }));
  f.files.set(join(devProfile, 'cordis.patch.yml'), '[]\n');
  const io = f.deps.fs;
  io.readdirSync = (path) => [...new Set([...f.files.keys()]
    .filter((file) => file.startsWith(path + '/'))
    .map((file) => file.slice(path.length + 1).split('/')[0]))];
  io.symlinkSync = io.cpSync;

  const run = await createTestEnvironmentStarter(f.deps)({ root, enableExplore: true });
  try {
    const profileDir = join(f.spawned[0].options.env.DSH_HOME, 'profiles', 'omnimux');
    const localManifest = JSON.parse(f.files.get(join(profileDir, 'package.json')));
    assert.deepEqual(localManifest.dsh.profile.bundles, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'omnimux', 'omnimux-inspiration']);
    const installedDir = join(profileDir, 'node_modules', 'omnimux-inspiration');
    assert.equal(f.files.has(join(installedDir, 'package.json')), true);
    assert.equal(localManifest.dependencies['omnimux-inspiration'], `file:${installedDir}`);
    assert.deepEqual(f.extractedBatches, [['omnimux-inspiration']]);
  } finally {
    await run.cleanup();
  }

  for (const partialExtractWritesManifest of [false, true]) {
    const failedExplore = nextAsarSmokeFixture({ extractSucceeds: false, partialExtractWritesManifest });
    failedExplore.files.set(join(devProfile, 'package.json'), f.files.get(join(devProfile, 'package.json')));
    failedExplore.files.set(join(devProfile, 'node_modules/omnimux/package.json'), JSON.stringify({ name: 'omnimux' }));
    failedExplore.files.set(join(devProfile, 'cordis.patch.yml'), '[]\n');
    failedExplore.deps.fs.readdirSync = io.readdirSync;
    failedExplore.deps.fs.symlinkSync = io.symlinkSync;
    await assert.rejects(createTestEnvironmentStarter(failedExplore.deps)({ root, enableExplore: true }), { code: 'TEST_ENV_SMOKE_BUNDLE_MISSING' });
    assert.equal(failedExplore.spawned.length, 0);
  }
});
