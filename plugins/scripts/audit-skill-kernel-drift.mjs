#!/usr/bin/env node
/**
 * Bidirectional cross-repo audit for shared skill methodology kernels between
 * `omnimux-client` and `omnimux-gateway`.
 *
 * Usage:
 *   node plugins/scripts/audit-skill-kernel-drift.mjs --gateway <dir> [options]
 */

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { verifyAgainstPeer } from './verify-skill-kernel-sync.mjs'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const DEFAULT_CLIENT_ROOT = path.resolve(__dirname, '..', '..')
const PEER_VERIFIER_REL = path.join('cli', 'scripts', 'verify-skill-kernel-sync.mjs')
const OK_KERNELS_RE = /\((\d+)\s+shared kernel\(s\) aligned\)/

function resolveGitSha(repoDir) {
  const res = spawnSync('git', ['-C', repoDir, 'rev-parse', 'HEAD'], {
    encoding: 'utf8',
    timeout: 15000,
  })
  if (res.status !== 0) return 'unknown'
  const sha = String(res.stdout || '').trim()
  return /^[0-9a-f]{7,40}$/i.test(sha) ? sha : 'unknown'
}

function shortSha(sha) {
  return sha && sha !== 'unknown' ? sha.slice(0, 12) : 'unknown'
}

function sanitizePaths(text, replacements) {
  let out = String(text ?? '')
  for (const [target, label] of replacements) {
    if (!target) continue
    out = out.split(target).join(label)
  }
  return out.replace(/\u00b7/g, '-')
}

function singleLine(value, label) {
  const str = String(value ?? '')
  if (/[\r\n]/.test(str)) {
    throw new Error(`unsafe multiline value for GITHUB_OUTPUT key "${label}"`)
  }
  return str
}

function ensureParentDir(filePath) {
  fs.mkdirSync(path.dirname(path.resolve(filePath)), { recursive: true })
}

export function parseCliArgs(argv) {
  const opts = {
    client: DEFAULT_CLIENT_ROOT,
    gateway: '',
    gatewayRef: process.env.GATEWAY_REF || 'main',
    markdownOutput: process.env.SKILL_KERNEL_AUDIT_MD || '',
    jsonOutput: process.env.SKILL_KERNEL_AUDIT_JSON || '',
    noFail: false,
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--no-fail') {
      opts.noFail = true
    } else if (arg === '--client' || arg === '--gateway' || arg === '--gateway-ref' || arg === '--markdown-output' || arg === '--json-output') {
      const next = argv[i + 1]
      if (!next || next.startsWith('--')) {
        throw new Error(`Missing value for ${arg}`)
      }
      i += 1
      if (arg === '--client') opts.client = next
      else if (arg === '--gateway') opts.gateway = next
      else if (arg === '--gateway-ref') opts.gatewayRef = next
      else if (arg === '--markdown-output') opts.markdownOutput = next
      else if (arg === '--json-output') opts.jsonOutput = next
    } else {
      throw new Error(`Unknown option: ${arg}`)
    }
  }
  if (!opts.gateway) {
    throw new Error('Missing required option: --gateway <dir>')
  }
  return opts
}

function runGatewayDirection(gatewayAbs, clientAbs) {
  const verifierPath = path.join(gatewayAbs, PEER_VERIFIER_REL)
  let stat
  try {
    stat = fs.lstatSync(verifierPath)
  } catch {
    return {
      ok: false,
      checkedKernels: 0,
      summary: `missing gateway verifier: ${PEER_VERIFIER_REL}`,
      errors: [`missing gateway verifier: ${PEER_VERIFIER_REL}`],
    }
  }
  if (!stat.isFile() || stat.isSymbolicLink()) {
    return {
      ok: false,
      checkedKernels: 0,
      summary: `unsafe or non-file gateway verifier: ${PEER_VERIFIER_REL}`,
      errors: [`unsafe or non-file gateway verifier: ${PEER_VERIFIER_REL}`],
    }
  }
  const minimalEnv = {
    PATH: process.env.PATH || '',
    NODE_ENV: process.env.NODE_ENV || '',
    HOME: process.env.HOME || '',
    TMPDIR: process.env.TMPDIR || '',
    LANG: process.env.LANG || 'C.UTF-8',
  }
  const proc = spawnSync(process.execPath, [verifierPath, '--against', clientAbs], {
    cwd: gatewayAbs,
    env: minimalEnv,
    encoding: 'utf8',
    timeout: 60000,
  })
  const stdout = String(proc.stdout || '').trim()
  const stderr = String(proc.stderr || '').trim()
  const match = OK_KERNELS_RE.exec(stdout)
  const checkedKernels = match ? Number(match[1]) : 0
  if (proc.status === 0) {
    return {
      ok: true,
      checkedKernels,
      summary: stdout || 'OK',
      errors: [],
    }
  }
  const rawErr = stderr
    || stdout
    || (proc.error ? `gateway verifier failed: ${proc.error.message}` : `gateway verifier exited with code ${proc.status}`)
  const errors = rawErr.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  return {
    ok: false,
    checkedKernels,
    summary: errors[0] || `exit ${proc.status}`,
    errors,
  }
}

