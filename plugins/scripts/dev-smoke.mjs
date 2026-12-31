#!/usr/bin/env node
/**
 * scripts/dev-smoke.mjs
 *
 * 物化后开发版冒烟：
 * - 默认无 CDP 模式（health-manifest）：只读校验桌面壳落盘的 runtime-health.json，
 *   验证文件完整性、OS 进程存活与 lstart 防 PID 复用、Host/渲染首帧就绪、
 *   以及物化插件 SHA-256 / mtime 与运行中进程的一致性；零调试端口连接。
 * - 可选传统 CDP 模式（--cdp，或注入 probeCdp 的历史单测桩）。
 *
 * 用法：
 *   node scripts/dev-smoke.mjs                      # 默认校验 ~/.omnimux-dev/runtime-health.json
 *   node scripts/dev-smoke.mjs --plugins omnimux,omnimux-bots
 *   node scripts/dev-smoke.mjs --health-file /path/runtime-health.json --profile-plugins /path/node_modules
 *   node scripts/dev-smoke.mjs --cdp                # 显式启用传统 CDP 探测
 *
 * 退出码：0=PASS / 1=FAIL / 0 且 needsRestart=true=待人工重启 / 2=BLOCKED
 */
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { isDesktopMainProcessCommand } from './dev-launch-env.mjs';
import { inspectDevRuntimeLease } from './dev-runtime-lease.mjs';

const sourceRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function resolveDefaultEvidenceRoot(pkgRoot = sourceRoot) {
  const parent = dirname(pkgRoot);
  if (basename(pkgRoot) === 'plugins' && existsSync(join(parent, '.git'))) {
    return parent;
  }
  return pkgRoot;
}

const defaultEvidenceRoot = resolveDefaultEvidenceRoot(sourceRoot);
const CDP_PORT = Number(process.env.OMNIMUX_CDP_PORT || process.env.OMNIMUX_DEV_CDP_PORT || 9229);
const DEV_PAGE_PORT = 45120;
const DEV_MAIN_BUNDLE = '/Applications/OmniMux Dev.app/Contents/MacOS/OmniMux';
const PROD_MAIN_BUNDLE = '/Applications/OmniMux.app';
const DEFAULT_DEV_HOME = join(homedir(), '.omnimux-dev');
const DEFAULT_HEALTH_FILE = join(DEFAULT_DEV_HOME, 'runtime-health.json');
const DEV_PROFILE_PLUGINS = join(DEFAULT_DEV_HOME, 'profiles', 'omnimux', 'node_modules');

const MAX_MANIFEST_BYTES = 1024 * 1024;
const MAX_PLUGIN_FILE_BYTES = 16 * 1024 * 1024;
const MAX_PLUGIN_JSON_BYTES = 256 * 1024;
const MAX_MTIME_SCAN_FILES = 2000;
const SAFE_PLUGIN_NAME = /^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/iu;
const SAFE_PROFILE_NAME = /^[a-z0-9._-]+$/iu;
const HOST_ENTRY_CANDIDATES = ['src/index.js', 'lib/index.js', 'dist/index.js'];
const CLIENT_ENTRY_CANDIDATES = ['lib/client.js', 'dist/client.js'];
const MTIME_SCAN_DIRS = ['src', 'lib', 'dist'];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function hasUnsafePathToken(value) {
  return !value || value.includes('..') || value.includes('\\') || isAbsolute(value);
}

function isWithinDirectory(rootDir, candidatePath) {
  const rel = relative(rootDir, candidatePath);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel) && !rel.split(sep).includes('..');
}

function safeRegularFileInside(rootDir, relPath, maxBytes, io) {
  const cleanRel = String(relPath ?? '').replace(/^\.\//u, '').trim();
  if (hasUnsafePathToken(cleanRel)) return null;
  const resolved = resolve(rootDir, cleanRel);
  if (!isWithinDirectory(rootDir, resolved)) return null;
  try {
    const info = io.lstatSync(resolved);
    if (!info.isFile() || info.isSymbolicLink() || info.size > maxBytes) return null;
    return { path: resolved, size: info.size, mtimeMs: info.mtimeMs };
  } catch {
    return null;
  }
}

/** 安全读取并校验 runtime-health.json（拒绝符号链接与超限文件）。 */
export function readRuntimeHealthManifest(
  healthFile = DEFAULT_HEALTH_FILE,
  io = { lstatSync, readFileSync },
) {
  let info;
  try {
    info = io.lstatSync(healthFile);
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      return { status: 'missing', error: `运行态健康清单不存在: ${basename(healthFile)}` };
    }
    return { status: 'invalid', error: error?.message || String(error) };
  }
  if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_MANIFEST_BYTES) {
    return { status: 'invalid', error: 'runtime-health.json 必须是小于 1MB 的普通非链接文件' };
  }
  let parsed;
  try {
    parsed = JSON.parse(io.readFileSync(healthFile, 'utf8'));
  } catch (error) {
    return { status: 'invalid', error: `runtime-health.json JSON 解析失败: ${error?.message || String(error)}` };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { status: 'invalid', error: 'runtime-health.json 根节点必须是对象' };
  }
  if (
    parsed.schemaVersion !== 1
    || !Number.isInteger(parsed.pid)
    || parsed.pid <= 0
    || typeof parsed.status !== 'string'
    || !Number.isFinite(parsed.processStartEpochSec)
    || parsed.processStartEpochSec < 0
  ) {
    return { status: 'invalid', error: 'runtime-health.json schemaVersion/pid/processStartEpochSec/status 字段不合法' };
  }
  return { status: 'ok', manifest: parsed };
}

