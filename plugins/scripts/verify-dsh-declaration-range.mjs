#!/usr/bin/env node
/**
 * DSH 宿主兼容声明校验（#3688 宿主兼容半边 / #3737 扫描面加固）。
 *
 * 校验对象是**宿主装配面**，不是本地开发 pin。五条断言：
 *  1. 每个 `@deepseek-ai/dsh-*` peer 容纳新宿主；cordis 容纳新宿主的 cordis、
 *     schemastery 容纳新宿主的 schemastery。三个目标版本从仓库的出货元数据解析：
 *     `dsh-version.json`（`dsh.runtimePackageVersion`）与
 *     `app/dsh-desktop-next/package.json`（cordis / schemastery 声明）；没有这些元数据的
 *     合成夹具回落到常量 `0.2.1-rc.3` / `4.0.5` / `3.18.5`。这样升级 RC 时门禁自动跟随，
 *     不会因为常量没改就把「新宿主装不进去」放过去。
 *  2. **不得收窄**：已有兼容承诺的 dsh-* peer 仍须容纳至少一个旧世代代表版本（见 OLD_GENERATION_PROBES）。
 *     新增的内测 Bots 仅支持当前桌面宿主，三个明确登记的 peer 可使用当前宿主的精确版本。
 *  3. `REMOVED_PACKAGES`（底座已整体删除的包）不得再出现在四处：`dsh.client.inject`、
 *     各插件 `scripts/build-client.mjs` 的 esbuild external、包的依赖声明
 *     （dependencies / devDependencies / peerDependencies）、以及 `src/` 里的源码与类型导入。
 *     #3737 之前只扫前两处，`plugins/omnimux-viewer` 的 devDependency 与类型导入正是从这里漏过去的。
 *  4. 预发布陷阱本身：单分支 `>=0.1.5-rc.3 <0.3.0-0` 必须判为不满足 `0.2.1-rc.3`
 *     （npm/pnpm 解析范围不开 `includePrerelease`，预发布只在范围内存在同
 *     `major.minor.patch` 且自身带预发布标签的比较符时才被满足）。
 *  5. 默认使用 `dsh-version.json` 选择的 vendored runtime 清单，校验清单的版本、
 *     提交与扫描到的 DSH 包。无出货元数据的合成夹具可传入独立清单。
 *  6. 插件通过 peer 声明宿主包，并兼容桌面提供的 React 和 React DOM。
 *
 * 退出码非零即失败；由 `pnpm test:gates` 与 CI quality-gate 调用。
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, resolve, extname, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import semver from 'semver'
import { readPluginTiers } from '../../app/scripts/plugin-tiers.mjs'

/**
 * 合成夹具（临时目录、只有 plugins/ 与 packages/）没有出货元数据，用这一代宿主做回落。
 * 真实仓库永远带 `dsh-version.json`，因此回落只在夹具里生效。
 */
const FALLBACK_TARGETS = Object.freeze({ host: '0.2.1-rc.3', cordis: '4.0.5', schemastery: '3.18.5', react: '18.3.1', reactDom: '18.3.1' })

/** 取声明里的最低版本：`"4.1.0"`、`"^3.19.0"` 都归一成一个可比版本。 */
function declaredVersion(range) {
  if (typeof range !== 'string') return null
  const minimum = semver.minVersion(range)
  return minimum === null ? null : minimum.version
}

/**
 * 从仓库出货元数据解析本次要校验的宿主代际。
 * 读不到就逐项回落并在 `notes` 里说明原因，绝不静默用旧代际通过。
 * @returns {{ host: string, cordis: string, schemastery: string, source: 'pinned' | 'fallback', notes: string[] }}
 */
