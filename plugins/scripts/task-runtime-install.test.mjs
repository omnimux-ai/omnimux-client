import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertPreparedTaskArchives, assertSidebarSupportIdentity, assertTaskPeerSearchBoundary, applySupportPeerExemptions, exemptionKey, isReviewFresh, matchesTaskPeerVersion, preparePrivateTaskPackages, readHostRuntimeVersion, readSidebarSupportIdentity, readSupportPeerExemptions, resolveTaskSidebarPackage, SUPPORT_EXEMPTION_REVIEW_WINDOW_DAYS, supportPeerExemptionDecision, taskPackagePayload, unmetHostRequirements } from './task-runtime-install.mjs';
import { runPnpm, privatePnpmEnvironment, hashFile } from './isolated-pnpm.mjs';
import { spawnSync } from 'node:child_process';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'omnimux-task-install-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const privateRoot = join(root, 'private');
  fs.mkdirSync(privateRoot);
  const preparation = { preparationPath: privateRoot, stageRoot: join(privateRoot, 'stage'), packages: [] };
  function pkg(name, { dependencies, peers, host = false } = {}) {
    const extractedRoot = join(privateRoot, 'archive-' + name.replaceAll('/', '-'));
    const sourcePath = 'plugins/' + name;
    for (const dir of [extractedRoot, join(preparation.stageRoot, sourcePath)]) fs.mkdirSync(dir, { recursive: true });
    const manifest = { name: host ? '@deepseek-ai/dsh-base' : name, version: '1.0.0', main: 'index.js', dependencies, peerDependencies: peers, scripts: { prepare: 'exit 42', postinstall: 'exit 42', test: 'node test.js' } };
    fs.writeFileSync(join(extractedRoot, 'package.json'), JSON.stringify(manifest));
    fs.writeFileSync(join(extractedRoot, 'index.js'), 'export const candidate = 1;\n');
    const result = { name, version: '1.0.0', extractedRoot, sourcePath, sha256: 'a'.repeat(64), archiveDigest: 'b'.repeat(64) };
    preparation.packages.push(result);
    return result;
  }
  function installed(name, dependencies) {
    const source = join(root, 'node_modules', name);
    fs.mkdirSync(source, { recursive: true });
    fs.writeFileSync(join(source, 'package.json'), JSON.stringify({ name, version: '1.0.0', dependencies }));
    fs.writeFileSync(join(source, 'index.js'), 'export const dependency = true;\n');
    return source;
  }
  return { root, privateRoot, preparation, pkg, installed, run: () => preparePrivateTaskPackages({ preparation, root, repository: root, privateRoot }) };
}

test('private graph preserves archive payload, binds recursive production dependencies and never acquires peers', t => {
  const f = fixture(t);
  const plugin = f.pkg('omnimux', { dependencies: { helper: '^1.0.0' }, peers: { '@deepseek-ai/dsh-client-ui-primitives': '*' } });
  f.installed('helper', { nested: '1.0.0' }); f.installed('nested');
  const graph = f.run();
  assert.deepEqual(graph.records.map(item => item.name), ['omnimux', 'helper', 'nested']);
  for (const item of graph.records) assert.ok(item.target.startsWith(f.privateRoot + '/task-packages/'));
  const manifest = JSON.parse(fs.readFileSync(join(graph.targets[0].target, 'package.json')));
  assert.match(manifest.dependencies.helper, /^file:/);
  assert.equal(manifest.peerDependencies['@deepseek-ai/dsh-client-ui-primitives'], '*');
  assert.equal(manifest.scripts.prepare, undefined); assert.equal(manifest.scripts.postinstall, undefined);
  assert.equal(manifest.scripts.test, 'node test.js');
  assert.ok(fs.readFileSync(join(plugin.extractedRoot, 'index.js')).equals(fs.readFileSync(join(graph.targets[0].target, 'index.js'))));
  const files = taskPackagePayload(graph.targets[0].target);
  fs.writeFileSync(join(graph.targets[0].target, 'index.js'), 'export const candidate = 2;\n');
  assert.notDeepEqual(taskPackagePayload(graph.targets[0].target), files, 'same-length installation mutation changes the proof');
});

