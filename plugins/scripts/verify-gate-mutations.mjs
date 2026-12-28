#!/usr/bin/env node
/**
 * Zero-dependency mutation-testing pilot for core governance/security gates.
 *
 * Copies each target gate module into an isolated `os.tmpdir()` directory,
 * verifies the unmutated baseline passes first, applies a deterministic
 * semantic mutant, asserts the probe fails (mutant killed), and cleans up in
 * `finally`. Fails closed (exit 1) if any mutant survives.
 *
 * Usage:
 *   node plugins/scripts/verify-gate-mutations.mjs [--json]
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../..')

function absUrl(relPath) {
  return pathToFileURL(resolve(REPO_ROOT, relPath)).href
}

export const DEFAULT_MUTANTS = [
  {
    id: 'silent-catch-sc1-disabled',
    target: 'plugins/scripts/lib/silent-catch-core.mjs',
    find: 'if (!precededByTryBlock(masked, start)) continue',
    replace: 'if (true) continue',
    rewriteImports: [],
    async probe(modulePath) {
      const mod = await import(`${pathToFileURL(modulePath).href}?t=${Date.now()}-${Math.random()}`)
      const hits = mod.scanContent('plugins/demo/src/a.js', 'try { work() } catch {}')
      return hits.some((h) => h.rule === 'SC1')
    },
  },
  {
    id: 'security-guard-delete-removed',
    target: 'plugins/scripts/agent-tools-suite/security-guard.mjs',
    find: "'delete',",
    replace: '/* mutant: delete removed */',
    rewriteImports: [
      ['../verify-plugin-agent-tools.mjs', 'plugins/scripts/verify-plugin-agent-tools.mjs'],
      ['./execution-guard.mjs', 'plugins/scripts/agent-tools-suite/execution-guard.mjs'],
      ['./mock-context.mjs', 'plugins/scripts/agent-tools-suite/mock-context.mjs'],
    ],
    async probe(modulePath) {
      const mod = await import(`${pathToFileURL(modulePath).href}?t=${Date.now()}-${Math.random()}`)
      return mod.isDestructiveTool('products_delete') === true
    },
  },
  {
    id: 'check-pr-body-home-path-bypass',
    target: 'scripts/check-pr-body.mjs',
    find: 'if (!SYNTHETIC_HOME_USERS.has(user)) {',
    replace: 'if (false) {',
    rewriteImports: [],
    async probe(modulePath, tempDir) {
      const samplePath = join(tempDir, 'pr-body.md')
      // Construct synthetic non-allowlisted operator path without placing a literal home prefix in source.
      const syntheticLeak = ['local path: ', '/', 'Users', '/realperson/secret.txt'].join('')
      writeFileSync(samplePath, `${syntheticLeak}\n`, 'utf8')
      const res = spawnSync(process.execPath, [modulePath, '--file', samplePath], {
        encoding: 'utf8',
        cwd: tempDir,
      })
      return res.status !== 0
    },
  },
  {
    id: 'ssrf-localhost-unblocked',
    target: 'plugins/packages/host-kit/src/ssrf.js',
    find: "'localhost',",
    replace: '/* mutant: localhost removed */',
    rewriteImports: [],
    async probe(modulePath) {
      const mod = await import(`${pathToFileURL(modulePath).href}?t=${Date.now()}-${Math.random()}`)
      return mod.isPrivateHostname('localhost') === true
    },
  },
  {
    id: 'runtime-guard-ssh-unprotected',
    target: 'plugins/plugins/omnimux/src/tools/runtime-guard.js',
    find: "'.ssh',",
    replace: '/* mutant: .ssh removed */',
    rewriteImports: [
      ['../media/cost-guard.js', 'plugins/plugins/omnimux/src/media/cost-guard.js'],
      ['../media/collect.js', 'plugins/plugins/omnimux/src/media/collect.js'],
    ],
    async probe(modulePath) {
      const mod = await import(`${pathToFileURL(modulePath).href}?t=${Date.now()}-${Math.random()}`)
      const synthHome = '/tmp/gate-mutation-home'
      const guard = mod.createRuntimeSecurityGuard({
        homeDir: synthHome,
        dshHomeDir: `${synthHome}/.dsh`,
      })
      const decision = await guard.evaluatePreExecute({
        name: 'read',
        arguments: { path: `${synthHome}/.ssh/config` },
      })
      return decision?.kind === 'deny'
    },
  },
]

function materializeVariant(sourceText, rewriteImports, outPath) {
  let content = sourceText
  for (const [fromRel, repoRel] of rewriteImports || []) {
    content = content.replaceAll(`'${fromRel}'`, `'${absUrl(repoRel)}'`).replaceAll(`"${fromRel}"`, `"${absUrl(repoRel)}"`)
  }
  writeFileSync(outPath, content, 'utf8')
}

export async function runMutationSuite(mutants = DEFAULT_MUTANTS, { rootDir = REPO_ROOT } = {}) {
  const results = []
  let killed = 0
  let survived = 0
  let errors = 0

  for (const mutant of mutants) {
    const tempDir = realpathSync(mkdtempSync(join(tmpdir(), `gate-mutant-${mutant.id}-`)))
    try {
      const targetPath = resolve(rootDir, mutant.target)
      const original = readFileSync(targetPath, 'utf8')
      if (!original.includes(mutant.find)) {
        errors += 1
        results.push({ id: mutant.id, target: mutant.target, status: 'error', detail: 'mutant find pattern not found in source' })
        continue
      }
      const ext = mutant.target.endsWith('.mjs') ? '.mjs' : '.js'
      const baselinePath = join(tempDir, `baseline${ext}`)
      const mutatedPath = join(tempDir, `mutated${ext}`)

      materializeVariant(original, mutant.rewriteImports, baselinePath)
      const baselineOk = await mutant.probe(baselinePath, tempDir)
      if (!baselineOk) {
        errors += 1
        results.push({ id: mutant.id, target: mutant.target, status: 'error', detail: 'unmutated baseline probe failed' })
        continue
      }

      const mutated = original.replace(mutant.find, mutant.replace)
      materializeVariant(mutated, mutant.rewriteImports, mutatedPath)
      const mutantStillPasses = await mutant.probe(mutatedPath, tempDir)
      if (mutantStillPasses) {
        survived += 1
        results.push({ id: mutant.id, target: mutant.target, status: 'survived', detail: 'probe failed to detect semantic mutant' })
      } else {
        killed += 1
        results.push({ id: mutant.id, target: mutant.target, status: 'killed', detail: 'probe rejected semantic mutant' })
      }
    } catch (err) {
      errors += 1
      results.push({ id: mutant.id, target: mutant.target, status: 'error', detail: String(err?.message || err) })
    } finally {
      rmSync(tempDir, { recursive: true, force: true })
    }
  }

  return {
    total: mutants.length,
    killed,
    survived,
    errors,
    killRate: mutants.length > 0 ? Math.round((killed / mutants.length) * 10000) / 10000 : 1,
    ok: survived === 0 && errors === 0,
    results,
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const json = process.argv.includes('--json')
  const report = await runMutationSuite()
  if (json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
  } else {
    process.stdout.write(`gate mutation pilot: ${report.killed}/${report.total} killed (survived=${report.survived}, errors=${report.errors})\n`)
    for (const row of report.results) {
      process.stdout.write(`  [${row.status}] ${row.id} (${row.target}): ${row.detail}\n`)
    }
  }
  if (!report.ok) process.exit(1)
}
