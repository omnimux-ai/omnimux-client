#!/usr/bin/env node
/**
 * Isolated tarball pack/unpack release smoke verifier.
 *
 * Packs target package(s) into a scratch directory under `os.tmpdir()`, audits
 * the real tarball payload (`requireBuilt: true`), extracts the `.tgz`, verifies
 * physical entrypoints (`main`, `exports`, `dsh.bundle`, `LICENSE`/`NOTICE`, `bin`),
 * runs `node --check` on unpacked JS entrypoints, and exercises any `bin` CLI in
 * an isolated `HOME` without leaking environment sentinels.
 *
 * Usage:
 *   node scripts/release-smoke.mjs [packageName|packageDir] [--root <repoRoot>] [--remote-url <url>]
 *   node scripts/release-smoke.mjs --all [--root <repoRoot>] [--remote-url <url>]
 */

import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  auditPackPayload,
  checkManifest,
  listPublishablePackages,
  normalizePackPath,
  parseNpmPackJson,
} from './release-check.mjs'

const DEFAULT_PACKAGE = 'omnimux'
const SHARED_PACKAGE_DIRS = Object.freeze({
  'dsh-ui-kit': 'plugins/packages/dsh-ui-kit',
})
const PUBLISHABLE_DIR_PATTERN = /^plugins\/(?:plugins|packages)\/[a-z0-9][a-z0-9-]*$/u
const LOCAL_SPECIFIER = /^(?:file|link|portal|workspace):|^\.{1,2}\//
const PUBLISHED_DEPENDENCY_SECTIONS = ['dependencies', 'optionalDependencies', 'peerDependencies']
const JS_EXT_RE = /\.(?:[cm]?js)$/i
const SAFE_BIN_SENTINEL = 'omnimux-smoke-sentinel-value'

function runCmd(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', ...options })
  return {
    status: typeof result.status === 'number' ? result.status : null,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    errorCode: result.error?.code,
  }
}

export function parseSmokeArguments(argv) {
  let target = null
  let all = false
  let repoRoot = null
  let remoteUrl = ''
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--all') {
      all = true
      continue
    }
    if (arg === '--root') {
      const next = argv[i + 1]
      if (!next) throw new Error('--root 缺少目录参数')
      repoRoot = resolve(next)
      i += 1
      continue
    }
    if (arg === '--remote-url') {
      const next = argv[i + 1]
      if (!next) throw new Error('--remote-url 缺少 URL 参数')
      remoteUrl = next
      i += 1
      continue
    }
    if (arg.startsWith('-')) throw new Error(`未知参数：${arg}`)
    if (target !== null) throw new Error(`只接受一个包参数：${target} / ${arg}`)
    target = arg
  }
  if (all && target !== null) throw new Error('--all 不接受包参数')
  if (all) return { mode: 'all', packageDir: null, repoRoot, remoteUrl }

  const raw = target ?? DEFAULT_PACKAGE
  const packageDir = normalizePackPath(
    SHARED_PACKAGE_DIRS[raw] ?? (raw.includes('/') ? raw : `plugins/plugins/${raw}`),
  )
  if (!PUBLISHABLE_DIR_PATTERN.test(packageDir)) {
    throw new Error(`包路径必须是 plugins/plugins/<name> 或 plugins/packages/<name>：${raw}`)
  }
  return { mode: 'single', packageDir, repoRoot, remoteUrl }
}

function collectExportPaths(exportValue) {
  if (typeof exportValue === 'string') return [exportValue]
  if (!exportValue || typeof exportValue !== 'object' || Array.isArray(exportValue)) return []
  const out = []
  for (const key of ['import', 'default', 'node']) {
    if (typeof exportValue[key] === 'string') out.push(exportValue[key])
  }
  return out
}

function collectBundlePatches(bundle) {
  const out = []
  if (!bundle) return out
  const items = Array.isArray(bundle) ? bundle : [bundle]
  for (const item of items) {
    if (typeof item === 'string') {
      out.push(item)
    } else if (item && typeof item === 'object') {
      const patches = Array.isArray(item.patch) ? item.patch : item.patch ? [item.patch] : []
      for (const patch of patches) {
        if (typeof patch === 'string') out.push(patch)
      }
    }
  }
  return out
}

function collectBinPaths(binField) {
  if (typeof binField === 'string') return [binField]
  if (!binField || typeof binField !== 'object' || Array.isArray(binField)) return []
  return Object.values(binField).filter(value => typeof value === 'string')
}

function safeInsidePackage(pkgRoot, relPath) {
  const norm = normalizePackPath(relPath)
  if (!norm || norm.includes('*')) return null
  const abs = resolve(pkgRoot, norm)
  const rootPrefix = pkgRoot.endsWith('/') ? pkgRoot : `${pkgRoot}/`
  if (abs !== pkgRoot && !abs.startsWith(rootPrefix)) {
    return { norm, abs: null, escapes: true }
  }
  return { norm, abs, escapes: false }
}