test('declared production dependencies must exist locally; no registry fallback', t => {
  const f = fixture(t); f.pkg('omnimux', { dependencies: { absent: '^1.0.0' } });
  assert.throws(f.run, { code: 'TEST_ENV_INSTALL_DEPENDENCY_REQUIRED' });
});

test('a dependency with the wrong package identity cannot satisfy the graph', t => {
  const f = fixture(t); f.pkg('omnimux', { dependencies: { helper: '^1.0.0' } });
  const source = f.installed('helper');
  fs.writeFileSync(join(source, 'package.json'), JSON.stringify({ name: 'substitute', version: '1.0.0' }));
  assert.throws(f.run, { code: 'TEST_ENV_INSTALL_DEPENDENCY_IDENTITY' });
});

test('payload symlinks and official host substitution are refused', t => {
  const f = fixture(t); const plugin = f.pkg('omnimux');
  fs.symlinkSync('/etc/hosts', join(plugin.extractedRoot, 'escape'));
  assert.throws(f.run, { code: 'TEST_ENV_INSTALL_PAYLOAD_UNSAFE' });
  fs.unlinkSync(join(plugin.extractedRoot, 'escape'));
  fs.rmSync(join(f.privateRoot, 'task-packages'), { recursive: true });
  fs.writeFileSync(join(plugin.extractedRoot, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-base', version: '1.0.0' }));
  assert.throws(f.run, { code: 'TEST_ENV_INSTALL_HOST_OVERRIDE' });
});

test('a local dependency link that leaves admitted repository dependencies is refused', t => {
  const f = fixture(t); f.pkg('omnimux', { dependencies: { helper: '*' } });
  const foreign = fs.mkdtempSync(join(tmpdir(), 'omnimux-unadmitted-'));
  t.after(() => fs.rmSync(foreign, { recursive: true, force: true }));
  fs.writeFileSync(join(foreign, 'package.json'), JSON.stringify({ name: 'helper', version: '1.0.0' }));
  const link = join(f.preparation.stageRoot, 'plugins/omnimux/node_modules/helper');
  fs.mkdirSync(dirname(link), { recursive: true }); fs.symlinkSync(foreign, link, 'dir');
  assert.throws(f.run, { code: 'TEST_ENV_INSTALL_DEPENDENCY_UNSAFE' });
});

test('private file rewrites cannot silently accept the wrong declared production version', t => {
  const f = fixture(t); f.pkg('omnimux', { dependencies: { helper: '^2.0.0' } }); f.installed('helper');
  assert.throws(f.run, { code: 'TEST_ENV_INSTALL_DEPENDENCY_SPEC_MISMATCH' });
});

test('unsupported dependency redirects cannot be converted into admitted private files', t => {
  const f = fixture(t); f.pkg('omnimux', { dependencies: { helper: 'npm:substitute@1.0.0' } }); f.installed('helper');
  assert.throws(f.run, { code: 'TEST_ENV_INSTALL_DEPENDENCY_SPEC_UNSUPPORTED' });
});

test('a file dependency must point to the exact admitted candidate package directory', t => {
  const f = fixture(t); f.pkg('dsh-ui-kit'); f.pkg('omnimux', { dependencies: { 'dsh-ui-kit': 'file:../different-kit' } });
  fs.mkdirSync(join(f.preparation.stageRoot, 'plugins/different-kit'));
  assert.throws(f.run, { code: 'TEST_ENV_INSTALL_DEPENDENCY_SPEC_MISMATCH' });
});

test('peer RC matching is limited to explicitly declared prerelease bounds', () => {
  assert.equal(matchesTaskPeerVersion('0.1.5-rc.3', '>=0.1.0-rc.6'), true);
  assert.equal(matchesTaskPeerVersion('0.1.0-rc.5', '>=0.1.0-rc.6'), false);
  assert.equal(matchesTaskPeerVersion('0.2.0-rc.1', '^0.1.2-rc.1'), false);
  assert.equal(matchesTaskPeerVersion('0.1.5-rc.3', '>=0.1.0'), false);
  assert.equal(matchesTaskPeerVersion('18.3.1', '^18.2.0'), true);
});

test('an ancestor fake peer is refused before the packaged runtime can resolve it', t => {
  const f = fixture(t); f.pkg('omnimux', { peers: { 'qa-host-peer': '^2.0.0' } }); f.installed('qa-host-peer');
  const graph = f.run();
  assert.throws(() => assertTaskPeerSearchBoundary({ installedRoot: graph.targets[0].target, privateRoot: f.privateRoot, name: 'qa-host-peer' }), { code: 'TEST_ENV_INSTALL_PEER_ANCESTOR_UNSAFE' });
  assert.doesNotThrow(() => assertTaskPeerSearchBoundary({ installedRoot: graph.targets[0].target, privateRoot: f.privateRoot, name: 'qa-absent-optional-peer' }));
});

test('fixed react-dom support stays private, preserves its own React peer and never becomes a bundle', t => {
  const f = fixture(t); f.pkg('omnimux', { peers: { 'react-dom': '>=18.2.0', react: '^19.3.1' } });
  const workspace = join(f.root, 'plugins');
  fs.mkdirSync(join(workspace, 'node_modules'), { recursive: true });
  fs.writeFileSync(join(workspace, 'package.json'), JSON.stringify({ devDependencies: { 'react-dom': '19.3.1' } }));
  const source = f.installed('react-dom', { helper: '^1.0.0' }); f.installed('helper');
  fs.symlinkSync(source, join(workspace, 'node_modules', 'react-dom'), 'junction');
  fs.writeFileSync(join(source, 'package.json'), JSON.stringify({ name: 'react-dom', version: '19.3.1', dependencies: { helper: '^1.0.0' }, peerDependencies: { react: '^19.3.1' } }));
  const graph = f.run();
  assert.deepEqual(graph.peerSupport.map(item => [item.name, item.version]), [['react-dom', '19.3.1']]);
  assert.equal(graph.support.length, 0); assert.equal(graph.targets.length, 1);
  assert.equal(graph.records.some(item => item.name === 'react'), false, 'React remains a packaged host peer');
  const copy = JSON.parse(fs.readFileSync(join(graph.peerSupport[0].target, 'package.json')));
  assert.equal(copy.peerDependencies.react, '^19.3.1'); assert.match(copy.dependencies.helper, /^file:/);
});

test('local peer support refuses an unreviewed react-dom version', t => {
  const f = fixture(t); f.pkg('omnimux', { peers: { 'react-dom': '>=18.2.0' } }); f.installed('react-dom');
  fs.writeFileSync(join(f.root, 'package.json'), JSON.stringify({ devDependencies: { 'react-dom': '19.3.1' } }));
  assert.throws(f.run, { code: 'TEST_ENV_INSTALL_PEER_SUPPORT_REQUIRED' });
});

test('ordinary transitive dependencies retain different versions in separate private instances', t => {
  const f = fixture(t); f.pkg('omnimux', { dependencies: { left: '*', right: '*' } });
  for (const [name, version] of [['left', '1.0.0'], ['right', '2.0.0']]) {
    const parent = f.installed(name, { helper: version });
    const nested = join(parent, 'node_modules/helper'); fs.mkdirSync(nested, { recursive: true });
    fs.writeFileSync(join(nested, 'package.json'), JSON.stringify({ name: 'helper', version }));
    fs.writeFileSync(join(nested, 'index.js'), `export const version = '${version}';\n`);
  }
  const graph = f.run(), helpers = graph.records.filter(item => item.name === 'helper');
  assert.deepEqual(helpers.map(item => item.version), ['1.0.0', '2.0.0']);
  assert.notEqual(helpers[0].target, helpers[1].target);
  for (const parent of graph.records.filter(item => ['left', 'right'].includes(item.name))) {
    const manifest = JSON.parse(fs.readFileSync(join(parent.target, 'package.json')));
    const helper = helpers.find(item => item.version === (parent.name === 'left' ? '1.0.0' : '2.0.0'));
    assert.equal(manifest.dependencies.helper, 'file:' + helper.target);
  }
});

test('archive bytes and extracted published files are both rechecked before installation', t => {
  const f = fixture(t), plugin = f.pkg('omnimux');
  const tarball = join(f.privateRoot, 'candidate.tgz'); fs.writeFileSync(tarball, 'verified-archive');
  plugin.tarball = tarball; plugin.sha256 = hashFile(tarball);
  plugin.inspection = { entries: taskPackagePayload(plugin.extractedRoot).map(item => (Object.assign({}, item, { type: 'file' }))) };
  assertPreparedTaskArchives(f.preparation);
  fs.writeFileSync(join(plugin.extractedRoot, 'index.js'), 'substituted');
  assert.throws(() => assertPreparedTaskArchives(f.preparation), { code: 'TEST_ENV_INSTALL_ARCHIVE_CHANGED' });
  fs.writeFileSync(tarball, 'substituted-archive');
  assert.throws(() => assertPreparedTaskArchives(f.preparation), { code: 'TEST_ENV_INSTALL_ARCHIVE_CHANGED' });
});

test('supervised pnpm supports a caller-owned fixed executable without changing global PATH', async t => {
  const f = fixture(t), runtime = join(f.privateRoot, 'pnpm'); fs.mkdirSync(runtime);
  const tool = join(f.privateRoot, 'fixed-pnpm');
  fs.writeFileSync(tool, '#!/bin/sh\nprintf "owned-tool:%s" "$1"\n', { mode: 0o700 });
  const originalPath = process.env.PATH;
  const result = await runPnpm(['--version'], { cwd: f.privateRoot, env: privatePnpmEnvironment(runtime), executable: tool });
  assert.equal(result.code, 0); assert.equal(result.stdout, 'owned-tool:--version');
  assert.equal(process.env.PATH, originalPath);
});

test('installation supervision terminates an owned SIGTERM-resistant grandchild before returning', async t => {
  const f = fixture(t), runtime = join(f.privateRoot, 'installer'); fs.mkdirSync(runtime);
  const executable = join(f.privateRoot, 'official-cli-double'), pidFile = join(f.privateRoot, 'pnpm-child.pid');
  fs.writeFileSync(executable, `#!${process.execPath}\nconst {spawn}=require('node:child_process'),fs=require('node:fs');const child=spawn(process.execPath,['-e',"process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"],{stdio:['ignore','ignore','inherit']});fs.writeFileSync(${JSON.stringify(pidFile)},String(child.pid));process.on('SIGTERM',()=>{});setInterval(()=>{},1000);\n`, { mode: 0o700 });
  const result = await runPnpm(['plugin', 'add'], { cwd: f.privateRoot, env: privatePnpmEnvironment(runtime), executable, timeoutMs: 400 });
  assert.equal(result.signal, 'timeout');
  const pid = Number(fs.readFileSync(pidFile, 'utf8'));
  t.after(() => { try { process.kill(pid, 'SIGKILL'); } catch {} });
  const state = spawnSync('ps', ['-p', String(pid), '-o', 'stat='], { encoding: 'utf8' }).stdout.trim();
  assert.ok(!state || /^Z/.test(state), 'pnpm grandchild must have terminated before owned directory cleanup');
});

test('the desktop uses the exact vendored sidebar from the support identity', () => {
  const identity = readSidebarSupportIdentity();
  assert.equal(identity.name, 'dsh-better-sidebar');
  assert.equal(exemptionKey(identity.name, identity.version), `${identity.name}@${identity.version}`);
  const desktop = JSON.parse(fs.readFileSync(join(repositoryRoot, 'app/dsh-desktop-next/package.json'), 'utf8'));
  assert.equal(desktop.dependencies['dsh-better-sidebar'], `file:../vendor/better-sidebar/${identity.name}-${identity.version}.tgz`);
});

test('a same-version upstream sidebar is refused when the candidate lacks the patched build', t => {
  const f = fixture(t);
  f.pkg('omnimux-assets');
  const identity = readSidebarSupportIdentity();
  const modules = join(f.root, 'app', 'node_modules');
  const sidebar = join(modules, identity.name);
  fs.mkdirSync(sidebar, { recursive: true });
  fs.writeFileSync(join(sidebar, 'package.json'), JSON.stringify({ name: identity.name, version: identity.version }));
  assert.throws(() => resolveTaskSidebarPackage(f.root), { code: 'TEST_ENV_INSTALL_SUPPORT_REQUIRED' });
  fs.writeFileSync(join(sidebar, 'omnimux-build.json'), JSON.stringify({
    package: identity.name,
    version: identity.version,
    commit: identity.commit,
    packageManager: identity.packageManager,
    lockfileSha256: identity.upstreamLockSha256,
  }));
  assert.equal(resolveTaskSidebarPackage(f.root).source, sidebar);
  assert.equal(f.run().support[0].name, identity.name);
});

test('sidebar support gate rejects any package that drifts from the identity', () => {
  const identity = readSidebarSupportIdentity();
  assert.equal(assertSidebarSupportIdentity({ name: identity.name, version: identity.version }, identity).version, identity.version);
  assert.throws(() => assertSidebarSupportIdentity({ name: identity.name, version: '0.0.0' }, identity), /INSTALL_SUPPORT_REQUIRED/);
  assert.throws(() => assertSidebarSupportIdentity({ name: 'dsh-other-sidebar', version: identity.version }, identity), /INSTALL_SUPPORT_REQUIRED/);
  assert.throws(() => assertSidebarSupportIdentity(undefined, identity), /INSTALL_SUPPORT_REQUIRED/);
});

test('sidebar support gate reads the identity file when no identity argument is given', () => {
  // The production call site passes no identity: this exercises the file read itself.
  const identity = readSidebarSupportIdentity();
  assert.equal(assertSidebarSupportIdentity({ name: identity.name, version: identity.version }).version, identity.version);
  assert.throws(() => assertSidebarSupportIdentity({ name: identity.name, version: '0.0.0' }), /INSTALL_SUPPORT_REQUIRED/);
});

// ---------------------------------------------------------------- 精确版本豁免（宿主 compatibility.json）

/** The support package the installer actually admits: the identity is checked against this manifest. */
function installedSupportManifest() {
  const { source } = resolveTaskSidebarPackage(repositoryRoot);
  const path = join(source, 'package.json');
  if (!fs.lstatSync(path, { throwIfNoEntry: false })?.isFile()) assert.fail(`expected a physical sidebar manifest at ${path}`);
  return JSON.parse(fs.readFileSync(path, 'utf8'));
}

/**
 * 合成豁免声明：当前受管支持包适配了目标宿主，
 * 但豁免**机制**本身仍要能被验证，所以用一份刻意构造的声明当夹具。
 * 宿主世代取一个旧世代，让声明的 peer 需求在该世代下确实不满足。
 */
function declaredExemptionFixture(identity) {
  return Object.assign({}, identity, {
    peerExemptions: [{
      package: identity.name,
      version: identity.version,
      hostSpec: '0.1.5-rc.3',
      reason: 'synthetic declaration used only to exercise the exemption mechanism in tests',
      reviewedAt: new Date().toISOString().slice(0, 10),
    }],
  });
}

function tempProfile(t) {
  const profile = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'omnimux-exemption-')));
  t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
  return join(profile, 'profiles', 'web');
}

