import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'
import {
  formatDriftReportMarkdown,
  parseCliArgs,
  runSkillKernelDriftAudit,
} from './audit-skill-kernel-drift.mjs'
import { verifyLocalChecksums } from './verify-skill-kernel-sync.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '..', '..')
const scriptPath = join(here, 'audit-skill-kernel-drift.mjs')
const peerVerifierSrc = readFileSync(join(here, 'verify-skill-kernel-sync.mjs'), 'utf8')

const tempDirs = []
afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function createSyntheticPair({ includeGatewayVerifier = true, driftPeer = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'omx-kernel-audit-'))
  tempDirs.push(root)

  const clientDir = join(root, 'client')
  const gatewayDir = join(root, 'gateway')

  const clientMarket = join(clientDir, 'plugins', 'plugins', 'omnimux-market')
  const clientSkills = join(clientMarket, 'catalog', 'skills')
  const clientManifest = join(clientMarket, 'catalog', 'kernel-checksums.json')
  mkdirSync(join(clientSkills, 'demo-skill', 'references'), { recursive: true })
  writeFileSync(join(clientSkills, 'demo-skill', 'references', 'core.md'), 'shared kernel v1\n')
  writeFileSync(clientManifest, JSON.stringify({
    schemaVersion: 1,
    kernels: [{
      canonicalSlug: 'demo-skill',
      localSlug: 'demo-skill',
      ssotRepo: 'omnimux-client',
      files: {
        'references/core.md': { localPath: 'references/core.md', sha256: '' },
      },
    }],
  }))
  const wroteClient = verifyLocalChecksums({
    manifestPath: clientManifest,
    skillRoot: clientSkills,
    marketRoot: clientMarket,
    write: true,
  })
  assert.equal(wroteClient.ok, true)

  const gwSkills = join(gatewayDir, 'cli', 'skill')
  const gwScripts = join(gatewayDir, 'cli', 'scripts')
  mkdirSync(join(gwSkills, 'demo-alias', 'references'), { recursive: true })
  mkdirSync(gwScripts, { recursive: true })
  writeFileSync(
    join(gwSkills, 'demo-alias', 'references', 'core.md'),
    driftPeer ? 'shared kernel DRIFTED\n' : 'shared kernel v1\n',
  )
  const gwManifest = join(gwSkills, 'kernel-checksums.json')
  writeFileSync(gwManifest, JSON.stringify({
    schemaVersion: 1,
    kernels: [{
      canonicalSlug: 'demo-skill',
      localSlug: 'demo-alias',
      ssotRepo: 'omnimux-client',
      files: {
        'references/core.md': { localPath: 'references/core.md', sha256: '' },
      },
    }],
  }))
  const wroteGw = verifyLocalChecksums({
    manifestPath: gwManifest,
    skillRoot: gwSkills,
    marketRoot: gwSkills,
    write: true,
  })
  assert.equal(wroteGw.ok, true)

  if (includeGatewayVerifier) {
    // Minimal peer verifier mirroring gateway CLI `--against <client>` contract.
    writeFileSync(
      join(gwScripts, 'verify-skill-kernel-sync.mjs'),
      [
        "import path from 'node:path'",
        "import { fileURLToPath } from 'node:url'",
        "import { verifyAgainstPeer } from './client-verifier.mjs'",
        'const here = path.dirname(fileURLToPath(import.meta.url))',
        'const gwRoot = path.resolve(here, "..", "..")',
        'const idx = process.argv.indexOf("--against")',
        'const clientRoot = idx >= 0 ? process.argv[idx + 1] : ""',
        'const marketRoot = path.join(clientRoot, "plugins", "plugins", "omnimux-market")',
        'const res = verifyAgainstPeer({',
        '  localManifestPath: path.join(marketRoot, "catalog", "kernel-checksums.json"),',
        '  localSkillRoot: path.join(marketRoot, "catalog", "skills"),',
        '  localMarketRoot: marketRoot,',
        '  peerRepoRoot: gwRoot,',
        '})',
        'if (!res.ok) { console.error(res.errors.join("\\n")); process.exit(1) }',
        'console.log(`verify-skill-kernel-sync --against: OK (${res.checkedKernels} shared kernel(s) aligned)`)',
      ].join('\n'),
    )
    writeFileSync(join(gwScripts, 'client-verifier.mjs'), peerVerifierSrc)
  }

  return { root, clientDir, gatewayDir }
}

test('audit-skill-kernel-drift: aligned synthetic pair passes both directions with clean Markdown', () => {
  const { clientDir, gatewayDir } = createSyntheticPair()
  const report = runSkillKernelDriftAudit({
    clientDir,
    gatewayDir,
    gatewayRef: 'main',
    asOf: '2026-12-23T03:00:00Z',
  })
  assert.equal(report.aligned, true)
  assert.equal(report.drifted, false)
  assert.equal(report.directions.clientToGateway.ok, true)
  assert.equal(report.directions.gatewayToClient.ok, true)
  assert.equal(report.directions.clientToGateway.checkedKernels, 1)
  assert.equal(report.directions.gatewayToClient.checkedKernels, 1)

  const md = formatDriftReportMarkdown(report)
  assert.equal(md.includes('\u00b7'), false, 'Markdown report must not contain U+00B7')
  assert.equal(md.includes(clientDir), false, 'Markdown report must sanitize local client path')
  assert.equal(md.includes(gatewayDir), false, 'Markdown report must sanitize local gateway path')
  assert.match(md, /ALIGNED/)
})

