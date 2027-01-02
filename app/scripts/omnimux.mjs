#!/usr/bin/env node
/**
 * OmniMux 插件运维主入口（本仓库作日常开发/测试/同步/发布入口）。
 *
 * 产品树默认取本仓 plugins/（与插件同仓；可用 OMNIMUX_PRODUCT_DIR 覆盖）；
 * 本文件只做路径解析与命令转发，Agent / 人类只需在本仓操作。
 *
 * 用法（yarn 包装见 package.json omnimux:*）：
 *   node scripts/omnimux.mjs sync [插件...]
 *   node scripts/omnimux.mjs sync --skip-build omnimux-assets
 *   node scripts/omnimux.mjs doctor
 *   node scripts/omnimux.mjs restart
 *   node scripts/omnimux.mjs profile rebuild --target dev --app /absolute/frozen/OmniMux.app
 *   node scripts/omnimux.mjs profile upgrade-dev --app <frozen-dev.app> --recovery-dir <nas-batch-dir> --dry-run
 *   node scripts/omnimux.mjs path
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, realpathSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { restartDesktopApp } from '../../plugins/scripts/app-restart.mjs'

const forkRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
// `app/scripts` → two levels up is the repository root; the plugin workspace lives in `<repo>/plugins`.
const repoRoot = resolve(forkRoot, '..')
const defaultProduct = join(repoRoot, 'plugins')
const productRoot = process.env.OMNIMUX_PRODUCT_DIR
  ? resolve(process.env.OMNIMUX_PRODUCT_DIR)
  : defaultProduct
const pluginsRoot = process.env.OMNIMUX_PLUGINS_DIR
  ? resolve(process.env.OMNIMUX_PLUGINS_DIR)
  : join(productRoot, 'plugins')

function die(msg) {
  process.stderr.write(`✗ ${msg}\n`)
  process.exit(1)
}

function requireProduct() {
  if (!existsSync(join(productRoot, 'scripts/sync-to-app.sh'))) {
    die(`产品树缺失或不完整: ${productRoot}\n  设置 OMNIMUX_PRODUCT_DIR 指向本仓 plugins 目录（默认 <repo>/plugins）`)
  }
}

function runBash(scriptRel, args) {
  requireProduct()
  const script = join(productRoot, scriptRel)
  const env = {
    ...process.env,
    OMNIMUX_PLUGINS_DIR: pluginsRoot,
  }
  const result = spawnSync('bash', [script, ...args], {
    cwd: productRoot,
    env,
    stdio: 'inherit',
  })
  process.exit(result.status === null ? 1 : result.status)
}

function runProfile(args) {
  const script = join(forkRoot, 'dsh-desktop-next/scripts/rebuild-managed-profile.ts')
  if (args[0] === 'recover-dev' || args[0] === 'accept-dev' || args.includes('--dry-run')) {
    const environment = { ...process.env }
    delete environment.ELECTRON_RUN_AS_NODE
    const result = spawnSync(process.execPath, [script, ...args], { cwd: forkRoot, env: environment, stdio: 'inherit' })
    process.exit(result.status === null ? 1 : result.status)
  }
  const appIndex = args.indexOf('--app')
  const appArgument = appIndex === -1 ? undefined : args[appIndex + 1]
  if (!appArgument) die('profile rebuild 必须显式传入 --app <frozen-candidate.app>')
  const app = realpathSync(resolve(appArgument))
  if (!app.endsWith('.app')) die(`--app 不是 macOS 应用包: ${app}`)
  const executableDir = join(app, 'Contents', 'MacOS')
  const executables = readdirSync(executableDir, { withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => join(executableDir, entry.name))
  if (executables.length !== 1) die(`候选 App 的主可执行文件不唯一: ${executableDir}`)
  const environment = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
  // The NAS verifier compares native tar entries with the physical installation.
  // Electron's Node mode otherwise reports .asar files as virtual directories.
  if (args[0] === 'upgrade-dev') environment.ELECTRON_NO_ASAR = '1'
  const result = spawnSync(executables[0], [script, ...args], {
    cwd: forkRoot,
    env: environment,
    stdio: 'inherit',
  })
  process.exit(result.status === null ? 1 : result.status)
}

function parseWaitSeconds(raw) {
  const text = String(raw ?? '')
  if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(text)) return null
  const value = Number(text)
  if (!Number.isFinite(value) || !Number.isFinite(value * 1000) || value < 0) return null
  return value
}

function restartApp(args = []) {
  const target = args[0] && !args[0].startsWith('-') ? args[0] : 'prod'
  const extra = args[0] && !args[0].startsWith('-') ? args.slice(1) : args
  let waitSeconds = 0
  let force = false
  let plugins = []
  if (process.env.OMNIMUX_LOCK_WAIT_SECONDS) {
    const envWait = parseWaitSeconds(process.env.OMNIMUX_LOCK_WAIT_SECONDS)
    if (envWait === null) die(`OMNIMUX_LOCK_WAIT_SECONDS 无效: ${process.env.OMNIMUX_LOCK_WAIT_SECONDS}`)
    waitSeconds = envWait
  }
  for (let i = 0; i < extra.length; i += 1) {
    const token = extra[i]
    if (token === '--no-wait') {
      waitSeconds = 0
    } else if (token === '--force') {
      force = true
    } else if (token === '--plugins') {
      const next = extra[i + 1]
      if (!next || next.startsWith('-')) die('--plugins 缺少逗号分隔的插件列表')
      plugins = next.split(',').map((item) => item.trim()).filter(Boolean)
      i += 1
    } else if (token.startsWith('--plugins=')) {
      plugins = token.slice('--plugins='.length).split(',').map((item) => item.trim()).filter(Boolean)
    } else if (token === '--wait') {
      const next = extra[i + 1]
      if (next !== undefined && !next.startsWith('-')) {
        const parsed = parseWaitSeconds(next)
        if (parsed === null) die(`--wait 秒数无效: ${next}`)
        waitSeconds = parsed
        i += 1
      } else {
        waitSeconds = 900
      }
    } else if (token.startsWith('--wait=')) {
      const parsed = parseWaitSeconds(token.slice('--wait='.length))
      if (parsed === null) die(`--wait 秒数无效: ${token}`)
      waitSeconds = parsed
    } else {
      die(`未知 restart 参数: ${token}`)
    }
  }

  if (target === 'prod' && (process.env.DSH_AGENT_SESSION || process.env.AGENT_ROLE || process.env.CI)) {
    die('Agent / 非交互式进程禁止强杀生产桌面应用 (/Applications/OmniMux.app)！生产应用重启由用户自主掌控。如需测试请使用: yarn omnimux:restart dev')
  }

  if (target === 'dev') {
    const pollMsRaw = Number(process.env.OMNIMUX_LOCK_POLL_MS || '1000')
    const pollMs = Number.isFinite(pollMsRaw) && pollMsRaw > 0 ? Math.max(10, Math.min(pollMsRaw, 5000)) : 1000
    const result = restartDesktopApp('dev', {
      waitLockMs: waitSeconds * 1000,
      waitLockPollMs: pollMs,
      force,
      plugins,
    })
    if (!result.ok) {
      die(`重启 OmniMux Dev 失败 (${result.status})：${result.detail || '未知原因'}`)
    }
    if (result.status === 'up-to-date') {
      process.stdout.write(`✓ OmniMux Dev 指纹已最新，跳过重启 (PID ${result.pid})\n`)
    } else if (result.status === 'reloaded') {
      process.stdout.write(`✓ OmniMux Dev 仅前端变更，已无损刷新页面 (PID ${result.pid})\n`)
    } else if (result.status === 'launched') {
      process.stdout.write(`✓ 已启动 OmniMux Dev 开发版 (PID ${result.pid})\n`)
    } else {
      process.stdout.write(`✓ 已优雅重启 OmniMux Dev 开发版 (PID ${result.pid})\n`)
    }
    return
  }

  spawnSync('pkill', ['-f', '/Applications/OmniMux.app'], { stdio: 'ignore' })
  // give Electron a beat to release locks
  spawnSync('sleep', ['1'], { stdio: 'ignore' })
  const open = spawnSync('open', ['-a', 'OmniMux'], { stdio: 'inherit' })
  if (open.status !== 0) die('open -a OmniMux 失败（确认已安装 /Applications/OmniMux.app）')
  process.stdout.write('✓ 已请求重启 OmniMux 正式版（手动确认窗口是否起来）\n')
}

function printHelp() {
  process.stdout.write(`OmniMux 插件运维入口（fork → 产品树）

产品树: ${productRoot}
插件源: ${pluginsRoot}

命令:
  sync [插件...] [--isolated] [--coalesce] [--wait [秒]] [--no-wait] [--force] [--prod] [--skip-build]
                                  build + 物化进 profile（默认进 ~/.omnimux-dev 开发版，--prod 进生产）
  sync-dev [插件...] [--force] [--no-restart] [--debounce-ms <ms>] [--wait [秒]]
                                  通过防抖合并队列同步共享 Dev 并按指纹条件刷新或重启
  restart [prod|dev] [--wait [秒]] [--no-wait] [--force] [--plugins <csv>]
                                  Dev 默认按指纹条件重启（无变化跳过、仅前端刷新、宿主改才优雅重启）
  doctor                          三层环境合规自检
  profile rebuild --target dev --app <frozen-candidate.app>
                                  从冻结候选 App 全量重建 Dev Profile 依赖图
  profile upgrade-dev --app <frozen-dev.app> --recovery-dir <nas-batch-dir> [--dry-run] [--full-backup]
                                  预检或升级共享 Dev，恢复副本直接归档到 NAS
  profile recover-dev|accept-dev --recovery-dir <nas-batch-dir>
                                  恢复同批次 Dev，或在运行验收后确认切换
  path                            打印产品树 / 插件路径
  release <subcmd> [options]      Agent 本地发布控制面（status/preflight/register/qualify/plan-promote/plan-rollout/plan-stop-bleed/execute-plan）
  prod-reset（yarn omnimux:prod-reset）
                                  清空本机正式版安装（用户场景复测）；默认 dry-run，加 --yes 执行
  dev-reset（yarn omnimux:dev-reset）
                                  重置开发版首次运行状态，使「运行方式」引导再次出现（自动备份）

示例:
  yarn omnimux:sync omnimux-workflow          # 默认同步至 Dev 开发版
  yarn omnimux:sync --prod omnimux-workflow   # 人类明确指令下同步至生产正式版
  yarn omnimux:restart dev
  yarn omnimux:profile rebuild --target dev --app /absolute/path/OmniMux.app
  yarn omnimux:prod-reset            # dry-run：预览将清空的正式版痕迹
  yarn omnimux:prod-reset --yes      # 真正清空正式版（不碰 Dev）
`)
}

const [cmd, ...rest] = process.argv.slice(2)
if (!cmd || cmd === '-h' || cmd === '--help') {
  printHelp()
  process.exit(0)
}

switch (cmd) {
  case 'sync': {
    if (rest.includes('--coalesce')) {
      requireProduct()
      const forwarded = rest.filter((token) => token !== '--coalesce' && token !== '--isolated')
      const queueScript = join(productRoot, 'scripts/dev-sync-queue.mjs')
      const result = spawnSync(process.execPath, [queueScript, ...forwarded], {
        cwd: repoRoot,
        env: process.env,
        stdio: 'inherit',
      })
      process.exit(result.status === null ? 1 : result.status)
    }
    runBash('scripts/sync-to-app.sh', rest)
    break
  }
  case 'sync-dev': {
    requireProduct()
    const queueScript = join(productRoot, 'scripts/dev-sync-queue.mjs')
    const result = spawnSync(process.execPath, [queueScript, ...rest], {
      cwd: repoRoot,
      env: process.env,
      stdio: 'inherit',
    })
    process.exit(result.status === null ? 1 : result.status)
    break
  }
  case 'doctor':
    runBash('scripts/dev-doctor.sh', rest)
    break
  case 'profile':
    runProfile(rest)
    break
  case 'restart':
    restartApp(rest)
    break
  case 'path':
    requireProduct()
    process.stdout.write(`product: ${productRoot}\nplugins: ${pluginsRoot}\nfork:    ${forkRoot}\n`)
    break
  case 'release': {
    const script = join(forkRoot, 'scripts/release-ctl.mjs')
    const result = spawnSync(process.execPath, [script, ...rest], { cwd: repoRoot, env: process.env, stdio: 'inherit' })
    process.exit(result.status === null ? 1 : result.status)
    break
  }
  case 'dev-reset': {
    const script = join(forkRoot, 'scripts/omnimux-dev-reset.sh')
    const result = spawnSync('bash', [script, ...rest], { cwd: forkRoot, env: process.env, stdio: 'inherit' })
    process.exit(result.status === null ? 1 : result.status)
    break
  }
  default:
    die(`未知命令: ${cmd}\n\n跑 yarn omnimux:help 看用法`)
}