function isExactVersion(value) {
  return exemptionKey('probe', value) === `probe@${value}`;
}

test('the shipped support package needs no peer exemption on the running host', () => {
  const identity = readSidebarSupportIdentity();
  const manifest = assertSidebarSupportIdentity(installedSupportManifest(), identity);
  const rows = readSupportPeerExemptions(identity);
  assert.deepEqual(rows, [], 'the current support package must not need an exemption');
  const { dsh } = JSON.parse(fs.readFileSync(join(repositoryRoot, 'dsh-version.json'), 'utf8'));
  const hostVersion = dsh.runtimePackageVersion;
  assert.deepEqual(unmetHostRequirements(manifest, hostVersion), {}, 'the vendored sidebar satisfies the pinned host without an exemption');
  assert.equal(supportPeerExemptionDecision({ manifest, hostVersion, exemptions: rows }).status, 'not-needed');
});

test('an undeclared support package is reported loudly and gets no exemption file', t => {
  const profile = tempProfile(t);
  const identity = readSidebarSupportIdentity();
  const result = applySupportPeerExemptions({ profile, manifests: [installedSupportManifest()], hostVersion: declaredExemptionFixture(identity).peerExemptions[0].hostSpec, identity: Object.assign({}, identity, { peerExemptions: [] }) });
  assert.deepEqual(result.grants, {});
  assert.equal(result.filename, null);
  assert.deepEqual(result.warnings.map(warning => warning.code), ['support_exemption_undeclared']);
  assert.ok(!fs.existsSync(join(profile, 'compatibility.json')), 'an undeclared pair writes nothing for the host to read');
});