test('audit-skill-kernel-drift: detects drift, respects --no-fail, and writes GitHub outputs', () => {
  const { root, clientDir, gatewayDir } = createSyntheticPair({ driftPeer: true })
  const mdPath = join(root, 'out', 'report.md')
  const jsonPath = join(root, 'out', 'report.json')
  const summaryPath = join(root, 'out', 'summary.md')
  const outputPath = join(root, 'out', 'gh-output.txt')
  mkdirSync(join(root, 'out'), { recursive: true })

  const strictRun = spawnSync(process.execPath, [
    scriptPath,
    '--client', clientDir,
    '--gateway', gatewayDir,
  ], { encoding: 'utf8' })
  assert.equal(strictRun.status, 1, 'drifted audit must exit 1 without --no-fail')

  const noFailRun = spawnSync(process.execPath, [
    scriptPath,
    '--client', clientDir,
    '--gateway', gatewayDir,
    '--gateway-ref', 'main',
    '--markdown-output', mdPath,
    '--json-output', jsonPath,
    '--no-fail',
  ], {
    encoding: 'utf8',
    env: {
      ...process.env,
      SKILL_KERNEL_AUDIT_GITHUB_OUTPUT: 'true',
      GITHUB_STEP_SUMMARY: summaryPath,
      GITHUB_OUTPUT: outputPath,
    },
  })
  assert.equal(noFailRun.status, 0, noFailRun.stderr)

  const parsed = JSON.parse(readFileSync(jsonPath, 'utf8'))
  assert.equal(parsed.aligned, false)
  assert.equal(parsed.drifted, true)
  assert.equal(parsed.directions.clientToGateway.ok, false)
  assert.equal(parsed.directions.gatewayToClient.ok, false)

  const md = readFileSync(mdPath, 'utf8')
  assert.equal(md.includes('\u00b7'), false)
  assert.equal(md.includes(clientDir), false)
  assert.equal(md.includes(gatewayDir), false)
  assert.match(md, /DRIFTED/)
  assert.match(md, /cross-repo sha256 drift/)
  assert.equal(readFileSync(summaryPath, 'utf8'), md)

  const ghOut = readFileSync(outputPath, 'utf8')
  assert.match(ghOut, /^drifted=true$/m)
  assert.match(ghOut, /^aligned=false$/m)
  assert.match(ghOut, /^client_sha=/m)
  assert.match(ghOut, /^gateway_sha=/m)
  assert.match(ghOut, /^issue_title=chore\(skills\): /m)
})

test('audit-skill-kernel-drift: fails closed when gateway verifier script is missing', () => {
  const { clientDir, gatewayDir } = createSyntheticPair({ includeGatewayVerifier: false })
  const run = spawnSync(process.execPath, [
    scriptPath,
    '--client', clientDir,
    '--gateway', gatewayDir,
  ], { encoding: 'utf8' })
  assert.equal(run.status, 1)
  assert.match(run.stdout, /missing gateway verifier/)
})

test('audit-skill-kernel-drift: parseCliArgs rejects missing gateway or unknown flags', () => {
  assert.throws(() => parseCliArgs([]), /Missing required option: --gateway/)
  assert.throws(() => parseCliArgs(['--gateway', 'x', '--bogus']), /Unknown option/)
  assert.throws(() => parseCliArgs(['--gateway']), /Missing value/)
})

test('workflow meta-gate: skill-kernel-sync-audit.yml enforces safe schedule, pinned actions, and issue lifecycle', () => {
  const wfText = readFileSync(join(repoRoot, '.github', 'workflows', 'skill-kernel-sync-audit.yml'), 'utf8')
  assert.equal(wfText.includes('\u00b7'), false, 'workflow must not contain U+00B7')

  const wf = parse(wfText)
  assert.ok(Array.isArray(wf.on?.schedule) && wf.on.schedule.length === 1)
  assert.equal(typeof wf.on?.workflow_dispatch, 'object')
  assert.equal(wf.on?.pull_request, undefined, 'must not block pull_request')
  assert.equal(wf.on?.merge_group, undefined, 'must not block merge_group')

  assert.deepEqual(wf.permissions, { contents: 'read', issues: 'write' })

  const steps = wf.jobs?.audit?.steps || []
  assert.ok(steps.length >= 6)

  for (const step of steps) {
    if (typeof step.uses === 'string') {
      assert.match(step.uses, /@[0-9a-f]{40}$/, `action must be pinned to 40-char SHA: ${step.uses}`)
    }
    if (typeof step.run === 'string') {
      assert.equal(step.run.includes('${{ inputs.'), false, 'must not interpolate inputs directly in run:')
    }
  }

  const clientCheckout = steps.find(s => s.name === 'Checkout omnimux-client')
  assert.ok(clientCheckout)
  assert.equal(clientCheckout.with?.['persist-credentials'], false)

  const gwCheckout = steps.find(s => s.with?.repository === 'omnimux-ai/omnimux-gateway')
  assert.ok(gwCheckout, 'must checkout omnimux-ai/omnimux-gateway')
  assert.equal(gwCheckout.with?.path, '.peer-gateway')
  assert.equal(gwCheckout.with?.['persist-credentials'], false)

  const auditStep = steps.find(s => s.id === 'audit')
  assert.ok(auditStep)
  assert.equal(auditStep.run, 'node plugins/scripts/audit-skill-kernel-drift.mjs --gateway .peer-gateway --no-fail')

  const upsertStep = steps.find(s => String(s.run || '').includes('gh issue create') && String(s.run || '').includes('gh issue edit'))
  const closeStep = steps.find(s => String(s.run || '').includes('gh issue close'))
  assert.ok(upsertStep && String(upsertStep.if || '').includes("inputs.gateway_ref == 'main'"))
  assert.ok(closeStep && String(closeStep.if || '').includes("inputs.gateway_ref == 'main'"))
  assert.ok(steps.some(s => s.if === "steps.audit.outputs.drifted == 'true'" && s.run === 'exit 1'))
})