export function runSkillKernelDriftAudit({
  clientDir = DEFAULT_CLIENT_ROOT,
  gatewayDir,
  gatewayRef = 'main',
  asOf = new Date().toISOString(),
} = {}) {
  if (!gatewayDir) {
    throw new Error('gatewayDir is required')
  }
  const clientAbs = path.resolve(clientDir)
  const gatewayAbs = path.resolve(gatewayDir)
  if (!fs.existsSync(clientAbs) || !fs.statSync(clientAbs).isDirectory()) {
    throw new Error(`client directory not found: ${clientAbs}`)
  }
  if (!fs.existsSync(gatewayAbs) || !fs.statSync(gatewayAbs).isDirectory()) {
    throw new Error(`gateway directory not found: ${gatewayAbs}`)
  }

  const clientReal = fs.realpathSync(clientAbs)
  const gatewayReal = fs.realpathSync(gatewayAbs)
  const replacements = [
    [gatewayReal, '<omnimux-gateway>'],
    [gatewayAbs, '<omnimux-gateway>'],
    [clientReal, '<omnimux-client>'],
    [clientAbs, '<omnimux-client>'],
  ].sort((a, b) => b[0].length - a[0].length)

  const clientSha = resolveGitSha(clientAbs)
  const gatewaySha = resolveGitSha(gatewayAbs)

  const localMarketRoot = path.join(clientAbs, 'plugins', 'plugins', 'omnimux-market')
  const localSkillRoot = path.join(localMarketRoot, 'catalog', 'skills')
  const localManifestPath = path.join(localMarketRoot, 'catalog', 'kernel-checksums.json')

  const rawClientToGateway = verifyAgainstPeer({
    localManifestPath,
    localSkillRoot,
    localMarketRoot,
    peerRepoRoot: gatewayAbs,
  })
  const clientToGateway = {
    ok: Boolean(rawClientToGateway.ok),
    checkedKernels: rawClientToGateway.checkedKernels || 0,
    summary: rawClientToGateway.ok
      ? `OK (${rawClientToGateway.checkedKernels} shared kernel(s) aligned)`
      : sanitizePaths((rawClientToGateway.errors || [])[0] || 'verification failed', replacements),
    errors: (rawClientToGateway.errors || []).map(err => sanitizePaths(err, replacements)),
  }

  const rawGatewayToClient = runGatewayDirection(gatewayAbs, clientAbs)
  const gatewayToClient = {
    ok: Boolean(rawGatewayToClient.ok),
    checkedKernels: rawGatewayToClient.checkedKernels || 0,
    summary: sanitizePaths(rawGatewayToClient.summary, replacements),
    errors: (rawGatewayToClient.errors || []).map(err => sanitizePaths(err, replacements)),
  }

  const aligned = clientToGateway.ok && gatewayToClient.ok
  const drifted = !aligned
  const issueTitle = `chore(skills): 跨仓共享内核漂移告警（${shortSha(clientSha)} vs ${shortSha(gatewaySha)}）`

  return {
    asOf,
    aligned,
    drifted,
    clientSha,
    gatewayRef: sanitizePaths(gatewayRef, replacements),
    gatewaySha,
    issueTitle,
    directions: {
      clientToGateway,
      gatewayToClient,
    },
  }
}