export function resolveTargets(root) {
  const notes = []
  // 扫描根是本目录（`plugins/`）；出货元数据在仓库根，因此两处都看。
  const metaRoot = [root, resolve(root, '..')].find((dir) => existsSync(join(dir, 'dsh-version.json'))
    || existsSync(join(dir, 'app', 'dsh-desktop-next', 'package.json'))) ?? root
  const host = (() => {
    const file = join(metaRoot, 'dsh-version.json')
    if (!existsSync(file)) { notes.push('dsh-version.json 缺失'); return null }
    try {
      const json = JSON.parse(readFileSync(file, 'utf8'))
      const value = json?.dsh?.runtimePackageVersion ?? json?.dsh?.sourceVersion
      if (typeof value === 'string' && semver.valid(value) !== null) return json.dsh
      notes.push(`dsh-version.json 的 dsh.runtimePackageVersion 不是精确版本：${String(value)}`)
      return null
    } catch (error) {
      notes.push(`dsh-version.json 无法解析：${error.message}`)
      return null
    }
  })()
  const desktop = (() => {
    const file = join(metaRoot, 'app', 'dsh-desktop-next', 'package.json')
    if (!existsSync(file)) { notes.push('app/dsh-desktop-next/package.json 缺失'); return null }
    try {
      return JSON.parse(readFileSync(file, 'utf8'))
    } catch (error) {
      notes.push(`app/dsh-desktop-next/package.json 无法解析：${error.message}`)
      return null
    }
  })()
  const fromDesktop = (name, optional = false) => {
    if (!desktop) return null
    for (const field of DEPENDENCY_FIELDS) {
      const range = desktop[field]?.[name]
      const version = declaredVersion(range)
      if (version !== null) return version
    }
    if (!optional) notes.push(`app/dsh-desktop-next/package.json 未声明 ${name}`)
    return null
  }
  const targets = {
    host: host?.runtimePackageVersion ?? host?.sourceVersion ?? FALLBACK_TARGETS.host,
    cordis: fromDesktop('@deepseek-ai/cordis') ?? FALLBACK_TARGETS.cordis,
    schemastery: fromDesktop('@deepseek-ai/schemastery') ?? FALLBACK_TARGETS.schemastery,
    react: fromDesktop('react', true) ?? FALLBACK_TARGETS.react,
    reactDom: fromDesktop('react-dom', true) ?? FALLBACK_TARGETS.reactDom,
  }
  const manifestPath = typeof host?.runtimeSource === 'string' ? resolve(metaRoot, 'app', host.runtimeSource) : null
  const pinned = host !== null && targets.cordis !== FALLBACK_TARGETS.cordis && targets.schemastery !== FALLBACK_TARGETS.schemastery
  return { ...targets, source: pinned ? 'pinned' : 'fallback', notes, manifestPath, commit: host?.commit, sourceVersion: host?.sourceVersion }
}

/** 底座已整体删除的包。新增删除项时在此登记（`since` 记录出处）。 */
export const REMOVED_PACKAGES = [
  { name: '@deepseek-ai/dsh-client-runtime', since: '0.2.1-rc.3' },
  { name: '@deepseek-ai/dsh-tool-executor-native', since: '0.3.0-alpha.1' },
  { name: '@deepseek-ai/dsh-tool-executor-ptc', since: '0.3.0-alpha.1' },
]

/** 旧世代代表版本：任一被容纳即说明旧宿主没被踢出范围。 */
const OLD_GENERATION_PROBES = [
  '0.1.0', '0.1.1', '0.1.5', '0.2.0',
  '0.1.0-rc.8', '0.1.1-rc.2', '0.1.2-rc.1', '0.1.5-rc.3',
  '0.2.3-alpha.2',
]

// Bots 是新增的显式启用内测包，没有旧宿主兼容承诺。DSH 装载时检查宿主版本，侧栏适配器还核对发行版本和提交。
const BOTS_PINNED_PEERS = new Set([
  '@deepseek-ai/dsh-client-ui-primitives',
  '@deepseek-ai/dsh-storage-domain',
  '@deepseek-ai/dsh-tools',
])

const SOURCE_EXTENSIONS = new Set(['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs'])
const DEPENDENCY_FIELDS = ['dependencies', 'optionalDependencies', 'devDependencies', 'peerDependencies']
const isDshPackage = name => name === '@deepseek-ai/dsh' || name.startsWith('@deepseek-ai/dsh-')

