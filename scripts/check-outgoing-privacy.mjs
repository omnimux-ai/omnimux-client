#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { checkPrBodyPublicBoundary } from './check-pr-body.mjs'

const OID = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/
const ZERO = /^0+$/
const MAX_COMMITS = 512
const MAX_COMPRESSED = 16 * 1024 * 1024
const MAX_EXPANDED = 64 * 1024 * 1024
const MAX_ARCHIVES = 1024
const SUPPORTED_PACKAGE = /\.(?:tgz|tar\.gz)$/i
// Public Chrome DevTools key verified against the upstream CrUXManager source.
const CRUX_PUBLIC_SHA256 = '431da6019dba7ceec802b3b4fe7ca97c5dfe4c7e36341a23489e5aa585955b6a'
const OTHER_ARCHIVE = /\.(?:zip|7z|rar|tar|gz|bz2|xz|zst|jar|whl|nupkg)$/i

function run(command, args, stage, options = {}) {
  const result = spawnSync(command, args, {
    maxBuffer: MAX_EXPANDED,
    timeout: 60_000,
    ...options,
  })
  if (result.status !== 0) throw new Error(stage)
  return result.stdout
}

function git(args, stage = 'could not read Git objects', options = {}) {
  return run('git', args, stage, options)
}

function updatesFrom(input) {
  return input.trim().split('\n').filter(Boolean).map(line => {
    const fields = line.trim().split(/\s+/)
    const [localRef, local, remoteRef, old] = fields
    if (fields.length !== 4 || !OID.test(local) || !OID.test(old)) {
      throw new Error('could not read Git push updates')
    }
    return { localRef, local, remoteRef, old }
  }).filter(row => !ZERO.test(row.local))
}

function verifyMetadata(text, reason, { skipPublicCatalogLabels = false } = {}) {
  const findings = checkPrBodyPublicBoundary(text.toString())
  if (findings.some(f => !skipPublicCatalogLabels || !f.startsWith('public-boundary violation: contains upstream reseller / supplier name'))) {
    throw new Error(reason)
  }
}

function scanGitleaks(scope, args, config, options = {}) {
  run(
    'gitleaks',
    [scope, ...args, '--config', config, '--redact=100', '--no-banner', '--log-level', 'error'],
    'credential scan blocked the push or could not complete',
    options,
  )
}