test('a declared exemption is written exactly as the host reads it, keyed by package and host', t => {
  const profile = tempProfile(t);
  const identity = readSidebarSupportIdentity();
  const declared = declaredExemptionFixture(identity);
  const hostSpec = declared.peerExemptions[0].hostSpec;
  const result = applySupportPeerExemptions({ profile, manifests: [installedSupportManifest()], hostVersion: hostSpec, identity: declared });
  const key = `${identity.name}@${identity.version}`;
  assert.deepEqual(result.grants, Object.fromEntries([[key, [hostSpec]]]));
  assert.equal(result.filename, join(profile, 'compatibility.json'));
  assert.equal(fs.readFileSync(result.filename, 'utf8'), JSON.stringify(Object.fromEntries([[key, [hostSpec]]]), undefined, 2) + '\n');
  assert.equal(fs.statSync(result.filename).mode & 0o777, 0o600);
  assert.equal(hashFile(result.filename), result.sha256);
  assert.deepEqual(result.applied.map(item => item.key), [key]);
  // The host's own record shape: exact package@version keys mapping to exact DSH version lists.
  for (const [name, versions] of Object.entries(JSON.parse(fs.readFileSync(result.filename, 'utf8')))) {
    assert.equal(exemptionKey(name.slice(0, name.lastIndexOf('@')), name.slice(name.lastIndexOf('@') + 1)), name);
    assert.ok(Array.isArray(versions) && versions.length > 0);
    for (const version of versions) assert.ok(isExactVersion(version), `${version} must be an exact semver`);
  }
});