/** 采集目标 Profile 内已物化插件的版本、SHA-256 指纹与最新文件 mtime。 */
export function inspectMaterializedPlugin(
  plugin,
  profilePlugins = DEV_PROFILE_PLUGINS,
  io = { lstatSync, statSync, readdirSync, readFileSync, realpathSync },
) {
  if (
    typeof plugin !== 'string'
    || !SAFE_PLUGIN_NAME.test(plugin)
    || plugin.includes('..')
    || plugin.includes('\\')
    || plugin.split('/').some((seg) => !seg || seg === '.' || seg === '..')
  ) {
    return null;
  }
  const pkgLinkPath = join(profilePlugins, ...plugin.split('/'));
  let realPkgDir;
  try {
    realPkgDir = io.realpathSync ? io.realpathSync(pkgLinkPath) : pkgLinkPath;
    if (!io.statSync(realPkgDir).isDirectory()) return null;
  } catch {
    return null;
  }

  const pkgFile = safeRegularFileInside(realPkgDir, 'package.json', MAX_PLUGIN_JSON_BYTES, io);
  if (!pkgFile) return null;
  let pkg = {};
  try {
    const candidate = JSON.parse(io.readFileSync(pkgFile.path, 'utf8'));
    if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) pkg = candidate;
  } catch {
    return null;
  }

  const version = typeof pkg.version === 'string' && pkg.version.trim() ? pkg.version.trim() : null;
  const declaredMain = typeof pkg.main === 'string' ? pkg.main.replace(/^\.\//u, '').trim() : '';
  const entry = (declaredMain && safeRegularFileInside(realPkgDir, declaredMain, MAX_PLUGIN_FILE_BYTES, io) ? declaredMain : null)
    ?? HOST_ENTRY_CANDIDATES.find((candidate) => safeRegularFileInside(realPkgDir, candidate, MAX_PLUGIN_FILE_BYTES, io) !== null)
    ?? null;
  const shaOf = (relPath) => {
    if (!relPath) return null;
    const f = safeRegularFileInside(realPkgDir, relPath, MAX_PLUGIN_FILE_BYTES, io);
    if (!f) return null;
    try {
      return createHash('sha256').update(io.readFileSync(f.path)).digest('hex');
    } catch {
      return null;
    }
  };
  const entrySha256 = shaOf(entry);
  const clientEntry = CLIENT_ENTRY_CANDIDATES.find((candidate) => safeRegularFileInside(realPkgDir, candidate, MAX_PLUGIN_FILE_BYTES, io) !== null) ?? null;
  const clientSha256 = shaOf(clientEntry);
  const clientFullPath = clientEntry ? resolve(realPkgDir, clientEntry) : null;
  const clientMapFullPath = clientFullPath ? `${clientFullPath}.map` : null;

  let newestMs = pkgFile.mtimeMs || 0;
  let newestHostMs = pkgFile.mtimeMs || 0;
  if (entry) {
    const entryFile = safeRegularFileInside(realPkgDir, entry, MAX_PLUGIN_FILE_BYTES, io);
    if (entryFile) {
      if (entryFile.mtimeMs > newestMs) newestMs = entryFile.mtimeMs;
      if (entryFile.mtimeMs > newestHostMs) newestHostMs = entryFile.mtimeMs;
    }
  }
  if (clientEntry) {
    const clientFile = safeRegularFileInside(realPkgDir, clientEntry, MAX_PLUGIN_FILE_BYTES, io);
    if (clientFile && clientFile.mtimeMs > newestMs) newestMs = clientFile.mtimeMs;
  }
  const stack = MTIME_SCAN_DIRS
    .map((dir) => resolve(realPkgDir, dir))
    .filter((dir) => {
      if (!isWithinDirectory(realPkgDir, dir)) return false;
      try {
        const st = io.lstatSync(dir);
        return st.isDirectory() && !st.isSymbolicLink();
      } catch {
        return false;
      }
    });
  let visited = 0;
  while (stack.length > 0 && visited < MAX_MTIME_SCAN_FILES) {
    const current = stack.pop();
    let entries;
    try { entries = io.readdirSync(current, { withFileTypes: true }); } catch { continue; }
    for (const item of entries) {
      if (visited >= MAX_MTIME_SCAN_FILES) break;
      if (item.name.startsWith('.') || item.name === 'node_modules' || item.isSymbolicLink()) continue;
      const full = join(current, item.name);
      if (!isWithinDirectory(realPkgDir, full)) continue;
      if (item.isDirectory()) {
        stack.push(full);
      } else if (item.isFile()) {
        visited += 1;
        try {
          const st = io.lstatSync(full);
          if (st.mtimeMs > newestMs) newestMs = st.mtimeMs;
          const resolvedFull = resolve(full);
          if (resolvedFull !== clientFullPath && resolvedFull !== clientMapFullPath && st.mtimeMs > newestHostMs) {
            newestHostMs = st.mtimeMs;
          }
        } catch { continue; }
      }
    }
  }

  return {
    name: plugin,
    version,
    entry,
    entrySha256,
    clientEntry,
    clientSha256,
    mtimeSec: newestMs > 0 ? Math.floor(newestMs / 1000) : null,
    hostMtimeSec: newestHostMs > 0 ? Math.floor(newestHostMs / 1000) : null,
  };
}

