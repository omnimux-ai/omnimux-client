#!/usr/bin/env node
/**
 * scripts/dev-launch-env.mjs
 *
 * Shared launch environment for the Electron desktop apps (Dev / Prod).
 *
 * Agent shells usually run inside an Electron host (DeepSeek Harness and other
 * Electron apps) and therefore carry `ELECTRON_RUN_AS_NODE=1`. `open` inherits
 * the caller environment, so an app launched from such a shell boots as a Node
 * process and exits immediately (observed after #3437 / fixed for the ship path
 * in #3442). Every manual launch path must use the same sanitized environment.
 */
import { spawnSync } from 'node:child_process';

export const DESKTOP_LAUNCH_SANITIZED_VARS = Object.freeze([
  'DSH_HOME',
  'DSH_PROFILE',
  'DSH_PROFILE_DIR',
  'DSH_SESSION_ID',
  'DSH_SHELL',
  'DSH_WEB_URL',
  'DSH_DESKTOP_NEXT_HOME',
  'ELECTRON_RUN_AS_NODE',
]);

/**
 * GUI launch environment: copy the current environment and drop
 * `ELECTRON_RUN_AS_NODE`. Other variables (PATH, DSH_* …) stay untouched, and
 * the input object is never mutated.
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {NodeJS.ProcessEnv}
 */
export function devLaunchEnv(env = process.env) {
  const next = { ...env };
  delete next.ELECTRON_RUN_AS_NODE;
  return next;
}

/**
 * Full desktop restart launch environment: strips `DSH_*` data-directory and
 * session overrides alongside `ELECTRON_RUN_AS_NODE` without mutating input.
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {NodeJS.ProcessEnv}
 */
export function sanitizedDesktopLaunchEnv(env = process.env) {
  const next = { ...env };
  for (const key of DESKTOP_LAUNCH_SANITIZED_VARS) {
    delete next[key];
  }
  return next;
}

/**
 * Launch an app bundle via macOS `open` with the sanitized environment.
 * `spawn` is injectable and may be a spawnSync wrapper returning only
 * `{ status }` (the reload path injects its own runner).
 * @param {string} name  app name accepted by `open -a` (e.g. `OmniMux Dev`)
 * @param {{
 *   spawn?: (command: string, args: string[], options: { stdio: 'inherit' | 'ignore' | 'pipe', env: NodeJS.ProcessEnv }) => { status: number | null },
 *   env?: NodeJS.ProcessEnv,
 *   stdio?: 'inherit' | 'ignore' | 'pipe',
 * }} [options]
 * @returns {{ status: number | null }}
 */
export function launchApp(name, { spawn = spawnSync, env = devLaunchEnv(), stdio = 'inherit' } = {}) {
  return spawn('open', ['-a', name], { stdio, env });
}

const ELECTRON_SUBPROCESS_FLAG_RE = /(?:^|\s)--type=/;
// Exclude option values like --user-data-dir=/tmp/foo.js while matching JS entry paths
// (including paths containing spaces such as `OmniMux Dev.app/.../lib/host.js`).
const NODE_CHILD_SCRIPT_RE = /(?:^|\s)(?!-[a-zA-Z0-9_-]+=)(?:file:\/\/)?\S+\.(?:c|m)?js(?:[?#]\S*)?(?=\s|$)/i;
const NODE_CHILD_FLAG_RE = /(?:^|\s)(?:--expose-internals(?=\s|$)|--require(?:=|\s)|--import(?:=|\s)|--max-http-header-size=|--eval(?:\s|$)|-e(?:\s|$)|--print(?:\s|$)|-p(?:\s|$))/;

/**
 * 判断命令行是否属于 Electron 桌面应用主 GUI 进程。
 * 除 `--type=` 辅助子进程外，同时排除以 `ELECTRON_RUN_AS_NODE=1` 拉起的
 * `host.js`、`plugin-cli.js`、`desktop-cli.js`、`pnpm` 等 Node 子进程
 * （口径对齐 `app/dsh-desktop-next/src/desktop-installer-quit.ts`）。
 * @param {string} command `ps -o command=` 返回的完整命令行
 * @param {string} executablePrefix 主二进制路径或其 `Contents/MacOS/` 目录前缀
 * @returns {boolean}
 */
export function isDesktopMainProcessCommand(command, executablePrefix) {
  const line = String(command || '').trim();
  const prefix = String(executablePrefix || '');
  if (!line || !prefix || !line.startsWith(prefix)) return false;

  let argsText;
  if (prefix.endsWith('/')) {
    const tail = line.slice(prefix.length);
    if (!tail || tail.startsWith('/')) return false;
    const firstSpace = tail.search(/\s/);
    argsText = firstSpace === -1 ? '' : tail.slice(firstSpace);
  } else {
    const rest = line.slice(prefix.length);
    if (rest !== '' && !/^\s/.test(rest)) return false;
    argsText = rest;
  }

  if (ELECTRON_SUBPROCESS_FLAG_RE.test(argsText)) return false;
  if (NODE_CHILD_SCRIPT_RE.test(argsText)) return false;
  if (NODE_CHILD_FLAG_RE.test(argsText)) return false;
  return true;
}