test('a declaration for another host generation or an expired review refuses instead of granting', t => {
  const profile = tempProfile(t);
  const identity = readSidebarSupportIdentity();
  const manifest = installedSupportManifest();
  const fixture = declaredExemptionFixture(identity);
  const [declared] = readSupportPeerExemptions(fixture);
  // The plugin upgrade does not inherit permission: another generation is stale, not granted.
  // 声明写的是 0.1.5-rc.3；在 0.2.0（peer 同样不满足、但世代不同）上跑，必须判 stale 而不是沿用。
  assert.throws(() => applySupportPeerExemptions({ profile, manifests: [manifest], hostVersion: '0.2.0', identity: fixture }),
    { code: 'TEST_ENV_INSTALL_SUPPORT_EXEMPTION_STALE' });
  // Nor does a review older than the agreed window.
  assert.throws(() => applySupportPeerExemptions({ profile, manifests: [manifest], hostVersion: declared.hostSpec, identity: Object.assign({}, fixture, { peerExemptions: [Object.assign({}, declared, { reviewedAt: '2020-01-01' })] }) }),
    { code: 'TEST_ENV_INSTALL_SUPPORT_EXEMPTION_STALE' });
  assert.ok(!fs.existsSync(join(profile, 'compatibility.json')), 'a stale declaration must not leave a half-effective grant behind');
  assert.equal(isReviewFresh(declared.reviewedAt), true);
  assert.equal(isReviewFresh('2020-01-01'), false);
  assert.equal(isReviewFresh('2999-01-01'), false, 'a future review date is not a review');
});

