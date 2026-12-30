#!/usr/bin/env node
/**
 * One-click summary CLI for the Hub's rolling local tool-error log.
 *
 * Usage:
 *   corepack pnpm tool:errors [--hours 24 | --since <time> | --all] [--plugin <p>] [--tool <t>]
 *                             [--code <c>] [--session <s>] [--limit 20] [--top 15]
 *                             [--dir <path>] [--home <dshHome>] [--json]
 */

import { formatToolErrorSummary, summarizeToolErrorLogs } from '../src/session/tool-error-log.js'

function requireValue(argv, index, flag) {
  if (index >= argv.length) {
    throw new Error(`${flag} requires a value`)
  }
  const value = argv[index]
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${flag} requires a non-empty value`)
  }
  return value
}

function parseArgs(argv) {
  const opts = {}
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '-h' || arg === '--help') {
      opts.help = true
    } else if (arg === '--all') {
      opts.all = true
    } else if (arg === '--json') {
      opts.json = true
    } else if (arg === '--hours') {
      opts.hours = Number(requireValue(argv, ++i, '--hours'))
    } else if (arg === '--since') {
      opts.since = requireValue(argv, ++i, '--since')
    } else if (arg === '--limit') {
      opts.limit = Number(requireValue(argv, ++i, '--limit'))
    } else if (arg === '--top') {
      opts.top = Number(requireValue(argv, ++i, '--top'))
    } else if (arg === '--plugin') {
      opts.plugin = requireValue(argv, ++i, '--plugin')
    } else if (arg === '--tool') {
      opts.tool = requireValue(argv, ++i, '--tool')
    } else if (arg === '--code') {
      opts.code = requireValue(argv, ++i, '--code')
    } else if (arg === '--session') {
      opts.session = requireValue(argv, ++i, '--session')
    } else if (arg === '--dir') {
      opts.dir = requireValue(argv, ++i, '--dir')
    } else if (arg === '--home') {
      opts.homeDir = requireValue(argv, ++i, '--home')
    } else {
      throw new Error(`Unknown option: ${arg}`)
    }
  }
  return opts
}

function printHelp() {
  console.log([
    'Usage: corepack pnpm tool:errors [options]',
    '',
    'Options:',
    '  --hours <N>       Look back N hours (default: 24)',
    '  --since <time>    Only include failures at or after UTC/offset ISO-8601 time (or YYYY-MM-DD / 30m / 2h)',
    '  --all             Scan all retained log files regardless of age',
    '  --plugin <name>   Filter by plugin name substring',
    '  --tool <name>     Filter by tool name substring',
    '  --code <code>     Filter by error code substring',
    '  --session <id>    Filter by session ID substring',
    '  --top <N>         Max grouped buckets/sessions to show (default: 15)',
    '  --limit <N>       Max recent failures to show (default: 20)',
    '  --home <path>     Override DSH_HOME',
    '  --dir <path>      Override log directory directly',
    '  --json            Print structured JSON output',
    '  -h, --help        Show this help message',
  ].join('\n'))
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.help) {
    printHelp()
    return
  }
  if (opts.since !== undefined && opts.all) {
    throw new Error('--since cannot be combined with --all')
  }
  if (opts.since !== undefined && opts.hours !== undefined) {
    throw new Error('--since cannot be combined with --hours')
  }
  if (opts.hours !== undefined && (!Number.isFinite(opts.hours) || opts.hours <= 0)) {
    throw new Error('--hours must be a positive number (use --all for no time limit)')
  }
  for (const key of ['limit', 'top']) {
    if (opts[key] !== undefined && (!Number.isFinite(opts[key]) || opts[key] < 0)) {
      throw new Error(`--${key} must be a non-negative number`)
    }
  }
  const summary = await summarizeToolErrorLogs(opts)
  if (opts.json) {
    console.log(JSON.stringify(summary, null, 2))
  } else {
    console.log(formatToolErrorSummary(summary))
  }
}

main().catch((err) => {
  console.error(`tool:errors failed: ${err instanceof Error ? err.message : String(err)}`)
  process.exitCode = 1
})