/** 核验清单声明的 PID 是否仍存活、属于 Dev 包且启动时间匹配（防 PID 复用与陈旧清单）。 */
export function verifyHealthProcessLiveness(manifest, opts = {}) {
  const spawnImpl = opts.spawnSync ?? spawnSync;
  const allowAnyProcess = opts.allowAnyProcess ?? false;
  const devBundle = opts.devMainBundle ?? DEV_MAIN_BUNDLE;
  const maxDriftSec = opts.maxClockDriftSec ?? 15;

  const pid = Number(manifest?.pid);
  if (!Number.isInteger(pid) || pid <= 0) {
    return { alive: false, reason: '清单缺少合法 PID', detail: { pid: manifest?.pid ?? null } };
  }

  const cmdRes = spawnImpl('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' });
  const command = String(cmdRes?.stdout || '').trim();
  if ((cmdRes?.status ?? 1) !== 0 || !command) {
    return { alive: false, reason: `Dev 进程 ${pid} 未运行（runtime-health.json 可能为残留状态）`, detail: { pid } };
  }
  if (!allowAnyProcess) {
    if (!isDesktopMainProcessCommand(command, devBundle) || command.includes(PROD_MAIN_BUNDLE)) {
      return {
        alive: false,
        reason: `PID ${pid} 不是运行中的 OmniMux Dev 主进程`,
        detail: { pid, matchesDevBundle: false },
      };
    }
  }

  const lstartRes = spawnImpl('ps', ['-p', String(pid), '-o', 'lstart='], {
    encoding: 'utf8',
    env: { ...process.env, LC_ALL: 'C' },
  });
  const lstartRaw = String(lstartRes?.stdout || '').trim();
  const osStartMs = lstartRaw ? Date.parse(lstartRaw) : Number.NaN;
  const osStartEpochSec = Number.isFinite(osStartMs) ? Math.floor(osStartMs / 1000) : null;
  if (
    osStartEpochSec !== null
    && Number.isFinite(manifest?.processStartEpochSec)
    && Math.abs(osStartEpochSec - manifest.processStartEpochSec) > maxDriftSec
  ) {
    return {
      alive: false,
      reason: `PID ${pid} 进程启动时间与清单不一致（相差 ${Math.abs(osStartEpochSec - manifest.processStartEpochSec)}s），判定为陈旧或 PID 复用`,
      detail: { pid, osStartEpochSec, manifestStartEpochSec: manifest.processStartEpochSec },
    };
  }

  return {
    alive: true,
    reason: `pid ${pid} active`,
    detail: { pid, osStartEpochSec, manifestStartEpochSec: manifest?.processStartEpochSec ?? null },
  };
}

/** @returns {Promise<unknown[] | null>} */
function probeCdpTargets(port = CDP_PORT, io = { get: (u, cb) => http.get(u, cb) }) {
  return new Promise((resolve) => {
    const req = io.get(`http://127.0.0.1:${port}/json`, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => {
        try {
          const parsed = JSON.parse(data);
          resolve(Array.isArray(parsed) ? parsed : null);
        } catch { resolve(null); }
      });
    });
    req.on('error', () => resolve(null));
    req.setTimeout(1500, () => { req.destroy(); resolve(null); });
  });
}