test('a malformed declaration is a coded failure, never a silently dropped record', () => {
  const identity = readSidebarSupportIdentity();
  const [base] = declaredExemptionFixture(identity).peerExemptions;
  const malformed = [
    Object.assign({}, identity, { peerExemptions: 'not-a-list' }),
    Object.assign({}, identity, { peerExemptions: [null] }),
    Object.assign({}, identity, { peerExemptions: [Object.assign({}, base, { version: '^0.19.1' })] }),
    Object.assign({}, identity, { peerExemptions: [Object.assign({}, base, { hostSpec: '>=0.2.0' })] }),
    Object.assign({}, identity, { peerExemptions: [Object.assign({}, base, { package: 'Dsh-Better-Sidebar' })] }),
    Object.assign({}, identity, { peerExemptions: [Object.assign({}, base, { reason: '   ' })] }),
    Object.assign({}, identity, { peerExemptions: [Object.assign({}, base, { reviewedAt: '2026-02-30' })] }),
    Object.assign({}, identity, { peerExemptions: [Object.assign({}, base, { reviewedAt: '2026/10/25' })] }),
  ];
  for (const candidate of malformed) {
    assert.throws(() => readSupportPeerExemptions(candidate), { code: 'TEST_ENV_INSTALL_SUPPORT_EXEMPTION_INVALID' });
  }
  assert.deepEqual(readSupportPeerExemptions({}), [], 'a missing declaration authorizes nothing');
});