function packageFiles(root) {
  const files = []
  for (const dir of ['plugins', 'packages']) {
    const base = join(root, dir)
    if (!existsSync(base)) continue
    for (const name of readdirSync(base)) {
      const file = join(base, name, 'package.json')
      if (existsSync(file)) files.push(file)
    }
  }
  return files
}

function sourceFiles(root) {
  const files = []
  for (const dir of ['plugins', 'packages']) {
    const base = join(root, dir)
    if (!existsSync(base)) continue
    for (const name of readdirSync(base)) {
      for (const sub of ['src', 'tests', 'scripts']) {
        const target = join(base, name, sub)
        if (!existsSync(target)) continue
        for (const entry of readdirSync(target, { recursive: true })) {
          if (entry.split(sep).some(part => part.startsWith('.'))) continue
          const file = join(target, entry)
          if (!SOURCE_EXTENSIONS.has(extname(file))) continue
          if (!statSync(file).isFile()) continue
          files.push(file)
        }
      }
    }
  }
  return files
}

/** 去掉行注释与块注释；只用于「名字是否被引用」的判定，不改写文件。 */
function stripComments(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1 ')
}

/** 客户端构建脚本：`plugins/*` 与 `packages/*` 都要覆盖，缺目录不抛错。 */
function buildClientFiles(root) {
  const files = []
  for (const dir of ['plugins', 'packages']) {
    const base = join(root, dir)
    if (!existsSync(base)) continue
    for (const name of readdirSync(base)) {
      const file = join(base, name, 'scripts', 'build-client.mjs')
      if (existsSync(file)) files.push(file)
    }
  }
  return files
}

function readManifestPackages(manifestPath, targets) {
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  if (targets.commit && manifest.commit !== targets.commit) throw new Error(`commit ${manifest.commit} != ${targets.commit}`)
  if (targets.sourceVersion && manifest.version !== targets.sourceVersion) {
    throw new Error(`version ${manifest.version} != ${targets.sourceVersion}`)
  }
  if (!Array.isArray(manifest.packages) || !manifest.packages.length || manifest.packages.some(pkg => typeof pkg?.name !== 'string')) {
    throw new Error('packages 清单缺失或无效')
  }
  return new Set(manifest.packages.map(pkg => pkg.name))
}

/**
 * 收集校验失败项。
 * @param {string} root 插件工作区根目录。
 * @param {{ manifestPath?: string | null, targets?: { host: string, cordis: string, schemastery: string } }} [options]
 *   可选的底座清单路径与宿主代际覆盖（测试夹具用；缺省从仓库元数据解析）。
 * @returns {{ failures: string[], peersChecked: number, pinnedBotsPeers: number, injectChecked: number, referencedNames: Set<string>, manifestStatus: string, manifestMissing: string[], targets: object }}
 */