function evaluateInPage(wsUrl, expression, timeoutMs = 5000) {
  return new Promise((resolve) => {
    try {
      const ws = new WebSocket(wsUrl);
      let settled = false;
      const finish = (value) => { if (!settled) { settled = true; clearTimeout(timer); try { ws.close(); } catch {} resolve(value); } };
      const timer = setTimeout(() => finish({ ok: false, kind: 'timeout', error: 'CDP evaluate timed out' }), timeoutMs);
      ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
      ws.onmessage = (event) => {
        try {
          const data = JSON.parse(String(event.data));
          if (data.error) {
            finish({ ok: false, kind: 'protocol', error: `CDP error: ${JSON.stringify(data.error).slice(0, 200)}` });
            return;
          }
          if (data.id === 1) finish({ ok: true, result: data?.result?.result?.value });
        } catch (e) { finish({ ok: false, kind: 'decode', error: e.message }); }
      };
      ws.onerror = (e) => finish({ ok: false, kind: 'transport', error: e?.message || 'WebSocket error' });
      ws.onclose = () => finish({ ok: false, kind: 'transport', error: 'CDP socket closed' });
    } catch (e) { resolve({ ok: false, kind: 'transport', error: e?.message || String(e) }); }
  });
}

function captureScreenshot(wsUrl, timeoutMs = 8000) {
  return new Promise((resolve) => {
    try {
      const ws = new WebSocket(wsUrl);
      let settled = false;
      const finish = (value) => { if (!settled) { settled = true; clearTimeout(timer); try { ws.close(); } catch {} resolve(value); } };
      const timer = setTimeout(() => finish({ ok: false, error: 'screenshot timed out' }), timeoutMs);
      ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Page.captureScreenshot', params: { format: 'png' } }));
      ws.onmessage = (event) => {
        try {
          const data = JSON.parse(String(event.data));
          if (data.id === 1) finish({ ok: true, data: data?.result?.data });
        } catch (e) { finish({ ok: false, error: e.message }); }
      };
      ws.onerror = (e) => finish({ ok: false, error: e?.message || 'WebSocket error' });
    } catch (e) { resolve({ ok: false, error: e?.message || String(e) }); }
  });
}

/** Dev 主进程启动时间（秒）。找不到进程返回 null。 */
function devProcessStartEpochSec(spawnImpl = spawnSync) {
  const out = spawnImpl('pgrep', ['-f', DEV_MAIN_BUNDLE], { encoding: 'utf8' });
  const pid = String(out.stdout || '').split('\n').filter(Boolean)[0];
  if (!pid) return null;
  const ps = spawnImpl('ps', ['-p', pid, '-o', 'lstart='], {
    encoding: 'utf8',
    env: { ...process.env, LC_ALL: 'C' },
  });
  const str = String(ps.stdout || '').trim();
  if (!str) return null;
  const t = Date.parse(str);
  return Number.isNaN(t) ? null : Math.floor(t / 1000);
}

