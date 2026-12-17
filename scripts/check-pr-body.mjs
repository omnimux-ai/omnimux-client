#!/usr/bin/env node
/**
 * Public-repository boundary gate for PR bodies in omnimux-client.
 *
 * Usage:
 *   node scripts/check-pr-body.mjs --file <path|->
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const SELF_EXEMPT = true
const HOST_USER_PREFIX = ['', 'Users', ''].join('/')

const RULES = [
  {
    label: 'internal report path',
    regex: /(?<![A-Za-z0-9_.-])(?:\.reports\/|\.agent-reports\/)/,
  },
  {
    label: 'private ops/infra reference',
    regex:
      /omnimux-ops|railway-verify=[0-9a-f]{32,}|\/Volumes\/[^/\s]+\/[^/\s]+\/backups\//i,
  },
  {
    label: 'Apple Developer signing identity / Team ID',
    regex: /Developer ID Application:\s*[^\n"']*?\([A-Z0-9]{10}\)|CSC_NAME\s*[:=]\s*['"][^$'"]+\([A-Z0-9]{10}\)/,
  },
  {
    label: 'production Keychain service name',
    regex: /omnimux\/(?:production|staging)\/[A-Za-z0-9_.-]+|cloudflare\/omnimux-[A-Za-z0-9_.-]+|omnimux-cloudflare-[A-Za-z0-9_.-]+/,
  },
  {
    label: 'upstream reseller / supplier name',
    regex: /\b(?:pidoi|weijinapi|weijin|apikeyfun|evolink|apimart|goeasyapi|runninghub|tikhub|geelark|tokens-flow|muse2api|zernio)\b/i,
  },
  {
    label: 'internal ops/cost/channel term',
    regex:
      /\b\d+%\s*(?:approved\s+)?margin\b|margin\s+pricing|毛利率?\s*[:：]?\s*\d+%|上游参考成本|上游成本\s*[:：=]?\s*[$¥￥]?\s*\d+|采购底价|scripts\/ops\/(?:pricing-ledger|config-baseline|model-audit-ledger)|渠道\s*\d+|\bchannel[_-]?id\s*[:=]\s*\d+/i,
  },
]

const HOME_PATH_RE =
  /(?<![\w./\\-])(?:file:\/\/)?(?:\/(?:Users|home)\/|[A-Za-z]:[\\/]+Users[\\/]+)([A-Za-z0-9_][\w.@%+\-]*)(?=[\\/'\"\s)]|$)/g

const SYNTHETIC_HOME_USERS = new Set([
  'alice',
  'demo',
  'dev',
  'dsh',
  'example',
  'local',
  'me',
  'omnimux',
  'someone',
  'test',
  'tester',
  'user',
  'yourname',
  'yourusername',
])

export function checkPrBodyPublicBoundary(body) {
  const text = String(body || '')
  const failures = []

  HOME_PATH_RE.lastIndex = 0
  for (const match of text.matchAll(HOME_PATH_RE)) {
    const user = match[1].toLowerCase()
    if (!SYNTHETIC_HOME_USERS.has(user)) {
      failures.push(`public-boundary violation: contains local ${HOST_USER_PREFIX} operator path`)
      break
    }
  }

  for (const rule of RULES) {
    const hit = text.match(rule.regex)
    if (hit) {
      failures.push(`public-boundary violation: contains ${rule.label} (${hit[0]})`)
    }
  }

  return failures
}

function main(argv) {
  if (!SELF_EXEMPT) return 1
  const fileIdx = argv.indexOf('--file')
  if (fileIdx === -1 || !argv[fileIdx + 1]) {
    console.error('usage: node scripts/check-pr-body.mjs --file <path|->')
    return 2
  }
  const target = argv[fileIdx + 1]
  const body = target === '-' ? readFileSync(0, 'utf8') : readFileSync(target, 'utf8')
  const failures = checkPrBodyPublicBoundary(body)
  if (failures.length > 0) {
    console.error(`pr body check: FAIL (${failures.length} issue(s))`)
    for (const f of failures) console.error(`  FAIL ${f}`)
    return 1
  }
  console.log('pr body check: PASS')
  return 0
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  process.exit(main(process.argv.slice(2)))
}
