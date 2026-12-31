import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DESKTOP_APPS, evaluateDevRestartNeed, inspectMainPids, listMainPids, restartDesktopApp } from './app-restart.mjs';
import { acquireDevRuntimeLease } from './dev-runtime-lease.mjs';
import { sanitizedDesktopLaunchEnv } from './dev-launch-env.mjs';

const UNLOCKED_DEV_HOME = join(tmpdir(), 'app-restart-unlocked-probe', '.omnimux-dev');

/**
 * Fake process table + runner.
 * quitEffect: exits | hangs | rejected | inspect-fail
 * quitDelayPolls: how many pgrep calls after the quit request before the
 * process disappears (models a slow but successful graceful quit).
 */
function probe({
  pids = [],
  quitEffect = 'exits',
  quitDelayPolls = 0,
  psStatus = 0,
  launchPid = '900',
  addOnLaunch = true,
} = {}) {
  const calls = [];
  const sleeps = [];
  const instances = pids.map((pid) => ({
    pid,
    command: `${DESKTOP_APPS.dev.bundle}/Contents/MacOS/OmniMux`,
  }));
  let quitStarted = false;
  let remainingPolls = quitDelayPolls;
  const run = (command, args, options = {}) => {
    calls.push({ command, args, options, text: [command].concat(args).join(' ') });
    if (command === 'pgrep') {
      if (quitEffect === 'inspect-fail') return { status: 2, stdout: '' };
      if (quitStarted && quitEffect === 'delayed' && remainingPolls > 0) {
        remainingPolls -= 1;
        if (remainingPolls === 0) instances.length = 0;
      }
      const executable = args[1] ?? args[0];
      const matched = instances.filter((entry) => entry.command.startsWith(executable));
      return matched.length
        ? { status: 0, stdout: `${matched.map((entry) => entry.pid).join('\n')}\n` }
        : { status: 1, stdout: '' };
    }
    if (command === 'ps') {
      if (psStatus !== 0) return { status: psStatus, stdout: '' };
      const found = instances.find((entry) => entry.pid === args[1]);
      return found ? { status: 0, stdout: `${found.command}\n` } : { status: 1, stdout: '' };
    }
    if (command === 'osascript') {
      if (quitEffect === 'rejected') return { status: 1, stdout: '', stderr: 'execution error: not authorized (-1743)' };
      quitStarted = true;
      if (quitEffect === 'exits') instances.length = 0;
      return { status: 0, stdout: '' };
    }
    return { status: 0, stdout: '' };
  };
  const launch = (name) => {
    if (addOnLaunch) {
      instances.push({ pid: launchPid, command: `${DESKTOP_APPS.dev.bundle}/Contents/MacOS/OmniMux` });
    }
    return { status: launchStatus };
  };
  let launchStatus = 0;
  return {
    run,
    calls,
    sleeps,
    launch,
    setLaunchStatus(status) { launchStatus = status; },
    sleep(ms) { sleeps.push(ms); },
    osascriptCalls() { return calls.filter((entry) => entry.command === 'osascript'); },
    noKill() { return !calls.some((entry) => /(^|\s)(pkill|kill)(\s|$)/.test(entry.text)); },
  };
}

test('app-restart rejects an unknown target without touching processes', () => {
  const fake = probe();
  const result = restartDesktopApp('staging', { run: fake.run });
  assert.equal(result.ok, false);
  assert.equal(result.status, 'invalid-target');
  assert.deepEqual(fake.calls, []);
});

test('app-restart reports inspection failure instead of assuming not running', () => {
  const fake = probe({ quitEffect: 'inspect-fail' });
  const result = restartDesktopApp('dev', { run: fake.run, sleep: fake.sleep, devHome: UNLOCKED_DEV_HOME });
  assert.equal(result.ok, false);
  assert.equal(result.status, 'inspect-failed');
  assert.match(result.detail, /pgrep 退出码 2/);
  assert.ok(!fake.calls.some((entry) => entry.command === 'osascript'));
  assert.ok(!fake.calls.some((entry) => entry.command === 'open'));
});