/** 物化目录里插件包内最新文件 mtime（秒，扫源码/清单，深度受限防爆量）。不存在返回 null。 */
function pluginMaterializedMtimeSec(plugin, profilePlugins = DEV_PROFILE_PLUGINS, io = { statSync, readdirSync }) {
  const dir = join(profilePlugins, plugin);
  let newest = 0;
  const stack = [dir];
  let visited = 0;
  while (stack.length && visited < MAX_MTIME_SCAN_FILES) {
    const cur = stack.pop();
    let entries;
    try { entries = io.readdirSync(cur, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const p = join(cur, e.name);
      if (e.isDirectory()) {
        if (!e.name.startsWith('.') && e.name !== 'node_modules') stack.push(p);
      } else {
        visited++;
        try {
          const m = io.statSync(p).mtimeMs;
          if (m > newest) newest = m;
        } catch { continue; }
      }
    }
  }
  return newest ? Math.floor(newest / 1000) : null;
}

export function finiteNonNegative(value, fallback, label = 'value') {
  if (value === undefined || value === null) return fallback;
  if (typeof value === 'string' && value.trim() === '') return fallback;
  const n = Number(value);
  if (Number.isFinite(n) && n >= 0) return n;
  console.warn(`[dev-smoke] 忽略非法 ${label}=${String(value)}，回退 ${fallback}`);
  return fallback;
}

const HEALTH_TIMEOUT_MS = finiteNonNegative(process.env.OMNIMUX_SMOKE_HEALTH_TIMEOUT_MS, 30000, 'OMNIMUX_SMOKE_HEALTH_TIMEOUT_MS');
const HEALTH_POLL_MS = finiteNonNegative(process.env.OMNIMUX_SMOKE_HEALTH_POLL_MS, 250, 'OMNIMUX_SMOKE_HEALTH_POLL_MS');
const PAGE_HEALTH_EXPR = 'JSON.stringify({title:document.title, bodyLen:(document.body?.innerText||\'\').length, readyState:document.readyState})';
const EVALUATE_TIMEOUT_MS = 5000;

export async function waitForPageHealth(evalPage, wsUrl, opts = {}) {
  const timeoutMs = finiteNonNegative(opts.timeoutMs, HEALTH_TIMEOUT_MS, 'timeoutMs');
  const pollMs = finiteNonNegative(opts.pollMs, HEALTH_POLL_MS, 'pollMs');
  const wait = opts.wait ?? sleep;
  const started = Date.now();
  let attempts = 0;
  let last = { title: '', bodyLen: 0, readyState: 'unknown' };
  for (;;) {
    attempts += 1;
    const remainingMs = Math.max(1, timeoutMs - (Date.now() - started));
    const geo = await evalPage(wsUrl, PAGE_HEALTH_EXPR, Math.min(EVALUATE_TIMEOUT_MS, remainingMs));
    if (!geo || geo.ok !== true) {
      const waitedMs = Date.now() - started;
      const kind = (geo && geo.kind) || 'unknown';
      if (kind === 'timeout' && waitedMs < timeoutMs) {
        await wait(pollMs);
        continue;
      }
      return {
        pass: false,
        detail: { ...last, attempts, waitedMs, kind, error: (geo && geo.error) || 'page evaluate failed' },
      };
    }
    try {
      last = JSON.parse(geo.result || '{}');
    } catch {
      return {
        pass: false,
        detail: { attempts, waitedMs: Date.now() - started, kind: 'decode', error: 'page geometry payload is not JSON' },
      };
    }
    const waitedMs = Date.now() - started;
    if (last.readyState === 'complete' && last.bodyLen > 0) {
      return { pass: true, detail: { ...last, attempts, waitedMs } };
    }
    if (waitedMs >= timeoutMs) {
      return {
        pass: false,
        detail: {
          ...last, attempts, waitedMs,
          error: `页面在 ${timeoutMs}ms 内未就绪（readyState=${String(last.readyState)}, bodyLen=${String(last.bodyLen)}）`,
        },
      };
    }
    await wait(pollMs);
  }
}

/** 有界等待运行态健康清单从 starting/host-ready 收敛到 ready。 */
export async function waitForRuntimeHealth(readManifest, healthFile, opts = {}) {
  const timeoutMs = finiteNonNegative(opts.timeoutMs, HEALTH_TIMEOUT_MS, 'timeoutMs');
  const pollMs = finiteNonNegative(opts.pollMs, HEALTH_POLL_MS, 'pollMs');
  const wait = opts.wait ?? sleep;
  const expectedPid = opts.expectedPid;
  const started = Date.now();
  let attempts = 0;
  let lastManifest = opts.initialManifest ?? null;

  for (;;) {
    attempts += 1;
    let current = lastManifest;
    if (attempts > 1 || !current) {
      const readRes = readManifest(healthFile);
      if (readRes.status !== 'ok') {
        return {
          pass: false,
          kind: readRes.status,
          manifest: current,
          detail: { attempts, waitedMs: Date.now() - started, error: readRes.error },
        };
      }
      current = readRes.manifest;
      lastManifest = current;
    }

    if (expectedPid !== undefined && current.pid !== expectedPid) {
      return {
        pass: false,
        kind: 'pid-changed',
        manifest: current,
        detail: { attempts, waitedMs: Date.now() - started, expectedPid, actualPid: current.pid, error: '运行中 PID 已切换' },
      };
    }

    const waitedMs = Date.now() - started;
    if (current.status === 'exiting') {
      return {
        pass: false,
        kind: 'exiting',
        manifest: current,
        detail: { attempts, waitedMs, status: current.status, error: 'Dev 应用正在退出' },
      };
    }
    if (current.safeMode === true) {
      return {
        pass: false,
        kind: 'safe-mode',
        manifest: current,
        detail: { attempts, waitedMs, status: current.status, error: 'Dev 当前处于 Safe Mode，非正常开发版运行态' },
      };
    }
    const errors = Number(current.bootErrorCount ?? 0);
    if (current.status === 'error' || current.recoveryMode === true || current.hostPhase === 'error' || errors > 0) {
      return {
        pass: false,
        kind: 'runtime-error',
        manifest: current,
        detail: {
          attempts,
          waitedMs,
          status: current.status,
          hostPhase: current.hostPhase,
          recoveryMode: Boolean(current.recoveryMode),
          bootErrorCount: errors,
          lastError: current.lastError ?? null,
          error: current.lastError || `运行态健康异常（status=${current.status}, hostPhase=${current.hostPhase}）`,
        },
      };
    }
    if (current.status === 'ready' && current.hostPhase === 'ready' && current.rendererHealthy === true && Boolean(current.firstPaintAt)) {
      return {
        pass: true,
        kind: 'ready',
        manifest: current,
        detail: {
          status: current.status,
          releaseChannel: current.releaseChannel,
          appVersion: current.appVersion,
          dshVersion: current.dshVersion ?? null,
          profile: current.profile,
          hostPhase: current.hostPhase,
          rendererHealthy: current.rendererHealthy,
          firstPaintAt: current.firstPaintAt,
          bootErrorCount: errors,
          attempts,
          waitedMs,
        },
      };
    }
    if (waitedMs >= timeoutMs) {
      return {
        pass: false,
        kind: 'timeout',
        manifest: current,
        detail: {
          attempts,
          waitedMs,
          status: current.status,
          hostPhase: current.hostPhase,
          rendererHealthy: Boolean(current.rendererHealthy),
          error: `运行态健康清单在 ${timeoutMs}ms 内未就绪（status=${current.status}, hostPhase=${current.hostPhase}, rendererHealthy=${String(current.rendererHealthy)}）`,
        },
      };
    }
    await wait(pollMs);
  }
}

function resolveProfilePluginsDir(healthFile, manifest, explicitProfilePlugins, io) {
  if (explicitProfilePlugins) return explicitProfilePlugins;
  const profileName = typeof manifest?.profile === 'string' && SAFE_PROFILE_NAME.test(manifest.profile) ? manifest.profile : null;
  if (profileName) {
    const candidate = join(dirname(healthFile), 'profiles', profileName, 'node_modules');
    if (io.existsSync ? io.existsSync(candidate) : existsSync(candidate)) return candidate;
  }
  return DEV_PROFILE_PLUGINS;
}

export function createDevSmoke(deps = {}) {
  const io = deps.io ?? { statSync, lstatSync, readdirSync, readFileSync, realpathSync, existsSync, mkdirSync, writeFileSync };
  const fetchTargets = deps.probeCdp ?? probeCdpTargets;
  const evalPage = deps.evaluateInPage ?? evaluateInPage;
  const shoot = deps.captureScreenshot ?? captureScreenshot;
  const psStart = deps.devProcessStart ?? devProcessStartEpochSec;
  const mtimeOf = deps.pluginMtime ?? pluginMaterializedMtimeSec;
  const readManifest = deps.readHealthManifest ?? ((filePath) => readRuntimeHealthManifest(filePath, io));
  const verifyProcess = deps.verifyHealthProcess ?? verifyHealthProcessLiveness;
  const inspectPlugin = deps.inspectMaterializedPlugin ?? ((name, dir) => inspectMaterializedPlugin(name, dir, io));
  const uuid = deps.uuid ?? randomUUID;
  const now = deps.now ?? (() => new Date());
  const wait = deps.wait ?? sleep;
  const healthTimeoutMs = deps.healthTimeoutMs ?? HEALTH_TIMEOUT_MS;
  const healthPollMs = deps.healthPollMs ?? HEALTH_POLL_MS;
  const defaultMode = deps.mode ?? (deps.probeCdp !== undefined && deps.readHealthManifest === undefined ? 'cdp' : 'health-manifest');

  return async function runDevSmoke({
    plugins = [],
    evidenceRoot = defaultEvidenceRoot,
    mode = defaultMode,
    healthFile = DEFAULT_HEALTH_FILE,
    profilePlugins,
    allowAnyProcess = false,
  } = {}) {
    const runId = uuid();
    const smokeRoot = join(evidenceRoot, '.workbuddy', 'evidence', 'dev-smoke');
    const evidenceDir = join(smokeRoot, `dev-smoke-${runId}`);
    const reportPath = join(smokeRoot, 'dev-smoke-report.json');
    const report = {
      runId, startedAt: now().toISOString(), completedAt: null,
      probeMode: mode,
      cdpPort: mode === 'cdp' ? CDP_PORT : null,
      healthFile: mode === 'health-manifest' ? healthFile : null,
      pageUrl: null, plugins,
      status: 'failed', needsRestart: false, blockedReason: null,
      assertions: [], screenshot: null, restartHint: null,
    };
    const push = (name, pass, detail) => { report.assertions.push({ name, pass, detail }); return pass; };

    try {
      if (mode === 'cdp') {
        if (!deps.probeCdp) {
          const leaseStatus = inspectDevRuntimeLease();
          const inheritedId = process.env.OMNIMUX_DEV_RUNTIME_LEASE_ID || '';
          const isInheritedSelf = leaseStatus.busy
            && leaseStatus.reason === 'active-lease'
            && Boolean(inheritedId)
            && leaseStatus.owner?.leaseId === inheritedId;
          if (leaseStatus.busy && !isInheritedSelf) {
            report.status = 'blocked';
            report.blockedReason = `共享 Dev 当前忙（${leaseStatus.reason}）：${leaseStatus.detail || ''}`;
            push('runtime-lease', false, report.blockedReason);
            return report;
          }
        }
        const targets = await fetchTargets(CDP_PORT);
        if (!Array.isArray(targets) || targets.length === 0) {
          report.status = 'blocked';
          report.blockedReason = `CDP ${CDP_PORT} 无目标：Dev 应用未运行或调试口未开（不算 PASS，也不误报失败）`;
          push('cdp-targets', false, report.blockedReason);
          return report;
        }
        push('cdp-targets', true, `${targets.length} targets`);
        const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl && String(t.url).includes(`:${DEV_PAGE_PORT}`));
        if (!page) {
          report.status = 'blocked';
          report.blockedReason = 'CDP 有目标但无 :45120 页面';
          push('dev-page', false, report.blockedReason);
          return report;
        }
        report.pageUrl = page.url;

        const health = await waitForPageHealth(evalPage, page.webSocketDebuggerUrl, {
          timeoutMs: healthTimeoutMs, pollMs: healthPollMs, wait,
        });
        push('page-health', health.pass, health.detail);

        const shot = await shoot(page.webSocketDebuggerUrl);
        if (shot.ok && shot.data) {
          const png = Buffer.from(shot.data, 'base64');
          io.mkdirSync(evidenceDir, { recursive: true });
          const shotPath = join(evidenceDir, 'dev-page.png');
          io.writeFileSync(shotPath, png);
          report.screenshot = { path: shotPath, bytes: png.length };
          push('screenshot', png.length > 1000, { bytes: png.length });
        } else {
          push('screenshot', false, shot.error || 'no data');
        }

        const startSec = psStart();
        push('dev-process', startSec !== null, startSec ? `pid lstart ${new Date(startSec * 1000).toISOString()}` : 'Dev 主进程未找到');

        const stale = [];
        for (const plugin of plugins) {
          const mtime = mtimeOf(plugin);
          if (mtime === null) { push(`plugin:${plugin}:materialized`, false, '物化包不存在'); continue; }
          push(`plugin:${plugin}:materialized`, true, { mtime });
          if (startSec !== null && mtime > startSec) stale.push(plugin);
        }
        if (stale.length > 0) {
          report.needsRestart = true;
          report.status = 'needs-restart';
          report.restartHint = `物化版本晚于运行中进程：${stale.join(', ')}。开发版有更新，请退出并重新打开 OmniMux Dev 生效（Agent 不自动重启）。`;
          push('version-freshness', false, report.restartHint);
        } else {
          push('version-freshness', true, plugins.length ? '所有物化插件均早于进程启动' : '未指定插件，跳过版本时差');
        }

        const allPass = report.assertions.every((a) => a.pass);
        if (report.status === 'failed') report.status = allPass ? 'pass' : 'fail';
        if (report.status === 'pass' && report.needsRestart) report.status = 'needs-restart';
        return report;
      }

      // 默认无 CDP 模式（health-manifest）
      const initialRead = readManifest(healthFile);
      if (initialRead.status === 'missing') {
        report.status = 'blocked';
        report.blockedReason = 'Dev 运行态健康清单不存在（runtime-health.json）：Dev 未运行或当前版本尚未升级支持无 CDP 健康清单';
        push('health-manifest', false, report.blockedReason);
        return report;
      }
      if (initialRead.status === 'invalid') {
        report.status = 'fail';
        push('health-manifest', false, initialRead.error);
        return report;
      }
      const initialManifest = initialRead.manifest;
      if (initialManifest.status === 'exiting') {
        report.status = 'blocked';
        report.blockedReason = `Dev 正在退出（status=exiting, pid=${initialManifest.pid}）`;
        push('health-manifest', false, report.blockedReason);
        return report;
      }
      push('health-manifest', true, {
        schemaVersion: initialManifest.schemaVersion,
        releaseChannel: initialManifest.releaseChannel,
        appVersion: initialManifest.appVersion,
        pid: initialManifest.pid,
      });

      const liveness = verifyProcess(initialManifest, { allowAnyProcess });
      if (!liveness.alive) {
        report.status = 'blocked';
        report.blockedReason = liveness.reason;
        push('dev-process', false, liveness.detail);
        return report;
      }
      push('dev-process', true, liveness.detail);

      const readiness = await waitForRuntimeHealth(readManifest, healthFile, {
        initialManifest,
        expectedPid: initialManifest.pid,
        timeoutMs: healthTimeoutMs,
        pollMs: healthPollMs,
        wait,
      });
      push('runtime-health', readiness.pass, readiness.detail);
      const finalManifest = readiness.manifest ?? initialManifest;

      const resolvedPluginsDir = resolveProfilePluginsDir(healthFile, finalManifest, profilePlugins, io);
      const manifestPlugins = new Map(
        (Array.isArray(finalManifest.plugins) ? finalManifest.plugins : [])
          .filter((entry) => entry && typeof entry.name === 'string')
          .map((entry) => [entry.name, entry]),
      );

      let missingPluginCount = 0;
      const stale = [];
      for (const plugin of plugins) {
        const inspected = deps.inspectMaterializedPlugin
          ? inspectPlugin(plugin, resolvedPluginsDir)
          : (deps.pluginMtime ? null : inspectPlugin(plugin, resolvedPluginsDir));
        const fallbackMtime = inspected ? inspected.mtimeSec : (deps.pluginMtime ? mtimeOf(plugin, resolvedPluginsDir) : null);

        if (!inspected && fallbackMtime === null) {
          missingPluginCount += 1;
          push(`plugin:${plugin}:materialized`, false, '物化包不存在');
          continue;
        }
        const mat = inspected ?? { name: plugin, version: null, entrySha256: null, clientSha256: null, mtimeSec: fallbackMtime };
        push(`plugin:${plugin}:materialized`, true, {
          version: mat.version,
          entrySha256: mat.entrySha256,
          clientSha256: mat.clientSha256,
          mtimeSec: mat.mtimeSec,
        });

        const loaded = manifestPlugins.get(plugin);
        const startEpoch = Number.isFinite(finalManifest.processStartEpochSec) ? finalManifest.processStartEpochSec : null;
        if (!loaded) {
          stale.push(`${plugin}(未在运行清单中加载)`);
          continue;
        }
        if ((mat.entrySha256 ?? null) !== (loaded.entrySha256 ?? null)) {
          stale.push(`${plugin}(宿主入口哈希变更)`);
          continue;
        }
        if ((mat.clientSha256 ?? null) !== (loaded.clientSha256 ?? null)) {
          stale.push(`${plugin}(客户端产物哈希变更)`);
          continue;
        }
        if (mat.mtimeSec !== null && startEpoch !== null && mat.mtimeSec > startEpoch) {
          stale.push(`${plugin}(物化时间晚于进程启动)`);
        }
      }

      if (stale.length > 0) {
        report.needsRestart = true;
        report.restartHint = `物化版本与运行中进程不一致：${stale.join(', ')}。请重启 OmniMux Dev 生效。`;
        push('version-freshness', false, report.restartHint);
      } else {
        push('version-freshness', true, plugins.length ? '运行态清单与全部物化插件哈希及启动时间一致' : '未指定插件，跳过版本时差');
      }

      if (!readiness.pass || missingPluginCount > 0) {
        report.status = 'fail';
      } else if (report.needsRestart) {
        report.status = 'needs-restart';
      } else {
        report.status = 'pass';
      }
    } catch (error) {
      report.status = 'fail';
      report.blockedReason = error?.message ?? String(error);
      push('unhandled', false, report.blockedReason);
    } finally {
      report.completedAt = now().toISOString();
      io.mkdirSync(dirname(reportPath), { recursive: true });
      io.writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n');
    }
    return report;
  };
}