export function collectFailures(root, options = {}) {
  const targets = options.targets ?? resolveTargets(root)
  const failures = []
  let peersChecked = 0
  let pinnedBotsPeers = 0
  let injectChecked = 0
  const referencedNames = new Set()
  const removedNames = REMOVED_PACKAGES.map((entry) => entry.name)
  const botsManifestPath = join(root, 'plugins', 'omnimux-bots', 'package.json')
  const tiersPath = resolve(root, '..', 'app', 'config', 'plugin-tiers.json')

  for (const file of packageFiles(root)) {
    const pkg = JSON.parse(readFileSync(file, 'utf8'))
    const rel = file.replace(`${root}/`, '')
    const engines = pkg.engines
    const tiers = existsSync(tiersPath) ? readPluginTiers(tiersPath) : null
    // Bots is a non-npm private desktop-bundled beta package pinned to the current desktop host.
    const pinnedInternalBots = file === botsManifestPath
      && pkg.name === 'omnimux-bots'
      && pkg.private === true
      && targets.source === 'pinned'
      // When present, engines.dsh takes precedence over the peer ranges at load time.
      && (engines === undefined || (
        engines !== null && typeof engines === 'object' && !Array.isArray(engines)
        && (engines.dsh === undefined || engines.dsh === targets.host)
      ))
      && tiers !== null
      && (tiers.beta.includes(pkg.name) || tiers.alpha.includes(pkg.name))

    for (const [name, range] of Object.entries(pkg.peerDependencies ?? {})) {
      let target = null
      if (isDshPackage(name)) target = targets.host
      else if (name === '@deepseek-ai/cordis') target = targets.cordis
      else if (name === '@deepseek-ai/schemastery') target = targets.schemastery
      else if (name === 'react') target = targets.react
      else if (name === 'react-dom') target = targets.reactDom
      if (!target) continue
      peersChecked += 1
      if (!semver.satisfies(target, range)) {
        failures.push(`${rel} peerDependencies ${name} ${range} 不满足新宿主 ${target}`)
      }
      if (pinnedInternalBots && BOTS_PINNED_PEERS.has(name) && range === targets.host) {
        pinnedBotsPeers += 1
      } else if (name.startsWith('@deepseek-ai/dsh-') && !OLD_GENERATION_PROBES.some(v => semver.satisfies(v, range))) {
        failures.push(`${rel} peerDependencies ${name} ${range} 收窄了旧世代：不容纳任何代表版本 ${OLD_GENERATION_PROBES.join(' / ')}`)
      }
    }

    const inject = pkg.dsh?.client?.inject
    if (Array.isArray(inject)) {
      injectChecked += 1
      for (const name of inject) {
        if (name.startsWith('@deepseek-ai/')) referencedNames.add(name)
        if (removedNames.includes(name)) {
          const entry = REMOVED_PACKAGES.find((candidate) => candidate.name === name)
          failures.push(`${rel} dsh.client.inject 仍指向 ${entry.since} 已删除的 ${name}`)
        }
      }
    }

    // #3737：依赖声明面（dependencies / devDependencies / peerDependencies）同样不得引用已删包。
    for (const field of DEPENDENCY_FIELDS) {
      for (const name of Object.keys(pkg[field] ?? {})) {
        if (isDshPackage(name)) referencedNames.add(name)
        if ((field === 'dependencies' || field === 'optionalDependencies') && name.startsWith('@deepseek-ai/')) {
          failures.push(`${rel} ${field} 直接安装宿主包 ${name}；请通过 peerDependencies 声明`)
        }
        if (removedNames.includes(name)) {
          const entry = REMOVED_PACKAGES.find((candidate) => candidate.name === name)
          failures.push(`${rel} ${field} 仍指向 ${entry.since} 已删除的 ${name}`)
        }
      }
    }
  }

  const externalFiles = new Set(buildClientFiles(root).map((file) => resolve(file)))
  for (const file of buildClientFiles(root)) {
    const text = stripComments(readFileSync(file, 'utf8'))
    const rel = file.replace(`${root}/`, '')
    for (const entry of REMOVED_PACKAGES) {
      if (text.includes(`'${entry.name}'`) || text.includes(`"${entry.name}"`)) {
        failures.push(`${rel} esbuild external 仍包含 ${entry.since} 已删除的 ${entry.name}`)
      }
    }
    // 外部名同样进底座清单差集（客户端装配面之一）。
    for (const match of text.matchAll(/['"](@deepseek-ai\/dsh-[a-z0-9-]+)(?:\/[a-z0-9-]+)*['"]/g)) {
      referencedNames.add(match[1])
    }
  }

  // #3737：源码与类型导入面（viewer 的 `import type { ToolCallBlock } from '…/client'` 属此类）。
  for (const file of sourceFiles(root)) {
    // build-client.mjs 的外部名由上面那条专用检查负责，别把同一处引用报两遍。
    if (externalFiles.has(resolve(file))) continue
    // 注释里提到旧包名（例如「官方 X 发现服务」这类说明）不算引用，
    // 否则真问题会被说明性文字淹掉。
    const text = stripComments(readFileSync(file, 'utf8'))
    const rel = file.replace(`${root}/`, '')
    for (const entry of REMOVED_PACKAGES) {
      if (text.includes(entry.name)) {
        failures.push(`${rel} 源码仍引用 ${entry.since} 已删除的 ${entry.name}`)
        referencedNames.add(entry.name)
      }
    }
    for (const match of text.matchAll(/['"](@deepseek-ai\/dsh-[a-z0-9-]+)(?:\/[a-z0-9-]+)*['"]/g)) {
      referencedNames.add(match[1])
    }
  }

  let manifestStatus = 'skipped'
  let manifestMissing = []
  let manifestChecked = 0
  const manifestPath = options.manifestPath ?? process.env.OMNIMUX_VENDOR_MANIFEST ?? targets.manifestPath
  if (manifestPath && existsSync(manifestPath)) {
    try {
      const provided = readManifestPackages(manifestPath, targets)
      // 非 DSH 工具链包（Cordis、Schemastery 等）由宿主依赖另行引入。
      const inScope = [...referencedNames].filter(isDshPackage)
      manifestMissing = inScope.filter(name => !provided.has(name)).sort()
      for (const name of manifestMissing) {
        failures.push(`引用名 ${name} 不在底座清单 ${manifestPath} 中（该底座未提供此包）`)
      }
      manifestChecked = inScope.length
      manifestStatus = 'checked'
    } catch (error) {
      manifestStatus = 'invalid'
      failures.push(`底座清单 ${manifestPath} 无效：${error.message}`)
    }
  } else if (manifestPath) {
    manifestStatus = 'missing'
    failures.push(`底座清单缺失：${manifestPath}`)
  }

  // 固定同区间的预发布样例，避免目标版本落在区间外时失去判别力，
  // 否则本校验赖以成立的前提（npm 不开 includePrerelease）已经不成立。
  if (semver.satisfies('0.2.1-rc.3', '>=0.1.5-rc.3 <0.3.0-0')) {
    failures.push('semver 语义异常：单分支范围意外容纳了 0.2.1-rc.3，本校验的前提不再成立')
  }

  if (peersChecked === 0 || injectChecked === 0) {
    failures.push(`校验范围可疑：peer=${peersChecked}、inject=${injectChecked}`)
  }

  return { failures, peersChecked, pinnedBotsPeers, injectChecked, referencedNames, manifestStatus, manifestMissing, manifestChecked, targets }
}

function main() {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const result = collectFailures(repoRoot)
  console.log(`宿主代际：dsh ${result.targets.host} / cordis ${result.targets.cordis} / schemastery ${result.targets.schemastery}（${result.targets.source === 'pinned' ? '来自 dsh-version.json + dsh-desktop-next/package.json' : '夹具回落常量'}）`)
  for (const note of result.targets.notes ?? []) console.log(`  · 回落原因：${note}`)

  if (result.manifestStatus === 'skipped') {
    console.log('⏭ 底座清单差集未运行：未设置 OMNIMUX_VENDOR_MANIFEST（只跑已删包登记表与静态扫描面）')
  } else if (result.manifestStatus === 'missing' || result.manifestStatus === 'invalid') {
    console.log('⚠️ 底座清单差集未运行（见下方失败项）')
  } else if (result.manifestMissing.length > 0) {
    console.log(`⚠️ 底座清单差集已运行：${result.manifestChecked} 个 dsh-* 引用名中 ${result.manifestMissing.length} 个不在清单内（见下方失败项）`)
  } else if (result.manifestChecked === 0) {
    console.log('⚠️ 底座清单差集已运行，但一个 dsh-* 引用名都没收集到——检查收集面是否失效')
  } else {
    console.log(`✅ 底座清单差集已运行：${result.manifestChecked} 个 dsh-* 引用名全部在清单内`)
  }

  if (result.failures.length > 0) {
    console.error(`❌ DSH 宿主兼容声明校验失败（peer ${result.peersChecked} 条 / inject ${result.injectChecked} 个）：`)
    for (const line of result.failures) console.error(`  - ${line}`)
    process.exit(1)
  }

  console.log(`✅ DSH 宿主兼容声明校验通过（peer ${result.peersChecked} 条容纳当前宿主，其中 Bots ${result.pinnedBotsPeers} 条使用当前 DSH 精确版本；其余 dsh-* peer 保留旧世代兼容范围；已删包登记 ${REMOVED_PACKAGES.length} 项在 inject / external / 依赖声明 / 源码四处均无残留；底座清单差集 ${result.manifestStatus}）`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