test('app-restart reports ps failure as inspection failure', () => {
  const fake = probe({ pids: ['4242'], psStatus: 1 });
  const result = restartDesktopApp('dev', { run: fake.run, sleep: fake.sleep, devHome: UNLOCKED_DEV_HOME });
  assert.equal(result.ok, false);
  assert.equal(result.status, 'inspect-failed');
  assert.match(result.detail, /ps -p 4242 退出码 1/);
});

test('app-restart launches when the app is not running and confirms the new pid', () => {
  const fake = probe({ launchPid: '777' });
  const result = restartDesktopApp('dev', {
    run: fake.run,
    sleep: fake.sleep,
    launch: fake.launch,
    waitMs: 0,
    launchWaitMs: 0,
    devHome: UNLOCKED_DEV_HOME,
  });
  assert.deepEqual(result, { ok: true, status: 'launched', pid: '777' });
  assert.deepEqual(fake.osascriptCalls(), []);
  assert.ok(fake.noKill());
});

test('app-restart refuses concurrent instances without quitting or launching', () => {
  const fake = probe({ pids: ['100', '200'] });
  const result = restartDesktopApp('dev', {
    run: fake.run,
    sleep: fake.sleep,
    launch: fake.launch,
    devHome: UNLOCKED_DEV_HOME,
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 'shared-instance');
  assert.deepEqual(fake.osascriptCalls(), []);
  assert.ok(!fake.calls.some((entry) => entry.command === 'open'));
  assert.ok(fake.noKill());
});

test('app-restart reports a rejected quit request with its stderr and never launches', () => {
  const fake = probe({ pids: ['4242'], quitEffect: 'rejected' });
  const result = restartDesktopApp('dev', {
    run: fake.run,
    sleep: fake.sleep,
    launch: fake.launch,
    waitMs: 0,
    devHome: UNLOCKED_DEV_HOME,
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 'quit-request-failed');
  assert.equal(result.pid, '4242');
  assert.match(result.detail, /-1743/);
  assert.ok(!fake.calls.some((entry) => entry.command === 'open'));
  assert.ok(fake.noKill());
});

test('app-restart quits the exact app target and waits until it disappears', () => {
  const fake = probe({ pids: ['4242'], quitEffect: 'delayed', quitDelayPolls: 2 });
  const result = restartDesktopApp('dev', {
    run: fake.run,
    sleep: fake.sleep,
    launch: fake.launch,
    waitMs: 5_000,
    launchWaitMs: 0,
    pollMs: 10,
    devHome: UNLOCKED_DEV_HOME,
  });
  assert.equal(result.ok, true);
  assert.equal(result.status, 'restarted');
  const quit = fake.osascriptCalls()[0];
  assert.ok(quit.text.includes('tell application "OmniMux Dev" to quit'), quit.text);
  assert.ok(fake.sleeps.length > 0, '必须真正等待退出');
  assert.equal(fake.sleeps[0], 10, 'sleep 使用 pollMs');
  assert.ok(fake.noKill());
});

test('app-restart reports quit-timeout when the app stays alive', () => {
  const fake = probe({ pids: ['4242'], quitEffect: 'hangs' });
  const result = restartDesktopApp('dev', {
    run: fake.run,
    sleep: fake.sleep,
    launch: fake.launch,
    waitMs: 0,
    devHome: UNLOCKED_DEV_HOME,
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 'quit-timeout');
  assert.ok(!fake.calls.some((entry) => entry.command === 'open'));
  assert.ok(fake.noKill());
});

test('app-restart reports launch-failed after a successful quit', () => {
  const fake = probe({ pids: ['4242'] });
  fake.setLaunchStatus(null);
  const result = restartDesktopApp('dev', {
    run: fake.run,
    sleep: fake.sleep,
    launch: fake.launch,
    waitMs: 0,
    devHome: UNLOCKED_DEV_HOME,
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 'launch-failed');
});

test('app-restart reports launch-unconfirmed when open succeeds but no pid appears', () => {
  const fake = probe({ pids: ['4242'] });
  fake.setLaunchStatus(0);
  const result = restartDesktopApp('dev', {
    run: fake.run,
    sleep: fake.sleep,
    launch: (name) => { assert.equal(name, DESKTOP_APPS.dev.name); return { status: 0 }; },
    waitMs: 0,
    launchWaitMs: 0,
    devHome: UNLOCKED_DEV_HOME,
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 'launch-unconfirmed');
});

test('inspectMainPids filters shell and helper processes that only mention the path', () => {
  const bundle = DESKTOP_APPS.dev.bundle;
  const run = (command, args) => {
    if (command === 'pgrep') return { status: 0, stdout: '10\n11\n12\n13\n14\n15\n' };
    if (command === 'ps') {
      if (args[1] === '10') return { status: 0, stdout: `${bundle}/Contents/MacOS/OmniMux\n` };
      if (args[1] === '11') return { status: 0, stdout: `bash -c open ${bundle}/Contents/MacOS/OmniMux\n` };
      if (args[1] === '12') return { status: 0, stdout: `${bundle}/Contents/MacOS/OmniMux --type=renderer\n` };
      if (args[1] === '13') return { status: 0, stdout: `${bundle}/Contents/MacOS/OmniMux --expose-internals --max-http-header-size=65536 ${bundle}/Contents/Resources/app.asar/lib/host.js ${bundle}/Contents/Resources/app.asar /tmp/profile\n` };
      if (args[1] === '14') return { status: 0, stdout: `${bundle}/Contents/MacOS/OmniMux --expose-internals ${bundle}/Contents/Resources/app.asar/lib/plugin-cli.js\n` };
      return { status: 0, stdout: `${bundle}/Contents/MacOS/OmniMux ${bundle}/Contents/Resources/app.asar/lib/desktop-cli.js\n` };
    }
    return { status: 0, stdout: '' };
  };
  assert.deepEqual(inspectMainPids(run, bundle), { status: 'ok', pids: ['10'] });
  assert.deepEqual(listMainPids(run, bundle), ['10']);
});

test('app-restart does not report shared-instance when only GUI main and its host.js child exist', () => {
  const bundle = DESKTOP_APPS.dev.bundle;
  const calls = [];
  let alive = true;
  let launched = false;
  const run = (command, args) => {
    calls.push([command, ...args].join(' '));
    if (command === 'pgrep') {
      if (launched) return { status: 0, stdout: '500\n' };
      return alive ? { status: 0, stdout: '100\n101\n' } : { status: 1, stdout: '' };
    }
    if (command === 'ps') {
      if (args[1] === '100') return { status: 0, stdout: `${bundle}/Contents/MacOS/OmniMux\n` };
      if (args[1] === '101') return { status: 0, stdout: `${bundle}/Contents/MacOS/OmniMux --expose-internals --max-http-header-size=65536 ${bundle}/Contents/Resources/app.asar/lib/host.js\n` };
      if (args[1] === '500') return { status: 0, stdout: `${bundle}/Contents/MacOS/OmniMux\n` };
      return { status: 1, stdout: '' };
    }
    if (command === 'osascript') {
      alive = false;
      return { status: 0, stdout: '' };
    }
    return { status: 0, stdout: '' };
  };
  const result = restartDesktopApp('dev', {
    run,
    sleep: () => {},
    launch: () => { launched = true; return { status: 0 }; },
    waitMs: 0,
    launchWaitMs: 0,
    devHome: UNLOCKED_DEV_HOME,
    force: true,
  });
  assert.equal(result.ok, true);
  assert.equal(result.status, 'restarted');
  assert.equal(result.pid, '500');
  assert.ok(calls.some((call) => call.startsWith('osascript ')));
});

test('app-restart blocks dev target during an active upgrade lock without touching osascript or open', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'app-restart-lock-'));
  try {
    const devHome = join(scratch, '.omnimux-dev');
    const dataDir = join(scratch, '.omnimux-dev-upgrade-control', 'data-directory');
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(
      join(dataDir, 'operation.lock'),
      `${JSON.stringify({
        id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        pid: process.pid,
        operation: 'Dev profile upgrade',
        createdAt: new Date().toISOString(),
      })}\n`,
    );

    const fake = probe({ launchPid: '777' });
    const devResult = restartDesktopApp('dev', {
      run: fake.run,
      sleep: fake.sleep,
      launch: fake.launch,
      devHome,
    });
    assert.equal(devResult.ok, false);
    assert.equal(devResult.status, 'dev-upgrade-in-progress');
    assert.match(devResult.detail, /Dev profile upgrade/);
    assert.deepEqual(fake.calls, []);
    assert.deepEqual(fake.osascriptCalls(), []);

    const prodFake = probe({ pids: [] });
    const prodResult = restartDesktopApp('prod', {
      run: (cmd, args) => {
        if (cmd === 'pgrep' && args[1]?.startsWith(DESKTOP_APPS.prod.bundle)) {
          return prodFake.calls.some((c) => c.command === 'launched-prod')
            ? { status: 0, stdout: '778\n' }
            : { status: 1, stdout: '' };
        }
        if (cmd === 'ps' && args[1] === '778') {
          return { status: 0, stdout: `${DESKTOP_APPS.prod.bundle}/Contents/MacOS/OmniMux\n` };
        }
        return prodFake.run(cmd, args);
      },
      sleep: prodFake.sleep,
      launch: () => {
        prodFake.calls.push({ command: 'launched-prod', args: [], options: {}, text: 'launched-prod' });
        return { status: 0 };
      },
      waitMs: 0,
      launchWaitMs: 0,
      devHome,
    });
    assert.equal(prodResult.ok, true);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test('app-restart allows dev target when upgrade control only contains active.json or a symlink/dead check resolves safely', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'app-restart-active-json-'));
  try {
    const devHome = join(scratch, '.omnimux-dev');
    const controlDir = join(scratch, '.omnimux-dev-upgrade-control');
    mkdirSync(controlDir, { recursive: true });
    writeFileSync(join(controlDir, 'active.json'), '{"id":"done","recoveryDir":"/nas/r4"}\n');

    const fake = probe({ launchPid: '888' });
    const result = restartDesktopApp('dev', {
      run: fake.run,
      sleep: fake.sleep,
      launch: fake.launch,
      waitMs: 0,
      launchWaitMs: 0,
      devHome,
    });
    assert.deepEqual(result, { ok: true, status: 'launched', pid: '888' });

    const dataDir = join(controlDir, 'data-directory');
    mkdirSync(dataDir, { recursive: true });
    const decoy = join(scratch, 'decoy.json');
    writeFileSync(decoy, '{"id":"x","pid":9999999,"operation":"op","createdAt":"now"}\n');
    symlinkSync(decoy, join(dataDir, 'operation.lock'));
    const unsafeResult = restartDesktopApp('dev', {
      run: fake.run,
      sleep: fake.sleep,
      launch: fake.launch,
      devHome,
    });
    assert.equal(unsafeResult.ok, false);
    assert.equal(unsafeResult.status, 'dev-upgrade-in-progress');
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test('app-restart waits for active upgrade lock when waitLockMs is set and fails immediately on unsafe lock', () => {
  const fake = probe({ launchPid: '900' });
  let checks = 0;
  let nowOffset = 0;
  const waited = restartDesktopApp('dev', {
    run: fake.run,
    sleep: (ms) => { nowOffset += ms },
    launch: fake.launch,
    waitMs: 0,
    launchWaitMs: 0,
    waitLockMs: 5000,
    waitLockPollMs: 100,
    devHome: UNLOCKED_DEV_HOME,
    inspectMaterializeLock: () => ({ busy: false }),
    inspectUpgradeLock: () => {
      checks += 1;
      return checks < 3
        ? { busy: true, reason: 'active-lock', detail: 'Dev profile upgrade' }
        : { busy: false };
    },
  });
  assert.deepEqual(waited, { ok: true, status: 'launched', pid: '900' });
  // 2 busy checks + 1 clear check to acquire runtime lease + 1 post-acquire TOCTOU re-check.
  assert.equal(checks, 4);
  assert.ok(nowOffset >= 200);

  let unsafeChecks = 0;
  const unsafe = restartDesktopApp('dev', {
    run: fake.run,
    sleep: () => { throw new Error('must not sleep on unsafe lock') },
    launch: fake.launch,
    waitLockMs: 5000,
    waitLockPollMs: 100,
    devHome: UNLOCKED_DEV_HOME,
    inspectMaterializeLock: () => ({ busy: false }),
    inspectUpgradeLock: () => {
      unsafeChecks += 1;
      return { busy: true, reason: 'unsafe-lock', detail: 'symlink lock' };
    },
  });
  assert.equal(unsafe.ok, false);
  assert.equal(unsafe.status, 'dev-upgrade-in-progress');
  assert.equal(unsafeChecks, 1);
});

test('evaluateDevRestartNeed skips when up-to-date, reloads on client-only drift, and restarts on host drift', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'app-restart-eval-'));
  try {
    const devHome = join(scratch, '.omnimux-dev');
    const profileDir = join(devHome, 'profiles', 'omnimux');
    const profilePlugins = join(profileDir, 'node_modules');
    mkdirSync(profilePlugins, { recursive: true });
    writeFileSync(join(profileDir, 'package.json'), JSON.stringify({
      dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'] } },
      dependencies: { omnimux: '0.1.0', 'omnimux-assets': '0.1.0' },
    }));

    const startEpoch = 1_700_000_000;
    const manifest = {
      status: 'ready',
      hostPhase: 'ready',
      pid: 4242,
      profile: 'omnimux',
      processStartEpochSec: startEpoch,
      plugins: [
        { name: 'omnimux', version: '0.1.0', entrySha256: 'host-a', clientSha256: 'client-a', mtimeSec: startEpoch - 10 },
        { name: 'omnimux-assets', version: '0.1.0', entrySha256: 'host-b', clientSha256: 'client-b', mtimeSec: startEpoch - 10 },
      ],
    };
    const diskByName = new Map([
      ['omnimux', { name: 'omnimux', version: '0.1.0', entrySha256: 'host-a', clientSha256: 'client-a', mtimeSec: startEpoch - 10, hostMtimeSec: startEpoch - 10 }],
      ['omnimux-assets', { name: 'omnimux-assets', version: '0.1.0', entrySha256: 'host-b', clientSha256: 'client-b', mtimeSec: startEpoch - 10, hostMtimeSec: startEpoch - 10 }],
    ]);
    const readHealthManifest = () => ({ status: 'ok', manifest });
    const inspectPlugin = (name) => diskByName.get(name) ?? null;
    const verifyHealthProcess = () => ({ alive: true });
    const readProfilePlugins = () => ({ ok: true, missing: false, names: ['omnimux', 'omnimux-assets'] });
    const baseOpts = {
      devHome,
      profilePlugins,
      mainPid: 4242,
      readHealthManifest,
      inspectPlugin,
      verifyHealthProcess,
      readProfilePlugins,
    };

    assert.deepEqual(
      evaluateDevRestartNeed(baseOpts),
      { action: 'skip', reason: 'up-to-date', hostChanged: [], clientChanged: [] },
    );

    // Client-only drift with hostMtimeSec <= processStartEpochSec downgrades to reload-client.
    diskByName.set('omnimux-assets', {
      name: 'omnimux-assets',
      version: '0.1.0',
      entrySha256: 'host-b',
      clientSha256: 'client-b-new',
      mtimeSec: startEpoch + 20,
      hostMtimeSec: startEpoch - 10,
    });
    assert.deepEqual(
      evaluateDevRestartNeed(baseOpts),
      { action: 'reload-client', reason: 'client-only-changed', hostChanged: [], clientChanged: ['omnimux-assets'] },
    );

    // Multi-file host edit (entrySha256 unchanged, hostMtimeSec > processStartEpochSec) forces restart.
    diskByName.set('omnimux-assets', {
      name: 'omnimux-assets',
      version: '0.1.0',
      entrySha256: 'host-b',
      clientSha256: 'client-b',
      mtimeSec: startEpoch + 30,
      hostMtimeSec: startEpoch + 30,
    });
    assert.deepEqual(
      evaluateDevRestartNeed(baseOpts),
      { action: 'restart', reason: 'host-changed', hostChanged: ['omnimux-assets'], clientChanged: [] },
    );

    // Version mismatch forces restart.
    diskByName.set('omnimux-assets', {
      name: 'omnimux-assets',
      version: '0.2.0',
      entrySha256: 'host-b',
      clientSha256: 'client-b',
      mtimeSec: startEpoch - 10,
      hostMtimeSec: startEpoch - 10,
    });
    assert.deepEqual(
      evaluateDevRestartNeed(baseOpts),
      { action: 'restart', reason: 'host-changed', hostChanged: ['omnimux-assets'], clientChanged: [] },
    );

    // Null/missing entrySha256 fails closed to restart.
    diskByName.set('omnimux-assets', {
      name: 'omnimux-assets',
      version: '0.1.0',
      entrySha256: null,
      clientSha256: 'client-b',
      mtimeSec: startEpoch - 10,
      hostMtimeSec: startEpoch - 10,
    });
    assert.deepEqual(
      evaluateDevRestartNeed(baseOpts),
      { action: 'restart', reason: 'host-changed', hostChanged: ['omnimux-assets'], clientChanged: [] },
    );

    // Restore clean disk state, then verify host entry change, new disk plugin, and failed liveness.
    diskByName.set('omnimux-assets', {
      name: 'omnimux-assets',
      version: '0.1.0',
      entrySha256: 'host-b',
      clientSha256: 'client-b',
      mtimeSec: startEpoch - 10,
      hostMtimeSec: startEpoch - 10,
    });
    assert.deepEqual(
      evaluateDevRestartNeed({
        ...baseOpts,
        readProfilePlugins: () => ({ ok: true, missing: false, names: ['omnimux', 'omnimux-assets', 'omnimux-new'] }),
      }),
      { action: 'restart', reason: 'host-changed', hostChanged: ['omnimux-new'], clientChanged: [] },
    );

    assert.deepEqual(
      evaluateDevRestartNeed({ ...baseOpts, verifyHealthProcess: () => ({ alive: false }) }),
      { action: 'restart', reason: 'health-unconfirmed', hostChanged: [], clientChanged: [] },
    );

    assert.deepEqual(
      evaluateDevRestartNeed({ ...baseOpts, mainPid: 9999 }),
      { action: 'restart', reason: 'health-unconfirmed', hostChanged: [], clientChanged: [] },
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test('sanitizedDesktopLaunchEnv strips DSH_* overrides and ELECTRON_RUN_AS_NODE without mutating input', () => {
  const source = {
    PATH: '/usr/bin:/bin',
    DSH_HOME: '/wrong',
    DSH_PROFILE: 'prod',
    DSH_PROFILE_DIR: '/wrong',
    DSH_SESSION_ID: 's1',
    DSH_SHELL: '1',
    DSH_WEB_URL: 'http://127.0.0.1:1',
    DSH_DESKTOP_NEXT_HOME: '/wrong',
    ELECTRON_RUN_AS_NODE: '1',
  };
  const clean = sanitizedDesktopLaunchEnv(source);
  assert.equal(clean.PATH, '/usr/bin:/bin');
  assert.equal(clean.DSH_HOME, undefined);
  assert.equal(clean.DSH_PROFILE, undefined);
  assert.equal(clean.DSH_PROFILE_DIR, undefined);
  assert.equal(clean.DSH_SESSION_ID, undefined);
  assert.equal(clean.DSH_SHELL, undefined);
  assert.equal(clean.DSH_WEB_URL, undefined);
  assert.equal(clean.DSH_DESKTOP_NEXT_HOME, undefined);
  assert.equal(clean.ELECTRON_RUN_AS_NODE, undefined);
  assert.equal(source.DSH_DESKTOP_NEXT_HOME, '/wrong');
  assert.equal(source.ELECTRON_RUN_AS_NODE, '1');
});

test('restartDesktopApp enforces conditional restart, client reload fallback, --force, and runtime lease exclusion', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'app-restart-lease-'));
  try {
    const devHome = join(scratch, '.omnimux-dev');

    // 1. up-to-date skips osascript and open.
    const skipFake = probe({ pids: ['4242'] });
    const skipRes = restartDesktopApp('dev', {
      run: skipFake.run,
      sleep: skipFake.sleep,
      launch: skipFake.launch,
      devHome,
      evaluateRestartNeed: () => ({ action: 'skip', reason: 'up-to-date', hostChanged: [], clientChanged: [] }),
    });
    assert.equal(skipRes.ok, true);
    assert.equal(skipRes.status, 'up-to-date');
    assert.deepEqual(skipFake.osascriptCalls(), []);

    // 2. client-only drift reloads without quitting when reload succeeds.
    const reloadFake = probe({ pids: ['4242'] });
    let reloadInvoked = 0;
    const reloadRes = restartDesktopApp('dev', {
      run: reloadFake.run,
      sleep: reloadFake.sleep,
      launch: reloadFake.launch,
      devHome,
      evaluateRestartNeed: () => ({ action: 'reload-client', reason: 'client-only-changed', hostChanged: [], clientChanged: ['omnimux'] }),
      reloadClient: () => { reloadInvoked += 1; return { reloaded: true }; },
    });
    assert.equal(reloadRes.ok, true);
    assert.equal(reloadRes.status, 'reloaded');
    assert.equal(reloadInvoked, 1);
    assert.deepEqual(reloadFake.osascriptCalls(), []);

    // 3. client-only drift falls back to graceful restart when reload is unavailable.
    const fallbackFake = probe({ pids: ['4242'] });
    const fallbackRes = restartDesktopApp('dev', {
      run: fallbackFake.run,
      sleep: fallbackFake.sleep,
      launch: fallbackFake.launch,
      waitMs: 0,
      launchWaitMs: 0,
      devHome,
      evaluateRestartNeed: () => ({ action: 'reload-client', reason: 'client-only-changed', hostChanged: [], clientChanged: ['omnimux'] }),
      reloadClient: () => ({ reloaded: false, reason: 'cdp-reload-unavailable' }),
    });
    assert.equal(fallbackRes.ok, true);
    assert.equal(fallbackRes.status, 'restarted');
    assert.equal(fallbackFake.osascriptCalls().length, 1);

    // 4. force bypasses skip decision.
    const forceFake = probe({ pids: ['4242'] });
    const forceRes = restartDesktopApp('dev', {
      run: forceFake.run,
      sleep: forceFake.sleep,
      launch: forceFake.launch,
      waitMs: 0,
      launchWaitMs: 0,
      devHome,
      force: true,
      evaluateRestartNeed: () => { throw new Error('force must bypass evaluateRestartNeed'); },
    });
    assert.equal(forceRes.ok, true);
    assert.equal(forceRes.status, 'restarted');

    // 5. active runtime lease blocks restart, and inherited lease allows re-entrancy.
    const held = acquireDevRuntimeLease({
      operation: 'cdp-verify',
      owner: 'other-bot',
      devHome,
      ignoreMaterializeLock: true,
    });
    assert.equal(held.acquired, true);
    try {
      const blockedFake = probe({ pids: ['4242'] });
      const blockedRes = restartDesktopApp('dev', {
        run: blockedFake.run,
        sleep: blockedFake.sleep,
        launch: blockedFake.launch,
        devHome,
      });
      assert.equal(blockedRes.ok, false);
      assert.equal(blockedRes.status, 'dev-lease-busy');
      assert.deepEqual(blockedFake.calls, []);

      const inheritedFake = probe({ pids: ['4242'] });
      const inheritedRes = restartDesktopApp('dev', {
        run: inheritedFake.run,
        sleep: inheritedFake.sleep,
        launch: inheritedFake.launch,
        devHome,
        inheritedLeaseId: held.lease.leaseId,
        evaluateRestartNeed: () => ({ action: 'skip', reason: 'up-to-date', hostChanged: [], clientChanged: [] }),
      });
      assert.equal(inheritedRes.ok, true);
      assert.equal(inheritedRes.status, 'up-to-date');
    } finally {
      held.release();
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test('evaluateDevRestartNeed checks full manifest, snapshot dsh-ui-kit mtime, and unhealthy flags even on scoped restart', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'app-restart-scoped-'));
  try {
    const devHome = join(scratch, '.omnimux-dev');
    const profileDir = join(devHome, 'profiles', 'omnimux');
    const profilePlugins = join(profileDir, 'node_modules');
    const snapshotPlugins = join(profileDir, '.materialize-snapshots', 'plugins');
    mkdirSync(profilePlugins, { recursive: true });
    mkdirSync(snapshotPlugins, { recursive: true });

    const startEpoch = 1_700_000_000;
    const manifest = {
      status: 'ready',
      hostPhase: 'ready',
      releaseChannel: 'development',
      rendererHealthy: true,
      bootErrorCount: 0,
      pid: 4242,
      profile: 'omnimux',
      processStartEpochSec: startEpoch,
      plugins: [
        { name: 'omnimux', version: '0.1.0', entrySha256: 'host-a', clientSha256: 'client-a', mtimeSec: startEpoch - 10 },
        { name: 'omnimux-assets', version: '0.1.0', entrySha256: 'host-b', clientSha256: 'client-b', mtimeSec: startEpoch - 10 },
      ],
    };
    const diskByKey = new Map([
      ['omnimux', { name: 'omnimux', version: '0.1.0', entrySha256: 'host-a', clientSha256: 'client-a', mtimeSec: startEpoch - 10, hostMtimeSec: startEpoch - 10 }],
      ['omnimux-assets', { name: 'omnimux-assets', version: '0.1.0', entrySha256: 'host-b', clientSha256: 'client-b', mtimeSec: startEpoch - 10, hostMtimeSec: startEpoch - 10 }],
    ]);
    const readProfilePlugins = () => ({ ok: true, missing: false, names: ['omnimux', 'omnimux-assets'] });
    const verifyHealthProcess = () => ({ alive: true });
    const baseOpts = {
      devHome,
      profilePlugins,
      plugins: ['omnimux-assets'],
      mainPid: 4242,
      readHealthManifest: () => ({ status: 'ok', manifest }),
      inspectPlugin: (name, dir) => (dir === snapshotPlugins && name === 'dsh-ui-kit'
        ? diskByKey.get('snapshot:dsh-ui-kit') ?? null
        : diskByKey.get(name) ?? null),
      verifyHealthProcess,
      readProfilePlugins,
    };

    // Unrelated host drift in `omnimux` must still trigger restart during scoped `omnimux-assets` sync.
    diskByKey.set('omnimux', { name: 'omnimux', version: '0.1.0', entrySha256: 'host-a-new', clientSha256: 'client-a', mtimeSec: startEpoch + 10, hostMtimeSec: startEpoch + 10 });
    assert.deepEqual(
      evaluateDevRestartNeed(baseOpts),
      { action: 'restart', reason: 'host-changed', hostChanged: ['omnimux'], clientChanged: [] },
    );

    // Restore omnimux; snapshot dsh-ui-kit mtime drift triggers restart and deduplicates hostChanged.
    diskByKey.set('omnimux', { name: 'omnimux', version: '0.1.0', entrySha256: 'host-a', clientSha256: 'client-a', mtimeSec: startEpoch - 10, hostMtimeSec: startEpoch - 10 });
    diskByKey.set('dsh-ui-kit', { name: 'dsh-ui-kit', mtimeSec: startEpoch + 20 });
    diskByKey.set('snapshot:dsh-ui-kit', { name: 'dsh-ui-kit', mtimeSec: startEpoch + 25 });
    assert.deepEqual(
      evaluateDevRestartNeed(baseOpts),
      { action: 'restart', reason: 'host-changed', hostChanged: ['dsh-ui-kit'], clientChanged: [] },
    );

    diskByKey.delete('dsh-ui-kit');
    diskByKey.delete('snapshot:dsh-ui-kit');

    // Client-only change with null hostMtimeSec fails closed to restart.
    diskByKey.set('omnimux-assets', { name: 'omnimux-assets', version: '0.1.0', entrySha256: 'host-b', clientSha256: 'client-b-new', mtimeSec: startEpoch + 10, hostMtimeSec: null });
    assert.deepEqual(
      evaluateDevRestartNeed(baseOpts),
      { action: 'restart', reason: 'host-changed', hostChanged: ['omnimux-assets'], clientChanged: [] },
    );

    // Unhealthy manifests fail closed to health-unconfirmed.
    diskByKey.set('omnimux-assets', { name: 'omnimux-assets', version: '0.1.0', entrySha256: 'host-b', clientSha256: 'client-b', mtimeSec: startEpoch - 10, hostMtimeSec: startEpoch - 10 });
    for (const badPatch of [
      { rendererHealthy: false },
      { safeMode: true },
      { releaseChannel: 'production' },
      { releaseChannel: '' },
      { bootErrorCount: 'NaN' },
      { bootErrorCount: -1 },
      { bootErrorCount: false },
      { bootErrorCount: '' },
    ]) {
      const badManifest = { ...manifest, ...badPatch };
      assert.deepEqual(
        evaluateDevRestartNeed({ ...baseOpts, readHealthManifest: () => ({ status: 'ok', manifest: badManifest }) }),
        { action: 'restart', reason: 'health-unconfirmed', hostChanged: [], clientChanged: [] },
      );
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