export const runDevSmoke = createDevSmoke();

function readCliArg(argv, flag) {
  const eq = argv.find((a) => a.startsWith(`${flag}=`));
  if (eq) return eq.slice(flag.length + 1);
  const idx = argv.indexOf(flag);
  return idx >= 0 ? argv[idx + 1] : undefined;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const pluginsArg = readCliArg(argv, '--plugins');
  const plugins = pluginsArg ? pluginsArg.split(',').map((s) => s.trim()).filter(Boolean) : [];
  const healthFile = readCliArg(argv, '--health-file') ?? DEFAULT_HEALTH_FILE;
  const profilePlugins = readCliArg(argv, '--profile-plugins');
  const evidenceRoot = readCliArg(argv, '--evidence-root') ?? defaultEvidenceRoot;
  const mode = argv.includes('--cdp') ? 'cdp' : 'health-manifest';
  const allowAnyProcess = argv.includes('--allow-any-process');
  const report = await runDevSmoke({ plugins, evidenceRoot, mode, healthFile, profilePlugins, allowAnyProcess });
  const tag = { pass: '✅', 'needs-restart': '⏳', blocked: '🚫', fail: '❌' }[report.status] ?? '❌';
  console.log(`${tag} dev-smoke status=${report.status} mode=${report.probeMode}（${report.assertions.filter((a) => a.pass).length}/${report.assertions.length} 断言通过）`);
  if (report.screenshot) console.log(`   截图: ${report.screenshot.path} (${report.screenshot.bytes}B)`);
  console.log(`   报告: ${join(evidenceRoot, '.workbuddy', 'evidence', 'dev-smoke', 'dev-smoke-report.json')}`);
  if (report.restartHint) console.warn(`   ${report.restartHint}`);
  if (report.blockedReason) console.warn(`   ${report.blockedReason}`);
  process.exitCode = { pass: 0, 'needs-restart': 0, blocked: 2, fail: 1 }[report.status] ?? 1;
}