function scanPackage(oid, file, config) {
  const stage = 'archive could not be inspected'
  const size = Number(git(['cat-file', '-s', oid], stage).toString().trim())
  if (!Number.isSafeInteger(size) || size > MAX_COMPRESSED) throw new Error(stage)
  const compressed = git(['cat-file', 'blob', oid], stage, { maxBuffer: MAX_COMPRESSED })
  let expanded
  try {
    expanded = gunzipSync(compressed, { maxOutputLength: MAX_EXPANDED })
  } catch {
    throw new Error(stage)
  }
  // tar writes member data to stdout. It never extracts paths to the filesystem here.
  const members = run('tar', ['-tf', '-'], stage, { input: expanded }).toString().split('\n').filter(Boolean)
  if (members.length > 12_000 || members.some(n => SUPPORTED_PACKAGE.test(n) || OTHER_ARCHIVE.test(n))) {
    throw new Error('nested or oversized archive could not be inspected')
  }
  verifyMetadata(members.join('\n'), 'archive member name triggered a public-boundary rule', { skipPublicCatalogLabels: true })
  const text = run('tar', ['-xOf', '-'], stage, { input: expanded })
  verifyMetadata(text, 'archive member triggered a public-boundary rule', { skipPublicCatalogLabels: true })

  // A provider allowlist that works on a minified line can also suppress another key
  // on that line. Remove only the verified public value and independently scan the rest.
  const cruxLines = text.toString().split('\n').filter(line => line.includes('chromeuxreport.googleapis.com'))
  if (cruxLines.length > 0) {
    const remaining = cruxLines.join('\n').replace(/AIza[0-9A-Za-z_-]{35}/g, value =>
      createHash('sha256').update(value).digest('hex') === CRUX_PUBLIC_SHA256 ? '[public CrUX key]' : value)
    scanGitleaks('stdin', [], config, { input: remaining })
  }

  // Keep the repository-relative suffix for existing path-scoped scanner exceptions.
  const tmp = mkdtempSync(join(tmpdir(), 'outgoing-archive-'))
  try {
    const target = resolve(tmp, file + '.tar')
    if (isAbsolute(file) || !target.startsWith(tmp + sep)) throw new Error(stage)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, expanded, { mode: 0o600 })
    scanGitleaks('dir', [tmp, '--max-archive-depth', '1'], config)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

function findBaseline(rows, remote, inspectAdvertisedRefs) {
  const commits = new Set(rows.filter(row => !ZERO.test(row.old)).map(row => row.old))
  for (const oid of commits) {
    git(['cat-file', '-e', oid], 'remote baseline unavailable; fetch the remote first')
  }
  if (!inspectAdvertisedRefs) return [...commits]

  const refs = git(['ls-remote', '--refs', '--', remote], 'remote baseline unavailable')
  const advertised = refs.toString().split('\n').map(line => line.split('\t')[0]).filter(id => OID.test(id))
  if (!advertised.length) return [...commits]

  // Resolve only advertised objects that are present locally. The peeled ID excludes
  // tag metadata from revision traversal but still accounts for commits on side branches.
  const input = advertised.map(id => `${id}^{commit}`).join('\n') + '\n'
  const known = git(['cat-file', '--batch-check=%(objectname) %(objecttype)'], 'remote baseline unavailable', { input })
  for (const line of known.toString().split('\n')) {
    const [oid, type] = line.split(' ')
    if (type === 'commit' && OID.test(oid)) commits.add(oid)
  }
  if (!commits.size) throw new Error('remote baseline unavailable; fetch remote references first')
  return [...commits]
}

function inspectCommits(commits, config) {
  const archives = new Set()
  for (const oid of commits) {
    const h = git(['show', '-s', '--format=%B', oid])
    verifyMetadata(h, 'commit metadata triggered a public-boundary rule')
    scanGitleaks('stdin', [], config, { input: h })
    const patch = git(['show', '--format=', '--no-ext-diff', '--no-textconv', '--no-renames',
      '--diff-merges=first-parent', '--unified=0', oid])
    const additions = patch.toString().split('\n').filter(line => line.startsWith('+') && !line.startsWith('+++ '))
    verifyMetadata(additions.map(line => line.slice(1)).join('\n'),
      'changed file triggered a public-boundary rule', { skipPublicCatalogLabels: true })
    const changed = git(['diff-tree', '--root', '-r', '-m', '--no-commit-id', '--no-renames', '-z', oid]).toString().split('\0')
    for (let i = 0; i < changed.length - 1; i += 2) {
      const [, mode, , blob] = changed[i].split(' ')
      const path = changed[i + 1]
      verifyMetadata(path, 'changed file name triggered a public-boundary rule', { skipPublicCatalogLabels: true })
      if (mode === '000000') continue
      if (OTHER_ARCHIVE.test(path) && !SUPPORTED_PACKAGE.test(path)) {
        throw new Error('archive could not be inspected: unsupported package format')
      }
      if (!SUPPORTED_PACKAGE.test(path)) continue
      const id = `${blob}\0${path}`
      if (archives.has(id)) continue
      if (archives.size >= MAX_ARCHIVES) throw new Error('too many archives to inspect in one push')
      archives.add(id)
      scanPackage(blob, path, config)
    }
  }
}

function check(remote, config, input, inspectAdvertisedRefs = true) {
  if (!remote || !config) throw new Error('remote and scanner configuration are required')
  const rows = updatesFrom(input)
  if (!rows.length) return
  const tips = new Set()
  for (const row of rows) {
    verifyMetadata(row.remoteRef, 'ref metadata triggered a public-boundary rule')
    const type = git(['cat-file', '-t', row.local]).toString().trim()
    if (type === 'tag') {
      const tag = git(['cat-file', 'tag', row.local])
      verifyMetadata(tag, 'tag metadata triggered a public-boundary rule')
      scanGitleaks('stdin', [], config, { input: tag })
    }
    const tip = git(['rev-parse', '--verify', `${row.local}^{commit}`], 'push targets must resolve to commits')
    tips.add(tip.toString().trim())
  }
  const baseline = findBaseline(rows, remote, inspectAdvertisedRefs)
  const revisions = [...tips, ...baseline.map(oid => `^${oid}`)].join('\n') + '\n'
  const commits = git(['rev-list', '--stdin', `--max-count=${MAX_COMMITS + 1}`], 'could not enumerate outgoing commits', { input: revisions })
    .toString().trim().split('\n').filter(Boolean)
  if (commits.length > MAX_COMMITS) throw new Error('too many commits to inspect in one push')
  if (!commits.length) return
  scanGitleaks('git', ['.', `--log-opts=--no-walk=unsorted --diff-merges=first-parent ${commits.join(' ')}`], config)
  inspectCommits(commits, config)
  console.error(`outgoing privacy: checked ${commits.length} commit(s)`)
}

try {
  if (process.argv[2] === '--ci') {
    const { OMNIMUX_PRIVACY_HEAD: head, OMNIMUX_PRIVACY_BASE: base } = process.env
    check('origin', '.gitleaks.toml', `refs/heads/privacy ${head} refs/heads/privacy ${base}\n`, false)
  } else {
    check(process.argv[2], process.argv[3], readFileSync(0, 'utf8'))
  }
} catch (error) {
  // Errors from the subprocesses are mapped to static categories by run().
  const code = error?.message
  const safe = /^(?:could not|credential scan blocked|commit metadata|changed file|archive |nested or oversized archive|remote baseline unavailable|remote and scanner configuration|too many |ref metadata|tag metadata|push targets|git push updates)/
  console.error(`outgoing privacy: blocked: ${safe.test(code) ? code : 'could not complete inspection'}`)
  process.exitCode = 1
}