export function formatDriftReportMarkdown(report) {
  const statusLabel = report.aligned ? '对齐通过（ALIGNED）' : '检出漂移（DRIFTED）'
  const cShort = shortSha(report.clientSha)
  const gShort = shortSha(report.gatewaySha)
  const lines = [
    '## 跨仓 Skill 共享内核巡检报告',
    '',
    `- 结论：${statusLabel}`,
    `- 时间（UTC）：${report.asOf}`,
    `- \`omnimux-client\` SHA：\`${cShort}\`（\`${report.clientSha}\`）`,
    `- \`omnimux-gateway\` 引用 / SHA：\`${report.gatewayRef}\` / \`${gShort}\`（\`${report.gatewaySha}\`）`,
    '',
    '| 校验方向 | 状态 | 结果摘要 |',
    '| --- | --- | --- |',
    `| \`client -> gateway\` | ${report.directions.clientToGateway.ok ? 'PASS' : 'FAIL'} | ${report.directions.clientToGateway.summary} |`,
    `| \`gateway -> client\` | ${report.directions.gatewayToClient.ok ? 'PASS' : 'FAIL'} | ${report.directions.gatewayToClient.summary} |`,
    '',
  ]

  if (report.drifted) {
    lines.push('### 漂移明细', '')
    if (!report.directions.clientToGateway.ok) {
      lines.push('#### `client -> gateway`', '')
      for (const err of report.directions.clientToGateway.errors) {
        lines.push(`- ${err}`)
      }
      lines.push('')
    }
    if (!report.directions.gatewayToClient.ok) {
      lines.push('#### `gateway -> client`', '')
      for (const err of report.directions.gatewayToClient.errors) {
        lines.push(`- ${err}`)
      }
      lines.push('')
    }
    lines.push(
      '### 本地修复步骤',
      '',
      '1. 按 `plugins/docs/contracts/cross-repo-skill-governance.json` 中对应技能的 `ssotRepo` 确定真源仓库，把最新共享内核文件同步到对端仓库。',
      '2. 在双仓各自重算校验和并执行双向对账：',
      '',
      '```bash',
      '# 在 omnimux-client 工作树中',
      'node plugins/scripts/verify-skill-kernel-sync.mjs --write',
      'node plugins/scripts/verify-skill-kernel-sync.mjs --against <omnimux-gateway-dir>',
      '',
      '# 在 omnimux-gateway 工作树中',
      'node cli/scripts/verify-skill-kernel-sync.mjs --write',
      'node cli/scripts/verify-skill-kernel-sync.mjs --against <omnimux-client-dir>',
      '```',
      '',
      '3. 提交修复 PR 并合入双仓主干；下次巡检恢复对齐后会自动关闭本告警 Issue。',
      '',
    )
  }

  return `${lines.join('\n').replace(/\u00b7/g, '-')}\n`
}

function main() {
  const opts = parseCliArgs(process.argv.slice(2))
  const report = runSkillKernelDriftAudit({
    clientDir: opts.client,
    gatewayDir: opts.gateway,
    gatewayRef: opts.gatewayRef,
  })
  const markdown = formatDriftReportMarkdown(report)

  if (opts.markdownOutput) {
    ensureParentDir(opts.markdownOutput)
    fs.writeFileSync(opts.markdownOutput, markdown, 'utf8')
  }
  if (opts.jsonOutput) {
    ensureParentDir(opts.jsonOutput)
    fs.writeFileSync(opts.jsonOutput, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  }
  if (process.env.SKILL_KERNEL_AUDIT_GITHUB_OUTPUT === 'true') {
    if (process.env.GITHUB_STEP_SUMMARY) {
      fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown, 'utf8')
    }
    if (process.env.GITHUB_OUTPUT) {
      const pairs = [
        ['drifted', report.drifted ? 'true' : 'false'],
        ['aligned', report.aligned ? 'true' : 'false'],
        ['client_sha', singleLine(report.clientSha, 'client_sha')],
        ['gateway_sha', singleLine(report.gatewaySha, 'gateway_sha')],
        ['issue_title', singleLine(report.issueTitle, 'issue_title')],
      ]
      const out = pairs.map(([k, v]) => `${k}=${v}\n`).join('')
      fs.appendFileSync(process.env.GITHUB_OUTPUT, out, 'utf8')
    }
  }

  process.stdout.write(markdown)
  if (report.drifted && !opts.noFail) {
    process.exitCode = 1
  }
}

const isEntrypoint = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url
if (isEntrypoint) {
  try {
    main()
  } catch (err) {
    console.error(`audit-skill-kernel-drift failed: ${err.message}`)
    process.exit(2)
  }
}