test('peer exemptions never relax the support identity, and cannot be minted for another package', t => {
  const profile = tempProfile(t);
  const identity = readSidebarSupportIdentity();
  const manifest = installedSupportManifest();
  const hostSpec = declaredExemptionFixture(identity).peerExemptions[0].hostSpec;
  // The exemption path re-asserts identity first, so a drifted manifest never reaches it.
  assert.throws(() => applySupportPeerExemptions({ profile, manifests: [Object.assign({}, manifest, { version: '0.0.0' })], hostVersion: hostSpec, identity }),
    { code: 'TEST_ENV_INSTALL_SUPPORT_REQUIRED' });
  assert.throws(() => applySupportPeerExemptions({ profile, manifests: [Object.assign({}, manifest, { name: 'dsh-other-sidebar' })], hostVersion: hostSpec, identity }),
    { code: 'TEST_ENV_INSTALL_SUPPORT_REQUIRED' });
  // A declaration naming another package grants nothing for this one.
  const foreign = Object.assign({}, identity, { peerExemptions: [Object.assign({}, declaredExemptionFixture(identity).peerExemptions[0], { package: 'dsh-other-sidebar' })] });
  const result = applySupportPeerExemptions({ profile, manifests: [manifest], hostVersion: hostSpec, identity: foreign });
  assert.deepEqual(result.grants, {});
  assert.deepEqual(result.warnings.map(warning => warning.code), ['support_exemption_undeclared']);
  assert.ok(!fs.existsSync(join(profile, 'compatibility.json')));
});

test('an existing compatibility file is never overwritten by the installer', t => {
  const profile = tempProfile(t);
  const identity = readSidebarSupportIdentity();
  fs.mkdirSync(profile, { recursive: true });
  const filename = join(profile, 'compatibility.json');
  fs.writeFileSync(filename, '{ "hand-written": ["0.1.0"] }\n');
  assert.throws(() => applySupportPeerExemptions({ profile, manifests: [installedSupportManifest()], hostVersion: declaredExemptionFixture(identity).peerExemptions[0].hostSpec, identity: declaredExemptionFixture(identity) }),
    { code: 'TEST_ENV_INSTALL_SUPPORT_EXEMPTION_CONFLICT' });
  assert.equal(fs.readFileSync(filename, 'utf8'), '{ "hand-written": ["0.1.0"] }\n');
});

test('exemption keys are the exact package@version pairs the host looks up', () => {
  assert.equal(exemptionKey('dsh-better-sidebar', '0.19.1'), 'dsh-better-sidebar@0.19.1');
  assert.equal(exemptionKey('@scope/pkg', '0.1.0-rc.1'), '@scope/pkg@0.1.0-rc.1');
  assert.equal(exemptionKey('dsh-better-sidebar', '^0.19.1'), null);
  assert.equal(exemptionKey('dsh-better-sidebar', 'v0.19.1'), null);
  assert.equal(exemptionKey('dsh-better-sidebar', ' 0.19.1'), null);
  assert.equal(exemptionKey('Dsh-Better-Sidebar', '0.19.1'), null);
});

test('exemption decisions mirror the host: engines.dsh decides alone and prereleases participate', () => {
  const peers = { '@deepseek-ai/dsh-tools': '^0.1.5-rc.1', react: '^18.0.0' };
  assert.deepEqual(unmetHostRequirements({ peerDependencies: peers }, '0.1.5-rc.3'), {});
  assert.deepEqual(Object.keys(unmetHostRequirements({ peerDependencies: peers }, '0.2.1-rc.3')), ['@deepseek-ai/dsh-tools']);
  assert.deepEqual(unmetHostRequirements({ engines: { dsh: '>=0.1.0-rc.6 || >=0.2.1-rc.3 <0.3.0-0' }, peerDependencies: peers }, '0.2.1-rc.3'), {});
  assert.deepEqual(unmetHostRequirements({ engines: { dsh: '^0.1.0' }, peerDependencies: {} }, '0.2.1-rc.3'), { 'engines.dsh': '^0.1.0' });
  assert.deepEqual(Object.keys(unmetHostRequirements({ peerDependencies: { '@deepseek-ai/dsh-tools': '' } }, '0.2.1-rc.3')), ['@deepseek-ai/dsh-tools']);
});