/**
 * Pack, audit, extract, and syntax-check a single package inside an isolated temp dir.
 * @param {{ packageDir: string, repoRoot: string, remoteUrl?: string }} input
 * @returns {{ ok: boolean, packageDir: string, name?: string, version?: string, tarballSize?: number, fileCount?: number, checkedScripts?: number, problems: string[] }}
 */
export function smokePackage({ packageDir, repoRoot, remoteUrl = '' }) {
  const problems = []
  const packagePath = resolve(repoRoot, packageDir)
  const manifestPath = join(packagePath, 'package.json')
  if (!existsSync(manifestPath)) {
    return { ok: false, packageDir, problems: [`缺少 ${packageDir}/package.json`] }
  }

  let manifest
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  } catch (error) {
    return { ok: false, packageDir, problems: [`无法解析 ${packageDir}/package.json：${error.message}`] }
  }

  if (remoteUrl) {
    problems.push(...checkManifest({ manifest, packageDir, remoteUrl }))
  }

  const scratch = mkdtempSync(join(tmpdir(), 'omnimux-release-smoke-'))
  try {
    const packRes = runCmd(
      'npm',
      ['pack', '--json', '--ignore-scripts', '--pack-destination', scratch],
      { cwd: packagePath },
    )
    if (packRes.status !== 0) {
      const detail = `${packRes.stderr}\n${packRes.stdout}`.trim() || packRes.errorCode || 'unknown error'
      problems.push(`npm pack 失败：${detail}`)
      return { ok: false, packageDir, name: manifest.name, version: manifest.version, problems }
    }

    const parsedPack = parseNpmPackJson(packRes.stdout)
    if (!parsedPack.ok) {
      problems.push(parsedPack.error)
      return { ok: false, packageDir, name: manifest.name, version: manifest.version, problems }
    }

    const pack = parsedPack.pack
    const payloadProblems = auditPackPayload({
      pack,
      manifest,
      packagePath,
      readFile: path => readFileSync(path, 'utf8'),
      requireBuilt: true,
    })
    problems.push(...payloadProblems)

    const tarballName = typeof pack.filename === 'string' && pack.filename.trim()
      ? pack.filename.trim()
      : null
    if (!tarballName) {
      problems.push('npm pack --json 未返回 filename 字段')
      return { ok: false, packageDir, name: manifest.name, version: manifest.version, problems }
    }
    const tarballPath = join(scratch, tarballName)
    if (!existsSync(tarballPath) || statSync(tarballPath).size <= 0) {
      problems.push(`打包产物不存在或为空：${tarballName}`)
      return { ok: false, packageDir, name: manifest.name, version: manifest.version, problems }
    }

    const unpackedDir = join(scratch, 'unpacked')
    mkdirSync(unpackedDir, { recursive: true })
    const untarRes = runCmd('tar', ['-xzf', tarballPath, '-C', unpackedDir])
    if (untarRes.status !== 0) {
      problems.push(`tar 解压失败：${(untarRes.stderr || untarRes.stdout).trim()}`)
      return { ok: false, packageDir, name: manifest.name, version: manifest.version, problems }
    }

    const pkgRoot = join(unpackedDir, 'package')
    const unpackedManifestPath = join(pkgRoot, 'package.json')
    if (!existsSync(unpackedManifestPath)) {
      problems.push('解压后缺少 package/package.json')
      return { ok: false, packageDir, name: manifest.name, version: manifest.version, problems }
    }

    const unpackedManifest = JSON.parse(readFileSync(unpackedManifestPath, 'utf8'))
    if (unpackedManifest.name !== manifest.name || unpackedManifest.version !== manifest.version) {
      problems.push(
        `解包后的清单与工作区不一致：${unpackedManifest.name}@${unpackedManifest.version} ≠ ${manifest.name}@${manifest.version}`,
      )
    }

    for (const section of PUBLISHED_DEPENDENCY_SECTIONS) {
      const deps = unpackedManifest[section]
      if (!deps || typeof deps !== 'object' || Array.isArray(deps)) continue
      for (const [dep, spec] of Object.entries(deps)) {
        if (typeof spec === 'string' && LOCAL_SPECIFIER.test(spec)) {
          problems.push(`解包清单 ${section}.${dep} 包含不可解析说明符：${spec}`)
        }
      }
    }

    const physicalTargets = new Set()
    const declaredFiles = Array.isArray(manifest.files)
      ? new Set(manifest.files.map(normalizePackPath))
      : null
    if (manifest.dsh || declaredFiles?.has('LICENSE')) {
      physicalTargets.add('LICENSE')
    } else if (!existsSync(join(pkgRoot, 'LICENSE')) && !existsSync(join(pkgRoot, 'NOTICE'))) {
      problems.push('解包目录缺少许可声明文件：LICENSE 或 NOTICE')
    }
    if (declaredFiles?.has('NOTICE')) {
      physicalTargets.add('NOTICE')
    }
    for (const patch of collectBundlePatches(manifest.dsh?.bundle)) {
      physicalTargets.add(patch)
    }
    if (typeof manifest.main === 'string' && manifest.main.trim()) {
      physicalTargets.add(manifest.main)
    }
    for (const exportKey of ['.', './client']) {
      for (const target of collectExportPaths(manifest.exports?.[exportKey])) {
        physicalTargets.add(target)
      }
    }
    const binPaths = collectBinPaths(manifest.bin)
    for (const binPath of binPaths) {
      physicalTargets.add(binPath)
    }

    const jsScriptsToCheck = new Map()
    for (const target of physicalTargets) {
      const resolved = safeInsidePackage(pkgRoot, target)
      if (!resolved) continue
      if (resolved.escapes) {
        problems.push(`解包路径越界：${resolved.norm}`)
        continue
      }
      if (!existsSync(resolved.abs)) {
        problems.push(`解包目录缺少必需文件：${resolved.norm}`)
        continue
      }
      if (statSync(resolved.abs).size <= 0) {
        problems.push(`解包文件为空：${resolved.norm}`)
        continue
      }
      if (JS_EXT_RE.test(resolved.norm)) {
        jsScriptsToCheck.set(resolved.norm, resolved)
      }
    }

    let checkedScripts = 0
    for (const script of jsScriptsToCheck.values()) {
      const syntaxRes = runCmd(process.execPath, ['--check', script.abs], { cwd: pkgRoot })
      if (syntaxRes.status !== 0) {
        const detail = `${syntaxRes.stderr}\n${syntaxRes.stdout}`.trim()
        problems.push(`解包入口语法检查失败 (${script.norm})：${detail}`)
      } else {
        checkedScripts += 1
      }
    }

    if (binPaths.length > 0) {
      const isoHome = join(scratch, 'home')
      const isoTmp = join(scratch, 'tmp')
      mkdirSync(isoHome, { recursive: true })
      mkdirSync(isoTmp, { recursive: true })
      const isoEnv = {
        ...process.env,
        HOME: isoHome,
        USERPROFILE: isoHome,
        TMPDIR: isoTmp,
        OMNIMUX_SMOKE_SENTINEL: SAFE_BIN_SENTINEL,
      }
      for (const binRel of binPaths) {
        const resolved = safeInsidePackage(pkgRoot, binRel)
        if (!resolved || resolved.escapes || !existsSync(resolved.abs)) continue
        const binRes = runCmd(process.execPath, [resolved.abs, '--help'], { cwd: isoTmp, env: isoEnv })
        if (binRes.status !== 0) {
          problems.push(`解包 bin 入口运行失败 (${resolved.norm} --help)：${(binRes.stderr || binRes.stdout).trim()}`)
        }
        if (`${binRes.stdout}\n${binRes.stderr}`.includes(SAFE_BIN_SENTINEL)) {
          problems.push(`解包 bin 入口泄露了环境哨兵值 (${resolved.norm})`)
        }
      }
    }

    return {
      ok: problems.length === 0,
      packageDir,
      name: manifest.name,
      version: manifest.version,
      tarballSize: pack.size,
      fileCount: pack.files.length,
      checkedScripts,
      problems,
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
}

export function main(argv = process.argv.slice(2)) {
  let parsed
  try {
    parsed = parseSmokeArguments(argv)
  } catch (error) {
    console.error(`release-smoke: ${error.message}`)
    return 2
  }

  let repoRoot = parsed.repoRoot
  if (!repoRoot) {
    const rootRes = runCmd('git', ['rev-parse', '--show-toplevel'])
    repoRoot = rootRes.status === 0
      ? rootRes.stdout.trim()
      : resolve(dirname(fileURLToPath(import.meta.url)), '../..')
  }

  const remoteUrl = parsed.remoteUrl

  const packageDirs = parsed.mode === 'all'
    ? listPublishablePackages(repoRoot)
    : [parsed.packageDir]

  if (packageDirs.length === 0) {
    console.error('release-smoke: 没有找到任何可发布包')
    return 1
  }

  let failedCount = 0
  for (const packageDir of packageDirs) {
    const result = smokePackage({ packageDir, repoRoot, remoteUrl })
    if (result.ok) {
      const sizeKb = typeof result.tarballSize === 'number' ? `${(result.tarballSize / 1024).toFixed(1)} KB` : 'n/a'
      console.log(
        `✓ ${result.name ?? packageDir}@${result.version ?? '?'} (${packageDir}): ${result.fileCount} files, ${sizeKb}, ${result.checkedScripts} entry script(s) syntax-checked`,
      )
    } else {
      failedCount += 1
      console.error(`✗ ${packageDir}:`)
      for (const problem of result.problems) {
        console.error(`    ${problem}`)
      }
    }
  }

  if (failedCount > 0) {
    console.error(`release-smoke failed（${failedCount}/${packageDirs.length} 个包失败）`)
    return 1
  }
  console.log(`release-smoke passed（${packageDirs.length} 个包）`)
  return 0
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])
if (isMain) {
  process.exitCode = main()
}