test('host generation is read from the launcher itself, never restated in code', () => {
  const calls = [];
  const run = (executable, args, options) => { calls.push({ executable, args, cwd: options.cwd }); return { status: 0, stdout: '0.2.1-rc.3\n', stderr: '' }; };
  const version = readHostRuntimeVersion({ executable: '/tmp/launcher', wrapper: '/tmp/not-a-bundle/lib/desktop-cli.js', env: { HOME: '/tmp/home' }, run });
  assert.equal(version, '0.2.1-rc.3');
  assert.deepEqual(calls, [{ executable: '/tmp/launcher', args: ['--expose-internals', '/tmp/not-a-bundle/lib/desktop-cli.js', '--version'], cwd: '/tmp/home' }]);
});

test('a launcher that cannot answer --version fails loudly instead of guessing', () => {
  const attempt = run => () => readHostRuntimeVersion({ executable: '/tmp/launcher', wrapper: '/tmp/not-a-bundle/lib/desktop-cli.js', env: { HOME: '/tmp/home' }, run });
  assert.throws(attempt(() => ({ status: 1, stdout: '', stderr: '' })), { code: 'TEST_ENV_INSTALL_HOST_GENERATION_REQUIRED' });
  assert.throws(attempt(() => ({ status: 0, stdout: 'v0.2.1\n', stderr: '' })), { code: 'TEST_ENV_INSTALL_HOST_GENERATION_REQUIRED' });
  assert.throws(attempt(() => ({ error: Object.assign(new Error('spawn failed'), { code: 'ENOENT' }), status: null })), { code: 'TEST_ENV_INSTALL_HOST_GENERATION_REQUIRED' });
});

test('a bundle whose build record disagrees with the launcher fails instead of minting a wrong key', t => {
  const app = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'omnimux-bundle-')));
  t.after(() => fs.rmSync(app, { recursive: true, force: true }));
  const resources = join(app, 'Contents', 'Resources');
  fs.mkdirSync(join(resources, 'app.asar', 'lib'), { recursive: true });
  const wrapper = join(resources, 'app.asar', 'lib', 'desktop-cli.js');
  const launcher = stdout => () => ({ status: 0, stdout: `${stdout}\n`, stderr: '' });
  fs.writeFileSync(join(resources, 'build-info.json'), JSON.stringify({ dsh: { packageSpec: '0.2.1-rc.3' } }));
  assert.equal(readHostRuntimeVersion({ executable: '/tmp/launcher', wrapper, env: { HOME: '/tmp/home' }, run: launcher('0.2.1-rc.3') }), '0.2.1-rc.3');
  assert.throws(() => readHostRuntimeVersion({ executable: '/tmp/launcher', wrapper, env: { HOME: '/tmp/home' }, run: launcher('0.2.2') }),
    { code: 'TEST_ENV_INSTALL_HOST_GENERATION_MISMATCH' });
  fs.writeFileSync(join(resources, 'build-info.json'), 'not json');
  assert.equal(readHostRuntimeVersion({ executable: '/tmp/launcher', wrapper, env: { HOME: '/tmp/home' }, run: launcher('0.2.1-rc.3') }), '0.2.1-rc.3',
    'an unreadable build record is not a generation: the launcher answer stands alone');
});

test('a peer exemption never touches the admitted package payload or archive checks', t => {
  const profile = tempProfile(t);
  const identity = readSidebarSupportIdentity();
  const { source: support } = resolveTaskSidebarPackage(repositoryRoot);
  const before = taskPackagePayload(support);
  assert.ok(before.length > 0, 'the admitted support payload is what the installer hashes');
  applySupportPeerExemptions({ profile, manifests: [installedSupportManifest()], hostVersion: declaredExemptionFixture(identity).peerExemptions[0].hostSpec, identity: declaredExemptionFixture(identity) });
  assert.deepEqual(taskPackagePayload(support), before, 'the exemption is profile metadata, never a package mutation');
  // Identity and bytes stay the gates: the exemption only ever relaxes the peer judgement.
  assert.throws(() => assertSidebarSupportIdentity({ name: identity.name, version: '0.0.0' }), /INSTALL_SUPPORT_REQUIRED/);
});
